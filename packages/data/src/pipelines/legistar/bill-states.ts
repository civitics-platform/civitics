/**
 * What each clerk says of every bill we hold, read again (cc-521, FIX-1588). By
 * hand only: `--states` on the bills' run. The weekly run never makes it, for a
 * bill the clerk touches is read by the weekly run itself.
 *
 *   tsx src/pipelines/legistar/bills.ts --states [--dry-run] [--metro <client>]
 *
 * One pass over a city's matters, 1,000 a page, each one's number and state. No
 * meeting, item or vote is asked for, no cursor moves, and no bill is made: a
 * matter we do not hold is counted and left to the pass. It writes
 * `proposals.status` and `metadata.legistar_status` where either differs, so a
 * second run writes nothing, and one that was cut goes on where it stopped.
 *
 * Dry unless the bills' switch is on. A city whose feed has stopped is read too,
 * while it answers: San Francisco's does. The feed is read whole before the
 * first write, and a row that is not that city's bill stops the city with
 * nothing written.
 *
 * The oldest matter is written first. A council's page lists its recent bills by
 * `updated_at` (get_gb_page_live), which every row written here moves.
 */

import type { Client } from "pg";
import { withDirectClient } from "../../lib/direct-pg-upsert";
import type { PipelineResult } from "../sync-log";
import { chunk, errMsg } from "../utils";
import { FeedRefused, type FeedBudget, type LegistarClient, type MatterState } from "./client";
import { sourceOf } from "./council-membership";
import { matterStatusToProposalStatus } from "./mappers";
import type { Metro } from "./metros";

/** A city's bound. San Francisco, the largest, asks 34 requests. */
export const STATES_BUDGET = { minutes: 10, requests: 300 } as const;

const WRITE_CHUNK = 500;

export interface StoredState { matter: number; id: string; client: string | null; status: string; word: string | null }
export interface NewState { id: string; status: string; word: string | null }

/** Our side of it, over a direct connection: a city is up to 34,000 rows, and one statement writes 500. */
export interface StatesStore {
  read: (source: string) => Promise<StoredState[]>;
  /** Rows written. `until` is a Date.now() instant: past it no further statement begins. */
  write: (client: string, rows: readonly NewState[], until: number) => Promise<number>;
}

export async function readStates(db: Pick<Client, "query">, source: string): Promise<StoredState[]> {
  const { rows } = await db.query(
    `SELECT r.external_id::int AS matter, p.id, p.metadata->>'legistar_client' AS client, p.status::text AS status, p.metadata->>'legistar_status' AS word
       FROM public.external_source_refs r JOIN public.proposals p ON p.id = r.entity_id
      WHERE r.source = $1 AND r.entity_type = 'proposal'`, [source]);
  return rows as StoredState[];
}

