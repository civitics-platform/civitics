/**
 * FIX-1521 (cc-431 G5) — a table its last dispatched vacuum left over its line.
 *
 * THE STAMP. dispatch_one_unit's reap
 * (supabase/migrations/20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql,
 * a migration since cc-435) writes pipeline_state
 * `vacuum_left:<job>` on every succeeded reap of a `dead_tuples` row:
 * `{at, job, rel, n_dead_tup, trigger, pct, line, over, relpages,
 * relallvisible, run_end, armed_jobname}`, `at` the reaped row's own
 * ticked_at, `over` = n_dead_tup >= line. A key whose `over` is true holds the
 * row to its floor, so the dispatcher no longer re-arms it every tick; this
 * says which table is sitting over its line after its own vacuum.
 *
 * THE CONDITION. `vacuum_left:<table>` (the key family in canary-keys.ts), tier
 * REPORT, for each key whose `over` is true and whose table has had no vacuum
 * of any kind (last_vacuum, last_autovacuum) since `at`. A later vacuum
 * supersedes the key: an autovacuum or a hand VACUUM releases the hold the
 * same way, and the next dispatched one's reap writes a new key. A clean key
 * (`over` false) is no finding. A value that does not parse is listed, never a
 * finding. No key at all (prod before the push) is no condition, so this is
 * inert on main until then.
 *
 * WHY REPORT. The dispatcher already holds the row; nothing is looping and
 * nothing is broken for a reader. What the finding names is a table whose
 * VACUUM leaves dead line pointers it will not clear (cc-430: under 2 % of its
 * pages, INDEX_CLEANUP AUTO skips the index pass, and ANALYZE counts what is
 * left as dead). That wants a look, not a page. The visibility-map collapse it
 * can lead to already escalates through `vm_degraded:<table>`.
 *
 * Severity is the stamp's n_dead_tup (monotone-worse for the FIX-1036
 * classifier; it moves little between runs, so a held table reads `unchanged`).
 *
 * Pure function over plain rows, like canary-box-health.ts, so it is
 * meaningful in CI, which has no Postgres. canary-check.ts makes the one read.
 */

export const VACUUM_LEFT_KEY_PREFIX = "vacuum_left:";

/** One pipeline_state row `vacuum_left:%`, joined to its table's stats row. */
export interface VacuumLeftRow {
  key: string;
  value: unknown;
  /** GREATEST(last_vacuum, last_autovacuum) of the table `value.rel` names, ISO; null = none, or no stats row. */
  last_vacuum_any: string | null;
}

export interface VacuumLeftFinding {
  /** The condition key's suffix: `rel` less a leading `public.`. */
  table: string;
  severity: number;
  detail: string;
}

export interface VacuumLeftCanary {
  findings: VacuumLeftFinding[];
  /** Keys read. */
  keys: number;
  /** Over-line keys a later vacuum superseded (no finding). */
  superseded: string[];
  /** Keys whose value does not parse (no finding). */
  malformed: string[];
  detail: string;
}

type Stamp = {
  at: string;
  atMs: number;
  rel: string;
  over: boolean;
  n: number;
  line: number;
  trigger: number | null;
  pages: number | null;
  allvis: number | null;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The stamp, or null when any field the finding needs is missing or the wrong type. */
function parse(value: unknown): Stamp | null {
  if (!isObj(value)) return null;
  const at = value["at"];
  const atMs = typeof at === "string" ? Date.parse(at) : NaN;
  const rel = value["rel"];
  const over = value["over"];
  const n = num(value["n_dead_tup"]);
  const line = num(value["line"]);
  if (typeof at !== "string" || Number.isNaN(atMs)) return null;
  if (typeof rel !== "string" || rel === "" || typeof over !== "boolean" || n === null || line === null) return null;
  return {
    at, atMs, rel, over, n, line,
    trigger: num(value["trigger"]),
    pages: num(value["relpages"]),
    allvis: num(value["relallvisible"]),
  };
}

export function classifyVacuumLeft(rows: readonly VacuumLeftRow[]): VacuumLeftCanary {
  const findings: VacuumLeftFinding[] = [];
  const superseded: string[] = [];
  const malformed: string[] = [];
  for (const r of rows) {
    const s = parse(r.value);
    if (s === null) {
      malformed.push(r.key);
      continue;
    }
    if (!s.over) continue;
    const lastMs = r.last_vacuum_any === null ? NaN : Date.parse(r.last_vacuum_any);
    if (!Number.isNaN(lastMs) && lastMs > s.atMs) {
      superseded.push(r.key);
      continue;
    }
    const table = s.rel.replace(/^public\./, "");
    findings.push({
      table,
      severity: s.n,
      detail:
        `${table}: ${s.n} dead after its vacuum at ${s.at}, line ${fmt(s.line)}, ` +
        `trigger ${s.trigger === null ? "?" : fmt(s.trigger)}; ` +
        `${s.allvis === null ? "?" : s.allvis}/${s.pages === null ? "?" : s.pages} all-visible`,
    });
  }
  const parts = [`${rows.length} key(s)`, `${findings.length} over its line`];
  if (superseded.length) parts.push(`${superseded.length} superseded by a later vacuum`);
  if (malformed.length) parts.push(`${malformed.length} unreadable (${malformed.join(", ")})`);
  return { findings, keys: rows.length, superseded, malformed, detail: parts.join(", ") };
}
