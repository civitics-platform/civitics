/**
 * The clone cases of work-mem-allowances.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { m1, body, BODIES, BODIES2, now2, localSetProblems, GD } from "./lib/work-mem-allowances";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// The local DB — skipped when unreachable. RED before `migration up --local`.
// ---------------------------------------------------------------------------

test("local: each live body is the M1 file's; proconfig NULL on the COMMITting three, search_path only on the other two", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const src = m1();
    for (const b of BODIES) {
      type Row = { s: string; cfg: string[] | null };
      const res = await c.query<Row>(
        `SELECT prosrc AS s, proconfig AS cfg FROM pg_proc WHERE oid = '${b.regproc}'::regprocedure`);
      const row = res.rows[0] as Row;
      // 20261023000000 (cc-243, FIX-1330) replaced this body; its live pin is
      // dispatcher-n2.clone.test.ts. 20261111004000 (cc-267, FIX-1393) replaced
      // donor_rollup_rebuild_bulk; its pin is dispatcher-r16.test.ts.
      // 20261201001000 (cc-347, FIX-1478) replaced rebuild_entity_search_index,
      // and 20261210002000_fix1488_2_person_search_rows.sql (cc-391, FIX-1488)
      // replaced it again; its pin is search-index-former-members.test.ts,
      // against that newest file. The text checks in work-mem-allowances.test.ts
      // still read the M1 file.
      if (b.name !== "run_entity_connections_rebuild" && b.name !== "donor_rollup_rebuild_bulk"
          && b.name !== "rebuild_entity_search_index")
        assert.equal(row.s.replace(/\r\n/g, "\n"), body(src, b.sig), `${b.name} live body is not the M1 file's`);
      if (b.commits) assert.equal(row.cfg, null, `${b.name} COMMITs; proconfig must stay NULL`);
      else assert.ok((row.cfg ?? []).every((x: string) => x.startsWith("search_path=")), `${b.name}: ${JSON.stringify(row.cfg)}`);
    }
  } finally {
    await c.end();
  }
});

test("local: the postgres@postgres role row reads statement_timeout=3h and work_mem=64MB", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const cfg = (await c.query<{ cfg: string[] }>(
      `SELECT s.setconfig AS cfg FROM pg_db_role_setting s
         JOIN pg_roles r ON r.oid = s.setrole JOIN pg_database d ON d.oid = s.setdatabase
        WHERE r.rolname = 'postgres' AND d.datname = 'postgres'`)).rows[0]?.cfg ?? [];
    assert.ok(cfg.includes("statement_timeout=3h"), JSON.stringify(cfg));
    assert.ok(cfg.includes("work_mem=64MB"), JSON.stringify(cfg));
  } finally {
    await c.end();
  }
});

const PROCONFIG2: Record<string, string[] | null> = {
  refresh_donor_party_rollup_slice: ["search_path=public, pg_catalog", "work_mem=64MB"],
  get_ec_crawl_health: ["search_path=public, cron, pg_temp"],
  refresh_group_donor_rollup: ["search_path=public, pg_temp"],
};

test("local (B8 / FIX-1296): the live group-donor body SET LOCALs work_mem 64MB + parallel 0, no 256MB", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const s = (await c.query<{ s: string }>(`SELECT prosrc AS s FROM pg_proc WHERE oid = '${GD.regproc}'::regprocedure`)).rows[0]?.s ?? "";
    assert.deepEqual(localSetProblems(s.replace(/\r\n/g, "\n")), []);
  } finally {
    await c.end();
  }
});

test("local (M2/M3/FIX-1293/FIX-1296): each live body is its file's; proconfig NULL x8, the slice at 64MB, search_path only on crawl health and group-donor", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    for (const b of BODIES2) {
      // 20261022000000 (cc-241) replaced this body; its live pin is
      // ec-crawl-health-1293.clone.test.ts. The text checks in
      // work-mem-allowances.test.ts still read this file.
      if (b.name === "get_ec_crawl_health") continue;
      // 20261116000000 (cc-280, FIX-1384) replaced this body; its live pin is
      // contract-flow-stage.test.ts. The M3 line diff above still reads M3.
      if (b.name === "refresh_contract_flow_rollups") continue;
      type Row = { s: string; cfg: string[] | null };
      const res = await c.query<Row>(
        `SELECT prosrc AS s, proconfig AS cfg FROM pg_proc WHERE oid = '${b.regproc}'::regprocedure`);
      const row = res.rows[0] as Row;
      assert.equal(row.s.replace(/\r\n/g, "\n"), now2(b), `${b.name} live body is not the ${b.file} file's`);
      assert.deepEqual(row.cfg, PROCONFIG2[b.name] ?? null, `${b.name}: proconfig ${JSON.stringify(row.cfg)}`);
    }
  } finally {
    await c.end();
  }
});
