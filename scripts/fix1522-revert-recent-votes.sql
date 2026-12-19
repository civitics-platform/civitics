-- =============================================================================
-- scripts/fix1522-revert-recent-votes.sql — FIX-1522 (cc-433) ROLLBACK of
-- supabase/migrations/20261219001000_fix1522_recent_votes_congress_only.sql (held
-- until cc-436 moved it): get_institution_recent_votes back to the body of
-- 20260529150000_institution_recent_votes_rpc_v2.sql, md5(prosrc)
-- 6035440931d48c07e0860ad28e3daa7c, its return columns and its grants as they
-- stood (PUBLIC, anon, authenticated, service_role), by DROP and CREATE.
--
-- After it, gb_page_cache still holds the rows the new body wrote until the
-- next refresh_gb_page_cache(); the page drops a row with no roll_call_id
-- (FIX-1522, G4), so a refresh on the old body empties every Recent Votes
-- section until the page change is reverted too.
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1522-revert-recent-votes.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1522-revert-recent-votes.sql
-- Idempotent: the guard admits the new body or the old; the DROP runs only
-- over the new body, and CREATE OR REPLACE over the old body is a no-op. The
-- read-back RAISEs unless the body, its result columns and its grants are the
-- old ones, and NOTICEs md5(prosrc).
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'get_institution_recent_votes' AND p.pronamespace = 'public'::regnamespace;
  RAISE NOTICE '[fix1522-revert] guard: get_institution_recent_votes %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '5d0e6b5c85548aa79352d6fc9f04f69f' AND v_md5 IS DISTINCT FROM '6035440931d48c07e0860ad28e3daa7c' THEN
    RAISE EXCEPTION '[fix1522-revert] get_institution_recent_votes md5 % is neither 5d0e6b5c85548aa79352d6fc9f04f69f nor 6035440931d48c07e0860ad28e3daa7c — refusing', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

DO $$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.proname = 'get_institution_recent_votes' AND p.pronamespace = 'public'::regnamespace)
     = '5d0e6b5c85548aa79352d6fc9f04f69f' THEN
    DROP FUNCTION public.get_institution_recent_votes(uuid, integer);
    RAISE NOTICE '[fix1522-revert] dropped the FIX-1522 body 5d0e6b5c85548aa79352d6fc9f04f69f';
  ELSE
    RAISE NOTICE '[fix1522-revert] the live body is already the old one — no DROP';
  END IF;
END $$;

