-- =============================================================================
-- FIX-1452 (cc-353 B8) — READ the bill-details fill after the re-reads:
-- the measures still short of the source's cosponsor count, and who keeps
-- them short. Read-only; one statement, one jsonb_pretty row.
--
-- From: cc-348's b5, whole (refs, stamped, by Congress, voted / named failed /
-- never asked, outcomes, cosponsor sums and equal / under / over, actions,
-- HR 1). Added for cc-353:
--   - the stamps carrying `rereads` (cc-352's key) and their sum;
--   - the measures under the source's count split into
--     (i)  those holding an unresolved cosponsor whose bioguide now has
--          exactly one officials row (a re-read is owed them), and
--     (ii) those short only by bioguides with no single row (0, or 2+);
--     plus any under with no unresolved entry at all;
--   - the distinct bioguides of (ii), with the stamp's name, their officials
--     row count, and the measures each keeps short;
--   - the unresolved sponsors (`unresolved_none` / `unresolved_many`) split
--     the same way.
-- "Exactly one row" is OPERATIONS' re-read statement's `one` CTE
-- (count(DISTINCT id) = 1 over a string congress_gov).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1452-read-fill.sql
-- =============================================================================
WITH offs AS (
  SELECT btrim(source_ids ->> 'congress_gov') AS bioguide, count(DISTINCT id) AS n
    FROM public.officials
   WHERE jsonb_typeof(source_ids -> 'congress_gov') = 'string' AND btrim(source_ids ->> 'congress_gov') <> ''
   GROUP BY 1
), refs AS (
  SELECT x.id, x.entity_id, x.external_id, x.metadata -> 'detail' AS d,
         (x.external_id ~ '^[0-9]+-[A-Z]+-[0-9]+$'
          AND split_part(x.external_id, '-', 2) = ANY (ARRAY['HR','S','HRES','SRES','HJRES','SJRES','HCONRES','SCONRES'])) AS is_measure
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal'
), m AS (
  SELECT r.*, (r.d ->> 'fetched_at') IS NOT NULL AS stamped, COALESCE((r.d ->> 'not_found') = 'true', false) AS not_found,
         EXISTS (SELECT 1 FROM public.votes v WHERE v.bill_proposal_id = r.entity_id) AS voted
    FROM refs r WHERE r.is_measure
), failed AS (
  SELECT DISTINCT f ->> 'key' AS external_id
    FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'failures', '[]'::jsonb)) f
   WHERE l.pipeline = 'congress_bill_details' AND l.started_at >= '2026-11-26'
), s AS (
  SELECT m.*, (m.d ->> 'cosponsor_count')::int AS src_cos,
         (SELECT count(*) FROM public.proposal_cosponsors pc WHERE pc.proposal_id = m.entity_id AND pc.date_withdrawn IS NULL) AS nw_rows,
         (SELECT count(*) FROM public.proposal_cosponsors pc WHERE pc.proposal_id = m.entity_id AND pc.date_withdrawn IS NOT NULL) AS w_rows,
         COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(m.d -> 'cosponsors_unresolved') = 'array' THEN m.d -> 'cosponsors_unresolved' END), 0) AS unres
    FROM m WHERE m.stamped AND NOT m.not_found
), ue AS (
  SELECT s.external_id, btrim(u ->> 'bioguide') AS bioguide, u ->> 'name' AS name, u ->> 'why' AS why,
         COALESCE(o.n, 0) AS rows_now
    FROM s
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.d -> 'cosponsors_unresolved') = 'array' THEN s.d -> 'cosponsors_unresolved' ELSE '[]'::jsonb END) u
    LEFT JOIN offs o ON o.bioguide = btrim(u ->> 'bioguide')
   WHERE s.nw_rows < s.src_cos
), under AS (
  SELECT s.external_id, s.src_cos, s.nw_rows, s.w_rows, s.unres, s.d ->> 'fetched_at' AS fetched_at, (s.d ->> 'rereads')::int AS rereads,
         EXISTS (SELECT 1 FROM ue WHERE ue.external_id = s.external_id AND ue.rows_now = 1) AS has_resolving,
         EXISTS (SELECT 1 FROM ue WHERE ue.external_id = s.external_id) AS has_unresolved
    FROM s WHERE s.nw_rows < s.src_cos
), sp AS (
  SELECT s.external_id, s.d ->> 'sponsor_outcome' AS outcome, btrim(s.d -> 'sponsor' ->> 'bioguide') AS bioguide,
         s.d -> 'sponsor' ->> 'name' AS name, COALESCE(o.n, 0) AS rows_now
    FROM s LEFT JOIN offs o ON o.bioguide = btrim(s.d -> 'sponsor' ->> 'bioguide')
   WHERE s.d ->> 'sponsor_outcome' IN ('unresolved_none', 'unresolved_many')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'all_refs', (SELECT count(*) FROM refs),
  'all_refs_stamped', (SELECT count(*) FROM refs WHERE (d ->> 'fetched_at') IS NOT NULL),
  'measures', (SELECT count(*) FROM m),
  'measures_stamped', (SELECT count(*) FROM m WHERE stamped),
  'measures_not_found', (SELECT count(*) FROM m WHERE not_found),
  'measures_by_congress', (SELECT jsonb_object_agg(c, jsonb_build_array(n, st)) FROM (SELECT split_part(external_id, '-', 1) AS c, count(*) AS n, count(*) FILTER (WHERE stamped) AS st FROM m GROUP BY 1) x),
  'voted', (SELECT count(*) FROM m WHERE voted),
  'voted_stamped', (SELECT count(*) FROM m WHERE voted AND stamped),
  'voted_named_failed', (SELECT count(*) FROM m JOIN failed USING (external_id) WHERE m.voted AND NOT m.stamped),
  'voted_never_asked', (SELECT count(*) FROM m LEFT JOIN failed USING (external_id) WHERE m.voted AND NOT m.stamped AND failed.external_id IS NULL),
  'voted_never_asked_sample', (SELECT jsonb_agg(external_id) FROM (SELECT external_id FROM m WHERE voted AND NOT stamped LIMIT 10) x),
  'failed_keys_ever', (SELECT jsonb_agg(external_id) FROM failed),
  'last_voted_stamp_at', (SELECT max(d ->> 'fetched_at') FROM m WHERE voted AND stamped),
  'stamps_with_rereads', (SELECT count(*) FROM s WHERE s.d ? 'rereads'),
  'rereads_sum', (SELECT sum((s.d ->> 'rereads')::int) FROM s WHERE s.d ? 'rereads'),
  'rereads_why', (SELECT jsonb_object_agg(k, n) FROM (SELECT (s.d -> 'reread_why')::text AS k, count(*) AS n FROM s WHERE s.d ? 'reread_why' GROUP BY 1) x),
  'last_reread_at', (SELECT max(d ->> 'fetched_at') FROM s WHERE s.d ? 'rereads'),
  'sponsor_outcomes', (SELECT jsonb_object_agg(coalesce(o, '<null>'), n) FROM (SELECT d ->> 'sponsor_outcome' AS o, count(*) AS n FROM s GROUP BY 1) x),
  'title_outcomes', (SELECT jsonb_object_agg(coalesce(o, '<null>'), n) FROM (SELECT d ->> 'title_outcome' AS o, count(*) AS n FROM s GROUP BY 1) x),
  'introduced_outcomes', (SELECT jsonb_object_agg(coalesce(o, '<null>'), n) FROM (SELECT d ->> 'introduced_outcome' AS o, count(*) AS n FROM s GROUP BY 1) x),
  'cos_src_sum', (SELECT sum(src_cos) FROM s),
  'cos_nonwithdrawn_rows', (SELECT sum(nw_rows) FROM s),
  'cos_withdrawn_rows', (SELECT sum(w_rows) FROM s),
  'cos_unresolved_sum', (SELECT sum(unres) FROM s),
  'cos_equal', (SELECT count(*) FROM s WHERE nw_rows = src_cos),
  'cos_under', (SELECT count(*) FROM s WHERE nw_rows < src_cos),
  'cos_over', (SELECT count(*) FROM s WHERE nw_rows > src_cos),
  'cos_under_within_unresolved', (SELECT count(*) FROM s WHERE nw_rows < src_cos AND src_cos - nw_rows <= unres),
  'cos_under_beyond_unresolved', (SELECT count(*) FROM s WHERE nw_rows < src_cos AND src_cos - nw_rows > unres),
  'cos_under_beyond_sample', (SELECT jsonb_agg(jsonb_build_object('k', external_id, 'src', src_cos, 'rows', nw_rows, 'w', w_rows, 'unres', unres)) FROM (SELECT * FROM s WHERE nw_rows < src_cos AND src_cos - nw_rows > unres LIMIT 5) x),
  'cos_over_sample', (SELECT jsonb_agg(jsonb_build_object('k', external_id, 'src', src_cos, 'rows', nw_rows, 'w', w_rows, 'unres', unres, 'stamp', d)) FROM (SELECT * FROM s WHERE nw_rows > src_cos LIMIT 5) x),
  'cos_under_by_congress', (SELECT jsonb_object_agg(c, jsonb_build_array(u, n)) FROM (SELECT split_part(external_id, '-', 1) AS c, count(*) FILTER (WHERE nw_rows < src_cos) AS u, count(*) AS n FROM s GROUP BY 1) x),
  'under_class_i', (SELECT count(*) FROM under WHERE has_resolving),
  'under_class_i_within_24h', (SELECT count(*) FROM under WHERE has_resolving AND fetched_at::timestamptz > now() - interval '24 hours'),
  'under_class_i_sample', (SELECT jsonb_agg(jsonb_build_object('k', external_id, 'src', src_cos, 'rows', nw_rows, 'unres', unres, 'fetched_at', fetched_at, 'rereads', rereads,
                                                                'resolving', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'name', name)) FROM ue WHERE ue.external_id = under.external_id AND ue.rows_now = 1)))
                             FROM (SELECT * FROM under WHERE has_resolving ORDER BY external_id LIMIT 5) under),
  'under_class_ii', (SELECT count(*) FROM under WHERE has_unresolved AND NOT has_resolving),
  'under_no_unresolved_entry', (SELECT count(*) FROM under WHERE NOT has_unresolved),
  'under_class_ii_bioguides', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'name', name, 'rows_now', rows_now, 'measures', n, 'keys', keys) ORDER BY n DESC, bioguide)
                                 FROM (SELECT ue.bioguide, min(ue.name) AS name, min(ue.rows_now) AS rows_now, count(DISTINCT ue.external_id) AS n,
                                              (array_agg(DISTINCT ue.external_id))[1:25] AS keys
                                         FROM ue JOIN under u ON u.external_id = ue.external_id
                                        WHERE u.has_unresolved AND NOT u.has_resolving
                                        GROUP BY ue.bioguide) b),
  'sponsors_unresolved', (SELECT count(*) FROM sp),
  'sponsors_unresolved_i', (SELECT count(*) FROM sp WHERE rows_now = 1),
  'sponsors_unresolved_i_sample', (SELECT jsonb_agg(jsonb_build_object('k', external_id, 'bioguide', bioguide, 'name', name, 'outcome', outcome)) FROM (SELECT * FROM sp WHERE rows_now = 1 ORDER BY external_id LIMIT 5) x),
  'sponsors_unresolved_ii_bioguides', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'name', name, 'rows_now', rows_now, 'measures', n, 'keys', keys) ORDER BY n DESC, bioguide)
                                         FROM (SELECT bioguide, min(name) AS name, min(rows_now) AS rows_now, count(*) AS n, (array_agg(external_id ORDER BY external_id))[1:25] AS keys
                                                 FROM sp WHERE rows_now <> 1 GROUP BY bioguide) b),
  'cosponsors_table', (SELECT jsonb_build_object('rows', count(*), 'withdrawn', count(*) FILTER (WHERE date_withdrawn IS NOT NULL), 'measures', count(DISTINCT proposal_id), 'by_source', (SELECT jsonb_object_agg(source, n) FROM (SELECT source, count(*) AS n FROM public.proposal_cosponsors GROUP BY 1) y)) FROM public.proposal_cosponsors),
  'actions_rows', (SELECT jsonb_object_agg(coalesce(source, '<null>'), n) FROM (SELECT source, count(*) AS n FROM public.proposal_actions GROUP BY 1) x),
  'actions_stored_sum', (SELECT sum((d ->> 'actions_stored')::int) FROM s),
  'hr1', (SELECT jsonb_build_object('k', external_id, 'fetched_at', d ->> 'fetched_at', 'short_title', d ->> 'short_title', 'cosponsor_count', d ->> 'cosponsor_count', 'action_count', d ->> 'action_count', 'actions_stored', d ->> 'actions_stored', 'sponsor_outcome', d ->> 'sponsor_outcome', 'title_outcome', d ->> 'title_outcome') FROM m WHERE external_id = '119-HR-1')
)) AS b8;
