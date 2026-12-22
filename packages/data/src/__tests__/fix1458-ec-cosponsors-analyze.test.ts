/**
 * FIX-1458 — the cosponsor arm's trailing `ANALYZE public.entity_connections`
 * is removed, on Craig's ruling of 12-20 (REMOVE) over cc-446's measurement
 * (docs/audits/2026-12-19-fix1458-cosponsor-analyze.md). cc-449.
 *
 * A migration since cc-451 (…_fix1458_1_ec_cosponsors_arm_no_analyze.sql; held
 * by cc-449 in supabase/held/ until then) and the arm's newest definer. The text
 * cases compare it with 20261126007000's body, which it replaced; the clone
 * runs it, so the clone cases take the old body from the revert.
 *
 * Runs via:  tsx --test src/__tests__/fix1458-ec-cosponsors-analyze.test.ts
 *
 * Text (no DB, run in CI):
 *   - the body differs from 20261126007000's in D3's four lines only (its
 *     comment, IF … THEN, the ANALYZE, END IF;), which one comment replaces; a
 *     line diff, both sides printed on a failure; the header (signature,
 *     RETURNS, LANGUAGE, no SET) is 20261126007000's; both md5s;
 *   - the file's header words, its guard and read-back, the grants as
 *     20261126007000 wrote them; no SET, RESET, BEGIN; or COMMIT; outside the
 *     function; it writes nothing but the function and its grants;
 *   - exactly one migration is FIX-1458's, it is the arm's newest definer and
 *     20261126007000 the one before it; supabase/held/ holds no copy;
 *   - the revert is 20261126007000's body byte for byte, guarded both ways,
 *     and drops nothing.
 * Clone (CIVITICS_CLONE_TESTS=1), each case inside one BEGIN … ROLLBACK:
 *   - the control first: on the old body (the revert's), a merge that inserts one row reads
 *     `analyzed: true` by FIX-1456's instrument; if it does not, the instrument
 *     cannot see an ANALYZE and the case fails;
 *   - the migration applied over it: a merge that inserts one row, the merge from
 *     empty, one that withdraws a row and one that flips a row each read
 *     `analyzed: false`, and each one's edges, returned row and NOTICE equal
 *     the old body's on the same state (0 / 0 each way); the old body's run
 *     of each state is inside a savepoint, rolled back before the new one;
 *   - the control again after those savepoints, on the old body: the flip
 *     undone reads `analyzed: true`, so the instrument still sees an ANALYZE;
 *   - over its own body the file is the guard's no-op and the md5 the same; the
 *     revert restores 675d2a68…, no SET, EXECUTE as 20261126007000 granted it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { body, header, read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD_DIR = path.join(ROOT, "supabase", "held");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const NEW_FIX = "FIX-1458";
const OLD_NAME = "20261126007000_fix1456_ec_cosponsors_arm_merge.sql";
/** cc-451: a migration, found by its suffix (it was supabase/held/fix1458_1_…). */
const NEW_SUFFIX = "_fix1458_1_ec_cosponsors_arm_no_analyze.sql";
const NEW_NAME = (() => {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(NEW_SUFFIX));
  assert.equal(hits.length, 1, `expected exactly one *${NEW_SUFFIX}, found ${hits.join(", ") || "none"}`);
  return hits[0]!;
})();
const REVERT_PATH = path.join(ROOT, "scripts", "fix1458-revert-ec-cosponsors-analyze.sql");
const OLD_SRC = read(path.join(MIGRATIONS, OLD_NAME));
const NEW_SRC = read(path.join(MIGRATIONS, NEW_NAME));
const REVERT_SRC = read(REVERT_PATH);

const SIG = "CREATE OR REPLACE FUNCTION public.rebuild_entity_connections_cosponsors()";
/** md5(prosrc): 20261126007000's body, and FIX-1458's (the clone since cc-451). */
const OLD_MD5 = "675d2a6836402c235107e0f8a1686ae8";
const NEW_MD5 = "93655201bf3bb0be2825ddd89421c793";

const OLD = body(OLD_SRC, SIG);
const NEW = body(NEW_SRC, SIG);

/** FIX-1456's D3 block, as 20261126007000 wrote it: what leaves the body. */
const D3_BLOCK = [
  "  -- FIX-1456 (D3): the trailing ANALYZE only when the merge wrote a row.",
  "  IF v_deleted + v_updated + v_inserted > 0 THEN",
  "    ANALYZE public.entity_connections;",
  "  END IF;",
];

