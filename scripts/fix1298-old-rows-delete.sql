-- =============================================================================
-- scripts/fix1298-old-rows-delete.sql — FIX-1298 (cc-499, cc-503) — delete the
-- old API loader's contract rows whose award has a properly keyed row that holds
-- its total, so an award does not count twice.
--
-- NOT RUN AS IT IS: as committed it refuses. scripts/fix1298-old-rows-check.mjs
-- fills in the four constants on a copy, from the output of
-- scripts/fix1298-old-rows-read.sql (which says what the classes are) and from
-- USASpending's own records:
--   c_expected  how many rows go
--   c_take      twins over 25 % apart that go: number → the record, in cents
--   c_renamed   the same contract under a new company name: number → the record
--   c_keep      the pairs of those two kinds that stay
-- The twins within 25 % go by the rule alone and are in no list.
--
-- THE RULE IS CHECKED AGAIN HERE, whatever the lists say. It RAISEs when a pair of
-- the two kinds is in no list; when a listed number is not a pair of its kind, or
-- is in two lists; when a keyed row is over 5 % from the record it was listed with;
-- and when the count is not c_expected.
--
-- ONE DO block, so it is atomic: any RAISE rolls the whole back.
--
-- IT CAN RUN MORE THAN ONCE, because the load may take more than one evening: it
-- takes what the load has reached by then. Every row it takes is copied whole to
-- public.fix1298_old_rows first, which nobody but the owner may read; a later pass
-- adds to that table. An id that is in it already RAISEs: those rows were put back,
-- and the copy has to be dropped by hand before they go again.
--
-- RUN IT THE SAME EVENING AS THE LOAD. contract-flow-rollups-refresh is due
-- Thursdays at 14:00Z; with the load before it and this after, the graph's Spending
-- view would show about $1,800B twice for a week.
--
-- WHAT STILL HOLDS THEIR IDS: entity_connections.evidence_ids of the contract_award
-- edges. Only the functions that build those edges read them, no page does. An
-- edge's amount is the sum of its rows, so it counts the award twice until the
-- ec-crawl unit's contracts arm builds the edges again, which it does once the rows
-- have moved. The NOTICE counts the edges.
--
-- Put back: scripts/fix1298-old-rows-revert.sql, every pass at once. When the pages
-- have been looked at, drop public.fix1298_old_rows by hand.
-- Run on prod on Craig's go, under the gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 3 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1298 delete the old loader's twins" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 180s --file <the copy>"
-- =============================================================================
DO $$
DECLARE
  c_expected CONSTANT integer := NULL;
  c_take     CONSTANT jsonb   := '{}';
  c_renamed  CONSTANT jsonb   := '{}';
  c_keep     CONSTANT text[]  := '{}';
  v_bad    text;
  v_n      bigint;
  v_before bigint := 0;
