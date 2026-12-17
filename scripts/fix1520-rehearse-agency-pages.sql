-- =============================================================================
-- fix1520-rehearse-agency-pages (cc-429 W2) — READ what
-- refresh_agency_page_cache() would write, and what it costs, by calling the
-- same live function over the same rows without writing anything.
-- Read-only (SET TRANSACTION READ ONLY below, so the clone is read-only too);
-- one SELECT; one jsonb_pretty row; no payload text is printed.
--
-- Pinned on the clone at 2026-12-17 (B3 reads prod's; A1 / B3's STOP is a
-- mismatch). The row prints both as read now under src_md5 / pins_hold:
--   refresh_agency_page_cache  md5(prosrc) 94c1ba37382339fc0a325a1b4e2a9521
--   get_agency_page_live       md5(prosrc) 443e7bb1af0116f0ea39e753fbb631c3
-- pins_hold false means the target predicate below is no longer the
-- refresher's own: do not trust the row.
--
-- target  the refresher's own rows, copied from its prosrc:
--         FROM public.agencies ag WHERE ag.is_active
-- live    get_agency_page_live(id) once per target row, MATERIALIZED.
-- Prints:
--   target_rows         rows the refresher would upsert
--   cached_rows         rows in the store now
--   cached_not_target   store rows the refresher would leave as they are
--   would_add           target rows with no store row
--   would_rewrite       target rows whose new payload differs from the stored one
--   unchanged           target rows whose new payload equals the stored one
--   changed_by_key      per top-level key (old or new): rows where it differs,
--                       over the target rows that have a store row
--   largest_new_payload octet_length of the largest new payload's text, its
--                       pg_column_size, and the largest stored one's text
--   wall_s              clock_timestamp() after the last live call minus
--                       clock_timestamp() at the statement's start (t0)
--   live_calls_s        last live call's end minus the first one's start
--
-- Bound: --timeout 300s (W2). W3: a wall of 45 s or under makes the write
-- class P. Run:
--   node scripts/db-query.mjs --prod  --timeout 300s --file scripts/fix1520-rehearse-agency-pages.sql
--   node scripts/db-query.mjs --local --timeout 300s --file scripts/fix1520-rehearse-agency-pages.sql
-- =============================================================================
SET TRANSACTION READ ONLY;

WITH t0 AS MATERIALIZED (
  SELECT clock_timestamp() AS t
),
target AS MATERIALIZED (
  SELECT ag.id
    FROM public.agencies ag
   WHERE ag.is_active
),
live AS MATERIALIZED (
  SELECT tg.id,
         clock_timestamp()                    AS t_start,
         public.get_agency_page_live(tg.id)   AS payload,
         clock_timestamp()                    AS t_done
    FROM t0 CROSS JOIN target tg
),
cmp AS MATERIALIZED (
  SELECT l.id,
         l.payload                  AS new_p,
         c.payload                  AS old_p,
         c.agency_id IS NULL        AS is_new,
         (c.agency_id IS NOT NULL AND c.payload IS DISTINCT FROM l.payload) AS is_rewrite
    FROM live l
    LEFT JOIN public.agency_page_cache c ON c.agency_id = l.id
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
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'src_md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname IN ('refresh_agency_page_cache', 'get_agency_page_live')),
  'pins_hold', (SELECT count(*) = 2
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public'
                   AND ((p.proname = 'refresh_agency_page_cache' AND md5(p.prosrc) = '94c1ba37382339fc0a325a1b4e2a9521')
                     OR (p.proname = 'get_agency_page_live'      AND md5(p.prosrc) = '443e7bb1af0116f0ea39e753fbb631c3'))),
  'target_rows',       (SELECT count(*) FROM cmp),
  'cached_rows',       (SELECT count(*) FROM public.agency_page_cache),
  'cached_not_target', (SELECT count(*) FROM public.agency_page_cache c
                         WHERE NOT EXISTS (SELECT 1 FROM target t WHERE t.id = c.agency_id)),
  'would_add',         (SELECT count(*) FROM cmp WHERE is_new),
  'would_rewrite',     (SELECT count(*) FROM cmp WHERE is_rewrite),
  'unchanged',         (SELECT count(*) FROM cmp WHERE NOT is_new AND NOT is_rewrite),
  'changed_by_key',    (SELECT jsonb_object_agg(k, n ORDER BY k) FROM keys),
  'largest_new_payload', (SELECT jsonb_build_object(
                             'text_bytes',      max(octet_length(new_p::text)),
                             'column_bytes',    max(pg_column_size(new_p)),
                             'stored_text_bytes', max(octet_length(old_p::text)))
                            FROM cmp),
  'wall_s',       (SELECT round(extract(epoch FROM max(l.t_done) - (SELECT t FROM t0))::numeric, 3) FROM live l),
  'live_calls_s', (SELECT round(extract(epoch FROM max(t_done) - min(t_start))::numeric, 3) FROM live)
)) AS rehearsal_agency_pages;
