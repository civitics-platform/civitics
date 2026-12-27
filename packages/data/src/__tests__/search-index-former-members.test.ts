/**
 * FIX-1478 (cc-347) — a former member of Congress stays in search.
 *
 * 20261201001000 changed rebuild_entity_search_index's officials block: it keeps
 * a row when `o.is_active OR o.source_ids ? 'congress_gov'` (still behind
 * FIX-939's merge-stub exclusion), and a row that is not active gets status
 * 'former', secondary_label 'Former <role>', chamber NULL (the chamber facet
 * counts stay the sitting bodies') and activity_at NULL (the landing's RECENTLY
 * ACTIVE strip ranks by it; a flipped former member would top it). Every other
 * column is the old body's.
 *
 * Text (always): the file's body against the revert file's old body, line by
 * line — only those lines differ.
 * Clone: the live body is the newest file's (this is its pin since
 * work-mem-allowances' M1 check carved it out), with SECURITY DEFINER and its
 * search_path. Since cc-391 that file was FIX-1488's
 * 20261210002000_fix1488_2_person_search_rows.sql (7fde9dce… → 57b6eef5…), whose
 * body is 20261201001000's plus lines that run only under its switch
 * (search-index-person-rows.test.ts pins that line by line). Since cc-400 it is
 * FIX-1496's 20261212001000_fix1496_search_index_state_from_jurisdiction.sql
 * (57b6eef5… → fd45f82f…): file 2's body with the state rule in its two
 * officials statements (fix1496-search-index-state.test.ts pins that). Since cc-504 it is
 * FIX-1558's 20261227001000_fix1558_search_level_dc_and_territories.sql
 * (fd45f82f… → 534ce69e…): FIX-1496's body with one line more in each level CASE
 * (fix1558-search-level.test.ts pins that). When the clone's
 * index was rebuilt on either body (any 'former' row), every former row reads
 * as above and belongs to an inactive bioguide official that is not a merge
 * stub.
 * FIX-1519 (cc-445): a row is judged only against an official not written since the index stamped it
 * (officials.updated_at <= refreshed_at; officials_updated_at sets it on every UPDATE). A later write is
 * one the index has not re-read yet, not a wrong row: the rows left out are counted and printed, not asserted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { body, read } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261201001000_fix1478_search_index_keeps_former_members.sql");
const REVERT = path.join(REPO, "scripts", "fix1478-revert-search-index-former-members.sql");
const SIG = "CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index(";
const LOCAL_DSN = cloneDsn();
/**
 * The live body's home and md5: FIX-1558's file (cc-504). FIX-1496's was
 * fd45f82f… (cc-400); FIX-1488's file 2's 57b6eef5… (cc-391);
 * 20261201001000's 7fde9dce….
 */
const LIVE = path.join(REPO, "supabase", "migrations", "20261227001000_fix1558_search_level_dc_and_territories.sql");
const LIVE_MD5 = "534ce69ec76ad79c98c9523f0a9807a1";

/** FIX-1519 (cc-445 H1): the official was not written since the index row was stamped. */
const JUDGED = "o.updated_at <= e.refreshed_at";
/** The last count's rows: an active index row on an official that is not active. */
const ACTIVE_ON_INACTIVE = `FROM public.entity_search_index e JOIN public.officials o ON o.id = e.entity_id
        WHERE e.kind = 'official' AND e.status = 'active' AND NOT o.is_active AND e.also_records IS NULL`;
const BAD_COUNT = `SELECT count(*) FILTER (WHERE ${JUDGED}) AS bad, count(*) FILTER (WHERE NOT (${JUDGED})) AS left_out
         ${ACTIVE_ON_INACTIVE}`;
/** cc-445 H2 only: the last count as it read before FIX-1519, with no updated_at rule. */
const OLD_BAD_COUNT = `SELECT count(*) AS n FROM public.entity_search_index e JOIN public.officials o ON o.id = e.entity_id
        WHERE e.kind = 'official' AND e.status = 'active' AND NOT o.is_active AND e.also_records IS NULL`;

async function badCount(c: Client): Promise<{ bad: number; leftOut: number }> {
  const r = (await c.query<{ bad: string; left_out: string }>(BAD_COUNT)).rows[0]!;
  return { bad: Number(r.bad), leftOut: Number(r.left_out) };
}

