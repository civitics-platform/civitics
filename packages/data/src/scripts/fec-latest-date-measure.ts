/**
 * FIX-1535 — how many donations carry the wrong latest-gift date, on FEC's real
 * files (cc-463; docs/audits/2026-12-24-fec-latest-date.md).
 *
 * The individual stage and the PAC aggregation keep a group's latest date by
 * comparing FEC's MMDDYYYY as text, month first. This runs both three ways and
 * counts the groups that differ:
 *
 *   text      the rule in force
 *   date      by year, month and day, any year FEC prints (cc-463's measure)
 *   bounded   the same, and no date after the file's own day: what the pipeline
 *             runs under FEC_LATEST_DATE_RULE=date (cc-467)
 *
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step fetch   --work <dir> [--cycle 2026]
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step inputs  --work <dir>
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step stage   --work <dir> --rule text
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step stage   --work <dir> --rule bounded
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step moved   --work <dir> [--older text --newer bounded]
 *   pnpm --filter @civitics/data data:fec:latest-date -- --step pac     --work <dir>
 *   node scripts/fec-aggregate-diff.mjs <dir>/text <dir>/bounded
 *
 * `fetch` before `inputs`; `inputs` before the rest; the `stage` runs read one
 * extracted text file and may run side by side. `--only pas2` on `fetch` and
 * `inputs` takes the PAC file alone, which is all that `pac` reads.
 *
 * READ-ONLY. It writes under --work and nowhere else: no writer is called, the
 * database is read by `inputs` alone and must be local, and a file comes from
 * R2's cached copy when that is FEC's current one, else from fec.gov. It never
 * uploads: `downloadWithR2Cache` fills the cache on a miss, so it is not used.
 *
 * --work took 10 GB for 2026's file on 2026-12-24, and a presidential cycle's is
 * half as big again. A stage run held 2 GB of memory and took 5.5 minutes.
 * Nothing in --work is deleted.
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
  evaluateR2Freshness, extractZipEntryToDisk, fecFileDay, headFecFile, parseFecDate,
  type FecHead, type LatestDateRule,
} from "../pipelines/fec-bulk/util";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const CYCLE = arg("cycle") ?? "2026";
const YY    = CYCLE.slice(2);
const ONLY  = arg("only") ?? "";
const WORK  = arg("work") ?? "";
const at    = (...p: string[]): string => path.join(WORK, ...p);

/** The four files the two aggregations read, and the name of each one's text entry. */
const FILES = [
  { zip: `indiv${YY}.zip`, txt: "indiv.txt", entry: (n: string) => n.startsWith("itcont") || (n.startsWith("indiv") && n.endsWith(".txt")) },
  { zip: `pas2${YY}.zip`,  txt: "pas2.txt",  entry: (n: string) => n.includes("pas2") && n.endsWith(".txt") },
  { zip: `ccl${YY}.zip`,   txt: "ccl.txt",   entry: (n: string) => n.startsWith("ccl") && n.endsWith(".txt") },
  { zip: `cm${YY}.zip`,    txt: "cm.txt",    entry: (n: string) => n.startsWith("cm") && n.endsWith(".txt") },
];

/** The ways a run can choose a group's date. The file's top says what each is. */
const VARIANTS = ["text", "date", "bounded"] as const;
type Variant = (typeof VARIANTS)[number];
const ruleOf = (v: Variant): LatestDateRule => (v === "text" ? "text" : "date");
const boundOf = (v: Variant, zip: string): string | null => (v === "bounded" ? fileDay(zip) : null);
function variantArg(name: string, fallback?: Variant): Variant {
  const v = arg(name) ?? fallback;
  const found = VARIANTS.find((x) => x === v);
  if (!found) throw new Error(`--${name} ${VARIANTS.join(" | ")}`);
  return found;
}

