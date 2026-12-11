-- cc-395 M4: the clone's head and every public routine's md5(prosrc), one JSON value.
-- Run: node scripts/db-query.mjs --local --raw --file docs/audits/2026-12-11-data-suite-census.clone.sql
SELECT json_build_object(
  'read_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'head', (SELECT max(version) FROM supabase_migrations.schema_migrations),
  'migrations', (SELECT count(*) FROM supabase_migrations.schema_migrations),
  'routines', (
    SELECT json_agg(json_build_object('proname', p.proname, 'prokind', p.prokind, 'args', pg_get_function_identity_arguments(p.oid), 'md5', md5(p.prosrc)) ORDER BY p.proname, pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  )
);
