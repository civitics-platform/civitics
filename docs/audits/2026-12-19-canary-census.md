# The canary's census: every pipeline it lists, and what starts each (cc-438, 2026-12-19)

FIX-1516's evidence, printed and not judged. No class is assigned and no
repair is proposed here; FIX-1516's design is Cowork's. Read 04:52Z Sat 12-19,
read-only on prod, with `scripts/canary-census.sql` (N1, N2) at `6ac42a48`.
Nothing here wrote anything on prod.

## The function

- **`list_scheduled_rollup_pipelines()`** `md5(prosrc)`
  **`b0cf44e02c85c128ac6a644b545a1277`**, as cc-434 C2 read it. Lookback
  90 days (its default). **55 pipelines**, **no orphans** on prod.
  - The clone lists one orphan, `sector_affinity_tag_refresh`, from the same
    body: the clone's `cron.job` is local history (FIX-946).
- **One `job_registry` row names a pipeline the function does not list:**
  `entity-connection-stats-rebuild` (`pg_cron`, pipeline
  `entity_connection_stats_rebuild`, `at 0 16 * * 1,3`). It has no
  `data_sync_log` row in the lookback, so the census, which starts from
  `data_sync_log`, never sees it.
- **By `cadence_source`:** observed_median 32, registry 15, override 4,
  default 3, cron_schedule 1.
- **By `driver`:** github_actions 30, pg_cron 15, unknown 10.
- **Three walkers** (`runner` `github_actions`, `stale_after 2 hours`):
  `vote-rolls` → `congress_vote_rolls`, `bill-details` →
  `congress_bill_details`, `crs-summaries` → `congress_crs_summaries`, as cc-434
  read them.

## N3: every pipeline that reported or escalated since 12-01

Ten. "What starts it" is what N1's columns show: a scheduler row (the entry's
`jobname`), a `job_registry` row, or a workflow named by its rows'
`metadata->>'github_workflow'` in the last 30 days. Where N1 shows none of the
three, the column reads "nothing: started by hand", the prompt's wording.

| pipeline | cadence h (source) | what starts it, by N1 | gaps ≥ 0.5 h: p25 · p50 · p75 · max | runs at report | runs at escalate |
|---|---|---|---|---:|---:|
| `canary_check` | 12.84 (observed_median) | nothing: started by hand | 6.59 · 12.84 · 17.47 · 24.77 | 3 | 0 |
| `congress_bill_details` | 12.08 (observed_median) | walker's registry row `bill-details` (github_actions, `stale_after 2 hours`); workflow `bill-details` | 2.17 · 12.08 · 12.09 · 22.42 | 1 | 2 |
| `congress_crs_summaries` | 72 (override) | walker's registry row `crs-summaries` (github_actions, `stale_after 2 hours`); workflow `crs-summaries` | 2.21 · 2.25 · 9.21 · 147.42 | 10 | 16 |
| `congress_vote_rolls` | 2.08 (observed_median) | walker's registry row `vote-rolls` (github_actions, `stale_after 2 hours`); workflow `vote-rolls` | 2.08 · 2.08 · 2.25 · 12.08 | 1 | 2 |
| `congress_votes_reread` | 114.17 (observed_median) | workflow `votes-reread` | 57.69 · 114.17 · 223.73 · 333.29 | 22 | 0 |
| `edgar_daily` | 24 (observed_median) | workflow `nightly-sync` | 23.97 · 24 · 24.03 · 216 | 2 | 5 |
| `fec_bulk` | 83.11 (observed_median) | workflow `nightly-sync` | 24 · 83.11 · 144 · 144.14 | 9 | 13 |
| `jurisdictions_seed` | 168 (default) | nothing: started by hand | — | 32 | 0 |
| `official_person_links` | 71.26 (observed_median) | nothing: started by hand | 57.97 · 71.26 · 84.55 · 97.84 | 15 | 0 |
| `officials_former_members` | 382.48 (observed_median) | nothing: started by hand | 382.48 · 382.48 · 382.48 · 382.48 | 10 | 0 |

