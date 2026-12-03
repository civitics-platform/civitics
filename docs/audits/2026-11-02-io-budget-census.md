# The IO-budget census — the 11-02 post-landing throttle (cc-262, read-only prod)

Run 2026-11-03 01:33Z → ~03:30Z (Mon 11-02 evening PST). Read-only against
Supabase Pro: `db-query --prod` (every read under `statement_timeout 30s`, no
`count(*)` over a table ≥ 1 M rows, `EXPLAIN` without ANALYZE), the Prometheus
endpoint (GET), the Upstash ring (LRANGE), `gh`. No migration, no dial, no
`--call`. The one deploy is FIX-1375's sampler (code-only). Prod head
`20261101000000` / 538, postmaster 10-25 13:25:53Z. The four pins were as cc-258
read them (`box_is_saturated ac8dbcdd`, `dispatch_one_unit d6a9073b`,
`get_dispatcher_status 4c305237`, `prod_op_gate 1d3507cd`).
`track_io_timing` is off, `log_temp_files` is −1 and `shared_buffers` is 256 MB.

**The finding in one paragraph.** 11-02 had one throttle, not two stalls. It
ran 03:51 → 08:07Z, about 4 h 15 min, with memory flat. Five heavy dispatched
units ran back to back at 6–28× their walls. Each one armed in a clean
15-minute bucket between bursts of pg_cron startup timeouts, because nothing
the dispatcher reads is IO. The match that lit it was the ec-crawl's
post-landing `entity_connection_stats_windows` pass. Each of its 16 windows
reads ~8.8 GB from `/data` at the gp3 volume's 3,000-IOPS ceiling, and the pass
had begun at 03:01Z. On top of it at 03:53Z, `refresh_platform_counts()`
seq-scanned `entity_connections` three times. The same stack, with the same
statements cancelled, ran on 09-01 and 08-31.

## 1. The budget readings (Supabase Reports → Database → "Disk IO consumed", UTC days)

| day | reading | when read | what the day held |
|---|---|---|---|
| 10-27 → 10-30 | 1 % each | (cc-262's prompt) | quiet weekdays |
| 11-01 Sun | 17 % | final | contract-flow 2,792 s 00:21–01:07Z; the drop-night landing 21:05–23:03Z |
| 11-02 Mon | 88 % | ~05:40Z | the post-landing tail (below) |
| 11-02 Mon | **88 %** | final (Craig, `/cc` args) | still 88 %: nothing after ~05:40Z moved it |
| 11-03 Tue | **9 %** | ~01:30Z (Craig) | the 00:47Z weekly (1,236 s) and ec-crawl ecs windows 4–7 of a SECOND post-landing pass |

These are the only budget readings that exist. What they imply:

- **88 → 88.** The figure did not climb through the afternoon, although the box
  ran normal work from 08:13Z, including ec-crawl units at 52–95 s and the
  ecs pass's windows 4–16 to 11:31Z. Either the dashboard reports the day's
  **deepest depletion** (a low-water mark that refills invisibly), or
  above-baseline use after 05:40Z was negligible. It did **not** reach
  100 %. That sits badly with a 4 h throttle. Without the series this is
  undecidable: the dashboard aggregate may hide an hour at empty. The
  sampler's all-disk MB/s against the 87 Mbps (~10.9 MB/s) baseline answers it
  from the first throttled day on.
- **9 % in 90 minutes on 11-03.** The weekly plus four ecs windows spent 9 %
  of a day's budget. At that rate a full 16-window pass alone spends ~35–45 %.

## 2. Attribution — 11-02 03:00 → 08:30Z, 15-min buckets (read 3)

The columns join `cron.job_run_details` (all jobs), the Upstash ring (2-min
samples; a missing sample = the route could not scrape = the box's ingress
was starved), and `dispatch_log` arms / reaps / box-skips. **Bold** = a bucket
with `job startup timeout`s, the stall signature: 270 of them 03:45 → 08:15Z.

| bucket (Z) | cron runs / startup timeouts | ring samples (of 7–8) | load1 max | MemAvail min MB | swap max MB | pgmajfault/s mean | dispatcher armed | reaped | box skips |
|---|---|---|---|---|---|---|---|---|---|
| 03:00 | 39 / 0 | 8 | 1.59 | 290 | 494 | 193 |  | fe-crawl 0s, ec-crawl 173s |  |
| 03:15 | 40 / 0 | 7 | 2.45 | 245 | 618 | 203 | ec-crawl, fr-vacuum-analyze, fe-crawl | ec-crawl 285s, fr-vacuum-analyze 166s, fe-crawl 0s |  |
| 03:30 | 40 / 0 | 8 | 1.29 | 271 | 535 | 223 | vote-stats-refresh, ec-crawl | vote-stats-refresh 16s, ec-crawl 281s |  |
| **03:45** | 39 / **10** | 5 | 1.87 | 248 | 472 | 103 | ec-crawl |  |  |
| **04:00** | 30 / **23** | 1 | 31.41 | 366 | 579 | — |  |  | stale ×5 |
| **04:15** | 47 / **16** | 4 | 17.48 | 283 | 541 | 197 |  | ec-crawl 2079s | stale ×1, fork_failures ×3 |
| **04:30** | 38 / **12** | 5 | 8.93 | 380 | 545 | 88 |  |  | fork_failures ×4 |
| 04:45 | 42 / 0 | 7 | 2.4 | 335 | 564 | 103 | fe-crawl, ec-crawl, ec-vacuum-analyze, donor-rollup-refresh | fe-crawl 0s, ec-crawl 0s, ec-vacuum-analyze 129s | fork_failures ×1 |
| **05:00** | 37 / **19** | 4 | 19.59 | 260 | 532 | 234 |  |  | fork_failures ×2 |
| **05:15** | 35 / **26** | 0 | — | — | — | — |  |  | stale ×2, fork_failures ×1 |
| **05:30** | 41 / **14** | 3 | 8.63 | 447 | 535 | 111 |  | donor-rollup-refresh 2230s | stale ×1, fork_failures ×4 |
| 05:45 | 37 / 0 | 7 | 0.15 | 319 | 508 | 46 |  |  | fork_failures ×1 |
| **06:00** | 39 / **13** | 6 | 9.21 | 248 | 523 | 247 | refresh-derived-mvs-daily |  | stale ×1 |
| **06:15** | 32 / **25** | 1 | 25.13 | 359 | 571 | — |  |  | fork_failures ×1, stale ×1 |
| **06:30** | 44 / **7** | 6 | 14.46 | 301 | 512 | 76 | rule-taggers-daily | refresh-derived-mvs-daily 1519s | fork_failures ×4 |
| **06:45** | 37 / **18** | 3 | 18.48 | 320 | 544 | 139 |  |  | fork_failures ×2, stale ×1 |
| **07:00** | 38 / **27** | 3 | 20.73 | 364 | 609 | 165 |  |  | fork_failures ×1 |
| **07:15** | 37 / **12** | 2 | 12.04 | 334 | 565 | 198 |  |  | stale ×1, fork_failures ×4 |
| **07:30** | 38 / **13** | 4 | 6.56 | 212 | 543 | 245 |  |  | stale ×1, fork_failures ×3 |
| **07:45** | 37 / **32** | 2 | 16.19 | 240 | 527 | 56 |  |  | stale ×1 |
| **08:00** | 38 / **3** | 6 | 3.81 | 214 | 499 | 115 | fe-crawl | rule-taggers-daily 5180s | fork_failures ×6 |
| 08:15 | 39 / 0 | 7 | 0.4 | 292 | 511 | 90 | ec-crawl, ec-crawl | fe-crawl 0s, ec-crawl 52s |  |

What it says:

- **Memory is not in it.** MemAvailable ran 212–447 MB and swap ≤ 618 MB through
  the window. These are ordinary numbers for this box. cc-250's 10-25 wedge
  had swap at the 1 GiB ceiling.
- **Swap-in and major faults FELL during the stall.** pgmajfault fell from
  ~200–330/s before 03:54Z to 56–245/s inside it. With load1 at 16–31, that
  means processes queued on IO that was not being served. A device delivering
  its normal ~3,000 IOPS would have kept swap-in near its pre-stall rate.
- **The dispatcher armed into the gaps.** The two clean buckets (04:45, 05:45)
  are where `box_is_saturated` cleared. The 04:45 window armed four units,
  including **donor-rollup-refresh** (04:57Z). It then ran 2,227 s and did
  **0 of 32 chunks** before its own box check bailed ("box saturated (stale)
  — resumable at chunk 0"). That was 37 min of reads that wrote nothing. The
  next clean minute armed **refresh-derived-mvs-daily** (06:01Z, 1,519 s,
  cancelled mid-unit at `rebuild_entity_search_index`). The one after armed
  **rule-taggers-daily** (06:37Z, 5,180 s against p50 186 s).
- **The front door:** `front_door_watch` rows are missing at 04:15, 04:30, 05:30
  and 07:15Z. Several that did land took 6–8 s (05:15, 06:15, 06:45, 07:00,
  07:45, 08:00) against the usual 1–2 s.

The walls, against the 30 days before (`dispatch_log` reaped rows since 10-03):

| unit | p50 (n) | worst before 11-02 | 11-02 | × p50 |
|---|---|---|---|---|
| ec-crawl unit (ecs window 3/16) | 60–95 s normal unit; ecs window ~250 s post-landing | 2,079 s (cancel, backoff → 06:27Z) | 2,079 s | ~8× a post-landing window |
| donor-rollup-refresh | 0.1 s (28; most are no-ops) | 1,432.8 s (10-26, a post-landing Monday) | 2,230 s, 0 chunks | — |
| refresh-derived-mvs-daily | 225.1 s (8) | 349.5 s (11-01) | 1,519 s, cancelled | 6.7× |
| rule-taggers-daily | 186.2 s (14) | 213.7 s | 5,180 s | 27.8× |
| platform-counts-daily (cron 48) | 20–69 s | 102.0 s (10-26) | 2,065.9 s, cancelled | ~50× |
| ec-vacuum-analyze | 8.9 s (9) | 127.8 s (10-26) | 128.8 s | the post-landing norm |
| fr-vacuum-analyze | 9.5 s (14) | 172.9 s (10-26) | 165.9 s | the post-landing norm |

The two vacuums ran at their post-landing norm (10-26 had the same 128 / 173 s).
They are part of the load, not victims of it.

## 3. What was reading (read 4) — pgss and pg_statio, cumulative since 10-25 13:25:52Z

`pg_stat_statements` total `shared_blks_read` is **1,047.9 GB** (8 KB blocks, a
miss in shared_buffers, which may still be an OS-cache hit) and `temp` is 29.7 GB.
The top by blocks read:

| GB read | calls | mean s | max s | hit % | statement |
|---|---|---|---|---|---|
| **341.5** | 154 | 112.5 | 2,079.2 | 89.3 | `CALL run_entity_connections_rebuild($1, p_max_units := $2)` (the ec-crawl) |
| 93.7 | 10 | 562.2 | 1,518.7 | 94.0 | `CALL refresh_derived_mvs($1)` (+ 5.20 GB temp) |
| 80.9 | 17 | 382.5 | 2,227.2 | 93.7 | `CALL donor_rollup_rebuild_bulk_dispatched()` (+ 5.00 GB temp) |
| 55.5 | 1,271 | 4.2 | 22.0 | 83.8 | `INSERT INTO financial_relationships …` (the FEC landing) |
| 42.8 | 9 | 800.8 | 5,179.9 | 96.8 | `CALL run_rule_taggers($1)` |
| 32.7 | 1 | 2,791.6 | 2,791.6 | 80.1 | `CALL refresh_contract_flow_rollups()` |
| 28.5 | 9 | 149.9 | 181.2 | 0.2 | `SELECT get_financial_entity_naics()` |
| 28.4 | 387 | 5.9 | 456.1 | 77.7 | `CALL run_fe_totals_crawl(…)` |
| 23.9 / 23.6 / 22.9 | 9 / 9 / 8 | 59 / 47 / 50 | 99 / 129 / 173 | 33 / 24 / 17 | `VACUUM (ANALYZE)` FE / EC / FR |
| **22.5** | 7 | 51.2 | 102.0 | 13.7 | `CALL refresh_platform_counts()` (the cancelled 11-02 run is not recorded) |
| 22.1 | 53 | 28.8 | 46.2 | 43.0 | `SELECT id, canonical_name, entity_type FROM financial_entities WHERE id > $1 …` |
| 19.8 | 1,083 | 1.6 | 7.4 | 22.8 | `SELECT id, donor_fingerprint FROM financial_entities WHERE donor_fingerprint = ANY($1)` |
| 17.5 | 1 | 986.2 | 986.2 | 94.2 | `CALL refresh_treemap_individuals_global()` |

The ec-crawl is a third of every block read since the restart. Its
`entity_connection_stats_windows` stage is the heavy part (section 5). By
temp written, the top is a PostgREST `data_sync_log` read (12.56 GB over
4,700 calls; FIX-1357's territory), then refresh_derived_mvs (5.20 GB) and
donor-rollup (5.00 GB). `pg_statio_user_tables`, cumulative, read at 02:20Z:

| table | heap_blks_read | heap_blks_hit | idx_blks_read | idx_blks_hit |
|---|---|---|---|---|
| entity_connections | 34,535,008 (263 GB) | 143,961,537 | 11,411,722 | 51,864,639 |
| financial_relationships | 28,183,667 (215 GB) | 44,290,477 | 9,315,678 | 28,257,801 |
| financial_entities | 20,313,272 (155 GB) | 35,227,913 | 4,265,357 | 46,263,715 |
| entity_tags | 4,574,801 (35 GB) | 13,813,454 | 2,998,565 | 27,472,081 |
| votes | 1,949,123 | 6,069,461 | 245,098 | 156,989,101 |
| proposals | 1,470,413 | 3,596,547 | 196,555 | 2,775,913 |
| officials | 670,418 | 14,743,394 | 121,723 | 3,830,980 |

The planned end-of-session re-read for a delta was not taken (section 10).

## 4. H2 — `refresh_platform_counts()` on a dirty visibility map (reads 5, 8)

`refresh_platform_counts()` on prod: md5 `a7fdc22d`, cron 48 `53 3 * * *` active,
`cron_job_budget` 1800 s, registry `at 53 3 * * *` `io` **cap 64** (FIX-1357
re-derived it from 128; the prompt's 128 is stale), group `platform`, priority
2. **One transaction.** The 04:27Z cancel rolled back whole, so
`platform_counts` still reads **11-01 03:53:00Z** for all 16 metrics, and so
does `connection_type_counts` (13 rows). The page is one day stale, not wrong.

Visibility at 02:20Z on 11-03, and the plan each count takes now:

| table | relpages | relallvisible / relpages | last vacuum (manual / auto) | n_dead_tup | the count's plan |
|---|---|---|---|---|---|
| entity_connections | 373,641 (2,919 MB) | **0.848** | 11-02 04:54 / 11-01 07:29 | 168,499 | **Seq Scan** (and so are the filtered count and the `connection_type` GROUP BY) |
| entity_tags | 133,332 (1,042 MB) | **0.535** | — / 10-31 22:39 | 238,694 | **Seq Scan** |
| financial_relationships | 674,274 (5,268 MB) | 1.000 | 11-02 03:25 | 0 | Index Only Scan `financial_relationships_type` |
| financial_entities | 245,569 (1,919 MB) | 1.000 | 11-02 22:56 | 0 | Index Only Scan `financial_entities_fec_committee_id_key` |
| proposals | 18,692 | 0.888 | — / 10-31 22:03 | 4,413 | (small) |
| votes / officials / ai_summary_cache | | 1.000 | | 0 | (small) |

At 03:53Z on 11-02, FR had been vacuumed 28 min earlier, so its count was clean.
EC's last vacuum was the 11-01 07:29 autovacuum, before the landing. FE's VM
was dirtied by the landing's totals crawl and not vacuumed until 22:56Z. So the
run read EC's 2.9 GB heap three times plus entity_tags' 1 GB, cold, through
256 MB of shared_buffers on a 904 MB box. pgss puts a normal run at
**3.2 GB/run** (22.5 GB / 7) with a 13.7 % hit ratio.

The day-after-landing walls (cron 48, 10-01 → 11-02):

| | Mondays after a landing | every other day |
|---|---|---|
| walls | 10-05 48.6 s · 10-12 *server restarted* · 10-19 40.3 s · 10-26 **102.0 s** · 11-02 **2,065.9 s cancelled** | 20.0–69.3 s (median ~33 s) |

**Verdict on H2: held as a contributor, not the cause.** A dirty VM costs
platform-counts up to ~3× on a post-landing Monday (10-26: 102 s). The 11-02
cancel is 20× worse than that. It ran inside the throttle, and every unit
inside it ran 6–28× slow. Its 3 EC seq scans arrived at 03:53Z exactly as the
ecs window and the post-vacuum reads were already saturating the volume. That
is three cold full-heap reads that bought nothing a `reltuples` read could not.

**Option verdict (FIX-1376): option 1.** Make EC / FR / FE / entity_tags
`reltuples`-approximate with `method='approx'`. The column exists, and so does
the `'exact'` path for the small tables. Take the `connection_type` totals from
a fresh rollup or behind the `io:` rung. That removes ~6 of the ~9 GB a cold
run reads. Moving the job under the dispatcher only reschedules the reads.
Gating on `relallvisible / relpages ≥ 0.9` would still Seq Scan EC, whose plan
does not use an IOS at 0.848.

## 5. H3 — the post-landing stack (read 6)

**The ec-crawl's `entity_connection_stats_windows` stage is the elephant.**
Windows per UTC day since 10-12 (from `data_sync_log.metadata.units`):

| day | windows | Σ window s | per window |
|---|---|---|---|
| Sun 10-18 / 10-25 / 11-01 (the pre-landing weekly pass) | 16 / 17 / 17 | 603 / 606 / 535 | **~35 s** |
| Mon 10-12 / 10-19 / 10-26 / 11-02 (after the drop night) | 30 / 25 / 18 / 20 | 4,449 / 1,446 / 3,764 / 4,062 | **~150–250 s** |
| Tue 11-03 to 02:11Z (a second pass, started Mon 23:17Z) | 7 | 1,904 | ~270 s (443 s for window 6/16 at 00:47Z, beside the weekly) |
| Tue–Sat otherwise | 3–4 | 18–41 | ~10 s |

The same 16 windows cost **~7× more after a landing** (~35 s → ~250 s), and a
post-landing Monday runs the pass up to twice. On 11-02 the first pass began
03:01Z (window 1/16 at 03:17, 256 s; window 2/16 at 03:35, 258 s). Window 3/16
armed 03:51Z and is the unit the throttle caught: cancelled at 2,054 s, backoff
to 06:27Z, finished 11:31Z (window 16/16). The live calibration (section 6)
measured one of tonight's second-pass windows. It reads **~8.8 GB from
`/data`** in ~235 s, so a 16-window pass reads on the order of **140 GB**. The
pgss line (341.5 GB over 154 ec-crawl calls since 10-25, two post-landing
Mondays) agrees.

What was LIVE (dispatch_log spans):

- **at 03:56Z:** ec-crawl (window 3/16, armed 03:51), platform-counts (cron 48,
  from 03:53), and the FR vacuum's aftermath (reaped 03:27, 165.9 s). The
  nightly's phases had ended 23:05Z the night before; its FIX-943 vacuum tail
  is in the 22:55–23:03Z rows, not at 03:56.
- **at 05:01Z:** donor-rollup-refresh (armed 04:57, reaped 05:37:05, 2,230 s,
  0 of 32 chunks), after ec-vacuum-analyze (04:51 → 04:57, 128.8 s) in the same
  clean window.
- **at 06:15Z / 07:00Z:** refresh-derived-mvs-daily (06:01 → 06:30), then
  rule-taggers-daily (06:37 → 08:07).

**Verdict on H3: held.** The trigger was the ecs-windows pass, a known
IO-bound unit at the volume's IOPS ceiling. Platform-counts and the vacuums'
reads arrived on top of it. Then the dispatcher stacked four more heavy units
into the stall, one per clean bucket, because it reads no IO signal. The stack
prolonged the throttle from ~30 min (03:56 → 04:27) to ~4 h 15 min.

**The precedents** (`data_sync_log`; cron history is gone):

- **08-31, the Monday after a landing:** refresh_derived_mvs 06:00Z ran 21,919 s,
  **cancelled mid-unit at `rebuild_entity_search_index`**, the same statement
  as 11-02. entity_connections_rebuild 12:15Z ran 1,977 s, cancelled at
  `rebuild_entity_connections_contracts`. This is FIX-1123's starvation window.
- **09-01:** donor_rollup_refresh 12:00Z ran 6,734 s ("budget exhausted"),
  donor_rollup_orphan_sweep 3,390 s, entity_connections_rebuild 12:45Z 2,113 s,
  **cancelled at `entity_connection_stats_windows window 1/16`**,
  entity_connection_stats_orphan_sweep 1,796 s, treemap 5,421 s reaped by the
  budget watchdog. The same stage and the same shape. The 09-01 sweeps were the
  1st-of-month load stacked on it.

## 6. The calibration (read 9) — the box's disk, measured

Two findings came before any number:

1. **Two devices.** The db host's node_exporter reports `nvme1n1` (`/data`,
   57 GB ext4) and `nvme0n1` (the root volume, `/dev/nvme0n1p2` at `/`).
   **Since boot the root volume has read as much as `/data`** (1.89 TB vs
   1.88 TB). `pswpin` alone is 92.6 M pages (~379 GB) and `pswpout` 96.3 M
   (~394 GB), roughly all of root's 410 GB written. The rest of root's reads
   are file-backed pages faulted back in under memory pressure. **The memory
   ceiling is spending the IO budget.** The Micro's burst budget is per
   instance, so both devices draw on it.
2. **The endpoint refreshes once a minute** (a 10 s poll: values change every
   ~60 s, at about :15). A rate over the route's clock is wrong by up to 2×:
   the first 60 s sampler read io_time **184 %**. Σ `node_cpu_seconds_total` /
   ncpu tracks the exporter's clock to the second (Δ59.6 s / 59.8 s / 69.5 s
   per refresh), so it is the denominator. FIX-1375's sampler uses it.

The weekly (00:47 → 01:11Z, 1,235.9 s) had reaped before the session opened, so
the calibration ran on the ec-crawl's second-pass ecs windows (exporter-clock
rates, scratch sampler, 01:35–01:57Z):

| at (Z) | Δt s | /data read MB/s | /data io_time % | queue | /data reads/s | root read MB/s | swap-in pages/s | what |
|---|---|---|---|---|---|---|---|---|
| 01:49:28–01:52:38 | 60–70 | 0.00–0.01 | 0.0–0.2 | 0 | 0.2–1.3 | 0.01–0.33 | 2–32 | **idle floor** |
| 01:53:38 | 59.5 | **58.86** | 43.2 | 9.9 | 414 | 3.98 | 689 | window 9/16, sequential phase (~142 KB/read) |
| 01:54:48 | 67.5 | 28.66 | **96.7** | 28.9 | **3,063** | 21.43 | 970 | random phase |
| 01:55:48 | 57.7 | 28.15 | **101.4** | 30.5 | **3,093** | 7.98 | 337 | random phase |
| 01:56:59 | 69.0 | 25.80 | **97.9** | 30.1 | **2,952** | 4.32 | 224 | random phase |
| 01:38:30 | 60.1 | 26.05 | 100.3 | 31.4 | 3,023 | 6.04 | 243 | window 8/16 (route-clock, cached-pair corrected) |

- **Idle floor:** < 0.1 MB/s, io_time < 0.5 %, < 2 reads/s.
- **The ceiling of a known IO-bound unit:** ~3,000 reads/s at io_time ~100 %,
  queue ~30, ~28 MB/s of ~9.5 KB random reads. That is the **gp3 volume's
  3,000-IOPS baseline**, not a MB/s limit: the sequential phase moved 59 MB/s
  at 43 % busy. The instance was **bursting**: 3,000 + root's 250–870
  reads/s is far above the Micro's baseline, and 11-03 read 9 %, not 100 %.
- **So the throttle signature to look for is a collapse in the CEILING.**
  Reads/s and MB/s fall several-fold at the same ~100 % io_time. The
  arithmetic, from Supabase's Micro figures: an instance baseline of 87 Mbps
  (~10.9 MB/s) against a 2,085 Mbps burst, and an IOPS baseline the
  dashboard's IO tab states (~500 for Micro; to be confirmed against the
  dashboard). A ~6× cut from ~3,000 is the size of 11-02's 6–28× walls.
  This is inferred from the walls. The first throttled day under the sampler
  measures it.

