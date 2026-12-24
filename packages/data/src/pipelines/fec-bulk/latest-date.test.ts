/**
 * FIX-1535 — which of a group's gift dates is the latest.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/latest-date.test.ts
 *
 * FEC writes MMDDYYYY. `text` is what both aggregations have always done;
 * `date` is right and is off (docs/audits/2026-12-24-fec-latest-date.md), and it
 * refuses a date after the file's own day. The individual stage's side is in
 * keep-aggregate.test.ts; the PAC side is here.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";

import { aggregatePas2Text } from "./index";
import { admitFecDate, fecFileDay, laterFecDate, latestFecDate, parseFecDate, readLatestDateRule } from "./util";

/** `[a, b, the later]`, checked both ways round. */
const TABLE: Array<[string, string | null, string | null, string | null]> = [
  ["a December before a June",             "12152025", "06012026", "06012026"],
  ["the later December is the later year", "12152025", "12102026", "12102026"],
  ["one day, two years",                   "03012025", "03012026", "03012026"],
  ["one year, by month",                   "02282026", "03012026", "03012026"],
  ["one month, by day",                    "03092026", "03102026", "03102026"],
  ["the same date",                        "03092026", "03092026", "03092026"],
  ["null loses",                           null,       "01012025", "01012025"],
  ["empty loses",                          "",         "01012025", "01012025"],
  ["neither",                              null,       null,       null],
  ["empty and null are neither",           "",         null,       null],
  ["a refused string loses to a date",     "99/99/99", "01012025", "01012025"],
  ["a short string loses to a date",       "9312026",  "01012025", "01012025"],
  ["a refused string beats nothing",       "9312026",  null,       "9312026"],
  ["between two refused, text",            "9312026",  "1312027",  "9312026"],
];

test("laterFecDate: by year, then month, then day, either way round", () => {
  for (const [name, a, b, later] of TABLE) {
    assert.equal(laterFecDate(a, b), later, name);
    assert.equal(laterFecDate(b, a), later, `${name}, swapped`);
  }
});

test("laterFecDate folds to one answer in any order, as the external sort needs", () => {
  const dates = ["12152025", "06012026", null, "", "9312026", "1312027", "12102026", "03092026"];
  const fold = (xs: Array<string | null>) => xs.reduce<string | null>(laterFecDate, null);
  for (let i = 0; i < dates.length; i++) {
    const turned = [...dates.slice(i), ...dates.slice(0, i)];
    assert.equal(fold(turned), "12102026");
    assert.equal(laterFecDate(fold(turned.slice(0, 3)), fold(turned.slice(3))), "12102026");
  }
});

test("latestFecDate under text is the comparison it replaced", () => {
  const values = ["12152025", "06012026", "9312026", "", null];
  for (const held of values) {
    for (const next of values) {
      const was = (next ?? "") > (held ?? "") ? next : held;
      assert.equal(latestFecDate(held, next, "text"), was);
    }
  }
  assert.equal(latestFecDate("12152025", "06012026", "text"), "12152025");
  assert.equal(latestFecDate("12152025", "06012026", "date"), "06012026");
});

test("FEC_LATEST_DATE_RULE: unset is text, date is date, and an unknown word is text with a warning", () => {
  const warned: string[] = [];
  const { warn } = console;
  console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(" ")); };
  try {
    for (const raw of ["", "text", " TEXT "]) assert.equal(readLatestDateRule(raw), "text");
    for (const raw of ["date", " Date "]) assert.equal(readLatestDateRule(raw), "date");
    assert.deepEqual(warned, []);
    assert.equal(readLatestDateRule("dates"), "text");
    assert.equal(warned.length, 1);
    assert.match(warned[0]!, /"dates" is neither text nor date/);

    const { FEC_LATEST_DATE_RULE: held } = process.env;
    delete process.env.FEC_LATEST_DATE_RULE;
    try { assert.equal(readLatestDateRule(), "text"); }
    finally { if (held !== undefined) process.env.FEC_LATEST_DATE_RULE = held; }
  } finally { console.warn = warn; }
});

test("the file's own day is the UTC day of its Last-Modified, or the run's own without one", () => {
  const now = new Date("2027-01-10T23:59:59Z");
  assert.equal(fecFileDay("Sun, 20 Dec 2026 19:18:23 GMT", now), "2026-12-20");
  assert.equal(fecFileDay("Mon, 21 Dec 2026 00:04:00 GMT", now), "2026-12-21");
  for (const none of [null, undefined, "", "not-a-date"]) assert.equal(fecFileDay(none, now), "2027-01-10");
});

