/**
 * The other rows a governor may already have (FIX-1551, cc-480 decision J): by
 * an id Wikidata gives, or by the same name. Read for the person linker's list;
 * nothing here writes.
 */

import { rowsOrThrow } from "@civitics/db";
import type { OtherRow } from "./plan";

/** Every FEC candidate id a row carries, whatever its standing there: a retired one still says who the row is. */
export function fecIdsOf(source_ids: Record<string, unknown>): string[] {
  const list = (k: string) => (Array.isArray(source_ids[k]) ? (source_ids[k] as unknown[]) : [source_ids[k]]);
  return ["fec_candidate_id", "fec_id", "merged_fec_candidate_id", "prior_fec_candidate_ids", "merged_fec_candidate_ids"]
    .flatMap(list).filter((v): v is string => typeof v === "string" && v !== "");
}

/** PostgREST's page. A read that fills it is not the whole answer. */
const PAGE = 1000;
const NAMES_AT_ONCE = 50;
const COLUMNS = "id, full_name, role_title, tier, is_active, source_ids, metadata, jurisdictions!jurisdiction_id(short_name)";

export interface Wanted { qids: string[]; bioguides: string[]; fecs: string[]; names: string[] }

/** The rows of other sources carrying one of the ids or one of the names (any case), once each. */
export async function otherRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, want: Wanted, ownSource: string, pass = "governors",
): Promise<OtherRow[]> {
  const in_ = (path: string, vs: string[]) => (vs.length === 0 ? [] : [`source_ids->>${path}.in.(${vs.join(",")})`]);
  const byId = [
    ...in_("wikidata_id", want.qids), ...in_("congress_gov", want.bioguides),
    ...["fec_candidate_id", "fec_id", "merged_fec_candidate_id"].flatMap((k) => in_(k, want.fecs)),
    ...["prior_fec_candidate_ids", "merged_fec_candidate_ids"].flatMap((k) => want.fecs.map((f) => `source_ids->${k}.cs."[\\"${f}\\"]"`)),
  ];
  const quoted = (n: string) => n.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const byName = want.names.map((n) => `full_name.ilike."${quoted(n)}"`);
  const asks = [byId, ...Array.from({ length: Math.ceil(byName.length / NAMES_AT_ONCE) }, (_, i) => byName.slice(i * NAMES_AT_ONCE, (i + 1) * NAMES_AT_ONCE))];

  const out = new Map<string, OtherRow>();
  for (const filters of asks.filter((f) => f.length > 0)) {
    const rows = rowsOrThrow(await db.from("officials").select(COLUMNS).or(filters.join(",")).order("id").limit(PAGE), `${pass} same-person rows`) as unknown as Array<
      Omit<OtherRow, "state" | "source"> & { metadata: { source?: string } | null; jurisdictions: { short_name: string | null } | null }>;
    if (rows.length === PAGE) throw new Error(`${pass} same-person rows: the read filled its page of ${PAGE}`);
    for (const { metadata, jurisdictions, source_ids, ...r } of rows) {
      const source = metadata?.source ?? null;
      if (source !== ownSource) out.set(r.id, { ...r, source_ids: source_ids ?? {}, source, state: jurisdictions?.short_name ?? null });
    }
  }
  return [...out.values()].sort((a, b) => a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id));
}
