/**
 * FIX-1535 — how many donations carry the wrong latest-gift date, on FEC's real
 * files (cc-463; docs/audits/2026-12-24-fec-latest-date.md).
 *
 * The individual stage and the PAC aggregation keep a group's latest date by
 * comparing FEC's MMDDYYYY as text, month first. This runs both under the
 * `text` rule and under the `date` rule and counts the groups that differ.
 *
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step fetch   --work <dir> [--cycle 2026]
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step inputs  --work <dir>
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step stage   --work <dir> --rule text
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step stage   --work <dir> --rule date
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step pac     --work <dir>
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step moved   --work <dir>
 *   node scripts/fec-aggregate-diff.mjs <dir>/text <dir>/date
 *
 * `fetch` before `inputs`; `inputs` before the rest; the two `stage` runs read
 * one extracted text file and may run side by side.
 *
 * READ-ONLY. It writes under --work and nowhere else: no writer is called, the
 * database is read by `inputs` alone and must be local, and a file comes from
 * R2's cached copy when that is FEC's current one, else from fec.gov. It never
 * uploads: `downloadWithR2Cache` fills the cache on a miss, so it is not used.
 *
 * --work took 10 GB for 2026's file on 2026-12-24, and a presidential cycle's is
 * half as big again. The two stage runs held 2 GB of memory each and took 5.5
 * minutes. Nothing in --work is deleted.
 */

import * as fs       from "fs";
import * as path     from "path";
import * as readline from "readline";
import * as zlib     from "zlib";
import { createAdminClient } from "@civitics/db";
import { downloadCacheObjectToDisk, headCacheObject } from "@civitics/db/server-storage";
import {
  aggregatePas2Text, buildMatchIndex, buildNonCandRecipientSet, downloadFile, loadOfficials, parseCm24,
} from "../pipelines/fec-bulk/index";
import { MIN_AGGREGATE_CENTS, parseCcl, parseKeepTxTypes, streamIndivText } from "../pipelines/fec-bulk/indiv";
import { keepAggregate } from "../pipelines/fec-bulk/keep-aggregate";
import {
  evaluateR2Freshness, extractZipEntryToDisk, headFecFile, parseFecDate,
  type FecHead, type LatestDateRule,
} from "../pipelines/fec-bulk/util";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const CYCLE = arg("cycle") ?? "2026";
const YY    = CYCLE.slice(2);
const WORK  = arg("work") ?? "";
const at    = (...p: string[]): string => path.join(WORK, ...p);

/** The four files the two aggregations read, and the name of each one's text entry. */
const FILES = [
  { zip: `indiv${YY}.zip`, txt: "indiv.txt", entry: (n: string) => n.startsWith("itcont") || (n.startsWith("indiv") && n.endsWith(".txt")) },
  { zip: `pas2${YY}.zip`,  txt: "pas2.txt",  entry: (n: string) => n.includes("pas2") && n.endsWith(".txt") },
  { zip: `ccl${YY}.zip`,   txt: "ccl.txt",   entry: (n: string) => n.startsWith("ccl") && n.endsWith(".txt") },
  { zip: `cm${YY}.zip`,    txt: "cm.txt",    entry: (n: string) => n.startsWith("cm") && n.endsWith(".txt") },
];

interface Inputs { candidateSet: string[]; cmteToCand: Array<[string, string]>; nonCandCmtes: string[] }

const say = (s: string): void => console.info(s);
const n = (v: number): string => v.toLocaleString("en-US");
const share = (part: number, whole: number): string => (whole === 0 ? "-" : `${((100 * part) / whole).toFixed(2)} %`);

// ---------------------------------------------------------------------------
// fetch: each zip once, then its text entry extracted
// ---------------------------------------------------------------------------

