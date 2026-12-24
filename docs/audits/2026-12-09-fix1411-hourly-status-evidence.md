# FIX-1411 — the hourly status half, the evidence before the revert (cc-385)

Read 2026-12-09T04:46:23Z on prod, read-only, one statement
(`node scripts/db-query.mjs --prod --raw --timeout 15s --file …`), before the
revert of cc-381's `a58298ab` landed. This file is where a second attempt at
FIX-1411 starts.

## What was tried

cc-381 (deployed 2026-12-09 02:19:56Z, a second build of the same code Ready
02:20:34Z) moved `/api/cron/platform-snapshot` from `*/30 * * * *` to
`0 * * * *` and fired `/api/cron/platform-snapshot/usage` alone at
`30 * * * *`. So the status half ran hourly at `:00` and the usage half kept
its 30 minutes. cc-385 reverted it.

## What happened

pg_cron logged `job startup timeout` for `box-health-probe` and
`dispatcher-tick` at **03:01:00.000216Z** (runids 328669, 328670) and
**04:01:00.003803Z** (328825, 328826). Each run failed 10 s after its start.
These were the first two parent ticks on `0 * * * *`. None was logged from
runid 328064 (about 23:08Z 12-08) up to the first pair, and
`docs/receipts/2026-12-09.md` §9 reads 0 for 7 days.

## How to read the rows

- `status_snapshot.fetched_at` and `platform_usage_snapshot.fetched_at` are
  both `DEFAULT now()` at the INSERT, after the compute
  (`writeStatusSnapshot` in
  `apps/civitics/app/api/claude/status/_lib/status-snapshot.ts`,
  `writePlatformUsageSnapshot` in `packages/db/src/platform-snapshot.ts`).
- So a status row's start is `fetched_at − query_time_ms`. The FIX-090
  `daily_platform_counts` upsert runs between the compute and the insert, so
  that start is late by its few milliseconds.
- In the parent, the usage half runs first and the status half starts after
  the usage write. So the usage row's `fetched_at` is close to the status half's
  start on the same tick.

## The split at 02:20:34Z

| | before, `:00` (n 22) | before, `:30` (n 21) | after, `:00` (n 2) |
|---|---:|---:|---:|
| status half start, s past the half hour: median (min–max) | 67.0 (60.6–102.3) | 65.9 (60.8–70.6) | **49.55 (48.9–50.2)** |
| status `query_time_ms` median / max | 20,528 / 38,022 | 19,622 / 38,912 | **37,575 / 40,505** |
| status rows with `error` | 0 | 0 | 0 |
| usage `fetched_at`, s past the half hour: median (min–max) | 66.0 (59.9–101.3) | 65.2 (59.8–69.1) | **48.5 (48.0–48.9)** |

The usage half alone at `30 * * * *` after the deploy (n 3) wrote at
62.6–65.1 s, as the `:30` ticks always had.

**The slowest sections (ms).** Ranked on the 04:00Z row. The 01:30Z and 02:00Z
rows are the before; 03:00Z and 04:00Z are the after.

| section | 01:30Z | 02:00Z | 03:00Z | 04:00Z |
|---|---:|---:|---:|---:|
| pipelines | 28,361 | 10,738 | 39,440 | 34,636 |
| self_tests | 10,072 | 18,761 | 40,495 | 31,820 |
| self_tests:reference_search | 4,313 | 8,484 | 9,383 | 15,545 |
| self_tests:rebuild_last_run | 2,610 | 1,598 | 24,708 | 15,091 |
| self_tests:open_comment_count | 2,844 | 1,600 | 13,886 | 13,865 |
| self_tests:derived_drift | 2,845 | 1,740 | 6,846 | 12,866 |
| self_tests:cron_state | 2,537 | 1,536 | 22,369 | 12,244 |
| self_tests:cron_escalations | 4,928 | 3,077 | 29,478 | 11,459 |
| self_tests:chord_industry_flows | 1,744 | 1,568 | 22,593 | 11,310 |
| ai_costs | 3,961 | 18,435 | 4,697 | 2,916 |
| query_time_ms | 28,378 | 18,770 | 40,505 | 34,644 |

At 04:00Z, seven self-test sections that took 1.1–4.9 s on the two before
rows (`derived_drift`, `open_comment_cards`, `cron_state`,
`ec_donations_watermark`, `search_index_freshness`, `cron_escalations`,
`chord_industry_flows`) all read 11.3–12.9 s. They finished together, which is the shape of one
common stall and not of a colder cache section by section.

**`box-health-probe` and `dispatcher-tick`, last 24 h.**

| job | period | slot | n | failures | duration median / max (ms) |
|---|---|---|---:|---:|---|
| box-health-probe | before | :01 | 22 | 0 | 179.9 / 1,309.9 |
| box-health-probe | before | :31 | 21 | 0 | 160.7 / 881.4 |
| box-health-probe | before | other | 1,251 | 0 | 173.3 / 7,836.3 |
| box-health-probe | after | :01 | 2 | **2** | 10,360.9 / 10,719.8 |
| box-health-probe | after | :31 | 3 | 0 | 157.7 / 164.4 |
| box-health-probe | after | other | 141 | 0 | 169.8 / 6,158.5 |
| dispatcher-tick | before | :01 | 22 | 0 | 668.3 / 2,778.5 |
| dispatcher-tick | before | :31 | 21 | 0 | 364.3 / 3,002.1 |
| dispatcher-tick | before | other | 604 | 0 | 520.9 / 17,652.8 |
| dispatcher-tick | after | :01 | 2 | **2** | 10,397.8 / 10,783.7 |
| dispatcher-tick | after | :31 | 3 | 0 | 254.2 / 271.3 |
| dispatcher-tick | after | other | 68 | 0 | 414.7 / 6,856.5 |

## H1 against H2

- **H1, colder.** After 60 minutes, more of what the status half reads has
  left memory, so the same burst is harder in its first seconds. It predicts
  `query_time_ms` up.
- **H2, phase.** Vercel fires `0 * * * *` at a different second than
  `*/30 * * * *`, and the burst now meets pg_cron's `:01:00` launches. It
  predicts the start moved and `query_time_ms` flat.

**What read 2 showed (04:46Z).**

- The start moved. On `*/30`, all 43 status halves of the last 24 h started at
  or after `:01:00.6` / `:31:00.8`, after pg_cron's `:01:00` / `:31:00`
  launches. The 01:00Z tick came closest: it started at 01:01:00.62, 0.6 s
  after the launch, with no timeout.
- On `0 * * * *` the half started at 03:00:48.9 and 04:00:50.2, about 17 s
  earlier. pg_cron's launch therefore fell about 10 s into its fan-out.
- The usage row moved by the same 17 s (66.0 → 48.5), while the
  `30 * * * *` `/usage`-alone ticks did not (63.1). Read 2 took that to mean
  the parent's firing second had changed with the expression.
  **The after-reads below refute that.** Back on `*/30`, the parent's usage
  writes landed at 05:00:41.8 and 05:30:38.3.
- `query_time_ms` also rose: a median of 37.6 s on the two hourly ticks,
  against 20.5 s before.

## After the revert (two reads, 05:03Z and 05:34Z)

The revert was Ready at 04:50:55Z, so 05:00Z was a `*/30` parent tick 60
minutes after the last status write (04:30Z was `/usage` alone). 05:30Z was
the first tick after a 30-minute gap.

| tick | line | gap | status start | `query_time_ms` | ends | `box-health-probe` / `dispatcher-tick` at :x1 |
|---|---|---|---|---:|---|---|
| 03:00Z | `0 * * * *` | 60 min | 03:00:48.9 | 40,505 | 03:01:29.4 | **startup timeout / startup timeout** |
| 04:00Z | `0 * * * *` | 60 min | 04:00:50.2 | 34,644 | 04:01:24.9 | **startup timeout / startup timeout** |
| 05:00Z | `*/30` | 60 min | 05:00:42.5 | 27,163 | 05:01:09.6 | launched 05:01:01.13; ran 7,400 / 6,417 ms; succeeded |
| 05:30Z | `*/30` | 30 min | 05:30:39.4 | 12,104 | 05:30:51.5 | launched 05:31:00.39; ran 109 / 1,229 ms; succeeded |

The parent's usage writes: 05:00:41.8, 05:30:38.3. No startup timeout since
the 04:01Z pair, read at 05:34:24Z.

**Verdict: both, and H2 as written is wrong about why the start moved.**

- **The start moved, but not with the expression.** Every parent tick since
  02:20Z, on either line, started between `:00:39` and `:00:50`. Every one in
  the 24 h before started at or after `:01:00.6`. These reads do not show what
  moved it. The before rows all came from deployments before 02:19Z, and the
  after rows from cc-381's and cc-385's. `/usage` alone kept about `:31:03`.
- **From that early start, the length of the run decides (H1).**
  - The three ticks after a 60-minute gap ran 27–40 s and all crossed
    `:01:00`. Two timed out. The third came within about 3 s of the 10 s
    startup limit: the probe took 7.4 s and the tick 6.4 s.
  - The one tick after a 30-minute gap ran 12.1 s and ended before the launch.
- **Seven sections at 04:00Z** finished together after about 12 s, the shape
  of a stall the overlap causes.

**What the revert leaves.** `*/30` no longer has the margin it had. Its status
half now starts about `:00:40`, and the before runs were 20.5 s median, 38.9 s
max. So a slow 30-minute tick can still cross `:01:00` or `:31:00`. cc-385's
owed read through 16:00Z covers it.

**Where a second attempt starts.**

- `box-health-probe` launches every minute and `dispatcher-tick` on odd
  minutes (`:01`, `:31` among them). A status half that starts just after a
  launch has about 55 s before the next.
- The old `*/30` line had that by accident. The 60-minute gap lengthens the
  run, and the early start since 02:20Z took the accident away.

## The statement

```sql
-- cc-385 read 2: FIX-1411 hourly status half, the evidence before the revert lands.
-- One statement. status_snapshot.fetched_at and platform_usage_snapshot.fetched_at
-- are DEFAULT now() at the INSERT, after the compute, so a status row's start is
-- fetched_at - query_time_ms. Split at 02:20:34Z (the second Ready of cc-381's code).
WITH
st AS (
  SELECT id, fetched_at, query_time_ms, error IS NOT NULL AS has_error,
         fetched_at - make_interval(secs => query_time_ms / 1000.0) AS started_at,
         section_times,
         CASE WHEN fetched_at < timestamptz '2026-12-09 02:20:34+00' THEN 'before' ELSE 'after' END AS period
  FROM public.status_snapshot
  WHERE fetched_at > now() - interval '24 hours'
),
st2 AS (
  SELECT *,
         round((extract(epoch FROM started_at) - 1800 * floor(extract(epoch FROM started_at) / 1800))::numeric, 1) AS start_s_past_half,
         CASE WHEN extract(minute FROM started_at) < 30 THEN ':00' ELSE ':30' END AS half
  FROM st
),
us AS (
  SELECT id, fetched_at, error IS NOT NULL AS has_error,
         CASE WHEN fetched_at < timestamptz '2026-12-09 02:20:34+00' THEN 'before' ELSE 'after' END AS period,
         CASE WHEN extract(minute FROM fetched_at) < 30 THEN ':00' ELSE ':30' END AS half,
         round((extract(epoch FROM fetched_at) - 1800 * floor(extract(epoch FROM fetched_at) / 1800))::numeric, 1) AS s_past_half
  FROM public.platform_usage_snapshot
  WHERE fetched_at > now() - interval '24 hours'
),
tmo AS (
  SELECT j.jobname, d.runid, d.start_time, d.end_time, d.status, d.return_message
  FROM cron.job_run_details d LEFT JOIN cron.job j ON j.jobid = d.jobid
  WHERE d.runid >= 328064 AND d.return_message ILIKE '%startup timeout%'
),
jr AS (
  SELECT j.jobname, d.status,
         extract(epoch FROM (d.end_time - d.start_time)) * 1000 AS dur_ms,
         CASE WHEN extract(minute FROM d.start_time) = 1 THEN ':01'
              WHEN extract(minute FROM d.start_time) = 31 THEN ':31'
              ELSE 'other' END AS slot,
         CASE WHEN d.start_time < timestamptz '2026-12-09 02:20:34+00' THEN 'before' ELSE 'after' END AS period
  FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
  WHERE d.runid > 320000
    AND d.start_time > now() - interval '24 hours'
    AND j.jobname IN ('box-health-probe', 'dispatcher-tick')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'startup_timeouts_since_328064',
    (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.runid), '[]'::jsonb) FROM tmo t),
  'status_split',
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.period DESC, x.half) FROM (
       SELECT period, half, count(*) AS n,
              count(*) FILTER (WHERE has_error) AS errors,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY query_time_ms) AS qt_median,
              max(query_time_ms) AS qt_max,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY start_s_past_half) AS start_s_median,
              min(start_s_past_half) AS start_s_min, max(start_s_past_half) AS start_s_max
       FROM st2 GROUP BY period, half) x),
  'status_rows',
    (SELECT jsonb_agg(jsonb_build_object('id', id, 'fetched_at', fetched_at, 'query_time_ms', query_time_ms,
            'error', has_error, 'started_at', started_at, 'start_s_past_half', start_s_past_half, 'period', period)
            ORDER BY fetched_at) FROM st2),
  'status_section_times',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 'query_time_ms', query_time_ms, 'section_times', section_times)
            ORDER BY fetched_at)
     FROM st2
     WHERE (started_at >= timestamptz '2026-12-09 01:30:00+00' AND started_at < timestamptz '2026-12-09 01:40:00+00')
        OR (started_at >= timestamptz '2026-12-09 02:00:00+00' AND started_at < timestamptz '2026-12-09 02:10:00+00')
        OR (started_at >= timestamptz '2026-12-09 03:00:00+00' AND started_at < timestamptz '2026-12-09 03:10:00+00')
        OR (started_at >= timestamptz '2026-12-09 04:00:00+00' AND started_at < timestamptz '2026-12-09 04:10:00+00')),
  'usage_split',
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.period DESC, x.half) FROM (
       SELECT period, half, count(*) AS n, count(*) FILTER (WHERE has_error) AS errors,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY s_past_half) AS s_median,
              min(s_past_half) AS s_min, max(s_past_half) AS s_max
       FROM us GROUP BY period, half) x),
  'usage_rows',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 's_past_half', s_past_half, 'error', has_error)
            ORDER BY fetched_at) FROM us),
  'probe_and_dispatcher',
    (SELECT jsonb_agg(to_jsonb(y) ORDER BY y.jobname, y.period DESC, y.slot) FROM (
       SELECT jobname, period, slot, count(*) AS n,
              count(*) FILTER (WHERE status <> 'succeeded') AS failures,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY dur_ms)::numeric, 1) AS dur_ms_median,
              round(max(dur_ms)::numeric, 1) AS dur_ms_max
       FROM jr GROUP BY jobname, period, slot) y)
));
```

## The output, whole

