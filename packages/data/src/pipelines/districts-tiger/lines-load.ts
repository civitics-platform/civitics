/**
 * FIX-1568 (cc-506) — load one Congress's district lines for named states.
 *
 * Nine states elected their 120th delegation on new lines. Their districts keep
 * their rows: Texas's 35th is the same `jurisdictions` row with another shape,
 * so every grant, comment, follow and baked map that names the row still does.
 * This writes `boundary_geometry`, `centroid` and two labels in `metadata`
 * (`tiger_year`, `cd_session`), and nothing else: a district whose id, name,
 * short name, parent or `district_id` would change is refused, and so is the
 * run. The legislative passes, the floterials and the linker (index.ts) do not
 * run with it.
 *
 *   data:districts -- --congress 120 --states al,ca --plan <tsv>          the plan; writes no row
 *   data:districts -- --congress 120 --states al,ca --plan <tsv> --apply  the load
 *   data:districts -- --congress 120 --states al,ca --plan <tsv> --check  which lines the rows hold now
 *   --files <dir>   read the Census zips from a folder instead of downloading them
 *
 * `--congress 119` over the same states is the way back, with a plan of its own.
 *
 * FIX-1572 (cc-510) — the same for one chamber of the state legislatures:
 *
 *   data:districts -- --chamber upper --states mi --plan <tsv> [--apply | --check]
 *
 * reads TIGER 2026's `sldu` (`lower`: `sldl`); `--year 2024` is the way back.
 * The two labels are then `tiger_year` and `legislative_session_year`. A run
 * takes `--congress` or `--chamber`, never both.
 *
 * THE PLAN is one line per row: the md5 of the shape it holds and of the one it
 * gets, its area before and after, and the share of its old area it keeps. The
 * apply writes only what the plan lists: a stored shape or a Census file that
 * differs from the plan's by one byte is refused. So a plan built and rehearsed
 * on the clone is good on prod, whose rows the clone's were restored from, and
 * is refused there if they are not the same rows. Off the clone it must be
 * committed, unedited.
 *
 * THE APPLY is one transaction, through `upsert_district_jurisdiction` (the one
 * writer of a district's shape and its centroid). It reads every row back
 * before it commits. Then `VACUUM (ANALYZE)` on the table. It runs under the
 * supervised session's claim, which scripts/district-lines-prod.ts takes: the
 * prod command (`data:districts:lines:prod`).
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "pg";
import * as unzipper from "unzipper";
import { buildDbUrl } from "../../lib/heavy-rebuild";
import { dbIdentity, isLocalIdentity, manifestComment } from "../../scripts/promote-former-members";
import { readManifest, type Manifest } from "../../scripts/remediation-manifest";
import { gitRefusal } from "../../scripts/senate-out-of-term";
import { STATE_DATA } from "../../jurisdictions/us-states";
import {
  CHAMBER_YEARS, chamberLinesOf, linesFileName, linesLabel, linesName, linesOf, linesUrl, readLinesShapefile, rowsChamber,
  type DistrictLine, type Lines, type StateRef,
} from "./congress-lines";

export const PLAN_FORMAT = "district-lines/1";

// ── arguments ────────────────────────────────────────────────────────────────

export interface LinesArgs {
  mode: "plan" | "apply" | "check";
  lines: Lines;
  states: StateRef[];
  plan: string;
  files: string | null;
  allowProd: boolean;
}

export function parseLinesArgs(argv: readonly string[]): LinesArgs | { error: string } {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") continue;
    if (["--congress", "--chamber", "--year", "--states", "--plan", "--files"].includes(a)) {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return { error: `${a} needs a value` };
      values.set(a, v);
    } else if (["--apply", "--check", "--allow-prod"].includes(a)) flags.add(a);
    else return { error: `unknown argument: ${a}` };
  }
  if (flags.has("--apply") && flags.has("--check")) return { error: "--apply and --check are two modes; pick one" };
  const chamber = values.get("--chamber");
  if (chamber !== undefined && values.has("--congress")) return { error: "--congress and --chamber are two kinds of lines; pick one" };
  if (chamber !== undefined && chamber !== "upper" && chamber !== "lower") return { error: "--chamber is upper or lower" };
  if (chamber === undefined && values.has("--year")) return { error: "--year goes with --chamber; a Congress's year is the table's" };
  const congress = Number(values.get("--congress") ?? NaN);
  if (chamber === undefined && !Number.isInteger(congress)) return { error: "--congress needs a Congress, such as 120 (or --chamber upper|lower)" };
  let lines: Lines;
  try {
    lines = chamber !== undefined ? chamberLinesOf(chamber, values.get("--year") ?? CHAMBER_YEARS[CHAMBER_YEARS.length - 1]!) : linesOf(congress);
  } catch (err) {
    return { error: (err as Error).message };
  }
  const codes = [...new Set((values.get("--states") ?? "").toUpperCase().split(",").map((s) => s.trim()).filter(Boolean))].sort();
  if (codes.length === 0) return { error: "--states needs postal codes, such as al,ca" };
  const states: StateRef[] = [];
  for (const code of codes) {
    const s = STATE_DATA.find((x) => x.abbr === code);
    if (!s) return { error: `--states: ${code} is not a state` };
    states.push(s);
  }
  const plan = values.get("--plan");
  if (!plan) return { error: "--plan needs a file: the plan is written there, and --apply and --check read it" };
  return {
    mode: flags.has("--apply") ? "apply" : flags.has("--check") ? "check" : "plan",
    lines, states, plan,
    files: values.get("--files") ?? null,
    allowProd: flags.has("--allow-prod"),
  };
}

// ── the rows and the plan ────────────────────────────────────────────────────

/** A stored district row, without its shape. */
export interface StoredDistrict {
  id: string;
  parent_id: string;
  /** The parent's postal code: the row's state. */
  state: string;
  name: string;
  short_name: string | null;
  fips_code: string | null;
  geoid: string;
  metadata: Record<string, unknown>;
  md5: string;
}

