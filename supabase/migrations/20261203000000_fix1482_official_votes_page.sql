-- FIX-1482 (cc-355) — public.official_votes_page: one official's whole voting
-- record, one bounded page at a time, for the officials page's Votes tab.
--
-- A NEW function; nothing else moves. get_official_page (20261126001000) keeps
-- its recent_votes (100) and all_votes (500); the tab opens on those 100 and
-- asks this function for what lies past them, and for every filtered list.
--
--   * V1 — LANGUAGE sql, STABLE, SECURITY INVOKER, the search_path
--     get_official_page carries and no other SET. EXECUTE to anon and
--     authenticated (PUBLIC revoked; service_role keeps Supabase's default
--     grant). One jsonb: 'rows' (the keys recent_votes rows carry, hydrated the
--     same way, proposals read only for the rows returned), 'next' (a cursor,
--     null at the end of the record), 'examined' (how many votes this call
--     examined), 'examined_through' (the date of the last vote it examined),
--     and, when p_span is true, 'span' (the oldest and the newest vote's
--     voted_at and chamber: two index probes).
--   * V2 — recent_votes' order (voted_at DESC NULLS LAST, then the roll's
--     trailing number DESC NULLS LAST), with the vote's id DESC as the last
--     tiebreak. The roll number is coalesced to -1, which sorts where NULLS
--     LAST put it (every trailing number is >= 0). The cursor is the key of the
--     last vote EXAMINED, not the last returned:
--       <voted_at, UTC, to the microsecond>Z_<roll number or -1>_<vote id>
--     No OFFSET anywhere.
--   * V3 — four optional filters: p_congress (a voted_at range from Jan 3 of
--     the Congress's first year to Jan 3 two years on; prod's vote_rolls agree
--     with that rule on every roll, cc-355 read 5), p_cast ('yea' = yes and
--     paired_yes, 'nay' = no and paired_no, 'present', 'not_voting' =
--     not_voting and abstain), p_kind (vote_roll_class: 'final', 'advance',
--     'other') and p_chamber ('House', 'Senate'). An unknown value matches
--     nothing; a malformed cursor is a cast error.
--   * V4 — every call is bounded here, not in the caller. The scan reads at
--     most 500 votes in order (LIMIT 500), and the WindowAgg's run condition
--     (hits_before < 50) ends it right after the 50th match. With no filter
--     but p_congress every vote matches, so it reads 50.
--
-- The plan (cc-355 V5, the clone's heaviest official): votes_official_voted_at_desc
-- with an Incremental Sort (presorted key voted_at), the WindowAgg's Run
-- Condition, and Memoize over the returned rows' proposals.
--
-- GUARD: no official_votes_page exists, or only this body (a re-run);
-- vote_roll_class is FIX-1409's; anon and authenticated can EXECUTE both class
-- helpers (this SECURITY INVOKER body runs as the caller). READ-BACK: the md5,
-- the proconfig, STABLE, invoker, one overload, EXECUTE to anon and
-- authenticated and not to PUBLIC.
--
-- Revert: scripts/fix1482-revert-official-votes-page.sql (the DROP).

DO $$
DECLARE
  v_self text[];
  v_roll text;
  v_fn   text;
  v_role text;
BEGIN
  SELECT array_agg(md5(prosrc)) INTO v_self
    FROM pg_proc WHERE proname = 'official_votes_page' AND pronamespace = 'public'::regnamespace;
  IF v_self IS NOT NULL AND v_self IS DISTINCT FROM ARRAY['995eede9d2ffacf9bb04f95f4d60cc94'] THEN
    RAISE EXCEPTION '[fix1482] official_votes_page already exists with md5 % — not absent and not this file''s 995eede9d2ffacf9bb04f95f4d60cc94; print the live body before landing this file',
      v_self;
  END IF;
  SELECT md5(prosrc) INTO v_roll FROM pg_proc WHERE oid = to_regprocedure('public.vote_roll_class(text, text)');
  IF v_roll IS DISTINCT FROM 'a4280226054c9f2f2b4aae4e0a1cec0c' THEN
    RAISE EXCEPTION '[fix1482] vote_roll_class md5 % is not FIX-1409''s a4280226054c9f2f2b4aae4e0a1cec0c — the roll class moved; re-read it before landing this file',
      COALESCE(v_roll, '(no function)');
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.vote_roll_class(text, text)', 'public.vote_question_class(text)'] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF NOT has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '[fix1482] % cannot EXECUTE % — this invoker body runs as the caller and would fail', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE '[fix1482] guard: official_votes_page % · vote_roll_class %', COALESCE(v_self::text, '(absent)'), v_roll;
END $$;


CREATE OR REPLACE FUNCTION public.official_votes_page(
  p_official_id uuid,
  p_after text DEFAULT NULL,
  p_congress integer DEFAULT NULL,
  p_cast text DEFAULT NULL,
  p_kind text DEFAULT NULL,
  p_chamber text DEFAULT NULL,
  p_span boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $function$
  WITH walk AS (
    -- The votes this call examines, in the page's order: at most 500 (the
    -- LIMIT), and none past the 50th match (the run condition on hits_before).
    SELECT z.*
    FROM (
      SELECT s.*,
        count(*) OVER w + 1 AS rn,
        count(CASE WHEN s.hit THEN 1 END) OVER w AS hits_before
      FROM (
        SELECT v.id, v.vote, v.voted_at, v.roll_call_id, v.bill_proposal_id,
          v.vote_question, v.chamber,
          public.vote_roll_class(v.vote_question, v.roll_call_id) AS roll_class,
          coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1) AS roll_no,
          (p_cast IS NULL OR v.vote = ANY (CASE p_cast
              WHEN 'yea' THEN ARRAY['yes', 'paired_yes']
              WHEN 'nay' THEN ARRAY['no', 'paired_no']
              WHEN 'present' THEN ARRAY['present']
              WHEN 'not_voting' THEN ARRAY['not_voting', 'abstain']
            END))
          AND (p_kind IS NULL OR public.vote_roll_class(v.vote_question, v.roll_call_id) = p_kind)
          AND (p_chamber IS NULL OR v.chamber = p_chamber) AS hit
        FROM votes v
        WHERE v.official_id = p_official_id
          -- A Congress is a voted_at range, Jan 3 to Jan 3, so the index serves it.
          AND v.voted_at >= coalesce(make_date(1787 + 2 * p_congress, 1, 3)::timestamp AT TIME ZONE 'UTC', '-infinity')
          AND v.voted_at < coalesce(make_date(1789 + 2 * p_congress, 1, 3)::timestamp AT TIME ZONE 'UTC', 'infinity')
          -- Past the cursor: the last vote the previous call examined.
          AND v.voted_at <= coalesce(split_part(p_after, '_', 1)::timestamptz, 'infinity')
          AND (p_after IS NULL
            OR (v.voted_at, coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1), v.id)
               < (split_part(p_after, '_', 1)::timestamptz, split_part(p_after, '_', 2)::numeric, split_part(p_after, '_', 3)::uuid))
        ORDER BY v.voted_at DESC NULLS LAST,
                 coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1) DESC,
                 v.id DESC
        LIMIT 500
      ) s
      WINDOW w AS (ORDER BY s.voted_at DESC NULLS LAST, s.roll_no DESC, s.id DESC
                   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
    ) z
    WHERE z.hits_before < 50
  ),
  last AS (
    SELECT w.voted_at, w.roll_no, w.id FROM walk w ORDER BY w.rn DESC LIMIT 1
  )
  SELECT jsonb_build_object(
    -- The matches, newest first, each shaped and hydrated as recent_votes' rows.
    'rows',
      coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'id', w.id,
            'vote', w.vote,
            'voted_at', w.voted_at,
            'roll_call_id', w.roll_call_id,
            'bill_proposal_id', w.bill_proposal_id,
            'vote_question', w.vote_question,
            'chamber', w.chamber,
            'roll_class', w.roll_class,
            'proposals', pj.proposals
          ) ORDER BY w.rn)
        FROM walk w
        LEFT JOIN LATERAL (
          SELECT jsonb_build_object(
            'id', p.id,
            'title', p.title,
            'short_title', p.short_title,
            'bill_details', (
              SELECT jsonb_build_object('bill_number', bd.bill_number)
              FROM bill_details bd WHERE bd.proposal_id = p.id LIMIT 1
            )
          ) AS proposals
          FROM proposals p
          WHERE p.id = w.bill_proposal_id
          OFFSET 0
        ) pj ON true
        WHERE w.hit
      ), '[]'::jsonb),

    -- The last examined vote's key, when any vote in range lies past it.
    'next',
      (SELECT to_char(l.voted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
              || '_' || l.roll_no::text || '_' || l.id::text
       FROM last l
       WHERE EXISTS (
         SELECT 1 FROM votes v
         WHERE v.official_id = p_official_id
           AND v.voted_at >= coalesce(make_date(1787 + 2 * p_congress, 1, 3)::timestamp AT TIME ZONE 'UTC', '-infinity')
           AND v.voted_at <= l.voted_at
           AND (v.voted_at, coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1), v.id)
               < (l.voted_at, l.roll_no, l.id))),

    'examined',
      (SELECT count(*) FROM walk),

    'examined_through',
      (SELECT to_char(l.voted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM last l)
  )
  || CASE WHEN p_span THEN jsonb_build_object('span', jsonb_build_object(
    'oldest',
      (SELECT jsonb_build_object('voted_at', v.voted_at, 'chamber', v.chamber)
       FROM votes v
       WHERE v.official_id = p_official_id
       ORDER BY v.voted_at ASC NULLS FIRST,
                coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1) ASC,
                v.id ASC
       LIMIT 1),
    'newest',
      (SELECT jsonb_build_object('voted_at', v.voted_at, 'chamber', v.chamber)
       FROM votes v
       WHERE v.official_id = p_official_id
       ORDER BY v.voted_at DESC NULLS LAST,
                coalesce(substring(v.roll_call_id FROM '([0-9]+)$')::numeric, -1) DESC,
                v.id DESC
       LIMIT 1)
  )) ELSE '{}'::jsonb END;