/** The file's own day, by the pipeline's own function: no gift in it can be later. */
function fileDay(zip: string): string {
  const head = JSON.parse(fs.readFileSync(at(`${zip}.head.json`), "utf8")) as FecHead | null;
  if (!head?.lastModified) throw new Error(`${zip}: FEC gave no Last-Modified when it was fetched`);
  return fecFileDay(head.lastModified);
}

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
  const pacOnly      = ONLY === "pas2";
  const cmteToCand   = pacOnly ? new Map<string, string>()
    : new Map([...parseCcl(fs.readFileSync(at("ccl.txt")))].filter(([, cand]) => candidateSet.has(cand)));
  const nonCandCmtes = pacOnly ? new Set<string>() : buildNonCandRecipientSet(parseCm24(fs.readFileSync(at("cm.txt"))), cmteToCand);
  const out: Inputs  = { candidateSet: [...candidateSet], cmteToCand: [...cmteToCand], nonCandCmtes: [...nonCandCmtes] };
  fs.writeFileSync(at("inputs.json"), JSON.stringify(out));
  say(
    `inputs: ${n(officials.length)} officials, ${n(candidateSet.size)} candidate ids, ` +
      `${n(cmteToCand.size)} candidate committees, ${n(nonCandCmtes.size)} other committees`,
  );
}

const readInputs = (): Inputs => JSON.parse(fs.readFileSync(at("inputs.json"), "utf8")) as Inputs;

// ---------------------------------------------------------------------------
// stage: the real individual stage one way, its two merged files kept
// ---------------------------------------------------------------------------

async function stage(variant: Variant): Promise<void> {
  const inp  = readInputs();
  if (inp.cmteToCand.length === 0) throw new Error("inputs.json has no committees: it was made with --only pas2");
  const dest = at(variant);
  const t0   = Date.now();
  fs.mkdirSync(dest, { recursive: true });
  const lines  = parseInt(arg("lines") ?? "", 10);
  const result = await streamIndivText(
    at("indiv.txt"), new Map(inp.cmteToCand), new Set(inp.candidateSet), new Set(inp.nonCandCmtes), WORK, parseKeepTxTypes(),
    {
      latestDateRule: ruleOf(variant), latestDateBound: boundOf(variant, `indiv${YY}.zip`),
      sortDirName: `sort-${variant}`, maxLines: lines > 0 ? lines : undefined,
    },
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
  say(`stage ${variant}: ${((Date.now() - t0) / 1000).toFixed(0)} s, peak rss ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB → ${dest}`);
}

// ---------------------------------------------------------------------------
// The groups two ways disagree on
// ---------------------------------------------------------------------------

/** The two sides of one comparison: what each is called, and what each counted. */
interface Sides<T> { older: T; newer: T }
const SIDES = ["older", "newer"] as const;
const zero = (): Sides<number> => ({ older: 0, newer: 0 });

/** One route's groups: how many, how many at the floor, and of those the year each side kept,
 *  how many it dated after the file and how many before the cycle's first day. */
interface Route { pairs: number; atFloor: number; years: Map<string, Sides<number>>; future: Sides<number>; early: Sides<number> }
const newRoute = (): Route => ({ pairs: 0, atFloor: 0, years: new Map(), future: zero(), early: zero() });

const FIRST_DAY = `${Number(CYCLE) - 1}-01-01`;

function see(c: Route, cents: number, kept: Sides<string>, lastDay: string): void {
  c.pairs++;
  if (cents < MIN_AGGREGATE_CENTS) return;
  c.atFloor++;
  for (const side of SIDES) {
    const iso  = isoOf(kept[side]);
    const year = iso === NO_DATE ? NO_DATE : iso.slice(0, 4);
    if (!c.years.has(year)) c.years.set(year, zero());
    c.years.get(year)![side]++;
    if (iso === NO_DATE) continue;
    if (iso > lastDay) c.future[side]++;
    if (iso < FIRST_DAY) c.early[side]++;
  }
}

interface Moved extends Sides<string> { route: string; who: string; recipient: string; cents: number; count: number }

/** Empty, or a string parseFecDate refuses: the writers store January 1 of the cycle year. */
const NO_DATE = "no date";
const isoOf = (raw: string): string => parseFecDate(raw) ?? NO_DATE;
const dayOf = (raw: string): number => Date.parse(`${isoOf(raw)}T00:00:00Z`);

function tally(rows: Moved[], key: (m: Moved) => string): string[] {
  const by = new Map<string, number>();
  for (const m of rows) by.set(key(m), (by.get(key(m)) ?? 0) + 1);
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `  ${k.padEnd(24)}${n(v).padStart(12)}  ${share(v, rows.length)}`);
}

