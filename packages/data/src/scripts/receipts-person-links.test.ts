/**
 * FIX-1475 ruling Z2 (cc-365) — the weekly receipts' person-links read.
 *
 * Runs via:  tsx --test src/scripts/receipts-person-links.test.ts
 *
 * Pure, over fixture plans from the linker's own planner: nothing to write;
 * one `link` row; one `dissolve`; a hold that is new; a manifest hold that is
 * gone; no manifest file; the newest manifest by name; the primary check
 * (the apply guard's two refusals, read in advance).
 *
 * The gather, on a recording client that answers the linker's reads: SET and
 * SELECT only; the planner's own timeout first and the receipts' 15 s set back
 * last, on success and on a throw (D4); a throwing read, absent tables, a failed
 * or hung GET are each the section's error, never a throw (D3).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  planPersonLinks,
  primaryFailures,
  type ExistingLink,
  type ExistingPerson,
  type PersonRow,
} from "../pipelines/congress/person-links";
import type { FeedMember } from "../pipelines/congress/former-members";
import type { Client } from "pg";
import { LINKS_SQL, PEOPLE_SQL, REDIRECTS_SQL, renderManifest, ROWS_SQL, TABLES_SQL, type Feeds, type ManifestHeader } from "./link-official-persons";
import {
  driftRows,
  gatherPersonLinks,
  holdDiff,
  isPersonLinksFailed,
  manifestDbHost,
  manifestHolds,
  newestManifest,
  planHolds,
} from "./receipts-person-links";

function member(bioguide: string, fec: string[], full: string): FeedMember {
  return {
    bioguide, first: full.split(" ")[0]!, last: full.split(" ").slice(-1)[0]!, full, fec, lis: null,
    terms: [{ type: "sen", start: "2019-01-03", end: "2025-01-03", state: "MS", district: null, party: "Republican" }],
  };
}

const ID = (n: number): string => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const row = (n: number, source_ids: Record<string, unknown>, tier = "candidate", role_title = "Candidate for Senator"): PersonRow => ({
  id: ID(n), tier, role_title, full_name: `row ${n}`, term_start: null, source_ids,
});

const WICKER = member("W000437", ["H4MS01078", "S8MS00196", "S0MS00001"], "Roger F. Wicker");
const PRIMARY = row(1, { congress_gov: "W000437", fec_candidate_id: "H4MS01078" }, "elected", "Senator");
const STUB_B = row(2, { fec_candidate_id: "S8MS00196" });
const STUB_C = row(3, { fec_candidate_id: "S0MS00001" });
const PERSON: ExistingPerson = { id: "person-w", primary_official_id: PRIMARY.id };
const link = (official_id: string, evidence_kind: ExistingLink["evidence_kind"], evidence_ref: string, person_id = PERSON.id): ExistingLink => ({
  official_id, person_id, evidence_kind, evidence_ref,
});

function plan(rows: PersonRow[], links: ExistingLink[], people: ExistingPerson[], listings: FeedMember[] = [WICKER]) {
  return planPersonLinks({ feeds: [{ file: "legislators-current.json", listings }], executive: [], rows, links, people });
}

test("drift: nothing to write when every row the plan reaches is linked already", () => {
  const p = plan([PRIMARY, STUB_B, STUB_C], [
    link(PRIMARY.id, "primary_bioguide", "W000437"),
    link(STUB_B.id, "feed_fec_id", "legislators-current.json W000437 id.fec S8MS00196"),
    link(STUB_C.id, "feed_fec_id", "legislators-current.json W000437 id.fec S0MS00001"),
  ], [PERSON]);
  assert.deepEqual(driftRows(p), { total: 0, rows: [] });
  assert.equal(p.already_linked, 2);
});

test("drift: one link row, with its bioguide, class, row id and role", () => {
  const p = plan([PRIMARY, STUB_B, STUB_C], [
    link(PRIMARY.id, "primary_bioguide", "W000437"),
    link(STUB_B.id, "feed_fec_id", "legislators-current.json W000437 id.fec S8MS00196"),
  ], [PERSON]);
  const d = driftRows(p);
  assert.equal(d.total, 1);
  assert.deepEqual(d.rows.map((r) => [r.person_key, r.cls, r.official_id, r.tier, r.role_title, r.evidence_kind]), [
    ["W000437", "link", STUB_C.id, "candidate", "Candidate for Senator", "feed_fec_id"],
  ]);
});

test("drift: one dissolve, a person under two links that gains none", () => {
  const lone = row(9, { congress_gov: "X000001" }, "elected", "Representative");
  const q: ExistingPerson = { id: "person-x", primary_official_id: lone.id };
  const p = plan([PRIMARY, STUB_B, STUB_C, lone], [
    link(PRIMARY.id, "primary_bioguide", "W000437"),
    link(STUB_B.id, "feed_fec_id", "r"),
    link(STUB_C.id, "feed_fec_id", "r"),
    link(lone.id, "primary_bioguide", "X000001", q.id),
  ], [PERSON, q]);
  const d = driftRows(p);
  assert.equal(d.total, 1);
  assert.deepEqual(d.rows.map((r) => [r.person_key, r.cls, r.official_id, r.reason]), [["X000001", "dissolve", lone.id, "1 link"]]);
});

test("drift: a new person is a primary row and its links; the list stops at max and the total does not", () => {
  const p = plan([PRIMARY, STUB_B, STUB_C], [], []);
  assert.deepEqual(driftRows(p).rows.map((r) => r.cls), ["primary", "link", "link"]);
  const capped = driftRows(p, 2);
  assert.equal(capped.total, 3);
  assert.equal(capped.rows.length, 2);
});

test("holds: a hold the manifest does not list is new; a manifest hold the plan no longer has is gone", () => {
  // Two rows claim an id listed for Y000001, whose bioguide is on no row: hold_no_primary, twice.
  const y = member("Y000001", ["H0XX00001"], "Pat Y");
  const r7 = row(7, { fec_candidate_id: "H0XX00001" });
  const r8 = row(8, { prior_fec_candidate_ids: ["H0XX00001"], fec_candidate_id: "H2XX00002" });
  const p = plan([PRIMARY, STUB_B, STUB_C, r7, r8], [
    link(PRIMARY.id, "primary_bioguide", "W000437"),
    link(STUB_B.id, "feed_fec_id", "r"),
    link(STUB_C.id, "feed_fec_id", "r"),
  ], [PERSON], [WICKER, y]);
  const held = planHolds(p);
  assert.deepEqual(held.map((h) => [h.person_key, h.cls, h.official_id]), [
    ["Y000001", "hold_no_primary", r7.id],
    ["Y000001", "hold_no_primary", r8.id],
  ]);
  const manifest = manifestHolds([
    { person_key: "Y000001", class: "hold_no_primary", official_id: r7.id, reason: "no row carries Y000001" },
    { person_key: "Z000009", class: "hold_no_primary", official_id: ID(99), reason: "no row carries Z000009" },
    { person_key: "W000437", class: "link", official_id: STUB_B.id, reason: "not a hold" },
  ]);
  assert.equal(manifest.length, 2, "only the manifest's hold rows");
  const d = holdDiff(held, manifest);
  assert.deepEqual(d.new.map((h) => h.official_id), [r8.id]);
  assert.deepEqual(d.gone.map((h) => [h.person_key, h.official_id]), [["Z000009", ID(99)]]);
  assert.equal(d.new_total, 1);
  assert.equal(d.gone_total, 1);
  assert.deepEqual(holdDiff(held, held), { new_total: 0, gone_total: 0, new: [], gone: [] }, "the same holds: nothing new, nothing gone");
  const moved = holdDiff([{ ...held[0]!, cls: "hold_other_person" }], [held[0]!]);
  assert.deepEqual([moved.new_total, moved.gone_total], [1, 1], "a hold whose class moved is one new and one gone");
});

test("newestManifest: by name among the person-links manifests; none in an empty or absent directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc365-"));
  assert.equal(newestManifest(dir), null, "no manifest file");
  assert.equal(newestManifest(path.join(dir, "absent")), null, "no directory");
  for (const f of ["2026-12-01-person-links-manifest.tsv", "2026-12-03-person-links-manifest-2.tsv", "2026-12-09-person-links-candidates-3.tsv", "notes.md"]) {
    fs.writeFileSync(path.join(dir, f), "x");
  }
  assert.equal(path.basename(newestManifest(dir)!), "2026-12-03-person-links-manifest-2.tsv", "the candidates file is not a manifest");
  assert.equal(manifestDbHost("postgres.ref@aws-0-us-west-2.pooler.supabase.com:5432/postgres"), "aws-0-us-west-2.pooler.supabase.com:5432");
  assert.equal(manifestDbHost("postgres@127.0.0.1:54322/postgres"), "127.0.0.1:54322");
  assert.equal(manifestDbHost(null), null);
});

test("primaryFailures: the apply guard's refusals of a primary, read in advance over the rows read", () => {
  const links = [link(PRIMARY.id, "primary_bioguide", "W000437"), link(STUB_B.id, "feed_fec_id", "r")];
  assert.deepEqual(primaryFailures([PERSON], links, [PRIMARY, STUB_B]), [], "the one row carrying its bioguide");

  const twin = row(5, { congress_gov: "W000437" }, "elected", "Senator");
  assert.deepEqual(primaryFailures([PERSON], links, [PRIMARY, STUB_B, twin]).map((f) => [f.key, f.reason]), [["W000437", "W000437 is on 2 rows"]]);

  const moved = { ...PRIMARY, source_ids: { congress_gov: "W999999" } };
  assert.deepEqual(primaryFailures([PERSON], links, [moved]).map((f) => f.reason), ["primary carries W999999, not W000437"], "keyed by the link's ref, not the row's bioguide");

  assert.deepEqual(primaryFailures([PERSON], links, [STUB_B]).map((f) => f.reason), ["primary carries no bioguide, not W000437 (it is not among the rows read)"]);

  const stripped = { ...PRIMARY, source_ids: { fec_candidate_id: "H4MS01078" } };
  assert.deepEqual(primaryFailures([PERSON], links, [stripped]).map((f) => f.reason), ["primary carries no bioguide, not W000437"]);

  assert.deepEqual(primaryFailures([PERSON], [], [stripped]).map((f) => [f.key, f.reason]), [[null, "no primary_bioguide link and the primary carries no bioguide"]]);
  assert.deepEqual(primaryFailures([PERSON], [], [PRIMARY]), [], "no link: the row's own bioguide is the key");
});

// ---------------------------------------------------------------------------
// The gather (cc-365 Item 2): D3's one error line, D4's restored timeout
// ---------------------------------------------------------------------------

const REF = (file: string) => ({ url: `https://unitedstates.github.io/congress-legislators/${file}`, etag: null, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" });
const FEEDS: Feeds = {
  current: { listings: [WICKER], ref: REF("legislators-current.json") },
  historical: { listings: [], ref: REF("legislators-historical.json") },
  executive: { listings: [], ref: REF("executive.json") },
};
const LINKED: ExistingLink[] = [
  link(PRIMARY.id, "primary_bioguide", "W000437"),
  link(STUB_B.id, "feed_fec_id", "legislators-current.json W000437 id.fec S8MS00196"),
  link(STUB_C.id, "feed_fec_id", "legislators-current.json W000437 id.fec S0MS00001 retired"),
];

/** A client that records every statement and answers the linker's reads from fixtures. */
function fakeClient(over: Partial<Record<"rows" | "tables", unknown[] | Error>> = {}): { client: Client; statements: string[] } {
  const statements: string[] = [];
  const answer = (sql: string): unknown[] | Error => {
    if (sql === ROWS_SQL) return over.rows ?? [PRIMARY, STUB_B, STUB_C];
    if (sql === REDIRECTS_SQL) return [];
    if (sql === TABLES_SQL) return over.tables ?? [{ present: true }];
    if (sql === PEOPLE_SQL) return [PERSON];
    if (sql === LINKS_SQL) return LINKED;
    return [];
  };
  const client = {
    query: async (sql: string) => {
      statements.push(sql);
      const a = answer(sql);
      if (a instanceof Error) throw a;
      return { rows: a };
    },
  };
  return { client: client as unknown as Client, statements };
}

