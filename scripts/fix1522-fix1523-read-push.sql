-- =============================================================================
-- scripts/fix1522-fix1523-read-push.sql — FIX-1522 and FIX-1523 (cc-436 R1):
-- the push of 20261219001000_fix1522_recent_votes_congress_only.sql and
-- 20261219002000_fix1523_sitemap_officials_former_members.sql, and the two
-- stores they feed, read before the push (R1a), after it (R1b) and after the
-- two refreshes (R1c).
-- READ-ONLY. ONE statement, one jsonb_pretty row. No literal instant, so it
-- re-runs as it stands. It reads vote_rolls, never votes.
--
--   node scripts/db-query.mjs --prod --timeout 30s --file <absolute path to this file>
--   node scripts/db-query.mjs --local --file scripts/fix1522-fix1523-read-push.sql
--
-- The keys:
--   fns          the six functions: md5(prosrc), proconfig, ACL —
--                get_institution_recent_votes, refresh_official_content_ids
--                (this push's two) and get_gb_page_live, refresh_gb_page_cache,
--                official_is_content_bearing, get_sitemap_official_ids (pinned
--                by the refresh files, unchanged)
--   head         supabase_migrations.schema_migrations: max(version), count(*)
--   vote_rolls   per chamber: rows; undated (neither voted_at nor vote_date);
--                newest_dated (the roll the new body lists first: the greatest
--                COALESCE(voted_at, vote_date at midnight Eastern), then
--                congress, session, roll_number — the body's own order):
--                roll_call_id and that instant; highest (the greatest congress,
--                session, roll_number): roll_call_id, dated or not;
--                undated_above_newest_dated (undated rolls whose congress,
--                session, roll_number sort above newest_dated's)
--   gb           gb_page_cache: rows; oldest / newest refreshed_at; rows whose
--                payload's recent_votes is a non-empty array, Congress (a
--                legislature_upper / _lower body of a 'country' jurisdiction)
--                and not; entries with no roll_call_id, over every row
--   set          official_content_ids: size; oldest / newest refreshed_at;
--                by "<tier> / active|inactive"; former_bioguide — former,
--                inactive officials with a bioguide (source_ids ?
--                'congress_gov', the rehearsal's key): all, in the set;
--                former_no_bioguide_in_set — former, inactive ids in the set
--                with no bioguide: total, by governing-body type, and the ten
--                commonest role_title
--   owners       rows naming a store (gb_page_cache, official_content_ids) or a
--                refresher (refresh_gb_page_cache, refresh_official_content_ids):
--                cron.job (jobname, command), job_registry (job, by unit_call
--                or note), and routines other than the refreshers and readers
--                themselves (refresh_gb_page_cache, refresh_official_content_ids,
--                get_gb_page, get_sitemap_official_ids): routines_raw matches
--                prosrc whole, routines_code with `--` comments stripped
--   read_at      now()
-- =============================================================================

WITH vr AS MATERIALIZED (
  SELECT v.roll_call_id, v.chamber, v.congress, v.session, v.roll_number,
         COALESCE(v.voted_at, v.vote_date::timestamp AT TIME ZONE 'America/New_York') AS sort_at
    FROM public.vote_rolls v
), newest_dated AS (
  SELECT DISTINCT ON (chamber) chamber, roll_call_id, sort_at, congress, session, roll_number
    FROM vr
   WHERE sort_at IS NOT NULL
   ORDER BY chamber, sort_at DESC, congress DESC, session DESC, roll_number DESC
), highest AS (
  SELECT DISTINCT ON (chamber) chamber, roll_call_id, sort_at IS NOT NULL AS dated
    FROM vr
   ORDER BY chamber, congress DESC, session DESC, roll_number DESC
), by_chamber AS (
  SELECT c.chamber,
         count(*) AS n,
         count(*) FILTER (WHERE c.sort_at IS NULL) AS undated,
         count(*) FILTER (WHERE c.sort_at IS NULL
                            AND (c.congress, c.session, c.roll_number) > (nd.congress, nd.session, nd.roll_number)) AS undated_above
    FROM vr c
    LEFT JOIN newest_dated nd ON nd.chamber = c.chamber
   GROUP BY c.chamber
), gbx AS MATERIALIZED (
  SELECT c.gb_id, c.refreshed_at,
         (gb.type::text IN ('legislature_upper', 'legislature_lower') AND j.type::text = 'country') AS congress,
         CASE WHEN jsonb_typeof(c.payload -> 'recent_votes') = 'array' THEN c.payload -> 'recent_votes' ELSE '[]'::jsonb END AS rv
    FROM public.gb_page_cache c
    LEFT JOIN public.governing_bodies gb ON gb.id = c.gb_id
    LEFT JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
), setx AS MATERIALIZED (
  SELECT s.official_id, s.refreshed_at, o.tier, o.is_active, o.role_title,
         COALESCE(gb.type::text, '(no body)') AS body_type,
         COALESCE(o.source_ids ? 'congress_gov', false) AS bioguide
    FROM public.official_content_ids s
    LEFT JOIN public.officials o ON o.id = s.official_id
    LEFT JOIN public.governing_bodies gb ON gb.id = o.governing_body_id
), names AS (
  SELECT '(gb_page_cache|official_content_ids|refresh_gb_page_cache|refresh_official_content_ids)' AS re
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'fns', (SELECT jsonb_object_agg(p.proname, jsonb_build_object(
                   'md5', md5(p.prosrc), 'proconfig', to_jsonb(p.proconfig), 'acl', p.proacl::text))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('get_institution_recent_votes', 'refresh_official_content_ids', 'get_gb_page_live',
                               'refresh_gb_page_cache', 'official_is_content_bearing', 'get_sitemap_official_ids')),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*))
             FROM supabase_migrations.schema_migrations),
  'vote_rolls', (SELECT jsonb_object_agg(b.chamber, jsonb_build_object(
                          'rows', b.n,
                          'undated', b.undated,
                          'newest_dated', jsonb_build_object('roll_call_id', nd.roll_call_id, 'at', nd.sort_at),
                          'highest', jsonb_build_object('roll_call_id', h.roll_call_id, 'dated', h.dated),
                          'undated_above_newest_dated', b.undated_above) ORDER BY b.chamber)
                   FROM by_chamber b
                   LEFT JOIN newest_dated nd ON nd.chamber = b.chamber
                   LEFT JOIN highest h ON h.chamber = b.chamber),
  'gb', (SELECT jsonb_build_object(
                  'rows', count(*),
                  'oldest_refreshed_at', min(refreshed_at),
                  'newest_refreshed_at', max(refreshed_at),
                  'recent_votes_congress', count(*) FILTER (WHERE jsonb_array_length(rv) > 0 AND congress),
                  'recent_votes_not_congress', count(*) FILTER (WHERE jsonb_array_length(rv) > 0 AND NOT COALESCE(congress, false)),
                  'entries_no_roll_call_id', (SELECT count(*) FROM gbx g CROSS JOIN LATERAL jsonb_array_elements(g.rv) e
                                               WHERE COALESCE(e ->> 'roll_call_id', '') = ''))
           FROM gbx),
  'set', (SELECT jsonb_build_object(
                   'size', (SELECT count(*) FROM setx),
                   'oldest_refreshed_at', (SELECT min(refreshed_at) FROM setx),
                   'newest_refreshed_at', (SELECT max(refreshed_at) FROM setx),
                   'by_tier', (SELECT jsonb_object_agg(k, n ORDER BY k) FROM (
                                 SELECT COALESCE(tier, '(no officials row)') || ' / ' ||
                                          CASE WHEN is_active IS NULL THEN '-' WHEN is_active THEN 'active' ELSE 'inactive' END AS k,
                                        count(*) AS n
                                   FROM setx GROUP BY 1) t),
                   'former_bioguide', jsonb_build_object(
                       'all', (SELECT count(*) FROM public.officials o
                                WHERE o.tier = 'former' AND NOT o.is_active AND o.source_ids ? 'congress_gov'),
                       'in_set', (SELECT count(*) FROM setx WHERE tier = 'former' AND NOT is_active AND bioguide)),
                   'former_no_bioguide_in_set', jsonb_build_object(
                       'total', (SELECT count(*) FROM setx WHERE tier = 'former' AND NOT is_active AND NOT bioguide),
                       'by_body_type', (SELECT jsonb_object_agg(body_type, n ORDER BY body_type) FROM (
                                          SELECT body_type, count(*) AS n FROM setx
                                           WHERE tier = 'former' AND NOT is_active AND NOT bioguide GROUP BY 1) t),
                       'top_role_titles', (SELECT jsonb_agg(jsonb_build_object('role_title', r, 'n', n) ORDER BY n DESC, r) FROM (
                                             SELECT COALESCE(role_title, '(none)') AS r, count(*) AS n FROM setx
                                              WHERE tier = 'former' AND NOT is_active AND NOT bioguide
                                              GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10) t)))),
  'owners', jsonb_build_object(
      'cron_job', (SELECT COALESCE(jsonb_agg(jsonb_build_object('jobname', jobname, 'active', active, 'command', left(command, 300)) ORDER BY jobname), '[]'::jsonb)
                     FROM cron.job, names WHERE command ~ names.re),
      'job_registry', (SELECT COALESCE(jsonb_agg(jsonb_build_object('job', j.job,
                                 'by', CASE WHEN j.unit_call ~ names.re THEN 'unit_call' ELSE 'note' END,
                                 'unit_call', left(j.unit_call, 300)) ORDER BY j.job), '[]'::jsonb)
                         FROM public.job_registry j, names
                        WHERE j.unit_call ~ names.re OR COALESCE(j.note, '') ~ names.re),
      'routines_raw', (SELECT COALESCE(jsonb_agg(p.proname ORDER BY p.proname), '[]'::jsonb)
                         FROM pg_proc p, names
                        WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~ names.re
                          AND p.proname NOT IN ('refresh_gb_page_cache', 'refresh_official_content_ids',
                                                'get_gb_page', 'get_sitemap_official_ids')),
      'routines_code', (SELECT COALESCE(jsonb_agg(p.proname ORDER BY p.proname), '[]'::jsonb)
                          FROM pg_proc p, names
                         WHERE p.pronamespace = 'public'::regnamespace
                           AND regexp_replace(p.prosrc, '--[^\n]*', '', 'g') ~ names.re
                           AND p.proname NOT IN ('refresh_gb_page_cache', 'refresh_official_content_ids',
                                                 'get_gb_page', 'get_sitemap_official_ids')))
)) AS r1;
