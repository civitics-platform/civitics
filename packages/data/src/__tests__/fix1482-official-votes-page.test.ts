/**
 * FIX-1482 — public.official_votes_page: one official's whole voting record, a
 * bounded page at a time. cc-355 Item 1,
 * `20261203000000_fix1482_official_votes_page.sql`.
 *
 * Runs via:  tsx --test src/__tests__/fix1482-official-votes-page.test.ts
 *
 * Text anchors (no DB, run in CI):
 *   - the header is get_official_page's (STABLE, invoker, search_path only);
 *   - the order is recent_votes' plus the id; the bound is LIMIT 500 and the
 *     run condition hits_before < 50; the only OFFSET is the hydration's fence;
 *   - the md5 is the pin the guard, the read-back and the revert carry; EXECUTE
 *     to anon and authenticated, PUBLIC revoked; in the anon allow-list; nothing
 *     else written; the revert is the DROP;
 *   - the migration sorts after cc-354's and no later file redefines it.
 * Clone tests (CIVITICS_CLONE_TESTS=1):
 *   - the live body is this file's; anon and authenticated can call it, PUBLIC
 *     cannot;
 *   - the first 100 rows equal get_official_page's recent_votes, row for row;
 *   - walking the cursor returns every vote once, in order, across a day of 40+
 *     rolls; the count equals vote_count;
 *   - each filter alone and two together return exactly the rows a plain
 *     reading of the decision selects, in order, with no call examining more
 *     than 500 (or 50 unfiltered); the Congress range agrees with vote_rolls;
 *   - span for a two-chamber official and for one with no votes;
 *   - a bad argument is an empty answer or a clear error.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client, type QueryResult } from "pg";
import { body, header, read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const FILE_NAME = "20261203000000_fix1482_official_votes_page.sql";
const FILE = () => read(path.join(MIGRATIONS, FILE_NAME));
const FIX1449 = () =>
  read(path.join(MIGRATIONS, "20261126001000_fix1449_official_page_votes_say_what_they_count.sql"));
const REVERT = () => read(path.join(ROOT, "scripts", "fix1482-revert-official-votes-page.sql"));
const ALLOW = () =>
  JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "pipelines", "integrity-audit", "checks", "rpc-grant-allowlist.json"), "utf8"),
  ) as { anon_public: string[] };

const SIG_OPEN = "CREATE OR REPLACE FUNCTION public.official_votes_page(";
const REGPROC = "public.official_votes_page(uuid, text, integer, text, text, text, boolean)";

/** md5(prosrc) of the body this file installs: what the push's read-back prints. */
const PIN = "995eede9d2ffacf9bb04f95f4d60cc94";

const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

/** The header lines after the parameter list: where a SET clause would sit. */
const tail = (h: string) => h.slice(h.indexOf("RETURNS"));

// ---------------------------------------------------------------------------
// Text — no database.
// ---------------------------------------------------------------------------

test("V1: the header is get_official_page's — STABLE, invoker, search_path only, no other SET", () => {
  const h = header(FILE(), SIG_OPEN);
  assert.equal(tail(h), "RETURNS jsonb\nLANGUAGE sql\nSTABLE\nSECURITY INVOKER\nSET search_path = public, extensions\n");
  assert.equal(tail(h), tail(header(FIX1449(), "CREATE OR REPLACE FUNCTION public.get_official_page(p_id uuid)")));
  assert.match(
    h,
    /\(\n {2}p_official_id uuid,\n {2}p_after text DEFAULT NULL,\n {2}p_congress integer DEFAULT NULL,\n {2}p_cast text DEFAULT NULL,\n {2}p_kind text DEFAULT NULL,\n {2}p_chamber text DEFAULT NULL,\n {2}p_span boolean DEFAULT false\n\)/,
  );
});