```text
[db-query] PROD (Supabase Pro) — READ ONLY — statement_timeout=15s
SET
SET
SET
{
    "read_at": "2026-12-09T04:46:23.181583+00:00",
    "usage_rows": [
        {
            "error": false,
            "fetched_at": "2026-12-08T05:01:08.085347+00:00",
            "s_past_half": 68.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T05:31:06.748581+00:00",
            "s_past_half": 66.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T06:01:14.555015+00:00",
            "s_past_half": 74.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T06:31:05.247436+00:00",
            "s_past_half": 65.2
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T07:01:02.057982+00:00",
            "s_past_half": 62.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T07:31:06.65676+00:00",
            "s_past_half": 66.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T08:01:02.748267+00:00",
            "s_past_half": 62.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T08:31:06.382622+00:00",
            "s_past_half": 66.4
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T09:01:06.86531+00:00",
            "s_past_half": 66.9
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T09:31:07.548703+00:00",
            "s_past_half": 67.5
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T10:01:02.58203+00:00",
            "s_past_half": 62.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T10:31:05.593662+00:00",
            "s_past_half": 65.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T11:01:03.020893+00:00",
            "s_past_half": 63.0
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T11:31:03.137912+00:00",
            "s_past_half": 63.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T12:01:05.646048+00:00",
            "s_past_half": 65.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T12:31:03.367616+00:00",
            "s_past_half": 63.4
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T13:01:08.780245+00:00",
            "s_past_half": 68.8
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T13:31:06.096039+00:00",
            "s_past_half": 66.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T14:01:10.525799+00:00",
            "s_past_half": 70.5
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T14:31:05.241975+00:00",
            "s_past_half": 65.2
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T15:01:07.629658+00:00",
            "s_past_half": 67.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T15:31:01.341429+00:00",
            "s_past_half": 61.3
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T16:01:04.744332+00:00",
            "s_past_half": 64.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T16:31:04.790541+00:00",
            "s_past_half": 64.8
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T17:01:03.572857+00:00",
            "s_past_half": 63.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T17:31:09.068294+00:00",
            "s_past_half": 69.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T18:01:03.739057+00:00",
            "s_past_half": 63.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T18:31:04.274049+00:00",
            "s_past_half": 64.3
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T19:01:06.336007+00:00",
            "s_past_half": 66.3
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T19:31:04.413091+00:00",
            "s_past_half": 64.4
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T20:01:07.492852+00:00",
            "s_past_half": 67.5
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T20:30:59.796796+00:00",
            "s_past_half": 59.8
        },
        {
            "error": true,
            "fetched_at": "2026-12-08T21:01:03.738545+00:00",
            "s_past_half": 63.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T21:31:02.434414+00:00",
            "s_past_half": 62.4
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T22:01:02.46312+00:00",
            "s_past_half": 62.5
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T22:31:05.041198+00:00",
            "s_past_half": 65.0
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T23:01:10.486561+00:00",
            "s_past_half": 70.5
        },
        {
            "error": false,
            "fetched_at": "2026-12-08T23:31:03.176093+00:00",
            "s_past_half": 63.2
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T00:01:41.308466+00:00",
            "s_past_half": 101.3
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T00:31:05.554319+00:00",
            "s_past_half": 65.6
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T01:00:59.936914+00:00",
            "s_past_half": 59.9
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T01:31:05.264745+00:00",
            "s_past_half": 65.3
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T02:01:06.703349+00:00",
            "s_past_half": 66.7
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T02:31:03.140484+00:00",
            "s_past_half": 63.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T03:00:48.020056+00:00",
            "s_past_half": 48.0
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T03:31:05.057555+00:00",
            "s_past_half": 65.1
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T04:00:48.921712+00:00",
            "s_past_half": 48.9
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T04:31:02.615381+00:00",
            "s_past_half": 62.6
        }
    ],
    "status_rows": [
        {
            "id": 6999,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T05:01:30.467272+00:00",
            "started_at": "2026-12-08T05:01:08.964272+00:00",
            "query_time_ms": 21503,
            "start_s_past_half": 69.0
        },
        {
            "id": 7000,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T05:31:29.280287+00:00",
            "started_at": "2026-12-08T05:31:07.658287+00:00",
            "query_time_ms": 21622,
            "start_s_past_half": 67.7
        },
        {
            "id": 7001,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T06:01:35.399047+00:00",
            "started_at": "2026-12-08T06:01:15.024047+00:00",
            "query_time_ms": 20375,
            "start_s_past_half": 75.0
        },
        {
            "id": 7002,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T06:31:29.364949+00:00",
            "started_at": "2026-12-08T06:31:05.768949+00:00",
            "query_time_ms": 23596,
            "start_s_past_half": 65.8
        },
        {
            "id": 7003,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T07:01:40.455867+00:00",
            "started_at": "2026-12-08T07:01:02.433867+00:00",
            "query_time_ms": 38022,
            "start_s_past_half": 62.4
        },
        {
            "id": 7004,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T07:31:25.729491+00:00",
            "started_at": "2026-12-08T07:31:07.212491+00:00",
            "query_time_ms": 18517,
            "start_s_past_half": 67.2
        },
        {
            "id": 7005,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T08:01:17.485561+00:00",
            "started_at": "2026-12-08T08:01:06.898561+00:00",
            "query_time_ms": 10587,
            "start_s_past_half": 66.9
        },
        {
            "id": 7006,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T08:31:17.030503+00:00",
            "started_at": "2026-12-08T08:31:07.114503+00:00",
            "query_time_ms": 9916,
            "start_s_past_half": 67.1
        },
        {
            "id": 7007,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T09:01:22.83485+00:00",
            "started_at": "2026-12-08T09:01:07.58985+00:00",
            "query_time_ms": 15245,
            "start_s_past_half": 67.6
        },
        {
            "id": 7008,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T09:31:24.522343+00:00",
            "started_at": "2026-12-08T09:31:08.188343+00:00",
            "query_time_ms": 16334,
            "start_s_past_half": 68.2
        },
        {
            "id": 7009,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T10:01:22.274944+00:00",
            "started_at": "2026-12-08T10:01:03.243944+00:00",
            "query_time_ms": 19031,
            "start_s_past_half": 63.2
        },
        {
            "id": 7010,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T10:31:34.562511+00:00",
            "started_at": "2026-12-08T10:31:06.192511+00:00",
            "query_time_ms": 28370,
            "start_s_past_half": 66.2
        },
        {
            "id": 7011,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T11:01:25.685726+00:00",
            "started_at": "2026-12-08T11:01:03.514726+00:00",
            "query_time_ms": 22171,
            "start_s_past_half": 63.5
        },
        {
            "id": 7012,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T11:31:18.556954+00:00",
            "started_at": "2026-12-08T11:31:03.663954+00:00",
            "query_time_ms": 14893,
            "start_s_past_half": 63.7
        },
        {
            "id": 7013,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T12:01:29.708583+00:00",
            "started_at": "2026-12-08T12:01:06.170583+00:00",
            "query_time_ms": 23538,
            "start_s_past_half": 66.2
        },
        {
            "id": 7014,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T12:31:26.749002+00:00",
            "started_at": "2026-12-08T12:31:03.955002+00:00",
            "query_time_ms": 22794,
            "start_s_past_half": 64.0
        },
        {
            "id": 7015,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T13:01:41.80216+00:00",
            "started_at": "2026-12-08T13:01:09.55916+00:00",
            "query_time_ms": 32243,
            "start_s_past_half": 69.6
        },
        {
            "id": 7016,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T13:31:27.576944+00:00",
            "started_at": "2026-12-08T13:31:06.777944+00:00",
            "query_time_ms": 20799,
            "start_s_past_half": 66.8
        },
        {
            "id": 7017,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T14:01:24.367929+00:00",
            "started_at": "2026-12-08T14:01:11.199929+00:00",
            "query_time_ms": 13168,
            "start_s_past_half": 71.2
        },
        {
            "id": 7018,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T14:31:24.844071+00:00",
            "started_at": "2026-12-08T14:31:06.957071+00:00",
            "query_time_ms": 17887,
            "start_s_past_half": 67.0
        },
        {
            "id": 7019,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T15:01:18.792949+00:00",
            "started_at": "2026-12-08T15:01:08.183949+00:00",
            "query_time_ms": 10609,
            "start_s_past_half": 68.2
        },
        {
            "id": 7020,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T15:31:14.417935+00:00",
            "started_at": "2026-12-08T15:31:02.819935+00:00",
            "query_time_ms": 11598,
            "start_s_past_half": 62.8
        },
        {
            "id": 7021,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T16:01:27.77144+00:00",
            "started_at": "2026-12-08T16:01:05.55244+00:00",
            "query_time_ms": 22219,
            "start_s_past_half": 65.6
        },
        {
            "id": 7022,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T16:31:22.165908+00:00",
            "started_at": "2026-12-08T16:31:05.989908+00:00",
            "query_time_ms": 16176,
            "start_s_past_half": 66.0
        },
        {
            "id": 7023,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T17:01:26.320507+00:00",
            "started_at": "2026-12-08T17:01:04.501507+00:00",
            "query_time_ms": 21819,
            "start_s_past_half": 64.5
        },
        {
            "id": 7024,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T17:31:49.478302+00:00",
            "started_at": "2026-12-08T17:31:10.566302+00:00",
            "query_time_ms": 38912,
            "start_s_past_half": 70.6
        },
        {
            "id": 7025,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T18:01:30.107363+00:00",
            "started_at": "2026-12-08T18:01:04.306363+00:00",
            "query_time_ms": 25801,
            "start_s_past_half": 64.3
        },
        {
            "id": 7026,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T18:31:18.489172+00:00",
            "started_at": "2026-12-08T18:31:04.823172+00:00",
            "query_time_ms": 13666,
            "start_s_past_half": 64.8
        },
        {
            "id": 7027,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T19:01:17.611514+00:00",
            "started_at": "2026-12-08T19:01:07.107514+00:00",
            "query_time_ms": 10504,
            "start_s_past_half": 67.1
        },
        {
            "id": 7028,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T19:31:27.741714+00:00",
            "started_at": "2026-12-08T19:31:05.265714+00:00",
            "query_time_ms": 22476,
            "start_s_past_half": 65.3
        },
        {
            "id": 7029,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T20:01:27.002315+00:00",
            "started_at": "2026-12-08T20:01:08.909315+00:00",
            "query_time_ms": 18093,
            "start_s_past_half": 68.9
        },
        {
            "id": 7030,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T20:31:23.091319+00:00",
            "started_at": "2026-12-08T20:31:00.757319+00:00",
            "query_time_ms": 22334,
            "start_s_past_half": 60.8
        },
        {
            "id": 7031,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T21:01:23.794554+00:00",
            "started_at": "2026-12-08T21:01:04.445554+00:00",
            "query_time_ms": 19349,
            "start_s_past_half": 64.4
        },
        {
            "id": 7032,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T21:31:40.445265+00:00",
            "started_at": "2026-12-08T21:31:03.421265+00:00",
            "query_time_ms": 37024,
            "start_s_past_half": 63.4
        },
        {
            "id": 7033,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T22:01:23.694513+00:00",
            "started_at": "2026-12-08T22:01:03.014513+00:00",
            "query_time_ms": 20680,
            "start_s_past_half": 63.0
        },
        {
            "id": 7034,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T22:31:25.279868+00:00",
            "started_at": "2026-12-08T22:31:05.704868+00:00",
            "query_time_ms": 19575,
            "start_s_past_half": 65.7
        },
        {
            "id": 7035,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T23:01:32.825925+00:00",
            "started_at": "2026-12-08T23:01:12.012925+00:00",
            "query_time_ms": 20813,
            "start_s_past_half": 72.0
        },
        {
            "id": 7036,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-08T23:31:23.679766+00:00",
            "started_at": "2026-12-08T23:31:04.057766+00:00",
            "query_time_ms": 19622,
            "start_s_past_half": 64.1
        },
        {
            "id": 7037,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-09T00:02:03.770106+00:00",
            "started_at": "2026-12-09T00:01:42.297106+00:00",
            "query_time_ms": 21473,
            "start_s_past_half": 102.3
        },
        {
            "id": 7038,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-09T00:31:22.945656+00:00",
            "started_at": "2026-12-09T00:31:06.390656+00:00",
            "query_time_ms": 16555,
            "start_s_past_half": 66.4
        },
        {
            "id": 7039,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-09T01:01:16.362635+00:00",
            "started_at": "2026-12-09T01:01:00.619635+00:00",
            "query_time_ms": 15743,
            "start_s_past_half": 60.6
        },
        {
            "id": 7040,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-09T01:31:34.286474+00:00",
            "started_at": "2026-12-09T01:31:05.908474+00:00",
            "query_time_ms": 28378,
            "start_s_past_half": 65.9
        },
        {
            "id": 7041,
            "error": false,
            "period": "before",
            "fetched_at": "2026-12-09T02:01:26.027646+00:00",
            "started_at": "2026-12-09T02:01:07.257646+00:00",
            "query_time_ms": 18770,
            "start_s_past_half": 67.3
        },
        {
            "id": 7042,
            "error": false,
            "period": "after",
            "fetched_at": "2026-12-09T03:01:29.412417+00:00",
            "started_at": "2026-12-09T03:00:48.907417+00:00",
            "query_time_ms": 40505,
            "start_s_past_half": 48.9
        },
        {
            "id": 7043,
            "error": false,
            "period": "after",
            "fetched_at": "2026-12-09T04:01:24.893271+00:00",
            "started_at": "2026-12-09T04:00:50.249271+00:00",
            "query_time_ms": 34644,
            "start_s_past_half": 50.2
        }
    ],
    "usage_split": [
        {
            "n": 22,
            "half": ":00",
            "s_max": 101.3,
            "s_min": 59.9,
            "errors": 1,
            "period": "before",
            "s_median": 65.95
        },
        {
            "n": 21,
            "half": ":30",
            "s_max": 69.1,
            "s_min": 59.8,
            "errors": 0,
            "period": "before",
            "s_median": 65.2
        },
        {
            "n": 2,
            "half": ":00",
            "s_max": 48.9,
            "s_min": 48.0,
            "errors": 0,
            "period": "after",
            "s_median": 48.45
        },
        {
            "n": 3,
            "half": ":30",
            "s_max": 65.1,
            "s_min": 62.6,
            "errors": 0,
            "period": "after",
            "s_median": 63.1
        }
    ],
    "status_split": [
        {
            "n": 22,
            "half": ":00",
            "errors": 0,
            "period": "before",
            "qt_max": 38022,
            "qt_median": 20527.5,
            "start_s_max": 102.3,
            "start_s_min": 60.6,
            "start_s_median": 67
        },
        {
            "n": 21,
            "half": ":30",
            "errors": 0,
            "period": "before",
            "qt_max": 38912,
            "qt_median": 19622,
            "start_s_max": 70.6,
            "start_s_min": 60.8,
            "start_s_median": 65.9
        },
        {
            "n": 2,
            "half": ":00",
            "errors": 0,
            "period": "after",
            "qt_max": 40505,
            "qt_median": 37574.5,
            "start_s_max": 50.2,
            "start_s_min": 48.9,
            "start_s_median": 49.55
        }
    ],
    "probe_and_dispatcher": [
        {
            "n": 22,
            "slot": ":01",
            "period": "before",
            "jobname": "box-health-probe",
            "failures": 0,
            "dur_ms_max": 1309.9,
            "dur_ms_median": 179.9
        },
        {
            "n": 21,
            "slot": ":31",
            "period": "before",
            "jobname": "box-health-probe",
            "failures": 0,
            "dur_ms_max": 881.4,
            "dur_ms_median": 160.7
        },
        {
            "n": 1251,
            "slot": "other",
            "period": "before",
            "jobname": "box-health-probe",
            "failures": 0,
            "dur_ms_max": 7836.3,
            "dur_ms_median": 173.3
        },
        {
            "n": 2,
            "slot": ":01",
            "period": "after",
            "jobname": "box-health-probe",
            "failures": 2,
            "dur_ms_max": 10719.8,
            "dur_ms_median": 10360.9
        },
        {
            "n": 3,
            "slot": ":31",
            "period": "after",
            "jobname": "box-health-probe",
            "failures": 0,
            "dur_ms_max": 164.4,
            "dur_ms_median": 157.7
        },
        {
            "n": 141,
            "slot": "other",
            "period": "after",
            "jobname": "box-health-probe",
            "failures": 0,
            "dur_ms_max": 6158.5,
            "dur_ms_median": 169.8
        },
        {
            "n": 22,
            "slot": ":01",
            "period": "before",
            "jobname": "dispatcher-tick",
            "failures": 0,
            "dur_ms_max": 2778.5,
            "dur_ms_median": 668.3
        },
        {
            "n": 21,
            "slot": ":31",
            "period": "before",
            "jobname": "dispatcher-tick",
            "failures": 0,
            "dur_ms_max": 3002.1,
            "dur_ms_median": 364.3
        },
        {
            "n": 604,
            "slot": "other",
            "period": "before",
            "jobname": "dispatcher-tick",
            "failures": 0,
            "dur_ms_max": 17652.8,
            "dur_ms_median": 520.9
        },
        {
            "n": 2,
            "slot": ":01",
            "period": "after",
            "jobname": "dispatcher-tick",
            "failures": 2,
            "dur_ms_max": 10783.7,
            "dur_ms_median": 10397.8
        },
        {
            "n": 3,
            "slot": ":31",
            "period": "after",
            "jobname": "dispatcher-tick",
            "failures": 0,
            "dur_ms_max": 271.3,
            "dur_ms_median": 254.2
        },
        {
            "n": 68,
            "slot": "other",
            "period": "after",
            "jobname": "dispatcher-tick",
            "failures": 0,
            "dur_ms_max": 6856.5,
            "dur_ms_median": 414.7
        }
    ],
    "status_section_times": [
        {
            "fetched_at": "2026-12-09T01:31:34.286474+00:00",
            "query_time_ms": 28378,
            "section_times": {
                "chord": 502,
                "quality": 320,
                "version": 2034,
                "activity": 275,
                "ai_costs": 3961,
                "database": 227,
                "pipelines": 28361,
                "dispatcher": 1678,
                "self_tests": 10072,
                "daily_counts": 154,
                "ec_crawl_health": 502,
                "connection_types": 0,
                "resource_warnings": 119,
                "officials_breakdown": 156,
                "self_tests:cron_state": 2537,
                "self_tests:derived_drift": 2845,
                "self_tests:senate_cohort": 831,
                "self_tests:vote_yes_count": 0,
                "self_tests:anthropic_usage": 0,
                "self_tests:cron_escalations": 4928,
                "self_tests:rebuild_last_run": 2610,
                "self_tests:reference_search": 4313,
                "derived_drift:source_presence": 2844,
                "self_tests:open_comment_cards": 2497,
                "self_tests:open_comment_count": 2844,
                "self_tests:chord_industry_flows": 1744,
                "self_tests:ec_donations_watermark": 1513,
                "self_tests:search_index_freshness": 1061,
                "derived_drift:get_connection_type_counts": 0
            }
        },
        {
            "fetched_at": "2026-12-09T02:01:26.027646+00:00",
            "query_time_ms": 18770,
            "section_times": {
                "chord": 157,
                "quality": 1424,
                "version": 1959,
                "activity": 147,
                "ai_costs": 18435,
                "database": 325,
                "pipelines": 10738,
                "dispatcher": 642,
                "self_tests": 18761,
                "daily_counts": 125,
                "ec_crawl_health": 3307,
                "connection_types": 0,
                "resource_warnings": 401,
                "officials_breakdown": 358,
                "self_tests:cron_state": 1536,
                "self_tests:derived_drift": 1740,
                "self_tests:senate_cohort": 2237,
                "self_tests:vote_yes_count": 0,
                "self_tests:anthropic_usage": 8039,
                "self_tests:cron_escalations": 3077,
                "self_tests:rebuild_last_run": 1598,
                "self_tests:reference_search": 8484,
                "derived_drift:source_presence": 1740,
                "self_tests:open_comment_cards": 1576,
                "self_tests:open_comment_count": 1600,
                "self_tests:chord_industry_flows": 1568,
                "self_tests:ec_donations_watermark": 1543,
                "self_tests:search_index_freshness": 1560,
                "derived_drift:get_connection_type_counts": 0
            }
        },
        {
            "fetched_at": "2026-12-09T03:01:29.412417+00:00",
            "query_time_ms": 40505,
            "section_times": {
                "chord": 122,
                "quality": 266,
                "version": 173,
                "activity": 256,
                "ai_costs": 4697,
                "database": 372,
                "pipelines": 39440,
                "dispatcher": 147,
                "self_tests": 40495,
                "daily_counts": 140,
                "ec_crawl_health": 329,
                "connection_types": 0,
                "resource_warnings": 127,
                "officials_breakdown": 145,
                "self_tests:cron_state": 22369,
                "self_tests:derived_drift": 6846,
                "self_tests:senate_cohort": 1634,
                "self_tests:vote_yes_count": 0,
                "self_tests:anthropic_usage": 1,
                "self_tests:cron_escalations": 29478,
                "self_tests:rebuild_last_run": 24708,
                "self_tests:reference_search": 9383,
                "derived_drift:source_presence": 6845,
                "self_tests:open_comment_cards": 2754,
                "self_tests:open_comment_count": 13886,
                "self_tests:chord_industry_flows": 22593,
                "self_tests:ec_donations_watermark": 3683,
                "self_tests:search_index_freshness": 2217,
                "derived_drift:get_connection_type_counts": 0
            }
        },
        {
            "fetched_at": "2026-12-09T04:01:24.893271+00:00",
            "query_time_ms": 34644,
            "section_times": {
                "chord": 146,
                "quality": 294,
                "version": 184,
                "activity": 128,
                "ai_costs": 2916,
                "database": 384,
                "pipelines": 34636,
                "dispatcher": 155,
                "self_tests": 31820,
                "daily_counts": 115,
                "ec_crawl_health": 142,
                "connection_types": 0,
                "resource_warnings": 96,
                "officials_breakdown": 153,
                "self_tests:cron_state": 12244,
                "self_tests:derived_drift": 12866,
                "self_tests:senate_cohort": 1184,
                "self_tests:vote_yes_count": 0,
                "self_tests:anthropic_usage": 0,
                "self_tests:cron_escalations": 11459,
                "self_tests:rebuild_last_run": 15091,
                "self_tests:reference_search": 15545,
                "derived_drift:source_presence": 12866,
                "self_tests:open_comment_cards": 12278,
                "self_tests:open_comment_count": 13865,
                "self_tests:chord_industry_flows": 11310,
                "self_tests:ec_donations_watermark": 12243,
                "self_tests:search_index_freshness": 12222,
                "derived_drift:get_connection_type_counts": 0
            }
        }
    ],
    "startup_timeouts_since_328064": [
        {
            "runid": 328669,
            "status": "failed",
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T03:01:10.002175+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00",
            "return_message": "job startup timeout"
        },
        {
            "runid": 328670,
            "status": "failed",
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T03:01:10.012138+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00",
            "return_message": "job startup timeout"
        },
        {
            "runid": 328825,
            "status": "failed",
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T04:01:10.723635+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00",
            "return_message": "job startup timeout"
        },
        {
            "runid": 328826,
            "status": "failed",
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T04:01:10.787457+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00",
            "return_message": "job startup timeout"
        }
    ]
}
```