const RESTORE = "SET statement_timeout = '15s'";
const auditsWith = (text?: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc365-audits-"));
  if (text !== undefined) fs.writeFileSync(path.join(dir, "2026-12-03-person-links-manifest-2.tsv"), text);
  return dir;
};
const HEADER: ManifestHeader = {
  db: "postgres@127.0.0.1:54322/postgres", built_at: "2026-12-04T01:21:20.502Z", current_last_modified: null,
  historical_last_modified: null, executive_last_modified: null, executive_etag: null, tables: "present",
};

test("gather: the plan, counted; SET and SELECT only; the receipts' 15 s set back last (D4)", async () => {
  const fake = fakeClient();
  const plan = planPersonLinks({ feeds: [{ file: "legislators-current.json", listings: [WICKER] }], executive: [], rows: [PRIMARY, STUB_B, STUB_C], links: LINKED, people: [PERSON] });
  const r = await gatherPersonLinks(fake.client, { restoreStatementTimeout: "15s", auditsDir: auditsWith(renderManifest(HEADER, plan)), feeds: async () => FEEDS });
  assert.ok(!isPersonLinksFailed(r), JSON.stringify(r));
  if (isPersonLinksFailed(r)) return;
  assert.deepEqual(fake.statements.filter((s) => !/^\s*(SET statement_timeout|SELECT)\b/.test(s)), [], "nothing but SET and SELECT");
  assert.equal(fake.statements[0], "SET statement_timeout = '120s'", "the planner's own cap first");
  assert.equal(fake.statements.at(-1), RESTORE, "the receipts' cap last");
  assert.deepEqual(r.feeds.map((f) => [f.file, f.entries]), [["legislators-current.json", 1], ["legislators-historical.json", 0], ["executive.json", 0]]);
  assert.deepEqual(r.read, {
    listed_ids: 3, rows: 3, redirects: 0, tables: true, people: 1, links: 3,
    links_by_kind: { primary_bioguide: 1, feed_fec_id: 2, executive_bioguide: 0, reviewed: 0, feed_wikidata_id: 0, primary_reviewed: 0 }, retired_links: 1,
  });
  // The repo's list is read (cc-377): none of its keys is on these rows, so each link line holds unresolved and nothing drifts.
  assert.deepEqual(r.plan.reviewed.lines, { link: 18, never: 11, hold: 4 });
  assert.deepEqual(r.plan.wikidata, { links: 0, no_primary: 0, not_own: 0 });
  assert.equal(r.plan.already_linked, 2);
  assert.deepEqual(r.drift, { total: 0, rows: [] });
  assert.equal(r.holds.total, 0);
  assert.equal(r.holds.diff?.manifest, "2026-12-03-person-links-manifest-2.tsv");
  assert.equal(r.holds.diff?.manifest_db_host, "127.0.0.1:54322");
  assert.deepEqual([r.holds.diff?.new_total, r.holds.diff?.gone_total], [0, 0]);
  assert.deepEqual(r.primaries, { people: 1, failures_total: 0, failures: [] });
  assert.equal(r.timing.statements, 6, "SET + rows, redirects, tables, people, links — the restore is the gather's, not the planner's");
  assert.deepEqual(r.queries.map((q) => q.key), [
    "person_links_set_timeout", "person_links_rows", "person_links_redirects", "person_links_tables", "person_links_people", "person_links_links",
  ]);
});