function report(what: string, names: Sides<Variant>, all: Record<string, Route>, moved: Moved[], lastDay: string): void {
  const { older, newer } = names;
  say(`\n${what}: ${older} → ${newer}\nroute        pairs   moved            share |  at $200    moved            share    cents of the moved`);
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
  say(`\nevery pair at $200, by the year kept: route | year | ${older} | ${newer}`);
  for (const [route, c] of Object.entries(all)) {
    for (const [year, k] of [...c.years].sort(([a], [b]) => (a < b ? -1 : 1))) {
      say(`  ${route.padEnd(5)}${year.padEnd(8)}${n(k.older).padStart(12)}${n(k.newer).padStart(12)}`);
    }
    say(`  ${route.padEnd(5)}after the file's own day (${lastDay}): ${older} ${n(c.future.older)}, ${newer} ${n(c.future.newer)}`);
    say(`  ${route.padEnd(5)}before the cycle's first day (${FIRST_DAY}): ${older} ${n(c.early.older)}, ${newer} ${n(c.early.newer)}`);
  }
  say(`\nmoved at $200, year ${older} kept → year ${newer} keeps`);
  tally(floor, (m) => `${isoOf(m.older).replace(/-.*/, "")} → ${isoOf(m.newer).replace(/-.*/, "")}`).forEach(say);
  say(`moved at $200, month ${newer} keeps`);
  tally(floor, (m) => isoOf(m.newer).replace(/-\d\d$/, "")).forEach(say);

  const gaps = floor.map((m) => ({ m, days: Math.round((dayOf(m.newer) - dayOf(m.older)) / 86_400_000) }));
  const real = gaps.filter((g) => Number.isFinite(g.days)).sort((p, q) => p.days - q.days);
  if (real.length > 0) {
    const pct = (p: number): number => real[Math.min(real.length - 1, Math.floor(p * real.length))]!.days;
    say(`days between the two, at $200: median ${n(pct(0.5))}, p90 ${n(pct(0.9))}, widest ${n(real[real.length - 1]!.days)}`);
  }
  const line = (m: Moved): string => {
    const days = Math.round((dayOf(m.newer) - dayOf(m.older)) / 86_400_000);
    return `  ${m.who.slice(0, 8)} | ${m.route} | ${m.recipient} | ${m.cents} | ${m.count} | ${isoOf(m.older)} | ${isoOf(m.newer)} | ${Number.isFinite(days) ? days : "-"}`;
  };
  // A short list is printed whole, the pairs under the floor included.
  if (moved.length <= 50) {
    say(`every pair that differs: donor (cut) | route | recipient | cents | gifts | ${older} | ${newer} | days`);
    for (const m of moved) say(line(m));
    return;
  }
  say(`the 20 widest: donor (cut) | route | recipient | cents | gifts | ${older} | ${newer} | days`);
  for (const { m } of real.slice(-20).reverse()) say(line(m));
}

const gunzipLines = (file: string) =>
  readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });

