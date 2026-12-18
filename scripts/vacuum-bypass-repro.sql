-- scripts/vacuum-bypass-repro.sql — FIX-1521 (cc-431 G8): PostgreSQL's
-- index-vacuum bypass, reproduced on a scratch table on the LOCAL clone.
--
-- WHAT IT SHOWS. Under INDEX_CLEANUP AUTO (the default, which the dispatched
-- `VACUUM (ANALYZE)` uses) a VACUUM skips the index pass and the second heap
-- pass when the pages holding dead line pointers number fewer than 2 % of the
-- table's (BYPASS_THRESHOLD_PAGES, vacuumlazy.c). The pointers stay LP_DEAD,
-- their pages are not set all-visible, and ANALYZE counts each one as a dead
-- row, so n_dead_tup reads about what was deleted after the vacuum as before
-- it. INDEX_CLEANUP ON runs the index pass and clears them. cc-430 measured the
-- same on prod's official_donor_rollup_mv (608 of 32,784 pages, 1.85 %).
--
-- HOW TO RUN IT. LOCAL ONLY (it creates, vacuums and drops a table). A VACUUM
-- cannot run inside a transaction block, so never --single-transaction. Run it
-- STATEMENT BY STATEMENT, each statement (between the `-- step` lines) one
-- invocation, so each is a session of its own:
--   node scripts/db-query.mjs --local --call "<the statement>"
-- Each read then starts after the VACUUM's session has ended. A VACUUM and its
-- ANALYZE report to the shared statistics at their end (pgstat_report_vacuum /
-- pgstat_report_analyze, not the deferred flush), and a new session takes a new
-- statistics snapshot on its first read, so the read is fresh. The table has
-- autovacuum off, so nothing else vacuums or analyzes it between the steps.
-- Running the whole file in one session (`--local --call --file`) also works;
-- each autocommit statement is its own transaction and so its own snapshot.
-- cc-431's numbers are in docs/audits/2026-12-16-odr-vacuum-loop.md
-- §"The guard, built and held (cc-431)".

-- step 1 — the table: 200,000 rows, one index (its primary key), autovacuum off
CREATE TABLE public.cc431_bypass (id bigint PRIMARY KEY, pad text) WITH (autovacuum_enabled = false);

-- step 2
INSERT INTO public.cc431_bypass SELECT g, repeat('x', 100) FROM generate_series(1, 200000) g;

-- step 3 — every page all-visible, the statistics current
VACUUM (ANALYZE) public.cc431_bypass;

-- step 4 — read: before the delete
SELECT 'after VACUUM (ANALYZE)' AS at, c.relpages, c.relallvisible, s.n_live_tup, s.n_dead_tup, s.vacuum_count, s.analyze_count
  FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.oid = 'public.cc431_bypass'::regclass;

-- step 5 — delete every row on one page in a hundred (pages 0, 100, 200, …):
-- dead line pointers on about 1 % of the pages, under the 2 % bar
WITH d AS (DELETE FROM public.cc431_bypass WHERE ((ctid::text)::point)[0]::bigint % 100 = 0 RETURNING ctid)
SELECT count(*) AS rows_deleted, count(DISTINCT ((ctid::text)::point)[0]) AS pages_deleted_from FROM d;

-- step 6 — read: after the delete
SELECT 'after DELETE' AS at, c.relpages, c.relallvisible, s.n_live_tup, s.n_dead_tup, s.vacuum_count, s.analyze_count
  FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.oid = 'public.cc431_bypass'::regclass;

-- step 7 — expected: `index scan bypassed: … pages from table (… of total) have … dead item identifiers`
VACUUM (VERBOSE, ANALYZE) public.cc431_bypass;

-- step 8 — read: expected n_dead_tup about the rows deleted; relallvisible short of relpages by about the pages deleted from
SELECT 'after VACUUM (VERBOSE, ANALYZE) #1' AS at, c.relpages, c.relallvisible, s.n_live_tup, s.n_dead_tup, s.vacuum_count, s.analyze_count
  FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.oid = 'public.cc431_bypass'::regclass;

-- step 9 — the same again: nothing new to remove, the bypass again
VACUUM (VERBOSE, ANALYZE) public.cc431_bypass;

-- step 10 — read
SELECT 'after VACUUM (VERBOSE, ANALYZE) #2' AS at, c.relpages, c.relallvisible, s.n_live_tup, s.n_dead_tup, s.vacuum_count, s.analyze_count
  FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.oid = 'public.cc431_bypass'::regclass;

-- step 11 — expected: `index scans: 1`, `index scan needed: … dead item identifiers removed`
VACUUM (VERBOSE, ANALYZE, INDEX_CLEANUP ON) public.cc431_bypass;

-- step 12 — read: expected n_dead_tup 0, relallvisible = relpages
SELECT 'after VACUUM (VERBOSE, ANALYZE, INDEX_CLEANUP ON)' AS at, c.relpages, c.relallvisible, s.n_live_tup, s.n_dead_tup, s.vacuum_count, s.analyze_count
  FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.oid = 'public.cc431_bypass'::regclass;

-- step 13
DROP TABLE public.cc431_bypass;
