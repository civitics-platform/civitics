/**
 * cc-507, decisions A to C and E: where a judge stands on a day, by the Federal
 * Judicial Center's own services. No database, no network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { COURTS, courtIdOf, holdsSeat, nameOf, standingOn, surnameKey, titleOf, type Judge, type Service } from "./rule";

const DAY = "2026-12-27";
const SCOTUS = "Supreme Court of the United States", CA2 = COURTS["ca2"]!.name, CA5 = COURTS["ca5"]!.name;
const SDNY = "U.S. District Court for the Southern District of New York";
const service = (court: string, commission: string | null, over: Partial<Service> = {}): Service => ({
  court, type: court === SCOTUS ? "Supreme Court" : court.startsWith("U.S. Court of Appeals") ? "U.S. Court of Appeals" : "U.S. District Court",
  title: court === SCOTUS ? "Associate Justice" : "Judge", commission, recess: null, senior: null, end: null, reason: null, ...over,
});
const judge = (services: Service[], over: Partial<Judge> = {}): Judge => ({ nid: "1", jid: null, first: "A", middle: "", last: "Judge", suffix: "", dead: false, services, ...over });
/** What a row would read. */
const reads = (j: Judge, day = DAY) => {
  const s = standingOn(j, day);
  return s && { serves: s.serves, title: titleOf(s), court: s.service.court, start: s.start, end: s.end };
};

test("A: O'Connor's shape: retired, then died. She has left, and the termination is the end", () => {
  const oconnor = judge([service(SCOTUS, "1981-09-22", { senior: "2006-01-31", end: "2023-12-01", reason: "Death" })], { dead: true });
  assert.deepEqual(reads(oconnor), { serves: false, title: "Associate Justice", court: SCOTUS, start: "1981-09-22", end: "2023-12-01" });
});

test("A: a judge the file has as dead does not serve, though a service on it has no termination", () => {
  assert.deepEqual(reads(judge([service(CA5, "1990-01-01")], { dead: true })), { serves: false, title: "Circuit Judge", court: CA5, start: "1990-01-01", end: null });
});

test("B: a senior judge serves without the seat; one whose senior day is tomorrow still holds it", () => {
  const senior = judge([service(CA5, "1994-06-30", { senior: "2018-02-01" })]);
  assert.deepEqual(reads(senior), { serves: true, title: "Senior Circuit Judge", court: CA5, start: "1994-06-30", end: null });
  assert.equal(holdsSeat(standingOn(senior, DAY)), false);
  const tomorrow = judge([service(CA5, "1994-06-30", { senior: "2026-12-28" })]);
  assert.deepEqual([titleOf(standingOn(tomorrow, DAY)!), holdsSeat(standingOn(tomorrow, DAY))], ["Circuit Judge", true]);
  assert.equal(titleOf(standingOn(tomorrow, "2026-12-28")!), "Senior Circuit Judge");
});

test("C: one promoted from a district to an appeals court is on the appeals court, since that commission", () => {
  const up = judge([service(SDNY, "1992-08-12", { end: "1998-10-07", reason: "Appointment to Another Judicial Position" }), service(CA2, "1998-10-07")]);
  assert.deepEqual(reads(up), { serves: true, title: "Circuit Judge", court: CA2, start: "1998-10-07", end: null });
  assert.deepEqual(reads(up, "1998-10-06"), { serves: true, title: "District Judge", court: SDNY, start: "1992-08-12", end: "1998-10-07" }, "the day before");
});

test("A: a recess appointment begins a service; the commission that follows is its day", () => {
  const recess = judge([service(CA2, "1956-03-28", { recess: "1955-10-15" })]);
  assert.deepEqual(reads(recess, "1955-12-01"), { serves: true, title: "Circuit Judge", court: CA2, start: "1955-10-15", end: null });
  assert.deepEqual([reads(recess, "1955-10-14"), reads(recess)?.start], [null, "1956-03-28"]);
  assert.equal(reads(judge([service(CA2, null, { recess: "1955-10-15", end: "1956-07-27", reason: "Recess Appointment-Not Confirmed" })]))?.start, "1955-10-15", "never commissioned");
});

