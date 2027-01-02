/**
 * Master pipeline orchestrator.
 *
 * Runs all Phase 1 ingestion pipelines in sequence within the 270 MB
 * storage budget. After each pipeline logs inserted rows, estimated MB,
 * and any errors. Produces a final storage report.
 *
 * Run standalone:
 *   pnpm --filter @civitics/data data:sync
 */

import { createAdminClient } from "@civitics/db";
import { getDbSizeMb, getLastSync, captureRssMb, githubRunIdentity } from "./sync-log";
import { runRegulationsPipeline } from "./regulations";
import { runFecBulkPipeline } from "./fec-bulk";
import {
  loadRunState as loadFecRunState,
  describeRunState as describeFecRunState,
  type FecBulkRunState,
} from "./fec-bulk/run-state";
import {
  readNightlyFecCycles,
  resolveProbeCycles,
  probeIndivDrops,
  pickRecordedProbe,
  recordDropProbe,
  type NightlyFecCycles,
} from "./fec-bulk/drop-check";
// FIX-1100 — the compensating vacuum a SIGTERM'd fec_bulk never got to run.
import { vacuumAfterKilledFecWriter } from "../lib/heavy-rebuild";
// FIX-904: runIrs990Pipeline is no longer imported here — IRS-990 runs from its
// own weekly workflow (.github/workflows/irs990.yml). See the note at its old
// call site in the Sunday block.
import { runLittleSisPipeline } from "./littlesis";
import { runEdgarPipeline, runEdgarDailyPipeline } from "./edgar";
import { runUsaSpendingBulkPipeline, runUsaSpendingBulkCi } from "./usaspending-bulk";
import {
  parseUsaSpendingFlags,
  UsaSpendingFlagError,
  type UsaSpendingFlags,
} from "./usaspending-bulk/flags";
import { openWorkDir } from "./usaspending-bulk/work-dir";
import { runCourtListenerPipeline } from "./courtlistener";
import { runOpenStatesPipeline } from "./openstates";
import { runStateLegislatorsPipeline } from "./openstates-bulk/membership";
import { runBulkPeoplePipeline, type StateLists } from "./openstates-bulk/people";
import { runOfficialsPipeline, runVotesPipeline, runCommitteesPipeline } from "./congress";
import { runLegislatorIdBindStep, runLegislatorIdReport } from "./congress/legislator-ids-report";
import { runExecutiveSeed } from "./executive/seed";
import { runRuleBasedTagger } from "./tags/rules";
import { runAiTagger } from "./tags/ai-tagger";
import { runAiSummariesPipeline } from "./ai-summaries";
import { scoreComments } from "../scripts/score-comments";
import { runAgenciesHierarchyPipeline } from "./agencies-hierarchy";
import { runAgencyLeadershipPipeline } from "./agency-leadership";
import { runGovernorsPipeline, WikidataSilent } from "./governors";
import { runFederalJudgesPipeline } from "./federal-judges";
import { JudgesFileUnread } from "./federal-judges/source";
import { runLegistarBillsPipeline } from "./legistar/bills";
import { runCouncilMembershipPipeline } from "./legistar/council-membership";
import { runAgencyEnrichmentPipeline } from "./agency-enrichment";
import { runOpmFtePipeline } from "./opm-fte";
import { runPlumBookPipeline } from "./plum-book";
import { runElectionsPipeline } from "./elections";
import { runAiClassifier } from "./tags/ai-classifier";
import { seedJurisdictions, seedGoverningBodies } from "../jurisdictions/us-states";
import { computeRunWeekly, nominalSlotInstant, readSlotOffsetHours, SLOT_OFFSET_ENV } from "./weekly-gate";
import { nightlyRunStamp } from "./nightly-preflight";
import { FLAGS } from "../feature-flags";
import {
  shouldLoadResumeState,
  shouldProbeDrop,
  shouldRunFecBulk,
  fecBulkHeldThisPhase,
  FEC_HOLD_REASON,
  type FecBulkTriggerInputs,
} from "./fec-hold";
// FIX-950 — the supervised-prod-session hold. Same shape as fec-hold above and
// here for the same reason: the truth table has to be assertable without this
// module's import graph.
import {
  classifyFecClaimError,
  fecBulkTrigger,
  fecChainHeld,
  nightlyFecClaimReason,
  nightlyPhaseStatus,
  probeRecords,
  prodSessionHoldBanner,
  prodSessionHoldReason,
  writersRun,
  type NightlyHoldInputs,
} from "./nightly-hold";
import { readProdSessionState, withClient, withProdSession } from "../lib/prod-session";
import { buildDbUrl } from "../lib/heavy-rebuild";

// errMsg moved to ./utils (FIX-756) so fec-bulk's catch sites can share it
// without importing this module (which imports fec-bulk — cycle).
import { errMsg } from "./utils";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STORAGE_BUDGET_MB = 270;

// ---------------------------------------------------------------------------
// Status reporter
// ---------------------------------------------------------------------------

async function printStatus(): Promise<void> {
  const db = createAdminClient();

  const [officials, proposals, votes, financials, spending] = await Promise.all([
    db.from("officials").select("*", { count: "exact", head: true }),
    db.from("proposals").select("*", { count: "exact", head: true }),
    db.from("votes").select("*", { count: "exact", head: true }),
    db.from("financial_relationships")
      .select("*", { count: "exact", head: true })
      .not("relationship_type", "in", "(contract,grant)"),
    db.from("financial_relationships")
      .select("*", { count: "exact", head: true })
      .in("relationship_type", ["contract", "grant"]),
  ]);

  const pipelines = ["regulations", "fec_bulk", "irs990", "usaspending", "courtlistener", "openstates", "congress_officials", "congress_votes"] as const;
  const syncTimes = await Promise.all(pipelines.map((p) => getLastSync(p)));

  console.info("\n=== Civitics Data Status ===");
  console.info(`  Officials:              ${(officials.count ?? 0).toLocaleString()}`);
  console.info(`  Proposals:              ${(proposals.count ?? 0).toLocaleString()}`);
  console.info(`  Votes:                  ${(votes.count ?? 0).toLocaleString()}`);
  console.info(`  Financial relationships: ${(financials.count ?? 0).toLocaleString()} (donations, gifts, etc.)`);
  console.info(`  Spending records:       ${(spending.count ?? 0).toLocaleString()} (contracts + grants)`);

  console.info("\n  Last sync times:");
  for (let i = 0; i < pipelines.length; i++) {
    const last = syncTimes[i];
    const ts = last ? new Date(last).toLocaleString() : "never";
    console.info(`    ${pipelines[i].padEnd(16)} ${ts}`);
  }

  const dbMb = await getDbSizeMb();
  console.info(`\n  DB size: ${dbMb} MB / ${STORAGE_BUDGET_MB} MB budget (${Math.round((dbMb / STORAGE_BUDGET_MB) * 100)}% used)`);
}

// ---------------------------------------------------------------------------
// Main orchestrator
// ---------------------------------------------------------------------------

