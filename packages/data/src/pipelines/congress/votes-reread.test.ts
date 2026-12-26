/**
 * FIX-1466 (cc-341 Item 1) — the votes re-read walker.
 *
 * Pure: the row builder (roll fields from the stored rows, the cast from the
 * file, a stored member yields nothing, a differing stored cast is reported
 * and not written, a roll on two proposals or with disagreeing roll fields is
 * skipped, the gap and 1 % guards), the file readers on the fixtures, the
 * cursor's encoding, the manifest and the CLI. The runner's stops run against
 * a fake client: no database, no network.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), in the SAVEPOINT pattern inside one
 * BEGIN … ROLLBACK: re-reading a stored roll twice inserts its missing rows
 * once and nothing the second time, and changes no stored row (their xmin and
 * updated_at are equal before and after).
 *
 * A named pass (FIX-1481, cc-352): the flag, the cursor by pass on fixture
 * rows (unit and clone), the pass-less cursor equal to the old function on
 * today's rows, the heartbeat's one UPDATE carrying done and the pass, and the
 * workflow passing --pass only when its input is set.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/congress/votes-reread.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import {
  CAST_DISAGREE_LIMIT,
  PASS_RE,
  decodeDone,
  encodeDone,
  heartbeatQuery,
  houseFileMembers,
  parseCliArgs,
  parseManifest,
  passKey,
  planRoll,
  readDone,
  rollMetadata,
  rowInPass,
  runMetadata,
  runReread,
  selectTargets,
  senateFileMembers,
  summaryLine,
  type CliArgs,
  type DoneRow,
  type FileMember,
  type RunOptions,
  type RunSummary,
  type StoredVote,
  type Target,
} from "./votes-reread";
import { buildBioguideMap } from "./votes-maps";
import { nameRun, newSenateTally } from "./senate-key";
import type { TxControl } from "./vote-rolls";
import { cloneDsn } from "../../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();
const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8");

const PROPOSAL = "0e2433b5-0fd3-4e27-a3ae-9741c468122d";
const OTHER_PROPOSAL = "d536667f-6a0d-4aeb-b1b9-324c946b4701";
const VOTED_AT = "2026-05-13T00:00:00.000Z";

function storedRow(official: string, vote: string, over: Partial<StoredVote> = {}): StoredVote {
  return {
    official_id: official,
    vote,
    bill_proposal_id: PROPOSAL,
    voted_at: VOTED_AT,
    vote_question: "On Motion to Suspend the Rules and Agree",
    session: "2",
    chamber: "House",
    source_url: "https://clerk.house.gov/evs/2026/roll160.xml",
    metadata: { legis_num: "H RES 1274", vote_result: "Passed" },
    ...over,
  };
}

const member = (key: string, officialId: string | null, cast: string, livePairWith: string | null = null): FileMember =>
  ({ key, officialId, cast, livePairWith });

// ---------------------------------------------------------------------------
// planRoll
// ---------------------------------------------------------------------------

test("planRoll: roll fields come from the stored rows, the cast from the file; a stored member yields nothing", () => {
  const stored = [storedRow("o1", "yes"), storedRow("o2", "no")];
  const plan = planRoll("2026-house-160", stored, [
    member("A000001", "o1", "Yea"),
    member("A000002", "o2", "Nay"),
    member("A000003", "o3", "Nay"),
    member("A000004", "o4", "Not Voting"),
    member("Z999999", null, "Yea"),
  ]);
  assert.equal(plan.skip, null);
  assert.deepEqual([plan.stored, plan.inFile, plan.resolvable], [2, 5, 4]);
  assert.deepEqual(plan.unmatched, ["Z999999"]);
  assert.deepEqual(plan.disagreements, []);
  assert.deepEqual(plan.insert, [
    {
      official_id: "o3", bill_proposal_id: PROPOSAL, vote: "no", chamber: "House", roll_call_id: "2026-house-160",
      session: "2", voted_at: VOTED_AT, vote_question: "On Motion to Suspend the Rules and Agree",
      source_url: "https://clerk.house.gov/evs/2026/roll160.xml",
      metadata: { legis_num: "H RES 1274", vote_result: "Passed" },
    },
    {
      official_id: "o4", bill_proposal_id: PROPOSAL, vote: "not_voting", chamber: "House", roll_call_id: "2026-house-160",
      session: "2", voted_at: VOTED_AT, vote_question: "On Motion to Suspend the Rules and Agree",
      source_url: "https://clerk.house.gov/evs/2026/roll160.xml",
      metadata: { legis_num: "H RES 1274", vote_result: "Passed" },
    },
  ]);
});

test("planRoll: a roll re-pointed since keeps its stored proposal — nothing is read from the file but casts", () => {
  // cc-316 re-pointed nomination rolls: the stored proposal is the truth here.
  const stored = [storedRow("o1", "yes", { bill_proposal_id: OTHER_PROPOSAL, vote_question: "On the Nomination" })];
  const plan = planRoll("senate-119-1-00100", stored, [member("smith:MN", "o1", "Yea"), member("jones:AL", "o2", "Nay")]);
  assert.deepEqual(plan.insert.map((r) => [r.official_id, r.bill_proposal_id, r.vote_question, r.vote]), [
    ["o2", OTHER_PROPOSAL, "On the Nomination", "no"],
  ]);
});

test("planRoll: a stored cast that differs from the file is reported, never written", () => {
  const stored = Array.from({ length: 200 }, (_, i) => storedRow(`o${i}`, "yes"));
  const members = stored.map((r) => member(r.official_id, r.official_id, "Yea"));
  members[7] = member("o7", "o7", "Nay");
  members.push(member("new", "o-new", "Yea"));
  const plan = planRoll("2026-house-160", stored, members);
  assert.equal(plan.skip, null, "1 of 201 is under the 1 % guard");
  assert.deepEqual(plan.disagreements, [{ official_id: "o7", stored: "yes", file: "no" }]);
  assert.deepEqual(plan.insert.map((r) => r.official_id), ["o-new"], "the disagreeing member is not inserted or changed");
});

test("planRoll: stored casts disagreeing on more than 1 % of the roll skip it whole", () => {
  assert.equal(CAST_DISAGREE_LIMIT, 0.01);
  const stored = Array.from({ length: 100 }, (_, i) => storedRow(`o${i}`, "yes"));
  const members = stored.map((r, i) => member(r.official_id, r.official_id, i < 2 ? "Nay" : "Yea"));
  members.push(member("new", "o-new", "Yea"));
  const plan = planRoll("2026-house-160", stored, members);
  assert.equal(plan.skip, "casts_disagree");
  assert.deepEqual(plan.insert, []);
});

test("planRoll: a roll whose stored rows sit on two proposals is skipped and named", () => {
  const plan = planRoll("2026-house-160", [storedRow("o1", "yes"), storedRow("o2", "no", { bill_proposal_id: OTHER_PROPOSAL })], [
    member("a", "o3", "Yea"),
  ]);
  assert.equal(plan.skip, "proposals_differ");
  assert.equal(plan.skipDetail, [OTHER_PROPOSAL, PROPOSAL].sort().join(", "));
  assert.deepEqual(plan.insert, []);
});

test("planRoll: stored rows disagreeing on voted_at, the question or the roll metadata skip the roll", () => {
  const one = (over: Partial<StoredVote>) =>
    planRoll("2026-house-160", [storedRow("o1", "yes"), storedRow("o2", "no", over)],
      [member("a", "o1", "Yea"), member("b", "o2", "Nay"), member("c", "o3", "Yea")]);
  assert.deepEqual([one({ voted_at: "2026-05-14T00:00:00.000Z" }).skip, one({ voted_at: "2026-05-14T00:00:00.000Z" }).skipDetail], ["roll_fields_differ", "voted_at"]);
  assert.equal(one({ vote_question: "On Passage" }).skipDetail, "vote_question");
  assert.equal(one({ metadata: { legis_num: "H RES 1275", vote_result: "Passed" } }).skipDetail, "metadata");
  // A live pair is a member's key, not the roll's: rows that differ only by it agree.
  assert.equal(one({ metadata: { legis_num: "H RES 1274", vote_result: "Passed", live_pair_with: "S375" } }).skip, null);
});

test("planRoll: an unknown cast holds back the whole roll (FIX-1417)", () => {
  const plan = planRoll("2026-house-160", [storedRow("o1", "yes")], [member("a", "o2", "Yea"), member("b", "o3", "Abstained?")]);
  assert.equal(plan.skip, "unknown_cast");
  assert.deepEqual(plan.insert, []);
});

test("planRoll: more to insert than the file's members minus its stored rows is a stored row outside the file — skipped", () => {
  // o1 is stored but not in the file; both file members resolve to unstored officials: 2 > 2 − 1.
  const plan = planRoll("2026-house-160", [storedRow("o1", "yes")], [member("a", "o2", "Yea"), member("b", "o3", "Nay")]);
  assert.equal(plan.skip, "insert_exceeds_gap");
  assert.deepEqual(plan.insert, []);
});

test("planRoll: two file members resolving to one official — the first keeps it, the second is counted", () => {
  const plan = planRoll("2026-house-160", [storedRow("o1", "yes")], [
    member("a", "o1", "Yea"), member("b", "o2", "Yea"), member("c", "o2", "Nay"), member("d", null, "Yea"),
  ]);
  assert.equal(plan.duplicates, 1);
  assert.deepEqual(plan.insert.map((r) => [r.official_id, r.vote]), [["o2", "yes"]]);
});

test("planRoll: no stored rows is not_stored, never a roll to write", () => {
  assert.equal(planRoll("2026-house-999", [], [member("a", "o1", "Yea")]).skip, "not_stored");
});

test("planRoll, Senate: the roll's metadata keys from the stored rows; live_pair_with is the member's own, from the file", () => {
  const sen = (o: string, v: string, meta: Record<string, unknown>) => storedRow(o, v, {
    chamber: "Senate", session: "2", source_url: "https://www.senate.gov/x.xml", metadata: meta,
  });
  const roll = { vote_result: "Cloture Motion Agreed to", vote_result_text: "Cloture Motion Agreed to (74-25)" };
  const plan = planRoll("senate-119-2-00114", [sen("o1", "present", { ...roll, live_pair_with: "S375" }), sen("o2", "yes", roll)], [
    member("a:AK", "o1", "Present, Giving Live Pair", "S375"),
    member("b:AL", "o2", "Yea"),
    member("c:AZ", "o3", "Present, Giving Live Pair", "S401"),
    member("d:CA", "o4", "Nay"),
  ]);
  assert.equal(plan.skip, null);
  assert.deepEqual(plan.insert.map((r) => [r.official_id, r.vote, r.chamber, r.metadata]), [
    ["o3", "present", "Senate", { ...roll, live_pair_with: "S401" }],
    ["o4", "no", "Senate", roll],
  ]);
  assert.deepEqual(rollMetadata({ ...roll, live_pair_with: "S1" }), roll);
});

// ---------------------------------------------------------------------------
// The file readers
// ---------------------------------------------------------------------------

test("houseFileMembers: the nightly's parser, resolved by bioguide; a body that is not a roll is null", () => {
  const map = new Map([["A000370", "o-adams"], ["A000371", "o-aguilar"]]);
  const members = houseFileMembers(fixture("clerk-house-2025-362-passage.xml"), map)!;
  assert.deepEqual(members, [
    { key: "A000370", officialId: "o-adams", cast: "Nay", livePairWith: null },
    { key: "A000055", officialId: null, cast: "Yea", livePairWith: null },
    { key: "A000371", officialId: "o-aguilar", cast: "Nay", livePairWith: null },
  ]);
  assert.equal(houseFileMembers("<html><body>Not Found</body></html>", map), null);
});

test("senateFileMembers: lastname:STATE keys, a live pair's partner carried", () => {
  const members = senateFileMembers(fixture("lis-senate-115-2-00223-live-pair.xml"), new Map())!;
  assert.equal(members.length, 100);
  assert.ok(members.every((m) => m.officialId === null && /^[a-z' -]+:[A-Z]{2}$/.test(m.key)));
  const pairs = members.filter((m) => m.livePairWith);
  assert.ok(pairs.length >= 1, "the fixture carries a live pair");
  assert.ok(pairs.every((m) => m.cast === "Present, Giving Live Pair"));
});

// ---------------------------------------------------------------------------
// The cursor, the manifest, the CLI
// ---------------------------------------------------------------------------

test("encodeDone / decodeDone: ranges by prefix, padding kept, a round trip", () => {
  const ids = ["2025-house-003", "2025-house-004", "2025-house-005", "2025-house-295", "2026-house-156",
    "senate-119-2-00114", "senate-119-2-00115", "senate-119-2-00117", "2025-house-004"];
  const enc = encodeDone(ids);
  assert.deepEqual(enc, {
    "2025-house-###": "3-5,295",
    "2026-house-###": "156",
    "senate-119-2-#####": "114-115,117",
  });
  assert.deepEqual([...decodeDone(enc)].sort(), [...new Set(ids)].sort());
  assert.deepEqual([...decodeDone({ "x-#": "nope", 5: "1", "2025-house-###": 7 })], [], "malformed is dropped, not thrown");
  assert.deepEqual([...decodeDone(null)], []);
});

test("parseManifest: the committed Write 1 manifest — 154 House and 4 Senate rolls of the 119th", () => {
  const ids = parseManifest(readFileSync(join(__dirname, "../../../../../docs/audits/2026-11-28-short-rolls-manifest.tsv"), "utf8"));
  assert.equal(ids.length, 158);
  assert.equal(ids.filter((i) => i.startsWith("senate-")).length, 4);
  assert.ok(ids.includes("2026-house-160") && ids.includes("senate-119-2-00114"));
  assert.deepEqual(parseManifest("# c\nroll_call_id\tchamber\n2025-house-003\tHouse\n\n"), ["2025-house-003"]);
});

test("parseCliArgs: exactly one of --dry-run / --apply; a scope; --manifest and --only-ids exclusive", () => {
  assert.deepEqual(parseCliArgs(["--dry-run", "--manifest", "m.tsv"]), {
    apply: false, allowProd: false, chamber: null, onlyIds: null, manifest: "m.tsv", limit: null, maxMinutes: null, refetch: false, pass: null,
  });
  assert.deepEqual(parseCliArgs(["--apply", "--allow-prod", "--chamber", "house", "--limit", "100", "--max-minutes", "45"]), {
    apply: true, allowProd: true, chamber: "House", onlyIds: null, manifest: null, limit: 100, maxMinutes: 45, refetch: false, pass: null,
  });
  assert.deepEqual((parseCliArgs(["--apply", "--only-ids", "2025-house-003, senate-119-2-00114", "--refetch"]) as { onlyIds: string[] }).onlyIds,
    ["2025-house-003", "senate-119-2-00114"]);
  assert.ok("error" in parseCliArgs(["--apply"]), "no scope");
  assert.ok("error" in parseCliArgs(["--chamber", "house"]), "neither mode");
  assert.ok("error" in parseCliArgs(["--apply", "--dry-run", "--chamber", "house"]), "both modes");
  assert.ok("error" in parseCliArgs(["--apply", "--chamber", "both"]));
  assert.ok("error" in parseCliArgs(["--apply", "--manifest", "m.tsv", "--only-ids", "x"]));
  assert.ok("error" in parseCliArgs(["--apply", "--chamber", "house", "--limit", "0"]));
  assert.ok("error" in parseCliArgs(["--apply", "--manifest", "--limit", "5"]), "a flag is not a value");
});

// ---------------------------------------------------------------------------
// A named pass (FIX-1481, cc-352 A1–A5)
// ---------------------------------------------------------------------------

test("parseCliArgs --pass: a name parses; a bad name, a missing value, and --refetch with --pass are refused", () => {
  const ok = parseCliArgs(["--apply", "--chamber", "house", "--pass", "former-members", "--limit", "30"]);
  assert.ok(!("error" in ok));
  assert.equal((ok as CliArgs).pass, "former-members");
  assert.equal((ok as CliArgs).refetch, false);
  assert.equal((parseCliArgs(["--dry-run", "--chamber", "house", "--pass", "a"]) as CliArgs).pass, "a", "one character");
  assert.equal((parseCliArgs(["--dry-run", "--chamber", "house", "--pass", "x".repeat(40)]) as CliArgs).pass, "x".repeat(40), "forty");
  for (const bad of ["Former", "-x", "a_b", "a b", "x".repeat(41), "", "été"]) {
    assert.ok("error" in parseCliArgs(["--dry-run", "--chamber", "house", "--pass", bad]), `bad name ${JSON.stringify(bad)}`);
  }
  assert.ok("error" in parseCliArgs(["--dry-run", "--chamber", "house", "--pass"]), "no value");
  assert.ok("error" in parseCliArgs(["--dry-run", "--chamber", "house", "--pass", "--limit", "5"]), "a flag is not a value");
  const both = parseCliArgs(["--apply", "--chamber", "house", "--pass", "p", "--refetch"]);
  assert.ok("error" in both);
  assert.match((both as { error: string }).error, /--refetch and --pass/);
  assert.equal((parseCliArgs(["--apply", "--chamber", "house", "--refetch"]) as CliArgs).refetch, true, "--refetch alone keeps its meaning");
  assert.equal(PASS_RE.source, "^[a-z0-9][a-z0-9-]{0,39}$");
});

/** Four rows of one pipeline: two with no pass (today's shape), one of pass `a`, one of pass `b`. */
const PASS_ROWS: DoneRow[] = [
  { done: { "2021-house-###": "3-5" }, has_pass: false, pass: null },
  { done: { "2021-house-###": "9", "senate-119-2-#####": "114" }, has_pass: false, pass: null },
  { done: { "2021-house-###": "3-4,20" }, has_pass: true, pass: "a" },
  { done: { "2022-house-###": "1" }, has_pass: true, pass: "b" },
];

