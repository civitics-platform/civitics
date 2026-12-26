/**
 * FIX-1542 (cc-485) — the four files that keep fec_emit_keys to one run a slice:
 *   scripts/fix1542-build-kept.sql    1, the copy
 *   scripts/fix1542-swap.sql          2, the names
 *   scripts/fix1542-drop-old.sql      3, the disk
 *   scripts/fix1542-revert-swap.sql   the way back between 2 and 3
 *
 * Text (no DB, run in CI): the guards are one block in three files, and only
 * the file that says so drops the old table. Clone (CIVITICS_CLONE_TESTS=1),
 * inside BEGIN … ROLLBACK with each file's own BEGIN / COMMIT taken off, on a
 * ledger of a few rows: the whole path and every refusal. The full-size
 * rehearsal's numbers are in docs/cc/reports/cc-485.md.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const NAMES = ["build-kept", "swap", "drop-old", "revert-swap"] as const;
type Name = (typeof NAMES)[number];
const sqlOf = (n: Name) => read(path.join(ROOT, "scripts", `fix1542-${n}.sql`));
const LOCAL_DSN = process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

test("one transaction a file, a 5 s lock_timeout, and the guards the same in the three that need them", () => {
  const guards = (n: Name) => sqlOf(n).match(/DO \$guards\$[\s\S]*?END \$guards\$;/)?.[0];
  for (const n of NAMES) {
    const bare = stripComments(sqlOf(n));
    for (const line of [/^BEGIN;$/gm, /^COMMIT;$/gm, /^SET LOCAL lock_timeout = '5s';$/gm]) assert.equal(bare.match(line)?.length, 1, `${n}: ${line}`);
    assert.ok(sqlOf(n).includes(`--file scripts/fix1542-${n}.sql`), `${n}: its own command line`);
  }
  assert.ok(guards("build-kept"));
  assert.equal(guards("swap"), guards("build-kept"));
  assert.equal(guards("revert-swap"), guards("build-kept"));
  assert.equal(guards("drop-old"), undefined);
});

test("what each file may destroy: file 1 its own copy, file 3 the old table, the other two nothing; no ledger row anywhere", () => {
  const verbs = (n: Name) => [...stripComments(sqlOf(n)).replace(/'(?:[^']|'')*'/g, "''").matchAll(/\b(DROP TABLE(?: IF EXISTS)?|TRUNCATE|DELETE FROM|UPDATE)\s+([\w., ]+)/gi)].map((m) => `${m[1]} ${m[2]!.trim()}`);
  assert.deepEqual(verbs("build-kept"), ["DROP TABLE IF EXISTS public.fec_emit_keys_kept, public.fec_emit_keys_kept_runs"]);
  assert.deepEqual(verbs("swap"), []);
  assert.deepEqual(verbs("revert-swap"), []);
  assert.deepEqual(verbs("drop-old"), ["DROP TABLE public.fec_emit_keys_old", "DROP TABLE IF EXISTS public.fec_emit_keys_kept_runs"]);
});

test("clone: copy, swap, revert, swap, drop, and each refusal", { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => {
  const db = new Client({ connectionString: LOCAL_DSN });
  await db.connect();
  const notices: string[] = [];
  db.on("notice", (n) => notices.push(n.message ?? ""));
  const id = (n: number) => `00000000-0000-5000-8000-${String(n).padStart(12, "0")}`;
  /** One run: `keys` rows and a ledger row that says `keys`; complete unless told not. */
  const run = async (n: number, source: string, day: number, keys: number, complete = true) => {
    await db.query("INSERT INTO public.fec_emit_runs (run_id, cycle_year, source, started_at, complete_at, keys) SELECT $1, 1902, $2, t, CASE WHEN $4 THEN t + interval '1 hour' END, $5 FROM (SELECT '1902-01-01'::timestamptz + make_interval(days => $3)) x(t)", [id(n), source, day, complete, keys]);
    await db.query("INSERT INTO public.fec_emit_keys (run_id, cycle_year, source, relationship_type, to_type, to_id, from_id) SELECT $1, 1902, $2, 'donation', 'official', gen_random_uuid(), gen_random_uuid() FROM generate_series(1, $3::int)", [id(n), source, keys]);
  };
  /** Runs a file; "ok", or what it raised (and then nothing of it stays). */
  const exec = async (n: Name) => {
    notices.length = 0;
    await db.query("SAVEPOINT f");
    try { await db.query(sqlOf(n).replace(/^(BEGIN|COMMIT);$/gm, "")); return "ok"; }
    catch (err) { await db.query("ROLLBACK TO SAVEPOINT f"); return `raised: ${(err as Error).message}`; }
  };
  /** Runs `change`, then the file, which must refuse with `re`; then undoes both. */
  const refuses = async (n: Name, change: () => Promise<unknown>, re: RegExp) => {
    await db.query("SAVEPOINT r");
    await change();
    assert.match(await exec(n), re);
    await db.query("ROLLBACK TO SAVEPOINT r");
  };
  const count = async (rel: string) => (await db.query(`SELECT count(*)::int AS n FROM public.${rel}`)).rows[0].n;
  const shape = async () => (await db.query(`
    SELECT c.relpersistence, c.relrowsecurity, c.relreplident, c.reloptions, pg_get_userbyid(c.relowner) AS owner, obj_description(c.oid, 'pg_class') AS comment,
           (SELECT array_agg(a::text ORDER BY a::text) FROM aclexplode(c.relacl) a) AS grants,
           (SELECT array_agg(pg_get_indexdef(i.indexrelid)) FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
           (SELECT array_agg(format('%s %s %s %s', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
              FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = c.oid AND a.attnum > 0) AS columns
      FROM pg_class c WHERE c.oid = 'public.fec_emit_keys'::regclass`)).rows[0];
  try {
    await db.query("BEGIN");
    // This transaction's own world: an empty ledger, no landing, no nightly.
    await db.query("TRUNCATE public.fec_emit_keys, public.fec_emit_runs");
    await db.query("DELETE FROM public.pipeline_state WHERE key = 'fec_bulk_run_state'");
    await db.query("DELETE FROM public.data_sync_log WHERE pipeline = 'nightly_cron' AND status = 'running'");
    const before = await shape();

    assert.match(await exec("build-kept"), /raised: .*the ledger names no run at all/);
    await run(1, "fec_bulk_pac", 1, 40);
    await run(2, "fec_bulk_pac", 8, 50);
    await run(3, "fec_bulk_indiv", 1, 300);
    await run(4, "fec_bulk_indiv", 8, 310);
    assert.match(await exec("swap"), /raised: .*there is no copy to swap in/);
    assert.match(await exec("revert-swap"), /raised: .*no fec_emit_keys_old/);
    assert.match(await exec("drop-old"), /raised: .*no fec_emit_keys_old/);

    // K1 and K3, and the exact count.
    await refuses("build-kept", () => run(5, "fec_bulk_pac", 9, 5, false), /the newest run is not complete for 1902 fec_bulk_pac: run 0{8}-0000-5000-8000-0{11}5/);
    await refuses("build-kept", () => db.query("INSERT INTO public.pipeline_state (key, value) VALUES ('fec_bulk_run_state', '{}')"), /fec_bulk_run_state is present/);
    await refuses("build-kept", () => db.query("INSERT INTO public.data_sync_log (pipeline, status, started_at) VALUES ('nightly_cron', 'running', now())"), /the nightly is running/);
    await refuses("build-kept", () => db.query("CREATE VIEW public.fix1542_v AS SELECT run_id FROM public.fec_emit_keys"), /would leave these on the old table: .*fix1542_v/);
    await refuses("build-kept", () => db.query("DELETE FROM public.fec_emit_keys WHERE ctid = (SELECT ctid FROM public.fec_emit_keys WHERE run_id = $1 LIMIT 1)", [id(4)]), /does not equal the ledger, nothing kept: 1902 fec_bulk_indiv: ledger 310, copied 309/);

    // A superseded run that emitted nothing is walked past, as the audit does.
    await run(6, "fec_bulk_pac", 9, 0, false);
    await db.query("UPDATE public.fec_emit_runs SET superseded_at = now() WHERE run_id = $1", [id(6)]);
    assert.equal(await exec("build-kept"), "ok");
    assert.equal(await count("fec_emit_keys_kept"), 360);
    for (const rel of ["fec_emit_keys_kept", "fec_emit_keys_kept_runs"]) for (const role of ["anon", "authenticated"])
      assert.equal((await db.query("SELECT has_table_privilege($1, $2, 'SELECT') AS y", [role, `public.${rel}`])).rows[0].y, false, `${role} ${rel}`);
    assert.equal(await exec("build-kept"), "ok");
    assert.ok(notices.some((m) => /replacing the copy/.test(m)));

    await refuses("swap", () => run(7, "fec_bulk_pac", 10, 5, false), /the ledger has moved since the copy.*1902 fec_bulk_pac: copied run 0{8}-0000-5000-8000-0{11}2.*complete no/);
    await refuses("swap", () => run(7, "fec_bulk_pac", 10, 5), /the ledger has moved since the copy/);
    await refuses("swap", () => db.query("TRUNCATE public.fec_emit_keys_kept"), /the copy is empty/);
    await refuses("swap", () => db.query("ALTER TABLE public.fec_emit_keys ALTER COLUMN emitted_at DROP DEFAULT"), /not the old one's shape: columns/);
    assert.equal(await exec("swap"), "ok");
    assert.deepEqual(await shape(), before);
    assert.deepEqual([await count("fec_emit_keys"), await count("fec_emit_keys_old")], [360, 700]);
    assert.match(await exec("build-kept"), /raised: .*fec_emit_keys_old exists, so the swap has run/);
    assert.match(await exec("swap"), /raised: .*the swap has run already/);

    await refuses("revert-swap", () => run(7, "fec_bulk_pac", 10, 5), /written since the swap, and lost by going back: 1902 fec_bulk_pac run 0{8}-0000-5000-8000-0{11}7/);
    assert.equal(await exec("revert-swap"), "ok");
    assert.deepEqual(await shape(), before);
    assert.equal(await count("fec_emit_keys"), 700);
    assert.equal(await exec("swap"), "ok");

    await refuses("drop-old", () => db.query("DELETE FROM public.fec_emit_keys WHERE ctid = (SELECT ctid FROM public.fec_emit_keys LIMIT 1)"), /does not hold what the ledger says, nothing dropped/);
    await refuses("drop-old", () => run(7, "fec_bulk_pac", 10, 5, false), /not complete/);
    assert.equal(await exec("drop-old"), "ok");
    assert.deepEqual(await shape(), before);
    assert.equal(await count("fec_emit_keys"), 360);
    assert.equal(await count("fec_emit_runs"), 5, "the ledger's rows stay");
    assert.deepEqual((await db.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'fec\\_emit\\_keys%' ORDER BY 1")).rows.map((r) => r.relname), ["fec_emit_keys", "fec_emit_keys_slice_idx"]);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
