/**
 * USASpending writer — shared by the bulk archive pipeline.
 *
 * Tables written:
 *   public.financial_entities         corporation recipients (dedup via
 *                                     external_source_refs source='usaspending_recipient')
 *   public.external_source_refs       one row per recipient canonical name
 *   public.financial_relationships    one row per award (contract/grant),
 *                                     holding the award's TOTAL to date
 *                                     (FIX-1298, ./amount.ts); dedup via the
 *                                     FULL usaspending_award_id unique index
 *                                     (migration 20260424000000)
 *
 * A row says what it is: metadata.amount_basis (`running_total`, `sum` or
 * `award_record`) and metadata.as_of (the latest action's date, also
 * occurred_at). A contract row without amount_basis is one of two things: the
 * repair has not reached it and it holds one payment, or its award IS one payment
 * and the row was right already, so it was left alone (cc-499,
 * `right_unlabelled`). A grant row without it was not reached.
 *
 * All writes go through a direct session-pooler `pg.Client` (FIX-586) with the
 * SESSION statement_timeout raised past the 8s PostgREST role cap — the same
 * pattern lib/direct-pg-upsert.ts established for the FEC indiv stage (FIX-462).
 * Pre-FIX-586 these went through `createAdminClient().upsert()` / `.select()`
 * and died with `canceling statement due to statement timeout` on prod's large
 * financial_relationships / financial_entities tables — the 2026-06-14
 * enrichment-phase saw ~100 consecutive chunk timeouts then a fatal on the
 * recipient-ref lookup read, killing both the contracts and assistance runs.
 * The caller (index.ts) opens one withDirectClient per part and passes the
 * connected client to applyAwards.
 *
 * Recipient dedup strategy:
 *   USASpending awards do not carry a clean single external recipient key
 *   (UEI isn't in the standard award fields). The only practical handle is
 *   the recipient_name, normalised via canonicalizeEntityName. We store the
 *   canonical name in external_source_refs under source='usaspending_recipient'
 *   so multiple awards to the same recipient share one financial_entity row.
 *
 *   Why not UNIQUE(canonical_name, entity_type) directly: the FEC rewrite
 *   dropped that constraint because distinct FEC committees can normalise to
 *   the same name and must stay distinct. external_source_refs is the
 *   designed-for dedup primary and already has UNIQUE(source, external_id).
 */

import type { Client } from "pg";
import { bulkUpsert } from "../../lib/direct-pg-upsert";
import { canonicalizeEntityName } from "../fec-bulk/writer";
import type { AmountBasis } from "./amount";
import type { UndoEntry, UndoSink } from "./undo";

// Rows per financial_entities insert chunk. With the direct-pg path (no 8s role
// cap) the bound is Postgres's 65535 bind-param limit, not round-trip cost;
// 1000 keeps a wide margin (a single flush carries ≤1000 new recipients).
const ENTITY_CHUNK_SIZE = 1000;

// ---------------------------------------------------------------------------
// Recipient resolution
// ---------------------------------------------------------------------------

export interface RecipientInput {
  /** Source-cased recipient name from USASpending (pre-truncated ≤500 chars). */
  displayName: string;
}

export interface RecipientResolution {
  /** Map from canonical recipient name → financial_entities.id. */
  byCanonical: Map<string, string>;
  inserted: number;
  failed: number;
}

/**
 * Given a list of recipient display names, returns a map from canonical name
 * to the corresponding financial_entities UUID. Existing recipients are
 * looked up via external_source_refs; new ones are inserted in batch and
 * registered under source='usaspending_recipient'.
 *
 * Runs entirely on the passed direct-pg `client` (raised session timeout). The
 * `= ANY($1)` lookup has no URL-length limit, so the pre-FIX-586 100-name
 * LOOKUP_CHUNK_SIZE chunking is gone — one query resolves the whole flush.
 */
