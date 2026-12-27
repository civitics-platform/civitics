-- =============================================================================
-- scripts/fix1298-old-rows-read.sql — FIX-1298 (cc-499, cc-503) — the contract
-- rows of the API loader retired in May 2026, and which of them now count twice.
-- READ-ONLY, ONE statement. Its output is what scripts/fix1298-old-rows-check.mjs
-- reads; that script asks USASpending where the rule needs it and writes the
-- filled copy of scripts/fix1298-old-rows-delete.sql. Run it again after.
--
-- An old row is keyed by a bare contract number (HT940216C0001) and holds
-- April's total. The bulk loader keys by USASpending's award key
-- (CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-) and never touches it, so once the
-- keyed row holds the award's total too, the award counts twice.
--
-- THE CLASSES. "Reached" is: the keyed row has amount_basis, so it holds a total.
-- The agency is no part of it: the old rows name the Treasury where the keyed one
-- names the IRS.
--   twin                      one keyed row of the number and the same company,
--                             reached, the amounts within 25 %            goes
--   twin, over 25 % apart     the same, further apart      goes if the record agrees
--   renamed                   one keyed row of the number, another company, reached,
--                             between half and double      goes if the record agrees
--   keyed row not reached     one keyed row of the same company, no total yet  stays
--   several of the company    more than one keyed row of the same company      stays
--   another company           one keyed row, another company, not near or not
--                             reached                                          stays
--   several other awards      the number is several other companies' order too stays
--   no keyed row              April's total is all we hold                     stays
--
-- Output, one JSON row a line:
--   class   each class: rows, and both sides' dollars
--   row     every old row: its class, both amounts in cents, both companies. The
--           keyed one is the same company's, else the largest of the number
--   holder  what else holds the id of a row that may go: the contract_award edges.
--           No foreign key does, and on the clone no other column of 139 tables did
--   end     how many `row` lines there are, so that a cut-off file is refused
--
-- IT DOES NOT READ EVERY KEY (cc-503). The first form scanned the unique index
-- whole, twice. Right after a load most pages of the table are not marked visible,
-- so each of some five million keys would be looked up in the table as well. Now
-- the old numbers are three ranges of the index, and each number asks for its own
-- keys: from `CONT_AWD_<number>_` to `CONT_AWD_<number>_Z`, because an agency's
-- code begins with a digit. scripts/fix1298-old-rows-prove.sql shows, on the
-- database it runs on, that both forms find the same rows.
-- `relationship_type::text`: as an enum it has an index of its own, and the planner
-- then builds a bitmap of every contract for each number asked.
-- From the PRIMARY (the worktree's .env.local.prod is a stub), into a file:
--   node scripts/db-query.mjs --prod --raw --file scripts/fix1298-old-rows-read.sql > old-rows.txt
-- Local: --local in place of --prod.
-- =============================================================================
SET LOCAL statement_timeout = '180s';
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
  SELECT o.id, o.number, o.from_id, o.to_id, o.cents, COALESCE(n.n, 0) AS keyed_rows, k.key, k.to_id AS keyed_to, k.cents AS keyed_cents,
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
), edge AS (
  SELECT count(*) AS edges, round(sum(e.amount_cents) / 100.0) AS dollars
    FROM classed c
    CROSS JOIN LATERAL (
      SELECT ec.amount_cents FROM public.entity_connections ec
       WHERE ec.from_type = 'agency' AND ec.from_id = c.from_id AND ec.to_type = 'financial_entity' AND ec.to_id = c.to_id
         AND ec.connection_type = 'contract_award' AND c.id = ANY (ec.evidence_ids)
      OFFSET 0) e
   WHERE c.class IN ('twin', 'twin, over 25 % apart', 'renamed')
)
SELECT line FROM (
  SELECT 1 AS section, -sum(cents)::numeric AS ord, jsonb_build_object('section', 'class', 'class', class, 'rows', count(*),
         'old_dollars', round(sum(cents) / 100.0), 'keyed_dollars', round(sum(keyed_cents) / 100.0)) AS line
    FROM classed GROUP BY class
  UNION ALL
  SELECT 2, -c.cents, jsonb_build_object('section', 'row', 'class', c.class, 'number', c.number, 'old_cents', c.cents, 'key', c.key, 'keyed_cents', c.keyed_cents, 'keyed_rows', c.keyed_rows,
         'recipient', (SELECT fe.display_name FROM public.financial_entities fe WHERE fe.id = c.to_id),
         'keyed_recipient', (SELECT fe.display_name FROM public.financial_entities fe WHERE fe.id = c.keyed_to))
    FROM classed c
  UNION ALL
  SELECT 3, 0, jsonb_build_object('section', 'holder', 'table', 'entity_connections', 'edges_with_an_id_that_may_go', edges, 'their_dollars', dollars,
         'refreshed_by', 'the ec-crawl unit''s contracts arm, which builds every contract_award edge again when the rows have moved') FROM edge
  UNION ALL
  SELECT 4, 0, jsonb_build_object('section', 'end', 'rows', count(*)) FROM classed
) x ORDER BY section, ord, line->>'number';
