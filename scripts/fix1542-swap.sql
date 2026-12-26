-- =============================================================================
-- scripts/fix1542-swap.sql — FIX-1542 (cc-485), file 2 of 3: the copy file 1 made
-- becomes fec_emit_keys, and the table it was made from becomes
-- fec_emit_keys_old. Names only: no row is read or written, nothing is dropped.
--
-- ONE short transaction, lock_timeout 5 s: with a reader on the table for longer
-- than that it gives up and nothing has changed.
--   guards  file 1's, letter for letter.
--   locks   fec_emit_runs SHARE (no run can open), then both key tables
--           ACCESS EXCLUSIVE, inside one statement, so no lock waits on a
--           round trip.
--   ledger  the run each slice resolves to now must be the run file 1 copied,
--           to the last column. A run opened, stamped or re-stamped in between
--           refuses: run file 1 again.
--   shape   columns, settings and index of the two tables must be equal.
--   swap    the four renames; then the owner, the grants and the comment of the
--           old table on the new one, read from the catalog and read back.
--
-- The way back, until file 3 runs: scripts/fix1542-revert-swap.sql.
-- From the repo root: node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 60s --file scripts/fix1542-swap.sql
-- Rehearse: --local --call --file.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL enable_seqscan = off;  -- the probes below are index probes, whatever the statistics say

-- The guards: the same block, letter for letter, in fix1542-build-kept.sql,
-- fix1542-swap.sql and fix1542-revert-swap.sql (a test holds them equal).
DO $guards$
DECLARE
  v_hit text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.pipeline_state WHERE key = 'fec_bulk_run_state') THEN
    RAISE EXCEPTION 'FIX-1542 refusing: pipeline_state.fec_bulk_run_state is present, a landing is not finished';
  END IF;
  IF (public.fec_bulk_interlock_state()->>'lock_held')::boolean THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the FEC loader is running (its advisory lock is held)';
  END IF;
  SELECT string_agg(format('%s since %s', COALESCE(d.metadata->>'phase', 'all'), d.started_at), '; ') INTO v_hit
    FROM public.data_sync_log d
   WHERE d.pipeline = 'nightly_cron' AND d.status = 'running' AND d.started_at > now() - interval '6 hours';
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the nightly is running (%)', v_hit;
  END IF;
  SELECT string_agg(format('pid %s, %s on %s', l.pid, l.mode, l.relation::regclass), '; ') INTO v_hit
    FROM pg_locks l
   WHERE l.locktype = 'relation' AND l.pid <> pg_backend_pid()
     AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
     AND l.relation IN ('public.fec_emit_keys'::regclass, 'public.fec_emit_runs'::regclass)
     AND l.mode NOT IN ('AccessShareLock', 'RowShareLock', 'ShareUpdateExclusiveLock');
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: another backend is writing (%)', v_hit;
  END IF;
  SELECT string_agg(pg_describe_object(d.classid, d.objid, d.objsubid), '; ') INTO v_hit
    FROM pg_depend d
   WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'public.fec_emit_keys'::regclass
     AND d.deptype <> 'i' AND d.classid <> 'pg_attrdef'::regclass
     AND NOT (d.classid = 'pg_class'::regclass
              AND d.objid = COALESCE(to_regclass('public.fec_emit_keys_slice_idx'), 0::regclass));
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: a rename would leave these on the old table: %', v_hit;
  END IF;
END $guards$;

DO $swap$
DECLARE
  c_old  oid := to_regclass('public.fec_emit_keys');
  c_new  oid := to_regclass('public.fec_emit_keys_kept');
  v_bad  text;
  v_t0   timestamptz;
  g      record;