$function$;

REVOKE ALL ON FUNCTION public.official_votes_page(uuid, text, integer, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.official_votes_page(uuid, text, integer, text, text, text, boolean) TO anon, authenticated;


DO $$
DECLARE
  c_want CONSTANT text := '995eede9d2ffacf9bb04f95f4d60cc94';
  v_oid  oid := to_regprocedure('public.official_votes_page(uuid, text, integer, text, text, text, boolean)');
  v_n    int;
  v_d    text;
  v_cfg  text[];
  v_vol  "char";
  v_sec  boolean;
  v_role text;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION '[fix1482] read-back: official_votes_page(uuid, text, integer, text, text, text, boolean) does not exist';
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc WHERE proname = 'official_votes_page' AND pronamespace = 'public'::regnamespace;
  IF v_n <> 1 THEN
    RAISE EXCEPTION '[fix1482] read-back: % official_votes_page overloads (want 1)', v_n;
  END IF;
  SELECT md5(prosrc), proconfig, provolatile, prosecdef INTO v_d, v_cfg, v_vol, v_sec FROM pg_proc WHERE oid = v_oid;
  IF v_d IS DISTINCT FROM c_want THEN
    RAISE EXCEPTION '[fix1482] read-back: official_votes_page md5 % is not this file''s %', v_d, c_want;
  END IF;
  IF v_cfg IS DISTINCT FROM ARRAY['search_path=public, extensions'] OR v_vol <> 's' OR v_sec THEN
    RAISE EXCEPTION '[fix1482] read-back: official_votes_page proconfig % volatile % secdef % (want {search_path=public, extensions}, s, false)', v_cfg, v_vol, v_sec;
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF NOT has_function_privilege(v_role, v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '[fix1482] read-back: % cannot EXECUTE official_votes_page', v_role;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = v_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    RAISE EXCEPTION '[fix1482] read-back: PUBLIC can EXECUTE official_votes_page';
  END IF;
  RAISE NOTICE '[fix1482] read-back ok: official_votes_page % · proconfig % · STABLE · invoker · anon/authenticated EXECUTE · not PUBLIC', v_d, v_cfg;
END $$;

NOTIFY pgrst, 'reload schema';