/** A client serving `rows` to readDone's statement, as the database would (only rows with `done`). */
function doneClient(rows: readonly DoneRow[]): Client {
  return {
    async query(sql: string) {
      assert.match(sql, /metadata \? 'done'/);
      return { rows, rowCount: rows.length };
    },
  } as unknown as Client;
}

/** The pre-cc-352 readDone, verbatim but for the pipeline parameter: the union over every row. */
async function readDoneBefore(client: Client, pipeline = "congress_votes_reread"): Promise<Set<string>> {
  const rows = (await client.query<{ done: unknown }>(
    `SELECT metadata -> 'done' AS done FROM public.data_sync_log WHERE pipeline = $1 AND metadata ? 'done'`, [pipeline],
  )).rows;
  const out = new Set<string>();
  for (const r of rows) for (const id of decodeDone(r.done)) out.add(id);
  return out;
}

const sorted = (s: Set<string>) => [...s].sort();

test("readDone: no pass reads the rows with no pass; a pass reads its own; an unknown pass reads nothing", async () => {
  const c = doneClient(PASS_ROWS);
  assert.deepEqual(sorted(await readDone(c)), ["2021-house-003", "2021-house-004", "2021-house-005", "2021-house-009", "senate-119-2-00114"]);
  assert.deepEqual(sorted(await readDone(c, "a")), ["2021-house-003", "2021-house-004", "2021-house-020"]);
  assert.deepEqual(sorted(await readDone(c, "b")), ["2022-house-001"]);
  assert.deepEqual(sorted(await readDone(c, "former-members")), [], "an unknown pass starts from nothing");
  // A row whose pass key is present but null is not a pass-less row (A1 keys on the key).
  assert.equal(rowInPass({ done: {}, has_pass: true, pass: null }, null), false);
});

