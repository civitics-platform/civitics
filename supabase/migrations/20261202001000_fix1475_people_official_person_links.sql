-- supabase/migrations/20261202001000_fix1475_people_official_person_links.sql
--
-- A MIGRATION SINCE cc-354. cc-350 wrote this file as
-- supabase/held/fix1475_people_official_person_links.sql, outside
-- supabase/migrations/, so that no push carried it before its own prompt.
-- cc-354 moved it here with one `git mv`, the SQL below this header unchanged,
-- to reach prod as its own class-P push. The linker
-- (packages/data/src/scripts/link-official-persons.ts) writes the tables;
-- nothing in the app reads them yet. The clone tests apply this file a second
-- time inside a transaction they roll back, which changes nothing.
--
-- FIX-1475 (cc-350 L1–L3) — one person, many role rows. A row in `officials`
-- is a role (Craig's P1, 2026-11-28). A person is a set of role rows, linked;
-- every fact stays on the row that produced it, and nothing is moved or merged.
--
-- THE TABLES.
--   people                 one row a person. `primary_official_id` is the row
--                          whose existing /officials/[id] page becomes the
--                          person's page (P3): the row that carries the
--                          bioguide. `display_name` is that row's name at link
--                          time; it is shown, never matched on.
--   official_person_links  one row an `officials` row that belongs to a person.
--                          `official_id` is the PRIMARY KEY, so a row belongs
--                          to at most one person. The primary row has a link
--                          too (`primary_bioguide`), at most one a person.
--
-- WHAT MAY LINK TWO ROWS (P2), as `evidence_kind`. Never a name.
--   primary_bioguide    the person's primary: the one row carrying the bioguide
--   feed_fec_id         K1: a candidate stub claiming an `id.fec` the
--                       congress-legislators feeds list for that bioguide only
--   executive_bioguide  K2: an executive seed row, through executive.json's
--                       current holder of its office (office and term start)
--   reviewed            K3: a reviewed list in the repo (not built yet)
-- `evidence_ref` names the key itself (the bioguide, the feed and id, the
-- executive.json term), never a uuid alone. The linker is
-- packages/data/src/scripts/link-official-persons.ts (docs/OPERATIONS.md
-- §Person links).
--
-- DELETES (L2): an `officials` delete behaves exactly as it does today. Both
-- foreign keys to `officials` are ON DELETE CASCADE, and a link cascades from
-- its person. Deleting a sibling removes its link and the person stays;
-- deleting a primary dissolves the person and its links, and the linker
-- re-derives it on its next run. The paths that delete an `officials` row —
-- promote_candidate_to_elected() (20261126005000: it deletes the elected row,
-- which is the bioguide primary, after moving every surface it knows),
-- scripts/fix1429-delete-executive-seed-duplicates.sql (run, one-off),
-- seed/franklin/reset.ts (synthetic rows only) — name neither table and need
-- not: a cascade runs as the referencing table's owner, so a service_role
-- promotion is not refused by these grants. These tables are DELIBERATELY NOT
-- in promote_candidate_to_elected()'s rewrite list (the FIX-761 surface
-- contract): a link is derived from keys, and a moved link would carry a
-- person across a promotion the keys have not re-read. No merge or promotion
-- path enumerates the foreign keys to `officials` (cc-350 read 2).
--
-- GRANTS: vote_rolls' shape (20261127000000). RLS on, one SELECT policy to
-- anon and authenticated, SELECT to both; SELECT, INSERT, UPDATE and DELETE to
-- service_role (a person with fewer than two links is removed, and a reviewed
-- unlink is a DELETE). The linker connects as postgres.
--
-- No function and no trigger but `people.updated_at`'s (public.set_updated_at,
-- as vote_rolls). Idempotent: CREATE … IF NOT EXISTS, DROP … IF EXISTS then
-- CREATE, REVOKE then GRANT, so a second application changes nothing. No
-- BEGIN / COMMIT: `db-query.mjs --file` runs it as one transaction, and the
-- clone tests run it inside their own.
--
-- CLASS: P. Two empty tables, an index, a trigger, two policies, the grants,
-- and a read-back that RAISEs on a miss.
-- ROLLBACK: DROP TABLE public.official_person_links, public.people;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.people (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name         text        NOT NULL,
  primary_official_id  uuid        NOT NULL
                                   CONSTRAINT people_primary_official_id_key UNIQUE
                                   CONSTRAINT people_primary_official_id_fkey
                                     REFERENCES public.officials (id) ON DELETE CASCADE,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.people IS
  'FIX-1475: one row a person who holds one or more officials rows (a row is a role). primary_official_id is the row carrying the bioguide, whose /officials/[id] is the person''s page. Linked by keys only (official_person_links.evidence_kind), never by a name.';

CREATE TABLE IF NOT EXISTS public.official_person_links (
  official_id    uuid        PRIMARY KEY
                             CONSTRAINT official_person_links_official_id_fkey
                               REFERENCES public.officials (id) ON DELETE CASCADE,
  person_id      uuid        NOT NULL
                             CONSTRAINT official_person_links_person_id_fkey
                               REFERENCES public.people (id) ON DELETE CASCADE,
  evidence_kind  text        NOT NULL
                             CONSTRAINT official_person_links_evidence_kind_check
                               CHECK (evidence_kind IN ('primary_bioguide', 'feed_fec_id', 'executive_bioguide', 'reviewed')),
  evidence_ref   text        NOT NULL
                             CONSTRAINT official_person_links_evidence_ref_check
                               CHECK (btrim(evidence_ref) <> ''),
  linked_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.official_person_links IS
  'FIX-1475: an officials row that belongs to a person (at most one: official_id is the key). evidence_kind is the key that linked it — primary_bioguide, feed_fec_id (K1), executive_bioguide (K2), reviewed (K3); evidence_ref names that key. Both officials FKs cascade: a deleted row takes its link, a deleted primary its person.';

CREATE INDEX IF NOT EXISTS official_person_links_person_id_idx
  ON public.official_person_links (person_id);

-- At most one primary link a person.
CREATE UNIQUE INDEX IF NOT EXISTS official_person_links_one_primary
  ON public.official_person_links (person_id) WHERE evidence_kind = 'primary_bioguide';

DROP TRIGGER IF EXISTS people_updated_at ON public.people;
CREATE TRIGGER people_updated_at BEFORE UPDATE ON public.people
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.official_person_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS people_select ON public.people;
CREATE POLICY people_select ON public.people
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS official_person_links_select ON public.official_person_links;
CREATE POLICY official_person_links_select ON public.official_person_links
  FOR SELECT TO anon, authenticated USING (true);

-- Supabase default-grants a new public table to anon, authenticated and
-- service_role, so the REVOKE names all of them.
REVOKE ALL ON TABLE public.people, public.official_person_links FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.people, public.official_person_links TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.people, public.official_person_links TO service_role;

NOTIFY pgrst, 'reload schema';

-- ═══════════════════════════════════════════════════════════════════════════
-- read-back — RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_missing text[] := '{}';
  v_cols    text;
  v_fks     text;
  v_check   text;
  v_pol     text;
  v_rls     text;
  v_people  bigint;
  v_links   bigint;
  t         text;
BEGIN
  SELECT string_agg(table_name || '.' || column_name, ',' ORDER BY table_name, ordinal_position) INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name IN ('people', 'official_person_links');
  IF v_cols IS DISTINCT FROM
     'official_person_links.official_id,official_person_links.person_id,official_person_links.evidence_kind,official_person_links.evidence_ref,official_person_links.linked_at,'
     'people.id,people.display_name,people.primary_official_id,people.created_at,people.updated_at' THEN
    v_missing := v_missing || format('columns read %s', v_cols);
  END IF;

  SELECT string_agg(conname || ' ' || confdeltype::text, ',' ORDER BY conname) INTO v_fks
    FROM pg_constraint
   WHERE contype = 'f' AND conrelid IN ('public.people'::regclass, 'public.official_person_links'::regclass);
  IF v_fks IS DISTINCT FROM
     'official_person_links_official_id_fkey c,official_person_links_person_id_fkey c,people_primary_official_id_fkey c' THEN
    v_missing := v_missing || format('foreign keys read %s (every one must be ON DELETE CASCADE)', v_fks);
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
   WHERE conname = 'official_person_links_evidence_kind_check' AND conrelid = 'public.official_person_links'::regclass;
  IF v_check IS NULL OR v_check NOT LIKE '%primary_bioguide%feed_fec_id%executive_bioguide%reviewed%' THEN
    v_missing := v_missing || format('evidence_kind CHECK reads %s', v_check);
  END IF;

  SELECT string_agg(c.relname || ' ' || c.relrowsecurity::text, ',' ORDER BY c.relname) INTO v_rls
    FROM pg_class c WHERE c.oid IN ('public.people'::regclass, 'public.official_person_links'::regclass);
  IF v_rls IS DISTINCT FROM 'official_person_links true,people true' THEN
    v_missing := v_missing || format('RLS reads %s', v_rls);
  END IF;

  SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || pg_get_expr(polqual, polrelid), '; ' ORDER BY polname)
    INTO v_pol FROM pg_policy WHERE polrelid IN ('public.people'::regclass, 'public.official_person_links'::regclass);
  IF v_pol IS DISTINCT FROM 'official_person_links_select r {anon,authenticated} true; people_select r {anon,authenticated} true' THEN
    v_missing := v_missing || format('policies read %L', v_pol);
  END IF;

  FOREACH t IN ARRAY ARRAY['public.people', 'public.official_person_links'] LOOP
    IF NOT has_table_privilege('anon', t, 'SELECT')
       OR NOT has_table_privilege('authenticated', t, 'SELECT')
       OR has_table_privilege('anon', t, 'INSERT')
       OR has_table_privilege('anon', t, 'DELETE')
       OR has_table_privilege('authenticated', t, 'UPDATE')
       OR has_table_privilege('authenticated', t, 'DELETE')
       OR NOT has_table_privilege('service_role', t, 'INSERT')
       OR NOT has_table_privilege('service_role', t, 'UPDATE')
       OR NOT has_table_privilege('service_role', t, 'DELETE')
       OR has_table_privilege('service_role', t, 'TRUNCATE') THEN
      v_missing := v_missing || format('%s grants differ: SELECT to anon/authenticated; SELECT/INSERT/UPDATE/DELETE to service_role; nothing else', t);
    END IF;
  END LOOP;

  SELECT count(*) INTO v_people FROM public.people;
  SELECT count(*) INTO v_links FROM public.official_person_links;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1475] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1475] read-back ok: people % rows, official_person_links % rows; three FKs ON DELETE CASCADE; RLS on; policies %',
    v_people, v_links, v_pol;
END $$;