/** One statement, its own transaction. It merges into `metadata`, so another key written meanwhile stays. */
export async function writeStates(db: Pick<Client, "query">, client: string, rows: readonly NewState[]): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE public.proposals p
        SET status = u.status::public.proposal_status, metadata = p.metadata || jsonb_build_object('legistar_status', u.word)
       FROM unnest($1::uuid[], $2::text[], $3::text[]) AS u(id, status, word)
      WHERE p.id = u.id AND p.metadata->>'legistar_client' = $4
        AND (p.status::text IS DISTINCT FROM u.status OR p.metadata->>'legistar_status' IS DISTINCT FROM u.word)`,
    [rows.map((r) => r.id), rows.map((r) => r.status), rows.map((r) => r.word), client]);
  return rowCount ?? 0;
}

export const DIRECT_STORE: StatesStore = {
  read: (source) => withDirectClient((db) => readStates(db, source)),
  write: (client, rows, until) => withDirectClient(async (db) => {
    await db.query("SET statement_timeout = '60s'");
    let n = 0;
    for (const some of chunk([...rows], WRITE_CHUNK)) {
      if (Date.now() >= until) break;
      n += await writeStates(db, client, some);
    }
    return n;
  }),
};

export interface CityStates {
  city: string;
  matters: number;
  /** In the feed and not among our rows. */
  not_held: number;
  same: number;
  /** Bills whose status changes, by the clerk's word, largest first. */
  moved: Array<{ word: string | null; from: string; to: string; bills: number }>;
  /** Bills whose status stands, and that only gain the clerk's word. */
  word_only: number;
  /** Rows to write, and rows written: 0 when dry, fewer when the minutes ran out. */
  planned: number; written: number;
  requests: number; refusals: number; waited_s: number; read_s: number; write_s: number;
}

/** What differs, the oldest matter first. */
export function planStates(feed: readonly MatterState[], stored: readonly StoredState[], client: string): Pick<CityStates, "not_held" | "same" | "moved" | "word_only"> & { rows: NewState[] } {
  const strange = stored.find((s) => s.client !== client);
  if (strange) throw new Error(`matter ${strange.matter} is bound to ${strange.id}, which is not a bill of ${client}: nothing written`);
  const held = new Map(stored.map((s) => [s.matter, s])), moved = new Map<string, CityStates["moved"][number]>(), rows: NewState[] = [];
  let not_held = 0, same = 0, word_only = 0;
  for (const m of [...feed].sort((a, b) => a.MatterId - b.MatterId)) {
    const had = held.get(m.MatterId), word = m.MatterStatusName, status = matterStatusToProposalStatus(word);
    if (had === undefined) { not_held++; continue; }
    if (had.status === status && had.word === word) { same++; continue; }
    rows.push({ id: had.id, status, word });
    if (had.status === status) { word_only++; continue; }
    const key = JSON.stringify([word, had.status]), e = moved.get(key) ?? { word, from: had.status, to: status, bills: 0 };
    e.bills++;
    moved.set(key, e);
  }
  return { rows, not_held, same, word_only, moved: [...moved.values()].sort((a, b) => b.bills - a.bills) };
}

export async function rereadCity(metro: Metro, feed: LegistarClient, store: StatesStore, opts: { apply: boolean; until: number }): Promise<CityStates> {
  const t0 = Date.now(), answer = await feed.fetchMatterStates(), stored = await store.read(`${sourceOf(metro)}:matter`);
  const { rows, ...plan } = planStates(answer, stored, metro.client), t1 = Date.now();
  const written = opts.apply && rows.length > 0 ? await store.write(metro.client, rows, opts.until) : 0;
  return {
    city: metro.name, matters: answer.length, ...plan, planned: rows.length, written,
    requests: feed.requests, refusals: feed.refusals, waited_s: Math.round(feed.waited / 1000), read_s: Math.round((t1 - t0) / 1000), write_s: Math.round((Date.now() - t1) / 1000),
  };
}

export function reportStates(run: CityStates, apply: boolean): void {
  console.info(`  ${run.city}: ${run.matters} bills in the feed; ${run.requests} requests, ${run.read_s} s to read${apply ? `, ${run.write_s} s to write` : ""}${run.refusals > 0 ? `, ${run.refusals} refused, ${run.waited_s} s waited` : ""}`);
  const n = run.moved.reduce((sum, m) => sum + m.bills, 0);
  console.info(`    ${apply ? "" : "would change "}status ${n}, the clerk's word alone ${run.word_only}, the same ${run.same}, not held ${run.not_held}${apply ? `; rows written ${run.written} of ${run.planned}` : ""}`);
  for (const m of run.moved) console.info(`      "${m.word ?? ""}": ${m.from} → ${m.to} ${m.bills}`);
}

/** The run over the cities. bills.ts holds the switch, the arguments and the log row. */
export async function rereadStates(metros: readonly Metro[], opts: { apply: boolean; minutes: number; requests: number }, outside: { feed: (metro: Metro, budget: FeedBudget) => LegistarClient; states: StatesStore }): Promise<PipelineResult> {
  const { apply, minutes, requests } = opts, runs: CityStates[] = [], failures: Array<{ city: string; why: string; feed: boolean }> = [];
  for (const metro of metros) {
    const until = Date.now() + minutes * 60_000;
    try {
      const run = await rereadCity(metro, outside.feed(metro, { requests, until }), outside.states, { apply, until });
      reportStates(run, apply);
      runs.push(run);
      if (apply && run.written < run.planned) failures.push({ city: metro.name, why: `${run.planned - run.written} rows were not written: run it again`, feed: false });
    } catch (err) {
      console.error(`  ✗ ${metro.name}: ${errMsg(err)}`);
      failures.push({ city: metro.name, why: errMsg(err), feed: err instanceof FeedRefused });
    }
  }
  const written = runs.reduce((n, r) => n + r.written, 0);
  console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. Written: ${written}${failures.length > 0 ? `; failed: ${failures.map((f) => f.city).join(", ")}` : ""}`);
  return { inserted: 0, updated: written, failed: failures.length, estimatedMb: 0, metadata: { dry_run: !apply, budget: { minutes, requests }, failures, cities: Object.fromEntries(runs.map(({ city, ...r }) => [city, r])) } };
}
