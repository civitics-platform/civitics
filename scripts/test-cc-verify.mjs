#!/usr/bin/env node
// scripts/test-cc-verify.mjs
//
// Assertion harness for scripts/cc-verify.mjs (FIX-1175) — the front-matter
// parser and the claim checks.
//
// Run:   pnpm cc:verify:test
// Exit:  0 on pass, 1 on fail.
//
// Playbook rule E10: a verifier that cannot fail is not a verifier. Every
// check below is exercised twice — once with a report that should PASS and once
// with the same report holding a claim the injected tree contradicts. The
// context is injected (no git, no fs), so the checks are exercised directly
// rather than through a scratch repo. `cc:prompt --done` is the one command run
// whole, in a folder of this test's own.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontMatter, verifyReport, loadReportFrontMatter, PASS, FAIL, UNCHECKED } from "./cc-verify.mjs";
import { renderSidecar } from "./cc-report-json.mjs";
import { readPrompt, markerBody, teardownLine, startDecision } from "./cc-prompt.mjs";
import { holdsToken, stampOf, stampText } from "./lib/cc-stamp.mjs";
import { parseDoneLog, deriveStatus } from "./lib/fix-status.mjs";
import { loadCcConfig } from "./lib/cc-config.mjs";

const failures = [];
function assertEq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures.push(`  x ${label}\n     expected: ${e}\n     actual:   ${a}`);
  else console.log(`  ok ${label}`);
}
function assertTrue(label, cond, detail = "") {
  if (cond) console.log(`  ok ${label}`);
  else failures.push(`  x ${label}${detail ? `\n     ${detail}` : ""}`);
}

// -- 1. front-matter parser -------------------------------------------------
console.log("parseFrontMatter:");
const FM_TEXT = [
  "---",
  "cc: 122",
  "prompt: cc-prompt-122-something.md",
  "started_at: 2026-09-12T04:00:00Z",
  "head_before: aaaaaaa1",
  "head_after: dddddddd",
  "commits:",
  "  - {sha: aaaaaaa1, subject: first commit, with a comma}",
  "  - {sha: bbbbbbb2, subject: second}",
  "fixes_closed: [FIX-100, FIX-101]",
  "fixes_filed: [FIX-200]",
  "fixes_reopened: [FIX-300]",
  "migrations_pushed: []",
  "prod_writes: none",
  "ci: green",
  "stopped_items:",
  "  - item four refused because the tree disagreed",
  "---",
  "",
  "# body",
].join("\n");

const fm = parseFrontMatter(FM_TEXT);
assertEq("scalar", fm.cc, "122");
assertEq("inline list", fm.fixes_closed, ["FIX-100", "FIX-101"]);
assertEq("empty inline list", fm.migrations_pushed, []);
assertEq("block list of maps — count", fm.commits.length, 2);
assertEq("map keys", fm.commits[0].sha, "aaaaaaa1");
assertTrue(
  "a comma INSIDE a map value does not split the entry",
  fm.commits[0].subject === "first commit, with a comma",
  `got ${JSON.stringify(fm.commits[0].subject)}`,
);
assertEq("block list of scalars", fm.stopped_items, ["item four refused because the tree disagreed"]);
assertEq("CRLF front matter parses", parseFrontMatter(FM_TEXT.replace(/\n/g, "\r\n")).ci, "green");
let threw = null;
try {
  parseFrontMatter("# no front matter\n");
} catch (e) {
  threw = e;
}
assertTrue("a report with no front matter throws", threw !== null);

// -- 2. the checks, against an injected tree --------------------------------
// aaaaaaa1 + bbbbbbb2 are on trunk. ccccccc3 exists but is NOT (an unmerged
// branch — the FIX-461 shape). eeeeeee5 does not exist at all.
const ON_TRUNK = new Set(["aaaaaaa1", "bbbbbbb2", "dddddddd"]);
const EXISTS = new Set([...ON_TRUNK, "ccccccc3"]);

const DONE_LOG = [
  "2026-09-12 | FIX-100 | aaaaaaa1 | local-only | closed by this run",
  "2026-09-12 | FIX-101 | bbbbbbb2 | local+prod | also closed by this run",
  "2026-01-01 | FIX-102 | 99999999 | local-only | closed MONTHS ago by someone else",
  "2026-09-12 | FIX-300 | aaaaaaa1 | local-only | closed",
  "2026-09-12 | FIX-300 | reopen | reopen | reopened by bbbbbbb2 it came back",
  "2026-09-12 | FIX-301 | aaaaaaa1 | local-only | closed and never reopened",
].join("\n");

const ctx = {
  statusMap: deriveStatus(parseDoneLog(DONE_LOG)),
  fixesText: "- 🟠 M — **filed** — body <!--id:FIX-200-->",
  archiveText: "",
  trunkRef: "origin/main",
  resolveSha: (sha) => (EXISTS.has(sha) ? sha : null),
  isAncestor: (sha) => ON_TRUNK.has(sha),
  fileOnTrunk: (rel) => rel === "supabase/migrations/20260912000000_real.sql",
  ciRuns: [{ headSha: "dddddddd00", status: "completed", conclusion: "success", databaseId: 42 }],
};

const verdictFor = (results, needle) =>
  results.find((r) => r.claim.includes(needle))?.verdict ?? "(no such claim)";