-- 20260529150000's function, character for character
CREATE OR REPLACE FUNCTION public.get_institution_recent_votes(
  p_institution_id UUID,
  p_limit INT DEFAULT 10
) RETURNS TABLE(
  proposal_id      UUID,
  proposal_title   TEXT,
  bill_number      TEXT,
  vote_question    TEXT,
  voted_at         TIMESTAMPTZ,
  yes_count        INT,
  no_count         INT,
  abstain_count    INT,
  not_voting_count INT,
  party_line       BOOLEAN,
  unanimous        BOOLEAN
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  WITH params AS (
    SELECT CASE gb.type
             WHEN 'legislature_upper' THEN 'Senate'
             WHEN 'legislature_lower' THEN 'House'
             ELSE NULL
           END AS chamber
    FROM public.governing_bodies gb
    WHERE gb.id = p_institution_id
  ),
  recent_calls AS (
    SELECT v.roll_call_id
    FROM public.votes v
    WHERE v.chamber = (SELECT chamber FROM params)
      AND v.voted_at > now() - interval '180 days'
    GROUP BY v.roll_call_id
    ORDER BY MAX(v.voted_at) DESC
    LIMIT p_limit
  ),
  vote_groups AS (
    SELECT
      v.roll_call_id,
      v.bill_proposal_id,
      v.voted_at,
      v.vote_question,
      COUNT(*) FILTER (WHERE v.vote = 'yes')                  AS yes_count,
      COUNT(*) FILTER (WHERE v.vote = 'no')                   AS no_count,
      COUNT(*) FILTER (WHERE v.vote IN ('abstain','present')) AS abstain_count,
      COUNT(*) FILTER (WHERE v.vote = 'not_voting')           AS not_voting_count,
      (
        COUNT(*) FILTER (WHERE o.party = 'democrat'   AND v.vote = 'yes')::float /
          NULLIF(COUNT(*) FILTER (WHERE o.party = 'democrat'   AND v.vote IN ('yes','no')), 0) >= 0.9
        AND COUNT(*) FILTER (WHERE o.party = 'republican' AND v.vote = 'no')::float /
          NULLIF(COUNT(*) FILTER (WHERE o.party = 'republican' AND v.vote IN ('yes','no')), 0) >= 0.9
      ) OR (
        COUNT(*) FILTER (WHERE o.party = 'democrat'   AND v.vote = 'no')::float /
          NULLIF(COUNT(*) FILTER (WHERE o.party = 'democrat'   AND v.vote IN ('yes','no')), 0) >= 0.9
        AND COUNT(*) FILTER (WHERE o.party = 'republican' AND v.vote = 'yes')::float /
          NULLIF(COUNT(*) FILTER (WHERE o.party = 'republican' AND v.vote IN ('yes','no')), 0) >= 0.9
      ) AS party_line,
      (
        COUNT(*) FILTER (WHERE v.vote IN ('abstain','present','not_voting')) = 0
        AND (
          COUNT(*) FILTER (WHERE v.vote = 'no')  = 0 OR
          COUNT(*) FILTER (WHERE v.vote = 'yes') = 0
        )
      ) AS unanimous
    FROM public.votes v
    JOIN public.officials o ON o.id = v.official_id
    WHERE v.roll_call_id IN (SELECT roll_call_id FROM recent_calls)
    GROUP BY v.roll_call_id, v.bill_proposal_id, v.voted_at, v.vote_question
  )
  SELECT
    vg.bill_proposal_id        AS proposal_id,
    p.title                    AS proposal_title,
    bd.bill_number,
    vg.vote_question,
    vg.voted_at,
    vg.yes_count::int,
    vg.no_count::int,
    vg.abstain_count::int,
    vg.not_voting_count::int,
    COALESCE(vg.party_line, false) AS party_line,
    vg.unanimous
  FROM vote_groups vg
  LEFT JOIN public.proposals    p  ON p.id = vg.bill_proposal_id
  LEFT JOIN public.bill_details bd ON bd.proposal_id = vg.bill_proposal_id
  ORDER BY vg.voted_at DESC NULLS LAST;
$$;

RESET lock_timeout;

GRANT EXECUTE ON FUNCTION public.get_institution_recent_votes(uuid, integer)
  TO PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_vol "char";
  v_res text;
  v_acl text;
BEGIN
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile,
         pg_get_function_result(p.oid),
         (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a)
    INTO v_md5, v_cfg, v_sec, v_vol, v_res, v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.get_institution_recent_votes(uuid, integer)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '6035440931d48c07e0860ad28e3daa7c'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM true
     OR v_vol IS DISTINCT FROM 's'
     OR v_res IS DISTINCT FROM 'TABLE(proposal_id uuid, proposal_title text, bill_number text, vote_question text, voted_at timestamp with time zone, yes_count integer, no_count integer, abstain_count integer, not_voting_count integer, party_line boolean, unanimous boolean)'
     OR v_acl IS DISTINCT FROM '=X/postgres,anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1522-revert] read-back failed: md5 %, proconfig %, secdef %, volatility %, result %, acl %', v_md5, v_cfg, v_sec, v_vol, v_res, v_acl;
  END IF;
  RAISE NOTICE '[fix1522-revert] read-back ok: get_institution_recent_votes md5(prosrc) % (was 5d0e6b5c85548aa79352d6fc9f04f69f)', v_md5;
END $$;
