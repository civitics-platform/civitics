/**
 * FIX-1464 (cc-344 Item 2, cc-349 Item 1) — promote-former-members: the CLI,
 * the manifest's format and database refusals, the dry run's statements, the
 * read-back rule, and the writes.
 *
 * Pure: `--apply` without `--manifest` is refused; a manifest whose `# db:`
 * names another database is refused; a rendered manifest reads back through
 * `readManifest` with its header intact; `--apply` and `--verify` refuse a
 * manifest of another format or of none (cc-344's) before any statement, and
 * through `runCli` an old format, another database and a missing file before
 * the claim (cc-350 L8); the
 * dry run, on a recording client, issues no statement against
 * `financial_relationships` without `--with-cycle-donations` and reads no
 * promotion population; `--verify` fails on an applied row still `candidate`.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), every case inside one BEGIN … ROLLBACK with
 * the script's writes in SAVEPOINTs: an adopt writes exactly F4's fields and
 * leaves `fec_candidate_id` and every other `source_ids` / `metadata` key; a
 * stub minted from the 2026 file for a 2026 election is written `former`,
 * inactive, with the last chamber's `role_title` (R3′); a guard miss (the
 * stub already carries a bioguide; its live id moved) writes nothing and is
 * counted; an insert makes one row and a second attempt none. cc-426 H4: the
 * role line runs in the adopt's transaction, its provenance reads back, a moved
 * role is `role_moved`, and format 3 is refused before the claim.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/scripts/promote-former-members.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Client } from "pg";
import {
  applyEntry,
  applyManifest,
  applyPreflight,
  CLAIMANTS_OF_SQL,
  CYCLE_DONATIONS_FLOOR,
  CYCLE_DONATIONS_SQL,
  dbIdentity,
  feedIdClaimantLines,
  isLocalIdentity,
  PLUM_NOT_FOUND_EVIDENCE,
  renderRoleFix,
  roleFixFailures,
  roleFixOf,
  loadWriteContext,
  manifestRefusal,
  MANIFEST_COLUMNS,
  MANIFEST_FORMAT,
  parseCliArgs,
  parseSiblings,
  PROVENANCE_KEY,
  readBackFailures,
  readReviewedFile,
  releaseFailures,
  releaseKeeper,
  releaseOf,
  renderManifest,
  REVIEWED_FILE,
  reviewedRefusal,
  runApply,
  runCli,
  runDryRun,
  runVerify,
  siblingFailures,
  UPDATED_AT_TEXT,
  type CliArgs,
  type TxControl,
  type WriteContext,
} from "./promote-former-members";
import { readManifest, type ManifestRow } from "./remediation-manifest";
import { parseLegislatorTerms, planFormerMembers, formerMemberSet, type FeedMember } from "../pipelines/congress/former-members";
import { FORMER_REVIEWED_COLUMNS, FORMER_REVIEWED_FORMAT, parseFormerReviewedList, renderReviewedIdentity } from "../pipelines/congress/former-members-reviewed";
import { parsePlumDataset } from "../pipelines/congress/former-members-plum";
import type { FeedOf } from "../pipelines/congress/legislator-ids-report";
import { cloneDsn } from "../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();
const LOCAL_ID = "postgres@127.0.0.1:54322/postgres";

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test("cli: --apply without --manifest is refused; so are two modes at once", () => {
  assert.match((parseCliArgs(["--apply"]) as { error: string }).error, /--apply needs --manifest/);
  assert.match((parseCliArgs(["--verify"]) as { error: string }).error, /--verify needs --manifest/);
  assert.match((parseCliArgs(["--apply", "--dry-run", "--manifest", "m.tsv"]) as { error: string }).error, /pick one/);
  assert.match((parseCliArgs(["--limit", "0"]) as { error: string }).error, /positive integer/);
  const d = parseCliArgs([]);
  assert.ok(!("error" in d));
  assert.equal(d.mode, "dry-run", "the default is the dry run");
  assert.equal(d.withCycleDonations, false, "the cycle-donation read is off by default");
  assert.equal((parseCliArgs(["--with-cycle-donations"]) as CliArgs).withCycleDonations, true);
  const a = parseCliArgs(["--apply", "--manifest", "m.tsv", "--only", "A000001,B000002", "--limit", "3", "--allow-prod"]);
  assert.ok(!("error" in a));
  assert.deepEqual([a.mode, a.manifest, a.only, a.limit, a.allowProd], ["apply", "m.tsv", ["A000001", "B000002"], 3, true]);
});

test("dbIdentity names user, host, port and database, never the password", () => {
  assert.equal(dbIdentity(LOCAL_DSN), LOCAL_ID);
  const prod = dbIdentity("postgresql://postgres.abcdef:s3cr%40t@aws-0-us-west-2.pooler.supabase.com:5432/postgres");
  assert.equal(prod, "postgres.abcdef@aws-0-us-west-2.pooler.supabase.com:5432/postgres");
  assert.ok(!prod.includes("s3cr"));
  assert.ok(isLocalIdentity(LOCAL_ID));
  assert.ok(!isLocalIdentity(prod));
});

const FIXTURE_LISTINGS = parseLegislatorTerms(
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "pipelines", "congress", "__fixtures__", "legislators-former-members.json"), "utf8")),
);

function tmpFile(name: string, text?: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc349-")), name);
  if (text !== undefined) fs.writeFileSync(file, text);
  return file;
}

/** The committed reviewed list's `# reviewed:` value, as a dry run on this tree records it. */
const COMMITTED_REVIEWED = renderReviewedIdentity(readReviewedFile(REVIEWED_FILE).identity);

function fixtureManifestText(db: string, reviewed = COMMITTED_REVIEWED): string {
  const set = formerMemberSet(FIXTURE_LISTINGS, new Set());
  const plan = planFormerMembers(set, FIXTURE_LISTINGS, []);
  return renderManifest(
    {
      db, built_at: "2026-11-28T00:00:00.000Z", historical_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT", historical_etag: null,
      current_last_modified: null, current_etag: null, reviewed, plum_dataset: "not read — no claimant carries a plum_id",
    },
    plan, new Map(set.map((m) => [m.bioguide, m])), new Map(),
  );
}

function fixtureManifest(db: string): string {
  return tmpFile("manifest.tsv", fixtureManifestText(db));
}

/** A client that records every statement and answers from `answer` (no rows by default). */
function recordingClient(answer: (sql: string, params: unknown[]) => unknown[] = () => []): { client: Client; statements: string[] } {
  const statements: string[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      statements.push(sql);
      const rows = answer(sql, params);
      return { rows, rowCount: rows.length };
    },
  };
  return { client: client as unknown as Client, statements };
}

test("a manifest whose header names another database is refused; its own is not", () => {
  const m = readManifest(fixtureManifest(LOCAL_ID));
  assert.ok(!m.header.includes("current_cycle"), "the F5 column is gone");
  assert.deepEqual(m.header, [...MANIFEST_COLUMNS]);
  assert.equal(manifestRefusal(m, LOCAL_ID), null);
  assert.match(manifestRefusal(m, "postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres")!, /was built on postgres@127\.0\.0\.1:54322\/postgres/);
  const noHeader = { ...m, comments: m.comments.filter((l) => !l.startsWith("# db:")) };
  assert.match(manifestRefusal(noHeader, LOCAL_ID)!, /no '# db:' line/);
  // With no claimant rows every member with an id inserts; the classes ride the manifest.
  assert.ok(m.rows.every((r) => r["class"] === "insert" || r["class"] === "hold_cross_bioguide"));
});