console.log("\nverifyReport — the good report:");
const good = verifyReport(fm, ctx);
assertEq("no FAILs", good.filter((r) => r.verdict === FAIL).map((r) => r.claim), []);
assertEq("commit on trunk passes", verdictFor(good, "commit aaaaaaa1 is on"), PASS);
assertEq("head_after on trunk passes", verdictFor(good, "head_after is on"), PASS);
assertEq("close attributed to this run passes", verdictFor(good, "FIX-100 closed by this run"), PASS);
assertEq("filed marker passes", verdictFor(good, "FIX-200 filed"), PASS);
assertEq("reopen passes", verdictFor(good, "FIX-300 reopened"), PASS);
assertEq("empty migrations passes", verdictFor(good, "migrations_pushed[] empty"), PASS);
assertEq("prod_writes: none passes", verdictFor(good, "prod_writes: none"), PASS);
assertEq("ci green cross-checked against gh", verdictFor(good, "ci: green"), PASS);

// -- 3. THE FIXTURE THE PROMPT ASKS FOR: one wrong sha, one wrong close -----
console.log("\nverifyReport — one wrong sha, one wrong close (must FAIL FAIL):");
const badFm = parseFrontMatter(
  FM_TEXT
    // ccccccc3 exists but is off-trunk — the stranded-PR shape.
    .replace("{sha: bbbbbbb2, subject: second}", "{sha: ccccccc3, subject: second}")
    // FIX-102 is genuinely closed, but by a commit that is not this run's.
    .replace("fixes_closed: [FIX-100, FIX-101]", "fixes_closed: [FIX-100, FIX-102]"),
);
const bad = verifyReport(badFm, ctx);
assertEq("off-trunk commit FAILs", verdictFor(bad, "commit ccccccc3 is on"), FAIL);
assertEq("close not attributable to this run FAILs", verdictFor(bad, "FIX-102 closed by this run"), FAIL);
assertEq("exactly two FAILs", bad.filter((r) => r.verdict === FAIL).length, 2);
assertTrue(
  "the off-trunk FAIL says why",
  /NOT an ancestor/.test(bad.find((r) => r.claim.includes("ccccccc3"))?.detail ?? ""),
);
assertTrue(
  "the close FAIL names the rows it did find",
  /99999999/.test(bad.find((r) => r.claim.includes("FIX-102"))?.detail ?? ""),
);

// -- 4. the remaining failure modes, one case each ---------------------------
console.log("\nverifyReport — the other ways a claim can be wrong:");
const mk = (repl) => parseFrontMatter(repl.reduce((t, [a, b]) => t.replace(a, b), FM_TEXT));

