/**
 * cc-512 A and B: a serving federal judge's page is indexed and in the sitemap,
 * as a governor's is. PostgREST is a stubbed fetch under the real client.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { createDegradedSink } from "./degraded-render";
import { GOVERNORS_SOURCE } from "./governor";
import { pageIndexed } from "./official-page-outcome";
import { readServingJudgeIds } from "./serving-judges";
import { holdsIndexedOffice, isServingJudgeRow } from "./state-office-money";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type Answer = { status?: number; body: unknown };
const TIMED_OUT: Answer = { status: 500, body: { message: "canceling statement due to statement timeout", code: "57014" } };

function clone(answer: (url: URL) => Answer) {
  const reads: URL[] = [];
  console.error = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    reads.push(url);
    const a = answer(url);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { db: createClient("http://127.0.0.1:1", "test-key", { auth: { persistSession: false } }), reads };
}

const KAGAN = { fjc_nid: "1393931", is_active: true }, SOUTER = { fjc_nid: "1388161", is_active: false };

test("A: a serving judge's empty page is indexed; a former one's, and one the Judicial Center does not know, by the content rule", () => {
  const empty = (row: Parameters<typeof holdsIndexedOffice>[0]) => pageIndexed("skipped", holdsIndexedOffice(row));
  assert.equal(empty(KAGAN), true);
  for (const row of [SOUTER, { is_active: true }, { fjc_nid: "", is_active: true }, { fjc_nid: null, is_active: true }, { fjc_nid: "1", is_active: null }]) {
    assert.equal(isServingJudgeRow(row), false);
    assert.equal(empty(row), false);
  }
  assert.equal(pageIndexed("ok", holdsIndexedOffice(SOUTER)), true, "a former judge with a record");
  assert.equal(empty({ record_source: GOVERNORS_SOURCE, is_active: true }), true, "a governor, as before");
});

test("A: a failed render is not indexed, whoever it is", () => {
  for (const row of [KAGAN, SOUTER, { record_source: GOVERNORS_SOURCE }]) assert.equal(pageIndexed("failed", holdsIndexedOffice(row)), false);
});

test("B: one read, by the two columns the page's rule reads; a failed one is none, and recorded", async () => {
  const c = clone(() => ({ body: [{ id: "b" }, { id: "a" }] }));
  assert.deepEqual(await readServingJudgeIds(c.db, { label: "t" }), ["a", "b"]);
  assert.equal(c.reads.length, 1);
  assert.deepEqual(Object.fromEntries(c.reads[0]!.searchParams), { select: "id", is_active: "eq.true", "source_ids->>fjc_nid": "not.is.null", limit: "1000" });
  const sink = createDegradedSink();
  assert.deepEqual(await readServingJudgeIds(clone(() => TIMED_OUT).db, { label: "t", sink }), []);
  assert.ok(sink.reads.length > 0);
});

test("B: the sitemap lists each judge once beside the governors and the stored set; without the judges' read it lists the rest", async () => {
  const { default: sitemap } = await import("../../app/sitemap");
  const officials = async (judges: Answer) => {
    clone((url) => (url.searchParams.has("source_ids->>fjc_nid") ? judges
      : url.searchParams.get("metadata->>source") === `eq.${GOVERNORS_SOURCE}` ? { body: [{ id: "gov", jurisdiction_id: "j" }] }
      : url.pathname.endsWith("/rpc/get_sitemap_official_ids") ? { body: ["a", "judge-1"] } : { body: [] }));
    return (await sitemap()).map((e) => e.url).filter((u) => /\/officials\/./.test(u)).map((u) => u.split("/").pop()!);
  };
  assert.deepEqual(await officials({ body: [{ id: "judge-2" }, { id: "judge-1" }] }), ["gov", "judge-1", "judge-2", "a"]);
  assert.deepEqual(await officials(TIMED_OUT), ["gov", "a", "judge-1"]);
});
