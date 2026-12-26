-- =============================================================================
-- scripts/fix1298-old-rows-read.sql — FIX-1298 (cc-499) — the contract rows of
-- the API loader retired in May 2026, and which of them now count twice.
-- READ-ONLY, ONE statement. Run it before scripts/fix1298-old-rows-delete.sql,
-- whose two lists and count come from here, and again after.
--
-- An old row is keyed by a bare contract number (HT940216C0001) and holds
-- April's total. The bulk loader keys by USASpending's award key
-- (CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-) and never touches it, so once the
-- keyed row holds the award's total too, the award counts twice.
--
-- A TWIN is an old row with exactly one keyed row of the same number AND the same
-- recipient, and that row reached by the load (it has amount_basis). Not the
-- number alone: 0002 is 64 other companies' order too. Not the agency: the old
-- rows name the Treasury where the keyed one names the IRS.
--
-- Output, one row a line:
--   class   the old rows by class, with both sides' dollars
--             twin                                what the delete takes
--             twin, keyed row not labelled        not reached by the load, or one
--                                                 payment and right already: kept
--             several keyed rows, same recipient  kept
--             only another recipient              kept; listed whole as `odd`
--             no keyed row                        kept at April's total
--   differs each twin whose two amounts are over 25 % of the keyed one apart. The
--           delete needs each of them in one of its two lists, by number
--   odd     each old row whose number only other recipients carry: how many keyed
--           rows, and the five largest
--   holder  what else holds an old row's id: the contract_award edges. No foreign
--           key does, and on the clone no other column of 139 tables did
--
-- It reads the award keys twice, from their unique index, and only the rows it
-- prints from the table (10 s on the clone).
-- From the PRIMARY (the worktree's .env.local.prod is a stub):
--   node scripts/db-query.mjs --prod --file scripts/fix1298-old-rows-read.sql
-- Local: --local in place of --prod.
-- =============================================================================
SET LOCAL statement_timeout = '180s';
WITH old_key AS MATERIALIZED (
  SELECT fr.usaspending_award_id AS number FROM public.financial_relationships fr
   WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
), keyed_key AS MATERIALIZED (
  SELECT fr.usaspending_award_id AS key, o.number
    FROM public.financial_relationships fr JOIN old_key o ON o.number = split_part(fr.usaspending_award_id, '_', 3)
   WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id ~ '^CONT_'
), old AS MATERIALIZED (
  SELECT fr.id, o.number, fr.from_id, fr.to_id, fr.amount_cents
    FROM old_key o JOIN public.financial_relationships fr ON fr.usaspending_award_id = o.number AND fr.relationship_type = 'contract'
), keyed AS MATERIALIZED (
  SELECT kk.key, kk.number, k.from_id, k.to_id, k.amount_cents, k.metadata ? 'amount_basis' AS reached
    FROM keyed_key kk JOIN public.financial_relationships k ON k.usaspending_award_id = kk.key AND k.relationship_type = 'contract'
), same AS MATERIALIZED (
  SELECT o.id, count(*) AS n, bool_and(k.reached) AS reached, min(k.key) AS key, min(k.amount_cents) AS cents, min(k.from_id::text)::uuid AS agency_id
    FROM old o JOIN keyed k ON k.number = o.number AND k.to_id = o.to_id
   GROUP BY o.id
), classed AS MATERIALIZED (
  SELECT o.*, s.key, s.cents AS keyed_cents, s.agency_id,
         CASE WHEN s.n > 1 THEN 'several keyed rows, same recipient'
              WHEN s.n = 1 AND s.reached THEN 'twin'
              WHEN s.n = 1 THEN 'twin, keyed row not labelled'
              WHEN EXISTS (SELECT 1 FROM keyed k WHERE k.number = o.number) THEN 'only another recipient'
              ELSE 'no keyed row' END AS class
    FROM old o LEFT JOIN same s ON s.id = o.id
), edge AS (
  SELECT count(*) AS edges, round(sum(e.amount_cents) / 100.0) AS dollars
    FROM classed c
    JOIN public.entity_connections e
      ON e.from_type = 'agency' AND e.from_id = c.from_id AND e.to_type = 'financial_entity' AND e.to_id = c.to_id
     AND e.connection_type = 'contract_award' AND c.id = ANY (e.evidence_ids)
   WHERE c.class = 'twin'
)
SELECT line FROM (
  SELECT 1 AS section, -sum(amount_cents)::numeric AS ord, jsonb_build_object('section', 'class', 'class', class, 'rows', count(*),
         'old_dollars', round(sum(amount_cents) / 100.0), 'keyed_dollars', round(sum(keyed_cents) / 100.0)) AS line
    FROM classed GROUP BY class
  UNION ALL
  SELECT 2, -abs(c.amount_cents - c.keyed_cents), jsonb_build_object('section', 'differs', 'number', c.number, 'recipient', fe.display_name,
         'old_dollars', round(c.amount_cents / 100.0), 'keyed_dollars', round(c.keyed_cents / 100.0), 'key', c.key,
         'old_agency', oa.name, 'keyed_agency', ka.name)
    FROM classed c
    LEFT JOIN public.financial_entities fe ON fe.id = c.to_id
    LEFT JOIN public.agencies oa ON oa.id = c.from_id
    LEFT JOIN public.agencies ka ON ka.id = c.agency_id
   WHERE c.class = 'twin' AND abs(c.amount_cents - c.keyed_cents) > 0.25 * abs(c.keyed_cents)
  UNION ALL
  SELECT 3, -c.amount_cents, jsonb_build_object('section', 'odd', 'number', c.number, 'recipient', fe.display_name, 'old_dollars', round(c.amount_cents / 100.0),
         'keyed_rows', (SELECT count(*) FROM keyed k WHERE k.number = c.number),
         'largest', (SELECT jsonb_agg(jsonb_build_object('key', t.key, 'recipient', t.recipient, 'dollars', t.dollars, 'reached', t.reached))
                       FROM (SELECT k.key, kf.display_name AS recipient, round(k.amount_cents / 100.0) AS dollars, k.reached
                               FROM keyed k LEFT JOIN public.financial_entities kf ON kf.id = k.to_id
                              WHERE k.number = c.number ORDER BY k.amount_cents DESC LIMIT 5) t))
    FROM classed c LEFT JOIN public.financial_entities fe ON fe.id = c.to_id
   WHERE c.class = 'only another recipient'
  UNION ALL
  SELECT 4, 0, jsonb_build_object('section', 'holder', 'table', 'entity_connections', 'edges_with_a_twins_id', edges, 'their_dollars', dollars,
         'refreshed_by', 'the ec-crawl unit''s contracts arm, which builds every contract_award edge again each cycle') FROM edge
) x ORDER BY section, ord;
