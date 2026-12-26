-- =============================================================================
-- scripts/fix1298-old-rows-delete.sql — FIX-1298 (cc-499) — delete the old API
-- loader's contract rows that have a twin, so an award does not count twice.
--
-- Read first: scripts/fix1298-old-rows-read.sql. It says what a twin is, and
-- prints the two things this file needs. FILL IN THE THREE CONSTANTS BELOW from
-- it; as committed they refuse.
--   c_expected  how many rows go: the read's `twin` class less c_keep
--   c_take      of the read's `differs` lines, the numbers to delete all the same
--   c_keep      of the read's `differs` lines, the numbers to leave
-- Every `differs` pair has to be in one of the two lists: over 25 % apart, the two
-- rows may not be the same award.
--
-- ONE DO block, so it is atomic: any RAISE rolls the whole back.
--   1. The twins, built again here. RAISE when a `differs` pair is in neither
--      list, when a listed number is no `differs` pair, or when the count is not
--      c_expected.
--   2. Copy them whole to public.fix1298_old_rows, which nobody but the owner may
--      read. RAISE if that table is there already: this has run.
--   3. DELETE them, and read back.
-- Nothing else is touched: the rows with no twin keep April's total.
--
-- WHAT STILL HOLDS THEIR IDS (read 4 of cc-499): entity_connections.evidence_ids
-- of the contract_award edges, 1,901 of the clone's 1,925 rows. An edge's amount
-- is the sum of its rows, so it counts the award twice until the ec-crawl unit's
-- contracts arm builds the edges again, which it does whole each cycle. The money
-- rollups (contract_recipient_rollup, contract_agency_sector_rollup) follow at
-- their own refresh, contract-flow-rollups-refresh. Neither is run here; the
-- NOTICE counts the edges.
--
-- NOT REHEARSED on real twins: cc-499 stopped at the read, because of those
-- edges. Its test runs this block on planted rows, rolled back.
--
-- Put back: scripts/fix1298-old-rows-revert.sql. When the pages have been looked
-- at, drop public.fix1298_old_rows by hand.
-- Run ONCE on prod, on Craig's go, under the gate, from the PRIMARY's packages/data,
-- on a copy with the constants filled in:
--   pnpm run session:wait-for-gate:prod --expected-minutes 3 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1298 delete the old loader's twins" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 180s --file <the copy>"
-- =============================================================================
DO $$
DECLARE
  c_expected CONSTANT integer := NULL;
  c_take     CONSTANT text[]  := '{}';
  c_keep     CONSTANT text[]  := '{}';
  v_bad text;
  v_n   bigint;
BEGIN
  IF c_expected IS NULL THEN
    RAISE EXCEPTION 'FIX-1298: c_expected is not filled in; run fix1298-old-rows-read.sql first. Nothing deleted';
  END IF;
  IF to_regclass('public.fix1298_old_rows') IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: public.fix1298_old_rows is there: this has run. Nothing deleted';
  END IF;

  -- The keys come from their unique index alone; then the rows, by key.
  CREATE TEMP TABLE fix1298_pairs ON COMMIT DROP AS
    WITH old_key AS MATERIALIZED (
      SELECT fr.usaspending_award_id AS number FROM public.financial_relationships fr
       WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
    ), keyed_key AS MATERIALIZED (
      SELECT fr.usaspending_award_id AS key, o.number
        FROM public.financial_relationships fr JOIN old_key o ON o.number = split_part(fr.usaspending_award_id, '_', 3)
       WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id ~ '^CONT_'
    )
    SELECT o.id, o.usaspending_award_id AS number, o.from_id, o.to_id, o.amount_cents AS old_cents,
           min(k.amount_cents) AS keyed_cents, bool_and(k.metadata ? 'amount_basis') AS reached
      FROM keyed_key kk
      JOIN public.financial_relationships k ON k.usaspending_award_id = kk.key AND k.relationship_type = 'contract'
      JOIN public.financial_relationships o ON o.usaspending_award_id = kk.number AND o.relationship_type = 'contract' AND o.to_id = k.to_id
     GROUP BY o.id
    HAVING count(*) = 1;
  -- Reached by the load: the keyed row holds a total.
  DELETE FROM fix1298_pairs WHERE NOT reached;
  ALTER TABLE fix1298_pairs ADD COLUMN differs boolean;
  UPDATE fix1298_pairs SET differs = abs(old_cents - keyed_cents) > 0.25 * abs(keyed_cents);

  SELECT string_agg(format('%s ($%s, keyed $%s)', number, round(old_cents / 100.0), round(keyed_cents / 100.0)), '; ' ORDER BY abs(old_cents - keyed_cents) DESC)
    INTO v_bad FROM fix1298_pairs WHERE differs AND number <> ALL (c_take || c_keep);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: over 25 %% apart, and in neither list: %. Nothing deleted', v_bad;
  END IF;
  SELECT string_agg(n, ', ') INTO v_bad FROM unnest(c_take || c_keep) AS u(n)
   WHERE NOT EXISTS (SELECT 1 FROM fix1298_pairs p WHERE p.number = u.n AND p.differs) OR (n = ANY (c_take) AND n = ANY (c_keep));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: listed, but no twin over 25 %% apart, or in both lists: %. Nothing deleted', v_bad;
  END IF;

  DELETE FROM fix1298_pairs WHERE number = ANY (c_keep);
  SELECT count(*) INTO v_n FROM fix1298_pairs;
  IF v_n <> c_expected THEN
    RAISE EXCEPTION 'FIX-1298: % rows would go, % expected. Nothing deleted', v_n, c_expected;
  END IF;

  CREATE TABLE public.fix1298_old_rows AS
    SELECT fr.* FROM public.financial_relationships fr JOIN fix1298_pairs p ON p.id = fr.id;
  ALTER TABLE public.fix1298_old_rows ADD PRIMARY KEY (id);
  ALTER TABLE public.fix1298_old_rows ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.fix1298_old_rows FROM PUBLIC, anon, authenticated, service_role;
  COMMENT ON TABLE public.fix1298_old_rows IS 'FIX-1298: contract rows of the API loader retired in May 2026, deleted because the same award has a keyed row. scripts/fix1298-old-rows-revert.sql puts them back';
  SELECT count(*) INTO v_n FROM public.fix1298_old_rows;
  IF v_n <> c_expected THEN
    RAISE EXCEPTION 'FIX-1298: the copy holds % rows, % expected. Nothing deleted', v_n, c_expected;
  END IF;

  DELETE FROM public.financial_relationships fr USING public.fix1298_old_rows c WHERE c.id = fr.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> c_expected THEN
    RAISE EXCEPTION 'FIX-1298: deleted % rows, % expected; rolled back', v_n, c_expected;
  END IF;

  SELECT count(*) INTO v_n
    FROM fix1298_pairs p
    JOIN public.entity_connections e
      ON e.from_type = 'agency' AND e.from_id = p.from_id AND e.to_type = 'financial_entity' AND e.to_id = p.to_id
     AND e.connection_type = 'contract_award' AND p.id = ANY (e.evidence_ids);
  RAISE NOTICE 'FIX-1298: deleted % old rows, $% of April totals; the copy is public.fix1298_old_rows',
    c_expected, (SELECT round(sum(amount_cents) / 100.0) FROM public.fix1298_old_rows);
  RAISE NOTICE 'FIX-1298: % contract_award edge(s) hold a deleted id until the ec-crawl unit''s contracts arm builds them again', v_n;
END $$;