## The after-reads, whole

```text
[db-query] PROD (Supabase Pro) — READ ONLY — statement_timeout=15s
SET
SET
SET
{
    "read_at": "2026-12-09T05:03:10.523054+00:00",
    "usage_newest": [
        "2026-12-09T05:00:41.76385+00:00",
        "2026-12-09T04:31:02.615381+00:00",
        "2026-12-09T04:00:48.921712+00:00"
    ],
    "status_newest": [
        {
            "error": false,
            "fetched_at": "2026-12-09T05:01:09.644585+00:00",
            "started_at": "2026-12-09T05:00:42.481585+00:00",
            "query_time_ms": 27163
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T04:01:24.893271+00:00",
            "started_at": "2026-12-09T04:00:50.249271+00:00",
            "query_time_ms": 34644
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T03:01:29.412417+00:00",
            "started_at": "2026-12-09T03:00:48.907417+00:00",
            "query_time_ms": 40505
        }
    ],
    "startup_timeouts_since_328064": [
        {
            "runid": 328669,
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T03:01:10.002175+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00"
        },
        {
            "runid": 328670,
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T03:01:10.012138+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00"
        },
        {
            "runid": 328825,
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T04:01:10.723635+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00"
        },
        {
            "runid": 328826,
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T04:01:10.787457+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00"
        }
    ],
    "probe_dispatcher_x1_since_0450": [
        {
            "dur_ms": 7399.9,
            "status": "succeeded",
            "jobname": "box-health-probe",
            "start_time": "2026-12-09T05:01:01.129599+00:00"
        },
        {
            "dur_ms": 6416.8,
            "status": "succeeded",
            "jobname": "dispatcher-tick",
            "start_time": "2026-12-09T05:01:01.133678+00:00"
        }
    ]
}
```

```text
[db-query] PROD (Supabase Pro) — READ ONLY — statement_timeout=15s
SET
SET
SET
{
    "read_at": "2026-12-09T05:34:24.923168+00:00",
    "usage_newest": [
        "2026-12-09T05:30:38.322142+00:00",
        "2026-12-09T05:00:41.76385+00:00",
        "2026-12-09T04:31:02.615381+00:00"
    ],
    "status_newest": [
        {
            "error": false,
            "fetched_at": "2026-12-09T05:30:51.456317+00:00",
            "started_at": "2026-12-09T05:30:39.352317+00:00",
            "query_time_ms": 12104
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T05:01:09.644585+00:00",
            "started_at": "2026-12-09T05:00:42.481585+00:00",
            "query_time_ms": 27163
        },
        {
            "error": false,
            "fetched_at": "2026-12-09T04:01:24.893271+00:00",
            "started_at": "2026-12-09T04:00:50.249271+00:00",
            "query_time_ms": 34644
        }
    ],
    "startup_timeouts_since_328064": [
        {
            "runid": 328669,
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T03:01:10.002175+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00"
        },
        {
            "runid": 328670,
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T03:01:10.012138+00:00",
            "start_time": "2026-12-09T03:01:00.000216+00:00"
        },
        {
            "runid": 328825,
            "jobname": "box-health-probe",
            "end_time": "2026-12-09T04:01:10.723635+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00"
        },
        {
            "runid": 328826,
            "jobname": "dispatcher-tick",
            "end_time": "2026-12-09T04:01:10.787457+00:00",
            "start_time": "2026-12-09T04:01:00.003803+00:00"
        }
    ],
    "probe_dispatcher_x1_since_0450": [
        {
            "dur_ms": 7399.9,
            "status": "succeeded",
            "jobname": "box-health-probe",
            "start_time": "2026-12-09T05:01:01.129599+00:00"
        },
        {
            "dur_ms": 6416.8,
            "status": "succeeded",
            "jobname": "dispatcher-tick",
            "start_time": "2026-12-09T05:01:01.133678+00:00"
        },
        {
            "dur_ms": 109.4,
            "status": "succeeded",
            "jobname": "box-health-probe",
            "start_time": "2026-12-09T05:31:00.387897+00:00"
        },
        {
            "dur_ms": 1229.3,
            "status": "succeeded",
            "jobname": "dispatcher-tick",
            "start_time": "2026-12-09T05:31:00.388665+00:00"
        }
    ]
}
```

The statement both ran:

```sql
-- cc-385 Item 3 after-read: startup timeouts since runid 328064, the newest status rows, and the probe/dispatcher at :01/:31 since the revert.
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'startup_timeouts_since_328064',
    (SELECT coalesce(jsonb_agg(jsonb_build_object('jobname', j.jobname, 'runid', d.runid, 'start_time', d.start_time, 'end_time', d.end_time) ORDER BY d.runid), '[]'::jsonb)
     FROM cron.job_run_details d LEFT JOIN cron.job j ON j.jobid = d.jobid
     WHERE d.runid >= 328064 AND d.return_message ILIKE '%startup timeout%'),
  'status_newest',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 'query_time_ms', query_time_ms, 'error', error IS NOT NULL,
            'started_at', fetched_at - make_interval(secs => query_time_ms / 1000.0)) ORDER BY fetched_at DESC)
     FROM (SELECT * FROM public.status_snapshot ORDER BY fetched_at DESC LIMIT 3) s),
  'usage_newest',
    (SELECT jsonb_agg(fetched_at ORDER BY fetched_at DESC)
     FROM (SELECT fetched_at FROM public.platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 3) u),
  'probe_dispatcher_x1_since_0450',
    (SELECT jsonb_agg(jsonb_build_object('jobname', j.jobname, 'start_time', d.start_time, 'status', d.status,
            'dur_ms', round((extract(epoch FROM (d.end_time - d.start_time)) * 1000)::numeric, 1)) ORDER BY d.start_time, j.jobname)
     FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
     WHERE d.runid > 328825 AND d.start_time > timestamptz '2026-12-09 04:50:00+00'
       AND extract(minute FROM d.start_time) IN (1, 31)
       AND j.jobname IN ('box-health-probe', 'dispatcher-tick'))
));
```

## The ticks after the revert (cc-387)

Read 2026-12-10T01:06:14Z on prod, read-only, two statements through
`node scripts/db-query.mjs --prod --timeout 15s` (S2 and S6 below). The
window starts at the revert's Ready, 04:50:55Z 12-09, so it holds 41 parent
ticks on `*/30`: 05:00Z after a 60-minute gap (the hourly line's last), then
40 after 30-minute gaps.

**Two new pairs.** Since runid 328826, pg_cron logged `job startup timeout`
four times. They are two pairs, each at a launch the status half was running
across. No timeout fell at any other minute or on any other job.

| runid | job | start_time (Z) | end_time (Z) | the status row beside it |
|---|---|---|---|---|
| 331537 | `box-health-probe` | 12-09 21:31:00.000927 | 21:31:10.005240 | started 21:30:37.3, ran 42,718 ms, wrote 21:31:19.4 (30.3-min gap) |
| 331538 | `dispatcher-tick` | 12-09 21:31:00.000927 | 21:31:10.014397 | the same row |
| 331920 | `box-health-probe` | 12-10 00:01:00.002256 | 00:01:10.009564 | started 00:00:50.9, ran 34,505 ms, wrote 00:01:25.4 (30.4-min gap) |
| 331921 | `dispatcher-tick` | 12-10 00:01:00.002256 | 00:01:10.022325 | the same row |

### The table

"Crosses" means the status half was still running at the next minute boundary
(`fetched_at` after `:01:00` / `:31:00`). The probe and the tick named are the
runs launched at that boundary. A failed run's milliseconds are its 10 s
startup timeout.

| ticks | crossed `:01:00` / `:31:00` | of those, probe + tick timed out | probe ms, median / max | tick ms, median / max | status length ms, median (min–max) |
|---|---:|---:|---|---|---|
| crossed | 13 | 2 (21:31Z, 00:01Z) | 325.5 / 17,062.3 | 463.4 / 12,177.8 | 22,459 (18,286–42,718) |
| crossed, the 11 that succeeded | 11 | — | 175.1 / 17,062.3 | 451.5 / 12,177.8 | 21,876 (18,286–27,163) |
| did not cross | 28 | 0 | 125.0 / 2,415.8 | 580.2 / 1,954.1 | 12,871 (8,517–23,383) |
| all | 41 | 2 | | | 16,921 (8,517–42,718) |

Of the 40 ticks after a 30-minute gap, 12 crossed. Besides the two pairs, two
crossing runs went slow without failing: 09:01Z (probe 6,627 ms, tick 5,505 ms)
and 11:31Z (17,062 / 12,178 ms), the second inside the daily backup window.

- **Is the start still about `:00:40`?** Yes. Median 40.3 s past the minute
  over all 41 ticks, range 34.5–56.4 s.
- **Does a 30-minute-gap run that crosses cost anything?** Yes. Two of the 12
  crossings lost the probe and the dispatcher tick to `job startup timeout`
  (21:31Z and 00:01Z), and two more ran them 5.5–17.1 s. The 28 that did not
  cross never ran either past 2.5 s.
- **The longest run seen** is 42,718 ms, at 21:30:37Z–21:31:19Z on a 30-minute
  gap. That is longer than any 60-minute-gap run cc-385 saw (40,505 ms). A run
  crosses when it is longer than about 19–20 s, the time from its start to the
  boundary. The median run is 16.9 s, so it has about 3 s of margin.

### What moved the start: one attempt, as far as it reads

- **The usage half's own duration is not stored.** `platform_usage_snapshot.payload`
  has no duration key. Its inner stamps bracket it, though: the earliest
  `recorded_at` / `verified_at` / `fetched_at` / `checked_at` is when the
  first sub-fetch landed, and the row's `fetched_at` is when it ended (S6).
- **The status half starts after the usage row.** In all 41 ticks the start
  came 0.46–2.76 s (median 1.02 s) after the usage row's insert, as cc-385's
  "How to read the rows" says.
- **The usage half did not get shorter. What moved is the time before its
  first stamp.** In seconds past the half hour:

  | ticks | first inner stamp | usage row | span |
  |---|---|---|---|
  | before 02:20Z (12-08 20:01Z → 12-09 02:01Z, 13 rows) | +40.5 to +41.5 | +59.8 to +101.3 | 19.3–60.4 s (median ~24) |
  | the hourly line's parent (03:00Z, 04:00Z) | +22.8, +22.8 | +48.0, +48.9 | 25.3, 26.1 s |
  | `/usage` alone at `:30` on the hourly line (02:31Z → 04:31Z) | +41.5 to +41.7 | +62.6 to +65.1 | 21.1–23.4 s |
  | since the revert (05:00Z 12-09 → 01:00Z 12-10, 41 rows) | +12.5 to +13.3 (11:30Z +17.3) | +33.6 to +54.0 | 20.8–37.5 s |

  So the about 28 s the start moved sits in front of the usage half's first
  sub-fetch: either Vercel invoking the route later, or the route's own
  preamble. It moved in two steps, each at a deploy: −18 s at cc-381's (the
  parent only), and −10 s more at the revert's. Since the revert runs the
  same code as before 02:20Z, the code alone does not explain it.