test("gather: no manifest file — the holds without a diff", async () => {
  const r = await gatherPersonLinks(fakeClient().client, { restoreStatementTimeout: "15s", auditsDir: auditsWith(), feeds: async () => FEEDS });
  assert.ok(!isPersonLinksFailed(r));
  if (!isPersonLinksFailed(r)) assert.equal(r.holds.diff, null);
});

test("gather: a throwing read is the section's error, and the 15 s is still set back (D3, D4)", async () => {
  const fake = fakeClient({ rows: new Error("canceling statement due to statement timeout") });
  const r = await gatherPersonLinks(fake.client, { restoreStatementTimeout: "15s", auditsDir: auditsWith(), feeds: async () => FEEDS });
  assert.deepEqual(isPersonLinksFailed(r) && r.error, "canceling statement due to statement timeout");
  assert.equal(fake.statements.at(-1), RESTORE);
});

test("gather: absent tables are the section's error, after the restore; a failed GET issues no statement", async () => {
  const absent = fakeClient({ tables: [{ present: false }] });
  const r = await gatherPersonLinks(absent.client, { restoreStatementTimeout: "15s", auditsDir: auditsWith(), feeds: async () => FEEDS });
  assert.deepEqual(isPersonLinksFailed(r) && r.error, "people / official_person_links are absent on this database");
  assert.equal(absent.statements.at(-1), RESTORE);

  const offline = fakeClient();
  const g = await gatherPersonLinks(offline.client, {
    restoreStatementTimeout: "15s", auditsDir: auditsWith(),
    feeds: async () => { throw new Error("https://unitedstates.github.io/…/legislators-historical.json parsed to 12 members, expected at least 10000"); },
  });
  assert.ok(isPersonLinksFailed(g) && g.error.includes("expected at least 10000"));
  assert.deepEqual(offline.statements, [], "the timeout was never moved, so nothing is set back");
});

