-- =============================================================================
-- supabase/held/fix1589_search_source_is_the_rows_own.sql
--
-- HELD, NOT A MIGRATION (cc-543). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one git mv
-- (docs/OPERATIONS.md §Three held functions, one push). Its revert is beside it:
-- fix1589_search_source_is_the_rows_own_revert.sql.
--
-- FIX-1589: the search names each bill's own source. The body wrote congress.gov
-- for every proposal that is not a regulation. On the clone that is wrong for
-- 81,552 rows (69,093 of three cities, 9,747 of OpenStates, 2,712 of
-- CourtListener) and for eleven demo bills that store no source.
-- The explorer's SOURCE column prints it as stored.
--
-- THE RULE (cc-543 C), one CASE in the proposals' statement and nothing else:
--   congress_gov     congress.gov          regulations_gov  regulations.gov
--   openstates       openstates.org        courtlistener    courtlistener.com
--   legistar:<city>  <metadata.legistar_client>.legistar.com
--   no source        regulations.gov for a regulation; congress.gov for a row
--                    whose bill_details has a congress_number; else NULL
--   any other        NULL: the explorer prints its dash
-- Each name is the host of packages/db/src/source-registry.ts's home page,
-- without www., but a city's: the registry has Legistar's own page there.
-- The officials' two statements keep theirs ('openstates', without .org).
--
-- PINS: rebuild_entity_search_index 534ce69ec76ad79c98c9523f0a9807a1
--    -> 3f5085be390b59011ebfb47e6782c794
-- The old body is 20261227001000_fix1558_search_level_dc_and_territories.sql's.
-- Prod's md5 is unread here: the guard refuses any other body, and the push
-- prompt reads it first. Language, volatility, SECURITY, every SET and the
-- grants are as they were, and the read-back asserts them.
--
-- EFFECT: none at the push. The index changes at the next
-- refresh-derived-mvs-daily (06:03Z), which rebuilds it in one transaction: a
-- rebuild that fails on this body leaves the day before's index.
-- CLASS: P. One CREATE OR REPLACE and its grants; no table is locked, no row is
-- written. IDEMPOTENT: the guard admits the old body or this file's. No BEGIN /
-- COMMIT: the clone test runs it in a transaction of its own and rolls it back.
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.rebuild_entity_search_index()');
  RAISE NOTICE '[fix1589] guard: rebuild_entity_search_index %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '534ce69ec76ad79c98c9523f0a9807a1' AND v_md5 IS DISTINCT FROM '3f5085be390b59011ebfb47e6782c794' THEN
    RAISE EXCEPTION '[fix1589] rebuild_entity_search_index md5 % is neither 534ce69ec76ad79c98c9523f0a9807a1 nor 3f5085be390b59011ebfb47e6782c794: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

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
      WHEN 'federal_district' THEN 'state' WHEN 'unincorporated_territory' THEN 'state'
      WHEN 'county'  THEN 'local' WHEN 'city' THEN 'local'
      WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
      ELSE NULL
    END,
    COALESCE(
      CASE WHEN oj.type::text IN ('state', 'federal_district', 'unincorporated_territory')
                AND oj.is_synthetic IS NOT TRUE
           THEN NULLIF(btrim(oj.short_name), '') END,
      NULLIF(btrim(o.metadata->>'state'), ''),
      NULLIF(btrim(o.metadata->>'state_abbr'), '')),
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
        WHEN 'federal_district' THEN 'state' WHEN 'unincorporated_territory' THEN 'state'
        WHEN 'county'  THEN 'local' WHEN 'city' THEN 'local'
        WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'
        ELSE NULL
      END,
      COALESCE(
        CASE WHEN oj.type::text IN ('state', 'federal_district', 'unincorporated_territory')
                  AND oj.is_synthetic IS NOT TRUE
             THEN NULLIF(btrim(oj.short_name), '') END,
        NULLIF(btrim(h.metadata->>'state'), ''),
        NULLIF(btrim(h.metadata->>'state_abbr'), '')),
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
    -- FIX-1589 (cc-543) - the site the row was read from, by name: its own
    -- primary_source, and for a city the city's Legistar site. A row that stores
    -- none is regulations.gov for a regulation and congress.gov for a bill with a
    -- Congress; any other row, and a source this list does not name, is NULL.
    CASE
      WHEN p.primary_source = 'congress_gov'    THEN 'congress.gov'
      WHEN p.primary_source = 'regulations_gov' THEN 'regulations.gov'
      WHEN p.primary_source = 'openstates'      THEN 'openstates.org'
      WHEN p.primary_source = 'courtlistener'   THEN 'courtlistener.com'
      WHEN p.primary_source LIKE 'legistar:%'
        THEN NULLIF(btrim(p.metadata->>'legistar_client'), '') || '.legistar.com'
      WHEN p.primary_source IS NOT NULL         THEN NULL
      WHEN p.type::text = 'regulation'          THEN 'regulations.gov'
      WHEN EXISTS (SELECT 1 FROM public.bill_details bd
                    WHERE bd.proposal_id = p.id AND bd.congress_number IS NOT NULL)
        THEN 'congress.gov'
      ELSE NULL
    END,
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
      WHEN 'federal_district' THEN 'state' WHEN 'unincorporated_territory' THEN 'state'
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
      WHEN 'federal_district' THEN 'state' WHEN 'unincorporated_territory' THEN 'state'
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

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.rebuild_entity_search_index() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_entity_search_index() TO service_role;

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
    FROM pg_proc WHERE oid = to_regprocedure('public.rebuild_entity_search_index()');
  IF v_md5 IS DISTINCT FROM '3f5085be390b59011ebfb47e6782c794'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM true
     OR v_vol IS DISTINCT FROM 'v'
     OR v_acl IS DISTINCT FROM 'postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1589] read-back failed: md5 % (expected 3f5085be390b59011ebfb47e6782c794), proconfig %, prosecdef %, provolatile %, proacl %',
      v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1589] rebuild_entity_search_index % (was 534ce69ec76ad79c98c9523f0a9807a1)', v_md5;
END $$;
