/**
 * FIX-1533 (cc-488 Item 4) — does a landing that sends only what changed leave the
 * table a whole one leaves, on a real drop? Two drops are landed twice over a
 * scratch database, the second whole and then changed-only, and every row is
 * compared. docs/audits/2026-12-28-fec-changed-only-rehearsal.md has the result.
 *
 *   T="pnpm --filter @civitics/data data:fec:landing-rehearsal --work <dir>"
 *   $T --step pair                       # the two drops, from <dir>/text
 *   $T --step base                       # the scratch database, the first drop landed whole
 *   $T --step land --arm whole
 *   $T --step land --arm changed
 *   $T --step land --arm killed          # exits 137 half way through the largest stage
 *   $T --step land --arm killed          # again: the second night
 *   $T --step compare --arm changed      # against `whole`; then --arm killed
 *   $T --step drop                       # every database it made
 *
 * <dir>/text is a kept aggregate of the real file, and <dir>/cm.txt FEC's
 * committees: `data:fec:latest-date --step fetch | inputs | stage --rule text`
 * leaves both.
 *
 * WHERE IT WRITES. Under --work, and in databases of its own on the local
 * Postgres, named `civitics_scratch_cc488_*`. It refuses any other host. It reads
 * the shared clone for the officials' FEC ids and the five tables' shape. No R2:
 * the bucket is a directory. The loader's writers, checkpoints, keeper, merge and
 * mode are the real ones, called in index.ts's order by landing-fixture.ts.
 *
 * THE SECOND DROP IS MADE, because FEC keeps only its latest file. `pair` takes
 * the real aggregate and alters one donor in 20, in each way the merge knows, and
 * moves, adds and drops recipients. A made pair is no measure of a Sunday's size;
 * it is a test that the two landings agree.
 */

import { execFileSync, spawn } from "child_process";
import * as crypto   from "crypto";
import * as fs       from "fs";
import * as path     from "path";
import * as readline from "readline";
import * as zlib     from "zlib";
import { once }      from "events";
import { Client }    from "pg";
import { createAdminClient } from "@civitics/db";
import { PROD_LIKE, bucketIn, landResult } from "../__tests__/lib/landing-fixture";
import { KEY_FIELD_SEP, openSortedGroups } from "../lib/external-sort";
import { createEmitSink, emitRunId, stampEmitRunsComplete } from "../pipelines/fec-bulk/emit-set";
import { buildMatchIndex, loadOfficials, parseCm24 } from "../pipelines/fec-bulk/index";
import { MIN_AGGREGATE_CENTS, openKeptAggregate } from "../pipelines/fec-bulk/indiv";
import { CHANGED_ONLY_SWITCH_KEY } from "../pipelines/fec-bulk/landing-mode";
import { keepLanded } from "../pipelines/fec-bulk/landing-record";
import { FEC_RUN_STATE_KEY, loadRunState, markStageComplete, type CursoredStage } from "../pipelines/fec-bulk/run-state";
import { fetchEntityIdsByCmteId, upsertPacEntitiesBatch } from "../pipelines/fec-bulk/writer";

const arg = (name: string): string | undefined => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const WORK = arg("work") ?? "";
const at = (...p: string[]): string => path.join(WORK, ...p);
const say = (s: string): void => console.info(s);
const n = (v: number): string => v.toLocaleString("en-US");
const secs = (t0: number): number => Math.round((Date.now() - t0) / 100) / 10;

const LOCAL = "postgresql://postgres:postgres@127.0.0.1:54322/";
const SCRATCH = "civitics_scratch_cc488_";
const CONTAINER = "supabase_db_App";
const DROP_A = "Sun, 20 Dec 2026 19:18:23 GMT", DROP_B = "Sun, 27 Dec 2026 19:10:20 GMT";
const STAGES = ["donor-entities", "indiv-to-candidate", "indiv-to-committee"] as const satisfies readonly CursoredStage[];

async function on<T>(database: string, fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: LOCAL + database });
  await db.connect();
  try { return await fn(db); } finally { await db.end(); }
}