const LABELS = ["tiger_year", "cd_session", "legislative_session_year"];

/**
 * Every way the file's districts and the stored rows are not the same
 * districts. Empty means each file district is one stored row and only the
 * shape and the two labels would change.
 */
export function identityRefusals(stored: readonly StoredDistrict[], file: readonly DistrictLine[]): string[] {
  const out: string[] = [];
  const byGeoid = new Map<string, StoredDistrict>();
  for (const s of stored) {
    if (byGeoid.has(s.geoid)) out.push(`${s.geoid}: two rows hold this GEOID`);
    byGeoid.set(s.geoid, s);
  }
  const seen = new Set<string>();
  for (const d of file) {
    if (seen.has(d.geoid)) out.push(`${d.geoid}: twice in the Census file`);
    seen.add(d.geoid);
    const s = byGeoid.get(d.geoid);
    if (!s) {
      out.push(`${d.geoid} ${d.name}: no row holds it`);
      continue;
    }
    const differs = (what: string, was: unknown, is: unknown): void => {
      if (was !== is) out.push(`${d.geoid} ${s.name}: ${what} would change from ${JSON.stringify(was)} to ${JSON.stringify(is)}`);
    };
    differs("name", s.name, d.name);
    differs("short name", s.short_name, d.shortName);
    differs("state", s.state, d.state.abbr);
    differs("fips code", s.fips_code, d.state.fips);
    for (const k of [...new Set([...Object.keys(s.metadata), ...Object.keys(d.metadata)])].sort()) {
      if (!LABELS.includes(k)) differs(`metadata.${k}`, s.metadata[k], d.metadata[k]);
    }
  }
  for (const s of stored) if (!seen.has(s.geoid)) out.push(`${s.geoid} ${s.name}: not in the Census file`);
  return out;
}

type LabelColumn = "congress" | "session_year";
type PlanColumn = "geoid" | "id" | "name" | "old_year" | "old_md5" | "old_km2" | "new_year" | "new_md5" | "new_km2" | "kept_share";
export type PlanRow = Record<PlanColumn, string> & Partial<Record<`${"old" | "new"}_${LabelColumn}`, string>>;

