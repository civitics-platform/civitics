-- =============================================================================
-- FIX-1453 (cc-378 read 3, Craig's ruling F of 12-07) — READ the congress_gov
-- measure refs whose proposal is gone. Read-only; one statement, one
-- jsonb_pretty row. --timeout 30s.
--
-- A ref with source 'congress_gov', entity_type 'proposal' and no proposals row
-- behind entity_id can never be walked (the bill-details unit selects by
-- proposal) and names nothing a page reads. Ruling F deletes them by name,
-- after this read names them on prod.
--
-- Reads, for each such ref:
--   the row whole           id, source, external_id, entity_type, entity_id,
--                           source_url, last_seen_at, metadata, created_at
--   in_votes                a votes row whose bill_proposal_id is the entity_id
--   in_bill_details         a bill_details row whose proposal_id is the entity_id
--   rows_with_key           external_source_refs rows holding (source, external_id)
--   rows_with_entity        external_source_refs rows naming (entity_type, entity_id)
-- and, over them: the count, how many are referenced, how many keys are on two
-- rows, the created_at span, how many fall outside 04:26–04:36Z 2026-04-22, and
-- how many congress_gov measure refs that window created in all.
--
-- Plan: external_source_refs by external_source_refs_source (source) — prod
-- has no (source, entity_type) index; proposals by proposals_pkey; votes by
-- votes_bill_proposal; bill_details by its key; the per-row counts by
-- external_source_refs_source_external_id_key and external_source_refs_entity.
-- Never a sequential scan of external_source_refs.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1453-read-orphan-refs.sql
-- =============================================================================
WITH g AS (
  SELECT x.id, x.source, x.external_id, x.entity_type, x.entity_id, x.source_url, x.last_seen_at, x.metadata, x.created_at,
         EXISTS (SELECT 1 FROM public.proposals p WHERE p.id = x.entity_id) AS has_proposal
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal'
), o AS (
  SELECT g.id, g.source, g.external_id, g.entity_type, g.entity_id, g.source_url, g.last_seen_at, g.metadata, g.created_at,
         EXISTS (SELECT 1 FROM public.votes v WHERE v.bill_proposal_id = g.entity_id) AS in_votes,
         EXISTS (SELECT 1 FROM public.bill_details b WHERE b.proposal_id = g.entity_id) AS in_bill_details,
         (SELECT count(*) FROM public.external_source_refs k WHERE k.source = g.source AND k.external_id = g.external_id) AS rows_with_key,
         (SELECT count(*) FROM public.external_source_refs e WHERE e.entity_type = g.entity_type AND e.entity_id = g.entity_id) AS rows_with_entity
    FROM g
   WHERE NOT g.has_proposal
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'congress_gov_proposal_refs', (SELECT count(*) FROM g),
  'window_refs', (SELECT count(*) FROM g WHERE g.created_at >= '2026-04-22T04:26:00Z' AND g.created_at < '2026-04-22T04:36:00Z'),
  'n', (SELECT count(*) FROM o),
  'referenced_n', (SELECT count(*) FROM o WHERE o.in_votes OR o.in_bill_details),
  'keys_on_two_rows', (SELECT count(*) FROM o WHERE o.rows_with_key <> 1),
  'entity_on_two_rows', (SELECT count(*) FROM o WHERE o.rows_with_entity <> 1),
  'created_min', (SELECT min(o.created_at) FROM o),
  'created_max', (SELECT max(o.created_at) FROM o),
  'outside_window_n', (SELECT count(*) FROM o WHERE NOT (o.created_at >= '2026-04-22T04:26:00Z' AND o.created_at < '2026-04-22T04:36:00Z')),
  'keys', (SELECT jsonb_agg(o.external_id ORDER BY o.created_at, o.external_id) FROM o),
  'rows', (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.created_at, o.external_id) FROM o)
)) AS fix1453_orphan_refs;
