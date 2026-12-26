/**
 * FIX-1452 (cc-327 Item 3) — the bill-details walker's writer and loop.
 *
 * The unit half needs no database. The clone half (CIVITICS_CLONE_TESTS=1)
 * drives runBillDetails against the migrated local clone with read 2's
 * fixtures in place of the network, inside one BEGIN … ROLLBACK per test; each
 * measure's own transaction is a SAVEPOINT there, so "written whole or not at
 * all" is the savepoint's rollback, and nothing survives the test:
 *   1. one measure writes its sponsor, cosponsors, actions, fills and stamp
 *      together, and a second run takes nothing;
 *   2. a measure whose write fails leaves no row and no stamp, and the run
 *      goes on;
 *   3. a held session stops the loop before the next measure;
 *   4. the first-vote read (FIX-1459): its statement plans off votes_voted_at,
 *      and the placeholder outcomes come out the same dry and applied.
 *
 * Re-read on resolution (cc-352 B1–B7): the rule, the order and the stamp as
 * pure functions; on the clone, the three classes under each `--only`, the
 * SQL narrowing pinned to the resolver's rule on one fixture, two re-reads of
 * one measure (the stamp keeps its first; it cannot loop), and the lock check.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/congress/bill-details.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  FIRST_VOTE_SQL,
  REREAD_CANDIDATES_SQL,
  REREAD_MIN_AGE_MS,
  isMeasureLocalDbError,
  orderTargets,
  parseCliArgs,
  readStamp,
  rereadStamp,
  rereadWhy,
  runBillDetails,
  runMetadata,
  selectTargets,
  summaryLine,
  type CongressGet,
  type HoldReading,
  type RunSummary,
  type StampReading,
  type Target,
  type TxControl,
} from "./bill-details";
import { buildBioguideResolver, type BillDetailResponse, type CosponsorsPage } from "./bill-details-parse";
import { cloneDsn } from "../../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(__dirname, "__fixtures__", name), "utf8")) as T;
}

// ---------------------------------------------------------------------------
// Unit
// ---------------------------------------------------------------------------

test("parseCliArgs: exactly one of --dry-run / --apply; --only defaults to voted", () => {
  assert.deepEqual(parseCliArgs(["--apply"]), { apply: true, allowProd: false, only: "voted", limit: null, maxMinutes: null });
  assert.deepEqual(
    parseCliArgs(["--apply", "--allow-prod", "--only", "voted", "--limit", "25", "--max-minutes", "8"]),
    { apply: true, allowProd: true, only: "voted", limit: 25, maxMinutes: 8 },
  );
  assert.deepEqual(parseCliArgs(["--dry-run", "--only", "all"]), { apply: false, allowProd: false, only: "all", limit: null, maxMinutes: null });
  assert.ok("error" in parseCliArgs([]));
  assert.ok("error" in parseCliArgs(["--apply", "--dry-run"]));
  assert.ok("error" in parseCliArgs(["--apply", "--only", "some"]));
  assert.ok("error" in parseCliArgs(["--apply", "--limit", "0"]));
});

test("isMeasureLocalDbError: integrity and data errors fail the measure; cancels, lock and connection errors stop the run", () => {
  assert.equal(isMeasureLocalDbError({ code: "23503" }), true, "FK violation");
  assert.equal(isMeasureLocalDbError({ code: "22P02" }), true, "bad input");
  assert.equal(isMeasureLocalDbError({ code: "57014" }), false, "statement cancelled");
  assert.equal(isMeasureLocalDbError({ code: "55P03" }), false, "lock timeout");
  assert.equal(isMeasureLocalDbError({ code: "08006" }), false, "connection failure");
  assert.equal(isMeasureLocalDbError(new Error("x")), false);
});

test("summaryLine names the stop and the per-measure database time", () => {
  const s = {
    stop: "limit", stop_detail: null, selected: 30, remaining: 20, measures_done: 10, measures_stamped: 10,
    measures_not_found: 0, measures_failed: 0, failures: [], requests: 34, sponsors_set: 9, sponsors_same: 0,
    sponsors_kept_differs: 0, sponsors_unresolved_none: 1, sponsors_unresolved_many: 0, sponsors_absent: 0,
    no_bill_details: 0, cosponsors_source: 140, cosponsors_inserted: 120, cosponsors_updated: 0,
    cosponsors_unresolved: 20, actions_source: 400, actions_inserted: 400, actions_undated: 0,
    actions_duplicate_key: 0, titles_filled: 2, titles_kept_differs: 0, introduced_filled: 1,
    introduced_replaced_placeholder: 0, introduced_kept_differs: 0, db_ms_total: 400, db_ms_max: 80, elapsed_ms: 33_000,
    rereads_selected: 4, rereads_done: 2, rereads_remaining: 2, rereads_sponsors_set: 1, rereads_cosponsors_inserted: 3,
    rereads_cosponsors_updated: 0, rereads_cosponsors_unresolved: 5, rereads_actions_inserted: 0, rereads_db_ms_total: 90,
    next_due_at: null,
  } satisfies RunSummary;
  const line = summaryLine(s, true);
  assert.match(line, /^bill-details APPLY: measures=10 /);
  assert.match(line, /stop=limit remaining=20/);
  assert.match(line, /db_ms\/measure=40 \(max 80\)/);
  assert.match(line, /s\/measure=3\.30/);
  assert.match(line, /rereads 2 of 4 \(remaining 2\): sponsors set=1 cosponsors \+3 \(still unresolved 5\) actions \+0 db_ms\/reread=45/);
  // B7: the run row's unstamped counts keep their meaning; the re-reads sit apart and in rows_by_table.
  const m = runMetadata(s, { only: "all", limit: null, maxMinutes: 15 });
  assert.deepEqual([m["selected"], m["remaining"], m["measures_stamped"], m["rereads_selected"], m["rereads_done"]], [30, 20, 10, 4, 2]);
  assert.deepEqual(m["rows_by_table"], {
    bill_details: 10, proposal_cosponsors: 123, proposal_actions: 400, proposals: 3, external_source_refs: 12,
  });
  assert.ok(!("next_due_at" in m));
});

// ---------------------------------------------------------------------------
// Re-read on resolution (cc-352 B1–B8) — unit
// ---------------------------------------------------------------------------

test("parseCliArgs: --only takes voted, all or rereads (B8)", () => {
  assert.equal((parseCliArgs(["--dry-run", "--only", "rereads"]) as { only: string }).only, "rereads");
  assert.match((parseCliArgs(["--dry-run", "--only", "reread"]) as { error: string }).error, /voted, all or rereads/);
});

/** A resolver over `rows` — the walker's own (buildBioguideResolver). */
const resolverOf = (rows: Array<[string, string]>) => buildBioguideResolver(rows.map(([bioguide, id]) => ({ id, source_ids: { congress_gov: bioguide } })));
const NOW = new Date("2026-12-01T12:00:00Z");
const DAY_AGO = (h = 24) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const stampOf = (over: Partial<StampReading>): StampReading => ({
  fetched_at: DAY_AGO(48), not_found: false, sponsor_bioguide: "S000001", sponsor_outcome: "set", unresolved: [], ...over,
});

