-- =============================================================================
-- 20261210002000_fix1488_2_person_search_rows.sql — FIX-1488 (cc-386, pushed cc-391)
-- One search result a person: the search index keeps one row a person under a
-- switch, that row answers to every record's name and carries an "also" list,
-- and the sitemap lists the person's page.
--
-- FILE 2 OF 2. Built and held by cc-386 as supabase/held/fix1488_person_search_rows.sql;
-- cc-391 moved it here (`git mv`) and split its two columns out into file 1,
-- 20261210001000_fix1488_1_person_search_columns.sql, which runs first in its
-- own transaction. Section (2) below now refuses to run until file 1 has, and
-- creates only the index. Every other section is the held file's, byte for
-- byte. Nothing reads the new columns until the readers prompt ships, and
-- nothing changes in the index until the switch row is written at Craig's go:
-- the next daily rebuild (refresh-derived-mvs-daily, unit
-- rebuild_entity_search_index) then writes one row a person.
--
-- DECISIONS (Craig's rulings of 12-08, R1(a) R2 R3(a) R4(a); cc-386 D1–D10):
--   D1 the switch: pipeline_state 'search_index_person_rows'; on is exactly
--      {"enabled": true}; absent or anything else is off. The rebuild reads it
--      once. No migration writes the key. Off, the officials block writes
--      today's rows byte for byte and both new columns are NULL.
--   D2 entity_search_index.alt_names text and also_records text[], nullable,
--      ADD COLUMN IF NOT EXISTS; one gin trigram index on alt_names, partial
--      WHERE alt_names IS NOT NULL.
--   D3 public.person_search_rows(): one row a person, from people,
--      official_person_links and officials. STABLE, search_path pinned,
--      EXECUTE revoked from PUBLIC, anon and authenticated.
--   D4 the order, the names and the header are the page's
--      (apps/civitics/src/lib/person-records.ts: G3 orderRecords, recordName,
--      G8 personHeader / headerRecord).
--   D5 switch on: a linked row of a person person_search_rows() returns leaves
--      the officials statement; the person's one row is written under the
--      page row's id when any of its records passes today's WHERE (a merge
--      shell never does). A row with no link is written as today.
--   D6 the person's row: the page row's name, photo, party, committees,
--      synthetic flag, source, figures and sort keys (R4a); secondary_label,
--      status, chamber, jurisdiction_level and state off the header record
--      (chamber NULL when former); activity_at the page row's when active;
--      also_records and alt_names as person_search_rows() says; search_tsv
--      today's plus alt_names.
--      cc-386 reading: also_records names every record but the HEADER record
--      (D6 said "every other record"). For a person whose header record is
--      the page row — all but 5 on prod (cc-386 read 2) — the two are the same
--      list. For the five (Vance, Rubio, B. Williams, Zeldin, D'Esposito) the
--      label line already names the header record, and the page row's own
--      record (e.g. "Senator") is the one left to name.
--   D7 get_browse_page and get_browse_facets match display_name OR alt_names;
--      get_browse_page's row gains 'also_records' only when it is set, so with
--      the switch off both answer as today, byte for byte. Not behind the
--      switch.
--   D8 get_sitemap_official_ids returns, for each id in official_content_ids,
--      its person's page row's id when the id is a linked row and the id
--      itself otherwise, distinct, ordered, then the limit. Not behind the
--      switch. refresh_official_content_ids and its predicate do not move.
-- Every body below is the clone's pg_get_functiondef text (its md5 equal to
-- prod's, cc-386 read 2, 2026-12-10 03:06Z) plus the hunks named by FIX-1488
-- comments; LANGUAGE, volatility, SECURITY and SET search_path stand as they
-- were, and the grants are restated as they are.
--
-- PINS:
--   rebuild_entity_search_index   7fde9dce2b72ab79e8027f567068a020
--                                 -> 57b6eef51b93ae08f4d5d71e83797d27
--   get_browse_page               f89fd21a3486735eadf54fd788058e5e
--                                 -> 6320e49367ba2974002972a40f5c3eb4
--   get_browse_facets             51e558e167bada044bcf3f6e94557ae1
--                                 -> 1030417516c32da9fd6b603bf670cce9
--   get_sitemap_official_ids      fc12d03ca91f5660c3ec4ea65a5b6107
--                                 -> e82d829396e65e25afc3ed514010cf7e
--   person_search_rows            (new) ff84f2122b4b6d7a6b55b62e61eb0430
-- packages/data/src/__tests__/search-index-person-rows.test.ts pins this file's
-- rebuild body against 20261201001000's as a line multiset. With this file,
-- search-index-former-members.test.ts's live pin (7fde9dce… → 57b6eef5…) and
-- work-mem-allowances.test.ts's carve-out comment name this file (cc-391).
--
-- ROLLBACK, in order:
--   1. the switch off: DELETE FROM public.pipeline_state WHERE key =
--      'search_index_person_rows'; the next rebuild restores every row.
--   2. scripts/fix1488-revert-person-search-rows.sql: the four old bodies
--      behind md5 guards, then DROP FUNCTION public.person_search_rows(). The
--      columns and the index stay (NULL; nothing reads them).
--
-- CLASS: P. One transaction, as `supabase db push` applies a file. No row
-- written, no rebuild. The locks, statement by statement:
--   (1) the guards       read pg_proc only.
--   (2) the column guard reads the catalog only. Then CREATE INDEX IF NOT
--                        EXISTS on a partial predicate no row meets: one scan
--                        of entity_search_index's heap under SHARE, held to the
--                        commit, so its writer (the daily rebuild, about
--                        06:00Z) waits and its readers do not. Taken under
--                        lock_timeout 5s: if a writer holds the table, the file
--                        fails clean with 55P03 and nothing has changed.
--   (3)–(6)              five CREATE OR REPLACE FUNCTION and the grants:
--                        catalog locks on each function only.
--   (7) the read-back    reads the catalog and pipeline_state.
-- The index rides with the bodies on purpose: get_browse_page's new q line is
-- `display_name ILIKE … OR alt_names ILIKE …`, and with the body live and the
-- trigram index absent that OR has no bitmap path. One transaction leaves no
-- such moment.
-- IDEMPOTENT: each guard admits the live body or this file's; person_search_rows
-- absent or this file's; the DDL is IF NOT EXISTS.
-- =============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- (1) the guards — each body is the live one (cc-386 read 1/2) or this file's
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_d text;
  v_bad text[] := '{}';
BEGIN
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'rebuild_entity_search_index' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM '7fde9dce2b72ab79e8027f567068a020' AND v_d IS DISTINCT FROM '57b6eef51b93ae08f4d5d71e83797d27' THEN
    v_bad := v_bad || format('rebuild_entity_search_index md5 %s is not 7fde9dce2b72ab79e8027f567068a020 or 57b6eef51b93ae08f4d5d71e83797d27', COALESCE(v_d, '(no function)'));
  END IF;
  RAISE NOTICE '[fix1488] guard: rebuild_entity_search_index %', COALESCE(v_d, '(no function)');
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'get_browse_page' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM 'f89fd21a3486735eadf54fd788058e5e' AND v_d IS DISTINCT FROM '6320e49367ba2974002972a40f5c3eb4' THEN
    v_bad := v_bad || format('get_browse_page md5 %s is not f89fd21a3486735eadf54fd788058e5e or 6320e49367ba2974002972a40f5c3eb4', COALESCE(v_d, '(no function)'));
  END IF;
  RAISE NOTICE '[fix1488] guard: get_browse_page %', COALESCE(v_d, '(no function)');
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'get_browse_facets' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM '51e558e167bada044bcf3f6e94557ae1' AND v_d IS DISTINCT FROM '1030417516c32da9fd6b603bf670cce9' THEN
    v_bad := v_bad || format('get_browse_facets md5 %s is not 51e558e167bada044bcf3f6e94557ae1 or 1030417516c32da9fd6b603bf670cce9', COALESCE(v_d, '(no function)'));
  END IF;
  RAISE NOTICE '[fix1488] guard: get_browse_facets %', COALESCE(v_d, '(no function)');
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'get_sitemap_official_ids' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM 'fc12d03ca91f5660c3ec4ea65a5b6107' AND v_d IS DISTINCT FROM 'e82d829396e65e25afc3ed514010cf7e' THEN
    v_bad := v_bad || format('get_sitemap_official_ids md5 %s is not fc12d03ca91f5660c3ec4ea65a5b6107 or e82d829396e65e25afc3ed514010cf7e', COALESCE(v_d, '(no function)'));
  END IF;
  RAISE NOTICE '[fix1488] guard: get_sitemap_official_ids %', COALESCE(v_d, '(no function)');
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'person_search_rows' AND pronamespace = 'public'::regnamespace;
  IF v_d IS NOT NULL AND v_d IS DISTINCT FROM 'ff84f2122b4b6d7a6b55b62e61eb0430' THEN
    v_bad := v_bad || format('person_search_rows md5 %s is not absent or ff84f2122b4b6d7a6b55b62e61eb0430', COALESCE(v_d, '(no function)'));
  END IF;
  RAISE NOTICE '[fix1488] guard: person_search_rows %', COALESCE(v_d, '(no function)');
  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION '[fix1488] a body moved; rebuild this file on the live body: %', array_to_string(v_bad, '; ');
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (2) D2 — the two columns are file 1's; one index
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'entity_search_index'
     AND ((column_name = 'alt_names' AND data_type = 'text')
       OR (column_name = 'also_records' AND data_type = 'ARRAY' AND udt_name = '_text'));
  IF v_n <> 2 THEN
    RAISE EXCEPTION '[fix1488] file 1 first: entity_search_index has % of alt_names text / also_records text[] (20261210001000_fix1488_1_person_search_columns.sql adds them)', v_n;
  END IF;
END $$;

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS entity_search_index_alt_names_trgm
  ON public.entity_search_index USING gin (alt_names gin_trgm_ops)
  WHERE alt_names IS NOT NULL;

RESET lock_timeout;

-- ═══════════════════════════════════════════════════════════════════════════
-- (3) D3 — person_search_rows()
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.person_search_rows()
 RETURNS TABLE(person_id uuid, page_official_id uuid, header_official_id uuid, record_ids uuid[], former boolean, status text, secondary_label text, also_records text[], alt_names text, qualifies boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  -- FIX-1488 (cc-386) — one row a person, for the search index's one result a
  -- person. The SQL mirror of apps/civitics/src/lib/person-records.ts:
  --   G3 orderRecords  offices held now (is_active, tier not 'candidate'),
  --                    newest term_start first; then offices that ended,
  --                    newest term_start first; then candidacies (tier
  --                    'candidate'), newest metadata->>'cycle' first; a
  --                    missing value last; ties by id. "newest" compares the
  --                    cycle as text in "C" order, as the page's string sort.
  --   recordName       role_title, and ', ' || cycle on a candidacy with one;
  --                    an empty role_title reads 'Official', as personFromRow.
  --   G8 personHeader  the header record is G3's first; former = no record is
  --                    held now and the page row is inactive.
  --   G1 personFromRow a person whose page row is not among its own links has
  --                    no row here.
  -- Columns:
  --   record_ids       every linked row, page row included, in G3's order
  --   secondary_label  the header record's role, 'Former ' in front when former
  --   also_records     every record but the header record, by recordName, in
  --                    G3's order (shells included: the page lists them); NULL
  --                    when there is none
  --   alt_names        the other records' distinct full_names that differ from
  --                    the page row's (case and outer spaces ignored), in G3's
  --                    order, joined by ' · '; NULL when there is none
  --   qualifies        a record passes the officials block's WHERE (active or a
  --                    bioguide, never a merge shell)
  -- packages/data/src/__tests__/search-index-person-rows.test.ts plants
  -- person-records.test.ts's G3 and G8 cases and reads this function.
  WITH rec AS (
    SELECT l.person_id AS pid,
           p.primary_official_id AS page_id,
           o.id AS official_id,
           o.full_name,
           o.is_active,
           COALESCE(NULLIF(o.role_title, ''), 'Official') AS role_title,
           CASE WHEN o.tier = 'candidate' THEN 2 WHEN o.is_active IS TRUE THEN 0 ELSE 1 END AS g3_status,
           NULLIF(o.metadata->>'cycle', '') AS cycle,
           (o.is_active OR o.source_ids ? 'congress_gov')
             AND NOT (o.source_ids ?| ARRAY[
               'merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']) AS passes,
           row_number() OVER (PARTITION BY l.person_id ORDER BY
             CASE WHEN o.tier = 'candidate' THEN 2 WHEN o.is_active IS TRUE THEN 0 ELSE 1 END,
             CASE WHEN o.tier = 'candidate' THEN NULLIF(o.metadata->>'cycle', '') END COLLATE "C" DESC NULLS LAST,
             CASE WHEN o.tier <> 'candidate' THEN o.term_start END DESC NULLS LAST,
             o.id) AS g3
      FROM public.official_person_links l
      JOIN public.people p    ON p.id = l.person_id
      JOIN public.officials o ON o.id = l.official_id
  ),
  named AS (
    SELECT r.*,
           CASE WHEN r.g3_status = 2 AND r.cycle IS NOT NULL
                THEN r.role_title || ', ' || r.cycle ELSE r.role_title END AS rec_name
      FROM rec r
  ),
  person AS (
    SELECT n.pid,
           n.page_id,
           (array_agg(n.official_id ORDER BY n.g3))[1] AS header_id,
           array_agg(n.official_id ORDER BY n.g3) AS ids,
           NOT bool_or(n.g3_status = 0)
             AND bool_or(n.official_id = n.page_id AND n.is_active IS FALSE) AS is_former,
           (array_agg(n.role_title ORDER BY n.g3))[1] AS header_role,
           array_agg(n.rec_name ORDER BY n.g3) FILTER (WHERE n.g3 > 1) AS also,
           bool_or(n.passes) AS ok
      FROM named n
     GROUP BY n.pid, n.page_id
    HAVING bool_or(n.official_id = n.page_id)
  ),
  alt AS (
    SELECT a.pid, string_agg(a.name, ' · ' ORDER BY a.g3) AS names
      FROM (
        SELECT DISTINCT ON (n.pid, lower(btrim(n.full_name)))
               n.pid, btrim(n.full_name) AS name, n.g3
          FROM named n
          JOIN public.officials po ON po.id = n.page_id
         WHERE n.official_id <> n.page_id
           AND btrim(n.full_name) <> ''
           AND lower(btrim(n.full_name)) <> lower(btrim(po.full_name))
         ORDER BY n.pid, lower(btrim(n.full_name)), n.g3
      ) a
     GROUP BY a.pid
  )
  SELECT p.pid, p.page_id, p.header_id, p.ids, p.is_former,
         CASE WHEN p.is_former THEN 'former' ELSE 'active' END,
         CASE WHEN p.is_former THEN 'Former ' || p.header_role ELSE p.header_role END,
         p.also,
         a.names,
         p.ok
    FROM person p
    LEFT JOIN alt a ON a.pid = p.pid
   ORDER BY p.pid;
$function$;

REVOKE ALL ON FUNCTION public.person_search_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_search_rows() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (4) rebuild_entity_search_index — pg_get_functiondef + D1, D5, D6 in the officials block
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_count integer;
  -- FIX-985(b). The spend-precedence vocabulary, declared ONCE so the
  -- predicate below and the domain assertion cannot drift apart. Was
  -- ('corporation','organization') at both sites; 'organization' has never
  -- been in the financial_entities.entity_type CHECK domain, so every
  -- non-corporation spender fell through to total_donated_cents and
  -- rendered amount_cents = 0. Prod 2026-09-02: 35 'other' + 2 'nonprofit'
  -- entities, 1,317,782,700 cents ($13,177,827.00) of contract+grant, all
  -- showing $0.
  c_spend_types text[] := ARRAY['corporation', 'other', 'nonprofit'];
  v_domain text[];
  v_lit    text;
  -- FIX-687's canonical 16. uuid v4 keys distribute evenly across them.
  c_bounds uuid[] := ARRAY[
    '00000000-0000-0000-0000-000000000000',
    '10000000-0000-0000-0000-000000000000',
    '20000000-0000-0000-0000-000000000000',
    '30000000-0000-0000-0000-000000000000',
    '40000000-0000-0000-0000-000000000000',
    '50000000-0000-0000-0000-000000000000',
    '60000000-0000-0000-0000-000000000000',
    '70000000-0000-0000-0000-000000000000',
    '80000000-0000-0000-0000-000000000000',
    '90000000-0000-0000-0000-000000000000',
    'a0000000-0000-0000-0000-000000000000',
    'b0000000-0000-0000-0000-000000000000',
    'c0000000-0000-0000-0000-000000000000',
    'd0000000-0000-0000-0000-000000000000',
    'e0000000-0000-0000-0000-000000000000',
    'f0000000-0000-0000-0000-000000000000'
  ]::uuid[];
  i    int;
  v_lo uuid;
  v_hi uuid;
  -- FIX-1132 — where _conn came from this run, and why (cc-188).
  v_currency    jsonb;
  v_conn_source text;
  v_conn_t0     timestamptz;
  v_conn_secs   numeric;
  -- FIX-1488 (cc-386) — one search result a person, read once below.
  v_person_rows boolean;
BEGIN
  -- FIX-985(b) guard: every literal in c_spend_types must be a real member of
  -- the financial_entities.entity_type CHECK domain. The next vocabulary
  -- drift fails loudly here instead of silently zeroing an amount column.
  SELECT array_agg(m[1]) INTO v_domain
  FROM pg_constraint con
  CROSS JOIN LATERAL regexp_matches(
         pg_get_constraintdef(con.oid), '''([a-z0-9_]+)''::text', 'g') AS m
  WHERE con.conrelid = 'public.financial_entities'::regclass
    AND con.contype  = 'c'
    AND con.conname  = 'financial_entities_entity_type_check';

  IF v_domain IS NULL THEN
    -- Constraint renamed or dropped: cannot assert. Say so, do not block the
    -- nightly rebuild on a missing guard.
    RAISE WARNING 'FIX-985: financial_entities_entity_type_check not readable - '
                  'entity_type vocabulary left unasserted.';
  ELSE
    FOREACH v_lit IN ARRAY c_spend_types LOOP
      IF NOT (v_lit = ANY (v_domain)) THEN
        RAISE EXCEPTION
          'FIX-985: entity_type ''%'' in the search-index spend vocabulary is not in '
          'the financial_entities.entity_type CHECK domain (%). Fix the vocabulary '
          'or the constraint before rebuilding the search index.',
          v_lit, array_to_string(v_domain, ', ');
      END IF;
    END LOOP;
  END IF;

  -- Per-statement memory for the GIN builds on the INSERTs below. The _conn
  -- stage no longer runs under this: entity_search_conn_window() carries its own
  -- 64MB proconfig, which is what actually bounds the aggregate (FIX-1123).
  SET LOCAL work_mem = '64MB';
  SET LOCAL max_parallel_workers_per_gather = 0;

  -- ── Shared derivations (built once) ──
  --
  -- FIX-1123 — sixteen bounded windows instead of one whole-table
  -- HashAggregate over a UNION ALL of both id columns. Each window is its own
  -- statement, so the memory ceiling is per-window and a future cardinality
  -- spills one window's worth rather than the box. entity_connections is
  -- 10,503,011 rows / 7,473 MB on prod as of 2026-08-31 — the ~2.4M in FIX-748's
  -- header was true when it shipped 2026-07-06 and has been 4.4x wrong since.
  CREATE TEMP TABLE _conn (entity_id uuid, c int) ON COMMIT DROP;
  -- FIX-1132 (cc-188) — read the stats table when it is provably current.
  -- entity_connection_stats_mv.connection_count is the same count over the
  -- same UNION ALL of both id columns in the same 16 windows, so when
  -- entity_connections has not changed since the stats arm last banked, the
  -- table IS _conn (367,713 / 367,713 equal on prod, 2026-10-03 and -04).
  -- ec_stats_table_currency() is that test: the arm's stored fingerprint equals
  -- a live probe, no stats pass is mid-flight, and the table is non-empty. It
  -- costs one fingerprint probe (prod p50 6.5 s) against the windows' 4.67M
  -- buffers on the clone. Anything else — EC written since, a pass in flight, a
  -- disabled or failed probe — takes today's 16 windows, unchanged. A stale
  -- table is never read.
  v_conn_t0  := clock_timestamp();
  v_currency := public.ec_stats_table_currency();
  IF COALESCE((v_currency->>'current')::boolean, false) THEN
    v_conn_source := 'stats_table';
    INSERT INTO _conn (entity_id, c)
    SELECT s.entity_id, s.connection_count::int
      FROM public.entity_connection_stats_mv s;
  ELSE
    v_conn_source := 'windows';
    FOR i IN 1 .. 16 LOOP
      v_lo := c_bounds[i];
      v_hi := CASE WHEN i < 16 THEN c_bounds[i + 1] ELSE NULL END;
      INSERT INTO _conn (entity_id, c)
      SELECT w.entity_id, w.c
        FROM public.entity_search_conn_window(v_lo, v_hi) w;
    END LOOP;
  END IF;
  v_conn_secs := EXTRACT(epoch FROM (clock_timestamp() - v_conn_t0));
  CREATE UNIQUE INDEX ON _conn (entity_id);
  -- The old build was a CTAS, which leaves no statistics behind either; the
  -- INSERT path is the same. ANALYZE so the eight INSERTs below join against a
  -- real row count rather than a default guess.
  ANALYZE _conn;

  CREATE TEMP TABLE _off_committees ON COMMIT DROP AS
    SELECT official_id, array_agg(DISTINCT committee_id) AS committee_ids
    FROM public.official_committee_memberships
    WHERE ended_at IS NULL
    GROUP BY official_id;
  CREATE UNIQUE INDEX ON _off_committees (official_id);

  -- one primary industry slug per financial entity (FIX-918: the ranked pick,
  -- from its one home)
  CREATE TEMP TABLE _fe_industry ON COMMIT DROP AS
    SELECT pit.entity_id, pit.tag
    FROM public.primary_industry_tag(NULL) pit;
  CREATE UNIQUE INDEX ON _fe_industry (entity_id);

  TRUNCATE public.entity_search_index;

  -- ── official ──────────────────────────────────────────────────────────────
  -- FIX-1488 (cc-386) — one result a person, behind a switch. On is exactly
  -- pipeline_state 'search_index_person_rows' = {"enabled": true}; absent or
  -- anything else is off, and off this block writes today's rows, byte for
  -- byte, with alt_names and also_records NULL (_person_rec stays empty). On:
  -- every row linked to a person that person_search_rows() returns leaves the
  -- statement below, and the person's one row is written after it under the
  -- page row's id when any of its records passes this WHERE. A row with no
  -- link is written as today.
  v_person_rows := COALESCE((SELECT ps.value = '{"enabled": true}'::jsonb
                               FROM public.pipeline_state ps
                              WHERE ps.key = 'search_index_person_rows'), false);
  CREATE TEMP TABLE _person_rec (official_id uuid PRIMARY KEY) ON COMMIT DROP;
  IF v_person_rows THEN
    CREATE TEMP TABLE _person ON COMMIT DROP AS
      SELECT * FROM public.person_search_rows();
    INSERT INTO _person_rec (official_id)
      SELECT unnest(ps.record_ids) FROM _person ps;
    ANALYZE _person_rec;
  END IF;

  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, photo_url, search_tsv, is_synthetic,
    jurisdiction_level, state, party, chamber, status, committee_ids,
    amount_cents, amount_label, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'official', o.id, o.full_name,
    CASE WHEN o.is_active THEN o.role_title ELSE 'Former ' || o.role_title END,
    o.photo_url,
    to_tsvector('english', coalesce(o.full_name,'') || ' ' || coalesce(o.role_title,'')),
    coalesce(o.is_synthetic, false),
    CASE lower(coalesce(j.type::text, oj.type::text))
      WHEN 'country' THEN 'federal'
      WHEN 'state'   THEN 'state'
      WHEN 'county'  THEN 'local' WHEN 'city' THEN 'local'
      WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
      ELSE NULL
    END,
    o.metadata->>'state',
    o.party::text,
    CASE WHEN NOT o.is_active THEN NULL
         WHEN o.role_title = 'Senator' THEN 'senate'
         WHEN o.role_title ILIKE 'Representative%' THEN 'house' ELSE NULL END,
    CASE WHEN o.is_active THEN 'active' ELSE 'former' END,
    oc.committee_ids,
    -- FIX-942: the authoritative per-official donation total is
    -- official_donor_totals.total_cents, NOT officials.total_received_cents.
    -- Both sum the same quantity (FR rows, to_type='official',
    -- relationship_type='donation'), but the column lost its writer when the
    -- nightly moved to the FIX-836 bulk regime and has been frozen since.
    -- Prod 2026-09-05: 4,131 officials disagreed, $2,745,805,506 of |gap|.
    -- Missing rollup row = 0, which is what an official with no donations has.
    COALESCE(odt.total_cents, 0),
    CASE WHEN odt.total_cents IS NOT NULL THEN 'received' ELSE NULL END,
    coalesce(cn.c, 0),
    CASE WHEN o.is_active THEN o.updated_at ELSE NULL END,
    CASE WHEN o.source_ids ? 'congress_gov' OR o.source_ids ? 'bioguide_id' THEN 'congress.gov'
         WHEN o.source_ids ? 'openstates' THEN 'openstates' ELSE NULL END,
    now()
  FROM public.officials o
  LEFT JOIN public.governing_bodies gb ON gb.id = o.governing_body_id
  LEFT JOIN public.jurisdictions j     ON j.id = gb.jurisdiction_id
  LEFT JOIN public.jurisdictions oj    ON oj.id = o.jurisdiction_id
  LEFT JOIN _conn cn                    ON cn.entity_id = o.id
  LEFT JOIN _off_committees oc          ON oc.official_id = o.id
  LEFT JOIN public.official_donor_totals odt ON odt.official_id = o.id
  -- FIX-1478 - a former member of Congress (an inactive row that carries a
  -- bioguide) stays in search as status 'former', labelled 'Former <role>',
  -- with no chamber, so the chamber facet counts only the sitting bodies,
  -- and no activity_at: updated_at is when a pipeline last wrote the row, and
  -- the landing's RECENTLY ACTIVE strip would list a flipped former member.
  WHERE (o.is_active OR o.source_ids ? 'congress_gov')
    -- FIX-1488: a person's records leave here when the switch is on.
    AND NOT EXISTS (SELECT 1 FROM _person_rec pr WHERE pr.official_id = o.id)
    -- FIX-939 - merge stubs never surface. A FIX-933 merge neutralises a
    -- same-person duplicate: the money moves to the elected survivor and the
    -- candidate row keeps its retired FEC id purely as provenance. What is
    -- left is a $0 official that duplicates a real person, and all 86 of them
    -- on prod (2026-09-05) were being offered by search, typeahead and the
    -- browse facets as people you could look up. All three read this table, so
    -- this predicate is what covers them; the TS mirror for the readers that
    -- hit `officials` directly is isMergeStubSourceIds() in @civitics/db.
    --
    -- PRESENCE of any marker key, not equality with a particular id:
    --   merged_fec_candidate_id   legacy scalar (86 prod rows today)
    --   merged_fec_candidate_ids  the FIX-956 array writers now emit
    --   merged_into               the survivor pointer, written by a later
    --                             data pass - accepted here already so
    --                             nothing changes when it lands.
    AND NOT (o.source_ids ?| ARRAY[
      'merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']);

  -- FIX-1488 (cc-386) — the person's one row (D6). The page row's own name,
  -- photo, party, committees, synthetic flag, source and figures (R4a: no
  -- sum across records); the label, status, chamber, level and state read
  -- off the header record (G8, the page's T8), chamber NULL when former;
  -- activity_at the page row's only when active; the tsvector also carries
  -- the other records' names.
  IF v_person_rows THEN
    INSERT INTO public.entity_search_index (
      kind, entity_id, display_name, secondary_label, photo_url, search_tsv, is_synthetic,
      jurisdiction_level, state, party, chamber, status, committee_ids,
      amount_cents, amount_label, connection_count, activity_at, primary_source, refreshed_at,
      alt_names, also_records)
    SELECT
      'official', o.id, o.full_name,
      ps.secondary_label,
      o.photo_url,
      to_tsvector('english', coalesce(o.full_name,'') || ' ' || coalesce(o.role_title,'')
                             || ' ' || coalesce(ps.alt_names,'')),
      coalesce(o.is_synthetic, false),
      CASE lower(coalesce(j.type::text, oj.type::text))
        WHEN 'country' THEN 'federal'
        WHEN 'state'   THEN 'state'
        WHEN 'county'  THEN 'local' WHEN 'city' THEN 'local'
        WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
        ELSE NULL
      END,
      h.metadata->>'state',
      o.party::text,
      CASE WHEN ps.former THEN NULL
           WHEN NOT h.is_active THEN NULL
           WHEN h.role_title = 'Senator' THEN 'senate'
           WHEN h.role_title ILIKE 'Representative%' THEN 'house' ELSE NULL END,
      ps.status,
      oc.committee_ids,
      COALESCE(odt.total_cents, 0),
      CASE WHEN odt.total_cents IS NOT NULL THEN 'received' ELSE NULL END,
      coalesce(cn.c, 0),
      CASE WHEN ps.status = 'active' THEN o.updated_at ELSE NULL END,
      CASE WHEN o.source_ids ? 'congress_gov' OR o.source_ids ? 'bioguide_id' THEN 'congress.gov'
           WHEN o.source_ids ? 'openstates' THEN 'openstates' ELSE NULL END,
      now(),
      ps.alt_names,
      ps.also_records
    FROM _person ps
    JOIN public.officials o              ON o.id = ps.page_official_id
    JOIN public.officials h              ON h.id = ps.header_official_id
    LEFT JOIN public.governing_bodies gb ON gb.id = h.governing_body_id
    LEFT JOIN public.jurisdictions j     ON j.id = gb.jurisdiction_id
    LEFT JOIN public.jurisdictions oj    ON oj.id = h.jurisdiction_id
    LEFT JOIN _conn cn                   ON cn.entity_id = o.id
    LEFT JOIN _off_committees oc         ON oc.official_id = o.id
    LEFT JOIN public.official_donor_totals odt ON odt.official_id = o.id
    WHERE ps.qualifies;
  END IF;

  -- ── proposal (non-initiative) ───────────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    status, proposal_type, amount_cents, amount_label, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'proposal', p.id, p.title, p.type::text,
    to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.type::text,'')),
    coalesce(p.is_synthetic, false),
    p.status::text, p.type::text,
    NULL, NULL, coalesce(cn.c, 0),
    p.introduced_at::timestamptz,
    CASE WHEN p.type::text = 'regulation' THEN 'regulations.gov' ELSE 'congress.gov' END,
    now()
  FROM public.proposals p
  LEFT JOIN _conn cn ON cn.entity_id = p.id
  WHERE p.type <> 'initiative';

  -- ── initiative ──────────────────────────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    status, initiative_stage, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'initiative', p.id, p.title, id2.stage::text,
    to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(id2.stage::text,'')),
    coalesce(p.is_synthetic, false),
    p.status::text, id2.stage::text,
    coalesce(cn.c, 0), p.created_at, 'civitics', now()
  FROM public.proposals p
  LEFT JOIN public.initiative_details id2 ON id2.proposal_id = p.id
  LEFT JOIN _conn cn ON cn.entity_id = p.id
  WHERE p.type = 'initiative';

  -- ── agency ──────────────────────────────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    agency_type, status, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'agency', a.id, a.name, a.acronym,
    to_tsvector('english', coalesce(a.name,'') || ' ' || coalesce(a.acronym,'')),
    coalesce(a.is_synthetic, false),
    a.agency_type, 'active', coalesce(cn.c, 0), a.updated_at, NULL, now()
  FROM public.agencies a
  LEFT JOIN _conn cn ON cn.entity_id = a.id
  WHERE a.is_active;

  -- ── financial (non-individual) — FIX-667 amount precedence ──────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    financial_type, industry, amount_cents, amount_label, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'financial', f.id, f.display_name, f.entity_type,
    to_tsvector('english', coalesce(f.display_name,'') || ' ' || coalesce(f.entity_type,'')),
    coalesce(f.is_synthetic, false),
    f.entity_type, fi.tag,
    amt.amount_cents, amt.amount_label,
    coalesce(cn.c, 0),
    f.created_at,   -- FIX-699: updated_at is stale (lost trigger) — created_at is the defensible column
    CASE WHEN amt.amount_label IN ('contract','grant') THEN 'usaspending' ELSE 'fec' END,
    now()
  FROM public.financial_entities f
  LEFT JOIN _conn cn ON cn.entity_id = f.id
  LEFT JOIN _fe_industry fi ON fi.entity_id = f.id
  CROSS JOIN LATERAL (
    SELECT
      CASE WHEN ie > 0 THEN ie
           WHEN spend > 0 AND f.entity_type = ANY (c_spend_types) THEN spend
           ELSE don END AS amount_cents,
      CASE WHEN ie > 0 THEN 'independent_expenditure'
           WHEN spend > 0 AND f.entity_type = ANY (c_spend_types)
             THEN CASE WHEN contract_c >= grant_c THEN 'contract' ELSE 'grant' END
           ELSE 'donation' END AS amount_label
    FROM (SELECT
            coalesce(f.total_ie_support_cents,0) + coalesce(f.total_ie_oppose_cents,0) AS ie,
            coalesce(f.total_contract_cents,0)   + coalesce(f.total_grant_cents,0)     AS spend,
            coalesce(f.total_contract_cents,0)   AS contract_c,
            coalesce(f.total_grant_cents,0)      AS grant_c,
            coalesce(f.total_donated_cents,0)    AS don) v
  ) amt
  WHERE f.entity_type <> 'individual';

  -- ── jurisdiction ────────────────────────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    jurisdiction_level, status, connection_count, activity_at, primary_source, refreshed_at)
  SELECT
    'jurisdiction', jr.id, jr.name, jr.type::text,
    to_tsvector('english', coalesce(jr.name,'') || ' ' || coalesce(jr.short_name,'')),
    coalesce(jr.is_synthetic, false),
    CASE lower(jr.type::text)
      WHEN 'country' THEN 'federal' WHEN 'state' THEN 'state'
      WHEN 'county' THEN 'local' WHEN 'city' THEN 'local'
      WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
      ELSE NULL END,
    'active', coalesce(cn.c, 0), jr.updated_at, 'census', now()
  FROM public.jurisdictions jr
  LEFT JOIN _conn cn ON cn.entity_id = jr.id
  WHERE jr.is_active;

  -- ── institution (governing bodies) ──────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    jurisdiction_level, institution_type, status, connection_count, activity_at, refreshed_at)
  SELECT
    'institution', g.id, g.name, g.type::text,
    to_tsvector('english', coalesce(g.name,'') || ' ' || coalesce(g.short_name,'')),
    coalesce(g.is_synthetic, false),
    CASE lower(gj.type::text)
      WHEN 'country' THEN 'federal' WHEN 'state' THEN 'state'
      WHEN 'county' THEN 'local' WHEN 'city' THEN 'local'
      WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
      ELSE NULL END,
    g.type::text, 'active', coalesce(cn.c, 0), g.updated_at, now()
  FROM public.governing_bodies g
  LEFT JOIN public.jurisdictions gj ON gj.id = g.jurisdiction_id
  LEFT JOIN _conn cn ON cn.entity_id = g.id
  WHERE g.is_active;

  -- ── meeting ──────────────────────────────────────────────────────────────────
  INSERT INTO public.entity_search_index (
    kind, entity_id, display_name, secondary_label, search_tsv, is_synthetic,
    status, connection_count, activity_at, refreshed_at)
  SELECT
    'meeting', m.id, m.title, m.meeting_type,
    to_tsvector('english', coalesce(m.title,'') || ' ' || coalesce(m.meeting_type,'')),
    false,  -- meetings have no is_synthetic column
    m.status, coalesce(cn.c, 0), m.scheduled_at, now()
  FROM public.meetings m
  LEFT JOIN _conn cn ON cn.entity_id = m.id
  WHERE m.title IS NOT NULL;

  -- ── facet rollup ──
  PERFORM public.rebuild_browse_facet_counts();

  SELECT count(*) INTO v_count FROM public.entity_search_index;

  -- FIX-1269 (cc-188) — one row that says when this table was last built, so a
  -- reader that wants its freshness reads a key instead of sorting 367,713
  -- rows for one refreshed_at (the */30 status snapshot did, 15,285 blocks read
  -- per call). now() is the same value every row above was stamped with, so
  -- this equals max(entity_search_index.refreshed_at) by construction.
  -- conn_source / conn_reason are FIX-1132's receipt: which path built _conn.
  INSERT INTO public.pipeline_state (key, value)
  VALUES ('entity_search_index', jsonb_build_object(
            'refreshed_at', now(),
            'rows',         v_count,
            'conn_source',  v_conn_source,
            'conn_reason',  v_currency->>'reason',
            'conn_seconds', round(v_conn_secs, 1),
            'stats_fp',     v_currency->>'live_fp'))
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value, updated_at = now();

  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.rebuild_entity_search_index() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_entity_search_index() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (5) D7 — get_browse_page and get_browse_facets also match alt_names
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.get_browse_page(p_kind text, p_facets jsonb DEFAULT '{}'::jsonb, p_q text DEFAULT NULL::text, p_sort text DEFAULT 'connections_desc'::text, p_cursor_value text DEFAULT NULL::text, p_cursor_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_order      text;
  v_sortval    text;   -- expression producing the row's _sort_value (text)
  v_keyset     text := 'true';
  v_sql        text;
  v_rows       jsonb;
  v_has_more   boolean;
  v_fetch      int := p_limit + 1;
BEGIN
  IF p_sort NOT IN ('name_asc','name_desc','connections_desc','amount_desc','recent') THEN
    p_sort := 'connections_desc';
  END IF;

  -- Per-sort ORDER BY, _sort_value expression, and keyset predicate.
  IF p_sort = 'name_asc' THEN
    v_order := 'e.display_name ASC, e.entity_id ASC';
    v_sortval := 'e.display_name';
    IF p_cursor_id IS NOT NULL THEN
      v_keyset := '(e.display_name, e.entity_id) > ($1, $2)';
    END IF;
  ELSIF p_sort = 'name_desc' THEN
    v_order := 'e.display_name DESC, e.entity_id ASC';
    v_sortval := 'e.display_name';
    IF p_cursor_id IS NOT NULL THEN
      v_keyset := '(e.display_name < $1 OR (e.display_name = $1 AND e.entity_id > $2))';
    END IF;
  ELSIF p_sort = 'connections_desc' THEN
    v_order := 'e.connection_count DESC, e.entity_id ASC';
    v_sortval := 'e.connection_count::text';
    IF p_cursor_id IS NOT NULL THEN
      v_keyset := '(e.connection_count < $1::bigint OR (e.connection_count = $1::bigint AND e.entity_id > $2))';
    END IF;
  ELSIF p_sort = 'amount_desc' THEN
    v_order := 'e.amount_cents DESC NULLS LAST, e.entity_id ASC';
    v_sortval := 'e.amount_cents::text';
    IF p_cursor_id IS NOT NULL THEN
      IF p_cursor_value IS NULL THEN   -- paging within the NULL tail
        v_keyset := '(e.amount_cents IS NULL AND e.entity_id > $2)';
      ELSE
        v_keyset := '(e.amount_cents < $1::bigint OR e.amount_cents IS NULL OR (e.amount_cents = $1::bigint AND e.entity_id > $2))';
      END IF;
    END IF;
  ELSE  -- recent
    v_order := 'e.activity_at DESC NULLS LAST, e.entity_id ASC';
    v_sortval := 'e.activity_at::text';
    IF p_cursor_id IS NOT NULL THEN
      IF p_cursor_value IS NULL THEN
        v_keyset := '(e.activity_at IS NULL AND e.entity_id > $2)';
      ELSE
        v_keyset := '(e.activity_at < $1::timestamptz OR e.activity_at IS NULL OR (e.activity_at = $1::timestamptz AND e.entity_id > $2))';
      END IF;
    END IF;
  END IF;

  v_sql := format($f$
    WITH page AS (
      SELECT e.*, %s AS _sv
      FROM public.entity_search_index e
      WHERE ($3 IS NULL OR e.kind = $3)
        AND (%s)
        AND ($4->'jurisdiction_level' IS NULL OR e.jurisdiction_level = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'jurisdiction_level'))))
        AND ($4->'state'              IS NULL OR e.state              = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'state'))))
        AND ($4->'party'              IS NULL OR e.party              = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'party'))))
        AND ($4->'chamber'            IS NULL OR e.chamber            = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'chamber'))))
        AND ($4->'status'             IS NULL OR e.status             = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'status'))))
        AND ($4->'proposal_type'      IS NULL OR e.proposal_type      = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'proposal_type'))))
        AND ($4->'agency_type'        IS NULL OR e.agency_type        = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'agency_type'))))
        AND ($4->'financial_type'     IS NULL OR e.financial_type     = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'financial_type'))))
        AND ($4->'industry'           IS NULL OR e.industry           = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'industry'))))
        AND ($4->'initiative_stage'   IS NULL OR e.initiative_stage   = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'initiative_stage'))))
        AND ($4->'institution_type'   IS NULL OR e.institution_type   = ANY(ARRAY(SELECT jsonb_array_elements_text($4->'institution_type'))))
        AND ($5 IS NULL OR $5 = '' OR e.display_name ILIKE '%%' || $5 || '%%'
             OR e.alt_names ILIKE '%%' || $5 || '%%')  -- FIX-1488: a person's other records' names
      ORDER BY %s
      LIMIT $6
    )
    SELECT jsonb_build_object(
      'kind', p.kind, 'entity_id', p.entity_id, 'display_name', p.display_name,
      'secondary_label', p.secondary_label, 'photo_url', p.photo_url,
      'is_synthetic', p.is_synthetic, 'amount_cents', p.amount_cents,
      'amount_label', p.amount_label, 'connection_count', p.connection_count,
      'activity_at', p.activity_at, 'primary_source', p.primary_source,
      'facets', jsonb_strip_nulls(jsonb_build_object(
        'jurisdiction_level', p.jurisdiction_level, 'state', p.state, 'party', p.party,
        'chamber', p.chamber, 'status', p.status, 'proposal_type', p.proposal_type,
        'agency_type', p.agency_type, 'financial_type', p.financial_type,
        'industry', p.industry, 'initiative_stage', p.initiative_stage,
        'institution_type', p.institution_type)),
      '_sort_value', p._sv
    ) || CASE WHEN p.also_records IS NULL THEN '{}'::jsonb  -- FIX-1488: absent, not null, when unset
              ELSE jsonb_build_object('also_records', p.also_records) END AS row_json
    FROM page p
  $f$, v_sortval, v_keyset, v_order);

  EXECUTE 'SELECT COALESCE(jsonb_agg(x.row_json), ''[]''::jsonb) FROM (' || v_sql || ') x'
    INTO v_rows
    USING p_cursor_value, p_cursor_id, p_kind, p_facets, p_q, v_fetch;

  v_has_more := jsonb_array_length(v_rows) > p_limit;
  IF v_has_more THEN
    v_rows := (SELECT jsonb_agg(elem) FROM (
      SELECT elem FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(elem, ord)
      WHERE ord <= p_limit
    ) s);
  END IF;

  RETURN jsonb_build_object('rows', COALESCE(v_rows, '[]'::jsonb), 'has_more', v_has_more);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_browse_page(p_kind text, p_facets jsonb, p_q text, p_sort text, p_cursor_value text, p_cursor_id uuid, p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_browse_page(p_kind text, p_facets jsonb, p_q text, p_sort text, p_cursor_value text, p_cursor_id uuid, p_limit integer) TO service_role;

CREATE OR REPLACE FUNCTION public.get_browse_facets(p_kind text, p_facets jsonb DEFAULT '{}'::jsonb, p_q text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH filt AS (
    SELECT e.jurisdiction_level, e.state, e.party, e.chamber, e.status,
           e.proposal_type, e.agency_type, e.financial_type, e.industry,
           e.initiative_stage, e.institution_type
    FROM public.entity_search_index e
    WHERE e.kind = p_kind
      AND (p_facets->'jurisdiction_level' IS NULL OR e.jurisdiction_level = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'jurisdiction_level'))))
      AND (p_facets->'state'              IS NULL OR e.state              = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'state'))))
      AND (p_facets->'party'              IS NULL OR e.party              = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'party'))))
      AND (p_facets->'chamber'            IS NULL OR e.chamber            = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'chamber'))))
      AND (p_facets->'status'             IS NULL OR e.status             = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'status'))))
      AND (p_facets->'proposal_type'      IS NULL OR e.proposal_type      = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'proposal_type'))))
      AND (p_facets->'agency_type'        IS NULL OR e.agency_type        = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'agency_type'))))
      AND (p_facets->'financial_type'     IS NULL OR e.financial_type     = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'financial_type'))))
      AND (p_facets->'industry'           IS NULL OR e.industry           = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'industry'))))
      AND (p_facets->'initiative_stage'   IS NULL OR e.initiative_stage   = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'initiative_stage'))))
      AND (p_facets->'institution_type'   IS NULL OR e.institution_type   = ANY(ARRAY(SELECT jsonb_array_elements_text(p_facets->'institution_type'))))
      AND (p_q IS NULL OR p_q = '' OR e.display_name ILIKE '%' || p_q || '%'
           OR e.alt_names ILIKE '%' || p_q || '%')  -- FIX-1488: a person's other records' names
  ),
  unpivoted AS (
    SELECT 'jurisdiction_level' AS facet_key, jurisdiction_level AS facet_value FROM filt WHERE jurisdiction_level IS NOT NULL
    UNION ALL SELECT 'state',            state            FROM filt WHERE state IS NOT NULL
    UNION ALL SELECT 'party',            party            FROM filt WHERE party IS NOT NULL
    UNION ALL SELECT 'chamber',          chamber          FROM filt WHERE chamber IS NOT NULL
    UNION ALL SELECT 'status',           status           FROM filt WHERE status IS NOT NULL
    UNION ALL SELECT 'proposal_type',    proposal_type    FROM filt WHERE proposal_type IS NOT NULL
    UNION ALL SELECT 'agency_type',      agency_type      FROM filt WHERE agency_type IS NOT NULL
    UNION ALL SELECT 'financial_type',   financial_type   FROM filt WHERE financial_type IS NOT NULL
    UNION ALL SELECT 'industry',         industry         FROM filt WHERE industry IS NOT NULL
    UNION ALL SELECT 'initiative_stage', initiative_stage FROM filt WHERE initiative_stage IS NOT NULL
    UNION ALL SELECT 'institution_type', institution_type FROM filt WHERE institution_type IS NOT NULL
  ),
  per_value AS (
    SELECT facet_key, facet_value, count(*)::int AS cnt
    FROM unpivoted GROUP BY facet_key, facet_value
  ),
  per_key AS (
    SELECT facet_key, jsonb_object_agg(facet_value, cnt) AS vals
    FROM per_value GROUP BY facet_key
  )
  SELECT jsonb_build_object('__total__', (SELECT count(*) FROM filt))
       || COALESCE((SELECT jsonb_object_agg(facet_key, vals) FROM per_key), '{}'::jsonb);
$function$;

REVOKE ALL ON FUNCTION public.get_browse_facets(p_kind text, p_facets jsonb, p_q text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_browse_facets(p_kind text, p_facets jsonb, p_q text) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (6) D8 — get_sitemap_official_ids lists a person's page row once
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.get_sitemap_official_ids(p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  -- FIX-1488 (cc-386): a linked row's URL answers 307 to its person's page, so
  -- the sitemap lists the page row's id in its place, once.
  SELECT COALESCE(jsonb_agg(x.official_id ORDER BY x.official_id), '[]'::jsonb)
  FROM (
    SELECT DISTINCT COALESCE(p.primary_official_id, c.official_id) AS official_id
    FROM public.official_content_ids c
    LEFT JOIN public.official_person_links l ON l.official_id = c.official_id
    LEFT JOIN public.people p ON p.id = l.person_id
    ORDER BY 1
    LIMIT GREATEST(p_limit, 0)
  ) x;
$function$;

REVOKE ALL ON FUNCTION public.get_sitemap_official_ids(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_sitemap_official_ids(integer) TO anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (7) read-back — RAISE on any miss; NOTICE the new md5s
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_missing text[] := '{}';
  v_md5  text;
  v_cfg  text;
  v_sec  boolean;
  v_vol  "char";
  v_acl  text;
  v_line text := '';
  v_n    int;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'rebuild_entity_search_index' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '57b6eef51b93ae08f4d5d71e83797d27' THEN
    v_missing := v_missing || format('rebuild_entity_search_index md5 %s, expected %s', v_md5, '57b6eef51b93ae08f4d5d71e83797d27')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, extensions' THEN
    v_missing := v_missing || format('rebuild_entity_search_index proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM true OR v_vol IS DISTINCT FROM 'v' THEN
    v_missing := v_missing || format('rebuild_entity_search_index prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('rebuild_entity_search_index proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · rebuild_entity_search_index %s (was 7fde9dce2b72ab79e8027f567068a020)', v_md5);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'get_browse_page' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '6320e49367ba2974002972a40f5c3eb4' THEN
    v_missing := v_missing || format('get_browse_page md5 %s, expected %s', v_md5, '6320e49367ba2974002972a40f5c3eb4')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, extensions' THEN
    v_missing := v_missing || format('get_browse_page proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM false OR v_vol IS DISTINCT FROM 's' THEN
    v_missing := v_missing || format('get_browse_page prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('get_browse_page proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · get_browse_page %s (was f89fd21a3486735eadf54fd788058e5e)', v_md5);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'get_browse_facets' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '1030417516c32da9fd6b603bf670cce9' THEN
    v_missing := v_missing || format('get_browse_facets md5 %s, expected %s', v_md5, '1030417516c32da9fd6b603bf670cce9')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, extensions' THEN
    v_missing := v_missing || format('get_browse_facets proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM false OR v_vol IS DISTINCT FROM 's' THEN
    v_missing := v_missing || format('get_browse_facets prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('get_browse_facets proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · get_browse_facets %s (was 51e558e167bada044bcf3f6e94557ae1)', v_md5);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'get_sitemap_official_ids' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM 'e82d829396e65e25afc3ed514010cf7e' THEN
    v_missing := v_missing || format('get_sitemap_official_ids md5 %s, expected %s', v_md5, 'e82d829396e65e25afc3ed514010cf7e')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, extensions' THEN
    v_missing := v_missing || format('get_sitemap_official_ids proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM true OR v_vol IS DISTINCT FROM 's' THEN
    v_missing := v_missing || format('get_sitemap_official_ids prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('get_sitemap_official_ids proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · get_sitemap_official_ids %s (was fc12d03ca91f5660c3ec4ea65a5b6107)', v_md5);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'person_search_rows' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM 'ff84f2122b4b6d7a6b55b62e61eb0430' THEN
    v_missing := v_missing || format('person_search_rows md5 %s, expected %s', v_md5, 'ff84f2122b4b6d7a6b55b62e61eb0430')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, extensions' THEN
    v_missing := v_missing || format('person_search_rows proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM false OR v_vol IS DISTINCT FROM 's' THEN
    v_missing := v_missing || format('person_search_rows prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('person_search_rows proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · person_search_rows %s', v_md5);
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'entity_search_index'
     AND ((column_name = 'alt_names' AND data_type = 'text')
       OR (column_name = 'also_records' AND data_type = 'ARRAY' AND udt_name = '_text'));
  IF v_n <> 2 THEN
    v_missing := v_missing || format('entity_search_index has %s of alt_names text / also_records text[]', v_n)::text;
  END IF;
  SELECT count(*) INTO v_n FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'entity_search_index_alt_names_trgm'
     AND indexdef LIKE '%USING gin (alt_names gin_trgm_ops) WHERE (alt_names IS NOT NULL)';
  IF v_n <> 1 THEN
    v_missing := v_missing || 'entity_search_index_alt_names_trgm missing or not gin (alt_names gin_trgm_ops) WHERE alt_names IS NOT NULL'::text;
  END IF;
  SELECT count(*) INTO v_n FROM public.pipeline_state WHERE key = 'search_index_person_rows';
  v_line := v_line || format(' · columns 2/2, alt_names trigram index, switch row %s', CASE WHEN v_n = 0 THEN 'absent (off)' ELSE 'PRESENT' END);
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1488] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1488] read-back ok:%', v_line;
END $$;
