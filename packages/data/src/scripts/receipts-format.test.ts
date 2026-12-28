/**
 * FIX-1176 — the verdict matrix and the renderer, over fixtures.
 *
 * Runs via:  tsx --test src/scripts/receipts-format.test.ts
 *
 * receipts-format.ts is pure by construction so that the part which decides
 * what a number MEANS can be tested without a database. The DB layer in
 * receipts-daily.ts is the only untested seam, and it is the same direct-pg
 * read path scripts/db-query.mjs and the canary already use.
 *
 * The matrix below is the point. Getting `skipped` to outrank `missing` is the
 * whole reason this file exists: the FIX-950 interlock turns a firing into a
 * `skipped` row on purpose, and every shared freshness reader counts only
 * `complete` and therefore cannot tell a deliberate skip from a missed cycle
 * (FIX-1177). The receipts file must.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type Band,
  type Bands,
  type JobFiring,
  type ReceiptsData,
  BURST_THRESHOLD,
  compareToBand,
  fmtSeconds,
  nominalDate,
  renderJson,
  renderMarkdown,
  RUN_IN_PROGRESS,
  runConclusionCell,
  verdictFor,
  verdictsFor,
  monthlyNotYetDue,
  votesCongressLines,
  votesSkipsLine,
  promotionLines,
  tagRulesKeptLine,
  VERCEL_LIVENESS_STALE_MIN,
  vercelLivenessVerdict,
  BOX_HEALTH_MEM_STALE_MIN,
  BOX_HEALTH_PROBE_STALE_MIN,
  boxHealthLines,
  stampLivenessVerdict,
  legislatorIdsLines,
  legislatorIdsBindLines,
  LEGISLATOR_IDS_STALE_HOURS,
  type LegislatorIdsSection,
  type CrawlSkips,
  CRAWL_SKIP_REASONS,
  crawlSkipLines,
  parkedArmLines,
  unitDispatcherFromStatus,
  unitDispatcherLine,
  stallMinutesLine,
  cronJobBudgetLine,
  dispatchedFirings,
  dispatchedLines,
  type DispatchLogReapedRow,
  crawlSkipsBaselineFrom,
  previousNominalDay,
  memoryWindow,
  bankMemoryWindow,
  keptMemoryDay,
  restartLinesText,
  vacuumLeftKeys,
  vacuumLeftLines,
  fecLandingLines,
  fecLandingRows,
  type FecLandingRow,
  jobRegistrySnapshot,
  PERSON_LINKS_HEADING,
  personLinksCostLine,
  personLinksLines,
  personLinksWanted,
} from "./receipts-format";
import type { PromotionsBlock } from "../pipelines/congress/promote-candidates";
import type { BoxHealthSample } from "@civitics/db";
import type { RestartLines } from "../lib/restart-lines";
import type { PersonLinksRead } from "./receipts-person-links";
import { cronJobBudgetStatic } from "../lib/cron-job-budget-static";

const BAND: Band = { lo_s: 0, hi_s: 140, source: "test" };

function firing(over: Partial<JobFiring> = {}): JobFiring {
  return {
    jobname: "ec-vacuum-analyze",
    jobid: 6,
    schedule: "30 4 * * *",
    active: true,
    pipeline: null,
    last_start: "2026-09-12T04:30:00Z",
    last_end: "2026-09-12T04:32:04Z",
    duration_s: 124.3,
    cron_status: "succeeded",
    return_message: "CALL",
    sync_status: "complete",
    skip_reason: null,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// The verdict matrix
// ---------------------------------------------------------------------------

test("in-band: a succeeded firing inside its band", () => {
  const v = verdictFor(firing(), BAND);
  assert.equal(v.verdict, "in-band");
  assert.equal(v.detail, null);
});

test("above: duration over hi_s, with the breach spelled out", () => {
  const v = verdictFor(firing({ duration_s: 899.5 }), BAND);
  assert.equal(v.verdict, "above");
  assert.match(v.detail ?? "", /> 140 s/);
});

test("below: duration under lo_s", () => {
  const v = verdictFor(firing({ duration_s: 2 }), { lo_s: 100, hi_s: 200, source: "test" });
  assert.equal(v.verdict, "below");
  assert.match(v.detail ?? "", /< 100 s/);
});

test("missing: no firing in the lookback window", () => {
  const v = verdictFor(
    firing({ last_start: null, last_end: null, duration_s: null, cron_status: null, sync_status: null }),
    BAND,
  );
  assert.equal(v.verdict, "missing");
});

test("inactive: a disabled job that never fired is inactive, not missing", () => {
  const v = verdictFor(
    firing({
      jobname: "rebuild-ec-incremental",
      schedule: "0 8 * * 3",
      active: false,
      last_start: null,
      last_end: null,
      duration_s: null,
      cron_status: null,
      sync_status: null,
    }),
    BAND,
  );
  assert.equal(v.verdict, "inactive");
  assert.match(v.detail ?? "", /active = false/);
  // The schedule it WOULD fire on is the useful half — without it the reader
  // has to go to cron.job to find out what was turned off.
  assert.match(v.detail ?? "", /0 8 \* \* 3/);
});

test("inactive still names the disabled state when the schedule is unknown", () => {
  const v = verdictFor(
    firing({ active: false, schedule: null, last_start: null, last_end: null, duration_s: null, cron_status: null, sync_status: null }),
    BAND,
  );
  assert.equal(v.verdict, "inactive");
  assert.match(v.detail ?? "", /active = false/);
});

test("missing is reserved for an ACTIVE job — an inactive one that DID fire is still band-compared", () => {
  // Deactivated mid-lookback: the firing is real and its duration is the
  // interesting number, so `inactive` must not swallow it.
  const v = verdictFor(firing({ active: false }), BAND);
  assert.equal(v.verdict, "in-band");
});

test("no-band: a perfectly normal firing with nothing written down is NOT in-band", () => {
  const v = verdictFor(firing(), null);
  assert.equal(v.verdict, "no-band");
  assert.match(v.detail ?? "", /bands\.json/);
});

test("skipped outranks everything, and carries the reason (FIX-950 / FIX-1177)", () => {
  const v = verdictFor(
    firing({ sync_status: "skipped", skip_reason: "prod session held: FIX-950 receipt", duration_s: 0.4 }),
    BAND,
  );
  assert.equal(v.verdict, "skipped");
  assert.equal(v.detail, "prod session held: FIX-950 receipt");
});

test("skipped beats missing — a deliberate skip is never reported as a missed cycle", () => {
  const v = verdictFor(
    firing({ sync_status: "skipped", skip_reason: "prod session held: x", last_start: null, duration_s: null }),
    BAND,
  );
  assert.equal(v.verdict, "skipped");
});

test("skipped with no recorded reason still says so rather than going blank", () => {
  const v = verdictFor(firing({ sync_status: "skipped", skip_reason: null }), BAND);
  assert.equal(v.verdict, "skipped");
  assert.match(v.detail ?? "", /no reason recorded/);
});

test("failed: a crash that died in 3 s is NOT in-band", () => {
  const v = verdictFor(
    firing({ cron_status: "failed", duration_s: 3.1, return_message: "canceling statement due to user request" }),
    BAND,
  );
  assert.equal(v.verdict, "failed");
  assert.equal(v.detail, "canceling statement due to user request");
});

test("failed falls back to the status when there is no return message", () => {
  const v = verdictFor(firing({ cron_status: "failed", return_message: null }), BAND);
  assert.equal(v.verdict, "failed");
  assert.match(v.detail ?? "", /cron status failed/);
});

test("running: cron says running", () => {
  const v = verdictFor(firing({ cron_status: "running", last_end: null, duration_s: null }), BAND);
  assert.equal(v.verdict, "running");
});

test("failed with a NULL end_time is failed, not running (the startup-timeout class)", () => {
  // Caught by the first prod read, 2026-09-12: donor-party-rollup-refresh's
  // 09-08 15:00 firing is status='failed' with no end_time (FIX-1073/FIX-1137
  // `job startup timeout`). Inferring in-flight from the null end_time first
  // rendered a four-day-old failure as healthy work in progress.
  const v = verdictFor(
    firing({
      jobname: "donor-party-rollup-refresh",
      cron_status: "failed",
      last_end: null,
      duration_s: null,
      return_message: "job startup timeout",
    }),
    BAND,
  );
  assert.equal(v.verdict, "failed");
  assert.equal(v.detail, "job startup timeout");
});

test("pg_cron's other non-terminal statuses are in-flight, never band-compared", () => {
  for (const s of ["starting", "connecting", "sending"]) {
    const v = verdictFor(firing({ cron_status: s, duration_s: 0.0 }), BAND);
    assert.equal(v.verdict, "running", s + " should read as running");
    assert.match(v.detail ?? "", new RegExp(s));
  }
});

test("running: no end_time is in-flight even when cron has not said so yet", () => {
  const v = verdictFor(firing({ last_end: null, duration_s: null }), BAND);
  assert.equal(v.verdict, "running");
});

test("exact boundaries are inside the band, not outside it", () => {
  assert.equal(verdictFor(firing({ duration_s: 140 }), BAND).verdict, "in-band");
  assert.equal(verdictFor(firing({ duration_s: 0 }), BAND).verdict, "in-band");
  assert.equal(verdictFor(firing({ duration_s: 140.1 }), BAND).verdict, "above");
});

test("verdictsFor keys bands by NAME and leaves unnamed jobs at no-band", () => {
  const bands: Bands = { "ec-vacuum-analyze": BAND };
  const out = verdictsFor([firing(), firing({ jobname: "fe-vacuum-analyze", jobid: 999 })], bands);
  assert.equal(out[0]?.verdict, "in-band");
  assert.equal(out[1]?.verdict, "no-band");
  // jobid is carried through but never used for matching — jobids are not
  // portable between prod and the clone (CLAUDE.md, FIX-946).
  assert.equal(out[1]?.jobid, 999);
});

// ---------------------------------------------------------------------------
// compareToBand — the unit-band path uses the SAME rule as a job band
// ---------------------------------------------------------------------------

test("compareToBand: FIX-1152's search unit against its 300 s ceiling", () => {
  const band: Band = { lo_s: 0, hi_s: 300, source: "FIX-1152" };
  assert.equal(compareToBand(236.0, band).verdict, "in-band");
  assert.equal(compareToBand(1017.0, band).verdict, "above");
  assert.match(compareToBand(1017.0, band).detail ?? "", /> 300 s/);
});

test("compareToBand: no measurement is missing, no band is no-band", () => {
  assert.equal(compareToBand(null, { lo_s: 0, hi_s: 300, source: "x" }).verdict, "missing");
  assert.equal(compareToBand(236.0, null).verdict, "no-band");
});

// ---------------------------------------------------------------------------
// The nominal-day rule (FIX-1163)
// ---------------------------------------------------------------------------

test("nominal day: a 22:54 UTC start under offset 3 names the NEXT day", () => {
  assert.equal(nominalDate(new Date("2026-09-11T22:54:15Z"), 3), "2026-09-12");
});

test("nominal day: offset 0 is the plain UTC date", () => {
  assert.equal(nominalDate(new Date("2026-09-11T22:54:15Z"), 0), "2026-09-11");
});

test("nominal day: an on-time 21:00 start and a 20:59-late one name the same day", () => {
  // The window that maps to a nominal day is [slot, slot+24h) — the widest
  // correct window, covering every GitHub offset ever observed for this
  // workflow including the 11h51 outlier.
  assert.equal(nominalDate(new Date("2026-09-11T21:00:00Z"), 3), "2026-09-12");
  assert.equal(nominalDate(new Date("2026-09-12T20:59:59Z"), 3), "2026-09-12");
  assert.equal(nominalDate(new Date("2026-09-12T21:00:00Z"), 3), "2026-09-13");
});

test("nominal day is UTC regardless of the machine's zone", () => {
  // The file name must not move when the same instant is read on a machine in
  // PDT — this is why the rule is written out here and not imported from
  // weekly-gate.ts, whose projection goes through local getDay().
  assert.equal(nominalDate(new Date(Date.UTC(2026, 8, 12, 0, 30)), 0), "2026-09-12");
});

// ---------------------------------------------------------------------------
// fmtSeconds
// ---------------------------------------------------------------------------

test("fmtSeconds: null renders as an em dash, not 0", () => {
  assert.equal(fmtSeconds(null), "—");
});

test("fmtSeconds: sub-minute is plain seconds, longer adds the m/s gloss", () => {
  assert.equal(fmtSeconds(124.3), "124.3 s (2m 4s)");
  assert.equal(fmtSeconds(55.7), "55.7 s");
});

// ---------------------------------------------------------------------------
// The renderer, over a whole-file fixture
// ---------------------------------------------------------------------------

function fixture(): ReceiptsData {
  return {
    nominal_date: "2026-09-12",
    generated_at: "2026-09-12T06:30:00.000Z",
    target: "PROD (Supabase Pro)",
    target_host: "aws-0-us-west-2.pooler.supabase.com:5432",
    nightly: {
      created_at: "2026-09-11T22:54:15Z",
      run_id: 34655954209,
      conclusion: "success",
      jobs: [
        {
          name: "fec-phase",
          conclusion: "success",
          started_at: "2026-09-11T22:54:18Z",
          completed_at: "2026-09-11T23:01:08Z",
        },
        {
          name: "receipts",
          conclusion: null,
          started_at: "2026-09-12T06:29:40Z",
          completed_at: null,
        },
      ],
      slot_utc: "21:00",
      offset_hours: 1.904,
      nominal_date: "2026-09-12",
      slot_offset_hours: 3,
      is_weekly: false,
      phases: [
        {
          phase: "fec",
          status: "complete",
          started_at: "2026-09-11T23:02:10Z",
          duration_s: 412.5,
          peak_rss_mb: 2871,
          skip_reason: null,
          is_weekly: false,
        },
        {
          phase: "enrichment-light",
          status: "skipped",
          started_at: "2026-09-11T23:40:00Z",
          duration_s: 2.1,
          peak_rss_mb: 175,
          skip_reason: "prod session held: cc-121 nightly hold smoke",
          is_weekly: false,
        },
      ],
      gha_note: null,
    },
    cron_jobs: verdictsFor(
      [
        firing(),
        firing({ jobname: "rule-taggers-daily", jobid: 11, duration_s: 899.5 }),
        firing({
          jobname: "donor-rollup-refresh",
          jobid: 24,
          sync_status: "skipped",
          skip_reason: "prod session held: x",
        }),
      ],
      { "ec-vacuum-analyze": BAND, "rule-taggers-daily": { lo_s: 713, hi_s: 858, source: "cc-118" } },
    ),
    daily: {
      run_started_at: "2026-09-12T06:00:00Z",
      run_status: "complete",
      run_skip_reason: null,
      measured_at: "2026-09-12T06:00:00Z",
      units: 13,
      units_ok: 13,
      elapsed_seconds: 236.0,
      search_unit_seconds: 214.2,
      search_unit_band: { lo_s: 0, hi_s: 300, source: "FIX-1152" },
      search_unit_verdict: "in-band",
      search_unit_detail: null,
      unit_seconds: [{ unit: "rebuild_entity_search_index", seconds: 214.2 }],
      vm_before: [{ relation: "entity_connections", pct_all_visible: 88.8, n_dead_tup: 12000, relpages: 329008 }],
      vm_now: [{ relation: "entity_connections", pct_all_visible: 99.2, n_dead_tup: 0, relpages: 329008 }],
      weekly_started_at: "2026-09-08T00:47:00Z",
      weekly_status: "succeeded",
      weekly_elapsed_seconds: 1622.6,
    },
    vacuums: [
      // FIX-1191 — the FR vacuum is DAILY at 03:00, so the series it leads is not
      // an hour-04 one. Ordered as the query returns them: by start time.
      { jobname: "fr-vacuum-analyze", start_time: "2026-09-12T03:00:00Z", duration_s: 212.0, status: "succeeded" },
      { jobname: "ec-vacuum-analyze", start_time: "2026-09-12T04:30:00Z", duration_s: 124.3, status: "succeeded" },
    ],
    // FIX-1169 — the pre-vacuum reading, five minutes ahead of the row above.
    vm_probes: [
      {
        label: "pre-ec",
        at: "2026-09-12T04:25:00Z",
        relation: "entity_connections",
        pct_all_visible: 61.4,
        n_dead_tup: 412_003,
        relpages: 329_008,
      },
    ],
    fec: {
      drop_probe: [{ key: "cycle", value: "2026" }],
      indiv_watermark: [{ key: "2026", value: "Sun, 06 Sep 2026 15:54:54 GMT" }],
      bulk_run_state: null,
      emit_runs: [{ key: "2026 / fec_bulk_indiv", value: "keys=2203015, started …, complete …" }],
      emit_keys_note: "planner estimate",
    },
    interlock: {
      prod_session: [{ key: "held", value: "false" }],
      skips_24h: [
        {
          pipeline: "donor_rollup_refresh",
          started_at: "2026-09-12T03:17:03Z",
          skip_reason: "prod session held: x",
          source: "pg_cron",
        },
      ],
    },
    canary: {
      run_started_at: "2026-09-12T03:21:07Z",
      conditions: [{ key: "rollup_stale:donor_rollup_refresh", tier: "report", severity: 51.2, unchangedRuns: 3, detail: "stale" }],
    },
    sld: {
      total: 7445,
      linked: 7443,
      residual: 2,
      by_state: [{ state: "Maine", chamber: "legislature_lower", unlinked: 2 }],
    },
    // FIX-1194 §9. The 2026-09-07 hour is cc-139's real burst (12/30 and 10/30
    // in the two watchdog jobs); the quiet hour beside it carries 2 failures on
    // purpose, because the threshold test needs a near-miss to be near.
    forker: {
      by_hour_24h: [
        { bucket: "2026-09-07 06:00", failures: 22, jobs_affected: 2 },
        { bucket: "2026-09-07 04:00", failures: 2, jobs_affected: 1 },
      ],
      by_day_7d: [
        { bucket: "2026-09-07", failures: 22, jobs_affected: 2 },
        { bucket: "2026-09-06", failures: 1, jobs_affected: 1 },
      ],
      running_in_bursts: [
        {
          bucket: "2026-09-07 06:00",
          jobname: "contract-flow-rollups-refresh",
          start_time: "2026-09-07T05:48:11Z",
          wall_s: 2431.6,
          status: "running",
        },
      ],
      cancels_7d: [
        {
          acted_at: "2026-09-07T06:14:02Z",
          jobname: "ec-crawl",
          age_seconds: 16.1,
          budget_seconds: 10,
          acted_via: "vercel",
        },
      ],
      // FIX-1208 — 1.5 min before the fixture's generated_at, i.e. healthy.
      vercel_liveness_at: "2026-09-12T06:28:30.000Z",
    },
    not_capturable: ["**57014 counts.** `postgres_logs` only."],
    queries: [
      { key: "cron_jobs", sql: "SELECT 1", elapsed_ms: 42, error: null },
      { key: "sld_coverage", sql: "SELECT 2", elapsed_ms: 118, error: null },
      { key: "canary", sql: "SELECT 3", elapsed_ms: null, error: "statement timeout" },
      // FIX-1208 — the reader records this key, so §9's query block prints it.
      { key: "forker_vercel_liveness", sql: "SELECT 4", elapsed_ms: 3, error: null },
    ],
  };
}

test("renderMarkdown: all eleven sections are present, in order", () => {
  const md = renderMarkdown(fixture());
  const headings = md.split("\n").filter((l) => l.startsWith("## "));
  assert.deepEqual(headings, [
    "## 1. The nightly",
    "## 2. pg_cron jobs vs their bands",
    "## 3. The 06:00 UTC daily (`refresh_derived_mvs`)",
    "## 4. Daily vacuums (FIX-1169's series)",
    "## 5. FEC — drop probe, watermarks, emit set",
    "## 6. Prod-session interlock footprint (FIX-950)",
    "## 7. Canary conditions",
    "## 8. SLD district linkage",
    "## 9. The forker (FIX-1194) — job startup timeouts and who was running",
    "## 10. FEC id divergence (FIX-1189 O2)",
    "## 11. Not capturable here",
    "## Instrument cost",
  ]);
});

test("renderMarkdown: every number carries its instrument", () => {
  const md = renderMarkdown(fixture());
  // One collapsed query block per section that has one.
  assert.ok(md.includes("<details><summary>queries</summary>"));
  // And the cost of taking the reading is in the file itself. 42 + 118 + 3;
  // `canary` has a null elapsed_ms (it errored) and still counts as a statement.
  assert.match(md, /\*\*Total DB time: 163 ms\*\* across 4 statements/);
});

test("renderMarkdown: a failed query is rendered as an error, never as a blank", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /canary — ERROR: statement timeout/);
});

test("renderMarkdown: non-in-band verdicts are bolded so a scan finds them", () => {
  const md = renderMarkdown(fixture());
  assert.ok(md.includes("**above**"));
  assert.ok(md.includes("**skipped**"));
  assert.ok(md.includes("| in-band |"));
});

test("renderMarkdown: a pipe in a cell is escaped rather than splitting the column", () => {
  const d = fixture();
  d.interlock.skips_24h[0]!.skip_reason = "a | b";
  const md = renderMarkdown(d);
  assert.ok(md.includes("a \\| b"));
});

test("renderMarkdown: the nominal-day rule is stated at the top of every file", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /NOMINAL day, not the wall clock/);
  assert.match(md, /NIGHTLY_SLOT_OFFSET_HOURS/);
});

test("renderMarkdown: an empty section says so instead of rendering a headless table", () => {
  const d = fixture();
  d.vacuums = [];
  assert.ok(renderMarkdown(d).includes("_(no rows)_"));
});

test("renderMarkdown: a gha_note is surfaced when the GHA half is unchecked", () => {
  const d = fixture();
  d.nightly.gha_note = "GHA run metadata UNCHECKED — `gh run list` unavailable here";
  assert.match(renderMarkdown(d), /> GHA run metadata UNCHECKED/);
});

test("renderJson: round-trips to the same object", () => {
  const d = fixture();
  assert.deepEqual(JSON.parse(renderJson(d)), JSON.parse(JSON.stringify(d)));
});

// ---------------------------------------------------------------------------
// The run conclusion, which a scheduled file can never have (D4b)
// ---------------------------------------------------------------------------

test("runConclusionCell: a finished run's conclusion passes straight through", () => {
  assert.equal(runConclusionCell({ conclusion: "success", jobs: [] }), "success");
  assert.equal(runConclusionCell({ conclusion: "failure", jobs: [] }), "failure");
});

test("runConclusionCell: the blank a scheduled file always gets becomes the in-progress label", () => {
  // This is the real shape: `gh` reports "" because the receipts job is a job
  // OF the run it is describing. Every scheduled file shipped a blank cell.
  const cell = runConclusionCell({
    conclusion: "",
    jobs: [{ name: "fec-phase", conclusion: "success", started_at: null, completed_at: null }],
  });
  assert.equal(cell, RUN_IN_PROGRESS);
  assert.match(cell ?? "", /written by its last job/);
});

test("runConclusionCell: blank AND no jobs is unknown, not in-progress", () => {
  // `gh` unavailable. Claiming the run is in flight would be a guess, and the
  // gha_note already says the GHA half is unchecked.
  assert.equal(runConclusionCell({ conclusion: null, jobs: [] }), null);
  assert.equal(runConclusionCell({ conclusion: "", jobs: [] }), null);
});

test("renderMarkdown: the per-job table is rendered, with its reason", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /### Jobs/);
  assert.match(md, /\| fec-phase \| success \|/);
  assert.match(md, /a job of the run it describes/);
});

test("renderMarkdown: no jobs means no Jobs section rather than an empty one", () => {
  const d = fixture();
  d.nightly.jobs = [];
  const md = renderMarkdown(d);
  assert.ok(!md.includes("### Jobs"));
});

test("renderMarkdown: an in-flight run renders the label, not a blank cell", () => {
  const d = fixture();
  d.nightly.conclusion = "";
  assert.match(renderMarkdown(d), /written by its last job/);
});

// ---------------------------------------------------------------------------
// FIX-1190 — a job with no writer of its own must not inherit a verdict
// ---------------------------------------------------------------------------

/**
 * THE 2026-09-15 SHAPE, as a fixture.
 *
 * `ec-vacuum-analyze` is a bare `VACUUM (ANALYZE)` command. It calls no
 * procedure, writes no `data_sync_log` row, and therefore has no pipeline —
 * which is what `pipeline: null` says. The old TIME-FIRST correlation gave it
 * `ec_crawl`'s row anyway, because that row happened to start inside ±90 s,
 * and the file rendered:
 *
 *   | ec-vacuum-analyze | yes | 30 4 * * * | … | 132.9 s | succeeded | 0–140 s |
 *   | **skipped** | peer crawl ec_crawl is backed off until … |
 *
 * A 132.9-second vacuum that ran to completion, reported as an interlock skip
 * on another job's reason. The band it was inside of was never even consulted.
 */