`track_io_timing` cost/benefit (not flipped, out of scope): it would add
`blk_read_time` to pgss (per-statement IO wait, the attribution this census had
to infer), at a clock read per block IO. That is cheap on this hardware
(`pg_test_timing` belongs in the change's prompt). It is the one GUC that
would turn read 4 from blocks into seconds.

## 7. H1 — the post-landing tail burns the budget

**Verdict: held in shape, undecidable in mechanism.** The tail cost ~5× the
landing (11-01 17 % with the landing; 11-02 88 %). The post-landing ecs pass is
~7× its quiet cost and runs at the volume's IOPS ceiling for ~67 min of window
time per pass (more when stacked). 11-03's 9 % in 90 min shows the second pass
alone spending at roughly that rate. What is NOT decided: whether 11-02's
throttle was the instance's burst bucket at zero (the dashboard said 88 %, not
100 %) or a different limiter. The sampler's first throttled day decides it:
io_time ~100 % with all-disk MB/s at ≤ ~11 and reads/s ≪ 3,000 is the bucket.

## 8. The `io:` rung — design (FIX-1375; a migration for a later class-P prompt)

- **Inputs:** the mirror's (`pipeline_state.box_health_mem`) `io_time_pct`,
  `disk_all_read_mbps + disk_all_write_mbps`, and `disk_reads_ps`. These land
  once cc-259 extends `record_box_health_mem`'s `c_numeric` with the sampler's
  rate keys. The RPC **drops** unlisted keys today, and the rates are omitted,
  never null, so the whitelist can be strict. `box_is_saturated` needs the last
  `io_samples` mirror readings, but the mirror keeps one row. So the rung either
  reads a short history (a `box_health_mem_ring` of N rows, or N keys) or the
  RPC keeps a counter of consecutive busy samples. The counter is the smaller
  change.
- **Dials** (`platform_dials`, proposed from section 6):
  `io_time_pct_ceiling` **90** (the IOPS ceiling reads 97–101 %; idle < 1 %),
  `io_samples` **3** (6 min at 2-min cadence; one ecs window is ~4 min, so this
  catches the second window, not the first), `io_mbps_floor` **12** (the
  87 Mbps baseline is ~10.9 MB/s; bursting at the ceiling is ~28 + root's 4–21),
  `io_throttle_hold_min` **60**.
- **Two readings:** `io: saturated`: io_time ≥ ceiling for `io_samples`
  consecutive samples. `io: throttled`: the same AND all-disk MB/s ≤ floor,
  which holds `io_throttle_hold_min` after the last such sample, because a
  throttle ends when the bucket refills, not when the current unit stops.
- **Where:** after `headroom:`, before `io: vacuum live` (rule 410). It
  **excludes every ARM**, as `box: memory` does, and never touches a running
  unit (a cancel mid-window is the 2,079 s partial, which helps nothing). It
  would have refused the 04:47–04:57Z arms (ec-vacuum-analyze,
  donor-rollup-refresh) and 06:01Z / 06:37Z, and left the 03:51Z ecs window
  alone. Arming that window was correct in itself. The stack after it was not.
- **The gate:** `prod_op_gate` (d) reads the same input (FIX-1377). **This
  conflicts with FIX-1353** (open, dispatcher s23). FIX-1353 narrows (d) for
  class P to `box_is_saturated` plus the last 10 min. On 11-02 a 10-min or
  60-min window reopened in the 04:45Z and 05:45Z clean buckets, mid-throttle.
  FIX-1353's narrowing is safe only once the `io:` input is in
  `box_is_saturated`, so build FIX-1353 after FIX-1375's rung, or with it.

**As built (cc-264, 2026-11-07).** The placement above contradicts itself: the rung
"excludes every ARM, as `box: memory` does" cannot also sit "after `headroom:`,
before `io: vacuum live`", because `box: memory` is `box_is_saturated`'s verdict at
`dispatch_one_unit` step 4, before any row, and those two are per-row reasons. It was
built box-level: after `memory`, before `watchdog_wall`, as the reasons
`io_throttled` and `io_saturated`, with the streak kept by `record_box_health_mem`.
"Never touches a running unit" holds for cancels only: `box_backoff_gate` and two
units' chunk loops read the same verdict (Craig ruled inherit and document). The 11-02
replay above is inferred from the walls, because no `io_time_pct` sample exists before
11-03. → `docs/OPERATIONS.md` §Disk IO budget.

## 9. How many hours after a landing

The landing ended 23:03Z (nightly reaped 23:05Z). The throttle ran 03:56 →
08:07Z, from **4.9 h to 9.1 h** after it. The ecs first pass completed at
**11:31Z (12.5 h)**. A second full pass ran Mon 23:17Z → Tue (window 11/16 at
02:11Z) and spent 11-03's first 9 %. **Until the rung lands, then: no IO-heavy
push or class-B op from the drop night's 21:00Z until the first post-landing
ecs pass completes (~12.5 h on 11-02), and none during a second pass.**
Practically that means Sunday 21:00Z → Tuesday ~06:00Z, or a clear Saturday.
FIX-1374's push stays on Sat 11-07.

## 10. Not done here, and why

- **Read 7 (the Logs API: `postgres_logs` checkpoint / cancel / fork lines,
  `edge_logs` 5xx per 5 min, the Vercel runtime logs for `/api/cron/box-health`
  03:50–04:30Z): skipped for time.** The per-bucket startup-timeout counts
  above come from `cron.job_run_details`, the same signal; the front-door 5xx
  of 118 at 04:00Z is cc-258's read.
- **The live calibration on the weekly:** the session opened 01:33Z, after it
  had reaped (00:47 → 01:11Z, 1,235.9 s). The calibration ran on the ec-crawl's
  second-pass windows, an IO-bound unit of the same class.
- **The end-of-session `pg_statio` re-read (read 4's delta):** not taken.

## For cc-255 (the `shared_buffers` halving)

The IO before-curve starts at FIX-1375's deploy (11-03, section 6 of cc-262's
report has the first samples). cc-255's before/after adds, from
`data:box-health:series` and receipts §9's IO line: /data read MB/s
p50 / p95 / max, io_time p95 / max, minutes at io_time ≥ 90 %, the all-disk
MB/s, and the dashboard's daily %. The halving trades RAM for exactly these
reads. Root-volume reads (swap and file-backed faults) may FALL if the freed
RAM goes to the page cache, while `/data` reads RISE. Read both.

## The 11-16 pass (cc-286, read-only prod)

The second drop night's post-landing pass under the rung: `io_samples` 2
(FIX-1399) and the stale-mirror hold (FIX-1392 H1), both live since
2026-11-11 01:10:43Z. The landing was fec_bulk complete, 4,159,334 rows,
21:09:25 → 23:24:39Z Sun 11-15. The pass ran from the first ec-crawl arm after
the landing (02:27:02Z Mon, donations window 1/16) to the closing unit
(ecs window 16/16, then the complete unit armed 01:33Z, reaped **01:39:00Z
Tue**). That is 23 h 12 min, against 11-09's 02:41 → 22:21Z.

The sources are cc-266's: `dispatch_log` (box readings per row),
`cron.job_run_details` and the off-box ring (`data:box-health:series --hours
30`, 768 samples from 11-15 20:36Z). The table starts at Sun 23:00Z, the
landing's tail, so the stall before the pass's first arm is in it. Quiet runs
(no skip, no timeout) are merged. **Bold** = startup timeouts.

| 15-min bucket (Z) | ticks | io_sat / io_thr / fork / stale skips | armed | streak max | io max | st10 max | mirror age max | startup timeouts | ring n | ring io max | busy ≥ 90 % at ≤ 12 MB/s (MB/s) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 11-15 23:00 | 7 | 0/0/0/0 |  | — | — | — | — | 0 | 8 | 76.1 | — |
| 11-15 23:15 | 8 | 1/0/0/0 | fe-crawl 23:25 | 2 | 92 | 0 | 40 | 0 | 7 | 100 | — |
| 11-15 23:30 | 7 | 0/0/0/0 | donor-rollup-refresh 23:35, entity-tags-vacuum-analyze 23:37 | 1 | 99.3 | 0 | 35 | 0 | 8 | 99.3 | donor bulk armed 23:35:01 on streak 1 (99.3 %, 86.25 MB/s) |
| 11-15 23:45 | 8 | 0/0/0/0 |  | — | — | — | — | 0 | 7 | 89 | — |
| **11-16 00:00** | 6 | 0/0/4/0 | fe-crawl 00:03 | 1 | 100 | 5 | 176 | **7** | 4 | 100 | 00:10(8.93) |
| **11-16 00:15** | 7 | 0/0/4/0 |  | 1 | 100 | 6 | 762 | **9** | 2 | 81.5 | — |
| **11-16 00:30** | 5 | 0/0/5/0 |  | 0 | 59.4 | 13 | 314 | **10** | 4 | 59.4 | — |
| **11-16 00:45** | 2 | 0/0/1/0 |  | 0 | 29.7 | 4 | 31 | **11** | 2 | 96 | 00:52(7.34) |
| **11-16 01:00** | 4 | 0/0/3/1 |  | 1 | 96 | 16 | 876 | **18** | 3 | 98.9 | 01:14(6.17) |
| **11-16 01:15** | 4 | 0/0/2/2 |  | 1 | 98.9 | 15 | 883 | **23** | 0 | — | — |
| **11-16 01:30** | 4 | 0/0/1/3 |  | 1 | 98.9 | 15 | 1733 | **20** | 2 | — | — |
| **11-16 01:45** | 5 | 0/0/4/1 |  | 1 | 98.9 | 12 | 2678 | **15** | 2 | 30.2 | — |
| **11-16 02:00** | 4 | 0/0/1/3 |  | 1 | 98.9 | 16 | 3541 | **21** | 1 | — | — |
| **11-16 02:15** | 8 | 0/0/6/0 | ec-crawl 02:27 | 1 | 98.9 | 11 | 3751 | **3** | 6 | 7.7 | — |
| **11-16 02:30** | 7 | 0/1/5/0 |  | 4 | 100 | 3 | 161 | **3** | 5 | 100 | 02:38(8.09) 02:40(10.51) 02:42(8.82); hold set 02:38:27 (2nd sample) |
| **11-16 02:45** | 1 | 0/0/0/1 |  | 4 | 98 | 0 | 667 | **24** | 0 | — | — |
| **11-16 03:00** | 5 | 0/0/4/1 |  | 4 | 98 | 14 | 1397 | **12** | 5 | 1.2 | — |
| 11-16 03:15 | 8 | 0/8/0/0 |  | 0 | 0.1 | 0 | 37 | 0 | 7 | 0.1 | — |
| 11-16 03:30 | 7 | 0/6/0/0 | fe-crawl 03:43 | 0 | 3.8 | 0 | 37 | 0 | 8 | 3.8 | hold H-a ends 03:42:25 |
| 11-16 03:45 → 05:45 | 7–8 | 0 | fe-inbound-rollup-refresh, ec-crawl ×3, vote-stats-refresh, fe-crawl ×2, fe-vacuum-analyze | 0 | 55.9 | 0 | 37 | 0 | 7–8 | 84.1 | — |
| **11-16 06:00** | 7 | 2/1/0/0 | refresh-derived-mvs-daily 06:01 | 3 | 97.3 | 0 | 165 | **3** | 7 | 100 | 06:12(6.26); hold set 06:12:25 (3rd sample) |
| 11-16 06:15 | 8 | 0/3/5/0 |  | 5 | 100 | 3 | 165 | 0 | 7 | 100 | 06:16(7.96) 06:18(6.13) |
| 11-16 06:30 | 7 | 0/7/0/0 |  | 0 | 4 | 0 | 37 | 0 | 8 | 4 | — |
| 11-16 06:45 | 8 | 0/8/0/0 |  | 0 | 0.4 | 0 | 37 | 0 | 7 | 0.4 | — |
| 11-16 07:00 | 7 | 0/7/0/0 |  | 0 | 1.7 | 0 | 37 | 0 | 8 | 1.7 | — |
| 11-16 07:15 | 8 | 0/2/0/0 | fr-vacuum-analyze 07:19, ec-crawl 07:21, fe-crawl 07:25, rule-taggers-daily 07:27 | 1 | 97 | 0 | 38 | 0 | 7 | 97 | hold H-b ends 07:18:24 → 4 arms in 8 min |
| **11-16 07:30** | 2 | 0/0/0/1 |  | 0 | 66.1 | 10 | 271 | **22** | 4 | 95 | — |
| **11-16 07:45** | 1 | 0/0/1/0 |  | 0 | 41.4 | 14 | 524 | **32** | 0 | — | — |
| **11-16 08:00** | 0 | 0/0/0/0 |  | — | — | — | — | **34** | 1 | — | — |
| **11-16 08:15** | 4 | 0/0/1/3 |  | 0 | 32.4 | 22 | 281 | **15** | 2 | 32.4 | — |
| **11-16 08:30** | 4 | 0/0/4/0 |  | 0 | — | 15 | 1075 | **15** | 0 | — | — |
| **11-16 08:45** | 6 | 0/0/6/0 |  | 0 | 0.2 | 10 | 1803 | **11** | 2 | 0.2 | — |
| 11-16 09:00 | 7 | 0/0/2/0 | ec-crawl 09:05, fe-crawl 09:07 | 0 | 3.6 | 5 | 37 | 0 | 7 | 98.9 | 09:14(7.44) |
| **11-16 09:15** | 5 | 0/0/2/0 |  | 1 | 98.9 | 15 | 522 | **16** | 2 | 88 | — |
| **11-16 09:30** | 6 | 0/0/5/1 |  | 1 | 54 | 15 | 180 | **8** | 6 | 54 | — |
| **11-16 09:45** | 6 | 0/0/2/0 | ec-crawl 09:45 | 1 | 95.7 | 10 | 37 | **10** | 5 | 95.7 | 09:58(6.26) |
| **11-16 10:00** | 6 | 0/0/5/1 |  | 0 | 39.4 | 10 | 411 | **8** | 5 | 39.4 | — |
| 11-16 10:15 → 11:45 | 7–8 | 0 | ec-crawl, fe-crawl, ec-vacuum-analyze | 0 | 0.4 | 0 | 37 | 0 | 7–8 | 94.1 | — |
| 11-16 12:00 | 7 | 2/0/0/0 | fe-crawl 12:01, ec-crawl 12:03, donor-rollup-refresh 12:13 | 3 | 99.4 | 0 | 37 | 0 | 8 | 99.4 | — |
| 11-16 12:15 | 8 | 0/2/0/0 | ec-crawl 12:23 | 2 | 100 | 0 | 47 | 0 | 7 | 100 | 12:24(8.03) 12:26(9.9); hold set 12:26:23 (2nd sample) |
| **11-16 12:30** | 4 | 0/2/2/0 |  | 1 | 95.4 | 8 | 278 | **15** | 4 | 100 | 12:30(10.74) 12:32(9.19) |
| **11-16 12:45** | 7 | 0/0/7/0 |  | 1 | 98.9 | 13 | 300 | **6** | 5 | 98.9 | 12:56(7.26) |
| **11-16 13:00** | 4 | 0/0/3/1 |  | 0 | 80 | 14 | 508 | **14** | 4 | 80 | — |
| **11-16 13:15** | 8 | 0/2/6/0 |  | 2 | 99.9 | 7 | 875 | **3** | 6 | 99.9 | 13:26(7.3) 13:28(6.92); hold extended 13:28:24 |
| **11-16 13:30** | 6 | 0/1/5/0 |  | 3 | 100 | 5 | 167 | **8** | 5 | 100 | 13:30(6.69) 13:36(7.33) 13:38(7.75) 13:40(7.44) |
| **11-16 13:45** | 4 | 0/0/3/1 |  | 4 | 97.2 | 8 | 402 | **15** | 2 | 95.1 | 13:52(7.68) |
| **11-16 14:00** | 7 | 0/1/6/0 |  | 4 | 6.5 | 13 | 37 | **3** | 8 | 6.5 | — |
| 11-16 14:15 | 8 | 0/8/0/0 |  | 0 | 0.1 | 0 | 37 | 0 | 7 | 0.1 | — |
| 11-16 14:30 | 7 | 0/7/0/0 |  | 0 | 2.6 | 0 | 37 | 0 | 8 | 2.6 | — |
| 11-16 14:45 | 8 | 0/4/0/0 | fe-crawl 14:53, odbt-vacuum-analyze 14:59 | 0 | 67 | 0 | 37 | 0 | 7 | 67 | hold H-c ends 14:52:24 |
| 11-16 15:00 → 17:45 | 7–8 | 0 | fe-crawl ×6 | 0 | 0.2 | 0 | 37 | 0 | 7–8 | 4.6 | — |
| 11-16 18:00 | 7 | 0/0/0/0 | fe-crawl 18:13 | 0 | 0.1 | 0 | 37 | 0 | 8 | 3.1 | ecs-vacuum due 18:07, held 12 ticks (group ec) |
| 11-16 18:15 | 8 | 0/0/0/0 | ec-crawl 18:27 | 0 | 0.2 | 0 | 37 | 0 | 7 | 0.2 | ec-crawl armed 18:27 (−06:05:34): an orphaned running row held it live from 12:57 |
| 11-16 18:30 | 7 | 0/0/0/0 | ecs-vacuum-analyze 18:33, fe-crawl 18:43 | 0 | 82.2 | 0 | 37 | 0 | 8 | 82.2 | ecs-vacuum armed 18:33:01 (−00:26:00) |
| 11-16 18:45 → 21:00 | 7–8 | 0 | ec-crawl ×10, fe-crawl ×4, ec-vacuum-analyze, nightly, officials-vacuum-analyze | 0 | 86.2 | 0 | 41 | 0 | 6–8 | 100 | — |
| 11-16 21:15 | 8 | 3/0/0/0 | fe-crawl 21:21, ec-crawl 21:29 | 4 | 100 | 0 | 40 | 0 | 7 | 100 | — |
| 11-16 21:30 → 00:00 | 7–8 | 0 | ec-crawl ×9, fe-crawl ×6, entity-tags-vacuum-analyze, agency-staffing-rollup-refresh | 0 | 69.5 | 0 | 39 | 0 | 7–8 | 100 | — |
| 11-17 00:15 | 8 | 0/0/0/0 | donor-rollup-refresh 00:15, odt-vacuum-analyze 00:21, ec-crawl 00:25, osdr-vacuum-analyze 00:27 | 1 | 99.9 | 0 | 37 | 0 | 7 | 86.3 | donor bulk armed 00:15:00 on streak 1 (99.9 %, 27.86 MB/s) |
| 11-17 00:30 | 7 | 0/0/0/0 | ec-crawl 00:41, fe-crawl 00:43 | 0 | 0.1 | 0 | 37 | 0 | 8 | 100 | — |
| 11-17 00:45 | 8 | 1/0/0/0 | refresh-derived-mvs-weekly 00:47 | 2 | 94.1 | 0 | 37 | 0 | 7 | 94.1 | — |
| 11-17 01:00 → 01:15 | 7–8 | 0 | ec-crawl, fe-crawl | 0 | 61.1 | 0 | 37 | 0 | 7–8 | 100 | — |
| 11-17 01:30 | 7 | 0/0/0/0 | ec-crawl 01:33 | 0 | 3 | 0 | 36 | 0 | 8 | 66.1 | closing unit armed 01:33, reaped 01:39:00 |

**The holds** (the mirror's samples; the ring's at :22 the same minute):

| hold | set | io % / all-disk MB/s at the set | sample of the streak | refreshed | throttle_until (final) | skips under it (mirror ≤ 180 s / > 180 s) | arms inside |
|---|---|---|---|---|---|---|---|
| H-a | 02:38:27Z | 97 / 8.09 | 2nd | 02:40:23, 02:42:25 | 03:42:25Z | io_throttled 15 / 0, fork_failures 6 / 0, stale 0 / 2 | none (fe-crawl 03:43:01) |
| H-b | 06:12:25Z | 97.3 / 6.26 | 3rd: the 2nd (06:08, 96.2 %) read 27.56 MB/s, over the floor | 06:16:36, 06:18:24 | 07:18:24Z | io_throttled 28 / 0, fork_failures 5 / 0 | none (fr-vacuum-analyze 07:19:01) |
| H-c | 12:26:23Z | 100 / 9.9 | 2nd | 12:32:24, 13:28:24, 13:30:23, 13:38:24, 13:40:31, 13:52:24 | 14:52:24Z | io_throttled 27 / 0, fork_failures 24 / 8, stale 0 / 2 | none (fe-crawl 14:53:02) |

- **No ARMED row since 11-13 carries a `throttle_until` later than its arm.**
  The three arms that carry one each came 36–38 s after it expired.
- **No `box: io_throttled` skip was stamped on a stale mirror.** Twelve skips
  fell under a standing hold with the mirror > 180 s old. Each was refused
  first by `stale` (4) or `fork_failures` (8), which rank above the hold.
- **Startup timeouts: 414 on 11-16, all 00:00 → 14:02Z.** 137 fell before the
  pass's first arm, under the donor bulk's staging (armed 23:35:01Z on a
  streak of 1) and the `schedule:` fallback, which failed open on its
  `already_ran` read at 00:34:20Z. **277 fell inside the pass.** Of those,
  103 were under a hold (H-a 36, H-b 3, H-c 64) and 174 were outside one.
  171 of the 174 came in 07:30 → 10:15Z. That stall began when H-b expired
  and four units armed in eight minutes: fr-vacuum-analyze, ec-crawl,
  fe-crawl (97 %, 128.84 MB/s, streak 1, ran 2,876.8 s against a p50 of
  0.1 s) and rule-taggers-daily (83.3 %, ran 5,116.1 s against a p50 of
  181.1 s). The ring then gapped 30 and 32 min, and no hold was set again
  until 12:26Z.
- **H2** (60–89.9 % at ≤ 12 MB/s): 18 box rows on 11-16, 15 of them in the
  pass, and 17 ring samples. **H3** (a stale mirror with
  `startup_timeouts_10m` 1 or 2): 0.

**Beside it:**

- **11-02** (§2): 270 startup timeouts 03:45 → 08:15Z, no rung.
- **11-09** (cc-266): 306 in 05:00 → 11:15Z under `io_samples` 3. There were
  two holds (08:32:25Z, 14:23Z) and one arm into a standing hold, on a 404 s
  mirror (donor-rollup-refresh 08:39:49Z).
- **11-16:** 414, 277 of them in the pass, under `io_samples` 2. There were
  three holds and no arm into one.

## The calibration (11-11 → 11-19) (cc-294, read-only)

**Verdict: no bucket is claimed.** No candidate measure is proportional to
the dashboard's "Disk IO % consumed" across the nine days (the STOP row of
cc-294's read 7). The closest is minutes ≥ 90 % `io_time`, and it misses two
1 % days by 13 and 15 points.

**Sources.** Every off-box ring dump on disk was used: cc-271's (11-11
19:58Z → 11-13 01:54Z), cc-280's (11-14 20:22 → 23:20Z), cc-286's (11-15
20:36Z → 11-17 02:34Z) and cc-294's (11-18 19:24Z → 11-20 01:22Z). An
interval is taken only between two samples of one dump. Reads come from the
cumulative counters, so they are exact across a gap. Writes come from the
route's rates, so they are missing in a gap > 6 min. The counters carry no
write ops, so **ops are reads only**. Root = every disk minus `/data`. Busy
minutes for the UTC hours the ring does not cover come from the banked
`busy_instants` (files 11-12 → 11-20; none truncated), at 2 min each. The
dashboard numbers are Craig's. 11-17's final reading is 23 %, the same value
he read at 03:19Z; 11-18 and 11-19 are 1 % each.