test("readDone with no pass equals the pre-cc-352 function on today's rows (none carries a pass)", async () => {
  const today = PASS_ROWS.filter((r) => !r.has_pass);
  const c = doneClient(today);
  assert.deepEqual(sorted(await readDone(c)), sorted(await readDoneBefore(c)));
  assert.ok((await readDone(c)).size > 0);
});

test("A2: the heartbeat's one UPDATE writes done and the pass together; runMetadata carries both; no pass writes no key", () => {
  const s = { done: ["2021-house-003", "2021-house-004"], rows_inserted: 7 };
  const q = heartbeatQuery("log-1", s, "former-members");
  assert.equal((q.text.match(/UPDATE/g) ?? []).length, 1, "one statement");
  assert.match(q.text, /'done', \$2::jsonb/);
  assert.match(q.text, /\|\| \$5::jsonb/);
  assert.deepEqual(JSON.parse(String(q.values[1])), { "2021-house-###": "3-4" });
  assert.deepEqual(JSON.parse(String(q.values[4])), { pass: "former-members" });
  assert.deepEqual(JSON.parse(String(heartbeatQuery("log-1", s, null).values[4])), {}, "no pass, no key");

  const run = { ...runSummaryFor(s.done), rows_inserted: 7 };
  const scope = { manifest: null, onlyIds: null, chamber: "House" as const };
  const withPass = runMetadata(run, scope, { limit: 30, maxMinutes: null, refetch: false, pass: "former-members" });
  assert.equal(withPass["pass"], "former-members");
  assert.deepEqual(withPass["done"], { "2021-house-###": "3-4" });
  const without = runMetadata(run, scope, { limit: 30, maxMinutes: null, refetch: false, pass: null });
  assert.ok(!("pass" in without), "a run with no pass writes no pass key");
  assert.deepEqual(passKey(null), {});
});