test("B1: a cosponsor, a sponsor unresolved_none, a sponsor unresolved_many that now resolve to one row are reasons", () => {
  const r = resolverOf([["C000001", "o1"], ["S000001", "o2"]]);
  assert.deepEqual(rereadWhy(stampOf({ unresolved: ["Z000009", "C000001"] }), r, NOW), ["cosponsor"]);
  assert.deepEqual(rereadWhy(stampOf({ sponsor_outcome: "unresolved_none" }), r, NOW), ["sponsor"]);
  assert.deepEqual(rereadWhy(stampOf({ sponsor_outcome: "unresolved_many" }), r, NOW), ["sponsor"]);
  assert.deepEqual(rereadWhy(stampOf({ sponsor_outcome: "unresolved_none", unresolved: ["C000001"] }), r, NOW), ["cosponsor", "sponsor"]);
});

test("B1: a member with no row, or with two rows, is not a reason; nor is a resolved sponsor", () => {
  const r = resolverOf([["C000002", "o1"], ["C000002", "o2"], ["S000001", "o3"]]);
  assert.equal(rereadWhy(stampOf({ unresolved: ["Z000009"] }), r, NOW), null, "no row");
  assert.equal(rereadWhy(stampOf({ unresolved: ["C000002"] }), r, NOW), null, "two rows");
  assert.equal(rereadWhy(stampOf({ sponsor_outcome: "unresolved_many", sponsor_bioguide: "C000002" }), r, NOW), null, "sponsor still on two rows");
  assert.equal(rereadWhy(stampOf({ sponsor_outcome: "set" }), r, NOW), null, "a set sponsor that resolves is not a reason");
  assert.equal(rereadWhy(stampOf({ sponsor_outcome: "absent", sponsor_bioguide: null }), r, NOW), null);
});

test("B5: not within 24 hours of fetched_at; B6: never a not_found stamp", () => {
  const r = resolverOf([["C000001", "o1"]]);
  assert.equal(rereadWhy(stampOf({ unresolved: ["C000001"], fetched_at: DAY_AGO(23.99) }), r, NOW), null, "23:59 ago");
  assert.deepEqual(rereadWhy(stampOf({ unresolved: ["C000001"], fetched_at: DAY_AGO(24) }), r, NOW), ["cosponsor"], "24 h ago");
  assert.equal(rereadWhy(stampOf({ unresolved: ["C000001"], fetched_at: "not a date" }), r, NOW), null);
  assert.equal(rereadWhy(stampOf({ unresolved: ["C000001"], not_found: true }), r, NOW), null, "not_found");
  assert.equal(rereadWhy(stampOf({ unresolved: ["C000001"], fetched_at: null }), r, NOW), null, "unstamped is a first read");
  assert.equal(REREAD_MIN_AGE_MS, 86_400_000);
});

test("readStamp: a stamp's sponsor bioguide and unresolved bioguides; malformed reads as absent", () => {
  assert.deepEqual(readStamp({
    fetched_at: "2026-11-26T22:07:36.279Z", sponsor: { bioguide: "G000596", name: "x" }, sponsor_outcome: "unresolved_none",
    cosponsors_unresolved: [{ bioguide: "L000578", name: "y", why: "none" }, { name: "no bioguide" }, "junk"],
  }), {
    fetched_at: "2026-11-26T22:07:36.279Z", not_found: false, sponsor_bioguide: "G000596", sponsor_outcome: "unresolved_none", unresolved: ["L000578"],
  });
  assert.deepEqual(readStamp({ fetched_at: "x", not_found: true, http_status: 404 }).not_found, true);
  assert.deepEqual(readStamp(null), { fetched_at: null, not_found: false, sponsor_bioguide: null, sponsor_outcome: null, unresolved: [] });
  assert.deepEqual(readStamp({ cosponsors_unresolved: { bioguide: "X" } }).unresolved, [], "an object is not a list");
});

test("B2: unstamped voted, then re-reads (voted, Congress descending, key), then unstamped unvoted — under all, voted and rereads", () => {
  const t = (key: string, voted: boolean, reread: boolean): Target =>
    ({ ref_id: key, proposal_id: key, external_id: key, voted, stamped_at: reread ? "2026-11-26T00:00:00Z" : null, reread: reread ? ["cosponsor"] : null });
  const unstamped = [t("119-HR-9", true, false), t("118-HR-1", true, false), t("119-HR-5", false, false)];
  const rereads = [t("118-S-2", false, true), t("117-HR-3", true, true), t("119-HR-2", false, true), t("119-HR-10", true, true)];
  const keys = (o: Target[]) => o.map((x) => x.external_id);
  assert.deepEqual(keys(orderTargets("all", unstamped, rereads)),
    ["119-HR-9", "118-HR-1", "119-HR-10", "117-HR-3", "119-HR-2", "118-S-2", "119-HR-5"]);
  assert.deepEqual(keys(orderTargets("voted", unstamped.filter((x) => x.voted), rereads)),
    ["119-HR-9", "118-HR-1", "119-HR-10", "117-HR-3"]);
  assert.deepEqual(keys(orderTargets("rereads", [], rereads)), ["119-HR-10", "117-HR-3", "119-HR-2", "118-S-2"]);
});

