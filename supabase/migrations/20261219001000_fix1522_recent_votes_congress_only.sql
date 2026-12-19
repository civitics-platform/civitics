-- =============================================================================
-- FIX-1522 — a governing body's recent votes: the U.S. House and Senate only,
-- read from vote_rolls (cc-433, G1–G3, G7).
--
-- A MIGRATION SINCE cc-436. Written by cc-433 as
-- supabase/held/fix1522_recent_votes_congress_only.sql (code only, no prod
-- contact). cc-436 moved it here with one `git mv`, the SQL below this header
-- unchanged, at the version before FIX-1523's
-- (20261219002000_fix1523_sitemap_officials_former_members.sql), for one
-- class-P push of the two; then scripts/fix1522-rehearse-gb-pages.sql and, on
-- Craig's go, scripts/fix1522-refresh-gb-pages.sql. It is CLASS P (the locks
-- below, lock_timeout 5s), IDEMPOTENT, and its ROLLBACK is
-- scripts/fix1522-revert-recent-votes.sql; each as stated below.
--
-- THE FINDING (cc-428 / cc-429 B3, ruling 2a). get_gb_page_live takes
-- recent_votes from get_institution_recent_votes(p_id, 10), which picked
-- 'Senate' / 'House' from the body's type alone and counted yes / no from the
-- stored votes rows. So every state, territory and D.C. chamber listed
-- Congress's roll calls as its own: on prod 112 of the 114 chambers whose
-- gb_page_cache row holds recent votes are not Congress. And a roll's stored
-- rows are not its official count (FIX-1448), so "Passed 211–212" was the
-- page's own verdict over a short count.
--
-- WHAT THIS FILE CHANGES. One function, by DROP and CREATE (its return columns
-- change), in the one transaction a push applies a file in:
--   G1  a body gets rows only when its type is legislature_upper or
--       legislature_lower AND its jurisdiction's type is 'country' (the clone:
--       exactly the United States House of Representatives and the United
--       States Senate). Every other body gets none; the guard is a one-time
--       filter, so such a call reads governing_bodies and jurisdictions by
--       primary key and never vote_rolls.
--   G2  a row is one roll of that chamber in public.vote_rolls, the newest
--       p_limit, newest first, with the source's own fields: roll_call_id;
--       voted_at — the roll's time, or for a roll the source dates only (a
--       Senate session-list row) midnight Eastern of its vote_date, so that
--       get_gb_page_live's own `ORDER BY rv.voted_at DESC NULLS LAST` keeps
--       the days in order; vote_date — the roll's day as the source prints it
--       (else voted_at's Eastern date); vote_question; roll_title; result;
--       majority_requirement; yea / nay / present / not_voting (NULL stays
--       NULL); detail_source (the bill page's title helper reads it); and the
--       measure (proposal_id, proposal_title, bill_number) from the roll's
--       stored votes rows, NULL when the roll stores none. No count from stored
--       rows; no party_line, no unanimous.
--       Order: that instant DESC NULLS LAST, then congress, session,
--       roll_number DESC. A roll with neither date (a House roll whose clerk
--       file is not read yet) comes last.
--   G3  get_gb_page_live is not edited: it passes the rows through to_jsonb.
--       Nothing else calls this function (cc-433 read 2). LANGUAGE sql STABLE
--       SECURITY DEFINER and SET search_path stand as they were; the grants
--       are restated as they stand on the clone (PUBLIC, anon, authenticated,
--       service_role; postgres owns it).
--
-- PINS (md5(prosrc)):
--   get_institution_recent_votes  6035440931d48c07e0860ad28e3daa7c (20260529150000, prod and the clone)
--                              -> 5d0e6b5c85548aa79352d6fc9f04f69f
-- packages/data/src/__tests__/fix1522-recent-votes.test.ts pins both.
--
-- ROLLBACK: scripts/fix1522-revert-recent-votes.sql (the old body at
-- 6035440931d48c07e0860ad28e3daa7c, by DROP and CREATE), then a gb refresh:
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1522-revert-recent-votes.sql
--
-- CLASS: P. No row written. The locks: the guard reads pg_proc; the DROP and
-- the CREATE take catalog locks on this one function, under lock_timeout 5s,
-- so a file that cannot have them fails clean with 55P03 and nothing changed.
-- A caller mid-flight finishes on the old body; get_gb_page_live resolves the
-- name per call, so a store refresh after the commit reads the new rows.
-- IDEMPOTENT: the guard admits the old body or this file's; the DROP runs only
-- over the old body, and CREATE OR REPLACE over this file's own is a no-op.
-- =============================================================================

-- (1) the guard — the live body is the old one or this file's
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'get_institution_recent_votes' AND p.pronamespace = 'public'::regnamespace;
  RAISE NOTICE '[fix1522] guard: get_institution_recent_votes %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '6035440931d48c07e0860ad28e3daa7c' AND v_md5 IS DISTINCT FROM '5d0e6b5c85548aa79352d6fc9f04f69f' THEN
    RAISE EXCEPTION '[fix1522] get_institution_recent_votes md5 % is neither 6035440931d48c07e0860ad28e3daa7c nor 5d0e6b5c85548aa79352d6fc9f04f69f — rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

-- (2) the DROP — only over the old body (its return columns change)
DO $$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.proname = 'get_institution_recent_votes' AND p.pronamespace = 'public'::regnamespace)
     = '6035440931d48c07e0860ad28e3daa7c' THEN
    DROP FUNCTION public.get_institution_recent_votes(uuid, integer);
    RAISE NOTICE '[fix1522] dropped the old body 6035440931d48c07e0860ad28e3daa7c';
  ELSE
    RAISE NOTICE '[fix1522] the live body is already this file''s — no DROP';
  END IF;
END $$;

-- (3) the CREATE
CREATE OR REPLACE FUNCTION public.get_institution_recent_votes(
  p_institution_id uuid,
  p_limit integer DEFAULT 10
) RETURNS TABLE(
  roll_call_id         text,
  voted_at             timestamptz,
  vote_date            date,
  vote_question        text,
  roll_title           text,
  result               text,
  majority_requirement text,
  yea                  integer,
  nay                  integer,
  present              integer,
  not_voting           integer,
  detail_source        text,
  proposal_id          uuid,
  proposal_title       text,
  bill_number          text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  -- FIX-1522 (cc-433): the U.S. House and Senate only, read from vote_rolls.
  WITH body AS (
    SELECT CASE gb.type
             WHEN 'legislature_upper' THEN 'Senate'
             WHEN 'legislature_lower' THEN 'House'
           END AS chamber
      FROM public.governing_bodies gb
      JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
     WHERE gb.id = p_institution_id
       AND gb.type IN ('legislature_upper', 'legislature_lower')
       AND j.type = 'country'
  ),
  rolls AS (
    SELECT vr.roll_call_id,
           vr.congress,
           vr.session,
           vr.roll_number,
           COALESCE(vr.voted_at, vr.vote_date::timestamp AT TIME ZONE 'America/New_York') AS sort_at,
           COALESCE(vr.vote_date, (vr.voted_at AT TIME ZONE 'America/New_York')::date)  AS vote_date,
           vr.question,
           vr.title,
           vr.result,
           vr.majority_requirement,
           vr.yea,
           vr.nay,
           vr.present,
           vr.not_voting,
           vr.detail_source
      FROM public.vote_rolls vr
     WHERE (SELECT b.chamber FROM body b) IS NOT NULL
       AND vr.chamber = (SELECT b.chamber FROM body b)
     ORDER BY sort_at DESC NULLS LAST, vr.congress DESC, vr.session DESC, vr.roll_number DESC
     LIMIT GREATEST(p_limit, 0)
  )
  SELECT r.roll_call_id,
         r.sort_at,
         r.vote_date,
         r.question,
         r.title,
         r.result,
         r.majority_requirement,
         r.yea,
         r.nay,
         r.present,
         r.not_voting,
         r.detail_source,
         m.bill_proposal_id,
         p.title,
         bd.bill_number
    FROM rolls r
    LEFT JOIN LATERAL (
      SELECT v.bill_proposal_id
        FROM public.votes v
       WHERE v.roll_call_id = r.roll_call_id
       LIMIT 1
    ) m ON true
    LEFT JOIN public.proposals    p  ON p.id = m.bill_proposal_id
    LEFT JOIN public.bill_details bd ON bd.proposal_id = m.bill_proposal_id
   ORDER BY r.sort_at DESC NULLS LAST, r.congress DESC, r.session DESC, r.roll_number DESC;
$$;

RESET lock_timeout;

-- (4) the grants, restated as they stand on the clone
GRANT EXECUTE ON FUNCTION public.get_institution_recent_votes(uuid, integer)
  TO PUBLIC, anon, authenticated, service_role;

-- (5) the read-back — RAISE unless the body, its attributes and its grants are
-- this file's; a NOTICE of the new md5(prosrc)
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
  IF v_md5 IS DISTINCT FROM '5d0e6b5c85548aa79352d6fc9f04f69f'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM true
     OR v_vol IS DISTINCT FROM 's'
     OR v_res IS DISTINCT FROM 'TABLE(roll_call_id text, voted_at timestamp with time zone, vote_date date, vote_question text, roll_title text, result text, majority_requirement text, yea integer, nay integer, present integer, not_voting integer, detail_source text, proposal_id uuid, proposal_title text, bill_number text)'
     OR v_acl IS DISTINCT FROM '=X/postgres,anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1522] read-back failed: md5 %, proconfig %, secdef %, volatility %, result %, acl %', v_md5, v_cfg, v_sec, v_vol, v_res, v_acl;
  END IF;
  RAISE NOTICE '[fix1522] read-back ok: get_institution_recent_votes md5(prosrc) % (was 6035440931d48c07e0860ad28e3daa7c)', v_md5;
END $$;