assertEq(
  "a sha that does not exist at all FAILs",
  verdictFor(verifyReport(mk([["{sha: aaaaaaa1", "{sha: eeeeeee5"]]), ctx), "commit eeeeeee5 exists"),
  FAIL,
);
assertEq(
  "claiming a close with no done.log row FAILs",
  verdictFor(verifyReport(mk([["[FIX-100, FIX-101]", "[FIX-999]"]]), ctx), "FIX-999 closed"),
  FAIL,
);
assertEq(
  "claiming a file for an id with no marker FAILs",
  verdictFor(verifyReport(mk([["fixes_filed: [FIX-200]", "fixes_filed: [FIX-201]"]]), ctx), "FIX-201 filed"),
  FAIL,
);
assertEq(
  "claiming a reopen for an id that derives CLOSED FAILs",
  verdictFor(verifyReport(mk([["fixes_reopened: [FIX-300]", "fixes_reopened: [FIX-301]"]]), ctx), "FIX-301 reopened"),
  FAIL,
);
// FIX-1595: the claim is about the run. The span is the UTC days of started_at
// → finished_at, both ends included; here 2026-09-12 23:30Z → 2026-09-13.
{
  const log = [
    "2026-09-12 | FIX-310 | reopen | reopen | reopened on the run's first day",
    "2026-09-20 | FIX-310 | 99999999 | local-only | closed by a later run",
    "2026-09-13 | FIX-311 | reopen | reopen | reopened on the run's last day",
    "2026-09-13 | FIX-311 | 99999999 | local-only | closed the same day",
    "2026-09-11 | FIX-312 | reopen | reopen | the day before the run",
    "2026-09-20 | FIX-312 | 99999999 | local-only | closed",
    "2026-09-14 | FIX-313 | reopen | reopen | the day after the run",
    "2026-09-20 | FIX-313 | 99999999 | local-only | closed",
    "2026-09-12 | FIX-301 | aaaaaaa1 | local-only | closed in the run, never reopened",
  ].join("\n");
  const c = { ...ctx, statusMap: deriveStatus(parseDoneLog(log)) };
  const START = "started_at: 2026-09-12T04:00:00Z";
  // 17:30-07:00 on the 12th is 00:30Z on the 13th: the days are UTC, like the rows.
  const SPAN = "started_at: 2026-09-12T16:30:00-07:00\nfinished_at: 2026-09-12T17:30:00-07:00";
  const run = (id, times) =>
    verifyReport(mk([["fixes_reopened: [FIX-300]", `fixes_reopened: [${id}]`], [START, times]]), c);
  const row = (id, times = SPAN) => run(id, times).find((r) => r.claim === `${id} reopened`);

  assertEq("reopened inside the run, closed after it: passes", row("FIX-310").verdict, PASS);
  assertTrue("...and the line says it is closed since", /closed since \(last row 99999999\)/.test(row("FIX-310").detail));
  assertEq("reopened on the run's last UTC day: passes", row("FIX-311").verdict, PASS);
  assertEq("its only reopen row is the day before the run: FAILs", row("FIX-312").verdict, FAIL);
  assertEq("its only reopen row is the day after the run: FAILs", row("FIX-313").verdict, FAIL);
  assertTrue("...and the line names the days it looked in", /2026-09-12\.\.2026-09-13/.test(row("FIX-313").detail));
  assertEq("closed inside the run and never reopened: FAILs", row("FIX-301").verdict, FAIL);
  assertEq("no finished_at: a closed id FAILs as before", row("FIX-310", START), {
    verdict: FAIL,
    claim: "FIX-310 reopened",
    detail: "derives CLOSED (last row 99999999)",
  });
  assertEq("a finished_at with no zone reads as none", row("FIX-310", `${START}\nfinished_at: 2026-09-12T05:00`).verdict, FAIL);
}
assertEq(
  "a migration file not on trunk FAILs",
  verdictFor(verifyReport(mk([["migrations_pushed: []", "migrations_pushed: [20260101000000_ghost.sql]"]]), ctx),
    "migration 20260101000000_ghost.sql is on"),
  FAIL,
);
assertEq(
  "a migration file that IS on trunk passes",
  verdictFor(verifyReport(mk([["migrations_pushed: []", "migrations_pushed: [20260912000000_real.sql]"]]), ctx),
    "migration 20260912000000_real.sql is on"),
  PASS,
);
assertEq(
  "...but whether it reached Pro is UNCHECKED, never a silent pass",
  verdictFor(verifyReport(mk([["migrations_pushed: []", "migrations_pushed: [20260912000000_real.sql]"]]), ctx),
    "applied to Pro"),
  UNCHECKED,
);
assertEq(
  "omitting prod_writes FAILs",
  verdictFor(verifyReport(mk([["prod_writes: none", "prod_writes:"]]), ctx), "prod_writes stated"),
  FAIL,
);
assertEq(
  "describing prod writes is UNCHECKED (a human reads it)",
  verdictFor(verifyReport(mk([["prod_writes: none", "prod_writes: one rebuild on prod"]]), ctx), "prod_writes described"),
  UNCHECKED,
);
assertEq(
  "omitting ci FAILs",
  verdictFor(verifyReport(mk([["ci: green", "ci:"]]), ctx), "ci stated"),
  FAIL,
);
// FIX-1597: `ci: green` is about the report's own commits, never about the newest run
// on main. The report's are aaaaaaa1 and bbbbbbb2, then head_after dddddddd. ciFor()
// has its own tests, in test-cc-landing.mjs.
{
  const ciRun = (headSha, conclusion, databaseId = 42) => ({ headSha: `${headSha}00`, status: "completed", conclusion, databaseId });
  const going = (headSha) => ({ headSha: `${headSha}00`, status: "in_progress", conclusion: "", databaseId: 42 });
  const ciLine = (ciRuns, report = fm) => {
    const { verdict, detail } = verifyReport(report, { ...ctx, ciRuns }).find((r) => r.claim === "ci: green");
    return [verdict, detail];
  };
  const NO_RUN = [UNCHECKED, "no tests.yml run for any commit of this run among the newest 100"];
  for (const [label, runs, want] of [
    ["the last commit has no run and the code commit is green: passes, naming it", [ciRun("bbbbbbb2", "success")], [PASS, "bbbbbbb2"]],
    ["red: FAILs, naming the run", [ciRun("dddddddd", "failure")], [FAIL, "red 42 (dddddddd)"]],
    ["the code commit is red and an older one green: FAILs", [ciRun("bbbbbbb2", "failure"), ciRun("aaaaaaa1", "success", 41)], [FAIL, "red 42 (bbbbbbb2)"]],
    ["running", [going("dddddddd")], [UNCHECKED, "its run is still going"]],
    ["cancelled: neither", [ciRun("dddddddd", "cancelled")], [UNCHECKED, "cancelled 42 (dddddddd)"]],
    ["no commit has a run, whatever the newest one is", [ciRun("99999999", "success")], NO_RUN],
    ["no runs at all", [], NO_RUN],
    ["the newest run is red and another report's, this one's own is green: passes", [ciRun("99999999", "failure", 43), ciRun("dddddddd", "success")], [PASS, "dddddddd"]],
    ["the reverse: FAILs", [ciRun("99999999", "success", 43), ciRun("dddddddd", "failure")], [FAIL, "red 42 (dddddddd)"]],
    ["the newest run is going and another report's, this one's own is green: passes", [going("99999999"), ciRun("dddddddd", "success")], [PASS, "dddddddd"]],
    ["gh unavailable: not passed quietly", null, [UNCHECKED, "gh unavailable — not cross-checked"]],
    ["an answer that is no list of runs", { message: "Not Found" }, [UNCHECKED, "gh's answer has no headSha"]],
  ]) assertEq(`ci: green — ${label}`, ciLine(runs), want);
  const bare = parseFrontMatter("---\ncc: 122\nci: green\n---\n");
  assertEq("ci: green — a report that names no commit", ciLine([ciRun("dddddddd", "success")], bare), [UNCHECKED, "the report names no commit"]);
}
assertEq(
  "a missing head_after FAILs",
  verdictFor(verifyReport(mk([["head_after: dddddddd", "head_after:"]]), ctx), "front matter has `head_after`"),
  FAIL,
);

// -- 3. the cc-<n>.json sidecar --------------------------------------------
// The sidecar is generated from the .md (`pnpm cc:json`), so the only way the
// two can disagree is a hand edit to one of them — which is exactly the report
// a verifier must not pass. Both directions are exercised: a disagreement FAILs,
// and a report with no sidecar at all still verifies from the .md.
console.log("\n.json sidecar:");

const SIDECAR_MD = "/fake/docs/cc/reports/cc-999.md";
const SIDECAR_JSON = "/fake/docs/cc/reports/cc-999.json";