| UTC day | dashboard | ring coverage (samples / 720; gap) | read GB `/data` / root / both | write GB both | read Mops both | GB over 11 MB/s `/data` / root / both | Mops over 500/s `/data` / both | busy min (full day) |
|---|---:|---|---|---:|---:|---|---|---:|
| 11-11 | 1 | 19:58 → 24:00 (121) | 17.1 / 30.7 / 47.8 | 14.5 | 2.12 | 13.3 / 1.7 / 19.8 | 0.44 / 0.55 | 0 |
| 11-12 | 1 | **full** (718) | 212.0 / 193.7 / 405.6 | 75.9 | 18.28 | 114.1 / 14.7 / 182.0 | 4.81 / 6.66 | 8 |
| 11-13 | 1 | 00:00 → 01:54 (58) | 1.8 / 12.9 / 14.7 | 3.9 | 0.67 | 0 / 1.2 / 2.1 | 0 / 0.07 | 2 |
| 11-14 | 1 | 20:22 → 23:20 (90) | 102.9 / 32.1 / 135.1 | 31.1 | 6.03 | 85.7 / 1.4 / 103.9 | 2.93 / 3.50 | 16 |
| 11-15 | 19 | 20:36 → 24:00 (102) | 219.2 / 64.4 / 283.7 | 109.4 | 17.12 | 207.7 / 13.1 / 279.0 | 9.38 / 12.02 | 10 |
| 11-16 | 96 | **full** (588; 4.20 h in gaps) | 449.6 / 248.3 / 697.9 | 142.8 | 32.82 | 320.2 / 12.2 / 398.0 | 11.26 / 13.86 | 108 |
| 11-17 | 23 | 00:00 → 02:34 (78) | 97.2 / 27.4 / 124.6 | 20.0 | 7.53 | 68.4 / 2.8 / 89.1 | 4.36 / 5.18 | 20 (14 by 02:34) |
| 11-18 | 1 | 19:24 → 24:00 (138) | 28.8 / 36.2 / 65.0 | 17.5 | 2.65 | 14.9 / 2.5 / 25.0 | 0.45 / 0.60 | 18 |
| 11-19 | 1 | **full** (720) | 170.6 / 183.7 / 354.3 | 73.6 | 13.25 | 107.6 / 9.3 / 152.2 | 2.12 / 3.39 | 2 |

**The fits.** Least squares through the origin; residuals are predicted minus
read, in points.

| measure | fit on the 3 full days: rms / max | fit on all 9: rms / max | implied 100 % (all 9) | worst residuals (all 9) |
|---|---|---|---|---|
| GB over 11 MB/s, both | 27.7 / 31.7 | 19.2 / 37.3 | 678 GB | 11-16 −37, 11-12 +26, 11-15 +22, 11-19 +21 |
| GB over 11 MB/s, `/data` | 23.7 / 26.8 | 17.6 / 31.9 | 499 GB | 11-16 −32, 11-15 +23, 11-12 +22 |
| GB over 11 MB/s, root | 44.9 / 63.6 | 27.0 / 67.2 | 42 GB | 11-16 −67 |
| Mops over 500/s, both (reads) | 25.6 / 35.0 | 19.7 / 41.7 | 25.5 M | 11-16 −42, 11-15 +28, 11-12 +25 |
| Mops over 500/s, `/data` | 22.8 / 32.9 | 18.8 / 38.9 | 19.7 M | 11-16 −39, 11-15 +29 |
| raw GB r+w, both | 33.1 / 34.8 | 20.2 / 37.6 | 1,440 GB | 11-16 −38, 11-12 +32 |
| raw read Mops, both | 30.7 / 35.7 | 19.0 / 34.9 | 54 M | 11-16 −35, 11-12 +33 |
| **minutes ≥ 90 % `io_time`** (full day) | **3.5 / 6.1** | **7.9 / 14.5** | **116 min** | **11-18 +14.5, 11-14 +12.8, 11-15 −10.4** |

Sweeping the baseline (11 → 60 MB/s; 500 → 3,000 ops/s), whether summed per
day or run as a drain/refill bucket carried across midnight, does not beat
busy minutes. The best sweep, ops over ~2,500/s, reads the volume's own
3,000-IOPS ceiling, so it measures the same thing as busy minutes. At the
published baselines the bucket model is self-contradictory. 11-15's evening
drained 11.9 M ops, or 276 GB, without a throttle. 11-16's 12:26Z throttle
onset stood at 4.9 M ops, or 229 GB, of depletion.

**What the dashboard is not.**

- It is not a day's sum. Both full 1 % days carry 152–182 GB over 11 MB/s.
  The daily backup's 11:15–12:00Z sequential read (130–150 MB/s) is 43–58 GB
  of that on each day read, yet the days read 1 %.
- 11-17's final equals its 03:19Z reading, although 3 busy samples (6 min)
  came after it. This repeats 11-02's 88 → 88 (§1). The figure behaves like a
  level reached early in the day and not added to afterwards.

**Per-unit costs, in raw units** (no bucket, so no percentages). An interval
with k unit kinds live is split 1/k. Unit spans come from `data_sync_log` and
from `dispatch_log` (armed → reaped) for the VACUUMs.

- **One post-landing ecs window**, the 11-16 pass's 16, alone: ~250 s, 2 busy
  min, 6–10 GB over 11 MB/s (median 6.4), 0.45–0.64 M read ops over 500/s.
- **The 11-16 pass** (02:27Z Mon → 01:39Z Tue): 114 busy min, 483.7 GB over
  11 MB/s, 18.9 M ops over 500/s.