BEGIN
  IF c_expected IS NULL THEN
    RAISE EXCEPTION 'FIX-1298: c_expected is not filled in; scripts/fix1298-old-rows-check.mjs writes the copy to run. Nothing deleted';
  END IF;

  -- The read's classes, by the read's own text.
  CREATE TEMP TABLE fix1298_pairs ON COMMIT DROP AS
    WITH old AS MATERIALIZED (
      SELECT fr.id, fr.usaspending_award_id AS number, fr.from_id, fr.to_id, COALESCE(fr.amount_cents, 0) AS cents FROM public.financial_relationships fr
       WHERE fr.usaspending_award_id < 'ASST_' AND fr.usaspending_award_id !~ '^(CONT|ASST)_' AND fr.relationship_type::text = 'contract'
      UNION ALL
      SELECT fr.id, fr.usaspending_award_id, fr.from_id, fr.to_id, COALESCE(fr.amount_cents, 0) FROM public.financial_relationships fr
       WHERE fr.usaspending_award_id >= 'ASST_Z' AND fr.usaspending_award_id < 'CONT_' AND fr.usaspending_award_id !~ '^(CONT|ASST)_' AND fr.relationship_type::text = 'contract'
      UNION ALL
      SELECT fr.id, fr.usaspending_award_id, fr.from_id, fr.to_id, COALESCE(fr.amount_cents, 0) FROM public.financial_relationships fr
       WHERE fr.usaspending_award_id >= 'CONT_Z' AND fr.usaspending_award_id !~ '^(CONT|ASST)_' AND fr.relationship_type::text = 'contract'
    ), keyed AS MATERIALIZED (
      SELECT o.number, k.*
        FROM old o CROSS JOIN (VALUES ('CONT_AWD_'), ('CONT_IDV_')) t(kind)
        CROSS JOIN LATERAL (
          SELECT fr.usaspending_award_id AS key, fr.from_id, fr.to_id, COALESCE(fr.amount_cents, 0) AS cents, fr.metadata ? 'amount_basis' AS reached
            FROM public.financial_relationships fr
           WHERE fr.usaspending_award_id >= t.kind || o.number || '_' AND fr.usaspending_award_id < t.kind || o.number || '_Z'
             AND split_part(fr.usaspending_award_id, '_', 3) = o.number AND fr.relationship_type::text = 'contract'
          OFFSET 0) k
    ), of_number AS MATERIALIZED (
      SELECT k.number, count(*) AS n, (array_agg(k.key ORDER BY k.cents DESC, k.key))[1] AS largest FROM keyed k GROUP BY k.number
    ), same AS MATERIALIZED (
      SELECT o.id, count(*) AS n, (array_agg(k.key ORDER BY k.cents DESC, k.key))[1] AS key
        FROM old o JOIN keyed k ON k.number = o.number AND k.to_id = o.to_id GROUP BY o.id
    ), classed AS MATERIALIZED (
      SELECT o.id, o.number, o.from_id, o.to_id, o.cents, k.cents AS keyed_cents,
             CASE WHEN s.n > 1 THEN 'several of the company'
                  WHEN s.n = 1 AND NOT k.reached THEN 'keyed row not reached'
                  WHEN s.n = 1 AND abs(o.cents - k.cents) <= 0.25 * abs(k.cents) THEN 'twin'
                  WHEN s.n = 1 THEN 'twin, over 25 % apart'
                  WHEN n.n IS NULL THEN 'no keyed row'
                  WHEN n.n > 1 THEN 'several other awards'
                  WHEN k.reached AND o.cents > 0 AND k.cents BETWEEN 0.5 * o.cents AND 2 * o.cents THEN 'renamed'
                  ELSE 'another company' END AS class
        FROM old o LEFT JOIN of_number n ON n.number = o.number LEFT JOIN same s ON s.id = o.id
        LEFT JOIN keyed k ON k.key = COALESCE(s.key, n.largest)
    )
    SELECT * FROM classed WHERE class IN ('twin', 'twin, over 25 % apart', 'renamed');

  SELECT string_agg(format('%s, %s ($%s, keyed $%s)', number, class, round(cents / 100.0), round(keyed_cents / 100.0)), '; ' ORDER BY abs(cents - keyed_cents) DESC)
    INTO v_bad FROM fix1298_pairs WHERE class <> 'twin' AND NOT (c_take ? number OR c_renamed ? number OR number = ANY (c_keep));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: in no list: %. The rows have moved since the check: read and check again. Nothing deleted', v_bad;
  END IF;

  SELECT string_agg(l.number || ' (' || l.list || ')', ', ' ORDER BY l.number, l.list) INTO v_bad
    FROM (SELECT number, 'c_take' AS list, 'twin, over 25 % apart' AS kind FROM jsonb_object_keys(c_take) AS t(number)
          UNION ALL SELECT number, 'c_renamed', 'renamed' FROM jsonb_object_keys(c_renamed) AS r(number)
          UNION ALL SELECT number, 'c_keep', NULL FROM unnest(c_keep) AS k(number)) l
    LEFT JOIN fix1298_pairs p ON p.number = l.number
   WHERE p.number IS NULL OR p.class = 'twin' OR p.class <> COALESCE(l.kind, p.class)
      OR (c_take ? l.number)::int + (c_renamed ? l.number)::int + (l.number = ANY (c_keep))::int > 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: listed, but no pair of that kind, or in two lists: %. Nothing deleted', v_bad;
  END IF;

  SELECT string_agg(format('%s (keyed $%s, record $%s)', p.number, round(p.keyed_cents / 100.0), round(r.record / 100.0)), '; ' ORDER BY p.number) INTO v_bad
    FROM (SELECT key AS number, value::numeric AS record FROM jsonb_each_text(c_take || c_renamed)) r
    JOIN fix1298_pairs p ON p.number = r.number
   WHERE abs(p.keyed_cents - r.record) > 0.05 * abs(r.record);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1298: the keyed row is over 5 %% from USASpending''s record: %. Nothing deleted', v_bad;
  END IF;

  DELETE FROM fix1298_pairs WHERE number = ANY (c_keep);
  ANALYZE fix1298_pairs;
  SELECT count(*) INTO v_n FROM fix1298_pairs;
  IF v_n <> c_expected THEN
    RAISE EXCEPTION 'FIX-1298: % rows would go, % expected. Nothing deleted', v_n, c_expected;
  END IF;

  IF to_regclass('public.fix1298_old_rows') IS NULL THEN
    CREATE TABLE public.fix1298_old_rows AS SELECT * FROM public.financial_relationships WITH NO DATA;
    ALTER TABLE public.fix1298_old_rows ADD PRIMARY KEY (id);
    ALTER TABLE public.fix1298_old_rows ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.fix1298_old_rows FROM PUBLIC, anon, authenticated, service_role;
    COMMENT ON TABLE public.fix1298_old_rows IS 'FIX-1298: contract rows of the API loader retired in May 2026, deleted because the same award has a keyed row. scripts/fix1298-old-rows-revert.sql puts them back';
  END IF;
  SELECT count(*), count(p.id) INTO v_before, v_n FROM public.fix1298_old_rows c LEFT JOIN fix1298_pairs p ON p.id = c.id;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'FIX-1298: % of the rows are in public.fix1298_old_rows already: they were put back. Drop that table by hand first. Nothing deleted', v_n;
  END IF;
  INSERT INTO public.fix1298_old_rows SELECT fr.* FROM public.financial_relationships fr JOIN fix1298_pairs p ON p.id = fr.id;
  SELECT count(*) INTO v_n FROM public.fix1298_old_rows;
  IF v_n <> v_before + c_expected THEN
    RAISE EXCEPTION 'FIX-1298: the copy holds % rows, % expected. Nothing deleted', v_n, v_before + c_expected;
  END IF;

  DELETE FROM public.financial_relationships fr USING fix1298_pairs p, public.fix1298_old_rows c WHERE p.id = fr.id AND c.id = fr.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> c_expected THEN
    RAISE EXCEPTION 'FIX-1298: deleted % rows, % expected; rolled back', v_n, c_expected;
  END IF;

  RAISE NOTICE 'FIX-1298: deleted % old rows, $% of April totals; public.fix1298_old_rows holds % in all',
    c_expected, (SELECT round(sum(cents) / 100.0) FROM fix1298_pairs), v_before + c_expected;
  SELECT count(DISTINCT e.id) INTO v_n
    FROM fix1298_pairs p
    JOIN public.entity_connections e
      ON e.from_type = 'agency' AND e.from_id = p.from_id AND e.to_type = 'financial_entity' AND e.to_id = p.to_id
     AND e.connection_type = 'contract_award' AND p.id = ANY (e.evidence_ids);
  RAISE NOTICE 'FIX-1298: % contract_award edge(s) hold a deleted id until the ec-crawl unit''s contracts arm builds them again', v_n;
  DROP TABLE fix1298_pairs;
END $$;