/** A RunSummary with only `done` set, as runMetadata reads it. */
function runSummaryFor(done: string[]): RunSummary {
  return {
    stop: "done", stop_detail: null, selected: done.length, rolls_read: done.length, rolls_changed: 0,
    rows_to_insert: 0, rows_inserted: 0, duplicates: 0, unmatched: new Map(), cast_disagreements: 0,
    disagreement_rolls: [], skipped: [], failures: [],
    house: { gets: 0, blocked_retries: 0, failed: 0, stop: null, stop_detail: null },
    senate: { gets: 0, blocked_retries: 0, failed: 0, stop: null, stop_detail: null },
    db_ms_total: 0, db_ms_max: 0, done, lines: [], remaining: 0, elapsed_ms: 0,
  };
}

test("FIX-948 (cc-367): the sync row carries the Senate key when the run was handed one, and nothing when not", () => {
  const scope = { manifest: null, onlyIds: null, chamber: "Senate" as const };
  const args = { limit: 20, maxMinutes: null, refetch: false, pass: null };
  const tally = newSenateTally(nameRun("feeds: Failed to fetch legislators-current.json: 503"));
  tally.unresolved.set("S419/mullin:OK", { why: "no_row", rolls: 3 });
  const meta = runMetadata({ ...runSummaryFor([]), senate_key: tally }, scope, args);
  assert.equal(meta["senate_key"], "name");
  assert.match(String(meta["senate_key_reason"]), /503/);
  assert.deepEqual(meta["senate_unresolved"], [{ member: "S419/mullin:OK", why: "no_row", rolls: 3 }]);
  assert.ok(!("senate_key" in runMetadata(runSummaryFor([]), scope, args)), "a House-only run writes no Senate key");
});