| unit kind | busy min | GB over 11 MB/s | share | Mops over 500/s |
|---|---:|---:|---:|---:|
| ec-crawl ecs windows | 28 | 105.1 | 21.7 % | 7.21 |
| ec-crawl donations windows | 23 | 96.7 | 20.0 % | 3.10 |
| no unit running (autovacuum, checkpoints, the landing's tail) | 20 | 96.2 | 19.9 % | 1.16 |
| rollups / MVs (incl. the 00:47Z weekly) | 22 | 55.3 | 11.4 % | 3.79 |
| dispatched VACUUMs | 0 | 48.9 | 10.1 % | 0.23 |
| fe-crawl | 5 | 38.4 | 7.9 % | 1.60 |
| donor rollup | 8 | 19.2 | 4.0 % | 0.56 |
| taggers | 5 | 12.8 | 2.7 % | 0.70 |
| the nightly's pipelines (fallback + 21:00Z) | 3 | 11.1 | 2.3 % | 0.54 |

- **Swap traffic on root:** root's own throughput over 11 MB/s in the pass
  was 13.9 GB. Swap-in on file 11-17 was 46.6 GB, 16.7 % of root's 279.2 GB.
  It costs through coincidence with the other units, not on its own.
- **The vote merge's hour (11-18 02:53–02:56Z):** not covered. The ring held
  11-18 only from 19:24Z. The banked instants show 0 busy samples at
  02:53–02:56Z, and 4 (8 min) in 03:08–04:34Z, under ecs windows 5–8 of the
  cycle the merge fell inside (272 → 205 s each, against ~40 s before it).
  The day read 1 %.

**Small's baselines** (1,000 IOPS, 21.75 MB/s), on 11-16:

| measure | on Micro's baselines | on Small's | Small as a share of Micro |
|---|---:|---:|---:|
| GB over the baseline, both | 398.0 | 258.9 | 65 % |
| Mops over the baseline, both | 13.86 | 8.07 | 58 % |
| busy minutes | 108 | 108 | unchanged: they read `/data`'s own ceiling, not the instance baseline |

If the dashboard scaled with either overage, 96 % would read ~62 % (MB) or
~56 % (ops). Neither fits, so no consumed share is claimed. Every one of these
numbers **assumes the bucket is the same size on Small, which is unverified.**

## The 11-23 outage, and the rung with no pause (cc-313, read-only prod)

Sun 11-22's landing (run 45070093713, fec phase 21:05:48 → 23:22:25Z) was
followed by an outage. Prod stopped answering from ~23:45Z. Craig restarted the
project from the dashboard; Postgres shut down at 02:02:10Z and came back
at 02:03:20Z. On Craig's test the dispatcher then ran the rest of the pass with
no `pause`, under the rung as it stood: `io_time_pct_ceiling` 90, `io_samples` 2,
`io_mbps_floor` 12, `io_throttle_hold_min` 60, `max_concurrent_units` 2. Prod
ran the old bodies (FIX-1441, FIX-1439 and FIX-1443 unpushed). Uptime before the
restart: day 18 since 11-05 01:59:17Z.

Sources:

- **The ring:** two off-box banks joined by `at`, with 173 overlapping samples
  identical: `ring-20261123T0218Z.json` (cc-312) and `ring-20261124T0107Z.json`.
- **The Logs API:** `postgres_logs` and `edge_logs`.
- **`dispatch_log`**, `cron.job_run_details`, `data_sync_log` and
  `status_snapshot`.

The ring's disk counters reset at 02:04:22Z because the VM rebooted, so the one
interval across the reboot is not counted.

**The onset, in one line:**

- 23:43:00Z: the first post-landing ec-crawl unit was armed (donations window
  1/16, target 22:47:00Z). It ran 23:47:00 → 00:23:56Z, and the budget
  watchdog cancelled it at 2,205 s.
- fe-crawl (00:39:00 → 01:16:38Z, a 2,249 s slice, cancelled) and
  donor-rollup-refresh (00:41:04 → 01:22:06Z) then ran side by side. The
  donor rollup was killed by its 2,400 s transaction timeout at 01:21:09Z, so
  its staging never committed.
- A second ec-crawl unit started 01:37:00Z and was in flight at the shutdown.
- `edge_logs` 5xx:
  - 18 / 97 at 23:45Z;
  - 64 / 87 at 00:00Z;
  - 53 / 65 at 00:45Z;
  - **214 / 216 at 01:00Z** (192 × 503, 22 × 504, 0 × 52x);
  - 120 / 152 at 01:15Z;
  - 2 / 295 at 01:30Z;
  - 84 / 136 at 01:45Z;
  - 122 / 247 at 02:00Z (114 × 52x, the restart);
  - 0 / 212 from 02:15Z.
- `postgres_logs`: 280 PostgREST statement timeouts (23:22 → 02:01Z), with no
  OOM, signal, `server process` or recovery line.

**B1, clean or crash: clean.**

- 02:02:10Z: `terminating connection due to administrator command`, which is a
  fast shutdown.
- 02:03:20Z: `the database system is starting up`.
- Every `stats_reset` is unchanged:
  - `pg_stat_statements_info` 2026-10-25 13:25:52.563285Z;
  - `pg_stat_bgwriter` / `pg_stat_checkpointer` / `pg_stat_io`
    13:25:53.578037Z.
- The cumulative counters survived, and the UNLOGGED staging is intact:
  - `fec_emit_keys` 13,732,065 live rows, 1.82 GB;
  - `_drb_fe` 5,387,636;
  - `_drb_targets` 584;
  - `fec_emit_runs` 28.
- `_drb_chunk_fe`, `_drb_donor` and `ec_donations_incr_dirty` read 0. Each was
  last analyzed by its own writer, at 03:16:52Z and 00:24:18Z.

**A1, the ring:** 15-min buckets from 11-22 21:00Z to the read (11-24 01:06Z).
Runs of quiet buckets (no sample ≥ 90 %, load1 < 3) are merged.

| 15-min bucket (Z) | samples | swap max MB | MemAvail min MB | swap-in / swap-out p95 (pg/s) | all-disk read MB/s p95 / max | all-disk r+w MB/s p95 / max | io_time max % | load1 max | samples ≥ 90 % |
|---|---:|---:|---:|---|---|---|---:|---:|---:|
| 11-22 21:00 → 22:45 (8 buckets; p95 = the worst bucket's) | 60 | 567 | 298 | 623.5 / 1146.8 | 35.9 / 35.9 | 52.7 / 52.7 | 81.1 | 2.8 | 0 |
| 11-22 23:00 | 8 | 532 | 349 | 470.6 / 881.8 | 43.6 / 43.6 | 51.1 / 51.1 | 100 | 3.8 | 1 |
| 11-22 23:15 | 7 | 508 | 360 | 570.9 / 529 | 78.3 / 78.3 | 125.2 / 125.2 | 100 | 3.1 | 3 |
| 11-22 23:30 | 7 | 547 | 320 | 852.5 / 1279.9 | 58.1 / 58.1 | 80.7 / 80.7 | 100 | 4.9 | 1 |
| 11-22 23:45 | 4 | 514 | 324 | 357.9 / 401.7 | 64.9 / 64.9 | 89.8 / 89.8 | 75.5 | 13.7 | 0 |
| 11-23 00:00 | 1 | 509 | 371 | — / — | — / — | — / — | — | 15.7 | 0 |
| 11-23 00:15 | 4 | 488 | 311 | 191.9 / 278.8 | 8.4 / 8.4 | 9.4 / 9.4 | 54.1 | 16.4 | 0 |
| 11-23 00:30 | 5 | 578 | 323 | 361.8 / 751.7 | 6.8 / 6.8 | 10 / 10 | 2.3 | 0.8 | 0 |
| 11-23 00:45 | 0 | — | — | — / — | — / — | — / — | — | — | 0 |
| 11-23 01:00 | 1 | 442 | 366 | — / — | — / — | — / — | — | 11.4 | 0 |
| 11-23 01:15 | 4 | 502 | 389 | 196.6 / 262 | 8.7 / 8.7 | 10.4 / 10.4 | 11.2 | 10.4 | 0 |
| 11-23 01:30 | 8 | 436 | 368 | 335.8 / 494.4 | 22.1 / 22.1 | 30.1 / 30.1 | 100 | 3.6 | 3 |
| 11-23 01:45 | 1 | 450 | 346 | — / — | — / — | — / — | — | 19.4 | 0 |
| 11-23 02:00 | 6 | 493 | 346 | 756.2 / 657.2 | 137.3 / 137.3 | 141.8 / 141.8 | 96.4 | 2.8 | 2 |
| 11-23 02:15 → 06:00 (16 buckets; p95 = the worst bucket's) | 120 | 511 | 307 | 715.3 / 1098.7 | 85.6 / 85.6 | 95.8 / 95.8 | 89.7 | 1.7 | 0 |
| 11-23 06:15 | 7 | 369 | 366 | 257.4 / 321.1 | 68.4 / 68.4 | 78.8 / 78.8 | 90.8 | 1.9 | 1 |
| 11-23 06:30 | 8 | 468 | 319 | 358.7 / 555 | 33.1 / 33.1 | 37.2 / 37.2 | 94.8 | 1.3 | 1 |
| 11-23 06:45 → 11:30 (20 buckets; p95 = the worst bucket's) | 150 | 697 | 221 | 874.1 / 1337.8 | 89.7 / 89.7 | 119.4 / 119.4 | 84.7 | 2.8 | 0 |
| 11-23 11:45 | 7 | 597 | 278 | 298.3 / 429.7 | 136.8 / 136.8 | 139.8 / 139.8 | 97.6 | 1.7 | 2 |
| 11-23 12:00 → 16:00 (17 buckets; p95 = the worst bucket's) | 128 | 654 | 274 | 700.6 / 1009 | 65.4 / 65.4 | 101 / 101 | 83.9 | 2.4 | 0 |
| 11-23 16:15 | 7 | 385 | 289 | 225.2 / 203.3 | 43.9 / 43.9 | 45.5 / 45.5 | 98.7 | 1.4 | 1 |
| 11-23 16:30 | 8 | 504 | 375 | 350 / 782.7 | 7 / 7 | 10.5 / 10.5 | 1.9 | 0.3 | 0 |
| 11-23 16:45 | 7 | 481 | 314 | 330.5 / 495.6 | 44.2 / 44.2 | 45.8 / 45.8 | 95.1 | 1.6 | 1 |
| 11-23 17:00 | 8 | 511 | 379 | 470.3 / 1215.2 | 11.9 / 11.9 | 17.3 / 17.3 | 3.3 | 0.7 | 0 |
| 11-23 17:15 | 7 | 366 | 310 | 301.1 / 279 | 48.1 / 48.1 | 50.8 / 50.8 | 97.7 | 1.2 | 1 |
| 11-23 17:30 | 8 | 506 | 349 | 447.4 / 1069.3 | 12.5 / 12.5 | 17.2 / 17.2 | 3.5 | 0.4 | 0 |
| 11-23 17:45 | 7 | 420 | 326 | 341.2 / 418.2 | 47.8 / 47.8 | 49.3 / 49.3 | 100 | 1.2 | 1 |
| 11-23 18:00 | 8 | 528 | 256 | 336.8 / 728.5 | 6.9 / 6.9 | 9.5 / 9.5 | 3.9 | 0.2 | 0 |
| 11-23 18:15 | 7 | 385 | 302 | 124.6 / 173.8 | 43.5 / 43.5 | 44.8 / 44.8 | 100 | 1 | 1 |
| 11-23 18:30 | 8 | 408 | 323 | 332 / 392.2 | 25.4 / 25.4 | 27.6 / 27.6 | 47.4 | 0.6 | 0 |
| 11-23 18:45 | 7 | 437 | 349 | 273.9 / 213.2 | 43.8 / 43.8 | 45.8 / 45.8 | 63.8 | 0.9 | 0 |
| 11-23 19:00 | 8 | 411 | 274 | 397 / 798.3 | 32 / 32 | 37.7 / 37.7 | 97.6 | 1.6 | 1 |
| 11-23 19:15 | 7 | 419 | 374 | 137.9 / 219.8 | 9.6 / 9.6 | 15.1 / 15.1 | 6.2 | 0.3 | 0 |
| 11-23 19:30 | 8 | 500 | 319 | 301.2 / 657.9 | 43 / 43 | 44 / 44 | 98.4 | 2 | 1 |
| 11-23 19:45 | 7 | 364 | 362 | 166.2 / 268.3 | 5.8 / 5.8 | 7.1 / 7.1 | 0.2 | 0.2 | 0 |
| 11-23 20:00 | 8 | 456 | 326 | 848.3 / 1071 | 53.6 / 53.6 | 58.5 / 58.5 | 100 | 1.8 | 1 |
| 11-23 20:15 | 7 | 408 | 381 | 49.1 / 172 | 4.4 / 4.4 | 5.3 / 5.3 | 0.3 | 0.2 | 0 |
| 11-23 20:30 | 8 | 464 | 268 | 627 / 783 | 42.9 / 42.9 | 42.8 / 42.8 | 100 | 1.3 | 1 |
| 11-23 20:45 | 7 | 405 | 388 | 117.5 / 223.6 | 5.8 / 5.8 | 6.9 / 6.9 | 0.1 | 0.2 | 0 |
| 11-23 21:00 | 8 | 465 | 293 | 456.4 / 575.8 | 41.3 / 41.3 | 41.9 / 41.9 | 100 | 1.5 | 1 |
| 11-23 21:15 | 7 | 393 | 309 | 164.1 / 199.2 | 32.2 / 32.2 | 47.4 / 47.4 | 100 | 1.6 | 1 |
| 11-23 21:30 | 8 | 463 | 362 | 406.9 / 743.7 | 41.1 / 41.1 | 42.4 / 42.4 | 97.8 | 1.5 | 1 |
| 11-23 21:45 | 7 | 391 | 349 | 101.3 / 244.6 | 5 / 5 | 6.2 / 6.2 | 0.2 | 0.4 | 0 |
| 11-23 22:00 | 8 | 456 | 325 | 450.4 / 492 | 41.9 / 41.9 | 42 / 42 | 97.6 | 1.4 | 1 |
| 11-23 22:15 | 7 | 450 | 357 | 99.1 / 335.8 | 5 / 5 | 6.6 / 6.6 | 0.4 | 0.1 | 0 |
| 11-23 22:30 | 8 | 497 | 332 | 373.9 / 525.5 | 40.3 / 40.3 | 41.8 / 41.8 | 94.6 | 1.6 | 1 |
| 11-23 22:45 | 7 | 440 | 365 | 184.2 / 341.6 | 9.4 / 9.4 | 10.4 / 10.4 | 12.3 | 0.3 | 0 |
| 11-23 23:00 | 8 | 507 | 323 | 542.6 / 986.5 | 40.9 / 40.9 | 41.2 / 41.2 | 64.6 | 1 | 0 |
| 11-23 23:15 | 7 | 428 | 277 | 87.7 / 231.7 | 28.3 / 28.3 | 29.7 / 29.7 | 100 | 1.4 | 1 |
| 11-23 23:30 → 00:30 (5 buckets; p95 = the worst bucket's) | 38 | 506 | 270 | 431.8 / 796.4 | 40.8 / 40.8 | 53.7 / 53.7 | 84.8 | 1.1 | 0 |
| 11-24 00:45 | 7 | 509 | 284 | 226.4 / 281.9 | 27.1 / 27.1 | 29.3 / 29.3 | 90.8 | 1.2 | 3 |
| 11-24 01:00 | 4 | 561 | 229 | 410.4 / 548.7 | 33.2 / 33.2 | 38.6 / 38.6 | 100 | 1.8 | 1 |

- **Gaps over 6 min:**
  - 23:48:22 → 23:56:22Z (8);
  - 23:58:22 → 00:14:22Z (16);
  - **00:38:22 → 01:12:22Z (34, the longest)**;
  - 01:12:22 → 01:20:22Z (8);
  - 01:44:22 → 01:58:22Z (14).
  - Two more read exactly 6.0 min: 00:18 → 00:24Z, and 01:58 → 02:04Z
    across the restart.
- **The samples that bracket the gaps** read load1 13.7–19.4 with `io_time`
  unrated (23:56Z, 00:14–00:26Z, 01:12–01:24Z and 01:58Z).
- **The ten samples before the longest gap** read swap 405–578 MB, MemAvailable
  311–486 MB, all-disk 1.3–10 MB/s and io 0.2–54.1 %.
- **01:40–01:44Z** read io 97–100 % at 7.5–8.5 MB/s and 248–279 reads/s: the
  throttle shape.
- **After the reboot,** 02:06–02:10Z read 124–142 MB/s at 75–96 %.

**B3, the dispatcher's view** (cc-286 read 3's columns), 11-22 23:00Z →
11-24 00:30Z. Runs with no skip, no startup timeout and no busy-at-floor
sample are merged. **Bold** = startup timeouts.

| 15-min bucket (Z) | ticks | io_sat / io_thr / fork / stale skips | armed | streak max | io max | st10 max | mirror age max | startup timeouts | ring n | ring io max | busy ≥ 90 % at ≤ 12 MB/s (MB/s) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 11-22 23:00 | 7 | 0/0/0/0 |  | — | — | — | — | 0 | 8 | 100 | — |
| 11-22 23:15 | 8 | 1/0/0/0 | fe-crawl 23:23 | 2 | 100 | 0 | 37 | 0 | 7 | 100 | — |
| **11-22 23:30** | 7 | 1/0/5/0 | ec-crawl 23:43 | 2 | 100 | 3 | 149 | **3** | 7 | 100 | — |
| **11-22 23:45** | 4 | 0/0/0/1 | entity-tags-vacuum-analyze 23:45, osdr-vacuum-analyze 23:49 | 0 | 63 | 3 | 38 | **15** | 4 | 75.5 | — |
| **11-23 00:00** | 4 | 0/0/2/3 |  | 0 | 75.5 | 12 | 933 | **9** | 1 | — | — |
| **11-23 00:15** | 5 | 0/0/4/1 |  | 0 | 10.1 | 13 | 564 | **17** | 4 | 54.1 | — |
| 11-23 00:30 | 7 | 0/0/3/0 | fe-crawl 00:37, donor-rollup-refresh 00:39 | 0 | 2.3 | 5 | 38 | 0 | 5 | 2.3 | — |
| **11-23 00:45** | 2 | 0/0/0/1 |  | 0 | 0.2 | 14 | 1128 | **17** | 0 | — | — |
| **11-23 01:00** | 1 | 0/0/0/1 |  | 0 | 0.2 | 13 | 2108 | **35** | 1 | — | — |
| **11-23 01:15** | 3 | 0/0/3/0 |  | 0 | 3.5 | 12 | 2921 | **12** | 4 | 11.2 | — |
| 11-23 01:30 | 7 | 0/1/2/0 | ec-crawl 01:35, odt-vacuum-analyze 01:37, osdr-vacuum-analyze 01:39 | 2 | 100 | 3 | 38 | 0 | 8 | 100 | 01:40(8.45) 01:42(8.1) 01:44(7.55) |
| **11-23 01:45** | 3 | 0/1/0/2 |  | 3 | 97.4 | 7 | 827 | **13** | 1 | — | — |
| **11-23 02:00** | 5 | 0/2/3/0 |  | 3 | 96.4 | 8 | 133 | **6** | 6 | 96.4 | — |
| 11-23 02:15 | 8 | 0/8/0/0 |  | 0 | 0.3 | 2 | 37 | 0 | 7 | 0.3 | — |
| 11-23 02:30 | 7 | 0/7/0/0 |  | 0 | 3.3 | 0 | 37 | 0 | 8 | 3.3 | — |
| 11-23 02:45 → 11:30 | 7–8 | 0 | donor-rollup-refresh, fe-crawl ×15, fe-inbound-rollup-refresh, vote-stats-refresh, fe-vacuum-analyze, refresh-derived-mvs-daily, rule-taggers-daily, fr-vacuum-analyze, ec-crawl ×8, ec-vacuum-analyze ×2 | 1 | 94.8 | 0 | 38 | 0 | 7–8 | 94.8 | — |
| 11-23 11:45 | 8 | 1/0/0/0 | fe-crawl 11:47, ec-crawl 11:57 | 2 | 97.6 | 0 | 38 | 0 | 7 | 97.6 | — |
| 11-23 12:00 → 00:15 | 7–8 | 0 | fe-crawl ×25, ec-crawl ×23, ec-vacuum-analyze, donor-rollup-refresh, ecs-vacuum-analyze, nightly, officials-vacuum-analyze, entity-tags-vacuum-analyze, agency-staffing-rollup-refresh | 1 | 97.6 | 0 | 39 | 0 | 7–8 | 100 | — |

**The holds.** One was set, before the restart, and none after it.

| hold | set | io % / MB/s at the set | sample of the streak | refreshed | throttle_until (final) | armed in the 6 min before | running at the set |
|---|---|---|---|---|---|---|---|
| H | 01:42:23.78Z | 100 / 8.1 | 2nd (01:40:22Z, 100 % / 8.45 MB/s, was the 1st) | 01:44:24.74Z (3rd, 97.4 / 7.55) | 02:44:24.74Z | odt-vacuum-analyze 01:37:00Z (0.6 s), osdr-vacuum-analyze 01:39:08Z (0.8 s) | ec-crawl (armed 01:35:01Z, run 01:37:00Z, donations window 1/16 of a new cycle) |

- **Skips under H, by mirror age (≤ 180 s / > 180 s):** `io_throttled` 19 / 0,
  `fork_failures` 3 / 0, `stale` 0 / 2.
- **No arm inside H.** It held across the restart: 17 `io_throttled` ticks
  02:11 → 02:43Z on a cold box that read 0–10 MB/s.
- **The 02:11Z sample** read a streak of 2 at 96.4 % / 141.84 MB/s. The floor
  clause refused it, so it did not extend the hold.

| release | arms in the 10 min after | startup timeouts in the 30 min after | 11-16, beside it |
|---|---|---:|---|
| H, 02:44:24.74Z | donor-rollup-refresh 02:45:01Z (1,746 s; 584 targets; 41.3 GB read) | 0 | H-b's 07:18:24Z release: four arms in 8 min, 171 timeouts in the next 2 h 45 m |

**From the restart to the pass's close** (00:21:25Z 11-24):

- skips: `io_saturated` 1 (11:51Z, the backup), `io_throttled` 17 and
  `fork_failures` 2;
- 89 arms and 2 startup timeouts (02:05:00Z);
- no H1, H2 or H3 row;
- no arm into a standing hold;
- two arms at streak 1 (fe-crawl 06:37Z and 22:13Z, 0.1 s each).

**The pass:**

- Its first ec-crawl unit was at 23:47:00Z 11-22, and it closed at 00:21:25Z
  11-24 (24 h 34 m).
- The 01:37Z unit's `running` row survived the restart reap (02:07:00Z,
  `failed: server restarted`, `end_time` NULL, so it closed 0 rows). The row
  held ec-crawl `live` until its 6 h window lapsed: armed 07:39Z.
- After that: 16 donations windows (07:41 → 15:47Z, 198.6–234.5 s,
  1,299,865 rows) and 16 stats windows (16:17Z → 00:21Z, 276.9 → 122.5 s,
  Σ 3,606.4 s).

**B4, which units spent the IO:** every unit ≥ 60 s from 11-22 21:05Z to the
read, over the ring's counters. MB read is all disks. MB written is the
route's r+w rate minus the counted reads, so it is approximate and is missing
where the ring gapped. Overlapping units are marked, not split. Top 20 of 53
(the full list is in cc-313's report):

| # | unit | span (Z) | wall s | p50 s (14 d) | MB read (all disks) | MB written ≈ | min ≥ 90 % | swap-in MB | overlapped |
|---:|---|---|---:|---:|---:|---:|---:|---:|---|
| 1 | nightly | 11-22 21:05:22 → 23:36:25 | 9,063 | 805.2 | 266,789 | 106,792 | 10 | 10,769 | yes |
| 2 | donor-rollup-refresh | 11-23 02:47:00 → 03:16:06 | 1,746 | 0.2 | 41,299 | 9,566 | 0 | 931 |  |
| 3 | fe-crawl | 11-22 23:25:00 → 23:35:38 | 638 | 0.1 | 32,650 | 10,222 | 4 | 1,320 | yes |
| 4 | donor-rollup-refresh (failed: SSL connection has been closed u) | 11-23 00:41:04 → 01:22:06 | 2,462 | 0.2 | 28,589 | 0 (rates 4 %) | 0 | 1,806 | yes |
| 5 | fe-crawl | 11-23 00:39:00 → 01:16:38 | 2,259 | 0.1 | 27,540 | 0 (rates 0 %) | 0 | 1,642 | yes |
| 6 | refresh-derived-mvs-weekly | 11-24 00:49:00 → 01:04:04 | 904 | 1,068.4 | 23,099 | 2,580 | 8 | 676 |  |
| 7 | nightly | 11-23 21:05:22 → 21:21:51 | 989 | 805.2 | 22,357 | 5,051 | 4 | 497 | yes |
| 8 | refresh-derived-mvs-daily | 11-23 06:03:00 → 06:19:01 | 962 | 321.8 | 20,463 | 5,798 | 2 | 488 |  |
| 9 | ec-crawl (failed: ERROR:  canceling statement due ) | 11-22 23:47:00 → 00:23:56 | 2,217 | 48.5 | 19,876 | 0 (rates 35 %) | 0 | 1,650 | yes |
| 10 | fr-vacuum-analyze | 11-23 07:29:00 → 07:31:59 | 180 | 9.8 | 13,636 | 6,035 | 0 | 423 |  |
| 11 | ec-crawl | 11-23 16:49:00 → 16:53:45 | 285 | 48.5 | 10,267 | 699 | 2 | 288 |  |
| 12 | ec-crawl | 11-23 16:17:00 → 16:21:59 | 300 | 48.5 | 10,004 | 594 | 2 | 162 |  |
| 13 | ec-crawl | 11-23 19:29:00 → 19:33:26 | 267 | 48.5 | 9,845 | 777 | 2 | 261 |  |
| 14 | ec-crawl | 11-23 18:57:00 → 19:01:41 | 281 | 48.5 | 9,450 | 626 | 2 | 252 |  |
| 15 | ec-crawl | 11-23 20:01:00 → 20:05:24 | 265 | 48.5 | 9,213 | 774 | 2 | 367 |  |
| 16 | ec-crawl | 11-23 17:53:00 → 17:57:34 | 275 | 48.5 | 9,189 | 474 | 2 | 210 |  |
| 17 | ec-crawl | 11-23 17:21:00 → 17:25:32 | 273 | 48.5 | 9,172 | 500 | 2 | 182 |  |
| 18 | ec-crawl (failed: server restarted) | 11-23 01:37:00 → 02:02:10 | 1,510 | 48.5 | 9,088 | 0 (rates 29 %) | 6 | 633 |  |
| 19 | ec-crawl | 11-23 18:25:00 → 18:29:28 | 268 | 48.5 | 8,500 | 478 | 2 | 91 |  |
| 20 | ec-crawl | 11-23 21:05:00 → 21:09:14 | 255 | 48.5 | 8,296 | 528 | 2 | 171 | yes |

**By kind:**

| unit kind | units | wall s | GB read | min ≥ 90 % | swap-in GB |
|---|---:|---:|---:|---:|---:|
| nightly | 2 | 10,052 | 289.1 | 14 | 11.27 |
| ec-crawl stats windows | 16 | 3,972 | 133.0 | 28 | 3.05 |
| fe-crawl | 6 | 3,755 | 86.8 | 4 | 3.30 |
| ec-crawl donations windows | 16 | 3,468 | 86.5 | 0 | 2.13 |
| donor-rollup-refresh | 2 | 4,209 | 69.9 | 0 | 2.74 |
| MVs / taggers | 3 | 2,082 | 49.7 | 12 | 1.41 |
| dispatched VACUUMs | 6 | 738 | 45.2 | 0 | 1.32 |
| ec-crawl (cut: cancelled / restarted) | 2 | 3,727 | 29.0 | 6 | 2.28 |

**Per UTC day, all disks:**

| UTC day | dashboard (Craig) | ring samples / 720 | read GB | write GB ≈ | min ≥ 90 % | swap-in GB | startup timeouts |
|---|---:|---:|---:|---:|---:|---:|---:|
| 11-22 | 18 % | 716 | 678 | 204 | 12 | 45.5 | 18 |
| 11-23 | 100 % (at 01:58Z; final 100 %) | 682 | 755 | 132 | 48 | 35.5 | 109 |
| 11-24 | 8 % (at 02:38Z) | 720 | 473 | — | 16 | 32.3 | — |

- 11-24's row (cc-314) is the whole UTC day from `ring-20261125T0118Z.json`;
  Craig read the 8 % at 02:38Z, so it is not the day's final value. Write GB
  and startup timeouts were not read for it.

- 11-23's no-unit reads were 283 GB, including the backup window
  (11:15–12:00Z, 60.8 GB) and the post-reboot warm-up.

**Beside the three Mondays:**

- **11-02:** dashboard 17 % / 88 %; 270 startup timeouts (03:45 → 08:15Z).
- **11-09:** 306 (05:00 → 11:15Z) under `io_samples` 3; two holds, one arm into
  a hold.
- **11-16:** 19 % / 96 %; 414 (277 in the pass) under `io_samples` 2; three
  holds, none armed into. H-b's release admitted four arms in 8 min, and 171
  followed in 2 h 45 m. The pass ran 23 h 12 min.
- **11-23:** 18 % / 100 %; 127 from the landing (122 between the first
  ec-crawl arm and the restart, 2 after it); one hold, set 60 min into the
  stall, released into one arm. The pass ran 24 h 34 min, cut by a restart.

**The ring read by span (Cowork, 2026-11-23).** The banked rings
`ring-20261123T0218Z.json` and `ring-20261124T0107Z.json`, joined by `at`.
Each row is the `counters.disk_all_read_bytes` and `counters.disk_all_reads`
deltas between the two named samples; the one interval across 02:04:22Z is
skipped. cc-314 re-derived every cell from the banks, and each is within 0.7 %
of Cowork's.

| span (sample → sample, Z) | what ran | min | read GB, all disks | MB/s | read ops/s |
|---|---|---:|---:|---:|---:|
| 11-22 21:04:22 → 23:36:22 | the landing | 152 | 267.6 | 29.3 | 1,773 |
| 23:48:22 → 00:24:22 | ec-crawl donations 1/16 (cancelled at 2,205 s) | 36 | 14.7 | 6.8 | 360 |
| 00:24:22 → 00:38:22 | nothing | 14 | 3.6 | 4.3 | 193 |
| 00:38:22 → 01:20:22 | fe-crawl + the donor rollup | 42 | 30.0 | 11.9 | 350 |
| 01:20:22 → 01:36:22 | nothing | 16 | 5.1 | 5.3 | 224 |
| 01:36:22 → 01:58:22 | ec-crawl | 22 | 9.9 | 7.5 | 360 |
| 02:04:22 → 02:12:22 | the first 8 min after the reboot | 8 | 49.6 | 103.2 | 691 |
| 02:04:22 → 23:58:22 | the rest of the pass, 25-minute rests, old bodies | 1,314 | 697.2 | 8.8 | 385 |

- The throttle-shaped supply began between the 23:48:22Z and 23:56:22Z
  samples on 11-22 (the sample before read 64.9 MB/s and 882 ops/s): inside
  the pass's first unit, 12–20 min after the nightly closed and 5–13 min after
  the unit was armed. The hold at 01:42:23Z came about 1 h 50 min after it;
  FIX-1444's "60 min into the stall" counts from the 00:38Z gap.
- Between units the box was idle and answering within about 4 minutes (load1
  0.3–0.8 at 00:30–00:38Z and 01:30–01:36Z; the 00:30Z and 01:30Z edge
  buckets 97–99 % 2xx).
- `/data`'s `io_time` read 75.5 / 54.1 / 50.7 % at 23:58 / 00:18 / 00:24Z: of
  ~300 read ops/s achieved, root took ~200. The rung's shape (≥ 90 % at
  ≤ 12 MB/s) holds on 3 of the stall's 26 samples; load1 ≥ 5 holds on 11 of
  the 26 and on none of the other 3,004 samples in the four banks joined
  (11-19 18:44Z → 11-24 01:06Z; max outside 4.87 at 23:34:22Z). One drop
  landing in that window.
- After the reboot the supply was back at once, and the remaining 22 h
  (16.79 M read ops over 500/s, 392.5 GB over 11 MB/s) ran with no sample at
  ≥ 60 % and ≤ 12 MB/s and max load1 2.83. Pre-restart, 15 idle minutes
  (01:22 → 01:37Z) bought about two minutes of burst. The mechanism is unread;
  no bucket is claimed (the landing drained 11.74 M read ops over 500/s, and
  11-15's evening drained 11.9 M with no throttle).
- Craig's dashboard: 11-23 final 100 %; 11-24 8 % at 02:38Z (the per-day table
  above).

**A textbook bucket replayed, and the day's share of baseline (Cowork,
2026-11-24).** The banked rings `ring-20261121T0043Z.json` →
`ring-20261125T0118Z.json`, joined by `at` (11-19 18:44Z → 11-25 01:18Z,
3,756 samples). Decimal MB throughout. A token bucket of (2,085 − 87) Mbps ×
1,800 s = 449,550 MB refills at 10.875 MB/s minus use. A second one, of
(11,800 − 500) × 1,800 = 20.34 M ops, refills at 500/s minus READ ops. The
bank held no write ops. Both are full at the first sample. An interval's
bytes are `all_mbps` × its seconds when it is ≤ 200 s, else the
`disk_all_read_bytes` delta (10 intervals, all in the 11-22/23 stall).
Its ops are the `disk_all_reads` delta. cc-303 re-derived every cell. Each
credit is within 0.1 point at the nearest sample (23:00:22 / 23:36:22 /
23:48:22Z), and each rate within 1.2 %. The landing reads 40.48 MB/s against
40.00.

| instant (Z) | byte credit left | op credit left (reads only) |
|---|---:|---:|
| 11-22 21:04 | 100 % | 100 % |
| 11-22 23:00 | 60.3 % | 61.3 % |
| 11-22 23:36 | 40.1 % | 42.7 % |
| 11-22 23:48 | 39.0 % | 43.7 % |

| span (Z) | r+w MB/s | of 10.875 | read ops/s |
|---|---:|---:|---:|
| 11-20, whole day | 9.36 | 86 % | 323 |
| 11-21, whole day | 7.05 | 65 % | 233 |
| 11-22 00:00 → 21:04 | 6.52 | 60 % | 191 |
| 11-22 21:04 → 23:37, the landing | 40.00 | 368 % | 1,773 |
| 11-23 02:14 → 24:00, the pass | 10.37 | 95 % | 383 |
| 11-24 02:00 → 24:00 | 6.70 | 62 % | 217 |
| 11-24 01:10 → 05:40, between cycles | 3.44 | 32 % | 97 |

- The landing's bytes left 40 % of such a bucket and its read ops 43 %, so
  neither empties it by the 23:48Z onset.
- The op bucket empties by the close only if the landing wrote ≥ 8.69 M ops.
  That is ≥ ~960/s, a mean write of ≤ ~12.3 KB against cc-313's 106,792 MB.
  The bank could not show write ops. From cc-303 it banks `disk_writes` and
  `disk_all_written_bytes` (FIX-1444 D12), so Sunday 11-29's landing can.
- The day after a landing ran at 95 % of baseline, so nothing refills on it
  as scheduled. No bucket is claimed.

## Sat 11-28: the first landing hold (cc-321, read-only prod)

FIX-1444's landing hold (`dispatch_one_unit` `d0f5bf5b…`) ran in production
for the first time on Saturday's nightly. That was one day before the Sunday
it was built for.

- **The ring** is the bank `ring-20261129T0830Z.json` (outside the repo):
  900 samples, 2026-11-28T02:30:22Z → 2026-11-29T08:28:22Z.
- **The rows** are `dispatch_log` and `data_sync_log`, read through
  `scripts/fix1444-read-landing-hold.sql` at 08:36:44Z on 11-29.
- **Units.** Decimal MB and GB from the `counters` deltas. In a 15-min
  bucket of 7–8 samples, p95 is the max. Runs of three or more quiet
  buckets (`io_time` < 10 %, load1 < 3) are merged, and a merged row's p95
  is its worst bucket's.

| 15-min bucket (Z) | samples | swap max MB | MemAvail min MB | all-disk read MB/s p95 / max | all-disk write MB/s p95 / max | io_time max % | load1 max |
|---|---:|---:|---:|---|---|---:|---:|
| 11-28 20:00 → 21:00 (4 buckets) | 30 | 508 | 323 | 11.7 / 11.7 | 4.7 / 4.7 | 4.6 | 0.85 |
| 11-28 21:00 | 8 | 512 | 269 | 71.7 / 71.7 | 18.6 / 18.6 | 90.5 | 2.81 |
| 11-28 21:15 | 7 | 482 | 348 | 36 / 36 | 1.9 / 1.9 | 91.2 | 1.13 |
| 11-28 21:30 | 8 | 511 | 344 | 64.4 / 64.4 | 31 / 31 | 91.4 | 2.11 |
| 11-28 21:45 | 7 | 499 | 312 | 6.8 / 6.8 | 1.8 / 1.8 | 1.8 | 0.22 |
| 11-28 22:00 | 8 | 479 | 312 | 10.1 / 10.1 | 3.8 / 3.8 | 5.3 | 0.67 |
| 11-28 22:15 | 7 | 467 | 303 | 26.8 / 26.8 | 6 / 6 | 55.2 | 1.33 |
| 11-28 22:30 | 8 | 497 | 330 | 71.7 / 71.7 | 24.5 / 24.5 | 89.5 | 3.11 |
| 11-28 22:45 → 03:30 (19 buckets; the hold) | 142 | 567 | 302 | 9.5 / 9.5 | 3.9 / 3.9 | 4.5 | 1.21 |
| 11-29 03:30 | 8 | 473 | 310 | 78.6 / 78.6 | 12 / 12 | 58.4 | 2.6 |
| 11-29 03:45 | 7 | 466 | 339 | 42.5 / 42.5 | 34.4 / 34.4 | 92.6 | 2.2 |
| 11-29 04:00 → 06:00 (8 buckets) | 60 | 519 | 288 | 16.3 / 16.3 | 5.3 / 5.3 | 6.3 | 1.3 |
| 11-29 06:00 | 8 | 487 | 347 | 43.3 / 43.3 | 22.9 / 22.9 | 53.6 | 2.07 |
| 11-29 06:15 | 7 | 504 | 380 | 6.8 / 6.8 | 1.6 / 1.6 | 0.5 | 0.11 |
| 11-29 06:30 | 8 | 455 | 294 | 31.9 / 31.9 | 8.3 / 8.3 | 97.3 | 1.43 |
| 11-29 06:45 → 08:30 (7 buckets) | 52 | 540 | 248 | 9.8 / 9.8 | 4.9 / 4.9 | 8.2 | 1.03 |

- The bank has no gap over 6 min, and no counter went backwards in 30 h.
  There was no restart (below).
- 12 samples read ≥ 90 % since 20:00Z. None of them is at ≤ 12 MB/s, and
  no sample reached load1 5 (max 3.11, at 22:32:22Z).

**The spans** run from sample to sample, in cc-314's shape. "disk_writes" is
/data's writes completed, and the write GB covers every whole disk.

| span (Z) | what | min | read GB | MB/s | read ops/s | disk_writes Δ | write ops/s | write GB |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 11-28 21:06:22 → 22:36:22 | **the landing** (first phase start 21:05:50 → reap 22:37:00) | 90 | 120.2 | 22.3 | 1,045 | 961,018 | 178 | 19.9 |
| 21:06:22 → 21:38:22 | … its first 32 min, no hold yet | 32 | 73.2 | 38.1 | 1,801 | 203,303 | 106 | 5.4 |
| 21:40:22 → 22:36:22 | … under the provisional hold | 56 | 41.7 | 12.4 | 590 | 638,155 | 190 | 12.7 |
| 22:38:22 → 11-29 03:06:22 | **the hold** (reap → `landing_until` 03:08:16) | 268 | 33.2 | 2.1 | 87 | 25,730 | 2 | 9.5 |
| 03:08:22 → 04:06:22 | **the first 60 min after `landing_until`** (the ramp) | 58 | 29.3 | 8.4 | 309 | 313,372 | 90 | 10.0 |
| 11-28 03:00:22 → 19:58:22 | Saturday before the landing (reference) | 1,018 | 257.9 | 4.2 | 142 | 427,903 | 7 | 50.7 |

- **Saturday against Sunday 11-22.** The landing read 120.2 GB at 22.3 MB/s
  over 90 min. 11-22's Sunday landing read 267.6 GB at 29.3 MB/s over
  152 min.
- **The hold** read 2.1 MB/s, below the day's 4.2 MB/s. Max `io_time` was
  4.5 % and max load1 1.21.

**The rows** (`dispatch_log`, 2026-11-28T20:00Z → 2026-11-29T09:00Z):

- **By decision:** 45 armed, 44 reaped, 172 skipped, 161 nothing_due.
- **The skips by class:** `hold: landing` 136, `hold: landing (provisional)`
  29 and `box: io_saturated` 7.
- **Where the box skips fell:** all seven between 21:17Z and 21:37Z, inside
  the landing's first 32 min.

| row | id | at (Z) | decision | job | reason | unit_ms |
|---|---|---|---|---|---|---:|
| the nightly's arm | 35373 | 11-28 21:01:01.244 | armed | nightly | by 0 21 * * * → -00:01:00; request gha_dispatch_request_nightly | |
| the 30th minute's tick | 35395 | 21:37:00.377 | skipped | | box: io_saturated (its box: 91.4 % at 50.39 MB/s) | |
| first `hold: landing` | 35396 | 21:39:00.355 | skipped | | hold: landing until 2026-11-29 02:05:50+00 (provisional: nightly live since 2026-11-28 21:05:50+00; its start + 18000 s budget) | |
| last provisional | 35424 | 22:35:00.460 | skipped | | the same | |
| the nightly's reap | 35425 | 22:37:00.288 | reaped | nightly | succeeded: GHA | 5,425,494 |
| first hold after the reap | 35426 | 22:37:00.302 | skipped | | hold: landing until 2026-11-29 03:08:16+00 (nightly wall 5425 s × 3 from its reap) | |
| last hold | 35561 | 11-29 03:07:00.189 | skipped | | the same | |
| after it | 35562 | 03:09:01.545 | armed | fe-crawl | stale_after 25 minutes → -05:26:59; ramp until 2026-11-29 04:08:16+00 | |
| | 35563 | 03:11:00.527 | reaped | fe-crawl | succeeded: CALL | 242 |
| | 35564 | 03:11:00.660 | armed | ec-crawl | stale_after 25 minutes → -05:20:59; ramp until 2026-11-29 04:08:16+00 | |

- **The nightly's phases:**
  - fec 21:05:50 → 21:11:02 (312 s)
  - enrichment-heavy 21:11:35 → 21:42:37 (1,862 s)
  - enrichment-light 21:43:10 → 22:25:52 (2,562 s)
  - enrichment-tail 22:26:17 → 22:36:16 (599 s)
  - The wall was 5,425.5 s, below every Saturday in cc-303 read 2
    (5,572–6,440 s).
- **The key at the read:** `landing_until` 2026-11-29T03:08:16.682095Z,
  `landing_set_by` "nightly wall 5425 s × 3 from its reap" and `ramp_until`
  04:08:16.682095Z. It holds no strike fields.
- **The ramp, 03:09–04:07Z.**
  - 11 arms, each at `live_units` 0 and each ending
    `; ramp until 2026-11-29 04:08:16+00`.
  - 11 `nothing_due` rows read `units: 1 live of 1 (ramp)`.
  - The heaviest unit was `donor-rollup-refresh`, 03:41 → 03:49Z: 336 s,
    2,535 rows, against a 14-day median of 171 ms. It is the 03:45Z
    bucket's 92.6 %.
  - The first arm without the suffix came at 04:11:01Z. The first arm with
    another unit live came at 04:25:00Z.

**The seven checks** (cc-321):

| # | check | verdict | rows |
|---|---|---|---|
| 1 | first `hold: landing` within two ticks of the 30th minute | MET | 30th min 21:35:50; the 21:37 tick was a box skip; 35396 at 21:39:00, +190 s |
| 2 | no arm inside the hold; reaps ran | MET | 0 armed 21:39:00 → 03:08:16; the nightly's reap 35425 written under the provisional hold; 165 held ticks, 0 box skips inside |
| 3 | `landing_until` = reap + 3 × wall, < 12 h, not provisional | MET | 22:37:00.288 + 3 × 5,425.494 s = 03:08:16.770; key 03:08:16.682 (−0.09 s); 4.52 h |
| 4 | the hold stood across the restart | NOT EXERCISED | no restart: postmaster start 2026-11-23T02:03:20Z unchanged |
| 5 | one unit at a time to `landing_until` + 60 min, each arm suffixed | MET | 11 arms, most live 1, 0 without the suffix |
| 6 | no strike | MET | 0 strike rows, 0 `hold: stall` rows |
| 7 | the hour after: 0 startup timeouts, no ≥ 90 % at ≤ 12 MB/s, load1 < 5 | MET | 0 startup timeouts in the window; 30 samples, 0 throttle-shaped; max 92.6 % at 48.48 MB/s; load1 2.6 |

## Sun 11-29: the landing under the hold (cc-333, read-only prod)

Sunday's nightly was the hold's second landing in production, and the first
on the Sunday it was built for. The read came Tuesday 12-01 at about 01:00Z,
after Monday's nightly (wall 642 s, no hold), so every window below reaches
past it.

- **The ring** is the bank `ring-20261201T0053Z.json` (outside the repo):
  900 samples, 2026-11-29T18:54:22Z → 2026-12-01T00:52:22Z. Sunday's landing
  and its ramp are in it whole.
- **The rows** are `dispatch_log` and `data_sync_log`. They were read through
  `scripts/fix1444-read-landing-hold.sql` at 00:59:57Z 12-01 (window
  2026-11-29T20:00Z → 2026-12-01T01:00Z) and through
  `scripts/fix1399-read-post-landing-pass.sql` at 01:00:43Z.
- **Units** are as in cc-321's section: decimal MB and GB from the
  `counters` deltas, p95 is the max in a 15-min bucket, and runs of three or
  more quiet buckets (`io_time` < 10 %, load1 < 3) are merged.

| 15-min bucket (Z) | samples | swap max MB | MemAvail min MB | all-disk read MB/s p95 / max | all-disk write MB/s p95 / max | io_time max % | load1 max |
|---|---:|---:|---:|---|---|---:|---:|
| 11-29 20:00 → 21:00 (4 buckets) | 30 | 481 | 319 | 15.3 / 15.3 | 6.4 / 6.4 | 5.9 | 2.27 |
| 21:00 | 8 | 492 | 318 | 29.1 / 29.1 | 9.4 / 9.4 | 34.8 | 1.84 |
| 21:15 | 7 | 499 | 330 | 28.6 / 28.6 | 14 / 14 | 75.1 | 1.60 |
| 21:30 | 8 | 482 | 342 | 29.5 / 29.5 | 14.4 / 14.4 | 77.3 | 1.63 |
| 21:45 | 7 | 492 | 322 | 34.1 / 34.1 | 10.9 / 10.9 | 78.1 | 1.77 |
| 22:00 | 8 | 524 | 350 | 37.8 / 37.8 | 11.8 / 11.8 | 78 | 1.69 |
| 22:15 | 7 | 510 | 318 | 32.4 / 32.4 | 9.2 / 9.2 | 75.5 | 1.31 |
| 22:30 | 8 | 535 | 335 | 38.5 / 38.5 | 11.5 / 11.5 | 78.2 | 1.97 |
| 22:45 | 7 | 546 | 314 | 85 / 85 | 39.9 / 39.9 | 100 | 2.77 |
| 23:00 | 8 | 569 | 346 | 53.6 / 53.6 | 20.7 / 20.7 | 96.6 | 2.92 |
| 23:15 → 11-30 05:45 (26 buckets) | 195 | 529 | 270 | 12.7 / 12.7 | 4.6 / 4.6 | 9.3 | 1.69 |
| 11-30 05:45 | 7 | 473 | 298 | 77.4 / 77.4 | 43.6 / 43.6 | 89.8 | 2.13 |
| 06:00 | 8 | 529 | 277 | 49.9 / 49.9 | 26.8 / 26.8 | 86.5 | 1.66 |
| 06:15 | 7 | 460 | 359 | 6.3 / 6.3 | 0.8 / 0.8 | 1.5 | 0.20 |
| 06:30 | 8 | 477 | 251 | 34.7 / 34.7 | 7 / 7 | 94.3 | 1.60 |
| 06:45 | 7 | 461 | 341 | 40.3 / 40.3 | 15.9 / 15.9 | 84.2 | 1.55 |
| 07:00 | 8 | 498 | 357 | 8 / 8 | 3.5 / 3.5 | 7.1 | 0.60 |
| 07:15 | 7 | 502 | 324 | 7.5 / 7.5 | 2.1 / 2.1 | 17.7 | 0.35 |
| 07:30 | 8 | 525 | 280 | 79.1 / 79.1 | 26.9 / 26.9 | 65.2 | 2.95 |
| 07:45 → 11:15 (14 buckets) | 105 | 539 | 276 | 11.2 / 11.2 | 4.9 / 4.9 | 4.9 | 1.29 |
| 11:15 | 7 | 515 | 359 | 94.3 / 94.3 | 2.2 / 2.2 | 62.9 | 1.02 |
| 11:30 | 8 | 764 | 265 | 144.2 / 144.2 | 9.5 / 9.5 | 94.3 | 2.81 |
| 11:45 → 12:45 (4 buckets) | 30 | 570 | 276 | 8 / 8 | 3.1 / 3.1 | 4.6 | 0.48 |
| 12:45 | 7 | 469 | 345 | 20.1 / 20.1 | 1.5 / 1.5 | 32 | 0.40 |
| 13:00 | 8 | 591 | 348 | 12.8 / 12.8 | 5.2 / 5.2 | 2.4 | 1.59 |
| 13:15 | 7 | 450 | 364 | 10.2 / 10.2 | 2 / 2 | 22.5 | 0.31 |
| 13:30 | 8 | 509 | 292 | 8.7 / 8.7 | 4.3 / 4.3 | 5.1 | 0.65 |
| 13:45 | 7 | 486 | 351 | 11.8 / 11.8 | 2 / 2 | 23.4 | 0.43 |
| 14:00 | 8 | 518 | 375 | 7.6 / 7.6 | 3.9 / 3.9 | 4.7 | 1.08 |
| 14:15 | 7 | 503 | 359 | 13.6 / 13.6 | 1.8 / 1.8 | 24.3 | 0.31 |
| 14:30 | 8 | 534 | 342 | 15.3 / 15.3 | 4.2 / 4.2 | 14.1 | 0.51 |
| 14:45 | 7 | 465 | 356 | 10.2 / 10.2 | 2.2 / 2.2 | 22.7 | 0.47 |
| 15:00 | 8 | 505 | 359 | 6.8 / 6.8 | 3.1 / 3.1 | 1.7 | 0.58 |
| 15:15 | 7 | 458 | 329 | 13.9 / 13.9 | 1.6 / 1.6 | 26.1 | 0.36 |
| 15:30 | 8 | 495 | 323 | 7.8 / 7.8 | 3.8 / 3.8 | 1.7 | 1.23 |
| 15:45 | 7 | 448 | 327 | 16.6 / 16.6 | 1.3 / 1.3 | 27.4 | 0.37 |
| 16:00 | 8 | 502 | 278 | 10.3 / 10.3 | 2.6 / 2.6 | 3.8 | 0.44 |
| 16:15 | 7 | 461 | 341 | 9.5 / 9.5 | 1.7 / 1.7 | 23.5 | 0.32 |
| 16:30 | 8 | 512 | 283 | 7.7 / 7.7 | 3.6 / 3.6 | 2.8 | 0.37 |
| 16:45 | 7 | 522 | 283 | 14.3 / 14.3 | 1.9 / 1.9 | 27.6 | 0.26 |
| 17:00 | 8 | 534 | 263 | 9.2 / 9.2 | 3.7 / 3.7 | 2.8 | 0.44 |
| 17:15 | 7 | 515 | 350 | 13.1 / 13.1 | 2.2 / 2.2 | 26.1 | 0.61 |
| 17:30 | 8 | 529 | 288 | 7.4 / 7.4 | 3 / 3 | 2.9 | 0.39 |
| 17:45 | 7 | 465 | 353 | 13 / 13 | 1.6 / 1.6 | 27.5 | 0.48 |
| 18:00 | 8 | 599 | 336 | 13.3 / 13.3 | 5.1 / 5.1 | 6.9 | 0.72 |
| 18:15 | 7 | 463 | 324 | 9.5 / 9.5 | 1.4 / 1.4 | 24.6 | 0.31 |
| 18:30 | 8 | 480 | 334 | 8.4 / 8.4 | 4.4 / 4.4 | 4.4 | 1.44 |
| 18:45 | 7 | 461 | 340 | 10.4 / 10.4 | 1.5 / 1.5 | 25.2 | 0.25 |
| 19:00 | 8 | 472 | 360 | 8.7 / 8.7 | 3.2 / 3.2 | 2.9 | 0.55 |
| 19:15 | 7 | 464 | 374 | 15.5 / 15.5 | 2.2 / 2.2 | 29.5 | 0.44 |
| 19:30 | 8 | 572 | 369 | 13.6 / 13.6 | 4.8 / 4.8 | 1.8 | 0.47 |
| 19:45 | 7 | 431 | 348 | 13.7 / 13.7 | 1.8 / 1.8 | 28 | 0.42 |
| 20:00 | 8 | 469 | 362 | 7.4 / 7.4 | 3.7 / 3.7 | 4.7 | 0.67 |
| 20:15 | 7 | 482 | 338 | 17.4 / 17.4 | 1.8 / 1.8 | 29.6 | 0.40 |
| 20:30 | 8 | 543 | 376 | 12.8 / 12.8 | 5.3 / 5.3 | 2.4 | 1.13 |
| 20:45 | 7 | 460 | 346 | 43.4 / 43.4 | 4.9 / 4.9 | 47.8 | 1.74 |
| 21:00 | 8 | 465 | 282 | 39.7 / 39.7 | 18.6 / 18.6 | 100 | 1.61 |
| 21:15 | 7 | 493 | 345 | 38 / 38 | 11.5 / 11.5 | 43.2 | 0.93 |
| 21:30 | 8 | 505 | 303 | 7.1 / 7.1 | 2.8 / 2.8 | 3.5 | 0.32 |
| 21:45 | 7 | 484 | 264 | 43 / 43 | 1.7 / 1.7 | 55.6 | 0.87 |
| 22:00 | 8 | 527 | 364 | 7.4 / 7.4 | 3.7 / 3.7 | 2.1 | 0.53 |
| 22:15 | 7 | 525 | 336 | 36.1 / 36.1 | 1.8 / 1.8 | 43.4 | 0.51 |
| 22:30 | 8 | 515 | 373 | 8.3 / 8.3 | 3.9 / 3.9 | 1.3 | 0.98 |
| 22:45 | 7 | 466 | 365 | 37.3 / 37.3 | 1.2 / 1.2 | 47.4 | 0.61 |
| 23:00 | 8 | 543 | 345 | 62.6 / 62.6 | 28.3 / 28.3 | 42 | 3.01 |
| 23:15 | 7 | 456 | 362 | 39.5 / 39.5 | 1.4 / 1.4 | 47.3 | 0.58 |
| 23:30 | 8 | 479 | 357 | 8.4 / 8.4 | 3.7 / 3.7 | 3.1 | 0.58 |
| 23:45 | 7 | 443 | 340 | 47.8 / 47.8 | 3.6 / 3.6 | 42.4 | 1.06 |
| 12-01 00:00 | 8 | 512 | 321 | 12.3 / 12.3 | 4.8 / 4.8 | 29 | 0.55 |
| 00:15 | 7 | 489 | 367 | 40 / 40 | 2.3 / 2.3 | 45.1 | 0.91 |
| 00:30 | 8 | 503 | 366 | 12.1 / 12.1 | 3.8 / 3.8 | 1.4 | 0.48 |

- The bank has no gap over 6 min, and no counter went backwards.
- **9 samples read ≥ 90 % since 20:00Z Sun. None is at ≤ 12 MB/s.** Six fall
  in the landing (22:50 → 23:08Z). The others are the ramp's 06:40Z, Monday's
  11:34Z at 149.5 MB/s (the daily backup's usual slot) and Monday's nightly
  at 21:12Z.
- **No sample reached load1 5.** The max was 3.01, at 23:02:22Z Monday.
- **The hold, 23:15Z Sun → 05:30Z Mon (26 buckets), never went above
  9.3 % `io_time`.**
- From 11-30 12:45Z on, the buckets alternate: one at 22–30 % `io_time`, then
  one quiet. The busy ones are the post-landing cycle's units at :17 and :47.
  From 21:15Z Monday the busy buckets are its stats windows, at 40–56 %.

**The spans** run from sample to sample, in cc-314's shape.

| span (Z) | what | min | read GB | MB/s | read ops/s | disk_writes Δ | write ops/s | write GB |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 11-29 21:06:22 → 23:12:22 | **the landing** (first phase 21:05:45.621 → reap 23:13:00.283) | 126 | 219.6 | 29.0 | 1,818 | 5,137,686 | 680 | 72.0 |
| 21:06:22 → 21:36:22 | … its first 30 min, no hold yet | 30 | 35.9 | 19.9 | 1,161 | 1,450,815 | 806 | 18.2 |
| 21:38:22 → 23:12:22 | … under the provisional hold | 94 | 181.0 | 32.1 | 2,031 | 3,611,103 | 640 | 52.8 |
| 23:14:22 → 11-30 05:32:22 | **the hold** (reap → `landing_until` 05:33:48) | 378 | 50.2 | 2.2 | 96 | 37,595 | 2 | 14.5 |
| 05:34:22 → 06:32:22 | **the first 60 min after `landing_until`** (the ramp) | 58 | 59.4 | 17.1 | 735 | 511,868 | 147 | 19.4 |
| 06:34:22 → 12-01 00:52:22 | **the pass so far** (the ramp's end → the read) | 1,098 | 361.5 | 5.5 | 195 | 1,418,337 | 22 | 71.6 |
| 11-30 12:52:22 → 12-01 00:52:22 | … of it, the post-landing cycle (first window 12:53Z) | 720 | 208.0 | 4.8 | 198 | 873,341 | 20 | 45.9 |
| 11-30 21:06:22 → 21:16:22 | … of it, Monday's nightly (wall 642 s, no hold) | 10 | 15.9 | 26.5 | 1,390 | 274,567 | 458 | 4.4 |
| 11-29 18:54:22 → 21:04:22 | Sunday before the landing (reference) | 130 | 23.6 | 3.0 | 125 | 35,119 | 5 | 6.9 |
| 11-28 21:06:22 → 22:36:22 | Saturday's landing (cc-321) | 90 | 120.2 | 22.3 | 1,045 | 961,018 | 178 | 19.9 |
| 22:38:22 → 11-29 03:06:22 | Saturday's hold | 268 | 33.2 | 2.1 | 87 | 25,730 | 2 | 9.5 |
| 03:08:22 → 04:06:22 | Saturday's ramp | 58 | 29.3 | 8.4 | 309 | 313,372 | 90 | 10.0 |
| 11-22 | Sunday 11-22's landing (cc-314) | 152 | 267.6 | 29.3 | | 8.69 M | | |

- **Sunday's landing** read 219.6 GB at 29.0 MB/s over 126 min. Saturday's
  read 120.2 GB at 22.3 MB/s, and 11-22's 267.6 GB at 29.3 MB/s.
  - Its `disk_writes` delta is 5.14 M; 11-22's was 8.69 M.
  - Unlike Saturday's, its provisional hold read **faster** than its first
    30 min: 32.1 MB/s against 19.9 MB/s. Sunday's IO is the fec phase
    (7,052 s of the 7,616 s wall), which the hold does not touch.
- **The hold** read 2.2 MB/s. Only 6.3 GB of its 50.2 GB came from /data;
  the rest is the root disk.
- **The ramp hour** read 17.1 MB/s, twice Saturday's 8.4. Its heaviest unit
  was `donor-rollup-refresh`, 05:43 → 06:05Z: 983,940 ms, against Saturday's
  336,460 ms in the same slot.

**The rows** (`dispatch_log`, 2026-11-29T20:00Z → 2026-12-01T01:00Z; Monday's nightly is inside):

- **By decision:** 102 armed, 103 reaped, 239 skipped, 529 nothing_due.
- **The skips by class:** `hold: landing` 191, `hold: landing (provisional)`
  45 and `box: io_saturated` 3. Every skip in the window is Sunday's: Monday's
  nightly ran 642 s and raised no hold.
- **The three box skips** fell under the provisional hold:
  - 36257, 22:53:00Z (94 % at 31.95 MB/s, streak 2);
  - 36258, 22:55:03Z (90.2 % at 35.14, streak 3);
  - 36262, 23:03:04Z (96.6 % at 73.48, streak 2).

  None set a `throttle_until`.

| row | id | at (Z) | decision | job | reason | unit_ms |
|---|---|---|---|---|---|---:|
| the nightly's arm | 36201 | 11-29 21:01:00.710 | armed | nightly | by 0 21 * * * → -00:01:00; request gha_dispatch_request_nightly | |
| the first tick past the 30th minute = first hold | 36219 | 21:37:00.431 | skipped | | hold: landing until 2026-11-30 02:05:45+00 (provisional: nightly live since 2026-11-29 21:05:45+00; its start + 18000 s budget) — box 72 % at 43.19 MB/s, load1 1.39 | |
| last provisional | 36266 | 23:11:00.884 | skipped | | the same — box 80.9 % at 64.78 MB/s | |
| the nightly's reap | 36267 | 23:13:00.283 | reaped | nightly | succeeded: GHA | 7,615,994 |
| first hold after the reap | 36268 | 23:13:00.295 | skipped | | hold: landing until 2026-11-30 05:33:48+00 (nightly wall 7616 s × 3 from its reap) | |
| last hold | 36458 | 11-30 05:33:01.531 | skipped | | the same | |
| after it | 36459 | 05:35:02.083 | armed | fe-inbound-rollup-refresh | by 13 2 * * * → -03:22:00; ramp until 2026-11-30 06:33:48+00 | |
| | 36460 | 05:37:00.457 | nothing_due | fe-crawl | yield: refresh-derived-mvs-daily due in 00:22:59 (fe-crawl); … | |
| | 36461 | 05:39:00.197 | reaped | fe-inbound-rollup-refresh | succeeded: CALL | 14,740 |

- **The nightly's phases:**
  - fec 21:05:45.621 → 23:03:17.892 (7,052.3 s)
  - enrichment-heavy 23:03:48.450 → 23:03:52.034 (3.6 s)
  - enrichment-light 23:04:21.557 → 23:04:31.607 (10.1 s)
  - enrichment-tail 23:05:04.317 → 23:12:41.615 (457.3 s)
  - The wall was 7,616.0 s, inside cc-303 read 2's Sunday range
    (7,037–8,982 s). Saturday's shape was the reverse: fec 312 s, heavy
    1,862 s, light 2,562 s.
- **The key at the read:**
  - `landing_until` 2026-11-30T05:33:48.091175Z;
  - `landing_set_by` "nightly wall 7616 s × 3 from its reap";
  - `ramp_until` 06:33:48.091175Z;
  - updated_at 05:35:00.084Z, the first free tick's ramp write.

  It holds no strike fields.
- **The ramp, 05:35–06:27Z.** It saw 9 arms, 8 reaps and 21 `nothing_due`.
  Each arm was at `live_units` 0 and each ends
  `; ramp until 2026-11-30 06:33:48+00`, so at most 1 unit was live.

  | armed (Z) | job | reaped (Z) | unit_ms |
  |---|---|---|---:|
  | 05:35:02 | fe-inbound-rollup-refresh | 05:39:00 | 14,740 |
  | 05:39:00 | vote-stats-refresh | 05:43:00 | 10,707 |
  | 05:43:00 | donor-rollup-refresh | 06:05:00 | 983,940 |
  | 06:05:03 | refresh-derived-mvs-daily | 06:11:00 | 226,472 |
  | 06:11:00 | entity-tags-vacuum-analyze | 06:15:00 | 63,112 |
  | 06:15:01 | odt-vacuum-analyze | 06:19:00 | 412 |
  | 06:19:00 | odbt-vacuum-analyze | 06:23:00 | 421 |
  | 06:23:00 | vote-rolls (GHA) | 06:27:00 | 44,424 |
  | 06:27:00 | bill-details (GHA) | 06:47:00 | 905,863 |
  | 06:35:00 | rule-taggers-daily (no suffix: the ramp had ended; `live_units` 1) | 06:41:01 | 217,252 |
  | 06:41:04 | fe-crawl | 06:49:00 | 302,729 |
  | 06:47:01 | ec-crawl, the first after the hold | 06:51:00 | 8,499 |

**The nine conditions** (cc-333):

| # | condition | verdict | rows |
|---|---|---|---|
| 1 | a held tick within two ticks of the 30th minute; every tick to the reap held or box-skipped; one `(provisional` | **MET** | The 30th minute was 21:35:45.621Z. The first tick after it, 36219 at 21:37:00.431Z (+74.8 s), was the first hold. Ids 36219–36266 are 48 rows: 45 provisional holds and 3 box skips, which is 48 ticks at 2 min to the reap 36267. |
| 2 | 0 `armed` from that tick to `landing_until` | **MET** | Inside 36219 → 05:33:48Z there was one reaped row (the nightly's own, 36267) and no armed row. 36268–36458 are 191 hold rows. |
| 3 | `landing_until` = reap + 3 × `unit_ms` ± 120 s, < 12 h, not provisional | **MET** | 23:13:00.283 + 3 × 7,615.994 s = 05:33:48.265Z; the key reads 05:33:48.091Z (−0.17 s). The span is 6.35 h. `landing_set_by` reads "nightly wall 7616 s × 3 from its reap". |
| 4 | a restart inside the hold left it standing | **NOT EXERCISED** | No restart: `pg_postmaster_start_time()` still reads 2026-11-23T02:03:20.499Z. S3 read 4,430 runs: 0 restart or lost-connection runs, 0 `closed N running row(s)` reaps. |
| 5 | to `landing_until` + 60 min: ≤ 1 unit live; every arm suffixed | **MET** | 9 arms, each at `live_units` 0, each ending `; ramp until 2026-11-30 06:33:48+00`. The most live was 1, and 0 arms lacked the suffix. |
| 6 | no strike, no `hold: stall`, 20:00Z Sun → the read | **MET** | 0 strike rows and 0 `hold: stall` rows to 01:00Z 12-01. The key carries no strike fields. |
| 7 | the 60 min after `landing_until`: 0 startup timeouts, 0 throttle-shaped samples, load1 < 5 | **MET** | 0 startup timeouts in the whole window. Of 30 ring samples, 0 sat at ≥ 90 % with ≤ 12 MB/s. The max was 89.8 % at 84.58 MB/s (05:50:22Z, `donor-rollup-refresh`). Max load1 was 2.13. |
| 8 | 21:00Z Sun → the read: no edge bucket ≥ 30 req at ≥ 10 % 5xx; no `front_door_watch` `down` / `db_unreachable`; < 100 startup timeouts | **MET** | 111 closed buckets (21:00Z Sun → 00:30Z Tue): 44,837 requests, 117 5xx (0.26 %), 0 503, 0 52x. The worst share was 4 of 356 (1.1 %, 11-30 15:30Z); the worst count 5 of 1,663 (11-29 21:00Z). The watch read `ok` 364 times and `corroborator_unavailable` 3 times. Startup timeouts: 0. |
| 9 | no walker armed inside either hold; a ramp arm suffixed; none live at either nightly's arm | **MET** | 0 walker arms inside Saturday's hold (21:39Z Sat → 03:08Z Sun) or Sunday's (21:37Z Sun → 05:33Z Mon). The first arms after each carry the suffix: vote-rolls 03:19Z / bill-details 03:23Z Sun, and vote-rolls 06:23Z / bill-details 06:27Z Mon. Before Sunday's nightly arm (21:01:00Z), bill-details 19:49 → 20:07Z and vote-rolls 19:57 → 20:03Z had reaped. `crs-summaries`, resting, is NOT EXERCISED. |

**The pass so far** (`data_sync_log` `entity_connections_rebuild`, read at 01:00:43Z 12-01):

- **The cycle that Saturday's landing opened** (donations target
  2026-11-28T21:09:22.962Z):
  - Donations windows 1–16 ran 03:13 → 11:25Z Sun, 0.1–0.4 s each.
  - The vote arm **ran ungated** at 11:53Z Sun: incremental, 79.1 s,
    60,913 edges, 0 chunk failures.
  - Cosponsors ran 31.6 s / 36,997 edges, and external 1,212.7 s / 579,709
    edges; the other arms were gated.
  - Stats windows 1–15 ran 14:07 → 20:47Z Sun. **Window 16/16 ran 06:49Z
    Mon**, after the hold and its ramp, and closed the cycle `complete`.
    The 16 stats windows took Σ 139.6 s.
- **The cycle that follows Sunday's landing** (donations target
  2026-11-29T22:56:15.996Z) opened at 12:53:00Z Mon.
  - B2's rows hold no `entity_connections_rebuild` row from 06:49:08Z to
    12:53:00Z, and the 12-01 receipts count no crawl skips.
  - **Donations windows 1–16** ran 12:53 → 20:17:48Z: Σ 656.4 s and
    541,050 rows. Each took 35.0–48.9 s and wrote 31,629–36,859 rows, at a
    `rate` of 1.08–1.35 (`median_rate` 1.14–1.20 from window 6). No
    `backoff_set`.
  - The vote arm was `(gated)`, 1.6 s. Of the arms at 20:47Z, cosponsors ran
    32.2 s / 46,894 edges and external was gated at 3.4 s.
  - **Stats windows 1–7** ran 21:19Z Mon → 00:22:04Z Tue: Σ 318.4 s and
    11,290 rows. Each took 35.8–60.4 s and wrote 1,551–1,662 rows.
  - 9 windows remain.
- **No unit was `canceled` and no `backoff_tripped`.**
- **No `hold: stall` row, no `closed N running row(s)` reap and no arm into
  a standing `throttle_until`.** The only box skips are the three above. No
  io hold was set.

## Mon 11-30 → Tue 12-01: the pass after the hold (cc-334, read-only prod)

This is the cycle that followed Sunday's landing (donations target
2026-11-29T22:56:15.996Z), read to its close. The read came Tuesday 12-01,
23:36–23:47Z, after the next cycle had also closed.

- **The ring** is the bank `ring-20261201T2337Z.json` (outside the repo): 900
  samples, 2026-11-30T17:38:22Z → 2026-12-01T23:36:22Z.
  - Joined to cc-333's `ring-20261201T0053Z.json` by `at`, the two share 218
    samples. Every counter is identical in all 218. The one field that
    differs is the new bank's first sample, whose derived swap rates are null
    because it has no predecessor.
  - The joined series has 1,582 samples, 11-29 18:54Z → 12-01 23:36Z. It has
    no gap over 6 min and no counter reset.
  - The method is cc-333's. It reproduces cc-333's 12-01 00:30Z bucket, its
    two pass spans (208.0 GB and 361.5 GB) and its 11-30 day row exactly.
- **The rows** come from `dispatch_log` and `data_sync_log`:
  - `scripts/fix1399-read-post-landing-pass.sql` at 23:41:22Z: (a) from 11-30
    12:00Z; (b) 12-01 01:00Z → 12-02 00:00Z, which tiles cc-333's (b);
  - S3 of `scripts/fix1444-read-landing-hold.sql` at 23:43:17Z, over the same
    window.

**The timeline** (Z):

| instant | what |
|---|---|
| Sun 11-29 22:56:15.996 | the landing's last changed FR row, and the pass's donations target. The last `donation` row is 22:47:46.530; the last `ie_support` / `ie_oppose` row is 22:56:15.996. |
| 23:13:00.283 | the nightly's reap; the hold runs to `landing_until` |
| Mon 11-30 05:33:48 / 06:33:48 | `landing_until` / the ramp's end |
| 06:47:01 → 06:51:00 | ec-crawl's first arm after the ramp. It ran the **old** cycle's stats window 16/16 (06:49:00 → 06:49:08.6), which closed that cycle `complete` with `next_due_at` 12:49:08.606. |
| 06:51:00 → 12:51:00 | no `ec-crawl` row at all: the tick named other jobs |
| 12:51:00 | the pass's first arm: `stale_after 25 minutes → -00:01:51` |
| 12:53:00.161 | donations window 1/16, **13.95 h** after the landing's last FR row |
| 20:17:00 → 20:17:48.9 | donations window 16/16 (the vote arm `(gated)`, 1.6 s) |
| 20:47:00 → 20:48:02.8 | the gated arms. Cosponsors ran 32.2 s / 46,894 rows; external was gated (3.4 s). |
| 21:19:00 | stats window 1/16 |
| Tue 12-01 00:49 → ~01:07 | `refresh-derived-mvs-weekly` (1,062 s), with ec-crawl yielding: the pass's one 46-min gap |
| 04:55:00 → 04:55:55.627 | stats window 16/16. **The pass closes `complete`**, 29.99 h after the landing's last FR row and 16.08 h after its first arm. `next_due_at` is 10:55:55.635. |
| 10:57:00 | the next cycle's first arm (6.02 h after the close). Its first unit is the gated arms. It runs no donations window: its target is unchanged. |
| 14:35:00 → 14:36:37 | `ec-vacuum-analyze` (97.7 s) |
| 18:47:13.706 | the next cycle closes `complete`: 16 stats windows, Σ 388.8 s |

**The 15-min buckets, 12-01 00:45Z → the read.** Units and merging are as in
cc-333's section. Its table ends at 00:30Z, so the two tile.

| 15-min bucket (Z) | samples | swap max MB | MemAvail min MB | all-disk read MB/s p95 / max | all-disk write MB/s p95 / max | io_time max % | load1 max |
|---|---:|---:|---:|---|---|---:|---:|
| 12-01 00:45 | 7 | 591 | 235 | 50.6 / 50.6 | 10.2 / 10.2 | 100 | 2.11 |
| 01:00 | 8 | 558 | 252 | 43.9 / 43.9 | 4.3 / 4.3 | 93.4 | 1.75 |
| 01:15 | 7 | 490 | 331 | 5.3 / 5.3 | 1.7 / 1.7 | 0.6 | 0.22 |
| 01:30 | 8 | 493 | 348 | 35.8 / 35.8 | 2.5 / 2.5 | 38 | 0.45 |
| 01:45 | 7 | 520 | 333 | 4 / 4 | 1.1 / 1.1 | 0.7 | 0.08 |
| 02:00 | 8 | 482 | 357 | 36.3 / 36.3 | 3.3 / 3.3 | 38.6 | 0.64 |
| 02:15 | 7 | 464 | 361 | 6.8 / 6.8 | 1.4 / 1.4 | 0.5 | 0.37 |
| 02:30 | 8 | 480 | 284 | 39.6 / 39.6 | 3.8 / 3.8 | 38.1 | 0.95 |
| 02:45 | 7 | 466 | 333 | 8.2 / 8.2 | 1.2 / 1.2 | 2.1 | 0.26 |
| 03:00 | 8 | 477 | 358 | 34.7 / 34.7 | 4.4 / 4.4 | 38.6 | 0.98 |
| 03:15 | 7 | 479 | 400 | 6 / 6 | 1 / 1 | 0.2 | 0.41 |
| 03:30 | 8 | 501 | 359 | 36 / 36 | 1.5 / 1.5 | 36.5 | 0.70 |
| 03:45 | 7 | 478 | 355 | 6.9 / 6.9 | 2.1 / 2.1 | 3.3 | 0.33 |
| 04:00 | 8 | 485 | 362 | 35.1 / 35.1 | 5 / 5 | 39.7 | 0.81 |
| 04:15 | 7 | 496 | 341 | 35 / 35 | 1.4 / 1.4 | 38.2 | 0.50 |
| 04:30 | 8 | 509 | 356 | 13.9 / 13.9 | 5.8 / 5.8 | 2.9 | 0.87 |
| 04:45 | 7 | 515 | 364 | 35.7 / 35.7 | 1.3 / 1.3 | 37.9 | 0.38 |
| 05:00 → 05:45 (4 buckets) | 30 | 505 | 336 | 17.2 / 17.2 | 5.2 / 5.2 | 8.4 | 0.41 |
| 06:00 | 8 | 508 | 345 | 49.8 / 49.8 | 25.8 / 25.8 | 56 | 1.69 |
| 06:15 | 7 | 529 | 397 | 31.4 / 31.4 | 14.9 / 14.9 | 30 | 0.58 |
| 06:30 | 8 | 483 | 241 | 30.2 / 30.2 | 4 / 4 | 97.6 | 1.04 |
| 06:45 → 10:45 (17 buckets) | 127 | 738 | 259 | 16.7 / 16.7 | 5.1 / 5.1 | 8.5 | 1.77 |
| 11:00 | 8 | 520 | 200 | 47.1 / 47.1 | 3.6 / 3.6 | 45.3 | 0.99 |
| 11:15 | 7 | 461 | 348 | 40.3 / 40.3 | 1.9 / 1.9 | 45.4 | 0.74 |
| 11:30 | 8 | 769 | 307 | 139 / 139 | 14.4 / 14.4 | 87.3 | 4.90 |
| 11:45 | 7 | 478 | 362 | 40.7 / 40.7 | 1.4 / 1.4 | 53.1 | 0.69 |
| 12:00 | 8 | 530 | 279 | 44.6 / 44.6 | 3.7 / 3.7 | 100 | 2.01 |
| 12:15 | 7 | 488 | 367 | 37.5 / 37.5 | 1.6 / 1.6 | 44.4 | 0.54 |
| 12:30 | 8 | 503 | 337 | 10.4 / 10.4 | 3.9 / 3.9 | 5.7 | 0.68 |
| 12:45 | 7 | 466 | 396 | 38.8 / 38.8 | 1.3 / 1.3 | 47.8 | 0.65 |
| 13:00 | 8 | 524 | 348 | 31.9 / 31.9 | 4.6 / 4.6 | 75.8 | 1.10 |
| 13:15 | 7 | 512 | 343 | 37.9 / 37.9 | 1 / 1 | 48 | 0.67 |
| 13:30 | 8 | 518 | 322 | 67.5 / 67.5 | 12.4 / 12.4 | 48.5 | 1.16 |
| 13:45 | 7 | 476 | 340 | 38.4 / 38.4 | 1.6 / 1.6 | 44.8 | 0.54 |
| 14:00 | 8 | 543 | 362 | 47.6 / 47.6 | 8.1 / 8.1 | 85.7 | 1.49 |
| 14:15 | 7 | 460 | 382 | 53.8 / 53.8 | 10.4 / 10.4 | 87.9 | 1.59 |
| 14:30 | 8 | 494 | 380 | 78.4 / 78.4 | 16 / 16 | 61.3 | 2.51 |
| 14:45 | 7 | 518 | 367 | 12 / 12 | 1.3 / 1.3 | 4.7 | 0.41 |
| 15:00 | 8 | 496 | 311 | 36.9 / 36.9 | 7.3 / 7.3 | 87.7 | 1.21 |
| 15:15 → 15:45 (3 buckets) | 22 | 498 | 280 | 14.8 / 14.8 | 4.5 / 4.5 | 4.4 | 0.80 |
| 16:00 | 8 | 618 | 279 | 66.6 / 66.6 | 22.7 / 22.7 | 100 | 2.12 |
| 16:15 → 16:45 (3 buckets) | 22 | 701 | 302 | 14.4 / 14.4 | 4 / 4 | 3.4 | 1.11 |
| 17:00 | 8 | 584 | 320 | 52.4 / 52.4 | 8.7 / 8.7 | 52.7 | 1.74 |
| 17:15 → 20:45 (15 buckets) | 112 | 832 | 236 | 17.4 / 17.4 | 6.2 / 6.2 | 8 | 1.32 |
| 21:00 | 8 | 512 | 319 | 38.8 / 38.8 | 4.5 / 4.5 | 99.4 | 1.92 |
| 21:15 | 7 | 496 | 333 | 57 / 57 | 19.8 / 19.8 | 84.9 | 2.24 |
| 21:30 → 23:30 (9 buckets) | 64 | 512 | 334 | 13.1 / 13.1 | 4.1 / 4.1 | 8.3 | 0.96 |

- **Since 00:52Z Tue, 10 samples read ≥ 90 %. None is at ≤ 12 MB/s.**
  - 00:56, 01:00, 01:04 and 01:06Z (35.3–43.0 MB/s) fall in
    `refresh-derived-mvs-weekly` (00:49Z, 1,062 s).
  - 06:36Z (32.6 MB/s) is `rule-taggers-daily` (armed 06:33Z).
  - 12:06, 12:08 and 12:10Z (30.2–48.1 MB/s) are
    `financial-entity-totals-reconcile`.
  - 16:06Z (29.8 MB/s) is `rule-taggers-weekly`, and 21:14Z (43.4 MB/s) is
    Tuesday's nightly.
- **No sample reached load1 5.** The max was 4.90, in the 11:30Z bucket (the
  daily backup's slot).
- **Gaps over 6 min:** 0. **Counter resets:** 0.

**The spans** run from sample to sample, in cc-314's shape.

| span (Z) | what | min | read GB | MB/s | read ops/s | disk_writes Δ | write ops/s | write GB |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 11-30 06:34:22 → 12-01 04:56:22 | the pass whole (the ramp's end → the close) | 1342 | 469.7 | 5.8 | 213 | 1,515,213 | 19 | 85.4 |
| 11-30 06:48:22 → 11-30 06:50:22 | … the old cycle's window 16/16 (06:49:00 → 06:49:08.6) | 2 | 1 | 7.9 | 199 | 5,037 | 42 | 0.1 |
| 11-30 06:50:22 → 11-30 12:52:22 | … the 6 h between the cycles (after w16 → before d1) | 362 | 131.2 | 6 | 136 | 203,178 | 9 | 20.3 |
| 11-30 12:52:22 → 11-30 20:18:22 | … the donations windows (12:53:00 → 20:17:48.9) | 446 | 96.1 | 3.6 | 159 | 315,587 | 12 | 23 |
| 11-30 20:46:22 → 11-30 20:48:22 | … the gated arms (20:47:00 → 20:48:02.8) | 2 | 5.2 | 43.4 | 1,011 | 31,848 | 265 | 0.6 |
| 11-30 21:18:22 → 12-01 04:56:22 | … the stats windows (21:19:00 → 04:55:55.6) | 458 | 191.3 | 7 | 267 | 333,370 | 12 | 29.3 |
| 12-01 00:46:22 → 12-01 01:06:22 | … of it, refresh-derived-mvs-weekly (00:49, 1,062 s) | 20 | 41.3 | 34.4 | 2,343 | 13,455 | 11 | 5.3 |
| 12-01 04:56:22 → 12-01 10:56:23 | the rest after the close (04:56 → the next arm 10:57) | 360 | 75.5 | 3.5 | 147 | 132,126 | 6 | 21.3 |
| 12-01 10:58:40 → 12-01 18:48:22 | the next cycle (10:59:00 → 18:47:13.7) | 470 | 298.4 | 10.6 | 384 | 1,162,327 | 41 | 46 |
| 12-01 11:32:22 → 12-01 13:34:22 | … of it, the monthly sweeps (11:33 → 13:34) | 122 | 102.6 | 14 | 490 | 68,270 | 9 | 11.7 |
| 12-01 12:02:22 → 12-01 12:12:22 | … of it, financial-entity-totals-reconcile (12:03:00 → 12:11:49.7) | 10 | 20.3 | 33.7 | 2,412 | 5,876 | 10 | 1.6 |
| 12-01 21:04:22 → 12-01 21:18:22 | Tuesday 12-01's nightly (21:01 arm → 21:19 reap, 777 s) | 14 | 20.8 | 24.8 | 1,317 | 329,604 | 393 | 5.5 |

- **The pass whole** read 469.7 GB at 5.8 MB/s over 1,342 min.
  - The 6 h between the two cycles read 131.2 GB at 6.0 MB/s. It holds
    Monday's backup slot (149.5 MB/s at 11:34Z) and the swap max, 764 MB at
    11:32:22Z.
  - The donations span read 96.1 GB, at 3.6 MB/s.
  - The stats span read 191.3 GB, at 7.0 MB/s. The weekly refresh is 41.3 GB
    of it.
- **14 min at ≥ 90 %** (7 samples) fell in the pass, none at ≤ 12 MB/s:
  - 06:40Z Mon (94.3 %, 33.1 MB/s, just after the ramp's end);
  - 11:34Z (94.3 %, 149.5 MB/s, the backup);
  - 21:12Z (100 %, 29.5 MB/s, Monday's nightly);
  - 00:56, 01:00, 01:04 and 01:06Z Tue (the weekly refresh).
- **MemAvailable min** was 235 MB, at 00:50:22Z Tue. **load1 max** was 3.01.

**The 32 windows.**

- **MB read** is the ring's `disk_all_read_bytes` deltas, pro-rated where an
  interval straddles a window's edge. So a window's MB/s is the average rate
  of the 2-min intervals it sits in, and not its own rate.
- **The span** is the `data_sync_log` row's `started_at → completed_at`.
  **Unit s** is the unit's own `seconds`.
- **MB written ≈** is `disk_all_written_bytes`, pro-rated the same way.
- **Rows** is what the window returned (its set size; see FIX-1441 below).

The donations windows (16/16 before the stats pass):

| # | unit | span (Z) | span s | unit s | rows | MB read (all disks) | MB/s | MB written ≈ | min ≥ 90 % | swap-in MB |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | donations window 1/16 | 11-30 12:53:00 → 12:53:50 | 50.4 | 37.6 | 34,047 | 1,014 | 20.1 | 76 | 0 | 38 |
| 2 | donations window 2/16 | 11-30 13:21:00 → 13:21:37 | 37.2 | 36.6 | 32,069 | 381 | 10.2 | 75 | 0 | 25 |
| 3 | donations window 3/16 | 11-30 13:49:00 → 13:49:37 | 37.7 | 37.1 | 33,535 | 444 | 11.8 | 49 | 0 | 22 |
| 4 | donations window 4/16 | 11-30 14:17:00 → 14:17:41 | 40.7 | 40.1 | 33,001 | 556 | 13.6 | 72 | 0 | 31 |
| 5 | donations window 5/16 | 11-30 14:47:00 → 14:47:38 | 38.8 | 38.3 | 31,629 | 396 | 10.2 | 72 | 0 | 35 |
| 6 | donations window 6/16 | 11-30 15:17:00 → 15:17:43 | 43 | 42.4 | 35,257 | 596 | 13.9 | 61 | 0 | 34 |
| 7 | donations window 7/16 | 11-30 15:47:00 → 15:47:43 | 43.2 | 42.6 | 33,815 | 717 | 16.6 | 57 | 0 | 36 |
| 8 | donations window 8/16 | 11-30 16:17:00 → 16:17:37 | 37.1 | 36.7 | 31,801 | 354 | 9.5 | 58 | 0 | 29 |
| 9 | donations window 9/16 | 11-30 16:47:00 → 16:47:41 | 41.2 | 40.5 | 34,262 | 588 | 14.3 | 58 | 0 | 31 |
| 10 | donations window 10/16 | 11-30 17:17:00 → 17:17:42 | 42.5 | 42 | 35,434 | 558 | 13.1 | 66 | 0 | 36 |
| 11 | donations window 11/16 | 11-30 17:47:00 → 17:47:45 | 45.4 | 44.8 | 34,849 | 589 | 13 | 71 | 0 | 37 |
| 12 | donations window 12/16 | 11-30 18:19:00 → 18:19:35 | 35.3 | 35 | 32,319 | 337 | 9.5 | 49 | 0 | 6 |
| 13 | donations window 13/16 | 11-30 18:47:00 → 18:47:42 | 42.4 | 41.8 | 33,604 | 442 | 10.4 | 61 | 0 | 33 |
| 14 | donations window 14/16 | 11-30 19:17:00 → 19:17:49 | 49.6 | 48.9 | 36,859 | 769 | 15.5 | 107 | 0 | 59 |
| 15 | donations window 15/16 | 11-30 19:47:00 → 19:47:46 | 46.3 | 45.8 | 34,389 | 633 | 13.7 | 83 | 0 | 46 |
| 16 | donations window 16/16 | 11-30 20:17:00 → 20:17:48 | 48.8 | 46.2 | 34,180 | 851 | 17.4 | 86 | 0 | 36 |
| Σ | | | 679.8 | 656.4 | | 9,224 (9.22 GB) | 13.6 | 1,099 | 0 | |

The stats windows:

| # | unit | span (Z) | span s | unit s | rows | MB read (all disks) | MB/s | MB written ≈ | min ≥ 90 % | swap-in MB |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | stats window 1/16 | 11-30 21:19:00 → 21:19:58 | 58.6 | 35.8 | 1,590 | 2,205 | 37.6 | 117 | 0 | 27 |
| 2 | stats window 2/16 | 11-30 21:47:00 → 21:48:23 | 83.1 | 60.4 | 1,662 | 3,528 | 42.5 | 142 | 0 | 75 |
| 3 | stats window 3/16 | 11-30 22:17:00 → 22:18:04 | 64.5 | 42 | 1,612 | 2,332 | 36.1 | 65 | 0 | 46 |
| 4 | stats window 4/16 | 11-30 22:47:00 → 22:48:11 | 71.6 | 48.9 | 1,612 | 2,668 | 37.3 | 86 | 0 | 58 |
| 5 | stats window 5/16 | 11-30 23:17:00 → 23:18:07 | 67.7 | 45.2 | 1,610 | 2,672 | 39.5 | 97 | 0 | 66 |
| 6 | stats window 6/16 | 11-30 23:51:00 → 23:52:13 | 73.4 | 44.3 | 1,551 | 3,507 | 47.8 | 264 | 0 | 143 |
| 7 | stats window 7/16 | 12-01 00:21:00 → 00:22:04 | 64.3 | 41.8 | 1,653 | 2,571 | 40 | 101 | 0 | 29 |
| 8 | stats window 8/16 | 12-01 01:11:00 → 01:11:57 | 57.6 | 35.1 | 1,549 | 2,526 | 43.9 | 211 | 0 | 34 |
| 9 | stats window 9/16 | 12-01 01:39:00 → 01:39:53 | 53.7 | 31.1 | 1,639 | 1,924 | 35.8 | 58 | 0 | 26 |
| 10 | stats window 10/16 | 12-01 02:07:00 → 02:07:56 | 56.2 | 33.6 | 1,649 | 2,040 | 36.3 | 66 | 0 | 52 |
| 11 | stats window 11/16 | 12-01 02:35:00 → 02:35:56 | 55.9 | 33.3 | 1,610 | 2,216 | 39.6 | 81 | 0 | 63 |
| 12 | stats window 12/16 | 12-01 03:03:00 → 03:03:55 | 55.1 | 32.5 | 1,700 | 1,913 | 34.7 | 35 | 0 | 45 |
| 13 | stats window 13/16 | 12-01 03:31:00 → 03:31:48 | 48.7 | 25.9 | 1,639 | 1,753 | 36 | 35 | 0 | 27 |
| 14 | stats window 14/16 | 12-01 03:59:00 → 03:59:58 | 58.3 | 35.9 | 1,677 | 2,047 | 35.1 | 50 | 0 | 48 |
| 15 | stats window 15/16 | 12-01 04:27:00 → 04:27:54 | 54.8 | 32.2 | 1,689 | 1,917 | 35 | 61 | 0 | 32 |
| 16 | stats window 16/16 | 12-01 04:55:00 → 04:55:55 | 55.5 | 32.8 | 1,669 | 1,984 | 35.7 | 57 | 0 | 42 |
| Σ | | | 979.1 | 610.8 | | 37,802 (37.80 GB) | 38.6 | 1,525 | 0 | |

- **The donations windows** read 0.34–1.01 GB each, Σ 9.22 GB. That is 9.6 %
  of their 446-min span.
- **The stats windows** read 1.75–3.53 GB each, Σ 37.80 GB. That is 19.8 % of
  their 458-min span.
- **Against the vacuum** (`ec-vacuum-analyze`, 14:35Z daily: 11-29 8.8 s,
  11-30 18.4 s, 12-01 97.7 s):
  - Donations windows 1–4 ran before 11-30's vacuum, and windows 5–16
    (14:47 → 20:17Z) after it.
  - All sixteen stats windows ran between 11-30's vacuum and 12-01's, and
    after the merge had written.
  - `relallvisible` was 340,782 of 373,641 (91.2 %) at cc-333's block
    (01:03:56Z 12-01, after stats window 7). It was 373,641 of 373,641
    (100 %) at this run's block (23:44:46Z 12-01, after 12-01's vacuum).
  - No block was read between 11-30's vacuum and the stats pass.

**For reference, the next cycle's stats windows** (10:59Z 12-01). It is a
quiet cycle (56–95 rows a window) that straddles 12-01's 14:35Z vacuum:

| # | unit | span (Z) | span s | unit s | rows | MB read (all disks) | MB/s | MB written ≈ | min ≥ 90 % | swap-in MB |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | stats window 1/16 | 12-01 11:27:00 → 11:28:06 | 66.2 | 43.3 | 78 | 2,666 | 40.3 | 125 | 0 | 68 |
| 2 | stats window 2/16 | 12-01 11:57:00 → 11:58:17 | 77.5 | 55 | 71 | 3,157 | 40.7 | 105 | 0 | 55 |
| 3 | stats window 3/16 | 12-01 12:27:00 → 12:28:06 | 66.1 | 43.5 | 63 | 2,476 | 37.5 | 68 | 0 | 55 |
| 4 | stats window 4/16 | 12-01 12:57:00 → 12:58:12 | 72.6 | 50.1 | 76 | 2,821 | 38.8 | 93 | 0 | 69 |
| 5 | stats window 5/16 | 12-01 13:27:00 → 13:28:12 | 71.9 | 49.4 | 95 | 2,724 | 37.9 | 66 | 0 | 81 |
| 6 | stats window 6/16 | 12-01 13:57:00 → 13:58:05 | 65.8 | 43.3 | 67 | 2,527 | 38.4 | 61 | 0 | 39 |
| 7 | stats window 7/16 | 12-01 14:27:00 → 14:28:05 | 65 | 42.4 | 74 | 2,526 | 38.9 | 96 | 0 | 6 |
| 8 | stats window 8/16 | 12-01 14:57:00 → 14:57:17 | 17.2 | 8.7 | 83 | 206 | 12 | 22 | 0 | 12 |
| 9 | stats window 9/16 | 12-01 15:25:00 → 15:25:16 | 16.4 | 7.4 | 79 | 243 | 14.8 | 41 | 0 | 28 |
| 10 | stats window 10/16 | 12-01 15:53:00 → 15:53:14 | 14 | 6.5 | 73 | 156 | 11.1 | 22 | 0 | 12 |
| 11 | stats window 11/16 | 12-01 16:21:00 → 16:21:08 | 8.7 | 6.1 | 68 | 126 | 14.4 | 19 | 0 | 9 |
| 12 | stats window 12/16 | 12-01 16:49:00 → 16:49:12 | 12.4 | 6.4 | 87 | 112 | 9 | 14 | 0 | 12 |
| 13 | stats window 13/16 | 12-01 17:17:00 → 17:17:11 | 11.7 | 6.5 | 69 | 92 | 7.9 | 10 | 0 | 7 |
| 14 | stats window 14/16 | 12-01 17:47:00 → 17:47:15 | 15.1 | 7.2 | 56 | 145 | 9.6 | 11 | 0 | 17 |
| 15 | stats window 15/16 | 12-01 18:17:00 → 18:17:15 | 15.6 | 6.3 | 80 | 141 | 9 | 11 | 0 | 16 |
| 16 | stats window 16/16 | 12-01 18:47:00 → 18:47:13 | 13.5 | 6.7 | 69 | 106 | 7.9 | 6 | 0 | 10 |
| Σ | | | 609.8 | 388.8 | | 20,223 (20.22 GB) | 33.2 | 770 | 0 | |

- Windows 1–7 ran before the vacuum: 42.4–55.0 s, reading 2.48–3.16 GB each.
- Windows 8–16 ran after it: 6.1–8.7 s, reading 0.09–0.24 GB each.

**The gaps between `complete` closes** (B6):

| close (Z) | `cycle_started_at` | h since the close before | `next_due_at` |
|---|---|---:|---|
| 11-27 11:23:19.967 | 11-27 03:11:00 | | 11-27 17:23:19.973 |
| 11-28 01:17:25.320 | 11-27 17:27:00 | 13.90 | 11-28 07:17:25.323 |
| 11-28 15:17:19.351 | 11-28 07:21:00 | 14.00 | 11-28 21:17:19.354 |
| **11-30 06:49:08.602** | 11-29 11:25:00 | **39.53** | 11-30 12:49:08.606 |
| 12-01 04:55:55.627 (the pass) | 11-30 20:17:00 | 22.11 | 12-01 10:55:55.635 |
| 12-01 18:47:13.706 | 12-01 10:59:00 | 13.86 | 12-02 00:47:13.709 |

- Each `next_due_at` is the close + 6 h, plus 0.003–0.007 s. The pass's
  first arm came 1.9 min after its `next_due_at` (12:51:00Z Mon), and the
  next cycle's 1.1 min after (10:57:00Z Tue).
- **The 39.53 h gap** is the cycle that 11-28 15:17Z's close set due at
  21:17:19Z Sat:
  - **Saturday's hold.** Saturday's nightly and its hold held it until
    03:13Z Sun. Its sixteen donations windows then ran 03:13 → 11:25Z, the
    gated arms (external 1,212.7 s, the vote arm ungated) followed, and stats
    windows 1–15 ran 14:07 → 20:47Z.
  - **Window 16 was the one unit left.** After window 15's reap at 20:49:00Z,
    the tick never named ec-crawl. 20:49–20:59Z read `next: nightly in …`;
    from 21:03Z every tick read `live (nightly); next: …` (this run did not
    read the `excluded` column).
  - **Sunday's hold.** The first hold came at 21:37:00Z. The hold and its
    ramp ran to 06:33:48Z Mon, and window 16 ran at 06:49Z Mon.
- **`check_rollup_freshness('entity_connections_rebuild', 36)`** at 23:44Z
  12-01 read `fresh` (4.95 h).
- **The canary.** The 11-30 05:00:39Z `canary_check` run carried
  `rollup:entity_connections_rebuild` at tier `report`, severity 37.72 ("last
  complete 2026-11-28T15:17:19.350603+00:00 (37.72h ago, cadence 24h from
  override, report past 36h)"). The other seven runs since 11-28 00:00Z
  carried no such condition.

**The rows around the pass** (`dispatch_log`):

- **The crawl.** The pass had 33 arms and 33 reaps, every one `succeeded:
  CALL`, with 0 `missed`.
  - Reap-to-next-arm: p50 **26.0 min**, 24.0–46.0 min over 32 gaps. The
    46.0 is the weekly refresh at 00:23 → 01:09Z.
  - The reaped `unit_ms` sum to 1,722.2 s (28.7 min) of the pass's 16.08 h.
- **Box skips** from the ramp's end to the close: one.
  - **37141**, 01:07:00Z Tue: `box: io_saturated`, 93.4 % at 43.01 MB/s,
    streak 2, `throttle_until` null.
  - After the close there were two more: 37530, 12:09:02Z (91.5 % at 48.12,
    streak 2) and 37531, 12:11:02Z (99.7 % at 30.16, streak 3), each with
    `throttle_until` null. Both fall inside the reconcile.
  - No `box: io_throttled`, no `hold: stall`, no `closed N running row(s)`
    reap, and no arm into a standing `throttle_until` from 11-29 20:00Z (with
    cc-333's (b)) to 12-02 00:00Z.
- **Startup timeouts:** 0 over 3,489 runs, 12-01 01:00Z → the read. cc-333
  read 0 over 4,430 runs to 01:00Z, so the two tile. The postmaster start is
  unchanged (2026-11-23T02:03:20.499Z).
- **The monthly sweeps** (12-01, `by … 1 * *`):

  | job | wall s | band s |
  |---|---:|---:|
  | `donation-edge-orphan-sweep` | 188.8 | 204 |
  | `financial-entity-totals-reconcile` | **529.4** | 234 |
  | `donor-rollup-orphan-sweep` | 13.3 | 156 |
  | `donor-party-rollup-orphan-sweep` | 172.8 | 436 |
  | `entity-connection-stats-orphan-sweep` | 66.8 | 140 |

  - All five were `complete` and deleted or zeroed 0 rows.
  - The reconcile (12:03:00 → 12:11:49.7Z) read 20.3 GB at 33.7 MB/s. No
    other unit was armed while it ran.

**The records** (cc-334):

| FIX | verdict | the rows |
|---|---|---|
| 1399 | **recorded** | From the ramp's end to the close: 0 startup timeouts; 0 arms into a standing `throttle_until`; no `throttle_until` set; one box skip above 12 MB/s (01:07Z, null). |
| 1441 | **not recorded** | Conditions 1, 2 and 4 hold: no cancel, trip or `backoff_set`; 656.4 s ÷ 541.05 krows = 1.213 s/krow; stats Σ 610.8 s. Condition 3 is **NOT READ**. The window returns its set size, not its writes, and the merge's NOTICE does not reach `postgres_logs`. No counter block exists between cc-320's (11-27 03:33Z) and cc-333's (12-01 01:03Z). |
| 1423 | **missed** | the 39.53 h gap; the 11-30 05:00Z canary's `report` tier |
| 1293 | **missed** | 18 of 45 readable ticks to the close ≥ 1 s; 1 null tile (22:31:28Z 11-30); 3 `57014` renders naming `get_ec_crawl_health` (11-30 01:31:15, 03:31:29, 22:31:24Z) |
| 1385 | **missed** | the reconcile's 529.4 s against 234 s |
| 1392 | not exercised | no `box: io_throttled` skip |
| 1421 | not exercised | no `closed N running row(s)` reap |

## Wed 12-02: the crawl's rows and bodies as stored, the stats unit's seconds outside its window, the health tile by statement, swap by day (cc-356, read-only prod)

Read Thu 12-03 03:06–03:26Z (Wed 19:06–19:26 PST), behind a quiet gate (03:10:31Z:
no hold ahead, session clear, 0 startup timeouts in 30 min, the newest ten
ticks `nothing_due`). Nothing here is judged; a later prompt rules on it.

### The rows as stored (C1, 03:13:56.8Z)

**`job_registry`, the four rows** (each `deadline_rule` to the character):

| job | `deadline_rule` | priority | `exclusion_group` | gates | `yield_to` | `yield_lead_seconds` | `phase_lock` / `phase_due_at` | `budget_seconds` | `cap_mb` | `unit_call` |
|---|---|---:|---|---|---|---:|---|---:|---:|---|
| `ec-crawl` | `stale_after 25 minutes` | 2 | `ec` | `{prod_session}` | `{rule-taggers-daily, refresh-derived-mvs-daily}` | 1800 | false / null | 1800 | 64 | `CALL public.run_entity_connections_rebuild('incremental', p_max_units := 1);` |
| `fe-crawl` | `stale_after 25 minutes` | 2 | `fe-totals` | `{prod_session}` | `{rule-taggers-daily, refresh-derived-mvs-daily}` | 1800 | false / null | 1800 | 64 | `CALL public.run_fe_totals_crawl(p_max_units := 1);` |
| `ec-vacuum-analyze` | `dead_tuples > 60% of trigger + floor 24 hours` | 4 | `ec` | `{prod_session}` | `{}` | 0 | **true / 2026-12-02T14:31:00.337612Z** | null | 64 | `VACUUM (ANALYZE) public.entity_connections;` |
| `ecs-vacuum-analyze` | `dead_tuples > 60% of trigger + floor 24 hours` | 4 | `ec` | `{prod_session}` | `{}` | 0 | false / null | null | 64 | `VACUUM (ANALYZE) public.entity_connection_stats_mv;` |

All four: `runner` `pg_cron`, `idempotent_refire` true, `anchor_cadence` and
`by_window_minutes` null. `ec-crawl` `unit_shape` `resumable`, `cost_class`
`mixed`, `updated_at` 2026-11-18T04:13:01.180Z; `fe-crawl` `resumable` / `io`,
2026-10-28T01:22:54.460Z; `ec-vacuum-analyze` `bare` / `io`,
2026-10-26T00:14:11.379Z; `ecs-vacuum-analyze` `bare` / `io`,
2026-11-11T01:10:43.575Z. The registry has no column named `group`; the
grouping column is `exclusion_group`.

**`pipeline_state`:**

- **`ec_crawl`** (`updated_at` 2026-12-03T00:19:15.533582Z), every key but the
  ring: `cadence_minutes` 15, `min_cycle_interval_minutes` 360,
  `unit_budget_seconds` 1800, `backoff_hours` 2, `backoff_multiple` 2.0,
  `backoff_abs_seconds` 1500, `backoff_min_rows` 1000, `backoff_min_samples` 5,
  `backoff_until` 2026-11-24T11:01:31.617994Z, `blackout` `[]`, `yield_to`
  `[]`, `skips` `{backoff 206, blackout 527, peer_due 28, peer_running 25,
  cycle_cooldown 2345, last_skip_at 2026-11-24T09:29:00.272949Z,
  last_skip_reason backoff}`. `recent_units`: 50 entries, 2026-12-02T01:19:31Z
  → 2026-12-03T00:19:15Z (the last: stats window 16/16, 6.7 s, 94 rows, `ok`).
- **`fe_crawl`** (`updated_at` 2026-12-03T02:47:00.260Z): `cadence_minutes` 30,
  `unit_budget_seconds` 1800, `chunk_ids` 500, `slice_rows` 50000, the same
  five backoff keys (`backoff_until` 2026-11-23T07:27:35.20127Z), `blackout`
  `[]`, `yield_to` `[]`, `skips` `{backoff 111, peer_backoff 82, peer_due 9,
  peer_running 21, last_skip_at 2026-11-24T09:27:00.227Z, last_skip_reason
  peer_backoff}`; no `min_cycle_interval_minutes`. `recent_units`: 50 entries,
  each `slice -> 2026-11-29T22:56:15.995913Z`, 0 rows, 0.0 s.
- **`entity_connections_rebuild_budget`: no row.** The procedure falls back to
  `c_budget_default`, 5 h (lines 1915–1919 of `20261023000000`).

### The bodies (C2, prod beside the clone)

| routine | kind | prod `md5(prosrc)` | clone | `proconfig` | newest file that creates it |
|---|---|---|---|---|---|
| `run_entity_connections_rebuild` | p | `3315486c187ce91ae80a33837b72dbc8` | = | — | `20261023000000_fix1336_n2_…` |
| `rebuild_ec_donations_incr_window` | f | `419d941075843c7e0b8f3eab72b95e49` | = | — | `20261122000000_fix1441_…` |
| `rebuild_entity_connection_stats_window` | f | `0c60c85fd0cc2b83086f8b77b112b9b1` | = | `search_path=public, pg_catalog`, `work_mem=64MB` | `20261122002000_fix1443_…` |
| `rebuild_entity_connections_contracts` | f | `cfbbd4d1b38be4529947a5646111d55a` | = | — | `20261122001000_fix1439_…` |
| `rebuild_entity_connections_external` | f | `aa1f9f3a557baeeb51ad251c967733d7` | = | — | `20260523000000_…` (CREATE); `20260913000000_fix1128_…` touches it |
| `ec_arm_source_fingerprint` | f | `8944e710e708faaaa9c5fce6ac9e8815` | = | `search_path=public, pg_catalog` | `20260828040000_fix1117b_…` |
| `ec_crawl_record_unit` | f | `24bd78e9bd95e3e850ceb390d83119f7` | = | `search_path=public, pg_catalog` | `20260828020000_fix1031_969_…` |
| `crawl_gate` | f | `9c1c1efbb53d3a20dc1c98730470e956` | = | `search_path=public, pg_catalog` | `20261004075000_fix1124_…` |
| `get_ec_crawl_health` | f | `0365316a209dd5b5db80f81e9364b2b0` | = | `search_path=public, cron, pg_temp` | `20261111005000_fix1293_…` |
| `enforce_ec_window_budget` | f | `117e63c5377cc29eb457d89d81cce129` | = | `search_path=public, pg_catalog` | `20261202000000_fix1425_…` |
| `enforce_cron_job_budgets` | f | `6d3651f436a803e7dffb1a2e128f4228` | = | `search_path=public, pg_catalog` | `20261202000000_fix1425_…` |

Every md5 is the one cc-356's prompt listed. For the four it did not list
(`rebuild_entity_connections_external`, `ec_arm_source_fingerprint`,
`ec_crawl_record_unit`, `crawl_gate`), prod equals the clone.

### The stats unit's seconds outside its window (C3)

**What a crawl unit runs outside its window** (the procedure, A4). From the
running row's INSERT to the terminal UPDATE, every unit runs: the startup
reconcile's `pg_class.reloptions` read and a COMMIT; the donations arm (skipped
when banked); the `FOREACH` over the ten generic arms (each `CONTINUE`s when
banked); the stats arm; the cycle bookkeeping, the in-flight key's DELETE, the
terminal UPDATE and, on a close, the `next_due_at` UPDATE. Before the INSERT
it runs `pg_try_advisory_lock`, `prod_session_state()`, `ec_crawl_gate()` and
`fec_bulk_interlock_state()`.

- **A stats unit, outside `rebuild_entity_connection_stats_window(v_lo, v_hi)`**
  (lines 2623–2844): `ec_arm_source_fingerprint('entity_connection_stats_windows')`
  — **`SELECT count(*), max(derived_at) FROM public.entity_connections`**, on
  every unit, before the window; the stored fingerprint's `pipeline_state`
  read; the `entity_connection_stats_progress` read; the per-window progress
  INSERT and its COMMIT (inside the measured window seconds); then
  `ec_crawl_record_unit(...)` and its COMMIT.
- **A donations unit, outside `rebuild_ec_donations_incr_window(...)`**
  (lines 1999–2250): `rebuild_ec_donations_incr_prepare()` (free on resume:
  it returns the open cycle's target), one `pipeline_state` read per window to
  skip the banked ones, the in-flight key's INSERT and COMMIT, then
  `ec_crawl_record_unit(...)` and its COMMIT. No fingerprint: the unit cap
  exits the `FOREACH` and skips the stats arm.

**The two 12-02 cycles, unit by unit.** Window = the unit's own `seconds`;
row = `completed_at − started_at`; reaped = the reap's `unit_ms`.

| cycle | unit started | unit | window s | row s | reaped s | reaped − window |
|---|---|---|---:|---:|---:|---:|
| 1 | 12-02 00:51Z | votes | 5.2 | 10.8 | 10.852 | 5.7 |
| 1 | 12-02 01:19Z | cosponsors (+gated probes 4.1 s) | 30.3 | 39.7 | 39.671 | 9.4 |
| 1 | 12-02 01:47Z | stats 1/16 | 11.8 | 27.7 | 27.726 | 15.9 |
| 1 | 12-02 02:21Z | stats 2/16 | 12.3 | 26.4 | 26.446 | 14.1 |
| 1 | 12-02 02:49Z | stats 3/16 | 9.2 | 23.4 | 23.448 | 14.2 |
| 1 | 12-02 03:19Z | stats 4/16 | 9.5 | 17.6 | 17.625 | 8.1 |
| 1 | 12-02 03:47Z | stats 5/16 | 9.4 | 22.5 | 22.472 | 13.1 |
| 1 | 12-02 04:17Z | stats 6/16 | 8.5 | 25.5 | 25.496 | 17.0 |
| 1 | 12-02 04:47Z | stats 7/16 | 8.9 | 20.5 | 20.470 | 11.6 |
| 1 | 12-02 05:17Z | stats 8/16 | 9.7 | 24.2 | 24.186 | 14.5 |
| 1 | 12-02 06:41Z | stats 9/16 | 8.8 | 17.8 | 17.831 | 9.0 |
| 1 | 12-02 07:09Z | stats 10/16 | 7.5 | 20.0 | 20.011 | 12.5 |
| 1 | 12-02 07:37Z | stats 11/16 | 6.7 | 21.1 | 21.155 | 14.5 |
| 1 | 12-02 08:05Z | stats 12/16 | 6.4 | 21.4 | 21.453 | 15.1 |
| 1 | 12-02 08:33Z | stats 13/16 | 6.4 | 20.4 | 20.386 | 14.0 |
| 1 | 12-02 09:01Z | stats 14/16 | 9.6 | 35.0 | 35.063 | 25.5 |
| 1 | 12-02 09:29Z | stats 15/16 | 6.6 | 19.0 | 19.016 | 12.4 |
| 1 | 12-02 09:57Z | stats 16/16 | 6.3 | 19.1 | 19.089 | 12.8 |
| 2 | 12-02 16:01Z | votes | 12.9 | 16.0 | 16.228 | 3.3 |
| 2 | 12-02 16:29Z | cosponsors (+gated probes 4.0 s) | 46.7 | 57.6 | 57.601 | 10.9 |
| 2 | 12-02 16:57Z | stats 1/16 | 12.4 | 24.0 | 24.042 | 11.6 |
| 2 | 12-02 17:25Z | stats 2/16 | 10.8 | 20.3 | 20.268 | 9.5 |
| 2 | 12-02 17:53Z | stats 3/16 | 10.0 | 19.0 | 19.061 | 9.1 |
| 2 | 12-02 18:21Z | stats 4/16 | 9.2 | 20.2 | 20.234 | 11.0 |
| 2 | 12-02 18:49Z | stats 5/16 | 8.3 | 19.0 | 19.035 | 10.7 |
| 2 | 12-02 19:17Z | stats 6/16 | 8.6 | 19.5 | 19.539 | 10.9 |
| 2 | 12-02 19:47Z | stats 7/16 | 9.3 | 20.7 | 20.767 | 11.5 |
| 2 | 12-02 20:17Z | stats 8/16 | 9.5 | 20.9 | 20.886 | 11.4 |
| 2 | 12-02 20:47Z | stats 9/16 | 9.1 | 21.9 | 21.925 | 12.8 |
| 2 | 12-02 21:21Z | stats 10/16 | 7.7 | 19.6 | 19.593 | 11.9 |
| 2 | 12-02 21:49Z | stats 11/16 | 6.7 | 15.3 | 15.271 | 8.6 |
| 2 | 12-02 22:17Z | stats 12/16 | 6.3 | 19.1 | 19.089 | 12.8 |
| 2 | 12-02 22:47Z | stats 13/16 | 6.0 | 15.7 | 15.714 | 9.7 |
| 2 | 12-02 23:17Z | stats 14/16 | 6.4 | 17.9 | 17.946 | 11.5 |
| 2 | 12-02 23:51Z | stats 15/16 | 6.4 | 13.9 | 13.921 | 7.5 |
| 2 | 12-03 00:19Z | stats 16/16 | 6.7 | 15.4 | 15.464 | 8.8 |

| cycle | opened (Z) | closed (Z) | stats Σ window | Σ reaped | Σ outside | per stats unit | closing row's `arm_timings` | `gated_arms` | `next_due_at` |
|---|---|---|---:|---:|---:|---:|---|---|---|
| 1 | 12-02 00:51:00.140 | 09:57:19.17 | 137.6 | 361.9 | 224.3 | 14.0 | `{entity_connection_stats_windows: 19}` (window 6.3, row 19.1) | `[]` | 2026-12-02T15:57:19.173687Z |
| 2 | 12-02 16:01:00.223 | 12-03 00:19:15.56 | 133.4 | 302.8 | 169.4 | 10.6 | `{entity_connection_stats_windows: 15}` (window 6.7, row 15.4) | `[]` | 2026-12-03T06:19:15.564391Z |

- The stats arm's `arm_timings` entry starts at `v_arm_started`, before the
  fingerprint, and ends after the window loop's unit record. On both closing
  rows it holds all but ≤ 1 s of the row's seconds (19 of 19.1; 15 of 15.4,
  rounded to the second). The window holds 6.3 and 6.7 of them.
- So the 12.7 s and 8.3 s outside the window on those two units are the
  fingerprint's `count(*), max(derived_at)` over `entity_connections`
  (11,147,305 live rows at 03:13Z), its `pipeline_state` reads and the unit
  record. The record also runs in a donations unit, where cc-334 measured
  1.5 s a unit outside the window in all.
- Cycle 1 ran entirely before 12-02's 14:35Z vacuum and cycle 2 entirely after
  it. The windows were 6.3–12.3 s and 6.0–12.4 s. cc-334's 12-01 split
  (42.4–55.0 s before, 6.1–8.7 s after) did not recur.

### The health tile by statement (C4)

`get_ec_crawl_health()` (md5 `0365316a…`) holds **ten** SQL statements. Each
ran once as a stand-alone `EXPLAIN (ANALYZE, BUFFERS)`
(`scripts/fix1293-read-ec-crawl-health-statements.sql`) at 03:15:12–03:15:16Z,
then the two most expensive again at 03:25:20Z (10 min 5 s after S9's first read).

| # | statement | first read ms | shared hit / read | node that owns the time | second read |
|---|---|---:|---|---|---|
| S1 | `pipeline_state` `ec_crawl` | 0.056 | 2 / 0 | Index Scan on the pkey | |
| S2 | `pipeline_state` cursor | 0.053 | 1 / 0 | Index Scan on the pkey (0 rows: no cycle open) | |
| S3 | `pipeline_state` donations watermark | 0.065 | 2 / 0 | Index Scan on the pkey | |
| S4 | `pipeline_state` donations cycle | 0.049 | 2 / 0 | Index Scan on the pkey | |
| S5 | firings: arms 7 d + each arm's first reap | 3.446 | 3,105 / 0 | `Index Scan using dispatch_log_armed_jobid_idx on dispatch_log a` — 177 kept, 2,362 removed by the `job` / `decision` / `ticked_at` filter, 2,403 buffers, 2.39 ms | |
| S6 | `units_run`: arms with a units-bearing row | 3.756 | 3,113 / 0 | the same driving scan (2,403 buffers, 1.96 ms); 177 probes of `idx_data_sync_log_pipeline` (710 buffers) | 4.069 ms, 3,114 / 0; the driving scan 2.65 ms, 2,404 buffers |
| S7 | `units_all_7d` | 0.722 | 175 / 0 | Index Scan on `idx_data_sync_log_pipeline` (177 rows) | |
| S8 | `backoff_7d` (the 50-entry ring) | 0.289 | 29 / 0 | Function Scan on `jsonb_array_elements` (16 rows kept) | |
| S9 | `cycles_last5`: 30 d of units-bearing rows | 4.189 | 686 / 0 | `Index Scan using idx_data_sync_log_pipeline on data_sync_log` — 717 rows, 683 buffers, 3.19 ms, each row's `jsonb_array_length(metadata->'units')` | 5.008 ms, 685 / 0; the same scan 3.36 ms over 716 rows |
| S10 | `last_cycle_closed_at` | 0.061 | 4 / 0 | `Limit` → Index Scan on `idx_data_sync_log_pipeline` (InitPlan, 1 row) | |

Σ 12.7 ms and 7,119 buffers, every one a hit (cc-267's whole call after its
fix: 10.8 ms, 4,197 buffers, all hits).

**`pg_stat_statements`** (the PostgREST `pgrst_source` entry, 03:25:21.327Z):
calls **1,721**, `total_exec_time` **2,104,890.9 ms**, `mean_exec_time`
1,223.06 ms, `max_exec_time` 7,921.6 ms.
Against cc-334's block (2026-12-01T23:43:39.017Z: 1,668 / 2,021,100.6 ms): **+53 calls,
+83,790.3 ms, a mean of 1,580.95 ms a call** over the 27.7 h between them.

**`status_snapshot`** from 2026-12-01T04:31:16Z: the table's first tick is
**06:31:20Z 12-01** (it keeps about 45 h), so the read is 90 ticks, 06:31:20Z
12-01 → 03:01:27Z 12-03. **42 read `ec_crawl_health` ≥ 1,000 ms**
(`section_times`); p50 693 ms; max **13,794 ms**; **3 null tiles**: 13:01:32Z
12-01 (11,558 ms), **01:01:35Z 12-03 (13,794 ms)** and **01:31:22Z 12-03
(11,040 ms)**; 0 `error` tiles. The null test is cc-334's. pgss's max
(7,921.6 ms) is below each null tile's milliseconds. pgss counts only
statements that completed, so a call that ended in an error is not among its
1,721.

The ten statements' own plans sum to about 13 ms, all hits, on both reads. The
tile's ticks read a p50 of 693 ms and the pgss mean is 1.2–1.6 s a call. So
the time those calls spend is not in these plans as they run on a quiet box.
These reads do not show where it goes.

### Swap by day (A1; the bank `ring-20261203T0306Z.json`, outside the repo)

900 samples, 2026-12-01T21:08:22Z → 2026-12-03T03:06:22Z (`read_at`
03:07:02.697Z). It tiles with cc-334's bank: 75 shared samples, every counter
and swap reading identical; max gap 2.0 min; 0 counter resets.

| UTC day (in the bank) | samples | swap max MB (at) | swap min MB (at) | MemAvailable min MB (at) | min at `io_time` ≥ 90 % |
|---|---:|---|---|---|---:|
| 12-01 (21:08Z →) | 86 | 512 (23:02Z) | 396 (23:46Z) | 319 (21:12Z) | 2 (21:14Z, 99.4 %) |
| 12-02 | 720 | **878 (11:30Z)** | 357 (09:10Z) | 256 (02:02Z) | 4 (06:36Z 97.7 %; 21:14Z 100 %) |
| 12-03 (→ 03:06Z) | 94 | 582 (03:02Z) | 370 (02:12Z) | 276 (00:02Z) | 0 |

**The backup window, 12-02** (the only one in the bank): swap **487 MB at
11:14Z**, then 481–566 to 11:24Z, 551 at 11:26Z (`io_time` 41 %), 759 at
11:28Z (79 %), **878 at 11:30Z** (68 %, swap-out 1,062 pages/s), 497 at 11:32Z;
516–609 to 12:00Z; **534 MB at 12:30Z**. It added 391 MB at its peak and 47 MB
net by 12:30Z. Then 743 at 12:32Z, 609–738 to 13:30Z, and 432 at 13:34Z.

**The receipts files' "swap in use max", by nominal day**, each read from its
file's memory-series line, beside the same files' "latest memory reading":

| file | swap in use max MB | latest reading's swap MB |
|---|---:|---:|
| 2026-11-25 | 657 | 426 |
| 2026-11-26 | 695 | 563 |
| 2026-11-27 | 712 | 425 |
| 2026-11-28 | 619 | 485 |
| 2026-11-29 | 844 | 457 |
| 2026-11-30 | 745 | 430 |
| 2026-12-01 | 764 | 484 |
| 2026-12-02 | 832 | 539 |
| 2026-12-03 | 878 | 507 |

The 12-03 file's 878 MB is the bank's 11:30:22Z sample.

### Who holds the box's memory (C8, beside the 10-26 census)

| | 10-26 (34.5 h up, `shared_buffers` 256 MB) | 12-03 03:16Z (241.2 h up, 128 MB) |
|---|---:|---:|
| `MemAvailable` MiB | 356.6 | 394.3 |
| `AnonPages` (resident private) MiB | 208.6 | 190.1 |
| `Shmem` (resident shared) MiB | 115.2 | 107.5 |
| page cache (`Active_file` + `Inactive_file`) MiB | 352.9 (131.7 + 221.2) | 384.0 (287.8 + 96.2) |
| `Slab` MiB | 85.6 (35.2 + 50.3) | 85.0 (33.1 + 51.9) |
| swap in use MiB | 430.9 | 492.9 |
| `SwapCached` MiB | 81.1 | 68.2 |
| `Committed_AS` / `CommitLimit` MiB | 1,798.1 / 1,476.1 (1.22×) | 2,135.2 / 1,476.1 (1.45×) |
| backends alive over 1 h | 10 | **11** |

The scrape: one, 03:16:37.727Z, HTTP 200, 357 ms. The backends (03:16Z, 20
in all): the five auxiliaries, the pg_cron launcher, the pg_net 0.20.0 worker
and the logical replication launcher at 241.22 h; `postgres_exporter` 241.22 h;
PostgREST's `LISTEN` backend 241.21 h; and **one idle `supabase_admin` client
backend with no `application_name`, 188.27 h old**, which the census did not
have. The rest are under an hour: 6 PostgREST pool backends (< 1 min), the
Supavisor pair and one `supabase_auth_admin` backend.

**The records** (cc-356):

| FIX | verdict | the rows |
|---|---|---|
| 1439 | **not exercised** | 14 contracts units since 2026-11-25T01:00Z, every one `(gated)` (0.6–2.3 s; 11-25 07:09Z → 12-02 16:29Z); none ran on `cfbbd4d1…`. The arm's fingerprint is `n=5008485;t=2026-11-18 04:47:25.428754+00`, stored and live alike. irs990 ran 11-24 15:00Z and 12-01 15:01Z, both `complete` with 0 inserted and 0 updated. |
| 1416 | **recorded** (the owed line; it moves no count) | `ec-vacuum-analyze` armed 14:33:00.6Z 11-25 on its floor and was reaped `succeeded: VACUUM` 14:37:00Z (14,987 ms); `votes` `n_dead_tup` 1,932 against its 55,703 trigger; the 12-01 audit's three orphan rows 0 / 0 / 0; 0 rows of the 136 stubs in `entity_connection_stats_mv` and 0 in `proposal_trending_24h` |
