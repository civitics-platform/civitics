/**
 * FIX-1475 (cc-350 Item 3, L7, L9) — link-official-persons: the CLI, the
 * manifest, the order of the refusals and the claim, the dry run's statements,
 * the read-backs, the candidates, and the writes.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/scripts/link-official-persons.test.ts
 *
 * Pure: the CLI's modes; a rendered manifest reads back and passes its own
 * refusal while another database and another format do not; on a recording
 * client the dry run issues SET and SELECT only and takes no claim; a refused
 * `--apply` (an old format, another database, a missing file) returns 1 with
 * no statement and never reaches the claim; the read-back rule; the candidates
 * list leaves linked rows and pre-2001 members out.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case inside one BEGIN … ROLLBACK with
 * the migration's file applied (a second application on a clone that holds
 * the tables since cc-354) and the script's writes in SAVEPOINTs: K1 for a real
 * member with a sibling (Wicker) and K2 for the vice president; `--verify`'s
 * four invariants hold; a second plan writes nothing. And a
 * promote_candidate_to_elected() call on a linked pair, run as service_role,
 * returns what it returns on the same pair unlinked, and its delete dissolves
 * the person.
 *
 * cc-361 (format 2): a format-1 manifest is refused by `--apply` and
 * `--verify`; a retired link's row in the file; its read-back by ref; on the
 * clone, two merge shells (array and scalar) link and read back, and the
 * guard's two new refusals (`retired_moved`, `primary_released`) fire under
 * the person's lock.
 *
 * cc-377 (format 3): formats 1 and 2 are refused; a malformed reviewed list
 * exits 1 before any statement and before the claim; the manifest's `row_key`
 * and `source` columns and its `# reviewed …` lines; the candidates leave out
 * a pair a line names and a row a key links now; ROWS_SQL's four arrays. On
 * the clone: the president's seed row and stub, and Zeldin's EPA rows, apply
 * and read back; a reviewed link whose key moved to a second row is refused.
 *
 * The clone keeps the linker's own rows since cc-354's rehearsal. Each clone
 * case sets them aside inside its transaction (`DELETE FROM public.people`,
 * the links cascade), so it plans from empty tables as cc-350's did, and the
 * ROLLBACK puts them back: nothing is left behind and nothing is lost.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Client } from "pg";
import {
  applyPersonLinks,
  buildPlan,
  candidatePairs,
  filterCandidates,
  isRetiredRow,
  keyHoldersSql,
  loadReviewedList,
  MANIFEST_COLUMNS,
  MANIFEST_FORMAT,
  manifestRefusal,
  parseCliArgs,
  readBackFailure,
  renderManifest,
  runApply,
  runCli,
  runDryRun,
  runVerify,
  rowsSqlParams,
  REVIEWED_FILE,
  type CliArgs,
  type Feeds,
  type ManifestHeader,
} from "./link-official-persons";
import { readManifest } from "./remediation-manifest";
import type { TxControl } from "./promote-former-members";
import { parseExecutive, parseReviewedList, planPersonLinks, type PersonRow } from "../pipelines/congress/person-links";
import type { FeedMember } from "../pipelines/congress/former-members";
import { cloneDsn } from "../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();
const LOCAL_ID = "postgres@127.0.0.1:54322/postgres";
const MIGRATION_FILE = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations", "20261202001000_fix1475_people_official_person_links.sql");

function member(bioguide: string, fec: string[], full: string, end = "2025-01-03"): FeedMember {
  return {
    bioguide, first: full.split(" ")[0]!, last: full.split(" ").slice(-1)[0]!, full, fec, lis: null,
    terms: [{ type: "sen", start: "2019-01-03", end, state: "MS", district: null, party: "Republican" }],
  };
}

const EXEC = parseExecutive([
  { id: { fec: ["P80001571"] }, terms: [{ type: "prez", start: "2025-01-20", end: "2029-01-20" }] },
  { id: { bioguide: "V000137", fec: ["S2OH00436"] }, terms: [{ type: "viceprez", start: "2025-01-20", end: "2029-01-20" }] },
]);

function feedsOf(current: FeedMember[], historical: FeedMember[] = []): () => Promise<Feeds> {
  const ref = { url: "fixture", etag: null, last_modified: "Thu, 24 Sep 2026 10:21:30 GMT" };
  return async () => ({ current: { listings: current, ref }, historical: { listings: historical, ref }, executive: { listings: EXEC, ref } });
}

function tmpFile(name: string, text?: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc350-")), name);
  if (text !== undefined) fs.writeFileSync(file, text);
  return file;
}

const HEADER = (db: string): ManifestHeader => ({
  db, built_at: "2026-11-29T00:00:00.000Z", current_last_modified: null, historical_last_modified: null,
  executive_last_modified: null, executive_etag: null, tables: "present",
});

function fixturePlan() {
  return planPersonLinks({
    feeds: [{ file: "legislators-current.json", listings: [member("W000437", ["H4MS01078", "S8MS00196"], "Roger F. Wicker")] }],
    executive: EXEC,
    rows: [
      { id: "00000000-0000-0000-0000-00000000000a", tier: "elected", role_title: "Senator", full_name: "Roger F. Wicker", term_start: null, source_ids: { congress_gov: "W000437", fec_candidate_id: "H4MS01078" } },
      { id: "00000000-0000-0000-0000-00000000000b", tier: "candidate", role_title: "Candidate for Senator", full_name: "Roger Wicker", term_start: null, source_ids: { fec_candidate_id: "S8MS00196" } },
    ],
    links: [],
    people: [],
  });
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

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test("cli: four modes; --apply and --verify need --manifest; two modes at once are refused", () => {
  assert.match((parseCliArgs(["--apply"]) as { error: string }).error, /--apply needs --manifest/);
  assert.match((parseCliArgs(["--verify"]) as { error: string }).error, /--verify needs --manifest/);
  assert.match((parseCliArgs(["--apply", "--candidates", "c.tsv", "--manifest", "m.tsv"]) as { error: string }).error, /pick one/);
  assert.match((parseCliArgs(["--candidates"]) as { error: string }).error, /--candidates needs a path/);
  const d = parseCliArgs([]) as CliArgs;
  assert.deepEqual([d.mode, d.out, d.allowProd], ["dry-run", "person-links-manifest.tsv", false]);
  assert.equal((parseCliArgs(["--candidates", "c.tsv"]) as CliArgs).mode, "candidates");
  const a = parseCliArgs(["--apply", "--manifest", "m.tsv", "--only", "W000437,V000137", "--allow-prod"]) as CliArgs;
  assert.deepEqual([a.mode, a.manifest, a.only, a.allowProd], ["apply", "m.tsv", ["W000437", "V000137"], true]);
});

test("a rendered manifest reads back whole; another database and another format are refused", () => {
  const text = renderManifest(HEADER(LOCAL_ID), fixturePlan());
  const m = readManifest(tmpFile("m.tsv", text));
  assert.deepEqual(m.header, [...MANIFEST_COLUMNS]);
  assert.equal(MANIFEST_FORMAT, "person-links/3");
  assert.ok(m.comments.includes(`# format: ${MANIFEST_FORMAT}`));
  assert.equal(manifestRefusal(m, LOCAL_ID), null);
  assert.match(manifestRefusal(m, "postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres")!, /was built on postgres@127\.0\.0\.1:54322\/postgres/);
  for (const v of ["1", "2"]) {
    const old = readManifest(tmpFile("old.tsv", text.replace(`# format: ${MANIFEST_FORMAT}`, `# format: person-links/${v}`)));
    assert.match(manifestRefusal(old, LOCAL_ID)!, new RegExp(`is format 'person-links/${v}'; this build reads format 'person-links/3' only`));
  }
  assert.deepEqual(m.rows.map((r) => [r["class"], r["evidence_kind"], r["evidence_ref"], r["claims"], r["retired"]]), [
    ["primary", "primary_bioguide", "W000437", "H4MS01078", ""],
    ["link", "feed_fec_id", "legislators-current.json W000437 id.fec S8MS00196", "S8MS00196", ""],
  ]);
  assert.ok(m.comments.some((c) => c.startsWith("# counts: ") && c.includes(" hold_retired_unheld=0 ")), "the new class is counted");
  assert.ok(m.comments.some((c) => c.startsWith("# counts: ") && c.includes(" hold_reviewed_unresolved=0 hold_reviewed_never=0 ")), "cc-377's two classes are counted");
  assert.ok(m.comments.includes("# retired_links: 0") && m.comments.includes("# mixed_claims: 0"));
  assert.ok(m.comments.includes("# reviewed_lines: link=0 never=0 hold=0") && m.comments.includes("# wikidata_not_own: 0"));
  assert.deepEqual(MANIFEST_COLUMNS.slice(-3), ["row_key", "source", "reason"]);
});

test("format 2: a retired link carries its retired ids and its ref ends 'retired'; isRetiredRow reads it back from the file", () => {
  const plan = planPersonLinks({
    feeds: [{ file: "legislators-current.json", listings: [member("W000437", ["H4MS01078", "S8MS00196"], "Roger F. Wicker")] }],
    executive: EXEC,
    rows: [
      { id: "00000000-0000-0000-0000-00000000000a", tier: "elected", role_title: "Senator", full_name: "Roger F. Wicker", term_start: null, source_ids: { congress_gov: "W000437", fec_candidate_id: "S8MS00196", prior_fec_candidate_ids: ["H4MS01078"] } },
      { id: "00000000-0000-0000-0000-00000000000b", tier: "candidate", role_title: "Candidate for Senator", full_name: "Roger Wicker", term_start: null, source_ids: { merged_fec_candidate_ids: ["S8MS00196"] } },
    ],
    links: [],
    people: [],
  });
  const m = readManifest(tmpFile("r.tsv", renderManifest(HEADER(LOCAL_ID), plan)));
  assert.deepEqual(m.rows.map((r) => [r["class"], r["evidence_ref"], r["claims"], r["retired"], isRetiredRow(r)]), [
    ["primary", "W000437", "H4MS01078,S8MS00196", "", false],
    ["link", "legislators-current.json W000437 id.fec S8MS00196 retired", "", "S8MS00196", true],
  ]);
  assert.ok(m.comments.includes("# retired_links: 1"));
});

const WICKER_ROWS: Array<PersonRow> = [
  { id: "00000000-0000-0000-0000-00000000000a", tier: "elected", role_title: "Senator", full_name: "Roger F. Wicker", term_start: null, source_ids: { congress_gov: "W000437", fec_candidate_id: "H4MS01078" } },
  { id: "00000000-0000-0000-0000-00000000000b", tier: "candidate", role_title: "Candidate for Senator", full_name: "Roger Wicker", term_start: null, source_ids: { fec_candidate_id: "S8MS00196" } },
];

test("the dry run issues SET and SELECT only, writes its manifest, and takes no claim", async () => {
  for (const present of [false, true]) {
    const rec = recordingClient((sql) => {
      if (sql.includes("to_regclass")) return [{ present }];
      if (sql.includes("FROM public.officials")) return WICKER_ROWS;
      return [];
    });
    let claimed = false;
    const out = tmpFile("dry.tsv");
    const code = await runCli(parseCliArgs(["--out", out]) as CliArgs, LOCAL_ID, {
      claim: async (run) => { claimed = true; await run(); },
      main: async (a) => { await runDryRun(a, rec.client, LOCAL_ID, { feeds: feedsOf([member("W000437", ["H4MS01078", "S8MS00196"], "Roger F. Wicker")]), log: () => undefined }); },
    });
    assert.equal(code, 0);
    assert.equal(claimed, false, "the dry run takes no claim");
    assert.deepEqual(rec.statements.filter((s) => !/^\s*(SET statement_timeout|SELECT)\b/.test(s)), [], "nothing but SET and SELECT");
    assert.equal(rec.statements.filter((s) => s.includes("FROM public.people")).length, present ? 1 : 0, "the tables are read only when present");
    const m = readManifest(out);
    assert.equal(manifestRefusal(m, LOCAL_ID), null, "its own manifest is appliable");
    assert.ok(m.comments.includes(`# tables: ${present ? "present" : "absent"}`));
    assert.equal(m.rows.filter((r) => r["class"] === "link").length, 1);
  }
});

test("L7: a refused --apply returns 1 before the claim — a format-1 manifest, another database, a missing file", async () => {
  const own = renderManifest(HEADER(LOCAL_ID), fixturePlan());
  const cases: Array<[string, string]> = [
    ["a format-1 manifest", tmpFile("old.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: person-links/1"))],
    ["a format-2 manifest", tmpFile("old2.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: person-links/2"))],
    ["a manifest for another database", tmpFile("prod.tsv", renderManifest(HEADER("postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres"), fixturePlan()))],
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
    // --verify refuses the same manifests, reading nothing.
    const v = recordingClient();
    if (!what.includes("missing")) assert.equal(await runVerify(parseCliArgs(["--verify", "--manifest", file]) as CliArgs, v.client, LOCAL_ID), 1);
    assert.deepEqual(v.statements, []);
  }
  let claims = 0;
  const good = tmpFile("good.tsv", own);
  assert.equal(await runCli(parseCliArgs(["--apply", "--manifest", good]) as CliArgs, LOCAL_ID, { claim: async () => { claims++; }, main: async () => undefined }), 0);
  assert.equal(claims, 1, "an appliable manifest reaches the claim");
});

test("the read-back: linked to the manifest's primary's person as its kind; a dissolved person gone", () => {
  const link = { person_id: "p", official_id: "s", evidence_kind: "feed_fec_id", bioguide: null, primary_official_id: "a" };
  const people = new Map([["p", { id: "p", primary_official_id: "a" }]]);
  const r = { person_key: "W000437", class: "link", official_id: "s", primary_official_id: "a", evidence_kind: "feed_fec_id", person_id: "" };
  assert.equal(readBackFailure(r, new Map([["s", link]]), people), null);
  assert.equal(readBackFailure(r, new Map(), people), "W000437 link s: not linked (not applied?)");
  assert.equal(readBackFailure(r, new Map([["s", { ...link, primary_official_id: "z" }]]), people), "W000437 link s: linked to the person of z");
  assert.equal(readBackFailure({ ...r, evidence_kind: "reviewed" }, new Map([["s", link]]), people), "W000437 link s: linked as feed_fec_id");
  // A retired link reads back with its ref (cc-361).
  const ref = "legislators-current.json W000437 id.fec S8MS00196 retired";
  const rr = { ...r, evidence_ref: ref, claims: "", retired: "S8MS00196" };
  assert.equal(readBackFailure(rr, new Map([["s", { ...link, evidence_ref: ref }]]), people), null);
  assert.equal(readBackFailure(rr, new Map([["s", { ...link, evidence_ref: "legislators-current.json W000437 id.fec S8MS00196" }]]), people),
    "W000437 link s: its ref reads 'legislators-current.json W000437 id.fec S8MS00196'");
  assert.equal(readBackFailure({ ...r, class: "dissolve", person_id: "p" }, new Map(), people), "W000437 dissolve s: person p still stands");
  assert.equal(readBackFailure({ ...r, class: "dissolve", person_id: "q" }, new Map(), people), null);
});

test("L9: candidates pair a presidential stub or an executive row with a member since 2001 by name; linked rows and older members are left out", () => {
  const members = [member("S000033", ["S4VT00033"], "Bernard Sanders"), member("O000001", ["H0XX01001"], "Old Timer", "1999-01-03")];
  const rows = [
    { id: "p1", kind: "president_stub", full_name: "Bernard Sanders", first_name: "Bernard", last_name: "Sanders", tier: "candidate", role_title: "Candidate for President", source_ids: { fec_candidate_id: "P60007168" } },
    { id: "p2", kind: "president_stub", full_name: "Bernard Sanders", first_name: "Bernard", last_name: "Sanders", tier: "candidate", role_title: "Candidate for President", source_ids: { fec_candidate_id: "P40019242" } },
    { id: "e1", kind: "executive_row", full_name: "OLD TIMER", first_name: null, last_name: null, tier: "elected", role_title: "ADMINISTRATOR", source_ids: { plum_id: "usplum-x" } },
  ];
  const pairs = candidatePairs(members, new Map([["S000033", "sanders-row"]]), rows, new Set(["p2"]));
  assert.deepEqual(pairs.map((p) => [p[0], p[2], p[4], p[6], p[10]]), [["president_stub", "S000033", "sanders-row", "p1", "P60007168"]]);
});

const LIST_HEAD = "# format: person-links-reviewed/1\nverdict\tprimary_key\trow_key\tevidence_url\treviewed_on\tnote\n";

test("D1: a malformed reviewed list exits 1 before any statement, in every mode, and never reaches the claim or the mode", async () => {
  const bad = tmpFile("bad.tsv", LIST_HEAD + "link\tbioguide:S000033\tfec:P60007168\thttps://x/\t2026-13-01\tn\n");
  const good = tmpFile("good.tsv", renderManifest(HEADER(LOCAL_ID), fixturePlan()));
  for (const argv of [["--out", tmpFile("o.tsv")], ["--apply", "--manifest", good], ["--verify", "--manifest", good], ["--candidates", tmpFile("c.tsv")]]) {
    let claimed = false;
    let ran = false;
    const errors: string[] = [];
    const was = console.error;
    console.error = (m: string) => { errors.push(m); };
    try {
      const code = await runCli(parseCliArgs([...argv, "--reviewed", bad]) as CliArgs, LOCAL_ID, {
        claim: async (run) => { claimed = true; await run(); },
        main: async () => { ran = true; },
      });
      assert.equal(code, 1, argv[0]);
    } finally {
      console.error = was;
    }
    assert.deepEqual([claimed, ran], [false, false], argv[0]);
    assert.match(errors.join("\n"), /bad\.tsv line 3: reviewed_on '2026-13-01' is not a YYYY-MM-DD date/);
  }
  assert.match((loadReviewedList(path.join(os.tmpdir(), "no-such-list.tsv")) as { refusal: string }).refusal, /does not exist/);
  // The repo's own list loads, and the CLI reads it by default.
  assert.equal((parseCliArgs([]) as CliArgs).reviewed, REVIEWED_FILE);
  assert.equal((loadReviewedList(REVIEWED_FILE) as { lines: unknown[] }).lines.length, 33);
});

test("D5: candidates leave out a pair a reviewed line names (any verdict) and a row a key links now; both counted", () => {
  const rows = [
    { id: "p1", source_ids: { fec_candidate_id: "P60007168" } },
    { id: "p2", source_ids: { fec_candidate_id: "P40019242" } },
    { id: "p3", source_ids: { fec_candidate_id: "P80007263" } },
    { id: "e1", source_ids: { plum_id: "usplum-x" } },
  ];
  const pair = (member: string, row: string) => ["president_stub", "k", member, "n", "", "", row, "", "", "", "", "", "", ""];
  const lines = parseReviewedList(LIST_HEAD + [
    "link\tbioguide:S000033\tfec:P60007168\thttps://x/\t2026-12-07\tn",
    "hold\tbioguide:S000033\tfec:P40019242\t\t2026-12-07\tn",
  ].join("\n"));
  const out = filterCandidates([pair("S000033", "p1"), pair("S000033", "p2"), pair("S000522", "p3"), pair("S000522", "e1"), pair("Z000017", "p2")], rows, lines, new Set(["p3"]));
  assert.deepEqual([out.named, out.keyed, out.pairs.map((p) => [p[2], p[6]])], [2, 1, [["S000522", "e1"], ["Z000017", "p2"]]]);
});

test("ROWS_SQL's arrays: the feeds' fec ids and Wikidata ids, and each reviewed key kind; keyHoldersSql reads a fec key as a claim", () => {
  const ref = { url: "f", etag: null, last_modified: null };
  const m = { ...member("Z000017", ["H8NY01148"], "Lee M. Zeldin"), wikidata: "Q16221257" };
  const lines = parseReviewedList(LIST_HEAD + [
    "link\tbioguide:Z000017\tplum:usplum-74e0\thttps://x/\t2026-12-07\tn",
    "link\tbioguide:D000632\tnomination:119-60-08\thttps://x/\t2026-12-07\tn",
    "link\tbioguide:S000033\tfec:P60007168\thttps://x/\t2026-12-07\tn",
    "never\tbioguide:R000595\twikidata:Q1\t\t2026-12-07\tn",
  ].join("\n"));
  assert.deepEqual(rowsSqlParams({ current: { listings: [m], ref }, historical: { listings: [], ref } }, lines), [
    ["H8NY01148", "P60007168"], ["Q1", "Q16221257"], ["Q16221257", "usplum-74e0"], ["119-60-08"],
  ]);
  assert.match(keyHoldersSql("fec"), /merged_fec_candidate_ids/);
  assert.match(keyHoldersSql("plum"), /source_ids->>'plum_id' = \$1/);
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const SAVEPOINT_TX: TxControl = {
  begin: async (c) => { await c.query("SAVEPOINT person_link"); },
  commit: async (c) => { await c.query("RELEASE SAVEPOINT person_link"); },
  rollback: async (c) => { await c.query("ROLLBACK TO SAVEPOINT person_link"); },
};

async function withFileApplied(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>, before?: (c: Client) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN");
    try {
      if (before) await before(c);
      await c.query(fs.readFileSync(MIGRATION_FILE, "utf8"));
      // The clone's own linker rows (cc-354's rehearsal) are set aside for this
      // transaction only; the ROLLBACK below restores them.
      await c.query("DELETE FROM public.people");
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

const quiet = { log: () => undefined };

test("clone: K1 for Wicker and K2 for the vice president, the verify's four invariants, and a second plan writes nothing", async (t) => {
  await withFileApplied(t, async (c) => {
    const have = (await c.query<{ b: string; n: number }>(
      `SELECT source_ids->>'congress_gov' AS b, count(*)::int AS n FROM public.officials WHERE source_ids->>'congress_gov' IN ('W000437', 'V000137') GROUP BY 1`,
    )).rows;
    if (have.length !== 2 || have.some((r) => r.n !== 1)) {
      t.skip(`the clone does not hold W000437 and V000137 once each (${JSON.stringify(have)})`);
      return;
    }
    const feeds = await feedsOf([member("W000437", ["H4MS01078", "S8MS00196"], "Roger F. Wicker")])();
    const { plan, tables } = await buildPlan(c, feeds, () => undefined);
    assert.equal(tables, true);
    const wicker = plan.entries.filter((e) => e.person_key === "W000437");
    assert.ok(wicker.some((e) => e.cls === "link" && e.evidence_kind === "feed_fec_id" && e.claims.includes("S8MS00196")), "Wicker's S-stub links");
    assert.deepEqual(plan.entries.filter((e) => e.person_key === "V000137").map((e) => [e.cls, e.evidence_kind, e.seed_id]), [
      ["primary", "primary_bioguide", null],
      ["link", "executive_bioguide", "vpotus_current"],
    ]);
    assert.deepEqual(plan.entries.filter((e) => e.seed_id === "potus_current").map((e) => e.cls), ["hold_no_primary"]);

    const file = tmpFile("clone.tsv", renderManifest(HEADER(LOCAL_ID), plan));
    const m = readManifest(file);
    const r = await applyPersonLinks({ client: c, rows: m.rows, tx: SAVEPOINT_TX, ...quiet });
    assert.equal(r.created, 2);
    assert.equal(r.refused_persons + r.refused_links, 0, JSON.stringify(r.refused_named));
    assert.equal(r.linked["primary_bioguide"], 2);
    assert.equal(r.linked["executive_bioguide"], 1);
    assert.equal(r.linked["feed_fec_id"], wicker.filter((e) => e.cls === "link").length);
    const vp = (await c.query<{ name: string; kinds: string }>(
      `SELECT p.display_name AS name, string_agg(l.evidence_kind, ',' ORDER BY l.evidence_kind) AS kinds
         FROM public.people p JOIN public.official_person_links l ON l.person_id = p.id
         JOIN public.officials o ON o.id = p.primary_official_id
        WHERE o.source_ids->>'congress_gov' = 'V000137' GROUP BY 1`,
    )).rows;
    assert.deepEqual(vp.map((x) => x.kinds), ["executive_bioguide,primary_bioguide"]);

    assert.equal(await runVerify(parseCliArgs(["--verify", "--manifest", file]) as CliArgs, c, LOCAL_ID), 0, "the four invariants and the read-backs hold");
    const again = await applyPersonLinks({ client: c, rows: m.rows, tx: SAVEPOINT_TX, ...quiet });
    assert.deepEqual([again.created, again.existing, Object.keys(again.linked).length, again.refused_links], [0, 2, 0, 0], "a resumed apply writes nothing");
    const second = (await buildPlan(c, feeds, () => undefined)).plan;
    assert.deepEqual(second.entries.filter((e) => ["primary", "link", "dissolve"].includes(e.cls)), [], "a second plan has nothing to write");
    assert.equal(second.already_linked, plan.entries.filter((e) => e.cls === "link").length);
  });
});

test("clone: two merge shells (array and scalar) link as retired links and read back; a moved retired id and a released claim are refused under the lock (D5)", async (t) => {
  await withFileApplied(t, async (c) => {
    const fed = (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows[0]!.id;
    const ins = async (tier: string, role: string, src: Record<string, unknown>) => (await c.query<{ id: string }>(
      `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids)
       VALUES ('ZZTEST PERSONSHELL', 'ZZTEST', 'PERSONSHELL', $4, $1::uuid, $2, true, $3::jsonb) RETURNING id::text`,
      [fed, tier, JSON.stringify(src), role],
    )).rows[0]!.id;
    const primary = await ins("elected", "Senator", { congress_gov: "Z999951", fec_candidate_id: "S9ZZ00051", prior_fec_candidate_ids: ["H9ZZ00051"] });
    const arrayShell = await ins("candidate", "Candidate for Senator", { merged_fec_candidate_ids: ["S9ZZ00051"], merged_into: primary });
    const scalarShell = await ins("candidate", "Candidate for Representative", { merged_fec_candidate_id: "H9ZZ00051" });
    const feeds = await feedsOf([member("Z999951", ["H9ZZ00051", "S9ZZ00051"], "Zed Personshell")])();
    const { plan } = await buildPlan(c, feeds, () => undefined);
    const mine = { ...plan, entries: plan.entries.filter((e) => e.person_key === "Z999951") };
    assert.deepEqual(mine.entries.filter((e) => e.cls === "primary").map((e) => e.official_id), [primary]);
    const refs: Array<[string, string]> = [
      [arrayShell, "legislators-current.json Z999951 id.fec S9ZZ00051 retired"],
      [scalarShell, "legislators-current.json Z999951 id.fec H9ZZ00051 retired"],
    ];
    assert.deepEqual(mine.entries.filter((e) => e.cls === "link").map((e) => [e.official_id, e.evidence_ref]), refs.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    const file = tmpFile("shells.tsv", renderManifest(HEADER(LOCAL_ID), mine));
    const m = readManifest(file);

    await c.query("SAVEPOINT before_apply");
    const r = await applyPersonLinks({ client: c, rows: m.rows, tx: SAVEPOINT_TX, ...quiet });
    assert.deepEqual([r.created, r.linked["primary_bioguide"], r.linked["feed_fec_id"], r.retired_linked, r.refused_links], [1, 1, 2, 2, 0], JSON.stringify(r.refused_named));
    assert.equal(await runVerify(parseCliArgs(["--verify", "--manifest", file]) as CliArgs, c, LOCAL_ID), 0, "the invariants and the retired read-backs hold");
    const second = (await buildPlan(c, feeds, () => undefined)).plan;
    assert.deepEqual(second.entries.filter((e) => e.person_key === "Z999951" && ["primary", "link", "dissolve"].includes(e.cls)), [], "a second plan has nothing to write");
    await c.query("ROLLBACK TO SAVEPOINT before_apply");

    // Between the manifest and the apply: one shell retires a second id; the primary drops the prior id the other retired.
    await c.query(`UPDATE public.officials SET source_ids = jsonb_set(source_ids, '{merged_fec_candidate_ids}', '["S9ZZ00051","S9ZZ00099"]') WHERE id = $1::uuid`, [arrayShell]);
    await c.query(`UPDATE public.officials SET source_ids = source_ids - 'prior_fec_candidate_ids' WHERE id = $1::uuid`, [primary]);
    const moved = await applyPersonLinks({ client: c, rows: m.rows, tx: SAVEPOINT_TX, ...quiet });
    assert.deepEqual([moved.created, moved.removed, moved.refused_links, moved.retired_linked], [0, 1, 2, 0], "the primary alone is under two links: removed in its transaction");
    assert.deepEqual(moved.linked, { primary_bioguide: 1 }, "the primary's link was inserted, then went with its person");
    assert.deepEqual(moved.refused_named.map((x) => [x.official_id, x.reason]).sort(), [
      [arrayShell, "retired_moved S9ZZ00051,S9ZZ00099"],
      [scalarShell, "primary_released H9ZZ00051"],
    ].sort());
    const left = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.people WHERE primary_official_id = $1::uuid`, [primary])).rows[0]!.n;
    assert.equal(left, 0);
  });
});

test("clone: promote_candidate_to_elected() on a linked pair returns what it returns on the pair unlinked, and dissolves the person", async (t) => {
  const ids: { primary?: string; stub?: string } = {};
  let without: unknown;
  let stubWithout: unknown;
  const promote = async (c: Client): Promise<unknown> => {
    await c.query("SET LOCAL ROLE service_role");
    const r = (await c.query<{ r: unknown }>(`SELECT public.promote_candidate_to_elected($1::uuid, $2::uuid) AS r`, [ids.primary, ids.stub])).rows[0]!.r;
    await c.query("RESET ROLE");
    return r;
  };
  const stubRow = async (c: Client): Promise<unknown> =>
    (await c.query(`SELECT tier, full_name, source_ids, is_active FROM public.officials WHERE id = $1::uuid`, [ids.stub])).rows[0];
  await withFileApplied(t, async (c) => {
    const feeds = await feedsOf([member("Z999950", ["S9ZZ00050", "P90000050"], "Zed Personlink")])();
    const { plan } = await buildPlan(c, feeds, () => undefined);
    const mine = plan.entries.filter((e) => e.person_key === "Z999950");
    assert.deepEqual(mine.map((e) => [e.cls, e.official_id]), [["primary", ids.primary], ["link", ids.stub]]);
    const r = await applyPersonLinks({ client: c, rows: readManifest(tmpFile("z.tsv", renderManifest(HEADER(LOCAL_ID), plan))).rows.filter((x) => x["person_key"] === "Z999950"), tx: SAVEPOINT_TX, ...quiet });
    assert.equal(r.created, 1);
    const withTables = await promote(c);
    assert.equal((without as { deleted_id?: string }).deleted_id, ids.primary, "the run on the unlinked pair promoted it");
    assert.deepEqual(withTables, without, "the promotion returns the same with the links");
    assert.deepEqual(await stubRow(c), stubWithout, "and leaves the surviving row the same");
    const left = (await c.query<{ people: number; links: number }>(
      `SELECT (SELECT count(*) FROM public.people WHERE primary_official_id = $1::uuid)::int AS people,
              (SELECT count(*) FROM public.official_person_links WHERE official_id = ANY ($2::uuid[]))::int AS links`,
      [ids.primary, [ids.primary, ids.stub]],
    )).rows[0]!;
    assert.deepEqual(left, { people: 0, links: 0 }, "the deleted primary took its person and both links");
  }, async (c) => {
    // Before the links (and, before cc-354, before the tables): the pair, and the
    // promotion's result on it unlinked (rolled back to a savepoint).
    const fed = (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows[0]!.id;
    const ins = async (tier: string, src: Record<string, unknown>) => (await c.query<{ id: string }>(
      `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids)
       VALUES ('ZZTEST PERSONLINK', 'ZZTEST', 'PERSONLINK', 'Senator', $1::uuid, $2, true, $3::jsonb) RETURNING id::text`,
      [fed, tier, JSON.stringify(src)],
    )).rows[0]!.id;
    ids.primary = await ins("elected", { congress_gov: "Z999950", fec_candidate_id: "S9ZZ00050" });
    ids.stub = await ins("candidate", { fec_candidate_id: "P90000050" });
    await c.query("SAVEPOINT before_tables");
    without = await promote(c);
    stubWithout = await stubRow(c);
    await c.query("ROLLBACK TO SAVEPOINT before_tables");
  });
});

const KINDS_FILE = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations", "20261208000000_fix1475_person_link_kinds.sql");

test("clone (cc-377): with the link kinds, the president's seed row and stub and Zeldin's three rows apply and read back; a moved key is refused", async (t) => {
  await withFileApplied(t, async (c) => {
    const have = (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.officials WHERE source_ids->>'official_seed_id' = 'potus_current' OR source_ids->>'fec_candidate_id' = 'P80001571'
          OR source_ids->>'congress_gov' = 'Z000017' OR source_ids->>'wikidata_id' = 'Q16221257'
          OR source_ids->>'plum_id' = 'usplum-74e0f3b21aba4f7a338742b509f86f485919dd7a'`,
    )).rows[0]!.n;
    if (have !== 5) {
      t.skip(`the clone does not hold the five rows once each (${have})`);
      return;
    }
    await c.query(fs.readFileSync(KINDS_FILE, "utf8"));
    const lines = parseReviewedList(fs.readFileSync(REVIEWED_FILE, "utf8")).filter((l) => ["seed:potus_current", "bioguide:Z000017"].includes(`${l.primary.kind}:${l.primary.value}`));
    assert.equal(lines.length, 2);
    const feeds = await feedsOf([{ ...member("Z000017", ["H4NY01148"], "Lee M. Zeldin"), wikidata: "Q16221257" }])();
    const { plan } = await buildPlan(c, feeds, () => undefined, lines);
    const mine = { ...plan, entries: plan.entries.filter((e) => e.person_key === "seed:potus_current" || e.person_key === "Z000017") };
    assert.deepEqual(mine.entries.map((e) => [e.person_key, e.cls, e.evidence_kind]), [
      ["Z000017", "primary", "primary_bioguide"],
      ["Z000017", "link", "feed_wikidata_id"],
      ["Z000017", "link", "reviewed"],
      ["seed:potus_current", "primary", "primary_reviewed"],
      ["seed:potus_current", "link", "reviewed"],
    ]);
    assert.equal(plan.entries.filter((e) => e.seed_id === "potus_current" && e.cls.startsWith("hold_")).length, 0, "K2's hold on the seed row is gone");
    const file = tmpFile("cc377.tsv", renderManifest(HEADER(LOCAL_ID), mine));
    const m = readManifest(file);

    await c.query("SAVEPOINT before_apply");
    const r = await applyPersonLinks({ client: c, rows: m.rows, tx: SAVEPOINT_TX, ...quiet });
    assert.deepEqual([r.created, r.refused_persons, r.refused_links], [2, 0, 0], JSON.stringify(r.refused_named));
    assert.deepEqual(r.linked, { primary_bioguide: 1, feed_wikidata_id: 1, reviewed: 2, primary_reviewed: 1 });
    assert.equal(await runVerify(parseCliArgs(["--verify", "--manifest", file]) as CliArgs, c, LOCAL_ID), 0);
    const second = (await buildPlan(c, feeds, () => undefined, lines)).plan;
    assert.deepEqual(second.entries.filter((e) => ["primary", "link", "dissolve"].includes(e.cls) && (e.person_key === "Z000017" || e.person_key === "seed:potus_current")), []);
    await c.query("ROLLBACK TO SAVEPOINT before_apply");

    // Between the manifest and the apply: a second row claims P80001571 — the stub's key no longer resolves to it alone.
    await c.query(
      `INSERT INTO public.officials (full_name, role_title, jurisdiction_id, tier, is_active, source_ids)
       SELECT 'ZZTEST TWIN', 'Candidate for President', jurisdiction_id, 'candidate', true, '{"fec_candidate_id":"P80001571"}'::jsonb
         FROM public.officials WHERE source_ids->>'official_seed_id' = 'potus_current'`,
    );
    const moved = await applyPersonLinks({ client: c, rows: m.rows.filter((x) => x["person_key"] === "seed:potus_current"), tx: SAVEPOINT_TX, ...quiet });
    assert.deepEqual([moved.removed, moved.refused_links], [1, 1], "the page row alone is under two links: removed in its transaction");
    assert.deepEqual(moved.refused_named.map((x) => x.reason), ["fec:P80001571 is on 2 rows"]);
  });
});
