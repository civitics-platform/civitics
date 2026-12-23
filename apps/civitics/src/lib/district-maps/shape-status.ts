/**
 * What a shape on a map is, when it could be several things (cc-455, K5).
 *
 * Selected wins over yours, yours over a search's lit and dim. The paints are
 * MapCanvas's; this is only the order.
 */
export type ShapeStatus = "base" | "lit" | "dim" | "yours" | "selected";

export interface ShapeMarks {
  selected?: string | null;
  /** the viewer's own district(s) */
  yours?: ReadonlySet<string> | null;
  /** the shapes a search lit; null when no search narrows the map */
  lit?: ReadonlySet<string> | null;
}

export function shapeStatus(g: string, { selected, yours, lit }: ShapeMarks): ShapeStatus {
  if (selected != null && g === selected) return "selected";
  if (yours?.has(g)) return "yours";
  if (lit) return lit.has(g) ? "lit" : "dim";
  return "base";
}
