/**
 * FIX-1487 (cc-375 T3–T5) — the writer: the departed step with its I/O
 * injected, the sync row's block, and the officials phase's wiring.
 *
 * Runs via:  tsx --test src/pipelines/congress/departed-term-dates.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import type { FeedMember, FeedTerm } from "./former-members";
import { runDepartedTermDates } from "./departed-term-dates";
import {
  buildTermIndex,
  newTermTally,
  sittingTermDates,
  tallySitting,
  termDatesLine,
  termDatesMetadata,
  type DepartedEntry,
  type TermFeedsRun,
  type TermRow,
} from "./term-dates";

const t = (type: "rep" | "sen", start: string, end: string): FeedTerm => ({ type, start, end, state: "XX", district: null, party: null });
const m = (bioguide: string, terms: FeedTerm[]): FeedMember => ({ bioguide, first: null, last: null, full: bioguide, fec: [], lis: null, terms });
const ref = (url: string) => ({ url, etag: null, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" });

const INDEX = buildTermIndex({
  current: { listings: [m("W000831", [t("rep", "2025-09-10", "2027-01-03")]), m("G000608", [t("sen", "2026-07-14", "2027-01-03")])], ref: ref("current") },
  historical: {
    listings: [
      m("G000359", [t("rep", "1995-01-04", "2003-01-03"), t("sen", "2003-01-07", "2026-07-11")]),
      m("M001165", [t("rep", "2007-01-04", "2023-12-31")]),
      m("C001127", [t("rep", "2022-01-18", "2026-04-21")]),
    ],
    ref: ref("historical"),
  },
});

const row = (o: Partial<TermRow> & Pick<TermRow, "id" | "bioguide">): TermRow =>
  ({ full_name: o.bioguide, role_title: "Representative", is_active: false, term_start: null, term_end: null, ...o });

const ROWS: TermRow[] = [
  row({ id: "g", bioguide: "G000359", full_name: "Lindsey Graham", role_title: "Senator", term_start: "2003-01-03" }),
  row({ id: "m", bioguide: "M001165", full_name: "Kevin McCarthy", term_start: "2023-01-03", term_end: "2023-12-31" }),
  row({ id: "c", bioguide: "C001127", full_name: "Sheila Cherfilus-McCormick", term_start: "2022-01-03", term_end: "2027-01-03" }),
  row({ id: "w", bioguide: "W000831", full_name: "Walkinshaw (inactive, feed says current)", term_start: "2025-09-10", term_end: "2027-01-03" }),
  row({ id: "x", bioguide: "X000001", full_name: "Nobody", term_start: "2021-01-03", term_end: "2023-01-03" }),
];

/** A store the step writes into, so a second run reads what the first wrote. */
function store(rows: TermRow[]) {
  const live = new Map(rows.map((r) => [r.id, { ...r }]));
  const writes: string[] = [];
  return {
    writes,
    readRows: async () => [...live.values()].map((r) => ({ ...r })),
    writeRow: async (e: DepartedEntry) => {
      writes.push(e.row.id);
      live.set(e.row.id, { ...live.get(e.row.id)!, term_start: e.term_start, term_end: e.term_end });
      return null;
    },
    get: (id: string) => live.get(id)!,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const NO_DB = {} as any;

test("T5: the step writes the rows whose dates differ; a future feed end is written as null and named", async () => {
  const s = store(ROWS);
  const r = await runDepartedTermDates({ db: NO_DB, index: INDEX, today: "2026-12-07", readRows: s.readRows, writeRow: s.writeRow, log: () => {} });
  assert.equal(r.mode, "ran");
  assert.equal(r.read, 5);
  assert.deepEqual(s.writes.sort(), ["c", "g", "m", "w"]);
  assert.equal(r.written, 4);
  assert.deepEqual([s.get("g").term_start, s.get("g").term_end], ["2003-01-07", "2026-07-11"]);
  assert.deepEqual([s.get("m").term_start, s.get("m").term_end], ["2007-01-04", "2023-12-31"]);
  assert.deepEqual([s.get("c").term_start, s.get("c").term_end], ["2022-01-18", "2026-04-21"]);
  assert.deepEqual([s.get("w").term_start, s.get("w").term_end], ["2025-09-10", null]);
  assert.deepEqual(r.future_end_held, ["W000831 Walkinshaw (inactive, feed says current) feed end 2027-01-03"]);
  assert.deepEqual(r.not_in_feed, ["X000001 Nobody"]);
  assert.deepEqual([s.get("x").term_start, s.get("x").term_end], ["2021-01-03", "2023-01-03"], "not in the feed: untouched");
});

test("T5: a second run of the step writes nothing", async () => {
  const s = store(ROWS);
  await runDepartedTermDates({ db: NO_DB, index: INDEX, today: "2026-12-07", readRows: s.readRows, writeRow: s.writeRow, log: () => {} });
  s.writes.length = 0;
  const again = await runDepartedTermDates({ db: NO_DB, index: INDEX, today: "2026-12-08", readRows: s.readRows, writeRow: s.writeRow, log: () => {} });
  assert.deepEqual(s.writes, []);
  assert.equal(again.written, 0);
  assert.equal(again.counts!.same, 4);
});

test("T4: no feed, no write — the step skips and says so, reading nothing", async () => {
  let read = false;
  const r = await runDepartedTermDates({
    db: NO_DB, index: null, today: "2026-12-07",
    readRows: async () => { read = true; return ROWS; },
    writeRow: async () => { throw new Error("must not write"); },
    log: () => {},
  });
  assert.equal(read, false);
  assert.deepEqual([r.mode, r.reason, r.written], ["skipped", "no feed this run", 0]);
});

test("T5: a failed write is counted, and the rest still written", async () => {
  const r = await runDepartedTermDates({
    db: NO_DB, index: INDEX, today: "2026-12-07",
    readRows: async () => ROWS,
    writeRow: async (e) => (e.row.id === "m" ? "deadlock detected" : null),
    log: () => {},
  });
  assert.deepEqual([r.written, r.write_failed], [3, 1]);
});

// ---------------------------------------------------------------------------
// The sync row's block (T4)
// ---------------------------------------------------------------------------

const feedRun: TermFeedsRun = { index: INDEX, mode: "feed", reason: null, ms: 812 };

test("T4: the block — the mode, rows set, rows kept with up to 20 named, T5's counts", async () => {
  const tally = newTermTally(feedRun);
  tallySitting(tally, "W000831 James R. Walkinshaw", sittingTermDates("W000831", "rep", INDEX), "update");
  tallySitting(tally, "G000608 Darline Graham", sittingTermDates("G000608", "sen", INDEX), "update");
  for (let i = 0; i < 22; i++) tallySitting(tally, `Z${String(i).padStart(6, "0")} Someone`, sittingTermDates(`Z${i}`, "rep", INDEX), "update");
  tallySitting(tally, "G000608 Darline Graham", sittingTermDates("G000608", "rep", INDEX), "update");
  tallySitting(tally, "N000001 New Member", sittingTermDates("N000001", "rep", INDEX), "insert");
  const s = store(ROWS);
  const departed = await runDepartedTermDates({ db: NO_DB, index: INDEX, today: "2026-12-07", readRows: s.readRows, writeRow: s.writeRow, log: () => {} });
  const md = termDatesMetadata(tally, departed)["term_dates"] as Record<string, unknown>;
  assert.equal(md["mode"], "feed");
  assert.equal(md["reason"], null);
  assert.deepEqual(md["feeds_last_modified"], { current: "Wed, 02 Dec 2026 19:24:00 GMT", historical: "Wed, 02 Dec 2026 19:24:00 GMT" });
  assert.equal(md["set_from_feed"], 2);
  assert.equal(md["kept_as_stored"], 23);
  assert.deepEqual(md["kept_by_why"], { no_feed: 0, not_in_feed: 22, no_chamber_term: 1 });
  assert.equal((md["kept_named"] as string[]).length, 20);
  assert.equal((md["kept_named"] as string[])[0], "Z000000 Someone (not_in_feed)");
  assert.deepEqual(md["inserted_year_only"], ["N000001 New Member (not_in_feed)"]);
  assert.equal((md["departed"] as { written: number }).written, 4);
  assert.match(termDatesLine(tally), /2 set, 23 kept as stored, 1 inserted year-only/);
});

test("T4: a stored run's block says why, and names no row for the missing feed", () => {
  const run: TermFeedsRun = { index: null, mode: "stored", reason: "feeds: Failed to fetch x: 503", ms: 4 };
  const tally = newTermTally(run);
  tallySitting(tally, "W000831 James R. Walkinshaw", sittingTermDates("W000831", "rep", null), "update");
  const md = termDatesMetadata(tally, null)["term_dates"] as Record<string, unknown>;
  assert.deepEqual([md["mode"], md["reason"], md["set_from_feed"], md["kept_as_stored"], md["kept_named"]], ["stored", "feeds: Failed to fetch x: 503", 0, 1, []]);
  assert.match(termDatesLine(tally), /kept as stored this run — feeds: Failed to fetch x: 503/);
});

// ---------------------------------------------------------------------------
// The wiring in officials.ts
// ---------------------------------------------------------------------------

test("officials.ts: the literal end is gone; the payload is termPayload's; T5 runs after the reconcile step and before the sync row", () => {
  const src = fs.readFileSync(path.join(__dirname, "officials.ts"), "utf8");
  assert.doesNotMatch(src, /"2027-01-03"/, "the hard-coded Representative end");
  assert.doesNotMatch(src, /-01-03`/, "the year-only start lives in termPayload's insert fallback only");
  assert.match(src, /\.\.\.termPayload\(termDates, existingId \? "update" : "insert", startYear\)/);
  const reconcile = src.indexOf("await runReconcileFormerMembers(");
  const departed = src.indexOf("await runDepartedTermDates(");
  const complete = src.indexOf("await completeSync(logId");
  assert.ok(reconcile > 0 && departed > reconcile && complete > departed, "reconcile → departed → completeSync");
  assert.match(src, /metadata: \{ \.\.\.termDatesMetadata\(termTally, departed\), promotions \}/);
});
