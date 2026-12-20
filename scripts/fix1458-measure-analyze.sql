-- scripts/fix1458-measure-analyze.sql — FIX-1458 (cc-446 Item 1)
--
-- Does the cosponsor arm's trailing `ANALYZE public.entity_connections` change
-- any reader's plan? Every reader of entity_connections that the tree sends
-- (the arm's own merge, the stats pass, get_connection_type_counts, the request
-- path, every routine that filters or groups by connection_type) is EXPLAINed
-- (no ANALYZE) in each state below, and its SHAPE compared: node types, join
-- and aggregate strategy, index names, relations, scan direction and the tree
-- order. Costs and row estimates are printed in the plans, never compared.
--
-- LOCAL CLONE ONLY. Run it as:
--   node scripts/db-query.mjs --local --call --timeout 50min --file scripts/fix1458-measure-analyze.sql
-- (--call: this file runs its own BEGIN … ROLLBACK). On --prod the read-only
-- wrapper fails it at the first INSERT; there is no prod form of this file.
--
-- THE STATES, one transaction, rolled back at the end:
--   C0      the clone as it stands.
--   plant   proposal_cosponsors rows (real proposals × the 537 active congress_gov
--           officials, the (proposal_id, official_id) key respected, source
--           'fix1458-measure') to a non-withdrawn set of 100,000.
--   F-s1    the arm without its trailing ANALYZE (the live body, the block cut)
--           merges ~96,100 rows; the readers' plans on the clone's own statistics.
--   P1      ANALYZE VERBOSE (M3 run 1): the base, "as prod stands". P1b: the
--           same state EXPLAINed again (the stability check).
--   P2, P3  ANALYZE VERBOSE (M3 runs 2 and 3), no write between: the noise
--           control. Any shape that moves here moves on a re-sample alone.
--   P-r4…r12 nine more ANALYZEs, no write: P's re-sample set (12 in all).
--   N<n>-s1 n more rows planted and merged by the no-ANALYZE arm (n = 1, 2,600,
--           25,000, in that order, each on top of the last).
--   N<n>-s2 ANALYZE, the plans again (after N25000: ANALYZE VERBOSE, M3 run 4);
--           N<n>-r3…r12 nine more: the state's re-sample set (10).
--   The sizes run cumulatively, not from savepoints: a ROLLBACK TO SAVEPOINT
--   would erase the plans recorded inside it, and each s1 still starts on a
--   fresh ANALYZE (P-r12, then N1-r12, then N2600-r12).
--   N1 is also a control: one row in 7 M cannot move a statistic, so a shape
--   that is NEW at N1 is the re-sample's, and the NEW count at N1 is the floor
--   the larger writes are read against (R3c).
--
-- WHAT ROLLS BACK AND WHAT DOES NOT. Every row, the planted set, the edges and
-- pg_statistic roll back. Two things do not, by PostgreSQL's design: ANALYZE
-- writes pg_class.relpages / reltuples / relallvisible in place, and it reports
-- last_analyze / analyze_count / n_live_tup / n_dead_tup / n_mod_since_analyze
-- to the cumulative stats at once. So the tail of this file runs one more
-- ANALYZE inside a rolled-back transaction: pg_statistic comes back exactly,
-- and reltuples is re-estimated over the table as it is (the rolled-back
-- inserts read as dead). The aborted tuples stay in the heap until a VACUUM.
-- Each run leaves ~124 K of them. After a few runs that crosses the 0.05
-- vacuum line, and the autovacuum that follows can extrapolate reltuples far
-- off (cc-446: 8,319,776 for 7,004,626 rows). After it, run the tail's
-- three lines again (BEGIN; ANALYZE public.entity_connections; ROLLBACK;).
--
-- Output: the result sets at the end of the transaction (snapshots, the shape
-- matrix, every differing plan pair, M2, M3, the MCV reading) plus psql's
-- INFO / NOTICE / Time lines. docs/audits/2026-12-19-fix1458-cosponsor-analyze.md
-- is cc-446's run of it.

\timing on
SET statement_timeout = '50min';

BEGIN;

-- ── 0. Guard ─────────────────────────────────────────────────────────────────
DO $$
DECLARE v_md5 text; v_cfg text[]; v_n bigint;
BEGIN
  SELECT md5(prosrc), proconfig INTO v_md5, v_cfg FROM pg_proc
   WHERE proname = 'rebuild_entity_connections_cosponsors' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '675d2a6836402c235107e0f8a1686ae8' OR v_cfg IS NOT NULL THEN
    RAISE EXCEPTION '[fix1458-measure] rebuild_entity_connections_cosponsors is % (config %), not FIX-1456''s 675d2a6836402c235107e0f8a1686ae8 with no SET — this measures that body', v_md5, v_cfg;
  END IF;
  SELECT count(*) INTO v_n FROM public.proposal_cosponsors WHERE source = 'fix1458-measure';
  IF v_n > 0 THEN
    RAISE EXCEPTION '[fix1458-measure] % committed fix1458-measure rows exist — a previous run did not roll back', v_n;
  END IF;
END $$;

-- ── 1. Helpers (pg_temp, gone at ROLLBACK) ──────────────────────────────────