const GRANTS = [
  "REVOKE ALL ON FUNCTION public.rebuild_entity_connections_cosponsors() FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.rebuild_entity_connections_cosponsors() TO service_role;",
];

const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

/** The one hunk between two texts: the lines of `a` and of `b` between their common prefix and suffix. */
function hunk(a: string, b: string): { removed: string[]; added: string[] } {
  const x = a.split("\n");
  const y = b.split("\n");
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return { removed: x.slice(p, x.length - s), added: y.slice(p, y.length - s) };
}

/** The file with its comments, its CREATE … $function$; and its DO blocks gone: what runs at top level. */
const topLevel = (src: string) =>
  stripComments(src)
    .replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$function\$;/g, "")
    .replace(/DO \$\$[\s\S]*?END \$\$;/g, "");

// ---------------------------------------------------------------------------
// Text — no database
// ---------------------------------------------------------------------------

test("(text) the body is 20261126007000's with D3's four lines replaced by one comment, and nothing else", () => {
  assert.equal(md5(OLD), OLD_MD5, "20261126007000's body moved");
  assert.equal(md5(NEW), NEW_MD5, "FIX-1458's body moved: a pushed migration is history, never edited");
  const d = hunk(OLD, NEW);
  const shown = `\n--- 20261126007000 (old)\n${d.removed.join("\n")}\n+++ ${NEW_NAME}\n${d.added.join("\n")}\n`;
  assert.deepEqual(d.removed, D3_BLOCK, `the body differs from the old one in more than D3's block:${shown}`);
  assert.ok(d.added.length >= 2 && d.added.length <= 3, `one comment of two or three lines:${shown}`);
  assert.ok(d.added.every((l) => l.startsWith("  -- ")), `the replacement is a comment only:${shown}`);
  const said = d.added.join(" ");
  for (const w of ["FIX-1458", "no trailing ANALYZE", "autovacuum", "ec-vacuum-analyze", "docs/audits/2026-12-19-fix1458-cosponsor-analyze.md"]) {
    assert.ok(said.includes(w), `the comment names ${w}:${shown}`);
  }
  // The code: no ANALYZE of entity_connections; the temp set's own ANALYZE, the NOTICE and the returned row stay.
  const code = stripComments(NEW);
  assert.doesNotMatch(code, /ANALYZE\s+public\.entity_connections/);
  assert.equal(code.split("ANALYZE _ec_cosponsors_set;").length - 1, 1);
  assert.ok(code.includes("RAISE NOTICE '[cosponsors] merge: deleted % / updated % / inserted % / untouched %',"));
  assert.match(code, /connection_type := 'co_sponsorship'; edges_upserted := v_count; RETURN NEXT;\s*RETURN;\nEND;\n$/);
  // Signature, RETURNS, LANGUAGE: 20261126007000's; no SET, not a definer.
  assert.equal(header(NEW_SRC, SIG), header(OLD_SRC, SIG));
  assert.doesNotMatch(header(NEW_SRC, SIG), /\bSET\b|SECURITY DEFINER/);
});

