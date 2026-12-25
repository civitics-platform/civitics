-- =============================================================================
-- scripts/fix1549-read-plum-book.sql — FIX-1548, FIX-1543, FIX-1545, FIX-1549
-- (cc-479) — what the store holds before and after an applied PLUM Book import.
-- READ-ONLY. ONE statement, one jsonb_pretty row, so two readings lie side by
-- side. The nominations pass's side is scripts/fix1527-read-after-apply.sql.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1549-read-plum-book.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1549-read-plum-book.sql
--
-- "An appointment" is an 'appointment' edge from an official to an agency, from
-- any source; it is open with no ended_at, and it reads current when its
-- metadata.is_current is true too. "A PLUM Book row" is an officials row whose
-- metadata.source is plum_book. The keys:
--   read_at              now(), the reading's instant
--   switch, state        the pipeline_state rows plum_book_apply and
--                        plum_book_state, or null
--   runs                 the import's last three data_sync_log rows, metadata whole
--   plum_rows            PLUM Book rows: total, active, with a date, with neither
--                        date, active with neither, created in the last day
--   inactive_but_current inactive officials holding an open appointment that
--                        reads current, by metadata.source: rows; of them those
--                        that carry a nomination id, and those that carry a
--                        congress_gov id. FIX-1548's fault is plum_book's rows
--                        less its nomination_id ones
--   inactive_names       the first 40 of them by source and name
--   lists                EPA, DHS, NRC: open appointments that read current, and
--                        those of them whose own row is inactive
--   active_none_open     active PLUM Book rows with no open appointment, and the
--                        first 40 by name
--   new_name_twice       names on two or more PLUM Book rows created in the last
--                        day and appointed at one agency: last_day, and by_run,
--                        those with two or more rows made since the start of the
--                        newest run that inserted any (FIX-1549: none), first 40
--   six_agencies         PLUM Book appointments at USDA, DOD, OMB, ONCD, CPSC and
--                        ATBCB: total and open; and the confirmations there that
--                        carry PLUM's record
--   lost_confirmations   edge_not_the_pass's: edges that carry a nomination id
--                        and are not congress_nominations; row_without_one: rows
--                        of the pass's two sources that carry a nomination id and
--                        hold no confirmation edge (its pair was written over).
--                        Each a count and the first 40 (FIX-1543: none)
--   named                Makary's, Reitz's and Slater's rows and appointments
--   rollins              Brooke Rollins's rows and appointments, every source
--   tables               officials and entity_connections: live and dead tuples,
--                        the last vacuum and analyze of each kind; the dispatched
--                        vacuum row's rule, the dead tuples that arm it (line),
--                        the day its floor falls due counted from the last vacuum
--                        of any kind, its vacuum_left key, and its last two
--                        dispatch_log rows
-- =============================================================================
WITH appt AS MATERIALIZED (
  SELECT e.id, e.from_id, e.to_id, e.evidence_source, e.occurred_at, e.ended_at, e.metadata,
         e.ended_at IS NULL AS open,
         e.ended_at IS NULL AND e.metadata ->> 'is_current' = 'true' AS current,
         a.acronym, COALESCE(a.acronym, a.name) AS agency
    FROM public.entity_connections e
    LEFT JOIN public.agencies a ON a.id = e.to_id
   WHERE e.connection_type = 'appointment' AND e.from_type = 'official' AND e.to_type = 'agency'
), person AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.is_active, o.term_start, o.term_end, o.created_at, o.updated_at,
         COALESCE(o.metadata ->> 'source', 'no_source') AS source,
         o.source_ids ->> 'plum_id' AS plum_id,
         o.source_ids ->> 'congress_nomination_id' AS nomination_id,
         o.source_ids ->> 'congress_gov' AS congress_gov
    FROM public.officials o
   WHERE o.metadata ->> 'source' IN ('plum_book', 'congress_nominations', 'wikidata_agency_leadership')
      OR o.source_ids ->> 'congress_nomination_id' IS NOT NULL
      OR o.id IN (SELECT from_id FROM appt)
), plum AS (
  SELECT * FROM person WHERE source = 'plum_book'
), hidden AS (
  SELECT p.*, row_number() OVER (ORDER BY p.source, p.full_name, p.id) AS n
    FROM person p
   WHERE NOT p.is_active AND EXISTS (SELECT 1 FROM appt x WHERE x.from_id = p.id AND x.current)
), idle AS (
  SELECT p.*, row_number() OVER (ORDER BY p.full_name, p.id) AS n
    FROM plum p
   WHERE p.is_active AND NOT EXISTS (SELECT 1 FROM appt x WHERE x.from_id = p.id AND x.open)
), last_insert AS (
  SELECT max(d.started_at) AS at FROM public.data_sync_log d WHERE d.pipeline = 'plum_book' AND d.rows_inserted > 0
), twice AS (
  SELECT lower(regexp_replace(btrim(p.full_name), '\s+', ' ', 'g')) AS name, x.agency,
         count(DISTINCT p.id) AS rows, jsonb_agg(DISTINCT p.id) AS ids, max(p.created_at) AS newest,
         count(DISTINCT p.id) FILTER (WHERE p.created_at >= (SELECT at FROM last_insert)) AS by_run
    FROM plum p JOIN appt x ON x.from_id = p.id
   WHERE p.created_at > now() - interval '1 day'
   GROUP BY 1, 2 HAVING count(DISTINCT p.id) > 1
), lost AS (
  SELECT 'edge_not_the_pass''s' AS kind, p.id, p.full_name, x.agency || ' ' || x.evidence_source AS holds
    FROM appt x JOIN person p ON p.id = x.from_id
   WHERE x.evidence_source <> 'congress_nominations' AND x.metadata ? 'congress_nomination_id'
  UNION ALL
  SELECT 'row_without_one', p.id, p.full_name,
         (SELECT string_agg(x.agency || ' ' || x.evidence_source, ', ' ORDER BY x.agency) FROM appt x WHERE x.from_id = p.id)
    FROM person p
   WHERE p.nomination_id IS NOT NULL AND p.source IN ('plum_book', 'congress_nominations')
     AND NOT EXISTS (SELECT 1 FROM appt x WHERE x.from_id = p.id AND x.evidence_source = 'congress_nominations')
), lost_n AS (
  SELECT l.*, row_number() OVER (PARTITION BY l.kind ORDER BY l.full_name, l.id) AS n FROM lost l
), shown AS (
  SELECT p.id, p.full_name,
         p.full_name ~* '^brooke\M.*\mrollins$' AS rollins,
         jsonb_build_object(
           'id', p.id, 'full_name', p.full_name, 'role_title', p.role_title, 'source', p.source, 'is_active', p.is_active,
           'term_start', p.term_start, 'term_end', p.term_end, 'nomination_id', p.nomination_id, 'plum_id', p.plum_id,
           'created_at', p.created_at,
           'appointments', (SELECT jsonb_agg(jsonb_build_object(
                                     'agency', x.agency, 'evidence_source', x.evidence_source, 'post', x.metadata ->> 'position_title',
                                     'occurred_at', x.occurred_at, 'ended_at', x.ended_at, 'is_current', x.metadata -> 'is_current',
                                     'end_source', x.metadata -> 'end_source', 'plum_book', x.metadata -> 'plum_book')
                                   ORDER BY x.occurred_at, x.id)
                              FROM appt x WHERE x.from_id = p.id)) AS j
    FROM person p
   WHERE p.full_name ~* '^(martin\M.*\mmakary|aaron\M.*\mreitz|(abigail|gail)\M.*\mslater|brooke\M.*\mrollins)$'
), tab AS (
  SELECT t.*, s.n_live_tup, s.n_dead_tup, s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze,
         GREATEST(s.last_vacuum, s.last_autovacuum) AS last_any,
         r.deadline_rule, regexp_match(r.deadline_rule, '^dead_tuples > ([0-9.]+)% of trigger(?:\s*\+\s*floor\s+(.+))?$') AS m,
         COALESCE((SELECT o.option_value::numeric FROM pg_options_to_table(c.reloptions) o WHERE o.option_name = 'autovacuum_vacuum_threshold'),
                  current_setting('autovacuum_vacuum_threshold')::numeric)
         + COALESCE((SELECT o.option_value::numeric FROM pg_options_to_table(c.reloptions) o WHERE o.option_name = 'autovacuum_vacuum_scale_factor'),
                    current_setting('autovacuum_vacuum_scale_factor')::numeric) * GREATEST(c.reltuples, 0)::numeric AS trigger
    FROM (VALUES ('officials', 'officials-vacuum-analyze'), ('entity_connections', 'ec-vacuum-analyze')) AS t(rel, job)
    JOIN pg_class c ON c.oid = ('public.' || t.rel)::regclass
    JOIN pg_stat_user_tables s ON s.relid = c.oid
    LEFT JOIN public.job_registry r ON r.job = t.job
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'switch', (SELECT to_jsonb(p) FROM public.pipeline_state p WHERE p.key = 'plum_book_apply'),
  'state', (SELECT to_jsonb(p) FROM public.pipeline_state p WHERE p.key = 'plum_book_state'),
  'runs', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC), '[]'::jsonb)
             FROM (SELECT d.started_at, d.completed_at, d.status, d.rows_inserted, d.rows_updated, d.rows_failed, d.error_message, d.metadata
                     FROM public.data_sync_log d WHERE d.pipeline = 'plum_book' ORDER BY d.started_at DESC LIMIT 3) r),
  'plum_rows', (SELECT jsonb_build_object(
                  'total', count(*), 'active', count(*) FILTER (WHERE is_active),
                  'with_a_date', count(*) FILTER (WHERE term_start IS NOT NULL OR term_end IS NOT NULL),
                  'neither_date', count(*) FILTER (WHERE term_start IS NULL AND term_end IS NULL),
                  'active_neither_date', count(*) FILTER (WHERE is_active AND term_start IS NULL AND term_end IS NULL),
                  'created_last_day', count(*) FILTER (WHERE created_at > now() - interval '1 day')) FROM plum),
  'inactive_but_current', (SELECT COALESCE(jsonb_object_agg(h.source, jsonb_build_object('rows', h.n, 'nomination_id', h.noms, 'congress_gov', h.members)), '{}'::jsonb)
                             FROM (SELECT source, count(*) AS n, count(nomination_id) AS noms, count(congress_gov) AS members FROM hidden GROUP BY 1) h),
  'inactive_names', (SELECT COALESCE(jsonb_agg(h.source || ' | ' || h.full_name || ' | ' || h.role_title || ' | ' || h.id ORDER BY h.n), '[]'::jsonb)
                       FROM hidden h WHERE h.n <= 40),
  'lists', (SELECT COALESCE(jsonb_object_agg(l.acronym, jsonb_build_object('current', l.n, 'own_row_inactive', l.former)), '{}'::jsonb)
              FROM (SELECT x.acronym, count(*) AS n, count(*) FILTER (WHERE NOT p.is_active) AS former
                      FROM appt x JOIN person p ON p.id = x.from_id
                     WHERE x.current AND x.acronym IN ('EPA', 'DHS', 'NRC') GROUP BY 1) l),
  'active_none_open', (SELECT jsonb_build_object(
                         'n', count(*), 'nomination_id', count(i.nomination_id),
                         'names', COALESCE(jsonb_agg(i.full_name || ' | ' || i.role_title || ' | ' || i.id ORDER BY i.n) FILTER (WHERE i.n <= 40), '[]'::jsonb))
                         FROM idle i),
  'new_name_twice', (SELECT jsonb_build_object(
                       'last_day', count(*), 'by_run', count(*) FILTER (WHERE t.by_run > 1),
                       'names', COALESCE(jsonb_agg(to_jsonb(t) - 'n' ORDER BY t.n) FILTER (WHERE t.n <= 40), '[]'::jsonb))
                       FROM (SELECT w.*, row_number() OVER (ORDER BY w.by_run DESC, w.agency, w.name) AS n FROM twice w) t),
  'six_agencies', (SELECT jsonb_object_agg(v.acronym, jsonb_build_object('total', s.total, 'open', s.open, 'records_beside_confirmations', s.records))
                     FROM (VALUES ('USDA'), ('DOD'), ('OMB'), ('ONCD'), ('CPSC'), ('ATBCB')) AS v(acronym)
                    CROSS JOIN LATERAL (
                      SELECT count(*) FILTER (WHERE x.evidence_source = 'plum_book') AS total,
                             count(*) FILTER (WHERE x.evidence_source = 'plum_book' AND x.open) AS open,
                             count(*) FILTER (WHERE x.evidence_source = 'congress_nominations' AND jsonb_typeof(x.metadata -> 'plum_book') = 'object') AS records
                        FROM appt x WHERE x.acronym = v.acronym) s),
  'lost_confirmations', (SELECT jsonb_build_object(
                           'edge_not_the_pass''s', count(*) FILTER (WHERE l.kind = 'edge_not_the_pass''s'),
                           'row_without_one', count(*) FILTER (WHERE l.kind = 'row_without_one'),
                           'names', COALESCE(jsonb_agg(l.kind || ' | ' || l.full_name || ' | ' || COALESCE(l.holds, 'no appointment') || ' | ' || l.id
                                                       ORDER BY l.kind, l.n) FILTER (WHERE l.n <= 40), '[]'::jsonb))
                           FROM lost_n l),
  'named', (SELECT COALESCE(jsonb_agg(s.j ORDER BY s.full_name, s.id), '[]'::jsonb) FROM shown s WHERE NOT s.rollins),
  'rollins', (SELECT COALESCE(jsonb_agg(s.j ORDER BY s.full_name, s.id), '[]'::jsonb) FROM shown s WHERE s.rollins),
  'tables', (SELECT jsonb_object_agg(t.rel, jsonb_build_object(
                      'live', t.n_live_tup, 'dead', t.n_dead_tup,
                      'last_vacuum', t.last_vacuum, 'last_autovacuum', t.last_autovacuum,
                      'last_analyze', t.last_analyze, 'last_autoanalyze', t.last_autoanalyze,
                      'job', t.job, 'rule', t.deadline_rule, 'autovacuum_trigger', round(t.trigger),
                      'line', round(t.trigger * (t.m)[1]::numeric / 100),
                      'floor_due', t.last_any + ((t.m)[2])::interval,
                      'vacuum_left', (SELECT p.value FROM public.pipeline_state p WHERE p.key = 'vacuum_left:' || t.job),
                      'last_dispatched', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.ticked_at DESC)
                                            FROM (SELECT l.ticked_at, l.decision, l.reason, l.armed_for, l.unit_ms FROM public.dispatch_log l
                                                   WHERE l.job = t.job AND l.decision <> 'skipped' ORDER BY l.ticked_at DESC LIMIT 2) d)))
               FROM tab t)
));
