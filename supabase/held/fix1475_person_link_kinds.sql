-- supabase/held/fix1475_person_link_kinds.sql
--
-- NOT A MIGRATION YET. cc-377 (D10) wrote this file outside
-- supabase/migrations/, so that no push carries it before its own prompt. The
-- next prompt moves it into supabase/migrations/ with one `git mv`, the SQL
-- below this header unchanged, and pushes it as its own class-P push, on
-- Craig's go. Until then prod's CHECK names four kinds, and the linker's two
-- new kinds (below) cannot be written there: an --apply of a manifest that
-- plans one is refused row by row by the CHECK, inside the person's
-- transaction, and writes nothing for that person.
--
-- FIX-1475 (cc-377 D4, D6, D10) — two more evidence kinds on
-- public.official_person_links, and the one-primary index over both page-row
-- kinds:
--   feed_wikidata_id   K4: a row whose OWN source key (source_ids.wikidata_id
--                      on a wikidata_agency_leadership row) equals the
--                      congress-legislators feeds' id.wikidata for the
--                      person's bioguide
--   primary_reviewed   D4 / X1a: the person's page row when no row of the
--                      person carries a bioguide (the president), named by a
--                      reviewed line's seed: key
-- `reviewed` (K3) is in the CHECK since 20261202001000; the linker writes it
-- from cc-377 on (packages/data/src/pipelines/congress/person-links-reviewed.tsv).
--
-- official_person_links_one_primary is rebuilt so that a person holds ONE
-- page-row link of EITHER kind: two primary_bioguide, two primary_reviewed, or
-- one of each on one person are all refused (23505).
--
-- No BEGIN / COMMIT: `db-query.mjs --file` runs it as one transaction, and the
-- clone tests run it inside their own. Idempotent: DROP … IF EXISTS then ADD /
-- CREATE, so a second application changes nothing. ADD CONSTRAINT validates
-- the table's rows (561 on prod at cc-372; four kinds, every one inside the
-- six), and the index is rebuilt over them, each under the table's ACCESS
-- EXCLUSIVE lock for the statement — milliseconds at this size.
--
-- CLASS: P. A CHECK widened, a partial unique index rebuilt, two table
-- comments, and a read-back that RAISEs on a miss. No row is written.
-- ROLLBACK: scripts/fix1475-revert-person-link-kinds.sql (it refuses while a
-- row of either new kind exists: delete those links first).
-- =============================================================================

ALTER TABLE public.official_person_links
  DROP CONSTRAINT IF EXISTS official_person_links_evidence_kind_check;
ALTER TABLE public.official_person_links
  ADD CONSTRAINT official_person_links_evidence_kind_check
  CHECK (evidence_kind IN ('primary_bioguide', 'feed_fec_id', 'executive_bioguide', 'reviewed', 'feed_wikidata_id', 'primary_reviewed'));

DROP INDEX IF EXISTS public.official_person_links_one_primary;
CREATE UNIQUE INDEX official_person_links_one_primary
  ON public.official_person_links (person_id) WHERE evidence_kind IN ('primary_bioguide', 'primary_reviewed');

COMMENT ON TABLE public.people IS
  'FIX-1475: one row a person who holds one or more officials rows (a row is a role). primary_official_id is the person''s page row, whose /officials/[id] is the person''s page: the row carrying the bioguide (primary_bioguide), or, for a person none of whose rows carries one, the seed row a reviewed line names (primary_reviewed, cc-377). Linked by keys only (official_person_links.evidence_kind), never by a name.';

COMMENT ON TABLE public.official_person_links IS
  'FIX-1475: an officials row that belongs to a person (at most one: official_id is the key). evidence_kind is the key that linked it — primary_bioguide or primary_reviewed (the page row, one a person), feed_fec_id (K1), executive_bioguide (K2), reviewed (K3, the reviewed list), feed_wikidata_id (K4, the row''s own wikidata_id); evidence_ref names that key. Both officials FKs cascade: a deleted row takes its link, a deleted primary its person.';

-- ═══════════════════════════════════════════════════════════════════════════
-- read-back — RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_missing text[] := '{}';
  v_check   text;
  v_index   text;
  v_links   bigint;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
   WHERE conname = 'official_person_links_evidence_kind_check' AND conrelid = 'public.official_person_links'::regclass;
  IF v_check IS DISTINCT FROM
     'CHECK ((evidence_kind = ANY (ARRAY[''primary_bioguide''::text, ''feed_fec_id''::text, ''executive_bioguide''::text, ''reviewed''::text, ''feed_wikidata_id''::text, ''primary_reviewed''::text])))' THEN
    v_missing := v_missing || format('evidence_kind CHECK reads %s', v_check);
  END IF;

  SELECT pg_get_indexdef('public.official_person_links_one_primary'::regclass) INTO v_index;
  IF v_index IS DISTINCT FROM
     'CREATE UNIQUE INDEX official_person_links_one_primary ON public.official_person_links USING btree (person_id) WHERE (evidence_kind = ANY (ARRAY[''primary_bioguide''::text, ''primary_reviewed''::text]))' THEN
    v_missing := v_missing || format('official_person_links_one_primary reads %s', v_index);
  END IF;

  SELECT count(*) INTO v_links FROM public.official_person_links;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1475 kinds] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1475 kinds] read-back ok: six evidence kinds; one page-row link a person over primary_bioguide and primary_reviewed; official_person_links % rows', v_links;
END $$;