async function fetchOne(f: (typeof FILES)[number]): Promise<void> {
  const url  = `https://www.fec.gov/files/bulk-downloads/${CYCLE}/${f.zip}`;
  const dest = at(f.zip);
  const t0   = Date.now();
  const head = await headFecFile(url);
  let source = "already here";
  if (!fs.existsSync(dest)) {
    const key   = `fec/${CYCLE}/${f.zip}`;
    const fresh = evaluateR2Freshness(await headCacheObject(key), head);
    source = fresh.fresh && (await downloadCacheObjectToDisk(key, dest)) ? "R2, read only" : `fec.gov (R2: ${fresh.reason})`;
    if (!fs.existsSync(dest)) await downloadFile(url, dest);
  }
  const bytes = fs.statSync(dest).size;
  if (head?.contentLength != null && head.contentLength !== bytes) {
    throw new Error(`${f.zip}: ${bytes} bytes on disk, FEC says ${head.contentLength}`);
  }
  fs.writeFileSync(at(`${f.zip}.head.json`), JSON.stringify(head));
  if (!fs.existsSync(at(f.txt)) && !(await extractZipEntryToDisk(dest, f.entry, at(f.txt)))) {
    throw new Error(`${f.zip}: no text entry`);
  }
  say(
    `${f.zip}: Last-Modified ${head?.lastModified ?? "-"}, ${n(bytes)} bytes, from ${source}; ` +
      `text ${n(fs.statSync(at(f.txt)).size)} bytes; ${((Date.now() - t0) / 1000).toFixed(0)} s`,
  );
}

// ---------------------------------------------------------------------------
// inputs: the candidates the clone knows, and the two committee maps
// ---------------------------------------------------------------------------

async function inputs(): Promise<void> {
  const url = process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "";
  if (!url.includes("127.0.0.1") && !url.includes("localhost")) {
    throw new Error(`the database must be local; NEXT_PUBLIC_SUPABASE_URL is ${url}`);
  }
  const officials    = await loadOfficials(createAdminClient());
  const candidateSet = new Set(buildMatchIndex(officials).byFecId.keys());
  const cmteToCand   = new Map([...parseCcl(fs.readFileSync(at("ccl.txt")))].filter(([, cand]) => candidateSet.has(cand)));
  const nonCandCmtes = buildNonCandRecipientSet(parseCm24(fs.readFileSync(at("cm.txt"))), cmteToCand);
  const out: Inputs  = { candidateSet: [...candidateSet], cmteToCand: [...cmteToCand], nonCandCmtes: [...nonCandCmtes] };
  fs.writeFileSync(at("inputs.json"), JSON.stringify(out));
  say(
    `inputs: ${n(officials.length)} officials, ${n(candidateSet.size)} candidate ids, ` +
      `${n(cmteToCand.size)} candidate committees, ${n(nonCandCmtes.size)} other committees`,
  );
}

const readInputs = (): Inputs => JSON.parse(fs.readFileSync(at("inputs.json"), "utf8")) as Inputs;

// ---------------------------------------------------------------------------
// stage: the real individual stage under one rule, its two merged files kept
// ---------------------------------------------------------------------------

async function stage(rule: LatestDateRule): Promise<void> {
  const inp  = readInputs();
  const dest = at(rule);
  const t0   = Date.now();
  fs.mkdirSync(dest, { recursive: true });
  const lines  = parseInt(arg("lines") ?? "", 10);
  const result = await streamIndivText(
    at("indiv.txt"), new Map(inp.cmteToCand), new Set(inp.candidateSet), new Set(inp.nonCandCmtes), WORK, parseKeepTxTypes(),
    { latestDateRule: rule, sortDirName: `sort-${rule}`, maxLines: lines > 0 ? lines : undefined },
  );
  // Kept as a drop night keeps it, into a directory instead of R2.
  const head    = JSON.parse(fs.readFileSync(at(`indiv${YY}.zip.head.json`), "utf8")) as FecHead;
  const keeping = keepAggregate(result, { cycle: CYCLE, fecHead: head, isScoped: false }, {
    env: {} as NodeJS.ProcessEnv,
    upload: async (key, src) => { fs.copyFileSync(src, path.join(dest, path.basename(key))); return true; },
  });
  const kept = await keeping.kept;
  await keeping.dispose();
  if (!kept?.ok) throw new Error("the aggregate was not kept");
  say(`stage ${rule}: ${((Date.now() - t0) / 1000).toFixed(0)} s, peak rss ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB → ${dest}`);
}

// ---------------------------------------------------------------------------
// The groups the two rules disagree on
// ---------------------------------------------------------------------------