test("B4: first_fetched_at survives two re-reads, rereads counts, both outcomes keep the first stamp's values", () => {
  const first = { fetched_at: "2026-11-26T22:00:00.000Z", title_outcome: "filled", introduced_outcome: "replaced_placeholder", sponsor_outcome: "set", cosponsors_resolved: 10 };
  const fresh1 = { fetched_at: "2026-11-30T01:00:00.000Z", title_outcome: "same", introduced_outcome: "same", sponsor_outcome: "same", cosponsors_resolved: 11 };
  const r1 = rereadStamp(fresh1, first, ["cosponsor"]);
  assert.deepEqual(
    [r1["fetched_at"], r1["first_fetched_at"], r1["rereads"], r1["reread_why"], r1["title_outcome"], r1["introduced_outcome"], r1["sponsor_outcome"], r1["cosponsors_resolved"]],
    ["2026-11-30T01:00:00.000Z", "2026-11-26T22:00:00.000Z", 1, ["cosponsor"], "filled", "replaced_placeholder", "set", 11],
  );
  const fresh2 = { ...fresh1, fetched_at: "2026-12-02T01:00:00.000Z", cosponsors_resolved: 12 };
  const r2 = rereadStamp(fresh2, r1, ["cosponsor", "sponsor"]);
  assert.deepEqual([r2["first_fetched_at"], r2["rereads"], r2["reread_why"], r2["title_outcome"], r2["introduced_outcome"]],
    ["2026-11-26T22:00:00.000Z", 2, ["cosponsor", "sponsor"], "filled", "replaced_placeholder"]);
  // A sponsor the re-read resolves is recorded; `same` never overwrites `set`.
  assert.equal(rereadStamp({ ...fresh1, sponsor_outcome: "set" }, { ...first, sponsor_outcome: "unresolved_none" }, ["sponsor"])["sponsor_outcome"], "set");
  assert.equal(rereadStamp({ ...fresh1, sponsor_outcome: "same" }, { ...first, sponsor_outcome: "same" }, ["cosponsor"])["sponsor_outcome"], "same");
  assert.equal(rereadStamp({ ...fresh1, sponsor_outcome: "kept_differs" }, first, ["cosponsor"])["sponsor_outcome"], "kept_differs");
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const SAVEPOINT_TX: TxControl = {
  begin: async (c) => { await c.query("SAVEPOINT bill_details_measure"); },
  commit: async (c) => { await c.query("RELEASE SAVEPOINT bill_details_measure"); },
  rollback: async (c) => { await c.query("ROLLBACK TO SAVEPOINT bill_details_measure"); },
};

const hr1 = {
  detail: fixture<BillDetailResponse>("bill-119-hr-1-detail.json"),
  actions: fixture<unknown>("bill-119-hr-1-actions.json"),
  titles: fixture<unknown>("bill-119-hr-1-titles.json"),
};
const sj18 = {
  detail: fixture<BillDetailResponse>("bill-119-sjres-18-detail.json"),
  cosponsors: fixture<CosponsorsPage>("bill-119-sjres-18-cosponsors.json"),
  actions: fixture<unknown>("bill-119-sjres-18-actions.json"),
  titles: fixture<unknown>("bill-119-sjres-18-titles.json"),
};
const BAD_BIOGUIDE = "Z999001";

/**
 * The network, replaced. `bill/999/hr/N` serves HR 1's responses; `999/sjres/18`
 * SJRES 18's; `999/hr/2` SJRES 18's with one extra cosponsor whose bioguide
 * resolves to an official id that does not exist (an FK violation mid-write).
 */
function stubGet(calls: string[]): CongressGet {
  return async <T>(path: string): Promise<T> => {
    calls.push(path);
    const m = path.match(/^bill\/999\/([a-z]+)\/(\d+)(?:\/(cosponsors|actions|titles))?/);
    if (!m) throw new Error(`Congress.gov API error: 404 Not Found — ${path}`);
    const [, type, num, sub] = m;
    const src = type === "sjres" || num === "2" ? sj18 : hr1;
    if (!sub) return src.detail as T;
    if (sub === "actions") return src.actions as T;
    if (sub === "titles") return src.titles as T;
    const page = (src as typeof sj18).cosponsors;
    if (num === "2") {
      return { ...page, cosponsors: [...(page.cosponsors ?? []), { bioguideId: BAD_BIOGUIDE, fullName: "Rep. Nobody", isOriginalCosponsor: false, sponsorshipDate: "2025-03-01" }] } as T;
    }
    return page as T;
  };
}

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

interface Seeded { id: string; key: string; refId: string }

/** A proposal + bill_details + congress_gov ref under a congress no real bill has (999). */
async function seed(c: Client, key: string, opts: { title: string | null; billNumber: string; introduced: string | null; lastAction: string }): Promise<Seeded> {
  const fed: { j: string; g: string | null } = (await c.query(
    `SELECT p.jurisdiction_id AS j, p.governing_body_id AS g
       FROM public.proposals p JOIN public.external_source_refs x ON x.entity_id = p.id
      WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal' LIMIT 1`,
  )).rows[0];
  const id = randomUUID();
  await c.query(
    `INSERT INTO public.proposals (id, title, type, status, jurisdiction_id, governing_body_id, introduced_at, last_action_at)
     VALUES ($1, $2, 'bill', 'introduced', $3, $4, $5, $6)`,
    [id, opts.title ?? opts.billNumber, fed.j, fed.g, opts.introduced, opts.lastAction],
  );
  await c.query(
    `INSERT INTO public.bill_details (proposal_id, bill_number, jurisdiction_id, session, congress_number, chamber)
     VALUES ($1, $2, $3, '999-cc327-test', 999, 'house')`,
    [id, opts.billNumber, fed.j],
  );
  const ref: { id: string } = (await c.query(
    `INSERT INTO public.external_source_refs (source, external_id, entity_type, entity_id, metadata)
     VALUES ('congress_gov', $1, 'proposal', $2, '{}'::jsonb) RETURNING id`,
    [key, id],
  )).rows[0];
  return { id, key, refId: ref.id };
}

async function threeOfficials(c: Client): Promise<[string, string, string]> {
  const rows = (await c.query<{ id: string }>(`SELECT id FROM public.officials ORDER BY id LIMIT 3`)).rows;
  assert.equal(rows.length, 3, "the clone carries officials");
  return [rows[0]!.id, rows[1]!.id, rows[2]!.id];
}

const notHeld = async (): Promise<HoldReading> => ({ held: false, reason: null });

test("clone: a measure writes sponsor, cosponsors, actions, fills and stamp together; a second run takes nothing", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1, o2, o3] = await threeOfficials(c);
    const items = sj18.cosponsors.cosponsors ?? [];
    const officials = [
      { id: o1, source_ids: { congress_gov: hr1.detail.bill!.sponsors![0]!.bioguideId! } },
      { id: o2, source_ids: { congress_gov: sj18.detail.bill!.sponsors![0]!.bioguideId! } },
      { id: o3, source_ids: { congress_gov: items[0]!.bioguideId! } },
      { id: o1, source_ids: { congress_gov: items[1]!.bioguideId! } },
      // items[2]: on two rows → unresolved, never guessed
      { id: o2, source_ids: { congress_gov: items[2]!.bioguideId! } },
      { id: o3, source_ids: { congress_gov: items[2]!.bioguideId! } },
    ];
    // HR 1: titled by its number, no introduced date. SJRES 18: a real title kept.
    const a = await seed(c, "999-HR-1", { title: null, billNumber: "HR 1", introduced: null, lastAction: "2025-07-04" });
    const b = await seed(c, "999-SJRES-18", { title: "A stored title", billNumber: "SJRES 18", introduced: "2025-02-13", lastAction: "2025-05-09" });
    const calls: string[] = [];
    const run = (): Promise<RunSummary> => runBillDetails({
      client: c, get: stubGet(calls), apply: true, only: "all", limit: null, maxMinutes: null,
      isHeld: notHeld, tx: SAVEPOINT_TX, keys: [a.key, b.key], officials, log: () => undefined,
    });

    const s = await run();
    assert.equal(s.selected, 2);
    assert.equal(s.measures_stamped, 2);
    assert.equal(s.measures_failed, 0);
    assert.equal(s.stop, "done");
    assert.equal(calls.filter((p) => p.startsWith("bill/999/hr/1/cosponsors")).length, 0, "HR 1 lists no cosponsors: not requested");
    assert.equal(s.requests, 3 + 4);

    // HR 1
    const pa = (await c.query(
      `SELECT p.title, p.introduced_at::text AS intro, bd.primary_sponsor_id AS sp,
              (SELECT count(*)::int FROM public.proposal_actions WHERE proposal_id = p.id) AS n_actions,
              (SELECT count(*)::int FROM public.proposal_cosponsors WHERE proposal_id = p.id) AS n_cos,
              x.metadata -> 'detail' AS d
         FROM public.proposals p JOIN public.bill_details bd ON bd.proposal_id = p.id
         JOIN public.external_source_refs x ON x.id = $2
        WHERE p.id = $1`, [a.id, a.refId])).rows[0];
    assert.equal(pa.sp, o1, "the sponsor's bioguide resolved to exactly one row");
    assert.equal(pa.title, hr1.detail.bill!.title, "a number-only title is filled");
    assert.equal(pa.intro, "2025-05-20", "a NULL introduced date is filled");
    assert.equal(pa.n_actions, 59);
    assert.equal(pa.n_cos, 0);
    assert.ok(pa.d.fetched_at);
    assert.equal(pa.d.sponsor.bioguide, "A000375");
    assert.equal(pa.d.cosponsor_count, 0);
    assert.equal(pa.d.short_title, "One Big Beautiful Bill Act");
    assert.equal(pa.d.title_outcome, "filled");

    // SJRES 18
    const pb = (await c.query(
      `SELECT p.title, p.introduced_at::text AS intro, bd.primary_sponsor_id AS sp,
              (SELECT count(*)::int FROM public.proposal_actions WHERE proposal_id = p.id) AS n_actions,
              x.metadata -> 'detail' AS d
         FROM public.proposals p JOIN public.bill_details bd ON bd.proposal_id = p.id
         JOIN public.external_source_refs x ON x.id = $2
        WHERE p.id = $1`, [b.id, b.refId])).rows[0];
    assert.equal(pb.title, "A stored title", "a real stored title is never overwritten");
    assert.equal(pb.d.title_outcome, "kept_differs");
    assert.equal(pb.sp, o2);
    assert.equal(pb.n_actions, (sj18.actions as { actions: unknown[] }).actions.length);
    assert.equal(pb.d.cosponsor_count, 16, "the SOURCE's count");
    assert.equal(pb.d.cosponsors_resolved, 2);
    assert.equal(pb.d.cosponsors_unresolved.length, 14);
    assert.ok(pb.d.cosponsors_unresolved.some((u: { bioguide: string; why: string }) => u.bioguide === items[2]!.bioguideId && u.why === "many"));
    const cos = (await c.query(
      `SELECT official_id, is_original_cosponsor, date_added::text AS added, source
         FROM public.proposal_cosponsors WHERE proposal_id = $1 ORDER BY official_id`, [b.id])).rows;
    assert.deepEqual(cos.map((r) => r.official_id).sort(), [o1, o3].sort());
    assert.ok(cos.every((r) => r.source === "congress_gov"));
    const timed = (await c.query(
      `SELECT action_at, action_type, source, length(source_key) AS klen
         FROM public.proposal_actions
        WHERE proposal_id = $1 AND metadata ->> 'action_code' = 'H37100'`, [b.id])).rows[0];
    assert.equal(new Date(timed.action_at).toISOString(), "2025-04-09T20:26:08.000Z", "16:26:08 Eastern is 20:26:08Z");
    assert.equal(timed.source, "congress_gov");
    assert.equal(timed.klen, 32);

    // a second run selects nothing and writes nothing
    const before = calls.length;
    const again = await run();
    assert.equal(again.selected, 0);
    assert.equal(again.measures_done, 0);
    assert.equal(again.stop, "done");
    assert.equal(calls.length, before, "no request");
    // cc-318 D7: an empty selection rests its row 12 h (new measures arrive with the nightly)
    assert.equal(s.next_due_at, null, "a run that took measures reports no next_due_at");
    const restH = (Date.parse(again.next_due_at!) - Date.now()) / 3_600_000;
    assert.ok(restH > 11.9 && restH <= 12, `next_due_at ${again.next_due_at} is now + 12 h`);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: a measure whose write fails leaves no row and no stamp, and the run goes on", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1, o2, o3] = await threeOfficials(c);
    const items = sj18.cosponsors.cosponsors ?? [];
    const officials = [
      { id: o1, source_ids: { congress_gov: sj18.detail.bill!.sponsors![0]!.bioguideId! } },
      { id: o2, source_ids: { congress_gov: items[0]!.bioguideId! } },
      { id: o3, source_ids: { congress_gov: hr1.detail.bill!.sponsors![0]!.bioguideId! } },
      // resolves "exactly one" — to an id no officials row has: the FK refuses mid-write
      { id: randomUUID(), source_ids: { congress_gov: BAD_BIOGUIDE } },
    ];
    const bad = await seed(c, "999-HR-2", { title: null, billNumber: "HR 2", introduced: null, lastAction: "2025-06-01" });
    const good = await seed(c, "999-HR-5", { title: null, billNumber: "HR 5", introduced: null, lastAction: "2025-05-01" });
    const s = await runBillDetails({
      client: c, get: stubGet([]), apply: true, only: "all", limit: null, maxMinutes: null,
      isHeld: notHeld, tx: SAVEPOINT_TX, keys: [bad.key, good.key], officials, log: () => undefined,
    });
    assert.equal(s.measures_failed, 1);
    assert.match(s.failures[0]!.why, /^db 23503/);
    assert.equal(s.failures[0]!.key, "999-HR-2");
    assert.equal(s.measures_stamped, 1, "the next measure still ran");
    assert.equal(s.stop, "done");
    const left = (await c.query(
      `SELECT bd.primary_sponsor_id AS sp, p.title, p.introduced_at,
              (SELECT count(*)::int FROM public.proposal_actions WHERE proposal_id = p.id) AS n_actions,
              (SELECT count(*)::int FROM public.proposal_cosponsors WHERE proposal_id = p.id) AS n_cos,
              x.metadata AS m
         FROM public.proposals p JOIN public.bill_details bd ON bd.proposal_id = p.id
         JOIN public.external_source_refs x ON x.id = $2
        WHERE p.id = $1`, [bad.id, bad.refId])).rows[0];
    assert.equal(left.sp, null, "no sponsor");
    assert.equal(left.title, "HR 2", "no title fill");
    assert.equal(left.introduced_at, null);
    assert.equal(left.n_actions, 0, "no action row");
    assert.equal(left.n_cos, 0, "no cosponsor row");
    assert.deepEqual(left.m, {}, "no stamp");
    const ok = (await c.query(`SELECT count(*)::int AS n FROM public.proposal_actions WHERE proposal_id = $1`, [good.id])).rows[0];
    assert.equal(ok.n, 59);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: a held session stops the loop before the next measure", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1] = await threeOfficials(c);
    const officials = [{ id: o1, source_ids: { congress_gov: hr1.detail.bill!.sponsors![0]!.bioguideId! } }];
    const first = await seed(c, "999-HR-3", { title: null, billNumber: "HR 3", introduced: null, lastAction: "2025-07-02" });
    const second = await seed(c, "999-HR-4", { title: null, billNumber: "HR 4", introduced: null, lastAction: "2025-07-01" });
    let reads = 0;
    const calls: string[] = [];
    const s = await runBillDetails({
      client: c, get: stubGet(calls), apply: true, only: "all", limit: null, maxMinutes: null,
      isHeld: async () => ({ held: ++reads > 1, reason: "cc-327 test hold" }),
      tx: SAVEPOINT_TX, keys: [first.key, second.key], officials, log: () => undefined,
    });
    assert.equal(s.stop, "held");
    assert.equal(s.stop_detail, "prod session held: cc-327 test hold");
    assert.equal(s.measures_stamped, 1);
    assert.equal(s.remaining, 1);
    assert.ok(calls.every((p) => !p.startsWith("bill/999/hr/4")), "the held measure was not even fetched");
    const stamps = (await c.query(
      `SELECT external_id, (metadata -> 'detail' ->> 'fetched_at') IS NOT NULL AS stamped
         FROM public.external_source_refs WHERE id = ANY ($1::uuid[]) ORDER BY external_id`,
      [[first.refId, second.refId]])).rows;
    assert.deepEqual(stamps, [{ external_id: "999-HR-3", stamped: true }, { external_id: "999-HR-4", stamped: false }]);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: the first-vote statement plans off votes_voted_at (FIX-1459)", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    // the measure with the most stored rolls: the walk's worst case, and the fence's
    const pid: string = (await c.query(
      `SELECT bill_proposal_id AS pid FROM public.votes GROUP BY 1 ORDER BY count(DISTINCT roll_call_id) DESC, 1 LIMIT 1`,
    )).rows[0].pid;
    const plan = (await c.query(`EXPLAIN ${FIRST_VOTE_SQL}`.replace("$1", `'${pid}'::uuid`))).rows
      .map((r: Record<string, string>) => r["QUERY PLAN"]).join("\n");
    assert.doesNotMatch(plan, /votes_voted_at/, plan);
    assert.match(plan, /votes_bill/, plan);
  } finally {
    await c.end();
  }
});