test("(text) the header says A MIGRATION, the finding, the pins, CLASS P and IDEMPOTENT; the guard, the grants, the read-back; nothing at top level but those", () => {
  const head = NEW_SRC.slice(0, NEW_SRC.indexOf("DO $$"));
  assert.doesNotMatch(NEW_SRC, /NOT A MIGRATION YET/);
  for (const w of [
    "A MIGRATION. Built and held by cc-449 in supabase/held/; cc-451 moved it here",
    "THE FINDING",
    "WHAT KEEPS THE STATISTICS WITHOUT IT",
    "WHAT THIS FILE CHANGES",
    `rebuild_entity_connections_cosponsors  ${OLD_MD5} (20261126007000; the clone at cc-449)`,
    `-> ${NEW_MD5}`,
    "CLASS: P.",
    "IDEMPOTENT:",
    "ROLLBACK: scripts/fix1458-revert-ec-cosponsors-analyze.sql",
    "docs/audits/2026-12-19-fix1458-cosponsor-analyze.md",
  ]) {
    assert.ok(head.includes(w), `the header says: ${w}`);
  }
  // The guard admits the old body and this file's; the read-back wants this file's, with no SET.
  assert.ok(NEW_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}' AND v_md5 IS DISTINCT FROM '${NEW_MD5}' THEN`));
  assert.ok(NEW_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}'\n     OR v_cfg IS NOT NULL\n`));
  assert.ok(NEW_SRC.includes("OR v_res IS DISTINCT FROM 'TABLE(connection_type text, edges_upserted bigint)'"));
  assert.ok(NEW_SRC.includes("OR NOT has_function_privilege('service_role', 'public.rebuild_entity_connections_cosponsors()', 'EXECUTE')"));
  for (const g of GRANTS) assert.ok(OLD_SRC.includes(g) && NEW_SRC.includes(g), g);
  // No transaction and no SET of its own; nothing written but the function and its grants.
  const top = topLevel(NEW_SRC);
  assert.doesNotMatch(top, /^\s*(SET|RESET|BEGIN;|COMMIT;)/m);
  assert.doesNotMatch(stripComments(NEW_SRC).replace(/AS \$function\$[\s\S]*?\$function\$;/g, ""), /\b(BEGIN|COMMIT|ROLLBACK)\s*;|^\s*(SET|RESET)\b/m);
  assert.doesNotMatch(top, /\b(DROP|TRUNCATE|DELETE FROM|INSERT INTO|UPDATE public\.|ALTER TABLE|ALTER FUNCTION|CREATE INDEX|ANALYZE)\b/i);
  assert.equal(top.replace(/\s+/g, " ").trim(), GRANTS.join(" "));
});

test("(text) one migration is FIX-1458's, the arm's newest definer, 20261126007000 the one before it; supabase/held/ holds no copy (cc-451)", () => {
  const all = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  assert.deepEqual(all.filter((f) => /fix1458/i.test(f)), [NEW_NAME], "exactly one migration file is FIX-1458's");
  // FIX-1525's file, pushed with it, names it once in its header.
  assert.deepEqual(all.filter((f) => read(path.join(MIGRATIONS, f)).includes(NEW_FIX) && !/_fix1525_1_/.test(f)), [NEW_NAME]);
  assert.deepEqual(fs.existsSync(HELD_DIR) ? fs.readdirSync(HELD_DIR).filter((f) => /fix1458/i.test(f)) : [], [], "supabase/held/ holds no FIX-1458 file");
  const definers = all.filter((f) => read(path.join(MIGRATIONS, f)).includes(SIG));
  assert.equal(definers[definers.length - 1], NEW_NAME, "a later file defines the arm: re-read these cases against it");
  assert.equal(definers[definers.length - 2], OLD_NAME);
});

test("(text) the revert is 20261126007000's body byte for byte, header and grants too, guarded both ways, and drops nothing", () => {
  assert.equal(body(REVERT_SRC, SIG), OLD);
  assert.equal(header(REVERT_SRC, SIG), header(OLD_SRC, SIG));
  for (const g of GRANTS) assert.ok(REVERT_SRC.includes(g), g);
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}' AND v_md5 IS DISTINCT FROM '${OLD_MD5}' THEN`));
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}'\n     OR v_cfg IS NOT NULL\n`));
  assert.doesNotMatch(stripComments(REVERT_SRC).replace(/AS \$function\$[\s\S]*?\$function\$;/g, ""), /\bDROP\b/i);
  assert.match(REVERT_SRC, /It DROPS NOTHING/);
  assert.ok(REVERT_SRC.includes("node scripts/db-query.mjs --local --file scripts/fix1458-revert-ec-cosponsors-analyze.sql"));
  assert.ok(REVERT_SRC.includes("node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1458-revert-ec-cosponsors-analyze.sql"));
  assert.equal(topLevel(REVERT_SRC).replace(/\s+/g, " ").trim(), GRANTS.join(" "));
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

const SCOPE_WHERE = "ec.connection_type = 'co_sponsorship' AND ec.evidence_source = 'cosponsorship'";
const VALUES = "from_type, from_id, to_type, to_id, connection_type, strength, amount_cents, occurred_at, ended_at, evidence_count, evidence_source, evidence_ids, metadata";

type Merge = { deleted: number; updated: number; inserted: number; untouched: number; returned: number; analyzed: boolean; notice: string };

