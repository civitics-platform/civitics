-- =============================================================================
-- FIX-1477 (cc-347) ROLLBACK — find_entity_path and get_group_connections back
-- to the bodies before 20261201000000: both return LittleSis edges that touch
-- an official again.
--
-- FIX-1471 (show LittleSis edges on officials again once FIX-1469 has
-- re-derived the bindings) is THIS FILE and
-- scripts/fix1577-revert-content-bearing.sql plus WITHHOLD_OFFICIAL_EXTERNAL_EDGES
-- = false in packages/db/src/withheld-edges.ts. The constant alone fails
-- packages/data/src/__tests__/withheld-edges-sql.test.ts until both files are on
-- the database.
--
-- NOT a migration: a payload for the gated class-P path or --call. The bodies
-- below are the clone's pg_get_functiondef text VERBATIM (md5(prosrc)
-- 36b77278c07691f7c298c3eda7189955 / aff7bb1fdaf361ad558298974baef5a8, prod's
-- before cc-347), with fix834's grants. Generated, not hand-written.
--
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop \
--     --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1477 revert" \
--     --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod \
--             --timeout 30s --file ../../scripts/fix1477-revert-withheld-edges-sql.sql"
--
-- The guard admits FIX-1477's bodies (2c0ebee7… / 1886bf9e…) or the old ones;
-- the last block asserts the old pins and RAISEs otherwise. Idempotent.
-- =============================================================================

DO $$
DECLARE
  v_d text;
BEGIN
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'find_entity_path' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM '2c0ebee7ec2fe3fd910fce6eb9badafa' AND v_d IS DISTINCT FROM '36b77278c07691f7c298c3eda7189955' THEN
    RAISE EXCEPTION '[fix1477-revert] find_entity_path md5 % is neither FIX-1477''s 2c0ebee7ec2fe3fd910fce6eb9badafa nor the old 36b77278c07691f7c298c3eda7189955 — the body moved; rebuild this file on the live body',
      COALESCE(v_d, '(no function)');
  END IF;
  RAISE NOTICE '[fix1477-revert] guard: find_entity_path %', v_d;
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'get_group_connections' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM '1886bf9e509e9876efb99b7e4f229f03' AND v_d IS DISTINCT FROM 'aff7bb1fdaf361ad558298974baef5a8' THEN
    RAISE EXCEPTION '[fix1477-revert] get_group_connections md5 % is neither FIX-1477''s 1886bf9e509e9876efb99b7e4f229f03 nor the old aff7bb1fdaf361ad558298974baef5a8 — the body moved; rebuild this file on the live body',
      COALESCE(v_d, '(no function)');
  END IF;
  RAISE NOTICE '[fix1477-revert] guard: get_group_connections %', v_d;
END $$;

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
        UNION ALL
        SELECT ec.from_id, ec.from_type, f.node_id, ec.connection_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.to_id = f.node_id
        WHERE f.side = 'a' AND f.depth = v_depth_a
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
        UNION ALL
        SELECT ec.from_id, ec.from_type, f.node_id, ec.connection_type
        FROM _fix693_bbfs f
        JOIN public.entity_connections ec ON ec.to_id = f.node_id
        WHERE f.side = 'b' AND f.depth = v_depth_b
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
  ORDER BY ec.amount_cents DESC NULLS LAST, ec.strength DESC
  LIMIT p_limit;
$function$;

REVOKE ALL ON FUNCTION public.get_group_connections(p_member_ids uuid[], p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_group_connections(p_member_ids uuid[], p_limit integer) TO service_role;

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
  IF v_md5 IS DISTINCT FROM '36b77278c07691f7c298c3eda7189955' THEN
    v_missing := v_missing || format('find_entity_path md5 %s, expected %s (was %s)', v_md5, '36b77278c07691f7c298c3eda7189955', '2c0ebee7ec2fe3fd910fce6eb9badafa')::text;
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
  v_line := v_line || format(' · find_entity_path %s (was 2c0ebee7ec2fe3fd910fce6eb9badafa) proconfig %s secdef %s vol %s acl %s', v_md5, COALESCE(v_cfg, 'NULL'), v_sec, v_vol, v_acl);
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE proname = 'get_group_connections' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM 'aff7bb1fdaf361ad558298974baef5a8' THEN
    v_missing := v_missing || format('get_group_connections md5 %s, expected %s (was %s)', v_md5, 'aff7bb1fdaf361ad558298974baef5a8', '1886bf9e509e9876efb99b7e4f229f03')::text;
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
  v_line := v_line || format(' · get_group_connections %s (was 1886bf9e509e9876efb99b7e4f229f03) proconfig %s secdef %s vol %s acl %s', v_md5, COALESCE(v_cfg, 'NULL'), v_sec, v_vol, v_acl);
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1477-revert] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1477-revert] read-back ok:%', v_line;
END $$;
