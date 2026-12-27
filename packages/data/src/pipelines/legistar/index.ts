/**
 * Legistar pipeline — city council legislation for pilot metros.
 *
 * Metros: Seattle (seattle), San Francisco (sfgov), Austin (austintexas).
 *   NYC (slug 'nyc') requires an API token and is skipped.
 *   DC uses a separate DC LIMS adapter (dc-lims/), not Legistar.
 *
 * Per-metro flow:
 *   1. Bodies         → governing_bodies (+ external_source_refs)
 *   2. OfficeRecords  → officials        (+ external_source_refs): who sits on
 *                       the council, council-membership.ts, while its switch is on
 *   3. Matters        → proposals + bill_details (+ external_source_refs)
 *   4. Events         → meetings         (+ external_source_refs)
 *   5. EventItems     → agenda_items     (per-event, batched within event)
 *   6. Votes          → votes            (per-event, batched within event)
 *
 * Delta cursor: `legistar_{client}_last_run` in pipeline_state — used as
 * `since` on Matters (MatterLastModifiedUtc) and Events (EventDate).
 *
 * Runtime is dominated by per-event API fetches (eventitems + votes). DB
 * writes are batched so they don't add any measurable overhead on top.
 *
 * Run:
 *   pnpm --filter @civitics/data data:legistar              (all metros)
 *   pnpm --filter @civitics/data data:legistar -- --metro seattle
 *   pnpm --filter @civitics/data data:legistar -- --force   (skip recency guard)
 *   pnpm --filter @civitics/data data:legistar -- --membership-only …   (step 2 alone: council-membership.ts)
 */

import { createAdminClient } from "@civitics/db";
import { sleep } from "../utils";
import { startSync, completeSync, failSync, type PipelineResult } from "../sync-log";
import { slugifyGoverningBodies } from "../../lib/slugify-governing-bodies";
import { seedPilotMetros } from "../../jurisdictions/pilot-metros";
import { LegistarClient } from "./client";
import { applySwitch, askOfficeRecords, CityUndecided, report, rowOfPerson, runCity, runCouncilMembershipPipeline, type MembershipOptions } from "./council-membership";
import { METRO_CLIENTS } from "./metros";
import type { LegistarEventItem, MetroConfig } from "./types";
import {
  upsertBodiesBatch,
  reconcileCouncilBody,
  upsertMattersBatch,
  upsertEventsBatch,
  upsertEventItemsBatch,
  upsertVotesBatch,
  type VoteBatchInput,
} from "./writer";

// How far back to fetch events on first run (days).
const FIRST_RUN_EVENT_LOOKBACK_DAYS = 90;

type Db = ReturnType<typeof createAdminClient>;

// ---------------------------------------------------------------------------
// Per-metro orchestrator
// ---------------------------------------------------------------------------

