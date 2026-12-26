/**
 * FIX-1195 — promote_candidate_to_elected()'s source_ids precedence.
 *
 * Runs via:  tsx --test src/pipelines/congress/promote-rpc-precedence.test.ts
 *
 * The bug this pins is a one-character-class mistake that no type system and no
 * test could have caught, because the COMMENT above it stated the rule
 * correctly: jsonb `a || b` keeps the RIGHT operand on key conflict, and the
 * function wrote `(c.source_ids || e.source_ids)` — elected on the right — so
 * the elected row's keys won and the surviving candidate row lost its own
 * fec_candidate_id on every single promotion.
 *
 * Both halves are asserted, the grant-staff-idempotency precedent:
 *   - the SOURCE anchor runs everywhere, CI with no database included, and is
 *     the half that would catch a future re-inversion;
 *   - the BEHAVIOURAL half runs the four cases against a reachable database and
 *     rolls back. `supabase/tests/verify_fix1195.sql` is the same four cases in
 *     plain SQL for running by hand.
 *
 * FIX-1279 adds the identity-field precedence (elected first) on both halves;
 * it is CASE 5 in verify_fix1195.sql. FIX-1278 adds the official_redirects row
 * the promotion writes for the id it deletes; it is CASE 6.
 *
 * FIX-1505: the cases that open the local clone are in promote-rpc-precedence.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

// The NEWEST definition of the function, because a source anchor guards the
// LIVE body, not a superseded file. FIX-1279 (20261005200000) re-states the
// FIX-1195 body verbatim apart from the six identity fields, FIX-1278
// (20261006010000) re-states the FIX-1279 body verbatim plus the two
// official_redirects statements, and FIX-1427 (20261126005000) re-states the
// FIX-1278 body verbatim plus the data_flags block, so the earlier anchors
// below read it unchanged.
const MIGRATION = path.join(
  __dirname, "..", "..", "..", "..", "..",
  "supabase", "migrations", "20261126005000_fix1427_promote_moves_data_flags.sql",
);
const PRIOR = path.join(path.dirname(MIGRATION), "20261006010000_fix1278_official_redirects.sql");
const REVERT = path.join(path.dirname(MIGRATION), "..", "..", "scripts", "fix1427-revert-promote-data-flags.sql");

/** The function's dollar-quoted body text, from its CREATE OR REPLACE to `END $$;`. */
function fnText(src: string): string {
  const a = src.indexOf("CREATE OR REPLACE FUNCTION promote_candidate_to_elected(");
  assert.notEqual(a, -1, "no CREATE OR REPLACE FUNCTION promote_candidate_to_elected(");
  const b = src.indexOf("\nEND $$;", a);
  assert.notEqual(b, -1, "no END $$;");
  return src.slice(a, b + "\nEND $$;".length);
}

// ---------------------------------------------------------------------------
// Source anchors — run everywhere, including CI with no database.
// ---------------------------------------------------------------------------

test("FIX-1195: the merge puts the CANDIDATE on the right of ||", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  assert.match(
    src,
    /SELECT \(e\.source_ids \|\| c\.source_ids\)/,
    "the candidate's source_ids must be the RIGHT operand — it is the row that survives",
  );
  assert.doesNotMatch(
    src,
    /SELECT \(c\.source_ids \|\| e\.source_ids\)/,
    "(c || e) is the FIX-1195 inversion: it hands every conflicted key to the row being deleted",
  );
});

test("FIX-1195: the losing id is filed as a PRIOR claim, never as a retired one", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  // prior_fec_candidate_ids is inside authoritativeClaims(), so it keeps a
  // claim and blocks the cn{yy} re-mint. merged_fec_candidate_ids is filtered
  // OUT of authoritativeClaims by design (FIX-955), so filing there would leave
  // the id unheld — the same zero-holder state the fix exists to prevent.
  assert.match(src, /jsonb_set\(\s*v_merged_source_ids, '\{prior_fec_candidate_ids\}'/);
  assert.doesNotMatch(
    src,
    /jsonb_set\([\s\S]{0,80}'\{merged_fec_candidate_ids\}'/,
    "the promotion must not RETIRE the losing id — nothing else holds it",
  );
});

test("FIX-1195: the function takes no SET clause (FIX-1128 / transaction control)", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const m = src.match(/CREATE OR REPLACE FUNCTION promote_candidate_to_elected[\s\S]*?AS \$\$/);
  assert.ok(m, "function header not found");
  assert.doesNotMatch(m[0], /\bSET\s+\w+\s*=/, "a proconfig SET cannot bound this and blocks COMMIT");
});