export async function resolveRecipients(
  client: Client,
  recipients: RecipientInput[],
): Promise<RecipientResolution> {
  const out: RecipientResolution = {
    byCanonical: new Map(),
    inserted: 0,
    failed: 0,
  };

  if (recipients.length === 0) return out;

  // Deduplicate the incoming recipient list by canonical name; keep the
  // first display_name we see as the canonical display.
  const canonicalToDisplay = new Map<string, string>();
  for (const r of recipients) {
    const canonical = canonicalizeEntityName(r.displayName);
    if (!canonical) continue;
    if (!canonicalToDisplay.has(canonical)) {
      canonicalToDisplay.set(canonical, r.displayName.trim().slice(0, 500));
    }
  }

  const canonicals = [...canonicalToDisplay.keys()];
  if (canonicals.length === 0) return out;

  // ── Step 1: batch-lookup existing refs in one query (no URL limit on the
  // direct path). FIX-545: a skipped/failed lookup chunk re-inserts every
  // recipient in it as a duplicate corporation row, so this MUST fail loud —
  // an exception here aborts the flush (the caller surfaces it) rather than
  // silently treating known recipients as new.
  const lookup = await client.query<{ external_id: string; entity_id: string }>(
    `SELECT external_id, entity_id
       FROM public.external_source_refs
      WHERE source = 'usaspending_recipient'
        AND entity_type = 'financial_entity'
        AND external_id = ANY($1::text[])`,
    [canonicals],
  );
  for (const row of lookup.rows) {
    out.byCanonical.set(row.external_id, row.entity_id);
  }

  // ── Step 2: determine which canonicals are new and need inserting
  const newCanonicals = canonicals.filter((c) => !out.byCanonical.has(c));
  if (newCanonicals.length === 0) return out;

  // ── Step 3: batch-insert financial_entities for new corporations, RETURNING
  // id + canonical_name so we map by name (robust — does not rely on multi-row
  // VALUES preserving RETURNING order).
  const newIds: string[] = [];
  for (let i = 0; i < newCanonicals.length; i += ENTITY_CHUNK_SIZE) {
    const chunk = newCanonicals.slice(i, i + ENTITY_CHUNK_SIZE);

    const tuples: string[] = [];
    const params: unknown[] = [];
    let p = 1;
    for (const canonical of chunk) {
      // canonical_name, display_name, entity_type, total_donated_cents,
      // total_received_cents, metadata
      tuples.push(`($${p++}, $${p++}, 'corporation', 0, 0, $${p++}::jsonb)`);
      params.push(
        canonical,
        canonicalToDisplay.get(canonical) ?? canonical,
        JSON.stringify({ source: "usaspending" }),
      );
    }

    let insertedRows: { id: string; canonical_name: string }[];
    try {
      const res = await client.query<{ id: string; canonical_name: string }>(
        `INSERT INTO public.financial_entities
           (canonical_name, display_name, entity_type, total_donated_cents, total_received_cents, metadata)
         VALUES ${tuples.join(", ")}
         RETURNING id, canonical_name`,
        params,
      );
      insertedRows = res.rows;
    } catch (err) {
      console.error(
        `    usaspending writer: financial_entities insert chunk ${i}-${i + chunk.length} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      out.failed += chunk.length;
      continue;
    }

    const refRows: unknown[][] = [];
    for (const row of insertedRows) {
      out.byCanonical.set(row.canonical_name, row.id);
      newIds.push(row.id);
      refRows.push([
        "usaspending_recipient",
        row.canonical_name,
        "financial_entity",
        row.id,
        { display_name: canonicalToDisplay.get(row.canonical_name) ?? row.canonical_name },
      ]);
    }
    out.inserted += refRows.length;

    // ── Step 4: register external_source_refs for the new entities.
    // DO NOTHING on conflict (source, external_id) — matches the pre-FIX-586
    // ignoreDuplicates in case another run raced us.
    if (refRows.length > 0) {
      await bulkUpsert(client, {
        table: "external_source_refs",
        columns: ["source", "external_id", "entity_type", "entity_id", "metadata"],
        conflictColumns: ["source", "external_id"],
        updateColumns: [], // DO NOTHING
        jsonbColumns: ["metadata"],
        label: "usaspending source_refs",
        rows: refRows,
      });
    }
  }

  // ── Step 5 (FIX-397 + FIX-586): refresh primary_source on the newly-bound
  // financial_entities via the SAME direct client, so it runs under the raised
  // session timeout instead of the 8s PostgREST role cap that timed it out on
  // prod (the n=90484 `[primary-source] refresh failed` line on 2026-06-14).
  // Advisory — the nightly rebuild_all_primary_sources() safety net covers drift.
  if (newIds.length > 0) {
    try {
      await client.query(`SELECT public.refresh_primary_source_for_entities($1, $2::uuid[])`, [
        "financial_entity",
        newIds,
      ]);
    } catch (err) {
      console.warn(
        `  [primary-source] refresh failed (financial_entity, n=${newIds.length}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Award relationship upsert
// ---------------------------------------------------------------------------

/** One award, as the reduction left it. */
export interface AwardInput {
  agencyId: string;
  recipientName: string;
  relationshipType: "contract" | "grant";
  /** The award's total to date. May be zero or less. */
  amountCents: number;
  amountBasis: AmountBasis;
  /** The file held the award's whole history (contracts); always true for grants. */
  checked: boolean;
  /** contracts: the award is one base transaction and this is its amount (amount.ts onlyBase). */
  onlyBase?: boolean;
  /** The latest action's date, YYYY-MM-DD. Also the row's occurred_at. */
  asOf: string;
  /**
   * The day an earlier file of this run put the total at zero or less. Such an
   * award was not added, so nothing stored says it (load.ts settledAtZero).
   */
  zeroOn?: string | null;
  usaspendingAwardId: string;
  naicsCode: string | null;
  cfdaNumber: string | null;
}

export type AwardDecision =
  | "write"
  /** Stored with a later as_of: an older file never overwrites a newer answer. */
  | "left_newer"
  /** Stored at the sum of a whole history, and this file has the same day without it. */
  | "left_sum"
  /** Stored at USASpending's own record, and this run has no new reading of it. */
  | "left_record"
  /** Not stored, and the total is zero or less, here or on a later day in this run. */
  | "not_added"
  /** Not stored, and --only-stored was passed. */
  | "not_stored";

/**
 * What to do with one award, given what is stored (FIX-1298 B6, B7, B9). A
 * stored row with no `amount_basis` holds one payment: it is always overwritten.
 */
export function decideAward(
  stored: { basis: string | null; asOf: string | null } | undefined,
  input: Pick<AwardInput, "amountCents" | "amountBasis" | "checked" | "asOf" | "zeroOn">,
  onlyStored: boolean,
): AwardDecision {
  if (!stored) {
    if (onlyStored) return "not_stored";
    return input.amountCents <= 0 || (input.zeroOn && input.zeroOn > input.asOf) ? "not_added" : "write";
  }
  if (stored.basis && stored.asOf) {
    if (stored.asOf > input.asOf) return "left_newer";
    if (stored.basis === "award_record" && input.amountBasis !== "award_record") return "left_record";
    if (stored.asOf === input.asOf && stored.basis === "sum" && input.amountBasis === "running_total" && !input.checked) {
      return "left_sum";
    }
  }
  return "write";
}

export interface ApplyResult {
  sent: number;
  /** Of those sent, the awards that were not stored. */
  added: number;
  /** Rows the server inserted or rewrote. */
  changed: number;
  /** Stored exactly so already: not sent. */
  unchanged: number;
  leftNewer: number;
  leftSum: number;
  leftRecord: number;
  /** One payment, right already, no label: left alone (A1, cc-499). */
  rightUnlabelled: number;
  notAdded: number;
  notStored: number;
  failed: number;
}

interface StoredRow {
  usaspending_award_id: string;
  relationship_type: string;
  from_type: string;
  from_id: string;
  to_type: string;
  to_id: string;
  amount_cents: string | null;
  occurred_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  source_url: string | null;
  metadata: Record<string, unknown>;
  /** The same as Postgres prints it, for the undo file. */
  metadata_text: string;
}

export const FR_COLUMNS = [
  "relationship_type",
  "from_type",
  "from_id",
  "to_type",
  "to_id",
  "amount_cents",
  "occurred_at",
  "started_at",
  "ended_at",
  "usaspending_award_id",
  "source_url",
  "metadata",
];

function relationshipRow(input: AwardInput, recipientEntityId: string): unknown[] {
  return [
    input.relationshipType,
    "agency",
    input.agencyId,
    "financial_entity",
    recipientEntityId,
    input.amountCents,
    input.asOf,
    null, // started_at
    null, // ended_at
    input.usaspendingAwardId,
    `https://www.usaspending.gov/award/${encodeURIComponent(input.usaspendingAwardId)}/`,
    {
      source: "usaspending",
      ...(input.naicsCode ? { naics_code: input.naicsCode } : {}),
      ...(input.cfdaNumber ? { cfda_number: input.cfdaNumber } : {}),
      amount_basis: input.amountBasis,
      as_of: input.asOf,
    },
  ];
}

const flat = (v: unknown): string =>
  v !== null && typeof v === "object"
    ? JSON.stringify(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v === null || v === undefined ? "" : String(v);

function sameAsStored(row: unknown[], stored: StoredRow, columns: readonly string[] = FR_COLUMNS): boolean {
  return columns.every((c) => flat(row[FR_COLUMNS.indexOf(c)]) === flat(stored[c as keyof StoredRow]));
}

/** What has to be right for a one-payment award's row to be left without a label. */
const RIGHT_COLUMNS = ["relationship_type", "from_type", "from_id", "to_type", "to_id", "amount_cents", "occurred_at"];

const asText = (v: unknown): string | null =>
  v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v);

function undoEntry(row: unknown[], stored: StoredRow | undefined): UndoEntry {
  return {
    k: String(row[FR_COLUMNS.indexOf("usaspending_award_id")]),
    ...(stored && {
      was: FR_COLUMNS.map((c) => asText(c === "metadata" ? stored.metadata_text : stored[c as keyof StoredRow])),
    }),
    now: row.map(asText),
  };
}

/**
 * One batch of awards into financial_relationships.
 *
 * What is stored is read first, and only what has to change is sent: a row the
 * server is told to skip is still locked, dirtied and logged (FIX-1008), and on
 * a yearly file nine rows in ten are right already. Recipients are resolved for
 * the awards that may be written only, so an award we leave out never creates
 * one.
 *
 * With `undo`, what is about to be overwritten or added is on disk before the
 * statement goes; if it cannot be, this throws and nothing of the batch is sent.
 */
export async function applyAwards(
  client: Client,
  batch: AwardInput[],
  opts: { onlyStored: boolean; undo?: UndoSink | null },
): Promise<ApplyResult> {
  const out: ApplyResult = {
    sent: 0, added: 0, changed: 0, unchanged: 0, leftNewer: 0, leftSum: 0, leftRecord: 0, rightUnlabelled: 0,
    notAdded: 0, notStored: 0, failed: 0,
  };
  if (batch.length === 0) return out;

  const found = await client.query<StoredRow>(
    `SELECT usaspending_award_id, relationship_type::text, from_type, from_id::text, to_type, to_id::text,
            amount_cents::text, occurred_at::text, started_at::text, ended_at::text, source_url, metadata,
            metadata::text AS metadata_text
       FROM public.financial_relationships
      WHERE usaspending_award_id = ANY($1::text[])`,
    [batch.map((b) => b.usaspendingAwardId)],
  );
  const stored = new Map(found.rows.map((r) => [r.usaspending_award_id, r]));

  const write: AwardInput[] = [];
  for (const input of batch) {
    const s = stored.get(input.usaspendingAwardId);
    const decision = decideAward(
      s && { basis: (s.metadata?.["amount_basis"] as string) ?? null, asOf: (s.metadata?.["as_of"] as string) ?? null },
      input,
      opts.onlyStored,
    );
    if (decision === "write") write.push(input);
    else if (decision === "left_newer") out.leftNewer++;
    else if (decision === "left_sum") out.leftSum++;
    else if (decision === "left_record") out.leftRecord++;
    else if (decision === "not_added") out.notAdded++;
    else out.notStored++;
  }

  const { byCanonical } = await resolveRecipients(client, write.map((w) => ({ displayName: w.recipientName })));
  const rows: unknown[][] = [];
  const undo: UndoEntry[] = [];
  for (const input of write) {
    const recipientId = byCanonical.get(canonicalizeEntityName(input.recipientName));
    if (!recipientId) { out.failed++; continue; }
    const row = relationshipRow(input, recipientId);
    const s = stored.get(input.usaspendingAwardId);
    if (s && sameAsStored(row, s)) { out.unchanged++; continue; }
    if (s && input.onlyBase && !s.metadata?.["amount_basis"] && sameAsStored(row, s, RIGHT_COLUMNS)) {
      out.rightUnlabelled++;
      continue;
    }
    if (!s) out.added++;
    rows.push(row);
    undo.push(undoEntry(row, s));
  }
  if (rows.length === 0) return out;
  opts.undo?.append(undo);

  // Dedup is on the FULL unique index on usaspending_award_id (migration
  // 20260424000000 — changed from partial to enable ON CONFLICT batches). The
  // key is the AWARD's, not a transaction's; the reduction holds each once.
  //
  // skipUnchangedRows stays (FIX-1274): the predicate covers exactly the SET
  // columns, so a row that changed between the read above and this write is
  // still compared by the server.
  const { upserted, failed, changed } = await bulkUpsert(client, {
    table: "financial_relationships",
    columns: FR_COLUMNS,
    conflictColumns: ["usaspending_award_id"],
    skipUnchangedRows: true,
    jsonbColumns: ["metadata"],
    label: "usaspending financial_relationships",
    rows,
  });
  out.sent = upserted;
  out.changed = changed;
  out.failed += failed;
  return out;
}
