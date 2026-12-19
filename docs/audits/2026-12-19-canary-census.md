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
