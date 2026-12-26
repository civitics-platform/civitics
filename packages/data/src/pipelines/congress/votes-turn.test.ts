/**
 * FIX-1552 (cc-481 Item 3) — the votes step across the turn of a Congress:
 * runVotesPipeline whole, with the clock, the feeds and the store injected. No
 * network and no database. `asked` is every URL in the order it was sent.
 */

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { runVotesPipeline, type CongressRead, type VotesRunIo } from "./votes";
import { nameRun } from "./senate-key";
import { emptySenateUnstored, senateUnstoredKey, type SenateUnstoredRecord } from "./senate-unstored";
import { noDatabase } from "../../__tests__/lib/no-database";

// refreshPrimarySourceDirect() opens its own connection, whatever client it is handed.
noDatabase();

const CLERK_ERROR = `<xml>Error sanitizing file "roll001.xml". Please try again.</xml>`;
const NOT_AVAILABLE = `<!DOCTYPE html><html><body>Roll call vote not available</body></html>`;

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const pad = (n: number, w: number) => String(n).padStart(w, "0");
const houseUrl = (year: number, ...ns: number[]) => ns.map((n) => `https://clerk.house.gov/evs/${year}/roll${pad(n, 3)}.xml`);
const senateUrl = (c: number, s: number, ...ns: number[]) =>
  ns.map((n) => `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${c}${s}/vote_${c}_${s}_${pad(n, 5)}.xml`);
const billLists = (c: number) => ["hr", "s", "hjres", "sjres"].map((t) => `bill/${c}/${t}?sort=updateDate+desc&limit=50`);

/** A House roll on H R 1, cast by `voters` of the map's members and `strangers` nobody has a row for. */
function houseFile(year: number, n: number, over: { date?: string; congress?: number; voters?: number; strangers?: number } = {}): string {
  const congress = over.congress ?? Math.floor((year - 1789) / 2) + 1;
  const cast = (id: string) => `<recorded-vote><legislator name-id="${id}">x</legislator><vote>Yea</vote></recorded-vote>`;
  return `<?xml version="1.0"?><rollcall-vote><vote-metadata><congress>${congress}</congress><session>${year % 2 ? "1st" : "2nd"}</session>` +
    `<rollcall-num>${n}</rollcall-num><legis-num>H R 1</legis-num><vote-question>On Motion to Recommit</vote-question><vote-result>Failed</vote-result>` +
    `<action-date>${over.date ?? `10-Jan-${year}`}</action-date></vote-metadata><vote-data>` +
    [...range(1, over.voters ?? 3).map((i) => cast(`B${i}`)), ...range(1, over.strangers ?? 0).map((i) => cast(`Z${i}`))].join("") +
    `</vote-data></rollcall-vote>`;
}

function senateFile(congress: number, session: number, n: number): string {
  const year = 1786 + 2 * congress + session;
  return `<?xml version="1.0"?><roll_call_vote><congress>${congress}</congress><session>${session}</session><congress_year>${year}</congress_year>` +
    `<vote_number>${n}</vote_number><vote_date>January 20, ${year},  02:54 PM</vote_date><question>On the Motion to Proceed</question>` +
    `<document><document_type>S.</document_type><document_number>5</document_number></document><vote_result>Motion Rejected</vote_result><members>` +
    range(1, 3).map((i) => `<member><last_name>Name${i}</last_name><state>OH</state><vote_cast>Nay</vote_cast></member>`).join("") +
    `</members></roll_call_vote>`;
}

interface World {
  at: string;
  /** roll_call_ids in `votes` before the run. */
  stored?: string[];
  /** Senate records by Congress. */
  records?: Record<number, SenateUnstoredRecord>;
  /** A feed's answer by URL; anything else is the host's "no such roll". */
  feed?: Record<string, string>;
  /** What senate.gov answers for a roll it does not have. */
  senateMissing?: string;
  /** How many bills a list answers with; a throw is a list that failed. */
  bills?: (path: string) => number;
  storedReadFails?: boolean;
  override?: string;
}