// A tiny injected fs so the loader is exercised without touching disk.
const io = (files) => ({
  existsSync: (p) => Object.prototype.hasOwnProperty.call(files, p),
  readFileSync: (p) => {
    if (!Object.prototype.hasOwnProperty.call(files, p)) throw new Error(`ENOENT ${p}`);
    return files[p];
  },
});

// (a) agreeing sidecar — read from the .json, no drift
const agreeing = JSON.stringify(parseFrontMatter(FM_TEXT), null, 2);
const okLoad = loadReportFrontMatter(SIDECAR_MD, io({ [SIDECAR_MD]: FM_TEXT, [SIDECAR_JSON]: agreeing }));
assertEq("agreeing sidecar → source json", okLoad.source, "json");
assertEq("agreeing sidecar → no drift", okLoad.drift, null);
assertEq(
  "agreeing sidecar → PASS",
  verdictFor(
    verifyReport(okLoad.fm, { ...ctx, frontMatterSource: okLoad.source, frontMatterDrift: okLoad.drift }),
    "cc-<n>.json agrees",
  ),
  PASS,
);

// (b) the two DISAGREE — the .json still names an old head. FAIL.
const stale = JSON.stringify({ ...parseFrontMatter(FM_TEXT), head_after: "0000000f" }, null, 2);
const driftLoad = loadReportFrontMatter(SIDECAR_MD, io({ [SIDECAR_MD]: FM_TEXT, [SIDECAR_JSON]: stale }));
assertTrue("disagreeing sidecar → drift is reported", driftLoad.drift !== null, `drift was ${driftLoad.drift}`);
assertTrue(
  "disagreeing sidecar → drift names the key",
  String(driftLoad.drift).includes("head_after"),
  `drift was ${driftLoad.drift}`,
);
assertEq(
  "disagreeing sidecar → FAIL",
  verdictFor(
    verifyReport(driftLoad.fm, { ...ctx, frontMatterSource: driftLoad.source, frontMatterDrift: driftLoad.drift }),
    "cc-<n>.json agrees",
  ),
  FAIL,
);

// (c) no sidecar at all — fall back to the .md and still PASS.
const mdOnly = loadReportFrontMatter(SIDECAR_MD, io({ [SIDECAR_MD]: FM_TEXT }));
assertEq("no sidecar → source md", mdOnly.source, "md");
assertEq("no sidecar → no drift", mdOnly.drift, null);
assertEq("no sidecar → front matter still parsed", mdOnly.fm.head_after, "dddddddd");
assertEq(
  "no sidecar → PASS via fallback",
  verdictFor(
    verifyReport(mdOnly.fm, { ...ctx, frontMatterSource: mdOnly.source, frontMatterDrift: mdOnly.drift }),
    "front matter read from the .md",
  ),
  PASS,
);

// (d) an unparseable sidecar is drift, not a crash.
const brokenLoad = loadReportFrontMatter(SIDECAR_MD, io({ [SIDECAR_MD]: FM_TEXT, [SIDECAR_JSON]: "{not json" }));
assertEq("unparseable sidecar → falls back to the .md", brokenLoad.source, "md");
assertTrue("unparseable sidecar → reported as drift", String(brokenLoad.drift).includes("not valid JSON"));

// (e) the generator's output is exactly what the loader expects to agree with.
assertEq("renderSidecar round-trips through the loader", renderSidecar(FM_TEXT).trim(), agreeing.trim());

// -- 5. lane / project / owed (FIX-1242) --------------------------------------
// Each field is exercised with the shape that should PASS and the wrong-but-
// green shapes a report could plausibly carry (rule 105): a lane the config
// does not list, a project with no plan file, an owed entry that looks like a
// claim and checks nothing.
console.log("\nlane / project / owed (FIX-1242):");

const PLANS = new Set(["paced-ops", "cc-loop"]);
const laneCtx = { ...ctx, lanes: ["ops", "fec", "app", "hygiene", "design"], projectExists: (s) => PLANS.has(s) };
const withFm = (lines, base = FM_TEXT) => parseFrontMatter(base.replace("ci: green", ["ci: green", ...lines].join("\n")));

// The parser carries the owed shape unchanged — a colon inside `after`'s
// instant does not split the pair (splitMapPairs keys on `, word:`, and a
// pair splits on its FIRST colon).
const owedFm = withFm([
  "lane: hygiene",
  "project: cc-loop",
  "owed:",
  '  - {fix: FIX-969, after: 2026-09-29T15:00Z, what: "jobid 17 crawl, then: a colon"}',
  "  - {fix: FIX-1189, what: a week of rows, after: 2026-10-06}",
]);
assertEq("owed inline map — after survives its colons", owedFm.owed[0].after, "2026-09-29T15:00Z");
assertEq("owed inline map — a quoted what keeps its comma and colon", owedFm.owed[0].what, "jobid 17 crawl, then: a colon");
assertEq("owed inline map — key order does not matter", owedFm.owed[1].after, "2026-10-06");

const good5 = verifyReport(owedFm, laneCtx);
assertEq("a well-formed lane/project/owed report has no FAILs", good5.filter((r) => r.verdict === FAIL).map((r) => r.claim), []);
assertEq("lane: hygiene passes", verdictFor(good5, "lane: hygiene"), PASS);
assertEq("project naming a plan file passes", verdictFor(good5, "project cc-loop names a plan file"), PASS);
assertEq("owed[0] passes", verdictFor(good5, "owed[0] FIX-969"), PASS);