// ---------------------------------------------------------------------------
// pair: the real aggregate as the first drop, and one made from it as the second
// ---------------------------------------------------------------------------

interface Stats { donorRows: number; candPairs: number; cmtePairs: number }
interface Pair {
  base: Stats; next: Stats;
  /** FEC candidate id → official, each side's. */
  candidates: { base: Record<string, string>; next: Record<string, string> };
  /** A committee with no entity of ours on the first night, and one whose entity moved by the second. */
  committees: { newOnNext: string; moved: { cmteId: string; to: string } };
  altered: Record<string, number>;
}

const raw = (file: string) => openSortedGroups(file, (payload) => payload)[Symbol.asyncIterator]();
const hash = (s: string): number => crypto.createHash("md5").update(s).digest().readUInt32BE(0);
const centsOf = (payload: string): number => Number(payload.slice(0, payload.indexOf("\t")));

/** One drop's two files, written in key order, and their counts. */
function dropWriter(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const open = (name: string) => {
    const gz = zlib.createGzip({ level: 1 });
    const done = once(gz.pipe(fs.createWriteStream(path.join(dir, name))), "finish");
    let chunk = "", last = "";
    return {
      async line(key: string, payload: string) {
        if (key <= last) throw new Error(`${dir}/${name}: ${JSON.stringify(key)} is not after ${JSON.stringify(last)}`);
        last = key;
        chunk += `${key}\t${payload}\n`;
        if (chunk.length > 1 << 20) { const full = chunk; chunk = ""; if (!gz.write(full)) await once(gz, "drain"); }
      },
      async close() { gz.end(chunk); await done; },
    };
  };
  const agg = open("agg.sorted.gz"), meta = open("meta.sorted.gz");
  const stats: Stats = { donorRows: 0, candPairs: 0, cmtePairs: 0 };
  return {
    stats,
    /** Records are `route␟recipient` → payload. A donor with none is not in FEC's file. */
    async donor(fp: string, records: Map<string, string>, metaPayload: string) {
      if (records.size === 0) return;
      let sends = false;
      for (const key of [...records.keys()].sort((a, b) => (a < b ? -1 : 1))) {
        const payload = records.get(key)!;
        await agg.line(fp + KEY_FIELD_SEP + key, payload);
        if (centsOf(payload) < MIN_AGGREGATE_CENTS) continue;
        sends = true;
        stats[key.startsWith("C") ? "candPairs" : "cmtePairs"]++;
      }
      if (sends) stats.donorRows++;
      await meta.line(fp, metaPayload);
    },
    close: () => Promise.all([agg.close(), meta.close()]),
  };
}

async function* donors(dir: string): AsyncGenerator<{ fp: string; records: Map<string, string>; meta: string }> {
  const agg = raw(path.join(dir, "agg.sorted.gz")), meta = raw(path.join(dir, "meta.sorted.gz"));
  let a = await agg.next();
  for (let m = await meta.next(); !m.done; m = await meta.next()) {
    const fp = m.value.key, records = new Map<string, string>();
    while (!a.done && a.value.key.startsWith(fp + KEY_FIELD_SEP)) { records.set(a.value.key.slice(fp.length + 1), a.value.value); a = await agg.next(); }
    yield { fp, records, meta: m.value.value };
  }
  if (!a.done) throw new Error(`a record's donor has no meta: ${a.value.key}`);
}

