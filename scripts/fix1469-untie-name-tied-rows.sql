-- =============================================================================
-- scripts/fix1469-untie-name-tied-rows.sql — FIX-1469, FIX-1534 (cc-490) — take
-- a federal post off the officials rows it was put on by name alone.
--
-- THIS FILE IS A TEMPLATE: its list is empty, and run as it is it refuses.
-- scripts/fix1469-name-tied-pairs.mjs writes the file to run, from the reviewed
-- pairs and nothing else:
--   node scripts/fix1469-name-tied-pairs.mjs untie --tsv docs/audits/<day>-name-tied-pairs.tsv [--unknown] --out <file.sql>
--
-- ONE statement, a single DO block, so it is atomic: any RAISE rolls the whole
-- block back and nothing is written. For each row of the list it
--   1. takes `plum_id` and `congress_nomination_id` out of source_ids;
--   2. deletes its appointments whose evidence_source is plum_book or
--      congress_nominations, and no other edge;
--   3. sets is_active to what the row's own source says: a candidate's and a
--      state legislator's true (the only value those two writers write), a
--      judge's true while there is no term_end (CourtListener's rule). A
--      member's, a merged row's (`merged_into`) and a council member's is not
--      written: the council's roll is not stored. Those that hold a mark nobody
--      can check here are named.
-- Nothing else of the row; updated_at moves by its trigger. No row is made: the
-- forced PLUM Book import and then agency-leadership give the appointee one
-- (OPERATIONS §Who heads an agency).
--
-- It refuses, naming the rows, unless every row of the list exists once, is of
-- no source whose posts are its own (plum_book, congress_nominations and the two
-- wikidata ones), and still reads as the list says: name, source, source key,
-- both ids, and how many such appointments. A list already untied writes nothing
-- and says so.
--
-- It prints a line a row, `FIX-1469 removed {…}`, with every value it removes,
-- the edges whole. KEEP THE OUTPUT: a post PLUM's file no longer lists does not
-- come back by itself, and that line is its only record.
--
-- After it, in this order: data:plum-book --force, then agency-leadership, then
-- scripts/fix1520-refresh-agency-pages.sql (a cached agency page lists the old
-- row until then, and nothing schedules it).
--   clone: node scripts/db-query.mjs --local --call --timeout 60s --file <file.sql>
--   prod:  supervised, on Craig's verdicts, under the gate, as the --then of
--          session:wait-for-gate:prod: db-query.mjs --prod --call --yes-i-mean-prod
-- =============================================================================
DO $untie$
DECLARE
  c_list CONSTANT jsonb := /*list*/'[]'/*end*/::jsonb;
  c_own  CONSTANT text[] := ARRAY['plum_book', 'congress_nominations', 'wikidata_agency_leadership', 'wikidata_governors'];
  v_ids   uuid[];
  v_rows  int;
  v_edges int;
  v_n     int;
  v_bad   text;
  v_plum  int;
  v_nom   int;
  v_on    int;
  v_off   int;
  v_left  text;
  r       record;
