/**
 * FIX-1475 ruling Z2 (cc-365) — the weekly receipts' person-links read.
 *
 * Runs via:  tsx --test src/scripts/receipts-person-links.test.ts
 *
 * Pure, over fixture plans from the linker's own planner: nothing to write;
 * one `link` row; one `dissolve`; a hold that is new; a manifest hold that is
 * gone; no manifest file; the newest manifest by name; the primary check
 * (the apply guard's two refusals, read in advance).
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
import { driftRows, holdDiff, manifestDbHost, manifestHolds, newestManifest, planHolds } from "./receipts-person-links";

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