async function pair(): Promise<void> {
  const t0 = Date.now();
  if (!/127\.0\.0\.1|localhost/.test(process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "")) throw new Error("the database must be local");
  const officials = buildMatchIndex(await loadOfficials(createAdminClient())).byFecId;

  // Recipients of about 1,500 gifts at the floor, each for one thing that can happen to an id.
  const gifts = new Map<string, number>();
  for (let r = raw(at("text", "agg.sorted.gz")), x = await r.next(); !x.done; x = await r.next()) {
    if (centsOf(x.value.value) < MIN_AGGREGATE_CENTS) continue;
    const key = x.value.key.slice(x.value.key.indexOf(KEY_FIELD_SEP) + 1);
    gifts.set(key, (gifts.get(key) ?? 0) + 1);
  }
  const near = (route: string): string[] => [...gifts].filter(([k]) => k.startsWith(route)).sort((x, y) => Math.abs(x[1] - 1_500) - Math.abs(y[1] - 1_500)).map(([k]) => k.slice(2));
  const [fresh, left, moved, merged, into] = near("C") as [string, string, string, string, string];
  const [newCmte, movedCmte] = near("M") as [string, string];
  const popular = (route: string): string[] => [...gifts].filter(([k]) => k.startsWith(route)).sort((x, y) => y[1] - x[1]).slice(0, 40).map(([k]) => k);
  const [topC, topM] = [popular("C"), popular("M")];

  const base = new Map(officials), next = new Map(officials);
  base.delete(fresh);
  next.delete(left);
  next.set(moved, crypto.randomUUID());
  next.set(merged, officials.get(into)!);

  const A = dropWriter(at("pair", "base")), B = dropWriter(at("pair", "next"));
  const altered: Record<string, number> = {};
  const did = (what: string): void => { altered[what] = (altered[what] ?? 0) + 1; };
  for await (const { fp, records: was, meta } of donors(at("text"))) {
    const now = new Map(was);
    was.delete(`C${KEY_FIELD_SEP}${fresh}`);
    now.delete(`C${KEY_FIELD_SEP}${left}`);
    // Every donor's line number moves from week to week, and no writer sends it.
    let nowMeta = `${Number(meta.slice(0, meta.indexOf("\t"))) + 7}${meta.slice(meta.indexOf("\t"))}`;

    const all = [...now.keys()], high = all.filter((k) => centsOf(now.get(k)!) >= MIN_AGGREGATE_CENTS), low = all.filter((k) => !high.includes(k));
    const edit = (key: string, change: (cents: number, count: number, date: string) => [number, number, string]): void => {
      const [cents, count, date] = now.get(key)!.split("\t") as [string, string, string];
      now.set(key, change(Number(cents), Number(count), date).join("\t"));
    };
    let beside = false;
    const twins = high.filter((k) => k.startsWith("C") && high.some((o) => o !== k && o.startsWith("C") && next.get(o.slice(2)) === next.get(k.slice(2))));
    const h = hash(fp);
    if (twins.length > 0 && h % 2 === 0) { edit(twins[0]!, (c, k, d) => [c + 100, k, d]); did("one of a two-id official's records"); }
    else if (h % 20 === 0) {
      const way = Math.floor(h / 20) % 11, first = high[0];
      const add = (keys: string[], what: string): void => {
        const key = keys.find((k, i) => i >= h % 30 && !now.has(k));
        if (key) { now.set(key, "50000\t1\t12262026"); did(what); }
      };
      if (way === 0 && first) { edit(first, (c, k, d) => [c + 100, k, d]); did("cents"); }
      else if (way === 1 && first) { edit(first, (c, k, d) => [c, k + 1, d]); did("count"); }
      else if (way === 2 && first) { edit(first, (c, k, d) => [c, k, d === "12262026" ? "12252026" : "12262026"]); did("date"); }
      else if (way === 3) add(topC, "a new pair, candidate");
      else if (way === 4) add(topM, "a new pair, committee");
      else if (way === 5 && first) { now.delete(first); did("a pair gone"); }
      else if (way === 6 && low[0]) { edit(low[0], (_, k, d) => [25_000, k, d]); did("over the floor"); }
      else if (way === 7 && first) { edit(first, (_, k, d) => [15_000, k, d]); did("under the floor"); }
      else if (way === 8 && first) { const f = nowMeta.split("\t"); f[5] = `${f[5]} CC488`; nowMeta = f.join("\t"); did("a donor's employer"); }
      else if (way === 9) { now.clear(); did("a donor gone"); }
      else if (way === 10 && /\|\d{5}$/.test(fp)) { beside = true; did("a new donor"); } // `fp0` sorts right after it
    }
    await A.donor(fp, was, meta);
    await B.donor(fp, now, nowMeta);
    if (beside) await B.donor(`${fp}0`, new Map([[topC[h % 40]!, "30000\t1\t12262026"], [topM[h % 40]!, "40000\t2\t12262026"]]), nowMeta);
  }
  await Promise.all([A.close(), B.close()]);
  const out: Pair = {
    base: A.stats, next: B.stats,
    candidates: { base: Object.fromEntries(base), next: Object.fromEntries(next) },
    committees: { newOnNext: newCmte, moved: { cmteId: movedCmte, to: crypto.randomUUID() } },
    altered,
  };
  fs.writeFileSync(at("pair", "pair.json"), JSON.stringify(out));
  const g = (route: string, id: string): string => `${id} (${n(gifts.get(route + KEY_FIELD_SEP + id)!)} gifts)`;
  say(`first drop  ${JSON.stringify(A.stats)}\nsecond drop ${JSON.stringify(B.stats)}\naltered donors ${JSON.stringify(altered)}`);
  say(`candidates: new ${g("C", fresh)}, left ${g("C", left)}, moved ${g("C", moved)}, ${g("C", merged)} merged into the official of ${g("C", into)}`);
  say(`committees: new ${g("M", newCmte)}, moved ${g("M", movedCmte)}\n${secs(t0)} s`);
}