/**
 * The arm once: its returned row, its NOTICE, and whether it analyzed
 * entity_connections (a newer pg_statistic cmin). Copied from FIX-1456's
 * fix1456-ec-cosponsors-merge.test.ts with its comment; the raw NOTICE line is
 * kept as well. The instrument reads rows whose xmin is the TOP transaction's,
 * so it sees an ANALYZE run outside a savepoint only: inside one, the
 * pg_statistic rows carry the subtransaction's xid. The control below is read
 * outside any savepoint; the old body's runs inside the per-step savepoints
 * are compared on their edges, row and NOTICE, not on `analyzed`.
 */
async function arm(c: Client): Promise<Merge> {
  const cmin = async () =>
    (await c.query<{ m: number | null }>(
      "SELECT max(cmin::text::int) AS m FROM pg_statistic WHERE starelid = 'public.entity_connections'::regclass AND xmin::text = (pg_current_xact_id()::text)",
    )).rows[0]!.m;
  const before = await cmin();
  const notices: string[] = [];
  const on = (n: { message?: string }) => notices.push(n.message ?? "");
  c.on("notice", on);
  let rows: { connection_type: string; edges_upserted: string }[];
  try {
    rows = (await c.query("SELECT * FROM public.rebuild_entity_connections_cosponsors()")).rows;
  } finally {
    c.off("notice", on);
  }
  const after = await cmin();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.connection_type, "co_sponsorship");
  const line = notices.find((x) => x.startsWith("[cosponsors] merge:"));
  assert.ok(line, `no merge NOTICE among ${JSON.stringify(notices)}`);
  const x = line.match(/deleted (\d+) \/ updated (\d+) \/ inserted (\d+) \/ untouched (\d+)$/);
  assert.ok(x, line);
  const [deleted, updated, inserted, untouched] = x.slice(1).map(Number) as [number, number, number, number];
  return {
    deleted, updated, inserted, untouched,
    returned: Number(rows[0]!.edges_upserted),
    analyzed: after !== null && (before === null || after > before),
    notice: line,
  };
}

async function liveMd5(c: Client): Promise<string> {
  return (await c.query<{ m: string }>(
    "SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = 'public.rebuild_entity_connections_cosponsors()'::regprocedure")).rows[0]!.m;
}

/** Apply a file inside the caller's transaction; its NOTICEs, in order (cc-445's shape). */
async function apply(c: Client, sql: string): Promise<string[]> {
  const notices: string[] = [];
  const on = (n: { message?: string }) => notices.push(n.message ?? "");
  c.on("notice", on);
  try {
    await c.query(sql);
  } finally {
    c.off("notice", on);
  }
  return notices;
}

/** The arm's edges on every value column, one JSON line each, sorted. */
async function edges(c: Client): Promise<string[]> {
  return (await c.query<{ j: string }>(
    `SELECT row_to_json(z)::text AS j FROM (SELECT ${VALUES} FROM public.entity_connections ec WHERE ${SCOPE_WHERE}) z`,
  )).rows.map((r) => r.j).sort();
}

/** Rows of `a` not in `b` and of `b` not in `a`, as multisets. */
function differ(a: readonly string[], b: readonly string[]): [number, number] {
  const m = new Map<string, number>();
  for (const s of a) m.set(s, (m.get(s) ?? 0) + 1);
  let bOnly = 0;
  for (const s of b) {
    const n = m.get(s) ?? 0;
    if (n > 0) m.set(s, n - 1);
    else bOnly++;
  }
  let aOnly = 0;
  for (const n of m.values()) aOnly += n;
  return [aOnly, bOnly];
}

/**
 * One state, both bodies: the old body's merge inside a savepoint (the revert
 * installs 20261126007000's body; its edges, row and NOTICE are kept here and
 * the savepoint rolled back, FIX-1458's body with it back in place), then
 * FIX-1458's merge on the same state, outside any savepoint.
 */