- **Vercel does not give the invocation's start.** One
  `pnpm dlx vercel@latest logs https://civitics-civitics.vercel.app --json`
  (01:08Z) returned 51 log rows, 00:38:18Z → 01:06:23Z. None of them is
  `/api/cron/platform-snapshot`, although the 01:00Z tick fell inside that
  window. The CLI's window is about an hour and 100 rows, so this cannot be
  read after the fact. Stopped here, as the prompt asked.

### cc-381's owed line is void

cc-381 owed "a day on the hourly status half" (after 2026-12-10T00:00Z). The
hourly half was reverted at 04:50:55Z 12-09, so that day will never exist.
The line is **void**. The board cannot retire it. `scripts/board.mjs` clears
an owed entry only on a `done.log` receipt row for its FIX, dated on or after
the entry's `after`. FIX-1411 is open, and a receipt row would close it. So
the entry stays outstanding on the board, and this paragraph is the record
that it is void.

FIX-1411 stays open.

### Every tick

| fetched_at (Z) | start | length ms | gap min | crosses | probe | tick |
|---|---|---:|---:|---|---|---|
| 12-09 05:01:09 | 05:00:42.4 | 27,163 | 60 (cc-385) | **05:01** | 7,399.9 | 6,416.8 |
| 12-09 05:30:51 | 05:30:39.3 | 12,104 | 29.7 | — | 109.4 | 1,229.3 |
| 12-09 06:00:58 | 06:00:35.4 | 23,383 | 30.1 | — | 290.1 | 1,640.8 |
| 12-09 06:30:56 | 06:30:36.4 | 19,627 | 30 | — | 338 | 456.4 |
| 12-09 07:01:02 | 07:00:38.7 | 23,741 | 30.1 | **07:01** | 175.1 | 373.5 |
| 12-09 07:30:46 | 07:30:34.8 | 11,187 | 29.7 | — | 116.4 | 1,471.3 |
| 12-09 08:00:57 | 08:00:41.9 | 15,596 | 30.2 | — | 118.2 | 1,849.3 |
| 12-09 08:30:42 | 08:30:34.4 | 8,517 | 29.8 | — | 145.4 | 583.2 |
| 12-09 09:01:14 | 09:00:51.0 | 23,324 | 30.5 | **09:01** | 6,626.8 | 5,505.4 |
| 12-09 09:30:47 | 09:30:34.8 | 12,767 | 29.6 | — | 104.7 | 758.8 |
| 12-09 10:00:57 | 10:00:40.2 | 16,927 | 30.2 | — | 192.6 | 577.1 |
| 12-09 10:30:55 | 10:30:37.9 | 17,162 | 30 | — | 97.7 | 900.7 |
| 12-09 11:00:58 | 11:00:38.1 | 20,171 | 30.1 | — | 183.5 | 1,954.1 |
| 12-09 11:31:14 | 11:30:56.4 | 18,286 | 30.3 | **11:31** | 17,062.3 | 12,177.8 |
| 12-09 12:00:52 | 12:00:41.6 | 10,482 | 29.6 | — | 297.7 | 845.6 |
| 12-09 12:30:54 | 12:30:37.3 | 16,921 | 30 | — | 87.5 | 253.9 |
| 12-09 13:00:53 | 13:00:40.7 | 12,878 | 30 | — | 183.7 | 311.5 |
| 12-09 13:30:55 | 13:30:38.7 | 16,899 | 30 | — | 102.1 | 998.4 |
| 12-09 14:01:03 | 14:00:44.7 | 18,826 | 30.1 | **14:01** | 130.7 | 250 |
| 12-09 14:31:03 | 14:30:38.4 | 24,878 | 30 | **14:31** | 146.4 | 463.4 |
| 12-09 15:00:57 | 15:00:45.4 | 11,733 | 29.9 | — | 72.2 | 398 |
| 12-09 15:31:04 | 15:30:41.7 | 22,459 | 30.1 | **15:31** | 547.6 | 440 |
| 12-09 16:00:53 | 16:00:40.8 | 12,185 | 29.8 | — | 205.9 | 473.8 |
| 12-09 16:30:49 | 16:30:40.4 | 9,501 | 29.9 | — | 124.7 | 338.2 |
| 12-09 17:00:50 | 17:00:41.0 | 9,082 | 30 | — | 122.3 | 927.4 |
| 12-09 17:30:50 | 17:30:36.8 | 13,717 | 30 | — | 125.2 | 1,079.3 |
| 12-09 18:01:04 | 18:00:44.0 | 20,653 | 30.2 | **18:01** | 150.8 | 334.4 |
| 12-09 18:31:01 | 18:30:40.7 | 20,759 | 29.9 | **18:31** | 325.5 | 965.8 |
| 12-09 19:00:56 | 19:00:42.4 | 13,964 | 29.9 | — | 131.7 | 458.8 |
| 12-09 19:30:59 | 19:30:39.0 | 20,098 | 30 | — | 182.3 | 350.3 |
| 12-09 20:01:04 | 20:00:42.8 | 21,876 | 30.1 | **20:01** | 101 | 448.4 |
| 12-09 20:30:47 | 20:30:35.1 | 12,144 | 29.7 | — | 108.4 | 475.4 |
| 12-09 21:01:00 | 21:00:41.6 | 19,318 | 30.2 | **21:01** | 106.4 | 451.5 |
| 12-09 21:31:19 | 21:30:37.2 | 42,718 | 30.3 | **21:31** | **failed** 10,004.3 | **failed** 10,013.5 |
| 12-09 22:00:50 | 22:00:35.7 | 14,928 | 29.5 | — | 93.3 | 940.5 |
| 12-09 22:30:50 | 22:30:38.5 | 12,280 | 30 | — | 81.8 | 282.1 |
| 12-09 23:00:51 | 23:00:38.1 | 12,864 | 30 | — | 95.5 | 347 |
| 12-09 23:30:59 | 23:30:39.2 | 20,420 | 30.1 | — | 2,415.8 | 1,033.9 |
| 12-10 00:01:25 | 00:00:50.8 | 34,505 | 30.4 | **00:01** | **failed** 10,007.3 | **failed** 10,020.1 |
| 12-10 00:30:52 | 00:30:40.3 | 12,158 | 29.5 | — | 700.4 | 488.7 |
| 12-10 01:00:51 | 01:00:40.8 | 10,863 | 30 | — | 216.1 | 417.5 |

### The statements

S2, the ticks, the pairs and the usage payload's keys:

```sql
-- cc-387 S2 (Item 2): every status_snapshot row since the revert's Ready (04:50:55Z 12-09), its start
-- (fetched_at - query_time_ms) and length, the minutes since the previous row; for each, the
-- box-health-probe (jobid 53, * * * * *) and dispatcher-tick (jobid 58, 1-59/2) runs launched at the
-- first minute boundary inside or after the run; every job startup timeout since runid 328826; and,
-- for the start question, platform_usage_snapshot's rows and its newest payload's top-level keys.
WITH
s AS (
  SELECT id, fetched_at, query_time_ms, error IS NOT NULL AS has_error,
         fetched_at - make_interval(secs => query_time_ms / 1000.0) AS started_at,
         round((extract(epoch FROM fetched_at - lag(fetched_at) OVER (ORDER BY fetched_at)) / 60)::numeric, 1) AS gap_min
  FROM public.status_snapshot
  WHERE fetched_at > timestamptz '2026-12-09 04:20:00+00'
),
s2 AS (
  SELECT s.*,
         date_trunc('minute', started_at) + interval '1 minute' AS boundary
  FROM s WHERE fetched_at > timestamptz '2026-12-09 04:50:55+00'
),
x AS (
  SELECT s2.*,
         round((extract(epoch FROM started_at) - 60 * floor(extract(epoch FROM started_at) / 60))::numeric, 1) AS start_s_past_min,
         (fetched_at > boundary) AS crossed,
         extract(minute FROM boundary)::int AS boundary_minute,
         p.start_time AS probe_start, p.status AS probe_status,
         round((extract(epoch FROM (p.end_time - p.start_time)) * 1000)::numeric, 1) AS probe_ms,
         t.start_time AS tick_start, t.status AS tick_status,
         round((extract(epoch FROM (t.end_time - t.start_time)) * 1000)::numeric, 1) AS tick_ms
  FROM s2
  LEFT JOIN LATERAL (
    SELECT d.start_time, d.end_time, d.status FROM cron.job_run_details d
     WHERE d.runid > 328700 AND d.jobid = 53
       AND d.start_time >= s2.boundary AND d.start_time < s2.boundary + interval '1 minute'
     ORDER BY d.start_time LIMIT 1) p ON true
  LEFT JOIN LATERAL (
    SELECT d.start_time, d.end_time, d.status FROM cron.job_run_details d
     WHERE d.runid > 328700 AND d.jobid = 58
       AND d.start_time >= s2.boundary AND d.start_time < s2.boundary + interval '2 minutes'
     ORDER BY d.start_time LIMIT 1) t ON true
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'ticks', (SELECT jsonb_agg(jsonb_build_object(
       'fetched_at', fetched_at, 'started_at', started_at, 'start_s_past_min', start_s_past_min,
       'query_time_ms', query_time_ms, 'gap_min', gap_min, 'error', has_error,
       'boundary', to_char(boundary AT TIME ZONE 'UTC', 'HH24:MI'), 'crossed', crossed,
       'probe', jsonb_build_object('start', probe_start, 'status', probe_status, 'ms', probe_ms),
       'tick',  jsonb_build_object('start', tick_start, 'status', tick_status, 'ms', tick_ms))
       ORDER BY fetched_at) FROM x),
  'startup_timeouts_since_328826',
    (SELECT coalesce(jsonb_agg(jsonb_build_object('runid', d.runid, 'jobid', d.jobid, 'jobname', j.jobname,
            'start_time', d.start_time, 'end_time', d.end_time) ORDER BY d.runid), '[]'::jsonb)
     FROM cron.job_run_details d LEFT JOIN cron.job j ON j.jobid = d.jobid
     WHERE d.runid > 328826 AND d.status = 'failed' AND d.return_message ILIKE '%startup timeout%'),
  'usage_rows',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 'error', error IS NOT NULL) ORDER BY fetched_at)
     FROM public.platform_usage_snapshot WHERE fetched_at > timestamptz '2026-12-09 04:50:55+00'),
  'usage_payload_keys',
    (SELECT jsonb_object_agg(k, jsonb_typeof(u.payload->k))
     FROM (SELECT payload FROM public.platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 1) u,
          jsonb_object_keys(u.payload) k),
  'usage_payload_timing_paths',
    (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('key', p->'key',
              'value', CASE WHEN jsonb_typeof(p->'value') IN ('object', 'array') THEN to_jsonb(jsonb_typeof(p->'value')) ELSE p->'value' END)), '[]'::jsonb)
     FROM (SELECT payload FROM public.platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 1) u,
          jsonb_path_query(u.payload, 'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "(ms|_at$|duration|elapsed|took|time)" flag "i")') p)
));
```

S6, the usage half bracketed by its inner stamps:

```sql
-- cc-387 S6 (Item 2, the start): each platform_usage_snapshot row from 12-08 20:00Z, with the earliest and
-- latest instant stamped inside its payload (any *_at / timestamp key) — the usage half's own span, bracketed.
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
      'fetched_at', u.fetched_at,
      'payload_timestamp', u.payload->>'timestamp',
      'inner_min', (SELECT min((p->>'value')::timestamptz) FROM jsonb_path_query(u.payload,
                     'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(recorded_at|verified_at|fetched_at|checked_at)$")') p
                    WHERE jsonb_typeof(p->'value') = 'string' AND (p->>'value') ~ '^\d{4}-\d\d-\d\dT'
                      AND (p->>'value')::timestamptz > u.fetched_at - interval '5 minutes'),
      'inner_max', (SELECT max((p->>'value')::timestamptz) FROM jsonb_path_query(u.payload,
                     'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(recorded_at|verified_at|fetched_at|checked_at)$")') p
                    WHERE jsonb_typeof(p->'value') = 'string' AND (p->>'value') ~ '^\d{4}-\d\d-\d\dT'
                      AND (p->>'value')::timestamptz <= u.fetched_at + interval '5 minutes'))
      ORDER BY u.fetched_at)
    FROM public.platform_usage_snapshot u
   WHERE u.fetched_at > timestamptz '2026-12-08 20:00:00+00')
));
```

## The ticks 12-10 (cc-389)

Read 2026-12-11T01:38:20Z on prod, read-only. One statement went through
`node scripts/db-query.mjs --prod --timeout 15s`: cc-387's S2 with its
floors moved to 01:00Z 12-10 and runid 331921 (below). It returned 50 parent
ticks, 01:00:51Z 12-10 → 01:31:02Z 12-11, each after a 29.3–30.6-minute gap.
The first row (7084, 01:00:51Z) is cc-387's last, read again here as the
floor. The newest row was 7.3 minutes old at the read, so the snapshot is
running.

**Three pairs since 01:00Z.** Since runid 331921, pg_cron logged `job startup
timeout` six times. That is three pairs. Each pair is `box-health-probe` +
`dispatcher-tick` at second 0 of `:01`, with a status run across it. No
timeout fell at any other minute or on any other job.

| runid | job | start_time (Z) | end_time (Z) | the status row beside it |
|---|---|---|---|---|
| 332240 | `box-health-probe` | 12-10 02:01:00.016230 | 02:01:10.017709 | id 7086: started 02:00:53.6, ran 41,004 ms, wrote 02:01:34.6 (30.6-min gap) |
| 332241 | `dispatcher-tick` | 12-10 02:01:00.016230 | 02:01:18.511246 | the same row |
| 334699 | `box-health-probe` | 12-10 18:01:00.006588 | 18:01:10.008249 | id 7118: started 18:00:46.8, ran 37,026 ms, wrote 18:01:23.8 (30.4-min gap) |
| 334700 | `dispatcher-tick` | 12-10 18:01:00.006588 | 18:01:10.018396 | the same row |
| 335767 | `box-health-probe` | 12-11 01:01:00.003626 | 01:01:13.646404 | id 7132: started 01:00:52.0, ran 28,634 ms, wrote 01:01:20.6 (30.4-min gap) |
| 335768 | `dispatcher-tick` | 12-11 01:01:00.003626 | 01:01:13.704672 | the same row |

- The 02:01Z pair is cc-388's.
- The 18:01Z pair is the "18:00Z hour of 12-10" in
  `docs/receipts/2026-12-11.md` §9.
- The 01:01Z 12-11 pair came after those receipts were written (21:19Z
  12-10), so it is new here. Both its rows took 13.6–13.7 s to fail, not the
  usual 10.0 s.
- Since the revert (04:50:55Z 12-09) there have been five pairs: 21:31Z
  12-09; 00:01Z, 02:01Z and 18:01Z 12-10; and 01:01Z 12-11.

**Do any two pairs fall within 60 minutes of each other? No.** The closest
two are 00:01Z and 02:01Z 12-10, 2 h apart. The next gaps are 16 h (02:01Z →
18:01Z) and 7 h (18:01Z → 01:01Z 12-11). No 60-minute window holds more than
one pair, which is two rows. The census's narrowed rule counts three, and a
named pair is not counted at all.

### The table

