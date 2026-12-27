/**
 * CourtListener writer — post-cutover, batched writes against public.
 *
 * Tables written:
 *   public.governing_bodies          one per federal court (type='judicial');
 *                                    resolved per-court since volume is 14
 *   public.officials                 federal judges; dedup via
 *                                    external_source_refs (source='courtlistener',
 *                                    entity_type='official'). Names, and until
 *                                    the Federal Judicial Center's pass has
 *                                    matched the row (`fjc_nid`), its dates and
 *                                    court. Never that a judge serves (cc-507)
 *   public.proposals                 court opinions (type='other',
 *                                    status='enacted')
 *   public.case_details              one per opinion (docket_number,
 *                                    court_name, case_name, filed_at, …)
 *   public.external_source_refs      (source='courtlistener',
 *                                    entity_type='proposal'|'official')
 *
 * All dedup goes through external_source_refs (UNIQUE(source, external_id)).
 * Migration 20260425000200 backfills refs for judges that pre-date the
 * cutover, so the writer's lookup finds them without schema change.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { isDeepStrictEqual } from "node:util";
import { refreshPrimarySourceDirect } from "../../lib/direct-pg-upsert";
import { resolveByKey, type LookupResult } from "../../lib/lookup-outcome";

type Db = any;

const CHUNK_SIZE = 500;
const LOOKUP_CHUNK_SIZE = 200;

/** CourtListener's court id → our body's name. Also the federal judges' pass's (../federal-judges). */
export const COURT_FULL_NAMES: Record<string, string> = {
  scotus: "Supreme Court of the United States",
  ca1:    "U.S. Court of Appeals for the First Circuit",
  ca2:    "U.S. Court of Appeals for the Second Circuit",
  ca3:    "U.S. Court of Appeals for the Third Circuit",
  ca4:    "U.S. Court of Appeals for the Fourth Circuit",
  ca5:    "U.S. Court of Appeals for the Fifth Circuit",
  ca6:    "U.S. Court of Appeals for the Sixth Circuit",
  ca7:    "U.S. Court of Appeals for the Seventh Circuit",
  ca8:    "U.S. Court of Appeals for the Eighth Circuit",
  ca9:    "U.S. Court of Appeals for the Ninth Circuit",
  ca10:   "U.S. Court of Appeals for the Tenth Circuit",
  ca11:   "U.S. Court of Appeals for the Eleventh Circuit",
  cadc:   "U.S. Court of Appeals for the D.C. Circuit",
  cafc:   "U.S. Court of Appeals for the Federal Circuit",
};

// ---------------------------------------------------------------------------
// Judicial governing bodies — find-or-create per court (volume 14)
// ---------------------------------------------------------------------------

export interface JudicialGovBodiesResult {
  /** courtlistener court id → governing_bodies.id */
  courtMap: Map<string, string>;
  /** Court ids resolved to nothing tonight (a failed lookup or insert); nothing was written for them. */
  failed: string[];
  inserted: number;
  duplicates: number;
}

/** Every governing_bodies row with this court's name in the federal jurisdiction, oldest first. */
async function lookupCourt(db: Db, name: string, federalId: string) {
  return resolveByKey(
    (await db
      .from("governing_bodies")
      .select("id, created_at")
      .eq("name", name)
      .eq("jurisdiction_id", federalId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })) as LookupResult<{ id: string; created_at: string | null }>,
  );
}

/**
 * FIX-1436: the court lookup reads every match. A failed lookup writes nothing
 * for that court (it used to read as "not found" and insert another row, and
 * with no unique key on (name, jurisdiction_id) the next run's `.maybeSingle()`
 * then errored on two rows and inserted again). The same name twice: the oldest
 * row wins and the rest are counted `duplicates`.
 */
