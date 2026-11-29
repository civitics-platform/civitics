/**
 * FIX-1476 — the /graph entity handoff's id/type pairing, out of GraphPage's
 * mount effect so it is testable.
 *
 * `/graph?addEntityIds=a,b&addEntityTypes=official,agency` pairs ids with types
 * by index; an id with no type at its index is an `official`. A link with ids
 * and no `addEntityTypes` at all is the same rule with an empty types list: it
 * adds officials. Before, the decode returned early on a missing
 * `addEntityTypes` and the link loaded an empty graph with no word said.
 *
 * Returns null when there is nothing to hand off (no `addEntityIds`).
 */
export function pairHandoffEntities(
  rawIds: string | null,
  rawTypes: string | null,
  max: number,
): Array<{ id: string; type: string }> | null {
  if (!rawIds) return null;
  const ids = rawIds.split(",").map((s) => s.trim()).filter(Boolean);
  const types = (rawTypes ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return ids.slice(0, max).map((id, i) => ({ id, type: types[i] ?? "official" }));
}