async function runMetro(
  db: Db,
  config: MetroConfig,
  force: boolean,
): Promise<{
  matters: number;
  meetings: number;
  agendaItems: number;
  votes: number;
  officials: number;
  bodies: number;
}> {
  console.info(`\n  ── ${config.name} (${config.client}) ──────────────────────────`);

  const stateKey = `legistar_${config.client}_last_run`;
  const { data: stateRow } = await db
    .from("pipeline_state")
    .select("value")
    .eq("key", stateKey)
    .maybeSingle();

  const lastRun = (stateRow?.value as Record<string, unknown> | null)?.last_run as string | undefined;
  const hoursSince = lastRun ? (Date.now() - new Date(lastRun).getTime()) / 3_600_000 : Infinity;

  if (!force && hoursSince < 6) {
    console.info(`    Skipping — ran ${hoursSince.toFixed(1)}h ago (min 6h). Use --force to override.`);
    return { matters: 0, meetings: 0, agendaItems: 0, votes: 0, officials: 0, bodies: 0 };
  }

  const api = new LegistarClient(config.client);

  // ── Step 1: Bodies ───────────────────────────────────────────────────────
  const bodies = await api.fetchBodies();
  console.info(`    Bodies: ${bodies.length} fetched`);
  const bodyRes = await upsertBodiesBatch(db, bodies, config);
  console.info(`    Bodies: ${bodyRes.bodyIdMap.size} upserted (${bodyRes.inserted} new)`);

  // ── Step 2: who sits on the council ──────────────────────────────────────
  // Undecided or dry, the votes below still find the rows we have.
  let officials = await rowOfPerson(db, config);
  const councilBodyId = bodyRes.bodyIdMap.get(config.councilBodyId);
  if (!councilBodyId) {
    console.warn(`    Council: BodyId ${config.councilBodyId} not found among upserted bodies for ${config.name} — skipped`);
  } else {
    const { demoted } = await reconcileCouncilBody(db, config.jurisdictionId, councilBodyId);
    console.info(`    Council body reconciled → municipal_council; ${demoted} stray council body(ies) demoted`);
    try {
      const { on, why } = await applySwitch(db);
      const run = await runCity(db, config, await askOfficeRecords(config), { apply: on, day: new Date().toISOString().slice(0, 10) });
      console.info(`    Council members: ${on ? "written" : "dry"} (${why})`);
      report(run.plan);
      officials = run.rowOfPerson;
    } catch (err) {
      if (!(err instanceof CityUndecided)) throw err;
      console.warn(`    Council members: ${err.message}`);
    }
  }

  // ── Step 3: Matters ──────────────────────────────────────────────────────
  const matters = await api.fetchMatters(lastRun);
  console.info(`    Matters: ${matters.length} fetched`);
  const matterRes = await upsertMattersBatch(db, matters, config, bodyRes.bodyIdMap);
  console.info(`    Matters: ${matterRes.matterIdMap.size} upserted (${matterRes.inserted} new, ${matterRes.updated} updated)`);

  // ── Step 4: Events ───────────────────────────────────────────────────────
  const eventSince = lastRun ?? (() => {
    const d = new Date();
    d.setDate(d.getDate() - FIRST_RUN_EVENT_LOOKBACK_DAYS);
    return d.toISOString().slice(0, 19);
  })();
  const events = await api.fetchEvents(eventSince);
  console.info(`    Events: ${events.length} fetched (since ${eventSince.slice(0, 10)})`);
  const eventRes = await upsertEventsBatch(db, events, config, bodyRes.bodyIdMap);
  console.info(`    Events: ${eventRes.eventIdMap.size} upserted (${eventRes.inserted} new)`);

  // ── Steps 5+6: EventItems + Votes (per-event fetch + batch write) ────────
  let totalItems = 0;
  let totalVotes = 0;
  const eventIds = [...eventRes.eventIdMap.keys()];
  console.info(`    EventItems+Votes: fetching for ${eventIds.length} meetings...`);

  for (let i = 0; i < eventIds.length; i++) {
    const legiEventId = eventIds[i];
    const meetingId = eventRes.eventIdMap.get(legiEventId)!;

    let items: LegistarEventItem[];
    try {
      items = await api.fetchEventItems(legiEventId);
    } catch (err) {
      console.warn(`      Event ${legiEventId}: fetchEventItems failed — ${(err as Error).message}`);
      continue;
    }
    if (items.length === 0) continue;

    const itemRes = await upsertEventItemsBatch(
      db, items, meetingId, matterRes.matterIdMap, config,
    );
    totalItems += itemRes.inserted;

    // For each roll-call item with a resolved proposal, fetch votes and
    // accumulate into a per-event batch. One upsert call per event.
    const voteInputs: VoteBatchInput[] = [];
    for (const item of items) {
      if (item.EventItemRollCallFlag !== 1) continue;
      const billProposalId = item.EventItemMatterId
        ? matterRes.matterIdMap.get(item.EventItemMatterId) ?? null
        : null;
      if (!billProposalId) continue;

      const agendaItemId = itemRes.eventItemIdMap.get(item.EventItemId) ?? null;

      let legiVotes;
      try {
        legiVotes = await api.fetchVotes(item.EventItemId);
      } catch {
        continue; // non-fatal — per-item rate limits can transient-fail
      }

      for (const legiVote of legiVotes) {
        const officialId = officials.get(legiVote.VotePersonId);
        if (!officialId) continue;
        voteInputs.push({
          legiVote,
          billProposalId,
          officialId,
          votedAt: new Date().toISOString(), // no per-vote timestamp from Legistar; event date is a better approx for nightly runs
          agendaItemId,
        });
      }
      await sleep(100); // per-event-item rate limit on votes endpoint
    }

    if (voteInputs.length > 0) {
      const voteRes = await upsertVotesBatch(db, voteInputs, config);
      totalVotes += voteRes.upserted;
    }

    if ((i + 1) % 20 === 0) {
      console.info(`    EventItems: ${i + 1}/${eventIds.length} meetings processed (${totalItems} items, ${totalVotes} votes)`);
    }
    await sleep(150); // per-event rate limit
  }

  // ── Persist cursor ───────────────────────────────────────────────────────
  await db.from("pipeline_state").upsert(
    {
      key: stateKey,
      value: {
        last_run: new Date().toISOString(),
        matters: matterRes.matterIdMap.size,
        meetings: eventRes.eventIdMap.size,
      },
    },
    { onConflict: "key" },
  );

  return {
    matters: matterRes.matterIdMap.size,
    meetings: eventRes.eventIdMap.size,
    agendaItems: totalItems,
    votes: totalVotes,
    officials: officials.size,
    bodies: bodyRes.bodyIdMap.size,
  };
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

    let totalBodies = 0;
    let totalOfficials = 0;
    let totalMatters = 0;
    let totalMeetings = 0;
    let totalItems = 0;
    let totalVotes = 0;
    const failures: string[] = [];

    for (const config of metros) {
      try {
        const r = await runMetro(db, config, opts.force === true);
        totalBodies += r.bodies;
        totalOfficials += r.officials;
        totalMatters += r.matters;
        totalMeetings += r.meetings;
        totalItems += r.agendaItems;
        totalVotes += r.votes;
      } catch (err) {
        const msg = `${config.name}: ${err instanceof Error ? err.message : String(err)}`;
        console.error(`  ✗  ${msg}`);
        failures.push(msg);
      }
    }

    console.info("\n  ──────────────────────────────────────────────────");
    console.info("  Legistar pipeline report");
    console.info("  ──────────────────────────────────────────────────");
    console.info(`  ${"governing_bodies:".padEnd(36)} ${totalBodies}`);
    console.info(`  ${"officials (persons):".padEnd(36)} ${totalOfficials}`);
    console.info(`  ${"proposals (matters):".padEnd(36)} ${totalMatters}`);
    console.info(`  ${"meetings (events):".padEnd(36)} ${totalMeetings}`);
    console.info(`  ${"agenda items:".padEnd(36)} ${totalItems}`);
    console.info(`  ${"votes:".padEnd(36)} ${totalVotes}`);
    if (failures.length > 0) {
      console.info(`  ${"metro failures:".padEnd(36)} ${failures.join("; ")}`);
    }

    const result: PipelineResult = {
      inserted: totalMatters + totalMeetings + totalItems + totalVotes,
      updated: 0,
      failed: failures.length,
      estimatedMb: 0,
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
