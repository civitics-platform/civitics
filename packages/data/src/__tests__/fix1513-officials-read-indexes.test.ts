/**
 * FIX-1513 (cc-418) — two partial indexes on public.officials, for the reads
 * that find a district's officials and a state's sitting members of Congress.
 *
 * 20261215002000_fix1513_officials_read_indexes.sql builds
 *   officials_district_link_idx ((metadata->>'district_jurisdiction_id'))
 *     WHERE is_active AND (metadata->>'district_jurisdiction_id') IS NOT NULL
 *   officials_sitting_role_idx (role_title)
 *     WHERE is_active AND (source_ids->>'congress_gov') IS NOT NULL
 * under lock_timeout 5s, then a read-back that RAISEs unless both are valid
 * and ready. scripts/fix1513-revert-officials-read-indexes.sql drops them.
 *
 * Text (always):
 *   - the file is the lock_timeout pair around exactly those two
 *     CREATE INDEX IF NOT EXISTS, then the read-back; no CONCURRENTLY, no
 *     transaction statement, no write, no ANALYZE / VACUUM;
 *   - the revert is the same pair around exactly two DROP INDEX IF EXISTS of
 *     those names, then a read-back that neither exists.
 * Clone (CIVITICS_CLONE_TESTS=1), in one transaction that is rolled back, the
 * file's own text applied first (a no-op on a migrated clone), with
 * SET LOCAL enable_seqscan = off so each case asserts what the planner CAN
 * match, not what the clone's rows make cheapest:
 *   - EXPLAIN of each scripts/my-reps-plan-*.sql statement (its
 *     EXPLAIN (ANALYZE, BUFFERS) prefix made a plain EXPLAIN) names its index:
 *     the Senators and the Representatives officials_sitting_role_idx, the
 *     district link officials_district_link_idx;
 *   - the district read as PostgREST 14.4 shapes it — a prepared statement
 *     whose is_active value and JSON key are bind parameters ($1, $2) — names
 *     the index under plan_cache_mode = force_custom_plan and does NOT under
 *     force_generic_plan. The second half documents the dependence: the index
 *     serves PostgREST only while the plan cache keeps a custom plan. If a
 *     later Postgres proves the predicate through the parameter, this case
 *     says so by failing.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1513-officials-read-indexes.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261215002000_fix1513_officials_read_indexes.sql");
const REVERT = path.join(REPO, "scripts", "fix1513-revert-officials-read-indexes.sql");
const PLAN = (n: string) => path.join(REPO, "scripts", `my-reps-plan-${n}.sql`);
const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const DISTRICT = "officials_district_link_idx";
const SITTING = "officials_sitting_role_idx";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** The statements of a file, comments removed, whitespace squashed, the DO block kept whole. */
function statements(src: string): string[] {
  const s = stripComments(src);
  const out: string[] = [];
  let rest = s;
  const doAt = rest.search(/\bDO \$\$/);
  let tail = "";
  if (doAt !== -1) {
    const end = rest.indexOf("END $$;", doAt);
    assert.notEqual(end, -1, "the DO block closes with END $$;");
    tail = rest.slice(doAt, end + "END $$;".length);
    assert.equal(rest.slice(end + "END $$;".length).trim(), "", "nothing after the read-back");
    rest = rest.slice(0, doAt);
  }
  for (const p of rest.split(";")) if (p.trim() !== "") out.push(squash(p));
  if (tail) out.push(squash(tail));
  return out;
}

// ─── text ───────────────────────────────────────────────────────────────────

test("the file: the lock_timeout pair around exactly the two CREATE INDEX IF NOT EXISTS, then the read-back", () => {
  const st = statements(read(MIGRATION));
  assert.equal(st.length, 5, st.join("\n"));
  assert.equal(st[0], "SET lock_timeout = '5s'");
  assert.equal(st[1],
    "CREATE INDEX IF NOT EXISTS officials_district_link_idx ON public.officials ((metadata->>'district_jurisdiction_id')) " +
    "WHERE is_active AND (metadata->>'district_jurisdiction_id') IS NOT NULL");
  assert.equal(st[2],
    "CREATE INDEX IF NOT EXISTS officials_sitting_role_idx ON public.officials (role_title) " +
    "WHERE is_active AND (source_ids->>'congress_gov') IS NOT NULL");
  assert.equal(st[3], "RESET lock_timeout");
  const readBack = st[4]!;
  assert.match(readBack, /^DO \$\$/);
  assert.ok(readBack.includes(`ARRAY['${DISTRICT}', '${SITTING}']`), "the read-back names both indexes");
  assert.ok(readBack.includes("i.indisvalid AND i.indisready"), "valid and ready");
  assert.ok(readBack.includes("i.indrelid = 'public.officials'::regclass"), "on public.officials");
  assert.ok(readBack.includes("c.relnamespace = 'public'::regnamespace"), "in public");
  assert.match(readBack, /IF v_ok IS NOT TRUE THEN RAISE EXCEPTION '\[fix1513\] read-back failed/);
  assert.ok(readBack.includes("RAISE NOTICE '[fix1513] % % bytes', v_name, v_bytes"), "a NOTICE with each index's bytes");
});

test("the file: no CONCURRENTLY, no transaction statement, no write, no ANALYZE or VACUUM", () => {
  const s = stripComments(read(MIGRATION));
  assert.doesNotMatch(s, /\bCONCURRENTLY\b/i);
  assert.doesNotMatch(s, /^\s*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)\s*;/im);
  assert.doesNotMatch(s, /\b(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|COPY|ALTER|DROP|ANALYZE|VACUUM|REINDEX|CLUSTER)\b/i);
  assert.equal(s.match(/\bCREATE\b/gi)?.length, 2, "two CREATEs, both indexes");
});