test("V2/V4: recent_votes' order plus the id, LIMIT 500, the run condition at 50, no paging OFFSET", () => {
  const b = stripComments(body(FILE(), SIG_OPEN));
  assert.match(
    b,
    /ORDER BY v\.voted_at DESC NULLS LAST,\s+coalesce\(substring\(v\.roll_call_id FROM '\(\[0-9\]\+\)\$'\)::numeric, -1\) DESC,\s+v\.id DESC\s+LIMIT 500\n/,
  );
  assert.match(b, /WINDOW w AS \(ORDER BY s\.voted_at DESC NULLS LAST, s\.roll_no DESC, s\.id DESC\s+ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING\)/);
  assert.match(b, /WHERE z\.hits_before < 50\n/);
  assert.deepEqual([...b.matchAll(/\bOFFSET\b[^\n]*/g)].map((m) => m[0]), ["OFFSET 0"], "only the hydration's fence");
  assert.doesNotMatch(b, /\bLIMIT \$|\bLIMIT p_|LIMIT CASE/, "no caller-chosen bound");
  // The cursor's three parts, in the order the key compares them.
  assert.ok(b.includes("|| '_' || l.roll_no::text || '_' || l.id::text"));
  assert.ok(b.includes("split_part(p_after, '_', 1)::timestamptz, split_part(p_after, '_', 2)::numeric, split_part(p_after, '_', 3)::uuid"));
  // Hydration as recent_votes': one LATERAL per row, fenced by OFFSET 0.
  assert.match(b, /WHERE p\.id = w\.bill_proposal_id\s+OFFSET 0\s+\) pj ON true\s+WHERE w\.hit/);
});

test("V3: the four filters as decided", () => {
  const b = stripComments(body(FILE(), SIG_OPEN));
  assert.ok(b.includes("WHEN 'yea' THEN ARRAY['yes', 'paired_yes']"));
  assert.ok(b.includes("WHEN 'nay' THEN ARRAY['no', 'paired_no']"));
  assert.ok(b.includes("WHEN 'present' THEN ARRAY['present']"));
  assert.ok(b.includes("WHEN 'not_voting' THEN ARRAY['not_voting', 'abstain']"));
  assert.ok(b.includes("(p_kind IS NULL OR public.vote_roll_class(v.vote_question, v.roll_call_id) = p_kind)"));
  assert.ok(b.includes("(p_chamber IS NULL OR v.chamber = p_chamber)"));
  assert.ok(b.includes("v.voted_at >= coalesce(make_date(1787 + 2 * p_congress, 1, 3)::timestamp AT TIME ZONE 'UTC', '-infinity')"));
  assert.ok(b.includes("v.voted_at < coalesce(make_date(1789 + 2 * p_congress, 1, 3)::timestamp AT TIME ZONE 'UTC', 'infinity')"));
});

test("the md5 is the pin; the guard, the read-back and the revert carry it; the revert is the DROP", () => {
  const src = FILE();
  assert.equal(md5(body(src, SIG_OPEN)), PIN);
  assert.equal(src.split(PIN).length - 1, 3, "guard (twice) + read-back (once)");
  const rev = REVERT();
  assert.equal(rev.split(PIN).length - 1, 3, "header + guard (twice)");
  const revSql = stripComments(rev);
  assert.deepEqual([...revSql.matchAll(/\bDROP\b[^\n]*/g)].map((m) => m[0]), [`DROP FUNCTION IF EXISTS ${REGPROC};`]);
  assert.doesNotMatch(revSql, /\b(CREATE|INSERT|UPDATE|DELETE|ALTER|TRUNCATE|GRANT|REVOKE)\b/);
});