/** One route's groups: how many, how many at the floor, and those by the year each rule kept. */
interface Route { pairs: number; atFloor: number; years: Map<string, Record<LatestDateRule, number>>; future: Record<LatestDateRule, number> }
const newRoute = (): Route => ({ pairs: 0, atFloor: 0, years: new Map(), future: { text: 0, date: 0 } });

/** The file's own day: no gift in it can be later. */
const fileDay = (zip: string): string => {
  const head = JSON.parse(fs.readFileSync(at(`${zip}.head.json`), "utf8")) as FecHead;
  return new Date(head.lastModified ?? NaN).toISOString().slice(0, 10);
};

function see(c: Route, cents: number, kept: Record<LatestDateRule, string>, lastDay: string): void {
  c.pairs++;
  if (cents < MIN_AGGREGATE_CENTS) return;
  c.atFloor++;
  for (const rule of ["text", "date"] as const) {
    const iso  = isoOf(kept[rule]);
    const year = iso.slice(0, 4);
    if (!c.years.has(year)) c.years.set(year, { text: 0, date: 0 });
    c.years.get(year)![rule]++;
    if (iso !== "refused" && iso > lastDay) c.future[rule]++;
  }
}

interface Moved { route: string; who: string; recipient: string; cents: number; count: number; text: string; date: string }

const isoOf = (raw: string): string => parseFecDate(raw) ?? "refused";
const dayOf = (raw: string): number => Date.parse(`${isoOf(raw)}T00:00:00Z`);

function tally(rows: Moved[], key: (m: Moved) => string): string[] {
  const by = new Map<string, number>();
  for (const m of rows) by.set(key(m), (by.get(key(m)) ?? 0) + 1);
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `  ${k.padEnd(24)}${n(v).padStart(12)}  ${share(v, rows.length)}`);
}

function report(what: string, all: Record<string, Route>, moved: Moved[], lastDay: string): void {
  say(`\n${what}\nroute        pairs   moved            share |  at $200    moved            share    cents of the moved`);
  const floor = moved.filter((m) => m.cents >= MIN_AGGREGATE_CENTS);
  for (const [route, c] of Object.entries(all)) {
    const a = moved.filter((m) => m.route === route), f = floor.filter((m) => m.route === route);
    say(
      `${route.padEnd(5)}${n(c.pairs).padStart(13)}${n(a.length).padStart(11)}${share(a.length, c.pairs).padStart(11)} | ` +
        `${n(c.atFloor).padStart(9)}${n(f.length).padStart(11)}${share(f.length, c.atFloor).padStart(11)}${n(f.reduce((s, m) => s + m.cents, 0)).padStart(20)}`,
    );
  }
  const distinct = (key: (m: Moved) => string): string => n(new Set(floor.map(key)).size);
  say(`moved at $200: ${n(floor.length)} pairs, ${distinct((m) => m.who)} givers, ${distinct((m) => `${m.route} ${m.recipient}`)} recipients`);
  say(`\nevery pair at $200, by the year kept: route | year | text rule | date rule`);
  for (const [route, c] of Object.entries(all)) {
    for (const [year, k] of [...c.years].sort(([a], [b]) => (a < b ? -1 : 1))) {
      say(`  ${route.padEnd(5)}${year.padEnd(8)}${n(k.text).padStart(12)}${n(k.date).padStart(12)}`);
    }
    say(`  ${route.padEnd(5)}later than the file itself (${lastDay}): text ${n(c.future.text)}, date ${n(c.future.date)}`);
  }
  say(`\nmoved at $200, year the text rule kept → year the date rule keeps`);
  tally(floor, (m) => `${isoOf(m.text).slice(0, 4)} → ${isoOf(m.date).slice(0, 4)}`).forEach(say);
  say(`moved at $200, month the date rule keeps`);
  tally(floor, (m) => isoOf(m.date).slice(0, 7)).forEach(say);

  const gaps = floor.map((m) => ({ m, days: Math.round((dayOf(m.date) - dayOf(m.text)) / 86_400_000) }));
  const real = gaps.filter((g) => Number.isFinite(g.days)).sort((p, q) => p.days - q.days);
  if (real.length > 0) {
    const pct = (p: number): number => real[Math.min(real.length - 1, Math.floor(p * real.length))]!.days;
    say(`days between the two, at $200: median ${n(pct(0.5))}, p90 ${n(pct(0.9))}, widest ${n(real[real.length - 1]!.days)}`);
  }
  say(`the 20 widest: donor (cut) | route | recipient | cents | gifts | text rule | date rule | days`);
  for (const { m, days } of real.slice(-20).reverse()) {
    say(`  ${m.who.slice(0, 8)} | ${m.route} | ${m.recipient} | ${m.cents} | ${m.count} | ${isoOf(m.text)} | ${isoOf(m.date)} | ${days}`);
  }
}