/** cc-344's build, verbatim in shape: no `# format:` line, the F5 `current_cycle` column, an F5 adopt. */
const CC344_MANIFEST = [
  "# FIX-1464 former members' officials rows — scripts/promote-former-members.ts (cc-344)",
  `# db: ${LOCAL_ID}`,
  "# built_at: 2026-11-28T21:31:16.146Z",
  "# counts: hold_cross_bioguide=0 hold_multi=0 hold_not_stub=0 hold_office=0 hold_current_candidate=0 adopt=1 insert=0",
  "# current_cycle: 1",
  "# --apply writes adopt and insert rows only; every hold is listed, never written.",
  ["bioguide", "class", "name", "first_name", "last_name", "chamber", "role_title", "state", "district_name", "party", "term_start", "term_end",
    "official_id", "expected_live", "current_cycle", "fec_election_yr", "fec_cycle", "fec_ids", "claimants", "name_collision", "reason"].join("\t"),
  ["F000011", "adopt", "Cyd Cycle", "Cyd", "Cycle", "House", "Representative", "GA", "District 11", "democrat", "2021-01-03", "2025-01-03",
    "00000000-0000-0000-0000-000000000011", "H0GA11011", "yes", "2026", "2026", "H0GA11011", "", "—", ""].join("\t"),
].join("\n") + "\n";

test("E4: --apply and --verify refuse a manifest of another format, and cc-344's (no format line), before any statement", async () => {
  const own = fixtureManifestText(LOCAL_ID);
  assert.ok(own.split("\n").includes(`# format: ${MANIFEST_FORMAT}`), "this build writes its format line");
  const other = tmpFile("other.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: former-members/1"));
  const none = tmpFile("cc344.tsv", CC344_MANIFEST);
  assert.equal(MANIFEST_FORMAT, "former-members/4", "cc-426 H4b");
  assert.match(manifestRefusal(readManifest(other), LOCAL_ID)!, /is format 'former-members\/1'; this build reads format 'former-members\/4' only — run the dry run again/);
  // cc-415 F5: format 2 (cc-349's) is refused too; cc-426 H4b: so is format 3 (cc-415's).
  const two = tmpFile("two.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: former-members/2"));
  assert.match(manifestRefusal(readManifest(two), LOCAL_ID)!, /is format 'former-members\/2'; this build reads format 'former-members\/4' only/);
  const three = tmpFile("three.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: former-members/3"));
  assert.match(manifestRefusal(readManifest(three), LOCAL_ID)!, /is format 'former-members\/3'; this build reads format 'former-members\/4' only/);
  assert.match(manifestRefusal(readManifest(none), LOCAL_ID)!, /of no format \(no '# format:' line\).*run the dry run again/);
  for (const file of [other, none, two, three]) {
    for (const [mode, run] of [["--apply", runApply], ["--verify", runVerify]] as const) {
      const rec = recordingClient();
      const code = await run(parseCliArgs([mode, "--manifest", file]) as CliArgs, rec.client, LOCAL_ID);
      assert.equal(code, 1, `${mode} ${path.basename(file)} is refused`);
      assert.deepEqual(rec.statements, [], `${mode} ${path.basename(file)} issued no statement`);
    }
  }
});

test("cc-350 L8: a refused --apply returns 1 before the claim — an old format, another database, a missing file", async () => {
  const own = fixtureManifestText(LOCAL_ID);
  const cases: Array<[string, string]> = [
    ["an old-format manifest", tmpFile("old.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: former-members/1"))],
    ["a format-3 manifest (cc-426 H4b)", tmpFile("three.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: former-members/3"))],
    ["a manifest for another database", fixtureManifest("postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres")],
    ["a missing file", path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc350-")), "absent.tsv")],
  ];
  for (const [what, file] of cases) {
    const rec = recordingClient();
    let claimed = false;
    const code = await runCli(parseCliArgs(["--apply", "--manifest", file]) as CliArgs, LOCAL_ID, {
      claim: async (run) => { claimed = true; await run(); },
      main: async (a) => { await runApply(a, rec.client, LOCAL_ID); },
    });
    assert.equal(code, 1, `${what} is refused`);
    assert.equal(claimed, false, `${what} never reaches the claim`);
    assert.deepEqual(rec.statements, [], `${what} issues no statement`);
  }
  // Its own manifest passes the refusals and reaches the claim; the dry run and the verify never claim.
  let claims = 0;
  const good = fixtureManifest(LOCAL_ID);
  const count = { claim: async () => { claims++; }, main: async () => undefined };
  assert.equal(await runCli(parseCliArgs(["--apply", "--manifest", good]) as CliArgs, LOCAL_ID, count), 0);
  assert.equal(claims, 1, "an appliable manifest reaches the claim");
  assert.equal(await runCli(parseCliArgs(["--verify", "--manifest", good]) as CliArgs, LOCAL_ID, count), 0);
  assert.equal(await runCli(parseCliArgs(["--out", tmpFile("d.tsv")]) as CliArgs, LOCAL_ID, count), 0);
  assert.equal(claims, 1, "the verify and the dry run take no claim");
});

