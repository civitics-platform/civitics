# The startup-timeout census — does the template's 3 h row earn its place? (cc-387, read-only prod)

Read 2026-12-10 01:05–01:10Z on prod: three read-only statements through
`node scripts/db-query.mjs --prod` (S1, S3 and S4, below), plus the off-box
ring banks in `../Claude/civitics/ring/` (outside the repo). No write, no
`--call`.

**Verdict: `keep, narrowed`.** With today's bodies, class P's code gate would
have opened inside 3 of the 5 throttle-shaped episodes. Each time, the
dispatcher armed heavy units into that opening. The longest open stretch was
19 minutes (11-09, 09:33–09:51Z). The smallest rule that closes every open
minute found is **3 or more `job startup timeout`s on any job in the last
60 minutes**. Over 11-01 → 12-10 it holds a class-P push for 31.2 h. The 3 h
row held it for 62.1 h, and today's class-P (d) alone for 20.2 h. Nothing is
changed here (W4). The template's and the STOP tables' rewrite is a later
prompt, and the call is Craig's.

## The row and the gate, as they stand

**The row** (`docs/cc/PROMPT_TEMPLATE.md` (d′)): "a `job startup timeout` on
any job, OR a box-health ring sample with load1 > 8, within the last 3 h → no
push / no op". It sits in every class-P and class-B STOP table.

**The gate** (`prod_op_gate`, md5 `70a799ab3df2484fc424fe2762ffa797` on prod,
body in `supabase/migrations/20261111003000_fix1392_io_hold_survives_stale_mirror.sql`).
Its (d) is the same for both classes except where the class is named:

- **Startup timeouts by class.** `c_st_window_b CONSTANT interval := interval '3 hours';`
  `c_st_window_p CONSTANT interval := interval '10 minutes';` Any `failed`
  row whose `return_message ILIKE '%startup timeout%'` and whose
  `start_time > p_now - v_st_window` blocks `d:startup_timeout`, with
  `retry_after` at the latest + the window. **So class B already holds 3 h in
  code. The row adds nothing to class B.**
- **Both `*/2` watchdogs** (today `derived-mvs-unit-watchdog` jobid 40 and
  `cron-job-budget-watchdog` jobid 44): fewer than 28 runs in 60 min, or a max
  wall over 1.0 s in the last 10 min, blocks. A running budgeted job past its
  `budget_seconds` blocks too.
- **The mirror's `io:` keys** (`pipeline_state.box_health_mem`):
  `io_throttle_until > p_now` blocks at any mirror age. A fresh mirror
  (≤ 180 s) with `io_busy_streak >= platform_dials.io_samples` blocks for
  10 min.
- **Class P only:** `box_is_saturated(p_now := p_now, p_include_watchdog_wall := false)`
  (md5 `b05961ca6d1cf7e56874071bfe334da1`). A saturated reason other than the
  two `io_` ones blocks `d:box_<reason>`. In order: `stale` (the probe's
  `box_health.at` older than 180 s); `fork_failures` (its
  `startup_timeouts_10m` ≥ 3); `memory` (a fresh mirror with swap ≥
  `swap_ceiling_mb` 1018); then `io_throttled` / `io_saturated`.
- **Today's dials:** `io_samples` **2** (not the body's DEFAULT 3),
  `io_time_pct_ceiling` 90, `io_mbps_floor` 12, `io_throttle_hold_min` 60,
  `swap_ceiling_mb` 1018.

W2's sentence ("over 10 minutes since the last timeout, no `io:` key in
force, and the box not saturated") leaves out the watchdog and budget rows.
The census reports both: **W2 as written**, and **the whole (d)** (W2 plus
the watchdog and budget rows). Where they differ, both numbers are given.

## What prod holds (Phase 0, read 3)

| source | reaches back to | why |
|---|---|---|
| `cron.job_run_details` | 42 days, so about 10-29 (the oldest row, runid 14355, has a NULL `start_time`). From 11-01: 144,430 runs, 3,676–3,721 a day | `cron-job-run-details-retention` (jobid 54, `51 1 * * *`) deletes `start_time < now() - 42 days` |
| `dispatch_log` | 2026-11-25 01:59:00Z (id 32272) | the tick deletes rows older than 14 days (`c_retention`) |
| the box-health mirror | **no history**. `record_box_health_mem` upserts one row, `pipeline_state.box_health_mem`. No table in `public` stores its samples | — |
| the probe's stamp | **no history**. `record_box_health` upserts `pipeline_state.box_health`. Its history is the probe's own runs in `cron.job_run_details` | — |
| the off-box ring, banked | 2026-11-19 18:44Z → 12-10 01:00Z, 13,061 samples. Between banks: holes 11-27 03:26–13:46Z, 11-29 08:28–18:54Z, 12-03 03:06–21:56Z, 12-05 03:54–12:48Z, 12-06 18:46–19:54Z | 20 banks, the first written 11-21 |

So the census covers 11-01 → 12-10 01:07Z whole (the STOP row on
`cron.job_run_details` reaching back past 11-21 does not fire). Only one
throttle-shaped episode (11-22/23) falls inside a ring bank, and none falls
inside `dispatch_log`. For 11-09 and 11-16, the dispatcher's own box readings
survive only as the 15-minute tables in cc-266's and cc-286's audits. 3b reads
those.

## How the replay works

Each minute is judged at its `:30` second (`replay.cjs`, outside the repo; the
rules are below).

- **Startup timeout, 10 min:** a timeout row with `start_time` in
  `(t − 10 min, t]`.
- **`stale`:** no `succeeded` `box-health-probe` run with `end_time ≤ t` and
  `start_time ≥ t − 180 s`. The stamp is the function's `clock_timestamp()`
  at its start, and it is visible from the run's commit.
- **`fork_failures`:** at the visible stamp `s`, the count of timeouts in
  `(s − 10 min, s]` is ≥ 3.