export async function resolveJudicialGovBodies(
  db: Db,
  federalId: string,
  courtIds: string[],
): Promise<JudicialGovBodiesResult> {
  const courtMap = new Map<string, string>();
  const out: JudicialGovBodiesResult = { courtMap, failed: [], inserted: 0, duplicates: 0 };

  for (const courtId of courtIds) {
    const name = COURT_FULL_NAMES[courtId] ?? `Federal Court (${courtId})`;

    const existing = await lookupCourt(db, name, federalId);
    if (existing.kind === "failed") {
      console.error(`    courtlistener writer: gov_body ${courtId} lookup failed: ${existing.error} — skipped, no insert`);
      out.failed.push(courtId);
      continue;
    }
    if (existing.kind === "found") {
      if (existing.duplicates.length > 0) {
        out.duplicates += existing.duplicates.length;
        console.warn(
          `    courtlistener writer: gov_body ${courtId} has ${existing.duplicates.length + 1} rows named "${name}" — using the oldest ${existing.row.id}; duplicate(s) ${existing.duplicates.join(", ")} left for cleanup`,
        );
      }
      courtMap.set(courtId, existing.row.id);
      continue;
    }

    const { data: inserted, error } = await db
      .from("governing_bodies")
      .insert({
        name,
        short_name: courtId.toUpperCase(),
        type: "judicial",
        jurisdiction_id: federalId,
        is_active: true,
        metadata: { courtlistener_court_id: courtId },
      })
      .select("id")
      .single();

    if (error || !inserted) {
      // 23505 = concurrent-insert race; retry select
      if (error?.code === "23505") {
        const retry = await lookupCourt(db, name, federalId);
        if (retry.kind === "found") { courtMap.set(courtId, retry.row.id); continue; }
      }
      console.error(`    courtlistener writer: gov_body ${courtId}: ${error?.message}`);
      out.failed.push(courtId);
      continue;
    }

    out.inserted++;
    courtMap.set(courtId, inserted.id);
  }

  // FIX-477: external_source_refs coverage for judicial governing_bodies, so
  // the /institutions/[id] SourceBadge + attribution popover have an xsr row to
  // read. Covers BOTH paths — every court in courtMap (existing-row OR
  // fresh-insert) gets its row refreshed on every run (last_seen_at bump).
  // external_id is the real CourtListener court id (the FIX-477 backfill script
  // reads the identical value from metadata->>'courtlistener_court_id').
  // source_url stays null: no confidently-stable per-court public URL — null
  // beats a 404.
  if (courtMap.size > 0) {
    const gbRefRecords = [...courtMap.entries()].map(([courtId, gbId]) => ({
      source: "courtlistener",
      external_id: courtId,
      entity_type: "governing_body",
      entity_id: gbId,
      last_seen_at: new Date().toISOString(),
      metadata: {},
    }));
    // Merge-upsert (not ignoreDuplicates) so an existing court's last_seen_at is
    // refreshed on every run; entity_id stays the same value either way.
    const { error } = await db
      .from("external_source_refs")
      .upsert(gbRefRecords, { onConflict: "source,external_id" });
    if (error) {
      console.error(`    courtlistener writer: source_refs (governing_body): ${error.message}`);
    }
    await refreshPrimarySourceDirect("governing_body", [...courtMap.values()]);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Judges
// ---------------------------------------------------------------------------

export interface JudgeInput {
  courtlistenerPersonId: string;
  /** CourtListener's own link to the Federal Judicial Center: its `fjc_id`, the Center's older `jid`. */
  fjcJid: string | null;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  /** null: a court we keep no body for. */
  governingBodyId: string | null;
  jurisdictionId: string;
  termStart: string | null;
  termEnd: string | null;
  metadata: Record<string, unknown>;
}

export interface JudgeBatchResult {
  inserted: number;
  updated: number;
  /** Stored already as CourtListener has them: not written. */
  unchanged: number;
  failed: number;
}

/** The columns of a stored judge this writer reads before it writes one. */
interface StoredJudgeRow {
  id: string;
  is_active: boolean;
  source_ids: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  [column: string]: unknown;
}
const STORED_COLUMNS =
  "id, full_name, first_name, last_name, role_title, governing_body_id, jurisdiction_id, is_active, term_start, term_end, source_ids, metadata";

/** Without the keys that hold nothing: merged, one would blank what is stored. */
const held = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const idsOf = (input: JudgeInput): Record<string, unknown> => ({
  courtlistener_person_id: input.courtlistenerPersonId,
  ...(input.fjcJid === null ? {} : { fjc_jid: input.fjcJid }),
});

/**
 * What CourtListener says of a judge already stored (cc-507 H). `source_ids` and
 * `metadata` are merged, the incoming key winning: replaced whole, a PLUM id or
 * the Center's went at each weekly run (FIX-1566). A row the Center's pass has
 * matched keeps its `is_active`, dates, title and court; any other is never made
 * active, and stops when CourtListener has an end date.
 */
export function judgeUpdate(input: JudgeInput, stored: StoredJudgeRow): Record<string, unknown> {
  const names = {
    full_name: input.fullName, first_name: input.firstName, last_name: input.lastName,
    source_ids: { ...stored.source_ids, ...idsOf(input) },
  };
  if (stored.source_ids?.["fjc_nid"] !== undefined) return names;
  return {
    ...names,
    role_title: "Federal Judge",
    governing_body_id: input.governingBodyId,
    jurisdiction_id: input.jurisdictionId,
    is_active: stored.is_active && input.termEnd === null,
    term_start: input.termStart,
    term_end: input.termEnd,
    metadata: { ...stored.metadata, ...held(input.metadata) },
  };
}

/** A judge new to us. Not active: whether one serves is the Center's to say, and its pass runs next. */
function judgeInsert(input: JudgeInput): Record<string, unknown> {
  return {
    full_name: input.fullName,
    first_name: input.firstName,
    last_name: input.lastName,
    role_title: "Federal Judge",
    governing_body_id: input.governingBodyId,
    jurisdiction_id: input.jurisdictionId,
    is_active: false,
    tier: "former",
    is_verified: false,
    term_start: input.termStart,
    term_end: input.termEnd,
    source_ids: idsOf(input),
    metadata: held(input.metadata),
  };
}

export async function upsertJudgesBatch(
  db: Db,
  inputs: JudgeInput[],
): Promise<JudgeBatchResult> {
  const out: JudgeBatchResult = { inserted: 0, updated: 0, unchanged: 0, failed: 0 };
  if (inputs.length === 0) return out;

  // Client-side dedupe by personId (same judge can hold multiple positions
  // at the same court — the legacy loop skipped dupes via a seen-set).
  const byKey = new Map<string, JudgeInput>();
  for (const input of inputs) byKey.set(input.courtlistenerPersonId, input);
  const deduped = [...byKey.values()];

  // Lookup existing via external_source_refs, then the rows themselves. A
  // judge whose lookup failed is neither inserted (that made a second row) nor
  // written over (that lost the other sources' ids): the next run has them.
  const toUpdate: Array<{ stored: StoredJudgeRow; input: JudgeInput }> = [];
  const toInsert: JudgeInput[] = [];
  for (let i = 0; i < deduped.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = deduped.slice(i, i + LOOKUP_CHUNK_SIZE);
    const unread = (what: string, message: string): void => {
      console.error(`    courtlistener writer: judge ${what} ${i}-${i + chunk.length}: ${message}`);
      out.failed += chunk.length;
    };
    const refs = await db
      .from("external_source_refs")
      .select("entity_id, external_id")
      .eq("source", "courtlistener")
      .eq("entity_type", "official")
      .in("external_id", chunk.map((c) => c.courtlistenerPersonId));
    if (refs.error) { unread("lookup", refs.error.message); continue; }
    const rowOf = new Map(((refs.data ?? []) as Array<{ entity_id: string; external_id: string }>).map((r) => [r.external_id, r.entity_id]));

    const rows = rowOf.size === 0
      ? { data: [], error: null }
      : await db.from("officials").select(STORED_COLUMNS).in("id", [...rowOf.values()]);
    if (rows.error) { unread("rows read", rows.error.message); continue; }
    const storedOf = new Map(((rows.data ?? []) as StoredJudgeRow[]).map((r) => [r.id, r]));

    for (const input of chunk) {
      const id = rowOf.get(input.courtlistenerPersonId);
      const stored = id === undefined ? undefined : storedOf.get(id);
      if (id === undefined) toInsert.push(input);
      else if (stored) toUpdate.push({ stored, input });
      else {
        console.error(`    courtlistener writer: ${input.fullName} (${input.courtlistenerPersonId}): the ref names row ${id}, which is not there`);
        out.failed++;
      }
    }
  }

  const insertedIds: Array<string | null> = [];

  // ── Updates: one a row, of the changed columns only. An upsert needs every
  // NOT NULL column for its INSERT arm, the title among them.
  for (const { stored, input } of toUpdate) {
    const want = judgeUpdate(input, stored);
    const changed = Object.entries(want).filter(([column, value]) => !isDeepStrictEqual(stored[column], value));
    if (changed.length === 0) { out.unchanged++; continue; }
    const { error } = await db.from("officials").update(Object.fromEntries(changed)).eq("id", stored.id);
    if (error) {
      console.error(`    courtlistener writer: judge update ${stored.id}: ${error.message}`);
      out.failed++;
    } else {
      out.updated++;
    }
  }

  // ── Inserts + source_refs
  if (toInsert.length > 0) {
    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      const records = chunk.map(judgeInsert);
      const { data, error } = await db
        .from("officials")
        .insert(records)
        .select("id");
      if (error || !data) {
        console.error(`    courtlistener writer: judge insert ${i}-${i + chunk.length}: ${error?.message}`);
        out.failed += chunk.length;
        for (let k = 0; k < chunk.length; k++) insertedIds.push(null);
        continue;
      }
      for (const row of data as Array<{ id: string }>) insertedIds.push(row.id);
      out.inserted += data.length;
    }

    const refRecords = toInsert
      .map((input, idx) => {
        const entityId = insertedIds[idx];
        if (!entityId) return null;
        return {
          source: "courtlistener",
          external_id: input.courtlistenerPersonId,
          entity_type: "official",
          entity_id: entityId,
          metadata: { full_name: input.fullName },
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    for (let i = 0; i < refRecords.length; i += CHUNK_SIZE) {
      const chunk = refRecords.slice(i, i + CHUNK_SIZE);
      const { error } = await db
        .from("external_source_refs")
        .upsert(chunk, { onConflict: "source,external_id", ignoreDuplicates: true });
      if (error) {
        console.error(`    courtlistener writer: judge source_refs ${i}-${i + chunk.length}: ${error.message}`);
      }
    }
  }

  // FIX-404: refresh primary_source on judges whose xsr was just written
  // (insert path) or whose row was rewritten (update path).
  const refreshedIds = [
    ...insertedIds.filter((id): id is string => Boolean(id)),
    ...toUpdate.map((u) => u.stored.id),
  ];
  if (refreshedIds.length > 0) {
    await refreshPrimarySourceDirect("official", refreshedIds);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Court opinions
// ---------------------------------------------------------------------------

export interface OpinionInput {
  clusterId: string;
  caseName: string;
  dateFiled: string | null;
  courtId: string;
  opinionUrl: string;
  syllabus: string;
  scdbId: string | null;
  jurisdictionId: string;
}

export interface OpinionBatchResult {
  inserted: number;
  updated: number;
  failed: number;
}

function buildOpinionProposalRecord(input: OpinionInput): Record<string, unknown> {
  return {
    title: (input.caseName || `Opinion ${input.clusterId}`).slice(0, 500),
    type: "other",
    status: "enacted",
    jurisdiction_id: input.jurisdictionId,
    introduced_at: input.dateFiled,
    last_action_at: input.dateFiled,
    external_url: input.opinionUrl,
    full_text_url: input.opinionUrl,
    metadata: {
      court: input.courtId,
      source: "courtlistener",
      syllabus: input.syllabus.slice(0, 300),
      ...(input.scdbId ? { scdb_id: input.scdbId } : {}),
    },
  };
}

function buildCaseDetailsRecord(input: OpinionInput, proposalId: string): Record<string, unknown> {
  return {
    proposal_id: proposalId,
    docket_number: `CL-${input.clusterId}`,
    court_name: COURT_FULL_NAMES[input.courtId] ?? input.courtId,
    case_name: input.caseName || null,
    filed_at: input.dateFiled,
    courtlistener_id: input.clusterId,
  };
}

export async function upsertOpinionsBatch(
  db: Db,
  inputs: OpinionInput[],
): Promise<OpinionBatchResult> {
  const out: OpinionBatchResult = { inserted: 0, updated: 0, failed: 0 };
  if (inputs.length === 0) return out;

  // Client-side dedupe by clusterId
  const byKey = new Map<string, OpinionInput>();
  for (const input of inputs) byKey.set(input.clusterId, input);
  const deduped = [...byKey.values()];
  const ids = deduped.map((i) => i.clusterId);

  // Lookup existing via external_source_refs
  const existingMap = new Map<string, string>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + LOOKUP_CHUNK_SIZE);
    const { data, error } = await db
      .from("external_source_refs")
      .select("entity_id, external_id")
      .eq("source", "courtlistener")
      .eq("entity_type", "proposal")
      .in("external_id", chunk);
    if (error) {
      console.error(`    courtlistener writer: opinion lookup ${i}-${i + chunk.length}: ${error.message}`);
      continue;
    }
    for (const r of (data ?? []) as Array<{ entity_id: string; external_id: string }>) {
      existingMap.set(r.external_id, r.entity_id);
    }
  }

  const toUpdate: Array<{ id: string; input: OpinionInput }> = [];
  const toInsert: OpinionInput[] = [];
  for (const input of deduped) {
    const existingId = existingMap.get(input.clusterId);
    if (existingId) toUpdate.push({ id: existingId, input });
    else toInsert.push(input);
  }

  const insertedIds: Array<string | null> = [];

  // ── Updates (proposal + case_details)
  if (toUpdate.length > 0) {
    for (let i = 0; i < toUpdate.length; i += CHUNK_SIZE) {
      const chunk = toUpdate.slice(i, i + CHUNK_SIZE);
      const proposalRecords = chunk.map(({ id, input }) => ({
        id,
        ...buildOpinionProposalRecord(input),
      }));
      const { error } = await db
        .from("proposals")
        .upsert(proposalRecords, { onConflict: "id" });
      if (error) {
        console.error(`    courtlistener writer: opinion update ${i}-${i + chunk.length}: ${error.message}`);
        out.failed += chunk.length;
        continue;
      }
      out.updated += chunk.length;
    }

    // Also refresh case_details (onConflict on proposal_id PK)
    const caseRecords = toUpdate.map(({ id, input }) => buildCaseDetailsRecord(input, id));
    for (let i = 0; i < caseRecords.length; i += CHUNK_SIZE) {
      const chunk = caseRecords.slice(i, i + CHUNK_SIZE);
      const { error } = await db
        .from("case_details")
        .upsert(chunk, { onConflict: "proposal_id" });
      if (error) {
        console.error(`    courtlistener writer: case_details update ${i}-${i + chunk.length}: ${error.message}`);
      }
    }
  }

  // ── Inserts (proposals → case_details → source_refs)
  if (toInsert.length > 0) {
    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      const records = chunk.map(buildOpinionProposalRecord);
      const { data, error } = await db
        .from("proposals")
        .insert(records)
        .select("id");
      if (error || !data) {
        console.error(`    courtlistener writer: proposal insert ${i}-${i + chunk.length}: ${error?.message}`);
        out.failed += chunk.length;
        for (let k = 0; k < chunk.length; k++) insertedIds.push(null);
        continue;
      }
      for (const row of data as Array<{ id: string }>) insertedIds.push(row.id);
      out.inserted += data.length;
    }

    // case_details rows
    const caseRecords = toInsert
      .map((input, idx) => {
        const proposalId = insertedIds[idx];
        if (!proposalId) return null;
        return buildCaseDetailsRecord(input, proposalId);
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    for (let i = 0; i < caseRecords.length; i += CHUNK_SIZE) {
      const chunk = caseRecords.slice(i, i + CHUNK_SIZE);
      const { error } = await db
        .from("case_details")
        .upsert(chunk, { onConflict: "proposal_id" });
      if (error) {
        console.error(`    courtlistener writer: case_details insert ${i}-${i + chunk.length}: ${error.message}`);
      }
    }

    // external_source_refs
    const refRecords = toInsert
      .map((input, idx) => {
        const proposalId = insertedIds[idx];
        if (!proposalId) return null;
        return {
          source: "courtlistener",
          external_id: input.clusterId,
          entity_type: "proposal",
          entity_id: proposalId,
          source_url: input.opinionUrl,
          metadata: { court_id: input.courtId },
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    for (let i = 0; i < refRecords.length; i += CHUNK_SIZE) {
      const chunk = refRecords.slice(i, i + CHUNK_SIZE);
      const { error } = await db
        .from("external_source_refs")
        .upsert(chunk, { onConflict: "source,external_id", ignoreDuplicates: true });
      if (error) {
        console.error(`    courtlistener writer: opinion source_refs ${i}-${i + chunk.length}: ${error.message}`);
      }
    }
  }

  // FIX-404: refresh primary_source on opinions whose xsr was just written
  // (insert path) or whose proposal row was rewritten (update path).
  const refreshedIds = [
    ...insertedIds.filter((id): id is string => Boolean(id)),
    ...toUpdate.map((u) => u.id),
  ];
  if (refreshedIds.length > 0) {
    await refreshPrimarySourceDirect("proposal", refreshedIds);
  }

  return out;
}
