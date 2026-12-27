-- FIX-1568 (cc-506) — verified people whose congressional grant names a
-- district in the nine states that redrew for the 120th Congress.
--
--   node scripts/db-query.mjs --local --file scripts/fix1568-count-placed-constituents.sql
--   node scripts/db-query.mjs --prod  --file scripts/fix1568-count-placed-constituents.sql
--
-- An address check wrote the grant from the 119th's lines, and nothing moves it
-- when the lines do: the person keeps the old district's number, and the 120th's
-- member for that number, until they verify an address again or the grant ends
-- (two years after the check). `may_have_moved` leaves out the districts that
-- gained and lost no census block (`unmoved`, from the Census's block files for
-- both Congresses). Read-only.
WITH moved(state, unmoved) AS (VALUES
  ('AL', ARRAY['03','04','05']::text[]),
  ('CA', ARRAY['34','36','37','43']::text[]),
  ('FL', ARRAY['01','02','04','05','07']::text[]),
  ('LA', ARRAY[]::text[]),
  ('NC', ARRAY['02','04','05','06','07','08','09','10','11','12','13','14']::text[]),
  ('OH', ARRAY['03','11']::text[]),
  ('TN', ARRAY['01']::text[]),
  ('TX', ARRAY['19']::text[]),
  ('UT', ARRAY[]::text[]))
SELECT m.state,
       count(DISTINCT g.user_id) AS verified_people,
       count(DISTINCT g.user_id) FILTER (WHERE j.metadata->>'district_id' <> ALL (m.unmoved)) AS may_have_moved
  FROM moved m
  LEFT JOIN public.jurisdictions j
    ON j.type = 'district' AND j.metadata->>'chamber' = 'congressional' AND j.metadata->>'state_abbr' = m.state
  LEFT JOIN public.entity_grants g
    ON g.target_id = j.id AND g.target_type = 'jurisdiction' AND g.role = 'constituent'
   AND g.status = 'active' AND (g.expires_at IS NULL OR g.expires_at > now())
 GROUP BY 1 ORDER BY 1;