/** Any supabase-js chain: every method records itself, awaiting it answers from `answer`. */
type Call = { table: string; ops: Array<[string, unknown[]]> };
function fakeClient(answer: (c: Call) => unknown) {
  const chain = (call: Call): unknown =>
    new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve().then(() => answer(call)).then(ok, no);
        return (...args: unknown[]) => { call.ops.push([String(prop), args]); return chain(call); };
      },
    });
  return {
    from: (table: string) => chain({ table, ops: [] }),
    rpc: (name: string, args: unknown) => chain({ table: `rpc:${name}`, ops: [["rpc", [args]]] }),
  };
}

async function night(w: World) {
  const asked: string[] = [];
  const stored = new Set(w.stored ?? []);
  const records = new Map(Object.entries(w.records ?? {}).map(([c, r]) => [senateUnstoredKey(Number(c)), r]));
  const votes: Array<{ roll_call_id: string; bill_proposal_id: string }> = [];
  const rollRows: Array<{ roll_call_id: string; congress: number }> = [];
  const count = { officials: 0, senateKey: 0, clock: 0 };
  let row: { failed: number; metadata: Record<string, unknown> } | null = null;
  let failure: string | null = null;

  const arg = (c: Call, op: string, i = 0) => c.ops.find(([name]) => name === op)?.[1][i];
  const answer = (c: Call): unknown => {
    const ok = (data: unknown, more: object = {}) => ({ data, error: null, ...more });
    const select = String(arg(c, "select") ?? "");
    switch (c.table) {
      case "officials":
        if (arg(c, "select", 1)) return ok(null, { count: 2000 });
        if (c.ops.some(([op]) => op === "gt")) return ok([]);
        if (select.includes("last_name")) return ok(range(0, 99).map((i) => ({ id: `s${pad(i, 3)}`, last_name: `Name${i}`, jurisdiction_id: "j1" })));
        count.officials++;
        return ok(range(0, 541).map((i) => ({ id: `h${pad(i, 3)}`, source_ids: { congress_gov: `B${i}` } })));
      case "jurisdictions": return ok([{ id: "j1", short_name: "OH" }]);
      case "pipeline_state": {
        const put = arg(c, "upsert") as { key: string; value: SenateUnstoredRecord } | undefined;
        if (put) { records.set(put.key, put.value); return ok(null); }
        const value = records.get(String(arg(c, "eq", 1)));
        return ok(value ? { value } : null);
      }
      // Every bill a roll names is known: the proposal's id is its key.
      case "external_source_refs": return ok((arg(c, "in", 1) as string[]).map((k) => ({ entity_id: `p:${k}`, external_id: k })));
      case "bill_details": return ok(((arg(c, "in", 1) as string[] | undefined) ?? []).map((id) => ({ proposal_id: id })));
      case "proposals": return ok([]);
      case "votes": votes.push(...(arg(c, "insert") as typeof votes)); return ok(null);
      case "vote_rolls": rollRows.push(...(arg(c, "upsert") as typeof rollRows)); return ok(null);
      case "rpc:proposals_advance_status": return ok([]);
      default: throw new Error(`the fake store has no ${c.table}: ${JSON.stringify(c.ops)}`);
    }
  };

  const io = {
    now: () => { count.clock++; return new Date(w.at); },
    db: () => fakeClient(answer),
    fetchCongressApi: async (path: string) => {
      asked.push(path);
      const [, congress, kind] = /^bill\/(\d+)\/(\w+)/.exec(path)!;
      const n = w.bills?.(path) ?? 0;
      return { bills: range(1, n).map((i) => ({ congress: Number(congress), type: kind!.toUpperCase(), number: String(i), title: "A bill" })), pagination: { count: n } };
    },
    fetchText: async (url: string) => {
      asked.push(url);
      return w.feed?.[url] ?? (url.includes("senate.gov") ? (w.senateMissing ?? NOT_AVAILABLE) : CLERK_ERROR);
    },
    selectDirect: async (_sql: string, params: string[]) => {
      if (w.storedReadFails) throw new Error("connection refused");
      return [...stored].filter((id) => id.startsWith(params[0]!.replace(/%$/, ""))).map((roll_call_id) => ({ roll_call_id }));
    },
    loadSenateKey: async () => { count.senateKey++; return nameRun("test"); },
    sleep: async () => undefined,
    startSync: async () => "log-1",
    completeSync: async (_id: string, r: typeof row) => { row = r; },
    failSync: async (_id: string, why: string) => { failure = why; },
  } as unknown as VotesRunIo;

  const quiet = (["info", "warn", "error"] as const).map((k) => mock.method(console, k, () => undefined));
  const was = process.env["CONGRESS_OVERRIDE"];
  if (w.override !== undefined) process.env["CONGRESS_OVERRIDE"] = w.override;
  try {
    await runVotesPipeline({ apiKey: "k", federalId: "fed", senateGovBodyId: "sen", houseGovBodyId: "hou" }, io);
  } finally {
    for (const m of quiet) m.mock.restore();
    if (was === undefined) delete process.env["CONGRESS_OVERRIDE"];
    else process.env["CONGRESS_OVERRIDE"] = was;
  }
  assert.equal(failure, null);
  assert.ok(row, "the sync row closed");
  const rolls = [...new Set(votes.map((v) => v.roll_call_id))];
  return {
    asked, votes, rolls, rollRows, count, failed: (row as { failed: number }).failed,
    meta: (row as { metadata: Record<string, unknown> }).metadata,
    record: (congress: number) => records.get(senateUnstoredKey(congress)),
    inPlay: { stored: [...stored, ...rolls], records: Object.fromEntries([119, 120].flatMap((c) => { const r = records.get(senateUnstoredKey(c)); return r ? [[c, r]] : []; })) },
  };
}