test("gather: the feeds' bound aborts a hung GET", async () => {
  // AbortSignal.timeout's timer is unref'd. A real hung GET holds its socket
  // (and the receipts' pg session is open), which keeps the loop alive until
  // it fires; this fake holds a ref'd timer for the same reason. Without it,
  // Node 20 ends the loop first and cancels the test (CI 47474661651).
  const r = await gatherPersonLinks(fakeClient().client, {
    restoreStatementTimeout: "15s", auditsDir: auditsWith(), feedsTimeoutMs: 20,
    feeds: (signal) => new Promise<Feeds>((_, reject) => {
      const socket = setTimeout(() => undefined, 10_000);
      signal.addEventListener("abort", () => {
        clearTimeout(socket);
        reject(signal.reason);
      });
    }),
  });
  assert.ok(isPersonLinksFailed(r), "a hung GET ends as the section's error line");
});

// ---------------------------------------------------------------------------
// cc-377 Item 3: the reviewed list and the new kinds
// ---------------------------------------------------------------------------

test("gather (cc-377): a malformed reviewed list is the section's one error, before a GET or a statement", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc377-list-"));
  const bad = path.join(dir, "person-links-reviewed.tsv");
  fs.writeFileSync(bad, "# format: person-links-reviewed/1\nverdict\tprimary_key\trow_key\tevidence_url\treviewed_on\tnote\nlink\tbioguide:W000437\n");
  const fake = fakeClient();
  let fetched = false;
  const r = await gatherPersonLinks(fake.client, {
    restoreStatementTimeout: "15s", auditsDir: auditsWith(), reviewedFile: bad,
    feeds: async () => { fetched = true; return FEEDS; },
  });
  assert.ok(isPersonLinksFailed(r) && /person-links-reviewed\.tsv line 3: 2 cells, not 6/.test(r.error), JSON.stringify(r));
  assert.deepEqual([fetched, fake.statements], [false, []]);
});