CREATE TEMP TABLE _f1458_mark (
  label   text PRIMARY KEY,
  at      timestamptz NOT NULL,
  fetched bigint,     -- pg_stat_get_xact_blocks_fetched(entity_connections): this transaction's block requests
  hit     bigint      -- … of which found in shared_buffers
);
CREATE FUNCTION pg_temp.f1458_mark(p text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO _f1458_mark VALUES (p, clock_timestamp(),
    pg_stat_get_xact_blocks_fetched('public.entity_connections'::regclass),
    pg_stat_get_xact_blocks_hit('public.entity_connections'::regclass));
$f$;

CREATE TEMP TABLE _f1458_snap (
  ord serial, state text PRIMARY KEY, at timestamptz,
  reltuples real, relpages int, relallvisible int,
  xact_ins bigint, xact_upd bigint, xact_del bigint,
  cosp_edges bigint, cosp_mcv_freq real, cosp_estimate bigint,
  pg_statistic_md5 text
);
CREATE FUNCTION pg_temp.f1458_snap(p text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO _f1458_snap (state, at, reltuples, relpages, relallvisible, xact_ins, xact_upd, xact_del,
                           cosp_edges, cosp_mcv_freq, cosp_estimate, pg_statistic_md5)
  SELECT p, clock_timestamp(), c.reltuples, c.relpages, c.relallvisible,
         x.n_tup_ins, x.n_tup_upd, x.n_tup_del,
         (SELECT count(*) FROM public.entity_connections WHERE connection_type = 'co_sponsorship'),
         m.freq,
         -- refresh_connection_type_counts() (FIX-1376) publishes exactly this:
         -- most_common_freqs × reltuples, through float8.
         round(m.freq::float8 * c.reltuples::float8)::bigint,
         (SELECT md5(string_agg(format('%s|%s|%s|%s|%s|%s|%s', s.staattnum, s.stanullfrac, s.stadistinct,
                     s.stanumbers1::text, s.stavalues1::text, s.stavalues2::text, s.stanumbers3::text), ','
                     ORDER BY s.staattnum, s.stainherit))
            FROM pg_statistic s WHERE s.starelid = 'public.entity_connections'::regclass)
    FROM pg_class c
    JOIN pg_stat_xact_user_tables x ON x.relid = c.oid
    LEFT JOIN LATERAL (
      SELECT u.f AS freq
        FROM pg_stats st, unnest(st.most_common_vals::text::text[], st.most_common_freqs) AS u(v, f)
       WHERE st.schemaname = 'public' AND st.tablename = 'entity_connections'
         AND st.attname = 'connection_type' AND u.v = 'co_sponsorship') m ON true
   WHERE c.oid = 'public.entity_connections'::regclass;
$f$;

-- A plan's shape: what A3 compares. Recursive, so plpgsql (a SQL body is
-- checked at CREATE, before the function exists).
CREATE FUNCTION pg_temp.f1458_shape(p jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE v text; c jsonb; parts text[] := '{}';
BEGIN
  v := p->>'Node Type';
  IF p->>'Node Type' = 'ModifyTable' THEN v := v || ':' || (p->>'Operation'); END IF;
  IF p ? 'Strategy'       THEN v := v || ':' || (p->>'Strategy'); END IF;
  IF p ? 'Partial Mode' AND p->>'Partial Mode' <> 'Simple' THEN v := v || ':' || (p->>'Partial Mode'); END IF;
  IF p ? 'Join Type'      THEN v := v || ':' || (p->>'Join Type'); END IF;
  IF p ? 'Scan Direction' THEN v := v || ':' || (p->>'Scan Direction'); END IF;
  IF p ? 'Index Name'     THEN v := v || ' using ' || (p->>'Index Name'); END IF;
  IF p ? 'Relation Name'  THEN v := v || ' on ' || (p->>'Relation Name'); END IF;
  IF p ? 'CTE Name'       THEN v := v || ' cte ' || (p->>'CTE Name'); END IF;
  IF p ? 'Subplan Name'   THEN v := v || ' <' || (p->>'Subplan Name') || '>'; END IF;
  IF p ? 'Parent Relationship' THEN v := (p->>'Parent Relationship') || ':' || v; END IF;
  FOR c IN SELECT x FROM jsonb_array_elements(COALESCE(p->'Plans', '[]'::jsonb)) x LOOP
    parts := parts || pg_temp.f1458_shape(c);
  END LOOP;
  IF cardinality(parts) > 0 THEN v := v || ' (' || array_to_string(parts, ', ') || ')'; END IF;
  RETURN v;
END $f$;

-- Representative ids, as SQL literals ({key} in a reader's args).
CREATE TEMP TABLE _f1458_ids (k text PRIMARY KEY, v text NOT NULL);

-- The readers. form: plain (no parameters) / custom / generic. judged: the form
-- the caller really sends (A4's last line); the other form is printed beside it.
CREATE TEMP TABLE _f1458_readers (
  ord      int PRIMARY KEY,
  id       text UNIQUE NOT NULL,
  grp      text NOT NULL,      -- A2's item: 1 arm, 2 stats, 3 type counts, 4 request path, 5 other
  src      text NOT NULL,      -- the tree: file:line
  forms    text[] NOT NULL,
  judged   text NOT NULL,
  gucs     text,               -- name=value;… applied (LOCAL) around the EXPLAIN
  ptypes   text,
  args     text,
  setup    text,
  teardown text,
  sql      text NOT NULL
);

CREATE TEMP TABLE _f1458_plans (
  state text, id text, form text, shape text, plan text,
  PRIMARY KEY (state, id, form)
);

CREATE FUNCTION pg_temp.f1458_args(p text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v_out text := p;
BEGIN
  FOR r IN SELECT i.k, i.v FROM _f1458_ids i LOOP
    v_out := replace(v_out, '{' || r.k || '}', r.v);
  END LOOP;
  IF v_out ~ '\{[a-z0-9_]+\}' THEN RAISE EXCEPTION '[fix1458-measure] unresolved id in %', v_out; END IF;
  RETURN v_out;
END $f$;

CREATE FUNCTION pg_temp.f1458_explain(p_state text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE
  r record; ln record; v_form text; v_j json; v_t text; v_n int := 0;
  g text; v_k text; v_v text; v_saved text[] := '{}';
BEGIN
  FOR r IN SELECT * FROM _f1458_readers ORDER BY ord LOOP
    IF r.setup IS NOT NULL THEN EXECUTE r.setup; END IF;
    v_saved := '{}';
    IF r.gucs IS NOT NULL THEN
      FOREACH g IN ARRAY string_to_array(r.gucs, ';') LOOP
        v_k := split_part(g, '=', 1); v_v := substr(g, length(v_k) + 2);
        v_saved := v_saved || ARRAY[v_k, current_setting(v_k)];
        PERFORM set_config(v_k, v_v, true);
      END LOOP;
    END IF;
    FOREACH v_form IN ARRAY r.forms LOOP
      v_t := '';
      IF v_form = 'plain' THEN
        EXECUTE 'EXPLAIN (FORMAT JSON) ' || r.sql INTO v_j;
        FOR ln IN EXECUTE 'EXPLAIN (COSTS ON, VERBOSE OFF) ' || r.sql LOOP
          v_t := v_t || ln."QUERY PLAN" || E'\n';
        END LOOP;
      ELSE
        EXECUTE format('PREPARE f1458_q(%s) AS %s', r.ptypes, r.sql);
        PERFORM set_config('plan_cache_mode',
          CASE v_form WHEN 'custom' THEN 'force_custom_plan' ELSE 'force_generic_plan' END, true);
        EXECUTE format('EXPLAIN (FORMAT JSON) EXECUTE f1458_q(%s)', pg_temp.f1458_args(r.args)) INTO v_j;
        FOR ln IN EXECUTE format('EXPLAIN EXECUTE f1458_q(%s)', pg_temp.f1458_args(r.args)) LOOP
          v_t := v_t || ln."QUERY PLAN" || E'\n';
        END LOOP;
        PERFORM set_config('plan_cache_mode', 'auto', true);
        EXECUTE 'DEALLOCATE f1458_q';
      END IF;
      INSERT INTO _f1458_plans VALUES (p_state, r.id, v_form, pg_temp.f1458_shape((v_j::jsonb)->0->'Plan'), v_t);
      v_n := v_n + 1;
    END LOOP;
    FOR i IN 1 .. cardinality(v_saved) / 2 LOOP
      PERFORM set_config(v_saved[2 * i - 1], v_saved[2 * i], true);
    END LOOP;
    IF r.teardown IS NOT NULL THEN EXECUTE r.teardown; END IF;
  END LOOP;
  RETURN v_n;
END $f$;

-- K re-samples of one state: ANALYZE, then every reader EXPLAINed, k times.
-- ANALYZE samples 30,000 rows at random, so its statistics (and a plan on the
-- edge between two shapes) move from one ANALYZE to the next with no write
-- between. The re-sample set of a state is every shape a reader takes over its
-- ANALYZEs; a shape is the WRITE's only if it never appears in P's set.
CREATE FUNCTION pg_temp.f1458_resample(p_prefix text, p_from int, p_to int) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE v_state text;
BEGIN
  FOR i IN p_from .. p_to LOOP
    v_state := p_prefix || '-r' || i;
    PERFORM pg_temp.f1458_mark(v_state || ':start');
    EXECUTE 'ANALYZE public.entity_connections';
    PERFORM pg_temp.f1458_mark(v_state || ':end');
    PERFORM pg_temp.f1458_snap(v_state);
    PERFORM pg_temp.f1458_explain(v_state);
  END LOOP;
  RETURN p_to - p_from + 1;
END $f$;

-- ── 2. The arm without its trailing ANALYZE: the live body, the block cut ────
DO $$
DECLARE
  c_block CONSTANT text := E'  -- FIX-1456 (D3): the trailing ANALYZE only when the merge wrote a row.\n  IF v_deleted + v_updated + v_inserted > 0 THEN\n    ANALYZE public.entity_connections;\n  END IF;\n';
  v_src text; v_cut text;
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE proname = 'rebuild_entity_connections_cosponsors' AND pronamespace = 'public'::regnamespace;
  v_cut := replace(v_src, c_block, '');
  IF v_cut = v_src OR position('ANALYZE public.entity_connections' IN v_cut) > 0 THEN
    RAISE EXCEPTION '[fix1458-measure] the block was not found once in the live body';
  END IF;
  EXECUTE format('CREATE FUNCTION pg_temp.f1458_arm_noanalyze() RETURNS TABLE(connection_type text, edges_upserted bigint) LANGUAGE plpgsql AS %L', v_cut);
  RAISE NOTICE '[fix1458-measure] no-ANALYZE arm: live % → cut %', md5(v_src), md5(v_cut);
END $$;

SELECT pg_temp.f1458_snap('C0');

-- ── 3. The candidates: 537 active congress officials × bill_details proposals ─
-- Six officials per proposal (offsets 101 apart mod 537, so distinct), the
-- pairs already cosponsored or already holding a co_sponsorship edge left out.
-- s orders them: P takes 1 … :p_plant, N1 the next 1, N2600 the next 2,600,
-- N25000 the next 25,000. 28.6 % originals (the clone's share), dates over the
-- clone's range 2025-01-03 … 2026-09-29.
CREATE TEMP TABLE _f1458_cand AS
WITH o AS (
  SELECT id, (row_number() OVER (ORDER BY md5(id::text)) - 1)::int AS k
    FROM public.officials WHERE is_active AND source_ids ? 'congress_gov'
), n AS (SELECT count(*)::int AS n FROM o),
p AS (
  SELECT bd.proposal_id AS id, row_number() OVER (ORDER BY md5(bd.proposal_id::text))::int AS rn
    FROM public.bill_details bd
), c AS (
  SELECT p.id AS proposal_id, o.id AS official_id, p.rn, g.g
    FROM p CROSS JOIN generate_series(0, 5) AS g(g) CROSS JOIN n
    JOIN o ON o.k = ((p.rn * 37 + g.g * 101) % n.n)
   WHERE p.rn <= 30000
)
SELECT row_number() OVER (ORDER BY c.rn, c.g) AS s, c.proposal_id, c.official_id,
       (abs(hashtext(c.proposal_id::text || c.official_id::text)) % 1000) < 286 AS orig,
       DATE '2025-01-03' + (abs(hashtext(c.official_id::text || c.proposal_id::text)) % 635) AS date_added
  FROM c
 WHERE NOT EXISTS (SELECT 1 FROM public.proposal_cosponsors pc
                    WHERE pc.proposal_id = c.proposal_id AND pc.official_id = c.official_id)
   AND NOT EXISTS (SELECT 1 FROM public.entity_connections ec
                    WHERE ec.from_type = 'official' AND ec.from_id = c.official_id
                      AND ec.to_type = 'proposal' AND ec.to_id = c.proposal_id
                      AND ec.connection_type = 'co_sponsorship');

SELECT (100000 - count(*))::int AS p_plant FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL \gset
SELECT :p_plant AS planting_for_p, (SELECT count(*) FROM _f1458_cand) AS candidates;

SELECT pg_temp.f1458_mark('plant:start');
INSERT INTO public.proposal_cosponsors (proposal_id, official_id, is_original_cosponsor, date_added, source)
SELECT proposal_id, official_id, orig, date_added, 'fix1458-measure' FROM _f1458_cand WHERE s <= :p_plant;
SELECT pg_temp.f1458_mark('plant:end');

-- ── 4. The ids the readers' arguments use ────────────────────────────────────
WITH cong AS (
  SELECT o.id, (SELECT count(*) FROM public.entity_connections e WHERE e.from_id = o.id) AS n
    FROM public.officials o WHERE o.is_active AND o.source_ids ? 'congress_gov'
), ranked AS (SELECT id, n, row_number() OVER (ORDER BY n DESC, id) AS r FROM cong)
INSERT INTO _f1458_ids
SELECT 'ox', quote_literal(id::text) || '::uuid' FROM ranked WHERE r = 1 UNION ALL
SELECT 'oy', quote_literal(id::text) || '::uuid' FROM ranked WHERE r = 269 UNION ALL
SELECT 'cand', quote_literal(id::text) || '::uuid' FROM ranked WHERE r = 270 UNION ALL
SELECT 'top10', quote_literal(array_agg(id ORDER BY r)::text) || '::uuid[]' FROM ranked WHERE r <= 10 UNION ALL
SELECT 'coh50', quote_literal(array_agg(id ORDER BY md5(id::text))::text) || '::uuid[]'
  FROM (SELECT id FROM ranked ORDER BY md5(id::text) LIMIT 50) z;

INSERT INTO _f1458_ids
SELECT 'px', quote_literal(proposal_id::text) || '::uuid' FROM _f1458_cand WHERE s = 1 UNION ALL
SELECT 'ids50', quote_literal(array_agg(proposal_id)::text) || '::uuid[]'
  FROM (SELECT c.proposal_id FROM _f1458_cand c
         WHERE c.s <= :p_plant AND c.official_id = (SELECT trim(both '''' FROM split_part(v, '::', 1))::uuid FROM _f1458_ids WHERE k = 'ox')
         ORDER BY c.s LIMIT 50) z UNION ALL
SELECT 'nb20', quote_literal(array_agg(proposal_id)::text) || '::uuid[]'
  FROM (SELECT c.proposal_id FROM _f1458_cand c
         WHERE c.s <= :p_plant AND c.official_id = (SELECT trim(both '''' FROM split_part(v, '::', 1))::uuid FROM _f1458_ids WHERE k = 'ox')
         ORDER BY c.s LIMIT 20) z UNION ALL
SELECT 'sen100', quote_literal(array_agg(id)::text) || '::uuid[]'
  FROM (SELECT id FROM public.officials WHERE is_active AND role_title = 'Senator' ORDER BY id LIMIT 100) z UNION ALL
SELECT 'ag', quote_literal(to_id::text) || '::uuid'
  FROM (SELECT to_id FROM public.entity_connections WHERE connection_type = 'appointment' AND to_type = 'agency'
         GROUP BY to_id ORDER BY count(*) DESC, to_id LIMIT 1) z UNION ALL
SELECT 'ag100', quote_literal(array_agg(id)::text) || '::uuid[]'
  FROM (SELECT id FROM public.agencies ORDER BY md5(id::text) LIMIT 100) z UNION ALL
SELECT 'pac200', quote_literal(array_agg(id)::text) || '::uuid[]'
  FROM (SELECT id FROM public.financial_entities WHERE entity_type = 'pac' ORDER BY md5(id::text) LIMIT 200) z UNION ALL
SELECT 'fin200', quote_literal(array_agg(to_id)::text) || '::uuid[]'
  FROM (SELECT DISTINCT to_id FROM public.entity_connections WHERE connection_type = 'contract_award' LIMIT 200) z UNION ALL
SELECT 'don100', quote_literal(array_agg(id)::text) || '::uuid[]'
  FROM (SELECT id FROM public.financial_entities ORDER BY md5(id::text) LIMIT 100) z UNION ALL
SELECT 'all80', quote_literal(array_agg(id)::text) || '::uuid[]'
  FROM ((SELECT id FROM public.officials WHERE is_active AND source_ids ? 'congress_gov' ORDER BY md5(id::text) LIMIT 20)
        UNION ALL (SELECT id FROM public.agencies ORDER BY md5(id::text) LIMIT 20)
        UNION ALL (SELECT id FROM public.financial_entities WHERE entity_type <> 'individual' ORDER BY md5(id::text) LIMIT 20)
        UNION ALL (SELECT proposal_id FROM _f1458_cand WHERE s <= :p_plant ORDER BY s LIMIT 20)) z UNION ALL
SELECT 'lo', '''00000000-0000-0000-0000-000000000000''::uuid' UNION ALL
SELECT 'hi', '''10000000-0000-0000-0000-000000000000''::uuid' UNION ALL
SELECT 'card', '''f1458000-0000-4000-8000-000000000000''::uuid' UNION ALL
SELECT 'since', quote_literal((now() - interval '1 day')::text) || '::timestamptz' UNION ALL
SELECT 'until', quote_literal(now()::text) || '::timestamptz' UNION ALL
SELECT 'vote5', '''{vote_yes,vote_no,vote_abstain,nomination_vote_yes,nomination_vote_no}''::public.connection_type[]' UNION ALL
SELECT 'over5', '''{oversight,appointment,co_sponsorship,revolving_door,contract_award}''::public.connection_type[]' UNION ALL
SELECT 'n10', '10' UNION ALL SELECT 'n25', '25' UNION ALL SELECT 'n500', '500';

-- ── 5. Static inputs of the other arms' statements (built once) ─────────────
-- The contracts arm's set, as its edges stand (its no-change cycle).
CREATE TEMP TABLE _ec_contracts_set (
  from_type text, from_id uuid, to_type text, to_id uuid, strength numeric(4,3), amount_cents bigint,
  occurred_at date, ended_at date, evidence_count integer, evidence_ids uuid[]);
INSERT INTO _ec_contracts_set
SELECT from_type, from_id, to_type, to_id, strength, amount_cents, occurred_at::date, ended_at::date, evidence_count, evidence_ids
  FROM public.entity_connections WHERE connection_type = 'contract_award' AND evidence_source = 'financial_relationships';
ANALYZE _ec_contracts_set;
-- The votes arm's dirty keys: the 1,000 newest (official, bill) pairs. The arm
-- builds it with CREATE TABLE AS and never analyzes it; neither does this.
CREATE TEMP TABLE _dirty_vote_keys AS
SELECT DISTINCT official_id, bill_proposal_id FROM (
  SELECT official_id, bill_proposal_id FROM public.votes
   WHERE bill_proposal_id IS NOT NULL AND official_id IS NOT NULL
   ORDER BY updated_at DESC LIMIT 1000) z;
-- The legacy donations arm's dirty ids (CREATE TABLE AS, not analyzed).
CREATE TEMP TABLE _dirty_from_ids AS
SELECT 'financial_entity'::text AS from_type, id AS from_id
  FROM public.financial_entities ORDER BY md5(id::text) LIMIT 100;
-- The incremental donations window: 1,000 dirty donors in window 1 (the
-- clone's table is empty) and the window set as their edges stand, analyzed
-- as the arm analyzes it.
INSERT INTO public.ec_donations_incr_dirty (from_type, from_id)
SELECT DISTINCT 'financial_entity', from_id FROM (
  SELECT from_id FROM public.entity_connections
   WHERE connection_type = 'donation' AND from_type = 'financial_entity'
     AND from_id >= '00000000-0000-0000-0000-000000000000' AND from_id < '10000000-0000-0000-0000-000000000000'
   ORDER BY from_id LIMIT 20000) z
 LIMIT 1000;
CREATE TEMP TABLE _ec_donations_window_set (
  from_type text, from_id uuid, to_type text, to_id uuid, connection_type public.connection_type,
  strength numeric(4,3), amount_cents bigint, occurred_at date, ended_at date,
  evidence_count integer, evidence_source text, evidence_ids uuid[]);
INSERT INTO _ec_donations_window_set
SELECT ec.from_type, ec.from_id, ec.to_type, ec.to_id, ec.connection_type, ec.strength, ec.amount_cents,
       ec.occurred_at::date, ec.ended_at::date, ec.evidence_count, ec.evidence_source, ec.evidence_ids
  FROM public.entity_connections ec JOIN public.ec_donations_incr_dirty d ON d.from_type = ec.from_type AND d.from_id = ec.from_id
 WHERE ec.connection_type IN ('donation', 'opposition');
ANALYZE _ec_donations_window_set;
-- find_entity_path's frontier: side a at {ox}, depth 0 (its first hop).
CREATE TEMP TABLE _fix693_bbfs (
  side text NOT NULL, node_id uuid NOT NULL, node_type text, prev_id uuid, via_type text, depth int NOT NULL,
  PRIMARY KEY (side, node_id));
INSERT INTO _fix693_bbfs SELECT 'a', trim(both '''' FROM split_part(v, '::', 1))::uuid, NULL, NULL, NULL, 0 FROM _f1458_ids WHERE k = 'ox';

-- ── 6. The readers ───────────────────────────────────────────────────────────
-- GUCs: the crawl runs as `postgres` (role: work_mem 64MB, parallel 0,
-- hash_mem_multiplier 1) and run_entity_connections_rebuild SETs work_mem 64MB
-- and parallel 0; PostgREST logs in as `authenticator` (parallel 0, multiplier
-- 1, the server's work_mem: the clone's config sets none, so 4MB). A SQL
-- function's own SET clauses are added from its proconfig. Every reader
-- planned without its arguments (a non-inlined SQL function, PG 17's
-- functions.c) is judged generic; a PostgREST statement and a plpgsql statement
-- run once per fresh crawl backend are judged custom.
\set CR 'work_mem=64MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1'
\set RQ 'work_mem=4MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1'
\set W '(evidence_source IS NULL OR evidence_source <> ''external_relationships'' OR (from_type <> ''official'' AND to_type <> ''official''))'

INSERT INTO _f1458_readers (ord, id, grp, src, forms, judged, gucs, ptypes, args, setup, teardown, sql) VALUES
-- 1. the arm's own merge, on its next call
(101, 'arm:delete', '1', '20261126007000_fix1456_ec_cosponsors_arm_merge.sql:135', '{plain}', 'plain', :'CR', NULL, NULL,
 $s$CREATE TEMP TABLE _ec_cosponsors_set (from_type text, from_id uuid, to_type text, to_id uuid, strength numeric(4,3),
      occurred_at date, evidence_count integer, evidence_ids uuid[]);
    INSERT INTO _ec_cosponsors_set SELECT 'official', pc.official_id, 'proposal', pc.proposal_id,
      CASE WHEN pc.is_original_cosponsor THEN 0.700 ELSE 0.600 END::numeric(4,3), pc.date_added, 1, ARRAY[pc.id]
      FROM public.proposal_cosponsors pc WHERE pc.date_withdrawn IS NULL;
    ANALYZE _ec_cosponsors_set;$s$, NULL,
 $q$WITH gone AS (
    DELETE FROM public.entity_connections ec
     WHERE ec.connection_type = 'co_sponsorship'
       AND ec.evidence_source = 'cosponsorship'
       AND NOT EXISTS (
         SELECT 1 FROM _ec_cosponsors_set s
          WHERE s.from_type = ec.from_type AND s.from_id = ec.from_id
            AND s.to_type = ec.to_type AND s.to_id = ec.to_id)
    RETURNING 1
  )
  SELECT COUNT(*) FROM gone$q$),
(102, 'arm:update', '1', '20261126007000_fix1456_ec_cosponsors_arm_merge.sql:149', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH changed AS (
    UPDATE public.entity_connections ec
       SET strength       = s.strength,
           occurred_at    = s.occurred_at,
           evidence_count = s.evidence_count,
           evidence_ids   = s.evidence_ids,
           derived_at     = NOW()
      FROM _ec_cosponsors_set s
     WHERE ec.connection_type = 'co_sponsorship'
       AND ec.evidence_source = 'cosponsorship'
       AND s.from_type = ec.from_type AND s.from_id = ec.from_id
       AND s.to_type = ec.to_type AND s.to_id = ec.to_id
       AND (ec.strength       IS DISTINCT FROM s.strength
         OR ec.occurred_at    IS DISTINCT FROM s.occurred_at
         OR ec.evidence_count IS DISTINCT FROM s.evidence_count
         OR ec.evidence_ids   IS DISTINCT FROM s.evidence_ids)
    RETURNING 1
  )
  SELECT COUNT(*) FROM changed$q$),
(103, 'arm:insert', '1', '20261126007000_fix1456_ec_cosponsors_arm_merge.sql:170', '{plain}', 'plain', :'CR', NULL, NULL, NULL,
 'DROP TABLE _ec_cosponsors_set',
 $q$WITH added AS (
    INSERT INTO public.entity_connections (
      from_type, from_id, to_type, to_id, connection_type,
      strength, occurred_at,
      evidence_count, evidence_source, evidence_ids
    )
    SELECT s.from_type, s.from_id, s.to_type, s.to_id, 'co_sponsorship'::public.connection_type,
           s.strength, s.occurred_at,
           s.evidence_count, 'cosponsorship', s.evidence_ids
      FROM _ec_cosponsors_set s
     WHERE NOT EXISTS (
       SELECT 1 FROM public.entity_connections ec
        WHERE ec.from_type = s.from_type AND ec.from_id = s.from_id
          AND ec.to_type = s.to_type AND ec.to_id = s.to_id
          AND ec.connection_type = 'co_sponsorship'
          AND ec.evidence_source = 'cosponsorship')
    RETURNING 1
  )
  SELECT COUNT(*) FROM added$q$),

-- 4. the request path (PostgREST's inner SELECT; app file:line)
(401, 'req:C1 votes (official page)', '4', 'apps/civitics/app/api/graph/connections/route.ts:288', '{custom,generic}', 'custom', :'RQ', 'public.connection_type[], uuid', '{vote5}, {ox}', NULL, NULL,
 $q$SELECT * FROM public.entity_connections WHERE connection_type = ANY($1) AND (from_id = $2 OR to_id = $2)
     AND (connection_type NOT IN ('vote_yes','vote_no') OR evidence_source IS NULL OR evidence_source <> 'votes' OR strength >= 0.5)
   ORDER BY occurred_at DESC NULLS LAST LIMIT 50$q$),
(402, 'req:C2 oversight types incl co_sponsorship (official page)', '4', 'apps/civitics/app/api/graph/connections/route.ts:329', '{custom,generic}', 'custom', :'RQ', 'public.connection_type[], uuid', '{over5}, {ox}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE connection_type = ANY($1) AND (from_id = $2 OR to_id = $2) AND ' || :'W' || ' ORDER BY amount_cents DESC NULLS LAST LIMIT 500'),
(403, 'req:C2 at a cosponsored bill', '4', 'apps/civitics/app/api/graph/connections/route.ts:329', '{custom,generic}', 'custom', :'RQ', 'public.connection_type[], uuid', '{over5}, {px}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE connection_type = ANY($1) AND (from_id = $2 OR to_id = $2) AND ' || :'W' || ' ORDER BY amount_cents DESC NULLS LAST LIMIT 500'),
(404, 'req:C2 at a median member', '4', 'apps/civitics/app/api/graph/connections/route.ts:329', '{custom,generic}', 'custom', :'RQ', 'public.connection_type[], uuid', '{over5}, {oy}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE connection_type = ANY($1) AND (from_id = $2 OR to_id = $2) AND ' || :'W' || ' ORDER BY amount_cents DESC NULLS LAST LIMIT 500'),
(405, 'req:C3 investigation', '4', 'apps/civitics/app/api/graph/connections/route.ts:347', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 $q$SELECT * FROM public.entity_connections WHERE evidence_source = 'investigation' AND (from_id = $1 OR to_id = $1) LIMIT 500$q$),
(406, 'req:C4 donation', '4', 'apps/civitics/app/api/graph/connections/route.ts:477', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 $q$SELECT * FROM public.entity_connections WHERE connection_type = 'donation' AND (from_id = $1 OR to_id = $1) ORDER BY amount_cents DESC NULLS LAST LIMIT 500$q$),
(407, 'req:C5 opposition', '4', 'apps/civitics/app/api/graph/connections/route.ts:491', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 $q$SELECT * FROM public.entity_connections WHERE connection_type = 'opposition' AND (from_id = $1 OR to_id = $1) ORDER BY amount_cents DESC NULLS LAST LIMIT 500$q$),
(408, 'req:C6 depth-2 from', '4', 'apps/civitics/app/api/graph/connections/route.ts:593', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{ids50}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = ANY($1) ORDER BY id LIMIT 1000'),
(409, 'req:C7 depth-2 to', '4', 'apps/civitics/app/api/graph/connections/route.ts:600', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{ids50}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE ' || :'W' || ' AND to_id = ANY($1) ORDER BY id LIMIT 1000'),
(410, 'req:C8 estimated count', '4', 'apps/civitics/app/api/graph/connections/route.ts:665', '{plain}', 'plain', :'RQ', NULL, NULL, NULL, NULL,
 'SELECT * FROM public.entity_connections'),
(411, 'req:C9 fallback from_type official', '4', 'apps/civitics/app/api/graph/connections/route.ts:693', '{plain}', 'plain', :'RQ', NULL, NULL, NULL, NULL,
 'SELECT from_id FROM public.entity_connections WHERE ' || :'W' || ' AND from_type = ''official'' LIMIT 1000'),
(412, 'req:C10 fallback to_type official', '4', 'apps/civitics/app/api/graph/connections/route.ts:694', '{plain}', 'plain', :'RQ', NULL, NULL, NULL, NULL,
 'SELECT to_id FROM public.entity_connections WHERE ' || :'W' || ' AND to_type = ''official'' LIMIT 1000'),
(413, 'req:C11 top-10 from', '4', 'apps/civitics/app/api/graph/connections/route.ts:728', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{top10}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = ANY($1) ORDER BY id LIMIT 1000'),
(414, 'req:C12 top-10 to', '4', 'apps/civitics/app/api/graph/connections/route.ts:732', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{top10}', NULL, NULL,
 'SELECT * FROM public.entity_connections WHERE ' || :'W' || ' AND to_id = ANY($1) ORDER BY id LIMIT 1000'),
(415, 'req:A1 agency graph', '4', 'apps/civitics/app/agencies/[slug]/components/AgencyGraph.tsx:88', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ag}', NULL, NULL,
 'SELECT id, from_type, from_id, to_type, to_id, connection_type, strength, amount_cents, occurred_at, metadata FROM public.entity_connections WHERE ' || :'W' || ' AND (from_id = $1 OR to_id = $1) LIMIT 200'),
(416, 'req:S1 agency staffing fallback', '4', 'apps/civitics/app/api/graph/agency-staffing/route.ts:76', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{ag100}', NULL, NULL,
 'SELECT id, to_id FROM public.entity_connections WHERE ' || :'W' || ' AND connection_type = ''appointment'' AND to_type = ''agency'' AND to_id = ANY($1) ORDER BY id LIMIT 1000'),
(417, 'req:D1 individual donors', '4', 'apps/civitics/app/api/graph/individual-donors/route.ts:66', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 $q$SELECT from_id, amount_cents FROM public.entity_connections WHERE to_id = $1 AND connection_type = 'donation' AND from_type = 'financial_entity' ORDER BY amount_cents DESC NULLS LAST LIMIT 1000$q$),
(418, 'req:T1 leadership tenure', '4', 'apps/civitics/app/api/graph/leadership-tenure/route.ts:69', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ag}', NULL, NULL,
 'SELECT from_id, metadata FROM public.entity_connections WHERE ' || :'W' || ' AND connection_type = ''appointment'' AND from_type = ''official'' AND to_type = ''agency'' AND to_id = $1 LIMIT 500'),
(419, 'req:G1/G3 group donations', '4', 'apps/civitics/app/api/graph/group/route.ts:857', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{pac200}', NULL, NULL,
 $q$SELECT id, to_id, amount_cents FROM public.entity_connections WHERE connection_type = 'donation' AND from_type = 'financial_entity' AND from_id = ANY($1) AND to_type = 'official' ORDER BY id LIMIT 1000$q$),
(420, 'req:G2 group oversight', '4', 'apps/civitics/app/api/graph/group/route.ts:1086', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{ag100}', NULL, NULL,
 $q$SELECT from_id, strength FROM public.entity_connections WHERE connection_type = 'oversight' AND to_type = 'agency' AND to_id = ANY($1) LIMIT 1000$q$),
(421, 'req:G4 group contracts', '4', 'apps/civitics/app/api/graph/group/route.ts:1311', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{fin200}', NULL, NULL,
 $q$SELECT id, from_id, amount_cents FROM public.entity_connections WHERE connection_type = 'contract_award' AND from_type = 'agency' AND to_type = 'financial_entity' AND to_id = ANY($1) ORDER BY id LIMIT 1000$q$),
(422, 'req:Q1 search from', '4', 'apps/civitics/app/api/graph/search/route.ts:162', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{all80}', NULL, NULL,
 'SELECT from_id FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = ANY($1) LIMIT 1000'),
(423, 'req:Q2 search to', '4', 'apps/civitics/app/api/graph/search/route.ts:163', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{all80}', NULL, NULL,
 'SELECT to_id FROM public.entity_connections WHERE ' || :'W' || ' AND to_id = ANY($1) LIMIT 1000'),
(424, 'req:N1 snapshot force, focused', '4', 'apps/civitics/app/api/graph/snapshot/route.ts:328', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 'SELECT id, from_id, from_type, to_id, to_type, connection_type, strength, amount_cents FROM public.entity_connections WHERE ' || :'W' || ' AND (from_id = $1 OR to_id = $1) ORDER BY strength DESC LIMIT 100'),
(425, 'req:N1 snapshot force, table-wide', '4', 'apps/civitics/app/api/graph/snapshot/route.ts:328', '{plain}', 'plain', :'RQ', NULL, NULL, NULL, NULL,
 'SELECT id, from_id, from_type, to_id, to_type, connection_type, strength, amount_cents FROM public.entity_connections WHERE ' || :'W' || ' ORDER BY strength DESC LIMIT 100'),
(426, 'req:N2 snapshot depth-2 from', '4', 'apps/civitics/app/api/graph/snapshot/route.ts:355', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{nb20}', NULL, NULL,
 'SELECT id, from_id, from_type, to_id, to_type, connection_type, strength, amount_cents FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = ANY($1) LIMIT 50'),
(427, 'req:N3 snapshot depth-2 to', '4', 'apps/civitics/app/api/graph/snapshot/route.ts:362', '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{nb20}', NULL, NULL,
 'SELECT id, from_id, from_type, to_id, to_type, connection_type, strength, amount_cents FROM public.entity_connections WHERE ' || :'W' || ' AND to_id = ANY($1) LIMIT 50'),
(428, 'req:N4 snapshot sunburst', '4', 'apps/civitics/app/api/graph/snapshot/route.ts:780', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 'SELECT connection_type, to_id FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = $1 LIMIT 100'),
(429, 'req:B1 sunburst votes ring', '4', 'apps/civitics/app/api/graph/sunburst/route.ts:448', '{custom,generic}', 'custom', :'RQ', 'uuid, public.connection_type[]', '{ox}, {vote5}', NULL, NULL,
 'SELECT connection_type, to_id, strength FROM public.entity_connections WHERE from_id = $1 AND connection_type = ANY($2) LIMIT 200'),
(430, 'req:B2 sunburst connection_types ring', '4', 'apps/civitics/app/api/graph/sunburst/route.ts:510', '{custom,generic}', 'custom', :'RQ', 'uuid', '{ox}', NULL, NULL,
 'SELECT connection_type, to_id, strength, amount_cents FROM public.entity_connections WHERE ' || :'W' || ' AND from_id = $1 LIMIT 200'),
(431, 'req:R3 find_entity_path first hop (side a)', '4', '20261201000000_fix1477_withheld_edges_sql_readers.sql:88 (route: apps/civitics/app/api/graph/pathfinder/route.ts:25)', '{custom,generic}', 'custom+generic', :'RQ', 'int', '0', NULL, NULL,
 $q$INSERT INTO _fix693_bbfs (side, node_id, node_type, prev_id, via_type, depth)
     SELECT DISTINCT ON (n.node_id) 'a', n.node_id, n.node_type, n.prev_id, n.via_type, $1 + 1
     FROM (
       SELECT ec.to_id AS node_id, ec.to_type AS node_type,
              f.node_id AS prev_id, ec.connection_type AS via_type
       FROM _fix693_bbfs f
       JOIN public.entity_connections ec ON ec.from_id = f.node_id
       WHERE f.side = 'a' AND f.depth = $1
         AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
       UNION ALL
       SELECT ec.from_id, ec.from_type, f.node_id, ec.connection_type
       FROM _fix693_bbfs f
       JOIN public.entity_connections ec ON ec.to_id = f.node_id
       WHERE f.side = 'a' AND f.depth = $1
         AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
     ) n
     ON CONFLICT (side, node_id) DO NOTHING$q$),

-- 5. other routines' statements (plpgsql, hand-copied; :line is the routine's CREATE)
(501, 'arm:appointments delete', '5', '20260713000000_fix808_scope_appointment_delete.sql:33', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type = 'appointment' AND entity_connections.evidence_source = 'career_history'$q$),
(502, 'arm:gifts delete', '5', '20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:116', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type = 'gift_received' AND entity_connections.evidence_source = 'financial_relationships'$q$),
(503, 'arm:holds delete', '5', '20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:170', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type = 'holds_position' AND entity_connections.evidence_source = 'financial_relationships'$q$),
(504, 'arm:lobbying delete', '5', '20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:62', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type = 'lobbying' AND entity_connections.evidence_source = 'financial_relationships'$q$),
(505, 'arm:oversight delete', '5', '20260905000000_fix1136_ec_arm_delete_scopes.sql:185', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type = 'oversight' AND entity_connections.evidence_source = 'agency_oversight'$q$),
(506, 'arm:external delete', '5', '20260523000000_entity_connections_autovacuum_tuning.sql:470', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE evidence_source = 'external_relationships'$q$),
(507, 'arm:investigation delete', '5', '20260614020000_rebuild_entity_connections_investigation.sql:25', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE evidence_source = 'investigation'$q$),
(508, 'arm:donations_full delete', '5', '20260905000000_fix1136_ec_arm_delete_scopes.sql:231', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE entity_connections.connection_type IN ('donation', 'opposition') AND entity_connections.evidence_source = 'financial_relationships'$q$),
(509, 'arm:donations (legacy) delete', '5', '20260903010000_fix983_fr_watermark_horizon.sql:2230', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections ec USING _dirty_from_ids d WHERE ec.connection_type IN ('donation', 'opposition') AND ec.from_type = d.from_type AND ec.from_id = d.from_id$q$),
(510, 'arm:contracts delete', '5', '20261122001000_fix1439_ec_contracts_arm_merge.sql:98', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH gone AS (DELETE FROM public.entity_connections ec WHERE ec.connection_type = 'contract_award' AND ec.evidence_source = 'financial_relationships'
     AND NOT EXISTS (SELECT 1 FROM _ec_contracts_set s WHERE s.from_type = ec.from_type AND s.from_id = ec.from_id AND s.to_type = ec.to_type AND s.to_id = ec.to_id)
   RETURNING 1) SELECT COUNT(*) FROM gone$q$),
(511, 'arm:contracts update', '5', '20261122001000_fix1439_ec_contracts_arm_merge.sql:98', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH changed AS (UPDATE public.entity_connections ec SET strength = s.strength, amount_cents = s.amount_cents, occurred_at = s.occurred_at,
     ended_at = s.ended_at, evidence_count = s.evidence_count, evidence_ids = s.evidence_ids, derived_at = NOW()
     FROM _ec_contracts_set s WHERE ec.connection_type = 'contract_award' AND ec.evidence_source = 'financial_relationships'
       AND s.from_type = ec.from_type AND s.from_id = ec.from_id AND s.to_type = ec.to_type AND s.to_id = ec.to_id
       AND (ec.strength IS DISTINCT FROM s.strength OR ec.amount_cents IS DISTINCT FROM s.amount_cents OR ec.occurred_at IS DISTINCT FROM s.occurred_at
         OR ec.ended_at IS DISTINCT FROM s.ended_at OR ec.evidence_count IS DISTINCT FROM s.evidence_count OR ec.evidence_ids IS DISTINCT FROM s.evidence_ids)
   RETURNING 1) SELECT COUNT(*) FROM changed$q$),
(512, 'arm:contracts insert', '5', '20261122001000_fix1439_ec_contracts_arm_merge.sql:98', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH added AS (INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, strength, amount_cents, occurred_at, ended_at, evidence_count, evidence_source, evidence_ids)
     SELECT s.from_type, s.from_id, s.to_type, s.to_id, 'contract_award'::public.connection_type, s.strength, s.amount_cents, s.occurred_at, s.ended_at, s.evidence_count, 'financial_relationships', s.evidence_ids
       FROM _ec_contracts_set s WHERE NOT EXISTS (SELECT 1 FROM public.entity_connections ec WHERE ec.from_type = s.from_type AND ec.from_id = s.from_id
         AND ec.to_type = s.to_type AND ec.to_id = s.to_id AND ec.connection_type = 'contract_award' AND ec.evidence_source = 'financial_relationships')
   RETURNING 1) SELECT COUNT(*) FROM added$q$),
(513, 'arm:votes delete', '5', '20261126006000_fix1422_vote_edge_stale_pairs.sql:148', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections ec USING _dirty_vote_keys d WHERE ec.connection_type IN ('vote_yes', 'vote_no', 'vote_abstain')
   AND ec.from_type = 'official' AND ec.from_id = d.official_id AND ec.to_type = 'proposal' AND ec.to_id = d.bill_proposal_id$q$),
(514, 'arm:donations full window delete', '5', '20260705000400_fix747_opposition_derivation.sql:47', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{lo}, {hi}', NULL, NULL,
 $q$DELETE FROM public.entity_connections ec WHERE ec.connection_type IN ('donation', 'opposition') AND ec.from_id >= $1 AND ($2 IS NULL OR ec.from_id < $2)$q$),
(515, 'arm:donations incr window delete', '5', '20261122000000_fix1441_ec_donations_incr_window_merge.sql:109', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{lo}, {hi}', NULL, NULL,
 $q$WITH gone AS (DELETE FROM public.entity_connections ec USING public.ec_donations_incr_dirty d
    WHERE ec.connection_type IN ('donation', 'opposition') AND ec.from_type = d.from_type AND ec.from_id = d.from_id
      AND d.from_id >= $1 AND ($2 IS NULL OR d.from_id < $2)
      AND NOT EXISTS (SELECT 1 FROM _ec_donations_window_set s WHERE s.from_type = ec.from_type AND s.from_id = ec.from_id
        AND s.to_type = ec.to_type AND s.to_id = ec.to_id AND s.connection_type = ec.connection_type)
   RETURNING 1) SELECT COUNT(*) FROM gone$q$),
(516, 'arm:donations incr window update', '5', '20261122000000_fix1441_ec_donations_incr_window_merge.sql:109', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH changed AS (UPDATE public.entity_connections ec SET strength = s.strength, amount_cents = s.amount_cents, occurred_at = s.occurred_at, ended_at = s.ended_at,
     evidence_count = s.evidence_count, evidence_source = s.evidence_source, evidence_ids = s.evidence_ids, derived_at = now()
     FROM _ec_donations_window_set s WHERE ec.from_type = s.from_type AND ec.from_id = s.from_id AND ec.to_type = s.to_type AND ec.to_id = s.to_id
       AND ec.connection_type = s.connection_type
       AND (ec.strength IS DISTINCT FROM s.strength OR ec.amount_cents IS DISTINCT FROM s.amount_cents OR ec.occurred_at IS DISTINCT FROM s.occurred_at
         OR ec.ended_at IS DISTINCT FROM s.ended_at OR ec.evidence_count IS DISTINCT FROM s.evidence_count
         OR ec.evidence_source IS DISTINCT FROM s.evidence_source OR ec.evidence_ids IS DISTINCT FROM s.evidence_ids)
   RETURNING 1) SELECT COUNT(*) FROM changed$q$),
(517, 'arm:donations incr window insert', '5', '20261122000000_fix1441_ec_donations_incr_window_merge.sql:109', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$WITH added AS (INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, strength, amount_cents, occurred_at, ended_at, evidence_count, evidence_source, evidence_ids)
     SELECT s.from_type, s.from_id, s.to_type, s.to_id, s.connection_type, s.strength, s.amount_cents, s.occurred_at, s.ended_at, s.evidence_count, s.evidence_source, s.evidence_ids
       FROM _ec_donations_window_set s WHERE NOT EXISTS (SELECT 1 FROM public.entity_connections ec WHERE ec.from_type = s.from_type AND ec.from_id = s.from_id
         AND ec.to_type = s.to_type AND ec.to_id = s.to_id AND ec.connection_type = s.connection_type)
   RETURNING 1) SELECT COUNT(*) FROM added$q$),
(518, 'repair:donors delete', '5', '20261003020000_fix1211_scoped_donation_edge_rebuild.sql:44', '{custom,generic}', 'custom', :'CR', 'uuid[]', '{don100}', NULL, NULL,
 $q$WITH del AS (DELETE FROM public.entity_connections ec WHERE ec.from_type = 'financial_entity' AND ec.from_id = ANY ($1)
     AND ec.connection_type IN ('donation', 'opposition') AND ec.evidence_source = 'financial_relationships' RETURNING ec.connection_type)
   SELECT count(*) FILTER (WHERE d.connection_type = 'donation'), count(*) FILTER (WHERE d.connection_type = 'opposition') FROM del d$q$),
(519, 'staffing:rebuild agencies', '5', '20260715020000_fix778_materialize_agency_staffing_rollup.sql:67', '{custom,generic}', 'custom', 'work_mem=128MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1', 'uuid[]', '{ag100}', NULL, NULL,
 $q$WITH appt AS (SELECT ec.to_id AS agency_id, COUNT(*)::bigint AS cnt FROM public.entity_connections ec
     WHERE ec.connection_type = 'appointment' AND ec.to_type = 'agency' AND ec.to_id = ANY ($1) GROUP BY ec.to_id),
   spend AS (SELECT fr.from_id AS agency_id,
       (SUM(fr.amount_cents) FILTER (WHERE fr.relationship_type = 'contract'))::bigint AS contract_cents,
       (SUM(fr.amount_cents) FILTER (WHERE fr.relationship_type = 'grant'))::bigint AS grant_cents
     FROM public.financial_relationships fr WHERE fr.from_type = 'agency' AND fr.relationship_type IN ('contract', 'grant') AND fr.from_id = ANY ($1) GROUP BY fr.from_id),
   ins AS (INSERT INTO public.agency_staffing_rollup (agency_id, appointment_count, contract_cents, grant_cents, updated_at)
     SELECT a.id, COALESCE(appt.cnt, 0), COALESCE(spend.contract_cents, 0), COALESCE(spend.grant_cents, 0), now()
       FROM public.agencies a LEFT JOIN appt ON appt.agency_id = a.id LEFT JOIN spend ON spend.agency_id = a.id WHERE a.id = ANY ($1) RETURNING 1)
   SELECT COUNT(*) FROM ins$q$),
(520, 'staffing:dirty agencies', '5', '20261003030000_fix1194_p1a_box_backoff_gates.sql:1280', '{custom,generic}', 'custom', 'work_mem=128MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1', 'timestamptz, timestamptz', '{since}, {until}', NULL, NULL,
 $q$SELECT array_agg(DISTINCT ec.to_id) FROM public.entity_connections ec WHERE ec.connection_type = 'appointment' AND ec.to_type = 'agency' AND ec.derived_at > $1 AND ec.derived_at <= $2$q$),
(521, 'group donor rollup base', '5', '20261013010000_fix1296_group_donor_work_mem_64mb.sql:43', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$SELECT ec.to_id AS official_id, ec.from_id AS donor_id, ec.amount_cents, fe.display_name AS donor_name, fe.entity_type AS donor_entity_type
   FROM public.entity_connections ec JOIN public.financial_entities fe ON fe.id = ec.from_id
  WHERE ec.connection_type = 'donation' AND ec.to_type = 'official' AND ec.from_type = 'financial_entity'
    AND fe.entity_type <> 'individual' AND fe.display_name NOT ILIKE '%PAC/Committee%'$q$),
(522, 'reconcile donation edge orphans', '5', '20261010020000_fix1295_work_mem_m3.sql:370', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connections ec WHERE ec.connection_type = 'donation' AND NOT EXISTS (SELECT 1 FROM public.financial_relationships fr
   WHERE fr.from_type = ec.from_type AND fr.from_id = ec.from_id AND fr.to_type = ec.to_type AND fr.to_id = ec.to_id AND fr.relationship_type IN ('donation', 'ie_support'))$q$),
(523, 'reconcile stats orphans', '5', '20261010020000_fix1295_work_mem_m3.sql:700', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$DELETE FROM public.entity_connection_stats_mv s WHERE NOT EXISTS (SELECT 1 FROM public.entity_connections ec WHERE ec.from_id = s.entity_id)
   AND NOT EXISTS (SELECT 1 FROM public.entity_connections ec WHERE ec.to_id = s.entity_id)$q$),
(524, 'promote: delete from-dupes', '5', '20261126005000_fix1427_promote_moves_data_flags.sql:58', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{oy}, {cand}', NULL, NULL,
 $q$DELETE FROM public.entity_connections e USING public.entity_connections c WHERE e.from_type = 'official' AND e.from_id = $1
   AND c.from_type = e.from_type AND c.from_id = $2 AND c.to_type = e.to_type AND c.to_id IS NOT DISTINCT FROM e.to_id AND c.connection_type = e.connection_type$q$),
(525, 'promote: move from_id', '5', '20261126005000_fix1427_promote_moves_data_flags.sql:58', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{oy}, {cand}', NULL, NULL,
 $q$UPDATE public.entity_connections SET from_id = $2 WHERE from_type = 'official' AND from_id = $1$q$),
(526, 'promote: delete to-dupes', '5', '20261126005000_fix1427_promote_moves_data_flags.sql:58', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{oy}, {cand}', NULL, NULL,
 $q$DELETE FROM public.entity_connections e USING public.entity_connections c WHERE e.to_type = 'official' AND e.to_id = $1
   AND c.from_type = e.from_type AND c.from_id IS NOT DISTINCT FROM e.from_id AND c.to_type = e.to_type AND c.to_id = $2 AND c.connection_type = e.connection_type$q$),
(527, 'promote: move to_id', '5', '20261126005000_fix1427_promote_moves_data_flags.sql:58', '{custom,generic}', 'custom', :'CR', 'uuid, uuid', '{oy}, {cand}', NULL, NULL,
 $q$UPDATE public.entity_connections SET to_id = $2 WHERE to_type = 'official' AND to_id = $1$q$),
(528, 'reject/unpromote evidence edge', '5', '20260614010000_investigation_promotion.sql:268,305', '{custom,generic}', 'custom', :'RQ', 'uuid', '{card}', NULL, NULL,
 $q$DELETE FROM public.entity_connections WHERE evidence_source = 'investigation' AND evidence_ids @> ARRAY[$1]$q$),
(529, 'stats arm fingerprint', '5', '20260828040000_fix1117b_arm_gate_disable_escape.sql:48', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 'SELECT count(*), max(derived_at) FROM public.entity_connections'),
(530, 'connection type counts: exact fallback', '3', '20261108002000_fix1376_platform_counts_estimated_four_tables_connection_type_mcv.sql:93', '{plain}', 'plain', :'CR', NULL, NULL, NULL, NULL,
 $q$SELECT connection_type, COUNT(*)::BIGINT, NOW(), 'exact' FROM public.entity_connections GROUP BY connection_type$q$);

-- The SQL-language readers, from their live bodies: parameters by name → $n,
-- the function's own SET clauses (proconfig) added to the role's GUCs.
CREATE FUNCTION pg_temp.f1458_params(p_src text, p_names text[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := p_src;
BEGIN
  FOR i IN 1 .. COALESCE(cardinality(p_names), 0) LOOP
    v := regexp_replace(v, '\m' || p_names[i] || '\M', '$' || i, 'g');
  END LOOP;
  RETURN regexp_replace(v, ';\s*$', '');
END $f$;

INSERT INTO _f1458_readers (ord, id, grp, src, forms, judged, gucs, ptypes, args, sql)
SELECT x.ord, x.id, x.grp, x.src, x.forms, x.judged,
       x.gucs || COALESCE(';' || (SELECT string_agg(c, ';') FROM unnest(p.proconfig) c), ''),
       x.ptypes, x.args,
       pg_temp.f1458_params(p.prosrc, x.pnames)
  FROM (VALUES
    (201, 'stats:window', '2', '20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql:107', 'rebuild_entity_connection_stats_window',
       '{custom,generic}'::text[], 'generic', :'CR', 'uuid, uuid', '{lo}, {hi}', '{p_lo,p_hi}'::text[]),
    (301, 'type counts: get_connection_type_counts', '3', '20260524100000_fix_a_connection_type_counts_rpc_uses_mv.sql:24', 'get_connection_type_counts',
       '{plain}', 'plain', :'RQ', NULL, NULL, '{}'),
    (432, 'req:R1 get_top_connected_officials', '4', '20260603000001_top_connected_officials_rpc.sql:14 (route: connections/route.ts:684)', 'get_top_connected_officials',
       '{custom,generic}', 'custom', :'RQ', 'integer', '{n10}', '{p_limit}'),
    (433, 'req:R2 get_group_connections', '4', '20261201000000_fix1477_withheld_edges_sql_readers.sql:257 (route: sunburst/route.ts:210)', 'get_group_connections',
       '{custom,generic}', 'custom', :'RQ', 'uuid[], integer', '{sen100}, {n500}', '{p_member_ids,p_limit}'),
    (434, 'req:R4 check_senate_reference_cohort', '4', '20260822100000_fix1093_1094_selftest_readers.sql:48 (route: claude/status/_lib/sections.ts:1002)', 'check_senate_reference_cohort',
       '{custom,generic}', 'generic', :'RQ', 'integer', '{n10}', '{p_min_edges}'),
    (435, 'req:R5 official_is_content_bearing', '4', '20260627001100_fix683_content_bearing_predicates.sql:35 (route: officials/_lib/get-official-content.ts:25)', 'official_is_content_bearing',
       '{custom,generic}', 'generic', :'RQ', 'uuid', '{ox}', '{p_id}'),
    (436, 'req:R6 get_cohort_top_donors', '4', '20260927020000_fix918_primary_industry_tag.sql:2269 (route: group/route.ts:687)', 'get_cohort_top_donors',
       '{custom,generic}', 'generic', :'RQ', 'uuid[], integer', '{coh50}, {n25}', '{p_official_ids,p_limit}'),
    (437, 'req:R7 get_agency_page_live', '4', '20260627001000_fix681_agency_gb_page_cache.sql:77 (route: institutions/[id]/page.tsx:359)', 'get_agency_page_live',
       '{custom,generic}', 'generic', :'RQ', 'uuid', '{ag}', '{p_id}'),
    (531, 'get_connection_counts (no app caller)', '5', '20260422000008_restore_chord_treemap_rpcs.sql:79', 'get_connection_counts',
       '{custom,generic}', 'custom', :'RQ', 'uuid[]', '{all80}', '{entity_ids}'),
    (532, 'get_quality_counts (no app caller)', '5', '20260523020000_get_quality_counts.sql:16', 'get_quality_counts',
       '{plain}', 'plain', :'RQ', NULL, NULL, '{}'),
    (533, 'search index: entity_search_conn_window', '5', '20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql:195', 'entity_search_conn_window',
       '{custom,generic}', 'generic', :'CR', 'uuid, uuid', '{lo}, {hi}', '{p_lo,p_hi}')
  ) AS x(ord, id, grp, src, fn, forms, judged, gucs, ptypes, args, pnames)
  JOIN pg_proc p ON p.proname = x.fn AND p.pronamespace = 'public'::regnamespace;

SELECT count(*) AS readers, count(*) FILTER (WHERE 'custom' = ANY (forms)) AS parameterised FROM _f1458_readers;

-- ── 7. The states ────────────────────────────────────────────────────────────
SELECT pg_temp.f1458_explain('C0');

-- `\set dry 1` before `\i`-ing this file stops here: every reader EXPLAINed
-- once on the clone as it stands, then rolled back.
\if :{?dry}
  SELECT id, form, shape FROM _f1458_plans ORDER BY id, form;
  ROLLBACK;
  \quit
\endif

-- F: the fill, merged with no ANALYZE.
SELECT pg_temp.f1458_mark('F:merge:start');
SELECT * FROM pg_temp.f1458_arm_noanalyze();
SELECT pg_temp.f1458_mark('F:merge:end');
SELECT pg_temp.f1458_snap('F-s1');
SELECT pg_temp.f1458_explain('F-s1');

-- P: three ANALYZEs, no write between (M3 runs 1–3; the noise control).
SELECT pg_temp.f1458_mark('a1:start');
ANALYZE VERBOSE public.entity_connections;
SELECT pg_temp.f1458_mark('a1:end');
SELECT pg_temp.f1458_snap('P1');
SELECT pg_temp.f1458_explain('P1');
SELECT pg_temp.f1458_explain('P1b');

SELECT pg_temp.f1458_mark('a2:start');
ANALYZE VERBOSE public.entity_connections;
SELECT pg_temp.f1458_mark('a2:end');
SELECT pg_temp.f1458_snap('P2');
SELECT pg_temp.f1458_explain('P2');

SELECT pg_temp.f1458_mark('a3:start');
ANALYZE VERBOSE public.entity_connections;
SELECT pg_temp.f1458_mark('a3:end');
SELECT pg_temp.f1458_snap('P3');
SELECT pg_temp.f1458_explain('P3');
-- P's re-sample set: P1–P3 and nine more.
SELECT pg_temp.f1458_resample('P', 4, 12);

-- N = 1
INSERT INTO public.proposal_cosponsors (proposal_id, official_id, is_original_cosponsor, date_added, source)
SELECT proposal_id, official_id, orig, date_added, 'fix1458-measure' FROM _f1458_cand WHERE s > :p_plant AND s <= :p_plant + 1;
SELECT pg_temp.f1458_snap('N1-pre');
SELECT pg_temp.f1458_mark('N1:merge:start');
SELECT * FROM pg_temp.f1458_arm_noanalyze();
SELECT pg_temp.f1458_mark('N1:merge:end');
SELECT pg_temp.f1458_snap('N1-s1');
SELECT pg_temp.f1458_explain('N1-s1');
SELECT pg_temp.f1458_mark('aN1:start');
ANALYZE public.entity_connections;
SELECT pg_temp.f1458_mark('aN1:end');
SELECT pg_temp.f1458_snap('N1-s2');
SELECT pg_temp.f1458_explain('N1-s2');
SELECT pg_temp.f1458_resample('N1', 3, 12);

-- N = 2,600 (a 15-minute bill-details walker run)
INSERT INTO public.proposal_cosponsors (proposal_id, official_id, is_original_cosponsor, date_added, source)
SELECT proposal_id, official_id, orig, date_added, 'fix1458-measure' FROM _f1458_cand WHERE s > :p_plant + 1 AND s <= :p_plant + 2601;
SELECT pg_temp.f1458_snap('N2600-pre');
SELECT pg_temp.f1458_mark('N2600:merge:start');
SELECT * FROM pg_temp.f1458_arm_noanalyze();
SELECT pg_temp.f1458_mark('N2600:merge:end');
SELECT pg_temp.f1458_snap('N2600-s1');
SELECT pg_temp.f1458_explain('N2600-s1');
SELECT pg_temp.f1458_mark('aN2600:start');
ANALYZE public.entity_connections;
SELECT pg_temp.f1458_mark('aN2600:end');
SELECT pg_temp.f1458_snap('N2600-s2');
SELECT pg_temp.f1458_explain('N2600-s2');
SELECT pg_temp.f1458_resample('N2600', 3, 12);

-- N = 25,000 (ten walker runs)
INSERT INTO public.proposal_cosponsors (proposal_id, official_id, is_original_cosponsor, date_added, source)
SELECT proposal_id, official_id, orig, date_added, 'fix1458-measure' FROM _f1458_cand WHERE s > :p_plant + 2601 AND s <= :p_plant + 27601;
SELECT pg_temp.f1458_snap('N25000-pre');
SELECT pg_temp.f1458_mark('N25000:merge:start');
SELECT * FROM pg_temp.f1458_arm_noanalyze();
SELECT pg_temp.f1458_mark('N25000:merge:end');
SELECT pg_temp.f1458_snap('N25000-s1');
SELECT pg_temp.f1458_explain('N25000-s1');
SELECT pg_temp.f1458_mark('a4:start');
ANALYZE VERBOSE public.entity_connections;
SELECT pg_temp.f1458_mark('a4:end');
SELECT pg_temp.f1458_snap('N25000-s2');
SELECT pg_temp.f1458_explain('N25000-s2');
SELECT pg_temp.f1458_resample('N25000', 3, 12);

-- ── 8. Results ───────────────────────────────────────────────────────────────
\pset pager off
\pset format aligned

\echo '== R1 snapshots'
SELECT state, to_char(at, 'HH24:MI:SS.MS') AS at, reltuples::bigint AS reltuples, relpages, relallvisible,
       xact_ins, xact_upd, xact_del, cosp_edges, round(cosp_mcv_freq::numeric, 6) AS cosp_mcv_freq,
       cosp_estimate, left(pg_statistic_md5, 8) AS stat_md5
  FROM _f1458_snap ORDER BY ord;

\echo '== R2 timings and blocks (M3; the merges and the plant)'
SELECT split_part(s.label, ':start', 1) AS step,
       round(extract(epoch FROM e.at - s.at)::numeric, 3) AS seconds,
       e.fetched - s.fetched AS blocks_fetched, e.hit - s.hit AS blocks_hit,
       (e.fetched - s.fetched) - (e.hit - s.hit) AS blocks_read
  FROM _f1458_mark s JOIN _f1458_mark e ON e.label = replace(s.label, ':start', ':end')
 WHERE s.label LIKE '%:start' ORDER BY s.at;

-- The comparisons. A4's rule reads N1 / N2600 / N25000 (s1 against s2) and F;
-- stable is the same state twice; noise is a re-sample with no write between;
-- w<n> is the write alone (the last analyzed state against s1).
CREATE TEMP TABLE _f1458_cmp (o int, k text, a text, b text);
INSERT INTO _f1458_cmp VALUES
  (1, 'stable', 'P1', 'P1b'), (2, 'F', 'F-s1', 'P1'), (3, 'noise12', 'P1', 'P2'), (4, 'noise23', 'P2', 'P3'),
  (5, 'N1', 'N1-s1', 'N1-s2'), (6, 'N2600', 'N2600-s1', 'N2600-s2'), (7, 'N25000', 'N25000-s1', 'N25000-s2'),
  (8, 'w1', 'P-r12', 'N1-s1'), (9, 'w2600', 'N1-r12', 'N2600-s1'), (10, 'w25000', 'N2600-r12', 'N25000-s1');

\echo '== R3 the shape matrix (= equal, ≠ differs; * the judged form)'
WITH f AS (
  SELECT r.ord, r.id, r.grp, r.judged, u.form,
         (u.form = r.judged OR r.judged = 'custom+generic') AS is_judged
    FROM _f1458_readers r CROSS JOIN unnest(r.forms) AS u(form)
)
SELECT f.grp, f.id, f.form || CASE WHEN f.is_judged THEN ' *' ELSE '' END AS form,
       string_agg(c.k || CASE WHEN pa.shape = pb.shape THEN ' =' ELSE ' ≠' END, '  ' ORDER BY c.o) AS comparisons
  FROM f CROSS JOIN _f1458_cmp c
  JOIN _f1458_plans pa ON pa.state = c.a AND pa.id = f.id AND pa.form = f.form
  JOIN _f1458_plans pb ON pb.state = c.b AND pb.id = f.id AND pb.form = f.form
 GROUP BY f.ord, f.grp, f.id, f.form, f.is_judged
 ORDER BY f.ord, f.is_judged DESC, f.form;

\echo '== R3b the count of differing pairs per comparison (judged forms / all forms)'
SELECT c.o, c.k,
       count(*) FILTER (WHERE pa.shape <> pb.shape AND (pa.form = r.judged OR r.judged = 'custom+generic')) AS judged_differ,
       count(*) FILTER (WHERE pa.shape <> pb.shape) AS any_form_differ,
       count(*) AS pairs
  FROM _f1458_cmp c
  JOIN _f1458_plans pa ON pa.state = c.a
  JOIN _f1458_plans pb ON pb.state = c.b AND pb.id = pa.id AND pb.form = pa.form
  JOIN _f1458_readers r ON r.id = pa.id
 GROUP BY c.o, c.k ORDER BY c.o;

-- The re-sample sets: P = P1–P3 and P-r4–P-r12 (no write between); N<n> =
-- N<n>-s2 and N<n>-r3–r12 (after the write).
CREATE TEMP TABLE _f1458_set AS
SELECT state, CASE WHEN state IN ('P1', 'P2', 'P3') OR state LIKE 'P-r%' THEN 'P'
                   ELSE split_part(state, '-', 1) END AS sset
  FROM (SELECT DISTINCT state FROM _f1458_plans) z
 WHERE state IN ('P1', 'P2', 'P3') OR state LIKE 'P-r%' OR state ~ '^N[0-9]+-(s2|r[0-9]+)$';

\echo '== R3c the re-sample test: shapes after the write that P''s twelve ANALYZEs never produce (* judged form)'
WITH f AS (
  SELECT r.ord, r.id, r.grp, u.form, (u.form = r.judged OR r.judged = 'custom+generic') AS is_judged
    FROM _f1458_readers r CROSS JOIN unnest(r.forms) AS u(form)
), pset AS (
  SELECT p.id, p.form, array_agg(DISTINCT p.shape) AS shapes
    FROM _f1458_plans p JOIN _f1458_set s ON s.state = p.state AND s.sset = 'P' GROUP BY p.id, p.form
), nset AS (
  SELECT s.sset, p.id, p.form, p.shape, count(*) AS n
    FROM _f1458_plans p JOIN _f1458_set s ON s.state = p.state AND s.sset <> 'P' GROUP BY s.sset, p.id, p.form, p.shape
), cell AS (
  SELECT f.ord, f.id, f.grp, f.form, f.is_judged, x.k,
         CASE
           WHEN x.k = 'F' THEN
             CASE WHEN (SELECT shape FROM _f1458_plans WHERE state = 'F-s1' AND id = f.id AND form = f.form) = ANY (ps.shapes) THEN 'in' ELSE 'NEW' END
           ELSE
             CASE WHEN (SELECT coalesce(sum(n), 0) FROM nset WHERE nset.sset = x.k AND nset.id = f.id AND nset.form = f.form AND NOT (nset.shape = ANY (ps.shapes))) = 0
                  THEN 'in' ELSE 'NEW ' || (SELECT sum(n) FROM nset WHERE nset.sset = x.k AND nset.id = f.id AND nset.form = f.form AND NOT (nset.shape = ANY (ps.shapes))) || '/10' END
         END AS v
    FROM f JOIN pset ps ON ps.id = f.id AND ps.form = f.form
    CROSS JOIN (VALUES (1, 'F'), (2, 'N1'), (3, 'N2600'), (4, 'N25000')) AS x(o, k)
)
SELECT c.grp, c.id, c.form || CASE WHEN c.is_judged THEN ' *' ELSE '' END AS form,
       (SELECT cardinality(shapes) FROM pset WHERE pset.id = c.id AND pset.form = c.form) AS p_shapes,
       string_agg(c.k || ' ' || c.v, '  ' ORDER BY CASE c.k WHEN 'F' THEN 1 WHEN 'N1' THEN 2 WHEN 'N2600' THEN 3 ELSE 4 END) AS after_write
  FROM cell c
 GROUP BY c.ord, c.grp, c.id, c.form, c.is_judged
HAVING bool_or(c.v <> 'in') OR (SELECT cardinality(shapes) FROM pset WHERE pset.id = c.id AND pset.form = c.form) > 1
 ORDER BY c.ord, c.is_judged DESC, c.form;

\echo '== R3d the readers whose every set is one shape and whose writes add none (count)'
WITH pset AS (
  SELECT p.id, p.form, count(DISTINCT p.shape) AS k
    FROM _f1458_plans p JOIN _f1458_set s ON s.state = p.state GROUP BY p.id, p.form)
SELECT count(*) FILTER (WHERE k = 1) AS one_shape_everywhere, count(*) AS reader_forms FROM pset;

\pset format unaligned
\pset tuples_only on
\echo '== R4 every differing pair of A4''s comparisons, and each NEW shape beside P''s, plans in full'
SELECT E'\n### ' || c.k || ' · ' || pa.id || ' · ' || pa.form || E'\n--- ' || c.a || E'\n' || pa.plan || '--- ' || c.b || E'\n' || pb.plan
  FROM _f1458_cmp c
  JOIN _f1458_plans pa ON pa.state = c.a
  JOIN _f1458_plans pb ON pb.state = c.b AND pb.id = pa.id AND pb.form = pa.form
 WHERE pa.shape <> pb.shape
 ORDER BY pa.id, pa.form, c.o;
WITH pset AS (
  SELECT p.id, p.form, array_agg(DISTINCT p.shape) AS shapes
    FROM _f1458_plans p JOIN _f1458_set s ON s.state = p.state AND s.sset = 'P' GROUP BY p.id, p.form
), novel AS (
  SELECT DISTINCT ON (s.sset, p.id, p.form, p.shape) s.sset, p.id, p.form, p.shape, p.state, p.plan
    FROM _f1458_plans p JOIN _f1458_set s ON s.state = p.state AND s.sset <> 'P'
    JOIN pset ps ON ps.id = p.id AND ps.form = p.form
   WHERE NOT (p.shape = ANY (ps.shapes))
   ORDER BY s.sset, p.id, p.form, p.shape, p.state
)
SELECT E'\n### NEW in ' || n.sset || ' · ' || n.id || ' · ' || n.form || ' (first at ' || n.state || E')\n' || n.plan
       || E'--- P1 (P''s set: ' || (SELECT cardinality(shapes) FROM pset WHERE pset.id = n.id AND pset.form = n.form) || E' shape(s))\n'
       || (SELECT plan FROM _f1458_plans WHERE state = 'P1' AND id = n.id AND form = n.form)
  FROM novel n ORDER BY n.id, n.form, n.sset;
\pset tuples_only off
\pset format aligned

\echo '== R2b ANALYZE public.entity_connections, every run: seconds and blocks'
SELECT CASE WHEN s.label ~ '^a[0-9]' THEN 'VERBOSE (M3)' ELSE 'plain' END AS kind, count(*) AS runs,
       round(min(extract(epoch FROM e.at - s.at))::numeric, 3) AS min_s,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e.at - s.at)))::numeric, 3) AS median_s,
       round(max(extract(epoch FROM e.at - s.at))::numeric, 3) AS max_s,
       min(e.fetched - s.fetched) AS min_blocks, max(e.fetched - s.fetched) AS max_blocks,
       round(avg((e.fetched - s.fetched) - (e.hit - s.hit))) AS avg_blocks_read
  FROM _f1458_mark s JOIN _f1458_mark e ON e.label = replace(s.label, ':start', ':end')
 WHERE s.label LIKE '%:start' AND (s.label ~ '^a' OR s.label ~ '-r[0-9]+:start$')
 GROUP BY 1 ORDER BY 1;

\echo '== R1b what refresh_connection_type_counts() would publish for co_sponsorship (MCV freq × reltuples), per set'
SELECT s.sset, count(*) AS analyzes, min(n.cosp_edges) AS true_count, min(n.cosp_estimate) AS min_est,
       round(avg(n.cosp_estimate)) AS avg_est, max(n.cosp_estimate) AS max_est,
       round(100.0 * (max(n.cosp_estimate) - min(n.cosp_estimate)) / min(n.cosp_edges), 1) AS spread_pct_of_true
  FROM _f1458_snap n JOIN _f1458_set s ON s.state = n.state
 GROUP BY s.sset ORDER BY min(n.ord);

\echo '== R5 every reader in P1: its judged shape (one line each)'
SELECT r.grp, r.id, r.src, p.form, p.shape
  FROM _f1458_readers r JOIN _f1458_plans p ON p.id = r.id AND p.state = 'P1'
 WHERE p.form = r.judged OR r.judged IN ('plain', 'custom+generic')
 ORDER BY r.ord, p.form;

\echo '== R6 the full P1 plans of A2 items 1 and 2 and the official page''s co_sponsorship read'
SELECT r.id, r.gucs, p.form, p.plan
  FROM _f1458_readers r JOIN _f1458_plans p ON p.id = r.id AND p.state = 'P1'
 WHERE (r.grp IN ('1', '2') OR r.id LIKE 'req:C2%') AND (p.form = r.judged OR r.judged = 'plain')
 ORDER BY r.ord;

\echo '== R6b the arm''s three statements: C0 (the clone as it stands), F-s1 (the fill, unanalyzed), P1'
SELECT p.id, p.state, p.shape FROM _f1458_plans p
 WHERE p.id IN ('arm:delete', 'arm:update', 'arm:insert') AND p.state IN ('C0', 'F-s1', 'P1')
 ORDER BY p.id, p.state;

\echo '== R7 M2: the writes each merge made, beside autovacuum''s analyze line'
SELECT b.state AS merge, a.xact_ins - b.xact_ins AS ins, a.xact_upd - b.xact_upd AS upd, a.xact_del - b.xact_del AS del,
       (a.xact_ins - b.xact_ins) + (a.xact_upd - b.xact_upd) + (a.xact_del - b.xact_del) AS n_mod_since_analyze_would_be,
       round(50 + 0.02 * b.reltuples::numeric)::bigint AS autoanalyze_line,
       round(100.0 * ((a.xact_ins - b.xact_ins) + (a.xact_upd - b.xact_upd) + (a.xact_del - b.xact_del)) / (50 + 0.02 * b.reltuples::numeric), 2) AS pct_of_line
  FROM _f1458_snap b JOIN _f1458_snap a ON (b.state, a.state) IN (('C0','F-s1'), ('N1-pre','N1-s1'), ('N2600-pre','N2600-s1'), ('N25000-pre','N25000-s1'))
 ORDER BY b.ord;

ROLLBACK;

-- ── 9. Put back what can be put back ────────────────────────────────────────
-- pg_statistic rolled back above; relpages/reltuples did not (in place). One
-- ANALYZE inside a rolled-back transaction re-estimates them over the table as
-- it now is (the aborted tuples read as dead) and leaves pg_statistic as it was.
BEGIN;
ANALYZE public.entity_connections;
ROLLBACK;
SELECT pg_stat_force_next_flush();

\echo '== R8 the clone after'
SELECT (SELECT md5(prosrc) FROM pg_proc WHERE proname = 'rebuild_entity_connections_cosponsors' AND pronamespace = 'public'::regnamespace) AS arm_md5,
       (SELECT md5(string_agg(format('%s|%s|%s|%s|%s|%s|%s', s.staattnum, s.stanullfrac, s.stadistinct, s.stanumbers1::text,
                 s.stavalues1::text, s.stavalues2::text, s.stanumbers3::text), ',' ORDER BY s.staattnum, s.stainherit))
          FROM pg_statistic s WHERE s.starelid = 'public.entity_connections'::regclass) AS pg_statistic_md5,
       c.reltuples::bigint AS reltuples, c.relpages, c.relallvisible,
       (SELECT count(*) FROM public.entity_connections) AS ec_rows,
       (SELECT count(*) FROM public.entity_connections WHERE connection_type = 'co_sponsorship') AS cosp_edges,
       (SELECT count(*) FROM public.proposal_cosponsors) AS pc_rows,
       (SELECT count(*) FROM public.proposal_cosponsors WHERE source = 'fix1458-measure') AS planted_left,
       (SELECT count(*) FROM public.ec_donations_incr_dirty) AS incr_dirty
  FROM pg_class c WHERE c.oid = 'public.entity_connections'::regclass;
