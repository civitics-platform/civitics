-- =============================================================================
-- scripts/read-agency-heads-active.sql — the agency heads that read active
-- (cc-452 E). READ-ONLY. ONE statement, one jsonb_pretty row.
--
--   node scripts/db-query.mjs --local --raw --timeout 20s --file scripts/read-agency-heads-active.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 20s --file scripts/read-agency-heads-active.sql
--
-- The rows are packages/data/src/pipelines/agency-leadership/index.ts's
-- Wikidata pass: officials whose metadata.source is
-- 'wikidata_agency_leadership'. Until cc-459's switch
-- (pipeline_state.agency_leadership_apply) is on, the rows are the old rule's:
-- the newest-starting holder with no end date, role 'Head of <acronym>', no
-- term_start. After an applied run the role is the office's name, so the
-- head_of_* counts below cover only the agencies that name no office or whose
-- person holds no statement for it; "active" lists every one. OPERATIONS §Who
-- heads an agency. This file reads which rows are active; it does not read why.
--
-- The keys:
--   active   every row of that source with is_active, by role_title: id,
--            full_name, role_title, term_start, created_at, updated_at,
--            source_ids; linked = it is in official_person_links; person_page =
--            the person's page row's full_name (people.primary_official_id),
--            null when it is not linked
--   counts   rows of that source; active; active with no term_start; the same
--            three for role_title 'Head of …' alone; names that are a bare
--            Wikidata id (^Q[0-9]+$), all and active; and the role_titles by
--            how many active rows each has: 0, 1, and 2 or more (n, and the
--            titles)
--   runs     the pipeline's last five data_sync_log rows (startSync's name is
--            'agency_leadership')
-- =============================================================================
WITH src AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.term_start, o.is_active,
         o.created_at, o.updated_at, o.source_ids
    FROM public.officials o
   WHERE o.metadata ->> 'source' = 'wikidata_agency_leadership'
), act AS (
  SELECT s.*, l.person_id IS NOT NULL AS linked, po.full_name AS person_page
    FROM src s
    LEFT JOIN public.official_person_links l ON l.official_id = s.id
    LEFT JOIN public.people p ON p.id = l.person_id
    LEFT JOIN public.officials po ON po.id = p.primary_official_id
   WHERE s.is_active
), titles AS (
  SELECT role_title,
         LEAST(count(*) FILTER (WHERE is_active), 2) AS bucket
    FROM src
   GROUP BY role_title
), runs AS (
  SELECT d.started_at, d.completed_at, d.status, d.rows_inserted,
         d.rows_updated, d.rows_failed, d.error_message, d.metadata
    FROM public.data_sync_log d
   WHERE d.pipeline = 'agency_leadership'
   ORDER BY d.started_at DESC
   LIMIT 5
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'active', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'id', a.id, 'full_name', a.full_name, 'role_title', a.role_title,
                      'term_start', a.term_start, 'created_at', a.created_at,
                      'updated_at', a.updated_at, 'source_ids', a.source_ids,
                      'linked', a.linked, 'person_page', a.person_page)
                    ORDER BY a.role_title, a.full_name, a.id), '[]'::jsonb)
               FROM act a),
  'counts', (SELECT jsonb_build_object(
               'rows', count(*),
               'active', count(*) FILTER (WHERE is_active),
               'active_no_term_start', count(*) FILTER (WHERE is_active AND term_start IS NULL),
               'head_of_rows', count(*) FILTER (WHERE role_title LIKE 'Head of %'),
               'head_of_active', count(*) FILTER (WHERE role_title LIKE 'Head of %' AND is_active),
               'head_of_active_no_term_start',
                 count(*) FILTER (WHERE role_title LIKE 'Head of %' AND is_active AND term_start IS NULL),
               'q_names', count(*) FILTER (WHERE full_name ~ '^Q[0-9]+$'),
               'q_names_active', count(*) FILTER (WHERE full_name ~ '^Q[0-9]+$' AND is_active))
               FROM src),
  'titles_by_active_rows', (SELECT COALESCE(jsonb_object_agg(
                                     CASE bucket WHEN 2 THEN '2_or_more' ELSE bucket::text END,
                                     jsonb_build_object('n', n, 'titles', titles)), '{}'::jsonb)
                              FROM (SELECT bucket, count(*) AS n,
                                           jsonb_agg(role_title ORDER BY role_title) AS titles
                                      FROM titles GROUP BY bucket) b),
  'runs', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC), '[]'::jsonb) FROM runs r)
));
