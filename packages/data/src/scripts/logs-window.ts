/**
 * cc-403 — what the Logs endpoint holds for one short window, read-only.
 *
 *   pnpm --filter @civitics/data data:logs:window:prod -- --start <iso> --end <iso> [--like <substring>]
 *        [--source postgres_logs[,supavisor_logs,…]] [--first <n>] [--json]
 *   pnpm --filter @civitics/data data:logs:window:prod -- --start <iso> --end <iso> --by-source [--json]
 *
 * WHY THIS EXISTS. cc-399 dated a swap step to the minute it left (02:10:22 →
 * 02:12:22Z 12-11) and could not name what left: no job row ended in that
 * minute. The question "which session or process ended here" is a raw-lines
 * question, and the census reads only aggregates. This reads the lines.
 *
 * TWO MODES, one Logs call each:
 *   lines        every line of the given sources in the window, oldest first;
 *                with --like, only lines whose message contains the substring.
 *                Each line's `session_id` (Postgres' `%c`: "<start, hex
 *                seconds>.<pid, hex>") is decoded, so a line names when its
 *                session began even with log_connections off. --first <n> keeps
 *                the first n lines of each source (client-side; the read is
 *                whole).
 *   --by-source  lines a minute by source, for every source with a line in the
 *                window: a service that stopped or restarted shows here.
 *
 * NO POSTGRES, as the census: everything is the one Logs helper
 * (`packages/db/src/supabase-logs.ts` — `queryLogLines`, `queryLinesBySource`;
 * the SQL, the range and the unit live there). The 24 h ceiling, the 1000-row
 * cap (read as dark: halve the window and read both halves), 10 calls a minute
 * per token and the 7-day retention are the helper's.
 *
 * EXIT CODES: 0 a reading (including no line), 2 dark or the key missing,
 * 8 the endpoint or a field it names is gone — the census's codes.
 */

import {
  LOG_LINE_FIELDS,
  isLogsSourceName,
  queryLinesBySource,
  queryLogLines,
  sanitizeLike,
  sqlLinesBySource,
  sqlLogLines,
  type LogsAnswer,
  type LogsLine,
} from "@civitics/db";

const TIMEOUT_MS = 30_000;
const MAX_WINDOW_MINUTES = 60;

interface Args {
  startMs: number;
  endMs: number;
  like: string | null;
  sources: string[];
  first: number | null;
  bySource: boolean;
  json: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let startMs = NaN;
  let endMs = NaN;
  let like: string | null = null;
  let sources = ["postgres_logs"];
  let first: number | null = null;
  let bySource = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1];
    switch (argv[i]) {
      case "--start":
        startMs = Date.parse(String(v));
        i++;
        break;
      case "--end":
        endMs = Date.parse(String(v));
        i++;
        break;
      case "--like": {
        const s = sanitizeLike(String(v));
        if (s === null) throw new Error(`--like must be 1–120 of [A-Za-z0-9_. :/-]: ${v}`);
        like = s;
        i++;
        break;
      }
      case "--source":
        sources = String(v).split(",").map((s) => s.trim()).filter(Boolean);
        for (const s of sources) if (!isLogsSourceName(s)) throw new Error(`--source ${s} is not a source name`);
        i++;
        break;
      case "--first":
        first = Number(v);
        if (!Number.isInteger(first) || first < 1) throw new Error(`--first must be a positive integer: ${v}`);
        i++;
        break;
      case "--by-source":
        bySource = true;
        break;
      case "--json":
        json = true;
        break;
      case "--":
        break;
      default:
        throw new Error(`unknown flag ${argv[i]}`);
    }
  }
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) throw new Error("--start and --end are required ISO timestamps");
  if (endMs <= startMs) throw new Error("--end must be after --start");
  if (endMs - startMs > MAX_WINDOW_MINUTES * 60_000) {
    throw new Error(`a raw read is for a short window: at most ${MAX_WINDOW_MINUTES} min`);
  }
  if (bySource && (like !== null || first !== null)) throw new Error("--by-source takes no --like or --first");
  return { startMs, endMs, like, sources, first, bySource, json };
}

