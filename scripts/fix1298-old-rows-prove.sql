-- =============================================================================
-- scripts/fix1298-old-rows-prove.sql — FIX-1298 (cc-503) — do the index ranges in
-- scripts/fix1298-old-rows-read.sql and -delete.sql find every row the whole index
-- does, on THIS database? READ-ONLY, ONE statement, one line back.
--
-- The ranges lean on how the database orders text, and the clone's order need not
-- be prod's. On the clone (ICU, en-US) both forms find 1,925 old numbers and 1,390
-- keyed keys.
--
-- RUN IT BEFORE THE LOAD, while the table is vacuumed: it reads the whole unique
-- index twice, 8 s warm on the clone and about two minutes cold. After a load it
-- would take far longer. `ok` has to be true. If it is not, do not run the read or
-- the delete.
-- From the PRIMARY:
--   node scripts/db-query.mjs --prod --raw --file scripts/fix1298-old-rows-prove.sql
-- =============================================================================
SET LOCAL statement_timeout = '600s';
WITH whole_old AS MATERIALIZED (
  SELECT fr.usaspending_award_id AS number FROM public.financial_relationships fr
   WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
), whole_keyed AS MATERIALIZED (
  SELECT fr.usaspending_award_id AS key
    FROM public.financial_relationships fr JOIN whole_old o ON o.number = split_part(fr.usaspending_award_id, '_', 3)
   WHERE fr.usaspending_award_id IS NOT NULL AND fr.usaspending_award_id ~ '^CONT_'
), range_old AS MATERIALIZED (
  SELECT fr.usaspending_award_id AS number FROM public.financial_relationships fr
   WHERE fr.usaspending_award_id < 'ASST_' AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
  UNION ALL
  SELECT fr.usaspending_award_id FROM public.financial_relationships fr
   WHERE fr.usaspending_award_id >= 'ASST_Z' AND fr.usaspending_award_id < 'CONT_' AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
  UNION ALL
  SELECT fr.usaspending_award_id FROM public.financial_relationships fr
   WHERE fr.usaspending_award_id >= 'CONT_Z' AND fr.usaspending_award_id !~ '^(CONT|ASST)_'
), range_keyed AS MATERIALIZED (
  SELECT k.key
    FROM range_old o CROSS JOIN (VALUES ('CONT_AWD_'), ('CONT_IDV_')) t(kind)
    CROSS JOIN LATERAL (
      SELECT fr.usaspending_award_id AS key FROM public.financial_relationships fr
       WHERE fr.usaspending_award_id >= t.kind || o.number || '_' AND fr.usaspending_award_id < t.kind || o.number || '_Z'
         AND split_part(fr.usaspending_award_id, '_', 3) = o.number
      OFFSET 0) k
), differ AS (
  SELECT (SELECT count(*) FROM (TABLE whole_old EXCEPT ALL TABLE range_old) x) + (SELECT count(*) FROM (TABLE range_old EXCEPT ALL TABLE whole_old) x) AS old_numbers,
         (SELECT count(*) FROM (TABLE whole_keyed EXCEPT ALL TABLE range_keyed) x) + (SELECT count(*) FROM (TABLE range_keyed EXCEPT ALL TABLE whole_keyed) x) AS keyed_keys
)
SELECT jsonb_build_object('ok', d.old_numbers = 0 AND d.keyed_keys = 0, 'old_numbers', (SELECT count(*) FROM whole_old), 'keyed_keys', (SELECT count(*) FROM whole_keyed),
       'differ', jsonb_build_object('old_numbers', d.old_numbers, 'keyed_keys', d.keyed_keys), 'collation', db.datcollate, 'provider', db.datlocprovider)
  FROM differ d, pg_database db WHERE db.datname = current_database();
