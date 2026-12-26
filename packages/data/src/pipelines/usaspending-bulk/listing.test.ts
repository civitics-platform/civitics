/**
 * The loader's eyes: which answers count as a listing, when "nothing to do" may
 * be said, when a broken chain refuses, and which grant codes are read.
 *
 * The wrong-but-green line (rule 105): on 2026-12-26 the archive's own listing
 * answered 403 with an HTML page, and the loader read it as "no new files" and
 * logged `complete` (cc-493). "403" below is that answer; it must throw.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/listing.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import { classifyAssistanceCode, GRANT_CODES } from "./codes";
import { chainGap, ListingError, listMonthlyFiles, LIST_URL, MAX_CHAIN_STEP_DAYS, planRun, type HttpAnswer } from "./listing";
import { apiListing } from "./listing-stub";

const DEC_2026 = [
  "FY2026_All_Contracts_Full_20261219.zip",
  "FY(All)_All_Contracts_Delta_20261216.zip",
  "FY2025_All_Contracts_Full_20261216.zip",
  "FY2026_All_Assistance_Full_20261219.zip",
  "FY(All)_All_Assistance_Delta_20261215.zip",
];
const at = (date: string) => ({ lastArchiveDate: date, lastRunType: "delta" as const, lastRunAt: "t" });
const says = (status: number, body: string) => ({ post: async (): Promise<HttpAnswer> => ({ status, body }) });

test("a 403 page is not a listing: the plan throws, in every mode", async () => {
  const refused = says(403, "<!DOCTYPE html>\n<html><title>403 Forbidden</title></html>");
  for (const run of [
    () => planRun("contracts", at("20261216"), 2027, refused),
    () => planRun("contracts", null, 2027, refused),
    () => planRun("contracts", at("20261216"), 2027, { ...refused, force: true }),
    () => planRun("contracts", at("20261216"), 2027, { ...refused, fullFy: 2025 }),
  ]) {
    await assert.rejects(run, (e: unknown) => e instanceof ListingError && /HTTP 403, not a listing: <!DOCTYPE html>/.test(e.message));
  }
});

test("200 with a body that is no listing throws too", async () => {
  await assert.rejects(listMonthlyFiles("contracts", 2026, says(200, "<html>")), /not JSON/);
  await assert.rejects(listMonthlyFiles("contracts", 2026, says(200, "{}")), /no monthly_files/);
  await assert.rejects(listMonthlyFiles("contracts", 2026, says(200, "null")), /no monthly_files/);
});

test("an empty listing, or one with no file of the category, is a failure and not 'nothing new'", async () => {
  await assert.rejects(planRun("contracts", at("20261216"), 2027, says(200, `{"monthly_files":[]}`)), /names no Contracts file at all/);
  const other = `{"monthly_files":[{"file_name":"FY(All)_All_Assistance_Delta_20261215.zip"}]}`;
  await assert.rejects(planRun("contracts", at("20261216"), 2027, says(200, other)), /names no Contracts file at all/);
  // A Full but no delta: a delta run still cannot say that nothing is new.
  const fullOnly = `{"monthly_files":[{"file_name":"FY2027_All_Contracts_Full_20270119.zip"}]}`;
  await assert.rejects(planRun("contracts", at("20261216"), 2027, says(200, fullOnly)), /names no Contracts delta/);
});

test("nothing newer: the listing was read, and its delta is ours already", async () => {
  const b = apiListing(DEC_2026);
  const plan = await planRun("contracts", at("20261216"), 2027, b);
  assert.equal(plan.nothingToDo, true);
  assert.equal(plan.error, undefined);
  assert.equal(plan.baselineAfter, null, "the baseline does not move");
  assert.deepEqual(b.sized, [], "no HEAD for a file that is not read");
});

test("a delta run: one request to the API, the size from a HEAD, the parentheses escaped", async () => {
  const b = apiListing(DEC_2026, { "FY(All)_All_Contracts_Delta_20261216.zip": 1_190_233_396 });
  const urls: string[] = [];
  const post = b.post!;
  const plan = await planRun("contracts", at("20261116"), 2027, { ...b, post: (u, p) => { urls.push(u); return post(u, p); } });
  assert.deepEqual(urls, [LIST_URL]);
  assert.deepEqual(plan.files.map((f) => [f.name, f.size]), [["FY(All)_All_Contracts_Delta_20261216.zip", 1_190_233_396]]);
  assert.match(plan.files[0]!.url, /FY%28All%29_All_Contracts_Delta_20261216\.zip$/);
  assert.equal(plan.baselineAfter, "20261216");
  assert.equal(plan.chain?.longest_step_days, 30);
  assert.equal(plan.chain?.broken, false);
});

test("a broken chain refuses; --accept-gap reads it and says so", async () => {
  // Prod on 2026-12-26: baseline 09-24, one delta listed, of 12-16.
  const refused = await planRun("contracts", at("20260924"), 2027, apiListing(DEC_2026));
  assert.match(refused.error ?? "", /^Refused: 83 days lie between our Contracts baseline 20260924 and the delta of 20261216, more than 45/);
  const accepted = await planRun("contracts", at("20260924"), 2027, { ...apiListing(DEC_2026), acceptGap: true });
  assert.equal(accepted.error, undefined);
  assert.deepEqual([accepted.chain?.broken, accepted.chain?.accepted, accepted.chain?.full_in_plan], [true, true, null]);
});

test("--force: the Full, then the unread delta although it is dated before the Full; the gap is covered", async () => {
  const plan = await planRun("contracts", at("20260924"), 2027, { ...apiListing(DEC_2026), force: true });
  assert.equal(plan.error, undefined);
  assert.deepEqual(plan.files.map((f) => f.name), [
    "FY2026_All_Contracts_Full_20261219.zip", "FY(All)_All_Contracts_Delta_20261216.zip",
  ]);
  assert.equal(plan.baselineAfter, "20261216", "the delta's date: the next delta starts there, not at the Full's");
  assert.equal(plan.chain?.full_in_plan, "FY2026_All_Contracts_Full_20261219.zip");
  // A Full older than the baseline proves nothing about what came after it.
  const old = apiListing(["FY2026_All_Contracts_Full_20260906.zip", "FY(All)_All_Contracts_Delta_20261216.zip"]);
  assert.match((await planRun("contracts", at("20260924"), 2027, { ...old, force: true })).error ?? "", /^Refused/);
});

test("no baseline: the Full and the listed delta, and no chain to judge", async () => {
  const plan = await planRun("contracts", null, 2027, apiListing(DEC_2026));
  assert.equal(plan.files.length, 2);
  assert.equal(plan.chain, null);
  const alone = await planRun("contracts", null, 2026, apiListing(["FY2026_All_Contracts_Full_20261219.zip"]));
  assert.equal(alone.baselineAfter, "20261219", "with no delta listed the Full's own date");
});

test("--fy N: that year's Full alone, and the baseline stays", async () => {
  const plan = await planRun("contracts", at("20260924"), 2027, { ...apiListing(DEC_2026), fullFy: 2025 });
  assert.deepEqual(plan.files.map((f) => f.name), ["FY2025_All_Contracts_Full_20261216.zip"]);
  assert.equal(plan.baselineAfter, null);
  assert.equal(plan.chain, null);
  assert.match((await planRun("contracts", null, 2027, { ...apiListing(DEC_2026), fullFy: 2024 })).error ?? "", /No Full Contracts archive found for FY2024/);
});

test("the chain is measured link by link: three monthly deltas are not a gap", () => {
  const files = ["20270116", "20261216", "20270216"].map((date) => ({
    name: date, url: "", date, type: "Delta" as const, fiscalYear: null, part: 1, size: null,
  }));
  const r = chainGap("20261116", files, null, false)!;
  assert.deepEqual([r.oldest_unread, r.newest_unread, r.longest_step_days, r.broken], ["20261216", "20270216", 31, false]);
  assert.equal(MAX_CHAIN_STEP_DAYS, 45);
  assert.equal(chainGap("20261216", [], null, false), null);
});

test("the new grant codes are read, the others named or skipped", () => {
  assert.deepEqual([...GRANT_CODES], ["02", "03", "04", "05", "11", "F001", "F002", "F010"]);
  for (const c of GRANT_CODES) assert.equal(classifyAssistanceCode(c), "grant");
  for (const c of ["06", "07", "08", "09", "10", "F003", "F004", "F005", "F006", "F007"]) assert.equal(classifyAssistanceCode(c), "not a grant");
  for (const c of ["F011", "12", ""]) assert.equal(classifyAssistanceCode(c), "unknown", `code ${JSON.stringify(c)} must be named in the run's metadata`);
});