test("clone: the placeholder outcomes come out the same dry and applied, from a stored roll", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1] = await threeOfficials(c);
    const officials = [{ id: o1, source_ids: { congress_gov: hr1.detail.bill!.sponsors![0]!.bioguideId! } }];
    // HR 1's source date is 2025-05-20. HR 7's stored date is its first roll's (a placeholder);
    // HR 8's stored date is not, and HR 9 has a real title, so its first roll is never read.
    const ph = await seed(c, "999-HR-7", { title: null, billNumber: "HR 7", introduced: "2026-01-15", lastAction: "2026-01-20" });
    const kept = await seed(c, "999-HR-8", { title: null, billNumber: "HR 8", introduced: "2026-01-10", lastAction: "2026-01-19" });
    const real = await seed(c, "999-HR-9", { title: "A stored title", billNumber: "HR 9", introduced: "2026-01-15", lastAction: "2026-01-18" });
    for (const [i, s] of [ph, kept, real].entries()) {
      await c.query(
        `INSERT INTO public.votes (bill_proposal_id, official_id, vote, voted_at, roll_call_id, chamber)
         VALUES ($1, $2, 'yes', '2026-01-15 15:00:00+00', $3, 'House'),
                ($1, $2, 'no',  '2026-02-03 15:00:00+00', $4, 'House')`,
        [s.id, o1, `999-cc329-${i}-a`, `999-cc329-${i}-b`],
      );
    }
    const run = (apply: boolean): Promise<RunSummary> => runBillDetails({
      client: c, get: stubGet([]), apply, only: "all", limit: null, maxMinutes: null,
      isHeld: notHeld, tx: SAVEPOINT_TX, keys: [ph.key, kept.key, real.key], officials, log: () => undefined,
    });

    const dry = await run(false);
    const applied = await run(true);
    for (const s of [dry, applied]) {
      assert.equal(s.measures_stamped, 3);
      assert.equal(s.introduced_replaced_placeholder, 1);
      assert.equal(s.introduced_kept_differs, 2);
    }
    const rows = (await c.query(
      `SELECT bd.bill_number, p.introduced_at::text AS intro, x.metadata -> 'detail' ->> 'introduced_outcome' AS outcome
         FROM public.proposals p JOIN public.bill_details bd ON bd.proposal_id = p.id
         JOIN public.external_source_refs x ON x.entity_id = p.id AND x.source = 'congress_gov'
        WHERE p.id = ANY ($1::uuid[]) ORDER BY bd.bill_number`, [[ph.id, kept.id, real.id]])).rows;
    assert.deepEqual(rows, [
      { bill_number: "HR 7", intro: "2025-05-20", outcome: "replaced_placeholder" },
      { bill_number: "HR 8", intro: "2026-01-10", outcome: "kept_differs" },
      { bill_number: "HR 9", intro: "2026-01-15", outcome: "kept_differs" },
    ]);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

