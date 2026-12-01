-- =============================================================================
-- FIX-1477 — the pathfinder and the sunburst's group read stop returning
-- LittleSis edges that touch an official: W1's SQL twin in find_entity_path's
-- four expansions and in get_group_connections' WHERE (cc-347, file one of
-- two, one class-P push).
--
-- THE FINDING (cc-343 read 3). FIX-1470 cut every PostgREST read of
-- entity_connections with withoutWithheldEdges(). Two SQL bodies still served
-- the withheld edges as rows:
--   find_entity_path       /api/graph/pathfinder, /api/graph/snapshot. The BFS
--                          walks every edge: Rep. Jimmy Panetta to the Central
--                          Intelligence Agency is a one-hop `appointment` path.
--   get_group_connections  /api/graph/sunburst, group mode. Its rows carry no
--                          source column, so the route cannot filter them, and
--                          a post-filter would leave LIMIT 500 counting
--                          withheld rows (33 of the Senate group's 500 on the
--                          clone, 38 of the House's).
--
-- DECISIONS (cc-347):
--   Q1 the predicate is W1's SQL twin, in the edge read itself:
--        NOT (ec.evidence_source = 'external_relationships'
--             AND (ec.from_type = 'official' OR ec.to_type = 'official'))
--      on each of find_entity_path's four expansions, and in
--      get_group_connections' WHERE before the ORDER BY and LIMIT, so its
--      p_limit rows are shown edges. evidence_source is NOT NULL on prod
--      (cc-347 read 1), so no IS DISTINCT FROM. Nothing else in either body
--      changes but one comment line each.
--   Q2 one switch: packages/db/src/withheld-edges.ts exports the text as
--      WITHHELD_EDGE_SQL_PREDICATE, and
--      packages/data/src/__tests__/withheld-edges-sql.test.ts fails while
--      WITHHOLD_OFFICIAL_EXTERNAL_EDGES and these live bodies disagree. So
--      FIX-1471 (show the edges again) is the constant AND the revert file.
--   Q6 each body is pg_get_functiondef of the live function (its md5 matched
--      to prod's, cc-347 read 1) plus Q1's lines; the language, volatility,
--      SECURITY INVOKER and the absent SET clause stand as they were; the
--      grants are fix834's (service_role EXECUTE, nothing for PUBLIC / anon /
--      authenticated), restated.
--
-- PINS: find_entity_path       36b77278c07691f7c298c3eda7189955
--                           -> 2c0ebee7ec2fe3fd910fce6eb9badafa
--       get_group_connections  aff7bb1fdaf361ad558298974baef5a8
--                           -> 1886bf9e509e9876efb99b7e4f229f03
--
-- COST (cc-347 Q3, the clone, warm, p_max_hops 4 as the routes call it):
-- the plans keep their index paths (entity_connections_from_id_connection_type,
-- entity_connections_to_id_connection_type); the predicate is a Filter on the
-- heap row the expansion already fetches for to_type and connection_type. On
-- equal work (one depth-2 expansion of Panetta's 4,216-node frontier) old
-- 3,889 ms, new 4,083 ms, the same buffers. A pair whose answer changes walks
-- further: Panetta -> CIA was the one-hop path (40 ms) and is now a three-hop
-- path through a donor (76 ms). The routes' timeout is withDbTimeout's 5,000 ms.
--
-- ROLLBACK: scripts/fix1477-revert-withheld-edges-sql.sql, the old bodies
-- behind the mirror guard. This run does not apply it.
--
-- CLASS: P. Two CREATE OR REPLACE, the grants restated, a read-back. No row.
-- IDEMPOTENT: the guard admits the old body or this file's.
-- =============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- (1) the guard — each body is the live one (cc-347 read 1) or this file's
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_d text;
BEGIN
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'find_entity_path' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM '36b77278c07691f7c298c3eda7189955' AND v_d IS DISTINCT FROM '2c0ebee7ec2fe3fd910fce6eb9badafa' THEN
    RAISE EXCEPTION '[fix1477] find_entity_path md5 % is neither the live 36b77278c07691f7c298c3eda7189955 nor this file''s 2c0ebee7ec2fe3fd910fce6eb9badafa — the body moved; rebuild this file on the live body',
      COALESCE(v_d, '(no function)');
  END IF;
  RAISE NOTICE '[fix1477] guard: find_entity_path %', v_d;
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'get_group_connections' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM 'aff7bb1fdaf361ad558298974baef5a8' AND v_d IS DISTINCT FROM '1886bf9e509e9876efb99b7e4f229f03' THEN
    RAISE EXCEPTION '[fix1477] get_group_connections md5 % is neither the live aff7bb1fdaf361ad558298974baef5a8 nor this file''s 1886bf9e509e9876efb99b7e4f229f03 — the body moved; rebuild this file on the live body',
      COALESCE(v_d, '(no function)');
  END IF;
  RAISE NOTICE '[fix1477] guard: get_group_connections %', v_d;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (2) find_entity_path — pg_get_functiondef + Q1 on the four expansions
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer DEFAULT 3)
 RETURNS TABLE(hop integer, entity_id uuid, entity_type text, entity_label text, connection_type text)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_hops       int := LEAST(GREATEST(COALESCE(p_max_hops, 3), 1), 6);
  v_cap        CONSTANT int := 50000;
  v_total      int := 2;
  v_side       text;
  v_depth_a    int := 0;
  v_depth_b    int := 0;
  v_frontier_a int := 1;
  v_frontier_b int := 1;
  v_new        int;
  v_meet       uuid;
  v_node       uuid;
  v_prev       uuid;
  v_via        text;
  v_ntype      text;
  v_next_via   text;
  v_ord        int;
BEGIN
  IF p_from_id IS NULL OR p_to_id IS NULL OR p_from_id = p_to_id THEN
    RETURN;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _fix693_bbfs (
    side      text NOT NULL,
    node_id   uuid NOT NULL,
    node_type text,
    prev_id   uuid,
    via_type  text,
    depth     int NOT NULL,
    PRIMARY KEY (side, node_id)
  ) ON COMMIT DROP;
  TRUNCATE _fix693_bbfs;

  CREATE TEMP TABLE IF NOT EXISTS _fix693_path (
    ord       int PRIMARY KEY,
    node_id   uuid,
    node_type text,
    via_type  text
  ) ON COMMIT DROP;
  TRUNCATE _fix693_path;

  INSERT INTO _fix693_bbfs (side, node_id, node_type, prev_id, via_type, depth)
  VALUES ('a', p_from_id, NULL, NULL, NULL, 0),
         ('b', p_to_id,   NULL, NULL, NULL, 0);

  -- FIX-1477: every expansion skips an edge W1 withholds (packages/db/src/withheld-edges.ts).
  WHILE v_depth_a + v_depth_b < v_hops LOOP
    -- Expand whichever live frontier is smaller (ties → 'a').
    v_side := CASE WHEN v_frontier_a <= v_frontier_b THEN 'a' ELSE 'b' END;

    IF v_side = 'a' THEN
      INSERT INTO _fix693_bbfs (side, node_id, node_type, prev_id, via_type, depth)
      SELECT DISTINCT ON (n.node_id) 'a', n.node_id, n.node_type, n.prev_id, n.via_type, v_depth_a + 1
      FROM (
        SELECT ec.to_id AS node_id, ec.to_type AS node_type,
               f.node_id AS prev_id, ec.connection_type AS via_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.from_id = f.node_id
        WHERE f.side = 'a' AND f.depth = v_depth_a
          AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
        UNION ALL
        SELECT ec.from_id, ec.from_type, f.node_id, ec.connection_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.to_id = f.node_id
        WHERE f.side = 'a' AND f.depth = v_depth_a
          AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
      ) n
      ON CONFLICT (side, node_id) DO NOTHING;
      GET DIAGNOSTICS v_new = ROW_COUNT;
      v_depth_a := v_depth_a + 1;
      v_frontier_a := v_new;
    ELSE
      INSERT INTO _fix693_bbfs (side, node_id, node_type, prev_id, via_type, depth)
      SELECT DISTINCT ON (n.node_id) 'b', n.node_id, n.node_type, n.prev_id, n.via_type, v_depth_b + 1
      FROM (
        SELECT ec.to_id AS node_id, ec.to_type AS node_type,
               f.node_id AS prev_id, ec.connection_type AS via_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.from_id = f.node_id
        WHERE f.side = 'b' AND f.depth = v_depth_b
          AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
        UNION ALL
        SELECT ec.from_id, ec.from_type, f.node_id, ec.connection_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.to_id = f.node_id
        WHERE f.side = 'b' AND f.depth = v_depth_b
          AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
      ) n
      ON CONFLICT (side, node_id) DO NOTHING;
      GET DIAGNOSTICS v_new = ROW_COUNT;
      v_depth_b := v_depth_b + 1;
      v_frontier_b := v_new;
    END IF;

    v_total := v_total + v_new;

    -- Meet: first node visited by both sides, minimal combined depth.
    SELECT a.node_id INTO v_meet
    FROM _fix693_bbfs a
    JOIN _fix693_bbfs b ON b.node_id = a.node_id AND b.side = 'b'
    WHERE a.side = 'a'
    ORDER BY a.depth + b.depth, a.node_id
    LIMIT 1;

    EXIT WHEN v_meet IS NOT NULL;
    EXIT WHEN v_new = 0;        -- expanded side exhausted → no path exists
    EXIT WHEN v_total >= v_cap; -- hub-blowup guard
  END LOOP;

  IF v_meet IS NULL THEN
    RETURN;
  END IF;

  -- Stitch: A-side walk meet → from (descending ord so `from` sorts first) …
  v_ord := 0;
  v_node := v_meet;
  WHILE v_node IS NOT NULL LOOP
    SELECT t.prev_id, t.via_type, t.node_type INTO v_prev, v_via, v_ntype
    FROM _fix693_bbfs t WHERE t.side = 'a' AND t.node_id = v_node;
    INSERT INTO _fix693_path (ord, node_id, node_type, via_type)
    VALUES (v_ord, v_node, v_ntype, v_via);
    v_ord := v_ord - 1;
    v_node := v_prev;
  END LOOP;

  -- … then B-side walk from the node after meet toward `to`. On side b, a
  -- node's via_type is the edge to its parent (closer to `to`), so walking
  -- from → to, row n_{i+1} carries via(n_i).
  SELECT t.prev_id, t.via_type INTO v_node, v_via
  FROM _fix693_bbfs t WHERE t.side = 'b' AND t.node_id = v_meet;
  v_ord := 1;
  WHILE v_node IS NOT NULL LOOP
    SELECT t.node_type, t.prev_id, t.via_type INTO v_ntype, v_prev, v_next_via
    FROM _fix693_bbfs t WHERE t.side = 'b' AND t.node_id = v_node;
    INSERT INTO _fix693_path (ord, node_id, node_type, via_type)
    VALUES (v_ord, v_node, v_ntype, v_via);
    v_via := v_next_via;
    v_node := v_prev;
    v_ord := v_ord + 1;
  END LOOP;

  RETURN QUERY
  SELECT
    (row_number() OVER (ORDER BY p.ord))::int - 1,
    p.node_id,
    p.node_type,
    COALESCE(o.full_name, fe.display_name, pr.title, gb.name, ag.name, p.node_id::text),
    p.via_type
  FROM _fix693_path p
  LEFT JOIN public.officials          o  ON o.id  = p.node_id
  LEFT JOIN public.financial_entities fe ON fe.id = p.node_id
  LEFT JOIN public.proposals          pr ON pr.id = p.node_id
  LEFT JOIN public.governing_bodies   gb ON gb.id = p.node_id
  LEFT JOIN public.agencies           ag ON ag.id = p.node_id
  ORDER BY p.ord;
END;
$function$;

REVOKE ALL ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (3) get_group_connections — pg_get_functiondef + Q1 before the LIMIT
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.get_group_connections(p_member_ids uuid[], p_limit integer DEFAULT 500)
 RETURNS TABLE(connection_type text, to_id uuid, strength numeric, amount_cents bigint, from_id uuid)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT
    ec.connection_type::TEXT,
    ec.to_id,
    ec.strength::NUMERIC,
    ec.amount_cents,
    ec.from_id
  FROM public.entity_connections ec
  WHERE ec.from_id = ANY(p_member_ids)
    -- FIX-1477: W1 before the LIMIT, so the p_limit rows are shown edges.
    AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
  ORDER BY ec.amount_cents DESC NULLS LAST, ec.strength DESC
  LIMIT p_limit;
$function$;

REVOKE ALL ON FUNCTION public.get_group_connections(p_member_ids uuid[], p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_group_connections(p_member_ids uuid[], p_limit integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (4) read-back — RAISE on any miss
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
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'find_entity_path' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '2c0ebee7ec2fe3fd910fce6eb9badafa' THEN
    v_missing := v_missing || format('find_entity_path md5 %s, expected %s (was %s)', v_md5, '2c0ebee7ec2fe3fd910fce6eb9badafa', '36b77278c07691f7c298c3eda7189955')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM NULL THEN
    v_missing := v_missing || format('find_entity_path proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM false OR v_vol IS DISTINCT FROM 'v' THEN
    v_missing := v_missing || format('find_entity_path prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('find_entity_path proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · find_entity_path %s (was 36b77278c07691f7c298c3eda7189955) proconfig %s secdef %s vol %s acl %s', v_md5, COALESCE(v_cfg, 'NULL'), v_sec, v_vol, v_acl);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'get_group_connections' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '1886bf9e509e9876efb99b7e4f229f03' THEN
    v_missing := v_missing || format('get_group_connections md5 %s, expected %s (was %s)', v_md5, '1886bf9e509e9876efb99b7e4f229f03', 'aff7bb1fdaf361ad558298974baef5a8')::text;
  END IF;
  IF v_cfg IS DISTINCT FROM NULL THEN
    v_missing := v_missing || format('get_group_connections proconfig %L', v_cfg)::text;
  END IF;
  IF v_sec IS DISTINCT FROM false OR v_vol IS DISTINCT FROM 's' THEN
    v_missing := v_missing || format('get_group_connections prosecdef %s provolatile %s', v_sec, v_vol)::text;
  END IF;
  IF v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    v_missing := v_missing || format('get_group_connections proacl %s', v_acl)::text;
  END IF;
  v_line := v_line || format(' · get_group_connections %s (was aff7bb1fdaf361ad558298974baef5a8) proconfig %s secdef %s vol %s acl %s', v_md5, COALESCE(v_cfg, 'NULL'), v_sec, v_vol, v_acl);
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1477] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1477] read-back ok:%', v_line;
END $$;
