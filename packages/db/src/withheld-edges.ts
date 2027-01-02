/**
 * FIX-1470 — LittleSis edges that touch an official are withheld from every
 * public read until FIX-1469 re-derives the bindings behind them.
 *
 * The LittleSis matcher bound a LittleSis person to an official by surname,
 * and cc-342 counted at least 31,354 of 41,443 such bindings on the wrong
 * person (docs/audits/2026-11-28-name-keyed-resolvers-census.md §3c). The
 * external arm (rebuild_entity_connections_external) writes one
 * entity_connections row per binding's relationships with
 * evidence_source = 'external_relationships', so Rep. Jimmy Panetta's graph
 * carried Leon Panetta's CIA, Defense and Oracle positions. Nothing
 * re-derives a binding, so until the repair the site does not show them.
 *
 * The rule (cc-343 W1): an edge is withheld when its evidence_source is
 * 'external_relationships' AND either end is an official. An external edge
 * between two non-officials stays shown, though a name can stand behind it too:
 * LittleSis people are tied to FEC donors' rows by the name alone, and how many
 * of those ties are right is in docs/audits/2027-01-02-littlesis-ties.md
 * (cc-548). The rule keys on the source, not the type: agency-leadership also
 * writes `appointment`.
 *
 * Every `.from("entity_connections")` read under apps/civitics and
 * packages/db/src either calls withoutWithheldEdges() in its WHERE (before
 * any `.limit()`, so a cap counts only edges that will be shown — the
 * FIX-1433 lesson) or is classified in
 * apps/civitics/src/lib/withheld-edges-scan.allowlist.json; the scan test
 * beside it fails on a read that is neither.
 *
 * Three SQL readers carry the same rule in their bodies: find_entity_path (the
 * pathfinder, the snapshot) and get_group_connections (the sunburst's group
 * read) since FIX-1477 (cc-347), and official_is_content_bearing (whether an
 * official's page is indexed, and the sitemap's officials) since FIX-1577
 * (cc-511). WITHHELD_EDGE_SQL_PREDICATE below is that text, and a clone test
 * fails while the switch and the live bodies disagree.
 *
 * Restoring the edges after the repair (FIX-1471): set the switch to false
 * AND push scripts/fix1477-revert-withheld-edges-sql.sql and
 * scripts/fix1577-revert-content-bearing.sql, then deploy and take the line off
 * /about/sources. The constant alone fails the clone test.
 *
 * Pure (no imports), so the browser client, the server routes and the tsx
 * unit suites all load it.
 */

export const WITHHOLD_OFFICIAL_EXTERNAL_EDGES = true;

/** The evidence_source the LittleSis (and EDGAR) external arm writes. */
export const WITHHELD_EVIDENCE_SOURCE = "external_relationships";

/**
 * The PostgREST `or` filter that keeps every row isWithheldEdge() does not
 * withhold. `neq` is NULL on a NULL evidence_source, so `is.null` keeps that
 * row; from_type and to_type are NOT NULL. withheld-edges.test.ts proves it
 * agrees with isWithheldEdge() on every case.
 */
export const KEEP_SHOWN_EDGES_OR_FILTER = [
  "evidence_source.is.null",
  `evidence_source.neq.${WITHHELD_EVIDENCE_SOURCE}`,
  "and(from_type.neq.official,to_type.neq.official)",
].join(",");

/**
 * W1's SQL twin, verbatim as it stands in find_entity_path's four expansions
 * and get_group_connections' WHERE (20261201000000, FIX-1477), and in
 * official_is_content_bearing's (20261227004000, FIX-1577). evidence_source
 * is NOT NULL on prod and the clone (cc-347 read 1), so no IS DISTINCT FROM.
 * packages/data/src/__tests__/withheld-edges-sql.test.ts reads the live bodies.
 */
export const WITHHELD_EDGE_SQL_PREDICATE =
  "NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))";

/** True when the row is one W1 withholds (and the switch is on). */
export function isWithheldEdge(
  row: { evidence_source: string | null; from_type: string; to_type: string },
  enabled: boolean = WITHHOLD_OFFICIAL_EXTERNAL_EDGES,
): boolean {
  if (!enabled) return false;
  return (
    row.evidence_source === WITHHELD_EVIDENCE_SOURCE &&
    (row.from_type === "official" || row.to_type === "official")
  );
}

/**
 * Put the keep filter in a read's WHERE; returns the query unchanged when the
 * switch is off. A second `.or()` on one supabase-js query ANDs with the
 * first (each is its own `or=` parameter), so a read that already filters on
 * `.or(from_id…,to_id…)` keeps both.
 */
export function withoutWithheldEdges<Q extends { or(filters: string): Q }>(
  query: Q,
  enabled: boolean = WITHHOLD_OFFICIAL_EXTERNAL_EDGES,
): Q {
  return enabled ? query.or(KEEP_SHOWN_EDGES_OR_FILTER) : query;
}
