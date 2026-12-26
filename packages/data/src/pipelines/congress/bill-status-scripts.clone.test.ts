/**
 * The clone cases of bill-status-scripts.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test, before } from "node:test";
import assert from "node:assert/strict";
import type { QueryResult } from "pg";
import { isPassageQuestion } from "./bill-status";
import { evidenceLib, RESULTS } from "../../__tests__/lib/bill-status-scripts";
import { openClone } from "../../__tests__/lib/clone-db";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lib: any;
before(async () => {
  lib = await evidenceLib();
});

test("cc-185 the scripts' SQL parses and plans against the real schema (rule 158)", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  const id = "00000000-0000-0000-0000-000000000001";
  const stmts: Array<[string, string]> = [
    ["senate_rolls", lib.SENATE_ROLLS_SQL()],
    ["federal_bills", lib.FEDERAL_BILLS_SQL([id])],
    ["live_status", lib.LIVE_STATUS_SQL([id])],
    ["advance_apply", lib.ADVANCE_APPLY_SQL([id, id], "passed_chamber")],
    ["mint_candidates", lib.MINT_ARTIFACT_CANDIDATES_SQL()],
    ["direct_repair", lib.DIRECT_REPAIR_SQL([{ proposal_id: id, current_status: "failed", new_status: "floor_vote" }])],
    ["voice_vote", lib.VOICE_VOTE_CANDIDATES_SQL()],
    ["proposals_tuples", lib.PROPOSALS_TUPLES_SQL()],
    ["passage_predicate", `SELECT 1 FROM public.votes v WHERE ${lib.sqlIsPassage("v.vote_question")} AND ${lib.sqlResultPassed("v.metadata->>'vote_result'")}`],
  ];
  try {
    for (const [name, sql] of stmts) {
      await client.query(`PREPARE cc185_${name} AS ${sql}`);
      await client.query(`DEALLOCATE cc185_${name}`);
    }
  } finally {
    await client.end();
  }
});

test("cc-185 the SQL result predicate classifies like voteResultClass (run on the clone, no table)", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    for (const r of RESULTS) {
      const { rows }: QueryResult<{ passed: boolean }> = await client.query(`SELECT ${lib.sqlResultPassed("$1::text")} AS passed`, [r]);
      assert.equal(rows[0]!.passed, lib.voteResultClass(r) === "passed", JSON.stringify(r));
    }
    for (const q of [...(lib.PASSAGE_QUESTIONS as string[]), "On Ordering the Previous Question", "  On   Passage "]) {
      const { rows }: QueryResult<{ p: boolean }> = await client.query(`SELECT ${lib.sqlIsPassage("$1::text")} AS p`, [q]);
      assert.equal(rows[0]!.p, isPassageQuestion(q), JSON.stringify(q));
    }
  } finally {
    await client.end();
  }
});
