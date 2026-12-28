-- supabase/held/fix1563_state_campaign_money.sql
--
-- HELD, NOT A MIGRATION (cc-517). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one `git mv`.
-- On the clone it is applied by hand:
--   node scripts/db-query.mjs --local --file supabase/held/fix1563_state_campaign_money.sql
-- Its revert is beside it: fix1563_state_campaign_money_revert.sql.
--
-- FIX-1563: money raised for state office, from each state's own files, in two
-- tables of its own. Nothing of it goes into financial_relationships,
-- financial_entities or entity_connections, so no rollup, crawl arm, tag pass or
-- graph reads it. Illinois is the first state. The writer, and the only one, is
-- packages/data/src/pipelines/state-campaign/ (docs/OPERATIONS.md §State campaign
-- money, Illinois).
--
--   state_campaign_totals  one row an official, state and two-year cycle
--   state_campaign_donors  that official and cycle's first 100 named donors
--
-- DELETES: both are derived, and the next run writes them again, so a deleted
-- `officials` row takes its rows with it (ON DELETE CASCADE). For the same reason
-- neither is in promote_candidate_to_elected()'s rewrite list (the FIX-761
-- surface contract): the run matches officials to committees afresh each time.
--
-- GRANTS: vote_rolls' shape. RLS on, one SELECT policy to anon and
-- authenticated; SELECT, INSERT, UPDATE and DELETE to service_role alone.
--
-- Idempotent: a second application changes nothing. No BEGIN / COMMIT:
-- `db-query.mjs --file` runs it as one transaction, and the clone test runs it
-- inside its own. CLASS: P. Two empty tables and a read-back that RAISEs.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.state_campaign_totals (
  official_id                 uuid     NOT NULL
                                       CONSTRAINT state_campaign_totals_official_id_fkey
                                         REFERENCES public.officials (id) ON DELETE CASCADE,
  state                       text     NOT NULL
                                       CONSTRAINT state_campaign_totals_state_check CHECK (state ~ '^[A-Z]{2}$'),
  cycle                       smallint NOT NULL
                                       CONSTRAINT state_campaign_totals_cycle_check CHECK (cycle % 2 = 0),
  committees                  jsonb    NOT NULL,
  state_total_cents           bigint   NOT NULL,
  contributions_cents         bigint   NOT NULL,
  transfers_in_cents          bigint   NOT NULL,
  loans_cents                 bigint   NOT NULL,
  other_receipts_cents        bigint   NOT NULL,
  not_itemized_cents          bigint   NOT NULL,
  in_kind_cents               bigint   NOT NULL,
  in_kind_not_itemized_cents  bigint   NOT NULL,
  own_gifts_cents             bigint   NOT NULL,
  own_loans_cents             bigint   NOT NULL,
  named_donors                integer  NOT NULL,
  reports_through             date,
  notices                     integer  NOT NULL,
  notices_cents               bigint   NOT NULL,
  notices_in_kind_cents       bigint   NOT NULL,
  itemized_agrees             boolean  NOT NULL,
  file_date                   date     NOT NULL,
  CONSTRAINT state_campaign_totals_pkey PRIMARY KEY (official_id, state, cycle)
);

COMMENT ON TABLE public.state_campaign_totals IS
  'FIX-1563: what an official''s own committees raised for state office in one two-year cycle (2025 and 2026 are 2026), from the state''s own files. Figures are the standing reports''; gifts reported since the last one are the notices_ columns, and are in no other figure but own_* and named_donors.';
COMMENT ON COLUMN public.state_campaign_totals.committees IS
  'The committees the figures come from: [{"id": the state''s number, "name": as registered, "status": "A" active | "F" final}].';
COMMENT ON COLUMN public.state_campaign_totals.state_total_cents IS
  'The state''s own total for the cycle''s standing reports: contributions, transfers in, loans and other receipts, small unnamed gifts included, in-kind not.';
COMMENT ON COLUMN public.state_campaign_totals.contributions_cents IS
  'Itemized rows of the standing reports, added up here. This, transfers_in, loans, other_receipts and not_itemized make state_total_cents when itemized_agrees.';
COMMENT ON COLUMN public.state_campaign_totals.transfers_in_cents IS
  'Itemized gifts from other political committees.';
COMMENT ON COLUMN public.state_campaign_totals.not_itemized_cents IS
  'The state''s figure for money whose givers the reports do not name.';
COMMENT ON COLUMN public.state_campaign_totals.in_kind_cents IS
  'Itemized goods and services given. In no total.';
COMMENT ON COLUMN public.state_campaign_totals.own_gifts_cents IS
  'Gifts to the official''s own committees from a person whose name reads as the official''s, notices included. own_loans_cents: the same for loans.';
COMMENT ON COLUMN public.state_campaign_totals.named_donors IS
  'Names that gave (contributions and transfers in, notices included). state_campaign_donors holds the first 100.';
