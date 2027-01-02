-- =============================================================================
-- supabase/held/fix1603_body_page_newest_bills_first.sql
--
-- HELD, NOT A MIGRATION (cc-543, cc-544). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one git mv
-- (docs/OPERATIONS.md §Four held files, one push). Its revert is beside it:
-- fix1603_body_page_newest_bills_first_revert.sql.
--
-- FIX-1603: a body's page lists its newest bills first. The active list ordered
-- introduced_at DESC NULLS FIRST and took 15, with no second key: on the clone
-- 2,099 of the House's 2,363 active bills have no day and 1,809 of the Senate's
-- 2,913, so both pages list fifteen undated bills and never the newest.
--
-- FIX-1604 (cc-544): the closed list goes by the bill's own last action. Its
-- order was updated_at, the moment we last wrote the row, so a re-read of ours
-- chose the five: on the clone after cc-542's, 298 killed bills of San
-- Francisco's Board carry one stamp, and its page lists five of them, all of
-- 2011. Of the 20,586 closed bills that have a body, one has no last_action_at.
--
-- THE RULE (cc-543 E, cc-544 A):
--   active_proposals  introduced_at DESC NULLS LAST, id
--   recent_proposals  last_action_at DESC NULLS LAST, id; vetoed,
--                     veto_overridden and tabled beside enacted, signed, failed
--                     and withdrawn; each entry gains the key last_action_at
-- The limits and every other key are as they were.
--
-- PINS: get_gb_page_live 11d841b15bf2e3fb48d830ef194ad361
--    -> 3dcf8a9dc9e479b0a7ba9190c481c3f9
-- The old body is 20260627001000_fix681_agency_gb_page_cache.sql's.
-- Prod's md5 is unread here: the guard refuses any other body, and the push
-- prompt reads it first. Language, volatility, SECURITY, every SET and the
-- grants are as they were, and the read-back asserts them.
--
-- EFFECT: none at the push for a body with a stored page. gb_page_cache follows
-- at the next refresh-derived-mvs-daily (06:03Z), which writes every active
-- body's page (refresh_gb_page_cache, FIX-1520).
-- CLASS: P. One CREATE OR REPLACE and its grants; no table is locked, no row is
-- written. IDEMPOTENT: the guard admits the old body or this file's. No BEGIN /
-- COMMIT: the clone test runs it in a transaction of its own and rolls it back.
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.get_gb_page_live(uuid)');
  RAISE NOTICE '[fix1603] guard: get_gb_page_live %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '11d841b15bf2e3fb48d830ef194ad361' AND v_md5 IS DISTINCT FROM '3dcf8a9dc9e479b0a7ba9190c481c3f9' THEN
    RAISE EXCEPTION '[fix1603] get_gb_page_live md5 % is neither 11d841b15bf2e3fb48d830ef194ad361 nor 3dcf8a9dc9e479b0a7ba9190c481c3f9: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_gb_page_live(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $function$
  WITH gb AS (
    SELECT id, jurisdiction_id, seat_count, term_length_years
    FROM public.governing_bodies WHERE id = p_id
  )
  SELECT jsonb_build_object(
    'gb_extra', (
      SELECT jsonb_build_object('seat_count', gb.seat_count, 'term_length_years', gb.term_length_years)
      FROM gb
    ),

    -- Jurisdiction (id, name, is_synthetic) or null.
    'jurisdiction', (
      SELECT jsonb_build_object('id', j.id, 'name', j.name, 'is_synthetic', j.is_synthetic)
      FROM public.jurisdictions j
      WHERE j.id = (SELECT jurisdiction_id FROM gb)
    ),

    -- Parent institution (id, name) via institution_extensions.parent_id ->
    -- institutions view, matching the page's parent fetch. Null when no ext row.
    'parent', (
      SELECT jsonb_build_object('id', pi.id, 'name', pi.name)
      FROM public.institutions pi
      WHERE pi.id = (
        SELECT ie.parent_id FROM public.institution_extensions ie
        WHERE ie.governing_body_id = p_id
      )
    ),

    -- Roster: current members (is_active AND tier='elected', FIX-470), order
    -- role_title ASC, last_name ASC, limit 500.
    'roster', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', o.id, 'full_name', o.full_name, 'role_title', o.role_title,
        'party', o.party, 'photo_url', o.photo_url, 'district_name', o.district_name,
        'is_synthetic', o.is_synthetic
      ) ORDER BY o.role_title ASC NULLS LAST, o.last_name ASC NULLS LAST)
      FROM (
        SELECT id, full_name, role_title, party, photo_url, district_name, is_synthetic, last_name
        FROM public.officials
        WHERE governing_body_id = p_id AND is_active AND tier = 'elected'
        ORDER BY role_title ASC NULLS LAST, last_name ASC NULLS LAST
        LIMIT 500
      ) o
    ), '[]'::jsonb),

    -- Party balance over ALL current members (limit 1000 — PostgREST max_rows
    -- ceiling, FIX-476). Just the party value; bucketed in JS.
    'party_balance', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('party', o.party))
      FROM (
        SELECT party
        FROM public.officials
        WHERE governing_body_id = p_id AND is_active AND tier = 'elected'
        LIMIT 1000
      ) o
    ), '[]'::jsonb),

    -- Active proposals: status in (introduced, in_committee, passed_committee,
    -- floor_vote), the newest first, limit 15. FIX-1603 (cc-543): a bill with no
    -- day comes after every bill with one, and id settles a tie, so the fifteen
    -- are the same on every read. Before it, NULLS FIRST filled the House's list
    -- and the Senate's with fifteen bills that have no day.
    'active_proposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'status', p.status, 'type', p.type,
        'introduced_at', p.introduced_at, 'summary_plain', p.summary_plain,
        'metadata', p.metadata,
        'bill_details', (
          SELECT jsonb_build_object('bill_number', bd.bill_number)
          FROM public.bill_details bd WHERE bd.proposal_id = p.id LIMIT 1
        )
      ) ORDER BY p.introduced_at DESC NULLS LAST, p.id)
      FROM (
        SELECT id, title, status, type, introduced_at, summary_plain, metadata
        FROM public.proposals
        WHERE governing_body_id = p_id
          AND status IN ('introduced', 'in_committee', 'passed_committee', 'floor_vote')
        ORDER BY introduced_at DESC NULLS LAST, id
        LIMIT 15
      ) p
    ), '[]'::jsonb),

    -- Recent proposals: status in (enacted, signed, failed, withdrawn, vetoed,
    -- veto_overridden, tabled; the last three since FIX-1603), by the day of the
    -- bill's own last action, the newest first, limit 5 (cc-544). Before it the
    -- order was updated_at's, the moment we last wrote the row, so a re-read of
    -- ours chose the five. Each entry carries the day, which the page prints.
    'recent_proposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'status', p.status, 'type', p.type,
        'introduced_at', p.introduced_at, 'summary_plain', p.summary_plain,
        'metadata', p.metadata, 'last_action_at', p.last_action_at,
        'bill_details', (
          SELECT jsonb_build_object('bill_number', bd.bill_number)
          FROM public.bill_details bd WHERE bd.proposal_id = p.id LIMIT 1
        )
      ) ORDER BY p.last_action_at DESC NULLS LAST, p.id)
      FROM (
        SELECT id, title, status, type, introduced_at, summary_plain, metadata, last_action_at
        FROM public.proposals
        WHERE governing_body_id = p_id
          AND status IN ('enacted', 'signed', 'failed', 'withdrawn',
                         'vetoed', 'veto_overridden', 'tabled')
        ORDER BY last_action_at DESC NULLS LAST, id
        LIMIT 5
      ) p
    ), '[]'::jsonb),

    'total_proposals', (
      SELECT count(*) FROM public.proposals WHERE governing_body_id = p_id
    ),

    -- Sub-bodies / committees: institution_extensions.parent_id -> child
    -- governing_bodies, is_active, order name ASC, limit 100. (Folds the page's
    -- two-step ext-then-gb fetch.) Empty today — institution_extensions is empty.
    'sub_bodies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'type', c.type)
        ORDER BY c.name ASC)
      FROM (
        SELECT c.id, c.name, c.type::text AS type
        FROM public.governing_bodies c
        JOIN public.institution_extensions ie ON ie.governing_body_id = c.id
        WHERE ie.parent_id = p_id AND c.is_active
        ORDER BY c.name ASC
        LIMIT 100
      ) c
    ), '[]'::jsonb),

    -- Meetings within [now-30d, now+60d], order scheduled_at DESC, limit 10. The
    -- nested governing_bodies object matches the page's !inner embed shape.
    'meetings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title, 'meeting_type', m.meeting_type,
        'scheduled_at', m.scheduled_at, 'agenda_url', m.agenda_url,
        'governing_bodies', jsonb_build_object('is_synthetic', m.gb_is_synthetic)
      ) ORDER BY m.scheduled_at DESC)
      FROM (
        SELECT mt.id, mt.title, mt.meeting_type, mt.scheduled_at, mt.agenda_url,
               g.is_synthetic AS gb_is_synthetic
        FROM public.meetings mt
        JOIN public.governing_bodies g ON g.id = mt.governing_body_id
        WHERE mt.governing_body_id = p_id
          AND mt.scheduled_at >= now() - interval '30 days'
          AND mt.scheduled_at <= now() + interval '60 days'
        ORDER BY mt.scheduled_at DESC
        LIMIT 10
      ) m
    ), '[]'::jsonb),

    -- Recent votes (delegated to the SECURITY DEFINER RPC, which orders by
    -- voted_at DESC and bounds itself to 3s). Column shape == the page's
    -- RecentVote type.
    'recent_votes', COALESCE((
      SELECT jsonb_agg(to_jsonb(rv) ORDER BY rv.voted_at DESC NULLS LAST)
      FROM public.get_institution_recent_votes(p_id, 10) rv
    ), '[]'::jsonb)
  );
$function$;

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.get_gb_page_live(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_gb_page_live(uuid) TO anon, authenticated, service_role;

DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_vol "char";
  v_acl text;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile,
         (SELECT string_agg(a::text, ',' ORDER BY a::text COLLATE "C") FROM unnest(proacl) AS a)
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE oid = to_regprocedure('public.get_gb_page_live(uuid)');
  IF v_md5 IS DISTINCT FROM '3dcf8a9dc9e479b0a7ba9190c481c3f9'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM 'anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1603] read-back failed: md5 % (expected 3dcf8a9dc9e479b0a7ba9190c481c3f9), proconfig %, prosecdef %, provolatile %, proacl %',
      v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1603] get_gb_page_live % (was 11d841b15bf2e3fb48d830ef194ad361)', v_md5;
END $$;
