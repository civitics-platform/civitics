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