BEGIN
  IF to_regclass('public.fec_emit_keys_old') IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: fec_emit_keys_old exists, so the swap has run already';
  END IF;
  IF c_new IS NULL OR to_regclass('public.fec_emit_keys_kept_runs') IS NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: there is no copy to swap in; run fix1542-build-kept.sql first';
  END IF;

  LOCK TABLE public.fec_emit_runs IN SHARE MODE;
  LOCK TABLE public.fec_emit_keys, public.fec_emit_keys_kept IN ACCESS EXCLUSIVE MODE;
  v_t0 := clock_timestamp();

  -- The ledger now against the ledger file 1 copied by, both ways.
  WITH now_runs AS (
    SELECT DISTINCT ON (r.cycle_year, r.source)
           r.cycle_year, r.source, r.run_id, r.started_at, r.complete_at, r.keys
      FROM public.fec_emit_runs r
     WHERE NOT (r.complete_at IS NULL AND r.superseded_at IS NOT NULL AND r.keys = 0)
     ORDER BY r.cycle_year, r.source, r.started_at DESC
  )
  SELECT string_agg(format('%s %s: copied run %s, the ledger''s newest is %s (started %s, complete %s)',
                           COALESCE(n.cycle_year, m.cycle_year), COALESCE(n.source, m.source), COALESCE(m.run_id::text, 'none'),
                           COALESCE(n.run_id::text, 'none'), COALESCE(n.started_at::text, '-'), COALESCE(n.complete_at::text, 'no')), '; ')
    INTO v_bad
    FROM now_runs n
    FULL JOIN public.fec_emit_keys_kept_runs m ON m.cycle_year = n.cycle_year AND m.source = n.source
   WHERE (n.run_id, n.started_at, n.complete_at, n.keys) IS DISTINCT FROM (m.run_id, m.started_at, m.complete_at, m.keys);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the ledger has moved since the copy, run fix1542-build-kept.sql again: %', v_bad;
  END IF;
  -- One index probe a slice: a crash since file 1 empties an UNLOGGED copy.
  SELECT string_agg(format('%s %s', m.cycle_year, m.source), '; ') INTO v_bad
    FROM public.fec_emit_keys_kept_runs m
    LEFT JOIN LATERAL (SELECT 1 AS hit FROM public.fec_emit_keys_kept k
                        WHERE k.run_id = m.run_id AND k.cycle_year = m.cycle_year AND k.source = m.source LIMIT 1) p ON true
   WHERE m.keys > 0 AND p.hit IS NULL;
  IF v_bad IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.fec_emit_keys_kept_runs) THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the copy is empty (%), run fix1542-build-kept.sql again', COALESCE(v_bad, 'no run');
  END IF;

  -- The new table must be the old one in every way a CREATE sets: columns,
  -- table-level settings, the one index.
  SELECT string_agg(format('%s: old %s, new %s', x.what, x.was, x.got), '; ') INTO v_bad
    FROM (
      SELECT 'columns' AS what,
             (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attstorage, a.attcompression,
                                                 a.attstattarget, a.attoptions, a.attacl::text, col_description(a.attrelid, a.attnum),
                                                 pg_get_expr(f.adbin, f.adrelid)) ORDER BY a.attnum)
                FROM pg_attribute a LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
               WHERE a.attrelid = o.oid AND a.attnum > 0 AND NOT a.attisdropped)::text AS was,
             (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attstorage, a.attcompression,
                                                 a.attstattarget, a.attoptions, a.attacl::text, col_description(a.attrelid, a.attnum),
                                                 pg_get_expr(f.adbin, f.adrelid)) ORDER BY a.attnum)
                FROM pg_attribute a LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
               WHERE a.attrelid = n.oid AND a.attnum > 0 AND NOT a.attisdropped)::text AS got
        FROM pg_class o, pg_class n WHERE o.oid = c_old AND n.oid = c_new
      UNION ALL
      SELECT 'settings',
             jsonb_build_array(o.relkind, o.relpersistence, o.relrowsecurity, o.relforcerowsecurity, o.relreplident, o.reltablespace, o.relam, o.reloptions)::text,
             jsonb_build_array(n.relkind, n.relpersistence, n.relrowsecurity, n.relforcerowsecurity, n.relreplident, n.reltablespace, n.relam, n.reloptions)::text
        FROM pg_class o, pg_class n WHERE o.oid = c_old AND n.oid = c_new
      UNION ALL
      SELECT 'indexes',
             (SELECT string_agg(regexp_replace(pg_get_indexdef(i.indexrelid), 'INDEX \S+ ON \S+ ', 'INDEX ON '), ' | ') FROM pg_index i WHERE i.indrelid = c_old),
             (SELECT string_agg(regexp_replace(pg_get_indexdef(i.indexrelid), 'INDEX \S+ ON \S+ ', 'INDEX ON '), ' | ') FROM pg_index i WHERE i.indrelid = c_new)
    ) x
   WHERE x.was IS DISTINCT FROM x.got;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the new table is not the old one''s shape: %', v_bad;
  END IF;

  ALTER INDEX public.fec_emit_keys_slice_idx RENAME TO fec_emit_keys_old_slice_idx;
  ALTER TABLE public.fec_emit_keys RENAME TO fec_emit_keys_old;
  ALTER TABLE public.fec_emit_keys_kept RENAME TO fec_emit_keys;
  ALTER INDEX public.fec_emit_keys_kept_slice_idx RENAME TO fec_emit_keys_slice_idx;

  EXECUTE format('ALTER TABLE public.fec_emit_keys OWNER TO %I', (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = c_old));
  EXECUTE format('COMMENT ON TABLE public.fec_emit_keys IS %L', obj_description(c_old, 'pg_class'));
  REVOKE ALL ON public.fec_emit_keys FROM PUBLIC, anon, authenticated, service_role;
  FOR g IN
    SELECT a.privilege_type, a.is_grantable, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS grantee
      FROM pg_class c, aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = c_old
  LOOP
    EXECUTE format('GRANT %s ON public.fec_emit_keys TO %s%s', g.privilege_type, g.grantee, CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  -- The read-back.
  SELECT string_agg(format('%s: old %s, new %s', x.what, x.was, x.got), '; ') INTO v_bad
    FROM (
      SELECT 'owner' AS what, pg_get_userbyid(o.relowner)::text AS was, pg_get_userbyid(n.relowner)::text AS got
        FROM pg_class o, pg_class n WHERE o.oid = c_old AND n.oid = c_new
      UNION ALL
      SELECT 'comment', obj_description(c_old, 'pg_class'), obj_description(c_new, 'pg_class')
      UNION ALL
      SELECT 'grants',
             (SELECT string_agg(a::text, ' ' ORDER BY a::text) FROM pg_class c, aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = c_old),
             (SELECT string_agg(a::text, ' ' ORDER BY a::text) FROM pg_class c, aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = c_new)
      UNION ALL
      SELECT 'names', 'fec_emit_keys_old fec_emit_keys fec_emit_keys_slice_idx',
             (SELECT relname FROM pg_class WHERE oid = c_old) || ' ' || (SELECT relname FROM pg_class WHERE oid = c_new) || ' ' ||
             (SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = c_new)
    ) x
   WHERE x.was IS DISTINCT FROM x.got;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542: swap read-back failed, nothing changed: %', v_bad;
  END IF;
  RAISE NOTICE 'FIX-1542: swapped; both key tables were locked for % ms before the commit',
    round(EXTRACT(epoch FROM clock_timestamp() - v_t0)::numeric * 1000, 1);
END $swap$;
COMMIT;

SELECT c.relname, pg_size_pretty(pg_relation_size(c.oid)) AS heap, pg_size_pretty(pg_indexes_size(c.oid)) AS indexes, c.relacl
  FROM pg_class c WHERE c.oid IN ('public.fec_emit_keys'::regclass, 'public.fec_emit_keys_old'::regclass) ORDER BY c.relname;
