-- =============================================================================
-- FIX-1464 (cc-353 B2) — READ the former members' rows a day after the apply.
-- Read-only; one statement, one jsonb_pretty row.
--
-- From: cc-345 §4's read-backs (rows carrying former_member_promotion by tier,
-- is_active and primary_source; bioguide-keyed rows by tier and is_active;
-- bioguides on two rows; candidates carrying a bioguide). Added for cc-353:
-- every promoted row no longer former and inactive, whole less metadata;
-- every `congress_officials` row of data_sync_log since 2026-12-01T02:00Z;
-- the rows for T000493 (Mark Tedford, OK-1) and H001082 (Kevin Hern), whole
-- less metadata.
--
-- "Bioguide-keyed" is source_ids ? 'congress_gov', the key officials.ts and
-- the search rebuild read.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1464-read-day-after.sql
-- =============================================================================
WITH bg AS (
  SELECT o.id, o.tier, o.is_active, btrim(o.source_ids ->> 'congress_gov') AS bioguide
    FROM public.officials o
   WHERE o.source_ids ? 'congress_gov'
), pr AS (
  SELECT o.* FROM public.officials o WHERE o.metadata ? 'former_member_promotion'
), two AS (
  SELECT bioguide, count(DISTINCT id) AS n, jsonb_agg(jsonb_build_object('id', id, 'tier', tier, 'is_active', is_active)) AS rows_
    FROM bg GROUP BY bioguide HAVING count(DISTINCT id) > 1
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'promoted_rows', (SELECT count(*) FROM pr),
  'promoted_by_tier_active_source', (SELECT jsonb_object_agg(k, n) FROM (SELECT coalesce(tier, '<null>') || ' / ' || is_active::text || ' / ' || coalesce(primary_source, '<null>') AS k, count(*) AS n FROM pr GROUP BY 1) x),
  'promoted_not_former_inactive', (SELECT jsonb_agg(to_jsonb(p) - 'metadata') FROM pr p WHERE p.tier IS DISTINCT FROM 'former' OR p.is_active),
  'promoted_updated_since_apply', (SELECT jsonb_build_object('n', count(*), 'max_updated_at', max(updated_at)) FROM pr WHERE updated_at > '2026-12-01T02:00Z'),
  'bioguide_rows_by_tier_active', (SELECT jsonb_object_agg(k, n) FROM (SELECT coalesce(tier, '<null>') || ' / ' || is_active::text AS k, count(*) AS n FROM bg GROUP BY 1) x),
  'bioguide_rows', (SELECT count(*) FROM bg),
  'bioguides_on_two_rows', (SELECT count(*) FROM two),
  'bioguides_on_two_rows_list', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'n', n, 'rows', rows_)) FROM two),
  'candidates_carrying_bioguide', (SELECT count(*) FROM bg WHERE tier = 'candidate'),
  'congress_officials_runs', (SELECT jsonb_agg(jsonb_build_object('id', id, 'started_at', started_at, 'completed_at', completed_at, 'status', status,
                                                                  'inserted', rows_inserted, 'updated', rows_updated, 'failed', rows_failed,
                                                                  'error', error_message, 'metadata', metadata) ORDER BY started_at)
                                FROM public.data_sync_log WHERE pipeline = 'congress_officials' AND started_at >= '2026-12-01T02:00Z'),
  'T000493', (SELECT jsonb_agg(to_jsonb(o) - 'metadata') FROM public.officials o WHERE o.source_ids ->> 'congress_gov' = 'T000493'),
  'H001082', (SELECT jsonb_agg(to_jsonb(o) - 'metadata') FROM public.officials o WHERE o.source_ids ->> 'congress_gov' = 'H001082'),
  'tedford_by_name', (SELECT jsonb_agg(jsonb_build_object('id', id, 'full_name', full_name, 'tier', tier, 'is_active', is_active, 'role_title', role_title, 'source_ids', source_ids, 'created_at', created_at))
                        FROM public.officials WHERE full_name ILIKE '%Tedford%')
)) AS b2;
