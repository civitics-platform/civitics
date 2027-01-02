-- =============================================================================
-- supabase/held/fix1603_body_page_newest_bills_first_revert.sql
--
-- HELD, NOT A MIGRATION (cc-543): the way back from fix1603_body_page_newest_bills_first.sql.
-- get_gb_page_live returns to 20260627001000_fix681_agency_gb_page_cache.sql's body, byte for
-- byte, with its attributes and grants. At the push it moves to scripts/.
--
-- PINS (back): get_gb_page_live 3dcf8a9dc9e479b0a7ba9190c481c3f9
--           -> 11d841b15bf2e3fb48d830ef194ad361
-- EFFECT: none at the revert for a body with a stored page. gb_page_cache follows
-- at the next refresh-derived-mvs-daily (06:03Z), which writes every active
-- body's page (refresh_gb_page_cache, FIX-1520).
-- CLASS: P. IDEMPOTENT: the guard admits either body. No BEGIN / COMMIT.
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.get_gb_page_live(uuid)');
  RAISE NOTICE '[fix1603-revert] guard: get_gb_page_live %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '3dcf8a9dc9e479b0a7ba9190c481c3f9' AND v_md5 IS DISTINCT FROM '11d841b15bf2e3fb48d830ef194ad361' THEN
    RAISE EXCEPTION '[fix1603-revert] get_gb_page_live md5 % is neither 3dcf8a9dc9e479b0a7ba9190c481c3f9 nor 11d841b15bf2e3fb48d830ef194ad361: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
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
    -- floor_vote), order introduced_at DESC, limit 15. NULLS FIRST is the
    -- PostgREST/PG default for a DESC order — and it MATTERS: this body has 1388
    -- null-introduced_at active proposals, so NULLS FIRST surfaces 15 undated
    -- rows (what the page renders) while NULLS LAST would wrongly surface the few
    -- dated ones. [[FIX-647]] verification turned on this.
    'active_proposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'status', p.status, 'type', p.type,
        'introduced_at', p.introduced_at, 'summary_plain', p.summary_plain,
        'metadata', p.metadata,
        'bill_details', (
          SELECT jsonb_build_object('bill_number', bd.bill_number)
          FROM public.bill_details bd WHERE bd.proposal_id = p.id LIMIT 1
        )
      ) ORDER BY p.introduced_at DESC NULLS FIRST)
      FROM (
        SELECT id, title, status, type, introduced_at, summary_plain, metadata
        FROM public.proposals
        WHERE governing_body_id = p_id
          AND status IN ('introduced', 'in_committee', 'passed_committee', 'floor_vote')
        ORDER BY introduced_at DESC NULLS FIRST
        LIMIT 15
      ) p
    ), '[]'::jsonb),

    -- Recent proposals: status in (enacted, signed, failed, withdrawn), order
    -- updated_at DESC, limit 5. NULLS FIRST = PostgREST/PG default for DESC.
    'recent_proposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'title', p.title, 'status', p.status, 'type', p.type,
        'introduced_at', p.introduced_at, 'summary_plain', p.summary_plain,
        'metadata', p.metadata,
        'bill_details', (
          SELECT jsonb_build_object('bill_number', bd.bill_number)
          FROM public.bill_details bd WHERE bd.proposal_id = p.id LIMIT 1
        )
      ) ORDER BY p.updated_at DESC NULLS FIRST)
      FROM (
        SELECT id, title, status, type, introduced_at, summary_plain, metadata, updated_at
        FROM public.proposals
        WHERE governing_body_id = p_id
          AND status IN ('enacted', 'signed', 'failed', 'withdrawn')
        ORDER BY updated_at DESC NULLS FIRST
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
  IF v_md5 IS DISTINCT FROM '11d841b15bf2e3fb48d830ef194ad361'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM 'anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1603-revert] read-back failed: md5 % (expected 11d841b15bf2e3fb48d830ef194ad361), proconfig %, prosecdef %, provolatile %, proacl %',
      v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1603-revert] get_gb_page_live % (was 3dcf8a9dc9e479b0a7ba9190c481c3f9)', v_md5;
END $$;
