-- =============================================================================
-- FIX-1452 (cc-353 B6) — READ the bill-details re-reads still waiting.
-- Read-only; one statement.
--
-- From: docs/OPERATIONS.md §The bill-details walker, "Count the re-reads
-- waiting" (cc-352 §4), UNCHANGED: the statement below is that block
-- verbatim. So it returns OPERATIONS' one plain row (read_at and six counts),
-- not a jsonb_pretty row. Nothing was added.
--
-- rereads_waiting and rereads_within_24h both 0 is FIX-1452's B6 condition.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1452-read-rereads-waiting.sql
-- =============================================================================
WITH one AS (
  SELECT btrim(source_ids ->> 'congress_gov') AS bioguide
    FROM public.officials
   WHERE jsonb_typeof(source_ids -> 'congress_gov') = 'string' AND btrim(source_ids ->> 'congress_gov') <> ''
   GROUP BY 1 HAVING count(DISTINCT id) = 1
), st AS (
  SELECT x.external_id, x.metadata -> 'detail' AS d,
         EXISTS (SELECT 1 FROM public.votes v WHERE v.bill_proposal_id = x.entity_id) AS voted
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal'
     AND x.external_id ~ '^[0-9]+-[A-Z]+-[0-9]+$'
     AND split_part(x.external_id, '-', 2) = ANY (ARRAY['HR','S','HRES','SRES','HJRES','SJRES','HCONRES','SCONRES'])
     AND (x.metadata -> 'detail' ->> 'fetched_at') IS NOT NULL
     AND (x.metadata -> 'detail' ->> 'not_found') IS DISTINCT FROM 'true'
     AND (COALESCE(x.metadata -> 'detail' -> 'cosponsors_unresolved', '[]'::jsonb) <> '[]'::jsonb
          OR x.metadata -> 'detail' ->> 'sponsor_outcome' IN ('unresolved_none', 'unresolved_many'))
), w AS (
  SELECT external_id, voted,
         EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d -> 'cosponsors_unresolved') = 'array'
                                                         THEN d -> 'cosponsors_unresolved' ELSE '[]'::jsonb END) u
                   JOIN one ON one.bioguide = btrim(u ->> 'bioguide')) AS by_cosponsor,
         (d ->> 'sponsor_outcome') IN ('unresolved_none', 'unresolved_many')
           AND EXISTS (SELECT 1 FROM one WHERE one.bioguide = btrim(d -> 'sponsor' ->> 'bioguide')) AS by_sponsor,
         (d ->> 'fetched_at')::timestamptz > now() - interval '24 hours' AS within_24h
    FROM st
)
SELECT now() AS read_at,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND NOT within_24h) AS rereads_waiting,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND NOT within_24h AND voted) AS rereads_waiting_voted,
       count(*) FILTER (WHERE (by_cosponsor OR by_sponsor) AND within_24h) AS rereads_within_24h,
       count(*) FILTER (WHERE by_cosponsor AND NOT within_24h) AS by_cosponsor,
       count(*) FILTER (WHERE by_sponsor AND NOT within_24h) AS by_sponsor,
       count(*) AS candidates
  FROM w;
