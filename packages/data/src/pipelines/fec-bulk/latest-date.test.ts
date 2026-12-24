/**
 * FIX-1535 — which of a group's gift dates is the latest.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/latest-date.test.ts
 *
 * FEC writes MMDDYYYY. `text` is what both aggregations have always done;
 * `date` is right and is off (docs/audits/2026-12-24-fec-latest-date.md). The
 * individual stage's side is in keep-aggregate.test.ts; the PAC side is here.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";

import { aggregatePas2Text } from "./index";
import { laterFecDate, latestFecDate, readLatestDateRule } from "./util";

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

test("the PAC aggregation takes the rule: the pair's date moves, its cents and count do not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-pas2-"));
  try {
    // pas2's columns, only the read ones filled: committee 0, type 5, date 13, amount 14, candidate 16.
    const row = (cmte: string, type: string, dt: string, amt: string, cand: string): string => {
      const cols = new Array<string>(22).fill("");
      cols[0] = cmte; cols[5] = type; cols[13] = dt; cols[14] = amt; cols[16] = cand;
      return cols.join("|");
    };
    const txt = path.join(dir, "pas2.txt");
    fs.writeFileSync(txt, [
      row("C00000009", "24K", "12152025", "1000", "H6OH00001"),
      row("C00000009", "24K", "06012026", "500",  "H6OH00001"),
      row("C00000009", "24Z", "",         "5",    "H6OH00001"),
      row("C00000008", "24K", "02012026", "50",   "H6OH00001"),   // under the floor, still here
      row("C00000008", "24A", "03012026", "999",  "H6OH00001"),   // not a direct contribution
      row("C00000008", "24K", "03012026", "999",  "H6OH99999"),   // not one of our candidates
    ].join("\n"));
    const pairs = async (rule: "text" | "date") =>
      [...(await aggregatePas2Text(txt, new Set(["H6OH00001"]), rule)).aggregated.values()]
        .map((p) => [p.cmteId, p.totalCents, p.txCount, p.latestDate]);
    assert.deepEqual(await pairs("text"), [["C00000009", 150_500, 3, "12152025"], ["C00000008", 5_000, 1, "02012026"]]);
    assert.deepEqual(await pairs("date"), [["C00000009", 150_500, 3, "06012026"], ["C00000008", 5_000, 1, "02012026"]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