async function bothBodies(c: Client, label: string, t: { diagnostic: (m: string) => void }): Promise<Merge> {
  await c.query("SAVEPOINT fix1458_old");
  await apply(c, REVERT_SRC);
  assert.equal(await liveMd5(c), OLD_MD5);
  const old = await arm(c);
  const oldEdges = await edges(c);
  await c.query("ROLLBACK TO SAVEPOINT fix1458_old");
  await c.query("RELEASE SAVEPOINT fix1458_old");
  assert.equal(await liveMd5(c), NEW_MD5, `${label}: the savepoint put FIX-1458's body back`);

  const now = await arm(c);
  const nowEdges = await edges(c);
  const d = differ(oldEdges, nowEdges);
  t.diagnostic(`${label}: old ${old.notice} · new ${now.notice}, analyzed ${now.analyzed} · edges ${oldEdges.length} / ${nowEdges.length}, differ ${d.join(" / ")}`);
  assert.equal(now.analyzed, false, `${label}: FIX-1458's body analyzed entity_connections`);
  assert.deepEqual(d, [0, 0], `${label}: FIX-1458's edges are the old body's, every value column`);
  assert.equal(now.notice, old.notice, `${label}: the NOTICE`);
  assert.equal(now.returned, old.returned, `${label}: the returned row`);
  return now;
}

test("clone: the control reads analyzed on the old body; the live body's insert, from empty, withdrawal and flip read none, each equal to the old body's", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      await c.query("SET LOCAL statement_timeout = '10min'");
      assert.equal(await liveMd5(c), NEW_MD5, "the clone does not run FIX-1458's body: it is not main's");
      const n = async (sql: string) => (await c.query(`SELECT count(*)::int AS n FROM (${sql}) z`)).rows[0].n as number;
      const rows = await n("SELECT 1 FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL");
      if (rows < 10) {
        t.skip(`the clone holds ${rows} non-withdrawn proposal_cosponsors rows; run the bill-details walker locally first`);
        return;
      }
      // Two official / proposal pairs with no cosponsor row and no co_sponsorship edge (FIX-1456's pick).
      const picks = (await c.query<{ official_id: string; proposal_id: string }>(`
        SELECT o.id AS official_id, p.proposal_id
          FROM public.officials o
          CROSS JOIN (SELECT DISTINCT proposal_id FROM public.proposal_cosponsors ORDER BY proposal_id LIMIT 20) p
         WHERE o.source_ids ? 'congress_gov'
           AND NOT EXISTS (SELECT 1 FROM public.proposal_cosponsors pc WHERE pc.official_id = o.id AND pc.proposal_id = p.proposal_id)
           AND NOT EXISTS (SELECT 1 FROM public.entity_connections ec
                            WHERE ec.from_type = 'official' AND ec.from_id = o.id AND ec.to_type = 'proposal'
                              AND ec.to_id = p.proposal_id AND ec.connection_type = 'co_sponsorship')
         ORDER BY o.id, p.proposal_id LIMIT 2`)).rows;
      assert.equal(picks.length, 2, "two official / proposal pairs with no cosponsor row");
      const plant = (k: number) =>
        c.query(
          `INSERT INTO public.proposal_cosponsors (proposal_id, official_id, is_original_cosponsor, date_added, source)
           VALUES ($1, $2, true, '2026-12-20', 'fix1458-test')`,
          [picks[k]!.proposal_id, picks[k]!.official_id],
        );

      // The old body, from the revert, inside this transaction (cc-451: the clone runs FIX-1458's). Run
      // once, so the clone's edges are the set's whatever the local walker left; then the control, on
      // it and outside any savepoint: one inserted row, analyzed.
      await apply(c, REVERT_SRC);
      assert.equal(await liveMd5(c), OLD_MD5);
      await arm(c);
      await plant(0);
      const control = await arm(c);
      assert.deepEqual(
        { ...control, notice: undefined },
        { deleted: 0, updated: 0, inserted: 1, untouched: rows, returned: rows + 1, analyzed: true, notice: undefined },
        "the control: FIX-1456's instrument must read the old body's ANALYZE; if analyzed is false here, it cannot see one and every false below means nothing",
      );
      t.diagnostic(`control (old ${OLD_MD5}): ${control.notice}, analyzed ${control.analyzed}`);

      // The migration over it, inside this transaction.
      const applied = await apply(c, NEW_SRC);
      assert.deepEqual(applied, [
        `[fix1458] guard: rebuild_entity_connections_cosponsors ${OLD_MD5} (FIX-1456's), replaced below`,
        `[fix1458] read-back ok: rebuild_entity_connections_cosponsors md5(prosrc) ${OLD_MD5} -> ${NEW_MD5}`,
      ]);
      assert.equal(await liveMd5(c), NEW_MD5);

      // The same merge: one inserted row.
      await plant(1);
      const m1 = await bothBodies(c, "one inserted row", t);
      assert.deepEqual({ ...m1, notice: undefined },
        { deleted: 0, updated: 0, inserted: 1, untouched: rows + 1, returned: rows + 2, analyzed: false, notice: undefined });

      // From empty.
      await c.query(`DELETE FROM public.entity_connections ec WHERE ${SCOPE_WHERE}`);
      const m2 = await bothBodies(c, "from empty", t);
      assert.deepEqual({ ...m2, notice: undefined },
        { deleted: 0, updated: 0, inserted: rows + 2, untouched: 0, returned: rows + 2, analyzed: false, notice: undefined });

      // One withdrawn row: its edge deleted.
      const w = (await c.query<{ id: string }>(
        "SELECT id FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL AND source <> 'fix1458-test' ORDER BY id LIMIT 1",
      )).rows[0]!;
      await c.query("UPDATE public.proposal_cosponsors SET date_withdrawn = '2026-12-20' WHERE id = $1", [w.id]);
      const m3 = await bothBodies(c, "one withdrawn row", t);
      assert.deepEqual({ ...m3, notice: undefined },
        { deleted: 1, updated: 0, inserted: 0, untouched: rows + 1, returned: rows + 1, analyzed: false, notice: undefined });

      // One flipped is_original_cosponsor: that edge's strength.
      const f = (await c.query<{ id: string }>(
        "SELECT id FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL AND source <> 'fix1458-test' ORDER BY id DESC LIMIT 1",
      )).rows[0]!;
      await c.query("UPDATE public.proposal_cosponsors SET is_original_cosponsor = NOT is_original_cosponsor WHERE id = $1", [f.id]);
      const m4 = await bothBodies(c, "one flipped row", t);
      assert.deepEqual({ ...m4, notice: undefined },
        { deleted: 0, updated: 1, inserted: 0, untouched: rows, returned: rows + 1, analyzed: false, notice: undefined });

      // The control again, after the savepoints: the old body back outside any savepoint, the
      // row flipped back. The instrument must still read its ANALYZE, or the falses above are blind.
      await apply(c, REVERT_SRC);
      assert.equal(await liveMd5(c), OLD_MD5);
      await c.query("UPDATE public.proposal_cosponsors SET is_original_cosponsor = NOT is_original_cosponsor WHERE id = $1", [f.id]);
      const after = await arm(c);
      t.diagnostic(`control after the savepoints (old ${OLD_MD5}): ${after.notice}, analyzed ${after.analyzed}`);
      assert.deepEqual({ ...after, notice: undefined },
        { deleted: 0, updated: 1, inserted: 0, untouched: rows, returned: rows + 1, analyzed: true, notice: undefined },
        "the second control: after the savepoints the instrument must still read the old body's ANALYZE");
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});

