/**
 * cc-549 (FIX-1469) — the release of the ties LittleSis made by a name, and its
 * way back.
 *
 * 41,007 of the clone's ties put a LittleSis person on an official by the surname
 * and three letters of the first name. The release deletes them and every
 * LittleSis relationship on an official, and the next import writes again those an
 * id bears out. It also puts right what the ties left on the official's own row:
 * `primary_source`, which no refresh clears once its last tie is gone.
 *
 * Every row it deletes or changes is in a file on this machine before the first
 * write. No file, no write.
 *
 * Both functions run inside the caller's transaction, which has to be REPEATABLE
 * READ: what was kept is then exactly what is deleted, and a writer beside it
 * fails the release instead of slipping through. Run by
 * scripts/remediate-littlesis-ties.ts and scripts/restore-littlesis-ties.ts;
 * the steps on prod are in docs/OPERATIONS.md §LittleSis's repair.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Client } from "pg";
import { APPLY_SWITCH_KEY } from ".";

type Db = Pick<Client, "query">;

/** What the two work on. The clone test gives one of its own, so it touches no stored row. */
export interface Scope {
  source:    string;
  /** `pipeline_state` key of the two files' fingerprints: with it gone the next import cannot skip. */
  stateKey:  string;
  switchKey: string;
  /** Ties to an official without `metadata.by`: outside these the release refuses. 41,007 on the clone, 41,475 on prod. */
  minTies:   number;
  maxTies:   number;
}
export const LITTLESIS: Scope = { source: "littlesis", stateKey: "littlesis_state", switchKey: APPLY_SWITCH_KEY, minTies: 35_000, maxTies: 45_000 };

/** The tables both write, for the vacuum after the commit. */
export const WRITTEN_TABLES = ["external_source_refs", "external_relationships", "officials", "pipeline_state"] as const;

// ── What is kept ────────────────────────────────────────────────────────────

const KINDS = ["tie", "relationship", "official", "state"] as const;
type Kind = (typeof KINDS)[number];
/** Rows as the database prints them: `to_jsonb(row)::text`. Never parsed here, so no number or date is rounded. */
export type Kept = Record<Kind, string[]>;

const KEEP_SQL: Record<Kind, string> = {
  tie:          "SELECT to_jsonb(r)::text AS row FROM public.external_source_refs r WHERE r.source = $1 AND r.entity_type = 'official' AND NOT (r.metadata ? 'by') ORDER BY r.external_id",
  relationship: "SELECT to_jsonb(r)::text AS row FROM public.external_relationships r WHERE r.source = $1 AND (r.from_type = 'official' OR r.to_type = 'official') ORDER BY r.source_id",
  // Every official the source is stored on, not only those let go: one whose last tie went earlier is as wrong.
  official:     `SELECT jsonb_build_object('id', o.id, 'primary_source', o.primary_source, 'primary_source_url', o.primary_source_url,
                        'primary_source_last_seen_at', o.primary_source_last_seen_at)::text AS row
                   FROM public.officials o WHERE o.primary_source = $1 ORDER BY o.id`,
  state:        "SELECT to_jsonb(p)::text AS row FROM public.pipeline_state p WHERE p.key = $1",
};

/** What a release would delete or change, and the refusals. It writes nothing. */
export async function readKept(db: Db, scope: Scope = LITTLESIS): Promise<Kept> {
  await db.query("SET LOCAL TimeZone TO 'UTC'");
  const there = await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [scope.switchKey]);
  if (there.rows.length > 0) {
    throw new Error(`pipeline_state.${scope.switchKey} is there already (${JSON.stringify(there.rows[0].value)}): the release has run, or the switch was put on without it. Nothing was written`);
  }
  const kept = { tie: [], relationship: [], official: [], state: [] } as Kept;
  for (const kind of KINDS) {
    const res = await db.query(KEEP_SQL[kind], [kind === "state" ? scope.stateKey : scope.source]);
    kept[kind] = (res.rows as { row: string }[]).map((r) => r.row);
  }
  const n = kept.tie.length;
  if (n < scope.minTies || n > scope.maxTies) {
    throw new Error(`${n.toLocaleString("en-US")} ties to an official carry no metadata.by, and the release takes ${scope.minTies.toLocaleString("en-US")} to ${scope.maxTies.toLocaleString("en-US")}. Nothing was written`);
  }
  return kept;
}

// ── The file ────────────────────────────────────────────────────────────────

export const UNDO_DIR = path.join(os.homedir(), "civitics-undo", "littlesis");

export interface UndoHead { undo: 1; what: "littlesis-ties"; host: string; source: string; run: string; counts: Record<Kind, number> }

/**
 * One gzip file: the head, a row a line with its kind before a tab, and `end`. It
 * never overwrites one, and it is on the disk (fsync) when this returns.
 */
