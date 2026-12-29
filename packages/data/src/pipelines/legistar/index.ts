/**
 * The full Legistar ingest, by hand: who sits on each council, then the city's
 * bills, meetings and votes (Seattle, San Francisco, Austin).
 *
 *   NYC (slug 'nyc') requires an API token and is skipped.
 *   DC uses a separate DC LIMS adapter (dc-lims/), not Legistar.
 *
 * Per city: its bodies, council-membership.ts while that pass's switch is on,
 * then bills.ts, which writes here whatever its own switch says, from the
 * cursor `legistar_<client>_last_run` on and with no bound. Nothing schedules
 * this file: the nightly's weekly block runs the two passes by themselves.
 *
 * San Francisco's part ends at its meetings: its feed answers "Events" with a
 * 400, for a setting the city has not made, and its newest bill is of 2020.
 *
 * Run:
 *   pnpm --filter @civitics/data data:legistar              (all metros)
 *   pnpm --filter @civitics/data data:legistar -- --metro seattle
 *   pnpm --filter @civitics/data data:legistar -- --force   (skip recency guard)
 *   pnpm --filter @civitics/data data:legistar -- --membership-only …   (council-membership.ts alone)
 *   pnpm --filter @civitics/data data:legistar-bills …                  (bills.ts alone)
 */

import { createAdminClient } from "@civitics/db";
import { startSync, completeSync, failSync, type PipelineResult } from "../sync-log";
import { slugifyGoverningBodies } from "../../lib/slugify-governing-bodies";
import { seedPilotMetros } from "../../jurisdictions/pilot-metros";
import { cursorKey, reportBills, runCityBills, type CityBills } from "./bills";
import { LegistarClient } from "./client";
import { applySwitch, askOfficeRecords, CityUndecided, report, runCity, runCouncilMembershipPipeline, type MembershipOptions } from "./council-membership";
import { METRO_CLIENTS } from "./metros";
import type { MetroConfig } from "./types";
import { reconcileCouncilBody, writeBodies } from "./writer";

type Db = ReturnType<typeof createAdminClient>;

// ---------------------------------------------------------------------------
// Per-metro orchestrator
// ---------------------------------------------------------------------------

/** null: the city ran less than six hours ago. */
async function runMetro(db: Db, config: MetroConfig, force: boolean): Promise<CityBills | null> {
  console.info(`\n  ── ${config.name} (${config.client}) ──────────────────────────`);

  const { data: stateRow } = await db.from("pipeline_state").select("value").eq("key", cursorKey(config)).maybeSingle();
  const lastRun = (stateRow?.value as Record<string, unknown> | null)?.last_run as string | undefined;
  const hoursSince = lastRun ? (Date.now() - new Date(lastRun).getTime()) / 3_600_000 : Infinity;
  if (!force && hoursSince < 6) {
    console.info(`    Skipping — ran ${hoursSince.toFixed(1)}h ago (min 6h). Use --force to override.`);
    return null;
  }

  const api = new LegistarClient(config.client);
  // The council's own row first: the membership hangs on it.
  const councilBodyId = (await writeBodies(db, await api.fetchBodies(), config, true)).ids.get(config.councilBodyId);
  if (!councilBodyId) {
    console.warn(`    Council: BodyId ${config.councilBodyId} is not in the feed's bodies of ${config.name} — skipped`);
  } else {
    const { demoted } = await reconcileCouncilBody(db, config.jurisdictionId, councilBodyId);
    console.info(`    Council body reconciled → municipal_council; ${demoted} stray council body(ies) demoted`);
    try {
      const { on, why } = await applySwitch(db);
      const run = await runCity(db, config, await askOfficeRecords(config), { apply: on, day: new Date().toISOString().slice(0, 10) });
      console.info(`    Council members: ${on ? "written" : "dry"} (${why})`);
      report(run.plan);
    } catch (err) {
      if (!(err instanceof CityUndecided)) throw err;
      console.warn(`    Council members: ${err.message}`);
    }
  }

  const run = await runCityBills(db, config, api, { apply: true, now: new Date() });
  reportBills(run, true);
  return run;
}

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