assertEq(
  "a lane the config does not list FAILs (lane: fec2)",
  verdictFor(verifyReport(withFm(["lane: fec2"]), laneCtx), "is a report lane"),
  FAIL,
);
assertEq(
  "a report in the plan-only design lane FAILs",
  verdictFor(verifyReport(withFm(["lane: design"]), laneCtx), "is a report lane"),
  FAIL,
);
assertEq(
  "a project with no plan file FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "project: nope"]), laneCtx), "project nope names a plan file"),
  FAIL,
);
assertEq(
  "a project that is not a slug FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "project: ../../etc"]), laneCtx), "names a plan file"),
  FAIL,
);
assertEq(
  "a project with no lookup available is UNCHECKED, never a silent pass",
  verdictFor(verifyReport(withFm(["lane: ops", "project: paced-ops"]), { ...laneCtx, projectExists: undefined }), "names a plan file"),
  UNCHECKED,
);
assertEq(
  "owed entry with a fix that is not FIX-NNN FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "owed:", "  - {fix: 969, after: 2026-09-29, what: x}"]), laneCtx), "owed[0] is well-formed"),
  FAIL,
);
assertEq(
  "owed entry whose after is not a date FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "owed:", "  - {fix: FIX-969, after: Tuesday, what: x}"]), laneCtx), "owed[0] is well-formed"),
  FAIL,
);
assertEq(
  "owed entry with a zoneless instant FAILs (it would shift by the writer's offset)",
  verdictFor(verifyReport(withFm(["lane: ops", "owed:", "  - {fix: FIX-969, after: 2026-09-29T15:00, what: x}"]), laneCtx), "owed[0] is well-formed"),
  FAIL,
);
assertEq(
  "owed entry with no after FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "owed:", "  - {fix: FIX-969, what: x}"]), laneCtx), "owed[0] is well-formed"),
  FAIL,
);
assertEq(
  "owed as a scalar (owed: none) FAILs",
  verdictFor(verifyReport(withFm(["lane: ops", "owed: none"]), laneCtx), "owed is a list"),
  FAIL,
);
assertEq("owed: [] passes", verdictFor(verifyReport(withFm(["lane: ops", "owed: []"]), laneCtx), "nothing owed"), PASS);
assertEq(
  "pre-172 report with no lane is UNCHECKED (no lane — pre-FIX-1242)",
  verdictFor(verifyReport(fm, laneCtx), "lane stated"),
  UNCHECKED,
);
assertTrue(
  "…and says why",
  /pre-FIX-1242/.test(verifyReport(fm, laneCtx).find((r) => r.claim === "lane stated")?.detail ?? ""),
);
assertEq(
  "cc-172 with no lane FAILs",
  verdictFor(verifyReport(parseFrontMatter(FM_TEXT.replace("cc: 122", "cc: 172")), laneCtx), "lane stated"),
  FAIL,
);

// -- 6. the prompt reader (`pnpm cc:prompt`, /cc Step 1) -----------------------
console.log("\nreadPrompt (cc:prompt):");
const PROMPT_FM = [
  "---",
  "cc: 171",
  "lane: hygiene",
  "project: cc-loop",
  "when: any",
  "attended: unattended-ok",
  "posture: code-only",
  "concurrent_with: [168, 170]",
  "---",
  "",
  "# cc-171 — the lane board",
  "",
  "body",
].join("\n");
const pOpts = { n: 171, lanes: laneCtx.lanes, projectExists: (s) => PLANS.has(s) };
const p1 = readPrompt(PROMPT_FM, pOpts);
assertEq("prompt front matter parses with the one reader", p1.front_matter?.lane, "hygiene");
assertEq("concurrent_with parses as a list (of strings)", p1.front_matter?.concurrent_with, ["168", "170"]);
assertEq("a well-formed prompt has no problems", p1.problems, []);
assertEq("…and no abort", p1.abort, null);
assertEq("title is the first heading after the front matter, cc prefix dropped", p1.title, "the lane board");
assertTrue(
  "a cc: that disagrees with the filename aborts, naming both numbers",
  /cc: 171.*172/.test(readPrompt(PROMPT_FM, { ...pOpts, n: 172 }).abort ?? ""),
);
const legacy = readPrompt("# cc-120 — an old prompt\n\nbody\n", pOpts);
assertEq("a prompt with no front matter reads (null), it does not throw", legacy.front_matter, null);
assertEq("…and does not abort", legacy.abort, null);
assertTrue("…and says why", /no front matter/.test(legacy.problems.join(" ")));
assertEq("…title still found", legacy.title, "an old prompt");
const badPrompt = readPrompt(
  PROMPT_FM.replace("lane: hygiene", "lane: fec2").replace("when: any", "when: Tuesday").replace("posture: code-only", "posture: yolo"),
  pOpts,
);
assertEq("prompt problems: lane, when, posture", badPrompt.problems.length, 3);
assertEq("prompt problems do not abort", badPrompt.abort, null);