/** Lines of `b` not in `a` and of `a` not in `b`, as multisets. */
function lineDiff(a: string, b: string): { removed: string[]; added: string[] } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const ca = count(a), cb = count(b);
  const removed: string[] = [], added: string[] = [];
  for (const [l, n] of ca) for (let i = 0; i < n - (cb.get(l) ?? 0); i++) removed.push(l);
  for (const [l, n] of cb) for (let i = 0; i < n - (ca.get(l) ?? 0); i++) added.push(l);
  return { removed, added };
}

test("the file's body is the old one plus Q4's lines only", () => {
  const { removed, added } = lineDiff(body(read(REVERT), SIG), body(read(MIGRATION), SIG));
  assert.deepEqual(removed, [
    "    'official', o.id, o.full_name, o.role_title, o.photo_url,",
    "    CASE WHEN o.role_title = 'Senator' THEN 'senate'",
    "    'active',",
    "    o.updated_at,",
    "  WHERE o.is_active",
  ]);
  assert.deepEqual(added.filter((l) => !l.trimStart().startsWith("--")), [
    "    'official', o.id, o.full_name,",
    "    CASE WHEN o.is_active THEN o.role_title ELSE 'Former ' || o.role_title END,",
    "    o.photo_url,",
    "    CASE WHEN NOT o.is_active THEN NULL",
    "         WHEN o.role_title = 'Senator' THEN 'senate'",
    "    CASE WHEN o.is_active THEN 'active' ELSE 'former' END,",
    "    CASE WHEN o.is_active THEN o.updated_at ELSE NULL END,",
    "  WHERE (o.is_active OR o.source_ids ? 'congress_gov')",
  ]);
});

test("the file restates SECURITY DEFINER and the search_path; the merge-stub exclusion stands", () => {
  const src = read(MIGRATION);
  const i = src.indexOf(SIG);
  const head = src.slice(i, src.indexOf("AS $function$", i));
  assert.match(head, /SECURITY DEFINER/);
  assert.match(head, /SET search_path TO 'public', 'extensions'/);
  assert.match(body(src, SIG), /AND NOT \(o\.source_ids \?\| ARRAY\[\n\s+'merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into'\]\);/);
});

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    t.skip("local Docker DB unreachable");
    return null;
  }
}

test("clone: the live body is the newest file's (FIX-1558's), SECURITY DEFINER, search_path only", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const r = (await c.query<{ s: string; cfg: string[] | null; sec: boolean; m: string }>(
      `SELECT prosrc AS s, proconfig AS cfg, prosecdef AS sec, md5(prosrc) AS m
         FROM pg_proc WHERE oid = 'public.rebuild_entity_search_index()'::regprocedure`)).rows[0]!;
    assert.equal(r.m, LIVE_MD5);
    assert.equal(r.s.replace(/\r\n/g, "\n"), body(read(LIVE), SIG));
    assert.equal(r.sec, true);
    assert.deepEqual(r.cfg, ["search_path=public, extensions"]);
  } finally {
    await c.end();
  }
});

/**
 * cc-400 (Q6): with FIX-1488's switch on, a person with more than one record
 * is one index row under its page row's id, with also_records set, and its
 * label, status and chamber are its HEADER record's (G8), which need not be the
 * page row (Vance: page row his ended Senate record, header the vice
 * presidency, status active). Those rows are read against person_search_rows();
 * every other row keeps the per-official asserts. Passes with the switch on
 * and off (off, no row carries also_records).
 */
