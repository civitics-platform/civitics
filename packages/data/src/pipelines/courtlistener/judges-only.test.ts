/**
 * cc-508 K: --judges-only brings the courts and the judges, with their link to
 * the Federal Judicial Center, writes a log row under its own name, and asks for
 * no opinion; the full run still asks for them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { noDatabase } from "../../__tests__/lib/no-database";
import type { PipelineResult } from "../sync-log";
import { parseArgs, runCourtListenerPipeline } from "./index";

// refreshPrimarySourceDirect() opens its own connection, whatever client it is handed.
noDatabase();

type Row = Record<string, unknown>;

/** Every table empty; an insert is kept and given an id. */
function store() {
  const inserted: Record<string, Row[]> = {};
  const from = (table: string) => {
    let rows: Row[] = [];
    const answer = () => ({ data: rows, error: null, count: 0 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = new Proxy({}, {
      get: (_, name) => {
        if (name === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok);
        if (name === "single" || name === "maybeSingle") return () => Promise.resolve({ data: rows[0] ?? null, error: null });
        if (name === "insert") return (v: Row | Row[]) => { rows = [v].flat().map((r, i) => ({ id: `${table}-${(inserted[table] ?? []).length + i}`, ...r })); (inserted[table] ??= []).push(...rows); return q; };
        return () => q;
      },
    });
    return q;
  };
  return { db: { from, rpc: async () => ({ data: 0, error: null }) }, inserted };
}

const position = (id: number, last: string, fjc_id: number | null) => ({
  id, court: { id: "ca5" }, court_full_name: "Fifth", position_type: "jud", date_start: "2020-07-03", date_termination: null, person: { id, name_full: `Cory ${last}`, name_first: "Cory", name_last: last, date_dob: null, fjc_id },
});

async function run(judgesOnly: boolean, positions: () => Response) {
  const asked: string[] = [], log: unknown[] = [], real = globalThis.fetch, { db, inserted } = store();
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname.split("/").at(-2)!;
    asked.push(path);
    return path === "positions" ? positions() : Response.json({ count: 0, next: null, results: [] });
  }) as typeof fetch;
  try {
    const result = await runCourtListenerPipeline("key", "us", { judgesOnly, db, sync: {
      startSync: async (p) => { log.push(p); return "log"; }, completeSync: async (_, r) => { log.push(r); }, failSync: async (_, why) => { log.push(why); },
    } });
    return { asked, log, inserted, result };
  } finally {
    globalThis.fetch = real;
  }
}
const two = () => Response.json({ count: 2, next: null, results: [position(1, "Wilson", 8479971), position(2, "Unlinked", null)] });
type Judges = { inserted: number; fetched: number; linked_to_fjc: number; failed: number; cut_short: string | null };
const judgesOf = (r: PipelineResult): Judges => r.metadata!["judges"] as Judges;

test("K: the courts, the judges, its own log row; no opinion is asked for", async () => {
  const { asked, log, inserted, result } = await run(true, two);
  assert.deepEqual([asked, log[0], log.length], [["positions"], "courtlistener_judges", 2]);
  assert.deepEqual([inserted["governing_bodies"]!.length, inserted["officials"]!.map((o) => o["source_ids"]), inserted["proposals"]], [14, [{ courtlistener_person_id: "1", fjc_jid: "8479971" }, { courtlistener_person_id: "2" }], undefined]);
  assert.deepEqual([judgesOf(result), result.metadata!["judges_only"]], [{ inserted: 2, updated: 0, unchanged: 0, failed: 0, fetched: 2, linked_to_fjc: 1, cut_short: null }, true]);
});

test("K: a run the quota ends says so in its log row", async () => {
  const { result } = await run(true, () => new Response("Request was throttled. Rate exceeded: 125/day", { status: 429 }));
  assert.match(judgesOf(result).cut_short ?? "", /quota/);
  assert.equal(judgesOf(result).fetched, 0);
});

test("K: without the flag the run is the whole one, under its old name", async () => {
  const { asked, log } = await run(false, two);
  assert.deepEqual([asked.filter((a) => a === "clusters").length, log[0]], [14, "courtlistener"]);
});

test("K: the arguments, and nothing else", () => {
  assert.deepEqual([parseArgs([]), parseArgs(["--allow-prod", "--", "--judges-only"])], [{ judgesOnly: false }, { judgesOnly: true }]);
  for (const bad of [["--judgesonly"], ["--judges-only", "x"]]) assert.ok("error" in parseArgs(bad));
});