// cc-525 — kind / fix / step / desk, for the CC runner. One case per rule, each
// asserting the exact problems, so a rule that fires twice or on the wrong key fails.
console.log("\nkind / fix / step / desk (cc:prompt, cc-525):");
{
  // `desks` is NOT the default list, so a check that ignored it would fail here.
  const probs = (lines, { base = PROMPT_FM, ...o } = {}) =>
    readPrompt(base.replace("posture: code-only", ["posture: code-only", ...lines].join("\n")), { ...pOpts, desks: ["ops", "app", "night"], ...o }).problems;
  const noProject = PROMPT_FM.replace("project: cc-loop\n", "");
  assertEq("kind: prompt reads as absent does", probs(["kind: prompt"]), []);
  assertEq("an unknown kind is a problem", probs(["kind: chore"]), ["kind: `chore` is not one of prompt | fix | step"]);
  assertEq("kind: fix with a FIX id is clean", probs(["kind: fix", "fix: FIX-1591"]), []);
  assertEq("kind: fix without fix: is a problem", probs(["kind: fix"]), ["fix: required when `kind: fix`"]);
  assertEq("a malformed fix id is a problem", probs(["kind: fix", "fix: 1591"]), ["fix: `1591` does not match FIX-NNN"]);
  assertEq("fix: with no kind is a problem", probs(["fix: FIX-1591"]), ["fix: only with `kind: fix`, not `prompt`"]);
  assertEq("fix: with kind: step is a problem", probs(["kind: step", "step: s3", "fix: FIX-1591"]), ["fix: only with `kind: fix`, not `step`"]);
  assertEq("kind: step with step: and project: is clean", probs(["kind: step", "step: s3"]), []);
  assertEq("kind: step without step: is a problem", probs(["kind: step"]), ["step: required when `kind: step`"]);
  assertEq("a blank step id counts as none", probs(["kind: step", 'step: "  "']), ["step: required when `kind: step`"]);
  assertEq("kind: step without project: is a problem", probs(["kind: step", "step: s3"], { base: noProject }), ["project: required when `kind: step`"]);
  assertEq("step: with no kind is a problem", probs(["step: s3"]), ["step: only with `kind: step`, not `prompt`"]);
  assertEq("desk: a configured desk is clean", probs(["desk: night"]), []);
  assertEq("desk: any other is a problem", probs(["desk: fec"]), ["desk: `fec` is not one of cc.config.json's desks (ops, app, night)"]);
  assertEq("desk: with no list passed, the default list", probs(["desk: night"], { desks: undefined }), ["desk: `night` is not one of cc.config.json's desks (ops, app, runner)"]);
  assertEq("none of the four aborts", readPrompt(PROMPT_FM.replace("when: any", "when: any\nkind: chore\ndesk: fec"), pOpts).abort, null);
  assertEq("cc.config.json's desks load", loadCcConfig().desks, ["ops", "app", "runner"]);
}

assertTrue(
  "a long title is trimmed to 160 chars",
  readPrompt(`# ${"x".repeat(400)}\n`, pOpts).title.length === 160,
);
assertEq(
  "marker body is the D4 shape",
  JSON.parse(markerBody({ n: "171", startedAt: "2026-09-28T03:43:00Z", worktree: "/w", prompt: "p.md" })),
  { cc: 171, started_at: "2026-09-28T03:43:00Z", worktree: "/w", prompt: "p.md" },
);

// FIX-1451 D4 — `--start` refuses a prompt whose when does not hold.
console.log("\nwhen_status and startDecision (cc:prompt --start, FIX-1451):");
{
  const NOWW = Date.parse("2026-11-26T02:00:00Z");
  const reports = { 317: Date.parse("2026-11-26T01:12:13Z") };
  const lookup = (n) => reports[n];
  const withWhen = (when) => readPrompt(PROMPT_FM.replace("when: any", `when: ${when}`), { ...pOpts, nowMs: NOWW, reportFinishedMs: lookup });
  const mk = { n: "171", startedAt: "2026-11-26T02:00:00Z", worktree: "/w", prompt: "p.md" };
  const noWhen = readPrompt(PROMPT_FM.replace("when: any\n", ""), { ...pOpts, nowMs: NOWW, reportFinishedMs: lookup });
  assertTrue("no when → no when_status key", !("when_status" in noWhen));
  assertEq("an invalid when → no when_status, a problem line", [("when_status" in withWhen("after cc-x")), withWhen("after cc-x").problems.length], [false, 1]);

  const ready = withWhen("after cc-317");
  assertEq("a met dep → ready", [ready.when_status?.ready, ready.when_status?.reason], [true, "cc-317 reported · ready since 2026-11-26T01:12:13Z"]);
  const dReady = startDecision({ status: ready.when_status, ...mk });
  assertEq("ready → the marker, nothing to say", [dReady.ok, dReady.line, JSON.parse(dReady.marker ?? "null")?.cc], [true, null, 171]);

  const onDep = withWhen("after cc-317, cc-303");
  assertEq("an unmet dep → not ready, waiting on it", [onDep.when_status?.ready, onDep.when_status?.waiting_on], [false, ["cc-303"]]);
  const dDep = startDecision({ status: onDep.when_status, ...mk });
  assertEq("…--start refuses, and no marker body is produced", [dDep.ok, dDep.line, dDep.marker], [false, "cc:prompt — NOT READY: waits on cc-303", null]);

  const onInstant = withWhen("after cc-317, 2026-11-26T04:00Z");
  const dInstant = startDecision({ status: onInstant.when_status, ...mk });
  assertEq("an instant still ahead → refuses, no marker", [dInstant.ok, dInstant.line, dInstant.marker], [false, "cc:prompt — NOT READY: not before 2026-11-26T04:00Z", null]);
  const pastWindow = startDecision({ status: withWhen("2026-11-25T23:15Z..2026-11-26T01:30Z").when_status, ...mk });
  assertEq("a window already closed → refuses", [pastWindow.ok, pastWindow.line], [false, "cc:prompt — NOT READY: closed at 2026-11-26T01:30Z"]);

  const dAnyway = startDecision({ status: onDep.when_status, anyway: true, ...mk });
  assertEq("--anyway → the marker, and says why it was early", [dAnyway.ok, dAnyway.line, JSON.parse(dAnyway.marker ?? "null")?.cc], [true, "cc:prompt — started early (--anyway): waits on cc-303", 171]);
  assertEq("`any` and an `at` never refuse", [startDecision({ status: withWhen("any").when_status, ...mk }).ok, startDecision({ status: withWhen("2026-12-01").when_status, ...mk }).ok], [true, true]);
}