test("FIX-1190: a pipeline-less job renders from its cron status, never a neighbour's skip", () => {
  const v = verdictFor(
    firing({ jobname: "ec-vacuum-analyze", pipeline: null, sync_status: null, skip_reason: null }),
    BAND,
  );
  assert.equal(v.verdict, "in-band");
  assert.equal(v.detail, null);
});

test("FIX-1190: the same job with no band is no-band — still not skipped", () => {
  const v = verdictFor(
    firing({ jobname: "officials-vacuum-analyze", duration_s: 3.8, pipeline: null, sync_status: null }),
    null,
  );
  assert.equal(v.verdict, "no-band");
});

/**
 * THE WRONG-BUT-GREEN SHAPE. This is what the OLD query produced, and it is
 * asserted here on purpose: the fixture exists to record that `verdictFor` is
 * not where the bug lived. Given a `skipped` sync_status the matrix correctly
 * says `skipped` — it has no way to know the status belonged to `ec_crawl`.
 * The fix had to be in the SQL key, which is why the next test reads the query
 * text itself.
 */
test("FIX-1190: verdictFor is NOT the bug — fed the inherited status it still says skipped", () => {
  const v = verdictFor(
    firing({
      jobname: "ec-vacuum-analyze",
      pipeline: null,
      sync_status: "skipped",
      skip_reason: "peer crawl ec_crawl is backed off until 2026-09-14 06:21:44.694017+00",
    }),
    BAND,
  );
  assert.equal(v.verdict, "skipped");
  assert.match(v.detail ?? "", /ec_crawl is backed off/);
});

test("FIX-1190: a job WITH a pipeline still honours a real skip of its own", () => {
  const v = verdictFor(
    firing({
      jobname: "ec-crawl",
      pipeline: "entity_connections_rebuild",
      sync_status: "skipped",
      skip_reason: "prod session held: manual FEC landing",
    }),
    BAND,
  );
  assert.equal(v.verdict, "skipped");
});

test("renderMarkdown: the cron table carries the resolved pipeline, and an em dash for none", () => {
  const d = fixture();
  d.cron_jobs = verdictsFor(
    [
      firing({ jobname: "ec-vacuum-analyze", pipeline: null, sync_status: null }),
      firing({ jobname: "vote-stats-refresh", pipeline: "official_vote_stats_rebuild", duration_s: 27.3 }),
    ],
    { "ec-vacuum-analyze": BAND },
  );
  const md = renderMarkdown(d);
  assert.match(md, /\| ec-vacuum-analyze \| yes \| 30 4 \* \* \* \| — \|/);
  assert.match(md, /\| vote-stats-refresh \| yes \| 30 4 \* \* \* \| `official_vote_stats_rebuild` \|/);
  // The header gained a column; a reader must be told what it means.
  assert.match(md, /job's OWN `data_sync_log` writer/);
});

test("renderMarkdown: FIX-1178 (a)'s three-key phase_seconds renders verbatim", () => {
  // The merge stamps {scan, delete, insert} where the rewrite stamped
  // {delete, insert}. The renderer passes the raw jsonb text through in
  // backticks, so a new key needs no renderer change — this asserts that,
  // rather than leaving it as an assumption in a prompt.
  const d = fixture();
  d.cron_jobs = verdictsFor(
    [
      firing({
        jobname: "rule-taggers-daily",
        pipeline: "run_rule_taggers",
        duration_s: 61.4,
        phase_seconds: '{"scan": 48.2, "delete": 9.1, "insert": 4.1}',
      }),
      // A cadence that timed nothing still reads as an em dash, not a zero.
      firing({ jobname: "rule-taggers-weekly", pipeline: "run_rule_taggers", phase_seconds: null }),
    ],
    {},
  );
  const md = renderMarkdown(d);
  assert.match(md, /\| `\{"scan": 48\.2, "delete": 9\.1, "insert": 4\.1\}` \|/);
  assert.match(md, /\| rule-taggers-weekly \| yes \| 30 4 \* \* \* \| `run_rule_taggers` \|/);
});

// ---------------------------------------------------------------------------
// FIX-1194 §9 — the forker
// ---------------------------------------------------------------------------

test("renderMarkdown: §9 renders the hourly startup-timeout buckets", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /\| hour \(UTC\) \| failures \| jobs affected \|/);
  assert.match(md, /\| 2026-09-07 06:00 \| 22 \| 2 \|/);
  assert.match(md, /\| 2026-09-07 04:00 \| 2 \| 1 \|/);
});

test("renderMarkdown: §9 renders the 7-day buckets so episodic vs chronic is readable", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /\| day \(UTC\) \| failures \| jobs affected \|/);
  assert.match(md, /\| 2026-09-07 \| 22 \| 2 \|/);
  assert.match(md, /episodic-vs-chronic/);
});

test("renderMarkdown: §9 names the longest overlapping job for a burst hour", () => {
  const md = renderMarkdown(fixture());
  assert.match(
    md,
    /\| 2026-09-07 06:00 \| contract-flow-rollups-refresh \| 2026-09-07T05:48:11Z \| 2431\.6 s \(40m 32s\) \| running \|/,
  );
  // It is a suspect, and the file has to say so rather than let a reader
  // mistake an overlap for a cause.
  assert.match(md, /SUSPECT, not a verdict/);
});

test("renderMarkdown: §9 — an hour BELOW the burst threshold gets no 'who was running' row", () => {
  const d = fixture();
  // The 04:00 hour carries 2 failures and is in the hourly table. The third
  // table is built from a HAVING >= BURST_THRESHOLD query, so it must not
  // appear there — this is the test that keeps the section sparse, which is
  // the only reason naming a suspect means anything.
  assert.equal(BURST_THRESHOLD, 3);
  assert.ok(d.forker.by_hour_24h.some((r) => r.bucket === "2026-09-07 04:00" && r.failures === 2));
  assert.ok(!d.forker.running_in_bursts.some((r) => r.bucket === "2026-09-07 04:00"));

  const md = renderMarkdown(d);
  const bursts = md.slice(md.indexOf("### Who was running"), md.indexOf("### Budget cancels"));
  assert.ok(bursts.includes("2026-09-07 06:00"), "the 22-failure hour IS named");
  assert.ok(!bursts.includes("2026-09-07 04:00"), "the 2-failure hour is NOT named");
  assert.match(md, /≥ 3 failures/);
});

test("renderMarkdown: §9 renders budget cancels with the path that acted", () => {
  const md = renderMarkdown(fixture());
  assert.match(md, /\| acted at \(UTC\) \| job \| age \| budget \| via \|/);
  assert.match(md, /\| 2026-09-07T06:14:02Z \| ec-crawl \| 16\.1 s \| 10 s \| vercel \|/);
});

test("renderMarkdown: §9 — a clean forker section says '(no rows)' rather than a headless table", () => {
  const d = fixture();
  d.forker = { by_hour_24h: [], by_day_7d: [], running_in_bursts: [], cancels_7d: [] };
  const md = renderMarkdown(d);
  const section = md.slice(md.indexOf("## 9. The forker"), md.indexOf("## 10."));
  assert.equal((section.match(/_\(no rows\)_/g) ?? []).length, 4);
  assert.match(section, /An empty table is the good answer/);
});

// ---------------------------------------------------------------------------
// FIX-1208 §9 — the Vercel path's liveness line
// ---------------------------------------------------------------------------

test("FIX-1208: a fresh stamp reads as an age, with no alarm", () => {
  const v = vercelLivenessVerdict("2026-09-12T06:28:30.000Z", "2026-09-12T06:30:00.000Z");
  assert.equal(v.verdict, "in-band");
  assert.equal(v.age_min, 1.5);
  assert.match(v.line, /last fired 2026-09-12T06:28:30\.000Z \(1\.5 min before this file\)$/);
});

test("FIX-1208: the `missing` branch — the one that carries weight", () => {
  // Five missed */2 firings. This is the reading the whole stamp exists for:
  // without it, an offline second path looks exactly like a healthy day,
  // because `acted_via` only appears when a cancel happens.
  const v = vercelLivenessVerdict("2026-09-12T06:00:00.000Z", "2026-09-12T06:30:00.000Z");
  assert.equal(v.verdict, "missing");
  assert.equal(v.age_min, 30);
  assert.match(v.line, /\*\*missing\*\*/);
  assert.match(v.line, /at least five missed/);
  assert.match(v.line, /second path is offline/);
});

test("FIX-1208: exactly at the threshold is still healthy; a hair over is not", () => {
  const asOf = "2026-09-12T06:30:00.000Z";
  assert.equal(vercelLivenessVerdict("2026-09-12T06:20:00.000Z", asOf).verdict, "in-band");
  assert.equal(vercelLivenessVerdict("2026-09-12T06:19:59.000Z", asOf).verdict, "missing");
  assert.equal(VERCEL_LIVENESS_STALE_MIN, 10);
});

test("FIX-1208: an absent key is `missing` and says WHY it might be absent", () => {
  for (const absent of [null, undefined, ""]) {
    const v = vercelLivenessVerdict(absent, "2026-09-12T06:30:00.000Z");
    assert.equal(v.verdict, "missing");
    assert.equal(v.age_min, null);
    assert.match(v.line, /last fired \*\*never\*\*/);
    // A reader must not have to guess between "not deployed" and "not running".
    assert.match(v.line, /migration is not on this database/);
  }
});

test("FIX-1208: an unparseable stamp is `missing`, not a NaN age", () => {
  const v = vercelLivenessVerdict("not-a-timestamp", "2026-09-12T06:30:00.000Z");
  assert.equal(v.verdict, "missing");
  assert.equal(v.age_min, null);
  assert.match(v.line, /unparseable/);
});