const seen = (reason: "no_proposal_reference") => ({ reason, seen_at: "2026-11-20" });
/** The store in late December: two House holes, one Senate hole, the known unstored rolls, session 1 closed. */
const DECEMBER = {
  stored: [
    ...range(3, 362).map((n) => `2025-house-${pad(n, 3)}`),
    ...range(3, 341).filter((n) => n !== 200).map((n) => `2026-house-${pad(n, 3)}`),
    ...range(1, 659).filter((n) => n !== 10 && n !== 20).map((n) => `senate-119-1-${pad(n, 5)}`),
    ...range(1, 338).filter((n) => n !== 50 && n !== 60).map((n) => `senate-119-2-${pad(n, 5)}`),
  ],
  records: {
    119: {
      ...emptySenateUnstored(),
      sessions: {
        "1": { tail_closed: true, rolls: { "senate-119-1-00010": seen("no_proposal_reference"), "senate-119-1-00020": seen("no_proposal_reference") } },
        "2": { tail_closed: false, rolls: { "senate-119-2-00050": seen("no_proposal_reference") } },
      },
    },
  },
};

test("2026-12-27: the requests are the ones the literal 119 sent, URL for URL", async () => {
  const feed = Object.fromEntries([
    ...houseUrl(2026, 342).map((u) => [u, houseFile(2026, 342)]),
    ...senateUrl(119, 2, 339, 340).map((u, i) => [u, senateFile(119, 2, 339 + i)]),
  ]);
  const r = await night({ at: "2026-12-27T21:00:00Z", ...DECEMBER, feed });
  // The base commit's own list for this store and these feeds (beb42721, run with every global stubbed).
  assert.deepEqual(r.asked, [
    ...billLists(119),
    ...houseUrl(2025, 1, 2, 363, 364, 365),
    ...houseUrl(2026, 1, 2, 200, 342, 343, 344, 345),
    ...senateUrl(119, 2, 339, 340, 341, 342, 343, 60),
  ]);
  assert.deepEqual(r.rolls, ["2026-house-342", "senate-119-2-00339", "senate-119-2-00340"], "and a file asked for as itself is stored");
  assert.deepEqual(r.rollRows.map((x) => x.roll_call_id), r.rolls);
  assert.equal(r.record(119)!.sessions["2"]!.tail_closed, false);
  assert.deepEqual(r.meta["refused_files"], { count: 0, files: [] });
});

