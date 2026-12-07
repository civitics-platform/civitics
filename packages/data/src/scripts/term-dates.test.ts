/**
 * FIX-1487 (cc-375 T6) — the term-dates dry run: its arguments, its one
 * read-only read, its plan classes and its file.
 *
 * Runs via:  tsx --test src/scripts/term-dates.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Client } from "pg";
import type { FeedMember, FeedTerm } from "../pipelines/congress/former-members";
import type { SenateKeyFeeds } from "../pipelines/congress/senate-key";
import type { TermRow } from "../pipelines/congress/term-dates";
import { buildPlan, parseCliArgs, PLAN_COLUMNS, PLAN_FORMAT, renderPlan, runDryRun, summarize } from "./term-dates";

const t = (type: "rep" | "sen", start: string, end: string): FeedTerm => ({ type, start, end, state: "XX", district: null, party: null });
const m = (bioguide: string, terms: FeedTerm[]): FeedMember => ({ bioguide, first: null, last: null, full: bioguide, fec: [], lis: null, terms });
const ref = (url: string) => ({ url, etag: null, last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" });

const FEEDS: SenateKeyFeeds = {
  current: {
    listings: [
      m("G000608", [t("sen", "2026-07-14", "2027-01-03")]),
      m("W000831", [t("rep", "2025-09-10", "2027-01-03")]),
      m("H001096", [t("rep", "2021-01-03", "2023-01-03"), t("rep", "2023-01-03", "2027-01-03")]),
    ],
    ref: ref("current"),
  },
  historical: {
    listings: [
      m("G000359", [t("rep", "1995-01-04", "2003-01-03"), t("sen", "2003-01-07", "2026-07-11")]),
      m("M001165", [t("rep", "2007-01-04", "2023-12-31")]),
    ],
    ref: ref("historical"),
  },
};

const r = (o: Partial<TermRow> & Pick<TermRow, "id" | "bioguide">): TermRow =>
  ({ full_name: `Name ${o.bioguide}`, role_title: "Representative", is_active: true, term_start: null, term_end: null, ...o });

const ROWS: TermRow[] = [
  r({ id: "a1", bioguide: "G000608", role_title: "Senator", term_start: "2026-01-03" }),
  r({ id: "a2", bioguide: "W000831", term_start: "2025-01-03", term_end: "2027-01-03" }),
  r({ id: "a3", bioguide: "H001096", term_start: "2021-01-03", term_end: "2027-01-03" }),
  r({ id: "a4", bioguide: "Z000009", term_start: "2019-01-03", term_end: "2027-01-03" }),
  r({ id: "d1", bioguide: "G000359", role_title: "Senator", is_active: false, term_start: "2003-01-03" }),
  r({ id: "d2", bioguide: "M001165", is_active: false, term_start: "2023-01-03", term_end: "2023-12-31" }),
];

test("cli: --out takes a path; pnpm's -- is ignored; an unknown flag is refused", () => {
  assert.deepEqual(parseCliArgs(["--", "--out", "p.tsv"]), { out: "p.tsv", allowProd: false });
  assert.deepEqual(parseCliArgs(["--allow-prod"]), { out: null, allowProd: true });
  assert.deepEqual(parseCliArgs(["--out"]), { error: "--out needs a path" });
  assert.deepEqual(parseCliArgs(["--out", "--allow-prod"]), { error: "--out needs a path" });
  assert.deepEqual(parseCliArgs(["--apply"]), { error: "unknown flag --apply" });
});

test("the plan's classes, starts moved and bands", () => {
  const plan = buildPlan(ROWS, FEEDS, "2026-12-07");
  const s = summarize(plan);
  assert.deepEqual(s.sitting, { write: 2, same: 1, not_in_feed: 1, no_chamber_term: 0, not_member_role: 0 });
  assert.deepEqual(s.departed, { write: 2, write_future: 0, same: 0, not_in_feed: 0, no_chamber_term: 0, not_member_role: 0 });
  assert.equal(s.sitting_starts_moved, 2);
  assert.equal(s.sitting_ends_moved, 0);
  assert.equal(s.sitting_start_bands["32-365"], 2);
  assert.equal(s.departed_ends_moved, 1, "Graham's end; McCarthy's was right");
  assert.equal(s.departed_start_bands["1-7"], 1);
  assert.equal(s.departed_start_bands[">365"], 1);
});

test("the file lists every row read with its stored dates, so each can be put back", () => {
  const plan = buildPlan(ROWS, FEEDS, "2026-12-07");
  const text = renderPlan({ db: "postgres@127.0.0.1:54322/postgres", built_at: "x", today: "2026-12-07", current_last_modified: "c", historical_last_modified: "h" }, plan);
  const lines = text.trimEnd().split("\n");
  assert.ok(lines.includes(`# format: ${PLAN_FORMAT}`));
  const header = lines.find((l) => !l.startsWith("#"))!;
  assert.equal(header, PLAN_COLUMNS.join("\t"));
  const body = lines.slice(lines.indexOf(header) + 1).map((l) => l.split("\t"));
  assert.equal(body.length, ROWS.length);
  const g = Object.fromEntries(PLAN_COLUMNS.map((c, i) => [c, body.find((b) => b[3] === "G000359")![i]]));
  assert.deepEqual(
    [g["section"], g["class"], g["term_start_before"], g["term_end_before"], g["term_start_after"], g["term_end_after"], g["start_shift_days"]],
    ["departed", "write", "2003-01-03", "", "2003-01-07", "2026-07-11", "4"],
  );
  const kept = Object.fromEntries(PLAN_COLUMNS.map((c, i) => [c, body.find((b) => b[3] === "Z000009")![i]]));
  assert.deepEqual([kept["class"], kept["term_start_after"], kept["term_end_after"]], ["not_in_feed", "2019-01-03", "2027-01-03"]);
});

test("the dry run: one SELECT inside a READ ONLY transaction under 30 s, rolled back; nothing else", async () => {
  const sent: string[] = [];
  const client = {
    query: async (sql: string) => {
      sent.push(sql.trim().split(/\s+/).slice(0, 5).join(" "));
      return { rows: sql.includes("FROM public.officials") ? ROWS : [] };
    },
  } as unknown as Client;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "term-dates-")), "plan.tsv");
  const log: string[] = [];
  const code = await runDryRun({ out, allowProd: false }, client, "postgres@127.0.0.1:54322/postgres", {
    feeds: async () => FEEDS,
    log: (l) => log.push(l),
    now: () => new Date("2026-12-07T06:00:00Z"),
  });
  assert.equal(code, 0);
  assert.deepEqual(sent, [
    "BEGIN TRANSACTION READ ONLY",
    "SET LOCAL statement_timeout = '30s'",
    "SELECT id::text, source_ids->>'congress_gov' AS bioguide,",
    "ROLLBACK",
  ]);
  assert.ok(fs.readFileSync(out, "utf8").includes("# today: 2026-12-07"));
  assert.ok(log.some((l) => l.includes("officials rows with a bioguide: 6 (4 active, 2 inactive)")));
  assert.ok(log.some((l) => /departed write\s+G000359/.test(l)));
});

test("the dry run rolls back when the read fails", async () => {
  const sent: string[] = [];
  const client = {
    query: async (sql: string) => {
      sent.push(sql.trim().split(/\s+/)[0]!);
      if (sql.includes("FROM public.officials")) throw new Error("canceling statement due to statement timeout");
      return { rows: [] };
    },
  } as unknown as Client;
  await assert.rejects(runDryRun({ out: null, allowProd: false }, client, "x", { feeds: async () => FEEDS, log: () => {} }), /statement timeout/);
  assert.deepEqual(sent, ["BEGIN", "SET", "SELECT", "ROLLBACK"]);
});
