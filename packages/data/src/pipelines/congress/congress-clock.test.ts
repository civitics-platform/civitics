/** FIX-1552 (cc-481 Item 1) — which Congress a run reads, by the clock. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { congressOn, congressesToRead } from "../agency-leadership/index";
import {
  congressesOfRun,
  congressesSince,
  congressOverride,
  listedCongresses,
  sessionEnded,
  sessionsBegun,
  sittingCongress,
} from "./congress-clock";

const at = (iso: string) => new Date(iso);

test("the list turns at 17:00Z on 3 January, new first, and holds both for 60 days", () => {
  const cases: Array<[string, number[]]> = [
    ["2026-12-27T21:00:00Z", [119]],
    ["2027-01-02T21:00:00Z", [119]],
    ["2027-01-03T16:59:59Z", [119]],
    ["2027-01-03T17:00:00Z", [120, 119]],
    ["2027-01-03T21:00:00Z", [120, 119]],
    ["2027-03-04T16:59:59Z", [120, 119]],
    ["2027-03-04T17:00:00Z", [120]],
    ["2028-06-01T00:00:00Z", [120]],
    ["2029-01-03T16:59:59Z", [120]],
    ["2029-01-03T17:00:00Z", [121, 120]],
  ];
  for (const [iso, expected] of cases) assert.deepEqual(listedCongresses(at(iso)), expected, iso);
});

test("it agrees with agency-leadership's congressOn on every day but the turn's own", () => {
  let days = 0;
  for (let ms = Date.UTC(2021, 0, 1); ms < Date.UTC(2036, 0, 1); ms += 86_400_000) {
    const day = new Date(ms).toISOString().slice(0, 10);
    const first = sittingCongress(new Date(ms));
    const last = sittingCongress(new Date(ms + 86_399_999));
    if (day.endsWith("-01-03") && Number(day.slice(0, 4)) % 2 === 1) {
      assert.deepEqual([first, last], [congressOn(day) - 1, congressOn(day)], `${day} holds the turn`);
      continue;
    }
    assert.deepEqual([first, last], [congressOn(day), congressOn(day)], day);
    days++;
  }
  assert.equal(days, 5478 - 8, "fifteen years less their eight turns");
});

test("both read the old Congress for the same nights: the last is 2027-03-03's", () => {
  for (const day of ["2027-01-04", "2027-02-01", "2027-03-03", "2027-03-04", "2027-03-05", "2028-01-03"]) {
    assert.deepEqual(listedCongresses(at(`${day}T21:00:00Z`)), congressesToRead(day), day);
  }
});

test("a session is asked for only once it has begun", () => {
  const years = (congress: number, iso: string) => sessionsBegun(congress, at(iso)).map((s) => `${s.session}:${s.year}`);
  assert.deepEqual(years(119, "2026-12-27T21:00:00Z"), ["1:2025", "2:2026"]);
  assert.deepEqual(years(120, "2027-01-03T16:59:59Z"), []);
  assert.deepEqual(years(120, "2027-01-03T17:00:00Z"), ["1:2027"]);
  assert.deepEqual(years(120, "2027-12-31T23:59:59Z"), ["1:2027"]);
  assert.deepEqual(years(120, "2028-01-01T00:00:00Z"), ["1:2027", "2:2028"]);
  assert.deepEqual(years(117, "2026-12-27T21:00:00Z"), ["1:2021", "2:2022"]);
});

test("a session is over at 17:00Z on 3 January after its year, not on 1 January", () => {
  assert.equal(sessionEnded(2026, at("2026-12-31T21:00:00Z")), false);
  assert.equal(sessionEnded(2026, at("2027-01-01T21:00:00Z")), false);
  assert.equal(sessionEnded(2026, at("2027-01-03T16:59:59Z")), false);
  assert.equal(sessionEnded(2026, at("2027-01-03T17:00:00Z")), true);
  assert.equal(sessionEnded(2025, at("2026-12-27T21:00:00Z")), true);
});

test("the nightly refuses a short roll in every Congress it lists", () => {
  const run = congressesOfRun(at("2027-01-03T21:00:00Z"), null);
  assert.deepEqual(run.map((c) => [c.congress, c.refuseShort]), [[120, true], [119, true]]);
});

test("CONGRESS_OVERRIDE reads that one Congress and refuses a short roll only when it is the sitting one", () => {
  assert.equal(congressOverride({}), null);
  assert.equal(congressOverride({ CONGRESS_OVERRIDE: "118" }), 118);
  const read = (override: number, iso: string) => congressesOfRun(at(iso), override).map((c) => [c.congress, c.sessions.length, c.refuseShort]);
  assert.deepEqual(read(117, "2026-12-27T21:00:00Z"), [[117, 2, false]]);
  assert.deepEqual(read(119, "2026-12-27T21:00:00Z"), [[119, 2, true]], "as the literal 119 did");
  assert.deepEqual(read(119, "2027-01-03T21:00:00Z"), [[119, 2, false]], "one Congress, inside the 60 days too");
});

test("the backfill's list ends at the sitting Congress", () => {
  assert.deepEqual(congressesSince(117, at("2026-12-27T00:00:00Z")), [117, 118, 119]);
  assert.deepEqual(congressesSince(117, at("2027-01-03T16:59:59Z")), [117, 118, 119]);
  assert.deepEqual(congressesSince(117, at("2027-01-03T17:00:00Z")), [117, 118, 119, 120]);
});