test("clone: every former row is an inactive bioguide official, labelled Former, no chamber, no activity_at; a person's row reads its header record", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const rows = (await c.query<{
      id: string; label: string | null; chamber: string | null; activity: string | null;
      role: string | null; active: boolean | null; bioguide: boolean | null; stub: boolean | null;
      judged: boolean;
    }>(
      `SELECT e.entity_id::text AS id, e.secondary_label AS label, e.chamber, e.activity_at::text AS activity,
              o.role_title AS role, o.is_active AS active, o.source_ids ? 'congress_gov' AS bioguide,
              o.source_ids ?| ARRAY['merged_fec_candidate_id','merged_fec_candidate_ids','merged_into'] AS stub,
              (${JUDGED}) IS TRUE AS judged
         FROM public.entity_search_index e LEFT JOIN public.officials o ON o.id = e.entity_id
        WHERE e.kind = 'official' AND e.status = 'former' AND e.also_records IS NULL`)).rows;
    // The persons half keeps no updated_at rule (cc-445 Phase 0.4): person_search_rows() reads every linked
    // record, people.primary_official_id and official_person_links, so a header record or a link written
    // since the stamp moves its answer with no write to the page record, and a deleted link leaves no time.
    const persons = (await c.query<{
      id: string; status: string | null; label: string | null; chamber: string | null;
      ps_status: string | null; ps_label: string | null; ps_former: boolean | null;
    }>(
      `SELECT e.entity_id::text AS id, e.status, e.secondary_label AS label, e.chamber,
              ps.status AS ps_status, ps.secondary_label AS ps_label, ps.former AS ps_former
         FROM public.entity_search_index e
         LEFT JOIN public.person_search_rows() ps ON ps.page_official_id = e.entity_id
        WHERE e.kind = 'official' AND e.also_records IS NOT NULL`)).rows;
    if (rows.length === 0 && !persons.some((p) => p.status === "former")) {
      t.skip("the clone's index has not been rebuilt since 20261201001000");
      return;
    }
    const judged = rows.filter((r) => r.judged);
    t.diagnostic(`former rows: ${judged.length} judged, ${rows.length - judged.length} left out (official written since the index's stamp, or gone)`);
    for (const r of judged) {
      assert.equal(r.active, false, `${r.id} is active`);
      assert.equal(r.bioguide, true, `${r.id} carries no bioguide`);
      assert.equal(r.stub, false, `${r.id} is a merge stub`);
      assert.equal(r.label, `Former ${r.role}`, `${r.id} label`);
      assert.equal(r.chamber, null, `${r.id} chamber`);
      assert.equal(r.activity, null, `${r.id} activity_at`);
    }
    for (const p of persons) {
      assert.notEqual(p.ps_status, null, `${p.id}: a person's row with no person_search_rows() row`);
      assert.equal(p.status, p.ps_status, `${p.id} status`);
      assert.equal(p.label, p.ps_label, `${p.id} label`);
      if (p.ps_former) assert.equal(p.chamber, null, `${p.id} chamber`);
    }
    const { bad, leftOut } = await badCount(c);
    t.diagnostic(`active rows on an inactive official: ${bad} judged, ${leftOut} left out (official written since the index's stamp)`);
    assert.equal(bad, 0, "an inactive official reads active");
  } finally {
    await c.end();
  }
});

/**
 * cc-445 H2: the rule fixes the class, not the one row. One indexed, active official not written
 * since the stamp is set inactive inside a rolled-back transaction (officials_updated_at stamps it
 * now()): the old count reads one more, the judged count the same, and the row is counted as left out.
 */
test("clone: an official set inactive after the index's stamp moves the old count by one and the judged count by none", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const pick = (await c.query<{ id: string }>(
      `SELECT e.entity_id::text AS id FROM public.entity_search_index e JOIN public.officials o ON o.id = e.entity_id
        WHERE e.kind = 'official' AND e.status = 'active' AND o.is_active AND e.also_records IS NULL AND ${JUDGED}
        ORDER BY e.entity_id LIMIT 1`)).rows[0];
    if (!pick) {
      t.skip("the clone's index holds no active official row whose official is unwritten since the stamp");
      return;
    }
    const old0 = Number((await c.query<{ n: string }>(OLD_BAD_COUNT)).rows[0]!.n);
    const new0 = await badCount(c);
    const set = await c.query(`UPDATE public.officials SET is_active = false WHERE id = $1 AND is_active`, [pick.id]);
    assert.equal(set.rowCount, 1);
    const old1 = Number((await c.query<{ n: string }>(OLD_BAD_COUNT)).rows[0]!.n);
    const new1 = await badCount(c);
    assert.equal(old1, old0 + 1, "the old count reads the deactivation as a wrong row");
    assert.equal(new1.bad, new0.bad, "the judged count does not move");
    assert.equal(new1.leftOut, new0.leftOut + 1, "the row is counted as left out");
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});
