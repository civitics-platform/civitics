-- =============================================================================
-- FIX-1453 (cc-376 B4, beside fix1453-read-orphan-refs.sql) — READ whether the
-- three measure keys whose refs had no proposals row now have a ref that
-- does. Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: cc-378 deleted the 16 congress_gov proposal refs with no
-- proposals row at 04:11:54Z 12-08 (ruling F; the rows are kept in
-- docs/audits/2026-12-08-fix1453-refs-with-no-proposal.tsv), so
-- fix1453-read-orphan-refs.sql, which reads only refs with no proposal, no
-- longer sees these keys. A nightly that meets the measure again would make a
-- new ref for the key; this reads whether one exists, with its created_at,
-- whether a proposals row stands behind it, and whether the bill-details unit
-- has stamped it.
--
-- Reads, for 119-HRES-539, 119-S-27, 119-SJRES-53: every external_source_refs
-- row with (source 'congress_gov', external_id = the key): entity_type,
-- entity_id, created_at, has_proposal (and the proposal's created_at),
-- detail.fetched_at.
--
-- Plan: external_source_refs by external_source_refs_source_external_id_key
-- (three keys); proposals by proposals_pkey.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1453-read-measure-keys.sql
-- =============================================================================
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'keys', (SELECT jsonb_agg(jsonb_build_object(
              'key', k.key,
              'refs', (SELECT jsonb_agg(jsonb_build_object(
                          'entity_type', x.entity_type, 'entity_id', x.entity_id, 'created_at', x.created_at,
                          'has_proposal', p.id IS NOT NULL, 'proposal_created_at', p.created_at,
                          'detail_fetched_at', x.metadata -> 'detail' ->> 'fetched_at') ORDER BY x.created_at)
                         FROM public.external_source_refs x
                         LEFT JOIN public.proposals p ON p.id = x.entity_id
                        WHERE x.source = 'congress_gov' AND x.external_id = k.key)) ORDER BY k.key)
             FROM unnest(ARRAY['119-HRES-539', '119-S-27', '119-SJRES-53']) AS k(key))
)) AS b4k;
