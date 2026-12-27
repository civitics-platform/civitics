-- =============================================================================
-- scripts/fix1488-switch-on.sql — FIX-1488 (cc-450) — THE SWITCH, ON. One
-- pipeline_state row: key 'search_index_person_rows', value exactly
-- {"enabled": true}. rebuild_entity_search_index() reads the key once per run,
-- so the row changes no search result by being written: the next
-- refresh-derived-mvs-daily (by 0 6 * * *) applies it. With it on, a record
-- linked to a person leaves the index and the person gets one row under the
-- page row's id (docs/OPERATIONS.md, "What a person's row carries, switch on").
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1488-switch-on.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1488-switch-on.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1488-switch-on.sql"
--
-- GUARD: RAISEs unless the five bodies read their pins (md5(prosrc), one
-- function a name). The pins are the bodies the switch was proven on (cc-400;
-- the clone at 01:13Z 12-21; prod read by cc-450 before the go).
-- rebuild_entity_search_index's pin moved from fd45f82f… to FIX-1558's body
-- (20261227001000, cc-504): one line more in each level CASE, the switch's own
-- line untouched.
-- THE ROW: absent → the one INSERT; present and exactly {"enabled": true} →
-- no write, NOTICE "already on"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless the row reads exactly {"enabled": true} and the
-- rebuild's own expression over it (the body's line, verbatim) reads true.
-- It does not call the rebuild, and it names no other key.
-- ROLLBACK: scripts/fix1488-switch-off.sql. Before the rebuild has run it leaves
-- nothing changed; after, the next rebuild writes every row back.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key  CONSTANT text  := 'search_index_person_rows';
  c_on   CONSTANT jsonb := '{"enabled": true}'::jsonb;
  c_pins CONSTANT jsonb := jsonb_build_object(
    'rebuild_entity_search_index', '534ce69ec76ad79c98c9523f0a9807a1',
    'get_browse_page',             '6320e49367ba2974002972a40f5c3eb4',
    'get_browse_facets',           '1030417516c32da9fd6b603bf670cce9',
    'get_sitemap_official_ids',    'e82d829396e65e25afc3ed514010cf7e',
    'person_search_rows',          'ff84f2122b4b6d7a6b55b62e61eb0430');
  v_name   text;
  v_md5    text;
  v_n      int;
  v_bad    text[] := '{}';
  v_cur    jsonb;
  v_found  boolean;
  v_on     boolean;
  v_people bigint;
  v_links  bigint;
BEGIN
  -- the guard: each body reads its pin
  FOR v_name IN SELECT jsonb_object_keys(c_pins) LOOP
    SELECT count(*), max(md5(p.prosrc)) INTO v_n, v_md5
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v_name;
    IF v_n <> 1 OR v_md5 IS DISTINCT FROM c_pins->>v_name THEN
      v_bad := v_bad || format('%s: %s function(s), md5 %s, expected %s',
                               v_name, v_n, COALESCE(v_md5, '(none)'), c_pins->>v_name);
    END IF;
  END LOOP;
  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION '[fix1488] switch-on guard: % — nothing written', array_to_string(v_bad, '; ');
  END IF;

  -- the row
  SELECT ps.value INTO v_cur FROM public.pipeline_state ps WHERE ps.key = c_key FOR UPDATE;
  v_found := FOUND;
  IF NOT v_found THEN
    INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[fix1488] switch-on: % row(s) inserted, expected 1', v_n;
    END IF;
  ELSIF v_cur = c_on THEN
    RAISE NOTICE '[fix1488] search_index_person_rows already on (%): no write', v_cur;
  ELSE
    RAISE EXCEPTION '[fix1488] switch-on: search_index_person_rows reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*), max(ps.value::text)::jsonb INTO v_n, v_cur
    FROM public.pipeline_state ps WHERE ps.key = c_key;
  -- rebuild_entity_search_index's own line, verbatim
  v_on := COALESCE((SELECT ps.value = '{"enabled": true}'::jsonb
                      FROM public.pipeline_state ps
                     WHERE ps.key = 'search_index_person_rows'), false);
  IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on OR v_on IS NOT TRUE THEN
    RAISE EXCEPTION '[fix1488] switch-on read-back: % row(s), value %, the rebuild reads %', v_n, v_cur, v_on;
  END IF;

  SELECT count(*) INTO v_people FROM public.people;
  SELECT count(*) INTO v_links FROM public.official_person_links;
  RAISE NOTICE '[fix1488] search_index_person_rows on; people %, links %; applies at the next rebuild_entity_search_index',
    v_people, v_links;
END
$$;

COMMIT;
