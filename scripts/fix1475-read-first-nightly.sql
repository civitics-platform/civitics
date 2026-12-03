-- =============================================================================
-- FIX-1475 (cc-358 Item 1) — READ the person tables after the first nightly
-- since the linker's prod apply (05:41Z 12-02, cc-354: 27 people, 54 links —
-- primary_bioguide 27, feed_fec_id 26, executive_bioguide 1). Read-only; one
-- statement, one jsonb_pretty row. --timeout 15s.
--
-- Reads: people and official_person_links counts, the links by evidence_kind;
-- people by their number of links; people whose primary_official_id carries no
-- primary_bioguide link (a cascade the FKs should make impossible); the
-- data_sync_log rows since 2026-12-02T05:41Z of congress_officials,
-- congress_legislator_ids_bind and any pipeline named for a promotion
-- (status, instants, counts, error). The candidate → elected promotion
-- (runCandidateToElectedPromotion) has no row of its own: it runs inside
-- congress_officials, non-fatal (officials.ts), so a deleted row shows in
-- official_redirects (promote_candidate_to_elected() writes one row a deleted
-- elected row, FIX-1278), read here since the same instant.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1475-read-first-nightly.sql
-- =============================================================================
WITH pl AS (
  SELECT p.id, p.display_name, p.primary_official_id, count(l.official_id) AS links,
         count(l.official_id) FILTER (WHERE l.evidence_kind = 'primary_bioguide' AND l.official_id = p.primary_official_id) AS primary_link
    FROM public.people p
    LEFT JOIN public.official_person_links l ON l.person_id = p.id
   GROUP BY p.id, p.display_name, p.primary_official_id
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'people', (SELECT count(*) FROM public.people),
  'links', (SELECT count(*) FROM public.official_person_links),
  'links_by_evidence_kind', (SELECT jsonb_object_agg(evidence_kind, n)
                               FROM (SELECT evidence_kind, count(*) AS n FROM public.official_person_links GROUP BY 1) x),
  'people_by_link_count', (SELECT jsonb_object_agg(links::text, n) FROM (SELECT links, count(*) AS n FROM pl GROUP BY 1) x),
  'people_without_primary_link', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', display_name, 'primary', primary_official_id)), '[]'::jsonb)
                                    FROM pl WHERE primary_link = 0),
  'newest_link_at', (SELECT max(linked_at) FROM public.official_person_links),
  'people_updated_since', (SELECT count(*) FROM public.people WHERE updated_at >= '2026-12-02T05:45Z'),
  'sync_rows', (SELECT jsonb_agg(jsonb_build_object('pipeline', pipeline, 'started_at', started_at, 'completed_at', completed_at,
                                                    'status', status, 'inserted', rows_inserted, 'updated', rows_updated,
                                                    'failed', rows_failed, 'error', left(error_message, 300)) ORDER BY started_at)
                  FROM public.data_sync_log
                 WHERE started_at >= '2026-12-02T05:41Z'
                   AND (pipeline IN ('congress_officials', 'congress_legislator_ids_bind') OR pipeline ILIKE '%promot%')),
  'redirects_since', (SELECT COALESCE(jsonb_agg(jsonb_build_object('old_id', old_id, 'new_id', new_id, 'merged_at', merged_at, 'reason', reason)
                                                ORDER BY merged_at), '[]'::jsonb)
                        FROM public.official_redirects WHERE merged_at >= '2026-12-02T05:41Z')
)) AS first_nightly;