- **`memory`, `io_throttled`, `io_saturated`:** replayed from the ring, sample
  by sample, as `record_box_health_mem` computes the streak and the hold, on
  today's dials. **Only inside a bank's span.** A hole inside a bank is the
  route not writing, so the mirror is stale there too. A minute whose other
  parts pass but which no bank covers is **not replayable** and counts
  nothing.
- **Watchdogs and budget:** from the two watchdogs' and the budgeted jobs'
  rows (S4).
- **Caveat: the ring stands in for the mirror.** The route writes the ring
  first and the mirror second. If a mirror write failed inside a throttle,
  the real gate saw no streak or hold where the replay sees one. So the replay
  can only **under**-count open minutes.

## 3a — the shapes first

Every run of `job startup timeout` rows with no gap over 60 min between
neighbours (W1), 11-01 00:00Z → 12-10 01:07Z: **16 episodes, 1,154 rows**.
Throttle-shaped means ≥ 15 rows in the first 15 min, or a ring sample inside
it at `io_time_pct` ≥ 90 with all-disk ≤ 12 MB/s. Jobs: `probe` =
`box-health-probe`, `tick` = `dispatcher-tick`, `unit-wd` / `budget-wd` = the
two `*/2` watchdogs. `jobid 1690` and `jobid 2934` are one-shot jobs no longer
in `cron.job`.

| # | first (Z) | last (Z) | rows | in first 15 min | jobs | longest clean gap | minute of hour | ring / mirror | shape |
|---:|---|---|---:|---:|---|---:|---|---|---|
| 1 | 11-01 02:01 | 11-01 02:01 | 2 | 2 | probe 1, tick 1 | 0 min | :01 ×2 | none (no bank) | other |
| 2 | 11-02 03:56 | 11-02 08:02 | 270 | 29 | probe 95, unit-wd 59, tick 58, budget-wd 57, vm-probe-pre-ec 1 | 28.8 min | 56 minutes; most :08 ×11 | none (no bank) | **throttle** (≥15 in first 15 min) |
| 3 | 11-09 05:03 | 11-09 11:01 | 306 | 20 | probe 113, unit-wd 67, tick 63, budget-wd 62, jobid 1690 1 | 54 min | 58 minutes; most :56 ×15 | none (no bank) | **throttle** (≥15 in first 15 min) |
| 4 | 11-09 13:54 | 11-09 14:35 | 12 | 3 | probe 5, budget-wd 3, unit-wd 3, tick 1 | 20 min | 5 minutes; most :14 ×3 | none (no bank) | other |
| 5 | 11-09 18:53 | 11-09 19:24 | 9 | 1 | probe 4, budget-wd 2, unit-wd 2, tick 1 | 25 min | 4 minutes; most :18 ×3 | none (no bank) | other |
| 6 | 11-12 06:02 | 11-12 06:02 | 3 | 3 | budget-wd 1, probe 1, unit-wd 1 | 0 min | :02 ×3 | none (no bank) | other |
| 7 | 11-14 06:32 | 11-14 06:32 | 3 | 3 | budget-wd 1, probe 1, unit-wd 1 | 0 min | :32 ×3 | none (no bank) | other |
| 8 | 11-16 00:04 | 11-16 03:03 | 176 | 7 | probe 65, unit-wd 40, budget-wd 35, tick 35, vm-probe-pre-fr 1 | 16 min | 49 minutes; most :00 ×9 | none (no bank) | other |
| 9 | 11-16 06:14 | 11-16 06:14 | 3 | 3 | budget-wd 1, probe 1, unit-wd 1 | 0 min | :14 ×3 | none (no bank) | other |
| 10 | 11-16 07:32 | 11-16 10:04 | 171 | 29 | probe 70, tick 35, unit-wd 34, budget-wd 32 | 22 min | 51 minutes; most :34 ×9 | none (no bank) | **throttle** (≥15 in first 15 min) |
| 11 | 11-16 12:33 | 11-16 14:02 | 64 | 15 | probe 26, budget-wd 13, unit-wd 13, tick 12 | 16 min | 22 minutes; most :02 ×6 | none (no bank) | **throttle** (≥15 in first 15 min) |
| 12 | 11-22 23:32 | 11-23 02:05 | 127 | 3 | probe 46, tick 32, unit-wd 24, budget-wd 23, jobid 2934 1, cron-job-run-details-retention 1 | 23 min | 40 minutes; most :05 ×7 | ring 37 of 77, 3 at io ≥ 90 & all ≤ 12 | **throttle** (ring 3 sample(s) io≥90 & all≤12) |
| 13 | 12-09 03:01 | 12-09 03:01 | 2 | 2 | probe 1, tick 1 | 0 min | :01 ×2 | ring, 2 samples within ±2 min | other |
| 14 | 12-09 04:01 | 12-09 04:01 | 2 | 2 | probe 1, tick 1 | 0 min | :01 ×2 | ring, 2 samples within ±2 min | other |
| 15 | 12-09 21:31 | 12-09 21:31 | 2 | 2 | probe 1, tick 1 | 0 min | :31 ×2 | ring, 2 samples within ±2 min | other |
| 16 | 12-10 00:01 | 12-10 00:01 | 2 | 2 | probe 1, tick 1 | 0 min | :01 ×2 | ring, 2 samples within ±2 min | other |

**The causes of the eleven not throttle-shaped episodes, where one is known:**