test("A5: votes-reread.yml declares an optional pass input and passes --pass only when it is set", () => {
  const yml = readFileSync(join(__dirname, "../../../../../.github/workflows/votes-reread.yml"), "utf8");
  const input = /\n {6}pass:\n((?: {8}.*\n)+)/.exec(yml);
  assert.ok(input, "a pass input");
  assert.match(input[1]!, /required: false/);
  assert.match(input[1]!, /default: ""/);
  assert.match(yml, /PASS: +\$\{\{ inputs\.pass \}\}/);
  assert.match(yml, /if \[ -n "\$PASS" \]; then args\+=\(--pass "\$PASS"\); fi/);
  assert.equal((yml.match(/--pass/g) ?? []).length, 1, "--pass appears once, inside the guard");
  assert.ok(!/^\s+schedule:/m.test(yml), "still workflow_dispatch only");
});

// ---------------------------------------------------------------------------
// The runner's stops — a fake client
// ---------------------------------------------------------------------------

/** A client that serves STORED_SQL from `stored`, records every INSERT, and answers anything else empty. */
function fakeClient(stored: Record<string, StoredVote[]>) {
  const inserts: Array<{ roll: string; rows: number }> = [];
  const statements: string[] = [];
  const client = {
    async query(sql: string, params?: unknown[]) {
      statements.push(sql.trim().split(/\s+/).slice(0, 2).join(" "));
      if (sql.includes("FROM public.votes WHERE roll_call_id = $1")) return { rows: stored[String(params![0])] ?? [], rowCount: 0 };
      if (sql.trim().startsWith("INSERT INTO public.votes")) {
        const rows = JSON.parse(String(params![0])) as Array<{ roll_call_id: string }>;
        inserts.push({ roll: rows[0]!.roll_call_id, rows: rows.length });
        return { rows: [], rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { client: client as unknown as Client, inserts, statements };
}

function houseXml(members: Array<[string, string]>): string {
  return `<?xml version="1.0"?><rollcall-vote><vote-metadata><legis-num>H R 1</legis-num></vote-metadata><vote-data>` +
    members.map(([id, v]) => `<recorded-vote><legislator name-id="${id}">${id}</legislator><vote>${v}</vote></recorded-vote>`).join("") +
    `</vote-data></rollcall-vote>`;
}

const houseRolls = ["2026-house-160", "2026-house-161", "2026-house-162", "2026-house-163"];
const urlOf = (id: string) => `https://clerk.house.gov/evs/2026/roll${id.slice(-3)}.xml`;
const storedFor = (id: string) => [storedRow("o1", "yes", { source_url: urlOf(id) })];
const allStored = Object.fromEntries(houseRolls.map((id) => [id, storedFor(id)]));
const maps = { officialMap: new Map([["A1", "o1"], ["A2", "o2"], ["A3", "o3"]]), senatorByNameState: new Map<string, string>() };
const targets: Target[] = houseRolls.map((roll_call_id) => ({ roll_call_id, chamber: "House" }));
const notHeld = async () => ({ held: false, reason: null });
const DAY = () => new Date("2026-11-28T09:00:00Z");

function runOpts(client: Client, over: Partial<RunOptions> = {}): RunOptions {
  return {
    client, maps, apply: true, targets, limit: null, maxMinutes: null, isHeld: notHeld, now: DAY,
    sleep: async () => undefined, log: () => undefined,
    fetch: async () => houseXml([["A1", "Yea"], ["A2", "Nay"], ["A3", "Yea"]]),
    ...over,
  };
}

test("runner: each roll inserts its missing members in its own transaction; the done list is what finished", async () => {
  const { client, inserts, statements } = fakeClient(allStored);
  const s = await runReread(runOpts(client));
  assert.equal(s.stop, "done");
  assert.deepEqual(inserts, houseRolls.map((roll) => ({ roll, rows: 2 })));
  assert.deepEqual([s.rolls_read, s.rolls_changed, s.rows_inserted, s.remaining], [4, 4, 8, 0]);
  assert.deepEqual(s.done, houseRolls);
  assert.equal(statements.filter((x) => x === "BEGIN").length, 4, "one transaction a roll");
  assert.ok(!statements.some((x) => /^(UPDATE|DELETE)/.test(x)), "no UPDATE or DELETE");
  assert.match(summaryLine(s, true), /inserted=8 of 8/);
});

test("runner: a dry run reads and plans, and sends no INSERT", async () => {
  const { client, inserts, statements } = fakeClient(allStored);
  const s = await runReread(runOpts(client, { apply: false }));
  assert.deepEqual(inserts, []);
  assert.ok(!statements.includes("BEGIN"));
  assert.deepEqual([s.rows_to_insert, s.rows_inserted, s.rolls_changed], [8, 0, 4]);
});

test("runner: three fetch failures in a row stop that host for the run; the rolls left are remaining", async () => {
  const { client, inserts } = fakeClient(allStored);
  const s = await runReread(runOpts(client, { fetch: async (u) => { throw new Error(`HTTP 503 Service Unavailable — ${u}`); } }));
  assert.equal(s.house.stop, "failures");
  assert.equal(s.house.gets, 3, "the fourth roll is never asked for");
  assert.deepEqual([inserts.length, s.done.length, s.remaining, s.failures.length], [0, 0, 4, 3]);
});

test("runner: a 403 still blocked after the retries stops the host at once", async () => {
  const { client } = fakeClient(allStored);
  const waits: number[] = [];
  const s = await runReread(runOpts(client, {
    sleep: async (ms) => { waits.push(ms); },
    fetch: async (u) => { throw new Error(`HTTP 403 Forbidden — ${u}`); },
  }));
  assert.equal(s.house.stop, "blocked");
  assert.deepEqual([s.house.gets, s.house.blocked_retries], [3, 2], "one GET and the two retries, then nothing");
  assert.ok(waits.includes(30_000) && waits.includes(120_000));
});

test("runner: a held session stops the run before the next roll; --limit stops it after that many", async () => {
  {
    const { client, inserts } = fakeClient(allStored);
    let n = 0;
    const s = await runReread(runOpts(client, { isHeld: async () => ({ held: ++n > 2, reason: "cc-999 supervised" }) }));
    assert.equal(s.stop, "held");
    assert.equal(inserts.length, 2);
    assert.equal(s.remaining, 2);
  }
  {
    const { client, inserts } = fakeClient(allStored);
    const s = await runReread(runOpts(client, { limit: 3 }));
    assert.equal(s.stop, "limit");
    assert.equal(inserts.length, 3);
  }
});

test("runner: a body that is not a roll is a failure, not a done roll", async () => {
  const { client } = fakeClient(allStored);
  let n = 0;
  const s = await runReread(runOpts(client, {
    fetch: async () => (++n === 2 ? "<html>error</html>" : houseXml([["A1", "Yea"], ["A2", "Nay"]])),
  }));
  assert.equal(s.stop, "done");
  assert.deepEqual(s.done, ["2026-house-160", "2026-house-162", "2026-house-163"]);
  assert.equal(s.failures[0]!.roll, "2026-house-161");
});

test("FIX-1552: --chamber senate takes the short rolls of every Congress the nightly lists", async () => {
  const asked: unknown[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      assert.match(sql, /vr\.congress = ANY\(\$1::int\[\]\)/);
      asked.push(params[0]);
      return { rows: [{ roll_call_id: "senate-119-2-00116" }] };
    },
  } as unknown as Client;
  const scope = { manifest: null, onlyIds: null, chamber: "Senate" as const };
  for (const at of ["2026-12-27T21:00:00Z", "2027-01-03T21:00:00Z", "2027-03-10T21:00:00Z"]) {
    assert.deepEqual(await selectTargets(client, scope, undefined, new Date(at)), [{ roll_call_id: "senate-119-2-00116", chamber: "Senate" }]);
  }
  assert.deepEqual(asked, [[119], [120, 119], [120]]);
});

test("FIX-1552: an unmatched member is named on a listed Congress's roll and only counted on an older one", async () => {
  const ids = ["2024-house-160", "2026-house-160", "2027-house-010"];
  const { client } = fakeClient(Object.fromEntries(ids.map((id) => [id, storedFor(id)])));
  const lines: string[] = [];
  await runReread(runOpts(client, {
    apply: false, now: () => new Date("2027-02-01T09:00:00Z"), log: (l) => lines.push(l),
    targets: ids.map((roll_call_id) => ({ roll_call_id, chamber: "House" as const })),
    fetch: async () => houseXml([["A1", "Yea"], ["A2", "Nay"], ["Z9", "Yea"]]),
  }));
  assert.deepEqual(
    ids.map((id) => lines.find((l) => l.includes(`${id}:`))!.includes("[Z9]")),
    [false, true, true],
    lines.join("\n"),
  );
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const SAVEPOINT_TX: TxControl = {
  begin: async (c) => { await c.query("SAVEPOINT votes_reread_roll"); },
  commit: async (c) => { await c.query("RELEASE SAVEPOINT votes_reread_roll"); },
  rollback: async (c) => { await c.query("ROLLBACK TO SAVEPOINT votes_reread_roll"); },
};

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

test("clone: readDone's statement — no pass equal to the old function on today's rows; the pass rows apart", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    // On the clone's live rows (a named pass may have run there since): the pass-less cursor never reads more than the old one.
    const live = await readDone(c);
    const before = await readDoneBefore(c);
    assert.ok([...live].every((id) => before.has(id)));
    await c.query("BEGIN");
    try {
      const P = "cc352_readdone_fixture";
      // Today's rows: none carries a pass. The old function and the pass-less cursor agree on them.
      for (const r of PASS_ROWS.filter((x) => !x.has_pass)) {
        await c.query(
          `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
           VALUES ($1, 'complete', now(), now(), jsonb_build_object('done', $2::jsonb))`,
          [P, JSON.stringify(r.done)],
        );
      }
      assert.deepEqual(sorted(await readDone(c, null, P)), sorted(await readDoneBefore(c, P)));
      assert.equal((await readDone(c, null, P)).size, 5);
      for (const r of PASS_ROWS.filter((x) => x.has_pass)) {
        await c.query(
          `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
           VALUES ($1, 'complete', now(), now(), jsonb_build_object('done', $2::jsonb) || $3::jsonb)`,
          [P, JSON.stringify(r.done), JSON.stringify(r.has_pass ? { pass: r.pass } : {})],
        );
      }
      // A row with no done is never read, whatever its pass.
      await c.query(`INSERT INTO public.data_sync_log (pipeline, status, started_at, metadata) VALUES ($1, 'running', now(), '{"pass": "a"}'::jsonb)`, [P]);
      assert.deepEqual(sorted(await readDone(c, null, P)), ["2021-house-003", "2021-house-004", "2021-house-005", "2021-house-009", "senate-119-2-00114"]);
      assert.deepEqual(sorted(await readDone(c, "a", P)), ["2021-house-003", "2021-house-004", "2021-house-020"]);
      assert.deepEqual(sorted(await readDone(c, "zzz", P)), []);

      // A2 on the real statement: a running row with no done gets done and its pass in one UPDATE.
      const id: string = (await c.query(
        `INSERT INTO public.data_sync_log (pipeline, status, started_at) VALUES ($1, 'running', now()) RETURNING id`, [P],
      )).rows[0].id;
      const hb = heartbeatQuery(id, { done: ["2021-house-007", "2021-house-008"], rows_inserted: 3 }, "former-members");
      assert.equal((await c.query(hb.text, hb.values)).rowCount, 1);
      const m = (await c.query(`SELECT metadata FROM public.data_sync_log WHERE id = $1`, [id])).rows[0].metadata;
      assert.deepEqual([m.pass, m.done, m.done_count, m.rows_inserted], ["former-members", { "2021-house-###": "7-8" }, 2, 3]);
      assert.ok(m.heartbeat_at);
      const hbNone = heartbeatQuery(id, { done: ["2021-house-007"], rows_inserted: 1 }, null);
      await c.query(`UPDATE public.data_sync_log SET metadata = '{}'::jsonb WHERE id = $1`, [id]);
      await c.query(hbNone.text, hbNone.values);
      const m2 = (await c.query(`SELECT metadata FROM public.data_sync_log WHERE id = $1`, [id])).rows[0].metadata;
      assert.ok(!("pass" in m2), "no pass, no key");
      assert.deepEqual(m2.done, { "2021-house-###": "7" });
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});

const CLONE_ROLL = "2021-house-449";
const FILE_CAST: Record<string, string> = { yes: "Yea", no: "Nay", not_voting: "Not Voting", present: "Present" };

test("clone: re-reading a stored roll twice inserts its missing rows once and nothing the second time; no stored row changes", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      const storedBefore = (await c.query<{ id: string; xmin: string; updated_at: string; official_id: string; vote: string; bioguide: string | null }>(
        `SELECT v.id, v.xmin::text AS xmin, v.updated_at::text AS updated_at, v.official_id, v.vote,
                o.source_ids ->> 'congress_gov' AS bioguide
           FROM public.votes v LEFT JOIN public.officials o ON o.id = v.official_id
          WHERE v.roll_call_id = $1 ORDER BY v.id`, [CLONE_ROLL],
      )).rows;
      if (storedBefore.length === 0) { t.skip(`${CLONE_ROLL} is not stored on this clone`); return; }
      const officials = (await c.query<{ id: string; source_ids: Record<string, string> | null }>(
        `SELECT id, source_ids FROM public.officials WHERE source_ids ? 'congress_gov'`,
      )).rows;
      const officialMap = buildBioguideMap(officials).map;
      // Only stored members the map resolves back to the stored official can sit in the file.
      const inFile = storedBefore.filter((r) => r.bioguide && officialMap.get(r.bioguide) === r.official_id);
      assert.equal(inFile.length, storedBefore.length, "every stored member of the roll resolves back to its own row");
      const storedIds = new Set(storedBefore.map((r) => r.official_id));
      const missing = [...officialMap].filter(([, id]) => !storedIds.has(id)).sort(([a], [b]) => a.localeCompare(b)).slice(0, 5);
      assert.equal(missing.length, 5);

      const head = fixture("clerk-house-2021-449-passage.xml").split("<vote-data>")[0]!;
      const recorded: Array<[string, string]> = [
        ...inFile.map((r) => [r.bioguide!, FILE_CAST[r.vote]!] as [string, string]),
        ...missing.map(([b]) => [b, "Yea"] as [string, string]),
        ["Z999901", "Nay"], ["Z999902", "Not Voting"],
      ];
      const body = `${head}<vote-data>` +
        recorded.map(([id, v]) => `<recorded-vote><legislator name-id="${id}">${id}</legislator><vote>${v}</vote></recorded-vote>`).join("") +
        `</vote-data></rollcall-vote>`;
      const calls: string[] = [];
      const o: RunOptions = {
        client: c, maps: { officialMap, senatorByNameState: new Map() }, apply: true,
        targets: [{ roll_call_id: CLONE_ROLL, chamber: "House" }], limit: null, maxMinutes: null,
        isHeld: notHeld, tx: SAVEPOINT_TX, now: DAY, sleep: async () => undefined, log: () => undefined,
        fetch: async (u) => { calls.push(u); return body; },
      };

      const first = await runReread(o);
      assert.equal(first.stop, "done", first.stop_detail ?? "");
      assert.deepEqual(calls, ["https://clerk.house.gov/evs/2021/roll449.xml"], "the stored source_url");
      assert.deepEqual([first.rows_inserted, first.rolls_changed, first.unmatched.size, first.cast_disagreements],
        [5, 1, 2, 0]);
      assert.deepEqual(first.done, [CLONE_ROLL]);

      const proto = (await c.query(
        `SELECT bill_proposal_id, voted_at, vote_question, session, chamber, source_url, metadata FROM public.votes WHERE id = $1`,
        [storedBefore[0]!.id],
      )).rows[0];
      const added = (await c.query(
        `SELECT v.official_id, v.vote, v.bill_proposal_id, v.voted_at, v.vote_question, v.session, v.chamber, v.source_url, v.metadata,
                v.primary_source IS NOT DISTINCT FROM p.primary_source
                  AND v.primary_source_url IS NOT DISTINCT FROM p.primary_source_url AS source_from_proposal
           FROM public.votes v JOIN public.proposals p ON p.id = v.bill_proposal_id
          WHERE v.roll_call_id = $1 AND NOT (v.official_id = ANY ($2::uuid[]))`,
        [CLONE_ROLL, [...storedIds]],
      )).rows;
      assert.deepEqual(added.map((r) => r.official_id).sort(), missing.map(([, id]) => id).sort());
      for (const r of added) {
        assert.equal(r.vote, "yes", "the cast from the file");
        assert.deepEqual(
          [r.bill_proposal_id, r.voted_at.getTime(), r.vote_question, r.session, r.chamber, r.source_url, r.metadata],
          [proto.bill_proposal_id, proto.voted_at.getTime(), proto.vote_question, proto.session, proto.chamber, proto.source_url, proto.metadata],
          "every roll-level field from the stored rows",
        );
        assert.equal(r.source_from_proposal, true, "primary_source from the parent proposal");
      }

      const second = await runReread(o);
      assert.deepEqual([second.rows_inserted, second.rolls_changed, second.rows_to_insert], [0, 0, 0], "nothing the second time");

      const storedAfter = (await c.query<{ id: string; xmin: string; updated_at: string }>(
        `SELECT id, xmin::text AS xmin, updated_at::text AS updated_at FROM public.votes WHERE id = ANY ($1::uuid[]) ORDER BY id`,
        [storedBefore.map((r) => r.id)],
      )).rows;
      assert.deepEqual(storedAfter, storedBefore.map(({ id, xmin, updated_at }) => ({ id, xmin, updated_at })), "no stored row changed");
      const total = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.votes WHERE roll_call_id = $1`, [CLONE_ROLL])).rows[0]!.n;
      assert.equal(total, storedBefore.length + 5);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});

test("clone: FIX-1552 — the Senate scope's SQL reads one Congress or two, and two is the first plus the other's", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("SET default_transaction_read_only = on");
    const scope = { manifest: null, onlyIds: null, chamber: "Senate" as const };
    const at = async (iso: string) => (await selectTargets(c, scope, undefined, new Date(iso))).map((x) => x.roll_call_id);
    const one = await at("2026-12-27T21:00:00Z");
    const two = await at("2025-02-01T21:00:00Z");
    assert.ok(one.every((id) => id.startsWith("senate-119-")));
    assert.ok(two.every((id) => /^senate-11[89]-/.test(id)));
    assert.deepEqual(two.filter((id) => id.startsWith("senate-119-")), one, "February 2025 lists the 119th and the 118th");
  } finally {
    await c.end();
  }
});