test("cc-415 F2: --apply refuses a manifest built from another reviewed list, before the claim; --reviewed is the dry run's", async () => {
  assert.match((parseCliArgs(["--apply", "--manifest", "m.tsv", "--reviewed", "x.tsv"]) as { error: string }).error, /--reviewed is the dry run's/);
  assert.match((parseCliArgs(["--verify", "--manifest", "m.tsv", "--reviewed", "x.tsv"]) as { error: string }).error, /--reviewed is the dry run's/);
  assert.match((parseCliArgs(["--plum-facts", "--no-plum-facts"]) as { error: string }).error, /pick one/);
  const d = parseCliArgs(["--reviewed", "scratch.tsv"]) as CliArgs;
  assert.deepEqual([d.reviewed, d.plumFacts], ["scratch.tsv", true]);
  assert.equal((parseCliArgs([]) as CliArgs).reviewed, REVIEWED_FILE, "the committed list by default");
  assert.equal((parseCliArgs(["--no-plum-facts"]) as CliArgs).plumFacts, false);

  const scratch = `scratch.tsv lines=3 sha256=${"a".repeat(64)}`;
  const committedSha = readReviewedFile(REVIEWED_FILE).identity.sha256;
  const fromScratch = readManifest(tmpFile("scratch-built.tsv", fixtureManifestText(LOCAL_ID, scratch)));
  assert.match(reviewedRefusal(fromScratch, committedSha)!, /built from the reviewed list 'scratch\.tsv lines=3 sha256=a{64}'.*run the dry run again/);
  assert.equal(reviewedRefusal(readManifest(fixtureManifest(LOCAL_ID)), committedSha), null, "the committed list's own manifest passes");
  const noLine = { path: "x.tsv", comments: fromScratch.comments.filter((l) => !l.startsWith("# reviewed:")) };
  assert.match(reviewedRefusal(noLine, committedSha)!, /records no reviewed list/);

  const rec = recordingClient();
  let claimed = false;
  const code = await runCli(parseCliArgs(["--apply", "--manifest", fromScratch.path]) as CliArgs, LOCAL_ID, {
    claim: async (run) => { claimed = true; await run(); },
    main: async (a) => { await runApply(a, rec.client, LOCAL_ID); },
  });
  assert.equal(code, 1, "refused");
  assert.equal(claimed, false, "before the claim");
  assert.deepEqual(rec.statements, []);
  assert.equal(await runApply(parseCliArgs(["--apply", "--manifest", fromScratch.path]) as CliArgs, rec.client, LOCAL_ID), 1, "runApply keeps its own refusal");
  assert.deepEqual(rec.statements, []);
});

test("cc-415 F1: --verify reads each sibling's updated_at unchanged", () => {
  const row: ManifestRow = { bioguide: "M001190", class: "adopt", siblings: "aaa|H2OK02083|2026-12-01T00:00:00.000001Z,bbb|H2OK03093|" };
  assert.deepEqual(parseSiblings(row["siblings"]), [
    { id: "aaa", live: "H2OK02083", updated_at: "2026-12-01T00:00:00.000001Z" },
    { id: "bbb", live: "H2OK03093", updated_at: null },
  ]);
  assert.deepEqual(siblingFailures(row, new Map([["aaa", "2026-12-01T00:00:00.000001Z"], ["bbb", null]])), []);
  assert.deepEqual(siblingFailures(row, new Map([["aaa", "2026-12-13T07:00:00.000000Z"], ["bbb", null]])), [
    "M001190: sibling aaa updated_at moved 2026-12-01T00:00:00.000001Z → 2026-12-13T07:00:00.000000Z",
  ]);
  assert.deepEqual(siblingFailures(row, new Map([["aaa", "2026-12-01T00:00:00.000001Z"]])), ["M001190: sibling bbb is gone"]);
  assert.deepEqual(siblingFailures({ bioguide: "X000001", class: "adopt", siblings: "" }, new Map()), [], "no sibling, nothing read");
});

test("cc-415 F3: the dry run prints PLUM's facts for a plum_id claimant and the line to complete; --no-plum-facts reads nothing", async () => {
  const paul = "00000000-0000-0000-0000-000000000006";
  const feed = (listings: FeedMember[]): FeedOf<FeedMember> => ({ listings, ref: { url: "fixture", etag: null, last_modified: "x" } });
  const feeds = async (): Promise<[FeedOf<FeedMember>, FeedOf<FeedMember>]> => [feed(FIXTURE_LISTINGS), feed([])];
  const answer = (sql: string): unknown[] =>
    sql.includes("AS cyc")
      ? [{ id: paul, tier: "candidate", role_title: "Candidate for Representative", is_synthetic: false, source_ids: { fec_candidate_id: "H0FL06006", plum_id: "usplum-1" }, yr: "2024", cyc: "2024", updated_at: "2026-12-01T00:00:00.000000Z" }]
      : [];
  const ds = parsePlumDataset([
    { id: "usplum-1", schema: "Person", properties: { name: ["PAUL PLUM"] } },
    { id: "usplum-pos", schema: "Position", properties: { name: ["DEPUTY ADMINISTRATOR, SMALL BUSINESS ADMINISTRATION"] } },
    { id: "usplum-o", schema: "Occupancy", properties: { holder: ["usplum-1"], post: ["usplum-pos"], status: ["current"], startDate: ["2025-02-01"] } },
  ].map((e) => JSON.stringify(e)).join("\n"), { version: "v-test", last_change: "2026-10-12T11:00:35", updated_at: "2026-12-13T00:12:06" });
  const run = async (extra: string[]): Promise<{ log: string[]; reads: number; m: ReturnType<typeof readManifest>; code: number }> => {
    const out = tmpFile("plum.tsv");
    const log: string[] = [];
    let reads = 0;
    const code = await runDryRun(parseCliArgs(["--out", out, ...extra]) as CliArgs, recordingClient(answer).client, LOCAL_ID, {
      feeds, log: (l) => log.push(l), plum: async () => { reads++; return ds; },
    });
    return { log, reads, m: code === 0 ? readManifest(out) : (null as never), code };
  };
  const on = await run([]);
  assert.equal(on.reads, 1);
  const text = on.log.join("\n");
  assert.match(text, /PLUM facts — us_plum_book version v-test, last_change 2026-10-12T11:00:35/);
  assert.match(text, /F000006 Paul Plum \(House, FL\) — hold_not_stub/);
  assert.match(text, /000006 live H0FL06006 \(a claimant\): usplum-1: PAUL PLUM — DEPUTY ADMINISTRATOR \/ SMALL BUSINESS ADMINISTRATION \(current, from 2025-02-01\)/);
  assert.match(text, /line: <verdict>\tF000006\tH0FL06006\tusplum-1\thttps:\/\/www\.opensanctions\.org\/entities\/usplum-1\/\t<YYYY-MM-DD>\t<note>/);
  const row = on.m.rows.find((r) => r["bioguide"] === "F000006")!;
  assert.deepEqual([row["class"], row["reason"]], ["hold_not_stub", `${paul}: carries a plum_id, not reviewed`]);
  assert.equal(row["plum_facts"], `${paul} H0FL06006: usplum-1: PAUL PLUM — DEPUTY ADMINISTRATOR / SMALL BUSINESS ADMINISTRATION (current, from 2025-02-01)`);
  assert.ok(on.m.comments.includes("# plum_dataset: us_plum_book version v-test, last_change 2026-10-12T11:00:35, updated_at 2026-12-13T00:12:06"));
  assert.ok(on.m.comments.includes(`# reviewed: ${COMMITTED_REVIEWED}`));

  const off = await run(["--no-plum-facts"]);
  assert.equal(off.reads, 0, "--no-plum-facts reads nothing");
  assert.ok(off.m.comments.includes("# plum_dataset: not read (--no-plum-facts)"));

  // F7.4's path: --reviewed <scratch> with a same_person line adopts the pair; that manifest is never appliable.
  const scratch = tmpFile("reviewed.tsv", [
    `# format: ${FORMER_REVIEWED_FORMAT}`, FORMER_REVIEWED_COLUMNS.join("\t"),
    ["same_person", "F000006", "H0FL06006", "usplum-1", "https://www.opensanctions.org/entities/usplum-1/", "2026-12-13", "rehearsal"].join("\t"),
  ].join("\n") + "\n");
  const reviewed = await run(["--reviewed", scratch]);
  const adopted = reviewed.m.rows.find((r) => r["bioguide"] === "F000006")!;
  assert.deepEqual([adopted["class"], adopted["official_id"], adopted["expected_plum"]], ["adopt", paul, "usplum-1"]);
  assert.match(reviewed.log.join("\n"), /\(--reviewed; a manifest built from it is never appliable\)/);
  assert.match(applyPreflight(parseCliArgs(["--apply", "--manifest", reviewed.m.path]) as CliArgs, LOCAL_ID)!, /built from the reviewed list 'reviewed\.tsv lines=1 sha256=/);

  // A malformed list refuses the dry run.
  const broken = tmpFile("broken.tsv", `# format: ${FORMER_REVIEWED_FORMAT}\n${FORMER_REVIEWED_COLUMNS.join("\t")}\nsame_person\tF000006\n`);
  const refused = await run(["--reviewed", broken]);
  assert.equal(refused.code, 1);
  assert.match(refused.log.join("\n"), /REFUSED — the reviewed list: broken\.tsv line 3: 2 cells, not 7/);
});

test("cc-426 H4b: the role_fix cell round-trips, a malformed one throws, and --verify's role-line rule", () => {
  const fix = { from: "Candidate for Senator", to: "Candidate for Representative" };
  assert.equal(renderRoleFix(fix), "Candidate for Senator|Candidate for Representative");
  assert.equal(renderRoleFix(null), "");
  const row: ManifestRow = { bioguide: "L000576", class: "adopt", role_title: "Representative", role_fix: renderRoleFix(fix) };
  assert.deepEqual(roleFixOf(row), fix);
  assert.equal(roleFixOf({ bioguide: "X000001", class: "adopt", role_fix: "" }), null);
  assert.equal(roleFixOf({ bioguide: "X000001", class: "adopt" }), null, "a format-3 row has no cell");
  for (const bad of ["Candidate for Senator", "a|b|c", "|Candidate for Representative", "Candidate for Senator|"]) {
    assert.throws(() => roleFixOf({ bioguide: "X000001", class: "adopt", role_fix: bad }), /is not '<from>\|<to>'/, bad);
  }
  assert.deepEqual(roleFixFailures(row, { role_title: "Representative", role_fix: fix }), []);
  assert.deepEqual(roleFixFailures(row, { role_title: "Representative", role_fix: null }), [`L000576: provenance role_fix null ≠ ${JSON.stringify(fix)}`]);
  assert.deepEqual(roleFixFailures(row, { role_title: "Representative", role_fix: { ...fix, to: "Candidate for Senator" } }).length, 1);
  assert.deepEqual(roleFixFailures(row, { role_title: "Candidate for Representative", role_fix: fix }), ["L000576: role_title 'Candidate for Representative' ≠ 'Representative'"]);
  assert.deepEqual(roleFixFailures(row, null), ["L000576: no row to read the role line's provenance from"]);
  assert.deepEqual(roleFixFailures({ bioguide: "X000001", class: "adopt" }, null), [], "no role line, nothing read");
  // The manifest carries the cell (format 4's column), and it reads back through readManifest.
  assert.ok(MANIFEST_COLUMNS.includes("role_fix"));
});

test("cc-426 H4c, H5: the dry run prints each role line with the feed's ids and their claimants; a plum_id the file lacks gets no evidence URL", async () => {
  const paul = "00000000-0000-0000-0000-000000000006";
  const other = "00000000-0000-0000-0000-0000000000f6";
  const feed = (listings: FeedMember[]): FeedOf<FeedMember> => ({ listings, ref: { url: "fixture", etag: null, last_modified: "x" } });
  const feeds = async (): Promise<[FeedOf<FeedMember>, FeedOf<FeedMember>]> => [feed(FIXTURE_LISTINGS), feed([])];
  // Paul Plum's stub in Long's shape: 'Candidate for Senator' on his listed House id, with a plum_id;
  // another row whose live id is a Senate id the feed does not list, carrying the House id only as a legacy fec_id.
  const answer = (sql: string): unknown[] =>
    sql.includes("AS cyc")
      ? [
          { id: paul, tier: "candidate", role_title: "Candidate for Senator", is_synthetic: false, source_ids: { fec_candidate_id: "H0FL06006", plum_id: "usplum-gone" }, yr: "2022", cyc: "2024", updated_at: "2026-07-26T11:10:46.000000Z" },
          { id: other, tier: "candidate", role_title: "Candidate for Senator", is_synthetic: false, source_ids: { fec_candidate_id: "S2FL00999", fec_id: "H0FL06006" }, yr: "2022", cyc: "2022", updated_at: "2026-07-26T11:10:46.000000Z" },
        ]
      : [];
  const ds = parsePlumDataset("", { version: "v-test" });
  const run = async (extra: string[]): Promise<{ log: string; m: ReturnType<typeof readManifest> }> => {
    const out = tmpFile("h4.tsv");
    const log: string[] = [];
    const code = await runDryRun(parseCliArgs(["--out", out, ...extra]) as CliArgs, recordingClient(answer).client, LOCAL_ID, {
      feeds, log: (l) => log.push(l), plum: async () => ds,
    });
    assert.equal(code, 0);
    return { log: log.join("\n"), m: readManifest(out) };
  };
  const plain = await run([]);
  assert.match(plain.log, /000006 live H0FL06006 \(a claimant\): usplum-gone: not in the dataset \(v-test\)/);
  assert.ok(plain.log.includes(`line: <verdict>\tF000006\tH0FL06006\tusplum-gone\t${PLUM_NOT_FOUND_EVIDENCE}\t<YYYY-MM-DD>\t<note>`), "H5: no opensanctions URL for an id the file lacks");
  assert.ok(!plain.log.includes("opensanctions.org/entities/usplum-gone"));
  assert.throws(() => parseFormerReviewedList([`# format: ${FORMER_REVIEWED_FORMAT}`, FORMER_REVIEWED_COLUMNS.join("\t"),
    ["same_person", "F000006", "H0FL06006", "usplum-gone", PLUM_NOT_FOUND_EVIDENCE, "2026-12-16", "n"].join("\t")].join("\n")), /is not one token/,
  "the placeholder cannot be pasted unread");
  const unreviewed = plain.m.rows.find((r) => r["bioguide"] === "F000006")!;
  assert.deepEqual([unreviewed["class"], unreviewed["role_fix"]], ["hold_not_stub", ""], "not reviewed: the earlier check wins, no role line");
  assert.match(plain.log, /role line \(H4: .*\): 0/);

  const scratch = tmpFile("reviewed.tsv", [
    `# format: ${FORMER_REVIEWED_FORMAT}`, FORMER_REVIEWED_COLUMNS.join("\t"),
    ["same_person", "F000006", "H0FL06006", "usplum-gone", "https://example.org/official-page", "2026-12-16", "rehearsal"].join("\t"),
  ].join("\n") + "\n");
  const reviewed = await run(["--reviewed", scratch]);
  const row = reviewed.m.rows.find((r) => r["bioguide"] === "F000006")!;
  assert.deepEqual([row["class"], row["official_id"], row["expected_plum"], row["role_fix"]],
    ["adopt", paul, "usplum-gone", "Candidate for Senator|Candidate for Representative"]);
  assert.match(reviewed.log, /role line \(H4: .*\): 1/);
  assert.ok(reviewed.log.includes(`F000006 Paul Plum (House, FL) — ${paul} role 'Candidate for Senator' → 'Candidate for Representative', live H0FL06006, adopt`));
  assert.ok(reviewed.log.includes(`feed id H0FL06006: claimed by ${paul} (candidate, 'Candidate for Senator', live H0FL06006)`), "fec_id is not a claim: the other row is not named");
  assert.deepEqual(feedIdClaimantLines({ fec: ["S9ZZ00001"] }, []), ["feed id S9ZZ00001: no row claims it"]);
});

test("cc-415 F4: the release's cells, its keeper, and --verify's release rule", () => {
  const son = "00000000-0000-0000-0000-00000000b001";
  const dad = "00000000-0000-0000-0000-00000000b002";
  const row: ManifestRow = {
    bioguide: "M000639", class: "adopt_after_release", official_id: dad, expected_live: "S6NJ00289",
    release: `${son}:H2NJ13075`, release_bioguide: "M001226", release_live: "H2NJ08232", release_to: "adopted",
  };
  assert.deepEqual(releaseOf(row), { official_id: son, fec_id: "H2NJ13075", bioguide: "M001226", live: "H2NJ08232", to: "adopted" });
  assert.equal(releaseKeeper(row), dad, "adopted: the adopted row keeps it");
  assert.equal(releaseKeeper({ ...row, release_to: "kept:abc" }), "abc");
  assert.equal(releaseKeeper({ ...row, release_to: "elsewhere" }), null);
  assert.equal(releaseOf({ ...row, release: "" }), null);
  const good = { row: { bioguide: "M001226", live: "H2NJ08232", source_ids: { congress_gov: "M001226", fec_candidate_id: "H2NJ08232" } }, claimants: [dad] };
  assert.deepEqual(releaseFailures(row, good), []);
  assert.deepEqual(releaseFailures(row, { ...good, row: { ...good.row, source_ids: { ...good.row.source_ids, prior_fec_candidate_ids: ["H2NJ13075"] } } }), [
    `M000639: the releasing row ${son} still claims H2NJ13075`,
  ]);
  assert.deepEqual(releaseFailures(row, { ...good, row: { ...good.row, live: "H2NJ99999" } }), ["M000639: the releasing row's live id H2NJ99999 ≠ H2NJ08232"]);
  assert.deepEqual(releaseFailures(row, { ...good, claimants: [] }), [`M000639: H2NJ13075 is claimed by no row, not ${dad} alone`]);
  assert.deepEqual(releaseFailures(row, { ...good, claimants: [dad, son] }), [`M000639: H2NJ13075 is claimed by ${dad}, ${son}, not ${dad} alone`]);
  assert.deepEqual(releaseFailures(row, { row: null, claimants: [dad] }), [`M000639: the releasing row ${son} is gone`]);
  assert.deepEqual(releaseFailures({ bioguide: "X000001", class: "adopt" }, { row: null, claimants: [] }), [], "no release, nothing read");
  // --verify's one rule holds for both adopt classes.
  assert.deepEqual(readBackFailures(row, [{ id: dad, tier: "former", is_active: false, live: "S6NJ00289" }]), []);
  assert.deepEqual(readBackFailures(row, [{ id: son, tier: "former", is_active: false, live: "S6NJ00289" }]), [`M000639: carried by ${son}, not the stub ${dad}`]);
});

test("E5: --verify fails on an applied row still candidate; one rule for adopt and insert", async () => {
  const stubId = "00000000-0000-0000-0000-000000000011";
  const adopt: ManifestRow = { bioguide: "F000011", class: "adopt", official_id: stubId, expected_live: "H0GA11011" };
  const good = { id: stubId, tier: "former", is_active: false, live: "H0GA11011" };
  assert.deepEqual(readBackFailures(adopt, [good]), []);
  assert.deepEqual(readBackFailures(adopt, [{ ...good, tier: "candidate", is_active: true }]), ["F000011: candidate/active, not former/inactive"]);
  assert.deepEqual(readBackFailures(adopt, [{ ...good, live: "H0GA99999" }]), ["F000011: fec_candidate_id H0GA99999 ≠ H0GA11011"]);
  assert.deepEqual(readBackFailures(adopt, [{ ...good, id: "other" }]), [`F000011: carried by other, not the stub ${stubId}`]);
  assert.deepEqual(readBackFailures(adopt, [good, { ...good, id: "x" }]), ["F000011: 2 rows carry it"]);
  assert.deepEqual(readBackFailures(adopt, []), ["F000011: no row carries it (not applied?)"]);
  const insert: ManifestRow = { bioguide: "F000002", class: "insert", official_id: "", expected_live: "" };
  assert.deepEqual(readBackFailures(insert, [{ id: "new", tier: "former", is_active: false, live: null }]), []);
  assert.deepEqual(readBackFailures(insert, [{ id: "new", tier: "former", is_active: false, live: "H0CA02002" }]), ["F000002: fec_candidate_id H0CA02002 ≠ (none)"]);

  // Through the mode: the fixture manifest's insert F000002, read back still candidate.
  const file = fixtureManifest(LOCAL_ID);
  const answer = (tier: string, active: boolean) => (sql: string, params: unknown[]): unknown[] => {
    if (sql.includes("SELECT id::text, source_ids FROM public.officials")) return [{ id: "new", source_ids: { congress_gov: "F000002" } }];
    if (sql.includes("source_ids->>'congress_gov' = $1") && params[0] === "F000002") return [{ id: "new", tier, is_active: active, live: null }];
    return [];
  };
  const args = parseCliArgs(["--verify", "--manifest", file, "--only", "F000002"]) as CliArgs;
  assert.equal(await runVerify(args, recordingClient(answer("candidate", true)).client, LOCAL_ID), 1, "a candidate read-back fails");
  assert.equal(await runVerify(args, recordingClient(answer("former", false)).client, LOCAL_ID), 0, "a former, inactive read-back holds");
});

test("E2, E3: the dry run reads no promotion population, and touches financial_relationships only under --with-cycle-donations", async () => {
  const stubId = "00000000-0000-0000-0000-000000000011";
  const feed = (listings: FeedMember[]): FeedOf<FeedMember> => ({ listings, ref: { url: "fixture", etag: null, last_modified: "Thu, 24 Sep 2026 10:21:30 GMT" } });
  const feeds = async (): Promise<[FeedOf<FeedMember>, FeedOf<FeedMember>]> => [feed(FIXTURE_LISTINGS), feed([])];
  // Cyd Cycle's own stub, minted from the 2026 file for a 2026 election.
  const answer = (sql: string): unknown[] => {
    if (sql.includes("AS cyc")) {
      return [{ id: stubId, tier: "candidate", role_title: "Candidate for Representative", is_synthetic: false, source_ids: { fec_candidate_id: "H0GA11011" }, yr: "2026", cyc: "2026" }];
    }
    if (sql.includes("financial_relationships")) return [{ id: stubId, n: 3 }];
    return [];
  };
  const run = async (extra: string[]): Promise<{ statements: string[]; m: ReturnType<typeof readManifest> }> => {
    const out = tmpFile("dry.tsv");
    const rec = recordingClient(answer);
    const code = await runDryRun(parseCliArgs(["--out", out, ...extra]) as CliArgs, rec.client, LOCAL_ID, { feeds, log: () => undefined });
    assert.equal(code, 0);
    return { statements: rec.statements, m: readManifest(out) };
  };

  const plain = await run([]);
  assert.deepEqual(plain.statements.filter((s) => s.includes("financial_relationships")), [], "no statement against financial_relationships");
  assert.deepEqual(plain.statements.filter((s) => s.includes("public.jurisdictions") || s.includes("tier = 'candidate'")), [], "no promotion population");
  assert.equal(manifestRefusal(plain.m, LOCAL_ID), null, "the dry run's own manifest is appliable");
  assert.ok(plain.m.comments.includes("# current_cycle_donations: not read — the column is empty; --with-cycle-donations fills it"));
  const cyd = plain.m.rows.find((r) => r["bioguide"] === "F000011")!;
  assert.deepEqual([cyd["class"], cyd["official_id"], cyd["fec_election_yr"], cyd["fec_cycle"], cyd["current_cycle_donations"]], ["adopt", stubId, "2026", "2026", ""]);
  assert.ok(!("current_cycle" in cyd));

  const flagged = await run(["--with-cycle-donations"]);
  assert.deepEqual(flagged.statements.filter((s) => s.includes("financial_relationships")), [CYCLE_DONATIONS_SQL], "exactly the one read");
  assert.deepEqual(flagged.statements.filter((s) => !s.includes("financial_relationships")), plain.statements, "and nothing else differs");
  assert.ok(flagged.m.comments.includes(`# current_cycle_donations: each adopt stub's donation rows of cycle ${CYCLE_DONATIONS_FLOOR} or later (--with-cycle-donations)`));
  assert.equal(flagged.m.rows.find((r) => r["bioguide"] === "F000011")!["current_cycle_donations"], "3");
  assert.equal(flagged.m.rows.find((r) => r["bioguide"] === "F000002")!["current_cycle_donations"], "", "an insert names no stub");
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const SAVEPOINT_TX: TxControl = {
  begin: async (c) => { await c.query("SAVEPOINT former_member"); },
  commit: async (c) => { await c.query("RELEASE SAVEPOINT former_member"); },
  rollback: async (c) => { await c.query("ROLLBACK TO SAVEPOINT former_member"); },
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

/** A synthetic candidate stub, as fec_bulk_cn mints one (`cycle` is the cn{yy} file, when given). */
async function insertStub(
  c: Client, ctx: WriteContext, live: string, yr: number, cycle: number | null = null, role = "Candidate for Representative",
): Promise<string> {
  const r = await c.query<{ id: string }>(
    `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids, metadata)
     VALUES ('ZZTEST STUBNAME', 'ZZTEST', 'STUBNAME', $5, $1::uuid, 'candidate', true,
             jsonb_build_object('fec_candidate_id', $2::text, 'fec_bulk_cn', 'keep-me'),
             jsonb_build_object('fec_election_yr', $3::int, 'state', 'TX', 'source', 'fec_bulk_cn')
               || CASE WHEN $4::int IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('cycle', $4::int) END)
     RETURNING id::text`,
    [ctx.federalId, live, yr, cycle, role],
  );
  return r.rows[0]!.id;
}

function adoptRow(bioguide: string, id: string, live: string): ManifestRow {
  return {
    bioguide, class: "adopt", name: "Zed Q. Testmember", first_name: "Zed", last_name: "Testmember",
    chamber: "House", role_title: "Representative", state: "TX", district_name: "District 7", party: "democrat",
    term_start: "2021-01-03", term_end: "2023-01-03", official_id: id, expected_live: live,
    fec_election_yr: "2022", fec_cycle: "", current_cycle_donations: "", fec_ids: live, claimants: "", name_collision: "", reason: "",
  };
}

async function ctxOf(c: Client): Promise<WriteContext> {
  return loadWriteContext(c, { fix: "FIX-1464", at: "2026-11-28T00:00:00.000Z", feed_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT", manifest: "test.tsv" });
}

async function inRollback(c: Client, fn: () => Promise<void>): Promise<void> {
  await c.query("BEGIN");
  try {
    await fn();
  } finally {
    await c.query("ROLLBACK");
  }
}

test("clone: an adopt writes exactly F4's fields and keeps fec_candidate_id and every other source_ids / metadata key", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const id = await insertStub(c, ctx, "H9ZZ99001", 2022);
      const before = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      const o = await applyEntry(c, adoptRow("Z990001", id, "H9ZZ99001"), ctx, SAVEPOINT_TX);
      assert.deepEqual(o, { kind: "adopted", id });
      const after = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual(after.source_ids, { ...before.source_ids, congress_gov: "Z990001" }, "a merge: every old key kept");
      assert.equal(after.source_ids.fec_candidate_id, "H9ZZ99001");
      const { [PROVENANCE_KEY]: prov, ...restMeta } = after.metadata;
      assert.deepEqual(restMeta, before.metadata, "every metadata key kept");
      assert.deepEqual(prov, {
        fix: "FIX-1464", at: "2026-11-28T00:00:00.000Z", feed_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT",
        manifest: "test.tsv", mode: "adopt", stub_role_title: "Candidate for Representative",
      });
      assert.deepEqual(
        [after.tier, after.is_active, after.role_title, after.governing_body_id, after.jurisdiction_id, after.district_name, after.party],
        ["former", false, "Representative", ctx.houseId, ctx.stateIds.get("TX"), "District 7", "democrat"],
      );
      assert.deepEqual([after.full_name, after.first_name, after.last_name], ["Zed Q. Testmember", "Zed", "Testmember"]);
      assert.deepEqual(
        [after.term_start.toISOString().slice(0, 10), after.term_end.toISOString().slice(0, 10), after.website_url],
        ["2021-01-03", "2023-01-03", "https://www.congress.gov/member/Z990001"],
      );
      // Nothing else moved: compare every column but the written ones and updated_at.
      const written = new Set(["source_ids", "metadata", "tier", "is_active", "role_title", "governing_body_id", "jurisdiction_id",
        "district_name", "party", "full_name", "first_name", "last_name", "term_start", "term_end", "website_url", "updated_at",
        "primary_source", "primary_source_url", "primary_source_last_seen_at"]);
      for (const k of Object.keys(before)) if (!written.has(k)) assert.deepEqual(after[k], before[k], `column ${k} unchanged`);
      const xsr = (await c.query(`SELECT entity_type, entity_id::text, source_url FROM public.external_source_refs WHERE source = 'congress_gov' AND external_id = 'Z990001'`)).rows;
      assert.deepEqual(xsr, [{ entity_type: "official", entity_id: id, source_url: "https://www.congress.gov/member/Z990001" }]);
      assert.equal(after.primary_source, "congress_gov", "the refresh ran: congress_gov outranks fec");

      const again = await applyEntry(c, adoptRow("Z990001", id, "H9ZZ99001"), ctx, SAVEPOINT_TX);
      assert.deepEqual(again, { kind: "already_applied", id }, "a resumed run counts it, writes nothing");
    });
  } finally {
    await c.end();
  }
});

test("clone: R3′ — a stub minted from the 2026 file for a 2026 election is written former, inactive, with the last chamber's role_title", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const id = await insertStub(c, ctx, "S9ZZ99002", 2026, 2026, "Candidate for Senator");
      const before = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual([before.tier, before.is_active, before.metadata.fec_election_yr, before.metadata.cycle], ["candidate", true, 2026, 2026]);
      const row: ManifestRow = {
        ...adoptRow("Z990002", id, "S9ZZ99002"), chamber: "Senate", role_title: "Senator", district_name: "",
        term_start: "2019-01-03", term_end: "2025-01-03", fec_election_yr: "2026", fec_cycle: "2026",
      };
      const o = await applyEntry(c, row, ctx, SAVEPOINT_TX);
      assert.deepEqual(o, { kind: "adopted", id });
      const after = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual(
        [after.tier, after.is_active, after.role_title, after.governing_body_id, after.jurisdiction_id, after.district_name],
        ["former", false, "Senator", ctx.senateId, ctx.stateIds.get("TX"), null],
      );
      assert.deepEqual([after.full_name, after.first_name, after.last_name], ["Zed Q. Testmember", "Zed", "Testmember"], "the dataset's name");
      assert.deepEqual(after.source_ids, { ...before.source_ids, congress_gov: "Z990002" });
      assert.equal(after.source_ids.fec_candidate_id, "S9ZZ99002", "the FEC slots are untouched");
      assert.deepEqual([after.metadata.fec_election_yr, after.metadata.cycle], [2026, 2026], "the year and cycle are kept, not read");
      assert.equal(after.metadata[PROVENANCE_KEY].mode, "adopt");
      assert.equal(after.metadata[PROVENANCE_KEY].stub_role_title, "Candidate for Senator");
      assert.deepEqual(readBackFailures(row, [{ id, tier: after.tier, is_active: after.is_active, live: after.source_ids.fec_candidate_id }]), [], "--verify's rule holds");
    });
  } finally {
    await c.end();
  }
});