- **#1, #13, #14, #15, #16: a status-half pair** (FIX-1411). The probe and the
  tick each time out once, at `:01` or `:31`. #13–#16 each sit inside a status
  run that crossed the boundary (cc-385, and "The ticks after the revert
  (cc-387)" in `2026-12-09-fix1411-hourly-status-evidence.md`). #1 (11-01) has
  the same shape, but `status_snapshot` keeps rows only from 12-08 06:31Z, so
  it is not confirmed.
- **#4 and #5: 11-09's tail.** cc-266's table puts #4 (13:54–14:35Z) inside
  the second hold of that day (set 14:23Z, busy ≥ 90 % at 4.8–7.0 MB/s from
  14:18Z). That makes #4 throttle-shaped by the audit's figures, though not
  by W1's own sources (no ring bank). #5's cause is not read.
- **#8: the 11-15 drop night's post-landing stall.** The landing ran
  21:09–23:24Z Sun. cc-286's table reads busy ≥ 90 % at 8.1–10.5 MB/s at
  02:38–02:42Z, with a hold set at 02:38:27Z. So it is throttle-shaped by the
  audit's figures. W1's first-15-minute count (7) misses it.
- **#6, #7, #9: three rows each**, the probe and both watchdogs at one even
  minute. #9 (11-16 06:14Z) sits inside cc-286's 06:00–06:18Z busy samples,
  with a hold set at 06:12:25Z. #6 (06:02Z) and #7 (06:32Z) are 2 minutes past
  the 06:00 and 06:30 daily slots. Their cause is not read.

Big episodes spread over 22–58 distinct minutes of the hour. The pairs fall
on `:01` / `:31`, and the triples on even minutes.

## 3b — the replay, per throttle-shaped episode

"Open" is W2: over 10 min since the last timeout, no `io:` key in force, the
box not saturated. "Whole (d)" adds the watchdog and budget rows.

| # | episode | minutes | W2: open / closed / not replayable | whole (d): open / not replayable | the longest open stretch | what answered |
|---:|---|---:|---|---|---|---|
| 2 | 11-02 03:56 → 08:02Z | 247 | 0 / 212 / 35 | 0 / 29 | **cannot be read on today's bodies** (not-replayable run: 19 min from 05:49Z; 16 on the whole (d)) | the probe's runs only. No bank, no `dispatch_log`, and the mirror had no `io:` keys before the 11-03 sampler |
| 3 | 11-09 05:03 → 11:01Z | 359 | replay 0 / 295 / 64; **cc-266: open 09:33–09:51Z** | replay 0 / 42; **cc-266: open 09:33–09:41Z** | **19 min (W2), 9 min (whole (d))**, 35–53 min after the 08:58Z timeout | the probe's runs, then cc-266's `dispatch_log` table, re-judged on today's rules |
| 10 | 11-16 07:32 → 10:04Z | 153 | replay 0 / 133 / 20; **cc-286: open 09:05–09:15Z** | replay 0 / 18; the same | **11 min**, 11–21 min after the 08:54Z timeout | cc-286's `dispatch_log` table, on today's box body and `io_samples` 2 |
| 11 | 11-16 12:33 → 14:02Z | 90 | 0 / 84 / 6 | 0 / 0 | none shown | cc-286: `io_throttled` / `fork_failures` skips throughout, no arm inside it |
| 12 | 11-22 23:32 → 11-23 02:05Z | 154 | **27** / 127 / 0 | **12** / 0 | **9 min (W2) 23:42–23:50Z; 6 min (whole (d))**, 11–18.5 min after a timeout | the ring replay (bank `ring-20261123T0218Z`, 37 of 77 samples) and the probe's runs |

**Each open stretch, and what the dispatcher did in it.** The dispatcher
reads the same `box_is_saturated`, so its arms are the box reading clear:

- **11-09, cc-266's table.** The ticks ran on the old box body (`aaf6cc65…`,
  `io_samples` 3).
  - `io_throttled` ×12, 09:09–09:31Z, under the hold set 08:32:25Z → 09:32.
  - Then it armed: ec-crawl 09:33, fe-crawl 09:35, entity-tags-vacuum-analyze
    09:39, donor-rollup-refresh 09:45 and ec-crawl 09:49Z. The streak max was
    0 in the 09:30 bucket and 1 in the 09:45 bucket, with no hold. The 09:45
    bucket's three `fork_failures` skips can only come after the 09:52Z
    timeouts.
  - Today's rules read the same cells as clear (a hold at any mirror age;
    `io_samples` 2 needs a streak of 2).
  - The whole (d) closes from 09:42Z on the watchdog walls.
- **11-16, cc-286's table.** These ticks ran on today's box body and dials.
  - The 09:00 bucket: 7 ticks and 2 `fork_failures` skips. Those can only be
    09:01 and 09:03, inside the 10 min after the 08:54Z timeout. Then
    ec-crawl 09:05 and fe-crawl 09:07Z armed.
  - The next timeout was 09:16Z.
  - The same night's #8 shows it once more: ec-crawl armed at 02:27Z, 11 min
    after the 02:16Z timeout.
- **11-22/23, the ring replay.** The ring reads an idle box between bursts:
  `io_time_pct` 0.1–0.4 %, load1 0.02–0.16 at 23:38–23:46Z.
  - Open: 23:42–23:50, 00:36–00:44 (closed on the whole (d) by the watchdog
    walls) and 01:33–01:41Z.
  - cc-313: ec-crawl armed 23:43:00Z (ran 23:47 → 00:23:56Z, cancelled at
    2,205 s); fe-crawl 00:39Z and donor-rollup-refresh 00:41Z (cancelled /
    killed by its transaction timeout); ec-crawl 01:35Z.
  - The first hold was set at 01:42:23Z, after all three. The `io:` rung reads
    a loaded disk, and an idle, spent box reads idle (OPERATIONS, FIX-1444).
- **11-02.** It cannot be read on today's bodies. The audit's own figures:
  270 timeouts in 03:45–08:15Z, clean 15-minute buckets at 04:45 and 05:45Z,
  and five heavy dispatched units armed into those gaps at 6–28× their walls
  (`2026-11-02-io-budget-census.md` §2). The census reads the same 270 rows.
  Its longest clean gap is 28.8 min.

**Totals.**

- **Open minutes: 62 under W2** (27 replayed on 11-22/23, 19 on 11-09, 11 and
  5 on 11-16). **37 on the whole (d).** The audit-read minutes count every
  minute between two clear ticks.
- **The farthest open minute from its last timeout:** 53 min under W2 (11-09
  09:51Z), 43 min on the whole (d) (11-09 09:41Z).

## 3c — what the row cost

