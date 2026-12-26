/**
 * FIX-1552 (cc-481 Item 2) — a roll is stored only when the file is the roll
 * asked for. Every case runs the walk votes.ts runs, on real files: what
 * reaches `onRoll` is what the writer is handed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { parseHouseRoll, parseSenateRoll } from "./votes";
import { checkRollFile } from "./vote-roll-row";
import { OTHER_ROLL, probeSessionRolls } from "./roll-probe";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");
const HOUSE = fixture("clerk-house-2025-336-suspension.xml"); // 119th, 1st, roll 336, 15-Dec-2025
const SENATE = fixture("lis-senate-119-2-00256-nomination.xml"); // 119th, session 2, vote 256
const CLERK_ERROR = `<xml>Error sanitizing file "roll001.xml". Please try again.</xml>`;
/** What www.senate.gov's 301 lands on for a 120th roll (read 2026-12-26): a page, not a roll. */
const NOT_AVAILABLE = `<!DOCTYPE html><html><body>Roll call vote not available</body></html>`;

/** Ask for one roll by its id, everything below it stored; the feed answers it with `body` and nothing after. */
async function ask(rollCallId: string, body: string) {
  const [, prefix, num] = /^(.*-)(\d+)$/.exec(rollCallId)!;
  const n = Number(num);
  const idFor = (i: number) => prefix + String(i).padStart(num!.length, "0");
  const taken: string[] = [];
  const base = {
    label: rollCallId,
    rollCallIdFor: idFor,
    urlFor: (i: number) => `u/${i}`,
    stored: new Set(Array.from({ length: n - 1 }, (_, i) => idFor(i + 1))),
    fetchText: async (url: string) => (url === `u/${n}` ? body : CLERK_ERROR),
    log: () => undefined,
  };
  const onRoll = (r: { rollCallId: string }) => { taken.push(r.rollCallId); };
  const summary = rollCallId.startsWith("senate")
    ? await probeSessionRolls({ ...base, rootTag: "roll_call_vote", parse: parseSenateRoll, order: "tail-first", check: (root, id) => checkRollFile(id, root) }, onRoll)
    : await probeSessionRolls({ ...base, rootTag: "rollcall-vote", parse: parseHouseRoll, check: ({ meta }, id) => checkRollFile(id, meta) }, onRoll);
  return { taken, summary };
}

test("each chamber's file asked for as itself is taken, and every field is compared", async () => {
  for (const [id, body] of [["2025-house-336", HOUSE], ["senate-119-2-00256", SENATE]] as const) {
    const { taken, summary } = await ask(id, body);
    assert.deepEqual(taken, [id]);
    assert.deepEqual([summary.rolls, summary.misses, summary.refused, summary.unchecked], [1, 3, [], 0]);
  }
});

test("the same file asked for as another Congress, session or number is refused, counted as a miss and named", async () => {
  const says = { house: "Congress 119, session 1, roll 336, dated 2025-12-15", senate: "Congress 119, session 2, roll 256" };
  for (const [id, body, file] of [
    ["2027-house-336", HOUSE, says.house], // another Congress
    ["2026-house-336", HOUSE, says.house], // another session
    ["2025-house-337", HOUSE, says.house], // another number
    ["senate-120-2-00256", SENATE, says.senate],
    ["senate-119-1-00256", SENATE, says.senate],
    ["senate-119-2-00257", SENATE, says.senate],
  ] as const) {
    const { taken, summary } = await ask(id, body);
    assert.deepEqual(taken, [], id);
    assert.deepEqual(summary.refused, [{ asked: id, file }]);
    assert.equal(summary.missReasons[OTHER_ROLL], 1);
    assert.deepEqual([summary.rolls, summary.misses], [0, 3], "a miss like any other: the walk ends after three");
  }
});

test("senate.gov answering every 120th roll with the 119th's file: three requests, nothing taken, past the end", async () => {
  const taken: string[] = [];
  const summary = await probeSessionRolls({
    label: "Senate session 1", rootTag: "roll_call_vote", order: "tail-first", stored: new Set<string>(),
    rollCallIdFor: (n) => `senate-120-1-${String(n).padStart(5, "0")}`, urlFor: (n) => `u/${n}`,
    fetchText: async () => SENATE, parse: parseSenateRoll, check: (root, id) => checkRollFile(id, root), log: () => undefined,
  }, (r) => { taken.push(r.rollCallId); });
  assert.deepEqual(taken, []);
  assert.deepEqual([summary.gets, summary.refused.length, summary.tail?.end], [3, 3, "past-end"]);
});

test("the Clerk's error body and senate.gov's page are misses as before, never refusals", async () => {
  for (const [id, body] of [["2027-house-001", CLERK_ERROR], ["senate-120-1-00001", NOT_AVAILABLE]] as const) {
    const { taken, summary } = await ask(id, body);
    assert.deepEqual([taken, summary.refused, summary.misses, summary.missReasons], [[], [], 3, { "non-roll body": 3 }]);
  }
});

test("a file that does not carry a field is read, and counted; what it does carry is still compared", async () => {
  const bare = SENATE.replace(/<(congress|session|vote_number)>[^<]*<\/\1>/g, "");
  const noCongress = HOUSE.replace(/<congress>[^<]*<\/congress>/, "<congress/>");
  for (const [id, body] of [["senate-119-2-00256", bare], ["2025-house-336", noCongress]] as const) {
    const { taken, summary } = await ask(id, body);
    assert.deepEqual([taken, summary.refused, summary.unchecked], [[id], [], 1]);
  }
  assert.deepEqual(checkRollFile("senate-119-2-00256", parseSenateRoll(bare)!).missing, ["congress", "session", "roll"]);
  assert.equal((await ask("2026-house-336", noCongress)).summary.refused.length, 1, "its session is another's");
});

test("a House roll held on 1 to 3 January belongs to the session of the year before; a later one does not", () => {
  const dated = (date: string) => {
    const { meta } = parseHouseRoll(HOUSE)!;
    return checkRollFile("2026-house-336", { ...meta, session: "2nd", "action-date": date }).refused;
  };
  assert.equal(dated("30-Dec-2026"), null);
  assert.equal(dated("2-Jan-2027"), null, "the 119th sits until noon on the 3rd");
  assert.equal(dated("3-Jan-2027"), null);
  assert.match(dated("4-Jan-2027")!, /dated 2027-01-04/);
  assert.match(dated("31-Dec-2025")!, /dated 2025-12-31/);
});

test("every committed roll file is the roll its name says", () => {
  const dir = path.join(__dirname, "__fixtures__");
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    const h = /^clerk-house-(\d{4})-(\d+)-/.exec(f);
    const s = /^lis-(senate-\d+-\d-\d+)-/.exec(f);
    if (!h && !s) continue;
    const got = h
      ? checkRollFile(`${h[1]}-house-${h[2]}`, parseHouseRoll(fixture(f))!.meta)
      : checkRollFile(s![1]!, parseSenateRoll(fixture(f))!);
    assert.deepEqual(got, { refused: null, missing: [] }, f);
    n++;
  }
  assert.equal(n, 13);
});