BEGIN
  SELECT array_agg(w.id ORDER BY w.id), count(*), sum(w.appointments) INTO v_ids, v_rows, v_edges
    FROM jsonb_to_recordset(c_list) AS w(id uuid, appointments int);
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'FIX-1469: the list is empty: write this file with scripts/fix1469-name-tied-pairs.mjs untie; nothing written';
  END IF;
  IF v_rows <> (SELECT count(DISTINCT x) FROM unnest(v_ids) AS x) THEN
    RAISE EXCEPTION 'FIX-1469: a row is in the list twice; nothing written';
  END IF;

  -- Held to the end, rows first and then their appointments.
  PERFORM 1 FROM public.officials WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.entity_connections
    WHERE from_type = 'official' AND from_id = ANY (v_ids) AND to_type = 'agency' AND connection_type = 'appointment'
      AND evidence_source IN ('plum_book', 'congress_nominations') ORDER BY id FOR UPDATE;

  FOR r IN
    WITH want AS (
      SELECT w.* FROM jsonb_to_recordset(c_list)
        AS w(id uuid, name text, source text, source_key text, plum_id text, nomination_id text, appointments int)
    ), has AS (
      SELECT o.id, o.full_name AS name, o.metadata ->> 'source' AS source,
             COALESCE('bioguide:' || (o.source_ids ->> 'congress_gov'), 'fec:' || (o.source_ids ->> 'fec_candidate_id'),
                      'openstates:' || (o.source_ids ->> 'openstates_id'), 'courtlistener:' || (o.source_ids ->> 'courtlistener_person_id'),
                      (SELECT min(k.key || ':' || k.value) FROM jsonb_each_text(o.source_ids) k WHERE k.key LIKE 'legistar:%'),
                      'fec-merged:' || (o.source_ids ->> 'merged_fec_candidate_ids')) AS source_key,
             o.source_ids ->> 'plum_id' AS plum_id, o.source_ids ->> 'congress_nomination_id' AS nomination_id,
             (SELECT count(*) FROM public.entity_connections e
               WHERE e.from_type = 'official' AND e.from_id = o.id AND e.to_type = 'agency' AND e.connection_type = 'appointment'
                 AND e.evidence_source IN ('plum_book', 'congress_nominations'))::int AS appointments
        FROM public.officials o WHERE o.id = ANY (v_ids)
    )
    SELECT count(*) FILTER (WHERE h.id IS NULL)                                          AS missing,
           count(*) FILTER (WHERE h.source = ANY (c_own))                                AS own,
           count(*) FILTER (WHERE h.plum_id IS NOT NULL OR h.nomination_id IS NOT NULL OR h.appointments > 0) AS tied,
           string_agg(format('%s (%s)', w.name, w.id), '; ' ORDER BY w.name, w.id) FILTER (WHERE h.id IS NULL)           AS missing_names,
           string_agg(format('%s (%s), %s', h.name, h.id, h.source), '; ' ORDER BY h.name, h.id) FILTER (WHERE h.source = ANY (c_own)) AS own_names,
           string_agg(format('%s (%s): %s', w.name, w.id, concat_ws(', ',
             CASE WHEN h.name IS DISTINCT FROM w.name THEN format('name is %s', h.name) END,
             CASE WHEN h.source IS DISTINCT FROM w.source THEN format('source is %s, not %s', COALESCE(h.source, 'none'), COALESCE(w.source, 'none')) END,
             CASE WHEN h.source_key IS DISTINCT FROM w.source_key THEN format('key is %s, not %s', COALESCE(h.source_key, 'none'), COALESCE(w.source_key, 'none')) END,
             CASE WHEN h.plum_id IS DISTINCT FROM w.plum_id THEN format('plum_id is %s, not %s', COALESCE(h.plum_id, 'none'), COALESCE(w.plum_id, 'none')) END,
             CASE WHEN h.nomination_id IS DISTINCT FROM w.nomination_id THEN format('nomination id is %s, not %s', COALESCE(h.nomination_id, 'none'), COALESCE(w.nomination_id, 'none')) END,
             CASE WHEN h.appointments IS DISTINCT FROM w.appointments THEN format('%s appointments, not %s', h.appointments, w.appointments) END)), '; ' ORDER BY w.name, w.id)
             FILTER (WHERE h.id IS NOT NULL AND (h.name, h.source, h.source_key, h.plum_id, h.nomination_id, h.appointments)
                       IS DISTINCT FROM (w.name, w.source, w.source_key, w.plum_id, w.nomination_id, w.appointments)) AS moved
      FROM want w LEFT JOIN has h ON h.id = w.id
  LOOP
    IF r.missing > 0 THEN RAISE EXCEPTION 'FIX-1469: no officials row: %; nothing written', r.missing_names; END IF;
    IF r.own > 0 THEN RAISE EXCEPTION 'FIX-1469: the post is the row''s own: %; nothing written', r.own_names; END IF;
    IF r.tied = 0 THEN
      RAISE NOTICE 'FIX-1469: none of the % rows holds a federal post or its id; nothing to untie', v_rows;
      RETURN;
    END IF;
    IF r.moved IS NOT NULL THEN RAISE EXCEPTION 'FIX-1469: not as the list says: %; nothing written', r.moved; END IF;
  END LOOP;

  -- What each row's mark becomes: its own source's, or as it is.
  CREATE TEMP TABLE _untie ON COMMIT DROP AS
  SELECT o.id, o.full_name, o.is_active AS was, o.source_ids ->> 'plum_id' AS plum_id, o.source_ids ->> 'congress_nomination_id' AS nomination_id,
         CASE WHEN o.source_ids ? 'congress_gov' OR o.source_ids ? 'merged_into' OR o.metadata ? 'merged_into' THEN NULL
              WHEN o.metadata ->> 'source' LIKE 'fec\_bulk\_%' OR o.source_ids ? 'openstates_id' THEN true
              WHEN o.source_ids ? 'courtlistener_person_id' THEN o.term_end IS NULL END AS own,
         CASE WHEN o.source_ids ? 'congress_gov' THEN 'member' WHEN o.source_ids ? 'merged_into' OR o.metadata ? 'merged_into' THEN 'merged'
              ELSE 'no source keeps it' END AS why
    FROM public.officials o WHERE o.id = ANY (v_ids);

  FOR r IN
    SELECT jsonb_build_object('id', u.id, 'name', u.full_name, 'plum_id', u.plum_id, 'nomination_id', u.nomination_id,
             'active', jsonb_build_object('was', u.was, 'is', COALESCE(u.own, u.was)),
             'appointments', (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]'::jsonb) FROM public.entity_connections e
               WHERE e.from_type = 'official' AND e.from_id = u.id AND e.to_type = 'agency' AND e.connection_type = 'appointment'
                 AND e.evidence_source IN ('plum_book', 'congress_nominations'))) AS gone
      FROM _untie u ORDER BY u.full_name, u.id
  LOOP
    RAISE NOTICE 'FIX-1469 removed %', r.gone;
  END LOOP;

  DELETE FROM public.entity_connections
   WHERE from_type = 'official' AND from_id = ANY (v_ids) AND to_type = 'agency' AND connection_type = 'appointment'
     AND evidence_source IN ('plum_book', 'congress_nominations');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_edges THEN
    RAISE EXCEPTION 'FIX-1469: deleted % appointments, the list has %; rolled back', v_n, v_edges;
  END IF;

  UPDATE public.officials o
     SET source_ids = o.source_ids - 'plum_id' - 'congress_nomination_id', is_active = COALESCE(u.own, o.is_active)
    FROM _untie u WHERE u.id = o.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_rows THEN
    RAISE EXCEPTION 'FIX-1469: changed % rows, the list has %; rolled back', v_n, v_rows;
  END IF;

  SELECT count(*) INTO v_n FROM public.officials o
   WHERE o.id = ANY (v_ids) AND (o.source_ids ? 'plum_id' OR o.source_ids ? 'congress_nomination_id'
      OR EXISTS (SELECT 1 FROM public.entity_connections e WHERE e.from_type = 'official' AND e.from_id = o.id AND e.to_type = 'agency'
                   AND e.connection_type = 'appointment' AND e.evidence_source IN ('plum_book', 'congress_nominations')));
  IF v_n <> 0 THEN RAISE EXCEPTION 'FIX-1469: % rows still hold a federal post or its id; rolled back', v_n; END IF;

  SELECT count(plum_id), count(nomination_id), count(*) FILTER (WHERE own AND NOT was), count(*) FILTER (WHERE NOT own AND was),
         string_agg(format('%s (%s, %s, %s)', full_name, id, CASE WHEN was THEN 'active' ELSE 'not active' END, why), '; ' ORDER BY full_name, id) FILTER (WHERE own IS NULL)
    INTO v_plum, v_nom, v_on, v_off, v_left FROM _untie;
  RAISE NOTICE 'FIX-1469: untied % rows: % plum ids, % nomination ids, % appointments; set active %, set not active %', v_rows, v_plum, v_nom, v_edges, v_on, v_off;
  RAISE NOTICE 'FIX-1469: active mark left as it is: %', COALESCE(v_left, 'none');
END $untie$;
