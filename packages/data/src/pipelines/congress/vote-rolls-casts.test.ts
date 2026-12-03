/**
 * FIX-1483 (cc-359 Item 2) — the vote-rolls walker's Senate casts by LIS id,
 * on a fake client (vote-rolls-fake.ts) and the fixtures. No database.
 *
 *   - switch off: the run's statements and requests are the walker's before
 *     cc-359, byte for byte (the golden was recorded from bba7f0a0's walker);
 *   - switch on: one Senate roll is one transaction — its stored rows, the
 *     insert, the detail, the stamp (D4); a refused roll writes the detail and
 *     the stamp and no vote (D6); complete rolls are stamped with no request
 *     (D8); queue B takes four of twenty while queue A has rows and all twenty
 *     when not (D9); a stamped cast that now resolves is inserted with no
 *     request (D10); a feed that fails refuses the Senate files and sends
 *     senate.gov nothing (D3); a dry run writes nothing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DETAIL_WRITE_COLUMNS,
  QUEUE_B_SHARE,
  QUEUE_B_SQL,
  runMetadata,
  runVoteRolls,
  summaryLine,
  type CastsOptions,
  type RunOptions,
  type RunSummary,
} from "./vote-rolls";
import { fakeClient, statementLog, type Rule, type Statement } from "./vote-rolls-fake";
import { castsPlan, senateFileMembersByLis, type CastsStamp } from "./senate-casts";
import { HELD, feedsOf, fixture, keyFromPairs, officialOf, officialsFromPairs } from "./senate-casts-testkit";
import { mapVote } from "./members";
import type { BioguideRow } from "./votes-maps";
const GOLDEN = join(__dirname, "__fixtures__", "vote-rolls-switch-off-statements.json");

// ---------------------------------------------------------------------------
// Today's run, as the fake client sees it
// ---------------------------------------------------------------------------

const TODAY_SCOPE = ["2025-house-362", "senate-119-2-00243", "senate-117-1-00477", "senate-119-1-00372"];
const url = {
  house362: "https://clerk.house.gov/evs/2025/roll362.xml",
  s243: "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00243.xml",
  s477: "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1171/vote_117_1_00477.xml",
  s372: "https://www.senate.gov/legislative/LIS/roll_call_votes/vote1191/vote_119_1_00372.xml",
  menu1192: "https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml",
};
const TODAY_FILES: Record<string, string> = {
  [url.house362]: "clerk-house-2025-362-passage.xml",
  [url.s243]: "lis-senate-119-2-00243-cloture-three-fifths.xml",
  [url.s477]: "lis-senate-117-1-00477-passage-three-fifths.xml",
  [url.menu1192]: "lis-vote-menu-119-2.xml",
};

/** The replies of a run that seeds four rolls, reads one list, details one House and three Senate rolls (one a 404). */
function todayRules(): Rule[] {
  return [
    { match: /^WITH RECURSIVE r AS/, reply: () => ({ rows: TODAY_SCOPE.map((roll_call_id) => ({ roll_call_id })) }) },
    { match: /^SELECT roll_call_id FROM public\.vote_rolls$/, reply: () => ({ rows: [] }) },
    { match: /^INSERT INTO public\.vote_rolls \(roll_call_id, chamber, congress, session, roll_number, source_url\)\s/, reply: () => ({ rowCount: 4 }) },
    { match: /^SELECT congress::int AS congress, session::int AS session, count\(\*\)::int AS rolls/, reply: () => ({ rows: [{ congress: 119, session: 2, rolls: 1 }] }) },
    {
      match: /^SELECT roll_call_id, vote_date::text AS vote_date/,
      reply: () => ({ rows: [{ roll_call_id: "senate-119-2-00243", vote_date: null, question: null, title: null, result: null, yea: null, nay: null }] }),
    },
    { match: /^UPDATE public\.vote_rolls t\s+SET vote_date/, reply: () => ({ rowCount: 1 }) },
    {
      match: /^SELECT roll_call_id, source_url\s+FROM public\.vote_rolls\s+WHERE chamber = \$1 AND detail_fetched_at IS NULL/,
      reply: (v) => ({
        rows: v[0] === "House"
          ? [{ roll_call_id: "2025-house-362", source_url: url.house362 }]
          : [
              { roll_call_id: "senate-119-2-00243", source_url: url.s243 },
              { roll_call_id: "senate-119-1-00372", source_url: url.s372 },
              { roll_call_id: "senate-117-1-00477", source_url: url.s477 },
            ],
      }),
    },
    { match: /^SELECT count\(\*\) FILTER \(WHERE chamber = 'House'/, reply: () => ({ rows: [{ house: 0, senate: 1, lists: 0 }] }) },
  ];
}

function todayFetch(calls: string[], files: Record<string, string> = TODAY_FILES): RunOptions["fetch"] {
  return async (u) => {
    calls.push(u);
    const f = files[u];
    if (!f) throw new Error(`HTTP 404 Not Found — ${u}\n  Body: `);
    return fixture(f);
  };
}

function todayOptions(client: RunOptions["client"], calls: string[]): RunOptions {
  return {
    client, fetch: todayFetch(calls), apply: true, houseLimit: 10, senateLimit: 20, maxMinutes: null,
    isHeld: async () => ({ held: false, reason: null }),
    now: () => new Date("2026-11-27T10:00:00Z"), sleep: async () => undefined,
    onlyIds: TODAY_SCOPE, log: () => undefined, votesPhaseClosedSince: async () => null,
  };
}

test("switch off: the run's statements and requests are the walker's before cc-359, byte for byte", async () => {
  const fake = fakeClient(todayRules());
  const calls: string[] = [];
  const s = await runVoteRolls(todayOptions(fake.client, calls));
  const got = { statements: statementLog(fake.statements), requests: calls, stop: s.stop };
  if (process.env["CIVITICS_RECORD_GOLDEN"] === "1") {
    writeFileSync(GOLDEN, `${JSON.stringify(got, null, 1)}\n`);
    return;
  }
  assert.deepEqual(got, JSON.parse(readFileSync(GOLDEN, "utf8")));
});

// ---------------------------------------------------------------------------
// Switch on
// ---------------------------------------------------------------------------

const S477 = "senate-117-1-00477";
const S372 = "senate-119-1-00372";
const S243 = "senate-119-2-00243";
const WHOLE: Record<string, string> = {
  [url.s477]: "lis-senate-117-1-00477-whole.xml",
  [url.s372]: "lis-senate-119-1-00372-whole.xml",
};

type Target = { roll_call_id: string; source_url: string };
type StoredRow = {
  official_id: string; vote: string; bill_proposal_id: string; voted_at: Date; vote_question: string;
  session: string; chamber: string; source_url: string; metadata: Record<string, unknown>;
};

/** What the fake database holds for a switch-on run. */
interface World {
  a: Target[];
  b: Target[];
  complete: string[];
  stored: Record<string, StoredRow[]>;
  officials: BioguideRow[];
  unresolvedIds: Array<{ lis: string | null; name: string; why: string; rolls: number }>;
  stamped: Array<{ roll_call_id: string; casts_detail: unknown }>;
}

/** A roll's stored rows: the members of its whole file `keep` admits, cast as the file prints, plus `extra` official ids. */
function storedFrom(roll: string, file: string, keep: (lis: string) => boolean, extra: string[] = []): StoredRow[] {
  const row = (official_id: string, vote: string): StoredRow => ({
    official_id, vote, bill_proposal_id: `proposal-${roll}`, voted_at: new Date("2021-12-03T02:05:00Z"),
    vote_question: "On Passage of the Bill", session: "1", chamber: "Senate",
    source_url: `https://www.senate.gov/${roll}.xml`, metadata: { vote_result: "Bill Passed" },
  });
  const members = senateFileMembersByLis(fixture(file), keyFromPairs())!;
  return [
    ...members.filter((m) => m.officialId && keep(m.lis!)).map((m) => row(m.officialId!, mapVote(m.cast))),
    ...extra.map((id) => row(id, "yes")),
  ];
}

const PAIRS_SITTING: Record<string, boolean> = Object.fromEntries(
  Object.entries(JSON.parse(fixture("lis-member-ids.json")).pairs as Record<string, { sitting: boolean }>).map(([k, v]) => [k, v.sitting]),
);
const sittingNow = (lis: string) => PAIRS_SITTING[lis] === true;

function world(over: Partial<World> = {}): World {
  return {
    a: [], b: [], complete: [], stored: {}, officials: officialsFromPairs(), unresolvedIds: [], stamped: [],
    ...over,
  };
}

function castsRules(w: World): Rule[] {
  return [
    { match: /^WITH RECURSIVE r AS/, reply: () => ({ rows: [] }) },
    { match: /^SELECT roll_call_id FROM public\.vote_rolls$/, reply: () => ({ rows: [] }) },
    { match: /^SELECT congress::int AS congress/, reply: () => ({ rows: [] }) },
    { match: /^WITH w AS/, reply: () => ({ rows: w.complete.map((roll_call_id) => ({ roll_call_id })) }) },
    { match: /^SELECT id, source_ids FROM public\.officials/, reply: () => ({ rows: w.officials }) },
    { match: /^SELECT e ->> 'lis' AS lis/, reply: () => ({ rows: w.unresolvedIds }) },
    { match: /^SELECT vr\.roll_call_id, vr\.casts_detail/, reply: () => ({ rows: w.stamped }) },
    { match: /^SELECT official_id, vote, bill_proposal_id/, reply: (v) => ({ rows: w.stored[v[0] as string] ?? [] }) },
    { match: /^INSERT INTO public\.votes/, reply: (v) => ({ rowCount: (JSON.parse(v[0] as string) as unknown[]).length }) },
    {
      match: /NOT \(roll_call_id = ANY \(\$3::text\[\]\)\)/,
      reply: (v) => ({ rows: w.b.filter((t) => !(v[2] as string[]).includes(t.roll_call_id)).slice(0, v[1] as number) }),
    },
    {
      match: /^SELECT roll_call_id, source_url FROM public\.vote_rolls\s+WHERE chamber = 'Senate' AND detail_fetched_at IS NOT NULL/,
      reply: (v) => ({ rows: w.b.filter((t) => !(v[3] as string[]).includes(t.roll_call_id)).slice(0, v[2] as number) }),
    },
    { match: /^SELECT roll_call_id, source_url\s+FROM public\.vote_rolls\s+WHERE chamber = \$1/, reply: (v) => ({ rows: v[0] === "Senate" ? w.a.slice(0, v[3] as number) : [] }) },
    { match: /^SELECT count\(\*\)::int AS b/, reply: () => ({ rows: [{ b: 0 }] }) },
    { match: /^SELECT count\(\*\) FILTER \(WHERE chamber = 'House'/, reply: () => ({ rows: [{ house: 0, senate: 0, lists: 0 }] }) },
  ];
}

/** A run on the fake: every GET is logged among the statements, in order. */
async function castsRun(w: World, over: Partial<RunOptions> = {}, casts: Partial<CastsOptions> = {}): Promise<{ s: RunSummary; log: Statement[]; gets: string[] }> {
  const fake = fakeClient(castsRules(w));
  const gets: string[] = [];
  const fetch: RunOptions["fetch"] = async (u) => {
    gets.push(u);
    fake.statements.push({ text: `GET ${u}`, values: [] });
    const f = WHOLE[u];
    if (!f) throw new Error(`HTTP 404 Not Found — ${u}\n  Body: `);
    return fixture(f);
  };
  const s = await runVoteRolls({
    client: fake.client, fetch, apply: true, houseLimit: 10, senateLimit: 20, maxMinutes: null,
    isHeld: async () => ({ held: false, reason: null }), now: () => new Date("2026-11-27T10:00:00Z"),
    sleep: async () => undefined, log: () => undefined, votesPhaseClosedSince: async () => null,
    casts: { enabled: true, loadFeeds: async () => feedsOf(), ...casts },
    ...over,
  });
  return { s, log: fake.statements, gets };
}

const text = (st: Statement) => st.text.replace(/\s+/g, " ").trim();
const kind = (st: Statement): string => {
  const t = text(st);
  if (t.startsWith("GET ")) return "GET";
  if (t.startsWith("SELECT official_id, vote, bill_proposal_id")) return "STORED";
  if (t.startsWith("INSERT INTO public.votes")) return "INSERT votes";
  if (t.startsWith("INSERT INTO public.vote_rolls (roll_call_id, chamber, congress, session, roll_number, source_url, vote_date")) return "DETAIL";
  if (t.startsWith("UPDATE public.vote_rolls SET casts_read_at = now(), casts_detail = $2")) return "STAMP";
  if (t.startsWith("UPDATE public.vote_rolls SET casts_detail = $2")) return "RESTAMP";
  if (t.startsWith("UPDATE public.vote_rolls SET casts_read_at = now(), casts_detail = jsonb_build_object('error'")) return "CASTS ERROR";
  if (t.startsWith("UPDATE public.vote_rolls SET detail_error")) return "DETAIL ERROR";
  if (t.startsWith("SET LOCAL statement_timeout")) return "SET LOCAL";
  return t.split(" ").slice(0, 3).join(" ");
};
/** The statements from the one reading `roll`'s stored rows: BEGIN … COMMIT around it. */
function rollTx(log: readonly Statement[], roll: string): string[] {
  const at = log.findIndex((st) => kind(st) === "STORED" && st.values[0] === roll);
  assert.ok(at >= 2, `no stored read for ${roll}`);
  const end = log.findIndex((st, i) => i > at && (st.text === "COMMIT" || st.text === "ROLLBACK"));
  return log.slice(at - 2, end + 1).map(kind);
}
const stampOf = (log: readonly Statement[], roll: string, k = "STAMP"): CastsStamp =>
  JSON.parse(log.find((st) => kind(st) === k && st.values[0] === roll)!.values[1] as string);
const neverRewritesVotes = (log: readonly Statement[]) =>
  assert.equal(log.filter((st) => /^\s*(UPDATE\s+public\.votes|DELETE\s+FROM\s+public\.votes)/i.test(st.text)).length, 0, "no votes row is updated or deleted");

test("switch on, D4: one Senate roll is ONE transaction — the stored rows, the insert, the detail, the stamp; the stamp keeps the unresolved casts", async () => {
  const w = world({ a: [{ roll_call_id: S477, source_url: url.s477 }], stored: { [S477]: storedFrom(S477, WHOLE[url.s477]!, sittingNow) } });
  const { s, log, gets } = await runCastsChecked(w);
  assert.deepEqual(gets, [url.s477]);
  assert.deepEqual(rollTx(log, S477), ["BEGIN", "SET LOCAL", "STORED", "INSERT votes", "DETAIL", "STAMP", "COMMIT"]);
  const inserted = JSON.parse(log.find((st) => kind(st) === "INSERT votes")!.values[0] as string) as Array<{ official_id: string; vote: string }>;
  assert.equal(inserted.length, 18, "96 resolvable less 78 stored");
  assert.ok(inserted.some((r) => r.official_id === officialOf("B000944") && r.vote === "yes"), "Sherrod Brown's Yea");
  const stamp = stampOf(log, S477);
  assert.deepEqual([stamp.in_file, stamp.stored, stamp.inserted, stamp.refused, stamp.disagreements, stamp.stored_unreached], [100, 78, 18, null, [], []]);
  assert.deepEqual(stamp.unresolved.map((u) => [u.lis, u.member_full, u.cast, u.why]), [
    ["S236", "Inhofe (R-OK)", "Not Voting", "no_row"],
    ["S306", "Menendez (D-NJ)", "Yea", "no_row"],
    ["S401", "Romney (R-UT)", "Nay", "no_row"],
    ["S403", "Sinema (D-AZ)", "Yea", "no_row"],
  ]);
  assert.deepEqual([s.casts!.rolls_a, s.casts!.rows_inserted, s.senate.detailed, s.rolls_detailed], [1, 18, 1, 1]);
  assert.equal(s.casts!.lines[0]!.inserted, 18);
  neverRewritesVotes(log);
});

/** A run whose every statement is also checked for a votes UPDATE or DELETE. */
async function runCastsChecked(w: World, over: Partial<RunOptions> = {}, casts: Partial<CastsOptions> = {}) {
  const r = await castsRun(w, over, casts);
  neverRewritesVotes(r.log);
  return r;
}

test("switch on, D6: a refused roll writes its detail and its stamp and no vote; the reason is on the stamp and the run", async () => {
  // Every member but Graham and Mullin stored, and two rows no LIS id of the file reaches.
  const w = world({ b: [{ roll_call_id: S372, source_url: url.s372 }], stored: { [S372]: storedFrom(S372, WHOLE[url.s372]!, sittingNow, ["official-stub-1", "official-stub-2"]) } });
  const { s, log } = await runCastsChecked(w);
  assert.deepEqual(rollTx(log, S372), ["BEGIN", "SET LOCAL", "STORED", "DETAIL", "STAMP", "COMMIT"]);
  const stamp = stampOf(log, S372);
  assert.equal(stamp.refused?.reason, "insert_exceeds_gap");
  assert.deepEqual([stamp.inserted, stamp.stored_unreached], [0, ["official-stub-1", "official-stub-2"]]);
  assert.deepEqual(s.casts!.refused.map((r) => [r.roll, r.reason]), [[S372, "insert_exceeds_gap"]]);
  assert.deepEqual(s.casts!.stored_unreached, [{ roll: S372, official_ids: ["official-stub-1", "official-stub-2"] }]);
  assert.equal(s.casts!.rolls_b, 1);
  // A stamped roll is not queue B's again, and a refused one is not the stamps' queue (D10).
  assert.match(QUEUE_B_SQL, /casts_read_at IS NULL OR \(casts_detail \? 'error'/);
});

test("switch on, D8: a detailed roll storing its four counts is stamped complete in the database, before any request, and never fetched", async () => {
  const { s, log, gets } = await runCastsChecked(world({ complete: [S243] }));
  const firstGet = log.findIndex((st) => kind(st) === "GET");
  const complete = log.findIndex((st) => /^WITH w AS/.test(st.text.trim()));
  assert.ok(complete >= 0 && (firstGet < 0 || complete < firstGet));
  assert.match(log[complete]!.text, /UPDATE public\.vote_rolls t SET casts_read_at = now\(\), casts_detail = '\{"complete": true\}'::jsonb/);
  assert.equal(log[complete - 1]!.text, "SET LOCAL statement_timeout = '30s'");
  assert.equal(gets.length, 0);
  assert.equal(s.casts!.stamped_complete, 1);
});

test(`switch on, D9: queue B takes ${QUEUE_B_SHARE} of 20 while queue A has rows, after A's; all of the limit when A is empty`, async () => {
  const roll = (c: number, n: number) => ({ roll_call_id: `senate-${c}-1-${String(n).padStart(5, "0")}`, source_url: `https://www.senate.gov/${c}-${n}.xml` });
  const a = Array.from({ length: 18 }, (_, i) => roll(118, 100 - i));
  const b = Array.from({ length: 10 }, (_, i) => roll(117, i + 1));
  const first = await runCastsChecked(world({ a, b }));
  assert.deepEqual(first.gets, [...a.slice(0, 20 - QUEUE_B_SHARE), ...b.slice(0, QUEUE_B_SHARE)].map((t) => t.source_url));
  // Every file answers 404: A's rows are stamped on the detail, B's on the casts.
  assert.equal(first.log.filter((st) => kind(st) === "DETAIL ERROR").length, 20 - QUEUE_B_SHARE);
  assert.deepEqual(first.log.filter((st) => kind(st) === "CASTS ERROR").map((st) => st.values[0]), b.slice(0, QUEUE_B_SHARE).map((t) => t.roll_call_id));
  assert.deepEqual([first.s.senate.selected, first.s.senate.stop], [20, "limit"]);

  const second = await runCastsChecked(world({ a: [], b }));
  assert.deepEqual(second.gets, b.map((t) => t.source_url));
  const few = await runCastsChecked(world({ a: a.slice(0, 3), b }));
  assert.deepEqual(few.gets, [...a.slice(0, 3), ...b].map((t) => t.source_url), "A's three, then B up to the limit");
});

test("switch on, D10: a stamped cast whose LIS id now resolves is inserted from the stamp, with no request; it leaves the stamp", async () => {
  // The first read, while Sinema had no row: 18 inserted, four unresolved.
  const before = keyFromPairs();
  const members = senateFileMembersByLis(fixture(WHOLE[url.s477]!), before)!;
  const stored = storedFrom(S477, WHOLE[url.s477]!, () => true);
  const asRead = stored.map((r) => ({ ...r, voted_at: r.voted_at.toISOString() }));
  const read = castsPlan(S477, asRead.filter((r) => sittingNow(members.find((m) => m.officialId === r.official_id)!.lis!)), members);
  assert.equal(read.stamp.unresolved.length, 4);
  const w = world({
    officials: officialsFromPairs(Object.values(HELD).filter((b) => b !== HELD.Sinema)),
    unresolvedIds: read.stamp.unresolved.map((u) => ({ lis: u.lis, name: u.member_full, why: u.why, rolls: 1 })),
    stamped: [{ roll_call_id: S477, casts_detail: { ...read.stamp, inserted: 18 } }],
    stored: { [S477]: stored },
  });
  const { s, log, gets } = await runCastsChecked(w);
  assert.deepEqual(gets, []);
  const pick = log.find((st) => /^SELECT vr\.roll_call_id, vr\.casts_detail/.test(st.text.trim()))!;
  assert.deepEqual(pick.values[1], ["S403"], "of the four, only Sinema resolves");
  assert.deepEqual(rollTx(log, S477), ["BEGIN", "SET LOCAL", "STORED", "INSERT votes", "RESTAMP", "COMMIT"]);
  const rows = JSON.parse(log.find((st) => kind(st) === "INSERT votes")!.values[0] as string) as Array<{ official_id: string; vote: string }>;
  assert.deepEqual(rows.map((r) => [r.official_id, r.vote]), [[officialOf(HELD.Sinema), "yes"]]);
  const after = stampOf(log, S477, "RESTAMP");
  assert.deepEqual(after.unresolved.map((u) => u.lis), ["S236", "S306", "S401"]);
  assert.deepEqual([after.from_stamp, after.inserted], [1, 18]);
  assert.deepEqual([s.casts!.rows_from_stamps, s.casts!.rolls_from_stamps], [1, 1]);
});

test("switch on, D3: a feed that fails refuses the Senate files for the run and sends senate.gov nothing; so does a key under 90 sitting senators", async () => {
  const w = world({ a: [{ roll_call_id: S477, source_url: url.s477 }], b: [{ roll_call_id: S372, source_url: url.s372 }] });
  const failed = await runCastsChecked(w, {}, {
    loadFeeds: async () => { throw new Error("https://unitedstates.github.io/congress-legislators/legislators-historical.json parsed to 12 members, expected at least 10000"); },
  });
  assert.deepEqual(failed.gets, []);
  assert.match(failed.s.casts!.refused_run!, /^no_member_map: .*legislators-historical\.json parsed to 12 members/);
  assert.deepEqual([failed.s.senate.stop, failed.s.house.stop], ["no_member_map", "none_left"]);
  assert.equal(failed.log.some((st) => /^SELECT vr\.roll_call_id, vr\.casts_detail/.test(st.text.trim())), false, "no stamp is read either");

  const thin = await runCastsChecked(world({ ...w, officials: officialsFromPairs().slice(0, 60) }));
  assert.deepEqual(thin.gets, []);
  assert.match(thin.s.casts!.refused_run!, /^no_member_map: \d+ of \d+ sitting senators resolve from an LIS id to their row \(floor 90\)$/);
  assert.equal(thin.s.senate.stop, "no_member_map");
});

test("D5: the detail upsert names no casts column, so a later detail keeps the stamp", async () => {
  assert.equal(DETAIL_WRITE_COLUMNS.some((c) => c.startsWith("casts_")), false);
  const { log } = await runCastsChecked(world({ a: [{ roll_call_id: S477, source_url: url.s477 }], stored: { [S477]: storedFrom(S477, WHOLE[url.s477]!, sittingNow) } }));
  const detail = log.find((st) => kind(st) === "DETAIL")!;
  assert.equal(/casts_/.test(detail.text), false);
});

test("a dry run plans the casts with the switch off and writes nothing", async () => {
  const w = world({ a: [{ roll_call_id: S477, source_url: url.s477 }], complete: [S243], stored: { [S477]: storedFrom(S477, WHOLE[url.s477]!, sittingNow) } });
  const { s, log, gets } = await runCastsChecked(w, { apply: false }, { enabled: false });
  assert.deepEqual(gets, [url.s477]);
  assert.equal(log.filter((st) => /^\s*(INSERT|UPDATE|DELETE)\b/.test(st.text)).length, 0);
  assert.match(log.find((st) => /^WITH w AS/.test(st.text.trim()))!.text, /SELECT roll_call_id FROM c$/);
  assert.deepEqual([s.casts!.on, s.casts!.rows_inserted, s.casts!.stamped_complete, s.casts!.lines[0]!.inserted, s.casts!.lines[0]!.to_insert], [false, 18, 1, null, 18]);
});

test("D11: the summary line and the run row carry the casts block; a run without the casts carries none", async () => {
  const { s } = await runCastsChecked(world({ a: [{ roll_call_id: S477, source_url: url.s477 }], stored: { [S477]: storedFrom(S477, WHOLE[url.s477]!, sittingNow) } }));
  const line = summaryLine(s, true);
  assert.match(line, / · casts on map lis=\d+ rows=\d+ sitting=\d+\/\d+ rolls a=1 b=0 rows inserted=18 from_stamps=0 \(0 rolls\) complete=0 refused=0 disagreements=0 unreached=0 unresolved_ids=0 b_left=0 db_ms=\d+ \(\d+\/roll\)$/);
  const meta = runMetadata(s, { houseLimit: 10, senateLimit: 20, maxMinutes: null });
  assert.deepEqual(meta["rows_by_table"], { vote_rolls: 1, votes: 18 });
  assert.equal((meta["casts"] as { map: { current_last_modified: string } }).map.current_last_modified, "Wed, 02 Dec 2026 19:24:00 GMT");

  const off = await runVoteRolls(todayOptions(fakeClient(todayRules()).client, []));
  assert.equal("casts" in off, false);
  assert.equal(summaryLine(off, true).includes("casts"), false);
  assert.deepEqual(Object.keys(runMetadata(off, { houseLimit: 10, senateLimit: 20, maxMinutes: null })["rows_by_table"] as object), ["vote_rolls"]);
});

test("before the push, a dry run names no casts column: every detailed roll is queue B, the complete probe reads every detailed roll, no stamp is read", async () => {
  const w = world({
    a: [{ roll_call_id: S477, source_url: url.s477 }], b: [{ roll_call_id: S372, source_url: url.s372 }],
    stored: { [S477]: storedFrom(S477, WHOLE[url.s477]!, sittingNow), [S372]: storedFrom(S372, WHOLE[url.s372]!, sittingNow) },
  });
  const { s, log, gets } = await runCastsChecked(w, { apply: false }, { enabled: false, columns: false });
  assert.deepEqual(gets, [url.s477, url.s372]);
  assert.deepEqual(log.filter((st) => /casts_/.test(st.text)).map((st) => text(st).slice(0, 60)), []);
  assert.equal(log.some((st) => /^SELECT e ->> 'lis'|^SELECT vr\.roll_call_id, vr\.casts_detail/.test(st.text.trim())), false);
  assert.deepEqual(s.casts!.lines.map((l) => [l.roll, l.queue, l.to_insert, l.unresolved.length]), [[S477, "A", 18, 4], [S372, "B", 1, 1]]);
});