export async function runLegistarPipeline(opts: { force?: boolean; metro?: string | undefined } = {}): Promise<PipelineResult> {
  console.info("\n=== Legistar city council pipeline (public) ===");
  const db = createAdminClient();
  const logId = await startSync("legistar");

  try {
    console.info("\n  Resolving pilot metro jurisdictions...");
    const jurisdictionMap = await seedPilotMetros(db);

    const metros = METRO_CLIENTS
      .filter((m) => !opts.metro || m.client === opts.metro)
      .map((m) => {
        const jid = jurisdictionMap.get(m.client);
        if (!jid) console.warn(`  ⚠  ${m.name}: jurisdiction not found — skipping`);
        return jid ? { ...m, source: `legistar:${m.slug}`, jurisdictionId: jid } : null;
      })
      .filter((m) => m !== null);

    if (metros.length === 0) {
      console.error("  No metros configured — did data:pilot-metros run?");
      await failSync(logId, "no metros with jurisdiction IDs");
      return { inserted: 0, updated: 0, failed: 1, estimatedMb: 0 };
    }

    const runs: CityBills[] = [], failures: string[] = [];
    for (const config of metros) {
      try {
        const run = await runMetro(db, config, opts.force === true);
        if (run === null) continue;
        runs.push(run);
        if (run.stopped) failures.push(`${config.name}: ${run.stopped.why}`);
      } catch (err) {
        const msg = `${config.name}: ${err instanceof Error ? err.message : String(err)}`;
        console.error(`  ✗  ${msg}`);
        failures.push(msg);
      }
    }
    if (failures.length > 0) console.info(`  cities that did not finish: ${failures.join("; ")}`);

    const sum = (k: "made" | "changed"): number => runs.reduce((n, r) => n + Object.values(r.written).reduce((m, w) => m + w[k], 0), 0);
    const result: PipelineResult = {
      inserted: sum("made"),
      updated: sum("changed"),
      failed: failures.length,
      estimatedMb: 0,
      metadata: { cities: Object.fromEntries(runs.map(({ city, ...r }) => [city, r])) },
    };
    // FIX-492 — slugify ingest invariant: municipal-council gbs created by the
    // Legistar writer get their slug filled (needed for /institutions URLs even
    // though city gbs are outside the graph-expansion allowlist). Idempotent.
    await slugifyGoverningBodies(db);
    await completeSync(logId, result);
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("  Legistar pipeline fatal error:", msg);
    await failSync(logId, msg);
    return { inserted: 0, updated: 0, failed: 1, estimatedMb: 0 };
  }
}

// ---------------------------------------------------------------------------
// Standalone entry point
// ---------------------------------------------------------------------------

export type RunOptions = { membershipOnly: false; force: boolean; metro: string | undefined } | ({ membershipOnly: true } & MembershipOptions);

/** An unknown flag, or one of the membership run's without it, is an error: a mistyped --dry-run must not become an applied run, nor a full ingest. */
export function parseArgs(argv: readonly string[]): RunOptions | { error: string } {
  const out: MembershipOptions = { metro: undefined, dryRun: false, planFile: undefined, feed: undefined, undo: undefined };
  const takes = { "--metro": "metro", "--plan": "planFile", "--feed": "feed", "--undo": "undo" } as const;
  let force = false, membershipOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the prod key carries
    if (a === "--force") { force = true; continue; }
    if (a === "--membership-only") { membershipOnly = true; continue; }
    if (a === "--dry-run") { out.dryRun = true; continue; }
    if (!(a in takes)) return { error: `unknown argument ${a}` };
    const value = argv[++i];
    if (!value || value.startsWith("--")) return { error: `${a} needs a value` };
    out[takes[a as keyof typeof takes]] = value;
  }
  const { metro } = out;
  if (metro !== undefined && !METRO_CLIENTS.some((m) => m.client === metro)) return { error: `--metro is one of ${METRO_CLIENTS.map((m) => m.client).join(", ")}` };
  if (!membershipOnly) return out.dryRun || (out.planFile ?? out.feed ?? out.undo) !== undefined ? { error: "--dry-run, --plan, --feed and --undo go with --membership-only" } : { membershipOnly, force, metro };
  if (force) return { error: "--force is the full ingest's" };
  if (out.undo !== undefined && (out.planFile ?? out.feed ?? metro) !== undefined) return { error: "--undo reads one plan, and goes with --dry-run alone" };
  return { membershipOnly, ...out };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exitCode = 2;
  } else {
    // No process.exit(): right after a fetch it aborts node on Windows, and a run that wrote everything reads as failed (cc-474).
    (args.membershipOnly ? runCouncilMembershipPipeline(args) : runLegistarPipeline(args)).catch((err) => {
      console.error("Pipeline failed:", err);
      process.exitCode = 1;
    });
  }
}