/** The plan's name for the label beside the year: a Congress's plan says `congress`, a chamber's `session_year`. */
const labelColumn = (lines: Lines): LabelColumn => ("congress" in lines ? "congress" : "session_year");

export function planColumns(lines: Lines): Array<keyof PlanRow> {
  const label = labelColumn(lines);
  return ["geoid", "id", "name", "old_year", `old_${label}`, "old_md5", "old_km2", "new_year", `new_${label}`, "new_md5", "new_km2", "kept_share"];
}

/** The header lines that say which lines a plan is for, and that its reader checks. */
const planLines = (lines: Lines): Array<[string, string]> =>
  "congress" in lines ? [["congress", String(lines.congress)]] : [["chamber", lines.chamber], ["year", lines.year]];

const planTitle = (lines: Lines): string =>
  "congress" in lines ? `The ${lines.congress}th Congress's district lines` : `TIGER ${lines.year}'s state ${lines.chamber === "upper" ? "senate" : "house"} district lines`;

export interface SourceFile {
  state: string;
  file: string;
  bytes: number;
  sha256: string;
}

export function renderPlan(args: Pick<LinesArgs, "lines" | "states">, db: string, builtAt: string, sources: readonly SourceFile[], rows: readonly PlanRow[]): string {
  const columns = planColumns(args.lines);
  return [
    `# ${planTitle(args.lines)} — packages/data/src/pipelines/districts-tiger/lines-load.ts (${"congress" in args.lines ? "FIX-1568" : "FIX-1572"})`,
    `# format: ${PLAN_FORMAT}`,
    ...planLines(args.lines).map(([k, v]) => `# ${k}: ${v}`),
    `# states: ${args.states.map((s) => s.abbr).join(",")}`,
    `# rows: ${rows.length}`,
    `# db: ${db}`,
    `# built_at: ${builtAt}`,
    ...sources.map((s) => `# source ${s.state}: ${s.file} ${s.bytes} bytes sha256 ${s.sha256}`),
    "# md5 is of ST_AsEWKB(boundary_geometry); km2 is on the spheroid; kept_share is the part of the old shape's area inside the new one.",
    columns.join("\t"),
    ...rows.map((r) => columns.map((c) => r[c] ?? "").join("\t")),
  ].join("\n") + "\n";
}

/** Why a plan file is not this run's, or null. */
export function planRefusal(m: Manifest, args: Pick<LinesArgs, "lines" | "states">): string | null {
  const says = (key: string, want: string): string | null => {
    const got = manifestComment(m, key);
    return got === want ? null : `plan ${m.path}: ${key} is ${got ?? "missing"}, this run's is ${want}`;
  };
  const missing = planColumns(args.lines).filter((c) => !m.header.includes(c));
  const whose = planLines(args.lines).map(([k, v]) => says(k, v)).find((r) => r !== null) ?? null;
  return says("format", PLAN_FORMAT) ?? whose ?? says("states", args.states.map((s) => s.abbr).join(",")) ??
    (missing.length ? `plan ${m.path} lacks column(s) ${missing.join(", ")}` : says("rows", String(m.rows.length)));
}

/** Where the stored rows stand against the plan: on its old shapes, on its new ones, or on neither. */
export function planStanding(plan: readonly PlanRow[], stored: readonly StoredDistrict[]): { old: number; new: number; refusals: string[] } {
  const on = (s: StoredDistrict, md5: string, year: string, congress: string | undefined, session: string | undefined): boolean =>
    s.md5 === md5 && s.metadata["tiger_year"] === year && s.metadata["cd_session"] === congress && s.metadata["legislative_session_year"] === session;
  const byGeoid = new Map(stored.map((s) => [s.geoid, s]));
  const out = { old: 0, new: 0, refusals: [] as string[] };
  for (const p of plan) {
    const s = byGeoid.get(p.geoid);
    if (!s) out.refusals.push(`${p.geoid} ${p.name}: no row holds it`);
    else if (s.id !== p.id || s.name !== p.name) out.refusals.push(`${p.geoid}: the row is ${s.id} ${s.name}, the plan's is ${p.id} ${p.name}`);
    else if (on(s, p.new_md5, p.new_year, p.new_congress, p.new_session_year)) out.new++;
    else if (on(s, p.old_md5, p.old_year, p.old_congress, p.old_session_year)) out.old++;
    else out.refusals.push(`${p.geoid} ${p.name}: its shape is neither the plan's old one nor its new one`);
  }
  for (const s of stored) if (!plan.some((p) => p.geoid === s.geoid)) out.refusals.push(`${s.geoid} ${s.name}: a row the plan does not list`);
  return out;
}

