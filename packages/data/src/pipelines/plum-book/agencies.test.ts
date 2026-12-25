/** cc-475: which agency a PLUM position is at. Each test names its decision. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { SegmentTally, positionMatcher, type AgencyRecord, type UnmatchedSegment } from "./agencies";

const agency = (acronym: string, name: string, short_name: string | null = null): AgencyRecord => ({ id: acronym, name, acronym, short_name });
const OURS = [
  agency("USDA", "U.S. Department of Agriculture"), agency("CPSC", "Consumer Product Safety Commission"), agency("DHS", "Department of Homeland Security", "DHS"),
  agency("DOD", "Department of Defense"), agency("OMB", "Office of Management and Budget"), agency("ONCD", "Office of the National Cyber Director"),
  agency("ATBCB", "Architectural and Transportation Barriers Compliance Board"),
];
const read = (position: string, agencies: AgencyRecord[] = OURS) => {
  const m = positionMatcher(agencies)(position);
  return m.agency === null ? null : [m.agency.id, m.posTitle, m.alias];
};

test("H: a leading U.S. or United States is left off both sides, as a whole word", () => {
  assert.deepEqual(read("SECRETARY, DEPARTMENT OF AGRICULTURE"), ["USDA", "SECRETARY", false]);
  assert.deepEqual(read("COMMISSIONER, U.S. CONSUMER PRODUCT SAFETY COMMISSION"), ["CPSC", "COMMISSIONER", false]);
  assert.deepEqual(read("COMMISSIONER, UNITED STATES CONSUMER PRODUCT SAFETY COMMISSION"), ["CPSC", "COMMISSIONER", false]);
  assert.equal(read("CHIEF, USE OF FORCE BOARD", [agency("EFB", "E of Force Board")]), null);
});

test("H: as before, a name, a short name or an acronym matches, and a sub-component's name can span a comma", () => {
  assert.deepEqual(read("DEPUTY SECRETARY, POLICY, DEPARTMENT OF HOMELAND SECURITY"), ["DHS", "DEPUTY SECRETARY, POLICY", false]);
  assert.deepEqual(read("CHIEF, DHS"), ["DHS", "CHIEF", false]);
  assert.deepEqual(read("CHIEF, BUREAU OF THIS, THAT, AND MORE", [agency("BTTM", "Bureau of This, That, and More")]), ["BTTM", "CHIEF", false]);
  assert.equal(read("DEPARTMENT OF AGRICULTURE"), null, "a position with no agency behind it");
});

test("H: a segment two agencies fit is given to neither, and both are named", () => {
  const two = [agency("A1", "U.S. Access Board"), agency("A2", "Access Board")];
  const m = positionMatcher(two)("CHAIR, ACCESS BOARD");
  assert.deepEqual(m.agency === null && [m.segment, m.couldBe.map((a) => a.id)], ["ACCESS BOARD", ["A1", "A2"]]);
});

test("I: the four aliases, each marked", () => {
  assert.deepEqual(read("SPECIAL ASSISTANT, OFFICE OF THE SECRETARY OF WAR"), ["DOD", "SPECIAL ASSISTANT", true]);
  assert.deepEqual(read("DIRECTOR, EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF MANAGEMENT AND BUDGET"), ["OMB", "DIRECTOR", true]);
  assert.deepEqual(read("DIRECTOR, EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF THE NATIONAL CYBER DIRECTOR"), ["ONCD", "DIRECTOR", true]);
  assert.deepEqual(read("MEMBER, U.S. ACCESS BOARD (ARCHITECTURAL AND TRANSPORTATION BARRIERS COMPLIANCE BOARD)"), ["ATBCB", "MEMBER", true]);
});

test("I: an alias is asked only when nothing else matches, and only of a row that exists and is that body", () => {
  const position = "AIDE, OFFICE OF THE SECRETARY OF WAR";
  assert.deepEqual(read(position, [...OURS, agency("OSW", "Office of the Secretary of War")]), ["OSW", "AIDE", false]);
  assert.equal(read(position, OURS.filter((a) => a.id !== "DOD")), null);
  assert.equal(read(position, [agency("DOD", "Division of Documents")]), null);
});

test("I: the Executive Office's other parts and the military departments match nothing", () => {
  for (const name of ["EXECUTIVE OFFICE OF THE PRESIDENT - WHITE HOUSE OFFICE", "EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF THE VICE PRESIDENT", "DEPARTMENT OF THE ARMY", "DEPARTMENT OF THE NAVY", "DEPARTMENT OF THE AIR FORCE"]) {
    assert.equal(read(`ADVISOR, ${name}`, [...OURS, agency("EOP", "Executive Office of the President")]), null, name);
  }
});

test("J: the names left are counted, the most occupancies first", () => {
  const tally = new SegmentTally<UnmatchedSegment>();
  for (const [segment, current] of [["PEACE CORPS", true], ["DEPARTMENT OF THE NAVY", false], ["DEPARTMENT OF THE NAVY", true]] as const) tally.add({ segment, could_be: [] }, current);
  assert.deepEqual(tally.list(), [
    { segment: "DEPARTMENT OF THE NAVY", could_be: [], occupancies: 2, current: 1 }, { segment: "PEACE CORPS", could_be: [], occupancies: 1, current: 1 },
  ]);
});
