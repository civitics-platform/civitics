-- =============================================================================
-- FIX-1478 (cc-353 B1) — READ the search index's former members of Congress
-- after the first daily rebuilds on the new body. Read-only; one statement,
-- one jsonb_pretty row.
--
-- From: cc-347's read 5 (officials by status, the chamber facet, the last
-- daily `rebuild_entity_search_index` units). Added for cc-353: the `former`
-- rows beside the inactive bioguide officials less FIX-939's merge stubs
-- (both directions of the difference, each row named with its updated_at
-- beside the index's refreshed_at); `former` rows carrying a chamber or an
-- activity_at; the rows carrying `metadata.former_member_promotion` in the
-- index and their labels; Sherrod Brown's index row.
--
-- "Inactive bioguide official" is the rebuild body's own predicate:
-- NOT is_active AND source_ids ? 'congress_gov', less any merge-stub key.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1478-read-search-index.sql
-- =============================================================================
WITH ib AS (
  SELECT o.id, o.full_name, o.role_title, o.tier, o.updated_at,
         o.source_ids ->> 'congress_gov' AS bioguide,
         (o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']) AS merge_stub
    FROM public.officials o
   WHERE NOT o.is_active AND o.source_ids ? 'congress_gov'
), pr AS (
  SELECT o.id, o.full_name, o.role_title, o.tier, o.is_active, o.updated_at
    FROM public.officials o
   WHERE o.metadata ? 'former_member_promotion'
), idx AS (
  SELECT e.entity_id, e.display_name, e.secondary_label, e.status, e.chamber, e.activity_at,
         e.state, e.party, e.primary_source, e.connection_count, e.refreshed_at
    FROM public.entity_search_index e
   WHERE e.kind = 'official'
), stamp AS (
  SELECT min(refreshed_at) AS lo, max(refreshed_at) AS hi FROM idx
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'index_refreshed_at', (SELECT jsonb_build_array(lo, hi) FROM stamp),
  'index_official_by_status', (SELECT jsonb_object_agg(coalesce(status, '<null>'), n) FROM (SELECT status, count(*) AS n FROM idx GROUP BY 1) x),
  'chamber_facet', (SELECT jsonb_object_agg(coalesce(chamber, '<null>'), n) FROM (SELECT chamber, count(*) AS n FROM idx GROUP BY 1) x),
  'inactive_bioguide_officials', (SELECT count(*) FROM ib),
  'inactive_bioguide_merge_stubs', (SELECT count(*) FROM ib WHERE merge_stub),
  'inactive_bioguide_less_stubs', (SELECT count(*) FROM ib WHERE NOT merge_stub),
  'inactive_bioguide_by_tier_role', (SELECT jsonb_object_agg(k, n) FROM (SELECT coalesce(tier, '<null>') || ' / ' || coalesce(role_title, '<null>') AS k, count(*) AS n FROM ib WHERE NOT merge_stub GROUP BY 1) x),
  'former_rows', (SELECT count(*) FROM idx WHERE status = 'former'),
  'former_not_in_set', (SELECT jsonb_agg(jsonb_build_object('id', i.entity_id, 'name', i.display_name, 'label', i.secondary_label)) FROM idx i
                         WHERE i.status = 'former' AND NOT EXISTS (SELECT 1 FROM ib WHERE ib.id = i.entity_id AND NOT ib.merge_stub)),
  'set_not_former', (SELECT jsonb_agg(jsonb_build_object('id', ib.id, 'name', ib.full_name, 'bioguide', ib.bioguide, 'tier', ib.tier, 'updated_at', ib.updated_at,
                                                         'changed_since_refresh', ib.updated_at > (SELECT hi FROM stamp),
                                                         'index_status', (SELECT i.status FROM idx i WHERE i.entity_id = ib.id)))
                      FROM ib WHERE NOT ib.merge_stub AND NOT EXISTS (SELECT 1 FROM idx i WHERE i.entity_id = ib.id AND i.status = 'former')),
  'former_with_chamber', (SELECT count(*) FROM idx WHERE status = 'former' AND chamber IS NOT NULL),
  'former_with_activity_at', (SELECT count(*) FROM idx WHERE status = 'former' AND activity_at IS NOT NULL),
  'former_labels', (SELECT jsonb_object_agg(coalesce(secondary_label, '<null>'), n) FROM (SELECT secondary_label, count(*) AS n FROM idx WHERE status = 'former' GROUP BY 1) x),
  'former_sample', (SELECT jsonb_agg(to_jsonb(s)) FROM (SELECT * FROM idx WHERE status = 'former' AND (chamber IS NOT NULL OR activity_at IS NOT NULL) LIMIT 5) s),
  'promoted_rows', (SELECT count(*) FROM pr),
  'promoted_in_index', (SELECT count(*) FROM pr JOIN idx i ON i.entity_id = pr.id),
  'promoted_in_index_former', (SELECT count(*) FROM pr JOIN idx i ON i.entity_id = pr.id WHERE i.status = 'former'),
  'promoted_label_former', (SELECT count(*) FROM pr JOIN idx i ON i.entity_id = pr.id WHERE i.secondary_label LIKE 'Former%'),
  'promoted_missing', (SELECT jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.full_name, 'tier', pr.tier, 'is_active', pr.is_active, 'updated_at', pr.updated_at))
                         FROM pr WHERE NOT EXISTS (SELECT 1 FROM idx i WHERE i.entity_id = pr.id AND i.status = 'former' AND i.secondary_label LIKE 'Former%')),
  'sherrod_brown', (SELECT to_jsonb(i) FROM idx i WHERE i.entity_id = 'd758a091-fa36-47d4-b2b0-e264d41f1fc2'),
  'daily_units', (SELECT jsonb_agg(jsonb_build_object('started_at', started_at, 'status', status,
                                                      'search_s', (metadata -> 'unit_seconds' ->> 'rebuild_entity_search_index')::numeric,
                                                      'wall_s', (metadata ->> 'elapsed_seconds')::numeric,
                                                      'units_ok', metadata ->> 'units_ok', 'units', metadata ->> 'units',
                                                      'unit_failures', metadata -> 'unit_failures') ORDER BY started_at DESC)
                    FROM (SELECT * FROM public.data_sync_log
                           WHERE pipeline = 'refresh_derived_mvs' AND metadata ->> 'cadence' IS DISTINCT FROM 'weekly'
                           ORDER BY started_at DESC LIMIT 5) d)
)) AS b1;
