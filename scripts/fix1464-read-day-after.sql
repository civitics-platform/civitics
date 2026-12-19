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
-- Edited for cc-437 (FIX-1464's day after cc-428's apply of the 13 held
-- members, 00:57:01.922-00:57:06.027Z 2026-12-17):
--   NEW the_13          every officials row carrying one of the 13 bioguides
--                       (a literal list): bioguide, id, name, tier, is_active,
--                       role_title, updated_at.
--   NEW the_13_index    those rows' entity_search_index rows, whole less
--                       search_tsv.
--   NEW the_six_senate  for Inhofe, Loeffler, Menendez, Mullin, Romney and
--                       Sinema's rows: stored votes rows with chamber 'Senate'
--                       (count, the count created after 2026-12-17T00:57:07Z,
--                       oldest and newest voted_at), and the Senate vote_rolls
--                       rows whose casts_detail.unresolved still holds the
--                       member (count, and the LIS ids those entries print).
--                       The prompt said to read the member's LIS id from the
--                       row's own source_ids; no officials row carries one
--                       (senate-key.ts builds LIS -> bioguide in memory from
--                       the feeds and writes nothing to officials). So a held
--                       entry is matched on its own `bioguide` field against
--                       the row's congress_gov, and its `lis` is printed.
--   promoted_updated_since_apply
--                       floor 2026-12-01T02:00Z -> 2026-12-17T00:57:07Z (the
--                       old floor counted every promoted row, 192 after the
--                       apply: cc-428 contradiction 5); returns the count and
--                       each row (id, name, tier, is_active, updated_at), at
--                       most 50, in place of the count and max(updated_at).
--   congress_officials_runs
--                       floor 2026-12-01T02:00Z -> 2026-12-17T00:00Z.
--   promoted_not_former_inactive
--                       unchanged. A promoted member who returns to office
--                       (elected, active, a new term_start) reads here BY
--                       DESIGN: Sherrod Brown since the 12-16 nightly (cc-428
--                       contradiction 4), not one of the 13.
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
), t13 AS MATERIALIZED (
  SELECT o.id, o.full_name, o.tier, o.is_active, o.role_title, o.updated_at, btrim(o.source_ids ->> 'congress_gov') AS bioguide
    FROM public.officials o
   WHERE o.source_ids ? 'congress_gov'
     AND btrim(o.source_ids ->> 'congress_gov') = ANY (ARRAY['I000024','M001190','R000615','S001191','M000639','B001311','C001135',
                                                             'H001080','L000576','L000594','M001185','M001221','W000823'])
), six AS (
  SELECT * FROM t13 WHERE bioguide = ANY (ARRAY['I000024','L000594','M000639','M001190','R000615','S001191'])
), held AS MATERIALIZED (
  SELECT e ->> 'bioguide' AS bioguide, e ->> 'lis' AS lis, vr.roll_call_id
    FROM public.vote_rolls vr
   CROSS JOIN LATERAL jsonb_array_elements(vr.casts_detail -> 'unresolved') e
   WHERE vr.chamber = 'Senate' AND jsonb_typeof(vr.casts_detail -> 'unresolved') = 'array'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'promoted_rows', (SELECT count(*) FROM pr),
  'promoted_by_tier_active_source', (SELECT jsonb_object_agg(k, n) FROM (SELECT coalesce(tier, '<null>') || ' / ' || is_active::text || ' / ' || coalesce(primary_source, '<null>') AS k, count(*) AS n FROM pr GROUP BY 1) x),
  'promoted_not_former_inactive', (SELECT jsonb_agg(to_jsonb(p) - 'metadata') FROM pr p WHERE p.tier IS DISTINCT FROM 'former' OR p.is_active),
  'promoted_updated_since_apply', (SELECT jsonb_build_object('n', count(*),
                                     'rows', (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.full_name, 'tier', x.tier, 'is_active', x.is_active, 'updated_at', x.updated_at) ORDER BY x.updated_at)
                                                FROM (SELECT * FROM pr WHERE updated_at > '2026-12-17T00:57:07Z' ORDER BY updated_at LIMIT 50) x))
                                     FROM pr WHERE updated_at > '2026-12-17T00:57:07Z'),
  'bioguide_rows_by_tier_active', (SELECT jsonb_object_agg(k, n) FROM (SELECT coalesce(tier, '<null>') || ' / ' || is_active::text AS k, count(*) AS n FROM bg GROUP BY 1) x),
  'bioguide_rows', (SELECT count(*) FROM bg),
  'bioguides_on_two_rows', (SELECT count(*) FROM two),
  'bioguides_on_two_rows_list', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'n', n, 'rows', rows_)) FROM two),
  'candidates_carrying_bioguide', (SELECT count(*) FROM bg WHERE tier = 'candidate'),
  'congress_officials_runs', (SELECT jsonb_agg(jsonb_build_object('id', id, 'started_at', started_at, 'completed_at', completed_at, 'status', status,
                                                                  'inserted', rows_inserted, 'updated', rows_updated, 'failed', rows_failed,
                                                                  'error', error_message, 'metadata', metadata) ORDER BY started_at)
                                FROM public.data_sync_log WHERE pipeline = 'congress_officials' AND started_at >= '2026-12-17T00:00Z'),
  'T000493', (SELECT jsonb_agg(to_jsonb(o) - 'metadata') FROM public.officials o WHERE o.source_ids ->> 'congress_gov' = 'T000493'),
  'H001082', (SELECT jsonb_agg(to_jsonb(o) - 'metadata') FROM public.officials o WHERE o.source_ids ->> 'congress_gov' = 'H001082'),
  'tedford_by_name', (SELECT jsonb_agg(jsonb_build_object('id', id, 'full_name', full_name, 'tier', tier, 'is_active', is_active, 'role_title', role_title, 'source_ids', source_ids, 'created_at', created_at))
                        FROM public.officials WHERE full_name ILIKE '%Tedford%'),
  'the_13', (SELECT jsonb_agg(jsonb_build_object('bioguide', t.bioguide, 'id', t.id, 'name', t.full_name, 'tier', t.tier, 'is_active', t.is_active,
                                                 'role_title', t.role_title, 'updated_at', t.updated_at) ORDER BY t.bioguide, t.id) FROM t13 t),
  'the_13_index', (SELECT jsonb_agg(to_jsonb(e) - 'search_tsv' ORDER BY e.display_name)
                     FROM public.entity_search_index e JOIN t13 t ON e.kind = 'official' AND e.entity_id = t.id),
  'the_six_senate', (SELECT jsonb_agg(jsonb_build_object(
                         'bioguide', s.bioguide, 'id', s.id, 'name', s.full_name,
                         'senate_votes', v.n, 'senate_votes_created_after_apply', v.n_after, 'oldest_voted_at', v.lo, 'newest_voted_at', v.hi,
                         'rolls_still_unresolved', h.n, 'unresolved_lis', h.lis) ORDER BY s.bioguide)
                       FROM six s
                      CROSS JOIN LATERAL (SELECT count(*) AS n, count(*) FILTER (WHERE vv.created_at > '2026-12-17T00:57:07Z') AS n_after,
                                                 min(vv.voted_at) AS lo, max(vv.voted_at) AS hi
                                            FROM public.votes vv WHERE vv.official_id = s.id AND vv.chamber = 'Senate') v
                      CROSS JOIN LATERAL (SELECT count(DISTINCT hh.roll_call_id) AS n, jsonb_agg(DISTINCT hh.lis) FILTER (WHERE hh.lis IS NOT NULL) AS lis
                                            FROM held hh WHERE btrim(hh.bioguide) = s.bioguide) h)
)) AS b2;