test("clone: a guard miss writes nothing and is counted — the stub carries a bioguide; its live id moved", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const bound = await insertStub(c, ctx, "H9ZZ99003", 2022);
      await c.query(`UPDATE public.officials SET source_ids = source_ids || '{"congress_gov":"Z990099"}' WHERE id = $1`, [bound]);
      const moved = await insertStub(c, ctx, "H9ZZ99004", 2022);
      const snap = async (): Promise<unknown[]> =>
        (await c.query(`SELECT id, xmin::text, source_ids, tier FROM public.officials WHERE id = ANY ($1::uuid[]) ORDER BY id`, [[bound, moved]])).rows;
      const before = await snap();
      const r = await applyManifest({
        client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined,
        rows: [adoptRow("Z990003", bound, "H9ZZ99003"), adoptRow("Z990004", moved, "H9ZZ99999")],
      });
      assert.deepEqual([r.adopted, r.refused, r.already_applied], [0, 2, 0]);
      assert.deepEqual(r.refused_named, [
        { bioguide: "Z990003", reason: "carries_bioguide Z990099" },
        { bioguide: "Z990004", reason: "live_id_moved H9ZZ99004" },
      ]);
      assert.deepEqual(await snap(), before, "neither row was written");
    });
  } finally {
    await c.end();
  }
});

