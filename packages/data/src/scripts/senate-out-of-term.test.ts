/**
 * FIX-1486 (cc-367 Item 3) — the out-of-term census and its repair: each class
 * of D5–D7, the inclusive ends and `edge`, the manifest's refusals, and every
 * guard of D9 rolling the transaction back. Pure, or a fake client; no
 * database, no network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  CLASSES,
  MANIFEST_FORMAT,
  applyManifest,
  classCounts,
  feedSenators,
  guardRefusals,
  manifestPreflight,
  manifestRefusal,
  memberNameKey,
  pairLines,
  parseCliArgs,
  planOutOfTerm,
  readBackFailures,
  renderManifest,
  rowKey,
  runCli,
  shiftDate,
  termFit,
  writeRows,
  type FeedSenator,
  type OfficialInfo,
  type Pair,
  type PlanInput,
  type VoteRow,
} from "./senate-out-of-term";
import { readManifest, type ManifestRow } from "./remediation-manifest";
import type { FeedMember } from "../pipelines/congress/former-members";
import type { TxControl } from "./promote-former-members";

// ---------------------------------------------------------------------------
// The Graham slot, as the feeds of 12-04 have it
// ---------------------------------------------------------------------------

const LINDSEY = "dd6e334e-ef46-4f39-b2d9-3df5a85094d2";
const DARLINE = "842f162f-0563-46fd-9701-aa4c39b72f2c";
const OTHER = "00000000-0000-0000-0000-0000000000aa";

const sen = (start: string, end: string, state = "SC") => ({ type: "sen" as const, start, end, state, district: null, party: null });

function feeds(): { current: FeedMember[]; historical: FeedMember[] } {
  return {
    current: [
      // The feed's own last name for her: "Graham Nordone".
      { bioguide: "G000608", first: "Darline", last: "Graham Nordone", full: "Darline Graham", fec: [], lis: "S441", terms: [sen("2026-07-14", "2027-01-03")] },
      { bioguide: "S001184", first: "Tim", last: "Scott", full: "Tim Scott", fec: [], lis: "S365", terms: [sen("2013-01-02", "2029-01-03")] },
    ],
    historical: [
      { bioguide: "G000359", first: "Lindsey", last: "Graham", full: "Lindsey Graham", fec: [], lis: "S293", terms: [sen("2003-01-07", "2009-01-03"), sen("2009-01-06", "2015-01-03"), sen("2015-01-06", "2021-01-03"), sen("2021-01-03", "2026-07-11")] },
    ],
  };
}

const official = (id: string, full: string, bioguide: string | null, last = "Graham", state = "SC"): OfficialInfo => ({
  id, full_name: full, last_name: last, state, bioguide, tier: "elected", term_start: "2026-01-03",
});

function input(pairs: Pair[], rows: VoteRow[], over: Partial<PlanInput> = {}): PlanInput {
  const f = feeds();
  const officials = new Map<string, OfficialInfo>([
    [LINDSEY, official(LINDSEY, "Lindsey Graham", "G000359")],
    [DARLINE, official(DARLINE, "Darline Graham", "G000608")],
  ]);
  const bioguideToOfficial = new Map([["G000359", LINDSEY], ["G000608", DARLINE]]);
  const lastNameOf = new Map<string, string | null>([[LINDSEY, "Graham"], [DARLINE, "Graham"]]);
  return {
    pairs, officials, senators: feedSenators(f.current, f.historical), bioguideToOfficial, lastNameOf,
    rows: new Map(rows.map((r) => [rowKey(r.roll_call_id, r.official_id), r])),
    ...over,
  };
}

let n = 0;
function row(roll: string, officialId: string, vote: string): VoteRow {
  n += 1;
  return {
    id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, official_id: officialId, roll_call_id: roll, vote,
    bill_proposal_id: "11111111-1111-1111-1111-111111111111", chamber: "Senate", created_at: "2026-11-14T21:12:57.39+00:00",
  };
}

const pair = (roll: string, vote_date: string, official_id: string): Pair => ({ roll_call_id: roll, vote_date, official_id });

// ---------------------------------------------------------------------------
// D5 — the terms
// ---------------------------------------------------------------------------

test("D5: ends inclusive; exactly one day outside is edge; two days is out", () => {
  const terms = [{ start: "2026-07-14", end: "2027-01-03", state: "SC" }];
  assert.equal(termFit(terms, "2026-07-14"), "in");
  assert.equal(termFit(terms, "2027-01-03"), "in");
  assert.equal(termFit(terms, "2026-07-13"), "edge");
  assert.equal(termFit(terms, "2027-01-04"), "edge");
  assert.equal(termFit(terms, "2026-07-12"), "out");
  assert.equal(shiftDate("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDate("2024-12-31", 1), "2025-01-01");
});

test("D5: a row in term is not listed; an edge row is listed and never written", () => {
  const plan = planOutOfTerm(input([
    pair("senate-119-2-00190", "2026-07-11", LINDSEY), // his last day: in
    pair("senate-119-2-00191", "2026-07-12", LINDSEY), // one day past: edge
    pair("senate-119-2-00194", "2026-07-14", DARLINE), // her first day: in
  ], []));
  assert.deepEqual(plan.map((e) => [e.roll_call_id, e.cls]), [["senate-119-2-00191", "edge"]]);
  assert.ok(!writeRows({ rows: [{ class: "edge" }] }).length, "edge is not a write class");
});

test("D5: an official with no bioguide, or with no Senate term in the feeds, is hold_not_a_senator", () => {
  const officials = new Map<string, OfficialInfo>([
    [OTHER, official(OTHER, "A Stub", null, "Stub")],
    ["rep-1", official("rep-1", "A Representative", "R000001", "Rep")],
  ]);
  const plan = planOutOfTerm(input([pair("senate-119-1-00010", "2025-01-20", OTHER), pair("senate-119-1-00010", "2025-01-20", "rep-1")], [], { officials }));
  assert.deepEqual(plan.map((e) => e.cls), ["hold_not_a_senator", "hold_not_a_senator"]);
  assert.match(plan[0]!.reason, /no bioguide/);
});

// ---------------------------------------------------------------------------
// D6 / D7 — the right member and the class
// ---------------------------------------------------------------------------

test("D7 delete: his cast on her row, and his own row on the roll with the same vote (cc-363's 32 rolls)", () => {
  const wrong = row("senate-119-1-00062", DARLINE, "no");
  const right = row("senate-119-1-00062", LINDSEY, "no");
  const [e] = planOutOfTerm(input([pair("senate-119-1-00062", "2025-02-20", DARLINE)], [wrong, right]));
  assert.equal(e!.cls, "delete");
  assert.equal(e!.row!.id, wrong.id);
  assert.equal(e!.right!.official_id, LINDSEY);
  assert.equal(e!.right!.lis, "S293");
  assert.equal(e!.right_row!.id, right.id);
});

test("D7 move: her cast on his row in July 2026, none of hers on the roll (the clone's 23)", () => {
  const wrong = row("senate-119-2-00196", LINDSEY, "yes");
  const [e] = planOutOfTerm(input([pair("senate-119-2-00196", "2026-07-15", LINDSEY)], [wrong]));
  assert.equal(e!.cls, "move");
  assert.equal(e!.right!.official_id, DARLINE);
  assert.equal(e!.right!.name, "Darline Graham");
});

test("D6 reads the right member's key from their officials row: the feed's 'Graham Nordone' alone finds no one", () => {
  const wrong = row("senate-119-2-00196", LINDSEY, "yes");
  const s = feedSenators(feeds().current, feeds().historical).get("G000608")!;
  const base = input([], []);
  assert.equal(memberNameKey(s, "SC", base), "graham:SC");
  assert.equal(memberNameKey(s, "SC", { ...base, bioguideToOfficial: new Map() }), "graham nordone:SC", "no row: the feed's name");
  // With her row's last name as the feed's, D6 finds no one.
  const [e] = planOutOfTerm(input([pair("senate-119-2-00196", "2026-07-15", LINDSEY)], [wrong], { lastNameOf: new Map([[DARLINE, "Graham Nordone"]]) }));
  assert.equal(e!.cls, "hold_no_right_member");
  assert.match(e!.reason, /0 feed members hold graham:SC on 2026-07-15/);
});

test("D7 hold_casts_differ: the right member's row holds another vote", () => {
  const wrong = row("senate-119-1-00063", DARLINE, "no");
  const right = row("senate-119-1-00063", LINDSEY, "yes");
  const [e] = planOutOfTerm(input([pair("senate-119-1-00063", "2025-02-20", DARLINE)], [wrong, right]));
  assert.equal(e!.cls, "hold_casts_differ");
  assert.match(e!.reason, /stored no on the wrong row, yes on Lindsey Graham's/);
});

test("D7 hold_no_row: the right member has no officials row (the key then reads the feed's last name)", () => {
  const wrong = row("senate-119-2-00196", LINDSEY, "yes");
  const noRow = { bioguideToOfficial: new Map([["G000359", LINDSEY]]) };
  // Her feed name is "Graham Nordone": with no row, D6 finds no one.
  const [byFeed] = planOutOfTerm(input([pair("senate-119-2-00196", "2026-07-15", LINDSEY)], [wrong], noRow));
  assert.equal(byFeed!.cls, "hold_no_right_member");
  // A feed whose last name is the roll's: D6 finds her, D7 finds no row.
  const f = feeds();
  f.current[0] = { ...f.current[0]!, last: "Graham" };
  const [e] = planOutOfTerm(input([pair("senate-119-2-00196", "2026-07-15", LINDSEY)], [wrong], { ...noRow, senators: feedSenators(f.current, f.historical) }));
  assert.equal(e!.cls, "hold_no_row");
  assert.equal(e!.right!.bioguide, "G000608");
  assert.equal(e!.right!.official_id, null);
});

test("D6 hold_no_right_member: no one, or two, hold the slot on the day", () => {
  const wrong = row("senate-119-2-00192", LINDSEY, "yes");
  // 2026-07-13: two days past his term, a day before hers. No one holds graham:SC.
  const [none] = planOutOfTerm(input([pair("senate-119-2-00192", "2026-07-13", LINDSEY)], [wrong]));
  assert.equal(none!.cls, "hold_no_right_member");
  assert.match(none!.reason, /^0 feed members hold graham:SC on 2026-07-13$/);
  // A second Graham seated for SC on 07-30 beside her: two hold it.
  const twin: FeedSenator = { bioguide: "G999999", lis: "S999", full: "Another Graham", last: "Graham", terms: [{ start: "2026-07-20", end: "2027-01-03", state: "SC" }] };
  const [two] = planOutOfTerm(input([pair("senate-119-2-00205", "2026-07-30", LINDSEY)], [row("senate-119-2-00205", LINDSEY, "no")], {
    senators: new Map([...feedSenators(feeds().current, feeds().historical), ["G999999", twin]]),
  }));
  assert.equal(two!.cls, "hold_no_right_member");
  assert.match(two!.reason, /^2 feed members hold graham:SC on 2026-07-30: G000608, G999999$/);
});

test("two wrong rows on one roll moving to one right member both hold", () => {
  const twin = "twin-0000";
  const officials = new Map<string, OfficialInfo>([
    [LINDSEY, official(LINDSEY, "Lindsey Graham", "G000359")],
    [twin, official(twin, "Lindsey Graham (dup)", "G000359")],
  ]);
  const a = row("senate-119-2-00200", LINDSEY, "yes");
  const b = row("senate-119-2-00200", twin, "yes");
  const plan = planOutOfTerm(input([pair("senate-119-2-00200", "2026-07-20", LINDSEY), pair("senate-119-2-00200", "2026-07-20", twin)], [a, b], { officials }));
  assert.deepEqual(plan.map((e) => e.cls), ["hold_no_right_member", "hold_no_right_member"]);
});

// ---------------------------------------------------------------------------
// D8 — the manifest
// ---------------------------------------------------------------------------

function manifestFile(db = "postgres@127.0.0.1:54322/postgres"): { file: string; rows: VoteRow[] } {
  const del = [row("senate-119-1-00062", DARLINE, "no"), row("senate-119-1-00062", LINDSEY, "no")];
  const mov = [row("senate-119-2-00196", LINDSEY, "yes")];
  const plan = planOutOfTerm(input([
    pair("senate-119-1-00062", "2025-02-20", DARLINE),
    pair("senate-119-2-00196", "2026-07-15", LINDSEY),
    pair("senate-119-2-00191", "2026-07-12", LINDSEY),
  ], [...del, ...mov]));
  const text = renderManifest({
    db, built_at: "2026-12-05T12:00:00.000Z", current_last_modified: "Wed, 02 Dec 2026 19:24:00 GMT",
    historical_last_modified: "Wed, 02 Dec 2026 19:24:00 GMT", senate_rolls: 3, senate_rolls_dated_by_votes: 0, pairs: 3, officials: 2,
  }, plan);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc367-")), "m.tsv");
  fs.writeFileSync(file, text);
  return { file, rows: [...del, ...mov] };
}

test("D8: the manifest carries its format, database, feeds, counts and every column of each row", () => {
  const { file, rows } = manifestFile();
  const m = readManifest(file);
  assert.ok(m.comments.includes(`# format: ${MANIFEST_FORMAT}`));
  assert.ok(m.comments.some((c) => c === "# counts: delete=1 move=1 edge=1 hold_not_a_senator=0 hold_no_right_member=0 hold_no_row=0 hold_casts_differ=0"));
  assert.deepEqual(m.rows.map((r) => r["class"]), ["delete", "move", "edge"]);
  assert.deepEqual(JSON.parse(m.rows[0]!["row_json"]!), rows[0], "a deleted row can be put back whole");
  assert.equal(m.rows[0]!["right_vote_id"], rows[1]!.id);
  assert.equal(manifestRefusal(m, "postgres@127.0.0.1:54322/postgres"), null);
  assert.deepEqual(writeRows(m).map((r) => r["class"]), ["delete", "move"]);
  assert.equal(CLASSES.length, Object.keys(classCounts([])).length);
});

test("D8: a manifest from another host is refused, and so is another format", () => {
  const { file } = manifestFile("postgres.xsazcoxinpgttgquwvuf@aws-0-us-west-2.pooler.supabase.com:5432/postgres");
  const pre = manifestPreflight({ manifest: file }, "postgres@127.0.0.1:54322/postgres");
  assert.ok("refusal" in pre && /was built on postgres\.xsaz.*this run is connected to postgres@127\.0\.0\.1/.test(pre.refusal));
  const other = file.replace(/m\.tsv$/, "o.tsv");
  fs.writeFileSync(other, fs.readFileSync(file, "utf8").replace(`# format: ${MANIFEST_FORMAT}`, "# format: senate-out-of-term/0"));
  const pre2 = manifestPreflight({ manifest: other }, "postgres.xsazcoxinpgttgquwvuf@aws-0-us-west-2.pooler.supabase.com:5432/postgres", () => null);
  assert.ok("refusal" in pre2 && /format 'senate-out-of-term\/0'/.test(pre2.refusal));
});

test("D8: off the clone, a manifest not committed unedited is refused before the claim", async () => {
  const prod = "postgres.xsazcoxinpgttgquwvuf@aws-0-us-west-2.pooler.supabase.com:5432/postgres";
  const { file } = manifestFile(prod);
  let claimed = false;
  const code = await runCli({ mode: "apply", manifest: file, out: "x", allowProd: true }, prod, {
    git: () => "manifest m.tsv differs from HEAD's", claim: async () => { claimed = true; }, main: async () => undefined,
  });
  assert.equal(code, 1);
  assert.equal(claimed, false, "the claim is never taken");
  const ok = await runCli({ mode: "apply", manifest: file, out: "x", allowProd: true }, prod, {
    git: () => null, claim: async (run) => { claimed = true; await run(); }, main: async () => undefined,
  });
  assert.deepEqual([ok, claimed], [0, true]);
});

test("the CLI: --apply and --verify need a manifest", () => {
  assert.deepEqual(parseCliArgs(["--apply"]), { error: "--apply needs --manifest <tsv>: the apply writes only what a reviewed dry run listed" });
  assert.equal((parseCliArgs(["--out", "a.tsv"]) as { mode: string }).mode, "dry-run");
  assert.equal((parseCliArgs(["--verify", "--manifest", "a.tsv"]) as { mode: string }).mode, "verify");
});

// ---------------------------------------------------------------------------
// D9 — the guards, each rolling the transaction back
// ---------------------------------------------------------------------------

interface Fake {
  calls: string[];
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>;
}

function fakeClient(locked: unknown[], rights: unknown[], counts: { deleted?: number; moved?: number } = {}): Fake {
  const calls: string[] = [];
  return {
    calls,
    query: async (text: string, values?: unknown[]) => {
      const t = text.trim();
      calls.push(t.split(/\s+/).slice(0, 3).join(" "));
      if (t.startsWith("DELETE")) return { rows: [], rowCount: counts.deleted ?? (values![0] as unknown[]).length };
      if (t.startsWith("UPDATE")) return { rows: [], rowCount: counts.moved ?? (values![0] as unknown[]).length };
      if (/FROM public\.votes WHERE id = ANY/.test(t)) return { rows: locked, rowCount: locked.length };
      if (/FOR UPDATE OF v/.test(t)) return { rows: rights, rowCount: rights.length };
      return { rows: [], rowCount: 0 };
    },
  };
}

function spyTx(): TxControl & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    begin: async () => { log.push("BEGIN"); },
    commit: async () => { log.push("COMMIT"); },
    rollback: async () => { log.push("ROLLBACK"); },
  };
}

function writeManifestRows(): ManifestRow[] {
  const { file } = manifestFile();
  return writeRows(readManifest(file));
}

const asLocked = (r: ManifestRow, over: Partial<Record<string, string>> = {}) => ({
  id: r["vote_id"], official_id: r["official_id"], roll_call_id: r["roll_call_id"], vote: r["vote"], ...over,
});

test("D9: the guards pass → DELETE and UPDATE, counted, then COMMIT", async () => {
  const rows = writeManifestRows();
  const [del] = rows;
  const c = fakeClient(rows.map((r) => asLocked(r)), [{ id: del!["right_vote_id"], official_id: del!["right_official_id"], roll_call_id: del!["roll_call_id"], vote: del!["right_vote"] }]);
  const tx = spyTx();
  const r = await applyManifest(c as never, rows, tx);
  assert.deepEqual([r.deleted, r.moved, r.refusals], [1, 1, []]);
  assert.deepEqual(tx.log, ["BEGIN", "COMMIT"]);
  assert.ok(c.calls.some((x) => x.startsWith("SET LOCAL statement_timeout")));
  assert.ok(c.calls.includes("DELETE FROM public.votes") && c.calls.includes("UPDATE public.votes v"));
});

const refusalCases: Array<[string, (rows: ManifestRow[]) => { locked: unknown[]; rights: unknown[] }, RegExp]> = [
  ["a manifest row is gone", (rows) => ({ locked: rows.slice(1).map((r) => asLocked(r)), rights: [] }), /the row is gone/],
  ["a row's official moved", (rows) => ({ locked: rows.map((r, i) => asLocked(r, i === 0 ? { official_id: OTHER } : {})), rights: [] }), /the row changed \(official/],
  ["a row's vote changed", (rows) => ({
    locked: rows.map((r, i) => asLocked(r, i === 1 ? { vote: "no" } : {})),
    rights: [{ id: rows[0]!["right_vote_id"], official_id: rows[0]!["right_official_id"], roll_call_id: rows[0]!["roll_call_id"], vote: rows[0]!["right_vote"] }],
  }), /vote yes → no/],
  ["a delete's right row is gone", (rows) => ({ locked: rows.map((r) => asLocked(r)), rights: [] }), /row on the roll is gone/],
  ["a delete's right row now differs", (rows) => ({
    locked: rows.map((r) => asLocked(r)),
    rights: [{ id: rows[0]!["right_vote_id"], official_id: rows[0]!["right_official_id"], roll_call_id: rows[0]!["roll_call_id"], vote: "yes" }],
  }), /now holds yes/],
  ["a move's right member now holds the roll", (rows) => ({
    locked: rows.map((r) => asLocked(r)),
    rights: [
      { id: rows[0]!["right_vote_id"], official_id: rows[0]!["right_official_id"], roll_call_id: rows[0]!["roll_call_id"], vote: rows[0]!["right_vote"] },
      { id: "x", official_id: rows[1]!["right_official_id"], roll_call_id: rows[1]!["roll_call_id"], vote: "yes" },
    ],
  }), /now holds a row on the roll/],
];

for (const [name, make, re] of refusalCases) {
  test(`D9: ${name} → a named refusal, and the transaction rolls back with nothing written`, async () => {
    const rows = writeManifestRows();
    const { locked, rights } = make(rows);
    const c = fakeClient(locked, rights);
    const tx = spyTx();
    const r = await applyManifest(c as never, rows, tx);
    assert.equal(r.refusals.length, 1, r.refusals.join("; "));
    assert.match(r.refusals[0]!, re);
    assert.deepEqual(tx.log, ["BEGIN", "ROLLBACK"]);
    assert.ok(!c.calls.some((x) => x.startsWith("DELETE") || x.startsWith("UPDATE")), "no write was sent");
  });
}

test("D9: a count that misses the manifest rolls back", async () => {
  const rows = writeManifestRows();
  const c = fakeClient(rows.map((r) => asLocked(r)), [{ id: rows[0]!["right_vote_id"], official_id: rows[0]!["right_official_id"], roll_call_id: rows[0]!["roll_call_id"], vote: rows[0]!["right_vote"] }], { moved: 0 });
  const tx = spyTx();
  const r = await applyManifest(c as never, rows, tx);
  assert.match(r.refusals[0]!, /moved 0 of 1 — rolled back/);
  assert.deepEqual(tx.log, ["BEGIN", "ROLLBACK"]);
});

test("D9: an error mid-transaction rolls back and throws", async () => {
  const rows = writeManifestRows();
  const c = { query: async (t: string) => { if (t.trim().startsWith("SELECT")) throw new Error("57014 canceling statement due to statement timeout"); return { rows: [], rowCount: 0 }; } };
  const tx = spyTx();
  await assert.rejects(applyManifest(c as never, rows, tx), /57014/);
  assert.deepEqual(tx.log, ["BEGIN", "ROLLBACK"]);
});

test("guardRefusals refuses a row of a class it does not write", () => {
  assert.match(guardRefusals([{ class: "edge", vote_id: "a", roll_call_id: "r", official_id: "o", vote: "yes" }], [{ id: "a", official_id: "o", roll_call_id: "r", vote: "yes" }], [])[0]!, /not a write class/);
});

// ---------------------------------------------------------------------------
// The verify's read-back
// ---------------------------------------------------------------------------

test("verify: a delete still stored, a move off its right member, and a roll holding both are failures", () => {
  const rows = writeManifestRows();
  const [del, mov] = rows;
  const ok = readBackFailures(rows, new Map([[mov!["vote_id"]!, { id: mov!["vote_id"]!, official_id: mov!["right_official_id"]!, roll_call_id: mov!["roll_call_id"]!, vote: mov!["vote"]! }]]),
    new Set([rowKey(del!["roll_call_id"]!, del!["right_official_id"]!), rowKey(mov!["roll_call_id"]!, mov!["right_official_id"]!)]));
  assert.deepEqual(ok, []);
  const bad = readBackFailures(rows, new Map([
    [del!["vote_id"]!, { id: del!["vote_id"]!, official_id: del!["official_id"]!, roll_call_id: del!["roll_call_id"]!, vote: "no" }],
    [mov!["vote_id"]!, { id: mov!["vote_id"]!, official_id: mov!["official_id"]!, roll_call_id: mov!["roll_call_id"]!, vote: "yes" }],
  ]), new Set([rowKey(del!["roll_call_id"]!, del!["official_id"]!), rowKey(del!["roll_call_id"]!, del!["right_official_id"]!)]));
  assert.equal(bad.length, 3);
  assert.match(bad.join("\n"), /still stored/);
  assert.match(bad.join("\n"), /expected .* with yes/);
  assert.match(bad.join("\n"), /holds both/);
});

test("the card's lines name each pair with its rows, dates and instants", () => {
  const wrong = row("senate-119-2-00196", LINDSEY, "yes");
  const plan = planOutOfTerm(input([pair("senate-119-2-00196", "2026-07-15", LINDSEY)], [wrong]));
  const [line] = pairLines(plan);
  assert.match(line!, /move +1 row\(s\): Lindsey Graham \(G000359, dd6e334e, SC\) → Darline Graham \(G000608 S441, 842f162f\) · vote_date 2026-07-15 → 2026-07-15 · written 2026-11-14T21:12:57/);
});

test("feedSenators keeps Senate terms only, across both feeds", () => {
  const f = feeds();
  f.historical.push({ bioguide: "H000001", first: null, last: "House", full: "A House Member", fec: [], lis: null, terms: [{ type: "rep", start: "2001-01-03", end: "2003-01-03", state: "SC", district: 1, party: null }] });
  const s: Map<string, FeedSenator> = feedSenators(f.current, f.historical);
  assert.ok(!s.has("H000001"));
  assert.equal(s.get("G000359")!.terms.length, 4);
});
