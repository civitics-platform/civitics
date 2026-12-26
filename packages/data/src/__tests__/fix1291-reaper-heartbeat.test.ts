/**
 * FIX-1291 (cc-214) — `*_fix1291_reaper_heartbeat_usaspending_hold.sql`.
 *
 * Runs via:  tsx --test src/__tests__/fix1291-reaper-heartbeat.test.ts
 *
 * Source anchors (no DB, run in CI): reap_stale_sync_log's age predicate reads
 * metadata.heartbeat_at before started_at; the hold rows for usaspending_bulk
 * and usaspending_bulk_assistance are present, with a `note` (NOT NULL) and a
 * hold_reason a FIX-950 session release cannot clear; no proconfig.
 *
 * Rule 34 — the body is 20260731000000's body with ONLY the intended lines
 * changed: an LCS line diff must remove and add exactly the lines in EDIT.
 *
 * Rule 105 — the predicate checker is also run against the 0731 body, and must
 * reject it.
 *
 * Against the local DB (skipped when unreachable): the live prosrc equals the
 * file's body, the two hold rows exist, and — inside a rolled-back transaction —
 * a row 2 h old with a fresh heartbeat survives reap_stale_sync_log(60) while
 * the same row with a 2-hour-old heartbeat is reaped. RED before
 * `migration up --local`.
 *
 * FIX-1505: the cases that open the local clone are in fix1291-reaper-heartbeat.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { MIGRATIONS, SIGNATURE, read, migration, body } from "./lib/fix1291-reaper-heartbeat";

const PRIOR = "20260731000000_fix944_resumable_donor_rollup.sql";

const stripComments = (s: string) => s.replace(/--[^\n]*/g, "");

/** The checker: does this body measure staleness from the heartbeat first? */
function readsHeartbeatFirst(b: string): boolean {
  const code = stripComments(b).replace(/\s+/g, " ");
  return (
    /COALESCE\( CASE WHEN dsl\.metadata->>'heartbeat_at' ~ '[^']+' THEN \(dsl\.metadata->>'heartbeat_at'\)::timestamptz END, dsl\.started_at\) < NOW\(\) - \(stale_minutes::text \|\| ' minutes'\)::interval/.test(code) &&
    !/AND dsl\.started_at < NOW\(\)/.test(code)
  );
}

/** LCS line diff: the lines only in `a` (removed) and only in `b` (added). */
function lineDiff(a: string, b: string): { removed: string[]; added: string[] } {
  const A = a.split("\n");
  const B = b.split("\n");
  const n = A.length;
  const m = B.length;
  const L: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = L[i] as Uint16Array;
    const next = L[i + 1] as Uint16Array;
    for (let j = m - 1; j >= 0; j--) {
      row[j] = A[i] === B[j] ? (next[j + 1] as number) + 1 : Math.max(next[j] as number, row[j + 1] as number);
    }
  }
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { i++; j++; }
    else if ((L[i + 1] as Uint16Array)[j]! >= (L[i] as Uint16Array)[j + 1]!) removed.push(A[i++] as string);
    else added.push(B[j++] as string);
  }
  while (i < n) removed.push(A[i++] as string);
  while (j < m) added.push(B[j++] as string);
  return { removed, added };
}

/** Rule 34: the complete list of lines the body may lose and gain against 0731. */
const EDIT = {
  removed: [
    "             'cron.job_run_details.end_time.')",
    "     AND dsl.started_at < NOW() - (stale_minutes::text || ' minutes')::interval",
  ],
  added: [
    "             'cron.job_run_details.end_time. Reaped because the row''s last '",
    "             'heartbeat (metadata.heartbeat_at, FIX-1291) - or started_at, '",
    "             'when it never stamped one - is older than reap_stale_minutes.')",
    "     -- FIX-1291: a row that heartbeats is alive, however old it is.",
    "     AND COALESCE(",
    "           CASE WHEN dsl.metadata->>'heartbeat_at' ~ '^\\d{4}-\\d{2}-\\d{2}[ T]'",
    "                THEN (dsl.metadata->>'heartbeat_at')::timestamptz END,",
    "           dsl.started_at)",
    "         < NOW() - (stale_minutes::text || ' minutes')::interval",
  ],
};

test("the reaper reads metadata.heartbeat_at before started_at (and the 0731 body does not — rule 105)", () => {
  assert.equal(readsHeartbeatFirst(body(migration())), true);
  assert.equal(readsHeartbeatFirst(body(read(path.join(MIGRATIONS, PRIOR)))), false, "the checker rejects the age-only body");
});

test("rule 34: the body is 0731's with exactly the predicate + reap_note lines changed", () => {
  const d = lineDiff(body(read(path.join(MIGRATIONS, PRIOR))), body(migration()));
  assert.deepEqual(d.removed, EDIT.removed);
  assert.deepEqual(d.added, EDIT.added);
});

test("no proconfig; grants restated as 0731 stated them; the signature is unchanged", () => {
  const src = migration();
  const header = src.slice(src.indexOf(SIGNATURE), src.indexOf("AS $$", src.indexOf(SIGNATURE)));
  assert.doesNotMatch(header, /\bSET\b/, "a proconfig would make the routine atomic and is not wanted here");
  assert.match(src, /^GRANT EXECUTE ON FUNCTION public\.reap_stale_sync_log\(INT\) TO service_role;$/m);
  assert.match(src, /^GRANT EXECUTE ON FUNCTION public\.reap_stale_sync_log\(INT\) TO authenticated;$/m);
  assert.match(src, /RETURNS TABLE\(id UUID, pipeline TEXT, reaped_at TIMESTAMPTZ\)/);
});

test("the hold rows: both usaspending pipelines, note present, not a session-release hold", () => {
  const code = stripComments(migration());
  const ins = code.slice(code.indexOf("INSERT INTO public.rollup_watch_overrides"));
  assert.match(ins, /\(pipeline, held_since, hold_reason, note\)/, "note is NOT NULL on this table");
  for (const p of ["usaspending_bulk", "usaspending_bulk_assistance"]) {
    assert.match(ins, new RegExp(`\\('${p}', now\\(\\),\\s*'FIX-1291 — dispatch-only since 2026-10-08`), p);
  }
  assert.match(ins, /ON CONFLICT \(pipeline\) DO NOTHING;/);
  assert.doesNotMatch(ins, /'prod session held: /, "clearGuardedHolds() would clear a hold spelled that way");
});