test("gather (cc-377): a reviewed link planned and not applied prints as drift, kind reviewed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc377-list-"));
  const list = path.join(dir, "person-links-reviewed.tsv");
  fs.writeFileSync(list, "# format: person-links-reviewed/1\nverdict\tprimary_key\trow_key\tevidence_url\treviewed_on\tnote\n" +
    "link\tbioguide:W000437\tfec:P00000437\thttps://www.fec.gov/data/candidate/P00000437/\t2026-12-07\tCraig 2026-12-07\n");
  const campaign = row(9, { fec_candidate_id: "P00000437" });
  const r = await gatherPersonLinks(fakeClient({ rows: [PRIMARY, STUB_B, STUB_C, campaign] }).client, {
    restoreStatementTimeout: "15s", auditsDir: auditsWith(), reviewedFile: list, feeds: async () => FEEDS,
  });
  assert.ok(!isPersonLinksFailed(r), JSON.stringify(r));
  if (isPersonLinksFailed(r)) return;
  assert.deepEqual(r.drift.rows.map((d) => [d.person_key, d.cls, d.official_id, d.evidence_kind]), [["W000437", "link", campaign.id, "reviewed"]]);
  assert.deepEqual(r.plan.reviewed, { lines: { link: 1, never: 0, hold: 0 }, outcomes: { link: 1 } });
});

test("primaryFailures (cc-377 D9): a person whose page row is primary_reviewed is read by its seed key, never refused for want of a bioguide", () => {
  const seed = row(7, { official_seed_id: "potus_current" }, "elected", "President of the United States");
  const stub = row(8, { fec_candidate_id: "P80001571" });
  const person: ExistingPerson = { id: "person-p", primary_official_id: seed.id };
  const links = [
    link(seed.id, "primary_reviewed", "reviewed 2026-12-07 seed:potus_current https://unitedstates.github.io/congress-legislators/executive.json", person.id),
    link(stub.id, "reviewed", "reviewed 2026-12-07 fec:P80001571 https://unitedstates.github.io/congress-legislators/executive.json", person.id),
  ];
  assert.deepEqual(primaryFailures([person], links, [seed, stub]), []);
  const twin = row(6, { official_seed_id: "potus_current" });
  assert.deepEqual(primaryFailures([person], links, [seed, stub, twin]).map((f) => [f.key, f.reason]), [["seed:potus_current", "seed:potus_current is on 2 rows"]]);
});
