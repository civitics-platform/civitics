# FIX-1317: the rebuilt guards, read on prod (cc-390, read-only)

Read 2026-12-10 04:57:41Z and 04:57:48Z on prod. Two read-only statements, each
through `node scripts/db-query.mjs --prod --timeout 15s --file <statement>` from
the primary checkout (one `SET TRANSACTION READ ONLY` transaction each). No
write, no `--call`, no push. The prompt allowed three; the spare was not used.

The file read is `supabase/held/fix1317_canary_reads_job_registry.sql` as rebuilt
by cc-390 (commit `e651490e`). Its C4 reads each of the ten notes in parts (its
lead, the mirrors clause, its one `Revert:` pointer) and never by md5. Each
statement was generated from that file's own text, so every predicate below is
the file's verbatim. `INTO v_bad` is removed, as in cc-380's statement 3b. C4's
parts sit in a CTE named `fix1317_c4`, as the file's temp table is named.

## The answer

- **Statement 1.** C4: no bad row, **10 matched**. C5: no bad row, **7
  matched**. The function is `56287b117254af747145384038b4b2ea` (the old body),
  head `20261208003000` / 594.
- **All seventeen rows equal the before-file**
  (`docs/audits/2026-12-09-fix1317-prod-before.json`, cc-380, 2026-12-09
  01:26:52Z) on `cadence_hours` and `md5(note)`. None is held or retired. No
  row differs, so none is printed beside it.
- **Statement 2.** **Thirty `true`** (ten rows × three):
  - the inverse of the new note equals prod's note;
  - the text after the replaced parts is byte-equal;
  - the `FIX-NNNN (cc-NNN) — ` prefix is byte-equal.
- On the five rows whose notes are prod's own (cc-380), the new note keeps
  prod's verdict:

| pipeline | prod's verdict, before | after | note md5 |
|---|---|---|---|
| contract_flow_rollups_rebuild | `ok: recent_min 1156.4999 / threshold 3396.0501 s/1k = 0.341, denominator rows_written` | byte-equal | `7a81b7f4` → `ffbf4c1a` |
| donor_party_rollup_refresh | `insufficient_data: recent_min 8.6222 / threshold 60.9669 s/1k = 0.141, denominator rows_written` | byte-equal | `151af2ca` → `b6e17cfc` |
| group_donor_rollup_refresh | `insufficient_data: recent_min 2.1496 / threshold 0.8803 s/1k = 2.442, denominator rows_written` | byte-equal | `0f841409` → `8be814dc` |
| run_rule_taggers | `ok: recent_min 0.1984 / threshold 2.1673 s/1k = 0.092, denominator desired_rows` | byte-equal | `57a5e2f8` → `a8796c8d` |
| treemap_individuals_global_refresh | `ok: recent_min 303.3356 / threshold 682.5174 s/1k = 0.444, denominator rows_written` | byte-equal | `8d61636c` → `41204f77` |

The other five new notes have the md5s that cc-371's literals carried on the
clone (`a60e97c7`, `86c6a359`, `01c85b0a`, `bd11b661`, `28bd8f38`). Their old
notes are equal on both databases, so the replacement writes the same bytes.

## Statement 1

