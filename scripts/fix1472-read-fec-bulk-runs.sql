-- =============================================================================
-- FIX-1472 / FIX-1464 (cc-374 B11) — READ the fec-bulk runs since the
-- weekend's nightlies, what the match index saw, and whether a run minted a
-- row on an adopted former member's FEC id. Read-only; one statement, one
-- jsonb_pretty row. --timeout 30s.
--
-- Why a new file: no committed read prints a fec_bulk row's
-- inactive_claimants_indexed (FIX-1472, cc-346), and fix1464-read-day-after.sql
-- reads the promoted rows, not the rows created on their ids since.
--
-- Reads:
--   runs        every `fec_bulk` row of data_sync_log started after
--               2026-12-05T20:00Z: start, end, status, rows, its metadata's
--               inactive_claimants_indexed, the metadata keys.
--   new_on_adopted
--               every officials row created after 2026-12-01T02:27:57Z (cc-345's
--               apply) that holds, as its live (fec_candidate_id / fec_id),
--               prior (prior_fec_candidate_ids), merged or retired
--               (merged_fec_candidate_ids / merged_fec_candidate_id) id, an id
--               a row carrying metadata.former_member_promotion holds.
--               Expected none.
--   promoted_live_claims
--               for each promoted row, how many OTHER rows claim its live
--               fec_candidate_id under any key. Expected 0.
--   inactive_collisions
--               the six ids the 12-06 run's FIX-941 match-index lines marked
--               `(candidate, inactive) KEEPS the slot`: each row claiming the
--               id, by key, with tier, is_active, role_title. FIX-1474's class
--               is the inactive row holding it as fec_candidate_id and the
--               active row as a name-derived fec_id.
--
-- Plan: data_sync_log by idx_data_sync_log_pipeline from a literal floor;
-- officials (about 33,500 rows) whole, once, into the claims set.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1472-read-fec-bulk-runs.sql
-- =============================================================================
WITH claims AS (
  SELECT o.id AS official_id, btrim(c.fec) AS fec, c.k
    FROM public.officials o
   CROSS JOIN LATERAL (
     SELECT o.source_ids ->> 'fec_candidate_id', 'fec_candidate_id'
     UNION ALL SELECT o.source_ids ->> 'fec_id', 'fec_id'
     UNION ALL SELECT o.source_ids ->> 'merged_fec_candidate_id', 'merged_fec_candidate_id'
     UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(o.source_ids -> 'prior_fec_candidate_ids') = 'array' THEN o.source_ids -> 'prior_fec_candidate_ids' ELSE '[]'::jsonb END), 'prior_fec_candidate_ids'
     UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(o.source_ids -> 'merged_fec_candidate_ids') = 'array' THEN o.source_ids -> 'merged_fec_candidate_ids' ELSE '[]'::jsonb END), 'merged_fec_candidate_ids'
   ) c(fec, k)
   WHERE c.fec IS NOT NULL AND btrim(c.fec) <> ''
), promoted AS (
  SELECT o.id, o.full_name, o.tier, o.is_active, btrim(o.source_ids ->> 'fec_candidate_id') AS live
    FROM public.officials o WHERE o.metadata ? 'former_member_promotion'
), promoted_ids AS (
  SELECT DISTINCT c.fec FROM claims c JOIN promoted p ON p.id = c.official_id
), six(fec) AS (
  VALUES ('H2CA01177'), ('H4FL07137'), ('H2NJ01138'), ('H6MT02150'), ('H4IL09090'), ('H8VA05106')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
              'id', left(l.id::text, 8), 'status', l.status, 'started', l.started_at, 'completed', l.completed_at,
              'ins', l.rows_inserted, 'upd', l.rows_updated, 'fail', l.rows_failed,
              'inactive_claimants_indexed', l.metadata -> 'inactive_claimants_indexed',
              'meta_keys', (SELECT jsonb_agg(k) FROM jsonb_object_keys(COALESCE(l.metadata, '{}'::jsonb)) k),
              'err', left(l.error_message, 200)) ORDER BY l.started_at)
             FROM public.data_sync_log l
            WHERE l.pipeline = 'fec_bulk' AND l.started_at > '2026-12-05T20:00Z'),
  'promoted_rows', (SELECT count(*) FROM promoted),
  'promoted_ids', (SELECT count(*) FROM promoted_ids),
  'new_on_adopted', (SELECT jsonb_agg(jsonb_build_object('official_id', o.id, 'full_name', o.full_name, 'tier', o.tier, 'is_active', o.is_active,
                                                       'role_title', o.role_title, 'created_at', o.created_at, 'source_ids', o.source_ids, 'fec', c.fec, 'key', c.k))
                       FROM claims c JOIN public.officials o ON o.id = c.official_id
                      WHERE o.created_at > '2026-12-01T02:27:57Z'
                        AND c.fec IN (SELECT fec FROM promoted_ids)
                        AND NOT (o.metadata ? 'former_member_promotion')),
  'officials_created_since_apply', (SELECT count(*) FROM public.officials WHERE created_at > '2026-12-01T02:27:57Z'),
  'promoted_live_claims', (SELECT jsonb_build_object(
                              'with_live_id', count(*) FILTER (WHERE p.live IS NOT NULL AND p.live <> ''),
                              'claimed_by_other', jsonb_agg(jsonb_build_object('promoted', p.id, 'name', p.full_name, 'live', p.live,
                                                    'others', (SELECT jsonb_agg(jsonb_build_object('official_id', c.official_id, 'key', c.k)) FROM claims c WHERE c.fec = p.live AND c.official_id <> p.id)))
                                                  FILTER (WHERE EXISTS (SELECT 1 FROM claims c WHERE c.fec = p.live AND c.official_id <> p.id)))
                            FROM promoted p),
  'inactive_collisions', (SELECT jsonb_agg(jsonb_build_object('fec', s.fec, 'rows',
                             (SELECT jsonb_agg(jsonb_build_object('official_id', o.id, 'full_name', o.full_name, 'tier', o.tier, 'is_active', o.is_active,
                                                                  'role_title', o.role_title, 'key', c.k, 'created_at', o.created_at) ORDER BY o.is_active, c.k)
                                FROM claims c JOIN public.officials o ON o.id = c.official_id WHERE c.fec = s.fec)) ORDER BY s.fec)
                            FROM six s)
)) AS b11;