test("grants: EXECUTE to anon and authenticated, PUBLIC revoked; in the anon allow-list; nothing else written", () => {
  const sql = stripComments(FILE());
  assert.deepEqual(
    [...sql.matchAll(/CREATE OR REPLACE (?:FUNCTION|PROCEDURE|VIEW) public\.(\w+)/g)].map((m) => m[1]),
    ["official_votes_page"],
  );
  const outside = sql
    .replace(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$function\$[\s\S]*?\$function\$;/g, "")
    .replace(/DO \$\$[\s\S]*?END \$\$;/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  assert.deepEqual(outside, [
    `REVOKE ALL ON FUNCTION ${REGPROC} FROM PUBLIC;`,
    `GRANT EXECUTE ON FUNCTION ${REGPROC} TO anon, authenticated;`,
    "NOTIFY pgrst, 'reload schema';",
  ]);
  assert.doesNotMatch(sql, /FUNCTION public\.get_official_page/, "get_official_page is not touched");
  assert.ok(ALLOW().anon_public.includes("official_votes_page"));
});

test("the migration sorts after cc-354's and no later file redefines the function", () => {
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  const i = files.indexOf(FILE_NAME);
  assert.notEqual(i, -1);
  assert.ok(FILE_NAME > "20261202001000_fix1475_people_official_person_links.sql");
  for (const f of files.slice(i + 1)) {
    assert.ok(!read(path.join(MIGRATIONS, f)).includes("FUNCTION public.official_votes_page"), f);
  }
});

// ---------------------------------------------------------------------------
// Behavioural — the clone (CIVITICS_CLONE_TESTS=1 only)
// ---------------------------------------------------------------------------

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

type Row = {
  id: string;
  vote: string;
  voted_at: string;
  roll_call_id: string;
  bill_proposal_id: string;
  vote_question: string | null;
  chamber: string;
  roll_class: string;
  proposals: { id: string } | null;
};

type Page = {
  rows: Row[];
  next: string | null;
  examined: number;
  examined_through: string | null;
  span?: { oldest: { voted_at: string; chamber: string } | null; newest: { voted_at: string; chamber: string } | null };
};

type Filters = { congress?: number; cast?: string; kind?: string; chamber?: string };

async function call(c: Client, id: string, after: string | null, f: Filters = {}, span = false): Promise<Page> {
  const { rows } = await c.query<{ p: Page }>(
    `SELECT public.official_votes_page($1, p_after => $2, p_congress => $3, p_cast => $4,
                                       p_kind => $5, p_chamber => $6, p_span => $7) AS p`,
    [id, after, f.congress ?? null, f.cast ?? null, f.kind ?? null, f.chamber ?? null, span],
  );
  return rows[0]!.p;
}

/** Walk the cursor to the end; every call's bound is checked on the way. */
async function walk(c: Client, id: string, f: Filters = {}): Promise<{ rows: Row[]; calls: number }> {
  const searching = f.cast !== undefined || f.kind !== undefined || f.chamber !== undefined;
  const out: Row[] = [];
  let after: string | null = null;
  let calls = 0;
  for (;;) {
    const p: Page = await call(c, id, after, f);
    calls++;
    assert.ok(p.rows.length <= 50, `at most 50 rows a call (${JSON.stringify(f)})`);
    assert.ok(p.examined <= (searching ? 500 : 50), `examined ${p.examined} (${JSON.stringify(f)})`);
    assert.ok(p.rows.length <= p.examined);
    if (!searching) assert.equal(p.rows.length, p.examined, "unfiltered: every examined vote is returned");
    out.push(...p.rows);
    if (p.next === null) break;
    assert.match(p.next, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z_-?\d+_[0-9a-f-]{36}$/);
    assert.ok(p.examined > 0, "a call that returns a cursor examined something");
    after = p.next;
    assert.ok(calls < 400, "the walk ends");
  }
  return { rows: out, calls };
}

type Full = { id: string; vote: string; voted_at: Date; roll_call_id: string; chamber: string; roll_class: string; congress: number | null };

/** Every vote of the official with what the decision filters on, read plainly. */
async function everything(c: Client, id: string): Promise<Full[]> {
  const { rows } = await c.query<Full>(
    `SELECT v.id::text, v.vote, v.voted_at, v.roll_call_id, v.chamber,
            public.vote_roll_class(v.vote_question, v.roll_call_id) AS roll_class,
            r.congress::int AS congress
       FROM public.votes v LEFT JOIN public.vote_rolls r USING (roll_call_id)
      WHERE v.official_id = $1`,
    [id],
  );
  return rows;
}

const rollNo = (rc: string) => {
  const m = /([0-9]+)$/.exec(rc);
  return m ? Number(m[1]) : -1;
};

/** The page's order: voted_at, then the roll number, then the id, all descending. */
const pageOrder = (a: Full, b: Full) =>
  b.voted_at.getTime() - a.voted_at.getTime() ||
  rollNo(b.roll_call_id) - rollNo(a.roll_call_id) ||
  (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** "Jan 3 of an odd year opens a Congress." */
const congressOf = (d: Date) => {
  const y = d.getUTCFullYear() - (d.getUTCMonth() === 0 && d.getUTCDate() < 3 ? 1 : 0);
  return Math.floor((y - 1789) / 2) + 1;
};

const CASTS: Record<string, string[]> = {
  yea: ["yes", "paired_yes"],
  nay: ["no", "paired_no"],
  present: ["present"],
  not_voting: ["not_voting", "abstain"],
};

const selects = (f: Filters) => (v: Full) =>
  (f.congress === undefined || congressOf(v.voted_at) === f.congress) &&
  (f.cast === undefined || CASTS[f.cast]!.includes(v.vote)) &&
  (f.kind === undefined || v.roll_class === f.kind) &&
  (f.chamber === undefined || v.chamber === f.chamber);

async function picks(c: Client): Promise<{ heaviest: string; twoChamber: string; present: string }> {
  const { rows } = await c.query<{ kind: string; id: string }>(`
    WITH per AS (
      SELECT official_id AS id, count(*) AS n, count(DISTINCT chamber) AS chambers,
             count(*) FILTER (WHERE vote = 'present') AS present
        FROM public.votes GROUP BY official_id)
    (SELECT 'heaviest' AS kind, id::text FROM per ORDER BY n DESC, id LIMIT 1)
    UNION ALL
    (SELECT 'twoChamber', id::text FROM per WHERE chambers > 1 ORDER BY n DESC, id LIMIT 1)
    UNION ALL
    (SELECT 'present', id::text FROM per ORDER BY present DESC, n DESC, id LIMIT 1)`);
  const by = Object.fromEntries(rows.map((r) => [r.kind, r.id]));
  assert.ok(by["heaviest"] && by["twoChamber"] && by["present"], JSON.stringify(rows));
  return { heaviest: by["heaviest"]!, twoChamber: by["twoChamber"]!, present: by["present"]! };
}

test("clone: the live body is this file's; STABLE, invoker; anon and authenticated EXECUTE, PUBLIC not", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { rows } = await c.query(
      `SELECT md5(prosrc) AS m, proconfig AS cfg, provolatile AS vol, prosecdef AS sec,
              has_function_privilege('anon', oid, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', oid, 'EXECUTE') AS authed,
              EXISTS (SELECT 1 FROM aclexplode(COALESCE(proacl, acldefault('f', proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
         FROM pg_proc WHERE oid = to_regprocedure($1)`,
      [REGPROC],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].m, PIN);
    assert.deepEqual(rows[0].cfg, ["search_path=public, extensions"]);
    assert.equal(rows[0].vol, "s");
    assert.equal(rows[0].sec, false);
    assert.equal(rows[0].anon, true);
    assert.equal(rows[0].authed, true);
    assert.equal(rows[0].public_exec, false);
  } finally {
    await c.end();
  }
});