export function writeUndo(dir: string, host: string, source: string, kept: Kept, now = new Date()): string {
  const run = now.toISOString();
  const head: UndoHead = { undo: 1, what: "littlesis-ties", host, source, run, counts: Object.fromEntries(KINDS.map((k) => [k, kept[k].length])) as Record<Kind, number> };
  const file = path.join(dir, `${host.replace(/[^A-Za-z0-9.-]+/g, "_")}.${run.replace(/[-:]|\.\d+/g, "")}.undo.gz`);
  const lines = [JSON.stringify(head), ...KINDS.flatMap((k) => kept[k].map((row) => `${k}\t${row}`)), "end", ""];
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(file, "wx");
  try {
    const bytes = gzipSync(lines.join("\n"));
    for (let at = 0; at < bytes.length;) at += fs.writeSync(fd, bytes, at);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

/** The file whole, or a throw: one cut short, or of something else, is no way back. */
export function readUndo(file: string): { head: UndoHead; kept: Kept } {
  const lines = gunzipSync(fs.readFileSync(file)).toString("utf8").split("\n");
  const head = JSON.parse(lines[0]!) as UndoHead;
  if (head.undo !== 1 || head.what !== "littlesis-ties") throw new Error(`${file} is not a LittleSis release's file`);
  if (lines[lines.length - 1] !== "" || lines[lines.length - 2] !== "end") throw new Error(`${file} is cut short: it has no end`);
  const kept = { tie: [], relationship: [], official: [], state: [] } as Kept;
  for (const line of lines.slice(1, -2)) {
    const tab = line.indexOf("\t");
    const rows = kept[line.slice(0, tab) as Kind];
    if (!rows) throw new Error(`${file} has a line of no known kind`);
    rows.push(line.slice(tab + 1));
  }
  for (const k of KINDS) if (kept[k].length !== head.counts[k]) throw new Error(`${file} holds ${kept[k].length} of ${head.counts[k]} ${k} rows`);
  return { head, kept };
}

// ── The release ─────────────────────────────────────────────────────────────

export interface Released {
  ties: number; officialsLetGo: number; relationships: number;
  /** The officials whose stored source was LittleSis, by what it is now. */
  sources: Record<string, number>;
}

const one = async (db: Db, sql: string, params: unknown[]): Promise<number> => Number((await db.query(sql, params)).rows[0].n);

/** `kept` is readKept()'s, from this same transaction, and already in the file. */
export async function release(db: Db, kept: Kept, scope: Scope = LITTLESIS): Promise<Released> {
  const { source } = scope;
  const ids = kept.official.map((row) => (JSON.parse(row) as { id: string }).id);
  const gone = async (what: Kind, sql: string): Promise<void> => {
    const n = (await db.query(sql, [source])).rowCount;
    if (n !== kept[what].length) throw new Error(`${n} ${what} rows deleted, and the file keeps ${kept[what].length}`);
  };
  const officialsLetGo = new Set(kept.tie.map((row) => (JSON.parse(row) as { entity_id: string }).entity_id)).size;
  await gone("tie", "DELETE FROM public.external_source_refs WHERE source = $1 AND entity_type = 'official' AND NOT (metadata ? 'by')");
  await gone("relationship", "DELETE FROM public.external_relationships WHERE source = $1 AND (from_type = 'official' OR to_type = 'official')");

  // The refresh only writes a row that still has a tie, and puts the FEC on a candidate only where the column is NULL.
  await db.query(
    `UPDATE public.officials o SET primary_source = NULL, primary_source_url = NULL, primary_source_last_seen_at = NULL
      WHERE o.primary_source = $1 AND NOT EXISTS (
        SELECT 1 FROM public.external_source_refs r WHERE r.entity_type = 'official' AND r.entity_id = o.id AND r.source = $1)`, [source]);
  await db.query("SELECT public.refresh_primary_source_for_entities('official', $1::uuid[])", [ids]);

  await db.query("DELETE FROM public.pipeline_state WHERE key = $1", [scope.stateKey]);
  await db.query(`INSERT INTO public.pipeline_state (key, value) VALUES ($1, '{"enabled": true}'::jsonb)`, [scope.switchKey]);

  const left: [string, number][] = [
    ["ties to an official without metadata.by", await one(db, "SELECT count(*) AS n FROM public.external_source_refs WHERE source = $1 AND entity_type = 'official' AND NOT (metadata ? 'by')", [source])],
    ["relationships on an official", await one(db, "SELECT count(*) AS n FROM public.external_relationships WHERE source = $1 AND (from_type = 'official' OR to_type = 'official')", [source])],
    ["officials with the source and no tie", await one(db, `SELECT count(*) AS n FROM public.officials o WHERE o.primary_source = $1 AND NOT EXISTS (
        SELECT 1 FROM public.external_source_refs r WHERE r.entity_type = 'official' AND r.entity_id = o.id AND r.source = $1)`, [source])],
    ["fingerprint rows", await one(db, "SELECT count(*) AS n FROM public.pipeline_state WHERE key = $1", [scope.stateKey])],
    ["switches that do not read on", 1 - await one(db, `SELECT count(*) AS n FROM public.pipeline_state WHERE key = $1 AND value = '{"enabled": true}'::jsonb`, [scope.switchKey])],
  ];
  const wrong = left.filter(([, n]) => n !== 0);
  if (wrong.length > 0) throw new Error(`read-back: ${wrong.map(([what, n]) => `${n} ${what}`).join(", ")}`);

  const now = await db.query("SELECT coalesce(primary_source, 'none') AS source, count(*)::int AS n FROM public.officials WHERE id = ANY($1::uuid[]) GROUP BY 1 ORDER BY 2 DESC", [ids]);
  return { ties: kept.tie.length, officialsLetGo, relationships: kept.relationship.length, sources: Object.fromEntries((now.rows as { source: string; n: number }[]).map((r) => [r.source, r.n])) };
}

// ── The way back ────────────────────────────────────────────────────────────

const TABLES = { tie: ["external_source_refs", "source, external_id"], relationship: ["external_relationships", "source, source_id"], state: ["pipeline_state", "key"] } as const;
const CHUNK = 5000;

export interface Standing { asKept: number; changed: number; absent: number }

/** How the kept rows stand in the database now, kind by kind. */
export async function standing(db: Db, kept: Kept): Promise<Record<Kind, Standing>> {
  await db.query("SET LOCAL TimeZone TO 'UTC'");
  const out = {} as Record<Kind, Standing>;
  for (const kind of KINDS) {
    const sum: Standing = { asKept: 0, changed: 0, absent: 0 };
    const match = kind === "official" ? "t.id = (k.row->>'id')::uuid"
      : TABLES[kind][1].split(", ").map((c) => `t.${c} = k.row->>'${c}'`).join(" AND ");
    const table = kind === "official" ? "officials" : TABLES[kind][0];
    for (let i = 0; i < kept[kind].length; i += CHUNK) {
      // An official's row is compared on the three columns kept, the others on every column.
      const res = await db.query(
        `SELECT count(*) FILTER (WHERE t.found IS NULL)::int AS absent,
                count(*) FILTER (WHERE t.found AND t.row @> k.row AND (${kind === "official"} OR t.row = k.row))::int AS "asKept", count(*)::int AS n
           FROM (SELECT x::jsonb AS row FROM unnest($1::text[]) AS x) k
           LEFT JOIN LATERAL (SELECT true AS found, to_jsonb(t) AS row FROM public.${table} t WHERE ${match}) t ON true`, [kept[kind].slice(i, i + CHUNK)]);
      const r = res.rows[0] as { absent: number; asKept: number; n: number };
      sum.absent += r.absent; sum.asKept += r.asKept; sum.changed += r.n - r.absent - r.asKept;
    }
    out[kind] = sum;
  }
  return out;
}

/**
 * Every kept row as it was, over whatever stands under its key now; the switch and,
 * when there was none, the fingerprint out. What an import wrote since under other
 * keys stays: docs/OPERATIONS.md §LittleSis's repair says what that is.
 */
export async function restore(db: Db, kept: Kept, scope: Scope = LITTLESIS): Promise<void> {
  await db.query("SET LOCAL TimeZone TO 'UTC'");
  for (const kind of ["tie", "relationship", "state"] as const) {
    const [table, key] = TABLES[kind];
    if (kept[kind].length === 0) continue;
    const columns = Object.keys(JSON.parse(kept[kind][0]!) as object);
    for (const c of columns) if (!/^[a-z_]+$/.test(c)) throw new Error(`the file names a column ${JSON.stringify(c)}`);
    for (let i = 0; i < kept[kind].length; i += CHUNK) {
      await db.query(
        `INSERT INTO public.${table} (${columns.join(", ")})
         SELECT ${columns.map((c) => `r.${c}`).join(", ")} FROM unnest($1::text[]) AS x CROSS JOIN LATERAL jsonb_populate_record(NULL::public.${table}, x::jsonb) AS r
         ON CONFLICT (${key}) DO UPDATE SET ${columns.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`, [kept[kind].slice(i, i + CHUNK)]);
    }
  }
  await db.query(
    `UPDATE public.officials o SET primary_source = r.primary_source, primary_source_url = r.primary_source_url, primary_source_last_seen_at = r.primary_source_last_seen_at
       FROM unnest($1::text[]) AS x CROSS JOIN LATERAL jsonb_populate_record(NULL::public.officials, x::jsonb) AS r WHERE o.id = r.id`, [kept.official]);
  await db.query("DELETE FROM public.pipeline_state WHERE key = ANY($1::text[])", [[scope.switchKey, ...(kept.state.length === 0 ? [scope.stateKey] : [])]]);

  const now = await standing(db, kept);
  const off = KINDS.filter((k) => now[k].asKept !== kept[k].length);
  if (off.length > 0) throw new Error(`read-back: ${off.map((k) => `${kept[k].length - now[k].asKept} ${k} rows are not as the file has them`).join(", ")}`);
}