```sql
-- cc-390 R2, statement 1 (read-only): the rebuilt FIX-1317 file's C4 and C5 guard
-- predicates verbatim, INTO v_bad removed (as cc-380's statement 3b). C4's parts sit
-- in a CTE named as the file's temp table, fix1317_c4; C5's VALUES are the guard's.
-- Each guard's bad rows (expect NULL), the rows each UPDATE's WHERE matches (expect
-- 10 and 7), the function's md5, the head, and the seventeen rows' pipeline,
-- cadence_hours and md5(note) beside the before-file's (cc-380, 2026-12-09 01:26:52Z).
WITH fix1317_c4(pipeline, was_hours, lead, was_clause, now_clause, revert_to) AS (VALUES
  ('agency_staffing_rollup_refresh', 168, 'FIX-1378 (cc-259) — agency-staffing-rollup-refresh ',
   'cadence row (168 h mirrors `by 5 0 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 5 0 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('contract_flow_rollups_rebuild', 168, 'FIX-1382 (cc-263) — contract-flow-rollups-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 4` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 4` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1382-revert-convert-contract-flow-hold.sql'),
  ('donor_party_rollup_refresh', 168, 'FIX-1378 (cc-259) — donor-party-rollup-refresh ',
   'cadence row (168 h mirrors `by 0 15 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 15 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('donor_rollup_refresh', 12, 'FIX-1316 (cc-234) — donor-rollup-refresh RETURNED via job_registry (stale_after 12 hours)',
   '; cadence_hours mirrors the registry rule for the canary until it reads job_registry (FIX-1317)',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1316-revert-donor-rollup-return.sql'),
  ('financial_entity_inbound_rollup', 24, 'FIX-1321 (cc-235) — fe-inbound-rollup-refresh RETURNED via job_registry (by 13 2 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('group_donor_rollup_refresh', 168, 'FIX-1380 (cc-255) — group-donor-rollup-refresh ',
   'cadence row (168 h mirrors `by 10 3 * * 3` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 10 3 * * 3` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1380-revert-convert-group-donor-hold.sql'),
  ('official_vote_stats_rebuild', 24, 'FIX-1321 (cc-235) — vote-stats-refresh RETURNED via job_registry (by 30 3 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('treemap_individuals_global_refresh', 168, 'FIX-1378 (cc-259) — treemap-individuals-global-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('refresh_derived_mvs', 24, 'FIX-1355 (cc-251) — refresh-derived-mvs-daily RETURNED via job_registry (by 0 6 * * *)',
   '; cadence_hours 24 mirrors the daily for the canary until it reads job_registry (FIX-1317)',
   '. Since FIX-1317 (cc-371) the canary reads its cadence from job_registry, the smaller of the daily''s 24 h and refresh-derived-mvs-weekly''s `by 47 0 * * 2` 168 h: cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1355-revert-return-refresh-derived-mvs-daily.sql'),
  ('run_rule_taggers', 24, 'FIX-1378 (cc-259) — rule-taggers-daily ',
   'cadence row (24 h mirrors `by 30 6 * * *` for the canary until it reads job_registry, FIX-1317); shared with rule-taggers-weekly (`by 0 16 * * 2`)',
   'declaration row: its cadence is job_registry''s, the smaller of rule-taggers-daily''s `by 30 6 * * *` (24 h) and rule-taggers-weekly''s `by 0 16 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql')
), registry AS (
      SELECT j.pipeline,
             trim_scale(ROUND(min(
               CASE
                 WHEN j.deadline_rule ~ '^by\s'
                   THEN public.cron_cadence_hours(substring(j.deadline_rule FROM '^by\s+(.+)$'))
                 WHEN j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
                   THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0
               END)::numeric, 2)) AS registry_h
      FROM public.job_registry j
      WHERE j.runner = 'pg_cron' AND j.pipeline IS NOT NULL
      GROUP BY j.pipeline
  ), want(pipeline, hours, was_note_md5, note, sweeps_note) AS (VALUES
    ('donation_edge_orphan_sweep', 744::numeric, '49591491b9efd4cdb4602ec76fbbcba7',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 11 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep declaration row: its cadence is job_registry''s `by 30 11 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, '089c682eecb99302062b72b89786f0ca',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 0 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep', 744::numeric, '5441c577e14bbcdfd09b5cb7ad1aab7a',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 30 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'af5dbe5013cd891638c487f00f7d1a8b',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep declaration row: its cadence is job_registry''s `by 30 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile', 744::numeric, 'b3d68f7c3a9f7048998447ab4af768b0',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile declaration row: its cadence is job_registry''s `by 0 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connections_rebuild', 24::numeric, '523d75aeca9f3d011fbddc93fe86ca7c',
     'FIX-1327 (cc-237) — ec-crawl RETURNED via job_registry (stale_after 10 minutes then, 4 minutes since FIX-1484). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql', NULL::text),
    ('financial_entity_totals_refresh', 24::numeric, 'ed8f99d254867cee154c6c027c6ff23f',
     'FIX-1327 (cc-237) — fe-crawl RETURNED via job_registry (stale_after 25 minutes). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql', NULL::text)
  ), before_file(pipeline, cadence_hours, note_md5) AS (VALUES
    ('agency_staffing_rollup_refresh', 168::numeric, '50af7a042f12df4d551436b5f6ed5b33'),
    ('contract_flow_rollups_rebuild', 168::numeric, '7a81b7f43a448bdc659047bf4cb89a87'),
    ('donation_edge_orphan_sweep', 744::numeric, '49591491b9efd4cdb4602ec76fbbcba7'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, '089c682eecb99302062b72b89786f0ca'),
    ('donor_party_rollup_refresh', 168::numeric, '151af2caff6b120af8230c948d199001'),
    ('donor_rollup_orphan_sweep', 744::numeric, '5441c577e14bbcdfd09b5cb7ad1aab7a'),
    ('donor_rollup_refresh', 12::numeric, '6ad7d2fc0d352c19a5e41bc65530df5b'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'af5dbe5013cd891638c487f00f7d1a8b'),
    ('entity_connections_rebuild', 24::numeric, '523d75aeca9f3d011fbddc93fe86ca7c'),
    ('financial_entity_inbound_rollup', 24::numeric, 'bb58a677f58013a3a1b15ba3f975b21f'),
    ('financial_entity_totals_reconcile', 744::numeric, 'b3d68f7c3a9f7048998447ab4af768b0'),
    ('financial_entity_totals_refresh', 24::numeric, 'ed8f99d254867cee154c6c027c6ff23f'),
    ('group_donor_rollup_refresh', 168::numeric, '0f8414093ef547fa121fae396e2cd62c'),
    ('official_vote_stats_rebuild', 24::numeric, 'acc29801d5e8889990c823177f91fbd0'),
    ('refresh_derived_mvs', 24::numeric, '5971815a523c6cf363cbe200739709f5'),
    ('run_rule_taggers', 24::numeric, '57a5e2f87379f955b1a4d72c5ee8e0de'),
    ('treemap_individuals_global_refresh', 168::numeric, '8d61636c4e30b26859abe707af6ba503')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'md5', (SELECT md5(prosrc) FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*)) FROM supabase_migrations.schema_migrations),
  'c4_bad', (
  SELECT string_agg(format('%s (cadence %s, note %s, registry %s%s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           CASE WHEN o.pipeline IS NULL THEN '-'
                                ELSE CASE WHEN starts_with(o.note, w.lead || w.was_clause) THEN 'mirrors clause'
                                          WHEN starts_with(o.note, w.lead || w.now_clause) THEN 'registry clause'
                                          ELSE 'neither clause' END
                                     || CASE WHEN cardinality(string_to_array(o.note, 'Revert: ')) <> 2
                                               THEN format(' / %s Revert: pointers', cardinality(string_to_array(o.note, 'Revert: ')) - 1)
                                             WHEN strpos(o.note, 'Revert: ' || w.revert_to) > 0 THEN ' / its pointer'
                                             WHEN strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0 THEN ' / this file''s pointer'
                                             ELSE ' / another pointer' END
                           END,
                           COALESCE(rg.registry_h::text, 'none'),
                           CASE WHEN o.retired_at IS NOT NULL THEN ', retired' ELSE '' END), '; ' ORDER BY w.pipeline)
    FROM fix1317_c4 w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
    LEFT JOIN registry rg ON rg.pipeline = w.pipeline
   WHERE rg.registry_h IS DISTINCT FROM w.was_hours
      OR o.pipeline IS NULL
      OR o.retired_at IS NOT NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM w.was_hours
               AND starts_with(o.note, w.lead || w.was_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: ' || w.revert_to) > 0)
              OR (o.cadence_hours IS NULL
               AND starts_with(o.note, w.lead || w.now_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0))),
  'c4_matched', (SELECT count(*) FROM public.rollup_watch_overrides o, fix1317_c4 w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours = w.was_hours
     AND starts_with(o.note, w.lead || w.was_clause)
     AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
     AND strpos(o.note, 'Revert: ' || w.revert_to) > 0
     AND o.retired_at IS NULL),
  'c5_bad', (
  SELECT string_agg(format('%s (cadence %s, note md5 %s%s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           COALESCE(left(md5(o.note), 8), '-'),
                           CASE WHEN o.retired_at IS NOT NULL THEN ', retired' ELSE '' END), '; ' ORDER BY w.pipeline)
    FROM want w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
   WHERE o.pipeline IS NULL
      OR o.retired_at IS NOT NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM w.hours AND (md5(o.note) = w.was_note_md5 OR o.note = w.note))
              OR (w.sweeps_note IS NOT NULL AND o.cadence_hours IS NULL AND o.note = w.sweeps_note))),
  'c5_matched', (SELECT count(*) FROM public.rollup_watch_overrides o, want w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours = w.hours
     AND md5(o.note) = w.was_note_md5
     AND o.retired_at IS NULL),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
             'pipeline', b.pipeline,
             'cadence_hours', o.cadence_hours, 'note_md5', md5(o.note),
             'held', o.held_since IS NOT NULL, 'retired', o.retired_at IS NOT NULL,
             'before_cadence_hours', b.cadence_hours, 'before_note_md5', b.note_md5,
             'equal', o.cadence_hours IS NOT DISTINCT FROM b.cadence_hours AND md5(o.note) = b.note_md5) ORDER BY b.pipeline)
             FROM before_file b LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = b.pipeline)
));
```

Output (`jsonb_pretty`, psql padding removed):

```json
{
    "md5": "56287b117254af747145384038b4b2ea",
    "head": {
        "count": 594,
        "version": "20261208003000"
    },
    "rows": [
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "50af7a042f12df4d551436b5f6ed5b33",
            "pipeline": "agency_staffing_rollup_refresh",
            "cadence_hours": 168,
            "before_note_md5": "50af7a042f12df4d551436b5f6ed5b33",
            "before_cadence_hours": 168
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "7a81b7f43a448bdc659047bf4cb89a87",
            "pipeline": "contract_flow_rollups_rebuild",
            "cadence_hours": 168,
            "before_note_md5": "7a81b7f43a448bdc659047bf4cb89a87",
            "before_cadence_hours": 168
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "49591491b9efd4cdb4602ec76fbbcba7",
            "pipeline": "donation_edge_orphan_sweep",
            "cadence_hours": 744,
            "before_note_md5": "49591491b9efd4cdb4602ec76fbbcba7",
            "before_cadence_hours": 744
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "089c682eecb99302062b72b89786f0ca",
            "pipeline": "donor_party_rollup_orphan_sweep",
            "cadence_hours": 744,
            "before_note_md5": "089c682eecb99302062b72b89786f0ca",
            "before_cadence_hours": 744
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "151af2caff6b120af8230c948d199001",
            "pipeline": "donor_party_rollup_refresh",
            "cadence_hours": 168,
            "before_note_md5": "151af2caff6b120af8230c948d199001",
            "before_cadence_hours": 168
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "5441c577e14bbcdfd09b5cb7ad1aab7a",
            "pipeline": "donor_rollup_orphan_sweep",
            "cadence_hours": 744,
            "before_note_md5": "5441c577e14bbcdfd09b5cb7ad1aab7a",
            "before_cadence_hours": 744
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "6ad7d2fc0d352c19a5e41bc65530df5b",
            "pipeline": "donor_rollup_refresh",
            "cadence_hours": 12,
            "before_note_md5": "6ad7d2fc0d352c19a5e41bc65530df5b",
            "before_cadence_hours": 12
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "af5dbe5013cd891638c487f00f7d1a8b",
            "pipeline": "entity_connection_stats_orphan_sweep",
            "cadence_hours": 744,
            "before_note_md5": "af5dbe5013cd891638c487f00f7d1a8b",
            "before_cadence_hours": 744
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "523d75aeca9f3d011fbddc93fe86ca7c",
            "pipeline": "entity_connections_rebuild",
            "cadence_hours": 24,
            "before_note_md5": "523d75aeca9f3d011fbddc93fe86ca7c",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "bb58a677f58013a3a1b15ba3f975b21f",
            "pipeline": "financial_entity_inbound_rollup",
            "cadence_hours": 24,
            "before_note_md5": "bb58a677f58013a3a1b15ba3f975b21f",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "b3d68f7c3a9f7048998447ab4af768b0",
            "pipeline": "financial_entity_totals_reconcile",
            "cadence_hours": 744,
            "before_note_md5": "b3d68f7c3a9f7048998447ab4af768b0",
            "before_cadence_hours": 744
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "ed8f99d254867cee154c6c027c6ff23f",
            "pipeline": "financial_entity_totals_refresh",
            "cadence_hours": 24,
            "before_note_md5": "ed8f99d254867cee154c6c027c6ff23f",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "0f8414093ef547fa121fae396e2cd62c",
            "pipeline": "group_donor_rollup_refresh",
            "cadence_hours": 168,
            "before_note_md5": "0f8414093ef547fa121fae396e2cd62c",
            "before_cadence_hours": 168
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "acc29801d5e8889990c823177f91fbd0",
            "pipeline": "official_vote_stats_rebuild",
            "cadence_hours": 24,
            "before_note_md5": "acc29801d5e8889990c823177f91fbd0",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "5971815a523c6cf363cbe200739709f5",
            "pipeline": "refresh_derived_mvs",
            "cadence_hours": 24,
            "before_note_md5": "5971815a523c6cf363cbe200739709f5",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "57a5e2f87379f955b1a4d72c5ee8e0de",
            "pipeline": "run_rule_taggers",
            "cadence_hours": 24,
            "before_note_md5": "57a5e2f87379f955b1a4d72c5ee8e0de",
            "before_cadence_hours": 24
        },
        {
            "held": false,
            "equal": true,
            "retired": false,
            "note_md5": "8d61636c4e30b26859abe707af6ba503",
            "pipeline": "treemap_individuals_global_refresh",
            "cadence_hours": 168,
            "before_note_md5": "8d61636c4e30b26859abe707af6ba503",
            "before_cadence_hours": 168
        }
    ],
    "c4_bad": null,
    "c5_bad": null,
    "read_at": "2026-12-10T04:57:41.968111+00:00",
    "c4_matched": 10,
    "c5_matched": 7
}
```

## Statement 2

```sql
-- cc-390 R2, statement 2 (read-only): for each of C4's ten, the new note as the
-- rebuilt file's UPDATE computes it from prod's note (its SET expression verbatim),
-- the revert's inverse applied to that, and three booleans: the inverse equals the
-- note; the text after the replaced parts (between the clause and the pointer, and
-- after the pointer) is byte-equal; the "FIX-NNNN (cc-NNN) — " prefix is byte-equal.
-- With each verdict tail before and after.
WITH fix1317_c4(pipeline, was_hours, lead, was_clause, now_clause, revert_to) AS (VALUES
  ('agency_staffing_rollup_refresh', 168, 'FIX-1378 (cc-259) — agency-staffing-rollup-refresh ',
   'cadence row (168 h mirrors `by 5 0 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 5 0 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('contract_flow_rollups_rebuild', 168, 'FIX-1382 (cc-263) — contract-flow-rollups-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 4` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 4` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1382-revert-convert-contract-flow-hold.sql'),
  ('donor_party_rollup_refresh', 168, 'FIX-1378 (cc-259) — donor-party-rollup-refresh ',
   'cadence row (168 h mirrors `by 0 15 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 15 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('donor_rollup_refresh', 12, 'FIX-1316 (cc-234) — donor-rollup-refresh RETURNED via job_registry (stale_after 12 hours)',
   '; cadence_hours mirrors the registry rule for the canary until it reads job_registry (FIX-1317)',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1316-revert-donor-rollup-return.sql'),
  ('financial_entity_inbound_rollup', 24, 'FIX-1321 (cc-235) — fe-inbound-rollup-refresh RETURNED via job_registry (by 13 2 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('group_donor_rollup_refresh', 168, 'FIX-1380 (cc-255) — group-donor-rollup-refresh ',
   'cadence row (168 h mirrors `by 10 3 * * 3` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 10 3 * * 3` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1380-revert-convert-group-donor-hold.sql'),
  ('official_vote_stats_rebuild', 24, 'FIX-1321 (cc-235) — vote-stats-refresh RETURNED via job_registry (by 30 3 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('treemap_individuals_global_refresh', 168, 'FIX-1378 (cc-259) — treemap-individuals-global-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('refresh_derived_mvs', 24, 'FIX-1355 (cc-251) — refresh-derived-mvs-daily RETURNED via job_registry (by 0 6 * * *)',
   '; cadence_hours 24 mirrors the daily for the canary until it reads job_registry (FIX-1317)',
   '. Since FIX-1317 (cc-371) the canary reads its cadence from job_registry, the smaller of the daily''s 24 h and refresh-derived-mvs-weekly''s `by 47 0 * * 2` 168 h: cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1355-revert-return-refresh-derived-mvs-daily.sql'),
  ('run_rule_taggers', 24, 'FIX-1378 (cc-259) — rule-taggers-daily ',
   'cadence row (24 h mirrors `by 30 6 * * *` for the canary until it reads job_registry, FIX-1317); shared with rule-taggers-weekly (`by 0 16 * * 2`)',
   'declaration row: its cadence is job_registry''s, the smaller of rule-taggers-daily''s `by 30 6 * * *` (24 h) and rule-taggers-weekly''s `by 0 16 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql')
), x AS (
  SELECT w.pipeline, w.lead, w.was_clause, w.now_clause, w.revert_to, o.cadence_hours, o.note AS was,
         w.lead || w.now_clause
                         || replace(substr(o.note, length(w.lead || w.was_clause) + 1),
                                    'Revert: ' || w.revert_to,
                                    'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) AS now
    FROM fix1317_c4 w
    JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
), y AS (
  SELECT x.*,
         x.lead || x.was_clause
           || replace(substr(x.now, length(x.lead || x.now_clause) + 1),
                      'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || x.revert_to,
                      'Revert: ' || x.revert_to) AS back,
         substr(x.was, length(x.lead || x.was_clause) + 1) AS was_rest,
         substr(x.now, length(x.lead || x.now_clause) + 1) AS now_rest
    FROM x
), z AS (
  SELECT y.*,
         y.back = y.was AS inverse_equals_note,
         (left(y.was_rest, strpos(y.was_rest, 'Revert: ') - 1) = left(y.now_rest, strpos(y.now_rest, 'Revert: ') - 1)
          AND substr(y.was_rest, strpos(y.was_rest, 'Revert: ' || y.revert_to) + length('Revert: '))
            = substr(y.now_rest, strpos(y.now_rest, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || y.revert_to) + length('Revert: scripts/fix1317-revert-canary-reads-registry.sql, then '))) AS rest_equal,
         COALESCE(substring(y.now FROM '^FIX-\d+ \(cc-\d+\) — ') = substring(y.was FROM '^FIX-\d+ \(cc-\d+\) — '), false) AS prefix_equal
    FROM y
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'trues', (SELECT count(*) FILTER (WHERE inverse_equals_note) + count(*) FILTER (WHERE rest_equal) + count(*) FILTER (WHERE prefix_equal) FROM z),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
             'pipeline', pipeline, 'cadence_hours', cadence_hours,
             'inverse_equals_note', inverse_equals_note, 'rest_equal', rest_equal, 'prefix_equal', prefix_equal,
             'was_md5', md5(was), 'now_md5', md5(now),
             'verdict_before', substring(was FROM 'verdict \(([^)]*)\)'),
             'verdict_after', substring(now FROM 'verdict \(([^)]*)\)'),
             'now', now) ORDER BY pipeline) FROM z)
));
```

Output (`jsonb_pretty`, psql padding removed):

```json
{
    "rows": [
        {
            "now": "FIX-1378 (cc-259) — agency-staffing-rollup-refresh declaration row: its cadence is job_registry's `by 5 0 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Tue 11-03 receipt (armed 00:05Z, complete 62.8 s, mode incremental, 19 agencies rebuilt) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1378-revert-convert-cutover-holds.sql",
            "now_md5": "a60e97c7ec332775f02db3d98282defa",
            "was_md5": "50af7a042f12df4d551436b5f6ed5b33",
            "pipeline": "agency_staffing_rollup_refresh",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 168,
            "verdict_after": "no rated rows",
            "verdict_before": "no rated rows",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1382 (cc-263) — contract-flow-rollups-refresh declaration row: its cadence is job_registry's `by 0 14 * * 4` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Thu 11-05 receipt (armed 14:01Z, complete 2,995 s, 500 recipients / 1,201 agency-sector rows) and the rate verdict (ok: recent_min 1156.4999 / threshold 3396.0501 s/1k = 0.341, denominator rows_written). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1382-revert-convert-contract-flow-hold.sql",
            "now_md5": "ffbf4c1a2546983c152737717413a331",
            "was_md5": "7a81b7f43a448bdc659047bf4cb89a87",
            "pipeline": "contract_flow_rollups_rebuild",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 168,
            "verdict_after": "ok: recent_min 1156.4999 / threshold 3396.0501 s/1k = 0.341, denominator rows_written",
            "verdict_before": "ok: recent_min 1156.4999 / threshold 3396.0501 s/1k = 0.341, denominator rows_written",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1378 (cc-259) — donor-party-rollup-refresh declaration row: its cadence is job_registry's `by 0 15 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Tue 11-03 receipt (armed 15:01Z, complete 93.3 s, mode crawl, caught_up true) and the rate verdict (insufficient_data: recent_min 8.6222 / threshold 60.9669 s/1k = 0.141, denominator rows_written). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1378-revert-convert-cutover-holds.sql",
            "now_md5": "b6e17cfc08058d9a91b5659027869fe9",
            "was_md5": "151af2caff6b120af8230c948d199001",
            "pipeline": "donor_party_rollup_refresh",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 168,
            "verdict_after": "insufficient_data: recent_min 8.6222 / threshold 60.9669 s/1k = 0.141, denominator rows_written",
            "verdict_before": "insufficient_data: recent_min 8.6222 / threshold 60.9669 s/1k = 0.141, denominator rows_written",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1316 (cc-234) — donor-rollup-refresh RETURNED via job_registry (stale_after 12 hours), the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement. Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1316-revert-donor-rollup-return.sql",
            "now_md5": "86c6a359ed976e8eff2c795393745a25",
            "was_md5": "6ad7d2fc0d352c19a5e41bc65530df5b",
            "pipeline": "donor_rollup_refresh",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 12,
            "verdict_after": null,
            "verdict_before": null,
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1321 (cc-235) — fe-inbound-rollup-refresh RETURNED via job_registry (by 13 2 * * *), the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement. Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1321-revert-by-dailies.sql",
            "now_md5": "01c85b0ad5e6809826fed60787d6285a",
            "was_md5": "bb58a677f58013a3a1b15ba3f975b21f",
            "pipeline": "financial_entity_inbound_rollup",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 24,
            "verdict_after": null,
            "verdict_before": null,
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1380 (cc-255) — group-donor-rollup-refresh declaration row: its cadence is job_registry's `by 10 3 * * 3` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Wed 11-04 receipt (armed 03:11Z, complete 123.9 s, 581 cohorts / 47,208 donor rows) and the rate verdict (insufficient_data: recent_min 2.1496 / threshold 0.8803 s/1k = 2.442, denominator rows_written). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1380-revert-convert-group-donor-hold.sql",
            "now_md5": "8be814dccbb4f62b8239b4650348913c",
            "was_md5": "0f8414093ef547fa121fae396e2cd62c",
            "pipeline": "group_donor_rollup_refresh",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 168,
            "verdict_after": "insufficient_data: recent_min 2.1496 / threshold 0.8803 s/1k = 2.442, denominator rows_written",
            "verdict_before": "insufficient_data: recent_min 2.1496 / threshold 0.8803 s/1k = 2.442, denominator rows_written",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1321 (cc-235) — vote-stats-refresh RETURNED via job_registry (by 30 3 * * *), the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement. Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1321-revert-by-dailies.sql",
            "now_md5": "bd11b6610b95d43529fba093a5d0074f",
            "was_md5": "acc29801d5e8889990c823177f91fbd0",
            "pipeline": "official_vote_stats_rebuild",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 24,
            "verdict_after": null,
            "verdict_before": null,
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1355 (cc-251) — refresh-derived-mvs-daily RETURNED via job_registry (by 0 6 * * *). Since FIX-1317 (cc-371) the canary reads its cadence from job_registry, the smaller of the daily's 24 h and refresh-derived-mvs-weekly's `by 47 0 * * 2` 168 h: cadence_hours is NULL and the row stays for a hold or a retirement. Shared with refresh-derived-mvs-weekly, still parked. Converted on the canary's verdict (recent_min 19006.26 / threshold 423932.76 s/1k = 0.045 < 0.9). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1355-revert-return-refresh-derived-mvs-daily.sql; weekly RETURNED 2026-10-28 (FIX-1363)",
            "now_md5": "28bd8f3898a63015668e81680c88d52d",
            "was_md5": "5971815a523c6cf363cbe200739709f5",
            "pipeline": "refresh_derived_mvs",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 24,
            "verdict_after": "recent_min 19006.26 / threshold 423932.76 s/1k = 0.045 < 0.9",
            "verdict_before": "recent_min 19006.26 / threshold 423932.76 s/1k = 0.045 < 0.9",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1378 (cc-259) — rule-taggers-daily declaration row: its cadence is job_registry's, the smaller of rule-taggers-daily's `by 30 6 * * *` (24 h) and rule-taggers-weekly's `by 0 16 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Tue 11-03 receipts (daily armed 06:31Z, complete 182.6 s; weekly armed 16:03Z, complete 632.9 s) and the canary's verdict (ok: recent_min 0.1984 / threshold 2.1673 s/1k = 0.092, denominator desired_rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1378-revert-convert-cutover-holds.sql",
            "now_md5": "a8796c8dc3699e1864ae6c874744ded7",
            "was_md5": "57a5e2f87379f955b1a4d72c5ee8e0de",
            "pipeline": "run_rule_taggers",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 24,
            "verdict_after": "ok: recent_min 0.1984 / threshold 2.1673 s/1k = 0.092, denominator desired_rows",
            "verdict_before": "ok: recent_min 0.1984 / threshold 2.1673 s/1k = 0.092, denominator desired_rows",
            "inverse_equals_note": true
        },
        {
            "now": "FIX-1378 (cc-259) — treemap-individuals-global-refresh declaration row: its cadence is job_registry's `by 0 14 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the Tue 11-03 receipt (armed 14:01Z, complete 975.3 s, a fresh sweep (resumed false), slowest chunk 31 s) and the rate verdict (ok: recent_min 303.3356 / threshold 682.5174 s/1k = 0.444, denominator rows_written). Revert: scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1378-revert-convert-cutover-holds.sql",
            "now_md5": "41204f773555c7c70406e7308c6e2c87",
            "was_md5": "8d61636c4e30b26859abe707af6ba503",
            "pipeline": "treemap_individuals_global_refresh",
            "rest_equal": true,
            "prefix_equal": true,
            "cadence_hours": 168,
            "verdict_after": "ok: recent_min 303.3356 / threshold 682.5174 s/1k = 0.444, denominator rows_written",
            "verdict_before": "ok: recent_min 303.3356 / threshold 682.5174 s/1k = 0.444, denominator rows_written",
            "inverse_equals_note": true
        }
    ],
    "trues": 30,
    "read_at": "2026-12-10T04:57:48.95771+00:00"
}
```
