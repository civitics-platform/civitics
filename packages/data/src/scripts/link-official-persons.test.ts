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
  type CliArgs,
  type Feeds,
  type ManifestHeader,
} from "./link-official-persons";
import { readManifest } from "./remediation-manifest";
import type { TxControl } from "./promote-former-members";
import { parseExecutive, planPersonLinks, type PersonRow } from "../pipelines/congress/person-links";
import type { FeedMember } from "../pipelines/congress/former-members";

const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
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
  assert.ok(m.comments.includes(`# format: ${MANIFEST_FORMAT}`));
  assert.equal(manifestRefusal(m, LOCAL_ID), null);
  assert.match(manifestRefusal(m, "postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres")!, /was built on postgres@127\.0\.0\.1:54322\/postgres/);
  const old = readManifest(tmpFile("old.tsv", text.replace(`# format: ${MANIFEST_FORMAT}`, "# format: person-links/0")));
  assert.match(manifestRefusal(old, LOCAL_ID)!, /is format 'person-links\/0'; this build reads format 'person-links\/1' only/);
  assert.deepEqual(m.rows.map((r) => [r["class"], r["evidence_kind"], r["evidence_ref"], r["claims"]]), [
    ["primary", "primary_bioguide", "W000437", "H4MS01078"],
    ["link", "feed_fec_id", "legislators-current.json W000437 id.fec S8MS00196", "S8MS00196"],
  ]);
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

test("L7: a refused --apply returns 1 before the claim — an old format, another database, a missing file", async () => {
  const own = renderManifest(HEADER(LOCAL_ID), fixturePlan());
  const cases: Array<[string, string]> = [
    ["an old-format manifest", tmpFile("old.tsv", own.replace(`# format: ${MANIFEST_FORMAT}`, "# format: person-links/0"))],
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
