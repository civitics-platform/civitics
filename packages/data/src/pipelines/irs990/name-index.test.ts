/**
 * FIX-1469 (cc-546) — an officer of a nonprofit is tied to no official by name.
 *
 * A 990 gives an officer's name, title, hours and pay. Until cc-546 an officer
 * whose name an `officials` row held was tied to that row at confidence 1.0, and
 * this file held how a shared name was settled (FIX-1468). Now the three match
 * columns are NULL on every officer, and a run asks `officials` nothing.
 *
 * The store here holds the best case the old rule had: one active elected row of
 * the officer's exact name, and no other. No network and no database.
 *
 * Runs via:  tsx --test src/pipelines/irs990/name-index.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { noDatabase } from "../../__tests__/lib/no-database";
import { runIrs990Pipeline } from "./index";
import { SEED_NONPROFITS } from "./seed";
import { upsertOfficersBatch } from "./writer";

noDatabase(); // the run's last step opens a connection of its own, and only warns without one

const NAMESAKE = {
  id: "the-one-row", full_name: "Ann Lee", first_name: "Ann", last_name: "Lee",
  tier: "elected", is_active: true, source: null,
};

/** What a read of one table answers. A table that is not here answers nothing. */
const STORED: Record<string, unknown> = {
  officials:            [NAMESAKE],
  external_source_refs: { entity_id: "the-nonprofit" },
  irs990_filings:       { id: "the-filing" },
};

/** A PostgREST client that answers from STORED, and keeps what it was asked and sent. */
function store() {
  const asked: string[] = [];
  const sent: Record<string, unknown[]> = {};
  const db = {
    from(table: string) {
      asked.push(table);
      const q: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: STORED[table] ?? null, error: null }).then(ok),
      };
      for (const m of ["select", "eq", "gt", "in", "order", "limit", "single", "maybeSingle"]) q[m] = () => q;
      for (const m of ["insert", "update", "upsert"]) {
        q[m] = (rows: unknown) => { (sent[table] ??= []).push(...(Array.isArray(rows) ? rows : [rows])); return q; };
      }
      return q;
    },
    rpc: async (name: string) => { throw new Error(`test: no ${name} expected`); },
  };
  return { db, asked, sent };
}

const ANN_LEE = {
  filing_id: "the-filing", person_name: "Ann Lee", name_canonical: "ANN LEE", role_title: "President",
  compensation_cents: 12_500_000, hours_per_week: 40,
  matched_entity_type: null, matched_entity_id: null, match_confidence: null,
};

test("an officer whose name one active elected row holds lands with the three match columns NULL", async () => {
  const { db, asked, sent } = store();
  const r = await upsertOfficersBatch(db, [
    { filingId: "the-filing", officer: { personName: "Ann Lee", roleTitle: "President", compensationCents: 12_500_000, hoursPerWeek: 40 } },
    { filingId: "the-filing", officer: { personName: "Jo O'Dell Jr.", roleTitle: "", compensationCents: null, hoursPerWeek: null } },
  ]);
  assert.deepEqual(r, { inserted: 2, failed: 0 });
  assert.deepEqual(asked, ["irs990_officers"]);
  assert.deepEqual(sent["irs990_officers"], [
    ANN_LEE,
    { ...ANN_LEE, person_name: "Jo O'Dell Jr.", name_canonical: "JO O DELL JR", role_title: "Officer", compensation_cents: null, hours_per_week: null },
  ]);
});

test("a whole run reads a filing, stores its officer, and asks `officials` nothing", async () => {
  const { db, asked, sent } = store();
  const ein = SEED_NONPROFITS[0]!.ein, objectId = "202533149349300748";
  const closed: unknown[] = [];
  await runIrs990Pipeline({
    startSync:                 async () => "log-1",
    completeSync:              async (_id, result, status) => { closed.push([status, result.inserted, result.failed, result.metadata]); },
    failSync:                  async (_id, message) => { throw new Error(`test: failSync not expected: ${message}`); },
    db:                        () => db,
    years:                     () => [2025],
    loadIndexWatermark:        async () => ({}),
    saveIndexWatermark:        async () => {},
    headIrsFile:               async () => ({ lastModified: "Tue, 15 Dec 2026 14:03:55 GMT", etag: null, contentLength: null }),
    streamIndexCsv:            async (_url, onRow) => {
      await onRow({
        RETURN_ID: "1", FILING_TYPE: "EFILE", EIN: ein, TAX_PERIOD: "202412", SUB_DATE: "2025",
        TAXPAYER_NAME: "SEED ORG", RETURN_TYPE: "990", DLN: "1", OBJECT_ID: objectId, XML_BATCH_ID: "2025_TEOS_XML_01A",
      });
      return { headers: null, rowCount: 1 };
    },
    filterUningestedObjectIds: async () => new Set<string>(),
    getYearZipUrls:            async () => ["https://apps.irs.gov/pub/epostcard/990/xml/2025/2025_TEOS_XML_01A.zip"],
    downloadFileToTemp:        async () => {},
    extractObjectIdXmls:       async () => ({
      via:  "stream",
      xmls: new Map([[objectId, `<Return returnVersion="2024v5.0"><ReturnHeader><TaxYr>2024</TaxYr><ReturnTypeCd>990</ReturnTypeCd>
        <Filer><EIN>${ein}</EIN><BusinessName><BusinessNameLine1Txt>SEED ORG</BusinessNameLine1Txt></BusinessName></Filer></ReturnHeader>
        <ReturnData><IRS990><Form990PartVIISectionAGrp><PersonNm>Ann Lee</PersonNm><TitleTxt>President</TitleTxt>
        <AverageHoursPerWeekRt>40.00</AverageHoursPerWeekRt><ReportableCompFromOrgAmt>125000</ReportableCompFromOrgAmt>
        </Form990PartVIISectionAGrp></IRS990></ReturnData></Return>`]]),
    }),
  });
  assert.deepEqual(closed, [["complete", 2, 0, undefined]], "the filing and its officer, and no key on the sync row");
  assert.deepEqual(sent["irs990_officers"], [ANN_LEE]);
  assert.equal(asked.includes("officials"), false, asked.join(", "));
});
