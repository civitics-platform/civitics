/**
 * OpenStates bulk people pipeline (FIX-160).
 *
 * Replaces the per-state /people API loop in ../openstates with a single bulk
 * CSV download per state from data.openstates.org/people/current/{abbr}.csv.
 * No API key, no rate limit, no daily quota. Each CSV is ~50–500 KB; total
 * download for all 50 states + DC is well under 20 MB.
 *
 * The CSV does NOT include term_start / term_end. Those are still pulled by
 * the legacy API pipeline (run weekly) which is now wired to data:states-api.
 * The writer's buildOfficialInsert was updated to omit term fields when
 * undefined, so this pipeline never clobbers existing dates with null.
 *
 * Run standalone:  pnpm --filter @civitics/data data:states
 */

import { createAdminClient } from "@civitics/db";
import type { Database } from "@civitics/db";
import { errMsg } from "../utils";
import { startSync, completeSync, failSync, type PipelineResult } from "../sync-log";
import { slugifyGoverningBodies } from "../../lib/slugify-governing-bodies";
import { linkOfficialsToDistricts } from "../../lib/district-link";
import { STATE_DATA, seedJurisdictions } from "../../jurisdictions/us-states";
import {
  resolveGoverningBodies,
  upsertLegislatorsBatch,
  type GovBodyKey,
  type LegislatorInput,
} from "../openstates/writer";
import { chamberKey, deleteTmpDir, NotFoundError, readStateList, type PersonRow, type StateList } from "./state-list";

type PartyValue = Database["public"]["Tables"]["officials"]["Row"]["party"];
type GovBodyType = Database["public"]["Enums"]["governing_body_type"];

/** Also the governors' (../governors/plan.ts). */
export function mapParty(party: string): PartyValue {
  const p = (party || "").toLowerCase();
  if (p.includes("democrat"))    return "democrat";
  if (p.includes("republican"))  return "republican";
  if (p.includes("independent")) return "independent";
  if (p.includes("libertarian")) return "libertarian";
  if (p.includes("green"))       return "green";
  return "other";
}

function chamberType(chamber: string): GovBodyType {
  return chamberKey(chamber) === "upper" ? "legislature_upper" : "legislature_lower";
}

function pickWebsiteUrl(links: string | undefined, openstatesId: string): string {
  if (links && links.trim()) {
    const first = links.split(";")[0]?.trim();
    if (first) return first;
  }
  return `https://openstates.org/person/${openstatesId.replace("ocd-person/", "")}/`;
}

/** Each state's list as this run read it, or why it has none: membership.ts decides from it who has left. */
export type StateLists = Map<string, StateList | { why: string }>;

