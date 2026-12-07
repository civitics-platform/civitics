-- =============================================================================
-- FIX-948 (cc-374 B1) — READ the nightlies on the Senate's LIS key: every
-- `congress_votes` row of data_sync_log started after 2026-12-05T20:00Z, the
-- first nightly from a tree with cc-367's key (944fce6c). Read-only; one
-- statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: no committed read prints the FIX-948 fields. cc-348's b1
-- (congress_votes rows) predates them, and the receipts files print
-- votes_skips only. The record needs, per run: senate_key and its reason,
-- senate_sitting whole, senate_resolved (members by path: lis, name_no_lis,
-- name_run), senate_unresolved whole, and whether the run wrote a Senate roll
-- whose members went through the key.
--
-- Reads, per run: start, end, status, rows (inserted / updated / failed), the
-- senate_* fields whole, vote_rolls_written; and the Senate vote_rolls rows
-- created inside the run's span (roll, date, question), with the votes stored
-- on each (votes_roll_call). Beside them: the newest Senate roll on record
-- (by vote_date) and when its row was created.
--
-- Plan: data_sync_log by idx_data_sync_log_pipeline from a literal floor;
-- vote_rolls (about 4,800 rows) whole; votes only through votes_roll_call on
-- the rolls the span names.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix948-read-senate-key-rows.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.rows_inserted, l.rows_updated, l.rows_failed, l.metadata AS m
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_votes'
     AND l.started_at > '2026-12-05T20:00Z'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
              'id', left(r.id::text, 8), 'status', r.status,
              'started', r.started_at, 'completed', r.completed_at,
              'ins', r.rows_inserted, 'upd', r.rows_updated, 'fail', r.rows_failed,
              'senate_key', r.m -> 'senate_key', 'senate_key_reason', r.m -> 'senate_key_reason', 'senate_key_ms', r.m -> 'senate_key_ms',
              'senate_sitting', r.m -> 'senate_sitting',
              'senate_feeds_last_modified', r.m -> 'senate_feeds_last_modified',
              'senate_resolved', r.m -> 'senate_resolved',
              'senate_unresolved', r.m -> 'senate_unresolved',
              'senate_unresolved_distinct', r.m -> 'senate_unresolved_distinct',
              'vote_rolls_written', r.m -> 'vote_rolls_written',
              'short_rolls', r.m -> 'short_rolls', 'skipped_rolls', r.m -> 'skipped_rolls',
              'senate_rolls_created_in_span', (
                 SELECT jsonb_agg(jsonb_build_object('roll', vr.roll_call_id, 'vote_date', vr.vote_date, 'question', vr.question, 'created_at', vr.created_at,
                                                     'votes_stored', (SELECT count(*) FROM public.votes v WHERE v.roll_call_id = vr.roll_call_id)) ORDER BY vr.roll_call_id)
                   FROM public.vote_rolls vr
                  WHERE vr.chamber = 'Senate'
                    AND vr.created_at >= r.started_at
                    AND vr.created_at <= COALESCE(r.completed_at, now())))
              ORDER BY r.started_at)
             FROM runs r),
  'newest_senate_roll', (SELECT jsonb_build_object('roll', vr.roll_call_id, 'vote_date', vr.vote_date, 'created_at', vr.created_at, 'question', vr.question)
                           FROM public.vote_rolls vr WHERE vr.chamber = 'Senate'
                          ORDER BY vr.vote_date DESC NULLS LAST, vr.roll_number DESC LIMIT 1),
  'senate_rolls_created_since_floor', (SELECT count(*) FROM public.vote_rolls vr WHERE vr.chamber = 'Senate' AND vr.created_at > '2026-12-05T20:00Z')
)) AS b1;