Every minute 11-01 00:00Z → 12-10 01:07Z at which the row's timeout clause
held a class-P push, judged against today's class-P (d). Read as whole (d) /
W2.

| | minutes | hours |
|---|---:|---:|
| the row held a class-P push | 3,727 | 62.1 |
| … and today's (d) would have let it through, every part replayed | 501 / 577 | 8.4 / 9.6 |
| … and today's (d) passes every replayable part, but the mirror cannot be read | 1,573 / 1,906 | 26.2 / 31.8 |
| … and today's (d) held it too | 1,653 / 1,244 | 27.6 / 20.7 |
| of the 3,727, inside an episode W1 calls not throttle-shaped (with its 3 h tail) | 1,962 | 32.7 |
| … of those, (d) lets it through, replayed | 358 / 409 | 6.0 / 6.8 |
| … of those, (d) passes, mirror not readable | 972 / 1,149 | 16.2 / 19.2 |

- **The replayed 6.0 h in not-throttle-shaped episodes are the four status
  pairs** of 12-09 and 12-10 (#13–#16). That is the case Craig ruled on
  12-08: a pair explained by a status run is named and does not stop the
  crawl push.
- **The load1 > 8 clause:** 9 ring samples, all 11-22 23:56Z → 11-23 01:58Z.
  It held 302 min, every one of them also held by the timeout clause. It
  added nothing.
- **What other rules would have held**, over the same span (class P, any
  job):

  | rule | hours held | closes every open minute (W2 / whole (d)) |
  |---|---:|---|
  | today's (d): any timeout in 10 min | 20.2 | no / no |
  | any timeout in 45 min | 32.7 | no (11-09 09:43–09:51Z) / yes |
  | any timeout in 60 min | 36.8 | yes / yes |
  | **≥ 3 timeouts in 60 min** | **31.2** | **yes / yes** |
  | ≥ 3 timeouts in 45 min | 28.3 | no (11-09 09:43–09:51Z) / yes |
  | ≥ 3 timeouts in 3 h | 53.5 | yes / yes |
  | the row: any timeout in 3 h | 62.1 | yes / yes |

## 3d — the verdict

**`keep, narrowed`.**

- **Open minutes exist** in 3 of the 5 throttle-shaped episodes, and in 11-16's
  #8. The longest stretch is 19 min (11-09 09:33–09:51Z), 53 min after a
  timeout. The dispatcher armed a heavy unit into every one.
- **The smallest rule that closes them all** is "3 or more `job startup
  timeout`s on any job in the last 60 min". It holds 31.2 h against the row's
  62.1 h. A lone status pair is 2 rows, so it never trips the rule.
- **On the whole (d)**, "3 or more in 45 min" (28.3 h) is enough, because the
  watchdog walls close 11-09 from 09:42Z.
- **For class B the row is redundant:** `c_st_window_b CONSTANT interval :=
  interval '3 hours';` already holds 3 h in code.
- **The load1 > 8 clause added no minute.**

**What this does not show.**

- 11-02 cannot be read on today's bodies. Its longest clean gap (28.8 min) is
  inside 60 min, so either count rule would have held through it.
- No throttle-shaped episode since 11-23 means the rung's later bodies (the
  dispatcher's own hold, FIX-1444) have not been tested against one.
  `prod_op_gate` does not read that hold.

## The statements

S1 (Phase 0.3), what each source holds, with the dials, jobs and pins:

```sql
-- cc-387 S1 (Phase 0.3): how far back prod holds each source Item 3 needs, and the dials / jobs / pins the replay uses.
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'jrd_oldest', (SELECT jsonb_build_object('runid', runid, 'start_time', start_time) FROM cron.job_run_details ORDER BY runid LIMIT 1),
  'jrd_newest', (SELECT jsonb_build_object('runid', runid, 'start_time', start_time) FROM cron.job_run_details ORDER BY runid DESC LIMIT 1),
  'jrd_purge_jobs', (SELECT jsonb_agg(jsonb_build_object('jobid', jobid, 'jobname', jobname, 'schedule', schedule, 'active', active, 'command', left(command, 300)))
                       FROM cron.job WHERE command ILIKE '%job_run_details%' AND command ILIKE '%delete%'),
  'dispatch_log_oldest', (SELECT jsonb_build_object('id', id, 'ticked_at', ticked_at) FROM public.dispatch_log ORDER BY ticked_at LIMIT 1),
  'dispatch_log_newest', (SELECT jsonb_build_object('id', id, 'ticked_at', ticked_at) FROM public.dispatch_log ORDER BY ticked_at DESC LIMIT 1),
  'box_health_mem', (SELECT jsonb_build_object('at', value->>'at', 'updated_at', updated_at, 'io_busy_streak', value->'io_busy_streak',
                       'io_throttle_until', value->'io_throttle_until', 'nkeys', (SELECT count(*) FROM jsonb_object_keys(value)))
                       FROM public.pipeline_state WHERE key = 'box_health_mem'),
  'box_health', (SELECT jsonb_build_object('at', value->>'at', 'updated_at', updated_at, 'startup_timeouts_10m', value->'startup_timeouts_10m')
                   FROM public.pipeline_state WHERE key = 'box_health'),
  'box_tables', (SELECT coalesce(jsonb_agg(c.relname ORDER BY c.relname), '[]'::jsonb) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'm') AND c.relname ~ '(box_health|mem_|io_sample|probe)'),
  'status_snapshot_oldest', (SELECT min(fetched_at) FROM public.status_snapshot),
  'status_snapshot_newest', (SELECT max(fetched_at) FROM public.status_snapshot),
  'jobs', (SELECT jsonb_agg(jsonb_build_object('jobid', jobid, 'jobname', jobname, 'schedule', schedule, 'active', active) ORDER BY jobid)
             FROM cron.job WHERE jobname IN ('box-health-probe', 'dispatcher-tick') OR (schedule = '*/2 * * * *' AND active)),
  'budgets', (SELECT jsonb_object_agg(jobname, budget_seconds) FROM public.cron_job_budget),
  'dials', (SELECT jsonb_build_object('swap_ceiling_mb', swap_ceiling_mb, 'io_time_pct_ceiling', io_time_pct_ceiling, 'io_samples', io_samples,
                                      'io_mbps_floor', io_mbps_floor, 'io_throttle_hold_min', io_throttle_hold_min)
              FROM public.platform_dials d WHERE d.id),
  'md5', (SELECT jsonb_object_agg(proname, md5(prosrc)) FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace
             AND proname IN ('prod_op_gate', 'box_is_saturated', 'record_box_health', 'record_box_health_mem', 'dispatch_one_unit'))
));
```

S3 (census A), every startup-timeout row from 11-01, at `--timeout 60s`:

```sql
-- cc-387 S3 (Item 3, census A): every `job startup timeout` row cron.job_run_details holds from
-- 2026-11-01 (the retention job keeps 42 days), with its job; and the start_time-ordered run count
-- per day for scale. One scan, the predicate in the select list (the prod_op_gate (d) form).
WITH d AS MATERIALIZED (
  SELECT d.runid, d.jobid, d.status, d.start_time, d.end_time,
         (d.status = 'failed' AND d.return_message ILIKE '%startup timeout%') AS startup_timeout
    FROM cron.job_run_details d
   WHERE d.start_time >= timestamptz '2026-11-01 00:00:00+00'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'oldest_start_time', (SELECT min(start_time) FROM d),
  'runs', (SELECT count(*) FROM d),
  'timeouts', (SELECT coalesce(jsonb_agg(jsonb_build_array(d.runid, d.jobid, j.jobname, d.start_time, d.end_time) ORDER BY d.start_time, d.runid), '[]'::jsonb)
                 FROM d LEFT JOIN cron.job j ON j.jobid = d.jobid WHERE d.startup_timeout),
  'runs_by_day', (SELECT jsonb_object_agg(day, n) FROM (SELECT to_char(start_time AT TIME ZONE 'UTC', 'MM-DD') AS day, count(*) AS n FROM d GROUP BY 1) x)
));
```

S4 (census B), the replay's inputs over the episodes' windows, at `--timeout 60s`. The windows were computed from S3: each episode's `[first − 125 min, last + 3 h 5 min]`, merged.

```sql
-- cc-387 S4 (Item 3, census B): the replay's inputs over every episode's [first - 125 min, last + 3 h 5 min]
-- (windows merged): box-health-probe runs (jobid 53: the stamp's age and its startup_timeouts_10m), the two
-- */2 watchdogs (jobids 40, 44: runs_60m and max_wall_10m), every run of a budgeted job longer than its
-- budget (prod_op_gate's budget_overrun), and dispatch_log's ticks in the windows it still holds.
-- Times are epoch seconds; status is the first letter (s/f/r/...).
WITH w(a, b) AS (VALUES
    (timestamptz '2026-10-31T23:56:00.001Z', timestamptz '2026-11-01T05:06:00.001Z'),
    (timestamptz '2026-11-02T01:51:00.000Z', timestamptz '2026-11-02T11:07:00.000Z'),
    (timestamptz '2026-11-09T02:58:00.001Z', timestamptz '2026-11-09T22:29:00.001Z'),
    (timestamptz '2026-11-12T03:57:00.004Z', timestamptz '2026-11-12T09:07:00.004Z'),
    (timestamptz '2026-11-14T04:27:00.001Z', timestamptz '2026-11-14T09:37:00.001Z'),
    (timestamptz '2026-11-15T21:59:00.004Z', timestamptz '2026-11-16T17:07:00.000Z'),
    (timestamptz '2026-11-22T21:27:00.003Z', timestamptz '2026-11-23T05:10:00.000Z'),
    (timestamptz '2026-12-09T00:56:00.000Z', timestamptz '2026-12-09T07:06:00.003Z'),
    (timestamptz '2026-12-09T19:26:00.000Z', timestamptz '2026-12-10T03:06:00.002Z')),
d AS MATERIALIZED (
  SELECT d.runid, d.jobid, d.status, d.start_time, d.end_time
    FROM cron.job_run_details d
   WHERE d.start_time >= timestamptz '2026-11-01 00:00:00+00'
     AND EXISTS (SELECT 1 FROM w WHERE d.start_time >= w.a AND d.start_time < w.b)
)
SELECT jsonb_build_object(
  'read_at', clock_timestamp(),
  'windows', (SELECT jsonb_agg(jsonb_build_array(extract(epoch FROM a), extract(epoch FROM b)) ORDER BY a) FROM w),
  'probe', (SELECT jsonb_agg(jsonb_build_array(round(extract(epoch FROM start_time)::numeric, 3), round(extract(epoch FROM end_time)::numeric, 3), left(status, 1)) ORDER BY start_time)
              FROM d WHERE jobid = 53),
  'wd', (SELECT jsonb_agg(jsonb_build_array(jobid, round(extract(epoch FROM start_time)::numeric, 3), round(extract(epoch FROM end_time)::numeric, 3), left(status, 1)) ORDER BY start_time)
           FROM d WHERE jobid IN (40, 44)),
  'over_budget', (SELECT coalesce(jsonb_agg(jsonb_build_array(j.jobname, round(extract(epoch FROM d.start_time)::numeric, 3), round(extract(epoch FROM d.end_time)::numeric, 3), b.budget_seconds, left(d.status, 1)) ORDER BY d.start_time), '[]'::jsonb)
                    FROM d JOIN cron.job j ON j.jobid = d.jobid JOIN public.cron_job_budget b ON b.jobname = j.jobname
                   WHERE extract(epoch FROM (coalesce(d.end_time, clock_timestamp()) - d.start_time)) > b.budget_seconds),
  'dispatch', (SELECT coalesce(jsonb_agg(jsonb_build_array(round(extract(epoch FROM x.ticked_at)::numeric, 3), x.decision, x.reason,
                  x.box->'io'->'busy_streak', x.box->'io'->'throttle_until', x.box->'memory'->'swap_used_mb', x.box->'memory'->'age_seconds') ORDER BY x.ticked_at), '[]'::jsonb)
                 FROM public.dispatch_log x WHERE EXISTS (SELECT 1 FROM w WHERE x.ticked_at >= w.a AND x.ticked_at < w.b))
)::text;
```

## After the census: the watchdog's wall (cc-389)

Read 2026-12-11T01:38:20Z on prod, read-only. One statement (below) went
through `node scripts/db-query.mjs --prod --timeout 15s`. The question: how
long a startup-timeout pair closes class P's gate, and what else closes it.
The template's class-P start minutes, `:13–:24` or `:43–:54` (cc-390), were
written from cc-388's single wait.

**The replay.** (d) is replayed here from two of its rows only: the startup
timeouts and the two `*/2` watchdogs' max wall over 10 minutes. The `io:`
keys, `box_is_saturated` and the budget row are not replayed.
- A startup timeout blocks from its start to its start + 10 minutes. That is
  `retry_after = v_t + c_st_window_p`.
- A watchdog run over 1.0 s blocks from its start + 1.0 s, when its running
  wall passes the bar, to its start + 10 minutes, when it leaves
  `start_time > p_now - interval '10 minutes'`. The wall is
  `end_time - start_time` on every row, a failed one included.
- Overlapping blocks chain. The 28-runs-in-60-minutes row never fired: each
  watchdog ran 30 an hour throughout.

### The runs

- **4,420 runs** from 12-08 00:00:00Z to the read: 2,210 of
  `cron-job-budget-watchdog` (jobid 44) and 2,210 of
  `derived-mvs-unit-watchdog` (jobid 40). None has a NULL end.
- **102 ran over 1.0 s:** 96 budget, 6 unit. Their median is 1.737 s and
  their max 19.246 s (12-09 11:30:00Z, inside the daily backup). Four ran
  over 5 s: 12-08 10:02Z 7.8 s, and on 12-09 07:42Z 11.8 s, 11:28Z 11.3 s and
  11:30Z 19.2 s.
- **No slow run started with a status run in flight.** The status run starts
  at about `:00:40` / `:30:40`, and in this read it ended by `:01:35` at the
  latest. That is after the `:00` / `:30` watchdog run and before the `:02` /
  `:32` one. `status_snapshot` holds rows only from 12-09 06:30:56Z, so for
  the 43 slow runs before that, "in flight" reads none for want of a row.
  The 59 after it are a true none.

**By minute of the hour:**

| minute | :00 | :02 | :04 | :06 | :08 | :10 | :12 | :14 | :16 | :18 | :20 | :22 | :24 | :26 | :28 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| runs | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 | 148 |
| over 1.0 s | 0 | **15** | 9 | 7 | 1 | 0 | 9 | 6 | 2 | 0 | 2 | 4 | 4 | 3 | 3 |

| minute | :30 | :32 | :34 | :36 | :38 | :40 | :42 | :44 | :46 | :48 | :50 | :52 | :54 | :56 | :58 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| runs | 148 | 148 | 148 | 148 | 148 | 146 | 146 | 146 | 146 | 146 | 146 | 146 | 146 | 146 | 146 |
| over 1.0 s | 1 | **17** | 5 | 1 | 0 | 0 | 2 | 3 | 1 | 1 | 0 | 3 | 3 | 0 | 0 |
- **`:02` and `:32` hold 32 of the 102 (31.4 %),** from 2 of 30 minutes
  (6.7 % of runs). At `:02` 15 of 148 runs are slow (10.1 %), and at `:32`
  17 of 148 (11.5 %). Every other minute together: 70 of 4,124 (1.7 %), and
  no single one over 9.
- **The `:00` and `:30` runs, inside the status run's start, are the
  quietest:** 1 of 296 slow, the 19.2 s one in the backup.
- **Only 3 of the 32 slow `:02` / `:32` runs followed a pair** (00:02Z,
  02:02Z and 18:02Z 12-10). The other 29 closed class P with no startup
  timeout before them.

### Each pair since 12-09, and when class P's (d) would have opened

| pair (second 0) | what closed (d) | (d) opens |
|---|---|---|
| 03:01Z 12-09 | the timeouts' 10 min | 03:11:00Z |
| 04:01Z 12-09 | the timeouts' 10 min | 04:11:00Z |
| 21:31Z 12-09 | the timeouts' 10 min | 21:41:00Z |
| 00:01Z 12-10 | + budget 00:02:00.25Z, 2.844 s | 00:12:00Z, for about 1 s: budget 00:12:00.35Z (2.192 s) closes it again to **00:22:00Z** |
| 02:01Z 12-10 | + budget 02:02:00.28Z, 2.020 s | 02:12:00Z (cc-388's gate read `ok` at its next poll, 02:12:35Z) |
| 18:01Z 12-10 | + budget 18:02:00.30Z, 1.240 s | 18:12:00Z |
| 01:01Z 12-11 | + budget 01:04:00.18Z, 2.546 s | **01:14:00Z** |

**The sentence this was read for.** After a pair at `:01`, class P is closed
until about `:12`.
- The timeouts' 10 minutes reach `:11:00`.
- Each of the four `:01` pairs since 12-10 was followed within 3 minutes by
  a budget-watchdog run over 1.0 s: `:02` three times, `:04` once. That run
  carried the gate to `:12:00` three times and to `:14:00` once. One of the
  three (00:01Z) shut again at `:12:01` for 10 more minutes.
- The 12-09 pairs with no slow run after them (03:01Z, 04:01Z, 21:31Z)
  opened at `:11` / `:41`.
- A `:02` / `:32` watchdog run does close class P with no pair before it. It
  happens on about one such run in ten (32 of 296), and it closes the gate
  until `:12` / `:42`.

**Beside the template's minutes** (no edit here; Cowork makes any):
- `:13` held for three of the four `:01` pairs. The 01:01Z 12-11 pair kept
  the gate shut until 01:14:00Z. `:15` (and `:45`) is the first minute that
  every pair here left open.
- A slow run inside the window closes the gate too. The `:12` slot is slow
  9 times in 148 and closes it to `:22`; `:14` is 6 in 148, to `:24`.
- So no start minute is free. The window's edge only clears the pair's
  share.

<details><summary>The 102 runs over 1.0 s</summary>

| start (Z) | job | wall s | minute |
|---|---|---:|---:|
| 12-08 00:52:00.637 | budget | 1.352 | :52 |
| 12-08 00:52:00.687 | unit | 1.201 | :52 |
| 12-08 00:54:01.044 | budget | 2.896 | :54 |
| 12-08 02:02:00.412 | budget | 2.073 | :02 |
| 12-08 03:54:00.334 | budget | 1.217 | :54 |
| 12-08 04:32:00.829 | budget | 3.260 | :32 |
| 12-08 05:02:00.703 | budget | 2.189 | :02 |
| 12-08 05:22:00.299 | budget | 2.454 | :22 |
| 12-08 05:34:00.349 | budget | 2.583 | :34 |
| 12-08 06:06:00.564 | budget | 1.195 | :06 |
| 12-08 06:12:00.343 | budget | 1.399 | :12 |
| 12-08 07:28:00.219 | budget | 3.028 | :28 |
| 12-08 10:02:02.758 | budget | 7.797 | :02 |
| 12-08 10:32:00.504 | budget | 1.914 | :32 |
| 12-08 11:04:00.118 | budget | 1.025 | :04 |
| 12-08 11:28:00.406 | budget | 1.232 | :28 |
| 12-08 13:06:00.158 | budget | 2.117 | :06 |
| 12-08 14:02:00.512 | budget | 2.095 | :02 |
| 12-08 14:20:01.410 | unit | 1.811 | :20 |
| 12-08 14:20:01.487 | budget | 2.642 | :20 |
| 12-08 15:02:00.529 | budget | 2.414 | :02 |
| 12-08 15:22:00.415 | budget | 2.131 | :22 |
| 12-08 15:32:00.542 | budget | 3.234 | :32 |
| 12-08 15:44:00.333 | budget | 1.093 | :44 |
| 12-08 16:04:00.545 | budget | 1.449 | :04 |
| 12-08 16:04:00.585 | unit | 1.006 | :04 |
| 12-08 16:06:00.338 | unit | 1.099 | :06 |
| 12-08 16:06:00.349 | budget | 1.453 | :06 |
| 12-08 16:22:00.426 | budget | 1.051 | :22 |
| 12-08 16:42:00.201 | budget | 1.099 | :42 |
| 12-08 18:32:00.534 | budget | 1.675 | :32 |
| 12-08 19:16:00.192 | budget | 1.123 | :16 |
| 12-08 21:12:00.946 | unit | 1.180 | :12 |
| 12-08 21:12:00.964 | budget | 1.431 | :12 |
| 12-08 21:32:00.404 | budget | 2.150 | :32 |
| 12-08 22:32:00.490 | budget | 1.735 | :32 |
| 12-09 00:06:00.122 | budget | 1.366 | :06 |
| 12-09 01:02:00.590 | budget | 1.068 | :02 |
| 12-09 01:24:02.442 | budget | 1.238 | :24 |
| 12-09 01:32:00.566 | budget | 2.992 | :32 |
| 12-09 03:34:00.099 | budget | 1.142 | :34 |
| 12-09 06:06:01.209 | budget | 3.787 | :06 |
| 12-09 06:06:01.393 | unit | 3.134 | :06 |
| 12-09 06:32:00.082 | budget | 1.225 | :32 |
| 12-09 07:42:00.804 | budget | 11.843 | :42 |
| 12-09 08:14:00.109 | budget | 1.929 | :14 |
| 12-09 08:46:00.161 | budget | 2.098 | :46 |
| 12-09 11:04:00.599 | budget | 1.728 | :04 |
| 12-09 11:28:01.264 | budget | 11.301 | :28 |
| 12-09 11:30:00.377 | budget | 19.246 | :30 |
| 12-09 12:12:00.410 | budget | 1.095 | :12 |
| 12-09 13:24:00.620 | budget | 2.662 | :24 |
| 12-09 15:32:00.431 | budget | 2.556 | :32 |
| 12-09 15:44:00.322 | budget | 1.887 | :44 |
| 12-09 16:12:00.292 | budget | 1.525 | :12 |
| 12-09 16:24:00.355 | budget | 1.344 | :24 |
| 12-09 17:04:00.295 | budget | 2.212 | :04 |
| 12-09 17:12:00.587 | budget | 1.796 | :12 |
| 12-09 17:34:00.122 | budget | 2.480 | :34 |
| 12-09 18:14:00.572 | budget | 1.447 | :14 |
| 12-09 19:04:00.397 | budget | 1.315 | :04 |
| 12-09 20:44:00.291 | budget | 1.016 | :44 |
| 12-09 21:04:00.471 | budget | 3.875 | :04 |
| 12-09 21:08:00.229 | budget | 1.033 | :08 |
| 12-09 21:14:00.518 | budget | 1.229 | :14 |
| 12-10 00:02:00.248 | budget | 2.844 | :02 |
| 12-10 00:12:00.354 | budget | 2.192 | :12 |
| 12-10 00:34:00.478 | budget | 1.184 | :34 |
| 12-10 01:02:00.084 | budget | 2.711 | :02 |
| 12-10 01:26:00.329 | budget | 1.691 | :26 |
| 12-10 02:02:00.283 | budget | 2.020 | :02 |
| 12-10 03:24:03.042 | budget | 1.636 | :24 |
| 12-10 05:16:00.330 | budget | 1.129 | :16 |
| 12-10 05:32:00.099 | budget | 1.840 | :32 |
| 12-10 06:22:00.086 | budget | 1.325 | :22 |
| 12-10 06:52:00.244 | budget | 1.030 | :52 |
| 12-10 07:48:00.255 | budget | 2.911 | :48 |
| 12-10 08:02:00.333 | budget | 1.517 | :02 |
| 12-10 08:26:00.132 | budget | 1.832 | :26 |
| 12-10 09:32:00.556 | budget | 1.574 | :32 |
| 12-10 11:02:00.598 | budget | 2.479 | :02 |
| 12-10 11:26:00.527 | budget | 1.529 | :26 |
| 12-10 12:34:00.339 | budget | 1.174 | :34 |
| 12-10 13:02:00.790 | budget | 2.615 | :02 |
| 12-10 14:02:00.300 | budget | 1.123 | :02 |
| 12-10 14:04:00.626 | budget | 1.070 | :04 |
| 12-10 15:14:00.293 | budget | 1.748 | :14 |
| 12-10 16:14:00.484 | budget | 1.874 | :14 |
| 12-10 16:32:00.197 | budget | 1.005 | :32 |
| 12-10 17:02:00.773 | budget | 3.096 | :02 |
| 12-10 18:02:00.302 | budget | 1.240 | :02 |
| 12-10 18:32:00.215 | budget | 1.998 | :32 |
| 12-10 20:32:00.218 | budget | 1.168 | :32 |
| 12-10 20:54:00.121 | budget | 1.112 | :54 |
| 12-10 21:12:00.451 | budget | 1.239 | :12 |
| 12-10 21:14:00.491 | budget | 1.737 | :14 |
| 12-10 21:32:00.649 | budget | 1.787 | :32 |
| 12-10 22:12:00.311 | budget | 2.286 | :12 |
| 12-10 22:36:00.171 | budget | 1.213 | :36 |
| 12-10 23:32:00.365 | budget | 1.964 | :32 |
| 12-11 01:04:00.178 | budget | 2.546 | :04 |
| 12-11 01:32:00.485 | budget | 2.757 | :32 |
</details>

### The statement (cc-389)

```sql
-- cc-389 Item 5: every run since 2026-12-08T00:00Z of the two */2 watchdogs (cron-job-budget-watchdog,
-- derived-mvs-unit-watchdog) — runs and runs over 1.0 s per job; each run over 1.0 s whole (instant, wall,
-- minute of hour, the status run in flight at its start by status_snapshot: fetched_at - query_time_ms ->
-- fetched_at); runs and runs over 1.0 s by minute of hour; and, for the replay of class P's (d), every job
-- startup timeout and every status run since 12-08. One scan of cron.job_run_details on start_time, the
-- predicate in the select list (the prod_op_gate (d) form). (d)'s wall is end_time - start_time on every row,
-- a failed one included.
WITH d AS MATERIALIZED (
  SELECT d.runid, d.jobid, d.status, d.start_time, d.end_time,
         (d.status = 'failed' AND d.return_message ILIKE '%startup timeout%') AS startup_timeout
    FROM cron.job_run_details d
   WHERE d.start_time >= timestamptz '2026-12-08 00:00:00+00'
),
wj AS (SELECT jobid, jobname, schedule, active FROM cron.job
        WHERE jobname IN ('cron-job-budget-watchdog', 'derived-mvs-unit-watchdog')),
w AS (
  SELECT d.runid, wj.jobname, d.status, d.start_time, d.end_time,
         round(extract(epoch FROM (d.end_time - d.start_time))::numeric, 3) AS wall_s,
         extract(minute FROM (d.start_time AT TIME ZONE 'UTC'))::int AS mm
    FROM d JOIN wj ON wj.jobid = d.jobid
),
s AS (
  SELECT id, fetched_at, query_time_ms, fetched_at - make_interval(secs => query_time_ms / 1000.0) AS started_at
    FROM public.status_snapshot
   WHERE fetched_at >= timestamptz '2026-12-07 23:50:00+00'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'jobs', (SELECT jsonb_agg(to_jsonb(wj) ORDER BY wj.jobid) FROM wj),
  'first_start', (SELECT min(start_time) FROM w),
  'runs', (SELECT jsonb_object_agg(jobname, n) FROM (SELECT jobname, count(*) AS n FROM w GROUP BY 1) x),
  'runs_over_1s', (SELECT coalesce(jsonb_object_agg(jobname, n), '{}'::jsonb)
                     FROM (SELECT jobname, count(*) AS n FROM w WHERE wall_s > 1.0 GROUP BY 1) x),
  'runs_null_end', (SELECT count(*) FROM w WHERE end_time IS NULL),
  'over_1s', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'runid', w.runid, 'job', w.jobname, 'status', w.status, 'start', w.start_time,
                 'wall_s', w.wall_s, 'mm', w.mm,
                 'status_in_flight', (SELECT jsonb_build_object('id', s.id, 'started_at', s.started_at,
                                                                'fetched_at', s.fetched_at, 'ms', s.query_time_ms)
                                        FROM s WHERE s.started_at <= w.start_time AND s.fetched_at >= w.start_time
                                       ORDER BY s.fetched_at LIMIT 1))
               ORDER BY w.start_time, w.jobname), '[]'::jsonb)
                FROM w WHERE w.wall_s > 1.0),
  'by_minute', (SELECT jsonb_object_agg(mm, jsonb_build_array(n, n_over))
                  FROM (SELECT mm, count(*) AS n, count(*) FILTER (WHERE wall_s > 1.0) AS n_over FROM w GROUP BY mm) x),
  'startup_timeouts', (SELECT coalesce(jsonb_agg(jsonb_build_array(d.runid, j.jobname, d.start_time, d.end_time)
                                                 ORDER BY d.start_time, d.runid), '[]'::jsonb)
                         FROM d LEFT JOIN cron.job j ON j.jobid = d.jobid WHERE d.startup_timeout),
  'status_runs', (SELECT jsonb_agg(jsonb_build_array(s.id, s.started_at, s.fetched_at, s.query_time_ms) ORDER BY s.fetched_at)
                    FROM s)
));
```
