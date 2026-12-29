/**
 * The cities' bills, meetings and votes (cc-518). Runs weekly in the nightly,
 * after the councils' pass, which says who the votes can name; by hand; and as
 * the second half of the full Legistar ingest.
 *
 * What a run asks, one city after another: the bodies; every matter changed
 * since the cursor; every meeting from the cursor on, those ahead among them;
 * each meeting's items; and, for the council's own meetings, the votes of each
 * item the clerk marked passed or failed. Austin's clerk marks none and its feed
 * holds no vote. A committee's votes are left where they are: they recommend
 * ("pass", "confirm"), and our pages head every city roll "Votes on passage or
 * confirmation" (public.vote_roll_class classes federal rolls alone).
 *
 * THE SWITCH. The weekly run writes only when `pipeline_state`
 * `legistar_bills_apply` reads exactly {"enabled": true}. Otherwise it is dry:
 * it asks the feed, decides everything, prints the counts, and writes only its
 * own data_sync_log row, which carries `metadata.dry_run`. It moves no cursor.
 *
 * THE BOUND. A city has BUDGET.requests and BUDGET.minutes. At either, or at
 * three refusals in a row, its run ends, and its cursor
 * (`pipeline_state` `legistar_<client>_last_run`) goes to the day of the meeting
 * it was at: everything before that day is written.
 *
 * A city whose newest bill is over ALIVE_MONTHS old is a feed that has stopped,
 * and is left out: San Francisco's, since 2020. OPERATIONS §The cities' bills.
 *
 *   tsx src/pipelines/legistar/bills.ts [--dry-run] [--metro <client>] [--max-minutes <n>] [--max-requests <n>]
 *   tsx src/pipelines/legistar/bills.ts --states …   (what the clerk says of every bill, and nothing else: bill-states.ts)
 */

import { createAdminClient, rowsOrThrow } from "@civitics/db";
import { slugifyGoverningBodies } from "../../lib/slugify-governing-bodies";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { chunk, errMsg } from "../utils";
import { DIRECT_STORE, rereadStates, STATES_BUDGET, type StatesStore } from "./bill-states";
import { BudgetSpent, FeedRefused, LegistarClient, type FeedBudget } from "./client";
import { applySwitch, councilBody, rowOfPerson, sourceOf } from "./council-membership";
import { ALIVE_MONTHS, monthsBefore } from "./council-rule";
import { legistarVoteValue, tookAVote } from "./mappers";
import { METRO_CLIENTS, type Metro } from "./metros";
import type { LegistarEvent, MetroConfig } from "./types";
import { add, lookupRefs, nothing, writeBodies, writeEvents, writeItems, writeMatters, writeVotes, type VoteInput, type Written } from "./writer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const PIPELINE = "legistar_bills";
/** The re-read's own name in data_sync_log, so it never reads as the weekly run's last. */
const STATES_PIPELINE = "legistar_bill_states";

/** `pipeline_state` key: exactly {"enabled": true} lets the weekly run write. */
export const APPLY_SWITCH_KEY = "legistar_bills_apply";

/** A city's bound. */
export const BUDGET = { minutes: 15, requests: 1500 } as const;

/**
 * How far behind the cursor a run asks again. A vote is in the feed the evening
 * of its meeting; the rest is for a clerk who corrects one, and for a meeting
 * that did not answer. What has not changed is not written again.
 */
export const OVERLAP_DAYS = 14;

/** With no cursor: every matter, and the meetings of the last 90 days. */
const FIRST_RUN_DAYS = 90;

export const cursorKey = (metro: Pick<Metro, "client">): string => `legistar_${metro.client}_last_run`;

const dayBefore = (at: string, days: number): string => new Date(Date.parse(at) - days * 86_400_000).toISOString();

type Kind = "bodies" | "bills" | "meetings" | "items" | "votes";
export interface CityBills {
  city: string;
  /** Where the run began to read, and where the cursor goes: null when it stays. */
  since: string | null;
  cursor: string | null;
  asked: { matters: number; meetings: number };
  written: Record<Kind, Written>;
  renumbered: number;
  /** New matters that call themselves a test, not brought in. */
  tests: number;
  /** Votes not stored: of a person we hold no row for, of one marked never a member (cc-508), of a bill with no number of its own, and in a word we do not know. */
  left_out: { no_row: number; never_member: number; no_bill: number; words: Record<string, number> };
  /** Meetings that did not answer. The next runs ask again for OVERLAP_DAYS. */
  unread: number[];
  /** Why the run ended before the last meeting. */
  stopped: { by: "budget" | "refused"; why: string } | null;
  requests: number; refusals: number; waited_s: number; wall_s: number;
}

