-- =============================================================================
-- FIX-1486 (cc-374 B5) — READ the Graham / SC rows a day after the apply
-- (committed 09:05:20Z 12-05: 32 deleted, 292 moved, 96 old pairs queued).
-- Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: senate-out-of-term.ts --verify checks the manifest's rows
-- and a fresh plan; it does not read the stamps FIX-1483 left naming her row,
-- the stale-pair queue, or the vote edges the moved rows now give. cc-367's
-- read-backs were one-off statements, not committed.
--
-- The two rows: 842f162f-0563-46fd-9701-aa4c39b72f2c (Darline Graham, G000608)
-- and dd6e334e-ef46-4f39-b2d9-3df5a85094d2 (Lindsey Graham, G000359).
--
-- Reads:
--   (i)   stamps    each (roll, official) a Senate vote_rolls stamp names in
--                   casts_detail.stored_unreached: does a votes row for that
--                   official on that roll exist now
--                   (votes_roll_call_id_official_id_key)? Any live row whole.
--   (ii)  rolls_32  on the manifest's 32 `delete` rolls (literal below), the
--                   rows each Graham row holds, per roll.
--   (iii) queue     vote_edge_stale_pairs rows whose official is either row,
--                   and the queue's size; the vote arm's units since 09:05Z
--                   12-05 and its watermark (pipeline_state
--                   'entity_connections_votes').
--   (iv)  edges     per row: the proposals it holds a vote the vote arm counts
--                   on (OPERATIONS §The official → bill vote edge: yes / no /
--                   abstain, vote_roll_class final or advance, a bill), beside
--                   the proposals it holds a vote_yes / vote_no / vote_abstain
--                   edge to; the differences both ways, and the pairs on both
--                   whose type, strength or deciding vote differ, each with
--                   the deciding vote's updated_at against the watermark.
--   (v)   now       Senate votes on each row (97 and 2,138 after the apply)
--                   and each row's newest vote.
--
-- Plan: votes by votes_official (the two ids) and by
-- votes_roll_call_id_official_id_key; entity_connections by its from index
-- on the two ids; vote_rolls (about 4,800 rows) whole; vote_edge_stale_pairs
-- (small) whole; data_sync_log by idx_data_sync_log_pipeline from a literal.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1486-read-day-after.sql
-- =============================================================================
WITH g(official_id, who) AS (
  VALUES ('842f162f-0563-46fd-9701-aa4c39b72f2c'::uuid, 'darline'),
         ('dd6e334e-ef46-4f39-b2d9-3df5a85094d2'::uuid, 'lindsey')
), r32(roll_call_id) AS (
  SELECT unnest(ARRAY['senate-119-1-00003','senate-119-1-00004','senate-119-1-00006','senate-119-1-00062','senate-119-1-00063',
                      'senate-119-1-00064','senate-119-1-00065','senate-119-1-00066','senate-119-1-00067','senate-119-1-00068',
                      'senate-119-1-00069','senate-119-1-00070','senate-119-1-00071','senate-119-1-00072','senate-119-1-00073',
                      'senate-119-1-00074','senate-119-1-00075','senate-119-1-00076','senate-119-1-00077','senate-119-1-00078',
                      'senate-119-1-00079','senate-119-1-00080','senate-119-1-00081','senate-119-1-00082','senate-119-1-00083',
                      'senate-119-1-00084','senate-119-1-00085','senate-119-1-00086','senate-119-1-00129','senate-119-1-00130',
                      'senate-119-1-00131','senate-119-1-00132']::text[])
), st_pairs AS (
  SELECT vr.roll_call_id, (x #>> '{}')::uuid AS official_id, vr.casts_read_at
    FROM public.vote_rolls vr
   CROSS JOIN LATERAL jsonb_array_elements(vr.casts_detail -> 'stored_unreached') x
   WHERE vr.chamber = 'Senate'
     AND jsonb_typeof(vr.casts_detail -> 'stored_unreached') = 'array'
), st_live AS (
  SELECT p.roll_call_id, p.official_id, p.casts_read_at, v.id AS vote_id, to_jsonb(v) AS row_whole
    FROM st_pairs p
    LEFT JOIN LATERAL (SELECT * FROM public.votes v WHERE v.roll_call_id = p.roll_call_id AND v.official_id = p.official_id OFFSET 0) v ON true
), wm AS (
  SELECT (value ->> 'last_indexed_at')::timestamptz AS at FROM public.pipeline_state WHERE key = 'entity_connections_votes'
), counted AS (
  SELECT DISTINCT ON (v.official_id, v.bill_proposal_id)
         v.official_id, v.bill_proposal_id, v.id AS vote_id, v.roll_call_id, v.vote, v.updated_at,
         (CASE v.vote WHEN 'yes' THEN 'vote_yes' WHEN 'no' THEN 'vote_no' WHEN 'abstain' THEN 'vote_abstain' END) AS ctype,
         (CASE public.vote_roll_class(v.vote_question, v.roll_call_id) WHEN 'final' THEN 0.500 ELSE 0.250 END)::numeric(4,3) AS strength
    FROM public.votes v
   WHERE v.official_id IN (SELECT official_id FROM g)
     AND v.bill_proposal_id IS NOT NULL
     AND v.vote IN ('yes', 'no', 'abstain')
     AND public.vote_roll_class(v.vote_question, v.roll_call_id) IN ('final', 'advance')
   ORDER BY v.official_id, v.bill_proposal_id,
            (CASE public.vote_roll_class(v.vote_question, v.roll_call_id) WHEN 'final' THEN 0.500 ELSE 0.250 END)::numeric(4,3) DESC,
            v.voted_at DESC NULLS LAST,
            substring(v.roll_call_id FROM '([0-9]+)$')::numeric DESC NULLS LAST,
            v.id DESC
), edges AS (
  SELECT ec.from_id AS official_id, ec.to_id AS bill_proposal_id, ec.connection_type::text AS ctype, ec.strength, ec.evidence_ids
    FROM public.entity_connections ec
   WHERE ec.from_type = 'official'
     AND ec.from_id IN (SELECT official_id FROM g)
     AND ec.connection_type::text IN ('vote_yes', 'vote_no', 'vote_abstain')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'i_stamps', jsonb_build_object(
      'pairs', (SELECT count(*) FROM st_live),
      'by_official', (SELECT jsonb_object_agg(official_id::text, jsonb_build_object('pairs', n, 'live_rows', live)) FROM (
                        SELECT official_id, count(*) AS n, count(vote_id) AS live FROM st_live GROUP BY official_id) x),
      'live_rows', (SELECT jsonb_agg(jsonb_build_object('roll', roll_call_id, 'stamped_at', casts_read_at, 'row', row_whole) ORDER BY roll_call_id)
                      FROM st_live WHERE vote_id IS NOT NULL)),
  'ii_rolls_32', jsonb_build_object(
      'rolls', (SELECT count(*) FROM r32),
      'per_roll', (SELECT jsonb_agg(jsonb_build_object('roll', r.roll_call_id,
                       'darline', (SELECT count(*) FROM public.votes v WHERE v.roll_call_id = r.roll_call_id AND v.official_id = '842f162f-0563-46fd-9701-aa4c39b72f2c'),
                       'lindsey', (SELECT count(*) FROM public.votes v WHERE v.roll_call_id = r.roll_call_id AND v.official_id = 'dd6e334e-ef46-4f39-b2d9-3df5a85094d2'),
                       'lindsey_vote', (SELECT v.vote FROM public.votes v WHERE v.roll_call_id = r.roll_call_id AND v.official_id = 'dd6e334e-ef46-4f39-b2d9-3df5a85094d2' LIMIT 1))
                     ORDER BY r.roll_call_id) FROM r32 r)),
  'iii_queue', jsonb_build_object(
      'graham_rows', (SELECT jsonb_agg(to_jsonb(q) ORDER BY q.captured_at) FROM public.vote_edge_stale_pairs q WHERE q.official_id IN (SELECT official_id FROM g)),
      'queue_size', (SELECT count(*) FROM public.vote_edge_stale_pairs),
      'queue_oldest', (SELECT min(captured_at) FROM public.vote_edge_stale_pairs),
      'watermark', (SELECT at FROM wm),
      'vote_arm_units_since_apply', (SELECT jsonb_agg(jsonb_build_object('run_started', l.started_at, 'status', l.status, 'unit', e ->> 'unit', 'seconds', e ->> 'seconds', 'rows', e ->> 'rows') ORDER BY l.started_at)
                                       FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'units', '[]'::jsonb)) e
                                      WHERE l.pipeline = 'entity_connections_rebuild' AND l.started_at >= '2026-12-05T09:05:20Z'
                                        AND (e ->> 'unit') ILIKE '%votes%')),
  'iv_edges', (SELECT jsonb_object_agg(g.who, jsonb_build_object(
      'counted_proposals', (SELECT count(*) FROM counted c WHERE c.official_id = g.official_id),
      'edge_proposals', (SELECT count(*) FROM edges e WHERE e.official_id = g.official_id),
      'counted_no_edge', (SELECT jsonb_agg(jsonb_build_object('proposal', c.bill_proposal_id, 'vote_id', c.vote_id, 'roll', c.roll_call_id, 'vote', c.vote,
                                                            'updated_at', c.updated_at, 'above_watermark', c.updated_at > (SELECT at FROM wm)))
                            FROM counted c WHERE c.official_id = g.official_id
                             AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.official_id = c.official_id AND e.bill_proposal_id = c.bill_proposal_id)),
      'edge_not_counted', (SELECT jsonb_agg(jsonb_build_object('proposal', e.bill_proposal_id, 'type', e.ctype, 'strength', e.strength, 'evidence_ids', e.evidence_ids))
                             FROM edges e WHERE e.official_id = g.official_id
                              AND NOT EXISTS (SELECT 1 FROM counted c WHERE c.official_id = e.official_id AND c.bill_proposal_id = e.bill_proposal_id)),
      'differ', (SELECT jsonb_agg(jsonb_build_object('proposal', c.bill_proposal_id, 'rule', jsonb_build_array(c.ctype, c.strength, c.vote_id),
                                                   'edge', jsonb_build_array(e.ctype, e.strength, e.evidence_ids),
                                                   'updated_at', c.updated_at, 'above_watermark', c.updated_at > (SELECT at FROM wm)))
                   FROM counted c JOIN edges e ON e.official_id = c.official_id AND e.bill_proposal_id = c.bill_proposal_id
                  WHERE c.official_id = g.official_id
                    AND (e.ctype <> c.ctype OR e.strength <> c.strength OR e.evidence_ids IS DISTINCT FROM ARRAY[c.vote_id]))
    )) FROM g),
  'v_now', (SELECT jsonb_object_agg(g.who, jsonb_build_object(
      'senate_votes', (SELECT count(*) FROM public.votes v WHERE v.official_id = g.official_id AND v.chamber = 'Senate'),
      'all_votes', (SELECT count(*) FROM public.votes v WHERE v.official_id = g.official_id),
      'senate_first_last', (SELECT jsonb_build_array(min(v.voted_at), max(v.voted_at)) FROM public.votes v WHERE v.official_id = g.official_id AND v.chamber = 'Senate'),
      'newest', (SELECT jsonb_build_object('roll', v.roll_call_id, 'voted_at', v.voted_at, 'vote', v.vote, 'created_at', v.created_at, 'updated_at', v.updated_at)
                   FROM public.votes v WHERE v.official_id = g.official_id ORDER BY v.voted_at DESC NULLS LAST, v.created_at DESC LIMIT 1),
      'newest_created', (SELECT max(v.created_at) FROM public.votes v WHERE v.official_id = g.official_id))) FROM g)
)) AS b5;