/** Postgres' `%c` session id → its start and pid. Null on any other shape. */
function decodeSessionId(id: string): { startedAt: string; pid: number } | null {
  const m = /^([0-9a-f]{1,12})\.([0-9a-f]{1,8})$/.exec(id);
  if (!m) return null;
  const secs = parseInt(m[1]!, 16);
  if (secs < 1e9 || secs > 1e10) return null;
  return { startedAt: new Date(secs * 1000).toISOString().replace(".000Z", "Z"), pid: parseInt(m[2]!, 16) };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** The answer's kind → exit code, after printing what it said. True when there are rows to read. */
function settle<T>(a: LogsAnswer<T>, json: boolean): a is Extract<LogsAnswer<T>, { kind: "rows" }> {
  if (a.kind === "rows") return true;
  const code = a.kind === "unavailable" ? 8 : 2;
  if (json) console.info(JSON.stringify({ kind: a.kind, detail: a.detail }, null, 2));
  else console.info(`[logs-window] ${a.kind}: ${a.detail} (exit ${code})`);
  process.exitCode = code;
  return false;
}

function keepFirst(rows: readonly LogsLine[], n: number | null): LogsLine[] {
  if (n === null) return [...rows];
  const seen = new Map<string, number>();
  return rows.filter((r) => {
    const k = seen.get(r.source) ?? 0;
    seen.set(r.source, k + 1);
    return k < n;
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = process.env["SUPABASE_MANAGEMENT_API_KEY"];
  if (!token) {
    console.error("[logs-window] SUPABASE_MANAGEMENT_API_KEY is not set; run the :prod package script, which passes --env-file.");
    process.exitCode = 2;
    return;
  }
  const window = { start: iso(args.startMs), end: iso(args.endMs) };
  const requestedAt = new Date().toISOString();

  if (args.bySource) {
    const a = await queryLinesBySource({ startMs: args.startMs, endMs: args.endMs, token, timeoutMs: TIMEOUT_MS });
    if (!settle(a, args.json)) return;
    if (args.json) {
      console.info(JSON.stringify({ requested_at: requestedAt, window, sql: sqlLinesBySource(), rows: a.rows.map((r) => ({ minute: iso(r.startMs), source: r.source, lines: r.lines })) }, null, 2));
      return;
    }
    const sources = [...new Set(a.rows.map((r) => r.source))].sort();
    const minutes = [...new Set(a.rows.map((r) => r.startMs))].sort((x, y) => x - y);
    console.info(`[logs-window] lines a minute by source, ${window.start} → ${window.end} (requested ${requestedAt})`);
    console.info(`  ${"minute".padEnd(17)}  ${sources.map((s) => s.padStart(16)).join("  ")}`);
    for (const m of minutes) {
      const cells = sources.map((s) => String(a.rows.find((r) => r.startMs === m && r.source === s)?.lines ?? 0).padStart(16));
      console.info(`  ${iso(m).slice(0, 16)}Z  ${cells.join("  ")}`);
    }
    return;
  }

  const a = await queryLogLines({ startMs: args.startMs, endMs: args.endMs, sources: args.sources, like: args.like, token, timeoutMs: TIMEOUT_MS });
  if (!settle(a, args.json)) return;
  const rows = keepFirst(a.rows, args.first);
  const withSession = rows.map((r) => ({ ...r, session: decodeSessionId(r.parsed.session_id) }));
  if (args.json) {
    console.info(JSON.stringify({ requested_at: requestedAt, window, sources: args.sources, like: args.like, first: args.first, read: a.rows.length, sql: sqlLogLines(args.sources, args.like), rows: withSession }, null, 2));
    return;
  }
  console.info(`[logs-window] ${a.rows.length} line(s) of ${args.sources.join(", ")}${args.like ? ` matching '${args.like}'` : ""}, ${window.start} → ${window.end} (requested ${requestedAt})`);
  for (const r of withSession) {
    const parsed = LOG_LINE_FIELDS.filter((f) => r.parsed[f] !== "").map((f) => `${f}=${r.parsed[f]}`).join(" ");
    const session = r.session ? ` session started ${r.session.startedAt} pid ${r.session.pid}` : "";
    console.info(`\n${r.at}  ${r.source}  ${r.severity}${session}\n  ${parsed}\n  ${r.message}${r.query ? `\n  query: ${r.query}` : ""}`);
  }
}

main().catch((err) => {
  console.error(`[logs-window] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