test("clone: cc-415 F2 — an adopt asserts the plum_id it read: a stub plum-book linked after the dry run is refused; a reviewed one is adopted", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const late = await insertStub(c, ctx, "H9ZZ99007", 2022);
      await c.query(`UPDATE public.officials SET source_ids = source_ids || '{"plum_id":"usplum-late"}' WHERE id = $1`, [late]);
      const reviewed = await insertStub(c, ctx, "H9ZZ99008", 2022);
      await c.query(`UPDATE public.officials SET source_ids = source_ids || '{"plum_id":"usplum-seen"}' WHERE id = $1`, [reviewed]);
      const before = (await c.query(`SELECT xmin::text FROM public.officials WHERE id = $1`, [late])).rows[0];
      const r = await applyManifest({
        client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined,
        rows: [adoptRow("Z990007", late, "H9ZZ99007"), { ...adoptRow("Z990008", reviewed, "H9ZZ99008"), expected_plum: "usplum-seen" }],
      });
      assert.deepEqual([r.adopted, r.refused], [1, 1]);
      assert.deepEqual(r.refused_named, [{ bioguide: "Z990007", reason: "plum_id_moved usplum-late" }]);
      assert.deepEqual((await c.query(`SELECT xmin::text FROM public.officials WHERE id = $1`, [late])).rows[0], before, "the refused stub was not written");
      const got = (await c.query(`SELECT tier, source_ids FROM public.officials WHERE id = $1`, [reviewed])).rows[0];
      assert.equal(got.tier, "former");
      assert.deepEqual([got.source_ids.congress_gov, got.source_ids.plum_id], ["Z990008", "usplum-seen"], "the plum_id is kept");
    });
  } finally {
    await c.end();
  }
});