/** The two kept `agg` files side by side. Any difference but the date stops the measure. */
async function movedIndiv(names: Sides<Variant>): Promise<void> {
  const older = gunzipLines(at(names.older, "agg.sorted.gz"))[Symbol.asyncIterator]();
  const newer = gunzipLines(at(names.newer, "agg.sorted.gz"))[Symbol.asyncIterator]();
  const all: Record<string, Route> = { C: newRoute(), M: newRoute() };
  const lastDay = fileDay(`indiv${YY}.zip`);
  const moved: Moved[] = [];
  for (;;) {
    const [x, y] = await Promise.all([older.next(), newer.next()]);
    if (x.done || y.done) {
      if (x.done !== y.done) throw new Error("one side has more groups: the runs differ by more than the rule");
      break;
    }
    const [key, cents, count, dateX] = x.value.split("\t") as [string, string, string, string];
    const [key2, cents2, count2, dateY] = y.value.split("\t") as [string, string, string, string];
    if (key !== key2 || cents !== cents2 || count !== count2) {
      throw new Error(`the runs differ by more than the rule: ${JSON.stringify(x.value)} / ${JSON.stringify(y.value)}`);
    }
    const [who, route, recipient] = key.split("\x1f") as [string, string, string];
    see(all[route]!, Number(cents), { older: dateX, newer: dateY }, lastDay);
    if (dateX !== dateY) {
      moved.push({ route, who, recipient, cents: Number(cents), count: Number(count), older: dateX, newer: dateY });
    }
  }
  report(`individual pairs, cycle ${CYCLE} (C candidate, M committee)`, names, all, moved, lastDay);
}

/**
 * pas2 through the pipeline's own aggregation each way, pair by pair: what the
 * bounded rule moves, then what the bound alone refuses. A refused date is later
 * than every date accepted, so a pair that had one is a pair `date` would have
 * given it.
 */
async function pac(): Promise<void> {
  const inp  = readInputs();
  const zip  = `pas2${YY}.zip`;
  const runs = await Promise.all(VARIANTS.map((v) =>
    aggregatePas2Text(at("pas2.txt"), new Set(inp.candidateSet), ruleOf(v), boundOf(v, zip))));
  const by = Object.fromEntries(VARIANTS.map((v, i) => [v, runs[i]!.aggregated])) as Record<Variant, (typeof runs)[number]["aggregated"]>;
  const lastDay = fileDay(zip);
  const compare = (names: Sides<Variant>): void => {
    if (by[names.older].size !== by[names.newer].size) throw new Error("the two ways hold different pairs");
    const all = { PAC: newRoute() };
    const moved: Moved[] = [];
    for (const [key, x] of by[names.older]) {
      const y = by[names.newer].get(key)!;
      if (x.totalCents !== y.totalCents || x.txCount !== y.txCount) throw new Error(`${key}: the two ways differ by more than the date`);
      const dates = { older: x.latestDate ?? "", newer: y.latestDate ?? "" };
      see(all.PAC, x.totalCents, dates, lastDay);
      if (dates.older !== dates.newer) {
        moved.push({ route: "PAC", who: x.cmteId, recipient: x.candId, cents: x.totalCents, count: x.txCount, ...dates });
      }
    }
    report(`PAC pairs, cycle ${CYCLE}`, names, all, moved, lastDay);
  };
  compare({ older: "text", newer: "bounded" });
  compare({ older: "date", newer: "bounded" });
}

async function main(): Promise<void> {
  if (!WORK) throw new Error("--work <dir> is required");
  fs.mkdirSync(WORK, { recursive: true });
  const step = arg("step");
  if (step === "fetch") {
    const files = FILES.filter((f) => f.zip.startsWith(ONLY));
    if (files.length === 0) throw new Error(`--only ${ONLY}: not one of ${FILES.map((f) => f.zip).join(", ")}`);
    await Promise.all(files.map(fetchOne));
  }
  else if (step === "inputs") await inputs();
  else if (step === "stage") await stage(variantArg("rule"));
  else if (step === "pac") await pac();
  else if (step === "moved") await movedIndiv({ older: variantArg("older", "text"), newer: variantArg("newer", "bounded") });
  else throw new Error("--step fetch | inputs | stage | pac | moved");
}

main().catch((err) => { console.error(err); process.exit(1); });
