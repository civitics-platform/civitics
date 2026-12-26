/**
 * Congress.gov officials pipeline.
 *
 * Fetches all current members of Congress and upserts them into the officials
 * table. Uses a single pre-fetch of existing records to avoid N+1 queries.
 *
 * Run standalone:  pnpm --filter @civitics/data data:officials
 */

import { createAdminClient, selectAllKeyset, afterKey } from "@civitics/db";
import { refreshPrimarySourceDirect } from "../../lib/direct-pg-upsert";
import type { Database } from "@civitics/db";
import {
  fetchAllMembers,
  parseMemberName,
  mapParty,
} from "./members";
import { startSync, completeSync, failSync } from "../sync-log";
import {
  isPromotionDatasetKeyEnabled,
  promotionsBlock,
  promotionsFailedBlock,
  runCandidateToElectedPromotion,
  type PromotionsBlock,
} from "./promote-candidates";
import { runReconcileFormerMembers } from "./reconcile-former-members";
import {
  isoDay,
  loadTermFeeds,
  newTermTally,
  sittingTermDates,
  tallySitting,
  termDatesLine,
  termDatesMetadata,
  termPayload,
  type DepartedResult,
} from "./term-dates";
import { runDepartedTermDates } from "./departed-term-dates";

type OfficialInsert = Database["public"]["Tables"]["officials"]["Insert"];

// FIX-403: xsr upsert chunk size — mirrors REFS_CHUNK in littlesis/writer.ts.
// House+Senate is ~565 members, so this is one or two chunks in practice.
const XSR_CHUNK = 500;

export interface OfficialsPipelineOptions {
  apiKey: string;
  stateIds: Map<string, string>;
  senateId: string;
  houseId: string;
  federalId: string;
}

export interface OfficialsPipelineResult {
  inserted: number;
  updated: number;
  skipped: number;
}

/**
 * Fetch all current members and upsert them into the officials table.
 *
 * Strategy:
 *  1. Pre-fetch all existing officials that have a congress_gov source_id.
 *  2. Build a bioguideId → existing record ID map.
 *  3. For each member: update if known, insert (in batches of 50) if new.
 */