| ticks | n | probe + tick timed out | probe ms, median / max | tick ms, median / max | status length ms, median (min–max) |
|---|---:|---:|---|---|---|
| crossed `:01:00` / `:31:00` | 22 (16 at `:01`, 6 at `:31`) | 3 (02:01Z, 18:01Z, 01:01Z) | 1,758.7 / 13,642.8 | 2,239.2 / 18,495.0 | 23,467 (17,545–41,004) |
| crossed, the 19 that succeeded | 19 | — | 1,532.3 / 11,687.2 | 1,374.5 / 10,856.6 | 22,276 (17,545–33,162) |
| did not cross | 28 | 0 | 130.7 / 8,008.1 | 635.3 / 9,226.8 | 15,817 (10,695–21,467) |
| all | 50 | 3 | 170.2 / 13,642.8 | 895.3 / 18,495.0 | 18,326 (10,695–41,004) |

- **The start is still about `:00:40`.** The median is 41.0 s past the minute
  over all 50 ticks, with a range of 32.7–56.2 s.
- **Crossing still costs.** Three of the 22 crossings lost the probe and the
  tick to `job startup timeout`. Five more ran them 5.6–11.7 s (04:01Z,
  09:01Z, 14:01Z, 23:01Z 12-10, 00:01Z 12-11).
- **Not crossing no longer means fast.** This is new beside cc-387's "never
  past 2.5 s". Three runs that did not cross were slow too: 06:01Z
  (3,557 / 5,940 ms), 19:31Z (8,008 / 9,227 ms) and 22:01Z (1,783 / 3,029 ms).
- **The margin is the same.** The shortest run that crossed was 17.5 s, and
  the longest that did not was 21.5 s (20:30:38Z, which started early).

### The run's length by hour of day

Hours are the run's start, in UTC. Bold means the run crossed the next
minute boundary; ✕ marks a failed pair. Hour 01 holds both days' runs, and
hour 00 holds 12-11's only.

| hour (Z) | the runs, s (start :00 / :30; **crossed**, failed pair ✕) | median s | over 20 s |
|---|---|---:|---:|
| 00 | **32.0** · 19.0 | 25.5 | 1 |
| 01 | 12-10 10.9 · 12-10 13.9 · 12-11 **28.6** ✕ · 12-11 **23.8** | 18.9 | 2 |
| 02 | **41.0** ✕ · 14.6 | 27.8 | 1 |
| 03 | 16.9 · 16.3 | 16.6 | 0 |
| 04 | **26.1** · 18.9 | 22.5 | 1 |
| 05 | 17.0 · **18.7** | 17.8 | 0 |
| 06 | 15.2 · 18.9 | 17.1 | 0 |
| 07 | **19.3** · 10.7 | 15.0 | 0 |
| 08 | 13.2 · 12.8 | 13.0 | 0 |
| 09 | **33.2** · 16.8 | 25.0 | 1 |
| 10 | **23.1** · **22.0** | 22.6 | 2 |
| 11 | **17.6** · 13.8 | 15.7 | 0 |
| 12 | **17.5** · 16.8 | 17.2 | 0 |
| 13 | 15.3 · 12.8 | 14.1 | 0 |
| 14 | **31.5** · **21.5** | 26.5 | 2 |
| 15 | **24.5** · **19.0** | 21.8 | 1 |
| 16 | 16.5 · **22.3** | 19.4 | 1 |
| 17 | **22.2** · 18.5 | 20.3 | 1 |
| 18 | **37.0** ✕ · 15.4 | 26.2 | 1 |
| 19 | 12.1 · 16.4 | 14.2 | 0 |
| 20 | **19.3** · 21.5 | 20.4 | 1 |
| 21 | **24.8** · 17.4 | 21.1 | 1 |
| 22 | 13.3 · 14.7 | 14.0 | 0 |
| 23 | **29.0** · 18.2 | 23.6 | 1 |
**Over 20 s: 17 of 50.** By time past the hour:

| run starts at | runs | median ms | over 20 s | over 30 s | crossed |
|---|---:|---:|---:|---:|---:|
| `:00` | 25 | 19,346 | 12 | 5 | 16 |
| `:30` | 25 | 17,423 | 5 | 0 | 6 |

**Do the long runs keep to the same hours? No.**
- **By hour of day, no.** The five runs over 30 s started at 02:00Z, 09:00Z,
  14:00Z and 18:00Z 12-10 and 00:00Z 12-11. The pairs came at 02:01Z,
  18:01Z and 01:01Z. Of the earlier pairs' hours, 02:00Z repeated as a
  pair, and 00:00Z repeated as a long run: 32.0 s on 12-11, crossed, no
  failure. 21:30Z 12-10 ran 17.4 s.
- **By time past the hour, yes.** They keep to the top of the hour: the
  `:00` run is the long one, and every run over 30 s, every pair since 12-10
  and 16 of the 22 crossings are `:00` runs.
- **Why the `:00` run is longer is not read here.** Hypothesis: the hourly
  pg_cron and GHA work that starts at `:00` contends with it.

FIX-1411 stays open.

### Every tick (cc-389)

| id | fetched_at (Z) | start | length ms | gap min | crosses | probe | tick |
|---|---|---|---:|---:|---|---|---|
| 7084 | 12-10 01:00:51 | 01:00:40.8 | 10,863 | 30 | — | 216.1 | 417.5 |
| 7085 | 12-10 01:30:56 | 01:30:42.5 | 13,901 | 30.1 | — | 119.7 | 922.8 |
| 7086 | 12-10 02:01:34 | 02:00:53.6 | 41,004 | 30.6 | **02:01** | **failed** 10,001.5 | **failed** 18,495 |
| 7087 | 12-10 02:30:51 | 02:30:37.1 | 14,591 | 29.3 | — | 147.1 | 1,624.2 |
| 7088 | 12-10 03:00:56 | 03:00:39.9 | 16,912 | 30.1 | — | 122.5 | 284.7 |
| 7089 | 12-10 03:30:55 | 03:30:38.8 | 16,258 | 30 | — | 111.7 | 1,193.3 |
| 7090 | 12-10 04:01:09 | 04:00:43.7 | 26,068 | 30.2 | **04:01** | 7,293.1 | 5,559.1 |
| 7091 | 12-10 04:30:51 | 04:30:32.6 | 18,898 | 29.7 | — | 133.9 | 426.1 |
| 7092 | 12-10 05:00:54 | 05:00:37.6 | 16,956 | 30.1 | — | 119.4 | 964.2 |
| 7093 | 12-10 05:31:00 | 05:30:42.2 | 18,694 | 30.1 | **05:31** | 193.5 | 299.3 |
| 7094 | 12-10 06:00:53 | 06:00:38.4 | 15,193 | 29.9 | — | 3,557.1 | 5,940.3 |
| 7095 | 12-10 06:30:55 | 06:30:36.0 | 18,922 | 30 | — | 140.3 | 685.2 |
| 7096 | 12-10 07:01:04 | 07:00:44.8 | 19,346 | 30.2 | **07:01** | 923.8 | 768.6 |
| 7097 | 12-10 07:30:47 | 07:30:36.4 | 10,695 | 29.7 | — | 162.2 | 648.7 |
| 7098 | 12-10 08:00:55 | 08:00:41.9 | 13,172 | 30.1 | — | 84.1 | 255.4 |
| 7099 | 12-10 08:30:59 | 08:30:46.3 | 12,811 | 30.1 | — | 124.7 | 579 |
| 7100 | 12-10 09:01:16 | 09:00:43.7 | 33,162 | 30.3 | **09:01** | 11,687.2 | 8,750.9 |
| 7101 | 12-10 09:30:54 | 09:30:38.0 | 16,806 | 29.6 | — | 84.2 | 264.1 |
| 7102 | 12-10 10:01:11 | 10:00:47.9 | 23,096 | 30.3 | **10:01** | 1,576.6 | 1,749.5 |
| 7103 | 12-10 10:31:01 | 10:30:39.2 | 22,019 | 29.8 | **10:31** | 125.7 | 1,374.5 |
| 7104 | 12-10 11:01:07 | 11:00:50.0 | 17,608 | 30.1 | **11:01** | 2,777.9 | 3,951.2 |
| 7105 | 12-10 11:30:48 | 11:30:34.3 | 13,804 | 29.7 | — | 122.5 | 309.4 |
| 7106 | 12-10 12:01:02 | 12:00:45.1 | 17,545 | 30.2 | **12:01** | 619.7 | 461.5 |
| 7107 | 12-10 12:30:58 | 12:30:41.6 | 16,778 | 29.9 | — | 130.4 | 327.2 |
| 7108 | 12-10 13:00:56 | 13:00:40.8 | 15,320 | 30 | — | 122.8 | 825.3 |
| 7109 | 12-10 13:30:53 | 13:30:41.0 | 12,802 | 30 | — | 761.7 | 2,342.9 |
| 7110 | 12-10 14:01:25 | 14:00:53.9 | 31,505 | 30.5 | **14:01** | 9,558.7 | 9,195.1 |
| 7111 | 12-10 14:31:11 | 14:30:50.4 | 21,507 | 29.8 | **14:31** | 1,984.6 | 970 |
| 7112 | 12-10 15:01:07 | 15:00:43.2 | 24,501 | 29.9 | **15:01** | 340.9 | 972.3 |
| 7113 | 12-10 15:31:15 | 15:30:56.2 | 19,031 | 30.1 | **15:31** | 1,278.4 | 4,987.9 |
| 7114 | 12-10 16:00:55 | 16:00:39.4 | 16,509 | 29.7 | — | 130.9 | 343.9 |
| 7115 | 12-10 16:31:04 | 16:30:41.9 | 22,276 | 30.1 | **16:31** | 137.1 | 457.4 |
| 7116 | 12-10 17:01:02 | 17:00:40.1 | 22,202 | 30 | **17:01** | 125.5 | 489 |
| 7117 | 12-10 17:30:59 | 17:30:40.6 | 18,492 | 29.9 | — | 143.8 | 581 |
| 7118 | 12-10 18:01:23 | 18:00:46.8 | 37,026 | 30.4 | **18:01** | **failed** 10,001.7 | **failed** 10,011.8 |
| 7119 | 12-10 18:30:57 | 18:30:41.9 | 15,376 | 29.6 | — | 210.9 | 1,242 |
| 7120 | 12-10 19:00:49 | 19:00:37.8 | 12,080 | 29.9 | — | 83.9 | 763.2 |
| 7121 | 12-10 19:30:55 | 19:30:39.1 | 16,400 | 30.1 | — | 8,008.1 | 9,226.8 |
| 7122 | 12-10 20:01:02 | 20:00:43.4 | 19,311 | 30.1 | **20:01** | 1,940.8 | 867.8 |
| 7123 | 12-10 20:30:59 | 20:30:38.2 | 21,467 | 29.9 | — | 151.9 | 284 |
| 7124 | 12-10 21:01:06 | 21:00:41.4 | 24,831 | 30.1 | **21:01** | 111.3 | 797.7 |
| 7125 | 12-10 21:30:57 | 21:30:40.3 | 17,423 | 29.9 | — | 88.7 | 264.5 |
| 7126 | 12-10 22:00:57 | 22:00:43.7 | 13,335 | 30 | — | 1,782.5 | 3,028.9 |
| 7127 | 12-10 22:30:52 | 22:30:37.6 | 14,659 | 29.9 | — | 95.2 | 1,173 |
| 7128 | 12-10 23:01:09 | 23:00:40.3 | 29,007 | 30.3 | **23:01** | 11,265 | 10,856.6 |
| 7129 | 12-10 23:30:56 | 23:30:38.2 | 18,160 | 29.8 | — | 111.8 | 621.9 |
| 7130 | 12-11 00:01:18 | 00:00:46.6 | 32,032 | 30.4 | **00:01** | 11,486.9 | 6,812.3 |
| 7131 | 12-11 00:30:54 | 00:30:35.0 | 18,997 | 29.6 | — | 178.2 | 468.3 |
| 7132 | 12-11 01:01:20 | 01:00:51.9 | 28,634 | 30.4 | **01:01** | **failed** 13,642.8 | **failed** 13,701 |
| 7133 | 12-11 01:31:02 | 01:30:38.9 | 23,838 | 29.7 | **01:31** | 1,532.3 | 2,728.9 |

### The statement (cc-389)

cc-387's S2, its floors moved: `status_snapshot` from 00:30Z (for the first
gap) and 01:00Z 12-10, both `cron.job_run_details` laterals and the
startup-timeout list from runid 331921 (jobid 53 = `box-health-probe`, 58 =
`dispatcher-tick`, as before), `platform_usage_snapshot` from 01:00Z 12-10.
`usage_payload_timing_paths` is dropped, and each tick carries its `id`.

```sql
-- cc-389 Item 4 (FIX-1411): cc-387's S2 with its floors moved to 01:00Z 12-10 and runid 331921 — every
-- status_snapshot row since 01:00Z 12-10, its start (fetched_at - query_time_ms) and length, the minutes since
-- the previous row; for each, the box-health-probe (jobid 53, * * * * *) and dispatcher-tick (jobid 58, 1-59/2)
-- runs launched at the first minute boundary inside or after the run; every job startup timeout since runid
-- 331921; and platform_usage_snapshot's rows and its newest payload's top-level keys.
WITH
s AS (
  SELECT id, fetched_at, query_time_ms, error IS NOT NULL AS has_error,
         fetched_at - make_interval(secs => query_time_ms / 1000.0) AS started_at,
         round((extract(epoch FROM fetched_at - lag(fetched_at) OVER (ORDER BY fetched_at)) / 60)::numeric, 1) AS gap_min
  FROM public.status_snapshot
  WHERE fetched_at > timestamptz '2026-12-10 00:30:00+00'
),
s2 AS (
  SELECT s.*,
         date_trunc('minute', started_at) + interval '1 minute' AS boundary
  FROM s WHERE fetched_at > timestamptz '2026-12-10 01:00:00+00'
),
x AS (
  SELECT s2.*,
         round((extract(epoch FROM started_at) - 60 * floor(extract(epoch FROM started_at) / 60))::numeric, 1) AS start_s_past_min,
         (fetched_at > boundary) AS crossed,
         extract(minute FROM boundary)::int AS boundary_minute,
         p.start_time AS probe_start, p.status AS probe_status,
         round((extract(epoch FROM (p.end_time - p.start_time)) * 1000)::numeric, 1) AS probe_ms,
         t.start_time AS tick_start, t.status AS tick_status,
         round((extract(epoch FROM (t.end_time - t.start_time)) * 1000)::numeric, 1) AS tick_ms
  FROM s2
  LEFT JOIN LATERAL (
    SELECT d.start_time, d.end_time, d.status FROM cron.job_run_details d
     WHERE d.runid > 331921 AND d.jobid = 53
       AND d.start_time >= s2.boundary AND d.start_time < s2.boundary + interval '1 minute'
     ORDER BY d.start_time LIMIT 1) p ON true
  LEFT JOIN LATERAL (
    SELECT d.start_time, d.end_time, d.status FROM cron.job_run_details d
     WHERE d.runid > 331921 AND d.jobid = 58
       AND d.start_time >= s2.boundary AND d.start_time < s2.boundary + interval '2 minutes'
     ORDER BY d.start_time LIMIT 1) t ON true
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'ticks', (SELECT jsonb_agg(jsonb_build_object(
       'id', id, 'fetched_at', fetched_at, 'started_at', started_at, 'start_s_past_min', start_s_past_min,
       'query_time_ms', query_time_ms, 'gap_min', gap_min, 'error', has_error,
       'boundary', to_char(boundary AT TIME ZONE 'UTC', 'HH24:MI'), 'crossed', crossed,
       'probe', jsonb_build_object('start', probe_start, 'status', probe_status, 'ms', probe_ms),
       'tick',  jsonb_build_object('start', tick_start, 'status', tick_status, 'ms', tick_ms))
       ORDER BY fetched_at) FROM x),
  'startup_timeouts_since_331921',
    (SELECT coalesce(jsonb_agg(jsonb_build_object('runid', d.runid, 'jobid', d.jobid, 'jobname', j.jobname,
            'start_time', d.start_time, 'end_time', d.end_time) ORDER BY d.runid), '[]'::jsonb)
     FROM cron.job_run_details d LEFT JOIN cron.job j ON j.jobid = d.jobid
     WHERE d.runid > 331921 AND d.status = 'failed' AND d.return_message ILIKE '%startup timeout%'),
  'usage_rows',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 'error', error IS NOT NULL) ORDER BY fetched_at)
     FROM public.platform_usage_snapshot WHERE fetched_at > timestamptz '2026-12-10 01:00:00+00'),
  'usage_payload_keys',
    (SELECT jsonb_object_agg(k, jsonb_typeof(u.payload->k))
     FROM (SELECT payload FROM public.platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 1) u,
          jsonb_object_keys(u.payload) k)
));
```