test("2027-01-01 and 01-02: the 119th alone, its Senate session still open, nothing of 2027", async () => {
  for (const at of ["2027-01-01T21:00:00Z", "2027-01-02T21:00:00Z"]) {
    const r = await night({ at, ...DECEMBER });
    assert.equal(r.record(119)!.sessions["2"]!.tail_closed, false, at);
    assert.ok(r.asked.every((u) => !/evs\/202[78]|vote_120|bill\/120/.test(u)), at);
    assert.deepEqual(r.asked.filter((u) => u.includes("senate.gov")), senateUrl(119, 2, 339, 340, 341, 60));
  }
});

test("2027-01-03: the 120th first, then the 119th; nothing of 2028; the 119th's last session closes", async () => {
  const r = await night({ at: "2027-01-03T21:00:00Z", ...DECEMBER });
  assert.deepEqual(r.asked, [
    ...billLists(120),
    ...houseUrl(2027, 1, 2, 3),
    ...senateUrl(120, 1, 1, 2, 3),
    ...billLists(119),
    ...houseUrl(2025, 1, 2, 363, 364, 365),
    ...houseUrl(2026, 1, 2, 200, 342, 343, 344),
    ...senateUrl(119, 2, 339, 340, 341, 60),
  ]);
  assert.equal(r.record(119)!.sessions["2"]!.tail_closed, true);
  assert.deepEqual(r.record(120), emptySenateUnstored());
  assert.deepEqual(r.meta["congresses"], [
    {
      congress: 120, bills_listed: 0, bill_lists_failed: 0,
      house: { newest_stored: null, stored_unread: false, newest_asked: "2027-house-003", refused: 0 },
      senate: { newest_stored: null, stored_unread: false, newest_asked: "senate-120-1-00003", refused: 0 },
    },
    {
      congress: 119, bills_listed: 0, bill_lists_failed: 0,
      house: { newest_stored: "2026-house-341", stored_unread: false, newest_asked: "2026-house-344", refused: 0 },
      senate: { newest_stored: "senate-119-2-00338", stored_unread: false, newest_asked: "senate-119-2-00341", refused: 0 },
    },
  ]);
  assert.deepEqual(r.count, { officials: 1, senateKey: 1, clock: 1 }, "the maps, the key and the clock are read once a run");

  const monday = await night({ at: "2027-01-04T21:00:00Z", ...r.inPlay });
  assert.deepEqual(monday.asked.filter((u) => u.includes("vote_119")), senateUrl(119, 2, 60), "a closed tail is not walked again; a hole still is");
});

test("2027-01-03: senate.gov answering for the 120th with a 119th file stores nothing", async () => {
  const r = await night({ at: "2027-01-03T21:00:00Z", ...DECEMBER, senateMissing: senateFile(119, 2, 338) });
  // Counts first: with the check gone this is thousands of rows, and a diff of them takes minutes.
  assert.deepEqual([r.votes.length, r.rollRows.length], [0, 0]);
  assert.deepEqual(r.asked.filter((u) => u.includes("vote_120")), senateUrl(120, 1, 1, 2, 3), "three requests, as when it says no");
  const refused = r.meta["refused_files"] as { count: number; files: Array<{ asked: string; file: string }> };
  assert.deepEqual(refused.files[0], { asked: "senate-120-1-00001", file: "Congress 119, session 2, roll 338" });
  assert.equal(refused.count, 7, "three of the 120th, three past the 119th's end, one hole");
  assert.equal(r.failed, 0, "counted under its own name, not as a failure");
});