export async function runOfficialsPipeline(
  options: OfficialsPipelineOptions
): Promise<OfficialsPipelineResult> {
  const { apiKey, stateIds, senateId, houseId, federalId } = options;

  console.info("Starting Congress.gov officials pipeline...");
  const logId = await startSync("congress_officials");

  try {
  // --- Fetch members from Congress.gov ---
  const members = await fetchAllMembers(apiKey);
  console.info(`Fetched ${members.length} members from Congress.gov`);

  // FIX-1487 (T4): the congress-legislators feeds, once a run, under one bound.
  // Never throws: without them no term date is written from the feed.
  const runDay = isoDay(new Date());
  const termFeeds = await loadTermFeeds();
  const termTally = newTermTally(termFeeds);

  // --- Pre-fetch existing officials with a congress_gov source_id ---
  const db = createAdminClient();

  const existingMap = new Map<string, string>(); // bioguideId → official UUID

  // FIX-545: this preload used to log-and-continue ("treat everything as
  // new") on error — i.e. a transient gateway blip would re-INSERT every
  // member as a duplicate. Fail the run instead; paginate while we're here
  // (the congress_gov-bound set grows past 1k as former members accumulate).
  const existingOfficials = await selectAllKeyset<{ id: string; source_ids: unknown }, string>(
    "congress officials preload (congress_gov source_ids)",
    (after, limit) => afterKey(db
      .from("officials")
      .select("id, source_ids")
      .not("source_ids->>congress_gov", "is", null)
      .order("id")
      .limit(limit), "id", after),
    { key: (r) => r.id },
  );
  for (const row of existingOfficials) {
    const sourceIds = row.source_ids as Record<string, string> | null;
    if (sourceIds?.congress_gov) {
      existingMap.set(sourceIds.congress_gov, row.id);
    }
  }
  console.info(
    `Found ${existingMap.size} existing officials with Congress.gov IDs`
  );

  // --- Process members ---
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  // FIX-403: collect (officialId, bioguideId) for every successfully
  // processed member so we can bulk-upsert external_source_refs after the
  // main loop and call refreshPrimarySourceForEntities once per run.
  const processedMembers: Array<{ officialId: string; bioguideId: string }> = [];

  // Collect inserts; flush in batches of 50
  const insertBatch: OfficialInsert[] = [];

  const flushInserts = async () => {
    if (insertBatch.length === 0) return;

    const batch = insertBatch.splice(0, insertBatch.length);

    try {
      const { data, error } = await db
        .from("officials")
        .insert(batch)
        .select("id, source_ids");

      if (error) {
        console.error(
          `  Error inserting batch of ${batch.length} officials:`,
          error
        );
        skipped += batch.length;
      } else {
        inserted += batch.length;
        // FIX-403: capture bioguideId → official.id for the post-loop xsr write.
        for (const row of (data ?? []) as Array<{
          id:         string;
          source_ids: Record<string, string> | null;
        }>) {
          const bioguideId = row.source_ids?.["congress_gov"];
          if (bioguideId) {
            processedMembers.push({ officialId: row.id, bioguideId });
          }
        }
      }
    } catch (err) {
      console.error(`  Unexpected error inserting batch:`, err);
      skipped += batch.length;
    }
  };

  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    if (!member) continue;

    const { firstName, lastName, fullName } = parseMemberName(member.name);
    const party = mapParty(member.partyName);
    // chamber is absent on some API responses; fall back to last term's chamber
    const chamber =
      member.chamber ??
      member.terms?.item?.slice(-1)[0]?.chamber ??
      "";
    const isSenator = chamber.toLowerCase().includes("senate");

    // Resolve jurisdiction: fall back to federal for DC, territories, etc.
    const jurisdictionId = stateIds.get(member.state) ?? federalId;
    const governingBodyId = isSenator ? senateId : houseId;

    // FIX-1487 (T1–T4): term_start is the first day of the member's unbroken
    // service in this chamber, from the congress-legislators feed; term_end is
    // a Representative's feed end and a senator's null. With no feed dates an
    // update sends neither column, and an insert falls back to Jan 3 of
    // Congress.gov's year-only startYear with a null end (termPayload).
    const termItems = member.terms?.item ?? [];
    const startYear = termItems[termItems.length - 1]?.startYear;
    const existingId = existingMap.get(member.bioguideId);
    const termDates = sittingTermDates(member.bioguideId, isSenator ? "sen" : "rep", termFeeds.index);
    tallySitting(termTally, `${member.bioguideId} ${fullName}`, termDates, existingId ? "update" : "insert");

    const officialData: OfficialInsert = {
      full_name: fullName,
      first_name: firstName,
      last_name: lastName,
      role_title: isSenator ? "Senator" : "Representative",
      governing_body_id: governingBodyId,
      jurisdiction_id: jurisdictionId,
      // mapParty returns values that match the DB enum — cast is safe
      party: party as OfficialInsert["party"],
      district_name:
        member.district != null ? `District ${member.district}` : null,
      photo_url: member.depiction?.imageUrl ?? null,
      ...termPayload(termDates, existingId ? "update" : "insert", startYear),
      is_active: true,
      // FIX-409: keep tier in lockstep with is_active. A member present in the
      // feed is, by definition, a sitting elected official — so restore
      // tier='elected' on every upsert. Without this, a member who previously
      // fell out of the feed (flipped to is_active=false, tier='former' by the
      // reconciliation pass) and later returned would be re-activated to
      // is_active=true but stay stuck at tier='former'. Only ever applied to
      // current congress members, so it can never mislabel a candidate row.
      tier: "elected",
      is_verified: false,
      website_url: `https://www.congress.gov/member/${member.bioguideId}`,
      source_ids: { congress_gov: member.bioguideId },
      metadata: {},
    };

    if (existingId) {
      // FIX-755: omit source_ids from the UPDATE payload. `.update()` replaces
      // the whole jsonb, and this row was matched BY source_ids->>congress_gov,
      // so re-sending `{ congress_gov }` adds nothing while wholesale-stripping
      // every key other writers merged in — promotion's fec_candidate_id
      // (FIX-248) and fec_bulk's weball fec_id persist. That nightly strip made
      // every cn{yy} ingest re-insert ~278 candidate rows for sitting members,
      // and the next nightly re-promote them (~2h of FK rewrites, new UUIDs for
      // most of Congress every week). Insert path below still sets it.
      //
      // FIX-758: same rule for metadata. This pipeline owns NO metadata keys
      // (the payload is literally `{}`), yet sending it wiped keys other
      // writers merged in — link_federal_reps_to_districts()'s
      // district_jurisdiction_id (FIX-217) vanished for all 437 House reps
      // nightly. Any jsonb column an update doesn't own is omitted, never
      // replaced. Insert path below still sets both.
      const updateData = { ...officialData };
      delete updateData.source_ids;
      delete updateData.metadata;
      try {
        const { error } = await db
          .from("officials")
          .update(updateData)
          .eq("id", existingId);

        if (error) {
          console.error(
            `  Error updating official ${member.bioguideId}:`,
            error
          );
          skipped++;
        } else {
          updated++;
          // FIX-403: track for the post-loop xsr write.
          processedMembers.push({
            officialId: existingId,
            bioguideId: member.bioguideId,
          });
        }
      } catch (err) {
        console.error(
          `  Unexpected error updating official ${member.bioguideId}:`,
          err
        );
        skipped++;
      }
    } else {
      // Queue for batch insert
      insertBatch.push(officialData);

      // Flush every 50
      if (insertBatch.length >= 50) {
        await flushInserts();
      }
    }
  }

  // Flush any remaining inserts
  await flushInserts();

  console.info(`Inserted ${inserted}, Updated ${updated} officials`);
  if (skipped > 0) {
    console.info(`Skipped ${skipped} officials due to errors`);
  }
  console.info(termDatesLine(termTally));

  // FIX-403: dual-write external_source_refs for every processed member,
  // then materialize primary_source on the affected officials. Runs BEFORE
  // promote-candidates so its FK-rewrite step (which covers external_*)
  // remaps any xsr bindings whose officials get collapsed in the same run.
  if (processedMembers.length > 0) {
    const nowIso = new Date().toISOString();
    let xsrFailed = 0;
    for (let i = 0; i < processedMembers.length; i += XSR_CHUNK) {
      const chunk = processedMembers.slice(i, i + XSR_CHUNK);
      const payload = chunk.map((m) => ({
        source:       "congress_gov",
        external_id:  m.bioguideId,
        entity_type:  "official",
        entity_id:    m.officialId,
        source_url:   `https://www.congress.gov/member/${m.bioguideId}`,
        last_seen_at: nowIso,
        metadata:     {},
      }));
      const { error } = await db
        .from("external_source_refs")
        .upsert(payload, { onConflict: "source,external_id" });
      if (error) {
        console.error(
          `  [xsr] external_source_refs chunk ${i}-${i + chunk.length} failed: ${error.message}`
        );
        xsrFailed += chunk.length;
      }
    }
    if (xsrFailed > 0) {
      console.info(`  [xsr] ${xsrFailed} bindings failed to upsert (non-fatal)`);
    }

    await refreshPrimarySourceDirect(
      "official",
      processedMembers.map((m) => m.officialId),
    );
  }

  // FIX-248: unify (Senator|Representative, Candidate for X) pairs that
  // resolve to the same person. Non-fatal — a failure here doesn't void the
  // upstream ingest. The resolver band-aid (sections.ts subtitle filter)
  // stays in place as defense-in-depth.
  //
  // FIX-1189: the dataset is read only under CIVITICS_PROMOTION_DATASET_KEY=1.
  // cc-486: it is also what confirms a pair, and a pair found by name alone is
  // held. What happened to each goes on this run's sync row, below. (FIX-758's
  // rule is about `officials.metadata`, which this step still never writes.)
  let promotions: PromotionsBlock;
  try {
    promotions = promotionsBlock(await runCandidateToElectedPromotion({ db, datasetKey: isPromotionDatasetKeyEnabled() }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`  promote-candidates step failed (non-fatal): ${msg}`);
    promotions = promotionsFailedBlock(msg);
  }

  // FIX-409: deactivate members who fell out of the Congress.gov feed —
  // flip them is_active=false, tier='former'. Guarded by a roster-completeness
  // floor (decision #5): a truncated/failed fetch must never mass-deactivate.
  // Non-fatal — a failure here doesn't void the upstream ingest. The normal
  // in-loop path already re-activated every present member, so a returning
  // member is is_active=true again and won't be flagged here.
  try {
    const feedBioguideIds = new Set<string>();
    for (const m of members) {
      if (m?.bioguideId) feedBioguideIds.add(m.bioguideId);
    }
    await runReconcileFormerMembers({
      db,
      feedBioguideIds,
      feedMemberCount: members.length,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`  reconcile-former-members step failed (non-fatal): ${msg}`);
  }

  // FIX-1487 (T5): a departed member's term dates — every inactive bioguide
  // row, after the reconcile step so tonight's departures are among them. Only
  // a row whose dates differ is written. Non-fatal, like its neighbours.
  let departed: DepartedResult | null = null;
  try {
    departed = await runDepartedTermDates({ db, index: termFeeds.index, today: runDay });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`  departed-term-dates step failed (non-fatal): ${msg}`);
    departed = {
      mode: "failed", reason: msg.slice(0, 240), read: 0, counts: null, written: 0, write_failed: 0,
      future_end_held: [], not_in_feed: [], no_chamber_term: [],
    };
  }

    const estimatedMb = +(((inserted + updated) * 350) / 1024 / 1024).toFixed(2);
    await completeSync(logId, {
      inserted,
      updated,
      failed: skipped,
      estimatedMb,
      // FIX-1487 (T4): the run's one term-dates block on its sync row.
      // cc-486 (M5): and what became of every candidate → member pair.
      metadata: { ...termDatesMetadata(termTally, departed), promotions },
    });

    return { inserted, updated, skipped };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await failSync(logId, msg);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Standalone entry point
// ---------------------------------------------------------------------------

if (require.main === module) {
  const apiKey = process.env["CONGRESS_API_KEY"];
  if (!apiKey) {
    console.error(
      "Error: CONGRESS_API_KEY environment variable is not set.\n" +
        "Add it to .env.local and re-run."
    );
    process.exit(1);
  }

  // When run standalone we need jurisdiction/governing body IDs.
  // Import and run the jurisdiction seed first.
  const { seedJurisdictions, seedGoverningBodies } = require("../../jurisdictions/us-states");
  const db = createAdminClient();

  (async () => {
    try {
      const { federalId, stateIds } = await seedJurisdictions(db);
      const { senateId, houseId } = await seedGoverningBodies(db, federalId);

      const result = await runOfficialsPipeline({
        apiKey,
        stateIds,
        senateId,
        houseId,
        federalId,
      });

      console.info("Officials pipeline complete:", result);
      process.exit(0);
    } catch (err) {
      console.error("Fatal error:", err);
      process.exit(1);
    }
  })();
}