COMMENT ON COLUMN public.state_campaign_totals.reports_through IS
  'The day the cycle''s last standing report runs to; NULL when the cycle has notices alone.';
COMMENT ON COLUMN public.state_campaign_totals.notices IS
  'Large gifts reported ahead of the next report (Illinois''s A-1: $1,000 or more). notices_cents is their money, notices_in_kind_cents their goods and services.';
COMMENT ON COLUMN public.state_campaign_totals.itemized_agrees IS
  'Our sum of the itemized rows (contributions, transfers in, loans, other receipts) equals the state''s own itemized figure to the cent.';
COMMENT ON COLUMN public.state_campaign_totals.file_date IS
  'The day the state made the files, by the state''s own clock.';

CREATE TABLE IF NOT EXISTS public.state_campaign_donors (
  official_id   uuid     NOT NULL
                         CONSTRAINT state_campaign_donors_official_id_fkey
                           REFERENCES public.officials (id) ON DELETE CASCADE,
  state         text     NOT NULL
                         CONSTRAINT state_campaign_donors_state_check CHECK (state ~ '^[A-Z]{2}$'),
  cycle         smallint NOT NULL
                         CONSTRAINT state_campaign_donors_cycle_check CHECK (cycle % 2 = 0),
  rank          smallint NOT NULL
                         CONSTRAINT state_campaign_donors_rank_check CHECK (rank BETWEEN 1 AND 100),
  donor         text     NOT NULL,
  kind          text     NOT NULL
                         CONSTRAINT state_campaign_donors_kind_check CHECK (kind IN ('person', 'organization', 'committee', 'candidate')),
  amount_cents  bigint   NOT NULL,
  gifts         integer  NOT NULL,
  CONSTRAINT state_campaign_donors_pkey PRIMARY KEY (official_id, state, cycle, rank)
);

COMMENT ON TABLE public.state_campaign_donors IS
  'FIX-1563: the first 100 named donors to an official''s own committees in one cycle, by dollars, from the state''s own files: contributions and transfers in, notices included; loans and in-kind are not here. A donor is a name: two people of one name are one row. No address, occupation or employer is read.';
COMMENT ON COLUMN public.state_campaign_donors.donor IS
  'The name as filed; a person''s is "Last, First".';
COMMENT ON COLUMN public.state_campaign_donors.kind IS
  'candidate: a person whose name reads as the official''s. person: filed with a first name. committee: most of its dollars were filed as transfers in. organization: the rest.';

ALTER TABLE public.state_campaign_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.state_campaign_donors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS state_campaign_totals_select ON public.state_campaign_totals;
CREATE POLICY state_campaign_totals_select ON public.state_campaign_totals
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS state_campaign_donors_select ON public.state_campaign_donors;
CREATE POLICY state_campaign_donors_select ON public.state_campaign_donors
  FOR SELECT TO anon, authenticated USING (true);

-- Supabase default-grants a new public table to anon, authenticated and
-- service_role, so the REVOKE names all of them.
REVOKE ALL ON TABLE public.state_campaign_totals, public.state_campaign_donors FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.state_campaign_totals, public.state_campaign_donors TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.state_campaign_totals, public.state_campaign_donors TO service_role;

NOTIFY pgrst, 'reload schema';

-- ═══════════════════════════════════════════════════════════════════════════
-- read-back: RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_missing text[] := '{}';
  v_got     text;
  t         text;
BEGIN
  SELECT string_agg(conname || ' ' || confdeltype::text, ', ' ORDER BY conname) INTO v_got
    FROM pg_constraint
   WHERE contype = 'f' AND conrelid IN ('public.state_campaign_totals'::regclass, 'public.state_campaign_donors'::regclass);
  IF v_got IS DISTINCT FROM 'state_campaign_donors_official_id_fkey c, state_campaign_totals_official_id_fkey c' THEN
    v_missing := v_missing || format('foreign keys read %s', v_got);
  END IF;

  FOREACH t IN ARRAY ARRAY['state_campaign_totals', 'state_campaign_donors'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', t)::regclass) THEN
      v_missing := v_missing || format('%s has RLS off', t);
    END IF;
    SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || pg_get_expr(polqual, polrelid), '; ')
      INTO v_got FROM pg_policy WHERE polrelid = format('public.%I', t)::regclass;
    IF v_got IS DISTINCT FROM t || '_select r {anon,authenticated} true' THEN
      v_missing := v_missing || format('%s policies read %s', t, v_got);
    END IF;
    SELECT string_agg(r || ':' || p, ' ' ORDER BY r, p) INTO v_got
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
           unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r, format('public.%I', t), p);
    IF v_got IS DISTINCT FROM 'anon:SELECT authenticated:SELECT service_role:DELETE service_role:INSERT service_role:SELECT service_role:UPDATE' THEN
      v_missing := v_missing || format('%s grants read %s', t, v_got);
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1563] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1563] state_campaign_totals and state_campaign_donors are here: RLS on, public read, written by service_role alone';
END $$;