// ---------------------------------------------------------------------------
// The scratch databases
// ---------------------------------------------------------------------------

const TABLES = ["financial_entities", "financial_relationships", "pipeline_state", "fec_emit_keys", "fec_emit_runs"];

/** The five tables as the clone has them: what a landing needs first, and the indexes no arbiter needs. */
async function shapeOf(): Promise<{ first: string; indexes: string[] }> {
  const dump = execFileSync("docker", ["exec", CONTAINER, "pg_dump", "-U", "postgres", "-s", "--no-owner", "--no-privileges", ...TABLES.flatMap((t) => ["-t", `public.${t}`]), "postgres"], { encoding: "utf8", maxBuffer: 1 << 26 });
  const statements = dump.replace(/^(--.*|\\.*)$/gm, "").split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)
    .filter((s) => !/^(SET|SELECT pg_catalog|CREATE POLICY|COMMENT)|ROW LEVEL SECURITY|small_dollar_bracket/.test(s));
  const plain = statements.filter((s) => /^CREATE INDEX/.test(s));
  const [enums, touch] = await on("postgres", async (db) => [
    (await db.query(`SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) AS l FROM pg_enum WHERE enumtypid = 'public.financial_relationship_type'::regtype`)).rows[0].l as string,
    (await db.query(`SELECT pg_get_functiondef('public.set_updated_at()'::regprocedure) AS f`)).rows[0].f as string,
  ] as const);
  return {
    first: ["CREATE SCHEMA extensions", "CREATE EXTENSION pg_trgm SCHEMA extensions", `CREATE TYPE public.financial_relationship_type AS ENUM (${enums})`, touch,
      ...statements.filter((s) => !plain.includes(s))].join(";\n"),
    indexes: plain,
  };
}

/** pipeline_state through supabase-js's three calls, over pg: the scratch database has no PostgREST. */
const stateOver = (db: Client): unknown => ({
  from: () => ({
    select: () => ({ eq: (_: string, key: string) => ({ maybeSingle: async () => ({ data: (await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [key])).rows[0] ?? null, error: null }) }) }),
    upsert: async (r: { key: string; value: unknown }) => {
      await db.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [r.key, JSON.stringify(r.value)]);
      return { error: null };
    },
  }),
});

interface StageCost { seconds: number; blocks_read: number; blocks_hit: number; wal_mb: number }

