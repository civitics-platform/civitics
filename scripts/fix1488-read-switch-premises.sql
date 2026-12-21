-- =============================================================================
-- FIX-1488 (cc-450) — the SWITCH PREMISES read. One statement, one
-- jsonb_pretty row, read-only; public.person_search_rows() is called once.
-- It runs before and after scripts/fix1488-switch-on.sql, and after the first
-- rebuild_entity_search_index that reads the switch on: what the switch will
-- change in search, and what the index holds now.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1488-read-switch-premises.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1488-read-switch-premises.sql
--
-- What it prints:
--   md5s, switch       the five bodies (scripts/fix1488-switch-on.sql pins
--                      them); the switch row whole (absent = off)
--   people, links, links_by_kind
--   person_rows        person_search_rows(): rows; qualifies true / false; by
--                      status; former; header record not the page row (and
--                      who); rows with also_records; rows with alt_names
--   index              officials rows now, rows carrying also_records /
--                      alt_names, the stamp
--   switch_on          what the next rebuild writes with the switch on:
--                      leave = the linked records in the index that are not a
--                      page row (the results that leave; by kind, shells);
--                      enter = the qualifying people whose page row is not in
--                      the index (the rows that enter); in_place = page rows
--                      in the index that become the person's row;
--                      officials_after = the index now − leave + enter;
--                      and from officials as they are now (the officials
--                      block's WHERE), what the rebuild would write off and on
--   anomalies          each listed, at most 50: a person with no page row in
--                      officials; a person whose page row is not among its own
--                      links (no row, its records stay as today); a row with an
--                      empty secondary_label; a qualifies false row; a page row
--                      linked to another person
--   named              Schiff S001150, Vance V000137, Gallego G000574, Rubio
--                      R000595, Inhofe I000024, Mullin M001190, Romney
--                      R000615, Sinema S001191, Haaland H001080, by the page
--                      row's bioguide: the row as search will print it (the
--                      name, the label, also_line by alsoLine's rule), its
--                      columns, the page row's index row now, and every record
--                      in G3's order with the fields G3 and recordName read
--   daily              refresh-derived-mvs-daily: its registry row, the last
--                      five runs (the search unit's seconds), a run or a
--                      backend running now, the next due instant, the
--                      dispatcher's hold
--   adam_schiff        get_browse_page('official', '{}', 'adam schiff') now:
--                      its rows' ids and labels
-- =============================================================================
WITH psr AS MATERIALIZED (
  SELECT * FROM public.person_search_rows()
), ix AS MATERIALIZED (
  -- the index's official ids, once; joined by hash, never probed a row at a time
  SELECT e.entity_id FROM public.entity_search_index e WHERE e.kind = 'official'
), rec AS MATERIALIZED (
  SELECT ps.person_id, ps.page_official_id, r.official_id, r.ord::int AS g3,
         r.official_id = ps.page_official_id AS is_page,
         l.evidence_kind,
         o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into'] AS shell,
         ix.entity_id IS NOT NULL AS in_idx
    FROM psr ps
    CROSS JOIN LATERAL unnest(ps.record_ids) WITH ORDINALITY AS r(official_id, ord)
    JOIN public.officials o ON o.id = r.official_id
    LEFT JOIN public.official_person_links l ON l.official_id = r.official_id
    LEFT JOIN ix ON ix.entity_id = r.official_id
), px AS MATERIALIZED (
  SELECT ps.*,
         po.full_name AS page_name,
         po.source_ids->>'congress_gov' AS bioguide,
         ps.header_official_id <> ps.page_official_id AS header_not_page,
         ix.entity_id IS NOT NULL AS page_in_idx,
         -- apps/civitics/src/lib/person-records.ts alsoLine: the non-empty
         -- names, two at most, then "+N more"; NULL when there is none
         (SELECT CASE WHEN count(*) = 0 THEN NULL
                      ELSE 'also: ' || string_agg(a.x, ' · ' ORDER BY a.k) FILTER (WHERE a.k <= 2)
                           || CASE WHEN count(*) > 2 THEN ' +' || (count(*) - 2) || ' more' ELSE '' END
                 END
            FROM (SELECT u.x, row_number() OVER (ORDER BY u.i) AS k
                    FROM unnest(ps.also_records) WITH ORDINALITY AS u(x, i)
                   WHERE u.x IS NOT NULL AND btrim(u.x) <> '') a) AS also_line
    FROM psr ps
    JOIN public.officials po ON po.id = ps.page_official_id
    LEFT JOIN ix ON ix.entity_id = ps.page_official_id
), passing AS (
  -- rebuild_entity_search_index's officials block's WHERE, over officials now
  SELECT count(*) AS off_rows,
         count(*) - count(r.official_id) AS unlinked_rows
    FROM public.officials o
    LEFT JOIN (SELECT DISTINCT official_id FROM rec) r ON r.official_id = o.id
   WHERE (o.is_active OR o.source_ids ? 'congress_gov')
     AND NOT (o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into'])
), idx AS (
  SELECT count(*) AS officials,
         count(*) FILTER (WHERE e.also_records IS NOT NULL) AS with_also,
         count(*) FILTER (WHERE e.alt_names IS NOT NULL) AS with_alt
    FROM public.entity_search_index e WHERE e.kind = 'official'
), named AS (
  SELECT * FROM (VALUES
    (1, 'S001150', 'Schiff'), (2, 'V000137', 'Vance'), (3, 'G000574', 'Gallego'),
    (4, 'R000595', 'Rubio'), (5, 'I000024', 'Inhofe'), (6, 'M001190', 'Mullin'),
    (7, 'R000615', 'Romney'), (8, 'S001191', 'Sinema'), (9, 'H001080', 'Haaland')
  ) v(n, bioguide, who)
), nx AS MATERIALIZED (
  -- the named people's rows, and every record of each in G3's order, in one pass
  SELECT nm.n, nm.who, nm.bioguide AS named_bioguide, x.*,
         (SELECT jsonb_build_object('label', e.secondary_label, 'status', e.status,
                                    'also_records', e.also_records)
            FROM public.entity_search_index e
           WHERE e.kind = 'official' AND e.entity_id = x.page_official_id) AS idx_now
    FROM named nm
    LEFT JOIN px x ON x.bioguide = nm.bioguide
), nrec AS (
  SELECT r.person_id,
         jsonb_agg(jsonb_build_object(
           'g3', r.g3, 'page', r.is_page, 'header', r.official_id = n.header_official_id,
           'full_name', o.full_name, 'role_title', o.role_title, 'tier', o.tier,
           'is_active', o.is_active, 'term_start', o.term_start,
           'cycle', NULLIF(o.metadata->>'cycle', ''), 'kind', r.evidence_kind,
           'shell', r.shell, 'in_index', r.in_idx) ORDER BY r.g3) AS records
    FROM rec r
    JOIN nx n ON n.person_id = r.person_id
    JOIN public.officials o ON o.id = r.official_id
   GROUP BY r.person_id
), sched AS (
  SELECT r.deadline_rule,
         public.cron_next_slot(regexp_replace(r.deadline_rule, '^by ', ''), now()) AS next_due
    FROM public.job_registry r WHERE r.job = 'refresh-derived-mvs-daily'
), adam AS (
  SELECT public.get_browse_page('official', '{}'::jsonb, 'adam schiff') AS j
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'md5s', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
             FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('rebuild_entity_search_index', 'get_browse_page', 'get_browse_facets',
                                'get_sitemap_official_ids', 'person_search_rows')),
  'switch', (SELECT jsonb_build_object('value', ps.value, 'updated_at', ps.updated_at)
               FROM public.pipeline_state ps WHERE ps.key = 'search_index_person_rows'),
  'people', (SELECT count(*) FROM public.people),
  'links', (SELECT count(*) FROM public.official_person_links),
  'links_by_kind', (SELECT jsonb_object_agg(evidence_kind, n)
                      FROM (SELECT evidence_kind, count(*) AS n FROM public.official_person_links GROUP BY 1) s),
  'person_rows', (SELECT jsonb_build_object(
      'rows', count(*),
      'qualifies_true', count(*) FILTER (WHERE qualifies),
      'qualifies_false', count(*) FILTER (WHERE NOT qualifies),
      'by_status', (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*) AS n FROM px GROUP BY 1) s),
      'former_true', count(*) FILTER (WHERE former),
      'header_not_page', count(*) FILTER (WHERE header_not_page),
      'header_not_page_who', (SELECT COALESCE(jsonb_agg(jsonb_build_object('page', page_name, 'label', secondary_label)
                                                ORDER BY page_name), '[]'::jsonb)
                                FROM px WHERE header_not_page),
      'with_also_records', count(*) FILTER (WHERE cardinality(also_records) > 0),
      'with_alt_names', count(*) FILTER (WHERE alt_names IS NOT NULL))
      FROM px),
  'index', (SELECT jsonb_build_object(
      'officials', i.officials,
      'rows_with_also_records', i.with_also,
      'rows_with_alt_names', i.with_alt,
      'stamp', (SELECT value FROM public.pipeline_state WHERE key = 'entity_search_index'))
      FROM idx i),
  'switch_on', (SELECT jsonb_build_object(
      'leave', (SELECT count(*) FROM rec WHERE NOT is_page AND in_idx),
      'leave_people', (SELECT count(DISTINCT person_id) FROM rec WHERE NOT is_page AND in_idx),
      'leave_by_kind', (SELECT COALESCE(jsonb_object_agg(k, n), '{}'::jsonb)
                          FROM (SELECT COALESCE(evidence_kind, '(no link)') AS k, count(*) AS n
                                  FROM rec WHERE NOT is_page AND in_idx GROUP BY 1) s),
      'leave_shells', (SELECT count(*) FROM rec WHERE NOT is_page AND in_idx AND shell),
      'enter', (SELECT count(*) FROM px WHERE qualifies AND NOT page_in_idx),
      'enter_who', (SELECT COALESCE(jsonb_agg(jsonb_build_object('page', page_name, 'label', secondary_label)
                                      ORDER BY page_name), '[]'::jsonb)
                      FROM (SELECT * FROM px WHERE qualifies AND NOT page_in_idx ORDER BY page_name LIMIT 50) s),
      'in_place', (SELECT count(*) FROM px WHERE qualifies AND page_in_idx),
      'officials_after', i.officials
                         - (SELECT count(*) FROM rec WHERE NOT is_page AND in_idx)
                         + (SELECT count(*) FROM px WHERE qualifies AND NOT page_in_idx),
      'from_officials_now', (SELECT jsonb_build_object(
          'switch_off_rows', p.off_rows,
          'switch_on_rows', p.unlinked_rows + (SELECT count(*) FROM px WHERE qualifies))
          FROM passing p))
      FROM idx i),
  'anomalies', jsonb_build_object(
      'no_page_row_in_officials', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                       'person', p.id, 'display_name', p.display_name,
                                       'primary_official_id', p.primary_official_id)), '[]'::jsonb)
                                     FROM (SELECT * FROM public.people p
                                            WHERE p.primary_official_id IS NULL
                                               OR NOT EXISTS (SELECT 1 FROM public.officials o WHERE o.id = p.primary_official_id)
                                            ORDER BY p.id LIMIT 50) p),
      'page_row_not_among_links', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                       'person', p.id, 'display_name', p.display_name,
                                       'primary_official_id', p.primary_official_id)), '[]'::jsonb)
                                     FROM (SELECT * FROM public.people p
                                            WHERE NOT EXISTS (SELECT 1 FROM public.official_person_links l
                                                               WHERE l.person_id = p.id
                                                                 AND l.official_id = p.primary_official_id)
                                            ORDER BY p.id LIMIT 50) p),
      'empty_secondary_label', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                    'person', person_id, 'page', page_name, 'label', secondary_label)), '[]'::jsonb)
                                  FROM (SELECT * FROM px WHERE secondary_label IS NULL OR btrim(secondary_label) = ''
                                         ORDER BY page_name LIMIT 50) s),
      'qualifies_false', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'person', person_id, 'page', page_name, 'label', secondary_label,
                              'records', cardinality(record_ids))), '[]'::jsonb)
                            FROM (SELECT * FROM px WHERE NOT qualifies ORDER BY page_name LIMIT 50) s),
      'page_row_linked_to_another_person', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                                'person', p.id, 'page_row', p.primary_official_id,
                                                'linked_to', l.person_id)), '[]'::jsonb)
                                              FROM public.people p
                                              JOIN public.official_person_links l ON l.official_id = p.primary_official_id
                                             WHERE l.person_id <> p.id)),
  'named', (SELECT jsonb_object_agg(x.n || ' ' || x.who, CASE WHEN x.person_id IS NULL THEN NULL ELSE jsonb_build_object(
      'bioguide', x.named_bioguide,
      'search_prints', jsonb_build_object('name', x.page_name, 'label', x.secondary_label, 'also', x.also_line),
      'status', x.status, 'former', x.former, 'qualifies', x.qualifies,
      'also_records', x.also_records, 'alt_names', x.alt_names,
      'header_is_page', NOT x.header_not_page,
      'page_row_in_index_now', x.idx_now,
      'records', nr.records) END)
      FROM nx x LEFT JOIN nrec nr ON nr.person_id = x.person_id),
  'daily', jsonb_build_object(
      'deadline_rule', (SELECT deadline_rule FROM sched),
      'next_due', (SELECT next_due FROM sched),
      'last_five', (SELECT jsonb_agg(jsonb_build_object(
                       'started_at', d.started_at, 'completed_at', d.completed_at, 'status', d.status,
                       'search_s', (d.metadata -> 'unit_seconds' ->> 'rebuild_entity_search_index')::numeric)
                       ORDER BY d.started_at DESC)
                      FROM (SELECT * FROM public.data_sync_log
                             WHERE pipeline = 'refresh_derived_mvs'
                               AND metadata ->> 'cadence' IS DISTINCT FROM 'weekly'
                               AND status <> 'skipped'
                             ORDER BY started_at DESC LIMIT 5) d),
      'running_row', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                         'started_at', d.started_at, 'cadence', d.metadata->>'cadence',
                         'current_unit', d.metadata->>'current_unit')), '[]'::jsonb)
                        FROM public.data_sync_log d
                       WHERE d.pipeline = 'refresh_derived_mvs' AND d.status = 'running'),
      'backend_running_rebuild', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                     'pid', a.pid, 'query_start', a.query_start, 'state', a.state)), '[]'::jsonb)
                                    FROM pg_stat_activity a
                                   WHERE a.pid <> pg_backend_pid() AND a.state <> 'idle'
                                     AND a.query ILIKE '%rebuild_entity_search_index%'),
      'dispatcher_hold', (SELECT value FROM public.pipeline_state WHERE key = 'dispatcher_hold')),
  'adam_schiff', (SELECT jsonb_build_object(
      'rows', jsonb_array_length(a.j->'rows'),
      'ids', (SELECT jsonb_agg(jsonb_build_object('id', r->>'entity_id', 'name', r->>'display_name',
                                                  'label', r->>'secondary_label', 'also', r->'also_records'))
                FROM jsonb_array_elements(a.j->'rows') r))
      FROM adam a)
));