const gunzipLines = (file: string) =>
  readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });

/** The two kept `agg` files side by side. Any difference but the date stops the measure. */
async function movedIndiv(): Promise<void> {
  const older = gunzipLines(at("text", "agg.sorted.gz"))[Symbol.asyncIterator]();
  const newer = gunzipLines(at("date", "agg.sorted.gz"))[Symbol.asyncIterator]();
  const all: Record<string, Route> = { C: newRoute(), M: newRoute() };
  const lastDay = fileDay(`indiv${YY}.zip`);
  const moved: Moved[] = [];
  for (;;) {
    const [x, y] = await Promise.all([older.next(), newer.next()]);
    if (x.done || y.done) {
      if (x.done !== y.done) throw new Error("one side has more groups: the runs differ by more than the rule");
      break;
    }
    const [key, cents, count, text] = x.value.split("\t") as [string, string, string, string];
    const [key2, cents2, count2, date] = y.value.split("\t") as [string, string, string, string];
    if (key !== key2 || cents !== cents2 || count !== count2) {
      throw new Error(`the runs differ by more than the rule: ${JSON.stringify(x.value)} / ${JSON.stringify(y.value)}`);
    }
    const [who, route, recipient] = key.split("\x1f") as [string, string, string];
    see(all[route]!, Number(cents), { text, date }, lastDay);
    if (text !== date) moved.push({ route, who, recipient, cents: Number(cents), count: Number(count), text, date });
  }
  report(`individual pairs, cycle ${CYCLE} (C candidate, M committee)`, all, moved, lastDay);
}

/** pas2 through the pipeline's own aggregation under each rule, pair by pair. */
async function pac(): Promise<void> {
  const inp    = readInputs();
  const byRule = async (rule: LatestDateRule) =>
    (await aggregatePas2Text(at("pas2.txt"), new Set(inp.candidateSet), rule, null)).aggregated;
  const [text, date] = await Promise.all([byRule("text"), byRule("date")]);
  const all = { PAC: newRoute() };
  const lastDay = fileDay(`pas2${YY}.zip`);
  const moved: Moved[] = [];
  for (const [key, x] of text) {
    const y = date.get(key)!;
    if (x.totalCents !== y.totalCents || x.txCount !== y.txCount) throw new Error(`${key}: the rules differ by more than the date`);
    see(all.PAC, x.totalCents, { text: x.latestDate ?? "", date: y.latestDate ?? "" }, lastDay);
    if (x.latestDate !== y.latestDate) {
      moved.push({
        route: "PAC", who: x.cmteId, recipient: x.candId, cents: x.totalCents, count: x.txCount,
        text: x.latestDate ?? "", date: y.latestDate ?? "",
      });
    }
  }
  report(`PAC pairs, cycle ${CYCLE}`, all, moved, lastDay);
}

async function main(): Promise<void> {
  if (!WORK) throw new Error("--work <dir> is required");
  fs.mkdirSync(WORK, { recursive: true });
  const step = arg("step");
  if (step === "fetch") await Promise.all(FILES.map(fetchOne));
  else if (step === "inputs") await inputs();
  else if (step === "stage") {
    const rule = arg("rule");
    if (rule !== "text" && rule !== "date") throw new Error("--rule text or --rule date");
    await stage(rule);
  }
  else if (step === "pac") await pac();
  else if (step === "moved") await movedIndiv();
  else throw new Error("--step fetch | inputs | stage | pac | moved");
}

main().catch((err) => { console.error(err); process.exit(1); });