test("the first rolls of the 120th, and the 119th's last held on 2 January, each under its own Congress", async () => {
  const feed = {
    [houseUrl(2027, 3)[0]!]: houseFile(2027, 3, { date: "3-Jan-2027" }),
    [houseUrl(2026, 342)[0]!]: houseFile(2026, 342, { date: "2-Jan-2027" }),
    [senateUrl(120, 1, 1)[0]!]: senateFile(120, 1, 1),
  };
  const r = await night({ at: "2027-01-03T21:00:00Z", ...DECEMBER, feed });
  assert.deepEqual(
    [...new Set(r.votes.map((v) => `${v.roll_call_id} ${v.bill_proposal_id}`))],
    ["2027-house-003 p:120-HR-1", "senate-120-1-00001 p:120-S-5", "2026-house-342 p:119-HR-1"],
  );
  assert.deepEqual(r.rollRows.map((x) => [x.roll_call_id, x.congress]), [["2027-house-003", 120], ["senate-120-1-00001", 120], ["2026-house-342", 119]]);
});

test("2027-03-10: the 120th alone", async () => {
  const r = await night({ at: "2027-03-10T21:00:00Z", ...DECEMBER });
  assert.deepEqual(r.asked, [...billLists(120), ...houseUrl(2027, 1, 2, 3), ...senateUrl(120, 1, 1, 2, 3)]);
  assert.equal(r.record(119), DECEMBER.records[119], "the 119th's record is not touched");
});

test("2028-01-05: both sessions of the 120th, the new one's Senate rolls first; the first session closes", async () => {
  const r = await night({ at: "2028-01-05T21:00:00Z" });
  assert.deepEqual(r.asked, [
    ...billLists(120),
    ...houseUrl(2027, 1, 2, 3), ...houseUrl(2028, 1, 2, 3),
    ...senateUrl(120, 2, 1, 2, 3), ...senateUrl(120, 1, 1, 2, 3),
  ]);
  assert.deepEqual(r.record(120)!.sessions, { "1": { tail_closed: true, rolls: {} } });
});

test("a short roll is refused in both listed Congresses, and stored under CONGRESS_OVERRIDE", async () => {
  const thin = { voters: 60, strangers: 40 };
  const feed = {
    [houseUrl(2027, 3)[0]!]: houseFile(2027, 3, thin),
    [houseUrl(2026, 342)[0]!]: houseFile(2026, 342, thin),
    [houseUrl(2021, 1)[0]!]: houseFile(2021, 1, thin),
  };
  const both = await night({ at: "2027-01-03T21:00:00Z", ...DECEMBER, feed });
  assert.deepEqual(both.meta["short_rolls"], ["2027-house-003", "2026-house-342"]);
  assert.deepEqual([both.votes.length, both.failed], [0, 2]);

  const one = await night({ at: "2027-01-03T21:00:00Z", override: "117", feed });
  assert.deepEqual(one.asked, [
    ...billLists(117), ...houseUrl(2021, 1, 2, 3, 4), ...houseUrl(2022, 1, 2, 3), ...senateUrl(117, 2, 1, 2, 3), ...senateUrl(117, 1, 1, 2, 3),
  ]);
  assert.deepEqual([one.rolls, one.votes.length, one.meta["short_rolls"]], [["2021-house-001"], 60, []]);
});

test("the row counts each Congress's own bills, a list that failed, a roll stored tonight, and a stored set it could not read", async () => {
  const bills = (path: string) => {
    if (path.startsWith("bill/120/s?")) throw new Error("HTTP 500");
    return path.startsWith("bill/120/hr?") ? 2 : path.startsWith("bill/119/") ? 1 : 0;
  };
  const feed = { [senateUrl(120, 1, 1)[0]!]: senateFile(120, 1, 1) };
  const r = await night({ at: "2027-01-10T21:00:00Z", ...DECEMBER, feed, bills });
  const read = r.meta["congresses"] as CongressRead[];
  assert.deepEqual(read.map((c) => [c.congress, c.bills_listed, c.bill_lists_failed]), [[120, 2, 1], [119, 4, 0]]);
  assert.deepEqual([read[0]!.senate.newest_stored, read[0]!.senate.newest_asked], ["senate-120-1-00001", "senate-120-1-00004"]);

  const blind = await night({ at: "2027-03-10T21:00:00Z", storedReadFails: true });
  const [only] = blind.meta["congresses"] as CongressRead[];
  assert.deepEqual([only!.house.stored_unread, only!.house.newest_stored, only!.senate.stored_unread], [true, null, true]);
});