test("clone: the first 100 rows are get_official_page's recent_votes, row for row", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { heaviest, twoChamber } = await picks(c);
    for (const id of [heaviest, twoChamber]) {
      const { rows }: QueryResult<{ p: { recent_votes: Row[] } }> = await c.query<{ p: { recent_votes: Row[] } }>(
        `SELECT public.get_official_page($1) AS p`,
        [id],
      );
      const recent: Row[] = rows[0]!.p.recent_votes;
      assert.equal(recent.length, 100);
      const first = await call(c, id, null);
      const second = await call(c, id, first.next);
      assert.deepEqual([...first.rows, ...second.rows], recent, id);
      // The cursor is the last examined row's key, so a client can build it from
      // the page's own 100th row and continue from there.
      const r100 = recent[99]!;
      const { rows: k }: QueryResult<{ k: string }> = await c.query<{ k: string }>(
        `SELECT to_char($1::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' ||
                coalesce(substring($2 FROM '([0-9]+)$')::numeric, -1)::text || '_' || $3 AS k`,
        [r100.voted_at, r100.roll_call_id, r100.id],
      );
      assert.equal(second.next, k[0]!.k);
      const third = await call(c, id, `${new Date(r100.voted_at).toISOString()}_${rollNo(r100.roll_call_id)}_${r100.id}`);
      const viaNext = await call(c, id, second.next);
      assert.deepEqual(third.rows, viaNext.rows, "a millisecond ISO cursor reads the same as the function's own");
    }
  } finally {
    await c.end();
  }
});

test("clone: walking to the end returns every vote once, in the page's order; the count is vote_count", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { heaviest } = await picks(c);
    const all = await everything(c, heaviest);
    const days = new Map<number, number>();
    for (const v of all) days.set(v.voted_at.getTime(), (days.get(v.voted_at.getTime()) ?? 0) + 1);
    assert.ok(Math.max(...days.values()) >= 40, "the record holds a day of 40+ rolls");
    const { rows, calls } = await walk(c, heaviest);
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "none twice");
    assert.deepEqual(rows.map((r) => r.id), [...all].sort(pageOrder).map((v) => v.id), "every vote once, in order");
    const { rows: vc } = await c.query<{ n: number }>(`SELECT (public.get_official_page($1)->>'vote_count')::int AS n`, [heaviest]);
    assert.equal(rows.length, vc[0]!.n);
    assert.equal(calls, Math.ceil(rows.length / 50), "50 a call");
  } finally {
    await c.end();
  }
});