export async function runAllPipelines(): Promise<void> {
  console.info("\n╔══════════════════════════════════════════╗");
  console.info("║   Civitics Phase 1 Pipeline Orchestrator  ║");
  console.info("╚══════════════════════════════════════════╝");

  const startTime = Date.now();
  const db = createAdminClient();

  // Seed jurisdictions and governing bodies first (idempotent)
  console.info("\n[0/5] Seeding jurisdictions and governing bodies...");
  const { federalId, stateIds } = await seedJurisdictions(db);
  const { senateId: senateGovBodyId, houseId: houseGovBodyId } = await seedGoverningBodies(db, federalId);

  const initialMb = await getDbSizeMb();
  console.info(`      Starting DB size: ${initialMb} MB`);

  const results: Array<{
    name: string;
    inserted: number;
    updated: number;
    failed: number;
    estimatedMb: number;
    error?: string;
  }> = [];

  // -------------------------------------------------------------------------
  // 1. Regulations.gov
  // -------------------------------------------------------------------------
  {
    const apiKey = process.env["REGULATIONS_API_KEY"];
    if (!apiKey) {
      console.warn("\n[1/5] Regulations.gov — SKIPPED (REGULATIONS_API_KEY not set)");
      results.push({ name: "regulations", inserted: 0, updated: 0, failed: 0, estimatedMb: 0, error: "API key missing" });
    } else {
      try {
        const r = await runRegulationsPipeline(apiKey, federalId);
        results.push({ name: "regulations", ...r });
      } catch (err) {
        const msg = errMsg(err);
        console.error("\n  Regulations pipeline threw:", msg);
        results.push({ name: "regulations", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. FEC bulk (weball24 + cm24 + pas224 streaming — no API key needed)
  // -------------------------------------------------------------------------
  {
    try {
      const r = await runFecBulkPipeline();
      results.push({ name: "fec_bulk", ...r });
    } catch (err) {
      const msg = errMsg(err);
      console.error("\n  FEC bulk pipeline threw:", msg);
      results.push({ name: "fec_bulk", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
    }
  }

  // -------------------------------------------------------------------------
  // 2b. Congress.gov (officials + votes)
  // -------------------------------------------------------------------------
  {
    const apiKey = process.env["CONGRESS_API_KEY"];
    if (!apiKey) {
      console.warn("\n[2b] Congress.gov — SKIPPED (CONGRESS_API_KEY not set)");
      results.push({ name: "congress_officials", inserted: 0, updated: 0, failed: 0, estimatedMb: 0, error: "API key missing" });
      results.push({ name: "congress_votes", inserted: 0, updated: 0, failed: 0, estimatedMb: 0, error: "API key missing" });
    } else {
      try {
        const r = await runOfficialsPipeline({ apiKey, stateIds, senateId: senateGovBodyId, houseId: houseGovBodyId, federalId });
        results.push({ name: "congress_officials", inserted: r.inserted, updated: r.updated, failed: r.skipped, estimatedMb: 0 });
      } catch (err) {
        const msg = errMsg(err);
        console.error("\n  Congress officials pipeline threw:", msg);
        results.push({ name: "congress_officials", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
      }

      try {
        const r = await runVotesPipeline({ apiKey, federalId, senateGovBodyId, houseGovBodyId });
        results.push({ name: "congress_votes", inserted: r.votesInserted, updated: r.proposalsUpserted, failed: 0, estimatedMb: 0 });
      } catch (err) {
        const msg = errMsg(err);
        console.error("\n  Congress votes pipeline threw:", msg);
        results.push({ name: "congress_votes", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. USASpending bulk (contracts then assistance — sequential: each is 300MB–1GB)
  // -------------------------------------------------------------------------
  {
    try {
      const contracts  = await runUsaSpendingBulkPipeline({ category: "contracts" });
      const assistance = await runUsaSpendingBulkPipeline({ category: "assistance" });
      results.push({ name: "usaspending", inserted: contracts.inserted + assistance.inserted, updated: 0, failed: contracts.failed + assistance.failed, estimatedMb: 0 });
    } catch (err) {
      const msg = errMsg(err);
      console.error("\n  USASpending pipeline threw:", msg);
      results.push({ name: "usaspending", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
    }
  }

  // -------------------------------------------------------------------------
  // 4. CourtListener
  // -------------------------------------------------------------------------
  {
    const apiKey = process.env["COURTLISTENER_API_KEY"];
    if (!apiKey) {
      console.warn("\n[4/5] CourtListener — SKIPPED (COURTLISTENER_API_KEY not set)");
      results.push({ name: "courtlistener", inserted: 0, updated: 0, failed: 0, estimatedMb: 0, error: "API key missing" });
    } else {
      try {
        const r = await runCourtListenerPipeline(apiKey, federalId);
        results.push({ name: "courtlistener", ...r });
      } catch (err) {
        const msg = errMsg(err);
        console.error("\n  CourtListener pipeline threw:", msg);
        results.push({ name: "courtlistener", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. OpenStates — bulk people (no quota), then API for bills + term dates
  // -------------------------------------------------------------------------
  {
    try {
      const { lists: _, ...r } = await runBulkPeoplePipeline(stateIds);
      results.push({ name: "openstates_bulk", ...r });
    } catch (err) {
      const msg = errMsg(err);
      console.error("\n  OpenStates bulk people pipeline threw:", msg);
      results.push({ name: "openstates_bulk", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
    }

    const apiKey = process.env["OPENSTATES_API_KEY"];
    if (!apiKey) {
      console.warn("\n  OpenStates API — SKIPPED (OPENSTATES_API_KEY not set)");
      results.push({ name: "openstates_api", inserted: 0, updated: 0, failed: 0, estimatedMb: 0, error: "API key missing" });
    } else {
      try {
        const r = await runOpenStatesPipeline(apiKey, stateIds);
        results.push({ name: "openstates_api", ...r });
      } catch (err) {
        const msg = errMsg(err);
        console.error("\n  OpenStates API pipeline threw:", msg);
        results.push({ name: "openstates_api", inserted: 0, updated: 0, failed: 1, estimatedMb: 0, error: msg });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Final report
  // -------------------------------------------------------------------------
  const finalMb = await getDbSizeMb();
  const elapsedMin = ((Date.now() - startTime) / 1000 / 60).toFixed(1);

  console.info("\n╔══════════════════════════════════════════╗");
  console.info("║              Pipeline Report              ║");
  console.info("╚══════════════════════════════════════════╝");
  console.info(`${"Pipeline".padEnd(16)} ${"Inserted".padStart(9)} ${"Updated".padStart(9)} ${"Failed".padStart(7)} ${"~MB".padStart(7)}`);
  console.info("─".repeat(52));

  let totalInserted = 0, totalUpdated = 0, totalFailed = 0, totalEstMb = 0;
  for (const r of results) {
    const flag = r.error ? " ⚠" : "";
    console.info(
      `${r.name.padEnd(16)} ${String(r.inserted).padStart(9)} ${String(r.updated).padStart(9)} ${String(r.failed).padStart(7)} ${r.estimatedMb.toFixed(1).padStart(7)}${flag}`
    );
    totalInserted += r.inserted;
    totalUpdated  += r.updated;
    totalFailed   += r.failed;
    totalEstMb    += r.estimatedMb;
  }

  console.info("─".repeat(52));
  console.info(
    `${"TOTAL".padEnd(16)} ${String(totalInserted).padStart(9)} ${String(totalUpdated).padStart(9)} ${String(totalFailed).padStart(7)} ${totalEstMb.toFixed(1).padStart(7)}`
  );

  const remaining = STORAGE_BUDGET_MB - finalMb;
  const pct = Math.round((finalMb / STORAGE_BUDGET_MB) * 100);

  console.info(`\n  DB size:  ${finalMb} MB → was ${initialMb} MB (+${(finalMb - initialMb).toFixed(1)} MB)`);
  console.info(`  Budget:   ${finalMb} / ${STORAGE_BUDGET_MB} MB (${pct}% used, ${remaining.toFixed(1)} MB remaining)`);
  console.info(`  Elapsed:  ${elapsedMin} minutes`);

  const failedPipelines = results.filter((r) => r.error);
  if (failedPipelines.length > 0) {
    console.info(`\n  ⚠ Failed/skipped: ${failedPipelines.map((r) => r.name).join(", ")}`);
  } else {
    console.info("\n  ✓ All pipelines completed successfully");
  }
}

// ---------------------------------------------------------------------------
// Nightly sync results type
// ---------------------------------------------------------------------------

export interface NightlyPipelineResult {
  status: "complete" | "failed" | "skipped" | "not_scheduled";
  rows_added?: number;
  duration_ms?: number;
  error?: string;
}

export interface NightlyAiResult {
  status: "complete" | "failed" | "skipped";
  entities?: number;
  cost_usd?: number;
  skip_reason?: string;
}

export interface NightlySyncResults {
  started_at: Date;
  completed_at?: Date;
  duration_ms?: number;
  is_weekly: boolean;
  pipelines: {
    regulations?: NightlyPipelineResult;
    congress_officials?: NightlyPipelineResult;
    congress_votes?: NightlyPipelineResult;
    fec_bulk?: NightlyPipelineResult;
    /** FIX-904: never populated by the nightly any more — IRS-990 runs from
     *  .github/workflows/irs990.yml and self-logs to data_sync_log. Kept so a
     *  historical nightly summary still type-checks. */
    irs990?: NightlyPipelineResult;
    littlesis?: NightlyPipelineResult;
    usaspending?: NightlyPipelineResult;
    courtlistener?: NightlyPipelineResult;
    openstates?: NightlyPipelineResult;
    openstates_bulk_people?: NightlyPipelineResult;
    state_legislators?: NightlyPipelineResult;
    governors?: NightlyPipelineResult;
    federal_judges?: NightlyPipelineResult;
    council_membership?: NightlyPipelineResult;
    legistar_bills?: NightlyPipelineResult;
    edgar?: NightlyPipelineResult;
    edgar_daily?: NightlyPipelineResult;
    agencies_hierarchy?: NightlyPipelineResult;
    opm_fte?: NightlyPipelineResult;
    plum_book?: NightlyPipelineResult;
    elections?: NightlyPipelineResult;
    congress_committees?: NightlyPipelineResult;
    congress_legislator_ids_report?: NightlyPipelineResult; // FIX-1189 O2 (read-only)
    congress_legislator_ids_bind?: NightlyPipelineResult; // FIX-1189 O1 (the writer, fec phase)
    agency_leadership?: NightlyPipelineResult;
    agency_enrichment?: NightlyPipelineResult;
    entity_connections_rebuild?: NightlyPipelineResult;
  };
  ai: {
    tag_rules?: NightlyAiResult;
    tag_ai?: NightlyAiResult;
    tag_industry?: NightlyAiResult;
    ai_summaries?: NightlyAiResult;
  };
  total_ai_cost_usd: number;
  errors: string[];
  /**
   * FIX-950 — set only when a supervised prod session held this run. Carries
   * the label's reason in the same spelling the guarded pg_cron procedures
   * write into their own `skip_reason`. Absent on every ordinary run, so no
   * consumer of this payload changes shape unless a human was on the box.
   */
  prod_session_hold?: string;
}

// ---------------------------------------------------------------------------
// Nightly sync — used by Vercel cron and standalone scheduler
// ---------------------------------------------------------------------------

// FIX-292: nightly is split across GHA jobs. Phase 1 ('fec') runs
// regulations → IRS 990 inside its own budget; Phase 2 ('enrichment') runs the
// enrichment ingest + derived-refresh tail under its own budget after Phase 1.
// 'all' preserves the pre-split behavior for manual / ad-hoc invocations and
// for the Vercel cron canary path.
//
// FIX-740: the enrichment phase itself is now split into sub-budgets after it
// hit its 120-min cutoff on cumulative ingest overrun (2026-07-05). LittleSis
// (~35 min) is the 'enrichment-heavy' sub-job; the weekly ingests (EDGAR +
// CourtListener + OpenStates + agencies/OPM/PLUM/elections/committees/agency-*
// + tag-industry) are 'enrichment-light'. USASpending's 2 GB first-run was
// PULLED OUT of the phase entirely into its own workflow_dispatch (see
// runUsaSpendingBulk + usaspending-bulk.yml; checkpoint/resume is the deferred
// FIX-739).
//
// FIX-746: the daily derivation tail (comment bridge scorer, rule + AI taggers,
// AI summaries, the two deferred MV refreshes) is now its own 'enrichment-tail'
// sub-job. FIX-743's forced-weekly run proved 'enrichment-light' was squeezed
// past its budget on Sunday by the weekly ingest block + this tail stacked
// together (SIGTERM'd mid-tag_rules → ai_summaries + the two MV refreshes never
// ran). The tail reads DB state written by the (prior job's) light phase, so it
// runs cleanly on its own budget. Plain 'enrichment' still runs all three
// sub-phases so 'all' and the canary path are unchanged.
export type NightlyPhase =
  | "fec"
  | "enrichment"
  | "enrichment-heavy"
  | "enrichment-light"
  | "enrichment-tail"
  | "all";

export interface RunNightlyOptions {
  phase?: NightlyPhase;
}

export async function runNightlySync(opts: RunNightlyOptions = {}): Promise<NightlySyncResults> {
  const phase: NightlyPhase = opts.phase ?? "all";
  const runFec = phase === "fec" || phase === "all";
  // FIX-740/746: 'enrichment' (unsplit) and 'all' run ALL sub-phases; the split
  // GHA jobs pass 'enrichment-heavy' / 'enrichment-light' / 'enrichment-tail' to
  // run exactly one.
  const runEnrichmentHeavy =
    phase === "enrichment" || phase === "enrichment-heavy" || phase === "all";
  const runEnrichmentLight =
    phase === "enrichment" || phase === "enrichment-light" || phase === "all";
  const runEnrichmentTail =
    phase === "enrichment" || phase === "enrichment-tail" || phase === "all";

  const startedAt = new Date();
  console.info("\n╔══════════════════════════════════════════╗");
  console.info("║          Nightly Sync Starting            ║");
  console.info("╚══════════════════════════════════════════╝");
  console.info(`  Started: ${startedAt.toISOString()}  phase=${phase}`);

  // FIX-743: `runWeekly = isSunday || NIGHTLY_FORCE_WEEKLY==="true"`. Named
  // isWeekly downstream (results.is_weekly, the `if (isWeekly)` heavy block, the
  // merge logic) so a forced run correctly reports/executes the weekly stages.
  //
  // FIX-1163: "isSunday" is the day of the run's SLOT, not of the moment the
  // process started. nightly.yml's cron fires 21:00 UTC on the previous day and
  // GitHub starts it hours late, so a wall-clock read would make Sunday's heavy
  // ingest depend on how late GitHub happens to be. NIGHTLY_SLOT_OFFSET_HOURS is
  // set beside that cron; absent (every non-scheduled caller) it is 0 and this
  // is the pre-FIX-1163 gate exactly.
  const now = new Date();
  const slotOffsetHours = readSlotOffsetHours(process.env[SLOT_OFFSET_ENV]);
  const { runWeekly: isWeekly, mode: weeklyMode } = computeRunWeekly(
    now,
    process.env["NIGHTLY_FORCE_WEEKLY"],
    slotOffsetHours,
  );
  console.info(
    `  [nightly] weekly stages: ${
      weeklyMode === "forced"
        ? "FORCED (NIGHTLY_FORCE_WEEKLY=true)"
        : weeklyMode === "sunday"
          ? "Sunday"
          : "skipped (weekday)"
    }`,
  );
  if (slotOffsetHours > 0) {
    // Log the nominal day explicitly: with the slot on the previous UTC day,
    // "Sunday" next to a Saturday timestamp is otherwise unreadable.
    console.info(
      `  [nightly] nominal slot day: ${nominalSlotInstant(now, slotOffsetHours).toISOString()} ` +
        `(${SLOT_OFFSET_ENV}=${slotOffsetHours}, started ${now.toISOString()})`,
    );
  }

  // FIX-1218: the nominal day (and which trigger fired this run) goes into
  // every nightly_cron row, start AND terminal, because it is the key the
  // fec-phase preflight de-duplicates the dispatched and scheduled runs on.
  // Until this line it existed only in the log line above.
  const runStamp = nightlyRunStamp(now, slotOffsetHours);

  const results: NightlySyncResults = {
    started_at: startedAt,
    is_weekly: isWeekly,
    pipelines: {},
    ai: {},
    total_ai_cost_usd: 0,
    errors: [],
  };

  // Seed jurisdictions (idempotent)
  const db = createAdminClient();

  // FIX-950 — is a human holding the box? Read ONCE, at the top, so every
  // decision in this run is taken against one reading rather than a dozen that
  // could disagree mid-run. FAIL OPEN: `withClient` and `readProdSessionState`
  // both return null on any failure (unreachable DB, a database where the
  // migration has not landed), and null means "not held" — a nightly that
  // refused to run because its interlock reader was unavailable would have
  // turned an instrument outage into a missed night.
  const prodSession = await withClient(buildDbUrl(), readProdSessionState);
  const hold: NightlyHoldInputs = { sessionHeld: prodSession?.defer === true };
  if (hold.sessionHeld) {
    console.warn(`  [nightly] ⏸  ${prodSessionHoldBanner(prodSession?.reason ?? null)}`);
    results.prod_session_hold = prodSessionHoldReason(prodSession?.reason ?? null);
  }

  // FIX-255: reap any data_sync_log rows stranded in status='running' by a
  // prior uncatchable abort (V8 OOM, SIGKILL, hard crash). Belt-and-braces
  // alongside the in-process signal handler in sync-log.ts. Non-fatal.
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: reaped, error } = await (db as any).rpc("reap_stale_sync_log", { stale_minutes: 60 });
    if (error) throw error;
    if (Array.isArray(reaped) && reaped.length > 0) {
      console.info(`[nightly] reap_stale_sync_log — reaped ${reaped.length} orphan row(s):`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const r of reaped as any[]) console.info(`  ${r.pipeline} (${r.id})`);
    }
  } catch (err) {
    console.warn("[nightly] reap_stale_sync_log failed (continuing):", errMsg(err));
  }

  // FIX-462: write a phase-tagged `running` start-row so a workflow-timeout
  // SIGTERM (every Sunday on fec-phase) registers as `killed`, not `missing`.
  // Pre-FIX-462 runNightlySync only ever wrote a terminal row, so a kill left
  // ZERO data_sync_log rows → mark-killed found no orphan → the canary
  // classified the date `missing`. This row is UPDATEd in place at the terminal
  // write below (one row per phase per night, not two). metadata.phase scopes
  // mark-killed so a fec-phase kill is still detected after the now-decoupled
  // enrichment-phase writes its own terminal row for the same date.
  //
  // FIX-971a: this row does NOT go through startSync(), so the run-identity
  // capture added there does not reach it — and `nightly_cron` is precisely
  // the pipeline mark-killed's phase-scoped guard operates on. Stamp it here
  // too, and again on the terminal write below (which REPLACES metadata
  // wholesale and would otherwise drop it).
  let runningRowId = "";
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: runRow, error } = await (db as any)
      .from("data_sync_log")
      .insert({
        pipeline:   "nightly_cron",
        status:     "running",
        started_at: startedAt.toISOString(),
        metadata:   { phase, ...githubRunIdentity(), ...runStamp },
      })
      .select("id")
      .single();
    if (error) throw error;
    runningRowId = (runRow?.id as string) ?? "";
  } catch (err) {
    console.warn("[nightly] could not write running start-row (continuing):", errMsg(err));
  }

  const { federalId, stateIds } = await seedJurisdictions(db);
  const { senateId: senateGovBodyId, houseId: houseGovBodyId } = await seedGoverningBodies(db, federalId);

  // FIX-292: Phase 1 ('fec') — daily ingest + weekly FEC bulk + IRS 990.
  if (runFec) {

  // 1. Daily data pipelines — Regulations.gov
  {
    const t0 = Date.now();
    const apiKey = process.env["REGULATIONS_API_KEY"];
    if (apiKey) {
      try {
        const r = await runRegulationsPipeline(apiKey, federalId);
        results.pipelines.regulations = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] regulations failed:", msg);
        results.pipelines.regulations = { status: "failed", error: msg };
        results.errors.push(`Regulations: ${msg}`);
      }
    } else {
      results.pipelines.regulations = { status: "skipped", error: "REGULATIONS_API_KEY not set" };
    }
  }

  // 1a-exec. Daily — executive-branch seed (FIX-321). Two hardcoded rows
  // (sitting POTUS + VPOTUS) so the FIX-318 audit checks flip from error→info.
  // Idempotent on source_ids->>'official_seed_id'; runs in ~50ms.
  {
    const t0 = Date.now();
    try {
      const r = await runExecutiveSeed({ db });
      console.info(
        `[nightly] executive seed — complete in ${Date.now() - t0}ms (inserted=${r.inserted} updated=${r.updated} duplicates=${r.duplicates} failed=${r.failed})`,
      );
    } catch (err) {
      const msg = errMsg(err);
      console.error("[nightly] executive seed failed (non-fatal):", msg);
      results.errors.push(`Executive seed: ${msg}`);
    }
  }

  // 1b. Daily data pipelines — Congress.gov (officials + votes)
  // Votes pipeline has a per-roll skip-if-exists guard, so re-running daily is cheap.
  {
    const congressKey = process.env["CONGRESS_API_KEY"];
    if (congressKey) {
      const t0 = Date.now();
      try {
        const r = await runOfficialsPipeline({ apiKey: congressKey, stateIds, senateId: senateGovBodyId, houseId: houseGovBodyId, federalId });
        results.pipelines.congress_officials = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] congress officials failed:", msg);
        results.pipelines.congress_officials = { status: "failed", error: msg };
        results.errors.push(`Congress officials: ${msg}`);
      }

      const t1 = Date.now();
      try {
        const r = await runVotesPipeline({ apiKey: congressKey, federalId, senateGovBodyId, houseGovBodyId });
        results.pipelines.congress_votes = { status: "complete", rows_added: r.votesInserted, duration_ms: Date.now() - t1 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] congress votes failed:", msg);
        results.pipelines.congress_votes = { status: "failed", error: msg };
        results.errors.push(`Congress votes: ${msg}`);
      }
    } else {
      results.pipelines.congress_officials = { status: "skipped", error: "CONGRESS_API_KEY not set" };
      results.pipelines.congress_votes = { status: "skipped", error: "CONGRESS_API_KEY not set" };
    }
  }

  // 1c. Daily — OpenStates bulk people (no API quota; refreshes basic legislator
  //     fields). Term dates + bills are still pulled by the weekly API run below.
  let stateLists: StateLists | null = null;
  {
    const t0 = Date.now();
    try {
      const r = await runBulkPeoplePipeline(stateIds);
      stateLists = r.lists;
      results.pipelines.openstates_bulk_people = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
    } catch (err) {
      const msg = errMsg(err);
      console.error("[nightly] openstates bulk people failed:", msg);
      results.pipelines.openstates_bulk_people = { status: "failed", error: msg };
      results.errors.push(`OpenStates bulk people: ${msg}`);
    }
  }

  // 1c-left. Daily — the state legislators their state's list no longer names
  //     (cc-520), from the files 1c has just read. Dry until pipeline_state
  //     state_legislators_apply is on. A state whose file failed is recorded
  //     `failed`, its rows left as they are, and does not turn the fec-phase red.
  if (stateLists !== null) {
    const t0 = Date.now();
    try {
      const r = await runStateLegislatorsPipeline({ lists: stateLists });
      const notRead = (r.metadata?.["not_read"] ?? []) as Array<{ state: string; why: string }>;
      results.pipelines.state_legislators = {
        status: notRead.length > 0 ? "failed" : "complete", rows_added: r.updated, duration_ms: Date.now() - t0,
        ...(notRead.length > 0 ? { error: notRead.map((s) => `${s.state}: ${s.why}`).join("; ") } : {}),
      };
    } catch (err) {
      const msg = errMsg(err);
      console.error("[nightly] state legislators failed:", msg);
      results.pipelines.state_legislators = { status: "failed", error: msg, duration_ms: Date.now() - t0 };
      results.errors.push(`State legislators: ${msg}`);
    }
  }

  // 1c-gov. Daily — the governors, by Wikidata's office holders (FIX-1551): four
  //     questions a night, so a change of governor lands on the day the office's
  //     own statement gives. Dry until pipeline_state governors_apply is on.
  //     Wikidata answering for no state is recorded `failed` and does not turn
  //     the fec-phase red, as 1d's refused index does not.
  {
    const t0 = Date.now();
    try {
      const r = await runGovernorsPipeline();
      results.pipelines.governors = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
    } catch (err) {
      const msg = errMsg(err);
      console.error("[nightly] governors failed:", msg);
      results.pipelines.governors = { status: "failed", error: msg, duration_ms: Date.now() - t0 };
      if (!(err instanceof WikidataSilent)) results.errors.push(`Governors: ${msg}`);
    }
  }

  // 1d. Daily — SEC EDGAR 13D/G poll (FIX-253). Reads the newest file the
  //     daily-index quarter listing names (FIX-1410: at 21:00Z today's file
  //     is not listed yet) for beneficial-ownership filings touching tracked
  //     S&P 500 CIKs. DRY until EDGAR_DAILY_WRITES flips (cc-278 D4): it logs
  //     the parse yield and writes nothing. A refused index is `failed`
  //     (FIX-1394). The full DEF 14A reconciliation runs weekly in the Sunday
  //     block below.
  {
    const t0 = Date.now();
    try {
      const r = await runEdgarDailyPipeline();
      if (r.fatal_error) {
        // FIX-1394: a refused index closes the edgar_daily row `failed` and is
        // recorded `failed` here. Non-fatal to the phase, the opm-fte way: an
        // outside archive's refusal must not turn the fec-phase red while the
        // scanner runs dry (cc-278 D4) and writes nothing.
        console.error("[nightly] edgar daily failed (non-fatal):", r.fatal_error);
        results.pipelines.edgar_daily = { status: "failed", error: r.fatal_error, duration_ms: Date.now() - t0 };
      } else {
        results.pipelines.edgar_daily = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      }
    } catch (err) {
      const msg = errMsg(err);
      console.error("[nightly] edgar daily failed:", msg);
      results.pipelines.edgar_daily = { status: "failed", error: msg };
      results.errors.push(`EDGAR daily: ${msg}`);
    }
  }

  // 1e. FIX-1189 O1 — the congress-legislators FEC id writer
  //     (congress_legislator_ids_bind). Binds a sitting member's current id,
  //     promotes a prior-office live id, appends missing prior ids — the plan
  //     from the same classifier the enrichment-light report stamps.
  //
  //     Placed HERE, last in the daily block: after 1b's promotion (so it sees
  //     the night's promoted rows rather than the stubs they replaced) and
  //     before the fec_bulk chain below, which runs in this same GHA job — so
  //     a Sunday drop's cn{yy} stage reads the bindings and does not mint a
  //     stub for a member whose id was just written.
  //
  //     Unlike the daily ingest above it is a WRITER that stands down under a
  //     supervised prod session (FIX-950), with the fec chain's skip_reason
  //     spelling. Behind CIVITICS_LEGISLATOR_IDS_BIND=1; unset, it logs
  //     `disabled` and writes nothing. Never fails the run: a failure is a
  //     `failed` stamp of its own, recorded here, not an error that turns the
  //     phase `partial`.
  {
    const t0 = Date.now();
    const r = await runLegislatorIdBindStep({
      writersRun: writersRun(true, hold),
      holdReason: prodSessionHoldReason(prodSession?.reason ?? null),
    });
    results.pipelines.congress_legislator_ids_bind =
      r.status === "complete"
        ? {
            status: "complete",
            rows_added: r.acted ? r.acted.bound + r.acted.promoted + r.acted.prior_appended : 0,
            duration_ms: Date.now() - t0,
          }
        : { status: r.status, ...(r.reason ? { error: r.reason } : {}) };
  }

  } // end Phase 1 daily pipelines (FIX-292)

  // FIX-754: resume trigger. A killed Sunday fec_bulk leaves
  // pipeline_state.fec_bulk_run_state behind; the next (weekday) nightly picks
  // it up and finishes the pending cycle only, so Monday/Tuesday auto-complete
  // Sunday's work with monotonic progress. Cheap single-row read; Sundays
  // resume through the normal weekly invocation without this check.
  // FIX-998: TEMPORARY hold, read once and threaded through every fec_bulk
  // trigger predicate below. Ahead of the FIX-754 resume load, the FIX-903 drop
  // probe AND the weekly gate, because the two weekday triggers hand off to each
  // other — see pipelines/fec-hold.ts. Unset env ⇒ held === false ⇒ every branch
  // below is byte-identical to pre-FIX-998 behavior.
  // FIX-950: the second hold source. `held` is now flag OR live supervised
  // session — one OR, because fec-hold.ts already threads a single `held`
  // through all three trigger predicates. The reason string differs so the log
  // and the `skipped` result row say WHICH hold stopped it; they are not
  // interchangeable (one is a deploy-time decision, the other a live human).
  const fecFlagHeld = !FLAGS.FEC_NIGHTLY_BULK_ENABLED;
  const fecTrigger: FecBulkTriggerInputs = {
    runFec,
    isWeekly,
    held: fecChainHeld(fecFlagHeld, hold),
  };
  const fecHoldReason = fecFlagHeld
    ? FEC_HOLD_REASON
    : prodSessionHoldReason(prodSession?.reason ?? null);
  if (fecBulkHeldThisPhase(fecTrigger)) {
    console.warn(`  [nightly] ⏸  ${fecHoldReason}`);
  }

  // FIX-1532: which cycles the nightly loads, read once a run by whichever step
  // asks first — the drop trigger, the run's defaults, the recorded probe. In an
  // odd year the read is four HEADs, the files the next cycle cannot be loaded
  // without (FIX-1536); a resume or an explicit env override never asks, and an
  // even year sends nothing.
  let fecCyclesRead: Promise<NightlyFecCycles> | null = null;
  const fecCyclesThisRun = (): Promise<NightlyFecCycles> =>
    (fecCyclesRead ??= readNightlyFecCycles(new Date()));

  let fecResumeState: FecBulkRunState | null = null;
  if (shouldLoadResumeState(fecTrigger)) {
    fecResumeState = await loadFecRunState(db);
    if (fecResumeState) {
      console.info(`[nightly] RESUMING fec_bulk (FIX-754): ${describeFecRunState(fecResumeState)}`);
    }
  }

  // FIX-903: new-drop trigger. FEC publishes indiv{yy}.zip on SUNDAYS ~15:20
  // UTC — hours after Sunday's heavy run (queued ~05:30 UTC) has finished — so
  // the Sunday run always probes LAST week's file and the FIX-193 watermark
  // skips the cycle. On those weeks no resume state is left behind either, so
  // the FIX-754 branch above never fires and Sunday's fresh file sat uningested
  // for a full week. HEAD every listed cycle's file here and run fec_bulk when
  // FEC is ahead of our watermark on any of them. Fails closed: a failed probe
  // returns false rather than launching a ~2.5h writer run on an unreadable
  // signal. See ./fec-bulk/drop-check.ts.
  let fecDropPending = false;
  if (shouldProbeDrop(fecTrigger, fecResumeState !== null)) {
    const probes = await probeIndivDrops(
      db,
      await resolveProbeCycles(process.env["FEC_INDIV_CYCLES"], fecCyclesThisRun),
    );
    const pendingCycles = probes.filter((p) => p.pending).map((p) => p.cycle);
    fecDropPending = pendingCycles.length > 0;
    if (fecDropPending) {
      console.info(
        `[nightly] NEW FEC DROP — triggering off-Sunday fec_bulk for cycle ${pendingCycles.join(",")} (FIX-903); ` +
          `see the [fec-drop-check] line above for the FEC Last-Modified vs stored watermark`,
      );
    }
  }

  // 2a. FEC bulk — weekly (Sunday block), any nightly with a pending FIX-754
  // resume state, or a weekday on which FEC published a newer indiv file than
  // our watermark (FIX-903). Everything else weekly (IRS-990 onward) stays
  // Sunday-gated below.
  if (fecBulkHeldThisPhase(fecTrigger)) {
    // FIX-998: record a state that is unmistakably NOT a healthy run. `skipped`
    // is the existing NightlyPipelineResult vocabulary for "deliberately not
    // run" (regulations/congress/courtlistener/openstates all use it with the
    // reason in `error`), so every consumer of the payload already understands
    // it and the union does not widen. Never `complete`, never absent.
    results.pipelines.fec_bulk = { status: "skipped", error: fecHoldReason };
  } else if (shouldRunFecBulk(fecTrigger, fecResumeState !== null, fecDropPending)) {
    {
      const t0 = Date.now();
      // Weekly cron only refreshes the current + prior cycle for the PAC
      // stage (the only ones FEC actively updates on a weekly cadence). The
      // pipeline's 4-cycle default (2020,2022,2024,2026) is reserved for
      // manual backfill via `pnpm data:fec-bulk`. An explicit FEC_CYCLES env
      // var still wins, so a cron-time override remains possible without code
      // changes.
      //
      // FIX-193: separate knob for the giant indiv stage. By default, only
      // the cycles `nightlyFecCycles` lists are reprocessed (FIX-1532).
      // Leaving the older ones out is a choice about 80M+ rows of bandwidth
      // and Pro write IO, not a fact about the files: a closed cycle's indiv
      // file does still move. FEC re-published 2022's and 2024's on the same
      // Sunday as 2026's, 2026-12-20, and nothing collects them (cc-456,
      // docs/audits/2026-12-22-fec-landing-read.md G3). The Last-Modified
      // watermark in fec-bulk/index.ts is a second, finer-grained guard inside
      // the pipeline: a cycle a manual override re-adds here still skips while
      // its file has not moved.
      const prevFecCycles      = process.env["FEC_CYCLES"];
      const prevFecIndivCycles = process.env["FEC_INDIV_CYCLES"];
      if (fecResumeState && !isWeekly) {
        // FIX-754 resume mode: touch ONLY the pending cycle. Explicit env
        // overrides still win, matching the weekly narrowing below.
        if (!prevFecCycles)      process.env["FEC_CYCLES"]       = fecResumeState.cycle;
        if (!prevFecIndivCycles) process.env["FEC_INDIV_CYCLES"] = fecResumeState.cycle;
        console.info(`[nightly] fec_bulk resume: cycles narrowed to pending cycle ${fecResumeState.cycle} (FIX-754)`);
      } else if (!prevFecCycles || !prevFecIndivCycles) {
        // FIX-903 / FIX-1532: the SAME lists the drop probe above read, so the
        // probe and the run it triggers can never disagree about which cycles
        // are loaded. A FIX-903-triggered weekday run lands here (fecResumeState
        // is null by construction) and so takes both lists whole, not
        // resume-mode narrowing.
        const lists = await fecCyclesThisRun();
        if (!prevFecCycles)      process.env["FEC_CYCLES"]       = lists.pac.join(",");
        if (!prevFecIndivCycles) process.env["FEC_INDIV_CYCLES"] = lists.indiv.join(",");
      }
      // FIX-1310 (D6) — the writer block runs under the FIX-950 claim, so the
      // box sees a drop night the way it sees a supervised landing: the 17
      // guarded pg_cron jobs skip with this reason for the wall, the freshness
      // holds go up, and `session:held` reads true. The top-of-run read above
      // decided whether to TRY; the claim decides whether we may WRITE.
      //
      // exemptWriters: this phase's own FIX-462 `running` row is in
      // live_writers before we get here, so without it the nightly refuses
      // itself every time (rule 169). One named row, not `force`, which would
      // claim over EVERY live writer. `fec_bulk_pipeline` joins live_writers
      // once runFecBulkPipeline takes it; by then the claim is ours.
      //
      // 150 min: the drop night's fec-phase wall was 92–107 min across the four
      // drop nights 09-20..10-11 (docs/receipts). Twice this is the canary's
      // overrun tier, and 300 is the fec-phase job's timeout-minutes.
      const fecClaimReason = nightlyFecClaimReason({
        trigger: fecBulkTrigger(fecTrigger, fecResumeState !== null),
        runId: process.env["GITHUB_RUN_ID"],
        cycles: process.env["FEC_CYCLES"],
        indivCycles: process.env["FEC_INDIV_CYCLES"],
      });
      try {
        await withProdSession(
          {
            reason: fecClaimReason,
            expectedMinutes: 150,
            force: false,
            exemptWriters: [`nightly_cron:${phase}`],
          },
          async () => {
            // FIX-1100: a resume means the previous fec_bulk was KILLED mid-write —
            // on 2026-08-24 by this job's own `timeout-minutes`, 780,150/998,823
            // records into the committee route. A killed writer never reaches its
            // FIX-943 vacuum tail, so it leaves financial_relationships part-rewritten
            // and un-vacuumed (measured 80.66% all-visible the next day, no
            // last_vacuum). A heap page loses its all-visible mark if ANY tuple on it
            // is dead, so index-only scans over the table degrade to per-row heap
            // fetches until something vacuums — and the resume is about to write on
            // top of that. Pay the tail FIRST, here, because this is the only place
            // that can: the dying job's `if: always()` step runs inside the SIGTERM
            // that killed it (playbook C3, a guard where it cannot fire), while the
            // resume signal is durable in pipeline_state. Never throws.
            if (fecResumeState) {
              console.info(
                `[nightly] fec_bulk resume — paying the vacuum tail the killed writer skipped (FIX-1100/FIX-943)`,
              );
              const vacMs = await vacuumAfterKilledFecWriter();
              console.info(`[nightly] fec_bulk resume vacuum complete in ${(vacMs / 1000).toFixed(1)}s (FIX-1100)`);
            }
            try {
              const r = await runFecBulkPipeline({ nightly: true });
              results.pipelines.fec_bulk = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
            } catch (err) {
              const msg = errMsg(err);
              console.error("[nightly] fec-bulk failed:", msg);
              results.pipelines.fec_bulk = { status: "failed", error: msg };
              results.errors.push(`FEC bulk: ${msg}`);
            }
          },
        );
      } catch (err) {
        const claim = classifyFecClaimError(err);
        if (claim.kind === "rethrow") throw err;
        // E2: refused — a human holds the box, or another writer is live. The
        // FIX-998 `skipped` vocabulary; the FIX-754 resume state is untouched,
        // so the next nightly picks the work up.
        console.warn(`  [nightly] ⏸  fec_bulk ${claim.error} (FIX-1310)`);
        results.pipelines.fec_bulk = { status: "skipped", error: claim.error };
      } finally {
        if (!prevFecCycles)      delete process.env["FEC_CYCLES"];
        if (!prevFecIndivCycles) delete process.env["FEC_INDIV_CYCLES"];
      }
    }
  }

  // FIX-1163 — RECORD the FEC drop probe from a phase that always runs.
  //
  // The FIX-903 trigger probe above is gated on `shouldProbeDrop`, which is
  // `shouldLoadResumeState && !resumeStatePresent` — and `shouldLoadResumeState`
  // is `runFec && !isWeekly && !held`. So on the split-phase path the probe is
  // skipped BY CONSTRUCTION in every phase except fec, and inside fec it is
  // skipped on Sundays and whenever the hold is on. That puts the probe strictly
  // downstream of the failure it exists to detect: a fec-phase that is killed by
  // its timeout, loses its runner, or never starts loses the day's ingest AND
  // every trace that a drop was waiting to be collected.
  //
  // This block records; it never launches. `shouldRunFecBulk`, its three trigger
  // conditions, `fecBulkHeldThisPhase` and the hold are all untouched above —
  // the probe is a fail-closed HEAD, and a second call site of a read cannot
  // start an ingest. What it buys is that "a drop is pending and nobody
  // collected it" becomes a `pipeline_state` row instead of a GHA log crawl.
  //
  // enrichment-light is the host because its GHA job always runs and runs
  // earliest after fec-phase. Note it sits OUTSIDE the `if (isWeekly)` block
  // below on purpose: `runEnrichmentLight`'s in-process stages are all weekly,
  // so a probe placed inside that block would record on Sundays only — the one
  // day the drop is guaranteed to be stale.
  if (probeRecords(runEnrichmentLight, hold)) {
    const probe = pickRecordedProbe(
      await probeIndivDrops(
        db,
        await resolveProbeCycles(process.env["FEC_INDIV_CYCLES"], fecCyclesThisRun),
      ),
    );
    await recordDropProbe(db, probe, "enrichment-light");
    console.info(
      `[nightly] FEC drop probe (phase=enrichment-light): pending=${probe.pending} ` +
        `cycle=${probe.cycle} remote=${probe.remote_last_modified ?? "(none)"} ` +
        `watermark=${probe.watermark_last_modified ?? "(none)"} (FIX-1163)`,
    );
  }

  // FIX-1189 O2 — the congress-legislators FEC-id divergence REPORT. Every
  // night, in enrichment-light for the same reason as the probe above: that job
  // always runs, and this sits OUTSIDE the weekly block so it is a daily series
  // (the receipts render it; O1's go/no-go is a week of it, design D2).
  //
  // Hold-INDEPENDENT on purpose, like the probe: it reads ~540 elected rows and
  // the few hundred rows claiming their ids, and its only write is its own
  // data_sync_log stamp. A report taken during a supervised landing is exactly
  // the reading one would want after it. It never writes `officials`.
  //
  // Non-fatal: a failure stamps `failed` (never an empty `complete`) and is
  // recorded here, but does not turn the phase `partial` — the freshness census
  // counts only `complete` rows, so a failing report goes stale on its own.
  if (runEnrichmentLight) {
    const t0 = Date.now();
    const r = await runLegislatorIdReport();
    results.pipelines.congress_legislator_ids_report =
      r.status === "complete"
        ? { status: "complete", rows_added: 0, duration_ms: Date.now() - t0 }
        : { status: "failed", error: r.error };
  }

  // 2. Weekly pipelines (Sunday only) — IRS 990, USASpending, CourtListener, OpenStates
  if (isWeekly) {
    const clKey  = process.env["COURTLISTENER_API_KEY"];
    const osKey  = process.env["OPENSTATES_API_KEY"];

    // FIX-904: IRS-990 USED TO RUN HERE, and it is now .github/workflows/
    // irs990.yml (Mondays 15:00 UTC) instead. It sat downstream of fec_bulk
    // inside this Sunday-only block, so any week fec_bulk overran the fec-phase
    // budget and got SIGTERM'd, IRS-990 simply never ran — and no weekday path
    // reached it, because the only off-Sunday fec-phase triggers (FIX-754
    // resume, FIX-903 drop-check) invoke fec_bulk alone and stop before this
    // block. Silent, unbounded, and recurring for as long as fec_bulk overruns.
    //
    // The load-bearing ordering is preserved by the CALENDAR, not by the call
    // site: Monday follows Sunday, so `resolveGrantRecipient` still sees
    // fec-bulk's freshly-upserted PAC entities when a 990 grants to a PAC.
    // SINGLE OWNER — the invocation is deliberately NOT kept here as well; a
    // stage with two owners is how the FIX-740 phase split earned its rule.

    // FIX-292 / FIX-740: Phase 2 weekly stages, now split into two sub-budgets.
    // 'enrichment-heavy' = LittleSis (~35 min on its own); 'enrichment-light' =
    // EDGAR through tag-industry. Both depend on Phase 1's FEC + IRS-990 writes
    // having flushed (each GHA sub-job `needs:` the fec-phase; FIX-276 ordering
    // is an explicit job dependency). USASpending's 2 GB first-run was removed
    // from this block entirely — it runs via its own workflow_dispatch now
    // (runUsaSpendingBulk / usaspending-bulk.yml; FIX-740, deferred FIX-739).

    // FIX-251: LittleSis bulk (relationship graph, CC-BY-SA 4.0). Runs after
    // FEC + IRS-990 so the match index sees fresh PAC / nonprofit entities
    // in the same Sunday wave. Pipeline's internal SHA256 fingerprint gate
    // makes this a no-op (skipSync='dumps_unchanged') until LittleSis
    // publishes new dumps — typically every few months — so weekly cadence
    // is safe.
    if (writersRun(runEnrichmentHeavy, hold)) {
      const t0 = Date.now();
      try {
        const r = await runLittleSisPipeline();
        results.pipelines.littlesis = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] littlesis failed:", msg);
        results.pipelines.littlesis = { status: "failed", error: msg };
        results.errors.push(`LittleSis: ${msg}`);
      }
    }

    if (writersRun(runEnrichmentLight, hold)) {

    // FIX-253: SEC EDGAR weekly DEF 14A reconciliation (officer rosters +
    // donor matching). Runs after FEC so the matcher's donor lookup sees
    // freshly-upserted individual donor rows in the same Sunday wave.
    {
      const t0 = Date.now();
      try {
        const r = await runEdgarPipeline();
        results.pipelines.edgar = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] edgar weekly failed:", msg);
        results.pipelines.edgar = { status: "failed", error: msg };
        results.errors.push(`EDGAR: ${msg}`);
      }
    }

    // FIX-740: USASpending removed from the enrichment phase. The 2 GB "full"
    // first-run never checkpointed within the 120-min budget — it restarted as
    // a first-run every night and cumulatively pushed the phase past its wall
    // clock. It now runs via its own workflow_dispatch (usaspending-bulk.yml →
    // runUsaSpendingBulk). Checkpoint/resume is the deferred durable fix
    // (FIX-739).

    if (clKey) {
      const t0 = Date.now();
      try {
        const r = await runCourtListenerPipeline(clKey, federalId);
        results.pipelines.courtlistener = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] courtlistener failed:", msg);
        results.pipelines.courtlistener = { status: "failed", error: msg };
        results.errors.push(`CourtListener: ${msg}`);
      }
    } else {
      results.pipelines.courtlistener = { status: "skipped", error: "COURTLISTENER_API_KEY not set" };
    }

    // cc-507: who serves as a federal judge, by the Federal Judicial Center's
    // list, over the rows CourtListener's pass just brought. Dry until
    // pipeline_state federal_judges_apply is on. A site that does not answer is
    // recorded `failed` and does not turn the phase red; a file cut short does.
    {
      const t0 = Date.now();
      try {
        const r = await runFederalJudgesPipeline();
        results.pipelines.federal_judges = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] federal judges failed:", msg);
        results.pipelines.federal_judges = { status: "failed", error: msg, duration_ms: Date.now() - t0 };
        if (!(err instanceof JudgesFileUnread)) results.errors.push(`Federal judges: ${msg}`);
      }
    }

    // cc-508 H: who sits on Seattle's, San Francisco's and Austin's councils, one
    // request a city. Dry until pipeline_state council_membership_apply is on. A
    // city that did not answer, or whose answer decides nothing, is recorded
    // `failed` and does not turn the phase red.
    {
      const t0 = Date.now();
      try {
        const r = await runCouncilMembershipPipeline();
        const undecided = (r.metadata?.["undecided"] ?? []) as Array<{ why: string }>;
        results.pipelines.council_membership = {
          status: undecided.length > 0 ? "failed" : "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0,
          ...(undecided.length > 0 ? { error: undecided.map((u) => u.why).join("; ") } : {}),
        };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] council membership failed:", msg);
        results.pipelines.council_membership = { status: "failed", error: msg, duration_ms: Date.now() - t0 };
        results.errors.push(`City councils: ${msg}`);
      }
    }

    // cc-518: Seattle's and Austin's bills, meetings and votes since each city's
    // cursor, after the pass that says who the votes can name. Dry until
    // pipeline_state legistar_bills_apply is on; at most 15 minutes and 1,500
    // requests a city. A feed that refuses is recorded `failed` and does not turn
    // the phase red; a row of ours that was not written does.
    {
      const t0 = Date.now();
      try {
        const r = await runLegistarBillsPipeline();
        const failures = (r.metadata?.["failures"] ?? []) as Array<{ city: string; why: string; feed: boolean }>;
        const said = failures.map((f) => `${f.city}: ${f.why}`).join("; ");
        results.pipelines.legistar_bills = {
          status: failures.length > 0 ? "failed" : "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0,
          ...(failures.length > 0 ? { error: said } : {}),
        };
        if (failures.some((f) => !f.feed)) results.errors.push(`City bills: ${said}`);
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] city bills failed:", msg);
        results.pipelines.legistar_bills = { status: "failed", error: msg, duration_ms: Date.now() - t0 };
        results.errors.push(`City bills: ${msg}`);
      }
    }

    if (osKey) {
      const t0 = Date.now();
      try {
        const r = await runOpenStatesPipeline(osKey, stateIds);
        results.pipelines.openstates = { status: "complete", rows_added: r.inserted, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] openstates failed:", msg);
        results.pipelines.openstates = { status: "failed", error: msg };
        results.errors.push(`OpenStates: ${msg}`);
      }
    } else {
      results.pipelines.openstates = { status: "skipped", error: "OPENSTATES_API_KEY not set" };
    }

    {
      const t0 = Date.now();
      try {
        const r = await runAgenciesHierarchyPipeline();
        results.pipelines.agencies_hierarchy = { status: "complete", rows_added: r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] agencies-hierarchy failed:", msg);
        results.pipelines.agencies_hierarchy = { status: "failed", error: msg };
        results.errors.push(`Agencies hierarchy: ${msg}`);
      }
    }

    {
      const t0 = Date.now();
      try {
        const r = await runOpmFtePipeline();
        results.pipelines.opm_fte = { status: "complete", rows_added: r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] opm-fte failed (non-fatal):", msg);
        results.pipelines.opm_fte = { status: "failed", error: msg };
        // Non-fatal: OPM ZIP URL may be unreachable; don't add to errors array
      }
    }

    {
      const t0 = Date.now();
      try {
        // Version-aware: pipeline skips automatically if OpenSanctions dataset
        // hasn't changed since last run (ETag stored in pipeline_state).
        const r = await runPlumBookPipeline();
        results.pipelines.plum_book = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] plum-book failed:", msg);
        results.pipelines.plum_book = { status: "failed", error: msg };
        results.errors.push(`PLUM Book: ${msg}`);
      }
    }

    {
      const t0 = Date.now();
      try {
        const r = await runElectionsPipeline();
        results.pipelines.elections = { status: "complete", rows_added: r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] elections failed:", msg);
        results.pipelines.elections = { status: "failed", error: msg };
        results.errors.push(`Elections: ${msg}`);
      }
    }

    // Committees (memberships shift on caucus reassignments — weekly is plenty)
    {
      const t0 = Date.now();
      try {
        const r = await runCommitteesPipeline({ federalId });
        results.pipelines.congress_committees = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] congress committees failed:", msg);
        results.pipelines.congress_committees = { status: "failed", error: msg };
        results.errors.push(`Congress committees: ${msg}`);
      }
    }

    // FIX-227: Agency leadership (Wikidata SPARQL + Congress.gov nominations)
    // Writes to entity_connections; must run before the connections rebuild + MV refreshes below.
    {
      const t0 = Date.now();
      try {
        const r = await runAgencyLeadershipPipeline();
        results.pipelines.agency_leadership = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] agency-leadership failed:", msg);
        results.pipelines.agency_leadership = { status: "failed", error: msg };
        results.errors.push(`Agency leadership: ${msg}`);
      }
    }

    // FIX-228: Agency enrichment (Federal Register descriptions + Wikidata founding dates).
    // Monthly cadence — Federal Register + Wikidata data shifts slowly and the
    // SPARQL query pulls 3000 rows per run.
    {
      const isFirstSundayOfMonth = new Date(Date.now()).getUTCDate() <= 7;
      if (isFirstSundayOfMonth) {
        const t0 = Date.now();
        try {
          const r = await runAgencyEnrichmentPipeline();
          results.pipelines.agency_enrichment = { status: "complete", rows_added: r.inserted + r.updated, duration_ms: Date.now() - t0 };
        } catch (err) {
          const msg = errMsg(err);
          console.error("[nightly] agency-enrichment failed:", msg);
          results.pipelines.agency_enrichment = { status: "failed", error: msg };
          results.errors.push(`Agency enrichment: ${msg}`);
        }
      } else {
        results.pipelines.agency_enrichment = { status: "not_scheduled" };
      }
    }

    // FIX-232: AI industry classifier for PACs > $100k that the rule-based
    // tagger missed. Runs after FEC bulk so newly-arrived PACs get classified
    // in the same Sunday wave. Cost-gate auto-skips in autonomous mode if
    // entity count or projected cost exceeds the configured caps.
    {
      const t0 = Date.now();
      try {
        const r = await runAiClassifier({ confirmed: true });
        const costUsd = r.tagged * 0.0002;
        results.ai.tag_industry = { status: "complete", entities: r.tagged, cost_usd: costUsd };
        results.total_ai_cost_usd += costUsd;
        // Surface duration through the pipeline tag-industry slot via console only —
        // tag_industry lives under results.ai (no duration_ms field).
        console.info(`[nightly] tag-industry — complete in ${((Date.now() - t0) / 1000).toFixed(1)}s, ${r.tagged} tagged`);
      } catch (err) {
        const msg = errMsg(err);
        console.error("[nightly] tag-industry failed:", msg);
        results.ai.tag_industry = { status: "failed" };
        results.errors.push(`Tag industry: ${msg}`);
      }
    }

    } // end Phase 2 weekly light stages (FIX-292 / FIX-740)
  }

  // FIX-292 / FIX-740 / FIX-746: Phase 2 daily stages — comment bridge scorer,
  // rule + AI taggers, AI summaries, and the two deferred MV refreshes. These
  // are the 'enrichment-tail' sub-phase (FIX-746): split out of enrichment-light
  // so the daily derivation tail no longer competes with the weekly ingest block
  // for the same budget (FIX-743 proved light was SIGTERM'd mid-tag_rules on
  // Sunday). The tail reads DB state (tag-industry writes etc.) landed by the
  // prior enrichment-light job, so cross-phase ordering holds via the DB, not
  // in-process. On the unsplit 'enrichment'/'all' path this still runs in-process
  // right after the light block, so ordering holds there too.
  if (writersRun(runEnrichmentTail, hold)) {

  // 3b. [FIX-715] proposal_trending_24h + proposal_popularity_24h refreshes moved
  //     to the pg_cron procedure refresh_derived_mvs('daily') — off the 120-min
  //     enrichment budget (2026-06-29: this tail SIGTERMd and went dark). See
  //     supabase/migrations/20260703000000_fix715_refresh_derived_mvs_pgcron.sql.

  // 3b-iii. Comment bridge scorer (FIX-527). Runs immediately after the
  //   comment-activity MV refresh (proposal_trending_24h) so trending and bridge
  //   scores are computed against the same comment state. Set-based UPDATE over
  //   entity_comments via the direct-pg heavy-rebuild path; writes only
  //   bridge_score/map_x/map_y + the comment_scorer watermark. Cheap full sweep
  //   at current scale; non-fatal — a scorer failure must not abort the nightly.
  try {
    const { scored } = await scoreComments();
    console.info(`[nightly] comment bridge scorer — ${scored} comment(s) scored`);
  } catch (err) {
    const msg = errMsg(err);
    console.error("[nightly] comment bridge scorer failed:", msg);
    results.errors.push(`Comment bridge scorer: ${msg}`);
  }

  // 3b-ii. [FIX-715] refresh_spending_totals (total_contract_cents /
  //     total_grant_cents on financial_entities) moved to the pg_cron procedure
  //     refresh_derived_mvs('weekly') — its source (USASpending) is a weekly
  //     Sunday ingest, so weekly cadence matches. Was a direct-pg heavy rebuild
  //     here (FIX-651, to clear the 8s role cap); now a committed unit under the
  //     pg_cron 6h role-default budget.

  // 3c. rebuild_entity_connections now runs IN-DB on pg_cron (FIX-687/703/704,
  //     jobs rebuild-ec-full Mon + rebuild-ec-incremental Wed 08:00 UTC) — it is
  //     no longer a GHA workflow. The umbrella rebuild_entity_connections() RPC
  //     is preserved for local dev callers; the standalone pipeline lives at
  //     packages/data/src/scripts/rebuild-entity-connections.ts.
  //     Most MVs derived from entity_connections moved to refresh_derived_mvs on
  //     pg_cron (FIX-715). The two large ones — entity_connection_stats_mv and
  //     donor_party_rollup_mv — were DEFERRED here until FIX-717/718 converted
  //     them to incrementally-maintained TABLEs on their own pg_cron jobs
  //     (entity-connection-stats-rebuild Mon+Wed 11:00 UTC,
  //     donor-party-rollup-refresh Tue 08:45 UTC). Nothing derived from
  //     entity_connections runs in the nightly anymore.

  // 4. Rule-based tags — the Node-side taggers only: proposal urgency/scope,
  //    official tenure/voting/donor patterns, financial-entity industry keywords.
  //    [FIX-716] the two heavy SQL rebuilds it used to run (size-tags + pre-vote
  //    timing) moved to the pg_cron procedure run_rule_taggers; runRuleBasedTagger
  //    no longer calls them.
  try {
    await runRuleBasedTagger();
    results.ai.tag_rules = { status: "complete" };
  } catch (err) {
    const msg = errMsg(err);
    console.error("[nightly] tag-rules failed:", msg);
    results.ai.tag_rules = { status: "failed" };
    results.errors.push(`Tag rules: ${msg}`);
  }

  // 5. AI tags (new entities only, $0.10 max per nightly run)
  try {
    const r = await runAiTagger({ maxCostCents: 10, onlyNew: true });
    const costUsd = (r.costCents ?? 0) / 100;
    results.ai.tag_ai = { status: "complete", entities: r.tagsCreated, cost_usd: costUsd };
    results.total_ai_cost_usd += costUsd;
  } catch (err) {
    const msg = errMsg(err);
    console.error("[nightly] tag-ai failed:", msg);
    results.ai.tag_ai = { status: "failed" };
    results.errors.push(`AI tagger: ${msg}`);
  }

  // 6. AI summaries (incremental — only proposals/officials without cached summaries)
  try {
    await runAiSummariesPipeline(true);
    results.ai.ai_summaries = { status: "complete" };
  } catch (err) {
    const msg = errMsg(err);
    console.error("[nightly] ai-summaries failed:", msg);
    results.ai.ai_summaries = { status: "failed" };
    results.errors.push(`AI summaries: ${msg}`);
  }

  // 7. [FIX-715] The MV-refresh tail that used to live here — the 4 chord MVs,
  //    refresh_official_sector_dollars_mv, homepage/official-homepage stats,
  //    entity_engagement_rollup, homepage_agency_counts, commons_active_threads,
  //    pipeline_runtime_stats — plus rebuild_all_primary_sources and the three
  //    retention prunes all moved to the pg_cron procedure refresh_derived_mvs
  //    (daily + weekly, cadence-matched to source). See
  //    supabase/migrations/20260703000000_fix715_refresh_derived_mvs_pgcron.sql.
  //
  //    [FIX-717/718] The two DEFERRED MVs that used to remain here —
  //    entity_connection_stats_mv + donor_party_rollup_mv — are now
  //    incrementally-maintained TABLEs (same names) on their own pg_cron jobs
  //    (entity-connection-stats-rebuild Mon+Wed 11:00 UTC after the EC rebuild
  //    jobs; donor-party-rollup-refresh Tue 08:45 UTC on the
  //    donor_party_rollup_watermark). The capped admin.rpc() refreshes that ran
  //    here never actually completed on prod (the ~8s service_role
  //    statement_timeout cancelled a minutes-long REFRESH every night), so this
  //    also un-stales both. The enrichment-tail (FIX-746) keeps its other work
  //    (comment bridge scorer, taggers, AI summaries) — only the MV loop left.

  } // end Phase 2 daily stages (FIX-292 / FIX-740 / FIX-746 — enrichment-tail)

  results.completed_at = new Date();
  results.duration_ms = results.completed_at.getTime() - startedAt.getTime();

  console.info(`\n  Nightly sync complete: ${results.completed_at.toISOString()}`);
  console.info(`  Duration: ${(results.duration_ms / 1000).toFixed(1)}s`);
  if (results.errors.length > 0) {
    console.info(`  Errors (${results.errors.length}): ${results.errors.join("; ")}`);
  }

  // Record results to pipeline_state for dashboard. FIX-293: merge with any
  // existing same-UTC-day row so the two-phase nightly (FIX-292) preserves
  // both phases' results.pipelines.* keys instead of clobbering them.
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adminDb = db as any;

    const { data: existing } = await adminDb
      .from("pipeline_state")
      .select("value")
      .eq("key", "cron_last_run")
      .maybeSingle();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const existingValue = (existing?.value ?? null) as any;
    const existingDate = typeof existingValue?.started_at === "string"
      ? existingValue.started_at.slice(0, 10)
      : null;
    const thisDate = startedAt.toISOString().slice(0, 10);
    const sameDay = existingDate === thisDate;

    const mergedPipelines = sameDay
      ? { ...(existingValue?.results?.pipelines ?? {}), ...results.pipelines }
      : results.pipelines;

    const mergedErrors = sameDay
      ? [...(existingValue?.results?.errors ?? []), ...results.errors]
      : results.errors;

    const mergedAi = sameDay
      ? { ...(existingValue?.results?.ai ?? {}), ...results.ai }
      : results.ai;

    const mergedTotalAiCost = sameDay
      ? (existingValue?.results?.total_ai_cost_usd ?? 0) + results.total_ai_cost_usd
      : results.total_ai_cost_usd;

    const mergedResults = {
      ...results,
      pipelines: mergedPipelines,
      errors: mergedErrors,
      ai: mergedAi,
      total_ai_cost_usd: mergedTotalAiCost,
    };

    const mergedStatus = mergedErrors.length === 0 ? "complete" : "partial";
    // FIX-950 — a phase whose every writer block was held closes `skipped`, not
    // `complete`. `complete` would be a lie that check_rollup_freshness and
    // list_scheduled_rollup_pipelines would both believe, and the whole point
    // of the FIX-1140 rule is that a status other than `complete` freezes the
    // freshness clock, which is exactly right for a firing that did no work.
    // `all` never qualifies — its Phase 1 daily ingest still runs.
    const phaseStatus = nightlyPhaseStatus({
      phase,
      hold,
      hasErrors: results.errors.length > 0,
    });

    await adminDb.from("pipeline_state").upsert(
      {
        key: "cron_last_run",
        value: {
          started_at:   startedAt.toISOString(),
          completed_at: results.completed_at.toISOString(),
          status: mergedStatus,
          phase,
          results: mergedResults,
        },
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" }
    );

    // Also write to data_sync_log. FIX-292: each phase writes its own row,
    // tagged metadata.phase so two rows-per-night-on-Sunday is the new
    // normal. Canary semantics are unchanged — it dedups by UTC date.
    //
    // Shape contract (FIX-307 closeout, 2026-05-23): `metadata.pipelines` is
    // populated only by stages that write to `results.pipelines.*`. On a
    // weekday Phase 2 run that map is genuinely `{}` — all daily Phase 2
    // work lives under `results.ai.*` (tag_rules, tag_ai, ai_summaries) or
    // in MV-refresh side effects that only surface via `results.errors`.
    // Phase 2 only writes pipeline rows on Sunday's `isWeekly` block
    // (LittleSis, EDGAR, USASpending, etc.). The original FIX-307 report
    // misattributed Phase 1's edgar_daily / openstates_bulk_people work to
    // Phase 2; closed as no-op against prod inspection of 5/18-5/23 rows.
    // FIX-462: resolve the `running` start-row in place rather than inserting a
    // second row. Keeps one nightly_cron row per phase per night and leaves no
    // orphan for mark-killed/reap to chase on a clean run. Falls back to INSERT
    // if the start-row write failed (runningRowId empty) so a terminal row is
    // always recorded.
    const terminalRow = {
      status:        phaseStatus,
      completed_at:  results.completed_at.toISOString(),
      rows_inserted: Object.values(results.pipelines).reduce(
        (sum, p) => sum + (p?.rows_added ?? 0), 0
      ),
      // FIX-971a: this UPDATE replaces `metadata` wholesale, so the run
      // identity written on the start-row has to be re-applied here or the
      // terminal row loses its only join key back to the GHA record.
      //
      // FIX-950: `skip_reason` is spelled exactly as the guarded pg_cron
      // procedures spell theirs, so FIX-1137's re-fire can key on
      // `skip_reason LIKE 'prod session held%'` across both mechanisms.
      metadata: {
        ...results,
        peak_rss_mb: captureRssMb(),
        phase,
        ...githubRunIdentity(),
        // FIX-1218: re-applied for the same reason as the run identity — this
        // UPDATE replaces metadata wholesale.
        ...runStamp,
        ...(phaseStatus === "skipped"
          ? { skip_reason: results.prod_session_hold, source: "prod_session_hold" }
          : {}),
      },
    };
    if (runningRowId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (db as any).from("data_sync_log").update(terminalRow).eq("id", runningRowId);
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (db as any).from("data_sync_log").insert({
        pipeline:   "nightly_cron",
        started_at: startedAt.toISOString(),
        ...terminalRow,
      });
    }
  } catch (err) {
    console.error("[nightly] failed to record results:", errMsg(err));
  }

  return results;
}

// ---------------------------------------------------------------------------
// USASpending bulk — standalone runner (FIX-740)
//
// Pulled out of the nightly enrichment phase (the 2 GB first-run never
// checkpointed within the phase budget, restarting from zero every night and
// starving the rest of enrichment). Now invoked only via its own
// workflow_dispatch (usaspending-bulk.yml → `pnpm data:usaspending-bulk:ci`),
// mirroring the `data:fec-bulk:ci` shape. Runs both categories sequentially —
// each archive is 300 MB–1 GB, so parallel would double peak disk. Each
// category self-logs to data_sync_log via its own startSync/completeSync, so
// no nightly results object is threaded through here.
//
// FIX-1274 C7 — the dials come from the same parser the standalone entry uses
// (the workflow passes --max-minutes 320, a soft stop at a part boundary under
// the 350-min cap), and a CI run claims NOTHING: it preflights
// prod_session_state() and, when a supervised session holds the box, writes a
// `skipped` row per category and does no work (runUsaSpendingBulkCi).
// ---------------------------------------------------------------------------

export async function runUsaSpendingBulk(argv: string[] = process.argv.slice(3)): Promise<void> {
  const startTime = Date.now();
  console.info("\n╔══════════════════════════════════════════╗");
  console.info("║   USASpending bulk (contracts + assistance) ║");
  console.info("╚══════════════════════════════════════════╝");

  let flags: UsaSpendingFlags;
  try {
    flags = parseUsaSpendingFlags(argv, "ci");
    openWorkDir(flags.workDir);
  } catch (err) {
    if (!(err instanceof UsaSpendingFlagError)) throw err;
    console.error(`✗ ${err.message}`);
    process.exit(2);
  }

  const { skipped, outcomes } = await runUsaSpendingBulkCi(flags);
  const mins = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  if (skipped) {
    console.info(`\n  USASpending skipped in ${mins} min — ${skipped}`);
    return;
  }
  console.info(
    `\n  USASpending done in ${mins} min — ` +
    outcomes
      .map((o) => `${o.category}: ${o.status}${o.stopReason ? `(${o.stopReason})` : ""} inserted=${o.inserted} failed=${o.failed}`)
      .join("; "),
  );
}

// ---------------------------------------------------------------------------
// Standalone entry points
// ---------------------------------------------------------------------------

if (require.main === module) {
  const command = process.argv[2];

  if (command === "status") {
    printStatus()
      .then(() => { setTimeout(() => process.exit(0), 500); })
      .catch((e) => { console.error("Pipeline failed:", e); setTimeout(() => process.exit(1), 500); });
  } else if (command === "usaspending") {
    // FIX-740: standalone USASpending bulk entry (usaspending-bulk.yml →
    // data:usaspending-bulk:ci). Mirrors the `data:fec-bulk:ci` shape — the
    // --allow-prod flag on the :ci script satisfies createAdminClient's
    // prod-write guard.
    runUsaSpendingBulk()
      .then(() => { setTimeout(() => process.exit(0), 500); })
      .catch((e) => { console.error("Pipeline failed:", e); setTimeout(() => process.exit(1), 500); });
  } else if (command === "nightly") {
    // FIX-292 / FIX-740 / FIX-746: optional --phase. Default 'all' preserves
    // pre-split behavior for `pnpm data:nightly` (local) and the Vercel cron
    // canary. GHA invokes each phase explicitly via :ci scripts (fec /
    // enrichment-heavy / enrichment-light / enrichment-tail).
    const phaseArg = process.argv.find((a) => a.startsWith("--phase="));
    const phase: NightlyPhase = phaseArg
      ? (phaseArg.slice("--phase=".length) as NightlyPhase)
      : "all";
    const VALID_PHASES = ["fec", "enrichment", "enrichment-heavy", "enrichment-light", "enrichment-tail", "all"];
    if (!VALID_PHASES.includes(phase)) {
      console.error(`Invalid --phase value: ${phase}. Must be one of: ${VALID_PHASES.join(", ")}.`);
      process.exit(2);
    }
    runNightlySync({ phase })
      .then((results) => {
        // FIX-757: a phase with any failed pipeline (phaseStatus 'partial')
        // must not exit 0 — the GHA job would show a failed ingest green
        // (the 2026-07-05 fec_bulk fatal). Same rule as the phaseStatus
        // derivation above: red iff results.errors is non-empty. FIX-727
        // covers the standalone fec-bulk entrypoint the same way.
        if (results.errors.length > 0) {
          console.error(
            `Nightly phase '${phase}' completed with ${results.errors.length} error(s) — exiting 1 (FIX-757)`,
          );
          setTimeout(() => process.exit(1), 500);
        } else {
          setTimeout(() => process.exit(0), 500);
        }
      })
      .catch((e) => { console.error("Pipeline failed:", e); setTimeout(() => process.exit(1), 500); });
  } else {
    runAllPipelines()
      .then(() => { setTimeout(() => process.exit(0), 500); })
      .catch((e) => { console.error("Pipeline failed:", e); setTimeout(() => process.exit(1), 500); });
  }
}
