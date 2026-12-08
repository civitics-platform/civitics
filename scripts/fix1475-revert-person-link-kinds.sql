-- scripts/fix1475-revert-person-link-kinds.sql
--
-- FIX-1475 (cc-377 D10) — the revert of
-- supabase/migrations/20261208000000_fix1475_person_link_kinds.sql (cc-377
-- held it at supabase/held/; cc-378 made it a migration): the evidence_kind CHECK back to the four
-- kinds of 20261202001000, official_person_links_one_primary back to
-- primary_bioguide alone, and the two table comments back to that migration's
-- words. Every definition is restored as pg_get_constraintdef /
-- pg_get_indexdef print it, and the read-back below compares them exactly.
--
-- It REFUSES while a link of either new kind exists: ADD CONSTRAINT validates
-- every row, so a feed_wikidata_id or primary_reviewed row fails it (23514)
-- and the whole transaction rolls back. Delete those links first — a link is
-- one DELETE from undone, and a person left under two links is removed by the
-- linker's next --apply, or by hand.
--
-- Run:  node scripts/db-query.mjs --local --file scripts/fix1475-revert-person-link-kinds.sql
-- No BEGIN / COMMIT: --file runs it as one transaction. Writes no row.
-- =============================================================================

ALTER TABLE public.official_person_links
  DROP CONSTRAINT IF EXISTS official_person_links_evidence_kind_check;
ALTER TABLE public.official_person_links
  ADD CONSTRAINT official_person_links_evidence_kind_check
  CHECK (evidence_kind IN ('primary_bioguide', 'feed_fec_id', 'executive_bioguide', 'reviewed'));

DROP INDEX IF EXISTS public.official_person_links_one_primary;
CREATE UNIQUE INDEX official_person_links_one_primary
  ON public.official_person_links (person_id) WHERE evidence_kind = 'primary_bioguide';

COMMENT ON TABLE public.people IS
  'FIX-1475: one row a person who holds one or more officials rows (a row is a role). primary_official_id is the row carrying the bioguide, whose /officials/[id] is the person''s page. Linked by keys only (official_person_links.evidence_kind), never by a name.';

COMMENT ON TABLE public.official_person_links IS
  'FIX-1475: an officials row that belongs to a person (at most one: official_id is the key). evidence_kind is the key that linked it — primary_bioguide, feed_fec_id (K1), executive_bioguide (K2), reviewed (K3); evidence_ref names that key. Both officials FKs cascade: a deleted row takes its link, a deleted primary its person.';

DO $$
DECLARE
  v_missing text[] := '{}';
  v_check   text;
  v_index   text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
   WHERE conname = 'official_person_links_evidence_kind_check' AND conrelid = 'public.official_person_links'::regclass;
  IF v_check IS DISTINCT FROM
     'CHECK ((evidence_kind = ANY (ARRAY[''primary_bioguide''::text, ''feed_fec_id''::text, ''executive_bioguide''::text, ''reviewed''::text])))' THEN
    v_missing := v_missing || format('evidence_kind CHECK reads %s', v_check);
  END IF;
  SELECT pg_get_indexdef('public.official_person_links_one_primary'::regclass) INTO v_index;
  IF v_index IS DISTINCT FROM
     'CREATE UNIQUE INDEX official_person_links_one_primary ON public.official_person_links USING btree (person_id) WHERE (evidence_kind = ''primary_bioguide''::text)' THEN
    v_missing := v_missing || format('official_person_links_one_primary reads %s', v_index);
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1475 kinds revert] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1475 kinds revert] read-back ok: the four kinds of 20261202001000; one primary_bioguide link a person';
END $$;