test("clone: each filter alone and two together select exactly the decision's rows; no call examines more than 500", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { heaviest, twoChamber, present } = await picks(c);
    const cases: Array<[string, Filters]> = [
      [heaviest, { congress: 117 }],
      [heaviest, { congress: 118 }],
      [heaviest, { cast: "yea" }],
      [heaviest, { cast: "nay" }],
      [heaviest, { cast: "not_voting" }],
      [heaviest, { kind: "final" }],
      [heaviest, { kind: "advance" }],
      [heaviest, { kind: "other" }],
      [heaviest, { cast: "nay", kind: "final" }],
      [heaviest, { congress: 119, cast: "not_voting" }],
      [present, { cast: "present" }],
      [present, { cast: "present", kind: "final" }],
      [twoChamber, { chamber: "House" }],
      [twoChamber, { chamber: "Senate" }],
      [twoChamber, { chamber: "Senate", kind: "advance" }],
    ];
    const cache = new Map<string, Full[]>();
    for (const [id, f] of cases) {
      if (!cache.has(id)) cache.set(id, await everything(c, id));
      const all = cache.get(id)!;
      const want = all.filter(selects(f)).sort(pageOrder);
      assert.ok(want.length > 0, `the clone holds a match for ${JSON.stringify(f)}`);
      const { rows } = await walk(c, id, f);
      assert.deepEqual(rows.map((r) => r.id), want.map((v) => v.id), JSON.stringify(f));
      if (f.congress !== undefined) {
        // The date rule agrees with vote_rolls for every federal roll it selects.
        const bad = want.filter((v) => v.congress !== null && v.congress !== f.congress);
        assert.deepEqual(bad.map((v) => v.roll_call_id), [], `vote_rolls.congress (${f.congress})`);
      }
    }
  } finally {
    await c.end();
  }
});

test("clone: span for a two-chamber official and for one with no votes", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { twoChamber } = await picks(c);
    const all = (await everything(c, twoChamber)).sort(pageOrder);
    const p = await call(c, twoChamber, null, {}, true);
    assert.ok(p.span?.oldest && p.span.newest);
    assert.equal(new Date(p.span.newest.voted_at).getTime(), all[0]!.voted_at.getTime());
    assert.equal(p.span.newest.chamber, all[0]!.chamber);
    assert.equal(new Date(p.span.oldest.voted_at).getTime(), all[all.length - 1]!.voted_at.getTime());
    assert.equal(p.span.oldest.chamber, all[all.length - 1]!.chamber);
    assert.notEqual(p.span.oldest.chamber, p.span.newest.chamber, "the clone's two-chamber official moved chambers");
    assert.ok(!("span" in (await call(c, twoChamber, null))), "no span unless asked");

    const none = await call(c, crypto.randomUUID(), null, {}, true);
    assert.deepEqual(none, { rows: [], next: null, examined: 0, examined_through: null, span: { oldest: null, newest: null } });
  } finally {
    await c.end();
  }
});

test("clone: anon calls it; a bad argument is an empty answer or a clear error", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const { heaviest } = await picks(c);
    await c.query("BEGIN");
    try {
      await c.query("SET LOCAL ROLE anon");
      const p = await call(c, heaviest, null);
      assert.equal(p.rows.length, 50, "anon reads a page");
      assert.ok(p.rows.every((r) => r.proposals === null || r.proposals.id === r.bill_proposal_id), "hydrated as anon");
      for (const f of [{ cast: "maybe" }, { kind: "final-ish" }, { chamber: "senate" }] as Filters[]) {
        const e = await call(c, heaviest, null, f);
        assert.deepEqual(e.rows, [], `unknown ${JSON.stringify(f)} matches nothing`);
        assert.ok(e.examined <= 500);
      }
      const far = await call(c, heaviest, null, { congress: 90 });
      assert.deepEqual(far, { rows: [], next: null, examined: 0, examined_through: null });
      await c.query("SAVEPOINT s");
      await assert.rejects(call(c, heaviest, "not-a-cursor"), (err: { code?: string }) =>
        ["22007", "22008", "22P02"].includes(err.code ?? ""),
      );
      await c.query("ROLLBACK TO SAVEPOINT s");
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});