// ── the Census files ─────────────────────────────────────────────────────────

async function readStateFile(args: LinesArgs, state: StateRef, tmp: string): Promise<{ source: SourceFile; districts: DistrictLine[] }> {
  const file = linesFileName(args.lines, state.fips);
  let zip: Buffer;
  if (args.files) zip = fs.readFileSync(path.join(args.files, file));
  else {
    const url = linesUrl(args.lines, state.fips);
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`);
    zip = Buffer.from(await res.arrayBuffer());
  }
  let shp = "";
  let dbf = "";
  for (const entry of (await unzipper.Open.buffer(zip)).files) {
    const base = path.basename(entry.path);
    if (!/\.(shp|dbf|cpg)$/i.test(base)) continue;
    const out = path.join(tmp, base);
    fs.writeFileSync(out, await entry.buffer());
    if (/\.shp$/i.test(base)) shp = out;
    else if (/\.dbf$/i.test(base)) dbf = out;
  }
  if (!shp || !dbf) throw new Error(`${file}: no .shp and .dbf inside`);
  const { districts } = await readLinesShapefile(shp, dbf, args.lines);
  const stray = districts.filter((d) => d.state.abbr !== state.abbr);
  if (stray.length) throw new Error(`${file}: holds ${stray[0]!.name}, not ${state.name}'s`);
  return { source: { state: state.abbr, file, bytes: zip.length, sha256: createHash("sha256").update(zip).digest("hex") }, districts };
}

async function readFiles(args: LinesArgs): Promise<{ sources: SourceFile[]; districts: DistrictLine[] }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "district-lines-"));
  try {
    const read = await Promise.all(args.states.map((s) => readStateFile(args, s, tmp)));
    return { sources: read.map((r) => r.source), districts: read.flatMap((r) => r.districts).sort((a, b) => (a.geoid < b.geoid ? -1 : 1)) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ── the database ─────────────────────────────────────────────────────────────

/** The rows one run is about: congressional, or one legislative chamber's. */
const chamberRows = (param: number): string => `j.type = 'district' AND j.metadata->>'chamber' = $${param}`;

export const STORED_SQL = `
SELECT j.id::text, j.parent_id::text, p.short_name AS state, j.name, j.short_name, j.fips_code, j.census_geoid AS geoid, j.metadata,
       md5(ST_AsEWKB(j.boundary_geometry)) AS md5
  FROM public.jurisdictions j JOIN public.jurisdictions p ON p.id = j.parent_id
 WHERE ${chamberRows(2)} AND p.short_name = ANY($1::text[])
 ORDER BY j.census_geoid`;

/** The shape as `upsert_district_jurisdiction` stores it, against the row's own. */
const COMPARE_SQL = `
WITH n AS (SELECT ST_Multi(ST_GeomFromGeoJSON($2))::geometry(MultiPolygon, 4326) AS g)
SELECT md5(ST_AsEWKB(n.g)) AS new_md5, ST_IsValid(n.g) AS valid,
       round((ST_Area(j.boundary_geometry::geography) / 1e6)::numeric, 1)::text AS old_km2,
       round((ST_Area(n.g::geography) / 1e6)::numeric, 1)::text AS new_km2,
       round((ST_Area(ST_Intersection(j.boundary_geometry, n.g)) / ST_Area(j.boundary_geometry))::numeric, 4)::text AS kept_share
  FROM public.jurisdictions j, n WHERE j.id = $1::uuid`;

const STAGED_MD5_SQL = `SELECT geoid, md5(ST_AsEWKB(ST_Multi(ST_GeomFromGeoJSON(geojson))::geometry(MultiPolygon, 4326))) AS md5 FROM pg_temp.district_lines`;

/**
 * Every column but the shape, the centroid, the labels and `updated_at` (the
 * table's trigger stamps it), over every congressional row; for a legislative
 * chamber, over the run's states ($3): the 1,942 upper rows take 15 s, and it
 * is read twice while the rows are locked.
 */
const REST_SQL = `
SELECT count(*)::int AS n,
       md5(string_agg((to_jsonb(j) - 'boundary_geometry' - 'centroid' - 'updated_at' - 'metadata')::text || (j.metadata - $1::text[])::text, ',' ORDER BY j.id)) AS md5
  FROM public.jurisdictions j WHERE ${chamberRows(2)} AND ($3::text[] IS NULL OR j.metadata->>'state_abbr' = ANY($3))`;

const BAD_SHAPES_SQL = `
SELECT j.census_geoid AS geoid FROM public.jurisdictions j
 WHERE j.id = ANY($1::uuid[]) AND NOT (ST_IsValid(j.boundary_geometry) AND ST_Contains(j.boundary_geometry, j.centroid))`;

type Db = Pick<Client, "query">;

const readStored = async (c: Db, args: LinesArgs, lock = false): Promise<StoredDistrict[]> =>
  (await c.query<StoredDistrict>(STORED_SQL + (lock ? " FOR UPDATE OF j" : ""), [args.states.map((s) => s.abbr), rowsChamber(args.lines)])).rows;

function printRefusals(refusals: readonly string[]): void {
  console.error(`✗ REFUSED — ${refusals.length} reason(s). Nothing was written.`);
  for (const r of refusals) console.error(`    ${r}`);
}

async function runPlan(args: LinesArgs, c: Client, identity: string): Promise<number> {
  const { sources, districts } = await readFiles(args);
  await c.query("SET statement_timeout = '120s'");
  await c.query("BEGIN READ ONLY");
  const stored = await readStored(c, args);
  const refusals = identityRefusals(stored, districts);
  const rows: PlanRow[] = [];
  const byGeoid = new Map(stored.map((s) => [s.geoid, s]));
  const label = linesLabel(args.lines);
  const column = labelColumn(args.lines);
  if (refusals.length === 0) {
    for (const d of districts) {
      const s = byGeoid.get(d.geoid)!;
      const r = (await c.query<{ new_md5: string; valid: boolean; old_km2: string; new_km2: string; kept_share: string }>(COMPARE_SQL, [s.id, JSON.stringify(d.geometry)])).rows[0]!;
      if (!r.valid) refusals.push(`${d.geoid} ${d.name}: the Census shape is not valid`);
      rows.push({
        geoid: d.geoid, id: s.id, name: s.name,
        old_year: String(s.metadata["tiger_year"] ?? ""), [`old_${column}`]: String(s.metadata[label.key] ?? ""), old_md5: s.md5, old_km2: r.old_km2,
        new_year: args.lines.year, [`new_${column}`]: label.value, new_md5: r.new_md5, new_km2: r.new_km2, kept_share: r.kept_share,
      });
    }
  }
  await c.query("ROLLBACK");
  if (refusals.length > 0) {
    printRefusals(refusals);
    return 1;
  }
  fs.mkdirSync(path.dirname(path.resolve(args.plan)), { recursive: true });
  fs.writeFileSync(args.plan, renderPlan(args, identity, new Date().toISOString(), sources, rows));
  for (const st of args.states) {
    const mine = rows.filter((r) => r.geoid.startsWith(st.fips));
    const shares = mine.map((r) => Number(r.kept_share)).sort((a, b) => a - b);
    console.info(`  ${st.abbr}: ${String(mine.length).padStart(2)} rows, ${mine.filter((r) => r.old_md5 !== r.new_md5).length} shapes differ; ` +
      `share of the old area kept: least ${shares[0]}, median ${shares[Math.floor(shares.length / 2)]}, under 0.99 at ${shares.filter((x) => x < 0.99).length}`);
  }
  console.info(`  plan: ${args.plan} (${rows.length} rows). No row was written.`);
  return 0;
}

const standingLine = (args: LinesArgs, s: { old: number; new: number; refusals: string[] }): string =>
  `  ${s.new} on ${"congress" in args.lines ? `the ${args.lines.congress}th's lines` : linesName(args.lines)}, ${s.old} on the plan's old ones, ${s.refusals.length} on neither`;

async function runCheck(args: LinesArgs, c: Client, plan: PlanRow[]): Promise<number> {
  const s = planStanding(plan, await readStored(c, args));
  console.info(standingLine(args, s));
  for (const r of s.refusals) console.error(`    ${r}`);
  return s.refusals.length === 0 && (s.old === 0 || s.new === 0) ? 0 : 1;
}

/**
 * The shapes, sent to a temporary table before the transaction opens: tens of
 * megabytes over a home line, which would otherwise hold the rows' locks for
 * as long as they take. Returns the shapes that are not the plan's.
 */
export async function stageLines(c: Db, plan: readonly PlanRow[], districts: readonly DistrictLine[]): Promise<string[]> {
  await c.query("CREATE TEMP TABLE district_lines (geoid text PRIMARY KEY, geojson text NOT NULL)");
  for (const d of districts) await c.query("INSERT INTO pg_temp.district_lines VALUES ($1, $2)", [d.geoid, JSON.stringify(d.geometry)]);
  const staged = new Map((await c.query<{ geoid: string; md5: string }>(STAGED_MD5_SQL)).rows.map((r) => [r.geoid, r.md5]));
  return plan.filter((p) => staged.get(p.geoid) !== p.new_md5).map((p) => `${p.geoid} ${p.name}: the Census file's shape is not the plan's`);
}

/** The load, in the caller's transaction, from the staged shapes. Throws on anything that should roll it back. */
export async function writeLines(c: Db, args: LinesArgs, plan: readonly PlanRow[], districts: readonly DistrictLine[]): Promise<void> {
  const stored = await readStored(c, args, true);
  const refusals = [...identityRefusals(stored, districts), ...planStanding(plan, stored).refusals];
  if (refusals.length > 0) throw new Error(`the rows are not the plan's:\n    ${refusals.join("\n    ")}`);
  const rest = async (): Promise<{ n: number; md5: string }> => (await c.query<{ n: number; md5: string }>(REST_SQL, [LABELS, rowsChamber(args.lines), "congress" in args.lines ? null : args.states.map((s) => s.abbr)])).rows[0]!;
  const before = await rest();
  const planned = new Map(plan.map((p) => [p.geoid, p]));
  const parents = new Map(stored.map((s) => [s.geoid, s.parent_id]));
  for (const d of districts) {
    const p = planned.get(d.geoid)!;
    const { id } = (await c.query<{ id: string }>(
      `SELECT public.upsert_district_jurisdiction($1::uuid, $2, $3, $4, t.geoid, $7, $5::jsonb, t.geojson)::text AS id
         FROM pg_temp.district_lines t WHERE t.geoid = $6`,
      [parents.get(d.geoid), d.name, d.shortName, d.state.fips, JSON.stringify(d.metadata), d.geoid, rowsChamber(args.lines)],
    )).rows[0]!;
    if (id !== p.id) throw new Error(`${d.geoid} ${d.name}: the write went to ${id}, the plan's row is ${p.id}`);
  }
  const after = await rest();
  if (after.n !== before.n || after.md5 !== before.md5) throw new Error(`a column that must not change did: ${before.n} rows ${before.md5} → ${after.n} rows ${after.md5}`);
  const now = planStanding(plan, await readStored(c, args));
  if (now.new !== plan.length) throw new Error(`read back:${standingLine(args, now)}`);
  const bad = (await c.query<{ geoid: string }>(BAD_SHAPES_SQL, [plan.map((p) => p.id)])).rows;
  if (bad.length > 0) throw new Error(`not valid, or its centroid is outside it: ${bad.map((b) => b.geoid).join(", ")}`);
}

async function runApply(args: LinesArgs, c: Client, plan: PlanRow[], districts: readonly DistrictLine[]): Promise<number> {
  const standing = planStanding(plan, await readStored(c, args));
  if (standing.refusals.length > 0) {
    printRefusals(standing.refusals);
    return 1;
  }
  if (standing.old === 0) {
    console.info(`${standingLine(args, standing)}: nothing to write.`);
    return 0;
  }
  const s0 = Date.now();
  await c.query("SET statement_timeout = '120s'");
  const changed = await stageLines(c, plan, districts);
  if (changed.length > 0) {
    printRefusals(changed);
    return 1;
  }
  const mb = districts.reduce((n, d) => n + JSON.stringify(d.geometry).length, 0) / 1e6;
  console.info(`  staged: ${districts.length} shapes (${mb.toFixed(0)} MB), each the plan's, ${((Date.now() - s0) / 1000).toFixed(1)} s`);
  const t0 = Date.now();
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL statement_timeout = '60s'");
    await c.query("SET LOCAL lock_timeout = '5s'");
    await writeLines(c, args, plan, districts);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    printRefusals([err instanceof Error ? err.message : String(err)]);
    return 1;
  }
  console.info(`  loaded: ${plan.length} rows, one transaction, ${((Date.now() - t0) / 1000).toFixed(1)} s, committed ${new Date().toISOString()}`);
  const v0 = Date.now();
  await c.query("SET statement_timeout = '10min'");
  await c.query("VACUUM (ANALYZE) public.jurisdictions");
  console.info(`  vacuumed public.jurisdictions, ${((Date.now() - v0) / 1000).toFixed(1)} s`);
  return 0;
}

