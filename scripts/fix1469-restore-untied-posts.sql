-- =============================================================================
-- scripts/fix1469-restore-untied-posts.sql — FIX-1469, FIX-1534 (cc-500) — give
-- the posts an untie took off, and nothing has put back, a row of their own.
--
-- THIS FILE IS A TEMPLATE: its list is empty, and run as it is it refuses.
-- scripts/fix1469-name-tied-pairs.mjs writes the file to run, from the untie's
-- kept output and nothing else:
--   node scripts/fix1469-name-tied-pairs.mjs restore --removed <untie-output.txt> --out <file.sql>
--
-- It runs LAST: the untie, data:plum-book --force, agency-leadership, this, then
-- scripts/fix1520-refresh-agency-pages.sql. The first two put back every post
-- whose person the sources still list; the store decides what is missing.
--
-- ONE statement, a single DO block, so it is atomic. For each removed post it
-- looks at the agency's appointments on every row but the untied ones, and
-- writes nothing when one stands
--   1. on the person's own row: the one whose source_ids carries the post's PLUM
--      person id or nomination id;
--   2. with that id on the appointment itself. The import puts several PLUM ids
--      of one person on one row, and the row stores one of them;
--   3. on a PLUM Book or a confirmation's row of the same name. Ids that share a
--      name at one agency are one person to the import (FIX-1549). These are
--      named at the end: no id says so.
-- It is `back` when it is the same post, `replaced` when another stands there.
-- Otherwise the post is inserted: on the person's own row, or on a new one. Two
-- ids are two people here, whatever the name; one id is one row. The same post
-- taken off two rows is written once (`twice`).
--
-- The new row is what the source's own writer inserts: plum-book/index.ts for
-- PLUM's, resolveNominee in agency-leadership/index.ts for a confirmation's,
-- which has no term dates. An ended post makes a row that is not active. The
-- name is the untied row's: PLUM's own spelling, often in capitals, is in no
-- removed line. The appointment keeps every value but its id, its official and
-- derived_at. The row carries metadata.restored_by.
--
-- It refuses, and writes nothing, when an untied row holds a federal post or its
-- id again, when a removed post's agency is gone, when a person's id is on two
-- rows, or when an appointment does not read back as it was removed. A second
-- run inserts nothing and says so.
--
-- It prints a line a post (`FIX-1469 back|replaced|twice {…}`) and each row and
-- appointment it inserts whole. KEEP THE OUTPUT: it is what undoes this.
--   clone: node scripts/db-query.mjs --local --call --timeout 60s --file <file.sql>
--   prod:  supervised, under the gate, as the untie is run
-- =============================================================================
DO $restore$
DECLARE
  c_list    CONSTANT jsonb := /*list*/'[]'/*end*/::jsonb;
  c_sources CONSTANT text[] := ARRAY['plum_book', 'congress_nominations'];
  v_untied uuid[];
  v_place  uuid;
  v_bad    text;
  v_rows   int;
  v_edges  int;
  r        record;