console.log("\ncc:prompt --stamp: a time is stamped, never typed (cc-551):");
{
  const PST = "America/Los_Angeles";
  const stamped = (iso, zone = PST) => stampOf(Date.parse(iso), zone);
  assertEq("the form the headers have", stamped("2027-01-02T21:05:59Z"), "Sat 01-02 13:05 PST (21:05Z)");
  assertEq("with UTC's day where that is another one", stamped("2027-01-02T01:37:00Z"), "Fri 01-01 17:37 PST (01:37Z 01-02)");
  assertEq("on either side of UTC's midnight", ["2027-01-01T23:59:59Z", "2027-01-02T00:00:00Z"].map((t) => stamped(t)), ["Fri 01-01 15:59 PST (23:59Z)", "Fri 01-01 16:00 PST (00:00Z 01-02)"]);
  assertEq("its own midnight is 00:00; in summer the zone has its summer name; in UTC one day", [stamped("2027-01-02T08:00:00Z"), stamped("2027-07-01T19:00:00Z"), stamped("2027-01-02T01:37:00Z", "UTC")], ["Sat 01-02 00:00 PST (08:00Z)", "Thu 07-01 12:00 PDT (19:00Z)", "Sat 01-02 01:37 UTC (01:37Z)"]);

  const put = (text) => stampText(text, "NOW");
  assertEq("every one is replaced, and the line ends stay", put("a {{now}}\r\nb {{now}}\r\n"), { text: "a NOW\r\nb NOW\r\n", count: 2 });
  /** Text about the token: it is neither stamped nor a problem. */
  const code = ["a `{{now}}` b", "``x ` {{now}}``", "two lines of `a span\nwith {{now}}` in it", "```\n{{now}}\n```\n", "~~~yaml\n{{now}}\n```\n{{now}}\n~~~\n", "- item\n  ```bash\n  echo {{now}}\n  ```\n", "- ```\n  {{now}}\n  ```\n", "an open fence\n```\n{{now}}\n"];
  for (const text of code) assertEq(`left as it is: ${JSON.stringify(text)}`, [put(text), holdsToken(text)], [{ text, count: 0 }, false]);
  /** A backtick that closes nothing hides nothing. */
  const prose = ["a ` b {{now}}", "one ` here\n\n{{now}} and ` there", "- one ` here\n- {{now}} and ` there", "```\nx\n```\n{{now}}", "```inline``` {{now}}", "**Written {{now}} by x**", "`a` {{now}} `b`"];
  for (const text of prose) assertEq(`stamped: ${JSON.stringify(text)}`, put(text), { text: text.replace("{{now}}", "NOW"), count: 1 });
  assertEq("beside one in backticks, only the other", put("`{{now}}` is {{now}}, as `{{now}}` says"), { text: "`{{now}}` is NOW, as `{{now}}` says", count: 1 });

  const unstamped = `${PROMPT_FM}\n**Written {{now}}.**\n`;
  const PROBLEM = (n) => `the text holds {{now}}: pnpm cc:prompt --stamp ${n} after the last edit`;
  assertEq("a prompt that holds one has a problem, and no abort", [readPrompt(unstamped, pOpts).problems, readPrompt(unstamped, pOpts).abort], [[PROBLEM(171)], null]);
  assertEq("one that only writes about it has none", readPrompt(`${PROMPT_FM}\nWrite `+"`{{now}}`.\n", pOpts).problems, []);

  const top = mkdtempSync(join(tmpdir(), "cc-stamp-test-"));
  const dir = join(top, "prompts");
  mkdirSync(join(dir, "desk"), { recursive: true });
  const script = fileURLToPath(new URL("./cc-prompt.mjs", import.meta.url));
  const call = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: dir } });
    return [r.status, r.stdout.trim(), r.stderr.trim()];
  };
  const name = "cc-prompt-900-x.md";
  const body = `---\ncc: 900\nlane: hygiene\nwhen: any\n---\n# cc-900 — x\n\n**Written {{now}}.** Revised in place at {{now}}.\n\nThe token is \`{{now}}\`.\n`;
  writeFileSync(join(dir, name), body);
  assertEq("cc:prompt <n> names the problem, exit 0", (([status, out]) => [status, JSON.parse(out).problems])(call("900")), [0, [PROBLEM(900)]]);
  const [status, out] = call("--stamp", "900");
  const STAMP = /(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d-\d\d \d\d:\d\d \S+ \(\d\d:\d\dZ(?: \d\d-\d\d)?\)/;
  const time = STAMP.exec(out)?.[0];
  assertEq("--stamp prints the time and how many", [status, out], [0, `cc:prompt — ${time}: 2 replaced in ${name}`]);
  const after = readFileSync(join(dir, name), "utf8");
  assertEq("both got that one time, and the one in backticks is as it was", after, body.replace("Written {{now}}", `Written ${time}`).replace("at {{now}}", `at ${time}`));
  assertEq("the problem is gone", JSON.parse(call("900")[1]).problems, []);
  assertEq("stamped again it changes nothing, and says so, exit 0", [call("--stamp", "900"), readFileSync(join(dir, name), "utf8") === after], [[0, `cc:prompt — no {{now}} to replace in ${name}`, ""], true]);

  writeFileSync(join(dir, "desk/for-craig.md"), "## ops — {{now}}\n");
  writeFileSync(join(top, "outside.md"), "{{now}}\n");
  mkdirSync(join(top, "prompts-2"));
  writeFileSync(join(top, "prompts-2/beside.md"), "{{now}}\n");
  assertTrue("--file: a path in the folder, read from it", call("--stamp", "--file", "desk/for-craig.md")[0] === 0 && STAMP.test(readFileSync(join(dir, "desk/for-craig.md"), "utf8")));
  writeFileSync(join(dir, "desk/h.md"), "{{now}}\n");
  assertTrue("or a whole path", call("--stamp", "--file", join(dir, "desk/h.md"))[1].endsWith(": 1 replaced in h.md"));
  for (const path of ["../outside.md", join(top, "outside.md"), "desk/../../outside.md", "../prompts-2/beside.md", "."]) {
    const r = call("--stamp", "--file", path);
    assertTrue(`refused, outside the folder: ${path.replace(top, "TOP")}`, r[0] === 1 && r[1] === "" && /is not in the prompts folder/.test(r[2]), JSON.stringify(r));
  }
  assertEq("and nothing was written there", ["outside.md", "prompts-2/beside.md"].map((f) => readFileSync(join(top, f), "utf8")), ["{{now}}\n", "{{now}}\n"]);
  assertEq("no such file, no such prompt", [call("--stamp", "--file", "desk/none.md"), call("--stamp", "901")].map(([s, o, e]) => [s, o, /there is no |No cc-prompt-901/.test(e)]), [[1, "", true], [1, "", true]]);
  assertEq("anything else is the usage line", [["--stamp"], ["--stamp", "900", "--start"], ["--stamp", "--file"], ["--stamp", "--file", "desk/h.md", "900"], ["--stamp", "--claim"]].map((a) => call(...a)).map(([s, , e]) => [s, e.startsWith("Usage: pnpm cc:prompt --stamp")]), Array(5).fill([1, true]));
  rmSync(top, { recursive: true, force: true });
}

