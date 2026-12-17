-- =============================================================================
-- fix1520-rehearse-jurisdiction-pages (cc-429 W2) — READ what
-- refresh_jurisdiction_page_cache() would write, and what it costs, by calling
-- the same live function over the same rows without writing anything.
-- Read-only (SET TRANSACTION READ ONLY below, so the clone is read-only too);
-- one SELECT; one jsonb_pretty row; no payload text is printed.
--
-- Pinned on the clone at 2026-12-17 (B3 reads prod's; A1 / B3's STOP is a
-- mismatch). The row prints both as read now under src_md5 / pins_hold:
--   refresh_jurisdiction_page_cache  md5(prosrc) ce6df46db45abda85f49867e6083eabc
--   get_jurisdiction_page_live       md5(prosrc) 7a465c73bcd359bb82b16b0a0b98324d
-- pins_hold false means the target predicate below is no longer the
-- refresher's own: do not trust the row.
--
-- target  the refresher's WITH target, copied from its prosrc.
-- live    get_jurisdiction_page_live(id) once per target row, MATERIALIZED.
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
--   officials_after     the new payloads' officials: listed, distinct, with no
--                       officials row, not active, pages listing either
--   nm_pr_after         New Mexico's and Puerto Rico's ids, children, and
--                       whether their new children hold U+00C3 (chr(195))
--
-- Bound: --timeout 300s (W2). W3: a wall of 45 s or under makes the write
-- class P. Run:
--   node scripts/db-query.mjs --prod  --timeout 300s --file scripts/fix1520-rehearse-jurisdiction-pages.sql
--   node scripts/db-query.mjs --local --timeout 300s --file scripts/fix1520-rehearse-jurisdiction-pages.sql
-- =============================================================================
SET TRANSACTION READ ONLY;

WITH t0 AS MATERIALIZED (
  SELECT clock_timestamp() AS t
),
target AS MATERIALIZED (
  SELECT jr.id
    FROM public.jurisdictions jr
   WHERE jr.is_active
     AND (
       jr.type IN ('country', 'state')
       OR EXISTS (SELECT 1 FROM public.officials o     WHERE o.jurisdiction_id = jr.id AND o.is_active)
       OR EXISTS (SELECT 1 FROM public.institutions i  WHERE i.jurisdiction_id = jr.id AND i.is_active)
       OR EXISTS (SELECT 1 FROM public.proposals p     WHERE p.jurisdiction_id = jr.id)
       OR EXISTS (SELECT 1 FROM public.jurisdictions c WHERE c.parent_id = jr.id AND c.is_active)
       OR EXISTS (
         SELECT 1 FROM public.meetings mt
         JOIN public.governing_bodies gb ON gb.id = mt.governing_body_id
         WHERE gb.jurisdiction_id = jr.id
       )
     )
),
live AS MATERIALIZED (
  SELECT tg.id,
         clock_timestamp()                          AS t_start,
         public.get_jurisdiction_page_live(tg.id)   AS payload,
         clock_timestamp()                          AS t_done
    FROM t0 CROSS JOIN target tg
),
cmp AS MATERIALIZED (
  SELECT l.id,
         l.payload                       AS new_p,
         c.payload                       AS old_p,
         c.jurisdiction_id IS NULL       AS is_new,
         (c.jurisdiction_id IS NOT NULL AND c.payload IS DISTINCT FROM l.payload) AS is_rewrite
    FROM live l
    LEFT JOIN public.jurisdiction_page_cache c ON c.jurisdiction_id = l.id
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
offs AS (
  SELECT l.id AS jid, (e->>'id')::uuid AS oid
    FROM live l
   CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(l.payload->'officials') = 'array'
                THEN l.payload->'officials' ELSE '[]'::jsonb END) e
),
offs_s AS (
  SELECT offs.jid, offs.oid,
         o.id IS NULL                          AS no_row,
         (o.id IS NOT NULL AND NOT o.is_active) AS inactive
    FROM offs
    LEFT JOIN public.officials o ON o.id = offs.oid
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'src_md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname IN ('refresh_jurisdiction_page_cache', 'get_jurisdiction_page_live')),
  'pins_hold', (SELECT count(*) = 2
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public'
                   AND ((p.proname = 'refresh_jurisdiction_page_cache' AND md5(p.prosrc) = 'ce6df46db45abda85f49867e6083eabc')
                     OR (p.proname = 'get_jurisdiction_page_live'      AND md5(p.prosrc) = '7a465c73bcd359bb82b16b0a0b98324d'))),
  'target_rows',       (SELECT count(*) FROM cmp),
  'cached_rows',       (SELECT count(*) FROM public.jurisdiction_page_cache),
  'cached_not_target', (SELECT count(*) FROM public.jurisdiction_page_cache c
                         WHERE NOT EXISTS (SELECT 1 FROM target t WHERE t.id = c.jurisdiction_id)),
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
  'live_calls_s', (SELECT round(extract(epoch FROM max(t_done) - min(t_start))::numeric, 3) FROM live),
  'officials_after', (SELECT jsonb_build_object(
                         'listed',               count(*),
                         'distinct',             count(DISTINCT oid),
                         'no_officials_row',     count(DISTINCT oid) FILTER (WHERE no_row),
                         'not_active',           count(DISTINCT oid) FILTER (WHERE inactive),
                         'pages_listing_either', count(DISTINCT jid) FILTER (WHERE no_row OR inactive),
                         'ids_either', (SELECT jsonb_agg(DISTINCT s.oid) FROM offs_s s WHERE s.no_row OR s.inactive))
                        FROM offs_s),
  'nm_pr_after', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', j.id, 'name', j.name, 'type', j.type,
                     'children', CASE WHEN jsonb_typeof(l.payload->'children') = 'array'
                                      THEN jsonb_array_length(l.payload->'children') END,
                     'children_hold_c3', position(chr(195) IN COALESCE((l.payload->'children')::text, '')) > 0)
                     ORDER BY j.name), '[]'::jsonb)
                    FROM live l JOIN public.jurisdictions j ON j.id = l.id
                   WHERE j.name IN ('New Mexico', 'Puerto Rico'))
)) AS rehearsal_jurisdiction_pages;