BEGIN
  SELECT array_agg((x ->> 'id')::uuid) INTO v_untied FROM jsonb_array_elements(c_list) AS x;
  IF v_untied IS NULL THEN
    RAISE EXCEPTION 'FIX-1469: the list is empty: write this file with scripts/fix1469-name-tied-pairs.mjs restore; nothing written';
  END IF;

  PERFORM 1 FROM public.officials WHERE id = ANY (v_untied) ORDER BY id FOR SHARE;
  SELECT string_agg(format('%s (%s)', o.full_name, o.id), '; ' ORDER BY o.full_name, o.id) INTO v_bad
    FROM public.officials o
   WHERE o.id = ANY (v_untied) AND (o.source_ids ? 'plum_id' OR o.source_ids ? 'congress_nomination_id'
      OR EXISTS (SELECT 1 FROM public.entity_connections e WHERE e.from_type = 'official' AND e.from_id = o.id AND e.to_type = 'agency'
                   AND e.connection_type = 'appointment' AND e.evidence_source = ANY (c_sources)));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIX-1469: an untied row holds a federal post or its id again: %; nothing written', v_bad; END IF;

  -- A line a removed post: whose row the person's is, and what stands at the agency.
  CREATE TEMP TABLE _restore ON COMMIT DROP AS
  WITH gone AS MATERIALIZED (
    SELECT x ->> 'name' AS name, lower(regexp_replace(btrim(x ->> 'name'), '\s+', ' ', 'g')) AS name_key, e.value AS edge,
           (e.value ->> 'to_id')::uuid AS agency_id, e.value -> 'metadata' ->> 'position_title' AS title,
           (e.value ->> 'occurred_at')::date AS began, (e.value ->> 'ended_at')::date AS ended,
           CASE e.value ->> 'evidence_source' WHEN 'plum_book' THEN e.value -> 'metadata' ->> 'plum_person_id'
                ELSE e.value -> 'metadata' ->> 'congress_nomination_id' END AS person_id,
           e.value -> 'metadata' -> 'plum_book' ->> 'plum_person_id' AS beside_id
      FROM jsonb_array_elements(c_list) AS x CROSS JOIN LATERAL jsonb_array_elements(x -> 'appointments') AS e
  ), owner AS MATERIALIZED (
    SELECT o.id, k.person_id
      FROM public.officials o CROSS JOIN LATERAL (VALUES (o.source_ids ->> 'plum_id'), (o.source_ids ->> 'congress_nomination_id')) AS k(person_id)
     WHERE k.person_id IN (SELECT person_id FROM gone UNION ALL SELECT beside_id FROM gone)
  ), held AS MATERIALIZED (
    SELECT e.from_id, e.to_id, e.occurred_at, e.ended_at, o.created_at, o.full_name,
           ARRAY[e.metadata ->> 'plum_person_id', e.metadata ->> 'congress_nomination_id', e.metadata -> 'plum_book' ->> 'plum_person_id'] AS ids,
           ARRAY[e.metadata ->> 'position_title', e.metadata -> 'plum_book' ->> 'position_title'] AS titles,
           CASE WHEN o.metadata ->> 'source' = ANY (c_sources) AND NOT o.metadata ? 'merged_into'
                THEN lower(regexp_replace(btrim(o.full_name), '\s+', ' ', 'g')) END AS name_key
      FROM public.entity_connections e JOIN public.officials o ON o.id = e.from_id
     WHERE e.from_type = 'official' AND e.to_type = 'agency' AND e.connection_type = 'appointment'
       AND e.to_id IN (SELECT agency_id FROM gone) AND e.from_id <> ALL (v_untied)
  )
  SELECT g.*, w.id AS own_id, a.id IS NOT NULL AS agency_stands,
         (SELECT string_agg(o.id::text, ', ' ORDER BY o.id) FROM owner o WHERE o.person_id = g.person_id HAVING count(*) > 1) AS on_two_rows,
         h.how, h.stands, h.same_post,
         row_number() OVER (PARTITION BY COALESCE(w.id::text, g.person_id), g.agency_id, h.how IS NULL
                            ORDER BY g.ended IS NULL DESC, g.began DESC NULLS LAST, g.edge ->> 'id') AS nth
    FROM gone g
    LEFT JOIN public.agencies a ON a.id = g.agency_id
    LEFT JOIN LATERAL (SELECT o.id FROM owner o WHERE o.person_id IN (g.person_id, g.beside_id)
                        ORDER BY (o.person_id = g.person_id) DESC, o.id LIMIT 1) w ON true
    LEFT JOIN LATERAL (
      SELECT f.how, COALESCE(g.title = ANY (h.titles), false) AND ARRAY[g.person_id, g.beside_id] && h.ids AS same_post,
             jsonb_build_object('row', h.from_id, 'name', h.full_name, 'title', h.titles[1], 'start', h.occurred_at, 'end', h.ended_at) AS stands
        FROM held h CROSS JOIN LATERAL (SELECT CASE WHEN h.from_id = w.id THEN 'its row' WHEN ARRAY[g.person_id, g.beside_id] && h.ids THEN 'its id on the post'
                                                    WHEN h.name_key = g.name_key THEN 'the name' END AS how) f
       WHERE h.to_id = g.agency_id AND f.how IS NOT NULL
       ORDER BY array_position(ARRAY['its row', 'its id on the post', 'the name'], f.how), h.created_at, h.from_id LIMIT 1) h ON true;

  SELECT string_agg(DISTINCT format('%s (%s, %s)', name, title, agency_id), '; ') INTO v_bad FROM _restore WHERE NOT agency_stands;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIX-1469: no such agency any more: %; nothing written', v_bad; END IF;
  SELECT string_agg(DISTINCT format('%s, %s: %s', name, person_id, on_two_rows), '; ') INTO v_bad FROM _restore WHERE on_two_rows IS NOT NULL;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIX-1469: a person''s id is on two rows: %; nothing written', v_bad; END IF;

  -- One new row a person with none, read from the post their writer would read: the open one that began last, else the one that ended last.
  CREATE TEMP TABLE _made ON COMMIT DROP AS
  SELECT gen_random_uuid() AS id, m.* FROM (
    SELECT DISTINCT ON (person_id) person_id, name, title, ended IS NULL AS open, edge ->> 'evidence_source' AS source, edge -> 'metadata' AS metadata
      FROM _restore WHERE how IS NULL AND nth = 1 AND own_id IS NULL
     ORDER BY person_id, ended IS NULL DESC, COALESCE(ended, began) DESC NULLS LAST, edge ->> 'id') m;
  SELECT id INTO v_place FROM public.jurisdictions WHERE fips_code = '00';
  IF v_place IS NULL AND EXISTS (SELECT 1 FROM _made) THEN RAISE EXCEPTION 'FIX-1469: no federal jurisdiction (fips_code 00); nothing written'; END IF;

  INSERT INTO public.officials (id, full_name, role_title, is_active, term_start, term_end, jurisdiction_id, source_ids, metadata)
  SELECT m.id, m.name, CASE m.source WHEN 'plum_book' THEN left(m.title, 200) ELSE m.title END, m.open,
         CASE m.source WHEN 'plum_book' THEN (m.metadata ->> 'start_date')::date END, CASE m.source WHEN 'plum_book' THEN (m.metadata ->> 'end_date')::date END, v_place,
         jsonb_build_object(CASE m.source WHEN 'plum_book' THEN 'plum_id' ELSE 'congress_nomination_id' END, m.person_id),
         jsonb_build_object('source', m.source, 'restored_by', 'FIX-1469')
           || CASE m.source WHEN 'plum_book' THEN jsonb_build_object('appointment_type', m.metadata -> 'appointment_type') ELSE '{}'::jsonb END
    FROM _made m;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  ALTER TABLE _restore ADD COLUMN edge_id uuid;
  UPDATE _restore SET edge_id = gen_random_uuid() WHERE how IS NULL AND nth = 1;
  INSERT INTO public.entity_connections (id, from_type, from_id, to_type, to_id, connection_type, strength, amount_cents, occurred_at, ended_at,
                                         evidence_count, evidence_source, evidence_ids, metadata)
  SELECT g.edge_id, e.from_type, COALESCE(g.own_id, m.id), e.to_type, e.to_id, e.connection_type, e.strength, e.amount_cents, e.occurred_at, e.ended_at,
         e.evidence_count, e.evidence_source, e.evidence_ids, e.metadata
    FROM _restore g CROSS JOIN LATERAL jsonb_populate_record(NULL::public.entity_connections, g.edge) AS e LEFT JOIN _made m ON m.person_id = g.person_id
   WHERE g.edge_id IS NOT NULL;
  GET DIAGNOSTICS v_edges = ROW_COUNT;
  SELECT string_agg(format('%s (%s)', g.name, g.title), '; ' ORDER BY g.name) INTO v_bad
    FROM _restore g LEFT JOIN public.entity_connections e ON e.id = g.edge_id
   WHERE g.edge_id IS NOT NULL AND (to_jsonb(e) - 'id' - 'from_id' - 'derived_at') IS DISTINCT FROM (g.edge - 'id' - 'from_id' - 'derived_at');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIX-1469: does not read back as it was removed: %; rolled back', v_bad; END IF;

  FOR r IN SELECT CASE WHEN how IS NULL THEN 'twice' WHEN same_post THEN 'back' ELSE 'replaced' END AS what,
                  jsonb_build_object('name', name, 'title', title, 'person_id', person_id, 'agency_id', agency_id, 'found_by', how, 'stands', stands) AS line
             FROM _restore WHERE edge_id IS NULL ORDER BY 1, name, title LOOP
    RAISE NOTICE 'FIX-1469 % %', r.what, r.line;
  END LOOP;
  FOR r IN SELECT to_jsonb(o) AS made FROM public.officials o JOIN _made m ON m.id = o.id ORDER BY o.full_name, o.id LOOP
    RAISE NOTICE 'FIX-1469 inserted row %', r.made;
  END LOOP;
  FOR r IN SELECT to_jsonb(e) AS made FROM public.entity_connections e JOIN _restore g ON g.edge_id = e.id ORDER BY g.name, e.id LOOP
    RAISE NOTICE 'FIX-1469 inserted post %', r.made;
  END LOOP;

  SELECT count(*) AS posts, count(*) FILTER (WHERE same_post) AS back, count(*) FILTER (WHERE NOT same_post) AS replaced,
         count(*) FILTER (WHERE how IS NULL AND edge_id IS NULL) AS twice,
         string_agg(format('%s (%s, now %s)', name, title, stands ->> 'title'), '; ' ORDER BY name, title) FILTER (WHERE how = 'the name') AS by_name
    INTO r FROM _restore;
  RAISE NOTICE 'FIX-1469: % posts were taken off: % back, % replaced by another post, % inserted, % the same post off a second row; % new rows',
    r.posts, r.back, r.replaced, v_edges, r.twice, v_rows;
  RAISE NOTICE 'FIX-1469: found by the name at the agency, and by no id: %', COALESCE(r.by_name, 'none');
  IF v_edges = 0 THEN RAISE NOTICE 'FIX-1469: nothing is missing; nothing written'; END IF;
  DROP TABLE _restore, _made;
END $restore$;