// ── the command ──────────────────────────────────────────────────────────────

/** Runs a write under the supervised session's claim (`claimForLines`). */
export type Claim = (dsn: string, run: () => Promise<void>) => Promise<void>;

/** Runs the command; returns its exit code. Every refusal that needs no write comes before the claim. */
export async function runLinesCli(argv: readonly string[], claim: Claim, dsn: string = buildDbUrl()): Promise<number> {
  const args = parseLinesArgs(argv);
  if ("error" in args) {
    console.error(`✗ ${args.error}`);
    return 2;
  }
  const identity = dbIdentity(dsn);
  const local = isLocalIdentity(identity);
  if (!local && !args.allowProd) {
    console.error(`✗ ${identity} is not the local clone; data:districts:lines:prod is the prod command.`);
    return 2;
  }
  console.info(`# ${planTitle(args.lines)} (${args.mode}) — ${args.states.map((s) => s.abbr).join(", ")} · ${identity}`);

  let plan: PlanRow[] = [];
  if (args.mode !== "plan") {
    if (!fs.existsSync(args.plan)) {
      printRefusals([`plan ${args.plan} does not exist`]);
      return 1;
    }
    const m = readManifest(args.plan);
    const refusal = planRefusal(m, args) ?? (local || args.mode === "check" ? null : gitRefusal(args.plan));
    if (refusal) {
      printRefusals([refusal]);
      return 1;
    }
    plan = m.rows as unknown as PlanRow[];
  }
  // The files are read before the claim: a slow or changed download holds nothing.
  const districts = args.mode === "apply" ? (await readFiles(args)).districts : [];

  let code = 1;
  const run = async (): Promise<void> => {
    const c = new Client({ connectionString: dsn, application_name: "district_lines" });
    await c.connect();
    try {
      await c.query("SET search_path TO public, extensions");
      code = args.mode === "plan" ? await runPlan(args, c, identity)
        : args.mode === "check" ? await runCheck(args, c, plan)
        : await runApply(args, c, plan, districts);
    } finally {
      await c.end();
    }
  };
  await (args.mode === "apply" ? claim(dsn, run) : run());
  return code;
}