/** One drop landed over `database` in index.ts's order, and what each stage cost. */
async function landOver(database: string, which: "base" | "next", bucketDir: string, opts: { sinks: boolean; kill?: { stage: CursoredStage; item: number } }) {
  const made = JSON.parse(fs.readFileSync(at("pair", "pair.json"), "utf8")) as Pair;
  const cm = parseCm24(fs.readFileSync(at("cm.txt")));
  const lastModified = which === "base" ? DROP_A : DROP_B;
  process.env["SUPABASE_DB_URL"] = LOCAL + database;
  // The landing writes beside its two files, so each has its own copy.
  const dir = fs.mkdtempSync(at(`land-${which}-`));
  for (const f of ["agg.sorted.gz", "meta.sorted.gz"]) fs.copyFileSync(at("pair", which, f), path.join(dir, f));
  const result = openKeptAggregate({ agg: path.join(dir, "agg.sorted.gz"), meta: path.join(dir, "meta.sorted.gz") }, made[which], "text", null);

  return on(database, async (db) => {
    const cost: Record<string, StageCost> = {};
    const read = async () => {
      await db.query("SELECT pg_stat_clear_snapshot()");
      const { rows: [r] } = await db.query("SELECT blks_read::float8 r, blks_hit::float8 h, pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::float8 w FROM pg_stat_database WHERE datname = current_database()");
      return r as { r: number; h: number; w: number };
    };
    const committees = new Map<string, string>();
    const source = { "indiv-to-candidate": "fec_bulk_indiv", "indiv-to-committee": "fec_bulk_indiv_to_committee" } as const;
    const sink = (s: keyof typeof source) => createEmitSink({ runId: emitRunId(2026, lastModified), cycleYear: 2026, source: source[s] });
    const sinks = opts.sinks ? { "indiv-to-candidate": sink("indiv-to-candidate"), "indiv-to-committee": sink("indiv-to-committee") } : undefined;
    const kill = opts.kill && { ...opts.kill, exit: (): never => { say(`killed at item ${n(opts.kill!.item)} of ${opts.kill!.stage}`); process.exit(137); } };
    const landed = await landResult(result, bucketIn(bucketDir), {
      lastModified, landed: which === "base" ? null : DROP_A, db: stateOver(db), sinks, kill,
      maps: { candidates: new Map(Object.entries(made.candidates[which])), committees },
      recipientEntities: async (named, doneBefore) => {
        const inputs = [...named].filter((c) => cm.has(c)).map((c) => ({ cmteId: c, name: cm.get(c)!.name, cmteType: cm.get(c)!.type, connectedOrg: cm.get(c)!.connectedOrg, totalDonatedCents: 0 }));
        const ids = doneBefore ? await fetchEntityIdsByCmteId(inputs.map((i) => i.cmteId)) : (await upsertPacEntitiesBatch(inputs)).entityIdByCmte;
        for (const [c, id] of ids) committees.set(c, id);
        if (which === "base") committees.delete(made.committees.newOnNext);
        else committees.set(made.committees.moved.cmteId, made.committees.moved.to);
      },
      around: async (stage, run) => {
        const t0 = Date.now(), was = await read();
        const out = await run();
        await new Promise((r) => setTimeout(r, 1_100)); // the closed connection's counters
        const now = await read();
        cost[stage] = { seconds: secs(t0) - 1.1, blocks_read: now.r - was.r, blocks_hit: now.h - was.h, wal_mb: Math.round((now.w - was.w) / 1024 / 1024) };
        return out;
      },
    });
    if (opts.sinks && landed.state?.landing_mode === "whole") {
      await stampEmitRunsComplete(db, Object.values(source).map((s) => ({ runId: emitRunId(2026, lastModified), cycleYear: 2026, source: s })));
    }
    markStageComplete(landed.state!, "independent-expenditures"); // not rehearsed; the record wants it
    const record = await keepLanded(landed.state!, dir, { upload: bucketIn(bucketDir).upload, env: PROD_LIKE });
    await db.query("DELETE FROM public.pipeline_state WHERE key = $1", [FEC_RUN_STATE_KEY]);
    fs.rmSync(dir, { recursive: true, force: true });
    return { cost, record, report: landed.report, peak_rss_mb: Math.round(process.resourceUsage().maxRSS / 1024) };
  });
}

