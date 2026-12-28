/**
 * cc-512 F: a row that carries the day its record ends says so, on its page, in
 * the page's description, on its share image and on its body's page; a row
 * without the key reads as before. PostgREST is a stubbed fetch under the real
 * client that applies the filters it is sent; the rows are the clone's.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "@supabase/supabase-js";
import { RecordCard } from "../../app/_og/cards";
import { createDegradedSink } from "./degraded-render";
import { headerRoleLine } from "./person-records";
import { answers } from "./postgrest-stub";
import { readOnRecord, recordEndsLine, recordEndsOn, recordEndsRole, recordMonth } from "./record-ends";
import { headerTermLine, yearsInOffice } from "./term-line";

const code = (rel: string) =>
  readFileSync(join(__dirname, "..", "..", "app", rel), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

const DAY = "2018-11-16", BOARD = "7c0574f7-c5de-4d38-aa02-49093a7e1ee0";
const LINE = "San Francisco's public feed stops in November 2018. We have no source yet for who sits on this body now.";

test("the key counts on a row that is not active, and only as a day", () => {
  assert.equal(recordEndsOn({ record_ends: DAY, is_active: false }), DAY);
  for (const row of [
    { record_ends: DAY, is_active: true }, { record_ends: DAY, is_active: null }, { record_ends: null, is_active: false },
    { is_active: false }, { record_ends: "2018-11", is_active: false }, { record_ends: 2018, is_active: false }, null, undefined,
  ]) assert.equal(recordEndsOn(row), null);
});

test("the header and the line, in words; the month is the stored day's own", () => {
  assert.equal(recordEndsRole("Supervisor", DAY), "Supervisor when the city's record ends, November 2018");
  assert.equal(recordEndsLine("San Francisco", DAY), LINE);
  assert.equal(recordEndsLine(null, DAY), LINE.replace("San Francisco's", "The city's"));
  assert.deepEqual([recordMonth("2018-12-01"), recordMonth("2018-11-30")], ["December 2018", "November 2018"]);
});

test("the page: with the key no Former, no pill and no day somebody left; without it the header is as before", () => {
  const page = code("officials/[id]/page.tsx");
  assert.match(page, /const recordEnds = hRec && hRec\.officialId !== official\.id \? null : recordEndsOn\(o\);/);
  assert.match(page, /if \(recordEnds\) headerLines\.term = \{ \.\.\.headerLines\.term, termEnd: null \};/);
  assert.match(page, /const roleLine = recordEnds \? recordEndsRole\(header\.roleTitle, recordEnds\) : headerRoleLine\(header, headerIsCandidacy\);/);
  assert.match(page, /\{header\.former && !recordEnds && \(/);
  assert.match(page, /\{recordEnds && \([\s\S]{0,120}\{recordEndsLine\(official\.state_name, recordEnds\)\}/);
  // What the two lines it leaves alone then print: the start, and no end.
  const term = { termStart: "2018-07-12", termEnd: null, isActive: false }, now = new Date("2026-12-28T00:00:00Z");
  assert.equal(headerTermLine(term, false, now), "Jul 12, 2018 → end date not on record");
  assert.equal(yearsInOffice(term, now), null);
  assert.equal(headerRoleLine({ roleTitle: "Supervisor", former: true }, false), "Former Supervisor");
});

test("the description says the same, for the row the header describes", () => {
  const page = code("officials/[id]/page.tsx");
  assert.match(page, /const recordEnds = !person \|\| headerRecord\(person\.records\)\?\.officialId === data\.id \? recordEndsOn\(data\) : null;/);
  assert.match(page, /recordEnds \? recordEndsRole\(roleTitle, recordEnds\) : roleTitle,/);
  assert.match(page, /recordEnds \? recordEndsLine\(data\.jurisdictions\?\.name, recordEnds\) : null,\s*\]\.filter\(Boolean\)/);
});

test("the share image prints both; a card without the sentence is the card it was", () => {
  const image = code("officials/[id]/opengraph-image.tsx");
  assert.match(image, /recordEnds \? recordEndsRole\(data\.role_title, recordEnds\) : data\.role_title,/);
  assert.match(image, /\.\.\.\(recordEnds \? \{ note: recordEndsLine\(data\.jurisdictions\?\.name, recordEnds\) \} : \{\}\)/);
  assert.match(image, /is_active, [^`]*\$\{RECORD_ENDS_COLUMN\}/);
  const plain = renderToStaticMarkup(RecordCard({ kicker: "SUPERVISOR", title: "Rafael Mandelman" }));
  const noted = renderToStaticMarkup(RecordCard({ kicker: "SUPERVISOR", title: "Rafael Mandelman", note: LINE }));
  const sentence = /<div style="[^"]*">San Francisco&#x27;s public feed stops[^<]*<\/div>/;
  assert.match(noted, sentence);
  assert.equal(noted.replace(sentence, ""), plain);
});

const row = (over: Record<string, unknown>) => ({
  id: "m", full_name: "Rafael Mandelman", last_name: "Mandelman", role_title: "Supervisor", party: null, photo_url: null, district_name: null,
  is_synthetic: false, is_active: false, governing_body_id: BOARD, metadata: { record_ends: DAY }, record_ends: DAY, ...over,
});
function clone(table: Array<{ record_ends: unknown }>, fail = false) {
  const reads: URL[] = [];
  console.error = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    reads.push(url);
    const [status, body] = fail ? [500, { message: "canceling statement due to statement timeout", code: "57014" }] : [200, answers(table, url)];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { db: createClient("http://127.0.0.1:1", "test-key", { auth: { persistSession: false } }), reads };
}

test("a body's page: those on record when its feed stopped, by last name; not one who left before, nor another body's", async () => {
  const { db, reads } = clone([
    row({}), row({ id: "c", full_name: "Malia Cohen", last_name: "Cohen" }),
    row({ id: "s", full_name: "Jeff Sheehy", last_name: "Sheehy", metadata: {}, record_ends: null }),
    row({ id: "x", governing_body_id: "another" }),
  ]);
  const found = await readOnRecord(db, BOARD, { label: "t" });
  assert.deepEqual([found?.day, found?.members.map((m) => m.full_name)], [DAY, ["Malia Cohen", "Rafael Mandelman"]]);
  assert.equal(reads.length, 1);
  assert.equal(await readOnRecord(clone([row({ metadata: {}, record_ends: null })]).db, BOARD, { label: "t" }), null);
});

test("a body's page: a read that failed is no section, and is recorded, so the render is not kept", async () => {
  const sink = createDegradedSink();
  assert.equal(await readOnRecord(clone([], true).db, BOARD, { label: "institutions:on-record", sink }), null);
  assert.ok(sink.reads.length > 0);
  const page = code("institutions/[id]/page.tsx");
  assert.match(page, /const onRecord = roster\.length === 0\s*\? await readOnRecord\(supabase, institution\.id, \{ label: "institutions:on-record" \}\)\s*: null;\s*assertRenderNotDegraded\(\);/);
  assert.match(page, /\{onRecord && \([\s\S]{0,200}title=\{`On record in \$\{recordMonth\(onRecord\.day\)\}`\}\s*subtitle=\{recordEndsLine\(jurisdiction\?\.name, onRecord\.day\)\}/);
});