## The ticks since cc-387 (cc-419)

Read 01:16:58Z 12-15 on prod, read-only. Two statements went through
`node scripts/db-query.mjs --prod --timeout 15s`, from the committed
`scripts/fix1411-read-status-ticks.sql`. T1 is cc-387's S2 and T2 its S6,
with the window as two literals: **01:00Z 12-10 → 01:15Z 12-15**. This is
their third run. Re-reads only: FIX-1411 stays open, and nothing is recorded.

**What the window holds.**
- **The cron side is whole.** It runs from runid 332059, the window's
  `runid_floor`.
- **The status side is not.** `status_snapshot`'s oldest row is **07:01:26Z
  12-13**, about 42 h before the read, so 85 ticks are read: 12-13 07:00Z →
  12-15 01:00Z. The ticks 01:00Z 12-10 → 07:00Z 12-13 are gone, and cc-389
  read 12-10's.
- **`platform_usage_snapshot` keeps the whole window:** 241 rows, 01:00:39Z
  12-10 → 01:00:32Z 12-15.
- **Two changes fall inside it.** cc-417 moved the site's functions to `pdx1`
  at 01:13Z 12-14, and Craig restarted prod at 01:31:48Z. They are 18 minutes
  apart, so this read cannot tell their effects apart.

### The table

| ticks | n | start, s past the minute: median / p95 / max | length ms: median / p95 / max | crossed `:01:00` / `:31:00` |
|---|---:|---|---|---|
| all | 85 | 36.8 / 47.2 / 54.6 | 16,034 / 33,910 / 60,119 | 16 (13 at `:01`, 3 at `:31`) |
| before the restart (12-13 07:00Z → 12-14 01:30Z) | 38 | 40.1 / 52.8 / 54.6 | 15,690 / 41,137 / 60,119 | 11 |
| after it (12-14 02:00Z → 12-15 01:00Z) | 47 | 33.4 / 42.5 / 47.3 | 16,153 / 23,671 / 39,079 | 5 |

- **Gaps:** every gap is 29.3–30.8 minutes. No tick was missed: the restart
  fell between the 01:30 and 02:00Z runs.
- **The 16 crossings** ran 16,845–60,119 ms (median 26,600). The 69 that did
  not cross ran 8,723–24,653 ms (median 14,494).
  - **At a crossing,** the boundary's probe ran 106–11,855 ms (median 4,088)
    and its tick 225–16,422 ms (median 6,460).
  - **Without one,** the probe ran 77–4,827 ms (median 125) and the tick
    198–4,338 ms (median 744).
- **Three rows carry an error,** all crossings: 10:00:52Z (44,047 ms),
  13:00:45Z (40,623 ms) and 22:30:35Z 12-13 (60,119 ms). The error text is not
  read here.