test("clone: over its own body the file is the guard's no-op; the revert restores 675d2a68…, no SET, EXECUTE as granted", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      assert.equal(await liveMd5(c), NEW_MD5, "the clone does not run FIX-1458's body: it is not main's");
      const again = await apply(c, NEW_SRC);
      assert.equal(await liveMd5(c), NEW_MD5);
      assert.deepEqual(again, [
        `[fix1458] guard: rebuild_entity_connections_cosponsors is already this file's ${NEW_MD5}; the CREATE below writes the same body`,
        `[fix1458] read-back ok: rebuild_entity_connections_cosponsors md5(prosrc) ${OLD_MD5} -> ${NEW_MD5}`,
      ]);
      const back = await apply(c, REVERT_SRC);
      assert.equal(await liveMd5(c), OLD_MD5);
      assert.deepEqual(back, [
        `[fix1458-revert] guard: rebuild_entity_connections_cosponsors ${NEW_MD5} (the held file's), put back below`,
        `[fix1458-revert] read-back ok: rebuild_entity_connections_cosponsors md5(prosrc) ${NEW_MD5} -> ${OLD_MD5}`,
      ]);
      const p = (await c.query<{ cfg: string[] | null; sec: boolean; acl: string; res: string }>(
        `SELECT proconfig AS cfg, prosecdef AS sec, proacl::text AS acl, pg_get_function_result(oid) AS res
           FROM pg_proc WHERE oid = 'public.rebuild_entity_connections_cosponsors()'::regprocedure`)).rows[0]!;
      assert.deepEqual(p, {
        cfg: null, sec: false, acl: "{postgres=X/postgres,service_role=X/postgres}",
        res: "TABLE(connection_type text, edges_upserted bigint)",
      });
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});