test("FIX-1279: the six identity fields read the elected row first; full_name is written", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  for (const col of ["full_name", "first_name", "last_name", "district_name", "photo_url", "website_url"]) {
    assert.match(
      src,
      new RegExp(`^\\s+${col}\\s+= COALESCE\\(e\\.${col},\\s+c\\.${col}\\),$`, "m"),
      `${col} must be COALESCE(e.${col}, c.${col}) — congress.gov is authoritative for a sitting member`,
    );
    assert.doesNotMatch(src, new RegExp(`COALESCE\\(c\\.${col},`), `${col}: the candidate-first form is the FIX-1279 bug`);
  }
});

test("FIX-1279: party and the term dates stay candidate-first (out of scope)", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  for (const col of ["party", "term_start", "term_end"]) {
    assert.match(src, new RegExp(`^\\s+${col}\\s+= COALESCE\\(c\\.${col},\\s+e\\.${col}\\),$`, "m"), col);
  }
});

test("FIX-1278: the retired id is recorded BEFORE the elected row is deleted", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const del = src.indexOf("DELETE FROM officials WHERE id = p_elected_id;");
  const repoint = src.indexOf(
    "UPDATE public.official_redirects SET new_id = p_candidate_id, merged_at = now()\n    WHERE new_id = p_elected_id;",
  );
  const record = src.indexOf(
    "INSERT INTO public.official_redirects (old_id, new_id, reason)\n    VALUES (p_elected_id, p_candidate_id, 'promotion')",
  );
  assert.ok(del > 0, "the DELETE FROM officials line is gone");
  assert.ok(repoint > 0, "the chain-collapse UPDATE is missing — a redirect to the deleted row would dangle");
  assert.ok(record > 0, "the INSERT of the retired id is missing — its page 404s");
  assert.ok(repoint < record && record < del, "re-point, then record, then delete — in that order");
});

test("FIX-1427: the body is FIX-1278's verbatim plus the one data_flags block; the revert is FIX-1278's verbatim", () => {
  const now = fnText(fs.readFileSync(MIGRATION, "utf8"));
  const prior = fnText(fs.readFileSync(PRIOR, "utf8"));
  const anchor = "  -- Derived, self-healing surfaces:";
  const at = now.indexOf("  -- FIX-1427: data_flags (FIX-401)");
  const end = now.indexOf(anchor);
  assert.ok(at > 0 && end > at, "the block sits before the derived surfaces");
  assert.equal(now.slice(0, at) + now.slice(end), prior, "nothing outside the block changed");
  const block = now.slice(at, end);
  // The candidate wins a collision (as user_follows), behind an EXISTS: service_role has no DELETE on data_flags.
  assert.match(block, /IF EXISTS \(SELECT 1 FROM data_flags e[\s\S]*?\) THEN\n {4}DELETE FROM data_flags e\n {5}USING data_flags c\n/);
  assert.match(block, /AND c\.flagger_user_id = e\.flagger_user_id\n\s+AND c\.reason = e\.reason;\n {2}END IF;/);
  assert.ok(block.includes("  UPDATE data_flags SET entity_id = p_candidate_id\n    WHERE entity_type = 'official' AND entity_id = p_elected_id;\n"));
  assert.equal(fnText(fs.readFileSync(REVERT, "utf8")), prior, "the revert restores the prior body verbatim");
});

test("FIX-1279: the migration is the newest definition of the function", () => {
  // Pinning a superseded file would leave the anchors guarding a body prod no
  // longer runs. Any later CREATE OR REPLACE must move MIGRATION with it.
  const dir = path.dirname(MIGRATION);
  const definers = fs.readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .filter((f) => /CREATE OR REPLACE FUNCTION (public\.)?promote_candidate_to_elected\s*\(/.test(fs.readFileSync(path.join(dir, f), "utf8")))
    .sort();
  assert.equal(definers[definers.length - 1], path.basename(MIGRATION));
});