test("the bound: under date the file's day is kept and the day after refused; under text nothing is", () => {
  const BOUND = "2026-12-20";
  const kept: Array<[string, string | null]> = [
    ["12192026", "12192026"],
    ["12202026", "12202026"],   // the file's own day
    ["12212026", null],         // the day after
    ["01012027", null],
    ["01013312", null],
    ["01011999", "01011999"],   // no lower bound
    ["9312026",  "9312026"],    // unparseable: it loses to any date without this
    ["",         null],
  ];
  for (const [raw, out] of kept) {
    assert.equal(admitFecDate(raw, "date", BOUND), out, raw);
    assert.equal(admitFecDate(raw, "text", BOUND), raw || null, `${raw}, text`);
    assert.equal(admitFecDate(raw, "date", null), raw || null, `${raw}, no bound`);
  }
});

test("a group under the bound: 3312 loses to a real date, and refused or unparseable alone is January 1", () => {
  const keep = (dates: string[]): string | null =>
    dates.map((d) => admitFecDate(d, "date", "2026-12-20")).reduce<string | null>(laterFecDate, null);
  const both = (dates: string[]) => [keep(dates), keep([...dates].reverse())];
  assert.deepEqual(both(["01013312", "03032025"]), ["03032025", "03032025"]);
  assert.deepEqual(both(["01013312", "12212026"]), [null, null]);
  assert.deepEqual(both(["01013312"]), [null, null]);
  assert.deepEqual(both(["01013312", "9312026"]), ["9312026", "9312026"]);
  assert.deepEqual(both(["01013312", "9312026", "03032025"]), ["03032025", "03032025"]);
  // The writers turn both of the dateless answers into the cycle's January 1:
  // `(latestDate ? parseDate(latestDate) : null) ?? \`${cycleYear}-01-01\``.
  assert.equal(parseFecDate("9312026"), null);
});

/** pas2's columns, only the read ones filled: committee 0, type 5, date 13, amount 14, candidate 16. */
function pas2Row(cmte: string, type: string, dt: string, amt: string, cand: string): string {
  const cols = new Array<string>(22).fill("");
  cols[0] = cmte; cols[5] = type; cols[13] = dt; cols[14] = amt; cols[16] = cand;
  return cols.join("|");
}

test("the PAC aggregation refuses a date after the bound under date, and only there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-pas2-"));
  try {
    const txt = path.join(dir, "pas2.txt");
    const rows = [
      pas2Row("C00000009", "24K", "01013312", "1000", "H6OH00001"),   // first in the file, and refused
      pas2Row("C00000009", "24K", "12202026", "500",  "H6OH00001"),   // the file's own day
      pas2Row("C00000008", "24K", "12212026", "700",  "H6OH00001"),   // one gift, refused: never folded
    ];
    const pairs = async (lines: string[], rule: "text" | "date", bound: string | null) => {
      fs.writeFileSync(txt, lines.join("\n"));
      return [...(await aggregatePas2Text(txt, new Set(["H6OH00001"]), rule, bound)).aggregated.values()]
        .map((p) => [p.cmteId, p.totalCents, p.txCount, p.latestDate])
        .sort();
    };
    for (const lines of [rows, [...rows].reverse()]) {
      assert.deepEqual(await pairs(lines, "date", "2026-12-20"), [["C00000008", 70_000, 1, null], ["C00000009", 150_000, 2, "12202026"]]);
      assert.deepEqual(await pairs(lines, "date", null),         [["C00000008", 70_000, 1, "12212026"], ["C00000009", 150_000, 2, "01013312"]]);
      assert.deepEqual(await pairs(lines, "text", "2026-12-20"), await pairs(lines, "text", null));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the PAC aggregation takes the rule: the pair's date moves, its cents and count do not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-pas2-"));
  try {
    const txt = path.join(dir, "pas2.txt");
    fs.writeFileSync(txt, [
      pas2Row("C00000009", "24K", "12152025", "1000", "H6OH00001"),
      pas2Row("C00000009", "24K", "06012026", "500",  "H6OH00001"),
      pas2Row("C00000009", "24Z", "",         "5",    "H6OH00001"),
      pas2Row("C00000008", "24K", "02012026", "50",   "H6OH00001"),   // under the floor, still here
      pas2Row("C00000008", "24A", "03012026", "999",  "H6OH00001"),   // not a direct contribution
      pas2Row("C00000008", "24K", "03012026", "999",  "H6OH99999"),   // not one of our candidates
    ].join("\n"));
    const pairs = async (rule: "text" | "date") =>
      [...(await aggregatePas2Text(txt, new Set(["H6OH00001"]), rule, "2026-12-20")).aggregated.values()]
        .map((p) => [p.cmteId, p.totalCents, p.txCount, p.latestDate]);
    assert.deepEqual(await pairs("text"), [["C00000009", 150_500, 3, "12152025"], ["C00000008", 5_000, 1, "02012026"]]);
    assert.deepEqual(await pairs("date"), [["C00000009", 150_500, 3, "06012026"], ["C00000008", 5_000, 1, "02012026"]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