test("clone: cc-426 H4a — the role line and the adopt in one transaction; the provenance reads back; a resumed run is already_applied; a moved role or a missed adopt writes neither", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const fix = { from: "Candidate for Senator", to: "Candidate for Representative" };
      // Long's shape on a synthetic row: 'Candidate for Senator' on a House id, with a plum_id, inactive.
      const id = await insertStub(c, ctx, "H9ZZ99014", 2022, 2024, "Candidate for Senator");
      await c.query(`UPDATE public.officials SET is_active = false, source_ids = source_ids || '{"plum_id":"usplum-long"}' WHERE id = $1`, [id]);
      const row: ManifestRow = { ...adoptRow("Z990014", id, "H9ZZ99014"), expected_plum: "usplum-long", role_fix: renderRoleFix(fix) };
      const r = await applyManifest({ client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined, rows: [row] });
      assert.deepEqual([r.adopted, r.refused], [1, 0]);
      assert.deepEqual(r.role_fixed_named, [{ bioguide: "Z990014", official_id: id, ...fix }]);
      const after = (await c.query(`SELECT tier, is_active, role_title, source_ids, metadata FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual(
        [after.tier, after.is_active, after.role_title, after.source_ids.congress_gov, after.source_ids.fec_candidate_id, after.source_ids.plum_id],
        ["former", false, "Representative", "Z990014", "H9ZZ99014", "usplum-long"],
      );
      const prov = after.metadata[PROVENANCE_KEY];
      assert.deepEqual(prov.role_fix, fix, "the provenance carries the pair");
      assert.equal(prov.stub_role_title, "Candidate for Representative", "the adopt read the corrected role: the role line ran first, in its transaction");
      assert.equal(prov.mode, "adopt");
      const got = (await c.query(
        `SELECT role_title, metadata->'${PROVENANCE_KEY}'->'role_fix' AS role_fix FROM public.officials WHERE source_ids->>'congress_gov' = 'Z990014'`,
      )).rows;
      assert.deepEqual(roleFixFailures(row, got[0]), [], "--verify's role-line rule holds");
      assert.deepEqual(await applyEntry(c, row, ctx, SAVEPOINT_TX), { kind: "already_applied", id }, "a resumed run");

      const snap = async (ids: string[]): Promise<unknown[]> =>
        (await c.query(`SELECT id, xmin::text, role_title, tier, source_ids FROM public.officials WHERE id = ANY ($1::uuid[]) ORDER BY id`, [ids])).rows;
      // A role moved after the dry run: refused role_moved, neither statement written.
      const moved = await insertStub(c, ctx, "H9ZZ99015", 2022, 2024, "Candidate for Senator");
      await c.query(`UPDATE public.officials SET role_title = 'Candidate for President' WHERE id = $1`, [moved]);
      const movedBefore = await snap([moved]);
      // The adopt misses after the role line wrote (another row carries the bioguide): the role line rolls back with it.
      const missed = await insertStub(c, ctx, "H9ZZ99016", 2022, 2024, "Candidate for Senator");
      const holder = await insertStub(c, ctx, "H9ZZ99017", 2022);
      await c.query(`UPDATE public.officials SET source_ids = source_ids || '{"congress_gov":"Z990016"}' WHERE id = $1`, [holder]);
      const missedBefore = await snap([missed]);
      const refused = await applyManifest({
        client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined,
        rows: [
          { ...adoptRow("Z990015", moved, "H9ZZ99015"), role_fix: renderRoleFix(fix) },
          { ...adoptRow("Z990016", missed, "H9ZZ99016"), role_fix: renderRoleFix(fix) },
        ],
      });
      assert.deepEqual([refused.adopted, refused.refused, refused.role_fixed_named], [0, 2, []]);
      assert.deepEqual(refused.refused_named, [
        { bioguide: "Z990015", reason: "role_moved Candidate for President" },
        { bioguide: "Z990016", reason: `bioguide_elsewhere ${holder}` },
      ]);
      assert.deepEqual(await snap([moved]), movedBefore, "the moved row: neither statement written");
      assert.deepEqual(await snap([missed]), missedBefore, "the missed adopt: the role line rolled back with it");
      // An insert or a hold never carries a role line.
      await assert.rejects(applyEntry(c, { ...row, class: "insert" }, ctx, SAVEPOINT_TX), /is insert and carries a role_fix/);
    });
  } finally {
    await c.end();
  }
});

test("clone: cc-415 F1 — an R2′ adopt writes the adopted row only; the sibling's updated_at does not move and --verify's sibling rule holds", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      // The sibling's updated_at is set in the past so a write inside this transaction would show (now() is the tx start).
      const sibling = await insertStub(c, ctx, "H9ZZ99009", 2022);
      await c.query(`UPDATE public.officials SET updated_at = '2026-01-01T00:00:00Z' WHERE id = $1`, [sibling]);
      const primary = await insertStub(c, ctx, "S9ZZ99009", 2026, 2026, "Candidate for Senator");
      const read = async (): Promise<{ updated_at: string; xmin: string }> =>
        (await c.query(`SELECT ${UPDATED_AT_TEXT} AS updated_at, xmin::text FROM public.officials WHERE id = $1`, [sibling])).rows[0];
      const before = await read();
      const row: ManifestRow = {
        ...adoptRow("Z990009", primary, "S9ZZ99009"), chamber: "Senate", role_title: "Senator", district_name: "",
        siblings: `${sibling}|H9ZZ99009|${before.updated_at}`,
      };
      assert.deepEqual(await applyEntry(c, row, ctx, SAVEPOINT_TX), { kind: "adopted", id: primary });
      const after = await read();
      assert.deepEqual(after, before, "the sibling was not written");
      assert.deepEqual(siblingFailures(row, new Map([[sibling, after.updated_at]])), []);
      const sib = (await c.query(`SELECT tier, is_active, source_ids FROM public.officials WHERE id = $1`, [sibling])).rows[0];
      assert.deepEqual([sib.tier, sib.is_active, sib.source_ids.congress_gov], ["candidate", true, undefined], "it stays a campaign record");
    });
  } finally {
    await c.end();
  }
});

test("clone: cc-415 F4 — a release, then the adopt, in one transaction; a second run is already_applied; a moved releasing row refuses and writes nothing", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      // The son's elected row holds the father's House id as a prior id (prod's FIX-1480 shape, synthetic ids).
      const son = await insertStub(c, ctx, "H9ZZ99010", 2026);
      await c.query(
        `UPDATE public.officials SET tier = 'elected', role_title = 'Representative',
                source_ids = source_ids || '{"congress_gov":"Z990010","prior_fec_candidate_ids":["H9ZZ99011"]}' WHERE id = $1`, [son],
      );
      const dad = await insertStub(c, ctx, "S9ZZ99011", 2024, null, "Candidate for Senator");
      const sonBefore = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [son])).rows[0];
      const row: ManifestRow = {
        ...adoptRow("Z990011", dad, "S9ZZ99011"), class: "adopt_after_release", chamber: "Senate", role_title: "Senator", district_name: "",
        release: `${son}:H9ZZ99011`, release_bioguide: "Z990010", release_live: "H9ZZ99010", release_to: "adopted",
      };
      const r = await applyManifest({ client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined, rows: [row] });
      assert.deepEqual([r.adopted, r.refused], [1, 0]);
      assert.deepEqual(r.released_named, [{ bioguide: "Z990011", from: son, fec_id: "H9ZZ99011", to: "adopted" }]);
      const sonAfter = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [son])).rows[0];
      const { prior_fec_candidate_ids: gone, ...sonKept } = sonBefore.source_ids;
      assert.deepEqual(gone, ["H9ZZ99011"]);
      assert.deepEqual(sonAfter.source_ids, sonKept, "only the id came off; an emptied array is dropped; the live id and bioguide stay");
      assert.deepEqual([sonAfter.tier, sonAfter.is_active, sonAfter.full_name], [sonBefore.tier, sonBefore.is_active, sonBefore.full_name]);
      const dadAfter = (await c.query(`SELECT tier, is_active, source_ids, metadata FROM public.officials WHERE id = $1`, [dad])).rows[0];
      assert.deepEqual([dadAfter.tier, dadAfter.is_active, dadAfter.source_ids.congress_gov, dadAfter.source_ids.fec_candidate_id], ["former", false, "Z990011", "S9ZZ99011"]);
      assert.deepEqual(dadAfter.source_ids.prior_fec_candidate_ids, ["H9ZZ99011"], "the released id is the father's prior id");
      assert.deepEqual(dadAfter.metadata[PROVENANCE_KEY].released, { from: son, fec_id: "H9ZZ99011", to: "adopted" });
      assert.equal(dadAfter.metadata[PROVENANCE_KEY].mode, "adopt_after_release");
      const claimants = (await c.query<{ id: string }>(CLAIMANTS_OF_SQL, ["H9ZZ99011"])).rows.map((x) => x.id);
      assert.deepEqual(claimants, [dad], "the id keeps exactly one claimant");
      assert.deepEqual(releaseFailures(row, { row: { bioguide: sonAfter.source_ids.congress_gov, live: sonAfter.source_ids.fec_candidate_id, source_ids: sonAfter.source_ids }, claimants }), []);
      assert.deepEqual(await applyEntry(c, row, ctx, SAVEPOINT_TX), { kind: "already_applied", id: dad }, "a resumed run");

      // A releasing row whose live id moved since the dry run: refused, and neither row is written.
      const son2 = await insertStub(c, ctx, "H9ZZ99012", 2026);
      await c.query(`UPDATE public.officials SET tier = 'elected', source_ids = source_ids || '{"congress_gov":"Z990012","prior_fec_candidate_ids":["H9ZZ99013"]}' WHERE id = $1`, [son2]);
      const dad2 = await insertStub(c, ctx, "S9ZZ99013", 2024, null, "Candidate for Senator");
      const snap = async (): Promise<unknown[]> =>
        (await c.query(`SELECT id, xmin::text FROM public.officials WHERE id = ANY ($1::uuid[]) ORDER BY id`, [[son2, dad2]])).rows;
      const before = await snap();
      const moved = await applyEntry(c, {
        ...row, bioguide: "Z990013", official_id: dad2, expected_live: "S9ZZ99013",
        release: `${son2}:H9ZZ99013`, release_bioguide: "Z990012", release_live: "H9ZZ99099",
      }, ctx, SAVEPOINT_TX);
      assert.deepEqual(moved, { kind: "refused", reason: "release_live_moved H9ZZ99012" });
      assert.deepEqual(await snap(), before, "neither row was written");
    });
  } finally {
    await c.end();
  }
});

test("clone: an insert makes one row, and a second attempt none", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const row: ManifestRow = {
        ...adoptRow("Z990005", "", ""), class: "insert", chamber: "Senate", role_title: "Senator", district_name: "", fec_ids: "S9ZZ99005",
      };
      const first = await applyEntry(c, row, ctx, SAVEPOINT_TX);
      assert.equal(first.kind, "inserted");
      const second = await applyEntry(c, row, ctx, SAVEPOINT_TX);
      assert.equal(second.kind, "already_applied");
      const rows = (await c.query(`SELECT * FROM public.officials WHERE source_ids->>'congress_gov' = 'Z990005'`)).rows;
      assert.equal(rows.length, 1);
      const r = rows[0];
      assert.deepEqual(
        [r.tier, r.is_active, r.is_verified, r.role_title, r.governing_body_id, r.jurisdiction_id, r.district_name, r.party, r.source_ids],
        ["former", false, false, "Senator", ctx.senateId, ctx.stateIds.get("TX"), null, "democrat", { congress_gov: "Z990005" }],
      );
      assert.equal(r.metadata[PROVENANCE_KEY].mode, "insert");
      // A claimant that appears after the dry run refuses the insert.
      const stub = await insertStub(c, ctx, "S9ZZ99006", 2022);
      const late = await applyEntry(c, { ...row, bioguide: "Z990006", fec_ids: "S9ZZ99006" }, ctx, SAVEPOINT_TX);
      assert.deepEqual(late, { kind: "refused", reason: "claimant_appeared: a row now claims one of the member's ids" });
      assert.ok(stub);
    });
  } finally {
    await c.end();
  }
});