test("the revert: the lock_timeout pair around exactly two DROP INDEX IF EXISTS of those names, then a read-back that neither exists", () => {
  const st = statements(read(REVERT));
  assert.equal(st.length, 5, st.join("\n"));
  assert.equal(st[0], "SET lock_timeout = '5s'");
  assert.equal(st[1], `DROP INDEX IF EXISTS public.${DISTRICT}`);
  assert.equal(st[2], `DROP INDEX IF EXISTS public.${SITTING}`);
  assert.equal(st[3], "RESET lock_timeout");
  assert.match(st[4]!, /^DO \$\$/);
  assert.ok(st[4]!.includes(`c.relname IN ('${DISTRICT}', '${SITTING}')`), "the read-back names both");
  assert.match(st[4]!, /IF v_left IS NOT NULL THEN RAISE EXCEPTION/);
  const s = stripComments(read(REVERT));
  assert.doesNotMatch(s, /\b(CONCURRENTLY|INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|ANALYZE|VACUUM)\b/i);
  assert.doesNotMatch(s, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
});

// ─── clone ──────────────────────────────────────────────────────────────────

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

/** A plan file's statement with its EXPLAIN (…) prefix made a plain EXPLAIN. */
function plainExplain(file: string): string {
  const s = stripComments(read(file)).trim();
  assert.match(s, /^EXPLAIN \(ANALYZE, BUFFERS\)\s/, `${file} opens with EXPLAIN (ANALYZE, BUFFERS)`);
  return s.replace(/^EXPLAIN \([^)]*\)/, "EXPLAIN");
}

const planText = (rows: { "QUERY PLAN": string }[]) => rows.map((r) => r["QUERY PLAN"]).join("\n");

/** PostgREST 14.4's district read (cc-416 A3): is_active and the JSON key are bind parameters. */
const POSTGREST_DISTRICT = `
PREPARE fix1513_district_link(boolean, text, text[], bigint, bigint) AS
WITH pgrst_source AS (
  SELECT "public"."officials"."id", "public"."officials"."full_name", "public"."officials"."role_title",
         "public"."officials"."party", "public"."officials"."photo_url", "public"."officials"."metadata"
    FROM "public"."officials"
   WHERE "public"."officials"."is_active" = $1
     AND "public"."officials"."metadata"->>$2 = ANY ($3)
   ORDER BY "public"."officials"."full_name" ASC
   LIMIT $4 OFFSET $5
)
SELECT null::bigint AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body,
       nullif(current_setting('response.headers', true), '') AS response_headers,
       nullif(current_setting('response.status', true), '') AS response_status,
       '' AS response_inserted
  FROM (SELECT * FROM pgrst_source) _postgrest_t`;
const EXECUTE_DISTRICT =
  "EXPLAIN EXECUTE fix1513_district_link(true, 'district_jurisdiction_id', " +
  "'{f1513000-0000-4000-8000-000000000001,f1513000-0000-4000-8000-000000000002}', 1000, 0)";

test("clone: under enable_seqscan = off each of the three plan files' statements names its index", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      await c.query(read(MIGRATION));
      await c.query("SET LOCAL enable_seqscan = off");
      for (const [file, want] of [
        [PLAN("senators"), SITTING],
        [PLAN("representatives"), SITTING],
        [PLAN("district-link"), DISTRICT],
      ] as const) {
        const plan = planText((await c.query(plainExplain(file))).rows);
        assert.ok(plan.includes(` on ${want}`), `${path.basename(file)} names ${want}:\n${plan}`);
      }
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});

test("clone: PostgREST's prepared district read takes the index in a custom plan and cannot in a generic one", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      await c.query(read(MIGRATION));
      await c.query("SET LOCAL enable_seqscan = off");
      await c.query(POSTGREST_DISTRICT);
      await c.query("SET LOCAL plan_cache_mode = force_custom_plan");
      const custom = planText((await c.query(EXECUTE_DISTRICT)).rows);
      assert.ok(custom.includes(` on ${DISTRICT}`), `custom plan names ${DISTRICT}:\n${custom}`);
      await c.query("SET LOCAL plan_cache_mode = force_generic_plan");
      const generic = planText((await c.query(EXECUTE_DISTRICT)).rows);
      assert.ok(!generic.includes(DISTRICT),
        `generic plan does not name ${DISTRICT} (the key is $2; a later Postgres that proves it should update this case):\n${generic}`);
    } finally {
      await c.query("ROLLBACK");
      await c.query("DEALLOCATE ALL");
    }
  } finally {
    await c.end();
  }
});
