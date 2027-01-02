-- =============================================================================
-- supabase/held/fix1580_path_finder_skips_marked_rows.sql
--
-- HELD, NOT A MIGRATION (cc-543). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one git mv
-- (docs/OPERATIONS.md §Three held functions, one push). Its revert is beside it:
-- fix1580_path_finder_skips_marked_rows_revert.sql.
--
-- FIX-1580: the path finder never holds a row marked council_member false. Those
-- are private people a city's clerk once listed, most of them city staff (1,546
-- on the clone, 62 of them with a donation matched to them by name alone), and
-- every other read of the site leaves them out (cc-512,
-- apps/civitics/src/lib/council-member.ts).
--
-- THE RULE (cc-543 D):
--   an end    p_from_id or p_to_id is a marked row: no row comes back, which
--             both routes already answer as no path
--   a step    an expansion does not keep a marked node, so no path runs through
--             one; a longer path round it is found as any other is
-- Only a node of type official is looked up, by its key, once a distinct node:
-- a scalar subquery, not EXISTS, because the planner hashed the EXISTS and read
-- the whole officials table at each call (about 20 ms on a 20 ms path).
-- FIX-1477's withheld rule stands on all four expansions, word for word.
--
-- PINS: find_entity_path 2c0ebee7ec2fe3fd910fce6eb9badafa
--    -> bf4c6a4787ce2e5b2b440cac97b17598
-- The old body is 20261201000000_fix1477_withheld_edges_sql_readers.sql's.
-- Prod's md5 is unread here: the guard refuses any other body, and the push
-- prompt reads it first. Language, volatility, SECURITY, every SET and the
-- grants are as they were, and the read-back asserts them.
--
-- EFFECT: at once, at the push. Nothing stores a path.
-- CLASS: P. One CREATE OR REPLACE and its grants; no table is locked, no row is
-- written. IDEMPOTENT: the guard admits the old body or this file's. No BEGIN /
-- COMMIT: the clone test runs it in a transaction of its own and rolls it back.
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.find_entity_path(uuid,uuid,integer)');
  RAISE NOTICE '[fix1580] guard: find_entity_path %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '2c0ebee7ec2fe3fd910fce6eb9badafa' AND v_md5 IS DISTINCT FROM 'bf4c6a4787ce2e5b2b440cac97b17598' THEN
    RAISE EXCEPTION '[fix1580] find_entity_path md5 % is neither 2c0ebee7ec2fe3fd910fce6eb9badafa nor bf4c6a4787ce2e5b2b440cac97b17598: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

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

  -- FIX-1580: a row marked council_member false is a city employee who never
  -- sat on a council. It is never an end here, and no expansion below keeps one.
  IF EXISTS (SELECT 1 FROM public.officials o
              WHERE o.id IN (p_from_id, p_to_id)
                AND o.metadata->>'council_member' = 'false') THEN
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
      SELECT 'a', d.node_id, d.node_type, d.prev_id, d.via_type, v_depth_a + 1
      FROM (
      SELECT DISTINCT ON (n.node_id) n.node_id, n.node_type, n.prev_id, n.via_type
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
      ) d
      WHERE d.node_type IS DISTINCT FROM 'official'
         OR (SELECT o.metadata->>'council_member' FROM public.officials o WHERE o.id = d.node_id) IS DISTINCT FROM 'false'
      ON CONFLICT (side, node_id) DO NOTHING;
      GET DIAGNOSTICS v_new = ROW_COUNT;
      v_depth_a := v_depth_a + 1;
      v_frontier_a := v_new;
    ELSE
      INSERT INTO _fix693_bbfs (side, node_id, node_type, prev_id, via_type, depth)
      SELECT 'b', d.node_id, d.node_type, d.prev_id, d.via_type, v_depth_b + 1
      FROM (
      SELECT DISTINCT ON (n.node_id) n.node_id, n.node_type, n.prev_id, n.via_type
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
      ) d
      WHERE d.node_type IS DISTINCT FROM 'official'
         OR (SELECT o.metadata->>'council_member' FROM public.officials o WHERE o.id = d.node_id) IS DISTINCT FROM 'false'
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

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) TO service_role;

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
    FROM pg_proc WHERE oid = to_regprocedure('public.find_entity_path(uuid,uuid,integer)');
  IF v_md5 IS DISTINCT FROM 'bf4c6a4787ce2e5b2b440cac97b17598'
     OR v_cfg IS DISTINCT FROM NULL
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 'v'
     OR v_acl IS DISTINCT FROM 'postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1580] read-back failed: md5 % (expected bf4c6a4787ce2e5b2b440cac97b17598), proconfig %, prosecdef %, provolatile %, proacl %',
      v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1580] find_entity_path % (was 2c0ebee7ec2fe3fd910fce6eb9badafa)', v_md5;
END $$;
