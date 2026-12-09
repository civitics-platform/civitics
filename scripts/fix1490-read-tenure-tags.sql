-- =============================================================================
-- FIX-1490 (cc-376 B5) — READ the tenure tag the nightly rule tagger wrote on
-- the bioguide rows, after the first nightly on the feed's term dates
-- (FIX-1487). Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: no committed read prints `entity_tags` for officials. The
-- tenure tag (packages/data/src/pipelines/tags/rules.ts, "Tenure") is
-- tag freshman / sophomore / veteran / senior, tag_category 'pattern',
-- generated_by 'rule', metadata.years_in_office = floor of the years (of
-- 365.25 days) from officials.term_start to the tagger's now. FIX-1490 (cc-382)
-- moves it onto the page's Years-in-office clock: to term_end for an ended
-- record, and no tag for an ended record with no end. entity_tags has no
-- updated_at; the tagger clears an official's rule tags and inserts them
-- again, so created_at is the write time.
--
-- Reads:
--   named        Suozzi S001201, Kim K000394, Schiff S001150, McCarthy
--                M001165, Darline Graham G000608, Lindsey Graham G000359:
--                active, term_start, term_end, the tenure tag(s), their
--                years_in_office and created_at, and the whole years to today
--                and to term_end beside them.
--   newest_tenure_write   the newest tenure-tag created_at of any official.
--   by_tag_active         tenure tags on bioguide rows by tag and is_active.
--   tag_rules_newest      the newest `tag_rules` sync row: start, end, status.
--   inactive_not_start_to_end   inactive bioguide rows whose tenure tag's
--                years_in_office is not the whole years from term_start to
--                term_end (a null end counts as not), the count and the first
--                20 named.
--   inactive_member_null_end_tagged   inactive Senator / Representative rows
--                with a null term_end that carry a tenure tag, named.
--
-- Plan: officials read once (no index on source_ids->>'congress_gov'; about
-- 39k rows), materialized; entity_tags by idx_entity_tags_entity for the
-- bioguide rows and by idx_entity_tags_tag for the newest write;
-- data_sync_log by idx_data_sync_log_pipeline.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1490-read-tenure-tags.sql
-- =============================================================================
WITH b AS MATERIALIZED (
  SELECT o.id, o.source_ids ->> 'congress_gov' AS bioguide, o.full_name, o.role_title, o.is_active, o.term_start, o.term_end
    FROM public.officials o
   WHERE o.source_ids ? 'congress_gov'
     AND (o.source_ids ->> 'congress_gov') IS NOT NULL
), t AS MATERIALIZED (
  SELECT b.id AS official_id, b.bioguide, b.full_name, b.role_title, b.is_active, b.term_start, b.term_end,
         e.tag, e.created_at, (e.metadata ->> 'years_in_office')::int AS yio,
         floor((now()::date - b.term_start) / 365.25)::int AS years_to_today,
         CASE WHEN b.term_end IS NULL THEN NULL ELSE floor((b.term_end - b.term_start) / 365.25)::int END AS years_to_end
    FROM b
    JOIN public.entity_tags e
      ON e.entity_type = 'official' AND e.entity_id = b.id
     AND e.tag IN ('freshman', 'sophomore', 'veteran', 'senior') AND e.tag_category = 'pattern'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'named', (SELECT jsonb_agg(jsonb_build_object(
               'bioguide', w.bg, 'name', b.full_name, 'active', b.is_active, 'term_start', b.term_start, 'term_end', b.term_end,
               'tenure', (SELECT jsonb_agg(jsonb_build_object('tag', t.tag, 'years_in_office', t.yio, 'written', t.created_at,
                                                              'years_to_today', t.years_to_today, 'years_to_end', t.years_to_end) ORDER BY t.tag)
                            FROM t WHERE t.official_id = b.id)) ORDER BY w.bg)
              FROM unnest(ARRAY['S001201', 'K000394', 'S001150', 'M001165', 'G000608', 'G000359']) AS w(bg)
              LEFT JOIN b ON b.bioguide = w.bg),
  'newest_tenure_write', (SELECT max(e.created_at) FROM public.entity_tags e
                           WHERE e.tag IN ('freshman', 'sophomore', 'veteran', 'senior') AND e.tag_category = 'pattern' AND e.entity_type = 'official'),
  'bioguide_rows_tagged', (SELECT count(DISTINCT t.official_id) FROM t),
  'bioguide_rows_two_tenure_tags', (SELECT count(*) FROM (SELECT t.official_id FROM t GROUP BY 1 HAVING count(*) > 1) s),
  'by_tag_active', (SELECT jsonb_object_agg(k, n) FROM (
                      SELECT t.tag || CASE WHEN t.is_active THEN ' active' ELSE ' inactive' END AS k, count(*) AS n FROM t GROUP BY 1) s),
  'tenure_written_range', (SELECT jsonb_build_object('min', min(t.created_at), 'max', max(t.created_at)) FROM t),
  'tag_rules_newest', (SELECT jsonb_build_object('started', l.started_at, 'completed', l.completed_at, 'status', l.status, 'ins', l.rows_inserted)
                         FROM public.data_sync_log l WHERE l.pipeline = 'tag_rules' ORDER BY l.started_at DESC LIMIT 1),
  'inactive_tagged', (SELECT count(*) FROM t WHERE NOT t.is_active),
  'inactive_not_start_to_end_n', (SELECT count(*) FROM t WHERE NOT t.is_active AND t.yio IS DISTINCT FROM t.years_to_end),
  'inactive_not_start_to_end_first20', (SELECT jsonb_agg(x ORDER BY x ->> 'bioguide') FROM (
                                           SELECT jsonb_build_object('bioguide', t.bioguide, 'name', t.full_name, 'tag', t.tag, 'years_in_office', t.yio,
                                                                     'term_start', t.term_start, 'term_end', t.term_end, 'years_to_end', t.years_to_end,
                                                                     'years_to_today', t.years_to_today) AS x
                                             FROM t WHERE NOT t.is_active AND t.yio IS DISTINCT FROM t.years_to_end
                                            ORDER BY t.bioguide LIMIT 20) s),
  'inactive_member_null_end_tagged', (SELECT jsonb_agg(jsonb_build_object('bioguide', t.bioguide, 'name', t.full_name, 'role', t.role_title, 'tag', t.tag,
                                                                          'years_in_office', t.yio, 'term_start', t.term_start) ORDER BY t.bioguide)
                                        FROM t WHERE NOT t.is_active AND t.role_title IN ('Senator', 'Representative') AND t.term_end IS NULL)
)) AS b5;