async function base(): Promise<void> {
  const name = `${SCRATCH}base`, { first, indexes } = await shapeOf();
  await on("postgres", async (db) => { await db.query(`CREATE DATABASE ${name}`); await db.query(`ALTER DATABASE ${name} SET synchronous_commit = off`); });
  await on(name, (db) => db.query(first));
  // The plain indexes after the rows: the first landing is the common ground and is not measured.
  const { cost, record } = await landOver(name, "base", at("bucket"), { sinks: false });
  say(JSON.stringify({ cost, record }, null, 1));
  const t0 = Date.now();
  await on(name, async (db) => {
    await db.query("SET maintenance_work_mem = '512MB'");
    await db.query("SET max_parallel_maintenance_workers = 0");
    for (const sql of indexes) await db.query(sql);
    await db.query("VACUUM (ANALYZE)");
    const { rows: [r] } = await db.query("SELECT now() AS t, pg_size_pretty(pg_database_size(current_database())) AS size, (SELECT count(*) FROM financial_entities) AS donors, (SELECT count(*) FROM financial_relationships) AS donations");
    fs.writeFileSync(at("base-done-at.txt"), (r.t as Date).toISOString());
    say(`${indexes.length} indexes and a vacuum in ${secs(t0)} s; ${JSON.stringify(r)}`);
  });
}

async function land(arm: string): Promise<void> {
  const name = SCRATCH + arm, bucketDir = at(`bucket-${arm}`);
  const there = await on("postgres", async (db) => (await db.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rows.length > 0);
  if (!there) {
    const t0 = Date.now();
    await on("postgres", async (db) => { await db.query(`CREATE DATABASE ${name} TEMPLATE ${SCRATCH}base STRATEGY FILE_COPY`); await db.query(`ALTER DATABASE ${name} SET synchronous_commit = off`); });
    fs.cpSync(at("bucket"), bucketDir, { recursive: true });
    if (arm !== "whole") await on(name, (db) => db.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [CHANGED_ONLY_SWITCH_KEY, JSON.stringify({ on: true })]));
    say(`${name}: copied from the first landing in ${secs(t0)} s`);
  }
  const pending = there && (await on(name, (db) => loadRunState(stateOver(db))));
  let kill: { stage: CursoredStage; item: number } | undefined;
  if (arm === "killed" && !pending) {
    const { record } = JSON.parse(fs.readFileSync(at("out-changed.json"), "utf8")) as { record: { rows: Record<CursoredStage, { sent: number }> } };
    const stage = [...STAGES].sort((x, y) => record.rows[y].sent - record.rows[x].sent)[0]!;
    kill = { stage, item: Math.floor(record.rows[stage].sent / 2) };
  }
  const out = await landOver(name, "next", bucketDir, { sinks: true, kill });
  fs.writeFileSync(at(`out-${arm}.json`), JSON.stringify(out, null, 1));
  say(JSON.stringify(out, null, 1));
}

// ---------------------------------------------------------------------------
// compare: every row of the two tables, by key
// ---------------------------------------------------------------------------

/** Not compared: ids are random, and the four times are of the run. `touched` stands for updated_at: was the row written since the first landing? */
const NOT_COMPARED = ["id", "created_at", "updated_at", "primary_source_last_seen_at"];