test("A: confirmed and not commissioned, or commissioned tomorrow, is not a judge yet", () => {
  assert.equal(standingOn(judge([service(SDNY, null)]), DAY), null);
  assert.equal(standingOn(judge([service(SDNY, "2026-12-28")]), DAY), null);
  assert.equal(holdsSeat(null), false);
});

test("E: the Chief Justice, and one who was an associate justice first", () => {
  const chief = judge([service(SCOTUS, "1972-01-07", { end: "1986-09-26", reason: "Appointment to Another Judicial Position" }), service(SCOTUS, "1986-09-26", { title: "Chief Justice" })]);
  assert.deepEqual([reads(chief)?.title, reads(chief, "1980-01-01")?.title], ["Chief Justice", "Associate Justice"]);
});

test("A: a termination dated tomorrow has not come; on its day the judge has left", () => {
  const leaving = judge([service(CA5, "2003-05-06", { end: "2026-12-28", reason: "Retirement" })]);
  assert.deepEqual(reads(leaving), { serves: true, title: "Circuit Judge", court: CA5, start: "2003-05-06", end: "2026-12-28" });
  assert.equal(reads(leaving, "2026-12-28")?.serves, false);
});

test("C: of two services in force, the latest commission; of two that day, the first the file lists", () => {
  const moed = "U.S. District Court for the Eastern District of Missouri", mowd = "U.S. District Court for the Western District of Missouri";
  assert.equal(reads(judge([service(moed, "2010-01-01"), service(mowd, "2012-04-30")]))?.court, mowd);
  assert.equal(reads(judge([service(moed, "2012-04-30"), service(mowd, "2012-04-30")]))?.court, moed);
});

test("C: one who has left is on the court they left last; of two left that day, the one we keep a body for", () => {
  const old = service("U.S. Circuit Courts for the Second Circuit", "1892-03-17", { type: "U.S. Circuit Court (1869-1911)", end: "1902-03-22", reason: "Retirement" });
  assert.equal(reads(judge([old, service(CA2, "1892-03-17", { end: "1902-03-22", reason: "Retirement" })]))?.court, CA2);
  assert.deepEqual([reads(judge([old]))?.court, reads(judge([old]))?.title], [old.court, "Circuit Judge"]);
  assert.equal(reads(judge([service(CA2, "1950-01-01", { end: "1960-01-01" }), service(SDNY, "1940-01-01", { end: "1970-01-01" })]))?.court, SDNY);
});

test("E: the four titles, and none for a court they are not of", () => {
  const other = judge([service("U.S. Court of International Trade", "2010-01-01", { type: "Other" })]);
  assert.equal(titleOf(standingOn(other, DAY)!), null);
  assert.equal(titleOf(standingOn(judge([service(SDNY, "2010-01-01", { senior: "2020-01-01" })]), DAY)!), "Senior District Judge");
});

test("the fourteen courts have 188 seats; a district court is none of them", () => {
  assert.equal(Object.keys(COURTS).length, 14);
  assert.equal(Object.values(COURTS).reduce((n, c) => n + c.seats, 0), 188);
  assert.deepEqual([courtIdOf(COURTS["cadc"]!.name), courtIdOf(SDNY)], ["cadc", null]);
});

test("F: a name in reading order; a surname compared without case, accents or punctuation", () => {
  assert.equal(nameOf(judge([], { first: "John", middle: "Glover", last: "Roberts", suffix: "Jr." })), "John Glover Roberts Jr.");
  assert.equal(nameOf(judge([], { first: "Elena", last: "Kagan" })), "Elena Kagan");
  assert.deepEqual(["O'Connor", "OConnor", "Gelpí", "Van  Dyke"].map(surnameKey), ["oconnor", "oconnor", "gelpi", "van dyke"]);
});
