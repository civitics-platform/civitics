-- =============================================================================
-- official-bills-read-sizes (cc-405 B9, FIX-1512) — READ how many rows
-- GET /api/officials/[id]/bills reads for the largest members. Read-only; one
-- statement, one jsonb_pretty row with read_at. --timeout 30s.
--
-- Why a new file: the Bills tab (cc-414) reads proposal_cosponsors by
-- official_id (proposal_cosponsors_official_id) and bill_details by
-- primary_sponsor_id (shadow_bill_details_primary_sponsor), both embedding
-- proposals. cc-414's report (Lead 3) guessed "a few thousand" cosponsored
-- rows for a large member; the clone's most is 21. No committed read sizes
-- either side on prod.
--
-- Reads:
--   cosponsors       proposal_cosponsors: rows; rows with date_withdrawn set;
--                    officials holding any; per official the median, the
--                    99th percentile and the most; the five officials holding
--                    the most (count, full_name).
--   sponsored        the same five figures for bill_details.primary_sponsor_id
--                    over federal measures (congress_number IS NOT NULL — every
--                    such row is on the country jurisdiction on the clone).
--   by_congress      federal measures with a sponsor set and with none, by
--                    congress_number. The route reads congress 117 and later
--                    (FIRST_CONGRESS_ON_RECORD, src/lib/official-bills.ts).
--   heap_bytes       pg_relation_size of proposal_cosponsors, bill_details and
--                    proposals (heap only).
--
-- Percentiles are percentile_disc over officials holding at least one row.
-- Ties in the top five break on official_id.
-- =============================================================================
WITH pc AS (
  SELECT c.official_id, count(*) AS n
    FROM public.proposal_cosponsors c
   GROUP BY c.official_id
), sp AS (
  SELECT b.primary_sponsor_id AS official_id, count(*) AS n
    FROM public.bill_details b
   WHERE b.primary_sponsor_id IS NOT NULL
     AND b.congress_number IS NOT NULL
   GROUP BY b.primary_sponsor_id
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'cosponsors', jsonb_build_object(
      'rows',      (SELECT count(*) FROM public.proposal_cosponsors),
      'withdrawn', (SELECT count(*) FROM public.proposal_cosponsors WHERE date_withdrawn IS NOT NULL),
      'officials', (SELECT count(*) FROM pc),
      'median',    (SELECT percentile_disc(0.5)  WITHIN GROUP (ORDER BY n) FROM pc),
      'p99',       (SELECT percentile_disc(0.99) WITHIN GROUP (ORDER BY n) FROM pc),
      'max',       (SELECT max(n) FROM pc),
      'top5',      (SELECT coalesce(jsonb_agg(jsonb_build_object('official_id', t.official_id, 'n', t.n, 'full_name', o.full_name)
                                              ORDER BY t.n DESC, t.official_id), '[]'::jsonb)
                      FROM (SELECT * FROM pc ORDER BY n DESC, official_id LIMIT 5) t
                      LEFT JOIN public.officials o ON o.id = t.official_id)),
  'sponsored', jsonb_build_object(
      'rows',      (SELECT coalesce(sum(n), 0) FROM sp),
      'officials', (SELECT count(*) FROM sp),
      'median',    (SELECT percentile_disc(0.5)  WITHIN GROUP (ORDER BY n) FROM sp),
      'p99',       (SELECT percentile_disc(0.99) WITHIN GROUP (ORDER BY n) FROM sp),
      'max',       (SELECT max(n) FROM sp),
      'top5',      (SELECT coalesce(jsonb_agg(jsonb_build_object('official_id', t.official_id, 'n', t.n, 'full_name', o.full_name)
                                              ORDER BY t.n DESC, t.official_id), '[]'::jsonb)
                      FROM (SELECT * FROM sp ORDER BY n DESC, official_id LIMIT 5) t
                      LEFT JOIN public.officials o ON o.id = t.official_id)),
  'by_congress', (SELECT coalesce(jsonb_object_agg(congress_number::text,
                                    jsonb_build_object('with_sponsor', w, 'without_sponsor', wo)), '{}'::jsonb)
                    FROM (SELECT b.congress_number,
                                 count(*) FILTER (WHERE b.primary_sponsor_id IS NOT NULL) AS w,
                                 count(*) FILTER (WHERE b.primary_sponsor_id IS NULL)     AS wo
                            FROM public.bill_details b
                           WHERE b.congress_number IS NOT NULL
                           GROUP BY b.congress_number) x),
  'heap_bytes', jsonb_build_object(
      'proposal_cosponsors', pg_relation_size('public.proposal_cosponsors'),
      'bill_details',        pg_relation_size('public.bill_details'),
      'proposals',           pg_relation_size('public.proposals'))
)) AS official_bills_sizes;