test("renderMarkdown: §9 carries the liveness line and its provenance note", () => {
  const md = renderMarkdown(fixture());
  const section = md.slice(md.indexOf("## 9. The forker"), md.indexOf("## 10."));
  assert.match(section, /Vercel path last fired 2026-09-12T06:28:30\.000Z \(1\.5 min before this file\)/);
  // The argument for trusting the row has to travel with the row.
  assert.match(section, /is a Vercel receipt by construction rather than by trust/);
  assert.match(section, /forker_vercel_liveness/);
});

test("renderMarkdown: §9 renders the liveness line even when the key is absent", () => {
  const d = fixture();
  d.forker = { by_hour_24h: [], by_day_7d: [], running_in_bursts: [], cancels_7d: [] };
  const md = renderMarkdown(d);
  const section = md.slice(md.indexOf("## 9. The forker"), md.indexOf("## 10."));
  assert.match(section, /Vercel path last fired \*\*never\*\*/);
});

// ── FIX-1194 P1-B / FIX-1125 — §9 "Box health" ──────────────────────────────

/** The probe stamp as the migration writes it; the numbers are prod's at 01:35 UTC 09-24. */
const PROBE = {
  at: "2026-09-12T06:29:10.000Z",
  startup_timeouts_10m: 0,
  startup_timeouts_60m: 0,
  watchdog_max_wall_10m: { budget: 0.016, unit: 0.004 },
  watchdog_runs_10m: { budget: 5, unit: 5 },
  running_budgeted_jobs: 0,
  running_over_budget: 0,
  oldest_running_s: null,
  backends: { client: 17, active: 1, idle_in_txn: 0, lock_waiting: 0, longest_active_s: null, max_connections: 60 },
  probe_ms: 22.1,
};
/** cc-149 read 2's real reading. */
const MEM = {
  at: "2026-09-12T06:28:00.000Z",
  route_at: "2026-09-12T06:27:59.500Z",
  mem_available_bytes: 418258944,
  mem_total_bytes: 948195328,
  swap_total_bytes: 1073737728,
  swap_free_bytes: 502247424,
  load1: 0.14,
};
const AS_OF = "2026-09-12T06:30:00.000Z";
const quiet = { by_hour_24h: [], by_day_7d: [], running_in_bursts: [], cancels_7d: [] };

test("FIX-1194: the probe is stale past 3 min (box_is_saturated's 180 s); the mirror past 10 (five 2-min firings)", () => {
  assert.equal(BOX_HEALTH_PROBE_STALE_MIN, 3);
  assert.equal(BOX_HEALTH_MEM_STALE_MIN, VERCEL_LIVENESS_STALE_MIN);
  const v = (at: string, min: number) => stampLivenessVerdict("x", "k", at, AS_OF, min, "why").verdict;
  assert.equal(v("2026-09-12T06:27:00.000Z", 3), "in-band");
  assert.equal(v("2026-09-12T06:26:59.000Z", 3), "missing");
  // A stamp newer than the file's clock is 0.0 min, not "-0.0" (the 09-24 receipt's §9 line).
  const fresh = stampLivenessVerdict("x", "k", "2026-09-12T06:30:00.300Z", AS_OF, 3, "why");
  assert.equal(fresh.age_min, 0);
  assert.match(fresh.line, /\(0\.0 min before this file\)$/);
  assert.match(stampLivenessVerdict("x", "pipeline_state.box_health", undefined, AS_OF, 3, "why").line,
    /x last stamped \*\*never\*\* — `pipeline_state\.box_health` is absent\./);
});

test("FIX-1194: §9 Box health — both stamps and their readings, the ring unavailable on this runner", () => {
  const lines = boxHealthLines(
    { ...quiet, box_health: PROBE, box_health_mem: MEM, mem_day: { available: false, reason: "no Upstash secret" } },
    AS_OF,
  );
  const text = lines.join("\n");
  assert.match(text, /Probe \(`box-health-probe`, every minute\) last stamped 2026-09-12T06:29:10\.000Z \(0\.8 min before this file\)\n/);
  assert.match(text, /startup timeouts 0 \(10 min\) \/ 0 \(60 min\); watchdog max wall over 10 min 0\.016 s \(budget\) \/ 0\.004 s \(unit\)/);
  assert.match(text, /client backends 17 of 60 \(1 active, 0 idle in txn, 0 lock-waiting\); probe 22\.1 ms\./);
  assert.match(text, /Memory mirror \(`\/api\/cron\/box-health`, every 2 min\) last stamped 2026-09-12T06:28:00\.000Z \(2\.0 min before this file\)\n/);
  assert.match(text, /Latest memory reading: 399 MB available of 904 MB \(44\.1 %\), swap in use 545 MB, load1 0\.14\./);
  assert.match(text, /\*\*not available from this runner\*\* — no Upstash secret\. `pnpm --filter @civitics\/data data:box-health:series`/);
});

test("FIX-1194: §9 Box health — stale and absent stamps say so; the ring's day renders min/median/max", () => {
  const stale = boxHealthLines(
    {
      ...quiet,
      box_health: { ...PROBE, at: "2026-09-12T06:20:00.000Z" },
      mem_day: {
        available: true, n: 720, first_at: "2026-09-11T06:30:00Z", last_at: "2026-09-12T06:28:00Z",
        min_mb: 212, min_at: "2026-09-11T15:58:00Z", median_mb: 401, max_mb: 455, mem_total_mb: 904,
      },
    },
    AS_OF,
  ).join("\n");
  assert.match(stale, /\(10\.0 min before this file\) — \*\*missing\*\*: more than 3 min\. The probe is a pg_cron firing, so a stale stamp IS the saturation signal/);
  assert.match(stale, /Memory mirror .* last stamped \*\*never\*\* — `pipeline_state\.box_health_mem` is absent\./);
  assert.match(stale, /720 samples 2026-09-11T06:30:00Z → 2026-09-12T06:28:00Z; MemAvailable min \*\*212 MB\*\* \(at 2026-09-11T15:58:00Z\) \/ median 401 MB \/ max 455 MB of 904 MB\./);
});

/** cc-183 read 6: prod's ring, 08:02 UTC 10-03 — the first day the series was summarised. */
const MEMORY_DAY = {
  samples: 720,
  first_at: "2026-10-02T08:02:22.264Z",
  last_at: "2026-10-03T08:00:22.255Z",
  swapin_per_s: { p50: 18.2, p95: 506.4, max: 1584.7 },
  swapout_per_s: { p50: 3.3, p95: 469.7, max: 1583.1 },
  mem_available_mb: { min: 176, p50: 457 },
  swap_used_mb: { max: 1014 },
  gaps: 0,
};