// ---------------------------------------------------------------------------
// Re-read on resolution (cc-352 B1–B7) — clone
// ---------------------------------------------------------------------------

async function nOfficials(c: Client, n: number): Promise<string[]> {
  const rows = (await c.query<{ id: string }>(`SELECT id FROM public.officials ORDER BY id LIMIT $1`, [n])).rows;
  assert.equal(rows.length, n, "the clone carries officials");
  return rows.map((r) => r.id);
}

async function stamp(c: Client, refId: string, detail: Record<string, unknown>): Promise<void> {
  await c.query(`UPDATE public.external_source_refs SET metadata = jsonb_build_object('detail', $2::jsonb) WHERE id = $1`, [refId, JSON.stringify(detail)]);
}

async function addVote(c: Client, proposalId: string, officialId: string, roll: string): Promise<void> {
  await c.query(
    `INSERT INTO public.votes (bill_proposal_id, official_id, vote, voted_at, roll_call_id, chamber)
     VALUES ($1, $2, 'yes', '2026-01-15 15:00:00+00', $3, 'House')`,
    [proposalId, officialId, roll],
  );
}

const hoursFrom = (base: Date, h: number) => new Date(base.getTime() + h * 3_600_000);

test("clone: the three classes and their order under all, voted and rereads; the SQL and the resolver agree on the fixture", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1, o2, o3, o4] = await nOfficials(c, 4);
    const now = new Date();
    const old = hoursFrom(now, -48).toISOString();
    const officials = [
      { id: o1, source_ids: { congress_gov: "C900001" } },            // resolves
      { id: o2, source_ids: { congress_gov: "S900001" } },            // resolves
      { id: o3, source_ids: { congress_gov: "M900001" } },            // on two rows: never a reason
      { id: o4, source_ids: { congress_gov: "M900001" } },
    ];
    const resolve = buildBioguideResolver(officials);
    const m = async (key: string, voted: boolean, detail: Record<string, unknown> | null) => {
      const s = await seed(c, key, { title: null, billNumber: key, introduced: null, lastAction: "2025-01-01" });
      if (voted) await addVote(c, s.id, o1, `999-cc352-${key}`);
      if (detail) await stamp(c, s.refId, detail);
      return s;
    };
    const unres = (...b: string[]) => b.map((x) => ({ bioguide: x, name: null, why: "none" }));
    const base = { fetched_at: old, sponsor: { bioguide: "S900009" }, sponsor_outcome: "set", cosponsors_unresolved: [] };
    const seeded = [
      await m("999-HR-11", true, null),                                                             // unstamped, voted
      await m("999-HR-12", false, null),                                                            // unstamped, unvoted
      await m("999-HR-13", true, { ...base, cosponsors_unresolved: unres("Z900009", "C900001") }),  // re-read: cosponsor, voted
      await m("999-S-14", false, { ...base, sponsor: { bioguide: "S900001" }, sponsor_outcome: "unresolved_none" }), // re-read: sponsor
      await m("999-HR-19", false, { ...base, sponsor: { bioguide: "S900001" }, sponsor_outcome: "unresolved_many" }), // re-read: sponsor
      await m("999-HR-15", true, { ...base, cosponsors_unresolved: unres("Z900009") }),             // no row: not
      await m("999-HR-16", false, { fetched_at: old, http_status: 404, not_found: true, cosponsors_unresolved: unres("C900001") }), // B6: not
      await m("999-HR-17", false, { ...base, fetched_at: hoursFrom(now, -2).toISOString(), cosponsors_unresolved: unres("C900001") }), // B5: not
      await m("999-HR-18", false, { ...base, cosponsors_unresolved: unres("M900001") }),            // two rows: not
      await m("999-HR-20", false, { ...base, cosponsors_unresolved: { bioguide: "C900001" } }),     // malformed: not
    ];
    const keys = seeded.map((s) => s.key);
    const order = async (only: "all" | "voted" | "rereads") =>
      (await selectTargets(c, only, resolve, { keys, now })).map((x) => `${x.external_id}${x.reread ? `:${x.reread.join("+")}` : ""}`);

    assert.deepEqual(await order("all"), ["999-HR-11", "999-HR-13:cosponsor", "999-HR-19:sponsor", "999-S-14:sponsor", "999-HR-12"]);
    assert.deepEqual(await order("voted"), ["999-HR-11", "999-HR-13:cosponsor"]);
    assert.deepEqual(await order("rereads"), ["999-HR-13:cosponsor", "999-HR-19:sponsor", "999-S-14:sponsor"]);
    const sel = await selectTargets(c, "rereads", resolve, { keys, now });
    assert.ok(sel.every((x) => x.stamped_at === old), "B3: each re-read carries the fetched_at it was selected on");

    // B1's pin: the SQL narrowing plus the resolver select exactly what the rule selects over every stamped ref.
    const raw = (await c.query<{ external_id: string; d: unknown }>(
      `SELECT external_id, metadata -> 'detail' AS d FROM public.external_source_refs
        WHERE source = 'congress_gov' AND entity_type = 'proposal' AND external_id = ANY ($1::text[])
          AND (metadata -> 'detail' ->> 'fetched_at') IS NOT NULL`, [keys])).rows;
    assert.equal(raw.length, 8);
    const byRule = raw.filter((r) => rereadWhy(readStamp(r.d), resolve, now)).map((r) => r.external_id).sort();
    assert.deepEqual(sel.map((x) => x.external_id).sort(), byRule);
    // …and the SQL alone drops none of them (it is a narrowing, never the rule).
    const cand = (await c.query<{ external_id: string }>(REREAD_CANDIDATES_SQL, [["HR", "S"], keys])).rows.map((r) => r.external_id);
    assert.ok(byRule.every((k) => cand.includes(k)));
    assert.ok(!cand.includes("999-HR-16"), "B6 in the SQL too");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: a stamped measure is read again when its member resolves, twice; the stamp keeps its first; it cannot loop", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1, o2, o3, o4, o5, o6] = await nOfficials(c, 6);
    const items = sj18.cosponsors.cosponsors ?? [];
    const bio = (i: number) => items[i]!.bioguideId!;
    const sjSponsor = sj18.detail.bill!.sponsors![0]!.bioguideId!;
    const hrSponsor = hr1.detail.bill!.sponsors![0]!.bioguideId!;
    const base = [{ id: o1, source_ids: { congress_gov: sjSponsor } }, { id: o2, source_ids: { congress_gov: bio(0) } }];
    const more1 = [...base, { id: o3, source_ids: { congress_gov: bio(1) } }, { id: o4, source_ids: { congress_gov: hrSponsor } }];
    const a = await seed(c, "999-SJRES-18", { title: "A stored title", billNumber: "SJRES 18", introduced: "2025-02-13", lastAction: "2025-05-09" });
    const h = await seed(c, "999-HR-1", { title: null, billNumber: "HR 1", introduced: null, lastAction: "2025-07-04" });
    const calls: string[] = [];
    const t0 = new Date();
    const run = (officials: Array<{ id: string; source_ids: Record<string, string> }>, at: Date, only: "all" | "voted" | "rereads" = "all"): Promise<RunSummary> =>
      runBillDetails({
        client: c, get: stubGet(calls), apply: true, only, limit: null, maxMinutes: null, isHeld: notHeld,
        tx: SAVEPOINT_TX, keys: [a.key, h.key], officials, now: () => at, log: () => undefined,
      });
    const detail = async (s: Seeded) => (await c.query(`SELECT metadata -> 'detail' AS d FROM public.external_source_refs WHERE id = $1`, [s.refId])).rows[0].d;
    const cosRows = async (s: Seeded) => (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.proposal_cosponsors WHERE proposal_id = $1`, [s.id])).rows[0]!.n;
    const sponsorOf = async (s: Seeded) => (await c.query(`SELECT primary_sponsor_id AS sp FROM public.bill_details WHERE proposal_id = $1`, [s.id])).rows[0].sp;

    // 1. First reads: SJRES 18 resolves one cosponsor; HR 1's sponsor has no row.
    const s1 = await run(base, t0);
    assert.deepEqual([s1.selected, s1.measures_stamped, s1.rereads_selected], [2, 2, 0]);
    const a1 = await detail(a);
    const h1 = await detail(h);
    assert.equal(await cosRows(a), 1);
    assert.ok(a1.cosponsors_unresolved.some((u: { bioguide: string }) => u.bioguide === bio(1)));
    assert.equal(h1.sponsor_outcome, "unresolved_none");
    assert.equal(h1.title_outcome, "filled");
    assert.equal(await sponsorOf(h), null);

    // 2. Within 24 h of the stamps, members that now resolve are not a reason yet (B5).
    const before = calls.length;
    const s2 = await run(more1, hoursFrom(t0, 23));
    assert.deepEqual([s2.selected, s2.rereads_selected, calls.length - before], [0, 0, 0]);

    // 3. 25 h on: both are read again, SJRES 18 for a cosponsor, HR 1 for its sponsor.
    const s3 = await run(more1, hoursFrom(t0, 25));
    assert.deepEqual(
      [s3.selected, s3.remaining, s3.measures_stamped, s3.rereads_selected, s3.rereads_done, s3.rereads_remaining, s3.rereads_cosponsors_inserted, s3.rereads_sponsors_set, s3.measures_failed],
      [0, 0, 0, 2, 2, 0, 1, 1, 0],
      "B7: the re-reads are counted apart; selected and remaining are the unstamped measures'",
    );
    assert.equal(s3.next_due_at, null);
    const a3 = await detail(a);
    const h3 = await detail(h);
    assert.equal(await cosRows(a), 2);
    assert.ok(await cosRows(a) <= a3.cosponsor_count, "never more rows than the source counts");
    assert.equal(await sponsorOf(h), o4, "the sponsor goes into the NULL column");
    assert.deepEqual([a3.rereads, a3.reread_why, a3.first_fetched_at, a3.title_outcome], [1, ["cosponsor"], a1.fetched_at, "kept_differs"]);
    assert.ok(a3.fetched_at > a1.fetched_at);
    assert.deepEqual([h3.rereads, h3.reread_why, h3.first_fetched_at, h3.sponsor_outcome, h3.title_outcome, h3.introduced_outcome],
      [1, ["sponsor"], h1.fetched_at, "set", "filled", h1.introduced_outcome], "B4: the outcomes are the first stamp's");
    assert.equal(a3.cosponsors_unresolved.length, a1.cosponsors_unresolved.length - 1);

    // 4. 50 h on: SJRES 18's remaining members still have no row, or several — not selected (B5).
    const several = [...more1, { id: o5, source_ids: { congress_gov: bio(2) } }, { id: o6, source_ids: { congress_gov: bio(2) } }];
    const s4 = await run(several, hoursFrom(t0, 50), "rereads");
    assert.deepEqual([s4.rereads_selected, s4.rereads_done], [0, 0]);
    assert.equal(s4.next_due_at, null, "an --only rereads run never rests the row");

    // 5. 50 h on, one more member has one row: read again a second time; first_fetched_at survives.
    const s5 = await run([...more1, { id: o5, source_ids: { congress_gov: bio(2) } }], hoursFrom(t0, 50), "rereads");
    assert.deepEqual([s5.rereads_selected, s5.rereads_done, s5.rereads_cosponsors_inserted], [1, 1, 1]);
    const a5 = await detail(a);
    assert.deepEqual([a5.rereads, a5.first_fetched_at, a5.title_outcome, a5.introduced_outcome], [2, a1.fetched_at, a1.title_outcome, a1.introduced_outcome]);
    assert.equal(await cosRows(a), 3);

    // 6. An hour after that re-read (its fetched_at is the real clock's), another member gets one row:
    //    not selected within 24 h, whatever its stamp says (B5). A day later it is.
    const withBio3 = [...more1, { id: o5, source_ids: { congress_gov: bio(2) } }, { id: o6, source_ids: { congress_gov: bio(3) } }];
    const reread = new Date(a5.fetched_at);
    const s6 = await run(withBio3, hoursFrom(reread, 1), "rereads");
    assert.equal(s6.rereads_selected, 0, "a measure re-read under 24 h ago is not selected, whatever its stamp says");
    const s7 = await run(withBio3, hoursFrom(reread, 24), "rereads");
    assert.deepEqual([s7.rereads_selected, s7.rereads_done], [1, 1]);
    assert.equal((await detail(a)).rereads, 3);
    assert.ok(await cosRows(a) <= (await detail(a)).cosponsor_count);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: B3 — a stamp that moved between selection and the lock is skipped and nothing is written", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [o1, o2, o3] = await nOfficials(c, 3);
    const items = sj18.cosponsors.cosponsors ?? [];
    const sjSponsor = sj18.detail.bill!.sponsors![0]!.bioguideId!;
    const base = [{ id: o1, source_ids: { congress_gov: sjSponsor } }, { id: o2, source_ids: { congress_gov: items[0]!.bioguideId! } }];
    const a = await seed(c, "999-SJRES-18", { title: "A stored title", billNumber: "SJRES 18", introduced: "2025-02-13", lastAction: "2025-05-09" });
    const t0 = new Date();
    const opts = { client: c, apply: true, only: "all" as const, limit: null, maxMinutes: null, isHeld: notHeld, tx: SAVEPOINT_TX, keys: [a.key], log: () => undefined };
    await runBillDetails({ ...opts, get: stubGet([]), officials: base, now: () => t0 });
    const moved = "2099-01-01T00:00:00.000Z";
    const inner = stubGet([]);
    // Another writer stamps the measure while this run is fetching it.
    const racing: CongressGet = async <T>(path: string): Promise<T> => {
      if (path === "bill/999/sjres/18") {
        await c.query(`UPDATE public.external_source_refs SET metadata = jsonb_set(metadata, '{detail,fetched_at}', to_jsonb($2::text)) WHERE id = $1`, [a.refId, moved]);
      }
      return inner<T>(path);
    };
    const s = await runBillDetails({
      ...opts, get: racing, officials: [...base, { id: o3, source_ids: { congress_gov: items[1]!.bioguideId! } }], now: () => hoursFrom(t0, 25),
    });
    assert.deepEqual([s.rereads_selected, s.rereads_done, s.measures_failed], [1, 0, 0]);
    const d = (await c.query(`SELECT metadata -> 'detail' AS d FROM public.external_source_refs WHERE id = $1`, [a.refId])).rows[0].d;
    assert.equal(d.fetched_at, moved);
    assert.equal(d.rereads, undefined, "no re-read stamp");
    const n = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.proposal_cosponsors WHERE proposal_id = $1`, [a.id])).rows[0]!.n;
    assert.equal(n, 1, "no cosponsor row added");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