- **`canary_check` reads "nothing" in N1, and that is N1's blind spot, not a
  hand run.** Its 59 rows of the last 30 days carry no `github_workflow` key,
  and no `job_registry` row names it. Tier A's `gh run list --workflow
  sync-canary-check.yml` lists its runs: a schedule (10:51Z 12-18, 11:18Z
  12-17, 15:40Z 12-16) and a daily `workflow_dispatch` at 05:00:13Z. Its
  `driver` reads `unknown` for the same reason.
- **`jurisdictions_seed`, `official_person_links` and
  `officials_former_members`** carry no workflow, no registry row and no
  `jobname` in N1. Their rows of the last 30 days: none, `complete` 3, and
  `complete` 2.
- **The gap quartiles are over `complete` rows only,** start to start, with
  gaps under 0.5 h dropped (the function's own same-run floor). The walkers'
  `partial` rows are not in them.

## N2: whom the canary has judged since 12-01

35 `canary_check` runs, 12-01 05:00:39Z → 12-18 10:51:26.975Z; **34** carried
`escalated` true. Ten `rollup:` keys, each with its runs at each tier. No
other tier appears.

| key | runs at report (first → last) | runs at escalate (first → last) |
|---|---|---|
| `rollup:canary_check` | 3 (12-03 04:24Z → 12-05 05:00Z) | 0 |
| `rollup:congress_bill_details` | 1 (12-17 11:18Z → 12-17 11:18Z) | 2 (12-06 05:00Z → 12-07 05:00Z) |
| `rollup:congress_crs_summaries` | 10 (12-01 05:00Z → 12-17 05:00Z) | 16 (12-05 05:00Z → 12-14 21:46Z) |
| `rollup:congress_vote_rolls` | 1 (12-18 10:51Z → 12-18 10:51Z) | 2 (12-17 11:18Z → 12-18 05:00Z) |
| `rollup:congress_votes_reread` | 22 (12-01 05:00Z → 12-16 15:41Z) | 0 |
| `rollup:edgar_daily` | 2 (12-05 13:53Z → 12-17 11:18Z) | 5 (12-01 05:00Z → 12-03 05:00Z) |
| `rollup:fec_bulk` | 9 (12-01 23:16Z → 12-16 05:00Z) | 13 (12-03 04:24Z → 12-18 10:51Z) |
| `rollup:jurisdictions_seed` | 32 (12-01 05:00Z → 12-18 10:51Z) | 0 |
| `rollup:official_person_links` | 15 (12-07 05:00Z → 12-18 10:51Z) | 0 |
| `rollup:officials_former_members` | 10 (12-12 05:00Z → 12-16 15:41Z) | 0 |

## N1: every pipeline the function lists

One row a pipeline, by name. `held · retired · orphan · closures` are the
entry's own flags; "override row" is `rollup_watch_overrides` (`cadence_hours`,
`held_since`, `retired_at`, the first 8 of `md5(note)`); "complete (90 d)" is
the count of `complete` rows in the function's lookback. `skip_reason` is read
from the newest row's metadata (`data_sync_log` has no such column;
`packages/data/src/pipelines/sync-log.ts:264` writes it there), first 80
characters.

| pipeline | driver | cadence h (source) | support | report / escalate after h | held · retired · orphan · closures | jobname | override row | job_registry rows | workflows (30 d) | rows (30 d) by status | newest row | complete (90 d) | gaps ≥ 0.5 h: n · p25 · p50 · p75 · max |
|---|---|---|---:|---|---|---|---|---|---|---|---|---:|---|
| `agencies_hierarchy` | github_actions | 168.06 (observed_median) | 11 | 252.1 / 420.2 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 168 · 168.06 · 168.1 · 168.16 |
| `agency_enrichment` | github_actions | 756.08 (observed_median) | 2 | 1134.1 / — | — · — · — · yes | — | none | none | `nightly-sync` | complete 1 | 12-05 22:35Z complete | 3 | 2 · 713.98 · 756.08 · 798.17 · 840.27 |
| `agency_leadership` | github_actions | 168 (observed_median) | 11 | 252 / 420 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 167.98 · 168 · 168.13 · 168.17 |
| `agency_staffing_rollup_refresh` | pg_cron | 168 (registry) | 11 | 252 / 420 | — · — · — · yes | `agency-staffing-rollup-refresh` | — h · held — · retired — · `a60e97c7…` | `agency-staffing-rollup-refresh` (pg_cron, `by 5 0 * * 2`) | — | complete 4 | 12-15 00:07Z complete | 12 | 11 · 168 · 168 · 168 · 432.27 |
| `canary_check` | unknown | 12.84 (observed_median) | 174 | 19.3 / 32.1 | — · — · — · yes | — | none | none | — | complete 59 | 12-18 10:51Z complete | 175 | 174 · 6.59 · 12.84 · 17.47 · 24.77 |
| `congress_bill_details` | github_actions | 12.08 (observed_median) | 37 | 18.1 / 30.2 | — · — · — · yes | — | none | `bill-details` (github_actions, `stale_after 2 hours`) | `bill-details` | partial 71, complete 38 | 12-18 17:15Z complete, next_due_at | 38 | 37 · 2.17 · 12.08 · 12.09 · 22.42 |
| `congress_committees` | github_actions | 168 (observed_median) | 11 | 252 / 420 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 167.98 · 168 · 168.12 · 168.17 |
| `congress_crs_summaries` | github_actions | 72 (override) | 23 | 108 / 180 | — · — · — · yes | — | 72 h · held — · retired — · `6a1af921…` | `crs-summaries` (github_actions, `stale_after 2 hours`) | `crs-summaries` | partial 27, complete 24 | 12-18 18:46Z complete, next_due_at | 24 | 23 · 2.21 · 2.25 · 9.21 · 147.42 |
| `congress_legislator_ids_bind` | github_actions | 24 (observed_median) | 73 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:08Z complete | 74 | 73 · 23.98 · 24 · 24.02 · 47.99 |
| `congress_legislator_ids_report` | github_actions | 24.01 (observed_median) | 81 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:10Z complete | 82 | 81 · 23.98 · 24.01 · 24.54 · 47.99 |
| `congress_officials` | github_actions | 24 (observed_median) | 88 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:06Z complete | 89 | 88 · 24 · 24 · 24 · 48 |
| `congress_vote_rolls` | github_actions | 2.08 (observed_median) | 25 | 3.1 / 5.2 | — · — · — · yes | — | none | `vote-rolls` (github_actions, `stale_after 2 hours`) | `vote-rolls` | failed 1, partial 178, complete 26 | 12-18 18:01Z complete, next_due_at | 26 | 25 · 2.08 · 2.08 · 2.25 · 12.08 |
| `congress_votes` | github_actions | 24 (observed_median) | 88 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:07Z complete | 89 | 88 · 23.99 · 24 · 24.01 · 47.99 |
| `congress_votes_reread` | github_actions | 114.17 (observed_median) | 3 | 171.3 / — | — · — · — · yes | — | none | none | `votes-reread` | partial 3, complete 4 | 12-17 01:53Z complete | 4 | 3 · 57.69 · 114.17 · 223.73 · 333.29 |
| `contract_flow_rollups_rebuild` | unknown | 168 (registry) | 10 | 252 / 420 | — · — · — · yes | — | — h · held — · retired — · `ffbf4c1a…` | `contract-flow-rollups-refresh` (pg_cron, `by 0 14 * * 4`) | — | complete 5 | 12-17 14:05Z complete | 11 | 10 · 168 · 168 · 168 · 562.35 |
| `courtlistener` | github_actions | 168.02 (observed_median) | 11 | 252 / 420.1 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 21:53Z complete | 12 | 11 · 167.98 · 168.02 · 168.05 · 168.13 |
| `donation_edge_orphan_sweep` | pg_cron | 730 (registry) | 2 | 1095 / 1825 | — · — · — · yes | `donation-edge-orphan-sweep` | — h · held — · retired — · `7a2a7e75…` | `donation-edge-orphan-sweep` (pg_cron, `by 30 11 1 * *`) | — | complete 1 | 12-01 11:33Z complete | 3 | 2 · 659.21 · 732.03 · 804.84 · 877.65 |
| `donor_party_rollup_orphan_sweep` | pg_cron | 730 (registry) | 2 | 1095 / 1825 | — · — · — · yes | `donor-party-rollup-orphan-sweep` | — h · held — · retired — · `a4fa9d45…` | `donor-party-rollup-orphan-sweep` (pg_cron, `by 0 13 1 * *`) | — | complete 1 | 12-01 13:03Z complete | 3 | 2 · 659.88 · 732.02 · 804.17 · 876.32 |
| `donor_party_rollup_refresh` | pg_cron | 168 (registry) | 10 | 252 / 420 | — · — · — · yes | `donor-party-rollup-refresh` | — h · held — · retired — · `b6e17cfc…` | `donor-party-rollup-refresh` (pg_cron, `by 0 15 * * 2`) | — | complete 4 | 12-15 15:05Z complete | 11 | 10 · 168 · 168 · 168 · 562.22 |
| `donor_rollup_orphan_sweep` | pg_cron | 730 (registry) | 2 | 1095 / 1825 | — · — · — · yes | `donor-rollup-orphan-sweep` | — h · held — · retired — · `923fd511…` | `donor-rollup-orphan-sweep` (pg_cron, `by 30 12 1 * *`) | — | complete 1 | 12-01 12:33Z complete | 3 | 2 · 659.68 · 732.03 · 804.37 · 876.72 |
| `donor_rollup_refresh` | pg_cron | 12 (registry) | 169 | 18 / 30 | — · — · — · yes | `donor-rollup-refresh` | — h · held — · retired — · `86c6a359…` | `donor-rollup-refresh` (pg_cron, `stale_after 12 hours`) | — | partial 1, complete 58 | 12-18 19:59Z complete, skip: “caught up at the FIX-983 horizon — 2026-12-13 23:08:22.504996+00 is at or before” | 170 | 169 · 12 · 12 · 12.07 · 63.42 |
| `edgar` | github_actions | 167.99 (observed_median) | 11 | 252 / 420 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 21:46Z complete | 12 | 11 · 167.96 · 167.99 · 168.06 · 168.1 |
| `edgar_daily` | github_actions | 24 (observed_median) | 23 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | skipped 12, complete 18 | 12-18 21:08Z complete | 24 | 23 · 23.97 · 24 · 24.03 · 216 |
| `elections` | github_actions | 168 (observed_median) | 11 | 252 / 420 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 167.99 · 168 · 168.12 · 168.17 |
| `entity_connection_stats_orphan_sweep` | pg_cron | 730 (registry) | 2 | 1095 / 1825 | — · — · — · yes | `entity-connection-stats-orphan-sweep` | — h · held — · retired — · `a2c6e4a7…` | `entity-connection-stats-orphan-sweep` (pg_cron, `by 30 13 1 * *`) | — | complete 1 | 12-01 13:33Z complete | 3 | 2 · 660.08 · 732.03 · 803.97 · 875.92 |
| `entity_connections_rebuild` | pg_cron | 24 (override) | 213 | 36 / 60 | — · — · — · yes | — | 24 h · held — · retired — · `5687dd0a…` | `ec-crawl` (pg_cron, `stale_after 4 minutes`); `rebuild-ec-incremental` (pg_cron, `at 0 8 * * 3`); `rebuild-ec-incremental-mon` (pg_cron, `at 0 8 * * 1`) | — | reaped 2, partial 744, skipped 3, complete 65 | 12-19 01:19Z complete, next_due_at | 214 | 213 · 6.07 · 6.73 · 13.33 · 113.28 |
| `fec_bulk` | github_actions | 83.11 (observed_median) | 24 | 124.7 / 207.8 | — · — · — · yes | — | none | none | `nightly-sync` | complete 8 | 12-13 21:08Z complete | 25 | 24 · 24 · 83.11 · 144 · 144.14 |
| `financial_entity_inbound_rollup` | pg_cron | 24 (registry) | 79 | 36 / 60 | — · — · — · yes | — | — h · held — · retired — · `01c85b0a…` | `fe-inbound-rollup-refresh` (pg_cron, `by 13 2 * * *`) | — | skipped 1, complete 30 | 12-19 02:19Z complete | 80 | 79 · 24 · 24 · 24.07 · 96.07 |
| `financial_entity_totals_reconcile` | pg_cron | 730 (registry) | 2 | 1095 / 1825 | — · — · — · yes | `financial-entity-totals-reconcile` | — h · held — · retired — · `e3326893…` | `financial-entity-totals-reconcile` (pg_cron, `by 0 12 1 * *`) | — | complete 1 | 12-01 12:03Z complete | 3 | 2 · 659.45 · 732.03 · 804.6 · 877.18 |
| `financial_entity_totals_refresh` | pg_cron | 24 (override) | 1489 | 36 / 60 | — · — · — · yes | — | 24 h · held — · retired — · `8225a9e6…` | `fe-crawl` (pg_cron, `stale_after 25 minutes`); `financial-entity-totals-incremental` (pg_cron, `at 0 10 * * 2`) | — | partial 10, skipped 5, complete 1269 | 12-19 04:47Z complete | 3656 | 1489 · 0.5 · 0.5 · 0.5 · 97.15 |
| `front_door_watch` | unknown | 0.25 (override) | 22 | 0.4 / 0.6 | — · — · — · yes | — | 0.25 h · held — · retired — · `b94de990…` | none | — | complete 2875 | 12-19 04:45Z complete | 8531 | 22 · 0.5 · 0.63 · 0.75 · 9 |
| `group_donor_rollup_refresh` | pg_cron | 168 (registry) | 10 | 252 / 420 | — · — · — · yes | `group-donor-rollup-refresh` | — h · held — · retired — · `8be814dc…` | `group-donor-rollup-refresh` (pg_cron, `by 10 3 * * 3`) | — | complete 4 | 12-16 03:13Z complete | 11 | 10 · 168 · 168 · 168 · 573.62 |
| `irs990` | github_actions | 168.26 (observed_median) | 12 | 252.4 / 420.7 | — · — · — · yes | — | none | `irs990` (github_actions, `at 0 15 * * 2`) | `irs990` | complete 4 | 12-15 15:00Z complete | 13 | 12 · 167.98 · 168.26 · 168.88 · 197.01 |
| `jurisdictions_seed` | unknown | 168 (default) | 0 | 252 / — | — · — · — · yes | — | none | none | — | — | 11-16 00:36Z complete | 1 | — |
| `littlesis` | github_actions | 168 (observed_median) | 11 | 252 / 420 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 21:14Z complete | 12 | 11 · 167.96 · 168 · 168.04 · 168.11 |
| `nightly_cron` | github_actions | 22.75 (observed_median) | 125 | 34.1 / 56.9 | — · — · — · yes | — | none | `nightly` (github_actions, `by 0 21 * * *`) | `nightly-sync` | complete 120 | 12-18 21:10Z complete | 360 | 125 · 2.08 · 22.75 · 23.91 · 44.78 |
| `nightly_killed` | github_actions | 168 (default) | 0 | — / — | — · — · — · no | — | none | none | — | — | 11-16 00:44Z failed | 0 | — |
| `nightly-sync` | unknown | 168 (default) | 0 | — / — | — · — · — · no | — | none | none | — | dispatched 29 | 12-19 02:00Z dispatched | 0 | — |
| `official_person_links` | unknown | 71.26 (observed_median) | 2 | 106.9 / — | — · — · — · yes | — | none | none | — | complete 3 | 12-08 04:12Z complete | 3 | 2 · 57.97 · 71.26 · 84.55 · 97.84 |
| `official_vote_stats_rebuild` | unknown | 24 (registry) | 88 | 36 / 60 | — · — · — · yes | — | — h · held — · retired — · `bd11b661…` | `vote-stats-refresh` (pg_cron, `by 30 3 * * *`) | — | complete 30 | 12-19 03:33Z complete | 89 | 88 · 24 · 24 · 24 · 70.78 |
| `officials_former_members` | unknown | 382.48 (observed_median) | 1 | 573.7 / — | — · — · — · yes | — | none | none | — | complete 2 | 12-17 00:57Z complete | 2 | 1 · 382.48 · 382.48 · 382.48 · 382.48 |
| `openstates` | github_actions | 168.05 (observed_median) | 11 | 252.1 / 420.1 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:08Z complete | 12 | 11 · 167.99 · 168.05 · 168.08 · 168.13 |
| `openstates_bulk_people` | github_actions | 24 (observed_median) | 88 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:07Z complete | 89 | 88 · 23.99 · 24 · 24.01 · 47.99 |
| `opm_fte` | github_actions | 168.06 (observed_median) | 11 | 252.1 / 420.2 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 168 · 168.06 · 168.1 · 168.16 |
| `platform_counts_daily` | pg_cron | 24 (cron_schedule) | 87 | 36 / 60 | — · — · — · yes | `platform-counts-daily` | none | `platform-counts-daily` (pg_cron, `at 53 3 * * *`) | — | complete 30 | 12-19 03:53Z complete | 88 | 87 · 24 · 24 · 24 · 48 |
| `plum_book` | github_actions | 168.06 (observed_median) | 11 | 252.1 / 420.2 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:37Z complete | 12 | 11 · 168 · 168.06 · 168.1 · 168.16 |
| `refresh_derived_mvs` | pg_cron | 24 (registry) | 81 | 36 / 60 | — · — · — · yes | — | — h · held — · retired — · `28bd8f38…` | `refresh-derived-mvs-daily` (pg_cron, `by 0 6 * * *`); `refresh-derived-mvs-weekly` (pg_cron, `by 47 0 * * 2`) | — | partial 2, complete 32 | 12-18 06:03Z complete | 82 | 81 · 24 · 24 · 24 · 330.68 |
| `regulations` | github_actions | 24 (observed_median) | 89 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:06Z complete | 90 | 89 · 24 · 24 · 24 · 44.88 |
| `run_rule_taggers` | pg_cron | 24 (registry) | 95 | 36 / 60 | — · — · — · yes | — | — h · held — · retired — · `a8796c8d…` | `rule-taggers-daily` (pg_cron, `by 30 6 * * *`); `rule-taggers-weekly` (pg_cron, `by 0 16 * * 2`) | — | complete 34 | 12-18 06:33Z complete | 96 | 95 · 23.33 · 24 · 24 · 152.55 |
| `sector_affinity_tag_refresh` | unknown | 24 (observed_median) | 89 | 36 / 60 | — · — · — · yes | — | none | none | — | complete 30 | 12-18 21:15Z complete | 90 | 89 · 23.96 · 24 · 24.37 · 44.85 |
| `tag_ai` | github_actions | 168.04 (observed_median) | 11 | 252.1 / 420.1 | — · — · — · yes | — | none | none | `nightly-sync` | complete 4 | 12-12 22:43Z complete | 12 | 11 · 167.99 · 168.04 · 168.15 · 168.19 |
| `tag_rules` | github_actions | 24 (observed_median) | 89 | 36 / 60 | — · — · — · yes | — | none | none | `nightly-sync` | complete 30 | 12-18 21:11Z complete | 90 | 89 · 23.97 · 24 · 24.36 · 44.89 |
| `treemap_individuals_global_refresh` | unknown | 168 (registry) | 11 | 252 / 420 | — · — · — · yes | `treemap-individuals-global-refresh` | — h · held — · retired — · `41204f77…` | `treemap-individuals-global-refresh` (pg_cron, `by 0 14 * * 2`) | — | complete 4 | 12-15 14:05Z complete | 12 | 11 · 168 · 168 · 168 · 418.42 |
| `usaspending_bulk` | github_actions | 201.43 (observed_median) | 2 | — / — | held · — · — · yes | — | — h · held 10-10 20:32Z · retired — · `db2ebf9c…` | none | — | — | 10-11 09:30Z complete | 3 | 2 · 106.16 · 201.43 · 296.7 · 391.97 |
| `usaspending_bulk_assistance` | github_actions | 402.86 (observed_median) | 1 | — / — | held · — · — · yes | — | — h · held 10-10 20:32Z · retired — · `db2ebf9c…` | none | — | — | 10-11 09:30Z complete | 2 | 1 · 402.86 · 402.86 · 402.86 · 402.86 |

## Every statement, as run

From the primary checkout, each statement extracted alone with the `awk` line
in the file's header at `6ac42a48`, `node scripts/db-query.mjs --prod --timeout
30s --file <scratch>/<s>.sql`. Each exited 0 at its first try.

| # | statement | `read_at` (Z, 12-19) | rehearsal on the clone (`EXPLAIN` total) |
|---:|---|---|---|
| 1 | `scripts/canary-census.sql` N1 | 04:52:45.882 | 6,052.10 (the function's own work is not in it) |
| 2 | `scripts/canary-census.sql` N2 | 04:52:51.334 | 258.98 |

## The repair, built and held (cc-440)

FIX-1516's two files, built from N1 above on Craig's 21:27 PST 12-18 ruling
(1a), held in `supabase/held-fix1516/` (not migrations yet; OPERATIONS
§The canary's cadence has the design and the rollback). No prod contact: every
number below is the clone's (local Docker) or the tree's. The prod column is
this census's, for the push to confirm.

### The moves

The clone lists 39 pipelines, prod 55: the clone has no `nightly_cron`,
`fec_bulk`, `jurisdictions_seed`, `irs990` or `edgar_daily` row in its 90-day
lookback, and its walkers' rows stop at 12-01. So the clone column is what the
rehearsal read where the clone lists the pipeline, and otherwise the clone
case that planted its rows (`fix1516-canary-clock.test.ts`,
`fix1516-watch-rows.test.ts`).

| pipeline | prod today (N1) | prod after, by the census | the clone before → after files 1 and 2 |
|---|---|---|---|
| `congress_vote_rolls` | observed_median 2.08 (3.1 / 5.2) | registry 24 (36 / 60), walker's clock | default 168 (— / —, no closure) → registry 24 (36 / 60), has_closures true (W4: partial rows only) |
| `congress_bill_details` | observed_median 12.08 (18.1 / 30.2) | registry 24 (36 / 60), walker's clock | default 168 (252 / —) → registry 24 (36 / 60) |
| `congress_crs_summaries` | override 72 (108 / 180) | registry 24 (36 / 60), the row deleted | override 72 (— / —, no closure) → file 1: override 72 (108 / 180), has_closures true → file 2: registry 24 (36 / 60) |
| `nightly_cron` | observed_median 22.75 (34.1 / 56.9) | registry 24 (36 / 60) | not listed; case (g) planted a `github_actions` `by 0 21 * * *` row: registry 24 (36 / 60) |
| `fec_bulk` | observed_median 83.11 (124.7 / 207.8) | override 168 (252 / 420) | not listed (newest row 08-20), the row written; the planted case: observed_median 24 → override 168 (252 / 420) |
| the five guessed (N2) | a report threshold | none | listed four: `congress_votes_reread` 268.4 → —, `official_person_links` 100.9 → —, `officials_former_members` 326.3 → —, `agency_enrichment` 252 → —; `jurisdictions_seed` not listed; case (h) planted two complete rows: report —, still listed |
| the rest | | every key equal | M1 also moved nine the clone alone guesses (`agency_leadership`, `canary_check`, the three `cc291_link_proof:*`, `congress_legislator_ids_bind` / `_report`, `congress_votes`, `courtlistener`: report → —); the other 23 of 39 equal, the orphans equal (`sector_affinity_tag_refresh`) |

By `cadence_source` on the clone: before cron_schedule 2, default 13,
observed_median 6, override 3, registry 15; after files 1 and 2 cron_schedule 2,
default 11, observed_median 6, override 2, registry 18. File 1's read-back
classified every move: 3 by W3/W4 (the walkers), 13 by M1, none by any other
reason, and the batch over the 39 equal but `clock_at` / `clock_source` for
every pipeline that is not a walker. `entity_connections_rebuild` (a
`next_due_at` on a pipeline that is not a walker, X1) kept override 24
(36 / 60) and its `complete` clock. `EXPLAIN (ANALYZE)` of the list on the
clone: 148.07 ms on file 1's body, 147.99 ms on the old body after the revert.

### Cases (a) and (d), side by side

The lines `fix1516-canary-clock.test.ts` prints on the clone (cc-440):

- (a) a walker, its newest row `complete` and ended 6 h ago with `next_due_at`
  6 h ahead: old body at 5 h: stale true, status stale, `hours_since_complete`
  6 | new body at 5 h: stale false, status fresh, `hours_since_complete` −6,
  clock `next_due_at` (fresh at 1, 5, 36 and 48 h).
- (c) / (d) the same two rows, `complete` 50 h ago and `partial` 1 h ago, at
  36 h. A walker: old stale true, 50 h | new stale false, 1 h, `walker_run`.
  Not a walker: old stale true, 50 h | new stale true, 50 h, `complete`, every
  key of the old answer equal.

### Phase 0's reads 3, 4 and 7

- **Read 3, `next_due_at`.** `vote-rolls.ts:1203` and `bill-details.ts:905`
  stamp `new Date(Date.now() + EMPTY_REST_MS).toISOString()` (12 h) when
  nothing is left. `backfill-crs-summaries.ts:309` stamps `restUntil()`:
  `to_char(GREATEST(COALESCE(min(asked_at) + 7 d, now() + 12 h), now() + 2 h),
  'YYYY-MM-DD"T"HH24:MI:SS"Z"')`, an ISO instant without milliseconds, at
  most 168 h ahead (`REASK_AFTER_DAYS`). The furthest any walker can stamp is
  168 h, under the 14-day cap. Each run's metadata carries the stamp whatever
  it closes as: the clean close is `complete` (or `partial` for a vote-rolls
  run not `done`), but a held stop with nothing done closes `skipped` and a
  `db_error` `failed`, with the same metadata. W2 reads only the newest
  `complete` or `partial` row, the same row `dispatch_one_unit` rests the
  walker on (FIX-1330), so a stamp on a skipped or failed row moves neither.
- **Read 4, the readers.** No SQL routine calls `check_rollup_freshness` but
  the batch (the other 23 bodies that name it do so in comments).
  `canary-check.ts` gates a report on `reportAfterHours !== null` and an
  escalation on `escalateAfterHours`, so a NULL report threshold (M1) is no
  finding and its `?? 48` only feeds the RPC's integer; a negative
  `hours_since_complete` is fresh and below every escalation line; the severity
  `hoursSinceComplete ?? 1_000_000` is pushed only on a finding.
  `donor-rollup-sweep.ts` reads `donor_rollup_refresh`, not a walker, whose
  keys do not move. The meta row's `rollup_freshness` has no reader. Of an
  `edgar_daily` row's status: the dashboard badges both `complete`, labelled
  "Nothing to do" for `skipped` and "Complete" for `complete`, the nightly summary reads `fatal_error` only,
  `receipts-daily.ts`'s 24-hour skip list loses the row, and the canary's
  clock gains it. None mis-reads a `complete` row. One test pins today's M1:
  `detector-coverage.test.ts` "an observed median with N supporting gap(s)"
  asserts `report_after_hours != null` (it reads the live body, so it is green
  while the file is held, and is on the push's list).
- **Read 7, what holds a walker.** `dispatch_one_unit` at `e5fa4a40…`: a
  landing (the nightly live past `landing_after_minutes` 30) holds every arm
  to the nightly's start + its `budget_seconds` (18,000 s) while it runs, then
  from its reap to now + LEAST(`landing_quiet_factor` 3 × its wall, 12 h); a
  stall to `stall_hold_minutes` 120 × 2^(strikes − 1), at most 480 min; each
  walker `yield_to {nightly}` at ±2,400 s and is `gated: prod_session` while
  a session holds. Dials as the clone reads them (`platform_dials`). A walker
  can sit through a landing night of up to about 17 h, so its 2 h rule would
  page on a hold: W3's 24 h.

## The repair, pushed (cc-442)

FIX-1516's two files, moved into `supabase/migrations/` as `20261219003000`
(file 1) and `20261219004000` (file 2) by `a7148749`, pushed as one class-P
push through `session:wait-for-gate:prod --then db-push-prod.mjs` from the
primary's `packages/data`: the gate wait 08:17:14.590Z → `ok=true`
08:18:14.990Z (two polls; the first blocked by `e:live_writers`, ec-crawl's
unit, whose `partial` row closed 08:18:08.7Z), the claim 08:18:19.804Z →
08:18:28.072Z (8.3 s), no `data_sync_log` row and no `dispatch_log` tick
inside it. Head `20261219002000` / 606 → `20261219004000` / 608.

Prod's answer, read with `scripts/fix1516-read-push.sql` (R1) before and after:
`docs/audits/2026-12-19-fix1516-prod-before.json` (08:10:38Z) and
`docs/audits/2026-12-19-fix1516-prod-after.json` (08:18:40Z).

| | before | after |
|---|---|---|
| `check_rollup_freshness` | `49aaca4f6594264bca352ab124f9ff0b` (first read on prod) | `d318b49e37d33aae7e9d8267f4bae92f` |
| `list_scheduled_rollup_pipelines` | `b0cf44e02c85c128ac6a644b545a1277` | `93f5950ca08e747cbdd130455ef7ec25` |
| `check_rollup_freshness_batch` | `02a290ddcd7dff1849ada1ed7f063f5c` | the same |
| the crs row | 72 h, cc-420's note, no hold, no retirement | none |
| a `fec_bulk` row | none | 168 h, cc-440's note (`md5` `eb9178b4…`) |
| listed · orphans | 55 · none | 55 · none |
| by `cadence_source` | default 3, override 4, registry 15, cron_schedule 1, observed_median 32 | default 3, override 4, registry 19, cron_schedule 1, observed_median 28 |

### Every moved entry, beside the census's table

| pipeline | before | after | the census said |
|---|---|---|---|
| `congress_vote_rolls` | observed_median 2.08, support 26 (3.1 / 5.2) | registry 24 (36 / 60) | registry 24 (36 / 60) |
| `congress_bill_details` | observed_median 12.08, support 39 (18.1 / 30.2) | registry 24 (36 / 60) | the same |
| `congress_crs_summaries` | override 72 (108 / 180) | file 1: unchanged; file 2: registry 24 (36 / 60) | the same |
| `nightly_cron` | observed_median 22.75 (34.1 / 56.9) | registry 24 (36 / 60) | the same |
| `fec_bulk` | observed_median 83.11 (124.7 / 207.8) | file 2: override 168 (252 / 420) | the same |
| `agency_enrichment` | observed_median 756.08, support 2 (1,134.1 / —) | report none | M1 |
| `congress_votes_reread` | observed_median 114.17, support 3 (171.3 / —) | report none | M1 |
| `jurisdictions_seed` | default 168, support 0 (252 / —) | report none | M1 |
| `official_person_links` | observed_median 97.84, support 3 (146.8 / —) | report none | M1 (N1 read 71.26 at support 2; cc-439's 07:09Z run added the third gap) |
| `officials_former_members` | observed_median 382.48, support 1 (573.7 / —) | report none | M1 |
| the other 45 | | every key equal | every key equal |

Before the push the answer differed from N1 (04:52Z) in six entries, each by a
row since: `canary_check` (its 05:00Z run: 12.84 → 12.98 h, support 175),
`congress_bill_details` and `congress_vote_rolls` (support 37 → 39, 25 → 26),
`donor_rollup_refresh` (169 → 170), `financial_entity_totals_refresh` (1,489 →
1,487) and `official_person_links` (above).

### Each walker's clock, and what a run would say now

| walker | clock at 08:18:40Z | `hours_since_complete` before → after | status |
|---|---|---|---|
| `congress_bill_details` | `next_due_at` 2026-12-19T19:25:59.881Z | 0.74 → −11.12 | fresh |
| `congress_vote_rolls` | `next_due_at` 2026-12-19T18:07:42.889Z | 2.05 → −9.82 | fresh |
| `congress_crs_summaries` | `next_due_at` 2026-12-24T08:31:16Z | 13.41 → −120.21 | fresh |

The batch over the canary's own items (built from each answer as
`mapRollupRegistry` builds them): every non-walker equal but `clock_at` /
`clock_source` and rows written since (ec-crawl's next unit, front_door_watch's
08:15Z row), except where the canary's own item moved with its threshold.
`fec_bulk` is judged at 252 h and reads fresh (128.97 h). The five M1
pipelines are judged at the canary's nominal 48 h, so four of them read
`stale`: `jurisdictions_seed` (799.7 h, stale at 252 before too) and, newly,
`agency_enrichment`, `congress_votes_reread` and `officials_former_members`.
A NULL report threshold makes `reports` false, so none raises.

R1's `would_raise` (derived from the batch and the thresholds, not a canary
run) read `rollup:fec_bulk` report and `rollup:jurisdictions_seed` report at
08:10:38Z, and **nothing at 08:18:40Z**. The newest run (05:00:42Z,
`registry`, 55) raised `rollup:congress_vote_rolls` escalate,
`rollup:fec_bulk` report, `rollup:jurisdictions_seed` report and
`rollup:official_person_links` report; a run now would read all four as
`recovered` (`[CLEARED]`). The first run on the new bodies is the next
`sync-canary-check` row (the schedule run near 11:00Z 12-19); it is owed, and
it closes FIX-1516.

## The first runs on the repair (cc-444)

Read 23:33–23:38Z Sun 12-20 from the primary checkout, read-only; nothing here
wrote anything on prod. The repair was claimed 08:18:19.804Z → 08:18:28.072Z
12-19 (cc-442). Three `sync-canary-check` runs started after it and all three
have ended: **FIX-1516 reads MET on every clause** (G1 below).

### R1: the bodies and rows as pushed (`scripts/fix1516-read-push.sql`, 23:33:36.500Z)

| | as pushed (cc-442, 08:18:40Z 12-19) | this read |
|---|---|---|
| `check_rollup_freshness` | `d318b49e37d33aae7e9d8267f4bae92f` | the same |
| `list_scheduled_rollup_pipelines` | `93f5950ca08e747cbdd130455ef7ec25` | the same |
| `check_rollup_freshness_batch` | `02a290ddcd7dff1849ada1ed7f063f5c` | the same |
| the crs row | none | none |
| the `fec_bulk` row | 168 h, cc-440's note (`md5` `eb9178b4…`) | 168 h, `md5(note)` `eb9178b474cd865776822168a03644f6`, updated 08:18:25.868Z 12-19, no hold, no retirement |
| listed · orphans | 55 · none | 55 · none |
| by `cadence_source` | default 3, override 4, registry 19, cron_schedule 1, observed_median 28 | the same |
| head | `20261219004000` / 608 | the same |
| `would_raise` | nothing | nothing (`[]`) |

**Every moved entry, as the list reads it now** (cadence · report / escalate,
support):

| pipeline | at the push | now |
|---|---|---|
| `congress_vote_rolls` | registry 24 (36 / 60) | registry 24 (36 / 60), support 29 |
| `congress_bill_details` | registry 24 (36 / 60) | registry 24 (36 / 60), support 42 |
| `congress_crs_summaries` | registry 24 (36 / 60) | registry 24 (36 / 60), support 23 |
| `nightly_cron` | registry 24 (36 / 60) | registry 24 (36 / 60), support 128 |
| `fec_bulk` | override 168 (252 / 420) | override 168 (252 / 420), support 25 |
| `agency_enrichment` | report none | observed_median 756.08, none / none, support 2 |
| `congress_votes_reread` | report none | observed_median 114.17, none / none, support 3 |
| `jurisdictions_seed` | report none | default 168, none / none, support 0 |
| `official_person_links` | report none | observed_median 97.84, none / none, support 3 |
| `officials_former_members` | report none | observed_median 382.48, none / none, support 1 |

The batch over the canary's own items (55): every walker, `nightly_cron`,
`fec_bulk` and `edgar_daily` reads `fresh`. Not fresh: `agency_enrichment`,
`congress_votes_reread`, `jurisdictions_seed` and `officials_former_members`
`stale` at the canary's nominal 48 h, with no report threshold, so none
raises; `nightly_killed` and `nightly-sync` `missing`; `usaspending_bulk` and
`usaspending_bulk_assistance` `held` (FIX-1291's hold).

| at the read | clock | source | `hours_since_complete` | status |
|---|---|---|---:|---|
| `congress_bill_details` | 21:41:01.305Z 12-20 | `next_due_at` | 1.88 | fresh |
| `congress_vote_rolls` | 06:22:36.705Z 12-21 | `next_due_at` | −6.82 | fresh |
| `congress_crs_summaries` | 08:31:16Z 12-24 | `next_due_at` | −80.96 | fresh |
| `nightly_cron` | 23:15:23.054Z 12-20 | complete | 0.30 | fresh |
| `fec_bulk` (252 h) | 23:07:10.825Z 12-20 | complete | 0.44 | fresh |
| `edgar_daily` (36 h) | 21:08:25.745Z 12-20 | complete | 2.42 | fresh |

### Each canary run since the push (`scripts/canary-read-runs.sql` C1, 23:34:25.390Z)

`w` 2026-12-19T08:18Z → 2026-12-20T23:30Z. C1 reads three runs and
**`fallbacks` `[]`**: none read `fallback_literal`. Conclusions from `gh run
list --workflow sync-canary-check.yml -L 8` (23:38Z).

| run (`started_at`, Z) | `gh` run · event · conclusion | seconds | `rollup_registry` | `rollup:` conditions | transitions | alert | `vacuum_left` |
|---|---|---:|---|---|---|---|---|
| 12-19 10:22:43.151 | 50475768716 · schedule · `success` | 18.2 | `registry`, 55, 1 attempt, 4,142 ms | **none** | **`recovered:rollup:congress_vote_rolls`, `recovered:rollup:fec_bulk`, `recovered:rollup:jurisdictions_seed`, `recovered:rollup:official_person_links`** | `RECOVERED`, sent | keys 11, over `[]` |
| 12-20 05:00:46.817 | 50583591591 · workflow_dispatch · `success` | 13.5 | `registry`, 55, 1 attempt, 1,493 ms | **none** | none | none, not sent | keys 12, over `[]` |
| 12-20 10:28:59.382 | 50613441151 · schedule · `success` | 15.2 | `registry`, 55, 1 attempt, 1,782 ms | **none** | not read (no third log) | none (`alert_tier` null) | keys 12, over `[]` |

- **The first run cleared all four** of 05:00:42Z 12-19's conditions
  (`rollup:congress_vote_rolls` escalate, `rollup:fec_bulk`,
  `rollup:jurisdictions_seed` and `rollup:official_person_links` report),
  read from its log's JSON summary (`gh run view 50475768716 --log`): its
  `stale_rollups`, `escalating_rollups` and `report_only` are `[]`, no
  pipeline `reports` or `escalates`, and the walkers read fresh on their
  `next_due_at` clocks.
- **No run since has raised a condition of any kind**; `crs_key_present` is
  false on all three. The 05:00Z 12-20 run's log (`gh run view 50583591591
  --log`) prints the five guessed cadences `reportAfterHours` null, `reports`
  false: `agency_enrichment`, `congress_votes_reread`, `jurisdictions_seed`
  and `officials_former_members` `stale`, `official_person_links` `fresh`.

### W: the walkers' first landing night (`scripts/fix1516-read-first-runs.sql` W1, 23:34:39.374Z)

`w` 2026-12-19T08:00Z → 2026-12-20T23:30Z. A walker is taken by the
migration's W1, never by name: three rows (`bill-details`, `crs-summaries`,
`vote-rolls`), each `stale_after 2 hours`. One row a run; the clock is the
later of the previous `complete` / `partial` row's end and that row's
`next_due_at` (W2's shape).

| walker | run | started → ended (Z) | s | rows | `next_due_at` written | the clock it started against | h past the clock | between the clock and the start |
|---|---|---|---:|---|---|---|---:|---|
| `bill-details` | f85b4c5f | 12-19 19:31:02 → 19:31:04 | 1.8 | 0 | 07:31:04.282Z 12-20 | `next_due_at` 19:25:59.881Z 12-19 | 0.08 | armed 1 (19:27:00Z), `nothing_due` 2; its own `live` ×2 |
| | 572106f5 | 12-20 07:36:04 → 07:38:49 | 165.0 | ins 572 / upd 36, 141 requests | none | `next_due_at` 07:31:04Z 12-20 | 0.08 | armed 2; `queued` ×1 (07:33:00Z) |
| | 70f2768a | 12-20 09:40:57 → 09:41:01 | 3.9 | 0 | 21:41:01.305Z 12-20 | run end 07:38:49Z 12-20 | 2.04 (0.04 past the rule's end + 2 h) | 12 armed, 12 reaped, 49 `nothing_due`; no skip, no entry naming it |
| `vote-rolls` | 39782950 | 12-19 18:11:13 → 18:11:21 | 8.3 | 200 | 06:11:21.227Z 12-20 | `next_due_at` 18:07:42.889Z 12-19 | 0.06 | armed 1 (18:09:00Z), `nothing_due` 1; its own `live` ×1 |
| | cab206b9 | 12-20 06:16:17 → 06:17:56 | 98.4 | 200 | 18:17:55.807Z 12-20 | `next_due_at` 06:11:21Z 12-20 | 0.08 | armed 1 (06:13:02Z), `nothing_due` 1; its own `live` ×1 |
| | 2c2273ae | 12-20 18:21:08 → 18:22:37 | 88.5 | 200 | 06:22:36.705Z 12-21 | `next_due_at` 18:17:55Z 12-20 | 0.05 | armed 1 (18:19:00Z), `nothing_due` 1; its own `live` ×1 |
| `crs-summaries` | — | no run in the window | | | | `next_due_at` 08:31:16Z 12-24 | | |

Every arm and reap, reasons whole: `bill-details` 19:27:00Z `stale_after 2
hours → -00:01:00; request gha_dispatch_request_bill-details` → 19:33:00Z
`succeeded: GHA` (1,806 ms); 07:35:00Z `→ -00:03:55` → 07:39:00Z (165,020 ms);
09:39:00Z `→ -00:00:10` → 09:43:00Z (3,943 ms). `vote-rolls` 18:09:00Z `→
-00:01:17; request gha_dispatch_request_vote-rolls` → 18:13:00Z (8,285 ms);
06:13:02Z `→ -00:01:38` → 06:19:00Z (98,401 ms); 18:19:00Z `→ -00:01:04` →
18:23:00Z (88,450 ms). Held off across the window, by class: `bill-details`
`live` 4 (19:29Z 12-19 → 09:41Z 12-20) and `queued` 1 (07:33Z 12-20);
`vote-rolls` `live` 4 (18:11Z 12-19 → 18:21Z 12-20). No `hold: landing`, no
`yield` and no box skip falls between any walker's clock and its start.

| walker | longest past due | beside 24 (the floor) · 36 · 60 | what held it at that longest |
|---|---|---|---|
| `bill-details` | **0.08 h** (19:25:59 → 19:31:02Z 12-19; 07:31:04 → 07:36:04Z 12-20) | under all three | nothing held it off: armed 1–4 min after its due, then the runner's start; the `live` entries are its own run |
| `vote-rolls` | **0.08 h** (06:11:21 → 06:16:17Z 12-20) | under all three | the same: armed 06:13:02Z, its run started 06:16:17Z |
| `crs-summaries` | not due in the window | | |

**Saturday's hold (21:41:00Z 12-19 → 03:23:24Z 12-20) and its ramp (→
04:23:24Z) held no walker:** none fell due inside them. Sunday's hold (to
05:44:55Z 12-21) holds `bill-details`, due 21:41:01Z 12-20; that is Monday's.

### E1: the EDGAR daily since 00:00Z 12-18 (the same file, E1, 23:34:58.670Z)

| id | started → ended (Z) | s | status | ins / upd | `no_filings` | `index_file` | `rows_13dg` | `skip_reason` | other keys |
|---|---|---:|---|---|---|---|---:|---|---|
| e6c7625f | 12-18 21:08:33 → 21:08:34 | 1.2 | complete | 0 / 0 | — | `master.20261217.idx` | 108 | — | documents_found, dry_run, fetch_errors, filings_fetched, github_*, holders_parsed, holders_with_pct, not_fetched, peak_rss_mb, rows_13dg_by_form, rows_tracked, samples, unparsed |
| **b56a903d** | **12-19 21:07:41.039 → 21:07:41.692** | 0.7 | **complete** | **0 / 0** | **true** | `master.20261218.idx` | 92 | — | github_*, peak_rss_mb, rows_13dg_by_form |
| c11674e8 | 12-20 21:08:23.359 → 21:08:25.745 | 2.4 | complete | 0 / 0 | true | `master.20261218.idx` | 92 | — | the same |

- **b56a903d is the first row started after 06:45Z 12-19 that read a file
  with no tracked row**, and it ended `complete`, 0 rows, `no_filings` true
  (before E1 such a day ended `skipped`: 04e4cd00, 21:10Z 12-16).
- **The canary judged `edgar_daily` fresh on it:** the 05:00Z 12-20 run's
  summary reads `lastCompleteAt` 21:07:41.692Z 12-19, `clockSource`
  `complete`, 7.89 h, `freshnessStatus` `fresh` (36 h; observed_median 24,
  support 24). R1's batch at 23:33Z reads it fresh on the next quiet row,
  c11674e8 (Sunday's nightly, the same index file, 2.42 h).

### G1, by clause: **MET**

| clause | as read |
|---|---|
| (a) R1's md5s and rows as pushed; 55 listed; the walkers and `nightly_cron` on registry 24 (36 / 60), `fec_bulk` on override 168 (252 / 420), the five guessed cadences with no report threshold | **met**: R1 above, every value as pushed |
| (b) a run started after 08:18:28Z 12-19 has ended, and every such run's stamp reads `registry` with the list's count | **met**: three runs, each `registry` / 55, one attempt; `fallbacks` `[]` |
| (c) no `rollup:` condition for a walker under 36 h past its due | **met**: no condition on any run; the walkers' longest was 0.08 h |
| (d) no `rollup:` condition for a guessed cadence | **met**: none on any run |
| (e) the first run carries none of the four and its transitions name them cleared; each run's conclusion | **met**: 10:22Z 12-19 raised nothing and logged all four `recovered`, alert `RECOVERED`; conclusions `success`, `success`, `success` |
| (f) the first quiet `edgar_daily` row ended `complete`, 0 rows, `no_filings` true, and reads fresh | **met**: b56a903d; the canary judged it fresh at 05:00Z 12-20, and R1's batch reads the next quiet row fresh |

FIX-1516 is recorded closed on prod by an empty commit (cc-444 Item 5).

### Every statement, as run

From the primary checkout, `node scripts/db-query.mjs --prod --timeout <t>
--file <scratch>/<s>.sql`, each extracted alone with `awk` from its committed
file at `224a9b1f`; every one exited 0 at its first try and none missed its
bound. Numbers are the run's order (the rest are in the swap audit's
"Saturday's landing, uptime day 6 (cc-444)" and the odr audit's "The first
one-shot after a rewrite (cc-444)").

| # | statement | `read_at` (Z, 12-20) | `--timeout` | rehearsal (`EXPLAIN` total on the clone) |
|---:|---|---|---|---|
| 9 | `scripts/fix1516-read-push.sql` R1 | 23:33:36.500 | 30s | unchanged (cc-442) |
| 10 | `scripts/canary-read-runs.sql` C1 | 23:34:25.390 | 15s | 158.99 |
| 11 | `scripts/fix1516-read-first-runs.sql` W1 | 23:34:39.374 | 15s | 358.70 |
| 12 | the same file, E1 | 23:34:58.670 | 15s | 265.00 |
| 16 | `scripts/canary-read-runs.sql` C3 (a spare: `donor_rollup_refresh`'s rows for the odr audit's K1) | 23:36:39.871 | 30s | 275.36 |

Tier A: `gh run list --workflow sync-canary-check.yml -L 8` and `gh run list
--workflow nightly.yml -L 4` (Phase 0, and again at 23:38Z); `gh run view
50475768716 --log` (19:26Z, the first run's cleared lines) and `gh run view
50583591591 --log` (23:37Z, clause (f)'s line), the two allowed.

## The first walker held by a landing (cc-448)

Read 23:31–23:39Z Mon 12-21 from the primary checkout, read-only; nothing here
wrote anything on prod. The statements are listed in
`docs/audits/2026-12-11-swap-step.md` "Sunday's landing, uptime day 7
(cc-448)", "Every statement, as run".

**Sunday's hold held `congress_bill_details` 8.50 h past its due instant.** It
fell due at 21:41:01.305Z 12-20, inside the hold. Read 7 above names what
holds a walker. The canary's 05:00Z run judged it 7.33 h past due and raised
nothing. Its report line is 36 h, and it escalates at 60. No other walker fell
due inside the hold.

### N1: the walkers' runs (`scripts/fix1516-read-first-runs.sql` W1, 23:31:54.479Z)

`w` 2026-12-20T20:00Z → 2026-12-22T03:00Z (the window's close; nothing starts
after the read). A walker is a `github_actions` registry row with a
`stale_after` rule (W1). The clock is the later of the previous `complete` or
`partial` row's end and that row's `next_due_at` (W2's shape). "Past" is the
hours from that clock to the run's start.

| walker | run | started (Z) | s | status | ins / upd | `next_due_at` written | its clock (term) | past |
|---|---|---|---:|---|---|---|---|---:|
| `congress_bill_details` | afc822d2 | 12-21 06:10:56.820 | 12.7 | complete | 31 / 3 | none | **21:41:01.305Z 12-20** (`next_due_at`, 70f2768a) | **8.50 h** |
| | 46b9eb08 | 12-21 08:16:02.980 | 2.3 | complete | 0 / 0 | 20:16:04.923Z 12-21 | 06:11:09.521Z 12-21 (`run_end`, afc822d2) | 2.08 h |
| | f4f5b491 | 12-21 20:21:03.123 | 2.0 | complete | 0 / 0 | 08:21:04.974Z 12-22 | 20:16:04.923Z 12-21 (`next_due_at`) | 0.08 h |
| `congress_vote_rolls` | b1f515f9 | 12-21 06:26:11.253 | 7.7 | complete | 6 / 0 | 18:26:18.796Z 12-21 | 06:22:36.705Z 12-21 (`next_due_at`, 2c2273ae) | 0.06 h |
| | 8193d122 | 12-21 18:31:18.586 | 5.1 | complete | 0 / 0 | 06:31:23.323Z 12-22 | 18:26:18.796Z 12-21 (`next_due_at`) | 0.08 h |
| `congress_crs_summaries` | none in the window | | | | | | 08:31:16Z 12-24 (`next_due_at`) | — |

**Each walker's longest, beside Saturday's 0.08 h and the 24 h floor, the 36 h
report and the 60 h escalation:**
- **`congress_bill_details`: 8.50 h** (afc822d2), beside Saturday's 0.08 h;
  under 24, 36 and 60.
  - **What held it**, from the ticks between its clock and its start: `hold:
    landing (provisional)` 45 (21:43 → 23:15Z) and `box: io_saturated` 2
    (23:05Z, 23:07Z). Then `hold: landing` 194 (23:17Z → 05:43Z), **the
    landing's hold**, to `landing_until` 05:44:55Z.
  - Then the ramp: `queued (bill-details)` 5 (05:45:03 → 06:01:00Z) and
    `units … (ramp)` 7 (05:47 → 06:07Z), behind the ramp's one-at-a-time
    daily jobs.
  - It armed at 06:09:00.415Z: `stale_after 2 hours → -08:27:58; request
    gha_dispatch_request_bill-details; ramp until 2026-12-21 06:44:55+00`.
    It was reaped 06:13:00.977Z, `succeeded: GHA`, 12.7 s.
  - So 8.06 h of the 8.50 are the hold (21:41 → 05:44:55Z), and 0.40 h the
    ramp.
- **`congress_bill_details`, 46b9eb08: 2.08 h**, against `run_end`. afc822d2
  found work (31 inserted, 3 updated) and so wrote no `next_due_at`. The
  dispatcher's own due was its end plus `stale_after 2 hours`, 08:11:09Z. It
  armed 08:13:01Z (`→ -00:01:50`), 0.03 h past that.
- **`congress_vote_rolls`: 0.08 h** (8193d122). Its clock (06:22:36.705Z) fell
  after the hold. Its first run armed at 06:23:00.445Z in the ramp
  (`→ -00:00:23`). Nothing held it but `live (vote-rolls)`.
- **`congress_crs_summaries`:** no run; it is not due until 08:31:16Z 12-24.

No yield to the nightly and no `prod session held` skip read in the walkers'
rows. No dial is advised.

### Y1: each canary run since 23:30Z 12-20 (`scripts/canary-read-runs.sql` C1, 23:31:53.990Z)

`w` 2026-12-20T23:30Z → 2026-12-22T03:00Z. C1 reads two runs and **`fallbacks`
`[]`**: none read `fallback_literal`. Conclusions are from `gh run list
--workflow sync-canary-check.yml -L 8` (23:39Z).

| run (`started_at`, Z) | `gh` run · event · conclusion | seconds | `rollup_registry` | conditions | `vacuum_left` | entity_tags VM |
|---|---|---:|---|---|---|---|
| **12-21 05:00:42.867** | 50731948829 · `workflow_dispatch` (05:00:13Z) · success | 18.3 | `registry`, 55, 4,334 ms, 1 attempt | **none** (no `rollup:` key; not escalated) | 13 keys, `over []`, none malformed or superseded | 99.1 % |
| 12-21 12:25:28.097 | 50800073565 · `schedule` (12:24:53Z) · success | 14.3 | `registry`, 55, 1,564 ms, 1 attempt | none | 13 keys, `over []` | 98.2 % |

- **The first run to judge a walker the hold kept back** is 05:00:42.867Z,
  inside the hold (to 05:44:55Z). `congress_bill_details`' clock then was
  21:41:01.305Z 12-20, so it was **7.33 h past due**. Its line is registry 24
  (report 36 h / escalate 60 h, support 45), and it raised nothing.
  `congress_vote_rolls` was not yet due (06:22:36Z).
- **The schedule run came at 12:24:53Z**, not near 10:30Z. Its two
  predecessors were created at 10:28:28Z 12-20 and 10:22:10Z 12-19. It ran
  after 12-21's backup window.
- **THE REPAIR DID NOT HOLD: no.** Neither run carries a `rollup:` condition,
  for a walker or for a guessed cadence. R1's md5s and rows are as pushed
  (below).

### R1 (`scripts/fix1516-read-push.sql`, 23:31:47.878Z)

| | as pushed (cc-442) | this read |
|---|---|---|
| `check_rollup_freshness` | `d318b49e37d33aae7e9d8267f4bae92f` | the same |
| `list_scheduled_rollup_pipelines` | `93f5950ca08e747cbdd130455ef7ec25` | the same |
| `check_rollup_freshness_batch` | `02a290ddcd7dff1849ada1ed7f063f5c` | the same |
| the crs row | none | none |
| the `fec_bulk` row | 168 h, `md5(note)` `eb9178b4…` | 168 h, updated 08:18:25.868Z 12-19, no hold, no retirement |
| listed · orphans | 55 · none | 55 · none |
| by `cadence_source` | default 3, override 4, registry 19, cron_schedule 1, observed_median 28 | the same |
| head | `20261219004000` / 608 | `20261220002000` / 610 (cc-447's two FIX-1524 files) |
| **`would_raise`** | nothing | **nothing (`[]`)** |

| at the read | clock | source | `hours_since_complete` | status |
|---|---|---|---:|---|
| `congress_bill_details` (registry 24, 36 / 60) | 08:21:04.974Z 12-22 | `next_due_at` | −8.82 | fresh |
| `congress_vote_rolls` (registry 24, 36 / 60) | 06:31:23.323Z 12-22 | `next_due_at` | −6.99 | fresh |
| `congress_crs_summaries` (registry 24, 36 / 60) | 08:31:16Z 12-24 | `next_due_at` | −56.99 | fresh |
| `nightly_cron` (registry 24, 36 / 60) | 21:17:00.758Z 12-21 | complete | 2.25 | fresh |
| **`fec_bulk`** (override 168, 252 / 420) | 23:07:10.825Z 12-20 | complete | 24.41 | fresh |
| **`edgar_daily`** (observed_median 24, 36 / 60, support 26) | 21:09:08.225Z 12-21 | complete | 2.38 | fresh |

The batch's not-fresh rows are as cc-444 read them, plus
`official_person_links`:
- `stale` at the canary's nominal 48 h: `agency_enrichment`,
  `congress_votes_reread`, `jurisdictions_seed`, `official_person_links` and
  `officials_former_members`. Each has no report threshold, so none raises.
- `missing`: `nightly_killed` and `nightly-sync`.
- `held`: `usaspending_bulk` and `usaspending_bulk_assistance`.

### EDGAR (`scripts/fix1516-read-first-runs.sql` E1, 23:31:55.008Z)

`w.lo` 2026-12-19T00:00Z. Three rows, each `complete`, `no_filings` true,
`index_file` `master.20261218.idx`, `rows_13dg` 92, no error:

| id | started (Z) | s |
|---|---|---:|
| b56a903d | 12-19 21:07:41.039 | 0.7 |
| c11674e8 | 12-20 21:08:23.359 | 2.4 |
| **47152aa2** | **12-21 21:09:07.030** | 1.2 |

Monday's run (Monday's nightly, 50898897176) read the same 12-18 index file as
the weekend's two.
