/**
 * FIX-1487 (cc-375 T2–T5) — the term-dates rule, on real members' feed shapes
 * (legislators-*.json, Last-Modified 2026-12-02).
 *
 * Runs via:  tsx --test src/pipelines/congress/term-dates.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { FeedMember, FeedTerm } from "./former-members";
import type { SenateKeyFeeds } from "./senate-key";
import {
  buildTermIndex,
  chamberOfRole,
  chamberRun,
  daysBetween,
  departedCounts,
  departedWrites,
  loadTermFeeds,
  planDeparted,
  planSitting,
  RUN_GAP_DAYS,
  shiftBand,
  sittingCounts,
  sittingTermDates,
  termPayload,
  type TermRow,
} from "./term-dates";

const t = (type: "rep" | "sen", start: string, end: string, state = "XX"): FeedTerm =>
  ({ type, start, end, state, district: type === "rep" ? 1 : null, party: null });

const member = (bioguide: string, full: string, terms: FeedTerm[]): FeedMember =>
  ({ bioguide, first: null, last: null, full, fec: [], lis: null, terms });

// Lindsey Graham G000359: four House terms, then the Senate from 2003 until he left on 2026-07-11.
const LINDSEY = member("G000359", "Lindsey Graham", [
  t("rep", "1995-01-04", "1997-01-03"), t("rep", "1997-01-07", "1999-01-03"),
  t("rep", "1999-01-06", "2001-01-03"), t("rep", "2001-01-03", "2003-01-03"),
  t("sen", "2003-01-07", "2009-01-03"), t("sen", "2009-01-06", "2015-01-03"),
  t("sen", "2015-01-06", "2021-01-03"), t("sen", "2021-01-03", "2026-07-11"),
]);
// Darline Graham G000608: appointed to his seat.
const DARLINE = member("G000608", "Darline Graham", [t("sen", "2026-07-14", "2027-01-03")]);
// Thomas Suozzi S001201: three House terms, out 2023–2024, back by special election.
const SUOZZI = member("S001201", "Thomas R. Suozzi", [
  t("rep", "2017-01-03", "2019-01-03"), t("rep", "2019-01-03", "2021-01-03"), t("rep", "2021-01-03", "2023-01-03"),
  t("rep", "2024-02-13", "2025-01-03"), t("rep", "2025-01-03", "2027-01-03"),
]);
// James Walkinshaw W000831: a special-election winner, mid-Congress.
const WALKINSHAW = member("W000831", "James R. Walkinshaw", [t("rep", "2025-09-10", "2027-01-03")]);
// Jerrold Nadler N000002 (first terms): a special in Nov 1992, then Congresses convening Jan 5, 4, 7, 6.
const NADLER = member("N000002", "Jerrold Nadler", [
  t("rep", "1992-11-03", "1993-01-03"), t("rep", "1993-01-05", "1995-01-03"), t("rep", "1995-01-04", "1997-01-03"),
  t("rep", "1997-01-07", "1999-01-03"), t("rep", "1999-01-06", "2001-01-03"), t("rep", "2001-01-03", "2027-01-03"),
]);
// Kevin McCarthy M001165: left 2023-12-31.
const MCCARTHY = member("M001165", "Kevin McCarthy", [
  t("rep", "2007-01-04", "2009-01-03"), t("rep", "2009-01-06", "2011-01-03"), t("rep", "2021-01-03", "2023-01-03"),
  t("rep", "2011-01-05", "2021-01-03"), t("rep", "2023-01-03", "2023-12-31"),
]);
// David Scott S001157: left 2026-04-21.
const SCOTT = member("S001157", "David Scott", [t("rep", "2003-01-07", "2005-01-03"), t("rep", "2005-01-04", "2026-04-21")]);
// Kevin Hern H001082: the House until 2026-11-30, then appointed to the Senate that day.
const HERN = member("H001082", "Kevin Hern", [
  t("rep", "2018-11-13", "2019-01-03"), t("rep", "2019-01-03", "2026-11-30"), t("sen", "2026-11-30", "2027-01-03"),
]);

test("T2: a House-then-Senate member — each chamber is its own run", () => {
  assert.deepEqual(chamberRun(LINDSEY.terms, "sen"), { start: "2003-01-07", end: "2026-07-11", terms: 4 });
  assert.deepEqual(chamberRun(LINDSEY.terms, "rep"), { start: "1995-01-04", end: "2003-01-03", terms: 4 });
});

test("T2: a member who left and came back years later — the run starts at the return", () => {
  assert.deepEqual(chamberRun(SUOZZI.terms, "rep"), { start: "2024-02-13", end: "2027-01-03", terms: 2 });
});

test("T2: an appointee and a special-election winner start on their own day", () => {
  assert.deepEqual(chamberRun(DARLINE.terms, "sen"), { start: "2026-07-14", end: "2027-01-03", terms: 1 });
  assert.deepEqual(chamberRun(WALKINSHAW.terms, "rep"), { start: "2025-09-10", end: "2027-01-03", terms: 1 });
});

test("T2: Congresses convening on Jan 4, 5, 6 or 7 do not break a run; a special's first day is kept", () => {
  assert.deepEqual(chamberRun(NADLER.terms, "rep"), { start: "1992-11-03", end: "2027-01-03", terms: 6 });
});

test("T2: terms are ordered by start, whatever order the feed lists them in", () => {
  assert.deepEqual(chamberRun(MCCARTHY.terms, "rep"), { start: "2007-01-04", end: "2023-12-31", terms: 5 });
});

test("T2: a gap of exactly RUN_GAP_DAYS joins; one more day breaks", () => {
  assert.equal(RUN_GAP_DAYS, 31);
  const join = [t("rep", "2001-01-03", "2003-01-03"), t("rep", "2003-02-03", "2005-01-03")];
  assert.equal(daysBetween("2003-01-03", "2003-02-03"), 31);
  assert.equal(chamberRun(join, "rep")!.start, "2001-01-03");
  const split = [t("rep", "2001-01-03", "2003-01-03"), t("rep", "2003-02-04", "2005-01-03")];
  assert.equal(chamberRun(split, "rep")!.start, "2003-02-04");
});

test("T2: no term of the chamber gives nothing", () => {
  assert.equal(chamberRun(DARLINE.terms, "rep"), null);
  assert.equal(chamberRun([], "sen"), null);
});

test("chamberOfRole: only the two member roles", () => {
  assert.equal(chamberOfRole("Senator"), "sen");
  assert.equal(chamberOfRole("Representative"), "rep");
  assert.equal(chamberOfRole("Vice President of the United States"), null);
  assert.equal(chamberOfRole(null), null);
});

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

const ref = (url: string) => ({ url, etag: null, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" });
const FEEDS: SenateKeyFeeds = {
  current: { listings: [DARLINE, SUOZZI, WALKINSHAW, NADLER, HERN], ref: ref("current") },
  historical: { listings: [LINDSEY, MCCARTHY, SCOTT], ref: ref("historical") },
};
const INDEX = buildTermIndex(FEEDS);

test("buildTermIndex: both files, the current one winning a bioguide both list", () => {
  const stale = member("S001201", "Suozzi (historical copy)", [t("rep", "2017-01-03", "2023-01-03")]);
  const ix = buildTermIndex({ current: FEEDS.current, historical: { ...FEEDS.historical, listings: [...FEEDS.historical.listings, stale] } });
  assert.equal(ix.byBioguide.size, 8);
  assert.equal(ix.byBioguide.get("S001201")!.full, "Thomas R. Suozzi");
  assert.deepEqual(ix.feeds.current, { url: "current", last_modified: "Wed, 02 Dec 2026 19:24:00 GMT", listings: 5 });
});

// ---------------------------------------------------------------------------
// T3 / T4 — a sitting member
// ---------------------------------------------------------------------------

test("T3: a Representative gets the run's start and the feed's end", () => {
  assert.deepEqual(sittingTermDates("W000831", "rep", INDEX), {
    kind: "feed", term_start: "2025-09-10", term_end: "2027-01-03", run: { start: "2025-09-10", end: "2027-01-03", terms: 1 },
  });
});

test("T3: a senator's end stays null, whatever the feed says", () => {
  const d = sittingTermDates("G000608", "sen", INDEX);
  assert.equal(d.kind, "feed");
  assert.equal(d.kind === "feed" && d.term_start, "2026-07-14");
  assert.equal(d.kind === "feed" && d.term_end, null);
});

test("T3: a Representative Congress.gov still lists after the feed moved him — the House run, ended", () => {
  const d = sittingTermDates("H001082", "rep", INDEX);
  assert.equal(d.kind === "feed" && d.term_start, "2018-11-13");
  assert.equal(d.kind === "feed" && d.term_end, "2026-11-30");
  const s = sittingTermDates("H001082", "sen", INDEX);
  assert.equal(s.kind === "feed" && s.term_start, "2026-11-30");
  assert.equal(s.kind === "feed" && s.term_end, null);
});

test("T4: no feed, not in the feed, no term of the chamber — kept, with why", () => {
  assert.deepEqual(sittingTermDates("W000831", "rep", null), { kind: "kept", why: "no_feed" });
  assert.deepEqual(sittingTermDates("Z999999", "rep", INDEX), { kind: "kept", why: "not_in_feed" });
  assert.deepEqual(sittingTermDates("G000608", "rep", INDEX), { kind: "kept", why: "no_chamber_term" });
});

test("T4: a failed load writes neither column on an update; an insert falls back to the year with a null end", () => {
  const kept = sittingTermDates("W000831", "rep", null);
  const upd = termPayload(kept, "update", 2025);
  assert.deepEqual(upd, {});
  assert.equal("term_start" in upd, false);
  assert.equal("term_end" in upd, false);
  assert.deepEqual(termPayload(kept, "insert", 2025), { term_start: "2025-01-03", term_end: null });
  assert.deepEqual(termPayload(kept, "insert", undefined), { term_start: null, term_end: null });
});

test("T4: a sitting member not in the feed keeps its stored dates (an update sends neither)", () => {
  assert.deepEqual(termPayload(sittingTermDates("Z999999", "rep", INDEX), "update", 2019), {});
});

test("T3: the payload carries the feed's two dates on an insert and an update alike", () => {
  const d = sittingTermDates("S001201", "rep", INDEX);
  assert.deepEqual(termPayload(d, "update", 2017), { term_start: "2024-02-13", term_end: "2027-01-03" });
  assert.deepEqual(termPayload(d, "insert", 2017), { term_start: "2024-02-13", term_end: "2027-01-03" });
});

test("T4: loadTermFeeds never throws — a failed GET is a stored run with the reason", async () => {
  const bad = await loadTermFeeds({ loadFeeds: async () => { throw new Error("Failed to fetch x: 503"); } });
  assert.equal(bad.mode, "stored");
  assert.equal(bad.index, null);
  assert.match(bad.reason!, /^feeds: Failed to fetch x: 503/);
  // AbortSignal.timeout's timer is unref'd; a real GET's socket holds the loop,
  // the fake does not, so a ref'd timer stands in for it (Node 20 cancels a
  // test whose loop empties while a promise is pending; cc-367's a4e5c2d7).
  const socket = setInterval(() => undefined, 10);
  const hung = await loadTermFeeds({
    timeoutMs: 20,
    loadFeeds: (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  }).finally(() => clearInterval(socket));
  assert.equal(hung.mode, "stored");
  assert.match(hung.reason!, /no answer in 0\.02 s/);
  const ok = await loadTermFeeds({ loadFeeds: async () => FEEDS });
  assert.equal(ok.mode, "feed");
  assert.equal(ok.index!.byBioguide.size, 8);
});

// ---------------------------------------------------------------------------
// T5 — a departed member
// ---------------------------------------------------------------------------

const row = (o: Partial<TermRow> & Pick<TermRow, "id" | "bioguide">): TermRow =>
  ({ full_name: o.bioguide, role_title: "Representative", is_active: false, term_start: null, term_end: null, ...o });

const ROWS: TermRow[] = [
  row({ id: "g", bioguide: "G000359", full_name: "Lindsey Graham", role_title: "Senator", term_start: "2003-01-03", term_end: null }),
  row({ id: "m", bioguide: "M001165", full_name: "Kevin McCarthy", term_start: "2023-01-03", term_end: "2023-12-31" }),
  row({ id: "s", bioguide: "S001157", full_name: "David Scott", term_start: "2003-01-03", term_end: "2027-01-03" }),
  row({ id: "x", bioguide: "X000001", full_name: "Not In Feed", term_start: "2021-01-03", term_end: "2023-01-03" }),
  row({ id: "d", bioguide: "G000608", full_name: "Darline as a former Rep", term_start: "2025-01-03", term_end: "2025-06-01" }),
  row({ id: "w", bioguide: "W000831", full_name: "Walkinshaw, inactive while the feed lists him current", term_start: "2025-01-03", term_end: "2027-01-03" }),
  row({ id: "v", bioguide: "V000137", full_name: "A seed role", role_title: "Vice President of the United States" }),
  row({ id: "a", bioguide: "S001201", full_name: "Suozzi, active", is_active: true, term_start: "2017-01-03", term_end: "2027-01-03" }),
];

test("T5: the departed plan — real start and end, a future end held back as null, the rest named", () => {
  const plan = planDeparted(ROWS, INDEX, "2026-12-07");
  const by = new Map(plan.map((e) => [e.row.id, e]));
  assert.equal(by.has("a"), false, "an active row is the main loop's");
  assert.deepEqual([by.get("g")!.cls, by.get("g")!.term_start, by.get("g")!.term_end], ["write", "2003-01-07", "2026-07-11"]);
  assert.deepEqual([by.get("m")!.cls, by.get("m")!.term_start, by.get("m")!.term_end], ["write", "2007-01-04", "2023-12-31"]);
  assert.deepEqual([by.get("s")!.cls, by.get("s")!.term_start, by.get("s")!.term_end], ["write", "2003-01-07", "2026-04-21"]);
  assert.deepEqual([by.get("x")!.cls, by.get("x")!.term_start], ["not_in_feed", "2021-01-03"]);
  assert.equal(by.get("d")!.cls, "no_chamber_term");
  assert.deepEqual(
    [by.get("w")!.cls, by.get("w")!.term_start, by.get("w")!.term_end, by.get("w")!.future_end],
    ["write_future", "2025-09-10", null, "2027-01-03"],
  );
  assert.equal(by.get("v")!.cls, "not_member_role");
  assert.deepEqual(departedCounts(plan), { write: 3, write_future: 1, same: 0, not_in_feed: 1, no_chamber_term: 1, not_member_role: 1 });
  assert.deepEqual(departedWrites(plan).map((e) => e.row.id).sort(), ["g", "m", "s", "w"]);
});

test("T5: a second run over the written rows writes nothing", () => {
  const first = planDeparted(ROWS, INDEX, "2026-12-07");
  const written = new Map(departedWrites(first).map((e) => [e.row.id, e]));
  const after = ROWS.map((r) => (written.has(r.id) ? { ...r, term_start: written.get(r.id)!.term_start, term_end: written.get(r.id)!.term_end } : r));
  const second = planDeparted(after, INDEX, "2026-12-08");
  assert.equal(departedWrites(second).length, 0);
  const w = second.find((e) => e.row.id === "w")!;
  assert.deepEqual([w.cls, w.future_end], ["same", "2027-01-03"], "the held-back end is still named");
});

test("T5: an end ON the run's day is written; only a later one is held back", () => {
  const e = planDeparted([row({ id: "g", bioguide: "G000359", role_title: "Senator" })], INDEX, "2026-07-11")[0]!;
  assert.deepEqual([e.cls, e.term_end], ["write", "2026-07-11"]);
});

// ---------------------------------------------------------------------------
// The dry run's sitting half
// ---------------------------------------------------------------------------

test("planSitting: active rows by role — write, same, kept", () => {
  const rows: TermRow[] = [
    row({ id: "1", bioguide: "S001201", is_active: true, term_start: "2017-01-03", term_end: "2027-01-03" }),
    row({ id: "2", bioguide: "W000831", is_active: true, term_start: "2025-09-10", term_end: "2027-01-03" }),
    row({ id: "3", bioguide: "G000608", role_title: "Senator", is_active: true, term_start: "2026-01-03", term_end: null }),
    row({ id: "4", bioguide: "Z999999", is_active: true, term_start: "2019-01-03", term_end: "2027-01-03" }),
    row({ id: "5", bioguide: "G000359", is_active: false }),
  ];
  const plan = planSitting(rows, INDEX);
  assert.deepEqual(plan.map((e) => [e.row.id, e.cls, e.term_start, e.term_end]), [
    ["3", "write", "2026-07-14", null],
    ["1", "write", "2024-02-13", "2027-01-03"],
    ["2", "same", "2025-09-10", "2027-01-03"],
    ["4", "not_in_feed", "2019-01-03", "2027-01-03"],
  ]);
  assert.deepEqual(sittingCounts(plan), { write: 2, same: 1, not_in_feed: 1, no_chamber_term: 0, not_member_role: 0 });
});

test("shiftBand", () => {
  assert.equal(shiftBand("2025-01-03", "2025-01-03"), "0");
  assert.equal(shiftBand("2009-01-03", "2009-01-06"), "1-7");
  assert.equal(shiftBand("2021-01-03", "2021-01-20"), "8-31");
  assert.equal(shiftBand("2025-01-03", "2025-09-10"), "32-365");
  assert.equal(shiftBand("2017-01-03", "2024-02-13"), ">365");
  assert.equal(shiftBand(null, "2024-02-13"), "set");
  assert.equal(shiftBand("2024-02-13", null), "cleared");
});
