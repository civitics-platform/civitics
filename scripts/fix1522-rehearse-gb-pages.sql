-- =============================================================================
-- fix1522-rehearse-gb-pages (cc-433 G8) — READ what refresh_gb_page_cache()
-- would write once FIX-1522's held file is live, and what it costs, by
-- calling the same live function over the same rows without writing anything.
-- Read-only (SET TRANSACTION READ ONLY below, so the clone is read-only too);
-- one SELECT; one jsonb_pretty row; no payload text is printed.
-- The shape is cc-429's scripts/fix1520-rehearse-agency-pages.sql.
--
-- Pinned at 2026-12-18 (the new body is the held file's; the other two are
-- cc-429 B3's, prod and the clone). The row prints them as read now under
-- src_md5 / pins_hold; pins_hold false means FIX-1522 is not live or a body
-- moved: do not trust the row.
--   get_institution_recent_votes  md5(prosrc) 5d0e6b5c85548aa79352d6fc9f04f69f  (FIX-1522, supabase/migrations/20261219001000_fix1522_recent_votes_congress_only.sql)
--   get_gb_page_live              md5(prosrc) 11d841b15bf2e3fb48d830ef194ad361
--   refresh_gb_page_cache         md5(prosrc) c95760f4561db732a93a341e57fbbeb5
--
-- target  the refresher's own rows, copied from its prosrc:
--         FROM public.governing_bodies g WHERE g.is_active
-- live    get_gb_page_live(id) once per target row, MATERIALIZED.
-- Prints:
--   target_rows          rows the refresher would upsert
--   cached_rows          rows in the store now
--   cached_not_target    store rows the refresher would leave as they are
--   would_add            target rows with no store row
--   would_rewrite        target rows whose new payload differs from the stored one
--   unchanged            target rows whose new payload equals the stored one
--   changed_by_key       per top-level key (old or new): rows where it differs,
--                        over the target rows that have a store row
--   recent_votes_new     target rows whose NEW recent_votes is not empty, by
--                        body type and jurisdiction type (FIX-1522: only the
--                        two country chambers)
--   recent_votes_stored  the same over the store as it stands
--   recent_votes_to_empty  store rows that hold recent votes now and would
--                        hold none
--   new_rows_no_roll_call_id  new recent_votes entries with no roll_call_id (0)
--   congress             the two country chambers: name, new entries, the
--                        newest roll and its date
--   largest_new_payload  octet_length of the largest new payload's text, its
--                        pg_column_size, and the largest stored one's text
--   wall_s               clock_timestamp() after the last live call minus
--                        clock_timestamp() at the statement's start (t0)
--   live_calls_s         last live call's end minus the first one's start
--
-- Bound: --timeout 300s. cc-425's Tier C read 36.6 s for the gb store on the
-- clone over the old body. Run:
--   node scripts/db-query.mjs --prod  --timeout 300s --file scripts/fix1522-rehearse-gb-pages.sql
--   node scripts/db-query.mjs --local --timeout 300s --file scripts/fix1522-rehearse-gb-pages.sql
-- =============================================================================
SET TRANSACTION READ ONLY;

WITH t0 AS MATERIALIZED (
  SELECT clock_timestamp() AS t
),
target AS MATERIALIZED (
  SELECT g.id
    FROM public.governing_bodies g
   WHERE g.is_active
),
live AS MATERIALIZED (
  SELECT tg.id,
         clock_timestamp()                 AS t_start,
         public.get_gb_page_live(tg.id)    AS payload,
         clock_timestamp()                 AS t_done
    FROM t0 CROSS JOIN target tg
),
cmp AS MATERIALIZED (
  SELECT l.id,
         l.payload                  AS new_p,
         c.payload                  AS old_p,
         c.gb_id IS NULL            AS is_new,
         (c.gb_id IS NOT NULL AND c.payload IS DISTINCT FROM l.payload) AS is_rewrite
    FROM live l
    LEFT JOIN public.gb_page_cache c ON c.gb_id = l.id
),
keys AS (
  SELECT ks.k,
         count(*) FILTER (WHERE cmp.old_p -> ks.k IS DISTINCT FROM cmp.new_p -> ks.k) AS n
    FROM cmp
    CROSS JOIN LATERAL (
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(cmp.new_p) = 'object' THEN cmp.new_p ELSE '{}'::jsonb END)
      UNION
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(cmp.old_p) = 'object' THEN cmp.old_p ELSE '{}'::jsonb END)
    ) ks(k)
   WHERE NOT cmp.is_new
   GROUP BY ks.k
),
typed AS MATERIALIZED (
  SELECT cmp.id,
         gb.name,
         gb.type::text AS body_type,
         j.type::text  AS jur_type,
         COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(cmp.new_p -> 'recent_votes') = 'array' THEN cmp.new_p -> 'recent_votes' END), 0) AS n_new,
         COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(cmp.old_p -> 'recent_votes') = 'array' THEN cmp.old_p -> 'recent_votes' END), 0) AS n_old,
         cmp.new_p -> 'recent_votes' AS rv_new
    FROM cmp
    JOIN public.governing_bodies gb ON gb.id = cmp.id
    LEFT JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
),
stored AS (
  SELECT gb.type::text AS body_type, j.type::text AS jur_type
    FROM public.gb_page_cache c
    JOIN public.governing_bodies gb ON gb.id = c.gb_id
    LEFT JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
   WHERE jsonb_typeof(c.payload -> 'recent_votes') = 'array'
     AND jsonb_array_length(c.payload -> 'recent_votes') > 0
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'src_md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname IN ('get_institution_recent_votes', 'get_gb_page_live', 'refresh_gb_page_cache')),
  'pins_hold', (SELECT count(*) = 3
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public'
                   AND ((p.proname = 'get_institution_recent_votes' AND md5(p.prosrc) = '5d0e6b5c85548aa79352d6fc9f04f69f')
                     OR (p.proname = 'get_gb_page_live'             AND md5(p.prosrc) = '11d841b15bf2e3fb48d830ef194ad361')
                     OR (p.proname = 'refresh_gb_page_cache'        AND md5(p.prosrc) = 'c95760f4561db732a93a341e57fbbeb5'))),
  'target_rows',       (SELECT count(*) FROM cmp),
  'cached_rows',       (SELECT count(*) FROM public.gb_page_cache),
  'cached_not_target', (SELECT count(*) FROM public.gb_page_cache c
                         WHERE NOT EXISTS (SELECT 1 FROM target t WHERE t.id = c.gb_id)),
  'would_add',         (SELECT count(*) FROM cmp WHERE is_new),
  'would_rewrite',     (SELECT count(*) FROM cmp WHERE is_rewrite),
  'unchanged',         (SELECT count(*) FROM cmp WHERE NOT is_new AND NOT is_rewrite),
  'changed_by_key',    (SELECT jsonb_object_agg(k, n ORDER BY k) FROM keys),
  'recent_votes_new',  (SELECT COALESCE(jsonb_object_agg(bt || ' / ' || COALESCE(jt, '(none)'), n ORDER BY bt, jt), '{}'::jsonb)
                          FROM (SELECT body_type AS bt, jur_type AS jt, count(*) AS n FROM typed WHERE n_new > 0 GROUP BY 1, 2) s),
  'recent_votes_stored', (SELECT COALESCE(jsonb_object_agg(bt || ' / ' || COALESCE(jt, '(none)'), n ORDER BY bt, jt), '{}'::jsonb)
                          FROM (SELECT body_type AS bt, jur_type AS jt, count(*) AS n FROM stored GROUP BY 1, 2) s),
  'recent_votes_to_empty', (SELECT count(*) FROM typed WHERE n_old > 0 AND n_new = 0),
  'new_rows_no_roll_call_id', (SELECT count(*) FROM typed t CROSS JOIN LATERAL jsonb_array_elements(
                                   CASE WHEN jsonb_typeof(t.rv_new) = 'array' THEN t.rv_new ELSE '[]'::jsonb END) e
                                 WHERE COALESCE(e ->> 'roll_call_id', '') = ''),
  'congress',          (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                 'name', t.name, 'entries', t.n_new,
                                 'newest', t.rv_new -> 0 ->> 'roll_call_id',
                                 'newest_date', t.rv_new -> 0 ->> 'vote_date',
                                 'stored_entries', t.n_old) ORDER BY t.name), '[]'::jsonb)
                          FROM typed t
                         WHERE t.body_type IN ('legislature_upper', 'legislature_lower') AND t.jur_type = 'country'),
  'largest_new_payload', (SELECT jsonb_build_object(
                             'text_bytes',        max(octet_length(new_p::text)),
                             'column_bytes',      max(pg_column_size(new_p)),
                             'stored_text_bytes', max(octet_length(old_p::text)))
                            FROM cmp),
  'wall_s',       (SELECT round(extract(epoch FROM max(l.t_done) - (SELECT t FROM t0))::numeric, 3) FROM live l),
  'live_calls_s', (SELECT round(extract(epoch FROM max(t_done) - min(t_start))::numeric, 3) FROM live)
)) AS rehearsal_gb_pages;
