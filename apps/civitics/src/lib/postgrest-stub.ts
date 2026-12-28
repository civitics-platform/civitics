/**
 * PostgREST for the unit tests, as far as the directory's and the map's reads
 * go: `answers` applies the filters, the order and the range of the address it
 * is sent to a table held in memory, 1,000 rows at most. A filter that drops a
 * kind of row drops it here too. Imported by tests only.
 */

const valueAt = (row: unknown, column: string): string | null => {
  const [path, key] = column.split("->>") as [string, string?];
  let v: unknown = row;
  for (const part of path.split(".")) v = (v as Record<string, unknown> | null)?.[part];
  if (key) v = (v as Record<string, unknown> | null)?.[key];
  return v == null ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
};

/** jsonb `@>` for a flat object: each key of `part` is in `whole` with the same value. */
const contains = (whole: string, part: string): boolean => {
  const w = JSON.parse(whole) as Record<string, unknown>;
  return Object.entries(JSON.parse(part) as Record<string, unknown>).every(([k, v]) => w[k] === v);
};

/** SQL's three values: null is neither true nor false, so `not` of it is null and the row is dropped. */
function holds(v: string | null, test: string): boolean | null {
  if (test.startsWith("not.")) { const h = holds(v, test.slice(4)); return h === null ? null : !h; }
  if (test === "is.null") return v === null;
  if (v === null) return null;
  const [op, ...rest] = test.split("."), arg = rest.join(".");
  if (op === "eq") return v === arg;
  if (op === "neq") return v !== arg;
  if (op === "gt") return v > arg;
  if (op === "cs") return contains(v, arg);
  if (op === "in") return arg.slice(1, -1).split(",").includes(v);
  throw new Error(`not stubbed: ${test}`);
}

/** `metadata->>source.not.in.(a,b)` → the column, and the test on it. */
const TERM = /^(.+?)\.((?:not\.)?(?:eq|neq|in|is)\..+)$/;

export function answers<R>(table: readonly R[], url: URL): R[] {
  let rows = [...table];
  const p = url.searchParams;
  for (const [key, value] of p) {
    if (["select", "order", "offset", "limit"].includes(key)) continue;
    const tests = key === "or" ? value.slice(1, -1).split(/,(?![^(]*\))/).map((t) => TERM.exec(t)!.slice(1) as [string, string]) : [[key, value] as [string, string]];
    rows = rows.filter((r) => tests.some(([column, test]) => holds(valueAt(r, column), test) === true));
  }
  const keys = (p.get("order") ?? "").split(",").filter(Boolean).map((k) => k.replace(/\.asc$/, ""));
  rows.sort((a, b) => {
    for (const k of keys) {
      const x = valueAt(a, k), y = valueAt(b, k);
      if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
    }
    return 0;
  });
  const from = Number(p.get("offset") ?? 0);
  return rows.slice(from, from + Math.min(Number(p.get("limit") ?? 1000), 1000));
}