async function exportRows(arm: string, since: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const columns = (table: string, not: string[]) => on(SCRATCH + arm, async (db) => (await db.query(
    "SELECT string_agg('x.' || quote_ident(attname), ', ' ORDER BY attnum) AS c FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attname <> ALL ($2)", [`public.${table}`, not])).rows[0].c as string);
  const queries = {
    financial_entities: `SELECT coalesce(x.donor_fingerprint, 'cmte ' || x.fec_committee_id) AS k, (x.updated_at > '${since}')::int AS touched, ROW(${await columns("financial_entities", NOT_COMPARED)})::text AS v FROM public.financial_entities x`,
    // The donor by its fingerprint. A committee by FEC's id, because one first given $200 in the second drop gets its
    // row, and a random id, in each arm; an official, and a committee moved to an id with no row, by ours, which the arms share.
    financial_relationships: `SELECT concat_ws(' ', x.relationship_type, d.donor_fingerprint, x.to_type, coalesce(c.fec_committee_id, x.to_id::text), x.cycle_year) AS k, (x.updated_at > '${since}')::int AS touched, ROW(${await columns("financial_relationships", [...NOT_COMPARED, "from_id", "to_id"])})::text AS v FROM public.financial_relationships x LEFT JOIN public.financial_entities d ON d.id = x.from_id LEFT JOIN public.financial_entities c ON c.id = x.to_id AND x.to_type = 'financial_entity'`,
  };
  for (const [table, sql] of Object.entries(queries)) {
    const file = (files[table] = at(`rows-${arm}-${table}-${hash(sql).toString(16)}.tsv`));
    if (fs.existsSync(file)) continue; // `whole` is read by both comparisons
    const out = fs.createWriteStream(`${file}.part`);
    const psql = spawn("docker", ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", SCRATCH + arm, "-v", "ON_ERROR_STOP=1", "-q"], { stdio: ["pipe", "pipe", "inherit"] });
    psql.stdin.end(`SET work_mem = '256MB'; SET max_parallel_workers_per_gather = 0; COPY (SELECT * FROM (${sql}) r ORDER BY k COLLATE "C") TO STDOUT;\n`);
    psql.stdout.pipe(out);
    const [[code]] = await Promise.all([once(psql, "close"), once(out, "finish")]);
    if (code !== 0) throw new Error(`${table}: psql ended ${code}`);
    fs.renameSync(`${file}.part`, file);
  }
  return files;
}

async function compare(arm: string): Promise<void> {
  const since = fs.readFileSync(at("base-done-at.txt"), "utf8");
  const [ours, whole] = [await exportRows(arm, since), await exportRows("whole", since)];
  let differ = 0;
  for (const table of Object.keys(whole)) {
    const lines = (f: string) => readline.createInterface({ input: fs.createReadStream(f, "utf8"), crlfDelay: Infinity })[Symbol.asyncIterator]();
    const a = lines(ours[table]!), b = lines(whole[table]!);
    const key = (line: string): Buffer => Buffer.from(line.slice(0, line.indexOf("\t")));
    let x = await a.next(), y = await b.next(), rows = 0, same = 0, touched = 0, dup = "";
    const show = (what: string, line: string): void => { if (++differ <= 200) say(`${table} ${what}: ${line}`); };
    while (!x.done || !y.done) {
      const c = x.done ? 1 : y.done ? -1 : Buffer.compare(key(x.value), key(y.value));
      if (c < 0) { show(`only in ${arm}`, x.value!); x = await a.next(); continue; }
      if (c > 0) { show("only in whole", y.value!); y = await b.next(); continue; }
      rows++;
      const k = key(x.value!).toString();
      if (k === dup) throw new Error(`${table}: two rows under one key, ${k}`);
      dup = k;
      if (x.value === y.value) { same++; if (x.value!.split("\t")[1] === "1") touched++; } else { show(arm, x.value!); show("whole", y.value!); }
      x = await a.next(); y = await b.next();
    }
    say(`${table}: ${n(rows)} rows in both, ${n(same)} the same in every compared column; ${n(touched)} of them written by the second landing, the same ones in both`);
  }
  say(differ === 0 ? `EQUAL: ${arm} and whole, row for row` : `DIFFER: ${n(differ)} line(s)`);
  if (differ > 0) process.exitCode = 1;
}

async function drop(): Promise<void> {
  await on("postgres", async (db) => {
    const { rows } = await db.query<{ datname: string }>("SELECT datname FROM pg_database WHERE starts_with(datname, $1)", [SCRATCH]);
    for (const { datname } of rows) { await db.query(`DROP DATABASE ${datname}`); say(`dropped ${datname}`); }
  });
}

async function main(): Promise<void> {
  if (!WORK) throw new Error("--work <dir> is required");
  const arm = arg("arm") ?? "";
  const step = arg("step");
  if (step === "pair") return pair();
  if (step === "base") return base();
  if (step === "drop") return drop();
  if (!["whole", "changed", "killed"].includes(arm)) throw new Error("--arm whole | changed | killed");
  if (step === "land") return land(arm);
  if (step === "compare") return compare(arm);
  throw new Error("--step pair | base | land | compare | drop");
}

main().catch((err) => { console.error(err); process.exit(1); });