test("FIX-1194 (cc-183): §9 — the banked memory series renders when the ring was read; null adds nothing", () => {
  const banked = boxHealthLines(
    {
      ...quiet, box_health: PROBE, box_health_mem: MEM,
      mem_day: {
        available: true, n: 720, first_at: MEMORY_DAY.first_at, last_at: MEMORY_DAY.last_at,
        min_mb: 176, min_at: "2026-10-03T04:54:22.198Z", median_mb: 457, max_mb: 589, mem_total_mb: 904,
      },
      memory_day: MEMORY_DAY,
    },
    AS_OF,
  ).join("\n");
  assert.match(
    banked,
    /Memory series \(24 h, banked as `forker\.memory_day`\): swap-in p50\/p95\/max \*\*18\.2 \/ 506\.4 \/ 1584\.7\*\* pages\/s, swap-out 3\.3 \/ 469\.7 \/ 1583\.1 pages\/s; MemAvailable min \*\*176 MB\*\* \/ p50 457 MB; swap in use max 1014 MB; gaps 0 \(intervals over 6 min, not rated\)\./,
  );
  const absent = boxHealthLines(
    { ...quiet, box_health: PROBE, box_health_mem: MEM, mem_day: { available: false, reason: "no Upstash secret" }, memory_day: null },
    AS_OF,
  ).join("\n");
  assert.doesNotMatch(absent, /Memory series \(24 h/);
  assert.match(absent, /\*\*not available from this runner\*\* — no Upstash secret\./);
  // An empty ring banks a zero-sample day and draws no rate line.
  assert.doesNotMatch(
    boxHealthLines({ ...quiet, memory_day: { ...MEMORY_DAY, samples: 0 } }, AS_OF).join("\n"),
    /Memory series \(24 h/,
  );
});

test("FIX-1375 (cc-262): §9 — the IO line reads `missing` until a banked day carries rated disk samples", () => {
  const mem_day = {
    available: true as const, n: 720, first_at: MEMORY_DAY.first_at, last_at: MEMORY_DAY.last_at,
    min_mb: 176, min_at: "2026-10-03T04:54:22.198Z", median_mb: 457, max_mb: 589, mem_total_mb: 904,
  };
  const before = boxHealthLines({ ...quiet, mem_day, memory_day: MEMORY_DAY }, AS_OF).join("\n");
  assert.match(before, /IO \(24 h\): \*\*missing\*\* — no sample in the window carries disk rates/);
  const zero = { ...MEMORY_DAY, io: { rated: 0, read_mbps: { p50: null, p95: null, max: null }, write_mbps: { p50: null, p95: null, max: null }, all_mbps: { p50: null, p95: null, max: null }, io_time_pct: { p95: null, max: null }, minutes_busy: 0 } };
  assert.match(boxHealthLines({ ...quiet, mem_day, memory_day: zero }, AS_OF).join("\n"), /IO \(24 h\): \*\*missing\*\*/);
  // cc-262's calibration numbers, as a banked day would carry them.
  const io = {
    rated: 700,
    read_mbps: { p50: 0.01, p95: 28.15, max: 58.86 },
    write_mbps: { p50: 0.04, p95: 2.02, max: 2.7 },
    all_mbps: { p50: 0.4, p95: 36.6, max: 63.1 },
    io_time_pct: { p95: 97.9, max: 100 },
    minutes_busy: 62,
  };
  const after = boxHealthLines({ ...quiet, mem_day, memory_day: { ...MEMORY_DAY, io } }, AS_OF).join("\n");
  assert.match(
    after,
    /IO \(24 h, banked as `forker\.memory_day\.io`, \/data\): read MB\/s p50\/p95\/max \*\*0\.01 \/ 28\.15 \/ 58\.86\*\*, write 0\.04 \/ 2\.02 \/ 2\.7; all disks 0\.4 \/ 36\.6 \/ 63\.1 MB\/s; io_time p95\/max \*\*97\.9 \/ 100 %\*\*; \*\*62 min\*\* at io_time ≥ 90 %; rated 700 of 720 samples\./,
  );
});

// ── FIX-1386 (cc-265): §9 banks its instants and a root budget ──────────────

const ROOT = {
  hours: 24, root_read_gb: 174, data_read_gb: 106.4, swap_in_gb: 31.7, majfault_gb: 17.2,
  swap_in_share_pct: 18.2, rated: 720, reason: null,
};
const IO_1386 = {
  rated: 700,
  read_mbps: { p50: 0.01, p95: 28.15, max: 58.86 },
  write_mbps: { p50: 0.04, p95: 2.02, max: 2.7 },
  all_mbps: { p50: 0.4, p95: 36.6, max: 63.1 },
  io_time_pct: { p95: 97.9, max: 100 },
  minutes_busy: 12,
  busy_instants: [
    { at: "2026-11-06T04:10:22.000Z", io_time_pct: 97, read_mbps: 27.3, all_mbps: 31.8, reads_ps: 3061 },
    { at: "2026-11-06T04:12:22.000Z", io_time_pct: 100, read_mbps: 2.04, all_mbps: 6, reads_ps: 214.5 },
  ],
  busy_instants_truncated: 0,
  swap_max_at: "2026-11-06T11:58:22.000Z",
  mem_available_min_at: "2026-11-06T12:34:22.000Z",
  root: ROOT,
};
const md1386 = (io: unknown) => ({ ...MEMORY_DAY, io }) as never;

test("FIX-1386: §9 — busy instants, the extremes' instants and the Root budget", () => {
  const text = boxHealthLines({ ...quiet, memory_day: md1386(IO_1386) }, AS_OF).join("\n");
  assert.match(text, /rated 700 of 720 samples\. Busy instants: 04:10Z \(97 %, 27\.3 MB\/s, 3,061 r\/s\) · 04:12Z \(100 %, 2 MB\/s, 215 r\/s\)\. Swap max at 11:58Z; MemAvailable min at 12:34Z\./);
  assert.match(
    text,
    /Root budget \(24 h, banked as `forker\.memory_day\.io\.root`\): root read \*\*174 GB\*\* · \/data 106\.4 GB · swap-in 31\.7 GB \(18\.2 % of root\) · major faults 17\.2 GB at one 4 KiB page per fault, a floor · root mean read n\/a — hypothesis, not measured: the rest of root's reads are file-backed \(binaries, libraries, logs, WAL on root\?\)\./,
  );
});

test("FIX-1397: §9 — the Root budget line prints root's mean read size and count; a partial window says so", () => {
  const withReads = { ...IO_1386, root: { ...ROOT, root_reads: 4_967_412, mean_read_kib: 36.4, reads_hours: 24 } };
  const text = boxHealthLines({ ...quiet, memory_day: md1386(withReads) }, AS_OF).join("\n");
  assert.match(text, /a floor · root mean read \*\*36\.4 KiB\*\* \(4,967,412 reads\) — hypothesis/);
  const partial = { ...IO_1386, root: { ...ROOT, root_reads: 3_000_000, mean_read_kib: 7.9, reads_hours: 20.5 } };
  assert.match(
    boxHealthLines({ ...quiet, memory_day: md1386(partial) }, AS_OF).join("\n"),
    /root mean read \*\*7\.9 KiB\*\* \(3,000,000 reads, over the last 20\.5 h\)/,
  );
  const reset = { ...IO_1386, root: { ...ROOT, root_reads: null, mean_read_kib: null, reads_hours: 24 } };
  assert.match(boxHealthLines({ ...quiet, memory_day: md1386(reset) }, AS_OF).join("\n"), /a floor · root mean read n\/a —/);
});

test("FIX-1386: §9 — no busy sample reads none; past eight the rest are counted", () => {
  const quietDay = boxHealthLines({ ...quiet, memory_day: md1386({ ...IO_1386, busy_instants: [] }) }, AS_OF).join("\n");
  assert.match(quietDay, /Busy instants: none\. Swap max at/);
  const many = Array.from({ length: 11 }, (_, i) => ({ ...IO_1386.busy_instants[0]!, at: "2026-11-06T04:" + String(10 + i) + ":22.000Z" }));
  const full = boxHealthLines({ ...quiet, memory_day: md1386({ ...IO_1386, busy_instants: many }) }, AS_OF).join("\n");
  assert.match(full, /04:17Z \(97 %, 27\.3 MB\/s, 3,061 r\/s\) · \+ 3 more in the JSON\./);
  assert.doesNotMatch(full, /04:18Z/);
  const capped = boxHealthLines({ ...quiet, memory_day: md1386({ ...IO_1386, busy_instants: many, busy_instants_truncated: 5 }) }, AS_OF).join("\n");
  assert.match(capped, /\+ 3 more in the JSON, 5 dropped at the cap\./);
});

test("FIX-1386: §9 — a day banked before cc-265 keeps its line and says so", () => {
  const { busy_instants: _b, busy_instants_truncated: _t, swap_max_at: _s, mem_available_min_at: _m, root: _r, ...old } = IO_1386;
  const text = boxHealthLines({ ...quiet, memory_day: md1386(old) }, AS_OF).join("\n");
  assert.match(text, /rated 700 of 720 samples\. Instants: n\/a \(banked before cc-265\)\./);
  assert.match(text, /Root budget: n\/a \(banked before cc-265\)\./);
});

test("FIX-1386: §9 — rated 0 is missing; a reset prints n/a and the reason", () => {
  const zero = {
    ...IO_1386,
    root: {
      ...ROOT, hours: null, root_read_gb: null, data_read_gb: null, swap_in_gb: null, majfault_gb: null,
      swap_in_share_pct: null, rated: 0, reason: "no sample in the window carries the raw counters",
    },
  };
  const missing = boxHealthLines({ ...quiet, memory_day: md1386(zero) }, AS_OF).join("\n");
  assert.match(missing, /Root budget \(24 h\): \*\*missing\*\* — no sample in the window carries the raw counters\./);
  const reset = { ...IO_1386, root: { ...ROOT, swap_in_gb: null, swap_in_share_pct: null, reason: "pswpin went backwards at 2026-11-06T04:10:22.000Z" } };
  const text = boxHealthLines({ ...quiet, memory_day: md1386(reset) }, AS_OF).join("\n");
  assert.match(text, /swap-in n\/a · major faults 17\.2 GB/);
  assert.match(text, /\(pswpin went backwards at 2026-11-06T04:10:22\.000Z\)\./);
});

test("FIX-1194 (cc-183): renderJson — forker.memory_day is the banked object, or an explicit null", () => {
  const d = fixture();
  d.forker = { ...d.forker, mem_day: { available: false, reason: "r" }, memory_day: null };
  const absent = JSON.parse(renderJson(d)) as { forker: Record<string, unknown> };
  assert.ok("memory_day" in absent.forker, "the key is present when the ring was not read");
  assert.equal(absent.forker["memory_day"], null);
  d.forker = { ...d.forker, memory_day: MEMORY_DAY };
  assert.deepEqual((JSON.parse(renderJson(d)) as { forker: Record<string, unknown> }).forker["memory_day"], MEMORY_DAY);
});

test("renderMarkdown: §9 carries the Box health subsection and its query", () => {
  const d = fixture();
  d.forker = { ...d.forker, box_health: PROBE, box_health_mem: MEM, mem_day: { available: false, reason: "r" } };
  const md = renderMarkdown(d);
  const section = md.slice(md.indexOf("## 9. The forker"), md.indexOf("## 10."));
  assert.match(section, /### Box health — the probe and the memory series \(FIX-1194 P1-B \/ FIX-1125\)/);
  assert.match(section, /Probe \(`box-health-probe`, every minute\) last stamped/);
  // An older fixture with no box-health keys still renders — both stamps read as never.
  const old = renderMarkdown(fixture());
  assert.match(old.slice(old.indexOf("## 9."), old.indexOf("## 10.")), /Probe .* last stamped \*\*never\*\*/);
  assert.match(old, /Day's memory series \(off-box ring\): not read\./);
});

// ── FIX-1189 O2 — §10, FEC id divergence ─────────────────────────────────────

const LEG_CLASSES = [
  "noop", "bindable", "prior_office_live", "prior_incomplete", "unlisted_live_id",
  "double_claim", "cross_bioguide_claim", "ambiguous_current", "dataset_lag", "no_bioguide",
];

/** The prod dry run of 2026-09-28, trimmed. */
function legMeta(): Record<string, unknown> {
  return {
    population: 539,
    counts: {
      noop: 444, bindable: 0, prior_office_live: 2, prior_incomplete: 29, unlisted_live_id: 3,
      double_claim: 59, cross_bioguide_claim: 0, ambiguous_current: 0, dataset_lag: 2, no_bioguide: 0,
    },
    double_claim_split: { current_id: 30, other_id: 29 },
    top_20: {
      prior_office_live: [
        { name: "Bill Foster", state: "IL-11", live: "H8IL14067", current_id: "H2IL11124" },
        { name: "Lois Frankel", state: "FL-22", live: "H2FL14053", current_id: "H2FL22080" },
      ],
      unlisted_live_id: [
        { name: "Ed Case", state: "HI-1", live: "H8HI01234" },
        { name: "Nick LaLota", state: "NY-1", live: "H0NY02200" },
        { name: "Robert Menendez", state: "NJ-8", live: "H2NJ08232" },
      ],
    },
    dataset_members: 539,
    matched_dataset_members: 539,
    dataset_ambiguous_current: 9,
    historical_members_count: 12231,
    unmatched_dataset_members: { count: 0, first_20: [] },
    dataset_ref: { current: { etag: 'W/"6ab4f9aa-166a83"', last_modified: "Thu, 24 Sep 2026 10:21:30 GMT" } },
  };
}

const LEG_AS_OF = "2026-09-29T00:10:00Z";

test("FIX-1189 §10: a fresh complete report renders counts that reconcile, the O1 tables, and the report-only lines", () => {
  const run = { started_at: "2026-09-28T23:05:00Z", status: "complete", error: null, metadata: legMeta() };
  const md = legislatorIdsLines({ latest: run, complete: run }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /Latest run 2026-09-28T23:05:00Z — complete, 1\.1 h before this file/);
  assert.match(md, /\| _total_ \| 539 \| = population \(539\) — reconciles \|/);
  assert.match(md, /\| \*\*double_claim\*\* \| 59 \|/);
  assert.match(md, /\*\*30\*\* with the member's CURRENT id on another row/);
  assert.match(md, /#### Top 20 `bindable`[\s\S]*_\(no rows\)_/);
  assert.match(md, /\| Bill Foster \| IL-11 \| H8IL14067 \| H2IL11124 \|/);
  assert.match(md, /- `unlisted_live_id`: \*\*3\*\* — Ed Case \(HI-1\), Nick LaLota \(NY-1\), Robert Menendez \(NJ-8\)$/m);
  assert.match(md, /- `cross_bioguide_claim`: \*\*0\*\*$/m);
  assert.doesNotMatch(md, /\*\*missing\*\*/);
});

test("FIX-1189 §10: no row in 48 h is `missing`, and so is no row ever", () => {
  const old = { started_at: "2026-09-26T23:00:00Z", status: "complete", error: null, metadata: legMeta() };
  const stale = legislatorIdsLines({ latest: old, complete: old }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.ok(
    stale.includes(
      "**missing** — no `congress_legislator_ids_report` row in the last " +
        LEGISLATOR_IDS_STALE_HOURS +
        " h (latest 2026-09-26T23:00:00Z",
    ),
    stale,
  );
  const never = legislatorIdsLines({ latest: null, complete: null }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(never, /\*\*missing\*\*.*\(none ever\)/);
  assert.match(never, /No complete report yet/);
});

test("cc-193 D5 §10: every current-id double claim the stamp carries is listed — 13 of 13, not 5", () => {
  const meta = legMeta();
  meta["double_claim_split"] = { current_id: 13, other_id: 46 };
  const cur = Array.from({ length: 13 }, (_, i) => ({
    name: `Member ${String(i).padStart(2, "0")}`, state: "CA-" + i, live: null, current_id: `H4CA${String(i).padStart(5, "0")}`,
    reason: `H4CA${String(i).padStart(5, "0")} also claimed by ${String(i).padStart(8, "a")}-0000 (no bioguide)`,
    double_claim_split: "current_id",
  }));
  const other = Array.from({ length: 37 }, (_, i) => ({
    name: `Other ${i}`, state: "TX-" + i, live: "S0TX00000", current_id: "S0TX00000",
    reason: "H8TX00000 also claimed by bbbbbbbb-0000 (no bioguide)", double_claim_split: "other_id",
  }));
  (meta["top_20"] as Record<string, unknown>)["double_claim"] = [...cur, ...other];
  const run = { started_at: "2026-09-28T23:05:00Z", status: "complete", error: null, metadata: meta };
  const md = legislatorIdsLines({ latest: run, complete: run }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /#### `double_claim` with the member's CURRENT id on another row — all 13/);
  for (let i = 0; i < 13; i++) assert.ok(md.includes(`| Member ${String(i).padStart(2, "0")} |`), `member ${i}`);
  assert.ok(md.includes("| H4CA00000 | aaaaaaa0… |"), "held-by column names the stub");
  assert.doesNotMatch(md, /\| Other 0 \| TX-0 \|/, "other-office rows are not in the current-id table");
});

test("cc-193 D5 §10 twin: an OLDER stamp (7 of 13, no split marker) is read off the reason and says it is short", () => {
  const meta = legMeta();
  meta["double_claim_split"] = { current_id: 13, other_id: 46 };
  (meta["top_20"] as Record<string, unknown>)["double_claim"] = [
    { name: "Ashley Hinson", state: "IA-2", live: null, current_id: "H0IA01174", reason: "H0IA01174 also claimed by 369bd6b6-2e5c (no bioguide)" },
    { name: "Ben Ray Luján", state: "NM", live: null, current_id: "S0NM00058", reason: "H8NM03196 also claimed by 6dc78f88-fe6f (no bioguide); S0NM00058 also claimed by 93a6040f-402c (no bioguide)" },
    { name: "Bill Foo", state: "TX-1", live: "S1", current_id: "S1", reason: "H1 also claimed by cccccccc-0000 (no bioguide)" },
  ];
  const run = { started_at: "2026-09-28T23:05:00Z", status: "complete", error: null, metadata: meta };
  const md = legislatorIdsLines({ latest: run, complete: run }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /CURRENT id on another row — 2 of 13 \(the stamp lists no more\)/);
  assert.ok(md.includes("| Ben Ray Luján | NM | — | S0NM00058 | 93a6040f… |"));
  assert.doesNotMatch(md, /\| Bill Foo \|/);
});

test("FIX-1189 O1 §10: the writer's line appears only once it has run, in each status", () => {
  const run = { started_at: "2026-09-28T23:05:00Z", status: "complete", error: null, metadata: legMeta() };
  const none = legislatorIdsLines({ latest: run, complete: run }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.doesNotMatch(none, /O1 writer/, "no bind key (a pre-cc-193 file) → no line");
  const nil = legislatorIdsLines({ latest: run, complete: run, bind: null }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.doesNotMatch(nil, /O1 writer/, "the flag never set → no row → no line");

  const acted = {
    started_at: "2026-10-06T21:03:00Z", status: "complete", error: null,
    metadata: { acted: { bound: 0, promoted: 2, prior_appended: 29, refused_changed: 0 } },
  };
  const md = legislatorIdsLines({ latest: run, complete: run, bind: acted }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /O1 writer \(`congress_legislator_ids_bind`\) 2026-10-06T21:03:00Z — acted: bound \*\*0\*\*, promoted \*\*2\*\*, prior_appended \*\*29\*\*, refused_changed \*\*0\*\*/);

  const held = {
    started_at: "2026-10-06T21:03:00Z", status: "skipped", error: null,
    metadata: { skip_reason: "prod session held: cc-194" },
  };
  assert.match(
    legislatorIdsBindLines(held).join("\n"),
    /— skipped: prod session held: cc-194\./,
  );
  const failed = { started_at: "2026-10-06T21:03:00Z", status: "failed", error: "canceling statement due to statement timeout", metadata: null };
  assert.match(legislatorIdsBindLines(failed).join("\n"), /— \*\*failed\*\*: canceling statement/);
});

test("FIX-1189 §10: a failed latest run says so and still carries the last COMPLETE numbers, labelled", () => {
  const failed = { started_at: "2026-09-28T23:05:00Z", status: "failed", error: "Failed to fetch …: 503", metadata: null };
  const prev = { started_at: "2026-09-27T23:04:00Z", status: "complete", error: null, metadata: legMeta() };
  const md = legislatorIdsLines({ latest: failed, complete: prev }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /\*\*failed\*\*: Failed to fetch …: 503/);
  assert.match(md, /last COMPLETE report's, taken 2026-09-27T23:04:00Z/);
  assert.match(md, /= population \(539\) — reconciles/);
});

test("FIX-1189 §10: a report whose classes do not sum to the population is flagged, not passed", () => {
  const meta = legMeta();
  (meta["counts"] as Record<string, number>)["noop"] = 400;
  const run = { started_at: "2026-09-28T23:05:00Z", status: "complete", error: null, metadata: meta };
  const md = legislatorIdsLines({ latest: run, complete: run }, LEG_AS_OF, LEG_CLASSES).join("\n");
  assert.match(md, /\*\*≠ population 539\*\*/);
});

test("FIX-1189 §10: a pre-O2 file (no section data) renders a stated absence", () => {
  const s: LegislatorIdsSection | undefined = undefined;
  assert.match(legislatorIdsLines(s, LEG_AS_OF, LEG_CLASSES).join("\n"), /predates FIX-1189 O2/);
  const md = renderMarkdown(fixture());
  assert.match(md.slice(md.indexOf("## 10."), md.indexOf("## 11.")), /predates FIX-1189 O2/);
});

// FIX-1238 — the vote writer's skipped rolls get one line under the nightly's
// Phases table, and only when there is something to say.
test("FIX-1238: votesSkipsLine names each skipped roll, its bill, the reason and the key holder", () => {
  const line = votesSkipsLine({
    rows_failed: 1,
    skipped_rolls: [
      {
        roll: "2026-house-295",
        bill_key: "119-HR-4795",
        proposal_id: "d536667f-6a0d-4aeb-b1b9-324c946b4701",
        reason: "bill_details_key_collision",
        holder_proposal_id: "0e2433b5-0fd3-4e27-a3ae-9741c468122d",
      },
    ],
  })!;
  assert.match(line, /congress_votes skipped 1 roll\(s\)/);
  assert.match(line, /`2026-house-295` \(119-HR-4795, bill_details_key_collision; key held by 0e2433b5\)/);
  assert.match(line, /`rows_failed` 1/);
});

test("FIX-1238: no skips (or no votes row) renders nothing — the line is not a zero report", () => {
  assert.equal(votesSkipsLine(null), null);
  assert.equal(votesSkipsLine(undefined), null);
  assert.equal(votesSkipsLine({ rows_failed: 0, skipped_rolls: [] }), null);
  const d = fixture();
  assert.doesNotMatch(renderMarkdown(d), /congress_votes skipped/);
});

test("FIX-1238: renderMarkdown puts the skip line in section 1, after the Phases table", () => {
  const d = fixture();
  d.nightly.votes_skips = {
    rows_failed: 1,
    skipped_rolls: [
      { roll: "2026-house-295", bill_key: "119-HR-4795", proposal_id: "p", reason: "bill_details_landing_failed", holder_proposal_id: null },
    ],
  };
  const md = renderMarkdown(d);
  const at = md.indexOf("congress_votes skipped 1 roll(s)");
  assert.ok(at > md.indexOf("### Phases") && at < md.indexOf("## 2. pg_cron jobs"));
  assert.doesNotMatch(md.slice(at, md.indexOf("\n", at)), /key held by/);
});

// FIX-1552 — one line a Congress: which one the votes step read, and how far.
const TURN_NIGHT = [
  {
    congress: 120, bills_listed: 0, bill_lists_failed: 0,
    house: { newest_stored: null, stored_unread: false, newest_asked: "2027-house-003", refused: 0 },
    senate: { newest_stored: null, stored_unread: false, newest_asked: "senate-120-1-00003", refused: 3 },
  },
  {
    congress: 119, bills_listed: 200, bill_lists_failed: 0,
    house: { newest_stored: "2026-house-341", stored_unread: false, newest_asked: "2026-house-344", refused: 0 },
    senate: { newest_stored: "senate-119-2-00340", stored_unread: false, newest_asked: null, refused: 0 },
  },
];

test("FIX-1552: votesCongressLines prints one line a Congress, in the order read", () => {
  assert.deepEqual(votesCongressLines(TURN_NIGHT), [
    "**congress_votes read Congress 120**: 0 bills listed · House newest stored none, newest asked for `2027-house-003`" +
      " · Senate newest stored none, newest asked for `senate-120-1-00003`, **3 answered with another roll's file**",
    "**congress_votes read Congress 119**: 200 bills listed · House newest stored `2026-house-341`, newest asked for `2026-house-344`" +
      " · Senate newest stored `senate-119-2-00340`, newest asked for none",
  ]);
});

test("FIX-1552: a failed bills list and an unread stored set are said, never printed as a plain zero or none", () => {
  const house = { ...TURN_NIGHT[0]!.house, stored_unread: true };
  const [line] = votesCongressLines([{ ...TURN_NIGHT[0]!, bill_lists_failed: 4, house }]);
  assert.match(line!, /0 bills listed \(\*\*4 of 4 lists failed\*\*\) · House newest stored not read,/);
  const [late] = votesCongressLines([{ ...TURN_NIGHT[0]!, house: { ...house, newest_stored: "2027-house-003" } }]);
  assert.match(late!, /newest stored `2027-house-003` \(the stored rolls were not read\)/);
});

test("FIX-1552: a window whose row names no Congress reads missing; an older file renders nothing; the lines sit in section 1", () => {
  assert.match(votesCongressLines(null)[0]!, /missing — no row in the window says which Congress it read/);
  assert.deepEqual(votesCongressLines(undefined), []);
  assert.doesNotMatch(renderMarkdown(fixture()), /congress_votes read Congress/);
  const d = fixture();
  d.nightly.votes_congresses = TURN_NIGHT;
  const md = renderMarkdown(d);
  const at = md.indexOf("**congress_votes read Congress 120**");
  assert.ok(at > md.indexOf("### Phases") && md.indexOf("**congress_votes read Congress 119**") > at);
  assert.ok(md.indexOf("**congress_votes read Congress 119**") < md.indexOf("## 2. pg_cron jobs"));
});

// cc-486 — the candidate → member merges: one line of counts, then the pairs
// that were held or refused, or whose merge failed, by name.
const mergeEntry = (name: string, reason: string) => ({
  name, state: "OH", office: "representative", bioguide: "X000001", fec_candidate_id: "H6OH00001",
  elected_id: "e", candidate_id: "c", key: "name_key" as const, reason,
});
const QUIET_MERGES: PromotionsBlock = {
  mode: "ran", error: null, dataset: "read", dataset_error: null, reviewed_errors: [], cap: 25,
  counts: { merged: 0, held: 0, refused: 0, deferred: 0, failed: 0 },
  merged: [], held: [], refused: [], deferred: [], failed: [],
};

test("cc-486: a quiet night is one line; merged pairs are counted, not named", () => {
  assert.deepEqual(promotionLines(QUIET_MERGES), [
    "**Members merged with their candidate rows** (`congress_officials`): 0 merged · 0 held · 0 refused · 0 over the cap of 25 · 0 failed",
  ]);
  const busy = { ...QUIET_MERGES, counts: { ...QUIET_MERGES.counts!, merged: 25, deferred: 5 }, merged: [mergeEntry("Ann Lee", "confirmed by: dataset")] };
  assert.deepEqual(promotionLines(busy), [
    "**Members merged with their candidate rows** (`congress_officials`): **25** merged · 0 held · 0 refused · **5** over the cap of 25 · 0 failed",
  ]);
});

test("cc-486: every held, refused and failed pair is named with its two keys and why; a cut list says how many more", () => {
  const lines = promotionLines({
    ...QUIET_MERGES,
    counts: { merged: 0, held: 61, refused: 1, deferred: 0, failed: 1 },
    held: [mergeEntry("Ann Lee", "the dataset does not list the member")],
    refused: [mergeEntry("Bo Poe", "promotions-reviewed.tsv line 7: never")],
    failed: [mergeEntry("Cy Roe", "deadlock detected")],
  });
  assert.deepEqual(lines.slice(1), [
    "- held **Ann Lee** (OH representative, `X000001`, `H6OH00001`): the dataset does not list the member",
    "- held and 60 more",
    "- refused **Bo Poe** (OH representative, `X000001`, `H6OH00001`): promotions-reviewed.tsv line 7: never",
    "- failed **Cy Roe** (OH representative, `X000001`, `H6OH00001`): deadlock detected",
  ]);
});

test("cc-486: an unread dataset, a malformed reviewed file, a failed step and a missing row are each said on the line", () => {
  assert.match(promotionLines({ ...QUIET_MERGES, dataset: "unavailable", dataset_error: "503" })[0]!, /\*\*the dataset was not read\*\*, so none was confirmed \(503\)$/);
  assert.match(promotionLines({ ...QUIET_MERGES, reviewed_errors: ["promotions-reviewed.tsv line 9: the note is empty"] })[0]!, /\*\*no merge line was acted on\*\*: promotions-reviewed\.tsv line 9/);
  assert.match(promotionLines({ ...QUIET_MERGES, mode: "failed", error: "connect ECONNREFUSED", counts: null })[0]!, /\*\*the step failed\*\*: connect ECONNREFUSED/);
  assert.match(promotionLines(null)[0]!, /missing — no row in the window carries them/);
});

test("cc-486: the lines sit in section 1; an older file renders nothing", () => {
  assert.deepEqual(promotionLines(undefined), []);
  assert.doesNotMatch(renderMarkdown(fixture()), /Members merged with their candidate rows/);
  const d = fixture();
  d.nightly.promotions = { ...QUIET_MERGES, counts: { ...QUIET_MERGES.counts!, held: 1 }, held: [mergeEntry("Ann Lee", "the dataset does not list the member")] };
  const md = renderMarkdown(d);
  const at = md.indexOf("**Members merged with their candidate rows**");
  assert.ok(at > md.indexOf("### Phases") && md.indexOf("- held **Ann Lee**") > at);
  assert.ok(md.indexOf("- held **Ann Lee**") < md.indexOf("## 2. pg_cron jobs"));
});

// FIX-1273 — the rule taggers' FIX-1259 kept counts get one §1 line, read off
// the tag_rules data_sync_log row. Figures are the 10-03 nightly's (cc-191
// read 2): 108,113 upserted; kept 0 / 16 / 0.
const TAG_RULES_ROW = {
  status: "complete",
  rows_inserted: 108113,
  kept_total: 16,
  kept_proposals: 0,
  kept_financial_entities: 16,
  kept_officials: 0,
};

test("FIX-1273: tagRulesKeptLine names rows upserted and the kept count per tagger", () => {
  assert.equal(
    tagRulesKeptLine(TAG_RULES_ROW),
    "**Rule taggers** (`tag_rules`): 108,113 rows upserted · kept as another writer's: " +
      "0 proposals / 16 financial entities / 0 officials (FIX-1259)",
  );
});

test("FIX-1273: a window with no tag_rules row reads missing; a pre-FIX-1273 file renders nothing", () => {
  assert.match(tagRulesKeptLine(null)!, /missing — no `tag_rules` row in the window/);
  assert.equal(tagRulesKeptLine(undefined), null);
  assert.doesNotMatch(renderMarkdown(fixture()), /Rule taggers/);
});

test("FIX-1273: a row written before the change reads (no kept metadata), not zero", () => {
  const line = tagRulesKeptLine({
    ...TAG_RULES_ROW,
    kept_total: null,
    kept_proposals: null,
    kept_financial_entities: null,
    kept_officials: null,
  })!;
  assert.match(line, /108,113 rows upserted · \(no kept metadata\)/);
  assert.doesNotMatch(line, /kept as another writer's/);
});

test("FIX-1273: a non-complete row says so; renderMarkdown puts the line in section 1", () => {
  assert.match(tagRulesKeptLine({ ...TAG_RULES_ROW, status: "failed" })!, /status `failed`/);
  const d = fixture();
  d.nightly.tag_rules_kept = TAG_RULES_ROW;
  const md = renderMarkdown(d);
  const at = md.indexOf("**Rule taggers**");
  assert.ok(at > md.indexOf("### Phases") && at < md.indexOf("## 2. pg_cron jobs"));
});

// FIX-1251 — a monthly job that has not come round yet reads `scheduled`, not
// `missing`. Schedules are the five from docs/receipts/2026-09-30.json; the
// instants are that file's generated_at and the two receipt days owed.
const NEVER_FIRED = { last_start: null, last_end: null, duration_s: null, cron_status: null, sync_status: null };
const MONTHLIES: Array<[string, string, string]> = [
  ["financial-entity-totals-reconcile", "0 12 1 * *", "2026-10-01T12:00:00Z"],
  ["donor-rollup-orphan-sweep", "30 12 1 * *", "2026-10-01T12:30:00Z"],
  ["donor-party-rollup-orphan-sweep", "0 13 1 * *", "2026-10-01T13:00:00Z"],
  ["entity-connection-stats-orphan-sweep", "30 13 1 * *", "2026-10-01T13:30:00Z"],
  ["donation-edge-orphan-sweep", "30 11 1 * *", "2026-10-01T11:30:00Z"],
];
const CTX_0930 = { asOf: new Date("2026-09-30T00:01:15.618Z"), lookbackDays: 14 };

test("FIX-1251: the five monthlies read `scheduled · next Thu 10-01` in the 09-30 file", () => {
  for (const [jobname, schedule, nextAt] of MONTHLIES) {
    const v = verdictFor(firing({ jobname, schedule, ...NEVER_FIRED }), null, CTX_0930);
    assert.equal(v.verdict, "scheduled", jobname);
    assert.equal(v.detail, "monthly · next " + nextAt, jobname);
  }
});

test("FIX-1251: in the 10-16 file (10-01 is out of the lookback) they read `scheduled · next Sun 11-01`", () => {
  const ctx = { asOf: new Date("2026-10-15T21:13:00Z"), lookbackDays: 14 };
  const v = verdictFor(firing({ schedule: "0 12 1 * *", ...NEVER_FIRED }), null, ctx);
  assert.equal(v.verdict, "scheduled");
  assert.equal(v.detail, "monthly · next 2026-11-01T12:00:00Z");
});

test("FIX-1251: a monthly that SHOULD have fired inside the lookback and did not is still `missing`", () => {
  const ctx = { asOf: new Date("2026-10-05T21:13:00Z"), lookbackDays: 14 };
  const v = verdictFor(firing({ schedule: "0 12 1 * *", ...NEVER_FIRED }), null, ctx);
  assert.equal(v.verdict, "missing");
  assert.equal(monthlyNotYetDue("0 12 1 * *", ctx), null);
});

test("FIX-1251: a monthly that DID fire inside the lookback is band-compared, never `scheduled` (rule 105)", () => {
  const ctx = { asOf: new Date("2026-10-01T21:13:00Z"), lookbackDays: 14 };
  const v = verdictFor(firing({ schedule: "0 12 1 * *", duration_s: 42 }), BAND, ctx);
  assert.equal(v.verdict, "in-band");
  assert.equal(verdictFor(firing({ schedule: "0 12 1 * *", duration_s: 42 }), null, ctx).verdict, "no-band");
});

test("FIX-1251: a daily or weekly job with no firing is still `missing`, context or not", () => {
  assert.equal(verdictFor(firing({ schedule: "30 3 * * *", ...NEVER_FIRED }), null, CTX_0930).verdict, "missing");
  assert.equal(verdictFor(firing({ schedule: "37 2 * * 6", ...NEVER_FIRED }), null, CTX_0930).verdict, "missing");
});

test("FIX-1251: without a context the split is not made (`missing`); `inactive` still outranks it", () => {
  assert.equal(verdictFor(firing({ schedule: "0 12 1 * *", ...NEVER_FIRED }), null).verdict, "missing");
  assert.equal(verdictFor(firing({ schedule: "0 12 1 * *", active: false, ...NEVER_FIRED }), null, CTX_0930).verdict, "inactive");
});

test("FIX-1251: `scheduled` renders plain in the table (not a fault), `missing` stays bold", () => {
  const d = fixture();
  d.cron_jobs = verdictsFor(
    [firing({ jobname: "m1", schedule: "0 12 1 * *", ...NEVER_FIRED }), firing({ jobname: "d1", schedule: "30 3 * * *", ...NEVER_FIRED })],
    {},
    CTX_0930,
  );
  const md = renderMarkdown(d);
  assert.match(md, /\| scheduled \| monthly · next 2026-10-01T12:00:00Z \|/);
  assert.match(md, /\| \*\*missing\*\* \| no firing in the lookback window \|/);
});

// ---------------------------------------------------------------------------
// FIX-1124 — §9 "Peers": the crawls' skip counters as a 24 h delta, and overlaps
// ---------------------------------------------------------------------------

/** cc-189 read 3: prod's lifetime counters, 01:49 UTC 10-04, before part 1 landed. */
const SKIPS_1003: CrawlSkips = {
  ec_crawl: {
    backoff: 178, blackout: 436, cycle_cooldown: 1830,
    last_skip_at: "2026-10-04T01:00:00.318728+00:00", last_skip_reason: "cycle_cooldown",
  },
  fe_crawl: {
    backoff: 100, peer_backoff: 63,
    last_skip_at: "2026-09-21T13:30:00.278717+00:00", last_skip_reason: "peer_backoff",
  },
  read_at: "2026-10-04T01:49:36.267Z",
};
/** A day later: one morning of the expected skips (ec 5 firings, fe 3) plus the day's cooldowns. */
const SKIPS_1004: CrawlSkips = {
  ec_crawl: {
    backoff: 178, blackout: 445, cycle_cooldown: 1902, peer_due: 4, peer_running: 1,
    last_skip_at: "2026-10-05T01:00:00.2Z", last_skip_reason: "cycle_cooldown",
  },
  fe_crawl: {
    backoff: 100, peer_backoff: 63, peer_due: 3,
    last_skip_at: "2026-10-04T06:30:00.1Z", last_skip_reason: "peer_due",
  },
  read_at: "2026-10-05T01:49:00.000Z",
};

test("FIX-1124: previousNominalDay — the day before, across a month and a year", () => {
  assert.equal(previousNominalDay("2026-10-05"), "2026-10-04");
  assert.equal(previousNominalDay("2026-10-01"), "2026-09-30");
  assert.equal(previousNominalDay("2027-01-01"), "2026-12-31");
});

test("FIX-1124: crawlSkipsBaselineFrom — absent, unparseable, pre-FIX-1124 and banked files", () => {
  assert.deepEqual(crawlSkipsBaselineFrom("2026-10-03.json", null), {
    available: false, file: "2026-10-03.json", reason: "2026-10-03.json does not exist",
  });
  const bad = crawlSkipsBaselineFrom("2026-10-03.json", "{not json");
  assert.equal(bad.available, false);
  assert.match(bad.available ? "" : bad.reason, /^2026-10-03\.json is unparseable \(/);
  const old = crawlSkipsBaselineFrom("2026-10-03.json", JSON.stringify({ forker: { by_hour_24h: [] } }));
  assert.deepEqual(old, {
    available: false, file: "2026-10-03.json",
    reason: "2026-10-03.json carries no forker.crawl_skips (it predates FIX-1124)",
  });
  const banked = crawlSkipsBaselineFrom("2026-10-04.json", JSON.stringify({ forker: { crawl_skips: SKIPS_1003 } }));
  assert.deepEqual(banked, { available: true, file: "2026-10-04.json", skips: SKIPS_1003 });
});

test("FIX-1124: §9 Peers — baseline present renders the 24 h delta per reason, peer reasons first", () => {
  const text = crawlSkipLines({
    ...quiet,
    crawl_skips: SKIPS_1004,
    crawl_skips_baseline: { available: true, file: "2026-10-04.json", skips: SKIPS_1003 },
    crawl_overlaps_24h: [],
  }).join("\n");
  assert.deepEqual([...CRAWL_SKIP_REASONS], ["peer_running", "peer_due", "blackout", "cycle_cooldown", "backoff", "peer_backoff"]);
  assert.match(text, /^Crawl skips — delta of the lifetime counters against `2026-10-04\.json` \(read 2026-10-04T01:49:36\.267Z → 2026-10-05T01:49:00\.000Z, 24\.0 h\)/);
  assert.match(text, /\| crawl \| peer_running \| peer_due \| blackout \| cycle_cooldown \| backoff \| peer_backoff \| last skip \|/);
  assert.match(text, /\| ec_crawl \| 1 \| 4 \| 9 \| 72 \| 0 \| 0 \| cycle_cooldown @ 2026-10-05T01:00:00\.2Z \|/);
  assert.match(text, /\| fe_crawl \| 0 \| 3 \| 0 \| 0 \| 0 \| 0 \| peer_due @ 2026-10-04T06:30:00\.1Z \|/);
  assert.match(text, /Crawl↔peer overlaps, last 24 h: \*\*0\*\* — no crawl unit's span met/);
});

test("FIX-1124: §9 Peers — no baseline prints the lifetime counters and says why", () => {
  const text = crawlSkipLines({
    ...quiet,
    crawl_skips: SKIPS_1003,
    crawl_skips_baseline: {
      available: false, file: "2026-10-03.json",
      reason: "2026-10-03.json carries no forker.crawl_skips (it predates FIX-1124)",
    },
  }).join("\n");
  assert.match(text, /^Crawl skips — \*\*no baseline\*\* \(2026-10-03\.json carries no forker\.crawl_skips \(it predates FIX-1124\)\), so these are the LIFETIME counters, read 2026-10-04T01:49:36\.267Z\./);
  assert.match(text, /\| ec_crawl \| 0 \| 0 \| 436 \| 1830 \| 178 \| 0 \|/);
  assert.match(text, /\| fe_crawl \| 0 \| 0 \| 0 \| 0 \| 100 \| 63 \|/);
  // Not read at all is its own line, not an empty table.
  assert.deepEqual(crawlSkipLines({ ...quiet }), ["Crawl skips: not read."]);
});

test("FIX-1124: §9 Peers — a counter that went DOWN is a reset, never negative skips", () => {
  const text = crawlSkipLines({
    ...quiet,
    crawl_skips: { ...SKIPS_1004, ec_crawl: { blackout: 2 } },
    crawl_skips_baseline: { available: true, file: "2026-10-04.json", skips: SKIPS_1003 },
  }).join("\n");
  assert.match(text, /\| ec_crawl \| 0 \| 0 \| reset \(2\) \| reset \(0\) \| reset \(0\) \| 0 \| — @ — \|/);
});

test("FIX-1124: §9 Peers — overlaps render a row each, with the peer's cadence (cc-189 read 4's shape)", () => {
  const text = crawlSkipLines({
    ...quiet,
    crawl_skips: SKIPS_1003,
    crawl_skips_baseline: { available: false, file: "x.json", reason: "x.json does not exist" },
    crawl_overlaps_24h: [
      {
        crawl: "financial_entity_totals_refresh", crawl_status: "complete",
        crawl_start: "2026-10-03T06:30:00.220Z", crawl_end: "2026-10-03T06:30:00.306Z",
        peer: "run_rule_taggers", peer_cadence: "daily",
        peer_start: "2026-10-03T06:30:00.192Z", peer_end: "2026-10-03T06:33:12.555Z",
      },
    ],
  }).join("\n");
  assert.match(text, /Crawl↔peer overlaps, last 24 h: \*\*1\*\*\. The weekly cadences share these pipeline names/);
  assert.match(text, /\| financial_entity_totals_refresh \| complete \| 2026-10-03T06:30:00\.220Z → 2026-10-03T06:30:00\.306Z \| run_rule_taggers \| daily \| 2026-10-03T06:30:00\.192Z → 2026-10-03T06:33:12\.555Z \|/);
});

test("FIX-1124: renderMarkdown — §9 carries the Peers subsection; renderJson banks forker.crawl_skips", () => {
  const d = fixture();
  d.forker = {
    ...d.forker,
    crawl_skips: SKIPS_1003,
    crawl_skips_baseline: { available: false, file: "2026-09-11.json", reason: "2026-09-11.json does not exist" },
    crawl_overlaps_24h: [],
  };
  const md = renderMarkdown(d);
  const s9 = md.slice(md.indexOf("## 9."), md.indexOf("## 10."));
  assert.match(s9, /### Peers — crawl skips and crawl↔daily overlaps \(FIX-1124\)/);
  assert.match(s9, /\*\*no baseline\*\* \(2026-09-11\.json does not exist\)/);
  const json = JSON.parse(renderJson(d)) as { forker: { crawl_skips: CrawlSkips } };
  assert.deepEqual(json.forker.crawl_skips, SKIPS_1003);
  // The next day's reader takes exactly what this file banked.
  assert.deepEqual(crawlSkipsBaselineFrom("2026-09-12.json", renderJson(d)), {
    available: true, file: "2026-09-12.json", skips: SKIPS_1003,
  });
});

test("FIX-1270: §9 Parked EC arms — empty is the healthy reading and says so", () => {
  assert.deepEqual(parkedArmLines({ ...quiet, ec_arm_parked: {} }), [
    "Parked EC arms (FIX-1270): **none** — no generic arm has two consecutive cancels.",
  ]);
  assert.deepEqual(parkedArmLines({ ...quiet, ec_arm_parked: null }), [
    "Parked EC arms (FIX-1270): **none** — no generic arm has two consecutive cancels.",
  ]);
  // A file written before the reader existed is "not read", never "none".
  assert.deepEqual(parkedArmLines({ ...quiet }), ["Parked EC arms (FIX-1270): not read."]);
});

test("FIX-1270: §9 Parked EC arms — a parked arm renders a row with since, cancels, fp and the cancel", () => {
  const text = parkedArmLines({
    ...quiet,
    ec_arm_parked: {
      rebuild_entity_connections_contracts: {
        since: "2026-10-04T02:28:00.077Z", cancels: 2, fp: "n=3901112;t=2026-08-31 12:00:00+00",
        last_detail: "rebuild_entity_connections_contracts: canceling statement due to user request",
        log_id: "461dad58-04c4-42a2-ab06-63779a4ba557",
      },
    },
  }).join("\n");
  assert.match(text, /^Parked EC arms \(FIX-1270\): \*\*1\*\* — skipped by every firing until the source fingerprint moves/);
  assert.match(text, /\| arm \| since \| cancels \| fp parked on \| last cancel \|/);
  assert.match(text, /\| rebuild_entity_connections_contracts \| 2026-10-04T02:28:00\.077Z \| 2 \| n=3901112;t=2026-08-31 12:00:00\+00 \| rebuild_entity_connections_contracts: canceling statement due to user request \|/);
});

// ── FIX-1289: the memory window — exact, refused when not held, banked once ──

/** A synthetic ring, NEWEST FIRST: one sample every 2 min at :22 s, oldest→newest. */
function ring(oldest: string, newest: string): BoxHealthSample[] {
  const out: BoxHealthSample[] = [];
  for (let t = Date.parse(oldest), i = 0; t <= Date.parse(newest); t += 120_000, i++) {
    out.push({
      route_at: new Date(t).toISOString(),
      mem_available_bytes: (300 + (i % 50)) * 1024 * 1024,
      mem_total_bytes: 904 * 1024 * 1024,
      swap_total_bytes: 1024 * 1024 * 1024,
      swap_free_bytes: 512 * 1024 * 1024,
      pswpin: 1_000 * i,
      pswpout: 500 * i,
      scrape_ms: 900,
    } as BoxHealthSample);
  }
  return out.reverse();
}

test("FIX-1289 (a): a nominal day's window is [slot − 24 h, slot), slot = 21:00Z the day before; days tile", () => {
  assert.deepEqual(memoryWindow("2026-10-13", 21), { from: "2026-10-11T21:00:00.000Z", to: "2026-10-12T21:00:00.000Z" });
  assert.deepEqual(memoryWindow("2026-10-12", 21), { from: "2026-10-10T21:00:00.000Z", to: "2026-10-11T21:00:00.000Z" });
  assert.equal(memoryWindow("2026-10-12", 21).to, memoryWindow("2026-10-13", 21).from, "no gap, no overlap");
  // Month and year edges come from previousNominalDay, not string arithmetic.
  assert.deepEqual(memoryWindow("2027-01-01", 21), { from: "2026-12-30T21:00:00.000Z", to: "2026-12-31T21:00:00.000Z" });
});

test("FIX-1289 (a): a 30 h ring read at 21:12Z banks exactly the window — nothing after `to`, nothing before `from`", () => {
  const w = memoryWindow("2026-10-13", 21);
  const now = new Date("2026-10-12T21:12:40.000Z");
  const r = bankMemoryWindow(ring("2026-10-11T15:14:22.000Z", "2026-10-12T21:12:22.000Z"), w, now);
  assert.equal(r.day.available, true);
  assert.ok(r.memory_day !== null);
  assert.equal(r.memory_day!.samples, 720, "24 h at 2 min");
  assert.equal(r.memory_day!.first_at, "2026-10-11T21:00:22.000Z");
  assert.equal(r.memory_day!.last_at, "2026-10-12T20:58:22.000Z", "the 21:00:22 sample is the NEXT day's");
});

test("cc-468: the banked day carries the restart lines, judged on the window with the 90 minutes before it", () => {
  const w = memoryWindow("2026-10-13", 21);
  const now = new Date("2026-10-12T21:12:40.000Z");
  const MB = 1024 * 1024;
  // Swap 700 from 19:40 to 21:20 the evening before: a step whose first whole 90
  // minutes end at 21:10, inside the window, on samples from before it.
  const samples = ring("2026-10-11T15:14:22.000Z", "2026-10-12T21:12:22.000Z").map((x) => {
    const at = Date.parse(x.route_at);
    const step = at > Date.parse("2026-10-11T19:40:00Z") && at < Date.parse("2026-10-11T21:21:00Z");
    return { ...x, swap_total_bytes: 1024 * MB, swap_free_bytes: (step ? 324 : 574) * MB };
  });
  const md = bankMemoryWindow(samples, w, now).memory_day!;
  assert.deepEqual(md.restart_lines!.line_650, { fired: true, floor_mb: 700, at: "2026-10-11T21:10:22.000Z" });
  assert.equal(md.restart_lines!.line_900.n, 0);
  assert.equal(md.restart_lines!.level!.samples, 690, "the window's samples less the backup hour's 30");
  assert.equal(md.samples, 720, "the day itself is the window alone, as before");
  // It is kept with the day, and it is in the file a later run reads.
  const file = JSON.stringify({ forker: { window: w, memory_day: md, mem_day: { available: false, reason: "r" } } });
  assert.deepEqual(keptMemoryDay(file, w)!.memory_day.restart_lines, md.restart_lines);
});

/** 12-23's day as the folder's banks give it, on the UTC day. */
const LINES_1223: RestartLines = {
  line_900: {
    fired: false, n: 1,
    samples: [{ at: "2026-12-23T11:34:22.309Z", swap_mb: 1024, mem_avail_mb: 315, in_backup_hour: true, missing_neighbour: "before" }],
  },
  line_650: { fired: false, floor_mb: 552, at: "2026-12-23T16:32:22.379Z" },
  backup_hour: {
    samples: 29, peak_mb: 1024, peak_at: "2026-12-23T11:34:22.309Z", mem_avail_at_peak_mb: 315, base_median_mb: 687, difference_mb: 337,
  },
  level: {
    samples: 690, mean_mb: 506, p50_mb: 491, p90_mb: 659, over_650: 75,
    longest_run_650: { samples: 29, from: "2026-12-23T10:04:22.297Z", to: "2026-12-23T11:00:22.224Z" },
  },
  status_ticks: { n: 24, median_change_mb: 97.5, up_100: 12, down_100: 3 },
};

test("cc-468: §9 prints a paragraph a line — 12-23, neither reached, the missing neighbour said in words", () => {
  assert.deepEqual(restartLinesText(LINES_1223), [
    "Restart rule, the 900 line (swap at 900 MB or over outside 11:10–12:10Z, or two samples running inside it): not reached. " +
      "1 sample at 900 or over: 1024 MB at 11:34Z (MemAvailable 315 MB, inside the backup hour); the sample before it is missing " +
      "from the ring, so two running cannot be ruled out. Listed, not acted on.",
    "Restart rule, the 650 line (a step: the lowest swap over 90 minutes at 650 MB or over): not reached. " +
      "The day's highest 90-minute floor is **552 MB**, over the 90 minutes to 16:32Z.",
    "Backup hour (11:10–12:10Z): swap peaked at **1024 MB** at 11:34Z with MemAvailable 315 MB, +337 MB against the 687 MB median of " +
      "10:40–11:10Z (29 of 30 samples).",
    "Swap over the day, the backup hour left out: mean / p50 / p90 **506 / 491 / 659 MB**; 75 of 690 samples at 650 or over, the longest " +
      "run 29 (10:04Z → 11:00Z).",
    "Status ticks (swap at each `:00` sample against the one four minutes later): 24 ticks, median +97.5 MB; 12 rose 100 MB or more, " +
      "3 fell 100 MB or more.",
  ]);
  const text = boxHealthLines({ ...quiet, memory_day: { ...MEMORY_DAY, restart_lines: LINES_1223 } }, AS_OF);
  for (const line of restartLinesText(LINES_1223)) assert.equal(text[text.indexOf(line) - 1], "", "each its own paragraph");
});

test("cc-468: §9 — reached, not judged, and a day banked before the lines", () => {
  const outside = (at: string, swap_mb: number) => ({ at, swap_mb, mem_avail_mb: 436, in_backup_hour: false, missing_neighbour: null });
  const [nine, six] = restartLinesText({
    ...LINES_1223,
    line_900: { fired: true, n: 12, samples: Array.from({ length: 12 }, () => outside("2026-12-13T05:14:22.000Z", 947)) },
    line_650: { fired: true, floor_mb: 663, at: "2026-12-13T06:12:22.315Z" },
  });
  assert.match(nine!, /: \*\*REACHED\*\*\. 12 samples at 900 or over: 947 MB at 05:14Z \(MemAvailable 436 MB\) · .* · \+ 4 more\.$/);
  assert.match(six!, /: \*\*REACHED\*\*\. The day's highest 90-minute floor is \*\*663 MB\*\*, over the 90 minutes to 06:12Z\.$/);
  const none = restartLinesText({
    line_900: { fired: false, n: 0, samples: [] },
    line_650: { fired: false, floor_mb: null, at: null },
    backup_hour: null, level: null,
    status_ticks: { n: 0, median_change_mb: null, up_100: 0, down_100: 0 },
  });
  assert.match(none[0]!, /not reached\. No sample at 900 or over\.$/);
  assert.match(none[1]!, /\*\*not judged\*\*/);
  assert.match(none[2]!, /not whole in the window\.$/);
  assert.match(none[3]!, /no samples\.$/);
  assert.match(none[4]!, /none in the window\.$/);
  assert.deepEqual(restartLinesText(undefined), ["Restart lines: n/a (banked before cc-468)."]);
});

test("cc-468: §4 — the vacuum_left keys, an over key in bold, a failed read never read as no keys", () => {
  const keys = vacuumLeftKeys([
    { key: "vacuum_left:ec-vacuum-analyze", value: { at: "2026-12-23T04:31:00Z", n_dead_tup: 0, line: 250000, over: false, rel: "public.entity_connections" } },
    { key: "vacuum_left:odr-vacuum-analyze", value: { at: "2026-12-23T05:01:00Z", n_dead_tup: 9000, line: 8000.5, over: true } },
    { key: "vacuum_left:broken", value: "not an object" },
  ]);
  const text = vacuumLeftLines({ keys }).join("\n");
  assert.ok(text.includes("| vacuum_left:ec-vacuum-analyze | 2026-12-23T04:31:00Z | 0 | 250000 | no |"), text);
  assert.ok(text.includes("| **vacuum_left:odr-vacuum-analyze** | **2026-12-23T05:01:00Z** | **9000** | **8000.5** | **yes** |"), text);
  assert.ok(text.includes("| vacuum_left:broken | — | — | — | — |"), text);
  assert.match(text, /3 keys, \*\*1 over its line\*\*\.$/);
  assert.match(vacuumLeftLines({ keys: keys.slice(0, 1) }).join("\n"), /1 key, none over its line\.$/);
  assert.deepEqual(vacuumLeftLines({ keys: [] }), ["_No `vacuum_left:` keys._"]);
  assert.deepEqual(vacuumLeftLines({ not_capturable: "pipeline_state read failed: timeout" }), [
    "**not capturable** — pipeline_state read failed: timeout",
  ]);
  const md = renderMarkdown({ ...fixture(), vacuum_left: { keys } });
  const four = md.slice(md.indexOf("## 4. "), md.indexOf("## 5. "));
  assert.ok(four.includes("### What each vacuum left — `vacuum_left:<job>` (FIX-1521)"));
  assert.ok(four.includes("**vacuum_left:odr-vacuum-analyze**"));
});

test("cc-494: §13 holds the credit, the holds and the feeds, §9 the events; an older file has neither", () => {
  const old = renderMarkdown(fixture());
  assert.ok(!old.includes("## 13.") && !old.includes("### Three events"));
  const failed = { not_capturable: "canceling statement due to statement timeout" };
  const d = { ...fixture(), money: failed, holds: { holds: [] }, feeds: failed, events: failed };
  const md = renderMarkdown(d);
  const s9 = md.slice(md.indexOf("## 9. "), md.indexOf("## 10. "));
  assert.match(s9, /### Three events, last 24 h .*\n\n\*\*Failed\*\* — canceling/);
  const s13 = md.slice(md.indexOf("## 13. Money, holds and feeds"), md.indexOf("## Instrument cost"));
  assert.match(s13, /### The Vercel credit\n\n\*\*Failed\*\* — canceling/);
  assert.match(s13, /_No holds\._/);
  assert.match(s13, /newest file\n\n[^\n]+\n\n\*\*Failed\*\* — canceling/);
  assert.deepEqual(JSON.parse(renderJson(d)).holds, { holds: [] });
});

test("FIX-1289 (b): a ring that starts after `from` is refused — no short day is banked", () => {
  const w = memoryWindow("2026-10-13", 21);
  const now = new Date("2026-10-12T21:12:40.000Z");
  // Today's 24 h ring at write time: oldest = write − 24 h, 12 min into the window.
  const r = bankMemoryWindow(ring("2026-10-11T21:14:22.000Z", "2026-10-12T21:12:22.000Z"), w, now);
  assert.equal(r.memory_day, null);
  assert.deepEqual(r.day, {
    available: false,
    reason: "ring holds 2026-10-11T21:14:22.000Z → 2026-10-12T21:12:22.000Z; window 2026-10-11T21:00:00.000Z → 2026-10-12T21:00:00.000Z not held",
  });
  // An empty ring is refused the same way, not banked as a zero-sample day.
  const empty = bankMemoryWindow([], w, now);
  assert.equal(empty.memory_day, null);
  assert.equal(empty.day.available, false);
  // A window that has not closed yet (a hand run with a future --date) is refused too.
  const early = bankMemoryWindow(ring("2026-10-11T15:00:22.000Z", "2026-10-12T20:00:22.000Z"), w, new Date("2026-10-12T20:01:00.000Z"));
  assert.equal(early.memory_day, null);
  assert.match((early.day as { reason: string }).reason, /has not closed/);
});

test("FIX-1289 (c): a later run of the nominal day keeps the committed memory_day when the window matches", () => {
  const w = memoryWindow("2026-10-13", 21);
  const memDay = {
    available: true as const, n: 720, first_at: "2026-10-11T21:00:22.000Z", last_at: "2026-10-12T20:58:22.000Z",
    min_mb: 300, min_at: "2026-10-11T21:00:22.000Z", median_mb: 324, max_mb: 349, mem_total_mb: 904,
  };
  const bankedBy = { run_id: 18300000001, at: "2026-10-12T21:12:40.000Z" };
  const committed = (forker: Record<string, unknown>) => JSON.stringify({ nominal_date: "2026-10-13", forker });
  const first = committed({ window: w, mem_day: memDay, memory_day: MEMORY_DAY, memory_day_banked_by: bankedBy });

  const kept = keptMemoryDay(first, w);
  assert.ok(kept !== null, "the fallback keeps the first run's day");
  assert.deepEqual(kept!.memory_day, MEMORY_DAY);
  assert.deepEqual(kept!.mem_day, memDay);
  assert.deepEqual(kept!.banked_by, bankedBy, "and names the run that banked it");

  // Anything else is recomputed: no file, an unparseable one, a refused day,
  // a pre-1289 file with no window, or a different window.
  assert.equal(keptMemoryDay(null, w), null);
  assert.equal(keptMemoryDay("{not json", w), null);
  assert.equal(keptMemoryDay(committed({ window: w, mem_day: { available: false, reason: "r" }, memory_day: null }), w), null);
  assert.equal(keptMemoryDay(committed({ mem_day: memDay, memory_day: MEMORY_DAY }), w), null);
  assert.equal(keptMemoryDay(first, memoryWindow("2026-10-12", 21)), null);
});

test("FIX-1289: §9 names the window and who banked it; a kept day says so", () => {
  const w = memoryWindow("2026-10-13", 21);
  const base = { ...quiet, memory_day: MEMORY_DAY, window: w };
  const own = boxHealthLines({ ...base, memory_day_banked_by: { run_id: 18300000001, at: AS_OF } }, AS_OF).join("\n");
  assert.match(own, /Memory window \(FIX-1289\): 2026-10-11T21:00:00\.000Z → 2026-10-12T21:00:00\.000Z, banked by run 18300000001 at 2026-09-12T06:30:00\.000Z\./);
  const kept = boxHealthLines({ ...base, memory_day_banked_by: { run_id: null, at: "2026-09-12T05:00:00.000Z" } }, AS_OF).join("\n");
  assert.match(kept, /banked by a hand run at 2026-09-12T05:00:00\.000Z — kept: this run did not bank it again\./);
  const refused = boxHealthLines({ ...quiet, window: w, mem_day: { available: false, reason: "ring holds x → y; window a → b not held" }, memory_day: null }, AS_OF).join("\n");
  assert.match(refused, /Memory window \(FIX-1289\): 2026-10-11T21:00:00\.000Z → 2026-10-12T21:00:00\.000Z, \*\*not banked\*\*\./);
});

// ---------------------------------------------------------------------------
// FIX-1308 — the §9 unit-dispatcher line
// ---------------------------------------------------------------------------

/** get_dispatcher_status() as the clone answered it (cc-224), trimmed to what the line reads. */
const DISPATCHER_STATUS = {
  last_tick_at: "2026-09-12T06:28:47.000Z",
  last_tick_source: "pg_cron",
  last_decision: "nothing_due",
  ticks_60m: 30,
  expected_ticks_60m: 30,
  decisions_24h: { nothing_due: 718, armed: 1, reaped: 1 },
  live: [],
  dials: { pause: false, tick_seconds: 120 },
  registry: { rows: 54, eligible: 0, by_runner: { pg_cron: 47, github_actions: 7 } },
};

test("FIX-1308: §9 dispatcher line — present", () => {
  const d = unitDispatcherFromStatus(DISPATCHER_STATUS);
  assert.deepEqual(d, {
    last_tick_at: "2026-09-12T06:28:47.000Z",
    last_tick_source: "pg_cron",
    ticks_60m: 30,
    expected_ticks_60m: 30,
    decisions_24h: { nothing_due: 718, armed: 1, reaped: 1 },
    live_count: 0,
    eligible_rows: 0,
    pause: false,
  });
  assert.equal(
    unitDispatcherLine(d, AS_OF),
    "Dispatcher (FIX-1308): 30/30 ticks last 60 min (last 1.2 min before this file, pg_cron); " +
      "24 h: 1 armed / 1 reaped / 0 missed / 0 skipped; 0 eligible rows; pause false",
  );
});

test("FIX-1308: §9 dispatcher line — not capturable until the migration lands, and a failed read", () => {
  assert.equal(
    unitDispatcherLine({ not_capturable: "dispatcher not landed" }, AS_OF),
    "Dispatcher (FIX-1308): not capturable — dispatcher not landed.",
  );
  assert.deepEqual(unitDispatcherFromStatus(null), { not_capturable: "get_dispatcher_status() read failed" });
  // A file written before the reader existed is "not read", never "not capturable".
  assert.equal(unitDispatcherLine(undefined, AS_OF), "Dispatcher (FIX-1308): not read.");
});

test("FIX-1308: §9 dispatcher line — paused is bold; a dispatcher that never ticked says never", () => {
  const paused = unitDispatcherFromStatus({ ...DISPATCHER_STATUS, dials: { pause: true }, decisions_24h: { paused: 30 } });
  assert.ok(unitDispatcherLine(paused, AS_OF).endsWith("; pause **true**"));
  assert.ok(unitDispatcherLine(paused, AS_OF).includes("24 h: 0 armed / 0 reaped / 0 missed / 0 skipped"));
  const never = unitDispatcherFromStatus({ ...DISPATCHER_STATUS, last_tick_at: null, ticks_60m: 0 });
  assert.ok(unitDispatcherLine(never, AS_OF).startsWith("Dispatcher (FIX-1308): 0/30 ticks last 60 min (last never)"));
});

// ---------------------------------------------------------------------------
// FIX-1318 — dispatched one-shots, band-judged by registry job name
// ---------------------------------------------------------------------------

const DONOR_BAND: Bands = { "donor-rollup-refresh": { lo_s: 0, hi_s: 400, source: "cc-prompt-123 D3" } };

/** A reaped dispatch_log row, shaped like cc-234's first dispatched firing on prod. */
const reaped = (over: Partial<DispatchLogReapedRow> = {}): DispatchLogReapedRow => ({
  job: "donor-rollup-refresh",
  armed_jobname: "disp-donor-rollup-refresh-1792119519",
  armed_for: "2026-10-16T03:23:00Z",
  reaped_at: "2026-10-16T03:25:00Z",
  unit_ms: 69,
  reason: "succeeded: CALL",
  ...over,
});

test("FIX-1318: a succeeded dispatched firing inside its band → in-band, no detail", () => {
  const [f] = dispatchedFirings([reaped()], DONOR_BAND);
  assert.equal(f!.status, "succeeded");
  assert.equal(f!.verdict, "in-band");
  assert.equal(f!.detail, null);
  assert.deepEqual(f!.band, DONOR_BAND["donor-rollup-refresh"]);
});

test("FIX-1318: a dispatched firing past its ceiling → above, through the same compareToBand as §2", () => {
  const [f] = dispatchedFirings([reaped({ unit_ms: 450_000 })], DONOR_BAND);
  assert.equal(f!.verdict, "above");
  assert.equal(f!.detail, "450.0 s (7m 30s) > 400 s");
  assert.deepEqual(compareToBand(450, DONOR_BAND["donor-rollup-refresh"]!), { verdict: f!.verdict, detail: f!.detail });
});

test("FIX-1318: a registry job with no bands.json key → no-band (not a pass)", () => {
  const [f] = dispatchedFirings([reaped({ job: "fr-vacuum-analyze", armed_jobname: "disp-fr-vacuum-analyze-1" })], DONOR_BAND);
  assert.equal(f!.verdict, "no-band");
  assert.equal(f!.band, null);
});

test("FIX-1318: a failed firing is failed whatever its duration", () => {
  const [f] = dispatchedFirings(
    [reaped({ job: "cc234-fail", unit_ms: 9, reason: "failed: ERROR:  cc234 deliberate failure\nCONTEXT:  PL/pgSQL" })],
    DONOR_BAND,
  );
  assert.equal(f!.status, "failed");
  assert.equal(f!.verdict, "failed");
  assert.equal(f!.detail, "failed: ERROR: cc234 deliberate failure CONTEXT: PL/pgSQL");
});

test("FIX-1318: a job row gone before any run → status other, verdict missing, the reap's reason as detail", () => {
  const [f] = dispatchedFirings(
    [reaped({ unit_ms: null, reason: "job row gone — unscheduled by hand before any run row" })],
    DONOR_BAND,
  );
  assert.equal(f!.status, "other");
  assert.equal(f!.verdict, "missing");
  assert.equal(f!.detail, "job row gone — unscheduled by hand before any run row");
});

test("FIX-1318: renderJson emits `dispatched` only when present; an older file without it still round-trips", () => {
  const old = fixture();
  assert.equal("dispatched" in JSON.parse(renderJson(old)), false);
  assert.deepEqual(JSON.parse(renderJson(old)), JSON.parse(JSON.stringify(old)));
  assert.ok(renderMarkdown(old).includes("Dispatched (24 h, FIX-1318): not read."));
  const d = { ...fixture(), dispatched: { firings: dispatchedFirings([reaped()], DONOR_BAND), missed_24h: 0 } };
  const back = JSON.parse(renderJson(d)) as typeof d;
  assert.deepEqual(back.dispatched, d.dispatched);
  // Never inside cron_jobs[] — the registry checker and the board iterate that.
  assert.deepEqual(back.cron_jobs, JSON.parse(JSON.stringify(old.cron_jobs)));
  assert.ok(renderMarkdown(d).includes("- `donor-rollup-refresh` 03:23Z 0.069 s in-band (0–400 s)"));
});

test("FIX-1318: §9 dispatched lines — none, one, missed, and not capturable", () => {
  assert.deepEqual(dispatchedLines({ firings: [], missed_24h: 0 }), ["Dispatched (24 h, FIX-1318): none."]);
  assert.deepEqual(dispatchedLines({ firings: [], missed_24h: 2 }), ["Dispatched (24 h, FIX-1318): none; **missed 2**."]);
  assert.deepEqual(
    dispatchedLines({
      firings: dispatchedFirings(
        [reaped(), reaped({ job: "cc234-fail", armed_for: "2026-10-16T03:05:00Z", unit_ms: 9, reason: "failed: ERROR:  boom" })],
        DONOR_BAND,
      ),
      missed_24h: 2,
    }),
    [
      "Dispatched (24 h, FIX-1318): 2 reaped, band-judged by registry job name; **missed 2**.",
      "",
      "- `donor-rollup-refresh` 03:23Z 0.069 s in-band (0–400 s)",
      "- `cc234-fail` 03:05Z 0.009 s **failed** (no band) — failed: ERROR: boom",
    ],
  );
  assert.deepEqual(dispatchedLines({ not_capturable: "dispatcher not landed" }), [
    "Dispatched (24 h, FIX-1318): not capturable — dispatcher not landed.",
  ]);
  assert.deepEqual(dispatchedLines(undefined), ["Dispatched (24 h, FIX-1318): not read."]);
});

// ── FIX-1343 (cc-249): the stall-minute line ────────────────────────────────

test("FIX-1343 stallMinutesLine: minutes over runs, the per-monitor split, startup timeouts", () => {
  assert.equal(
    stallMinutesLine({ stall_minutes: 14, runs_over_10s: 19, probe: 14, watchdogs: 4, tick: 1, startup_timeouts: 155 }),
    "Stall minutes (24 h, FIX-1343): 14 min over 19 run(s) > 10 s (probe 14 · watchdogs 4 · tick 1) · startup timeouts 155",
  );
  // startup timeouts alone still print the line: they are the same distress, a fork that never ran.
  assert.equal(
    stallMinutesLine({ stall_minutes: 0, runs_over_10s: 0, probe: 0, watchdogs: 0, tick: 0, startup_timeouts: 3 }),
    "Stall minutes (24 h, FIX-1343): 0 min over 0 run(s) > 10 s (probe 0 · watchdogs 0 · tick 0) · startup timeouts 3",
  );
});

test("FIX-1343 stallMinutesLine: all zero is `none`; a pre-FIX-1343 file is `not read.`", () => {
  assert.equal(
    stallMinutesLine({ stall_minutes: 0, runs_over_10s: 0, probe: 0, watchdogs: 0, tick: 0, startup_timeouts: 0 }),
    "Stall minutes (24 h, FIX-1343): none",
  );
  assert.equal(stallMinutesLine(undefined), "Stall minutes (24 h, FIX-1343): not read.");
});

// FIX-1309 (cc-379) — the static cron_job_budget rows against job_registry.
// Q_CRON_JOB_BUDGET_STATIC's shape: pg returns int4 as numbers, bool as boolean.
const BUDGET_RAW: Record<string, unknown>[] = [
  { jobname: "ec-crawl", budget_seconds: 1800, registered: true, registry_seconds: 1800 },
  { jobname: "box-health-probe", budget_seconds: 61, registered: true, registry_seconds: 60 },
  { jobname: "platform-counts-daily", budget_seconds: 1800, registered: true, registry_seconds: null },
  { jobname: "a-retired-job", budget_seconds: 300, registered: false, registry_seconds: null },
];

test("FIX-1309 cronJobBudgetStatic: one row of each kind — equal, differing, a registry with no budget, no registry row", () => {
  assert.deepEqual(cronJobBudgetStatic(BUDGET_RAW), {
    static_rows: 4,
    differ: [
      { job: "box-health-probe", budget_seconds: 61, registry_seconds: 60 },
      { job: "platform-counts-daily", budget_seconds: 1800, registry_seconds: null },
    ],
    // counted once: a row with no registry row is never also "differing".
    no_registry: ["a-retired-job"],
  });
  assert.deepEqual(cronJobBudgetStatic([]), { static_rows: 0, differ: [], no_registry: [] });
});

test("FIX-1309 cronJobBudgetLine: the counts, then the names when either is above 0", () => {
  assert.equal(
    cronJobBudgetLine(cronJobBudgetStatic(BUDGET_RAW)),
    "cron_job_budget: 4 static rows; **2** differ from job_registry; **1** name no registry row" +
      " — differ: box-health-probe 61 s vs registry 60 s, platform-counts-daily 1800 s vs registry none" +
      " — no registry row: a-retired-job",
  );
  assert.equal(
    cronJobBudgetLine(cronJobBudgetStatic([BUDGET_RAW[0] as Record<string, unknown>])),
    "cron_job_budget: 1 static rows; 0 differ from job_registry; 0 name no registry row",
  );
});

test("FIX-1309 cronJobBudgetLine: a failed read and a file written before the reader", () => {
  assert.equal(
    cronJobBudgetLine({ not_capturable: "cron_job_budget read failed: boom" }),
    "cron_job_budget: not capturable — cron_job_budget read failed: boom.",
  );
  assert.equal(cronJobBudgetLine(undefined), "cron_job_budget: not read.");
});

// FIX-1325 — the job_registry snapshot check-job-registry.mjs reads.
const REGISTRY_RAW: Record<string, unknown>[] = [
  // pg's own shapes: int2/int4 as numbers, text[] as arrays, bool as boolean.
  {
    job: "fe-crawl", deadline_rule: "stale_after 25 minutes", unit_shape: "resumable", priority: 2,
    cost_class: "io", cap_mb: 64, exclusion_group: "fe-totals", budget_seconds: 1800,
    gates: ["prod_session"], phase_lock: false, by_window_minutes: null,
    yield_to: ["rule-taggers-daily", "refresh-derived-mvs-daily"], anchor_cadence: null,
    note: "never carried", unit_call: "never carried",
  },
  {
    job: "ecs-vacuum-analyze", deadline_rule: "at 20 11,17 * * *", unit_shape: "bare", priority: 4,
    cost_class: "io", cap_mb: 64, exclusion_group: "ec", budget_seconds: null,
    gates: "{}", phase_lock: false, by_window_minutes: null, yield_to: "{}", anchor_cadence: null,
  },
  {
    job: "ec-crawl", deadline_rule: "stale_after 10 minutes", unit_shape: "resumable", priority: "2",
    cost_class: "mixed", cap_mb: 64, exclusion_group: "ec", budget_seconds: 1800,
    gates: "{prod_session}", phase_lock: true, by_window_minutes: 120,
    yield_to: "{rule-taggers-daily,refresh-derived-mvs-daily}", anchor_cadence: "daily",
  },
];

test("FIX-1325 jobRegistrySnapshot: the thirteen columns, every row, sorted by job in code-unit order", () => {
  const s = jobRegistrySnapshot(REGISTRY_RAW, "2026-11-02T00:01:00.000Z");
  assert.ok("rows" in s);
  assert.equal(s.snapshot_at, "2026-11-02T00:01:00.000Z");
  // A collation that ignores hyphens would put ecs- before ec-crawl's "ec-c…"; code units do not.
  assert.deepEqual(s.rows.map((r) => r.job), ["ec-crawl", "ecs-vacuum-analyze", "fe-crawl"]);
  assert.deepEqual(Object.keys(s.rows[0]!), [
    "job", "deadline_rule", "unit_shape", "priority", "cost_class", "cap_mb", "exclusion_group",
    "budget_seconds", "gates", "phase_lock", "by_window_minutes", "yield_to", "anchor_cadence",
  ]);
  assert.deepEqual(s.rows[0], {
    job: "ec-crawl", deadline_rule: "stale_after 10 minutes", unit_shape: "resumable", priority: 2,
    cost_class: "mixed", cap_mb: 64, exclusion_group: "ec", budget_seconds: 1800,
    gates: ["prod_session"], phase_lock: true, by_window_minutes: 120,
    yield_to: ["rule-taggers-daily", "refresh-derived-mvs-daily"], anchor_cadence: "daily",
  });
  // `{}` literals are empty arrays, NULL budget stays null — never 0.
  assert.deepEqual(s.rows[1]!.gates, []);
  assert.deepEqual(s.rows[1]!.yield_to, []);
  assert.equal(s.rows[1]!.budget_seconds, null);
  assert.equal("note" in s.rows[2]!, false);
});

test("FIX-1325: renderJson carries job_registry; the .md renders nothing from it; an older file round-trips", () => {
  const old = fixture();
  assert.equal("job_registry" in JSON.parse(renderJson(old)), false);
  const d = { ...fixture(), job_registry: jobRegistrySnapshot(REGISTRY_RAW, "2026-11-02T00:01:00.000Z") };
  const back = JSON.parse(renderJson(d)) as typeof d;
  assert.deepEqual(back.job_registry, d.job_registry);
  assert.equal(renderMarkdown(d), renderMarkdown(old));
  const failed = { ...fixture(), job_registry: { not_capturable: "job_registry read failed: boom" } };
  assert.deepEqual(JSON.parse(renderJson(failed)).job_registry, { not_capturable: "job_registry read failed: boom" });
});

// ---------------------------------------------------------------------------
// FIX-1475 ruling Z2 (cc-365) — §12, the person linker's weekly dry run
// ---------------------------------------------------------------------------

/** Prod as cc-361 left it: 269 people, 561 links, 34 holds, nothing to write. */
function personLinksFixture(over: Partial<PersonLinksRead> = {}): PersonLinksRead {
  return {
    feeds: [
      { file: "legislators-current.json", entries: 538, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT", etag: null },
      { file: "legislators-historical.json", entries: 12195, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT", etag: null },
      { file: "executive.json", entries: 80, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT", etag: null },
    ],
    read: {
      listed_ids: 9210, rows: 3101, redirects: 1450, tables: true, people: 269, links: 561,
      links_by_kind: { primary_bioguide: 269, feed_fec_id: 291, executive_bioguide: 1, reviewed: 0, feed_wikidata_id: 0, primary_reviewed: 0 }, retired_links: 265,
    },
    plan: {
      counts: {
        primary: 0, link: 0, dissolve: 0, hold_no_primary: 33, hold_cross_bioguide: 0, hold_unlisted_id: 0,
        hold_not_candidate: 0, hold_retired_unheld: 1, hold_reviewed_unresolved: 0, hold_reviewed_never: 0, hold_other_person: 0,
      },
      already_linked: 292, single_row: 308, mixed_claims: 0,
      reviewed: { lines: { link: 18, never: 11, hold: 4 }, outcomes: { already_linked: 18 } },
      wikidata: { links: 0, no_primary: 5, not_own: 2 },
    },
    drift: { total: 0, rows: [] },
    holds: {
      total: 34,
      by_class: [{ cls: "hold_no_primary", rows: 33, keys: 17 }, { cls: "hold_retired_unheld", rows: 1, keys: 1 }],
      diff: {
        manifest: "2026-12-03-person-links-manifest-2.tsv",
        manifest_db_host: "aws-0-us-west-2.pooler.supabase.com:5432",
        manifest_built_at: "2026-12-04T01:21:20.502Z",
        new_total: 0, gone_total: 0, new: [], gone: [],
      },
    },
    primaries: { people: 269, failures_total: 0, failures: [] },
    timing: { feeds_ms: 1840, plan_ms: 2950, statements: 6 },
    queries: [{ key: "person_links_rows", sql: "SELECT id::text FROM public.officials", elapsed_ms: 2800, error: null }],
    ...over,
  };
}

const beforeInstrumentCost = (md: string): string => md.slice(0, md.indexOf("---\n\n## Instrument cost"));

test("cc-365 D2: §12 is wanted on the weekly file or with --person-links; a null isWeekly falls back to Sunday", () => {
  assert.equal(personLinksWanted({ flag: false, isWeekly: true, nominalDate: "2026-12-06" }), true);
  assert.equal(personLinksWanted({ flag: false, isWeekly: false, nominalDate: "2026-12-06" }), false, "the file's isWeekly decides when it has one");
  assert.equal(personLinksWanted({ flag: true, isWeekly: false, nominalDate: "2026-12-08" }), true, "the flag, on any day");
  assert.equal(personLinksWanted({ flag: false, isWeekly: null, nominalDate: "2026-12-06" }), true, "Sunday, weekly-gate.ts's rule");
  assert.equal(personLinksWanted({ flag: false, isWeekly: null, nominalDate: "2026-12-07" }), false);
});

test("cc-365: a weekly file renders §12 after §11 and before Instrument cost; §1–§11 are byte-identical; the JSON carries it", () => {
  const base = renderMarkdown(fixture());
  const d = { ...fixture(), person_links: personLinksFixture() };
  const md = renderMarkdown(d);
  assert.ok(md.includes(PERSON_LINKS_HEADING));
  assert.ok(md.indexOf("## 11. Not capturable here") < md.indexOf(PERSON_LINKS_HEADING));
  assert.ok(md.indexOf(PERSON_LINKS_HEADING) < md.indexOf("## Instrument cost"));
  assert.equal(md.slice(0, md.indexOf(PERSON_LINKS_HEADING)), beforeInstrumentCost(base), "sections 1–11 unchanged");
  for (const s of [
    "| legislators-historical.json | 12195 | Wed, 02 Dec 2026 19:24:00 GMT |",
    "| people | 269 |",
    "| links | 561 (`primary_bioguide` 269 · `feed_fec_id` 291 · `executive_bioguide` 1 · `reviewed` 0 · `feed_wikidata_id` 0 · `primary_reviewed` 0) |",
    "**Reviewed list (K3):** link 18 · never 11 · hold 4 lines; the link lines plan already_linked 18. **Wikidata (K4):** 0 links; own-key listings with no bioguide row 5; `wikidata_not_own` 2 (a `Q` that is not its row's own key decides nothing).",
    "| retired links (`feed_fec_id`, the ref ending ` retired`) | 265 |",
    "Already linked **292**",
    "(`# single_row`) 308; `# mixed_claims` 0.",
    "**Drift: 0** — the linker would write nothing.",
    "**Holds: 34** (hold_no_primary 33 over 17 keys · hold_retired_unheld 1 over 1 key).",
    "Against `docs/audits/2026-12-03-person-links-manifest-2.tsv` (built 2026-12-04T01:21:20.502Z): **0 new, 0 gone**.",
    "**Primaries:** every person's primary is the one row carrying its bioguide (269 of 269).",
    "-- person_links_rows — 2800 ms",
    "**Person links (§12):** 3 feed GETs 1840 ms; the planner 2950 ms over 6 statements",
  ]) {
    assert.ok(md.includes(s), "missing: " + s);
  }
  assert.ok(!md.includes("not on this file's database"), "the manifest's host is this file's");
  assert.ok(md.includes("**Total DB time: "), "the DB total is the weekday file's: §12 is a line of its own");
  assert.equal(md.split("**Total DB time: ")[1]!.split("**")[0], base.split("**Total DB time: ")[1]!.split("**")[0]);
  assert.deepEqual(JSON.parse(renderJson(d)).person_links, d.person_links);
});

test("cc-365: a weekday file has no §12, no cost line and no JSON key", () => {
  const d = fixture();
  assert.equal(d.nightly.is_weekly, false);
  const md = renderMarkdown(d);
  assert.ok(!md.includes("## 12."));
  assert.ok(!md.includes("Person links"));
  assert.equal("person_links" in JSON.parse(renderJson({ ...d, person_links: undefined })), false);
});

test("cc-365 D3: a failed read is §12's one line, and every other section is unchanged", () => {
  const base = renderMarkdown(fixture());
  const failed = { error: "https://…/legislators-historical.json parsed to 12 members, expected at least 10000", elapsed_ms: 412 };
  const md = renderMarkdown({ ...fixture(), person_links: failed });
  const section = personLinksLines(failed, "x");
  assert.deepEqual(section.filter((l) => l !== "" && l !== PERSON_LINKS_HEADING).length, 1, "one line");
  assert.ok(md.includes("**Not read** — https://…/legislators-historical.json parsed to 12 members, expected at least 10000 (after 412 ms)."));
  const cost = personLinksCostLine(failed)!;
  assert.equal(cost, "**Person links (§12):** failed after 412 ms — not in the total above.");
  assert.equal(md.replace(section.join("\n") + "\n", "").replace(cost + "\n\n", ""), base, "remove §12 and its cost line: the weekday file");
});

test("cc-365: a drift row, a new and a gone hold, another database's manifest, a refused primary", () => {
  const md = renderMarkdown({
    ...fixture(),
    person_links: personLinksFixture({
      drift: {
        total: 23,
        rows: [{ person_key: "T000488", cls: "primary", official_id: "row-1", tier: "elected", role_title: "Representative", evidence_kind: "primary_bioguide", reason: "a new person: the row carrying T000488" }],
      },
      holds: {
        total: 34,
        by_class: [{ cls: "hold_no_primary", rows: 34, keys: 17 }],
        diff: {
          manifest: "2026-12-03-person-links-manifest-2.tsv", manifest_db_host: "127.0.0.1:54322", manifest_built_at: null,
          new_total: 1, gone_total: 1,
          new: [{ person_key: "Q000001", cls: "hold_no_primary", official_id: "row-q", reason: "no row carries Q000001" }],
          gone: [{ person_key: "R000599", cls: "hold_retired_unheld", official_id: "row-r", reason: "H0CA00000 not claimed by the primary" }],
        },
      },
      primaries: { people: 269, failures_total: 1, failures: [{ person_id: "p-1", primary_official_id: "row-2", key: "W000437", reason: "W000437 is on 2 rows" }] },
    }),
  });
  for (const s of [
    "**Drift: 23 rows the linker would write.**",
    "| T000488 | primary | row-1 | elected | Representative | primary_bioguide | a new person: the row carrying T000488 |",
    "…and 22 more.",
    ": **1 new, 1 gone**. That manifest was built on `127.0.0.1:54322`, not on this file's database",
    "| Q000001 | hold_no_primary | row-q | no row carries Q000001 |",
    "| R000599 | hold_retired_unheld | row-r | H0CA00000 not claimed by the primary |",
    "**Primaries: 1 person whose primary `--apply` would refuse today**",
    "| p-1 | row-2 | W000437 | W000437 is on 2 rows |",
  ]) {
    assert.ok(md.includes(s), "missing: " + s);
  }
});

// ---------------------------------------------------------------------------
// cc-471 — §5's landing table
// ---------------------------------------------------------------------------

const STAGE_COUNTS = { sent: 1_632_960, would_send: 90_000, written: 41_000, changed: 41_000, missed: { recipient_moved: 0, unexplained: 0 }, partial: false };
const LANDING: FecLandingRow = {
  started_at: "2027-01-03T21:12:00.000Z",
  status: "complete",
  aggregate_kept: { cycles: { "2026": { ok: true, key: "fec/2026/aggregate/20270103T191823Z/", agg_bytes: 61_728_022, meta_bytes: 77_059_731 } } },
  landing_shadow: { cycles: { "2026": {
    version: 1, base: "20261227T191823Z", base_ok: true, reason: null, resumed: false,
    latest_date: { base: { rule: "text", bound: null }, now: { rule: "text", bound: null } },
    writer_version: { base: 1, now: 1 },
    seconds: { download: 4.1, check: 0.3, merge: 21.4 },
    changed_donors: 95_000,
    changed_by_reason: { new_record: 1, gone_record: 2, changed_record: 3, donor_field: 4 },
    records: { C: { new: 1, gone: 2, changed: 3, unchanged: 4 }, M: { new: 1, gone: 2, changed: 3, unchanged: 4 } },
    gone: { C: { absent: 12, under_floor: 3 }, M: { absent: 1_400, under_floor: 0 } },
    would_send: { donors: 90_000, C: 80_000, M: 70_000 },
    recipients: { candidates: { moved: 1, new: 2, left: 0 }, committees: null },
    stages: {
      "donor-entities": STAGE_COUNTS,
      "indiv-to-candidate": { ...STAGE_COUNTS, missed: { recipient_moved: 40, unexplained: 2 }, partial: true },
      "indiv-to-committee": null,
    },
  } } },
};

test("cc-471: §5 — what the newest landing kept and what its shadow counted, a cycle at a time", () => {
  assert.deepEqual(fecLandingRows(LANDING), [
    ["`fec_bulk` row", "2027-01-03T21:12:00.000Z, complete"],
    ["aggregate_kept 2026", "fec/2026/aggregate/20270103T191823Z/ (agg 58.9 MB, meta 73.5 MB)"],
    ["landing_shadow 2026: base", "20261227T191823Z (download 4.1 s, check 0.3 s, merge 21.4 s)"],
    ["landing_shadow 2026: changed donors", "95,000"],
    ["landing_shadow 2026: donor-entities", "sent 1,632,960, would send 90,000, written 41,000, missed 0"],
    ["landing_shadow 2026: indiv-to-candidate", "sent 1,632,960, would send 90,000, written 41,000, **missed 42** (40 recipient moved, 2 unexplained), **partial**"],
    ["landing_shadow 2026: indiv-to-committee", "not run to its end this night"],
    ["landing_shadow 2026: gone pairs", "candidate 12 absent, 3 under the floor; committee 1,400 absent, 0 under the floor"],
    ["landing_shadow 2026: recipient ids", "candidate 1 moved, 2 new, 0 left; committee not computable"],
  ]);
});

test("cc-473: §5 — a version-2 report prints the rows the database refused and what stopped the stage; version 1 prints as it did", () => {
  const v1 = LANDING.landing_shadow!.cycles["2026"]!;
  const counts = v1.stages["donor-entities"]!;
  const v2: typeof v1 = {
    ...v1, version: 2, stage_error: null,
    stages: { "donor-entities": { ...counts, failed: 0 }, "indiv-to-candidate": { ...counts, partial: true, failed: 4_000 }, "indiv-to-committee": null },
  };
  const rows = (s: typeof v1) => fecLandingRows({ ...LANDING, landing_shadow: { cycles: { "2026": s } } });
  const said = "sent 1,632,960, would send 90,000, written 41,000, missed 0";
  assert.deepEqual(rows(v2).slice(4, 7), [
    ["landing_shadow 2026: donor-entities", said + ", failed 0"],
    ["landing_shadow 2026: indiv-to-candidate", said + ", **partial**, **failed 4,000**"],
    ["landing_shadow 2026: indiv-to-committee", "not run to its end this night"],
  ]);
  assert.equal(rows(v2).length, rows(v1).length, "a null stage_error is no row");
  assert.ok(!rows(v1).flat().some((cell) => cell.includes("failed")));

  assert.deepEqual(rows({ ...v2, stage_error: "Connection terminated" })[3], ["landing_shadow 2026: the landing's stage", "**failed** — Connection terminated"]);
  // Both are the landing's own, so a shadow that was given up still says them.
  assert.deepEqual(rows({ ...v2, base_ok: false, reason: "committees: x", stage_error: "Connection terminated" }).slice(2), [
    ["landing_shadow 2026: base", "**given up** on 20261227T191823Z — committees: x"],
    ["landing_shadow 2026: the landing's stage", "**failed** — Connection terminated"],
    ["landing_shadow 2026: indiv-to-candidate", "**failed 4,000**"],
  ]);
});

test("cc-488: §5 — the mode comes first; a changed-only landing's misses are not measured, and a night with no base still says what it sent", () => {
  const v1 = LANDING.landing_shadow!.cycles["2026"]!;
  const counts = v1.stages["donor-entities"]!;
  const sent = { "donor-entities": 90_100, "indiv-to-candidate": 80_200, "indiv-to-committee": null };
  const rows = (s: Partial<typeof v1>) => fecLandingRows({ ...LANDING, landing_shadow: { cycles: { "2026": { ...v1, version: 3, stage_error: null, sent, ...s } } } });

  const only = { ...counts, sent: 90_100, missed: "not measured" as const, failed: 0 };
  const live = rows({ mode: "changed-only", mode_reason: "measured from 20270117T191823Z", stages: { ...v1.stages, "donor-entities": only } });
  assert.deepEqual(live[2], ["landing_shadow 2026: mode", "changed-only — measured from 20270117T191823Z"]);
  assert.deepEqual(live[5], ["landing_shadow 2026: donor-entities", "sent 90,100, would send 90,000, written 41,000, missed not measured, failed 0"]);
  assert.ok(!live.some(([key]) => key.endsWith("rows sent")), "each stage's line says it");

  assert.deepEqual(rows({ mode: "whole", mode_reason: "the switch is off", base: "none", base_ok: false, reason: "no aggregate is kept" }).slice(2), [
    ["landing_shadow 2026: mode", "whole — the switch is off"],
    ["landing_shadow 2026: base", "none — no aggregate is kept"],
    ["landing_shadow 2026: rows sent", "donor-entities 90,100, indiv-to-candidate 80,200, indiv-to-committee not to its end"],
  ]);
  assert.deepEqual(rows({ mode: null, mode_reason: null })[2], ["landing_shadow 2026: mode", "**not decided** — the stage stopped first"]);
  assert.ok(!fecLandingRows(LANDING).flat().some((cell) => /: mode|rows sent/.test(cell)), "an older report prints as it did");
});

test("cc-471: §5 — an absent key prints none, a base given up says why, and a failed read is never none", () => {
  const none = { ...LANDING, aggregate_kept: null, landing_shadow: null };
  assert.deepEqual(fecLandingRows(none).slice(1), [["aggregate_kept", "none"], ["landing_shadow", "none"]]);

  const shadow = LANDING.landing_shadow!.cycles["2026"]!;
  const base = (over: Partial<typeof shadow>) =>
    fecLandingRows({ ...LANDING, landing_shadow: { cycles: { "2026": { ...shadow, base_ok: false, ...over } } } }).slice(2);
  assert.deepEqual(base({ base: "none", reason: "no aggregate is kept" }), [["landing_shadow 2026: base", "none — no aggregate is kept"]]);
  assert.deepEqual(base({ reason: "not done in 300 s", resumed: true }), [
    ["landing_shadow 2026: base", "**given up** on 20261227T191823Z — not done in 300 s; resumed, this night's rows alone"],
  ]);
  const refused = { ok: false as const, key: "fec/2026/aggregate/x/", reason: "R2 refused it" };
  assert.deepEqual(fecLandingRows({ ...none, aggregate_kept: { cycles: { "2026": refused } } })[1], ["aggregate_kept 2026", "**not kept** — R2 refused it"]);

  assert.deepEqual(fecLandingLines({ not_capturable: "data_sync_log read failed: timeout" }), ["**not capturable** — data_sync_log read failed: timeout"]);
  assert.deepEqual(fecLandingLines({ row: null }), ["_No `fec_bulk` row._"]);
  assert.deepEqual(fecLandingLines(undefined), ["Not read by this file."]);

  const f = fixture();
  const md = renderMarkdown({ ...f, fec: { ...f.fec, landing: { row: LANDING } } });
  const five = md.slice(md.indexOf("## 5. "), md.indexOf("## 6. "));
  assert.ok(five.includes("### The newest landing — what it kept, and its shadow (FIX-1533)"));
  assert.ok(five.includes("| landing_shadow 2026: changed donors | 95,000 |"), five);
});
