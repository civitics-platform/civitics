/**
 * The clone cases of fr-rewrite-drain.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import { EC_PARTIAL_MONEY_EDGE_DONORS, EC_REBUILD_DONOR_EDGES, EC_STALE_MONEY_EDGE_DELETE } from "./fr-rewrite-drain";
import { openClone } from "../__tests__/lib/clone-db";

test("FIX-1210 the EC delete PARSES against the real schema", async (t) => {
  // This is the test that would have caught it. The assertions above regex a
  // string, and a string cannot know that `connection_type` is an enum or that
  // `evidence_id` was never a column. Only the server knows. PREPARE parses and
  // plans without executing, so this touches no rows.
  const client = await openClone(t);
  if (!client) return;
  try {
    await client.query(`PREPARE ec_stale_check (uuid[], text[]) AS ${EC_STALE_MONEY_EDGE_DELETE}`);
    await client.query("DEALLOCATE ec_stale_check");
    // FIX-1211 — the partial-donor read and the rebuild call, same treatment
    // (rule 158). The rebuild PREPARE needs 20261003020000 applied locally.
    await client.query(`PREPARE ec_partial_check (uuid[], text[]) AS ${EC_PARTIAL_MONEY_EDGE_DONORS}`);
    await client.query("DEALLOCATE ec_partial_check");
    await client.query(`PREPARE ec_rebuild_check (uuid[]) AS ${EC_REBUILD_DONOR_EDGES}`);
    await client.query("DEALLOCATE ec_rebuild_check");
  } finally {
    await client.end();
  }
});
