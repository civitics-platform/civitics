/**
 * The clone cases of dispatcher-n2.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { QueryResult } from "pg";
import { atCurrentPins } from "./lib/migration-text";
import { N2, prosrc, md5 } from "./lib/dispatcher-n2";
import { openClone } from "./lib/clone-db";

/** prod_op_gate's live body: N2's, or FIX-1342's (cc-247) once 20261025000000 is applied. */
const GATE_N2_MD5 = "e3e543cd9a30a4b0dca2b52b159410a0";
const GATE_RECUT_MD5 = "1d3507cd4b71439f0cfff51cde49b9d8";
/** …or the (d) re-cut's (cc-264) once 20261108001000 is applied. */
const GATE_D_RECUT_MD5 = "6488601cf8c09287d540989c0e0fd074";
/** dispatch_one_unit / get_dispatcher_status live: N2's, or FIX-1354's (cc-251) once 20261027000000 is applied (its pins: dispatcher-r4.test.ts). */
const R4_MD5: Record<string, string> = {
  dispatch_one_unit: "64c8271e7601095d275c68eff5187931",
  get_dispatcher_status: "4c30523742e280a4b48ea2ec390654d6",
};
/** dispatch_one_unit live: FIX-1361's (cc-253) once 20261029000000 is applied (its pin: dispatcher-r5.test.ts). */
const R5_DISPATCH_MD5 = "d6a9073bcc4d9084b9d7994324a89b18";
/** cc-360: run_entity_connections_rebuild as FIX-1484's file 2 (20261203003000) left it. */
const EC_FIX1484_MD5 = "c7d7bacc253e50a7e18e4b33fc7bb6aa";
/** cc-384: run_entity_connections_rebuild as FIX-1493's file 1 (20261208002000) left it. */
const EC_FIX1493_MD5 = "9f795bfc94c13afdf67f2ad624f5b4f8";

test("local: when N2 is applied, the live bodies are this file's (the ec procedure's pin moved here from work-mem-allowances)", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const has = await c.query("SELECT 1 FROM pg_proc WHERE proname = 'consume_gha_dispatch_request' AND pronamespace = 'public'::regnamespace");
    if (has.rowCount === 0) {
      t.skip("FIX-1336 not applied on this DB");
      return;
    }
    const src = N2();
    for (const [name, regproc, kind] of [
      ["dispatch_one_unit", "public.dispatch_one_unit(text)", "FUNCTION"],
      ["get_dispatcher_status", "public.get_dispatcher_status()", "FUNCTION"],
      ["prod_op_gate", "public.prod_op_gate(integer, timestamptz)", "FUNCTION"],
      ["run_entity_connections_rebuild", "public.run_entity_connections_rebuild(text, integer)", "PROCEDURE"],
    ] as const) {
      const r: QueryResult<{ s: string; cfg: string[] | null }> = await c.query(
        `SELECT prosrc AS s, proconfig AS cfg FROM pg_proc WHERE oid = '${regproc}'::regprocedure`);
      const live = r.rows[0]?.s.replace(/\r\n/g, "\n");
      // 20261025000000 (cc-247, FIX-1342) replaced prod_op_gate; its pin is
      // prod-op-gate-recut.test.ts. Either body passes here, nothing else.
      // cc-267 (FIX-1392) moved it again: PIN_LINEAGE names the live body.
      if (name === "prod_op_gate") assert.ok([GATE_N2_MD5, GATE_RECUT_MD5, GATE_D_RECUT_MD5, atCurrentPins(GATE_D_RECUT_MD5)].includes(md5(live ?? "")), `${name} live body is none of N2's, FIX-1342's, FIX-1377's or its lineage`);
      // 20261027000000 (cc-251, FIX-1354) replaced these two, and 20261029000000
      // (cc-253, FIX-1361) dispatch_one_unit again; any of those bodies passes, nothing else.
      else if (R4_MD5[name] !== undefined && [R4_MD5[name], atCurrentPins(R4_MD5[name]!)].includes(md5(live ?? ""))) continue;
      // cc-292 (FIX-1421) moved it again: PIN_LINEAGE names the live body.
      else if (name === "dispatch_one_unit" && [R5_DISPATCH_MD5, atCurrentPins(R5_DISPATCH_MD5)].includes(md5(live ?? ""))) continue;
      // cc-360 (FIX-1484, 20261203003000) replaced the ec procedure: the N2
      // file's body or file 2's, nothing else; proconfig is still checked below.
      // cc-384 (FIX-1493, 20261208002000) replaced it again: that body passes too.
      else if (name === "run_entity_connections_rebuild" && [EC_FIX1484_MD5, EC_FIX1493_MD5].includes(md5(live ?? ""))) { /* FIX-1484 file 2's or FIX-1493 file 1's body */ }
      else assert.equal(live, prosrc(src, name, kind), `${name} live body is neither the N2 file's nor FIX-1354's`);
      if (kind === "PROCEDURE") assert.equal(r.rows[0]?.cfg, null, `${name} COMMITs; proconfig must stay NULL`);
    }
  } finally {
    await c.end();
  }
});
