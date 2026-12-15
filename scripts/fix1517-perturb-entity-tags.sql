-- =============================================================================
-- FIX-1517 (cc-423 D7 step 2) — perturb entity_tags INSIDE the nightly rule
-- tagger's three scopes on the LOCAL clone, so the next tagger run has every
-- kind of difference to put right:
--
--   (1) DELETE 1,000 rows — 334 proposal rule, 333 official rule, 333
--       financial-entity rule industry. The next run must insert them again.
--   (2) CHANGE 1,000 rows — metadata (a key added) on 167 a type, and
--       display_label (a suffix) on 167 a type (+1 proposal each).
--       The next run must update them back, in place.
--   (3) INSERT ~1,000 rows no rule writes — tag 'fix1517_perturb', generated_by
--       'rule', on entities the scopes already tag (the source row's
--       tag_category, so a financial entity's lands in 'industry', inside the
--       scope). The next run must delete them as stale.
--   (4) FLIP five financial-entity industry keys rule → curated, and five
--       curated → rule. The next run must delete each flipped row (its
--       provenance is not the fresh set's) and insert the fresh one.
--
-- Rows are picked by md5(id) order within each entity_type, disjoint ranges
-- per kind, so no row is perturbed twice. One transaction (db-query's
-- --single-transaction); the last statement prints what was done.
-- LOCAL ONLY: a write, so --prod refuses it by construction (read-only).
--
-- Run: node scripts/db-query.mjs --local --file scripts/fix1517-perturb-entity-tags.sql
-- =============================================================================
CREATE TEMP TABLE fix1517_pick ON COMMIT DROP AS
SELECT e.id, e.entity_type, e.entity_id, e.tag_category,
       row_number() OVER (PARTITION BY e.entity_type ORDER BY md5(e.id::text)) AS rn
  FROM public.entity_tags e
 WHERE (e.entity_type = 'proposal' AND e.generated_by = 'rule')
    OR (e.entity_type = 'official' AND e.generated_by = 'rule')
    OR (e.entity_type = 'financial_entity' AND e.generated_by = 'rule' AND e.tag_category = 'industry');

CREATE TEMP TABLE fix1517_done (kind text, entity_type text, n bigint) ON COMMIT DROP;

-- (1) delete: rn 1–334 of proposals, 1–333 of the other two
WITH d AS (
  DELETE FROM public.entity_tags e
   USING fix1517_pick p
   WHERE e.id = p.id
     AND p.rn <= CASE p.entity_type WHEN 'proposal' THEN 334 ELSE 333 END
  RETURNING e.entity_type
)
INSERT INTO fix1517_done SELECT '1 deleted', entity_type, count(*) FROM d GROUP BY 2;

-- (2a) metadata: rn 401–567 (+568 for proposals)
WITH u AS (
  UPDATE public.entity_tags e
     SET metadata = coalesce(e.metadata, '{}'::jsonb) || '{"fix1517_perturb": true}'::jsonb
    FROM fix1517_pick p
   WHERE e.id = p.id
     AND p.rn BETWEEN 401 AND CASE p.entity_type WHEN 'proposal' THEN 568 ELSE 567 END
  RETURNING e.entity_type
)
INSERT INTO fix1517_done SELECT '2a metadata changed', entity_type, count(*) FROM u GROUP BY 2;

-- (2b) display_label: rn 601–767 (+768 for proposals)
WITH u AS (
  UPDATE public.entity_tags e
     SET display_label = e.display_label || ' (fix1517 perturb)'
    FROM fix1517_pick p
   WHERE e.id = p.id
     AND p.rn BETWEEN 601 AND CASE p.entity_type WHEN 'proposal' THEN 768 ELSE 767 END
  RETURNING e.entity_type
)
INSERT INTO fix1517_done SELECT '2b label changed', entity_type, count(*) FROM u GROUP BY 2;

-- (3) insert: one bogus rule row beside rn 801–1134 / 801–1133
WITH i AS (
  INSERT INTO public.entity_tags
         (entity_type, entity_id, tag, tag_category, display_label, display_icon, visibility,
          generated_by, confidence, pipeline_version, metadata)
  SELECT p.entity_type, p.entity_id, 'fix1517_perturb', p.tag_category, 'FIX-1517 perturb', NULL, 'secondary',
         'rule', 1.0, 'v1', '{"fix1517_perturb": "inserted"}'::jsonb
    FROM fix1517_pick p
   WHERE p.rn BETWEEN 801 AND CASE p.entity_type WHEN 'proposal' THEN 1134 ELSE 1133 END
  ON CONFLICT (entity_type, entity_id, tag, tag_category) DO NOTHING
  RETURNING entity_type
)
INSERT INTO fix1517_done SELECT '3 inserted', entity_type, count(*) FROM i GROUP BY 2;

-- (4a) five financial-entity rule industry keys → curated (rn 1201–1205)
WITH u AS (
  UPDATE public.entity_tags e
     SET generated_by = 'curated'
    FROM fix1517_pick p
   WHERE e.id = p.id
     AND p.entity_type = 'financial_entity'
     AND p.rn BETWEEN 1201 AND 1205
  RETURNING e.entity_type
)
INSERT INTO fix1517_done SELECT '4a rule -> curated', entity_type, count(*) FROM u GROUP BY 2;

-- (4b) five curated industry keys → rule
WITH c AS (
  SELECT e.id
    FROM public.entity_tags e
   WHERE e.entity_type = 'financial_entity' AND e.tag_category = 'industry' AND e.generated_by = 'curated'
     AND NOT EXISTS (SELECT 1 FROM fix1517_pick p WHERE p.id = e.id)
   ORDER BY md5(e.id::text)
   LIMIT 5
), u AS (
  UPDATE public.entity_tags e
     SET generated_by = 'rule'
    FROM c
   WHERE e.id = c.id
  RETURNING e.entity_type
)
INSERT INTO fix1517_done SELECT '4b curated -> rule', entity_type, count(*) FROM u GROUP BY 2;

SELECT kind, entity_type, n FROM fix1517_done
UNION ALL
SELECT 'total', NULL, sum(n) FROM fix1517_done
ORDER BY 1, 2;