console.log("\nteardownLine (cc:prompt --done, cc-190):");
const MAIN = "C:/Users/Craig/Documents/Civitics/App";
assertEq(
  "a slot marker → the session:worktree:done line, run from the primary",
  teardownLine("C:/Users/Craig/Documents/Civitics/civitics-worktrees/fix-1271", MAIN),
  `teardown next (two calls; the second must START outside the tree): cd "${MAIN}"   then   pnpm session:worktree:done 1271`,
);
assertEq(
  "Windows separators and a trailing slash resolve the same slot",
  teardownLine("C:\\Users\\Craig\\Documents\\Civitics\\civitics-worktrees\\fix-1263-land\\", MAIN),
  `teardown next (two calls; the second must START outside the tree): cd "${MAIN}"   then   pnpm session:worktree:done 1263-land`,
);
assertTrue(
  "a marker naming the primary checkout records no slot (cc-191 ran --start there)",
  /primary checkout.*records no slot/.test(teardownLine("c:/users/craig/documents/civitics/app/", MAIN)),
);
assertTrue("no marker → tear down by name", /tear down by name/.test(teardownLine(null, MAIN)));
assertTrue(
  "a path that is not a slot is left to a human, never torn down",
  /not a session:worktree slot/.test(teardownLine("D:/elsewhere/tree", MAIN)),
);

console.log("\ncc:prompt --done, with and without a .launch (cc-534):");
{
  const dir = mkdtempSync(join(tmpdir(), "cc-done-test-"));
  const script = fileURLToPath(new URL("./cc-prompt.mjs", import.meta.url));
  /** `--done` for cc-900 in a prompts folder holding `files`; its lines, and what is left there. */
  const finish = (files) => {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    const res = spawnSync(process.execPath, [script, "900", "--done"], { encoding: "utf8", env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: dir } });
    const left = readdirSync(dir);
    for (const name of left) rmSync(join(dir, name));
    return [res.status, res.stdout.trim().split("\n").map((l) => l.split(dir).join("DIR").replace(/\\/g, "/")), left];
  };
  const marker = { "cc-900.running": JSON.stringify({ cc: 900, worktree: "C:/x/civitics-worktrees/fix-900" }) };
  const ends = "started by the runner: end here — the runner renders the board and sweeps this worktree";
  const removed = "cc:prompt — removed DIR/cc-900.running.";
  const byHand = finish(marker);
  assertTrue("started by hand: the teardown line, as before", byHand[0] === 0 && /^teardown next .*session:worktree:done 900$/.test(byHand[1][0]) && byHand[1][1] === removed && byHand[2].length === 0, JSON.stringify(byHand));
  assertEq("started by the runner: it ends here, and the .launch stays", finish({ ...marker, "cc-900.launch": "{}" }), [0, [ends, removed], ["cc-900.launch"]]);
  assertEq("another run's .launch is not this one's", finish({ ...marker, "cc-901.launch": "{}" })[1][0], byHand[1][0]);
  assertEq("started by the runner, and the marker is already gone", finish({ "cc-900.launch": "{}" }), [0, ["cc:prompt — no marker at DIR/cc-900.running (nothing to remove).", ends], ["cc-900.launch"]]);
  assertTrue("by hand, and the marker is already gone: tear down by name", /tear down by name/.test(finish({})[1][1]));
  const step4 = readFileSync(new URL("../.claude/commands/cc.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  assertTrue("/cc Step 4 quotes the line that --done prints", step4.includes(ends));
  rmSync(dir, { recursive: true, force: true }); // this test's own folder
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("\ncc:verify:test — all assertions passed.");