export async function runBulkPeoplePipeline(
  stateIds: Map<string, string>,
): Promise<PipelineResult & { lists: StateLists }> {
  console.info("\n=== OpenStates bulk people pipeline ===");
  const logId = await startSync("openstates_bulk_people");
  const db = createAdminClient();
  const lists: StateLists = new Map();

  let inserted = 0, updated = 0, failed = 0;
  let bytesDownloaded = 0;
  let statesProcessed = 0;
  let statesSkipped = 0;

  try {
    // Pre-resolve governing_bodies for every (state × chamber)
    const govBodyKeys: GovBodyKey[] = [];
    for (const state of STATE_DATA) {
      const jurisdictionId = stateIds.get(state.name);
      if (!jurisdictionId) continue;
      for (const orgClass of ["upper", "lower"] as const) {
        govBodyKeys.push({
          jurisdictionId,
          stateAbbr: state.abbr,
          stateName: state.name,
          type: orgClass === "upper" ? "legislature_upper" : "legislature_lower",
        });
      }
    }
    const govBodyMap = await resolveGoverningBodies(db, govBodyKeys);
    console.info(`  Resolved ${govBodyMap.size} governing bodies`);

    for (const state of STATE_DATA) {
      const jurisdictionId = stateIds.get(state.name);
      if (!jurisdictionId) {
        console.warn(`  ${state.abbr}: no jurisdiction id, skipping`);
        statesSkipped++;
        continue;
      }

      let records: PersonRow[];
      try {
        const list = await readStateList(state.abbr);
        lists.set(state.abbr, list);
        records = list.people;
        bytesDownloaded += list.bytes;
      } catch (err) {
        lists.set(state.abbr, { why: errMsg(err) });
        if (err instanceof NotFoundError) {
          console.info(`  ${state.abbr}: no CSV available`);
        } else {
          console.warn(`  ${state.abbr}: ${errMsg(err)}`);
          failed++;
        }
        statesSkipped++;
        continue;
      }

      const inputs: LegislatorInput[] = [];
      let chamberMisses = 0;
      for (const r of records) {
        if (!r.id || !r.name) continue;
        const orgClass = chamberKey(r.current_chamber);
        const govBodyId = govBodyMap.get(`${jurisdictionId}|${chamberType(r.current_chamber)}`);
        if (!govBodyId) { chamberMisses++; continue; }

        inputs.push({
          openstatesId: r.id,
          fullName: r.name,
          roleTitle: orgClass === "upper" ? "State Senator" : "State Representative",
          governingBodyId: govBodyId,
          jurisdictionId,
          party: mapParty(r.current_party),
          districtName: r.current_district || null,
          // term dates intentionally omitted (preserve API-set values)
          websiteUrl: pickWebsiteUrl(r.links, r.id),
          metadata: { org_classification: orgClass, state: state.abbr },
        });
      }

      if (inputs.length > 0) {
        const res = await upsertLegislatorsBatch(db, inputs);
        inserted += res.inserted;
        updated += res.updated;
        failed += res.failed;
      }

      const summary = `${records.length} rows · +${inputs.length} valid${chamberMisses ? ` · ${chamberMisses} chamber-miss` : ""}`;
      console.info(`  ${state.abbr}: ${summary}`);
      statesProcessed++;
    }

    deleteTmpDir();

    // Refresh district cross-links. The writer overwrites metadata wholesale
    // each upsert, so any prior `district_jurisdiction_id` would be lost.
    // The linker RPC (added in 20260428061525) re-derives the link from
    // (state, chamber, district_name) → (state_abbr, chamber, district_id).
    // Idempotent. No-op if the TIGER districts pipeline hasn't been run yet —
    // the JOIN simply matches nothing. FIX-1181: direct pg with a 60 s bound,
    // not PostgREST's 8 s, and the outcome rides this run's data_sync_log row.
    const districtLink = await linkOfficialsToDistricts();
    if (!districtLink.ok) console.warn(`  link_officials_to_districts: ${districtLink.error}`);
    const linked = districtLink.linked;

    const estimatedMb = +(bytesDownloaded / 1024 / 1024).toFixed(2);
    const result: PipelineResult = {
      inserted,
      updated,
      failed,
      estimatedMb,
      metadata: { district_link: districtLink },
    };

    console.info("\n  ──────────────────────────────────────────────────");
    console.info("  OpenStates bulk people report");
    console.info("  ──────────────────────────────────────────────────");
    console.info(`  States processed: ${statesProcessed} · skipped: ${statesSkipped}`);
    console.info(`  Inserted:         ${inserted}`);
    console.info(`  Updated:          ${updated}`);
    console.info(`  Failed:           ${failed}`);
    console.info(`  District-linked:  ${linked}`);
    console.info(`  Downloaded:       ${(bytesDownloaded / 1024 / 1024).toFixed(2)} MB`);

    // FIX-492 — slugify ingest invariant: state-chamber gbs resolved/inserted by
    // resolveGoverningBodies this run get their slug filled. Idempotent.
    await slugifyGoverningBodies(db);

    await completeSync(logId, result);
    return { ...result, lists };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("  Bulk people pipeline fatal error:", msg);
    await failSync(logId, msg);
    deleteTmpDir();
    return { inserted, updated, failed, estimatedMb: +(bytesDownloaded / 1024 / 1024).toFixed(2), lists };
  }
}

if (require.main === module) {
  const db = createAdminClient();
  (async () => {
    const { stateIds } = await seedJurisdictions(db);
    await runBulkPeoplePipeline(stateIds);
  })()
    .then(() => setTimeout(() => process.exit(0), 500))
    .catch((err) => {
      console.error("Pipeline failed:", err);
      setTimeout(() => process.exit(1), 500);
    });
}