- **The longest runs:** 60,119 (22:30:35Z 12-13, inside Sunday's fec phase),
  44,047 (10:00:52Z 12-13), 40,623 (13:00:45Z), 39,079 (04:00:34Z 12-14) and
  34,000 ms (00:30:40Z 12-14).

### Every `job startup timeout`, 01:00Z 12-10 → 01:15Z 12-15

There are **33 rows at 16 launch instants.** Every instant is a `:01:00` or
`:31:00` boundary, the status pair's shape.
- **Pairs:** 15 instants each hold one `box-health-probe` and one
  `dispatcher-tick`.
- **The one that is not a pair:** 12-11 09:01:00Z also holds a dispatcher
  one-shot, jobid 4654, whose `cron.job` row is gone.
- **Since 22:31Z 12-13: none.** That is 26.7 h to the read, across the restart
  and both nightlies.
- **The holding status row** is read only where `status_snapshot` still keeps
  it: the last three pairs. Each is held by a crossing status run.

| launch (Z) | the runs (runid → end) | the status row whose run holds it |
|---|---|---|
| 12-10 02:01:00.01623 | `box-health-probe` 332240 → 02:01:10.017709<br>`dispatcher-tick` 332241 → 02:01:18.511246 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-10 18:01:00.006588 | `box-health-probe` 334699 → 18:01:10.008249<br>`dispatcher-tick` 334700 → 18:01:10.018396 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-11 01:01:00.003626 | `box-health-probe` 335767 → 01:01:13.646404<br>`dispatcher-tick` 335768 → 01:01:13.704672 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-11 02:01:00.00569 | `box-health-probe` 335920 → 02:01:10.318612<br>`dispatcher-tick` 335921 → 02:01:10.321936 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-11 09:01:00.000168 | `box-health-probe` 337004 → 09:01:10.002973<br>`jobid 4654, no cron.job row` 337005 → 09:01:10.005206<br>`dispatcher-tick` 337006 → 09:01:10.012347 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-11 13:31:00.000265 | `box-health-probe` 337684 → 13:31:19.423918<br>`dispatcher-tick` 337685 → 13:31:19.46019 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-11 21:31:00.008864 | `box-health-probe` 338909 → 21:31:24.380585<br>`dispatcher-tick` 338910 → 21:31:24.396657 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-12 06:01:00.005886 | `box-health-probe` 340213 → 06:01:11.310911<br>`dispatcher-tick` 340214 → 06:01:11.334566 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-12 10:31:00.003157 | `box-health-probe` 340911 → 10:31:10.008878<br>`dispatcher-tick` 340912 → 10:31:10.030251 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-12 13:01:00.000308 | `box-health-probe` 341292 → 13:01:10.006275<br>`dispatcher-tick` 341293 → 13:01:10.008121 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-12 14:01:00.008434 | `box-health-probe` 341445 → 14:01:12.122176<br>`dispatcher-tick` 341446 → 14:01:12.133128 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-12 18:01:00.004677 | `box-health-probe` 342057 → 18:01:11.401935<br>`dispatcher-tick` 342058 → 18:01:11.405152 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-13 04:01:00.000209 | `box-health-probe` 343570 → 04:01:10.642335<br>`dispatcher-tick` 343571 → 04:01:10.668805 | not kept (status_snapshot's oldest row is 12-13 07:01:26Z) |
| 12-13 10:01:00.001127 | `box-health-probe` 344503 → 10:01:11.856146<br>`dispatcher-tick` 344504 → 10:01:11.883761 | id 7246: 10:00:52.785742 → 10:01:36.832742 (44,047 ms) |
| 12-13 20:01:00.00236 | `box-health-probe` 346030 → 20:01:10.004245<br>`dispatcher-tick` 346031 → 20:01:10.049804 | id 7266: 20:00:42.486395 → 20:01:14.046395 (31,560 ms) |
| 12-13 22:31:00.000042 | `box-health-probe` 346411 → 22:31:10.0015<br>`dispatcher-tick` 346412 → 22:31:10.006853 | id 7271: 22:30:35.941706 → 22:31:36.060706 (60,119 ms) |

The statements are `scripts/fix1411-read-status-ticks.sql` whole; its header
says what moved from cc-387's text.

## The ticks since cc-419 (cc-422)

Read 02:53:33Z 12-16 on prod, read-only. Three statements went through
`node scripts/db-query.mjs --prod --timeout 15s`, from the committed
`scripts/fix1411-read-status-ticks.sql` (`2825eb91`): T1 and T2 with the window
**01:00Z 12-15 → 03:00Z 12-16** (the `hi` literal sat past the read, so the
window runs to it), and T3, new here, over every row still kept. This is
their fourth run. Re-reads only: FIX-1411 stays open, and nothing is recorded.

**cc-424's deploy falls inside the window.** FIX-1518's
`dpl_7gciqEVyzN2VaR5QnKi7bqanW8S7` was Ready at **04:56:08Z 12-15**: from it the
status half waits for second 2 of a minute before it starts. T1 is printed in
two parts at that instant. **The part after it is the first 21.5 h of
cc-424's owed read** (FIX-1518, after 2026-12-16T05:00Z); it is printed, not
recorded here.

**What the window holds.**
- **The cron side is whole,** from runid 350507, the window's `runid_floor`.
- **The status side is whole too:** 52 ticks, 01:00Z 12-15 → 02:31Z 12-16.
  `status_snapshot` keeps 89 rows, its oldest 06:30:41Z 12-14 (about 44 h
  before the read).
- **`platform_usage_snapshot`:** 52 rows, 01:00:32Z 12-15 → 02:30:29Z 12-16.
  One carries an error, 20:00:33Z 12-15. Every T2 row's payload stamps fall
  inside its fetch.

### The table

Start: seconds past the minute the run started in. Median is the middle value
(the mean of the two middle values for even n); p95 is the nearest rank.

| ticks | n | started in minute | start, s past the minute: median / p95 / max | length ms: median / p95 / max | crossed a minute boundary |
|---|---:|---|---|---|---|
| before Ready (01:00Z → 04:30Z 12-15) | 8 | `:00` / `:30` | 30.4 / 35.6 / 35.6 | 10,131.5 / 19,594 / 19,594 | 0 |
| **after Ready (05:01Z 12-15 → 02:31Z 12-16)** | 44 | **`:01` / `:31`** | **2.4 / 3.7 / 6.3** | 17,304.5 / 34,430 / 47,425 | **0** |
| all | 52 | | 2.5 / 32.7 / 35.6 | 16,832.5 / 34,430 / 47,425 | 0 |

- **After Ready, every run starts in the minute AFTER the cron's `:00` / `:30`,**
  at second 2.2–6.3 (`:01:02`–`:01:06`, `:31:02`–`:31:06`). So its boundary is
  now `:02:00` / `:32:00`, not the `:01:00` / `:31:00` pg_cron launches. The
  latest end is 49.8 s past the start minute (15:01:49.8Z 12-15).
- **Every start's second is in 2 to 12,** and **no run crossed a boundary**
  (cc-424's three clauses: these are their first 44 ticks).
- **Gaps:** every gap is 29.4–30.6 minutes. No tick was missed.
- **Before Ready** the eight started at second 25.2–35.6 of `:00` / `:30`
  (8,544–19,594 ms), and none crossed `:01:00` / `:31:00`.
- **At the boundary,** after Ready: the probe ran 76.8–2,439.3 ms (median
  152.1) and the tick 377.2–3,873.1 ms (median 1,678.8), all `succeeded`.
  Before it: probe 96.4–2,286.7 (median 609.6), tick 351.7–2,945.2 (median
  994.8). cc-419's non-crossing medians were 125 and 744.
- **No row carries an error.**
- **The longest runs,** all after Ready: 47,425 (15:01:02Z 12-15, as irs990
  ran 15:00:59 → 15:01:57Z), 38,705 (00:31:02Z 12-16), 34,430 (06:01:02Z),
  32,605 (09:31:02Z) and 27,366 ms (10:01:02Z 12-15).

### Every `job startup timeout`, 01:00Z 12-15 → the read

**None.** T1's `startup_timeouts` is `[]`. The last remains 22:31:00Z 12-13
(cc-419): **52.4 h** to this read, across both nightlies since.

### The sections, ranked (T3, every kept row)

`section_times` is one map per run of section → wall ms; sections run in
parallel, so the figures do not add to the run's length. 89 rows, 06:30:41Z
12-14 → 02:31:20Z 12-16, every one with `section_times`; the run's
`query_time_ms` median 16,490. `percentile_disc`, so each figure is a value
some run read. Ranked by median:

| # | section | n | median ms | p95 ms | max ms |
|---:|---|---:|---:|---:|---:|
| 1 | `pipelines` | 89 | **15,974** | 26,451 | 47,419 |
| 2 | `self_tests` | 89 | **10,441** | 24,635 | 39,198 |
| 3 | `ai_costs` | 89 | **4,340** | 7,932 | 19,785 |
| 4 | `self_tests:cron_escalations` | 89 | 2,464 | 12,706 | 23,033 |
| 5 | `self_tests:reference_search` | 85 | 1,916 | 10,202 | 14,629 |
| 6 | `self_tests:anthropic_usage` | 89 | 1,211 | 4,836 | 6,506 |
| 7 | `self_tests:senate_cohort` | 89 | 1,120 | 6,396 | 11,116 |
| 8 | `self_tests:rebuild_last_run` | 89 | 668 | 10,371 | 20,822 |
| 9 | `derived_drift:source_presence` | 89 | 546 | 8,769 | 33,847 |
| 10 | `self_tests:derived_drift` | 89 | 546 | 8,769 | 33,848 |
| 11 | `self_tests:open_comment_count` | 89 | 434 | 7,395 | 15,130 |
| 12 | `quality` | 89 | 315 | 1,799 | 2,995 |
| 13 | `self_tests:chord_industry_flows` | 89 | 284 | 6,002 | 33,849 |
| 14 | `self_tests:open_comment_cards` | 89 | 247 | 4,707 | 33,849 |
| 15 | `self_tests:cron_state` | 89 | 194 | 4,239 | 13,835 |
| 16 | `self_tests:ec_donations_watermark` | 89 | 193 | 8,667 | 32,793 |
| 17 | `database` | 89 | 190 | 584 | 1,168 |
| 18 | `self_tests:search_index_freshness` | 89 | 185 | 4,509 | 17,743 |
| 19 | `version` | 89 | 183 | 5,232 | 9,219 |
| 20 | `ec_crawl_health` | 89 | 136 | 1,654 | 11,558 |
| 21 | `dispatcher` | 89 | 105 | 1,885 | 9,982 |
| 22 | `officials_breakdown` | 89 | 90 | 223 | 610 |
| 23 | `activity` | 89 | 81 | 233 | 2,122 |
| 24 | `chord` | 89 | 71 | 187 | 336 |
| 25 | `daily_counts` | 89 | 57 | 215 | 692 |
| 26 | `resource_warnings` | 89 | 45 | 142 | 383 |
| 27 | `connection_types` | 89 | 0 | 41 | 1,836 |
| 28 | `derived_drift:get_connection_type_counts` | 89 | 0 | 1 | 1 |
| 29 | `self_tests:vote_yes_count` | 89 | 0 | 0 | 0 |

**The three longest runs, whole** (ms):

| run | `pipelines` | `self_tests` | `ai_costs` | the `self_tests:*` over 5,000 |
|---|---:|---:|---:|---|
| 15:01:02.39Z 12-15, **47,425** | 47,419 | 39,198 | 5,240 | `chord_industry_flows` 33,849, `open_comment_cards` 33,849, `derived_drift` 33,848 (`source_presence` 33,847), `ec_donations_watermark` 32,793, `cron_escalations` 23,033, `rebuild_last_run` 8,079, `open_comment_count` 7,093, `search_index_freshness` 6,598 |
| 00:31:02.39Z 12-16, **38,705** | 16,077 | 38,698 | 7,067 | `ec_donations_watermark` 29,801, `reference_search` 6,618 |
| 06:01:02.49Z 12-15, **34,430** | 34,423 | 30,741 | 5,398 | `cron_escalations` 14,686, `reference_search` 14,629, `rebuild_last_run` 11,401, `open_comment_count` 11,081, `derived_drift` 8,769, `search_index_freshness` 8,740, `chord_industry_flows` 8,669, `ec_donations_watermark` 8,667, `open_comment_cards` 8,659, `cron_state` 8,541 |

The rest of each map: 15:01 — `quality` 333, `database` 209, `version` 166,
`dispatcher` 156, `ec_crawl_health` 139, `officials_breakdown` 93, `chord` 90,
`activity` 76, `daily_counts` 47, `resource_warnings` 40,
`self_tests:cron_state` 1,600, `self_tests:senate_cohort` 995,
`self_tests:reference_search` 4,354, `self_tests:anthropic_usage` 100, the
zeros. 00:31 — `quality` 1,473, `database` 334, `version` 169, `chord` 101,
`ec_crawl_health` 93, `activity` 82, `dispatcher` 80, `officials_breakdown` 76,
`resource_warnings` 62, `daily_counts` 53; `self_tests:` `derived_drift`,
`cron_escalations`, `rebuild_last_run`, `open_comment_cards` 3,197 each,
`chord_industry_flows` 3,217, `senate_cohort` 2,279, `cron_state` 1,585,
`search_index_freshness` 1,581, `open_comment_count` 1,514,
`anthropic_usage` 1. 06:01 — `quality` 753, `version` 256, `database` 188,
`ec_crawl_health` 127, `officials_breakdown` 102, `dispatcher` 81, `activity`
68, `resource_warnings` 54, `daily_counts` 52, `chord` 43,
`self_tests:senate_cohort` 1,426, `self_tests:anthropic_usage` 1.

**The 17:30Z 12-14 run (cc-419's 758 MB sample), still kept:** id 7309,
17:30:38.46 → 17:30:58.50Z, 20,041 ms. `pipelines` 20,033, `self_tests`
15,320, `ai_costs` 10,429; `self_tests:` `cron_escalations` 8,734,
`reference_search` 5,552, `derived_drift` 5,434 (`source_presence` 5,433),
`rebuild_last_run` 4,816, `anthropic_usage` 4,029, `open_comment_count`
3,514, `open_comment_cards` 3,513, `cron_state` 3,369,
`search_index_freshness` 3,318, `chord_industry_flows` 3,241,
`ec_donations_watermark` 3,090, `senate_cohort` 1,033; `quality` 250,
`database` 187, `officials_breakdown` 180, `daily_counts` 196, `version` 163,
`ec_crawl_health` 119, `activity` 89, `dispatcher` 72, `chord` 64,
`resource_warnings` 60, the zeros.

**`error`:** no kept row carries one. cc-419's three (12-13) have aged out.

### The statements (cc-422)

`scripts/fix1411-read-status-ticks.sql` whole, at `2825eb91`. T1 and T2 are
cc-419's with the two literals set; T3 is new (its header says what it
reads). EXPLAIN total cost on the clone: T1 3,838.56, T2 427.77, T3 124.00.
`read_at`: T1 02:53:33.447Z, T2 02:53:34.079Z, T3 02:53:36.094Z (12-16).

## The ticks since cc-422 (cc-430)

Read 05:17:50Z 12-17 on prod, read-only. T1 and T2 of the committed
`scripts/fix1411-read-status-ticks.sql` went through `node
scripts/db-query.mjs --prod --timeout 15s`. The window is **05:00Z 12-15 →
05:16Z 12-17**; the `hi` literal is the read's minute, set just before the
read. This is their fifth run. FIX-1411 stays open, and its hourly line is
not touched here.

**FIX-1518 is recorded on prod from this read and cc-422's.** cc-424's owed
line (after 05:00Z 12-16) asks for 24 h of ticks after the deploy (Ready
04:56:08Z 12-15). `status_snapshot` now keeps rows from 06:31:02Z 12-15
(about 46.8 h before the read). cc-422's table above holds the three ticks
before that (05:01, 05:31 and 06:01Z 12-15) among its 44. Together the two
reads cover **05:01Z 12-15 → 05:01Z 12-17 with no gap**. The record is the
empty commit `[skip vercel] chore(fixes): record FIX-1518 on prod — …`.

**What the window holds.**
- **The cron side is whole,** from runid 351175, the window's `runid_floor`.
- **The status side:** 94 ticks, 06:31:02Z 12-15 → 05:01:02Z 12-17. Every
  gap is 29.4–30.6 minutes; no tick was missed.
- **`platform_usage_snapshot`:** 97 rows, 05:00:30Z 12-15 → 05:00:33Z 12-17
  (T2). One carries an error, 20:00:33Z 12-15, the one cc-422 read. Every T2
  row's payload stamps fall inside its fetch.

### The table

Start: seconds past the minute the run started in. Median is the middle value
(the mean of the two middle values for even n); p95 is the nearest rank.
Every run started in `:01` / `:31`, so its boundary is `:02:00` / `:32:00`.

| ticks | n | span (UTC) | start, s past the minute: median / p95 / max (min) | length ms: median / p95 / max | crossed a minute boundary |
|---|---:|---|---|---|---|
| inside cc-422's window | 41 | 06:31Z 12-15 → 02:31Z 12-16 | 2.4 / 3.7 / 6.3 (2.2) | 16,639 / 32,605 / 47,425 | 0 |
| **new since cc-422** | 53 | 03:01Z 12-16 → 05:01Z 12-17 | **2.6 / 5.0 / 9.2 (2.2)** | 16,332 / 28,852 / 33,450 | **0** |
| all | 94 | 06:31Z 12-15 → 05:01Z 12-17 | 2.5 / 4.3 / 9.2 (2.2) | 16,485.5 / 29,639 / 47,425 | 0 |

- **Every start's second is in 2 to 12.** The four latest: 9.2
  (16:31:09.24Z 12-16), 6.3 (21:01:06.34Z 12-15), 5.3 (17:31:05.29Z 12-16)
  and 5.0 (03:01:04.96Z 12-16).
- **No run crossed a boundary.** The latest end of a new tick is 35.6 s past
  its start minute (10:01:35.6Z 12-16). The latest of all is still 49.8 s
  (15:01:49.8Z 12-15, cc-422's).
- **At the boundary,** every probe and tick run `succeeded`. New ticks:
  probe 74.4–3,126.5 ms (median 215.2), tick 359.1–8,360.4 ms (median
  1,580). cc-422's window: probe 76.8–2,439.3 (156.9), tick 377.2–3,873.1
  (1,729.6).
- **The longest new runs:** 33,450 (10:01:02Z 12-16), 29,639 (11:31:04Z
  12-16), 28,852 (04:31:02Z 12-16), 24,764 (16:01:02Z 12-16) and 24,600 ms
  (00:31:03Z 12-17).

### Every `job startup timeout`, 05:00Z 12-15 → the read

**None.** T1's `startup_timeouts` is `[]`. T2 carries no timeouts; it reads
the usage rows. The last remains 22:31:00Z 12-13 (cc-419), about 78.8 h before
this read.

## The retry's first two hourly ticks (cc-454)

The status half went back to hourly on 12-23, this time on FIX-1518's start
second. **Both watched ticks are clean, and no job hit `job startup timeout`
since the deploy.** The change stays live. FIX-1411 is closed on `44aaae8b`
(`local`); its prod receipt is owed after 04:51Z 12-24.

### The deploy

| instant (12-23) | what |
|---|---|
| 04:48:35Z | the gate read (`scripts/prod-gate-read.sql`): no landing, no hold, 0 startup timeouts in 3 h |
| 04:49:01Z | `ee041e6f` on `main`, carrying the code commit `44aaae8b` |
| **04:50:21Z** | **Ready**, `dpl_8KCBk6f9ZvLdVVrhGbu5qpz6DDRA`: the parent at `0 * * * *`, `/usage` alone at `30 * * * *` |
| 05:02:11Z | Ready again on `b56ae471` (cc-457) |
| 06:26:42Z | Ready again on `f472f15c` (cc-459) |

The two later builds changed nothing under `apps/` or `packages/db`. So the
06:00Z tick ran on cc-457's build and the 07:00Z tick on cc-459's, with the
same snapshot code and the same two cron lines.

### The ticks

The two watched ticks are the first two `:00` ticks after a `:30` with no
status row. The rows above them are the `*/30` line, and 05:00Z is the first
tick after the deploy, still on a 30-minute gap. Every probe and tick run
listed `succeeded`.

| tick (Z) | gap min | start → end | `query_time_ms` | probe at `:02` / `:32`, ms | `dispatcher-tick` at `:03` / `:33`, ms |
|---|---:|---|---:|---:|---:|
| 02:00 | 30.0 | 02:01:02.9 → 02:01:23.9 | 20,974 | not read | not read |
| 02:30 | 29.9 | 02:31:02.4 → 02:31:20.8 | 18,422 | 1,571.3 | 974.6 |
| 03:00 | 29.9 | 03:01:02.2 → 03:01:15.2 | 12,950 | 82.8 | 359.1 |
| 03:30 | 29.9 | 03:31:03.3 → 03:31:11.8 | 8,519 | 95.2 | 834.9 |
| 04:00 | 30.1 | 04:01:02.4 → 04:01:15.7 | 13,319 | 245.1 | 924.9 |
| 04:30 | 30.0 | 04:31:02.4 → 04:31:15.2 | 12,730 | 89.3 | 1,029.4 |
| 05:00 | 30.3 | 05:01:04.9 → 05:01:31.1 | 26,167 | 2,434.1 | 2,530.3 |
| **06:00** | **59.7** | **06:01:02.3 → 06:01:11.2** | **8,939** | 87.4 | 2,046.6 |
| **07:00** | **60.2** | **07:01:02.3 → 07:01:21.2** | **18,906** | 86.0 | 2,669.9 |

- **No launch falls inside either run.** The `:01:00` launches came 2.3 s
  before each start, and the `:02:00` ones 48.8 s and 38.8 s after each end.
- **Neither run was longer than a 30-minute-gap run.** On the first try the
  three runs after a 60-minute gap took 27–40 s. Two ticks do not settle that;
  the day's read does.
- **`startup_timeouts` is `[]`.** T1's cron side starts at runid 380817, which
  is after the 02:02Z and 02:03Z launches (hence "not read") and before
  02:32Z. It is whole from the deploy on.
- **`:30` is the usage half alone:** usage rows at 05:30:49Z and 06:30:47Z,
  with no status row beside either. No usage row in the window has an error.

### The usage half moved later, and it takes most of the margin before `:01:10`

T2's first inner stamp and the row's insert, in seconds past the half hour:

| ticks | first inner stamp | usage row | span |
|---|---|---|---|
| 02:00Z → 04:30Z, the `*/30` line (6 rows) | +12.4 to +12.8 | +29.4 to +44.1 | 16.7–31.6 s |
| 05:00Z, 06:00Z, 07:00Z, the parent | +35.4 to +35.6 | +53.6 to +56.2 | 18.1–20.8 s |
| 05:30Z, 06:30Z, `/usage` alone | +30.6, +30.8 | +49.3, +47.2 | 18.6, 16.4 s |

The start moved at this deploy, as it did at cc-381's and at cc-385's
(cc-387's table above), and it then held through the two later builds. What
moves it is still not read.

- **What it changes.** The status half starts at second 2 of the next minute
  only if the usage half is done by second 10 of it. On the hourly line that
  leaves a usage half about **34 s** from its first stamp; the three so far
  took 18–21 s. A slower one makes the status half wait for **`:02:02`**.
- **A `:02:02` start is not a collision.** It comes after `:02:00`'s launches
  and has 58 s before `:03:00`'s, the same room as `:01:02`. FIX-1518 aims for
  second 2 of any minute. But cc-454's rule and its owed line both say
  "second 1–12 of `:01`", so read literally they would call it a failure.
- **How often, as an estimate.** Of the 92 ticks tabled above from 05:00Z 12-09
  to 01:30Z 12-11, 9 started later than +48.3 s, which is what a usage half
  over 34 s looks like from a +12.9 s first stamp. At that rate, two or three
  of a day's 24 hourly ticks would start at `:02:02`.

### The before, for the ring

`node scripts/box-health-minute-profile-lit.mjs` on `ring-20261223T0342Z.json`:
900 samples, 21:42:22Z 12-21 → 03:40:22Z 12-23, all on the `*/30` line.
Swap-in in pages/s; LIT is a median over 240.

| bank | `:02` median, over 240 | `:32` median, over 240 | the two slots' share of swap-in |
|---|---|---|---:|
| **cc-454** | **417.3**, 28 of 30, LIT | **403.9**, 28 of 30, LIT | **33.0 %** (17.2 + 15.8) |
| cc-381 (12-07 → 12-09) | 555.7, 30 of 30 | 582.2, 30 of 30 | 24.3 % |
| cc-281 | 491.9, 30 of 30 | 485.5, 30 of 30 | 38.2 % |

Every other minute: 839 samples, median 41.1, 18 over 240. The slots are
quieter than cc-381 read them and their share is higher, because the other
minutes fell further (cc-381's median there was 83.7).

### T1 and T2 as run

The statements are T1 and T2 of `scripts/fix1411-read-status-ticks.sql` as
committed in `ee041e6f` (`w.lo` 02:00Z 12-23, `w.hi` 05:00Z 12-25), each
through `node scripts/db-query.mjs --prod --timeout 15s --file <the statement>`.

| read | `read_at` |
|---|---|
| T1, after the 06:00Z tick | 2026-12-23T06:03:11.039Z |
| T2, after the 06:00Z tick | 2026-12-23T06:03:11.834Z |
| T1, after the 07:00Z tick | 2026-12-23T07:03:10.167Z |
| T2, after the 07:00Z tick | 2026-12-23T07:03:11.595Z |

The tables above are the 07:03Z reads; the 06:03Z reads carry the same rows up
to their own instant.

## The first day on the hourly line (cc-460)

Read 04:54Z (the ring bank) and 04:56Z (prod, read-only) Thu 12-24; nothing
here wrote anything on prod. **All four of S1's clauses read true, so FIX-1411
is recorded on prod.** S1 is the line Craig ruled on 12-23 (ruling 11): a start
at second 1–12 of `:01` or `:02` is FIX-1518 working.

| S1 clause | read |
|---|---|
| (a) every status row since Ready started at second 1–12 of `:01` or `:02` | true: 24 of 24, all at `:01`, second 2.3–7.4 |
| (b) none ended at or past the next second-0 launch after its start | true: the closest ended 25.3 s before `:02:00` |
| (c) no `job startup timeout` starts inside a status run | true: none on any job, inside a run or outside |
| (d) the ring's `:32` slot is not LIT over at least 20 samples | true: 23 samples, median 76.2 pages/s, none over 240 |
| at least 20 `:00` ticks in the read | 24 |

### The ticks (D1)

Ready 04:50:21Z 12-23 → the read, 04:56:18.949Z 12-24. "Left" is the seconds
from the run's end to `:02:00`, the next second-0 launch after every one of these
starts. The probe is `box-health-probe` at `:02:00` and the tick
`dispatcher-tick` at `:03:00`; every one listed `succeeded`. The usage column is
T2's first inner stamp → the row's insert, in seconds past the hour, and the span.

| tick (Z) | gap min | start → end | `query_time_ms` | left, s | probe ms | tick ms | usage half |
|---|---:|---|---:|---:|---:|---:|---|
| 12-23 05:00 | 30.3 | 05:01:04.9 → 05:01:31.1 | 26167 | 28.9 | 2434.1 | 2530.3 | +35.4 → +56.2 (20.8) |
| 12-23 06:00 | 59.7 | 06:01:02.3 → 06:01:11.2 | 8939 | 48.8 | 87.4 | 2046.6 | +35.4 → +54.6 (19.2) |
| 12-23 07:00 | 60.2 | 07:01:02.3 → 07:01:21.2 | 18906 | 38.8 | 86 | 2669.9 | +35.6 → +53.6 (18.1) |
| 12-23 08:00 | 60 | 08:01:02.5 → 08:01:21.9 | 19365 | 38.1 | 852.8 | 846.5 | +35.7 → +55.0 (19.3) |
| 12-23 09:00 | 60.2 | 09:01:02.4 → 09:01:34.7 | 32311 | 25.3 | 402.5 | 2063.9 | +35.6 → +55.3 (19.7) |
| 12-23 10:00 | 59.8 | 10:01:02.4 → 10:01:22.0 | 19567 | 38.0 | 433.9 | 588.6 | +35.4 → +51.8 (16.4) |
| 12-23 11:00 | 60.1 | 11:01:02.3 → 11:01:30.2 | 27928 | 29.8 | 87.9 | 1012.7 | +35.6 → +52.3 (16.6) |
| 12-23 12:00 | 59.7 | 12:01:03.3 → 12:01:13.2 | 9892 | 46.8 | 217.4 | 1288.2 | +35.7 → +56.4 (20.7) |
| 12-23 13:00 | 60 | 13:01:02.9 → 13:01:14.1 | 11190 | 45.9 | 469.1 | 3618.9 | +35.8 → +61.8 (26.1) |
| 12-23 14:00 | 60.1 | 14:01:02.3 → 14:01:22.7 | 20419 | 37.3 | 1562.9 | 1072.5 | +36.2 → +55.9 (19.7) |
| 12-23 15:00 | 60 | 15:01:02.3 → 15:01:22.6 | 20255 | 37.4 | 1345.1 | 932.8 | +35.4 → +55.2 (19.8) |
| 12-23 16:00 | 59.9 | 16:01:02.4 → 16:01:19.1 | 16775 | 40.9 | 147 | 414.5 | +35.4 → +56.9 (21.6) |
| 12-23 17:00 | 60.3 | 17:01:07.4 → 17:01:34.5 | 27027 | 25.5 | 121.1 | 681.3 | +35.4 → +66.8 (31.4) |
| 12-23 18:00 | 59.7 | 18:01:02.4 → 18:01:14.3 | 11871 | 45.7 | 234.8 | 1295.1 | +36.0 → +55.6 (19.6) |
| 12-23 19:00 | 60.1 | 19:01:05.2 → 19:01:19.0 | 13774 | 41.0 | 2052.1 | 3379.1 | +35.4 → +52.1 (16.7) |
| 12-23 20:00 | 60 | 20:01:02.9 → 20:01:16.8 | 13868 | 43.2 | 120.7 | 1385.2 | +35.7 → +57.7 (21.9) |
| 12-23 21:00 | 60.1 | 21:01:02.4 → 21:01:24.7 | 22355 | 35.3 | 1063.6 | 1130.3 | +35.6 → +55.0 (19.3) |
| 12-23 22:00 | 59.8 | 22:01:02.9 → 22:01:12.1 | 9241 | 47.9 | 675.6 | 1340.4 | +35.6 → +57.1 (21.4) |
| 12-23 23:00 | 60 | 23:01:02.9 → 23:01:14.7 | 11808 | 45.3 | 100.3 | 1724.9 | +35.5 → +52.7 (17.2) |
| 12-24 00:00 | 60.2 | 00:01:03.1 → 00:01:26.4 | 23300 | 33.6 | 875.1 | 640.7 | +36.1 → +54.5 (18.4) |
| 12-24 01:00 | 59.9 | 01:01:02.4 → 01:01:17.7 | 15317 | 42.3 | 904.2 | 3045.9 | +35.4 → +52.7 (17.4) |
| 12-24 02:00 | 60 | 02:01:02.4 → 02:01:19.4 | 16941 | 40.6 | 423.2 | 668.4 | +35.7 → +57.1 (21.4) |
| 12-24 03:00 | 59.9 | 03:01:02.3 → 03:01:13.0 | 10700 | 47.0 | 80.9 | 2308.1 | +35.4 → +55.9 (20.5) |
| 12-24 04:00 | 60.1 | 04:01:02.5 → 04:01:18.6 | 16047 | 41.4 | 91.3 | 1191.4 | +35.5 → +52.7 (17.2) |

- **Starts:** 24 at second 1–12 of `:01`, 0 at `:02`, 0 anywhere else. The
  median is second 2.4 and the latest 7.4 (17:01:07.4Z 12-23).
- **Lengths:** median **16.9 s**, p95 (nearest rank) **27.9 s**, max **32.3 s**
  (09:01:02.4Z 12-23), min 8.9 s.

| reading | n | median | p95 | max |
|---|---:|---:|---:|---:|
| **the hourly line (cc-460)** | 24 | **16.9 s** | 27.9 s | **32.3 s** |
| the half-hourly line on FIX-1518's second (cc-430, `all`) | 94 | 16.5 s | 29.6 s | 47.4 s |
| the half-hourly line before it (cc-419, `all`): the owed line's "16.0 s" | 85 | 16.0 s | 33.9 s | 60.1 s |

- **Gaps:** 05:00Z follows a 04:30Z status row by 30.3 minutes. The other 23 are
  59.7–60.3 minutes, so no tick was missed.
- **Startup timeouts:** `startup_timeouts` is `[]` over T1's whole window.
- **Usage rows since Ready:** 48, of which 24 at `:00` and 24 at `:30`. No `:30`
  has a status row beside it. **One carries an error: 18:00:55.589Z 12-23.** T1
  prints only that it has one, so its text is not read; the status half after
  it ran 11.9 s with no error.
- **No start reached `:02:02`.** cc-454 estimated two or three a day. The
  slowest usage half took 31.4 s (17:00Z 12-23) against the 34 s or so it has, and
  the status half after it started at `:01:07.4`, 2.6 s inside the window. The
  median usage half took 19.6 s.

**The deployments in the span** (GitHub's production deployments, the instant
each reached `success`):

| Ready (Z) | sha | under `apps/` or `packages/db` since the one before |
|---|---|---|
| 04:50:21 12-23 | `ee041e6f` | the retry |
| 05:02:12 12-23 | `b56ae471` | nothing |
| 06:26:42 12-23 | `f472f15c` | nothing |
| 07:13:06 12-23 | `811c74c6` | 16 files, all the desk and the district pages |
| 01:41:07 12-24 | `d4827610` | nothing |
| 01:41:33 12-24 | `2fb9d117` | nothing |
| 01:56:25 12-24 | `b7d1e971` | nothing |
| 02:56:01 12-24 | `38da6423` | nothing |
| 04:53:17 12-24 | `00fbdd0d` | nothing (after the last tick) |

None touched the snapshot's files, so the day is one span. **The usage half's
first stamp did not move at any of them:** +35.4 to +36.2 s on the parent, +30.3
to +31.0 s on `/usage` alone.

### The ring since Ready (D2)

`node scripts/box-health-minute-profile-lit.mjs <bank> --after
2026-12-23T04:50:21Z`: 722 samples, 04:50:22Z 12-23 → 04:54:22Z 12-24. Swap-in in
pages/s. LIT is a median over 240 with at least 80 % of the slot over it.

| slot | before (cc-454: `ring-20261223T0342Z`) | since Ready |
|---|---|---|
| `:02` | 417.3, 28 of 30 over 240, LIT | **475.9**, 24 of 24, LIT |
| `:04` | 123.8, 4 of 30 | 110.4, 3 of 24 |
| **`:32`** | 403.9, 28 of 30, LIT | **76.2, 0 of 23, not LIT** |
| `:34` | 129.7, 3 of 30 | 67.7, 1 of 24 |
| every minute but `:02` and `:32` | 41.1, 18 of 839 | 34.0, 12 of 675 |
| mean over every sample | 88.2 | 69.7 |
| `:02` + `:32`, share of swap-in | 33.0 % (17.2 + 15.8) | **26.4 %** (22.6 + 3.8) |
| `:02` + `:04`, share of swap-in | 22.8 % (17.2 + 5.7) | 30.5 % (22.6 + 7.8) |

- **The `:32` burst is gone and `:02`'s is about 14 % higher by median.** The two
  slots' means together fell from 872 to 558 pages/s.
- **The two spans are not the same day.** The before holds a Tuesday, with its
  weekly refresh; the after holds a Wednesday. The slots are the comparison; the
  mean over every sample carries the days' own difference too.
- The 11:32:22Z sample is missing, so `:32` has 23. The one `:34` over 240 is
  11:34:22Z 12-23, below.

`--list`'s two slots, each `instant swap-in`:

- **`:02`:** 05:02:22 936.3, 06:02:22 333.9, 07:02:22 491.7, 08:02:22 644.6,
  09:02:22 475.9, 10:02:22 527.9, 11:02:22 710.9, 12:02:22 305.1, 13:02:22
  383.3, 14:02:22 568, 15:02:22 610.8, 16:02:22 322.7, 17:02:22 674.3, 18:02:22
  289.4, 19:02:22 502.2, 20:02:22 473.7, 21:02:22 513.1, 22:02:22 479.7,
  23:02:22 286.2, 00:02:22 435.7, 01:02:22 331.8, 02:02:22 498.7, 03:02:22
  247.3, 04:02:22 360.1.
- **`:32`:** 05:32:22 24, 06:32:22 130.9, 07:32:22 41.6, 08:32:22 87,
  09:32:22 107.9, 10:32:22 76.2, 12:32:22 93.4, 13:32:22 155.9, 14:32:22 21.2,
  15:32:22 138.2, 16:32:22 124.6, 17:32:22 48.6, 18:32:22 202.4, 19:32:22 51,
  20:32:22 87.2, 21:32:22 47.4, 22:32:22 37.3, 23:32:22 65.4, 00:32:22 92.8,
  01:32:22 40.8, 02:32:22 67.2, 03:32:22 60.4, 04:32:22 112.9.

### The bank (B1)

`data:box-health:series --hours 30 --json`, from the worktree's
`packages/data`, to `../Claude/civitics/ring/ring-20261224T0454Z.raw`, copied
to `.json`, with an empty `.err`. It was the run's first read. `read_at`
04:54:48.582Z 12-24.

- **899 samples** (the ring held 900, none unparseable), 22:56:22Z 12-22 →
  04:54:22Z 12-24. Ready is inside it by 29.9 h.
- **The largest gap is 240 s,** the missing 11:32:22Z sample of 12-23. No other
  is over 130 s.
- **The join:** 143 samples shared with `ring-20261223T0342Z` (22:56:22Z 12-22 →
  03:40:22Z 12-23). All 143 agree on swap, `MemAvailable` and the raw counters.
- **The hole: none.** The banks overlap by 4.73 h.

### Swap since 03:40:22Z 12-23 (B2)

Printed, not judged, but for the prompt's STOP rows. 756 samples, 03:42:22Z 12-23
→ 04:54:22Z 12-24, uptime days 9.1 to 10.1.

- **The newest sample, 04:54:22Z 12-24:** swap **463 MB**, `MemAvailable` **381**,
  load1 0.10.
- **The peak is 1,024 MB at 11:34:22Z 12-23: swap was full.** It is the highest of
  all 22,814 banked samples (the next is 947, 12-13) and over `swap_ceiling_mb`'s
  1,018. `MemAvailable` read 315 and all-disk 151.88 MB/s.
  - The samples either side: 490 (11:28:22), 541 (11:30:22), 11:32:22 missing,
    **1,024**, 469 (11:36:22), 449 (11:38:22).
  - It is inside the backup hour, and one sample wide as far as the ring shows.
    Whether 11:32:22Z was also over 900 cannot be read.
  - **What was live:** nothing of ours but `front_door_watch` (11:30:28 →
    11:30:31Z). The dispatcher was in the backup blackout (`gated: blackout
    (fe-crawl)`), and its 11:35:01Z tick was skipped `box: memory`.
- **A 30-minute trailing minimum reached 650 twice on 12-23.** Neither is
  standing now: the newest reads 425 on both windows.

| step | windows at 650 or over, open | highest, open (at) | windows at 650 or over, closed | highest, closed (at) |
|---|---|---|---|---|
| the morning's | 10:32:22 → 11:00:22 (15) | 658 (10:32:22) | 10:34:22 → 11:00:22 (14) | 658 (10:34:22) |
| the afternoon's | 16:32:22 → 17:00:22 (15) | **695 (16:32:22)** | 16:34:22 → 17:00:22 (14) | **687 (16:34:22)** |

  - **In raw samples:** 29 in a row at 650 or over, 10:04:22 → 11:00:22Z (658–790),
    and 29 more, 16:04:22 → 17:00:22Z (679–761). Between them, eight at
    15:02:22 → 15:16:22Z (705–787).
  - **What was live inside them:** no unit over 1 s. Only `front_door_watch` every
    15 minutes (1.7–3.2 s) and `fe-crawl` (under 0.2 s). The heavy hour before the
    first step was the crawl's: four `ec-crawl` units (13.4, 60.4, 62.9, 23.5 s) and
    `entity-tags-vacuum-analyze` (65.1 s), 08:51 → 09:29Z.
  - **Both begin and end at an hourly status tick.** Swap went 583 → 610 → 790
    over 10:00–10:04Z and 677 → 413 at 11:02Z; 507 → 787 at 15:02Z; 575 → 636 → 695 →
    761 over 16:00–16:06Z and 702 → 439 at 17:02Z.
  - **A reading of that, not tested:** the status half pushes pages out, and what
    it leaves stands until the next one. On the half-hourly line one open window
    (15 samples, `:02` → `:30`) fitted between two status runs and no closed one
    did; on the hourly line about 15 of each fit. If that holds, the 650 line may be
    met more often without more pressure behind it. The line was met on the
    half-hourly schedule too (12-10 → 12-13, and 12-16 on the open window).
- **Each day's highest trailing minimum,** as `scripts/ring-backup-hour.mjs` prints
  it over 35 banks: 12-22 492 open and closed (12:30:22Z); 12-23 695 open, 687 closed;
  12-24 to 04:54Z 425 both.
- **`MemAvailable`'s minimum is 231 MB, at 02:02:22Z 12-24** (swap 486), at the
  02:00Z status tick. The next are 279 (06:34:22Z 12-23, the rule taggers) and 297
  (20:02:22Z 12-23).
- **12-23's backup hour (11:10–12:10Z):** peak **1,024** (11:34:22Z), the median of
  10:40–11:10Z **687**, difference **337**, over 29 samples. The script now reads 28
  hours: min 40, median 211.5, max 476. The 687 is the highest base of the
  28 and is the morning's step, which had ended by 11:02Z. From the sample before
  (541 at 11:30:22Z) the rise was 483, so 337 understates the jump.

### The statements, as run

T1 and T2 of `scripts/fix1411-read-status-ticks.sql` as committed (`w.lo` 02:00Z
12-23, `w.hi` 05:00Z 12-25; no edit), each extracted alone. Each statement ran as
`node scripts/db-query.mjs --prod --timeout 15s --file <the statement>` with the
primary's script, and answered at its first try.

| # | statement | `read_at` (Z, 12-24) |
|---:|---|---|
| 1 | `scripts/prod-gate-read.sql` | 04:56:08.290 |
| 2 | T1 | 04:56:18.949 |
| 3 | T2 | 04:56:22.276 |
| 4 | Z2, the spare, below (`EXPLAIN` total on the clone 211.32) | 04:56:26.780 |

The gate read showed no nightly running, no unit live, no hold with its instant
ahead and 0 startup timeouts in 3 h. `session:held` read `held=false`,
`live_writers=0` before it.

```sql
-- cc-460 Z2 (the spare; cc-453 Z1's shape): what was live 07:50-17:15Z 12-23. Read-only, printed, nothing judged.
WITH w AS (SELECT '2026-12-23T07:50:00Z'::timestamptz AS lo, '2026-12-23T17:15:00Z'::timestamptz AS hi),
l AS MATERIALIZED (
  SELECT d.id, d.ticked_at, d.decision, d.job, d.reason, d.unit_ms
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.lo AND d.ticked_at < w.hi)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'reaped', (SELECT jsonb_agg(concat_ws(' ', to_char(l.ticked_at AT TIME ZONE 'UTC', 'HH24:MI:SS'), l.job, l.unit_ms || ' ms', left(l.reason, 80)) ORDER BY l.ticked_at, l.id)
               FROM l WHERE l.decision IN ('reaped', 'missed', 'error') AND (l.job <> 'fe-crawl' OR l.unit_ms > 1000)),
  'ticks', (SELECT jsonb_agg(jsonb_build_object('decision', q.decision, 'reason', q.r, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f)
              FROM (SELECT l.decision, left(l.reason, 60) AS r, count(*) AS n, min(l.ticked_at) AS f, max(l.ticked_at) AS la
                      FROM l WHERE l.decision NOT IN ('armed', 'reaped', 'missed', 'error') GROUP BY 1, 2) q),
  'sync', (SELECT jsonb_agg(concat_ws(' ', to_char(s.started_at AT TIME ZONE 'UTC', 'HH24:MI:SS'), to_char(s.completed_at AT TIME ZONE 'UTC', 'HH24:MI:SS'), s.pipeline, s.status,
                                      round(EXTRACT(epoch FROM s.completed_at - s.started_at)::numeric, 1) || ' s', s.metadata->>'phase') ORDER BY s.started_at)
             FROM public.data_sync_log s, w
            WHERE s.started_at >= w.lo - interval '6 hours' AND s.started_at < w.hi
              AND COALESCE(s.completed_at, w.hi) >= w.lo
              AND (s.completed_at IS NULL OR s.completed_at - s.started_at > interval '1 second'))
)) AS z2_live;
```
