-- =============================================================================
-- FIX-1475 (cc-363 B12) — READ the second profiles Craig saw on 2026-12-04
-- (19:02 / 19:11 PST): Sherrod Brown and Eric Swalwell each show a second,
-- candidate profile; Tony Gonzales and Marjorie Taylor Greene show one.
-- Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: fix1475-read-first-nightly.sql counts people and links;
-- fix1464-read-day-after.sql counts the promoted rows by tier. Neither prints
-- a named row beside the other rows that carry its name, which is what the
-- look needs. A name decides nothing here: it only finds the rows Craig saw.
--
-- Reads, for each of the four rows (Brown d758a091, Gonzales 5aaf9669,
-- Swalwell d217e4d2, Greene 42df9ecb) and every other officials row whose
-- full_name equals its own:
--   id, full_name, role_title, tier, is_active, is_synthetic, primary_source,
--   source_ids whole (the live, prior and retired FEC ids), metadata whole,
--   created_at, updated_at, term_start / term_end;
--   its official_person_links row (person, kind, ref, linked_at), if any, and
--   the person's other links;
--   its votes rows, counted through the official_id index;
--   official_redirects rows naming it, either side;
--   whether its created_at is after cc-345's apply (2026-12-01T02:27:57Z).
--
-- Plan: officials by id, then by full_name (a scan of officials is small);
-- votes by votes_official (index only); the link tables by their keys.
--
-- Run, from the primary checkout (EXPLAIN it first on prod: cc-363 Item 1):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1475-read-second-profiles.sql
-- =============================================================================
WITH seed(id, label) AS (
  VALUES ('d758a091-fa36-47d4-b2b0-e264d41f1fc2'::uuid, 'Brown'),
         ('5aaf9669-42ed-4442-999e-5d10a8916513'::uuid, 'Gonzales'),
         ('d217e4d2-b4a6-4402-99e0-23b79167c7a4'::uuid, 'Swalwell'),
         ('42df9ecb-0ab1-42fd-aa9c-02473f380e55'::uuid, 'Greene')
), named AS (
  SELECT s.label, s.id AS seed_id, o.full_name
    FROM seed s JOIN public.officials o ON o.id = s.id
), rows_ AS (
  SELECT n.label, n.seed_id, o.*
    FROM named n
    JOIN public.officials o ON o.full_name = n.full_name
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'seeds_found', (SELECT jsonb_object_agg(label, full_name) FROM named),
  'by_seed', (SELECT jsonb_object_agg(label, x) FROM (
     SELECT r.label, jsonb_agg(jsonb_build_object(
              'id', r.id, 'is_seed', r.id = r.seed_id,
              'full_name', r.full_name, 'role_title', r.role_title, 'tier', r.tier,
              'is_active', r.is_active, 'is_synthetic', r.is_synthetic,
              'primary_source', r.primary_source, 'source_ids', r.source_ids, 'metadata', r.metadata,
              'term_start', r.term_start, 'term_end', r.term_end,
              'created_at', r.created_at, 'updated_at', r.updated_at,
              'created_after_cc345_apply', r.created_at > '2026-12-01T02:27:57Z',
              'link', (SELECT to_jsonb(l) - 'official_id' FROM public.official_person_links l WHERE l.official_id = r.id),
              'person_links', (SELECT jsonb_agg(jsonb_build_object('official_id', l2.official_id, 'kind', l2.evidence_kind, 'ref', l2.evidence_ref) ORDER BY l2.evidence_kind, l2.official_id)
                                 FROM public.official_person_links l1
                                 JOIN public.official_person_links l2 ON l2.person_id = l1.person_id
                                WHERE l1.official_id = r.id),
              'votes', (SELECT count(*) FROM public.votes v WHERE v.official_id = r.id),
              'redirects', (SELECT jsonb_agg(to_jsonb(d)) FROM public.official_redirects d WHERE d.old_id = r.id OR d.new_id = r.id)
            ) ORDER BY r.id = r.seed_id DESC, r.created_at) AS x
       FROM rows_ r
      GROUP BY r.label) g),
  'rows_by_seed', (SELECT jsonb_object_agg(label, n) FROM (SELECT label, count(*) AS n FROM rows_ GROUP BY 1) c)
)) AS b12;