// ---------------------------------------------------------------------------
// One city
// ---------------------------------------------------------------------------

/** Which of these rows of ours are marked as nobody who ever sat on the council. */
async function neverMembers(db: Db, ids: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const some of chunk([...ids], 200)) {
    out.push(...rowsOrThrow<{ id: string }>(await db.from("officials").select("id").in("id", some).eq("metadata->>council_member", "false"), "legistar voters").map((r) => r.id));
  }
  return out;
}

export async function runCityBills(db: Db, metro: Metro, feed: LegistarClient, opts: { apply: boolean; now: Date }): Promise<CityBills> {
  const { apply, now } = opts, t0 = Date.now();
  const config: MetroConfig = { ...metro, source: sourceOf(metro), jurisdictionId: (await councilBody(db, metro)).jurisdiction_id };
  const [state] = rowsOrThrow<{ value: { last_run?: string } | null }>(await db.from("pipeline_state").select("value").eq("key", cursorKey(metro)), "legistar cursor");
  const cursor = state?.value?.last_run ?? null;

  const run: CityBills = {
    city: metro.name, since: cursor && dayBefore(cursor, OVERLAP_DAYS), cursor: null, asked: { matters: 0, meetings: 0 },
    written: { bodies: nothing(), bills: nothing(), meetings: nothing(), items: nothing(), votes: nothing() }, renumbered: 0, tests: 0,
    left_out: { no_row: 0, never_member: 0, no_bill: 0, words: {} }, unread: [], stopped: null, requests: 0, refusals: 0, waited_s: 0, wall_s: 0,
  };
  /** Everything before this is written; null until the first meeting. */
  let reached: string | null = null;

  try {
    const bodies = await writeBodies(db, await feed.fetchBodies(), config, apply);
    add(run.written.bodies, bodies.written);
    if (apply && bodies.made.length > 0) await slugifyGoverningBodies(db);

    const matters = await feed.fetchMatters(run.since ?? undefined);
    run.asked.matters = matters.length;
    const bills = await writeMatters(db, matters, config, bodies.ids, apply);
    add(run.written.bills, bills.written);
    run.renumbered = bills.renumbered;
    run.tests = bills.tests;

    const events = await feed.fetchEvents((run.since ?? dayBefore(now.toISOString(), FIRST_RUN_DAYS)).slice(0, 10));
    run.asked.meetings = events.length;
    const meetings = await writeEvents(db, events, config, bodies.ids, now, apply);
    add(run.written.meetings, meetings.written);

    const persons = await rowOfPerson(db, metro), newMeetings = new Set(meetings.made), newBills = new Set(bills.made);
    /** Rows a vote named → marked never a member. */
    const never = new Map<string, boolean>();

    const oneMeeting = async (event: LegistarEvent, id: string): Promise<void> => {
      const day = event.EventDate.slice(0, 10), items = await feed.fetchEventItems(event.EventId);
      // An item can name a matter nobody has touched since the cursor.
      const unseen = [...new Set(items.flatMap((i) => i.EventItemMatterId ?? []))].filter((m) => !bills.ids.has(m));
      if (unseen.length > 0) for (const [matter, bill] of await lookupRefs(db, `${config.source}:matter`, "proposal", unseen)) bills.ids.set(matter, bill);

      const asked: Array<Omit<VoteInput, "official" | "item"> & { person: number; eventItem: number }> = [];
      for (const item of items) {
        const bill = item.EventItemMatterId ? bills.ids.get(item.EventItemMatterId) : undefined;
        if (event.EventBodyId !== metro.councilBodyId || !tookAVote(item) || bill === undefined) continue;
        for (const vote of await feed.fetchVotes(item.EventItemId)) {
          if (legistarVoteValue(vote.VoteValueName ?? "") === null) { const w = vote.VoteValueName ?? "(none)"; run.left_out.words[w] = (run.left_out.words[w] ?? 0) + 1; continue; }
          asked.push({ vote, bill, day, person: vote.VotePersonId, eventItem: item.EventItemId });
        }
      }

      // The meeting's answers are all here: only now is any of it written.
      const stored = await writeItems(db, items, { id, made: newMeetings.has(id) }, bills.ids, config, apply);
      add(run.written.items, stored.written);
      const fresh = [...new Set(asked.flatMap((v) => persons.get(v.person) ?? []))].filter((o) => !never.has(o));
      if (fresh.length > 0) { const marked = new Set(await neverMembers(db, fresh)); for (const o of fresh) never.set(o, marked.has(o)); }
      const votes: VoteInput[] = [];
      for (const { person, eventItem, ...v } of asked) {
        const official = persons.get(person);
        if (official === undefined) run.left_out.no_row++;
        else if (never.get(official)) run.left_out.never_member++;
        else votes.push({ ...v, official, item: stored.ids.get(eventItem) ?? null });
      }
      const { no_bill, ...written } = await writeVotes(db, votes, config, apply, newBills);
      run.left_out.no_bill += no_bill;
      add(run.written.votes, written);
    };

    for (const [i, event] of events.entries()) {
      const id = meetings.ids.get(event.EventId);
      reached = `${event.EventDate.slice(0, 10)}T00:00:00.000Z`;
      if (id === undefined) continue;
      try {
        await oneMeeting(event, id);
      } catch (err) {
        if (!(err instanceof FeedRefused) || feed.refusing) throw err;
        console.warn(`    ${metro.name}: meeting ${event.EventId} did not answer: ${err.message}`);
        run.unread.push(event.EventId);
      }
      if ((i + 1) % 25 === 0) console.info(`    ${metro.name}: ${i + 1} of ${events.length} meetings, ${feed.requests} requests, ${run.written.votes.made} new votes`);
    }
    reached = now.toISOString();
  } catch (err) {
    if (!(err instanceof BudgetSpent || err instanceof FeedRefused)) throw err;
    run.stopped = { by: err instanceof BudgetSpent ? "budget" : "refused", why: err.message };
  }

  // Never back, and never past now: the meetings asked for run from before the cursor to weeks ahead.
  // A row that was not written holds the cursor, so the next run asks for it again.
  const failed = Object.values(run.written).reduce((n, w) => n + w.failed, 0);
  if (reached !== null && failed === 0) {
    const to = [cursor ?? reached, reached].sort().at(-1)!, last = to < now.toISOString() ? to : now.toISOString();
    if (last !== cursor) run.cursor = last;
  }
  if (apply && run.cursor !== null) {
    const { error } = await db.from("pipeline_state").upsert({ key: cursorKey(metro), value: { last_run: run.cursor, matters: run.asked.matters, meetings: run.asked.meetings }, updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (error) throw new Error(`the cursor was not written: ${error.message}`);
  }
  Object.assign(run, { requests: feed.requests, refusals: feed.refusals, waited_s: Math.round(feed.waited / 1000), wall_s: Math.round((Date.now() - t0) / 1000) });
  return run;
}

export function reportBills(run: CityBills, apply: boolean): void {
  console.info(`  ${run.city}: since ${run.since?.slice(0, 10) ?? "the beginning"}: ${run.asked.matters} matters and ${run.asked.meetings} meetings asked for; ${run.requests} requests, ${run.wall_s} s${run.refusals > 0 ? `, ${run.refusals} refused, ${run.waited_s} s waited` : ""}`);
  for (const [kind, w] of Object.entries(run.written)) console.info(`    ${kind.padEnd(9)}${apply ? "new" : "would make"} ${w.made}, ${apply ? "changed" : "would change"} ${w.changed}, the same ${w.same}${w.failed > 0 ? `, FAILED ${w.failed}` : ""}`);
  if (run.renumbered > 0) console.info(`    bills given their own number: ${run.renumbered}`);
  if (run.tests > 0) console.info(`    matters that call themselves a test, left out: ${run.tests}`);
  const { words, ...left } = run.left_out;
  if (Object.values(left).some((n) => n > 0)) console.warn(`    votes left out: ${left.no_row} by people with no row, ${left.never_member} by rows marked never a member, ${left.no_bill} on a bill with no number of its own`);
  for (const [word, n] of Object.entries(words)) console.warn(`    votes left out: "${word}" is no word we know (${n})`);
  if (run.unread.length > 0) console.warn(`    meetings that did not answer: ${run.unread.join(", ")}`);
  if (run.stopped) console.warn(`    STOPPED: ${run.stopped.why}`);
  console.info(`    cursor: ${run.cursor === null ? "stays" : `${apply ? "" : "would go "}to ${run.cursor}`}`);
}

// ---------------------------------------------------------------------------
// The weekly pass
// ---------------------------------------------------------------------------

export interface BillsOptions { dryRun: boolean; states: boolean; metro: string | undefined; minutes: number; requests: number }

/** What a run asks of outside itself, so a test can answer for it. */
export interface BillsOutside {
  feed: (metro: Metro, budget: FeedBudget) => LegistarClient;
  now: () => Date;
  states: StatesStore;
  startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync;
}
const OUTSIDE: BillsOutside = { feed: (m, budget) => new LegistarClient(m.client, budget), now: () => new Date(), states: DIRECT_STORE, startSync, completeSync, failSync };

export async function runLegistarBillsPipeline(opts: Partial<BillsOptions> = {}, db: Db = createAdminClient(), outside: BillsOutside = OUTSIDE): Promise<PipelineResult> {
  console.info(opts.states ? "\n=== The cities' bills: what each clerk says of them ===" : "\n=== The cities' bills, meetings and votes ===");
  const logId = await outside.startSync(opts.states ? STATES_PIPELINE : PIPELINE);
  try {
    const { on, why } = await applySwitch(db, APPLY_SWITCH_KEY), apply = on && opts.dryRun !== true;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);
    const bound = opts.states ? STATES_BUDGET : BUDGET, minutes = opts.minutes ?? bound.minutes, requests = opts.requests ?? bound.requests;
    const metros = METRO_CLIENTS.filter((m) => opts.metro === undefined || m.client === opts.metro);
    if (opts.states) {
      const result = await rereadStates(metros, { apply, minutes, requests }, outside);
      await outside.completeSync(logId, result);
      return result;
    }
    const runs: CityBills[] = [], left_out: Array<{ city: string; newest_bill: string | null }> = [], failures: Array<{ city: string; why: string; feed: boolean }> = [];

    for (const metro of metros) {
      try {
        const now = outside.now(), day = now.toISOString().slice(0, 10), feed = outside.feed(metro, { requests, until: Date.now() + minutes * 60_000 });
        const newest = await feed.newestBillDay(day);
        // The councils' own test (council-rule.ts), on the bills' newest day.
        if (newest === null || newest < monthsBefore(day, ALIVE_MONTHS)) {
          console.info(`  ${metro.name}: left out. Its feed has stopped: the newest bill is of ${newest ?? "no day"}`);
          left_out.push({ city: metro.name, newest_bill: newest });
          continue;
        }
        const run = await runCityBills(db, metro, feed, { apply, now });
        reportBills(run, apply);
        runs.push(run);
        if (run.stopped?.by === "refused") failures.push({ city: metro.name, why: run.stopped.why, feed: true });
        const lost = Object.values(run.written).reduce((n, w) => n + w.failed, 0);
        if (lost > 0) failures.push({ city: metro.name, why: `${lost} rows were not written`, feed: false });
      } catch (err) {
        console.error(`  ✗ ${metro.name}: ${errMsg(err)}`);
        failures.push({ city: metro.name, why: errMsg(err), feed: err instanceof FeedRefused });
      }
    }

    const sum = (k: keyof Written): number => runs.reduce((n, r) => n + Object.values(r.written).reduce((m, w) => m + w[k], 0), 0);
    const result: PipelineResult = {
      inserted: apply ? sum("made") : 0, updated: apply ? sum("changed") : 0, failed: failures.length, estimatedMb: 0,
      metadata: { dry_run: !apply, budget: { minutes, requests }, failures, left_out, cities: Object.fromEntries(runs.map(({ city, ...r }) => [city, r])) },
    };
    await outside.completeSync(logId, result);
    console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. New: ${result.inserted}, changed: ${result.updated}${failures.length > 0 ? `; failed: ${failures.map((f) => f.city).join(", ")}` : ""}`);
    return result;
  } catch (err) {
    await outside.failSync(logId, errMsg(err));
    throw err;
  }
}

/** An unknown flag is an error: a mistyped --dry-run must not become a run that writes. */
export function parseBillsArgs(argv: readonly string[]): BillsOptions | { error: string } {
  const out: BillsOptions = { dryRun: false, states: argv.includes("--states"), metro: undefined, ...(argv.includes("--states") ? STATES_BUDGET : BUDGET) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--" || a === "--allow-prod" || a === "--states") continue; // pnpm's own, and createAdminClient's guard, which the prod key carries
    if (a === "--dry-run") { out.dryRun = true; continue; }
    const value = argv[i + 1];
    if (!["--metro", "--max-minutes", "--max-requests"].includes(a)) return { error: `unknown argument ${a}` };
    if (!value || value.startsWith("--")) return { error: `${a} needs a value` };
    i++;
    if (a === "--metro") {
      if (!METRO_CLIENTS.some((m) => m.client === value)) return { error: `--metro is one of ${METRO_CLIENTS.map((m) => m.client).join(", ")}` };
      out.metro = value;
    } else {
      const n = Number(value);
      if (!(n > 0)) return { error: `${a} is a number above 0` };
      out[a === "--max-minutes" ? "minutes" : "requests"] = n;
    }
  }
  return out;
}

if (require.main === module) {
  const args = parseBillsArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exitCode = 2;
  } else {
    // No process.exit(): right after a fetch it aborts node on Windows, and a run that wrote everything reads as failed (cc-474).
    runLegistarBillsPipeline(args).then((r) => { if (r.failed > 0) process.exitCode = 1; }, (err) => {
      console.error("Pipeline failed:", err);
      process.exitCode = 1;
    });
  }
}
