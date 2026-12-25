/** FIX-1551 (cc-480) — who is governor on a day. Each test names its decision. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPage, comingAfter, endOf, governorOn, holderOf, readable, since, termStart, type Holder } from "./rule";

const TODAY = "2026-12-25";
const h = (qid: string, start: string | null, end: string | null = null, over: Partial<Holder> = {}): Holder => ({
  qid, name: `Name ${qid}`, rank: "normal", start, startPrecision: start === null ? null : 11, end, endPrecision: end === null ? null : 11, ended: end !== null, ...over,
});
const who = (hs: Holder[], day = TODAY) => governorOn(hs, day).governor?.qid ?? null;

test("B: in office since 2019 with no end is the governor; an end of yesterday, or of the day itself, is not", () => {
  assert.equal(who([h("Q1", "2019-01-14")]), "Q1");
  assert.equal(who([h("Q1", "2019-01-14", "2026-12-24")]), null);
  assert.equal(who([h("Q1", "2019-01-14", TODAY)]), null);
  assert.equal(who([h("Q1", "2019-01-14", "2026-12-26")]), "Q1", "an end written in advance has not come");
  assert.equal(who([h("Q1", TODAY)]), "Q1", "a start on the day has");
});

test("B: of two in force the later start, both named, whatever the order read; nobody in force is nobody", () => {
  const two = [h("Q2277878", "2021-01-02"), h("Q16215793", "2025-01-02")];
  for (const hs of [two, [...two].reverse()]) {
    const { governor, also } = governorOn(hs, TODAY);
    assert.deepEqual([governor?.qid, also.map((x) => x.qid)], ["Q16215793", ["Q2277878"]]);
  }
  assert.deepEqual(governorOn([], TODAY), { governor: null, also: [] });
  assert.deepEqual(governorOn([h("Q1", "2015-01-01", "2019-01-01"), h("Q2", "2027-01-01")], TODAY), { governor: null, also: [] });
});

test("B: one person's two statements are one person: the more exact start stands, and nobody is named beside them", () => {
  const twice = [h("Q5", "2027-01-01", null, { startPrecision: 9 }), h("Q5", "2027-01-01")];
  for (const hs of [twice, [...twice].reverse()]) {
    const { governor, also } = governorOn(hs, "2027-01-01");
    assert.deepEqual([governor && termStart(governor), also], ["2027-01-01", []]);
  }
});

test("A: a statement with no start is not read, nor one Wikidata has deprecated", () => {
  const carcetti = h("Q5176032", null);
  assert.deepEqual(readable([carcetti, h("Q2", "2026-01-01", null, { rank: "deprecated" })]), []);
  assert.equal(who([carcetti, h("Q1", "2023-01-18"), h("Q2", "2026-01-01", null, { rank: "deprecated" })]), "Q1");
});

test("A: an end stated as unknown is an end", () => {
  const b = (end?: string) => holderOf({
    person: { value: "http://www.wikidata.org/entity/Q1" }, personMul: { value: "Kept For Every Language" }, rank: { value: "http://wikiba.se/ontology#NormalRank" },
    start: { value: "2019-01-14T00:00:00Z" }, startPrec: { value: "11" }, ...(end === undefined ? {} : { end: { value: end } }),
  });
  assert.deepEqual(b(), h("Q1", "2019-01-14", null, { name: "Kept For Every Language" }));
  assert.equal(who([b()]), "Q1");
  assert.equal(who([b("http://www.wikidata.org/.well-known/genid/8f1c")]), null);
});

test("C: a start of 2025 is in force in 2025 and gives no term_start; a month the same", () => {
  const year = h("Q1", "2025-01-01", null, { startPrecision: 9 }), month = h("Q2", "2026-03-01", null, { startPrecision: 10 });
  assert.equal(who([year], "2025-06-01"), "Q1");
  assert.equal(who([year], "2024-12-31"), null);
  assert.deepEqual(readable([year, month]).map((x) => [since(x), termStart(x)]), [["2025", null], ["2026-03", null]]);
});

test("D: a state's page naming another person, or another day, is printed and changes nothing; the same is not printed", () => {
  const office = governorOn([h("Q42804470", "2025-01-13")], TODAY).governor!;
  assert.deepEqual(checkPage(office, [h("Q1", "2017-01-09")], TODAY),
    { office: { name: "Name Q42804470", since: "2025-01-13" }, page: { name: "Name Q1", since: "2017-01-09" }, differ: "person" });
  assert.equal(checkPage(office, [h("Q42804470", "2025-01-05")], TODAY)?.differ, "day");
  assert.deepEqual(checkPage(office, [h("Q42804470", "2025-01-01", null, { startPrecision: 9 })], TODAY)?.page?.since, "2025", "a year is not the day");
  assert.deepEqual(checkPage(office, [], TODAY)?.page, null);
  assert.equal(checkPage(office, [h("Q1", "2017-01-09"), h("Q42804470", "2025-01-13")], TODAY), null, "the newest in force is the page's answer");
});

test("E: a holder starting tomorrow is coming, once, and is the governor on that day", () => {
  const hs = [h("Q1", "2019-01-07", "2026-12-26"), h("Q2", "2026-12-26"), h("Q2", "2026-12-26", null, { startPrecision: 9 }), h("Q2", "2030-12-30"), h("Q3", "2031-01-06")];
  assert.deepEqual(comingAfter(hs, TODAY).map((x) => [x.qid, since(x)]), [["Q2", "2026-12-26"], ["Q3", "2031-01-06"]]);
  assert.equal(who(hs), "Q1");
  assert.equal(who(hs, "2026-12-26"), "Q2");
  assert.deepEqual(comingAfter(hs, "2026-12-26").map((x) => x.qid), ["Q2", "Q3"], "a second term is said too");
});

test("I: the end is the statement's day; with none, the day before the successor's start; with neither, unknown", () => {
  const g = { qid: "Q1", term_start: "2019-01-07" };
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2026-12-20"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "statement" });
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" });
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2026-01-01", { endPrecision: 9 }), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" }, "a year is no day");
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2027-01-04"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" }, "a term's end written in advance has not come");
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07"), h("Q2", "2026-01-01", null, { startPrecision: 9 })], TODAY), { on: null, from: "unknown" });
  assert.deepEqual(endOf(g, [h("Q0", "2011-01-10", "2019-01-07")], TODAY), { on: null, from: "unknown" }, "withdrawn, and nobody since");
});

test("I: the successor is the next to start, not today's governor; withdrawn with no day stored, it is today's", () => {
  const hs = [h("Q2", "2027-01-04"), h("Q3", "2031-01-06")];
  assert.deepEqual(endOf({ qid: "Q1", term_start: "2019-01-07" }, hs, "2031-02-01"), { on: "2027-01-03", from: "successor" });
  assert.deepEqual(endOf({ qid: "Q1", term_start: null }, hs, "2031-02-01"), { on: "2031-01-05", from: "successor" });
});
