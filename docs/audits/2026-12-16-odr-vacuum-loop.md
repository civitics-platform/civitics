# The odr vacuum loop — why a VACUUM leaves ~27,000 dead tuples on `official_donor_rollup_mv` (cc-427, 2026-12-16)

Read-only on prod. Nothing was vacuumed, cancelled, terminated, dropped or
rolled back. The read file is `scripts/vacuum-loop-read.sql` (X1–X4, D1); E1
and E2 are `scripts/entity-tags-read-day.sql`; P1 is the first statement of
`scripts/fix1484-read-pass.sql`. The verdict is K9's (cc-427), clause by
clause, at the end, followed by what the reads point at — which is not the
verdict.

## The loop as cc-422 read it

cc-422's spare 2 (02:54:25Z 12-16; `docs/audits/2026-12-11-swap-step.md`
§"The odr loop (spare 2)"):

- `odr-mv-vacuum-analyze` runs `VACUUM (ANALYZE) public.official_donor_rollup_mv;`
  on the rule `dead_tuples > 60% of trigger + floor 24 hours`.
- It armed once a day on 12-10 → 12-13 (07:21–07:43Z). Then 55 arms on 12-14,
  311 on 12-15 and 40 on 12-16 to 02:54Z. The loop's first arm is
  19:55:00.65Z 12-14; every arm since reads `→ -00:00:01`.
- Each run takes 1.2–6.5 s and succeeds. The unit is `live` from its arm to
  its reap, then re-arms within seconds.
- The MV then: `n_live_tup` 669,199, `n_dead_tup` 26,969 three minutes after
  a VACUUM, `vacuum_count` 467, `last_autoanalyze` 19:54:40.67Z 12-14.

## The function's term (pin `af6f430d6bfe9805eed5a14e2ca837fa`)

`supabase/migrations/20261203002000_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql`,
the newest definition of `dispatch_one_unit` (no later migration redefines
it; the clone and prod both read `af6f430d…`):

- **`vac_rel`, twice** — the census at :660–662 and the pick's loop at
  :776–778, the same expression:
  `CASE WHEN j.unit_shape = 'bare' THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)')) END`.
- **The regex** (:880–881):
  `'^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$'`.
- **The read** (:887–892): `pg_class.reltuples`, `reloptions`,
  `pg_stat_user_tables.n_dead_tup`, `GREATEST(last_vacuum, last_autovacuum)`.
- **`v_trigger`** (:893–900): the table's `autovacuum_vacuum_threshold`
  reloption else the GUC, plus its `autovacuum_vacuum_scale_factor` reloption
  else the GUC, × `GREATEST(reltuples, 0)`.
- **`v_lastvac`** (:901–904): the later of that and the newest `reaped` /
  `succeeded%` dispatch_log row of the job.
- **`v_pct_ttd`** (:905–906): `interval '-1 second'` when
  `n_dead_tup >= v_trigger × pct / 100`, else NULL.
- **`v_floor_ttd`** (:911–914): NULL with no floor; `-1 second` with no
  anchor; `(phase_due_at + floor) − now` when phase-locked; else
  `(v_lastvac + floor) − now`.
- **`v_term`** (:916–918): `floor` / `null_anchor` when the floor's ttd is the
  lesser, else `pct`. A request (:927–943) overrides a row not otherwise due.
- **What a row's `reason` prints** (:1209–1211): `<rule> → <ttd>`, plus
  `; on request <ts>` for a request and `; ramp until <ts>` inside a ramp
  (:1234–1235). The term itself (`pct`, `floor`, `null_anchor`) is **not**
  printed. A reap (:346–348) prints `<run status>: <return message>` (plus
  `; closed N running row(s)`).

So `→ -00:00:01` with a `last_vacuum` minutes old is the `pct` term: the
floor's ttd is `(last vacuum + 24 h) − now`, about +23 h 56 m.

## Every statement, as run

All from the primary checkout as `node scripts/db-query.mjs --prod --timeout
15s --file <scratch>/<n>.sql`, each statement extracted alone as the read
file's header shows; READ ONLY enforced. **None missed its bound.** The
05:40–06:30Z span was kept: the first prod statement started 06:30:24Z.

| # | statement | `read_at` (12-16) |
|---|---|---|
| — | Tier A: the ring bank `ring-20261216T0527Z` | 05:27:38.781Z |
| 1 | P1 (`fix1484-read-pass.sql`, its first statement alone) | 06:30:26.184Z |
| 2 | X1 the horizon's candidates | 06:30:30.802Z |
| 3 | X2, first reading | 06:30:36.273Z |
| 4 | X3 every `dead_tuples` row | 06:31:28.148Z |
| 5 | X4 the vacuums since the onset | 06:31:38.585Z |
| 6 | D1 the onset | 06:31:49.513Z |
| 7–8 | E1 (w = 00:00Z 12-14 → 06:32Z 12-16) and E2, one call | 06:32:12.624Z |
| 9 | X2, second reading | 06:35:50.636Z |
| 10 | spare 1 (below) | 06:47:29.223Z |

Spare 2 was not used. EXPLAIN total cost on the clone: X1 192.34, X2 100.54,
X3 313.02, X4 278.39, D1 25.14, spare 1 174.46. Every new statement was
rehearsed on `--local` first, with no error.

**The live-unit STOP row.** X2's second reading showed `rule-taggers-daily`
live 291 s (armed 06:31:00.93Z for 06:33Z). Nothing read before X2b could
have shown it: E1 does not carry the live set. Spare 1 waited for that
unit's reap (06:39:00.25Z, 259,716 ms) and started at 06:47Z with only the
odr unit live.

## P1

- **Pins:** all six as cc-422 read them — `crawl_gate` 449f0739…,
  `prod_op_gate` 70a799ab…, `box_is_saturated` b05961ca…, `dispatch_one_unit`
  af6f430d…, `get_dispatcher_status` d6bb02aa…,
  `run_entity_connections_rebuild` 9f795bfc….
- **Head:** `20261215003000` / 602.
- **Postmaster start:** 2026-12-14T01:31:48.11981Z, unchanged.
- **`dispatcher_hold`:** none in force (`ramp_until` 07:40:42Z 12-14,
  `landing_until` 06:40:42Z 12-14, `stall_until` 12-11, `manual_until` 11-26).

## X1 — the horizon's candidates (06:30:30.80Z)

**There is no candidate of any kind.**

- **Backends:** none. No `pg_stat_activity` row other than the read's own
  carries a `backend_xmin` or a `backend_xid`, is idle in transaction, or has
  a transaction over 10 minutes old. `pg_stat_activity` held 18 rows, the
  read's own included.
- **Slots:** none (`pg_replication_slots` is empty). No `catalog_xmin`.
- **Prepared transactions:** none; `max_prepared_transactions` is 0.
- **Standbys:** none.
- **The frame:** `now` 06:30:30.688Z; the snapshot's xmin and xmax both
  **4290002** (no transaction was running); role `postgres`,
  `pg_read_all_stats` **true** (so `query` and `backend_xmin` are readable for
  every role's backends). Settings: `idle_in_transaction_session_timeout` 0,
  `idle_session_timeout` 0, `transaction_timeout` 0, `hot_standby_feedback`
  off, `track_commit_timestamp` off, `max_prepared_transactions` 0.
- **The holder now:** none. So no statement that would end one is printed.
- **`live`:** only `odr-mv-vacuum-analyze` (armed 06:27:00.28Z for 06:29Z).
- Spare 1 read it again at 06:47:29Z: 0 backends with an xmin or an xid, 0
  slots, 0 prepared, snapshot xmin = xmax = 4290357.

## X2 — the MV across one arm

The odr unit's run between the two readings: the 06:29 run reaped
06:31:00.33Z (1,550 ms); the dispatcher re-armed at 06:33:01.86Z for 06:35Z
(the 06:31 tick armed `rule-taggers-daily` instead); that VACUUM ran at
06:35:00.66Z. **One vacuum between the readings.**

| | X2a 06:30:36.273Z | X2b 06:35:50.636Z | Δ |
|---|---:|---:|---:|
| `n_tup_ins` | 1,257,836 | 1,257,836 | **0** |
| `n_tup_upd` | 0 | 0 | **0** |
| `n_tup_del` | 1,249,297 | 1,249,297 | **0** |
| `n_tup_hot_upd` / `n_tup_newpage_upd` | 0 / 0 | 0 / 0 | 0 |
| `n_live_tup` | 669,364 | 668,697 | −667 |
| `n_dead_tup` | **27,116** | **27,657** | +541 |
| `n_mod_since_analyze` | 0 | 0 | 0 |
| `n_ins_since_vacuum` | 0 | 0 | 0 |
| `last_vacuum` | 06:29:00.325Z | 06:35:00.662Z | |
| `last_analyze` | 06:29:01.630Z | 06:35:02.928Z | |
| `last_autovacuum` | 07:47:10.331Z 12-14 | same | |
| `last_autoanalyze` | 19:54:40.667Z 12-14 | same | |
| `vacuum_count` / `analyze_count` | 517 / 517 | 518 / 518 | **+1** / +1 |
| `autovacuum_count` / `autoanalyze_count` | 12 / 17 | 12 / 17 | 0 |
| `idx_scan` / `seq_scan` | 39,000 / 13 | 39,017 / 13 | +17 / 0 |
| `reltuples` | 669,364 | 668,697 | −667 |
| `relpages` | 32,784 | 32,784 | 0 |
| `relallvisible` | 32,176 | 32,176 | 0 |
| pages not all-visible | **608** (1.85 %) | **608** | 0 |
| snapshot xmin / xmax | 4290007 / 4290007 | 4290087 / 4290132 | xmax +125 |

- `relkind` r; reloptions `autovacuum_vacuum_scale_factor=0.05`,
  `autovacuum_analyze_scale_factor=0.02`.
- **xids used between the readings:** 125 in 314.4 s (0.40 / s), two
  readings. No slot or standby exists, so there is no xid age to put a span
  on.
- **`pg_stat_statements`, the 15 rows naming the MV by calls:** two moved.
  The PostgREST read `-6234208385967956460` (`WITH pgrst_source AS ( SELECT
  "public"."official_donor_rollup_mv"."relationship_type", …`) 31,322 →
  31,339 calls (+17, rows +17, +899.6 ms). `VACUUM (ANALYZE)
  public.official_donor_rollup_mv` (`813476907718799283`) 517 → 518 calls
  (+2,724.7 ms; rows 0). The other 13 — the 29- and 5-call PostgREST reads,
  migration bodies, a DO block, ad-hoc reads — did not move. **No statement
  that writes the MV appears with a call in the pair.**
- The loop was arming at both readings (`odr_rows_15m`: three arms and three
  reaps in each window, every arm `→ -00:00:01`, every reap `succeeded:
  VACUUM`, 1,493–1,762 ms).

## X3 — every `dead_tuples` row against its line (06:31:28.15Z)

The trigger is `dispatch_one_unit`'s expression, copied; the line is the
rule's percentage of it; "over" is the function's own `>=`. 15 rows.

| job | table | reltuples | thr · sf | trigger | line | n_dead_tup | % of trigger | over | last_vacuum | last_autovacuum | newest reaped succeeded | all-visible | armed 24 h | armed since 19:55Z 12-14 |
|---|---|---:|---|---:|---:|---:|---:|---|---|---|---|---|---:|---:|
| odr-mv-vacuum-analyze | official_donor_rollup_mv | 669,364 | 50 · 0.05 | 33,518.2 | 20,110.9 | 27,116 | 80.9 | **yes** | 12-16 06:29:00.32Z | 12-14 07:47:10.33Z | 12-16 06:31:00.32Z | 32,176 / 32,784 (0.9815) | 313 | 455 |
| dpr-vacuum-analyze | donor_party_rollup_mv | 3,096,340 | 50 · 0.02 | 61,976.8 | 37,186.1 | 0 | 0 | no | 12-15 15:23:10.72Z | 11-24 15:22:39.10Z | 12-15 15:25:00.13Z | 40,779 / 40,779 (1) | 1 | 1 |
| ec-vacuum-analyze | entity_connections | 11,318,800 | 50 · 0.05 | 565,990 | 339,594 | 137 | 0 | no | 12-15 10:51:00.38Z | 12-13 05:32:45.95Z | 12-15 10:53:00.63Z | 373,004 / 373,641 (0.9983) | 1 | 1 |
| ecs-vacuum-analyze | entity_connection_stats_mv | 5,036,070 | 50 · 0.05 | 251,853.5 | 151,112.1 | 234 | 0.1 | no | 12-15 08:11:12.31Z | — | 12-15 08:13:00.92Z | 42,347 / 42,347 (1) | 1 | 1 |
| entity-tags-vacuum-analyze | entity_tags | 5,788,670 | 50 · 0.05 | 289,483.5 | 173,690.1 | 84,354 | 29.1 | no | 12-15 08:17:45.26Z | 11-05 21:17:16.75Z | 12-15 08:19:00.22Z | 50,994 / 134,901 (0.378) | 1 | 1 |
| fe-vacuum-analyze | financial_entities | 5,412,620 | 50 · 0.05 | 270,681 | 162,408.6 | 0 | 0 | no | 12-15 23:29:02.32Z | — | 12-15 23:31:00.12Z | 245,569 / 245,569 (1) | 1 | 2 |
| fr-vacuum-analyze | financial_relationships | 16,126,300 | 50 · 0.02 | 322,576 | 193,545.6 | 0 | 0 | no | 12-15 07:51:00.26Z | — | 12-15 07:53:00.19Z | 693,165 / 693,165 (1) | 1 | 1 |
| odbt-vacuum-analyze | official_donor_bracket_totals | 20,595 | 50 · 0.05 | 1,079.8 | 647.9 | 0 | 0 | no | 12-15 07:59:00.11Z | 12-14 07:47:06.07Z | 12-15 08:01:00.13Z | 253 / 253 (1) | 1 | 1 |
| odt-vacuum-analyze | official_donor_totals | 7,517 | 50 · 0.05 | 425.9 | 255.5 | 0 | 0 | no | 12-15 07:57:00.15Z | 12-14 07:47:05.93Z | 12-15 07:57:00.24Z | 117 / 117 (1) | 1 | 1 |
| officials-vacuum-analyze | officials | 39,468 | 1000 · 0 | 1,000 | 600 | 0 | 0 | no | 12-13 21:09:00.48Z | 12-15 21:10:31.98Z | 12-13 21:11:00.86Z | 2,590 / 2,590 (1) | 0 | 0 |
| osar-vacuum-analyze | official_sector_affinity_rollup | 25,636 | 50 · 0.05 | 1,331.8 | 799.1 | 0 | 0 | no | 12-15 20:03:00.25Z | 12-14 19:54:43.60Z | 12-15 20:03:01.20Z | 495 / 495 (1) | 1 | 1 |
| osdr-vacuum-analyze | official_small_dollar_rollup | 7,528 | 50 · 0.05 | 426.4 | 255.8 | 0 | 0 | no | 12-15 08:07:00.09Z | 12-14 07:47:18.99Z | 12-15 08:09:00.12Z | 101 / 101 (1) | 1 | 1 |
| treemap-individuals-vacuum-analyze | treemap_individuals_rollup | 1,285,920 | 50 · 0.05 | 64,346 | 38,607.6 | 3,072 | 4.8 | no | 12-15 19:59:00.26Z | 12-14 19:54:42.45Z | 12-15 20:01:00.16Z | 18,661 / 18,712 (0.9973) | 1 | 1 |
| votes-vacuum-analyze | votes | 1,335,950 | 50 · 0.05 | 66,847.5 | 40,108.5 | 15,733 | 23.5 | no | 12-16 03:11:00.43Z | 11-25 02:55:46.47Z | 12-16 03:13:00.11Z | 72,199 / 73,085 (0.9879) | 1 | 1 |
| xsr-vacuum-analyze | external_source_refs | 621,010 | 50 · 0.05 | 31,100.5 | 18,660.3 | 2,003 | 6.4 | no | 12-13 14:37:01.31Z | — | 12-13 14:39:00.46Z | 16,207 / 16,207 (1) | 0 | 0 |

- **Over its line now:** `odr-mv-vacuum-analyze` alone.
- **Armed more than twice since 19:55Z 12-14:** `odr-mv-vacuum-analyze` alone
  (455). The rest armed 0–2 times.
- On prod the MV's trigger is 33,518.2 and its line 20,110.9: Cowork's clone
  arithmetic (33,510 / 20,106) holds.

## X4 — what the vacuums since the onset left (06:31:38.59Z)

**37 tables** have a vacuum after 19:55:00Z 12-14; **18** read `n_dead_tup`
0. Two were read under 10 minutes after their vacuum (marked). Printed, not
judged: a table written since its vacuum holds dead tuples for that reason.

| # | table | n_live_tup | n_dead_tup | vacuum (kind) | s since | < 10 min | n_mod_since_analyze | last_analyze | last_autoanalyze | all-visible |
|---:|---|---:|---:|---|---:|---|---:|---|---|---|
| 1 | public.entity_tags | 5,788,733 | 84,354 | 12-15 08:17:45.26Z (vacuum) | 80,033 | no | 937 | 12-15 08:17:58.72Z | 12-15 16:16:51.82Z | 50,994 / 134,901 (0.378) |
| 2 | public.official_donor_rollup_mv | 669,364 | 27,116 | 12-16 06:29:00.32Z (vacuum) | 158 | **yes** | 0 | 12-16 06:29:01.62Z | 12-14 19:54:40.66Z | 32,176 / 32,784 (0.9815) |
| 3 | public.votes | 1,335,948 | 15,733 | 12-16 03:11:00.43Z (vacuum) | 12,038 | no | 1,062 | 12-16 03:11:02.65Z | 12-14 21:26:46.04Z | 72,199 / 73,085 (0.9879) |
| 4 | public.treemap_individuals_rollup | 1,285,919 | 3,072 | 12-15 19:59:00.26Z (vacuum) | 37,958 | no | 0 | 12-15 19:59:00.60Z | 12-14 19:54:43.51Z | 18,661 / 18,712 (0.9973) |
| 5 | public.entity_connection_stats_mv | 5,036,096 | 234 | 12-15 08:11:12.31Z (vacuum) | 80,426 | no | 480 | 12-15 08:11:14.36Z | — | 42,347 / 42,347 (1) |
| 6 | public.proposals | 105,320 | 204 | 12-15 21:06:38.52Z (autovacuum) | 33,900 | no | 246 | — | 12-15 21:06:40.05Z | 18,692 / 18,692 (1) |
| 7 | public.entity_connections | 11,318,806 | 137 | 12-15 10:51:00.38Z (vacuum) | 70,838 | no | 690 | 12-16 03:51:45.84Z | 12-13 05:32:54.50Z | 373,004 / 373,641 (0.9983) |
| 8 | public.governing_bodies | 622 | 112 | 12-14 21:10:42.63Z (autovacuum) | 120,056 | no | 112 | — | 12-14 21:10:42.65Z | 42 / 42 (1) |
| 9 | public.cron_job_budget | 22 | 49 | 12-15 13:29:09.71Z (autovacuum) | 61,349 | no | 31 | — | 12-16 00:49:40.80Z | 0 / 3 (0) |
| 10 | public.status_snapshot | 49 | 48 | 12-15 06:06:07.50Z (autovacuum) | 87,931 | no | 1 | — | 12-16 06:05:55.02Z | 0 / 23 (0) |
| 11 | public.platform_usage | 279 | 30 | 12-16 06:00:54.54Z (autovacuum) | 1,844 | no | 0 | — | 12-16 06:30:55.91Z | 1 / 12 (0.0833) |
| 12 | public.platform_alert_state | 30 | 26 | 12-16 06:01:54.61Z (autovacuum) | 1,784 | no | 26 | — | 12-16 06:01:54.61Z | 2 / 2 (1) |
| 13 | public.supabase_prometheus_state | 4 | 20 | 12-16 04:00:49.07Z (autovacuum) | 9,050 | no | 16 | — | 12-16 04:30:50.49Z | 0 / 1 (0) |
| 14 | cron.job | 48 | 17 | 12-16 05:23:52.76Z (autovacuum) | 4,066 | no | 22 | — | 12-16 05:49:54.02Z | 0 / 2 (0) |
| 15 | public.platform_counts | 16 | 16 | 12-15 03:54:01.10Z (autovacuum) | 95,857 | no | 0 | — | 12-16 03:53:48.77Z | 0 / 1 (0) |
| 16 | public.pipeline_state | 60 | 10 | 12-16 06:26:55.76Z (autovacuum) | 283 | **yes** | 9 | — | 12-16 06:27:55.78Z | 14 / 15 (0.9333) |
| 17 | public.dispatch_log | 12,148 | 9 | 12-16 01:45:43.46Z (autovacuum) | 17,155 | no | 237 | — | 12-16 01:45:43.55Z | 1,109 / 1,109 (1) |
| 18 | public.entity_engagement_rollup_mv | 6 | 6 | 12-15 06:06:07.50Z (autovacuum) | 87,931 | no | 24 | — | 12-14 06:55:03.23Z | 1 / 1 (1) |
| 19 | public.platform_limits | 59 | 5 | 12-16 06:00:54.56Z (autovacuum) | 1,844 | no | 20 | — | 12-16 04:30:50.51Z | 9 / 9 (1) |
| 20 | public.agency_staffing_rollup | 140 | 0 | 12-15 00:07:50.91Z (autovacuum) | 109,428 | no | 39 | — | 12-01 00:08:12.57Z | 3 / 3 (1) |
| 21 | public.chord_donor_state_party_flows_mv | 337 | 0 | 12-15 01:06:53.77Z (autovacuum) | 105,885 | no | 0 | — | 12-15 01:06:53.78Z | 6 / 6 (1) |
| 22 | public.chord_industry_flows_mv | 102 | 0 | 12-15 01:06:53.79Z (autovacuum) | 105,885 | no | 0 | — | 12-15 01:06:53.80Z | 3 / 3 (1) |
| 23 | public.donor_party_rollup_mv | 3,096,336 | 0 | 12-15 15:23:10.72Z (vacuum) | 54,508 | no | 0 | 12-15 15:23:12.35Z | 12-15 15:08:19.49Z | 40,779 / 40,779 (1) |
| 24 | public.entity_search_index | 397,413 | 0 | 12-16 06:06:01.80Z (autovacuum) | 1,537 | no | 0 | — | 12-16 06:06:02.65Z | 16,516 / 16,516 (1) |
| 25 | public.financial_entities | 5,412,619 | 0 | 12-15 23:29:02.32Z (vacuum) | 25,356 | no | 0 | 12-15 23:29:10.61Z | 12-14 07:58:15.87Z | 245,569 / 245,569 (1) |
| 26 | public.financial_relationships | 16,126,253 | 0 | 12-15 07:51:00.26Z (vacuum) | 81,638 | no | 0 | 12-15 07:51:09.49Z | — | 693,165 / 693,165 (1) |
| 27 | public.group_donor_rollup | 47,208 | 0 | 12-16 03:14:53.53Z (autovacuum) | 11,805 | no | 0 | — | 12-16 03:14:53.73Z | 1,730 / 1,730 (1) |
| 28 | public.group_donor_rollup_summary | 581 | 0 | 12-16 03:14:53.74Z (autovacuum) | 11,805 | no | 0 | — | 12-16 03:14:53.75Z | 12 / 12 (1) |
| 29 | public.homepage_agency_counts_mv | 133 | 0 | 12-16 06:05:55.02Z (autovacuum) | 1,544 | no | 0 | — | 12-16 06:05:55.03Z | 2 / 2 (1) |
| 30 | public.official_donor_bracket_totals | 20,595 | 0 | 12-15 07:59:00.11Z (vacuum) | 81,158 | no | 0 | 12-15 07:59:00.17Z | 12-14 19:54:39.06Z | 253 / 253 (1) |

- **The two read under 10 minutes:** the MV (158 s, 27,116 dead, 0 modified
  since its analyze) and `pipeline_state` (283 s, 10 dead, 9 modified since).
- **Two more carry dead tuples with no write since their own `VACUUM
  (ANALYZE)`:** `treemap_individuals_rollup` (3,072 dead, `n_mod_since_analyze`
  0, 51 pages not all-visible of 18,712, 0.27 %) and, with 1,062 writes since,
  `votes` (15,733 dead, 886 pages not all-visible of 73,085, 1.21 %). Both
  are under their lines.

## D1 — the onset (06:31:49.51Z)

**Every `odr-mv-vacuum-analyze` row, 07:00Z → 20:10Z 12-14: seven, all from
19:55Z.** No odr row falls between 07:00Z and 19:55Z (the autovacuum at
07:47:10Z reset the floor's anchor).

- **The loop's first arm, whole:** id 48535, `ticked_at`
  19:55:00.651403Z, `source` pg_cron, `job` odr-mv-vacuum-analyze,
  `decision` armed, `reason` `dead_tuples > 60% of trigger + floor 24 hours →
  -00:00:01`, `live_units` 0, `live_caps_mb` 0, `armed_jobid` 4877,
  `armed_jobname` `disp-odr-mv-vacuum-analyze-1797278100`, `armed_for`
  19:57:00Z, `unit_rows` / `unit_ms` NULL, `runid_floor` 349679, `excluded`
  NULL, `box` {io: all_mbps 31.36, io_time_pct 82.8, reads_ps 1659.8,
  busy_streak 0; probe at 19:54:00.34Z: 2 active, 15 client, longest active
  300 s; memory: MemAvailable 326 MB, swap 566 MB, load1 1.4}. **Its term is
  `pct`** (the floor's anchor was 07:47:10Z, about 12 h earlier).
- The six after it: reaped 19:59:00.10Z (1,562 ms) → armed 19:59:00.24Z →
  reaped 20:03:00.39Z (1,572 ms) → armed 20:03:00.75Z → reaped 20:07:00.15Z
  (1,740 ms) → armed 20:07:00.44Z. Every arm `→ -00:00:01`, every reap
  `succeeded: VACUUM`.
- **What armed from 07:47:10Z to 19:55:01Z:** 54 arms — `ec-crawl` and
  `fe-crawl` through the day, `ecs-vacuum-analyze` (07:53Z),
  `entity-tags-vacuum-analyze` (07:57Z), `ec-vacuum-analyze` (10:41Z, on
  request), `vote-rolls` and `bill-details` (GHA request stamps), then
  **`donor-rollup-refresh` at 19:47:00.34Z** (`stale_after 12 hours →
  -00:00:06`, for 19:49Z), and the odr arm at 19:55:00.65Z.
- **The last units armed before the 19:54:40Z autoanalyze:** `fe-crawl`
  (19:43:00Z) and `donor-rollup-refresh` (19:47:00Z). From the tree, only
  `donor-rollup-refresh` writes the MV:
  `donor_rollup_rebuild_bulk_dispatched()` → `donor_rollup_rebuild_bulk()`,
  which DELETEs a chunk's officials' rows and INSERTs their top-200 + tail rows
  (`20261111004000_fix1393_donor_bulk_preloop_transaction_timeout.sql`
  :539–567). `fe-crawl` (`run_fe_totals_crawl`) writes `financial_entities`.
- **Its run:** `data_sync_log` `donor_rollup_refresh` started 19:49:00.07Z,
  `complete` 19:54:18.46Z, `rows_inserted` **27,300**; reaped 19:55:00.19Z
  (`succeeded: CALL`, 319,340 ms). The autoanalyze followed 22 s after its
  end; the odr arm 20 s after that.
- The other `data_sync_log` rows in the span (98) are `front_door_watch`,
  `entity_connections_rebuild`, `financial_entity_totals_refresh`,
  `congress_vote_rolls` and `congress_bill_details`; none writes the MV.

## E1 and E2 — `entity_tags` (06:32:12.62Z)

E1's window is 00:00Z 12-14 → 06:32Z 12-16 (the read's minute).

- **Tuesday's `tag_rules` row, whole:** started 21:12:12.793Z 12-15,
  completed 21:16:24.294Z (251.5 s), `complete`, `rows_inserted` 122,633,
  `rows_updated` 0, `rows_failed` 0, no error. `metadata`: `kept_total` 22
  (proposals 0, financial entities 22, officials 0), `peak_rss_mb` 209,
  `github_run_id` 49647196021, `github_workflow` nightly-sync, attempt 1,
  **`deleted_stale_total` 58** (proposals 54, officials 4, financial entities
  0), **`written_inserted_total` 117** (proposals 117), **`written_updated_total`
  762** (officials 698, proposals 64), **`unchanged_total` 121,732**
  (financial entities 83,878, proposals 29,754, officials 8,100). **The
  nightly ran FIX-1517's diff write.**
- Monday's `tag_rules` row (21:13:39Z → 21:20:50Z 12-14, 430.9 s, 122,574,
  kept 22) carries no diff counts: the old path.
- `run_rule_taggers` in the window: daily `pre_vote_timing` 06:57Z 12-14
  (690 written) and 06:33Z 12-15 (139); **weekly `size_tags` 16:03:00Z →
  16:15:32Z 12-15** (752.2 s, `tags_written` 117,306: `updated_rows`
  104,004, `inserted_rows` 13,302, `deleted_rows` 1,335).
- **`entity-tags-vacuum-analyze`:** armed 07:57:15.31Z 12-14 (`→ -00:14:00`)
  → reaped 08:01:00.59Z (54,128 ms); armed 08:13:03.11Z 12-15 (`→
  -00:11:59`) → reaped 08:19:00.22Z (58,724 ms). Both on the floor, both
  `succeeded: VACUUM`.
- **Every canary row's `vm_degraded:entity_tags`:** 05:00:39Z 12-14 39.9 %;
  21:46:10Z 12-14 39.8 %; 05:00:55Z 12-15 39.8 %; 00:48:36Z 12-16 37.8 %;
  **05:00:43Z 12-16 37.8 %** (new since cc-422). Each `escalate`.
- No `vacuum_request:entity-tags%` key.
- **E2:** relpages 134,901, relallvisible 50,994 (**0.378**); reltuples
  5,788,670. `n_dead_tup` 84,354, `n_live_tup` 5,788,733; ins 6,518,916, upd
  775,546, del 6,174,540, hot 122,366. **`n_mod_since_analyze` 937**,
  `n_ins_since_vacuum` 13,419. `last_vacuum` 08:17:45.27Z 12-15,
  `last_analyze` 08:17:58.72Z 12-15, **`last_autoanalyze` 16:16:51.83Z
  12-15**, `last_autovacuum` 11-05 21:17:16.75Z; counts vacuum 39, analyze
  39, autovacuum 5, autoanalyze 59. `generated_by`: rule ≈ 5,775,881, ai ≈
  12,523, curated ≈ 270. Bytes: heap 1,105,108,992, indexes 1,494,614,016,
  total 2,600,067,072.
- **Read beside the tree:** the canary's share is `pg_class.relallvisible /
  relpages` (`check_rebuild_autovacuum_status`,
  `20260801000000_fix943_autovacuum_hot_path_tables.sql`:266–270), which only
  a VACUUM or an ANALYZE rewrites. The last to write it was the autoanalyze at
  16:16:51Z 12-15, a minute after the weekly `size_tags` run wrote 117,306
  rows. Tuesday's nightly (21:12Z) came after it, and nothing has vacuumed or
  analyzed `entity_tags` since. So both 12-16 canary rows print the
  16:16:51Z figure, not the nightly's. `n_mod_since_analyze` 937 equals the
  nightly's 58 + 117 + 762.
- cc-423's owed line is not settled here; Wednesday's records read it.

## Spare 1 (06:47:29.22Z), quoted whole

```sql
-- cc-427 spare 1: the MV's indexes and the server's version (the index-vacuum
-- bypass needs one or more indexes); donor-rollup-refresh since the onset (its
-- registry row, arms / reaps, data_sync_log rows, the classes it was held off
-- by); every rollups-group arm since the onset; the horizon's candidates again
-- (counts). Read-only.
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'server_version_num', current_setting('server_version_num'),
  'mv_indexes', (SELECT jsonb_agg(jsonb_build_object('index', i.indexrelid::regclass::text,
                                                     'def', pg_get_indexdef(i.indexrelid),
                                                     'bytes', pg_relation_size(i.indexrelid))
                                  ORDER BY i.indexrelid::regclass::text)
                   FROM pg_index i WHERE i.indrelid = 'public.official_donor_rollup_mv'::regclass),
  'drr_registry', (SELECT jsonb_build_object('job', j.job, 'priority', j.priority, 'deadline_rule', j.deadline_rule,
                                             'exclusion_group', j.exclusion_group, 'unit_call', j.unit_call,
                                             'gates', j.gates, 'cap_mb', j.cap_mb)
                     FROM public.job_registry j WHERE j.job = 'donor-rollup-refresh'),
  'drr_dispatch', (SELECT jsonb_agg(jsonb_build_object('ticked_at', d.ticked_at, 'decision', d.decision,
                                                       'reason', left(d.reason, 160), 'armed_for', d.armed_for,
                                                       'unit_ms', d.unit_ms) ORDER BY d.ticked_at, d.id)
                     FROM public.dispatch_log d
                    WHERE d.ticked_at >= '2026-12-14T19:00:00Z'::timestamptz
                      AND d.job = 'donor-rollup-refresh' AND d.decision IN ('armed', 'reaped', 'missed')),
  'drr_sync', (SELECT jsonb_agg(jsonb_build_object('started_at', l.started_at, 'completed_at', l.completed_at,
                                                   'status', l.status, 'rows_inserted', l.rows_inserted,
                                                   'rows_updated', l.rows_updated,
                                                   'error', left(l.error_message, 160)) ORDER BY l.started_at)
                 FROM public.data_sync_log l
                WHERE l.pipeline = 'donor_rollup_refresh'
                  AND l.started_at >= '2026-12-13T00:00:00Z'::timestamptz),
  'drr_held_off', (SELECT jsonb_agg(jsonb_build_object('class', x.cls, 'n', x.n, 'first', x.first, 'last', x.last)
                                    ORDER BY x.n DESC, x.cls)
                     FROM (SELECT left(e, 48) AS cls, count(*) AS n, min(d.ticked_at) AS first, max(d.ticked_at) AS last
                             FROM public.dispatch_log d, unnest(d.excluded) AS e
                            WHERE d.ticked_at >= '2026-12-14T19:55:00Z'::timestamptz
                              AND e LIKE '%(donor-rollup-refresh)'
                            GROUP BY 1) x),
  'rollups_arms_since_onset', (SELECT jsonb_object_agg(z.job, z.n)
                                 FROM (SELECT d.job, count(*) AS n
                                         FROM public.dispatch_log d
                                         JOIN public.job_registry j ON j.job = d.job
                                        WHERE d.ticked_at >= '2026-12-14T19:55:00Z'::timestamptz
                                          AND d.decision = 'armed' AND j.exclusion_group = 'rollups'
                                        GROUP BY d.job) z),
  'live', (SELECT jsonb_agg(jsonb_build_object('job', a.job, 'ticked_at', a.ticked_at, 'armed_for', a.armed_for,
                                               'since_arm_s', round(EXTRACT(epoch FROM clock_timestamp() - a.ticked_at)::numeric))
                            ORDER BY a.ticked_at)
             FROM public.dispatch_log a
            WHERE a.ticked_at >= now() - interval '2 hours'
              AND a.decision = 'armed' AND a.armed_jobid IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                               WHERE x.armed_jobid = a.armed_jobid AND x.decision IN ('reaped', 'missed'))),
  'newest_tagger_rows', (SELECT jsonb_agg(jsonb_build_object('ticked_at', d.ticked_at, 'decision', d.decision,
                                                             'reason', left(d.reason, 120), 'unit_ms', d.unit_ms)
                                          ORDER BY d.ticked_at)
                           FROM public.dispatch_log d
                          WHERE d.ticked_at >= '2026-12-16T06:30:00Z'::timestamptz
                            AND d.job = 'rule-taggers-daily' AND d.decision IN ('armed', 'reaped', 'missed')),
  'horizon_now', (SELECT jsonb_build_object('n_backend_xmin', count(*) FILTER (WHERE a.backend_xmin IS NOT NULL),
                                            'n_backend_xid', count(*) FILTER (WHERE a.backend_xid IS NOT NULL),
                                            'max_age', max(GREATEST(age(a.backend_xmin), age(a.backend_xid))),
                                            'n_slots', (SELECT count(*) FROM pg_replication_slots),
                                            'n_prepared', (SELECT count(*) FROM pg_prepared_xacts),
                                            'snapshot_xmin', pg_snapshot_xmin(pg_current_snapshot())::text,
                                            'snapshot_xmax', pg_snapshot_xmax(pg_current_snapshot())::text)
                    FROM pg_stat_activity a WHERE a.pid <> pg_backend_pid())
)) AS spare1;
```

- **`server_version_num`** 170006 (PostgreSQL 17.6).
- **The MV's indexes:** one, `official_donor_rollup_mv_pkey` (UNIQUE btree on
  `official_id, relationship_type, rank`), 103,022,592 bytes.
- **`donor-rollup-refresh`:** priority 2, `stale_after 12 hours`, group
  `rollups`, gates `{prod_session}`, cap 64. **It is not starved by the loop:**
  armed 07:51:00Z 12-15 (`→ -00:04:06`) and 19:49:00Z 12-15 (`→ -00:02:06`),
  each reaped `succeeded: CALL` (106 ms, 151 ms). It was held off three times
  since the onset (`group busy: rollups` 2, first 07:47Z, last 19:47Z 12-15;
  `queued` 1, 07:49Z 12-15). **Its two runs since the onset wrote 0 rows**
  (`data_sync_log` 07:53:00Z and 19:51:00Z 12-15, `complete`, 0 / 0).
- Its runs before: 06:57Z 12-13 (4,135), 18:57Z 12-13 (0), **07:17Z 12-14
  `partial` (112,015; `box saturated (io_saturated) — resumable at chunk 25 of
  32`, ended 07:46:53Z, 17 s before the MV's last autovacuum)**, 19:49Z 12-14
  (27,300).
- **`rollups` arms since the onset:** odr-mv-vacuum-analyze 459;
  donor-rollup-refresh 2; dpr, odt, odbt, osar, osdr and treemap-individuals
  vacuums, donor-party-rollup-refresh, group-donor-rollup-refresh,
  agency-staffing-rollup-refresh and treemap-individuals-global-refresh 1
  each.
- **`live`:** only the odr unit (armed 06:45:00Z). `rule-taggers-daily`
  reaped 06:39:00.25Z (259,716 ms).
- **The horizon:** 0 backends with an xmin, 0 with an xid, 0 slots, 0
  prepared; snapshot xmin = xmax = 4290357.

## The verdict, by K9's clauses

**UNEXPLAINED.**

- **HELD** needs X1 to name a holder older than the loop. **X1 names no
  candidate at all** (no backend, slot, prepared transaction or standby; the
  snapshot's xmin equals its xmax), and spare 1 reads the same 17 minutes
  later. Not met.
- **NOT HELD, A WRITER** needs `n_tup_upd + n_tup_del` to move by 10,000 or
  more across the pair. **It moved by 0** (0 + 0), across a pair in which
  `vacuum_count` grew by 1 (517 → 518). Not met.
- **UNEXPLAINED** is "anything else": here, **no holder with a still table**.
  Both halves are above — X1 empty, X2's write counters flat, and `n_dead_tup`
  27,116 → 27,657 across a VACUUM that succeeded.

Hypothesis A as written ("held since before the loop began") is contradicted
by the read: nothing holds the horizon, the postmaster has not restarted, and
the loop still arms. Its supporting evidence (`entity_tags` at 37.8 % after
Tuesday's nightly) is the 16:16:51Z 12-15 autoanalyze's figure after the
weekly `size_tags` write, not a reading after the nightly (E1/E2 above).
Hypothesis B is contradicted too: no write counter moved across the pair,
`n_tup_upd` reads 0 for the table's whole stats life (the MV is written only
by DELETE and INSERT), and `donor-rollup-refresh`'s two runs since the onset
wrote 0 rows.

## What the reads point at (a reading, not the verdict)

A VACUUM that is not held and has nothing new to remove still leaves the
count, and the count sits on 608 pages that never become all-visible. That
matches **PostgreSQL's index-vacuum bypass**, from the 17 source:

- **`lazy_vacuum()`** (`src/backend/access/heap/vacuumlazy.c`): with
  `INDEX_CLEANUP` AUTO (the default, which the dispatched `VACUUM (ANALYZE)`
  uses), when the pages holding `LP_DEAD` line pointers number fewer than
  `BYPASS_THRESHOLD_PAGES` (0.02) × the table's pages, and the dead-item store
  is under 32 MB, VACUUM skips the index pass and the second heap pass. The
  `LP_DEAD` stubs stay, and a page holding one is not set all-visible.
- **`heapam_scan_analyze_next_tuple()`** (`heapam_handler.c`): ANALYZE counts
  every `LP_DEAD` line pointer as a dead row. In `VACUUM (ANALYZE)` the
  ANALYZE half reports last, so `n_dead_tup` is ANALYZE's count.
- **The numbers on prod:** 32,784 pages × 0.02 = **655.7**; the MV has **608**
  pages not all-visible (1.85 %) with no write and no holder to keep any page
  from being set — so at most 608 pages carry `LP_DEAD` items, under 655.7.
  The table has one index (the bypass applies only to a table with indexes).
  At a statistics target of 100 (the clone's `default_statistics_target`; not
  read on prod) ANALYZE samples 30,000 of the 32,784 pages, so its count moves
  a little each run (26,969 → 27,116 → 27,657 while `reltuples` moved −667).
- **The onset fits:** `donor-rollup-refresh` deleted and re-inserted 27,300
  rows at 19:49–19:54Z 12-14. The autoanalyze counted them (19:54:40Z), and
  the dispatcher armed at 19:55Z on `pct`. The first VACUUM pruned them to
  `LP_DEAD` stubs, found them on fewer than 2 % of the pages, and bypassed.
  ANALYZE then counted the stubs as dead — 80.9 % of the trigger, over the
  60 % line and under autovacuum's. The 07:17Z run that morning (112,015 rows)
  was followed by an autovacuum at 07:47:10Z, and no loop.
- **The same signature, under their lines:** `treemap_individuals_rollup`
  (3,072 dead, 0 written since its `VACUUM (ANALYZE)`, 51 pages not
  all-visible, 0.27 %) and `votes` (15,733 dead, 886 pages, 1.21 %; the
  12-15 pre-ec probe read 15,535 too).
- **What this reading predicts, unread:** the count stays until a write
  leaves `LP_DEAD` items on 48 or more further pages (656 in all). The next
  VACUUM then runs the index pass, the stubs become unused and the count
  falls. Autovacuum never fires (27,657 is under its 33,518). A `VACUUM` with
  `INDEX_CLEANUP ON` turns the bypass off. None of this was run.
- **Not read:** the per-page line pointers (`pageinspect` and `pgstattuple`
  are not installed and were not asked for), and a VACUUM's own report
  (`VERBOSE` was out of scope). So this is a reading of the source against
  prod's counters, not a measurement of the stubs.

## The ring (Tier A)

`data:box-health:series --hours 30 --json` from the worktree's
`packages/data` went to `../Claude/civitics/ring/ring-20261216T0527Z.raw`
(`read_at` 05:27:38.781Z 12-16). It was copied to `.json`, with an empty
`.err`.

- **Span:** 900 samples, 12-14 23:28:22Z → 12-16 05:26:22Z, none
  unparseable. The largest gap is 120.7 s.
- **Shared with `ring-20261216T0215Z.json`:** 804 samples, 12-14 23:28:22Z →
  12-16 02:14:22Z. Every raw value agrees. Only the new bank's first sample
  differs (its rates are null, as a bank's first always are).
- **Newest sample** (05:26:22Z): swap **420 MB**, `MemAvailable` **382 MB**,
  load1 0.07, io 1.6 %. That is under both STOP bars (1,000 / 150).

## The filing

One FIX, lane ops, filed after this audit's commit (cc-427 Item 4; its id is
in `docs/OPERATIONS.md` §"Every VACUUM row is dispatched" and in this run's
report): the dispatcher's `dead_tuples` term re-arms on
every tick when a vacuum leaves the table over its line. The guard is not
built here.

## The measurement (cc-430, 2026-12-17)

One statement on prod, once, on Craig's go of 2026-12-16 19:33 PST (03:33Z
12-17, "recs good"). Every other prod contact was a read. The file is
`scripts/odr-vacuum-index-cleanup.sql`; the reads are
`scripts/vacuum-loop-read.sql` X2 (three times), X3 and D2 (new here, twice),
and `scripts/fix1484-read-pass.sql` P1. The ring is
`scripts/ring-read-rate.mjs` (new here) on eight banks.

**The verdict, by cc-430's W5: BYPASS CONFIRMED.** Every clause is met:

- the VERBOSE output reports an index scan that removed **27,268** dead item
  identifiers (the bar is 20,000);
- X2b's `n_dead_tup` is **0**, under X3's line of **20,096.3**;
- D2's second run (05:18:03Z) shows **no `armed` row** of the unit after the
  statement's end. Its newest arm is 04:19:00.27Z, before the claim.

### The statement as run

From the primary's `packages/data`, one command, at the `:17` slot:

```
pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "cc-430 odr VACUUM INDEX_CLEANUP ON (FIX-1521)" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 120s --file C:/Users/Craig/Documents/Civitics/civitics-worktrees/fix-cc-430/scripts/odr-vacuum-index-cleanup.sql"
```

- **The gate:** its first poll opened at 04:20:14Z (`prod_op_gate` ok at
  04:20:13.971693Z DB clock, `blocked_by=[]`). The census passed: 4 renders
  for 4 events in 60 min (ratio 2.02, floor 6); edge 2 of 2,289 requests,
  0.09 % ≤ 1 % (P99 floor 11 at p0 0.23 %). The receipt reads `wait -0.1 s`
  from the script's own start (04:20:14.065Z). The launch came after
  04:17:05Z; its instant was not recorded.
- **The claim:** `prod_supervised_session` acquired, 17 guarded pipelines
  held. Claimed 04:20:19.229Z, released 04:20:27.505Z (8.3 s), one poll, no
  blocked tokens. `--then` exited 0.
- **What `db-query` printed:** `PROD (Supabase Pro) — WRITE PATH — CALL MODE
  (autocommit, statement_timeout=120s, claimant=cc-430 odr VACUUM
  INDEX_CLEANUP ON (FIX-1521))`, `TARGET HOST:
  aws-0-us-west-2.pooler.supabase.com`, the file whole under `STATEMENT(S):`,
  the 5 s pause, `proceeding.`, then two `SET`s (the timeout and the
  claimant).
- **The statement's wall:** **2,272.4 ms** by its own `pg_stat_statements`
  row (`-91501762010062753`, 1 call). It ran inside the claim, after the 5 s
  pause; no instant was printed for either edge. Its last edge is before
  04:20:27.505Z. VACUUM's own `elapsed` line reads 0.31 s; the rest is
  ANALYZE.
- **The rehearsals** (`--local --call --timeout 120s`, the clone): the first
  at 04:02:41Z removed 6,728 dead item identifiers from 395 pages (2.31 %;
  `index scans: 1`). The second, at 04:09:56Z in W3's order, had nothing left
  to remove. Both ran clean. The first ran before X2a because cc-429's marker
  was then holding the statement.

**The VERBOSE output, whole:**

```
INFO:  vacuuming "postgres.public.official_donor_rollup_mv"
INFO:  finished vacuuming "postgres.public.official_donor_rollup_mv": index scans: 1
pages: 0 removed, 32784 remain, 816 scanned (2.49% of total)
tuples: 0 removed, 671044 remain, 0 are dead but not yet removable
removable cutoff: 4321309, which was 0 XIDs old when operation ended
frozen: 0 pages from table (0.00% of total) had 0 tuples frozen
index scan needed: 608 pages from table (1.85% of total) had 27268 dead item identifiers removed
index "official_donor_rollup_mv_pkey": pages: 12576 in total, 0 newly deleted, 2718 currently deleted, 2718 reusable
avg read rate: 351.677 MB/s, avg write rate: 26.545 MB/s
buffer usage: 3802 hits, 13964 misses, 1054 dirtied
WAL usage: 1663 records, 1054 full page images, 644257 bytes
system usage: CPU: user: 0.07 s, system: 0.08 s, elapsed: 0.31 s
INFO:  vacuuming "postgres.pg_toast.pg_toast_169039"
INFO:  finished vacuuming "postgres.pg_toast.pg_toast_169039": index scans: 0
pages: 0 removed, 0 remain, 0 scanned (100.00% of total)
tuples: 0 removed, 0 remain, 0 are dead but not yet removable
removable cutoff: 4321309, which was 0 XIDs old when operation ended
new relfrozenxid: 4321309, which is 57 XIDs ahead of previous value
frozen: 0 pages from table (100.00% of total) had 0 tuples frozen
index scan not needed: 0 pages from table (100.00% of total) had 0 dead item identifiers removed
avg read rate: 0.000 MB/s, avg write rate: 0.000 MB/s
buffer usage: 24 hits, 0 misses, 0 dirtied
WAL usage: 1 records, 0 full page images, 188 bytes
system usage: CPU: user: 0.00 s, system: 0.00 s, elapsed: 0.00 s
INFO:  analyzing "public.official_donor_rollup_mv"
INFO:  "official_donor_rollup_mv": scanned 30000 of 32784 pages, containing 611974 live rows and 0 dead rows; 30000 rows in sample, 668765 estimated total rows
VACUUM
```

- **The index pass ran** (`index scans: 1`) over **the same 608 pages** X2a
  counted not all-visible (1.85 % of 32,784). It removed **27,268** dead item
  identifiers, against X2a's `n_dead_tup` of 27,358.
- **`tuples: 0 removed`** and **`0 are dead but not yet removable`.** There
  was no dead tuple for the heap pass to remove: what the counter carried was
  line-pointer stubs. Nothing held the horizon: the removable cutoff was 0
  XIDs old.
- **ANALYZE then counted 0 dead rows** in a 30,000-page sample, where the
  loop's ANALYZE had counted about 27,000.

### X2a / X2b / X2c

X2a was read before the statement; X2b 76 s after the claim's release; X2c
57 min after it.

| | X2a 04:09:33.935Z | X2b 04:21:43.785Z | X2c 05:17:37.932Z | Δ a→b | Δ b→c |
|---|---:|---:|---:|---:|---:|
| `n_tup_ins` / `n_tup_upd` / `n_tup_del` | 1,257,836 / 0 / 1,249,297 | same | same | **0** | **0** |
| `n_live_tup` | 669,067 | 668,876 | 668,876 | −191 | 0 |
| `n_dead_tup` | **27,358** | **0** | **0** | **−27,358** | 0 |
| `n_mod_since_analyze` / `n_ins_since_vacuum` | 0 / 0 | 0 / 0 | 0 / 0 | 0 | 0 |
| `last_vacuum` | 04:09:00.271Z | 04:21:00.047Z | 04:21:00.047Z | | |
| `last_analyze` | 04:09:01.507Z | 04:21:01.148Z | 04:21:01.148Z | | |
| `vacuum_count` / `analyze_count` | 804 / 804 | 808 / 808 | 808 / 808 | **+4** | **0** |
| `autovacuum_count` / `autoanalyze_count` | 12 / 17 | 12 / 17 | 12 / 17 | 0 | 0 |
| `idx_scan` / `seq_scan` | 40,866 / 13 | 40,898 / 13 | 41,049 / 13 | +32 / 0 | +151 / 0 |
| `reltuples` | 669,067 | 668,876 | 668,876 | −191 | 0 |
| `relpages` | 32,784 | 32,784 | 32,784 | 0 | 0 |
| `relallvisible` | 32,176 | **32,784** | 32,784 | **+608** | 0 |
| pages not all-visible | **608** (1.85 %) | **0** | **0** | −608 | 0 |
| snapshot xmin / xmax | 4321094 / 4321094 | 4321331 / 4321331 | 4322426 / 4322426 | | |
| `live` (unreaped arms) | odr, armed 04:07:01Z for 04:09Z, 153 s | odr, armed 04:19:00Z for 04:21Z, 164 s | none | | |

- **The four vacuums between X2a and X2b:** the unit's 04:13 and 04:17 runs,
  the statement (04:20:2xZ), and the unit's **04:21 run**. That last one was
  armed at 04:19:00.27Z, before the claim, and fired after the statement.
  `VACUUM (ANALYZE) public.official_donor_rollup_mv` (`813476907718799283`)
  went 804 → 807 calls (+4,077.6 ms). The statement is its own row. Between
  X2b and X2c no VACUUM of any kind ran.
- **No write reached the MV** across all three readings (ins / upd / del
  flat). The only movement is the PostgREST read (`-6234208385967956460`),
  33,188 → 33,220 → 33,371 calls.
- **The MV's page arithmetic after the statement:** 32,784 pages, all
  all-visible; 668,876 tuples; 0 dead. The line is 60 % of a trigger of 50 +
  0.05 × 668,876 = 33,493.8, so 20,096.3 (X3). The 2 % index-vacuum bypass
  bar is 655.7 pages.

### X3 (04:21:55.881Z)

odr's row: rule `dead_tuples > 60% of trigger + floor 24 hours`; reltuples
668,876; threshold 50, scale factor 0.05 (reloption); trigger **33,493.8**;
line **20,096.3**; `n_dead_tup` **0** (0.0 % of the trigger); **under the
line**; `last_vacuum` 04:21:00.047Z 12-17; `last_autovacuum` 07:47:10Z 12-14;
newest reaped/succeeded 04:19:00.137Z (the 04:17 run; the 04:21 run's reap
came at 04:23:00Z); 32,784 of 32,784 all-visible; **320 arms in 24 h, 745
since 19:55Z 12-14.** The other 14 `dead_tuples` rows are all under their
lines. The highest is `votes-vacuum-analyze` at 15,733 dead (23.5 % of its
trigger, line 40,108.5), then `xsr` 8.8 %, `treemap-individuals` 4.8 % and
`officials` 2.9 %.

### D2 — the loop around the statement

`w.lo` 03:17:00Z 12-17 (60 minutes before the planned 04:17Z start); the
arms by hour from 19:00Z 12-14.

**D2a, 04:23:36.541Z** (35 rows since `w.lo`: 15 armed, 15 reaped, 5
`nothing_due`). The last rows:

| id | ticked_at (12-17) | decision | armed_for | unit_ms | reason |
|---|---|---|---|---:|---|
| 51181 | 04:11:00.148Z | reaped | 04:09 | 1,422 | succeeded: VACUUM |
| 51182 | 04:11:00.342Z | armed | 04:13 | | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51184 | 04:15:00.257Z | reaped | 04:13 | 1,480 | succeeded: VACUUM |
| 51185 | 04:15:00.401Z | armed | 04:17 | | `… → -00:00:01` |
| 51186 | 04:17:00.326Z | nothing_due | | | live (odr-mv-vacuum-analyze); next: fe-crawl in 00:25:00 |
| 51188 | 04:19:00.136Z | reaped | 04:17 | 1,494 | succeeded: VACUUM |
| **51189** | **04:19:00.274Z** | **armed** | **04:21** | | `… → -00:00:01` (the last arm) |
| **51191** | **04:23:00.116Z** | **reaped** | 04:21 | **1,107** | succeeded: VACUUM |

Every reap since 03:17Z ran 1,339–1,505 ms; the 04:21 run, on the cleaned
table, ran 1,107. **The 04:23 tick did not re-arm the unit.** The newest
`armed` row whole: id 51189, `armed_jobid` 5802,
`disp-odr-mv-vacuum-analyze-1797481140`, `runid_floor` 359080, box readings
at 04:18Z (MemAvailable 334 MB, swap 497, io 1.1 %). The newest `reaped`
row: id 51191, the same jobid, 1,107 ms.

**D2b, 05:18:03.818Z:** the same 35 rows, nothing after 51191. **No `armed`
row of the unit after the statement**; `armed_total` 745 at both runs.

**The arms by day** (from 19:00Z 12-14): **12-14 55, 12-15 311, 12-16 319,
12-17 60** (all before 04:20Z). By hour, from 20Z 12-14, they read 8–16,
mostly 13–14: one arm every four minutes (arm at a tick, fire two minutes
later, reap and re-arm at the next tick). The lows are 8 (14Z 12-15), 9 (08Z
12-15) and 10 (08Z 12-16); the high is 16 (18Z 12-15). The onset hour (19Z
12-14) holds 2. 12-17's hours read 14, 14, 14, 13, then 5 to 04:19Z.

**The row's ttd and term now:** no committed read prints them. An `armed`
row's reason carries `<rule> → <ttd>` at the arm, never the term, and the
dispatcher keeps both in its own variables.

### What the hand VACUUM does to the row (W6, from the tree)

- **The floor's next due instant.** `dispatch_one_unit`
  (`20261203002000…_fix1367.sql:887–904`) anchors the floor on `v_lastvac` =
  the latest of `last_vacuum`, `last_autovacuum` and the newest `reaped` /
  `succeeded%` row of the job. odr has no `phase_lock`, so the floor's ttd is
  `(v_lastvac + 24 hours) − now`. A hand VACUUM moves `last_vacuum` to its own
  end, so it would have anchored the floor itself. Here the 04:21 run came
  after it and its reap is the latest (04:23:00.116Z). **The floor next falls
  due at 04:23:00Z 12-18**, at the first tick at or after it, unless the `pct`
  term arms the unit first.
- **An already-armed one-shot that fires after the statement** runs anyway.
  Its command is the unit's `unit_call` (`VACUUM (ANALYZE)
  public.official_donor_rollup_mv;`), the dispatcher decided at the arm, and
  the claim holds the next arm, not a fire already armed. A VACUUM that
  overlaps the statement waits for its `SHARE UPDATE EXCLUSIVE` lock. The
  04:21 one-shot (armed 04:19:00.27Z, before the claim at 04:20:19Z) did
  exactly this: it ran at 04:21:00Z on the cleaned MV, succeeded in 1,107 ms,
  moved `last_vacuum` to 04:21:00.047Z and `vacuum_count` to 808, and was
  reaped at 04:23:00Z. Nothing re-armed it. While any VACUUM runs in the
  database, the FIX-1322 occupant line holds every other bare VACUUM row
  (`io: vacuum live (vacuum:<table>)`, :736–752 and :1068).

### The ring's read rate (`scripts/ring-read-rate.mjs`)

Cowork's six banks (`ring-20261211T0132Z`, `…12T0735Z`, `…13T1934Z`,
`…15T0059Z`, `…16T0215Z`, `…16T0527Z`) plus this run's
`ring-20261217T0354Z` join to 5,108 samples, 12-09 19:34:22Z → 12-17
03:54:22Z. The one hole over 6 minutes is 12-12 07:34:22Z → 13:34:22Z (360
min, between two banks). A span is inclusive by minute. GB is 10⁹ bytes of
`counters.disk_read_bytes`, last minus first. `/data` is `nvme1n1` throughout.

**Cowork's spans, beside the script's.** Every figure Cowork gave
re-derives exactly; none differs.

| span (UTC) | n | median | p25 | mean | share > 1.5 | Cowork's share | GB | Cowork's GB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 13:00–19:00Z 12-11 | 181 | 0.46 | 0.28 | 1.18 | 0.10 | — | 25.4 | 25.4 |
| 13:00–19:00Z 12-12 (from 13:34Z) | 164 | 0.47 | 0.30 | 1.16 | 0.09 | — | 22.5 | 22.5 |
| 13:00–19:00Z 12-13 | 181 | 0.33 | 0.11 | 0.99 | **0.10** | 0.10 (n 181) | 21.4 | 21.4 |
| 13:00–19:00Z 12-14 | 181 | 0.34 | 0.12 | 0.98 | **0.09** | 0.09 | 21.3 | 21.3 |
| 13:00–19:00Z 12-15 | 181 | 2.45 | 0.40 | 5.83 | **0.59** | 0.59 | 125.9 | 125.9 |
| 13:00–19:00Z 12-16 | 181 | 2.34 | 0.28 | 2.01 | 0.52 | — | 43.5 | — |
| 00:00–05:00Z 12-12 | 151 | 0.52 | 0.34 | 1.35 | 0.11 | — | 24.3 | 24.3 |
| 00:00–05:00Z 12-13 | 151 | 0.34 | 0.16 | 0.68 | 0.11 | — | 12.2 | 12.2 |
| 00:00–05:00Z 12-14 | 150 | 0.17 | 0.05 | 0.43 | 0.07 | — | 7.7 (1 split: the 01:31Z restart) | — |
| 00:00–05:00Z 12-15 | 151 | 2.45 | 0.36 | 4.17 | 0.58 | — | 74.9 | — |
| 00:00–05:00Z 12-16 | 151 | 2.35 | 0.35 | 2.37 | **0.57** | 0.57 (n 151) | 42.7 | 42.7 |
| 00:00–03:54Z 12-17 | 118 | 2.49 | 0.67 | 2.74 | 0.62 | — | 34.4 | — |

**The onset** (`--list 2026-12-14T19:30Z..2026-12-14T20:30Z`, MB/s, reads/s,
io %):

| at (12-14) | read | r/s | io % | | at | read | r/s | io % |
|---|---:|---:|---:|---|---|---:|---:|---:|
| 19:30:22 | 0.64 | 15.1 | 0.9 | | 20:02:22 | 5.72 | 163.6 | 4.9 |
| 19:32:22 | 2.48 | 111.7 | 3.2 | | 20:04:22 | 0.91 | 18.4 | 0.7 |
| 19:34:22 | 0.88 | 15.9 | 0.8 | | 20:06:22 | 3.16 | 30.0 | 1.6 |
| 19:36:22 | 0.37 | 6.2 | 0.3 | | 20:08:22 | 0.48 | 11.1 | 0.4 |
| 19:38:22 | 0.35 | 4.6 | 0.2 | | 20:10:22 | 3.01 | 24.1 | 1.5 |
| 19:40:22 | 1.00 | 31.7 | 1.4 | | 20:12:22 | 0.65 | 18.2 | 0.6 |
| 19:42:22 | 0.11 | 7.5 | 0.4 | | 20:14:22 | 2.94 | 29.9 | 1.5 |
| 19:44:22 | 0.81 | 20.0 | 0.7 | | 20:16:22 | 0.59 | 15.2 | 0.5 |
| 19:46:22 | 0.15 | 16.8 | 0.8 | | 20:18:22 | 3.08 | 28.8 | 1.6 |
| 19:48:22 | 0.62 | 23.8 | 1.2 | | 20:20:22 | 0.58 | 14.9 | 0.6 |
| **19:50:22** | **16.58** | 1,145.2 | 58.5 | | 20:22:22 | 2.61 | 29.3 | 1.6 |
| **19:52:22** | **17.15** | 1,724.5 | 89.1 | | 20:24:22 | 0.43 | 15.6 | 0.6 |
| **19:54:22** | **18.71** | 1,659.8 | 82.8 | | 20:26:22 | 3.02 | 26.4 | 1.4 |
| 19:56:22 | 6.56 | 104.7 | 4.5 | | 20:28:22 | 0.36 | 15.4 | 0.6 |
| 19:58:22 | 3.57 | 52.6 | 2.3 | | 20:30:22 | 2.94 | 20.3 | 1.3 |
| 20:00:22 | 1.41 | 22.0 | 0.9 | | | | | |

19:30–19:48Z: median 0.63, share 0.10. 20:06–20:30Z: median 2.61, share 0.54,
alternating about 3.0 and 0.5 from 20:06Z, as Cowork read it.

**After the statement** (`ring-20261217T0354Z` + `ring-20261217T0518Z`, the
second bank; every sample from the statement's end to the newest):

| span | n | median | p25 | mean | max | share > 1.5 | GB |
|---|---:|---:|---:|---:|---:|---:|---:|
| the 55 min before (03:26–04:20Z 12-17) | 28 | 2.50 | 0.48 | 2.33 | 10.36 | 0.64 | 7.5 |
| **the 55 min after (04:21–05:16Z 12-17)** | 28 | **0.10** | 0.05 | 0.60 | 5.53 | **0.11** | **1.4** |

| at (12-17) | read | r/s | io % | | at | read | r/s | io % |
|---|---:|---:|---:|---|---|---:|---:|---:|
| 04:10:22 | 2.96 | 23.2 | 1.4 | | 04:44:22 | 0.04 | 3.2 | 0.3 |
| 04:12:22 | 0.53 | 6.8 | 0.3 | | 04:46:22 | 0.05 | 4.7 | 0.4 |
| 04:14:22 | 2.56 | 17.5 | 1.0 | | 04:48:22 | 0.04 | 3.2 | 0.3 |
| 04:16:22 | 0.13 | 6.0 | 1.0 | | 04:50:22 | 0.07 | 4.2 | 0.3 |
| 04:18:22 | 2.45 | 16.0 | 1.1 | | 04:52:22 | 0.05 | 4.9 | 0.4 |
| 04:20:22 | 0.25 | 8.1 | 0.3 | | 04:54:22 | 0.35 | 5.1 | 0.3 |
| **04:22:22** | 5.53 | 30.8 | 2.5 | | 04:56:22 | 0.05 | 4.4 | 0.2 |
| 04:24:22 | 0.12 | 4.6 | 0.2 | | 04:58:22 | 0.04 | 3.3 | 0.2 |
| 04:26:22 | 0.37 | 7.6 | 0.3 | | 05:00:22 | 0.27 | 8.0 | 0.4 |
| 04:28:22 | 0.06 | 3.1 | 0.2 | | 05:02:22 | 4.54 | 256.8 | 9.1 |
| 04:30:22 | 0.11 | 7.7 | 0.4 | | 05:04:22 | 0.42 | 13.7 | 0.5 |
| 04:32:22 | 2.37 | 112.4 | 2.4 | | 05:06:22 | 0.03 | 2.7 | 0.1 |
| 04:34:22 | 0.84 | 7.6 | 0.2 | | 05:08:22 | 0.03 | 3.2 | 0.3 |
| 04:36:22 | 0.06 | 5.4 | 0.2 | | 05:10:22 | 0.10 | 6.5 | 0.5 |
| 04:38:22 | 0.10 | 6.4 | 0.4 | | 05:12:22 | 0.04 | 3.1 | 0.3 |
| 04:40:22 | 0.29 | 9.3 | 0.6 | | 05:14:22 | 0.36 | 5.3 | 0.3 |
| 04:42:22 | 0.07 | 6.6 | 0.5 | | 05:16:22 | 0.41 | 5.2 | 0.3 |

**The alternation ends at the statement.** The 04:22:22Z sample holds the
statement and the 04:21 run. After it, every sample but two reads under 0.9
MB/s: 04:32:22Z (2.37) and 05:02:22Z (4.54, inside the 05:00Z canary run).
The 55 minutes after read 0.11 over 1.5 MB/s, beside 0.09–0.10 on the
quiet spans of 12-11 → 12-14. Fifty-five minutes is one span; the day's
quiet spans are FIX-1521's owed read.

## The guard, built and held (cc-431, 2026-12-18)

Code only, no prod contact. Two files in `supabase/held/`, not migrations; the
next ops prompt moves them and pushes them class P (OPERATIONS §"Every VACUUM
row is dispatched", FIX-1521's bullet).

- **File 1**, `supabase/held/fix1521_1_dispatch_one_unit_vacuum_left.sql`:
  `dispatch_one_unit` `af6f430d6bfe9805eed5a14e2ca837fa` →
  **`e5fa4a400dffff3b0eb0a0a4c63d68b7`**. The clone's `pg_get_functiondef`
  (LF, 1,166 body lines) plus six hunks: 2 lines changed, 105 added (1,269
  lines). The reap stamps `vacuum_left:<job>`; step 6 holds a row whose stamp
  reads over until a later vacuum. `dispatcher-r21.test.ts`, 14 / 14.
- **File 2**, `supabase/held/fix1521_2_odr_row_index_cleanup_on.sql`: odr's
  `unit_call` → `VACUUM (ANALYZE, INDEX_CLEANUP ON)
  public.official_donor_rollup_mv;`. Built on cc-430's BYPASS CONFIRMED.
  `fix1521-odr-row.test.ts`, 3 / 3.
- **Reverts, in order:** `scripts/fix1521-revert-odr-row.sql`, then
  `scripts/fix1521-revert-dispatch-one-unit.sql`.

### Case (a): the loop and its end, on one fixture

`dispatcher-r21` clone (a): a fabricated `cc431-vac` row (`dead_tuples > 0%
of trigger + floor 24 hours`, over its line at any count) over a table made in
the transaction, a synthetic `succeeded` run for its armed one-shot, one tick.
Each body in its own savepoint of one rolled-back transaction.

| | the old body (`af6f430d…`) | file 1 (`e5fa4a40…`) |
|---|---|---|
| the reaped row's reason | `succeeded: VACUUM` | `succeeded: VACUUM; left 0 dead, line 0` |
| the tick | `armed` cc431-vac, `dead_tuples > 0% of trigger + floor 24 hours → -00:00:01` | `nothing_due`, `next: cc431-vac in 1 day` |
| `vacuum_left:cc431-vac` | none | `{"at": <the reaped row's ticked_at>, "job": "cc431-vac", "rel": "public.cc431_vac_t", "n_dead_tup": 0, "trigger": 50, "pct": 0, "line": 0, "over": true, "relpages": 0, "relallvisible": 0, "run_end": <the run's end_time>, "armed_jobname": "disp-cc431-vac-990431001"}` |

A table made in the transaction has no statistics entry, so `n_dead_tup`
reads 0 (not NULL) and `reltuples` −1; the trigger is the GUC's 50 + 0.2 × 0.

### G8: the bypass reproduced on a scratch table (the clone, 01:49:03–01:49:04Z 12-18)

`scripts/vacuum-bypass-repro.sql`, statement by statement, each one
`node scripts/db-query.mjs --local --call --file <the statement>` (a psql
session of its own), so every read ran in a new session after the VACUUM's
session had ended. A VACUUM and its ANALYZE report to the shared statistics at
their end, and a new session's first read takes a new snapshot. The table had
autovacuum off; no other transaction was open on the clone (read at 01:48Z).

- **The table:** `public.cc431_bypass (id bigint PRIMARY KEY, pad text)
  WITH (autovacuum_enabled = false)`, 200,000 rows of a 100-byte pad, then
  `VACUUM (ANALYZE)`: **3,449 pages, 3,449 all-visible**, 0 dead.
- **The delete:** every row on pages 0, 100, 200, … (the ctid's page
  number): **2,030 rows on 35 pages** (1.01 % of 3,449; the 2 % bar is 69.0).

| after | `n_dead_tup` | pages all-visible | `n_live_tup` | the VERBOSE line that names the index scan |
|---|---:|---:|---:|---|
| `VACUUM (ANALYZE)` | 0 | 3,449 of 3,449 | 200,000 | — |
| the DELETE | 2,030 | 3,449 of 3,449 | 197,970 | — |
| `VACUUM (VERBOSE, ANALYZE)` #1 | **2,030** | **3,414** of 3,449 | 197,970 | `index scans: 0` · `index scan bypassed: 35 pages from table (1.01% of total) have 2030 dead item identifiers` |
| `VACUUM (VERBOSE, ANALYZE)` #2 | **2,030** | **3,414** of 3,449 | 197,970 | `index scans: 0` · `index scan bypassed: 35 pages from table (1.01% of total) have 2030 dead item identifiers` |
| `VACUUM (VERBOSE, ANALYZE, INDEX_CLEANUP ON)` | **0** | **3,449** of 3,449 | 197,970 | `index scans: 1` · `index scan needed: 35 pages from table (1.01% of total) had 2030 dead item identifiers removed` |

Both expectations held: twice the bypass left the count and 35 pages not
all-visible; `INDEX_CLEANUP ON` cleared both. The VERBOSE output, whole:

```
-- VACUUM (VERBOSE, ANALYZE) #1
INFO:  vacuuming "postgres.public.cc431_bypass"
INFO:  finished vacuuming "postgres.public.cc431_bypass": index scans: 0
pages: 0 removed, 3449 remain, 36 scanned (1.04% of total)
tuples: 2030 removed, 200000 remain, 0 are dead but not yet removable
removable cutoff: 2159546, which was 0 XIDs old when operation ended
frozen: 0 pages from table (0.00% of total) had 0 tuples frozen
index scan bypassed: 35 pages from table (1.01% of total) have 2030 dead item identifiers
avg read rate: 0.000 MB/s, avg write rate: 0.000 MB/s
buffer usage: 80 hits, 0 misses, 0 dirtied
WAL usage: 36 records, 0 full page images, 6272 bytes
system usage: CPU: user: 0.00 s, system: 0.00 s, elapsed: 0.00 s
INFO:  analyzing "public.cc431_bypass"
INFO:  "cc431_bypass": scanned 3449 of 3449 pages, containing 197970 live rows and 2030 dead rows; 30000 rows in sample, 197970 estimated total rows

-- VACUUM (VERBOSE, ANALYZE) #2
INFO:  vacuuming "postgres.public.cc431_bypass"
INFO:  finished vacuuming "postgres.public.cc431_bypass": index scans: 0
pages: 0 removed, 3449 remain, 36 scanned (1.04% of total)
tuples: 0 removed, 197970 remain, 0 are dead but not yet removable
removable cutoff: 2159547, which was 0 XIDs old when operation ended
frozen: 0 pages from table (0.00% of total) had 0 tuples frozen
index scan bypassed: 35 pages from table (1.01% of total) have 2030 dead item identifiers
avg read rate: 0.000 MB/s, avg write rate: 0.000 MB/s
buffer usage: 80 hits, 0 misses, 0 dirtied
WAL usage: 0 records, 0 full page images, 0 bytes
system usage: CPU: user: 0.00 s, system: 0.00 s, elapsed: 0.00 s
INFO:  analyzing "public.cc431_bypass"
INFO:  "cc431_bypass": scanned 3449 of 3449 pages, containing 197970 live rows and 2030 dead rows; 30000 rows in sample, 197970 estimated total rows

-- VACUUM (VERBOSE, ANALYZE, INDEX_CLEANUP ON)
INFO:  vacuuming "postgres.public.cc431_bypass"
INFO:  finished vacuuming "postgres.public.cc431_bypass": index scans: 1
pages: 0 removed, 3449 remain, 36 scanned (1.04% of total)
tuples: 0 removed, 197970 remain, 0 are dead but not yet removable
removable cutoff: 2159548, which was 0 XIDs old when operation ended
frozen: 0 pages from table (0.00% of total) had 0 tuples frozen
index scan needed: 35 pages from table (1.01% of total) had 2030 dead item identifiers removed
index "cc431_bypass_pkey": pages: 551 in total, 0 newly deleted, 0 currently deleted, 0 reusable
avg read rate: 0.000 MB/s, avg write rate: 0.000 MB/s
buffer usage: 704 hits, 0 misses, 0 dirtied
WAL usage: 112 records, 0 full page images, 14307 bytes
system usage: CPU: user: 0.00 s, system: 0.00 s, elapsed: 0.00 s
INFO:  analyzing "public.cc431_bypass"
INFO:  "cc431_bypass": scanned 3449 of 3449 pages, containing 197970 live rows and 0 dead rows; 30000 rows in sample, 197970 estimated total rows
```

(Each VACUUM also vacuumed the table's empty TOAST relation, `index scan not
needed: 0 pages`; those lines are left out above.) Then `DROP TABLE`.

### G9: the rehearsal on the clone (02:19:36–02:19:54Z 12-18)

cc-432's `cc-432.running` marker was in the prompts folder from before this
step. The wait ran its 30 minutes (01:49Z → 02:19:29Z) and the marker was
still there, so the rehearsal went on, as G9 says. Each file by `node
scripts/db-query.mjs --local --file`, outside a transaction:

| at (Z) | file | NOTICE |
|---|---|---|
| 02:19:40.4 | file 1 | `guard: dispatch_one_unit af6f430d… → this file's body` · `read-back ok: dispatch_one_unit e5fa4a400dffff3b0eb0a0a4c63d68b7 (was af6f430d…) · unchanged get_dispatcher_status d6bb02aa… / box_is_saturated b05961ca… / prod_op_gate 70a799ab…` |
| 02:19:40.7 | file 1 again | `already this file's body e5fa4a40… — re-applied in place, a no-op` · read-back ok |
| 02:19:41.0 | file 2 | `odr-mv-vacuum-analyze unit_call VACUUM (ANALYZE) … → VACUUM (ANALYZE, INDEX_CLEANUP ON) …: 1 row` · `read-back ok: … vac_rel official_donor_rollup_mv` |
| 02:19:41.2 | file 2 again | `already reads VACUUM (ANALYZE, INDEX_CLEANUP ON) …; — a no-op` · read-back ok |
| — | `pnpm check:job-registry` | 0 problem(s), 6 warning(s) (the six standing `no-band` warnings) |
| 02:19:49.5 | `scripts/fix1521-revert-odr-row.sql` | `… → VACUUM (ANALYZE) public.official_donor_rollup_mv;: 1 row` · read-back ok |
| 02:19:49.8 | `scripts/fix1521-revert-dispatch-one-unit.sql` | `guard: dispatch_one_unit e5fa4a40…` · `vacuum_left:% keys deleted: 0` · `read-back ok: dispatch_one_unit af6f430d… , 0 vacuum_left:% keys` |

The new body was live on the clone for 9.3 s; no dispatcher tick ran in that
window (no `dispatch_log` row 02:19:40–02:19:50Z), so no key was written.

**The clone as it started and as it ended** (02:19:36Z and 02:19:54Z), the
same on every count: `dispatch_one_unit` `af6f430d6bfe9805eed5a14e2ca837fa`;
odr's `unit_call` `VACUUM (ANALYZE) public.official_donor_rollup_mv;`; 0
`vacuum_left:%` keys; no `public.cc431_bypass`;
`supabase_migrations.schema_migrations` `20261215003000` / 602, the version
list's md5 `554db2901536246aebd7646de867799b` both times.

## The first quiet day (cc-434, 2026-12-18)

Read 04:28–05:20Z Fri 12-18 through `node scripts/db-query.mjs --prod`, which
enforces read-only; nothing here wrote anything on prod. Every statement is
a committed one, run with cc-434's literals:

- `scripts/fix1484-read-pass.sql` P1;
- `scripts/vacuum-loop-read.sql` X2, D2 (`w.lo` 04:00Z 12-17) and X3;
- `scripts/canary-read-runs.sql` C3.

P1 (04:28:10.670Z) reads every pin cc-430 read: the six md5s, head
`20261215003000` / 602, no `dispatcher_hold` in force, and the postmaster
start 2026-12-14T01:31:48.11981Z.

### L1: the verdict, **QUIET**

- **There is no `armed` odr row between 04:23:01Z 12-17 and 04:22:59Z
  12-18.**
  - The loop's last arm was 04:19:00.274Z 12-17, for 04:21Z. It was reaped
    at 04:23:00.116Z (id 51191).
  - The next row naming the unit is 04:23:01.058Z 12-18 (id 52013).
- **There is one `armed` row at or after 04:23Z 12-18, with its reap.**
  - id 52013 at 04:23:01.058Z, armed for 04:25Z, reason `… → 00:00:00`.
  - It ran at 04:25:00.106Z (X2's `last_vacuum`), took 1,277 ms, and was
    reaped `succeeded: VACUUM` at 04:27:00.188Z (id 52015).
  - This is the floor. It is the first tick past 24 h after the loop's last
    reap.
- **No two arms fall less than 10 minutes apart** after 04:23:01Z 12-17, so
  the STOP row did not fire.
- **Arms since 19:00Z 12-14: 746**, one more than cc-430's 745. By UTC day:
  55 / 311 / 319 / 60 / **1**.
- **The floor next falls due at 04:27Z 12-19**, 24 h after 52015's reap,
  unless the row crosses its line first.

### Every odr row since 04:00Z 12-17 (D2, 04:28:45.436Z)

D2's `rows_since_lo`: 16 rows, printed whole except `box`.

| id | ticked (Z) | decision | armed for | unit ms | reason |
|---:|---|---|---|---:|---|
| 51175 | 12-17 04:03:01Z | reaped | 12-17 04:01Z | 1,427 | `succeeded: VACUUM` |
| 51176 | 12-17 04:03:03Z | armed | 12-17 04:05Z | — | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51177 | 12-17 04:05:02Z | nothing_due | — | — | `live (odr-mv-vacuum-analyze); next: fe-crawl in 00:06:59` |
| 51178 | 12-17 04:07:00Z | reaped | 12-17 04:05Z | 1,351 | `succeeded: VACUUM` |
| 51179 | 12-17 04:07:01Z | armed | 12-17 04:09Z | — | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51180 | 12-17 04:09:00Z | nothing_due | — | — | `live (odr-mv-vacuum-analyze); next: fe-crawl in 00:03:00` |
| 51181 | 12-17 04:11:00Z | reaped | 12-17 04:09Z | 1,422 | `succeeded: VACUUM` |
| 51182 | 12-17 04:11:00Z | armed | 12-17 04:13Z | — | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51184 | 12-17 04:15:00Z | reaped | 12-17 04:13Z | 1,480 | `succeeded: VACUUM` |
| 51185 | 12-17 04:15:00Z | armed | 12-17 04:17Z | — | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51186 | 12-17 04:17:00Z | nothing_due | — | — | `live (odr-mv-vacuum-analyze); next: fe-crawl in 00:25:00` |
| 51188 | 12-17 04:19:00Z | reaped | 12-17 04:17Z | 1,494 | `succeeded: VACUUM` |
| 51189 | 12-17 04:19:00Z | armed | 12-17 04:21Z | — | `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01` |
| 51191 | 12-17 04:23:00Z | reaped | 12-17 04:21Z | 1,107 | `succeeded: VACUUM` |
| 52013 | 12-18 04:23:01Z | armed | 12-18 04:25Z | — | `dead_tuples > 60% of trigger + floor 24 hours → 00:00:00` |
| 52015 | 12-18 04:27:00Z | reaped | 12-18 04:25Z | 1,277 | `succeeded: VACUUM` |

- **The newest arm's `box`, from the 04:23:00Z probe:**
  - memory: swap 485 MB, `MemAvailable` 356 (39.4 %), load1 0.72;
  - IO: all-disk 6.13 MB/s, io 1.1 %;
  - `live_units` 0, `live_caps_mb` 0;
  - the one-shot was `disp-odr-mv-vacuum-analyze-1797567780` (jobid 5886),
    with `source` pg_cron.
- **No row carries the unit's command.** The reap's reason is pg_cron's
  command tag. The command shows up in X2's pgss, below.

### X2 (04:28:27.141Z) beside X2c

| | X2c 05:17:37.932Z 12-17 | X2 04:28:27.141Z 12-18 | Δ |
|---|---:|---:|---:|
| `n_tup_ins` / `n_tup_upd` / `n_tup_del` | 1,257,836 / 0 / 1,249,297 | 1,257,836 / 0 / 1,249,297 | **0** |
| `n_live_tup` | 668,876 | 667,844 | −1,032 |
| `n_dead_tup` | 0 | **0** | 0 |
| `n_mod_since_analyze` / `n_ins_since_vacuum` | 0 / 0 | 0 / 0 | 0 |
| `last_vacuum` | 04:21:00.047Z 12-17 | 04:25:00.106Z 12-18 | |
| `last_analyze` | 04:21:01.148Z 12-17 | 04:25:01.372Z 12-18 | |
| `vacuum_count` / `analyze_count` | 808 / 808 | **809 / 809** | **+1** |
| `autovacuum_count` / `autoanalyze_count` | 12 / 17 | 12 / 17 | 0 |
| `idx_scan` / `seq_scan` | 41,049 / 13 | 42,383 / 13 | +1,334 / 0 |
| `reltuples` | 668,876 | 667,844 | −1,032 |
| `relpages` | 32,784 | 32,784 | 0 |
| `relallvisible` | 32,784 | 32,784 | 0 |
| pages not all-visible | 0 | **0** | 0 |
| pgss `VACUUM (ANALYZE) public.official_donor_rollup_mv` (`813476907718799283`) calls | 807 | 808 | +1 |
| pgss `VACUUM (VERBOSE, INDEX_CLEANUP ON, ANALYZE) …` (`-91501762010062753`) calls | 1 | 1 | 0 |
| pgss PostgREST read (`-6234208385967956460`) calls | 33,371 | 34,704 | +1,333 |
| snapshot xmin / xmax | 4322426 / 4322426 | 4355252 / 4355252 | |
| `live` (unreaped arms) | none | none (`null`) | |

- **No write reached the MV between X2c and X2.** Inserts, updates and
  deletes are flat, and `n_mod_since_analyze` is 0.
- **`vacuum_count` 808 → 809 is the floor's arm**, the one the prompt
  expects. Its pgss text moved by one call, 807 → 808, so the unit ran the
  row's bare `VACUUM (ANALYZE)`.
- **After it, the MV has 0 dead tuples and 32,784 of 32,784 pages
  all-visible.**
- **`n_live_tup` and `reltuples` fell by 1,032.** No write counter moved;
  the floor's ANALYZE re-estimated them from its sample.
- **`idx_scan` +1,334 is the MV's readers,** beside the PostgREST read's
  +1,333 calls.
- **The line moves with `reltuples`.** The trigger is 50 + 0.05 × 667,844 =
  33,442.2, and the line is 60 % of that, 20,065.3 (it was 20,096.3). The 2 %
  bypass bar is 655.7 pages, unchanged.

### X3 (04:29:15.028Z): every `dead_tuples` row against its line

Sorted by `n_dead_tup` as a share of the line.

- **"Pages not all-visible"** is `relpages − relallvisible` from `pg_class`,
  as of each table's last VACUUM or ANALYZE.
- **The 2 % beside it** is PostgreSQL's index-vacuum bypass bar. That bar
  counts pages holding `LP_DEAD` items, so not-all-visible is an upper bound
  on it.
- **X3 prints no `unit_call`,** and nothing is added to it here.

| # | row | table | `reltuples` | threshold · scale | trigger | line | `n_dead_tup` | of the line | % of trigger | pages not all-visible / `relpages` | 2 % | `last_vacuum` | `last_autovacuum` | newest reaped succeeded | arms 24 h | arms since onset |
|---:|---|---|---:|---|---:|---:|---:|---:|---:|---|---|---|---|---|---:|---:|
| 1 | `votes-vacuum-analyze` | votes | 1,357,050 | 50 · 0.05 | 67,902.5 | 40,741.5 | 18,264 | 44.8 % | 26.9 | 2,137 / 73,085 (2.92 %) | **over** | 12-16 03:11:00Z | 11-25 02:55:46Z | 12-16 03:13:00Z | 0 | 1 |
| 2 | `xsr-vacuum-analyze` | external_source_refs | 621,010 | 50 · 0.05 | 31,100.5 | 18,660.3 | 5,390 | 28.9 % | 17.3 | 0 / 16,207 (0.00 %) | under | 12-13 14:37:01Z | — | 12-13 14:39:00Z | 0 | 0 |
| 3 | `treemap-individuals-vacuum-analyze` | treemap_individuals_rollup | 1,285,920 | 50 · 0.05 | 64,346.0 | 38,607.6 | 3,072 | 8.0 % | 4.8 | 51 / 18,712 (0.27 %) | under | 12-17 20:11:00Z | 12-14 19:54:42Z | 12-17 20:13:00Z | 1 | 3 |
| 4 | `entity-tags-vacuum-analyze` | entity_tags | 5,799,060 | 50 · 0.05 | 290,003.0 | 174,001.8 | 1,550 | 0.9 % | 0.5 | 72 / 134,901 (0.05 %) | under | 12-17 08:23:00Z | 11-05 21:17:16Z | 12-17 08:25:01Z | 1 | 3 |
| 5 | `ec-vacuum-analyze` | entity_connections | 11,271,000 | 50 · 0.05 | 563,600.0 | 338,160.0 | 2,840 | 0.8 % | 0.5 | 8,995 / 373,641 (2.41 %) | **over** | 12-17 11:01:02Z | 12-13 05:32:45Z | 12-17 11:03:01Z | 1 | 3 |
| 6 | `ecs-vacuum-analyze` | entity_connection_stats_mv | 5,036,110 | 50 · 0.05 | 251,855.5 | 151,113.3 | 622 | 0.4 % | 0.2 | 0 / 42,347 (0.00 %) | under | 12-17 08:27:04Z | — | 12-17 08:29:00Z | 1 | 3 |
| 7 | `dpr-vacuum-analyze` | donor_party_rollup_mv | 3,096,340 | 50 · 0.02 | 61,976.8 | 37,186.1 | 0 | 0.0 % | 0 | 0 / 40,779 (0.00 %) | under | 12-15 15:23:10Z | 11-24 15:22:39Z | 12-15 15:25:00Z | 0 | 1 |
| 8 | `fe-vacuum-analyze` | financial_entities | 5,416,960 | 50 · 0.05 | 270,898.0 | 162,538.8 | 0 | 0.0 % | 0 | 0 / 245,569 (0.00 %) | under | 12-17 23:43:02Z | — | 12-17 23:45:00Z | 1 | 4 |
| 9 | `fr-vacuum-analyze` | financial_relationships | 16,126,200 | 50 · 0.02 | 322,574.0 | 193,544.4 | 0 | 0.0 % | 0 | 0 / 693,165 (0.00 %) | under | 12-17 07:51:00Z | — | 12-17 07:53:00Z | 1 | 3 |
| 10 | `odbt-vacuum-analyze` | official_donor_bracket_totals | 20,595 | 50 · 0.05 | 1,079.8 | 647.9 | 0 | 0.0 % | 0 | 0 / 253 (0.00 %) | under | 12-17 08:11:00Z | 12-14 07:47:06Z | 12-17 08:13:00Z | 1 | 3 |
| 11 | `odr-mv-vacuum-analyze` | official_donor_rollup_mv | 667,844 | 50 · 0.05 | 33,442.2 | 20,065.3 | 0 | 0.0 % | 0 | 0 / 32,784 (0.00 %) | under | 12-18 04:25:00Z | 12-14 07:47:10Z | 12-18 04:27:00Z | 1 | 746 |
| 12 | `odt-vacuum-analyze` | official_donor_totals | 7,517 | 50 · 0.05 | 425.9 | 255.5 | 0 | 0.0 % | 0 | 0 / 117 (0.00 %) | under | 12-17 08:07:00Z | 12-14 07:47:05Z | 12-17 08:09:00Z | 1 | 3 |
| 13 | `officials-vacuum-analyze` | officials | 39,519 | 1,000 · 0 | 1,000.0 | 600.0 | 0 | 0.0 % | 0 | 0 / 2,590 (0.00 %) | under | 12-17 21:11:00Z | 12-17 21:10:44Z | 12-17 21:13:00Z | 1 | 1 |
| 14 | `osar-vacuum-analyze` | official_sector_affinity_rollup | 25,636 | 50 · 0.05 | 1,331.8 | 799.1 | 0 | 0.0 % | 0 | 0 / 495 (0.00 %) | under | 12-17 20:17:00Z | 12-14 19:54:43Z | 12-17 20:19:00Z | 1 | 3 |
| 15 | `osdr-vacuum-analyze` | official_small_dollar_rollup | 7,528 | 50 · 0.05 | 426.4 | 255.8 | 0 | 0.0 % | 0 | 0 / 101 (0.00 %) | under | 12-17 08:17:00Z | 12-14 07:47:18Z | 12-17 08:19:00Z | 1 | 3 |

- **All 15 rows are under their lines;** `over_line` is false on every one.
- **The three nearest their lines:**
  - `votes`: 44.8 %, 18,264 dead on a line of 40,741.5;
  - `external_source_refs`: 28.9 %, 5,390 on 18,660.3;
  - `treemap_individuals_rollup`: 8.0 %, 3,072 on 38,607.6.
- **`votes`, beside cc-430's X3 (04:21:55Z 12-17):**
  - dead tuples 15,733 → 18,264 (+2,531);
  - pages not all-visible 886 → 2,137 of 73,085, which is 1.21 % →
    **2.92 %**;
  - `reltuples` 1,335,950 → 1,357,050;
  - no vacuum since 03:11:00Z 12-16, and 0 arms in 24 h.
- **`treemap_individuals_rollup`, beside cc-430's X3:**
  - 3,072 dead and 51 pages not all-visible of 18,712 (0.27 %), on both
    reads;
  - between the two reads one more `VACUUM (ANALYZE)` ran (20:11:00Z 12-17,
    reaped succeeded at 20:13:00Z);
  - the count did not move across it.
- **`external_source_refs`:** 8.8 % of its trigger at cc-430's X3, and
  17.3 % now. `pg_class` counts 0 pages not all-visible as of its last
  vacuum, 14:37:01Z 12-13.
- **`entity_connections`:** 8,995 of 373,641 pages not all-visible
  (**2.41 %**). Its 2,840 dead are 0.8 % of its line. It was last vacuumed
  at 11:01:02Z 12-17.
- **odr:** 0 dead and 0 pages not all-visible, with 746 arms since the
  onset.

### D1: the donor rollup refresh since 04:00Z 12-17 (C3, 05:20:13.123Z)

**The entry in `list_scheduled_rollup_pipelines()`:**

- pg_cron jobid 24, `donor-rollup-refresh`: `schedule` `0 9,12 * * *`,
  `active` false, `has_active_job` false.
- Cadence 12 h from the registry (support 169); report past 18 h, escalate
  past 30 h.
- **What starts it:** the dispatcher, off `job_registry`'s
  `donor-rollup-refresh` row. That row's rule is `stale_after 12 hours` and
  its call is `CALL public.donor_rollup_rebuild_bulk_dispatched();`
  (`20261016230000_fix1316_return_donor_rollup_refresh.sql:897-904`).

**Its `rollup_watch_overrides` row:** FIX-1317's note row. Cadence, hold and
retirement are all null; `md5(note)` is `86c6a359…`. Its `updated_at` is
02:20:08.56Z 12-18, the shape a prod session's hold release leaves (held
fields cleared, `updated_at` stamped). The read does not say which session.

| started (Z) | completed (Z) | s | status | rows ins / upd |
|---|---|---:|---|---|
| 12-15 19:51:00.057 | 19:51:00.187 | 0.1 | complete | 0 / 0 |
| 12-16 07:55:00.120 | 07:55:00.212 | 0.1 | complete | 0 / 0 |
| 12-16 19:59:00.128 | 19:59:00.180 | 0.1 | complete | 0 / 0 |
| **12-17 07:59:00.092** | 07:59:00.142 | 0.0 | complete | **0 / 0** |
| **12-17 19:59:00.129** | 19:59:00.233 | 0.1 | complete | **0 / 0** |

- **Two runs since 04:00Z 12-17,** in bold. **Neither wrote a row.** X2's
  `n_tup_ins` / `n_tup_del` read 1,257,836 / 1,249,297 at X2a, X2b, X2c
  and X2.
- **Each row's metadata carries `skip_reason`, `watermark` and `horizon`.**
  C3 prints the keys, not their values.
- **The tree's path for 0 rows in 0.1 s** is `complete`, "caught up at the
  FIX-983 horizon" (`20261111004000_fix1393_donor_bulk_preloop_transaction_timeout.sql:347-382`).
  A run takes it unless `MAX(financial_relationships.updated_at)` over
  donation / ie_support / ie_oppose is past
  `pipeline_state.donor_rollup_watermark`.
- **The arms run 12.00–12.07 h apart,** start to start. The next falls about
  07:59Z 12-18.
- **The next run that can rewrite the MV** is the first such arm after an FR
  writer moves that maximum past the watermark.
  - fec_bulk's newest row is 12-13 21:08:54Z: complete at 23:20:44Z,
    4,483,493 rows.
  - cc-430's Lead 6 puts fec_bulk's next complete at about Sat 12-19 21:15Z.
  - So the first arm after it falls about 07:59Z Sun 12-20, unless another
    writer lands first.

### L4: the ring's read rate on the first quiet day (`scripts/ring-read-rate.mjs`)

The committed script, unchanged, on `ring-20261217T0518Z.json` (cc-430's
second bank) and this run's `ring-20261218T0313Z.json`: 1,557 samples,
23:18:22Z 12-15 → 03:12:22Z 12-18, no hole over 6 minutes. A span is
inclusive by minute; GB is 10⁹ bytes of `counters.disk_read_bytes`, last
minus first; `/data` is `nvme1n1` throughout, with no split. The script
re-derives cc-430's "55 min after" span exactly on these two banks (04:21–05:16Z
12-17: n 28, median 0.10, p25 0.05, mean 0.60, max 5.53, share 0.11, 1.4 GB).

**From the statement's end to the bank's newest minute:**

| span | n | median | p25 | mean | max | share > 1.5 | GB |
|---|---:|---:|---:|---:|---:|---:|---:|
| 04:24Z 12-17 → 03:12Z 12-18 (22.8 h) | 685 | 0.33 | 0.06 | 1.72 | 124.26 | 0.14 | 141.0 |

It holds Thursday's 06:00Z daily, the 11:10Z backup window and the 21:05Z
nightly.

**13:00–19:00Z, the quiet afternoon,** beside cc-430's table:

| span (UTC) | n | median | p25 | mean | share > 1.5 | GB | |
|---|---:|---:|---:|---:|---:|---:|---|
| 12-11 | 181 | 0.46 | 0.28 | 1.18 | 0.10 | 25.4 | before the loop |
| 12-12 (from 13:34Z) | 164 | 0.47 | 0.30 | 1.16 | 0.09 | 22.5 | before |
| 12-13 | 181 | 0.33 | 0.11 | 0.99 | 0.10 | 21.4 | before |
| 12-14 | 181 | 0.34 | 0.12 | 0.98 | 0.09 | 21.3 | before (the onset was 19:55Z) |
| 12-15 | 181 | 2.45 | 0.40 | 5.83 | 0.59 | 125.9 | the loop |
| 12-16 | 181 | 2.34 | 0.28 | 2.01 | 0.52 | 43.5 | the loop |
| **12-17** | **181** | **0.27** | **0.05** | **1.21** | **0.11** | **26.3** | **after** (max 31.54) |

**00:00–05:00Z 12-18 is not whole in the bank** (its newest sample is
03:12:22Z), so it is not printed. The same three hours and twelve minutes
on each day, like for like (00:00–03:12Z; the 5-hour figures beside them
re-derive the prompt's 24.3, 12.2 and 42.7 GB):

| day | n | median | p25 | mean | share > 1.5 | GB 00:00–03:12Z | GB 00:00–05:00Z | |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 12-12 | 97 | 0.50 | 0.34 | 0.66 | 0.07 | 7.6 | 24.3 | before |
| 12-13 | 97 | 0.29 | 0.13 | 0.57 | 0.08 | 6.6 | 12.2 | before |
| 12-16 | 97 | 2.27 | 0.25 | 1.60 | 0.55 | 18.4 | 42.7 | the loop |
| 12-17 | 97 | 2.50 | 0.91 | 2.85 | 0.63 | 28.7 | — | the loop |
| **12-18** | **97** | **0.59** | **0.13** | **0.90** | **0.12** | **10.5** | — | **after** |

**Whether it is back:** on the afternoon, at the level before the loop:
the median (0.27) is under all four afternoons before it (0.33–0.47); the
share over 1.5 MB/s (0.11) and the bytes (26.3 GB) sit 0.01 and 0.9 GB over
their highest (0.10, 25.4). In the early hours of 12-18 it reads
0.59 / 0.12 / 10.5 GB, above 12-12 and 12-13 (0.29–0.50 / 0.07–0.08 /
6.6–7.6 GB) and well under the loop's two nights (2.27–2.50 / 0.55–0.63 /
18.4–28.7 GB).

## The guard, pushed (cc-435, 2026-12-18)

FIX-1521's two files moved out of `supabase/held/` as
`20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql` and
`20261218002000_fix1521_2_odr_row_index_cleanup_on.sql` (one `git mv` each,
the SQL below each header byte-identical) and went to prod as one class-P
push. Every read below is `scripts/fix1521-read-push.sql` (R1, one read-only
statement, no literal instant) unless it says otherwise.

**The push.** Gate wait 06:47:02.125Z → `ok=true` 06:47:02.458Z (one poll;
census pass, 3 renders / 3 events in 60 min, ratio 1.52, floor 6; edge 1 of
999 requests = 0.10 %); `blocked_tokens []`; the claim 06:47:08.183Z →
06:47:09.342Z (1.2 s, 17 guarded pipelines held and cleared); 0
`data_sync_log` rows started inside the claim, skipped or otherwise; 0
`dispatch_log` ticks inside it (52096 at 06:47:00.497Z falls before it). The
two read-backs, as printed:

```
NOTICE (00000): [fix1521-1] guard: dispatch_one_unit af6f430d6bfe9805eed5a14e2ca837fa → this file's body
NOTICE (00000): [fix1521-1] read-back ok: dispatch_one_unit e5fa4a400dffff3b0eb0a0a4c63d68b7 (was af6f430d6bfe9805eed5a14e2ca837fa) · unchanged get_dispatcher_status d6bb02aab3eb8c9625275227f564c5c9 / box_is_saturated b05961ca6d1cf7e56874071bfe334da1 / prod_op_gate 70a799ab3df2484fc424fe2762ffa797
NOTICE (00000): [fix1521-2] odr-mv-vacuum-analyze unit_call VACUUM (ANALYZE) public.official_donor_rollup_mv; → VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;: 1 row
NOTICE (00000): [fix1521-2] read-back ok: odr-mv-vacuum-analyze unit_call VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;, vac_rel official_donor_rollup_mv
```

**R1 before and after.**

| | 05:16:27Z (before) | 06:45:26Z (before) | 06:47:14Z (at once) | 06:58:20Z (+11 min) |
|---|---|---|---|---|
| `dispatch_one_unit` | `af6f430d…` | `af6f430d…` | **`e5fa4a40…`** | `e5fa4a40…` |
| the other five | the table's | the table's | the table's | the table's |
| head / count | `20261215003000` / 602 | `20261215003000` / 602 | **`20261218002000` / 604** | `20261218002000` / 604 |
| odr's `unit_call` | `VACUUM (ANALYZE) …;` | `VACUUM (ANALYZE) …;` | **`VACUUM (ANALYZE, INDEX_CLEANUP ON) …;`** (`updated_at` 06:47:09.174Z) | the same |
| `vacuum_left:%` keys | none | none | none | none |
| `pause` / a hold in force | false / none | false / none | false / none | false / none |
| unreaped one-shots | fe-crawl (armed 05:13Z) | none | none | none |

The other five: `crawl_gate` `449f0739…`, `run_entity_connections_rebuild`
`9f795bfc…`, `get_dispatcher_status` `d6bb02aa…`, `box_is_saturated`
`b05961ca…`, `prod_op_gate` `70a799ab…`.

**Where prod was when the push landed.** Nothing was armed. odr's 04:23Z
floor arm had already run on the old body: armed 04:23:01.058Z (`dead_tuples
> 60% of trigger + floor 24 hours → 00:00:00`), its one-shot (jobid 5886,
runid 362784) `VACUUM (ANALYZE) public.official_donor_rollup_mv;` 04:25:00.098Z
→ 04:25:01.375Z succeeded, reaped 04:27:00.188Z `succeeded: VACUUM`, and the
MV read 0 dead after it (line 20,065.32). So no key was written for it (the
old body writes none), and odr's next arm is its floor's, 04:27:00Z 12-19, the
first on the new text. Every one of the fifteen `dead_tuples` rows read under
its line, none held, none due on `pct`; the soonest floor was fr's, 07:47Z.

**The first ticks on the new body** (06:49 → 06:57Z, ids 52097–52101): five,
each `nothing_due` (`next: fe-crawl in …`), none `error`, none `armed` or
`reaped`. No `dead_tuples` row was due within 30 minutes of the six-minute
read and no VACUUM one-shot was armed, so the first stamp was not waited for
(G9): it is owed to the first succeeded reap of a `dead_tuples` one-shot.

**Every key as read, at 06:58:20Z:** none.

**Not yet read:** the first succeeded reap of a `dead_tuples` one-shot after
the push and its `vacuum_left:<job>` key (`at` equal to that `reaped` row's
`ticked_at`; `over` and the reason's suffix agreeing); the canary's first run
after it logging its vacuum-left line; odr's first one-shot on the new text
(its `cron.job_run_details.command` reading `VACUUM (ANALYZE, INDEX_CLEANUP
ON) public.official_donor_rollup_mv;` and its key reading `over` false), not
before 04:27Z 12-19.

## The first day on the guard (cc-438, 2026-12-19)

Read 04:46–05:10Z Sat 12-19, read-only on prod; nothing here wrote anything on
prod. P1 (04:46:55.637Z) reads the six pins as cc-435 left them
(`dispatch_one_unit` `e5fa4a40…`, `crawl_gate` `449f0739…`, `prod_op_gate`
`70a799ab…`, `box_is_saturated` `b05961ca…`, `get_dispatcher_status`
`d6bb02aa…`, `run_entity_connections_rebuild` `9f795bfc…`), the head at
**`20261219002000` / 606** (cc-436's two files above `20261218002000`), the
postmaster start unchanged (2026-12-14T01:31:48.11981Z), `pause` false, and
no `dispatcher_hold` instant in the future (every `*_until` is 11-26 to
12-14). The one `vacuum_request:%` row is ec's, requested 10:51:53Z 12-18,
before ec's reap at 10:57Z.

### K1: every key beside its reap (`scripts/fix1521-read-keys.sql`, R2, 04:51:55.856Z)

**Eleven succeeded reaps of `dead_tuples` one-shots since the push**
(06:47:09Z 12-18), on eleven jobs, and **eleven keys**, one a job. Every reap
since the push reads `succeeded: VACUUM`; none failed. **Every key's three
checks agree:** its `at` is its job's newest succeeded reap's `ticked_at`, its
own `n_dead_tup >= line` reads false as its `over` does, and its reap carries
no `; left ` suffix. **No key reads `over` true**, so `over_true` is empty and
no row has been held. **No `dispatch_log` row reads `error` since the push.**

| # | key (job) | `at` (= its reap's `ticked_at`) | reap id · reason | `n_dead_tup` after | line | `over` | `at` is the newest reap | over by its numbers | `; left ` suffix | checks agree |
|---:|---|---|---|---:|---:|---|---|---|---|---|
| 1 | `fr-vacuum-analyze` | 12-18 07:53:00.134Z | 52132 · `succeeded: VACUUM` | 0 | 193,381.73 | false | true | false | false | true |
| 2 | `odt-vacuum-analyze` | 12-18 08:15:00.126Z | 52146 · `succeeded: VACUUM` | 0 | 255.51 | false | true | false | false | true |
| 3 | `odbt-vacuum-analyze` | 12-18 08:19:00.098Z | 52149 · `succeeded: VACUUM` | 0 | 647.85 | false | true | false | false | true |
| 4 | `osdr-vacuum-analyze` | 12-18 08:25:01.632Z | 52153 · `succeeded: VACUUM` | 0 | 255.84 | false | true | false | false | true |
| 5 | `entity-tags-vacuum-analyze` | 12-18 08:29:00.110Z | 52156 · `succeeded: VACUUM` | 1,486 | 174,027.39 | false | true | false | false | true |
| 6 | `ecs-vacuum-analyze` | 12-18 08:35:00.162Z | 52161 · `succeeded: VACUUM` | 634 | 151,120.62 | false | true | false | false | true |
| 7 | `ec-vacuum-analyze` | 12-18 10:57:00.242Z | 52240 · `succeeded: VACUUM` | 10,238 | 338,187.06 | false | true | false | false | true |
| 8 | `treemap-individuals-vacuum-analyze` | 12-18 20:19:00.121Z | 52552 · `succeeded: VACUUM` | 3,072 | 38,607.57 | false | true | false | false | true |
| 9 | `osar-vacuum-analyze` | 12-18 20:25:00.306Z | 52556 · `succeeded: VACUUM` | 0 | 799.08 | false | true | false | false | true |
| 10 | `fe-vacuum-analyze` | 12-18 23:53:00.609Z | 52669 · `succeeded: VACUUM` | 0 | 162,692.7 | false | true | false | false | true |
| 11 | `odr-mv-vacuum-analyze` | 12-19 04:33:00.974Z | 52825 · `succeeded: VACUUM` | 0 | 20,138.55 | false | true | false | false | true |

- **The four rows with no reap since the push** are on 7-day floors and read
  under their lines: `votes-vacuum-analyze` (floor due 03:13Z 12-23),
  `xsr-vacuum-analyze` (14:39Z 12-20), `dpr-vacuum-analyze` (15:25Z 12-22),
  `officials-vacuum-analyze` (21:08Z 12-25, anchored on its 21:08:49Z 12-18
  autovacuum). They have no key, which is case (a)'s "a job with a succeeded
  reap has a key" holding, not a miss.
- **The keys came one a reap, in the receipts' order:** fr at 07:53Z, then
  odt / odbt / osdr / entity-tags / ecs from 08:15Z to 08:35Z, ec at 10:57Z,
  treemap and osar at 20:19Z / 20:25Z, fe at 23:53Z 12-18, and odr's at
  04:33Z 12-19. Each `at` is its reap's own instant.

### K2: odr's first one-shot on the new text (`scripts/fix1521-read-push.sql`, R1, 04:47:16.890Z)

| | as read |
|---|---|
| the arm | id 52823, **04:29:01.237Z 12-19**, `dead_tuples > 60% of trigger + floor 24 hours → -00:01:59`, `armed_for` 04:31:00Z, jobid 5961, `runid_floor` 366477. The box stamp on it: swap 388 MB, `MemAvailable` 370 (40.9 %), load1 0, io 0.5 %, 0 live units |
| the run | jobid 5961 / runid 366481, **`VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;`**, `succeeded`, 04:31:00.066Z → 04:31:01.447Z (**1.38 s**) |
| the reap | id 52825, **04:33:00.975Z**, `succeeded: VACUUM`, `unit_ms` 1382 |
| `vacuum_left:odr-mv-vacuum-analyze` | `{at 04:33:00.974661Z, rel public.official_donor_rollup_mv, n_dead_tup 0, trigger 33,564.25, pct 60, line 20,138.55, over false, relpages 32,784, relallvisible 32,784, run_end 04:31:01.447389Z, armed_jobname disp-odr-mv-vacuum-analyze-1797654540}` |

- **The arm came at the 04:29Z tick, not 04:27Z.** The floor anchors on
  `GREATEST(last_vacuum, last_autovacuum, the newest succeeded reap)`, and
  12-18's newest was the reap at 04:27:00.188Z, so the floor fell due at
  04:27:00.188Z 12-19, just after the 04:27Z tick's minute; the 04:29Z tick
  armed it, and its reason reads `→ -00:01:59`. Its term is `floor`: no
  `pct` arm, no request.
- **The two older runs R1 prints are the old text:** runid 362784 (04:25Z
  12-18) and 359084 (04:21Z 12-17), each `VACUUM (ANALYZE)
  public.official_donor_rollup_mv;`, each `succeeded`.
- **The next odr floor falls due at 04:33:00.975Z 12-20.**

### K3: cc-430's line, **QUIET**

D2 (`scripts/vacuum-loop-read.sql`, `w.lo` 04:00:00Z 12-18, read 04:52:07.428Z)
prints four odr rows since `w.lo`, whole in the read:

| id | `ticked_at` (Z) | decision | `armed_for` | jobid | reason | `unit_ms` |
|---:|---|---|---|---:|---|---:|
| 52013 | 12-18 04:23:01.058 | armed | 04:25:00Z | 5886 | `dead_tuples > 60% of trigger + floor 24 hours → 00:00:00` | — |
| 52015 | 12-18 04:27:00.188 | reaped | 04:25:00Z | 5886 | `succeeded: VACUUM` | 1277 |
| 52823 | 12-19 04:29:01.237 | armed | 04:31:00Z | 5961 | `dead_tuples > 60% of trigger + floor 24 hours → -00:01:59` | — |
| 52825 | 12-19 04:33:00.975 | reaped | 04:31:00Z | 5961 | `succeeded: VACUUM` | 1382 |

**Between 04:27:01Z 12-18 and the read, one `armed` row: the floor's, with
its reap.** No two arms under 10 minutes apart. `armed_by_hour` from 12-17
reads 14, 14, 14, 13 and 5 for 00Z–04Z 12-17 (the loop, to 04:19Z), then 1 at
04Z 12-18 and 1 at 04Z 12-19; `armed_total` since 19:00Z 12-14 is 747.

**X2 (04:52:09.910Z) beside cc-434's X2 (04:28:27.141Z 12-18):**

| | cc-434 X2 | this X2 | Δ |
|---|---:|---:|---:|
| `n_tup_ins` / `n_tup_upd` / `n_tup_del` / `n_tup_hot_upd` | 1,257,836 / 0 / 1,249,297 / 0 | 1,257,836 / 0 / 1,249,297 / 0 | **0** |
| `n_live_tup` | 667,844 | 670,285 | +2,441 |
| `n_dead_tup` | 0 | **0** | 0 |
| `n_mod_since_analyze` / `n_ins_since_vacuum` | 0 / 0 | 0 / 0 | 0 |
| `last_vacuum` | 04:25:00.106Z 12-18 | 04:31:00.080Z 12-19 | |
| `last_analyze` | 04:25:01.372Z 12-18 | 04:31:01.443Z 12-19 | |
| `vacuum_count` / `analyze_count` | 809 / 809 | **810 / 810** | **+1** |
| `autovacuum_count` / `autoanalyze_count` | 12 / 17 | 12 / 17 | 0 |
| `idx_scan` / `seq_scan` | 42,383 / 13 | 45,047 / 13 | +2,664 / 0 |
| `reltuples` / `relpages` / `relallvisible` | 667,844 / 32,784 / 32,784 | 670,285 / 32,784 / 32,784 | +2,441 / 0 / 0 |
| pages not all-visible | 0 | **0** | 0 |
| `live` (unreaped arms) | none | none (`null`) | |

- **No write reached the MV in the 24 h.** The four write counters are flat.
  The donor rollup refresh ran at 07:57Z and 19:59Z 12-18 (0.10 s and
  0.07 s, the receipts' unit lines); its newest row (19:59Z, `complete`)
  carries the skip reason "caught up at the FIX-983 horizon" (N1).
- **`vacuum_count` 809 → 810 is the floor's run** on the new text.
- **`n_live_tup` and `reltuples` rose by 2,441** with no write counter moving:
  the ANALYZE's sample re-estimate. The trigger is 50 + 0.05 × 670,285 =
  33,564.25, the line 20,138.55 (was 20,065.3). **The MV reads 0 against
  it.**

**The ring's read rate** (`scripts/ring-read-rate.mjs` on
`ring-20261217T0518Z`, `ring-20261218T0313Z` and `ring-20261219T0446Z`;
joined 2,322 samples 23:18:22Z 12-15 → 04:44:22Z 12-19, no hole over 6 min;
`/data` = nvme1n1; share over 1.5 MB/s):

| span | n | median MB/s | p25 | mean | max | share > 1.5 | GB read |
|---|---:|---:|---:|---:|---:|---|---:|
| afternoons before the loop (cc-430) | | 0.33–0.47 | | | | 0.09–0.10 | |
| afternoons during the loop (cc-430) | | 2.34–2.45 | | | | 0.52–0.59 | |
| 13:00–19:00Z 12-17 (cc-434) | 181 | 0.27 | 0.05 | 1.21 | 31.54 | 0.11 (20) | 26.3 |
| **13:00–19:00Z 12-18** | **181** | **0.34** | 0.08 | 0.65 | 11.63 | **0.08 (15)** | 14.2 |
| 04:24Z 12-17 → 04:44Z 12-19 | 1,450 | 0.36 | 0.10 | 1.72 | 131.32 | 0.14 (199) | 301.3 |
| 04:24Z 12-18 → 04:44Z 12-19 | 730 | 0.39 | 0.12 | 1.58 | 131.32 | 0.13 (98) | 140.5 |

12-18's afternoon reads a share of 0.08 and a median of 0.34 MB/s, under
G1 (d)'s 0.25 and 1.0 and inside the before-the-loop band. The span's
131.32 MB/s maximum is the 11:30Z 12-18 backup burst.

### L3: every `dead_tuples` row against its line (X3, 04:52:12.556Z)

All fifteen under their lines. Sorted by `n_dead_tup` as a share of the
line; "pages not all-visible" and the 2 % column as cc-434 defined them.

| # | row | table | `reltuples` | threshold · scale | trigger | line | `n_dead_tup` | of the line | % of trigger | pages not all-visible / `relpages` | 2 % | `last_vacuum` | `last_autovacuum` | newest reaped succeeded | arms 24 h | arms since onset |
|---:|---|---|---:|---|---:|---:|---:|---:|---:|---|---|---|---|---|---:|---:|
| 1 | `votes-vacuum-analyze` | votes | 1,357,050 | 50 · 0.05 | 67,902.5 | 40,741.5 | 25,773 | 63.3 % | 38 | 2,137 / 73,085 (2.92 %) | **over** | 12-16 03:11:00Z | 11-25 02:55:46Z | 12-16 03:13:00Z | 0 | 1 |
| 2 | `xsr-vacuum-analyze` | external_source_refs | 621,010 | 50 · 0.05 | 31,100.5 | 18,660.3 | 6,577 | 35.2 % | 21.1 | 0 / 16,207 (0.00 %) | under | 12-13 14:37:01Z | — | 12-13 14:39:00Z | 0 | 0 |
| 3 | `treemap-individuals-vacuum-analyze` | treemap_individuals_rollup | 1,285,920 | 50 · 0.05 | 64,346 | 38,607.6 | 3,072 | 8.0 % | 4.8 | 51 / 18,712 (0.27 %) | under | 12-18 20:17:00Z | 12-14 19:54:42Z | 12-18 20:19:00Z | 1 | 4 |
| 4 | `ec-vacuum-analyze` | entity_connections | 11,271,900 | 50 · 0.05 | 563,645 | 338,187 | 10,361 | 3.1 % | 1.8 | 6,717 / 373,641 (1.80 %) | under | 12-18 10:55:05Z | 12-13 05:32:45Z | 12-18 10:57:00Z | 1 | 4 |
| 5 | `entity-tags-vacuum-analyze` | entity_tags | 5,799,910 | 50 · 0.05 | 290,045.5 | 174,027.3 | 2,311 | 1.3 % | 0.8 | 564 / 134,901 (0.42 %) | under | 12-18 08:27:00Z | 11-05 21:17:16Z | 12-18 08:29:00Z | 1 | 4 |
| 6 | `ecs-vacuum-analyze` | entity_connection_stats_mv | 5,036,350 | 50 · 0.05 | 251,867.5 | 151,120.5 | 852 | 0.6 % | 0.3 | 582 / 42,347 (1.37 %) | under | 12-18 08:33:00Z | — | 12-18 08:35:00Z | 1 | 4 |
| 7 | `dpr-vacuum-analyze` | donor_party_rollup_mv | 3,096,340 | 50 · 0.02 | 61,976.8 | 37,186.1 | 0 | 0.0 % | 0 | 0 / 40,779 (0.00 %) | under | 12-15 15:23:10Z | 11-24 15:22:39Z | 12-15 15:25:00Z | 0 | 1 |
| 8 | `fe-vacuum-analyze` | financial_entities | 5,422,090 | 50 · 0.05 | 271,154.5 | 162,692.7 | 0 | 0.0 % | 0 | 0 / 245,569 (0.00 %) | under | 12-18 23:51:02Z | — | 12-18 23:53:00Z | 1 | 5 |
| 9 | `fr-vacuum-analyze` | financial_relationships | 16,112,600 | 50 · 0.02 | 322,302 | 193,381.2 | 0 | 0.0 % | 0 | 0 / 693,165 (0.00 %) | under | 12-18 07:51:00Z | — | 12-18 07:53:00Z | 1 | 4 |
| 10 | `odbt-vacuum-analyze` | official_donor_bracket_totals | 20,595 | 50 · 0.05 | 1,079.8 | 647.9 | 0 | 0.0 % | 0 | 0 / 253 (0.00 %) | under | 12-18 08:17:00Z | 12-14 07:47:06Z | 12-18 08:19:00Z | 1 | 4 |
| 11 | `odr-mv-vacuum-analyze` | official_donor_rollup_mv | 670,285 | 50 · 0.05 | 33,564.3 | 20,138.6 | 0 | 0.0 % | 0 | 0 / 32,784 (0.00 %) | under | 12-19 04:31:00Z | 12-14 07:47:10Z | 12-19 04:33:00Z | 1 | 747 |
| 12 | `odt-vacuum-analyze` | official_donor_totals | 7,517 | 50 · 0.05 | 425.9 | 255.5 | 0 | 0.0 % | 0 | 0 / 117 (0.00 %) | under | 12-18 08:13:00Z | 12-14 07:47:05Z | 12-18 08:15:00Z | 1 | 4 |
| 13 | `officials-vacuum-analyze` | officials | 39,582 | 1000 · 0 | 1,000 | 600 | 0 | 0.0 % | 0 | 0 / 2,590 (0.00 %) | under | 12-17 21:11:00Z | 12-18 21:08:49Z | 12-17 21:13:00Z | 0 | 1 |
| 14 | `osar-vacuum-analyze` | official_sector_affinity_rollup | 25,636 | 50 · 0.05 | 1,331.8 | 799.1 | 0 | 0.0 % | 0 | 0 / 495 (0.00 %) | under | 12-18 20:23:00Z | 12-14 19:54:43Z | 12-18 20:25:00Z | 1 | 4 |
| 15 | `osdr-vacuum-analyze` | official_small_dollar_rollup | 7,528 | 50 · 0.05 | 426.4 | 255.8 | 0 | 0.0 % | 0 | 0 / 101 (0.00 %) | under | 12-18 08:23:00Z | 12-14 07:47:18Z | 12-18 08:25:01Z | 1 | 4 |

- **The three nearest:** `votes` **63.3 %** (25,773 of 40,741.5; it read
  18,264, 44.8 %, at cc-434's X3: +7,509 in 24 h), `external_source_refs`
  35.2 % (6,577; 28.9 % then), and
  `treemap_individuals_rollup` **8.0 %** (3,072 on 51 not-all-visible pages,
  the same 3,072 and 51 as cc-434's X3, after its fourth dispatched vacuum
  since 12-14, at 20:17Z 12-18, whose key reads 3,072 dead).
- **`votes` is the one row with pages not all-visible over 2 %** (2,137 of
  73,085, 2.92 %, unchanged since its 12-16 vacuum), so its next VACUUM would
  run the index pass under `INDEX_CLEANUP` AUTO. Its floor falls due 03:13Z
  12-23. At the last 24 h's +7,509 it reaches its line in about 2.0 days,
  before that floor, and arms on `pct` then.
- `ec`'s pages not all-visible fell from 8,995 (2.41 %) to 6,717 (1.80 %)
  across its 10:55Z 12-18 vacuum.

### K4: the canary's stamp (C1, `w.lo` 06:47:00Z 12-18, `w.hi` 05:05:00Z 12-19, read 05:05:35.947Z)

Two `canary_check` runs since the push; neither fell back (`rollup_registry`
`source` `registry`, 55 pipelines, one attempt each). The meta row's object
is `metadata.vacuum_left` (`canary-check.ts:2189-2191`), and the log line is
`[canary-check] vacuum left: <detail>` (`:1970`).

| run (`started_at`, Z) | `gh` run · conclusion | `vacuum_left` object | `vacuum_left:` conditions | the other conditions (tier, severity, unchanged runs) |
|---|---|---|---|---|
| 12-18 10:51:26.975 (22.4 s) | 50279876542 schedule · `failure` | `{keys 6, over [], superseded [], malformed []}`; log 10:51:48.352Z: `vacuum left: 6 key(s), 0 over its line` | none | `rollup:fec_bulk` escalate 107.51 (4); `rollup:congress_vote_rolls` report 4.9 (1); `rollup:jurisdictions_seed` report 778.26 (13); `rollup:official_person_links` report 246.65 (12) |
| 12-19 05:00:42.750 (15.1 s) | 50446342155 workflow_dispatch · `failure` | `{keys 11, over [], superseded [], malformed []}` | none | `rollup:congress_vote_rolls` **escalate** 10.96 (0); `rollup:fec_bulk` **report** 125.67 (5); `rollup:jurisdictions_seed` report 796.41 (14); `rollup:official_person_links` report 264.81 (13) |

- **The 10:51Z run is the first after the first key** (fr's, 07:53Z): six
  keys then (fr, odt, odbt, osdr, entity-tags, ecs; ec's came at 10:57Z).
  The 05:00Z run reads all eleven, odr's among them.
- **`failure` is the escalate's red X** on both runs, not the vacuum-left
  read: 10:51Z escalated on `fec_bulk`, 05:00Z on `congress_vote_rolls`.
- **`fec_bulk` moved from escalate to report between the two runs** with no
  new `fec_bulk` row: its observed-median cadence read 24.22 h at 10:51Z 12-18
  and 83.11 h at 05:00Z 12-19 (escalate past 60.6 h → report past 124.7 h).
  N1 (04:52Z) already read 83.11 h, support 24.
- **`congress_vote_rolls` escalated** on its newest `complete` row,
  18:03:20Z 12-18 (10.96 h, cadence 2.08 h observed_median, escalate past
  5.2 h). That is FIX-1516's case (a walker judged on its runs' median), not
  FIX-1521's; it is in `docs/audits/2026-12-19-canary-census.md`.

### G1, by clause: **MET**

| clause | as read |
|---|---|
| (a) every `dead_tuples` job with a succeeded reap since the push has a key, and every key's three checks agree | **met**: 11 jobs, 11 keys, 11 of 11 agree (K1) |
| (b) no `dispatch_log` row reads `error` since the push | **met**: 0 (K1's `errors_since_push`) |
| (c) odr's first one-shot at or after 04:27Z 12-19 ran the new text, succeeded, was reaped, and its key reads `over` false | **met**: armed 04:29:01Z, `VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;` 04:31:00.066 → 04:31:01.447Z succeeded, reaped 04:33:00.975Z, key `over` false at 0 dead (K2) |
| (d) K3 QUIET, the MV under its line, 13:00–19:00Z 12-18 share under 0.25 and median under 1.0 MB/s | **met**: QUIET; 0 of 20,138.55; share 0.08, median 0.34 |
| (e) a canary run after the first key carries the object with one key or more and none malformed; a `vacuum_left:<table>` condition only for an over key with no later vacuum | **met**: 10:51Z 12-18 `keys 6`, 05:00Z 12-19 `keys 11`, `malformed []` on both; no key over and no `vacuum_left:` condition (K4) |
| (f) a key that reads `over` true is the guard's own case: then no `armed` row of that job between its `at` and its floor unless a vacuum or a request came first (G2, `20261218001000:1017-1021`) | **does not arise**: no key reads `over` true, so `over_true` is empty. The hold itself has not yet run on prod |

FIX-1521 is recorded closed on prod by an empty commit (Item 4). What stays
owed is the first one-shot after a rewrite of the MV and any over key across
the weekend (the report's `owed`).

### Every statement, as run

From the primary checkout, `node scripts/db-query.mjs --prod --timeout 15s
--file <scratch>/<s>.sql`, each extracted alone with `awk` from its committed
file at `6ac42a48` (P1 and R1 from `0946e8c3`'s, unchanged); N1 and N2 with
`--timeout 30s`. Ten statements of the twelve allowed, two spares unused;
every one exited 0 at its first try and none missed its bound. `session:held`
read `held=false` before each.

| # | statement | `read_at` (Z, 12-19) | live at the read | rehearsal (`EXPLAIN` total on the clone) |
|---:|---|---|---|---|
| 1 | `scripts/fix1484-read-pass.sql` P1 | 04:46:55.637 | — | unchanged |
| 2 | `scripts/fix1521-read-push.sql` R1 | 04:47:16.890 | `fe-crawl`'s one-shot armed 04:43:02Z for 04:47:00Z (0.1 s; the 04:47:00Z tick read `nothing_due`) | unchanged (732.22, cc-435) |
| 3 | `scripts/fix1521-read-keys.sql` R2 | 04:51:55.856 | — | 307.39 |
| 4 | `scripts/vacuum-loop-read.sql` D2 | 04:52:07.428 | — | 19.68 |
| 5 | `scripts/vacuum-loop-read.sql` X2 | 04:52:09.910 | none (`live` null) | 100.54 |
| 6 | `scripts/vacuum-loop-read.sql` X3 | 04:52:12.556 | — | 308.49 |
| 7 | `scripts/canary-census.sql` N1 | 04:52:45.882 | — | 6,052.10 |
| 8 | `scripts/canary-census.sql` N2 | 04:52:51.334 | — | 258.98 |
| 9 | `scripts/fix1411-read-status-ticks.sql` T1 | 04:52:53.417 | — | 3,815.47 |
| 10 | `scripts/canary-read-runs.sql` C1 | 05:05:35.947 | none (05:01 / 05:03 / 05:05Z ticks `nothing_due`) | 148.15 |

Tier A: the ring bank (04:46:02Z), `gh run list --workflow
sync-canary-check.yml -L 6` (04:48Z, again at 04:54Z, 04:55Z, 04:59Z and
05:05Z for the 05:00Z run), and one `gh run view 50279876542 --log` (the
vacuum-left line above). T1, S1 and S2 are in the swap audit's "Friday,
uptime day 5 (cc-438)"; N1 and N2 in `docs/audits/2026-12-19-canary-census.md`.

## The first one-shot after a rewrite (cc-444, 2026-12-20)

Read 23:31–23:37Z Sun 12-20, read-only on prod; nothing here wrote anything on
prod. **K1 reads NOT EXERCISED.** The first `donor-rollup-refresh` run since
Saturday's nightly that wrote rows ran 07:59:00 → 08:05:44Z 12-20, after
odr's one arm of the day (its 24 h floor, 04:35Z), and odr has not armed since.
Every key reads `over` false, and no `dispatch_log` row reads `error`.

### K1 (a): the refresh that wrote (C3, 23:36:39.871Z; X2, 23:36:16.732Z)

`donor_rollup_refresh`'s newest five rows (`scripts/canary-read-runs.sql` C3;
its list entry registry 12, report 18 / escalate 30):

| id | started → ended (Z) | s | status | `rows_inserted` | the row's shape |
|---|---|---:|---|---:|---|
| 82ca641d | 12-20 19:57:00 → 19:57:00 | 0.1 | complete | 0 | `skip_reason`, `horizon`, `watermark` |
| **9be6daf0** | **12-20 07:59:00 → 08:05:44** | **404.6** | **complete** | **6,912** | `chunks_done_this_run`, `resume_cursor`, `slowest_chunk_seconds`, `homepage_mv_refreshed`, `watermark_advanced_to`, … |
| 91181aad | 12-19 19:59:00 → 19:59:00 | 0.1 | complete | 0 | `skip_reason`, `horizon`, `watermark` |
| 634580e3 | 12-19 07:59:00 → 07:59:00 | 0.1 | complete | 0 | the same |
| ccffe783 | 12-18 19:59:00 → 19:59:00 | 0.0 | complete | 0 | the same |

C3 prints the metadata's key names, not the skip reasons' text. Its
`rollup_watch_overrides` row (`md5(note)` `86c6a359…`, no cadence, no hold, no
retirement) reads `updated_at` 23:07:10.967Z 12-20, 0.14 s after `fec_bulk`'s
Sunday row completed (23:07:10.825Z): printed, not judged.

**X2 beside cc-438's X2 (04:52:09.910Z 12-19):**

| | cc-438 X2 | this X2 | Δ |
|---|---:|---:|---:|
| `n_tup_ins` / `n_tup_upd` / `n_tup_del` / `n_tup_hot_upd` | 1,257,836 / 0 / 1,249,297 / 0 | **1,264,748 / 0 / 1,256,206 / 0** | **+6,912 / 0 / +6,909 / 0** |
| `n_live_tup` | 670,285 | 670,445 | +160 |
| `n_dead_tup` | 0 | **6,990** | +6,990 |
| `n_mod_since_analyze` / `n_ins_since_vacuum` | 0 / 0 | 0 / **6,912** | |
| `last_vacuum` / `last_analyze` | 04:31:00.080Z / 04:31:01.443Z 12-19 | 04:37:00.094Z / 04:37:01.545Z 12-20 | |
| `last_autoanalyze` | | 08:06:25.648Z 12-20 | |
| `vacuum_count` / `analyze_count` | 810 / 810 | 811 / 811 | +1 |
| `autovacuum_count` / `autoanalyze_count` | 12 / 17 | 12 / 18 | 0 / +1 |
| `idx_scan` / `seq_scan` | 45,047 / 13 | 50,670 / 14 | +5,623 / +1 |
| `reltuples` / `relpages` / `relallvisible` | 670,285 / 32,784 / 32,784 | 670,445 / 32,784 / 32,208 | +160 / 0 / −576 |
| pages not all-visible | 0 | **576** | +576 |
| `live` (unreaped arms) | none | none (`null`) | |

- **`n_ins_since_vacuum` (6,912) is the whole Δ `n_tup_ins`**, so every write
  since cc-438 came after the 04:37Z 12-20 vacuum: the refresh's 6,912 rows.
  The autoanalyze 41 s after it ended leaves `n_mod_since_analyze` 0.
- `vacuum_count` 810 → 811 is 12-20's floor run. `pg_stat_statements` reads
  `VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv` at 2
  calls (12-19's and 12-20's floors, 2,861.7 ms in all) beside the old text's
  808.

### K1 (b)–(d): odr's arms since 04:00Z 12-19 (D2, 23:35:55.551Z; read-push, 23:31:47.026Z)

| id | `ticked_at` (Z) | decision | `armed_for` | jobid | reason | `unit_ms` |
|---:|---|---|---|---:|---|---:|
| 52823 | 12-19 04:29:01.237 | armed | 04:31:00Z | 5961 | `dead_tuples > 60% of trigger + floor 24 hours → -00:01:59` | — |
| 52825 | 12-19 04:33:00.975 | reaped | 04:31:00Z | 5961 | `succeeded: VACUUM` | 1382 |
| 53618 | 12-20 04:35:01.699 | armed | 04:37:00Z | 6027 | `dead_tuples > 60% of trigger + floor 24 hours → -00:01:59` | — |
| 53620 | 12-20 04:39:00.139 | reaped | 04:37:00Z | 6027 | `succeeded: VACUUM` | 1484 |

- **12-20's arm is the floor's**: 12-19's reap (04:33:00.975Z) put it due
  04:33:00.975Z 12-20, and the 04:35Z tick armed it. Its run: jobid 6027 /
  runid 370168, **`VACUUM (ANALYZE, INDEX_CLEANUP ON)
  public.official_donor_rollup_mv;`**, `succeeded`, 04:37:00.064 →
  04:37:01.548Z (**1.48 s**). The box stamp on the arm: swap 508 MB,
  `MemAvailable` 469 (51.8 %), load1 0.62, io 0.4 %, 0 live units.
- Its key, `vacuum_left:odr-mv-vacuum-analyze`: `{at 04:39:00.139Z, n_dead_tup
  0, trigger 33,474.8, pct 60, line 20,084.88, over false, relpages 32,784,
  relallvisible 32,784, run_end 04:37:01.548Z}`.
- **No second arm**, within 10 minutes of either reap or since.
  `armed_by_hour` from 12-17 reads the loop's 14, 14, 14, 13 and 5 (00Z–04Z
  12-17), then 1 at 04Z on each of 12-18, 12-19 and 12-20; `armed_total` since
  19:00Z 12-14 is 748.
- **No odr arm after the refresh's end (08:05:44Z 12-20)** by the read. Its
  next: the floor, due 04:39:00.139Z 12-21, inside Sunday's hold (until
  05:44:55.595Z 12-21). The `pct` term needs 20,143.35 dead; it reads 6,990
  (34.7 %).

### K1 (e): every key since 05:05Z 12-19 (`scripts/fix1521-read-keys.sql`, 23:35:26.085Z)

**13 keys, one a job, 13 of 13 checks agree, none `over` true; 32 succeeded
reaps since the push (06:47:09Z 12-18), 21 of them since 05:05Z 12-19; 0
`error` rows since the push.** `dpr` and `votes` (7-day floors) have no
reap and no key.

| key (job) | `at` | `n_dead_tup` after | line | `over` |
|---|---|---:|---:|---|
| `fe-vacuum-analyze` | 12-18 23:53:00.610Z | 0 | 162,692.7 | false |
| `officials-vacuum-analyze` | 12-20 03:49:00.173Z | 0 | 600 | false |
| `odr-mv-vacuum-analyze` | 12-20 04:39:00.139Z | 0 | 20,084.88 | false |
| `fr-vacuum-analyze` | 12-20 07:53:00.149Z | 0 | 193,469.616 | false |
| `entity-tags-vacuum-analyze` | 12-20 08:25:00.329Z | 2,968 | 174,079.8 | false |
| `odt-vacuum-analyze` | 12-20 08:27:00.370Z | 0 | 255.51 | false |
| `odbt-vacuum-analyze` | 12-20 08:31:00.128Z | 0 | 647.85 | false |
| `osdr-vacuum-analyze` | 12-20 08:37:00.085Z | 0 | 255.84 | false |
| `ecs-vacuum-analyze` | 12-20 08:49:00.117Z | 519 | 151,118.01 | false |
| `ec-vacuum-analyze` | 12-20 11:03:01.164Z | 0 | 337,782.03 | false |
| `xsr-vacuum-analyze` | 12-20 14:45:00.653Z | 0 | 18,713.04 | false (its first key) |
| `treemap-individuals-vacuum-analyze` | 12-20 20:31:00.097Z | 0 | 38,607.57 | false |
| `osar-vacuum-analyze` | 12-20 20:35:00.967Z | 0 | 799.08 | false |

- **The store keeps one key a job,** so 12-19's keys for nine jobs (fr
  07:53Z, odt 08:19Z, odbt 08:23Z, entity-tags 08:27Z, osdr 08:31Z, ecs 08:41Z,
  ec 11:03Z, treemap 20:25Z, osar 20:31Z) were overwritten by their 12-20
  reaps and are not in it. Each was read by a canary run before it was
  overwritten: 10:22Z 12-19 (11 keys), 05:00Z 12-20 (12) and 10:29Z 12-20
  (12), each `over []`, none malformed or superseded (C1).
- **So no key written since 05:05Z 12-19 has read `over` true**, and no row
  needs following. `over_true` is empty.
- **Printed, not judged:** at the read `osdr-vacuum-analyze` reads `over_now`
  true (314 dead on a line of 255.87, `pct_due` true) after an autovacuum at
  23:04:06.32Z 12-20, inside Sunday's fec phase. Its key (08:37Z 12-20) reads
  `over` false, so the guard does not hold it; the landing hold does, until
  05:44:55Z 12-21.

### L3: every `dead_tuples` row against its line (X3, 23:37:02.573Z)

Fifteen rows, one over its line. Sorted by `n_dead_tup` as a share of the line.

| # | row | table | `n_dead_tup` | line | of the line | % of trigger | over | `last_vacuum` | `last_autovacuum` | arms 24 h | all-visible |
|---:|---|---|---:|---:|---:|---:|---|---|---|---:|---:|
| 1 | `osdr-vacuum-analyze` | official_small_dollar_rollup | 314 | 255.9 | **122.7 %** | 73.6 | **true** | 12-20 08:35:00Z | 12-20 23:04:06Z | 1 | 0.594 |
| 2 | `votes-vacuum-analyze` | votes | 26,973 | 40,741.5 | **66.2 %** | 39.7 | false | 12-16 03:11:00Z | 11-25 02:55:46Z | 0 | 0.971 |
| 3 | `fr-vacuum-analyze` | financial_relationships | 121,171 | 193,470 | **62.6 %** | 37.6 | false | 12-20 07:51:00Z | — | 1 | 1.000 |
| 4 | `odr-mv-vacuum-analyze` | official_donor_rollup_mv | 6,990 | 20,143.4 | 34.7 % | 20.8 | false | 12-20 04:37:00Z | 12-14 07:47:10Z | 1 | 0.982 |
| 5 | `xsr-vacuum-analyze` | external_source_refs | 650 | 18,713 | 3.5 % | 2.1 | false | 12-20 14:43:00Z | — | 1 | 1.000 |
| 6 | `officials-vacuum-analyze` | officials | 19 | 600 | 3.2 % | 1.9 | false | 12-20 03:47:00Z | 12-20 21:09:02Z | 1 | 1.000 |
| 7 | `entity-tags-vacuum-analyze` | entity_tags | 4,612 | 174,079.8 | 2.6 % | 1.6 | false | 12-20 08:23:00Z | 11-05 21:17:16Z | 1 | 0.991 |
| 8 | `ecs-vacuum-analyze` | entity_connection_stats_mv | 656 | 151,118.1 | 0.4 % | 0.3 | false | 12-20 08:47:01Z | — | 1 | 0.988 |
| 9 | `ec-vacuum-analyze` | entity_connections | 461 | 338,976 | 0.1 % | 0.1 | false | 12-20 11:01:00Z | 12-20 04:24:23Z | 1 | 0.998 |
| 10 | `dpr-vacuum-analyze` | donor_party_rollup_mv | 0 | 37,186.1 | 0.0 % | 0 | false | 12-15 15:23:10Z | 11-24 15:22:39Z | 0 | 1.000 |
| 11 | `fe-vacuum-analyze` | financial_entities | 0 | 163,066.8 | 0.0 % | 0 | false | 12-20 23:06:23Z | — | 0 | 1.000 |
| 12 | `odbt-vacuum-analyze` | official_donor_bracket_totals | 0 | 647.9 | 0.0 % | 0 | false | 12-20 08:29:00Z | 12-14 07:47:06Z | 1 | 1.000 |
| 13 | `odt-vacuum-analyze` | official_donor_totals | 0 | 255.5 | 0.0 % | 0 | false | 12-20 08:27:00Z | 12-14 07:47:05Z | 1 | 1.000 |
| 14 | `osar-vacuum-analyze` | official_sector_affinity_rollup | 0 | 799.1 | 0.0 % | 0 | false | 12-20 20:35:00Z | 12-14 19:54:43Z | 1 | 1.000 |
| 15 | `treemap-individuals-vacuum-analyze` | treemap_individuals_rollup | 0 | 38,607.6 | 0.0 % | 0 | false | 12-20 20:29:00Z | 12-14 19:54:42Z | 1 | 1.000 |

- **The three nearest:** `osdr` over (above); **`votes` 66.2 %** (26,973 of
  40,741.5), beside cc-438's 63.3 % (25,773 at 04:52:12Z 12-19): **+1,200 in
  42.75 h, 674 a day**, not 7,509. At that pace it reaches its line in about
  20.4 days (about 10:05Z 2027-01-10), after its 7-day floor (03:13:00Z
  12-23), so its next arm is the floor; at 7,509 a day it would reach the
  line about 19:37Z 12-22. **`fr` 62.6 %** (121,171), all of it since its
  07:53Z 12-20 key read 0, with Sunday's `fec_bulk` (4,559,567 inserted,
  21:08 → 23:07Z) in between; its floor falls due 07:47Z 12-21.
- `fe-vacuum-analyze`'s `last_vacuum` 23:06:23Z 12-20 is no dispatched arm
  (its key is 12-18's): it falls inside Sunday's fec phase.

### K1, by clause: **NOT EXERCISED**

| clause | as read |
|---|---|
| (a) a `donor-rollup-refresh` run after Saturday's nightly wrote rows, and X2's write counters moved | **met**: 9be6daf0, 07:59:00 → 08:05:44Z 12-20, 6,912 rows; +6,912 / +6,909 |
| (b) the first odr arm after that run's end ran the new text, succeeded and was reaped | **not exercised**: no odr arm since 08:05:44Z 12-20; the day's one arm (04:35Z, the floor) came 3.4 h before the refresh |
| (c) its key reads `over` false with `n_dead_tup` under the line | **not exercised**: the newest key (04:39Z 12-20) is that earlier floor's, `over` false at 0 dead |
| (d) no second odr arm within 10 minutes of that reap | **not exercised** (no such reap); no second arm followed either reap D2 prints |
| (e) every key since 05:05Z 12-19 printed; an `over` true key followed whole | **met**: 13 keys, none `over` true; the overwritten nine were read `over []` by the canary |

No record commit. FIX-1521's line is carried (cc-444's `owed`, after
2026-12-21T16:00Z): the first odr arm after 08:05:44Z 12-20.

### Every statement, as run

From the primary checkout, `node scripts/db-query.mjs --prod --timeout 15s
--file <scratch>/<s>.sql`, each extracted alone with `awk` from its committed
file at `224a9b1f`; every one exited 0 at its first try and none missed its
bound. Numbers are the run's order; C3 (16) is in
`docs/audits/2026-12-19-canary-census.md`.

| # | statement | `read_at` (Z, 12-20) | live at the read | rehearsal (`EXPLAIN` total on the clone) |
|---:|---|---|---|---|
| 2 | `scripts/fix1521-read-push.sql` | 23:31:47.026 | none (`unreaped` null; the landing hold) | unchanged |
| 13 | `scripts/fix1521-read-keys.sql` | 23:35:26.085 | — | unchanged |
| 14 | `scripts/vacuum-loop-read.sql` D2 (`w.lo` 04:00Z 12-19) | 23:35:55.551 | — | 19.68 |
| 15 | the same file, X2 | 23:36:16.732 | none (`live` null) | unchanged |
| 17 | the same file, X3 | 23:37:02.573 | — | unchanged |

## The first arm after a rewrite (cc-448, 2026-12-21)

Read 23:31–23:36Z Mon 12-21, read-only on prod; nothing here wrote anything on
prod. **K1 reads MET on every clause.** odr's first arm after `9be6daf0`'s
rewrite (08:05:44Z 12-20) came at 05:53:00Z 12-21, the first ticks after
Sunday's hold, on its 24 h floor. It ran
`VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;` in
2.67 s, was reaped `succeeded: VACUUM`, and its key reads `over` false with 0
dead. No second odr arm followed. Every key since 23:35Z 12-20 reads `over`
false, and no `dispatch_log` row reads `error`. The statements are listed in
`docs/audits/2026-12-11-swap-step.md` "Sunday's landing, uptime day 7
(cc-448)", "Every statement, as run".

### K1 (a): the refresh runs that wrote (C3, 23:34:05.857Z; X2, 23:31:56.581Z)

`donor_rollup_refresh`'s newest five rows (`scripts/canary-read-runs.sql` C3;
its list entry registry 12, report 18 / escalate 30), with the FEC run before
each that wrote (`fec_bulk`'s rows, the same read):

| id | started → ended (Z) | s | status | `rows_inserted` | the FEC run before it |
|---|---|---:|---|---:|---|
| 59427102 | 12-21 19:59:00 → 19:59:00 | 0.1 | complete | 0 | — |
| **58f6c4ba** | **12-21 07:57:01.461 → 08:31:18.788** | **2,057.3** | **complete** | **132,554** | bade0f6c, 12-20 21:08:27 → 23:07:10.825Z, 4,559,567 inserted |
| 82ca641d | 12-20 19:57:00 → 19:57:00 | 0.1 | complete | 0 | — |
| **9be6daf0** | **12-20 07:59:00.089 → 08:05:44.717** | **404.6** | **complete** | **6,912** | d8f23dd6, 12-19 21:07:43 → 21:11:47.637Z, 288,275 inserted |
| 91181aad | 12-19 19:59:00 → 19:59:00 | 0.1 | complete | 0 | — |

- **58f6c4ba is the later run that wrote,** after Sunday's `fec_bulk`. It armed
  at 07:55:01Z (`stale_after 12 hours → 00:00:00`) and was reaped at 08:33:01Z
  (`succeeded: CALL`, 2,058,927 ms; spare 2). The ticks between named it
  `live (donor-rollup-refresh)` 17 times, 07:57:30 → 08:29:03Z.
- **X2's counters** moved from cc-444's 1,264,748 / 1,256,206 to **1,397,302
  inserted / 1,388,408 deleted**: +132,554 / +132,202, the run's own rows.
- **An autovacuum took the rewrite's dead tuples, not odr.** X2 reads
  `last_autovacuum` **08:31:38.727Z** 12-21 and `last_autoanalyze`
  08:31:40.330Z. That is 19.9 s after 58f6c4ba's end, and before the
  dispatcher's next tick (08:33:01Z).
  - `autovacuum_count` 13, `n_dead_tup` 0, `n_ins_since_vacuum` 0 at the read.
  - The MV's own reloptions put autovacuum's trigger at 33,589.7 (50 +
    0.05 × 670,793). The run left about 132,000 dead.
  - odbt, odt, osar, osdr and treemap read `last_autovacuum` 08:31:33.8 →
    08:31:49.0Z too (X3).

### K1 (b)–(d): odr's first arm after `9be6daf0`'s end (D2, 23:31:56.000Z; the read-push file, 23:31:32.162Z; spare 2)

| clause | as read |
|---|---|
| (a) a `donor-rollup-refresh` run wrote rows after an FEC run | **met**: 9be6daf0 (6,912 rows, after d8f23dd6) and 58f6c4ba (132,554, after bade0f6c) |
| (b) the first odr arm after that run's end ran the new text, succeeded and was reaped | **met**: `54439`, armed **05:53:00.712Z** 12-21, the first odr arm after 08:05:44Z 12-20 |
| (c) its key reads `over` false with `n_dead_tup` under the line | **met**: `vacuum_left:odr-mv-vacuum-analyze` at 05:57:00.141Z, 0 dead, line 20,109.48, `over` false |
| (d) no second odr arm within 10 minutes of that reap | **met**: none after `54441` through the read (23:36:23Z), D2 and spare 2 |
| (e) every key since 23:35Z 12-20 printed; any `over` true followed whole | **met**: 8 keys written since, none `over` true (below) |

- **The arm:** `54439`, `dead_tuples > 60% of trigger + floor 24 hours →
  -01:13:59; ramp until 2026-12-21 06:44:55+00`. That is the floor, due
  04:39:01Z (its previous reap 04:39:00.139Z 12-20 plus 24 h), inside Sunday's
  hold.
  - The ramp ran one unit at a time. odr read `queued` (05:45:03, 05:49:00Z)
    and `units` (05:47:00, 05:51:03Z) behind `fe-inbound-rollup-refresh` and
    `vote-stats-refresh`, then armed on the 05:53Z tick for 05:55:00Z
    (jobid 6084, `disp-odr-mv-vacuum-analyze-1797832380`, `runid_floor`
    374023).
  - At the arm: swap 475, `MemAvailable` 372, io 4.8 %, 16.4 MB/s, nothing
    live.
- **The run** (`cron.job_run_details` runid 374027): `VACUUM (ANALYZE,
  INDEX_CLEANUP ON) public.official_donor_rollup_mv;`, `succeeded`,
  05:55:00.081 → 05:55:02.752Z, **2.67 s**. `last_vacuum` 05:55:00.740Z,
  `last_analyze` 05:55:02.750Z.
- **The reap:** `54441`, 05:57:00.141Z, `succeeded: VACUUM`, `unit_ms` 2,672,
  with no `; left` suffix.
- **The key:** `{at 05:57:00.141Z, n_dead_tup 0, trigger 33,515.8, pct 60, line
  20,109.48, over false, relpages 32,784, relallvisible 32,784, run_end
  05:55:02.752Z, armed_jobname disp-odr-mv-vacuum-analyze-1797832380}`.
  `at_is_newest_reap` true, its own numbers agree, and the reap carries no
  suffix.
- **What it vacuumed:** the 6,990 dead `9be6daf0` left (cc-444's X3, 34.7 % of
  the line) and anything since. The bigger rewrite came two hours later and
  was autovacuum's.
- **No odr arm since.** `odr_runs`' three newest are 12-21 05:55, 12-20 04:37
  and 12-19 04:31, all on the new text. `armed_by_hour` reads 1 at 04Z on
  12-19 and 12-20 and 1 at 05Z on 12-21. `armed_total` since 19:00Z 12-14 is
  749.
  - Its registry row reads `dead_tuples > 60% of trigger + floor 24 hours`,
    `VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;`,
    exclusion group `rollups`, updated 06:47:09Z 12-18 (unchanged).
  - Its floor is now due **08:31:38.727Z 12-22**, anchored on the
    autovacuum: `lastvac` is the greatest of `last_vacuum`,
    `last_autovacuum` and the newest reaped one-shot.
- **THE LOOP IS BACK: no.** Since 04:00Z 12-20 odr has two `armed` rows,
  04:35:01Z 12-20 and 05:53:00Z 12-21, 25.3 h apart (D2).

### K1 (e): every key since 23:35Z 12-20 (`scripts/fix1521-read-keys.sql`, 23:31:55.496Z)

**13 keys, one a job, 13 of 13 checks agree, none `over` true; 41 succeeded
reaps since the push (06:47:09Z 12-18), 9 of them since 23:35Z 12-20; 0
`error` rows since the push** (and 0 since 23:35Z 12-20, spare 2). `dpr` and
`votes` (7-day floors) have no reap and no key.

| key (job) | `at` | `n_dead_tup` after | line | `over` | the arm (spare 2) |
|---|---|---:|---:|---|---|
| `odr-mv-vacuum-analyze` | 12-21 05:57:00.141Z | 0 | 20,109.48 | false | 05:53:00Z, floor `→ -01:13:59` |
| `osdr-vacuum-analyze` | 12-21 06:01:00.112Z | 0 | 255.87 | false | 05:57:00Z, `→ -00:00:01` (the `pct` term) |
| `fr-vacuum-analyze` | 12-21 07:55:00.439Z | 0 | 194,082.42 | false | 07:49:00Z, floor `→ -00:01:59` (phase 07:47Z); 230.0 s |
| `entity-tags-vacuum-analyze` | 12-21 08:37:00.434Z | 4,535 | 174,238.17 | false | 08:33:03Z, floor `→ -00:13:59`; 18.0 s |
| `ecs-vacuum-analyze` | 12-21 08:55:00.140Z | 655 | 151,120.62 | false | 08:51:02Z, floor `→ -00:02:00`; 4.4 s |
| `ec-vacuum-analyze` | 12-21 12:53:01.568Z | 0 | 340,342.23 | false | 12:49:00Z, `→ -00:00:01; on request 12:47:50.434484`; 81.8 s |
| `officials-vacuum-analyze` | 12-21 21:13:04.360Z | 0 | 600 | false | 21:09:00Z, `→ -00:00:01` (the `pct` term); 1.1 s |
| `fe-vacuum-analyze` | 12-21 23:11:00.538Z | 0 | 163,070.37 | false | 23:07:00Z, floor `→ -00:00:36`; 98.5 s |
| `treemap-individuals-vacuum-analyze` | 12-20 20:31:00.097Z | 0 | 38,607.57 | false | (before the window) |
| `osar-vacuum-analyze` | 12-20 20:35:00.967Z | 0 | 799.08 | false | (before the window) |
| `xsr-vacuum-analyze` | 12-20 14:45:00.653Z | 0 | 18,713.04 | false | (before the window) |
| `odbt-vacuum-analyze` | 12-20 08:31:00.128Z | 0 | 647.85 | false | (before the window) |
| `odt-vacuum-analyze` | 12-20 08:27:00.370Z | 0 | 255.51 | false | (before the window) |

- **The ninth reap since 23:35Z 12-20** overwrote its key: `ec-vacuum-analyze`
  at 11:05:00.716Z (armed 10:59:00Z, floor `→ -00:01:59`, 153.4 s).
  - Its reason reads `succeeded: VACUUM` with no `; left` suffix, so it wrote
    `over` false (G1).
  - It was replaced by the 12:53:01Z key, the request's.
- **So no key written since 23:35Z 12-20 has read `over` true**, and no row
  needs following. `over_true` is empty, and every reap's reason reads
  `succeeded: VACUUM` alone.
- **THE GUARD DID NOT HOLD: no.** No job armed on its `pct` term after a key
  that read `over` true.
- The canary's two runs since read `vacuum_left` 13 keys, `over []`, none
  malformed or superseded (C1).

### X3: every `dead_tuples` row against its line (23:31:57.497Z)

Fifteen rows, none over its line. Sorted by `n_dead_tup` as a share of the
line.

| # | row | table | `n_dead_tup` | line | of the line | % of trigger | over | `last_vacuum` | `last_autovacuum` | arms 24 h | all-visible |
|---:|---|---|---:|---:|---:|---:|---|---|---|---:|---:|
| 1 | `votes-vacuum-analyze` | votes | 27,973 | 40,741.5 | **68.7 %** | 41.2 | false | 12-16 03:11:00Z | 11-25 02:55:46Z | 0 | 0.971 |
| 2 | `ecs-vacuum-analyze` | entity_connection_stats_mv | 21,424 | 151,120.5 | 14.2 % | 8.5 | false | 12-21 08:53:00Z | — | 1 | 0.985 |
| 3 | `xsr-vacuum-analyze` | external_source_refs | 1,303 | 18,713 | 7.0 % | 4.2 | false | 12-20 14:43:00Z | — | 0 | 1.000 |
| 4 | `entity-tags-vacuum-analyze` | entity_tags | 6,082 | 174,238.2 | 3.5 % | 2.1 | false | 12-21 08:35:01Z | 11-05 21:17:16Z | 1 | 0.982 |
| 5 | `dpr-vacuum-analyze` | donor_party_rollup_mv | 0 | 37,186.1 | 0.0 % | 0 | false | 12-15 15:23:10Z | 11-24 15:22:39Z | 0 | 1.000 |
| 6 | `ec-vacuum-analyze` | entity_connections | 0 | 340,341 | 0.0 % | 0 | false | 12-21 12:52:11Z | 12-20 04:24:23Z | 2 | 1.000 |
| 7 | `fe-vacuum-analyze` | financial_entities | 0 | 163,070.4 | 0.0 % | 0 | false | 12-21 23:10:29Z | — | 1 | 1.000 |
| 8 | `fr-vacuum-analyze` | financial_relationships | 0 | 194,082 | 0.0 % | 0 | false | 12-21 07:54:38Z | — | 1 | 1.000 |
| 9 | `odbt-vacuum-analyze` | official_donor_bracket_totals | 0 | 648 | 0.0 % | 0 | false | 12-20 08:29:00Z | 12-21 08:31:33Z | 0 | 1.000 |
| 10 | `odr-mv-vacuum-analyze` | official_donor_rollup_mv | 0 | 20,153.8 | 0.0 % | 0 | false | 12-21 05:55:00Z | 12-21 08:31:38Z | 1 | 1.000 |
| 11 | `odt-vacuum-analyze` | official_donor_totals | 0 | 255.6 | 0.0 % | 0 | false | 12-20 08:27:00Z | 12-21 08:31:33Z | 0 | 1.000 |
| 12 | `officials-vacuum-analyze` | officials | 0 | 600 | 0.0 % | 0 | false | 12-21 21:11:00Z | 12-21 21:09:08Z | 1 | 1.000 |
| 13 | `osar-vacuum-analyze` | official_sector_affinity_rollup | 0 | 801.1 | 0.0 % | 0 | false | 12-20 20:35:00Z | 12-21 08:31:48Z | 0 | 1.000 |
| 14 | `osdr-vacuum-analyze` | official_small_dollar_rollup | 0 | 255.9 | 0.0 % | 0 | false | 12-21 05:59:00Z | 12-21 08:31:48Z | 1 | 1.000 |
| 15 | `treemap-individuals-vacuum-analyze` | treemap_individuals_rollup | 0 | 38,673.9 | 0.0 % | 0 | false | 12-20 20:29:00Z | 12-21 08:31:47Z | 0 | 1.000 |

`ec`'s line differs from the key's in the first decimal (340,341 here, 340,342.23
on the key): X3 copies the trigger from `reltuples` at the read. The key's
line is computed at the reap.

### K2: four rows in words

- **`osdr`'s first arm after the hold** was the ramp's fourth: 05:57:00.295Z,
  `dead_tuples > 60% of trigger + floor 24 hours → -00:00:01; ramp until
  2026-12-21 06:44:55+00`.
  - `-00:00:01` is the `pct` term's own value (`interval '-1 second'` when the
    count is at or over the line, `20261218001000`). The floor was not due,
    so the term is `pct`. This is the arm cc-444 named: 314 dead on 255.9 at
    23:37Z 12-20, its key `over` false, waiting on the hold.
  - The VACUUM took 0.1 s and was reaped 06:01:00.112Z. The key reads 0 dead,
    line 255.87, `over` false.
  - An autovacuum ran on it again at 08:31:48.99Z. Its floor is due 08:31:48Z
    12-22.
- **`fr`'s:** 07:49:00Z, `→ -00:01:59`, **the floor**. `fr` is phase-locked:
  its floor reads `phase_due_at` + 24 h, so 07:47:00Z 12-21 → 07:47:00Z 12-22.
  - At cc-444's read it held 121,171 dead, 62.6 % of the line, under the
    `pct` term.
  - The VACUUM took 230.0 s (07:51:00 → 07:54:50Z; `last_vacuum`
    07:54:38.313Z) and was reaped 07:55:00.439Z. The key reads 0 dead, line
    194,082.42, `over` false.
  - Sunday's `fec_bulk` inserted 4,559,567 rows between the two reads; the
    line moved 193,469.6 → 194,082.42 with `reltuples`.
- **`fe`'s row:** rule `dead_tuples > 60% of trigger + floor 24 hours`, VACUUM
  `public.financial_entities`.
  - **Its key no longer reads 12-18.** It armed at 23:07:00Z 12-21 on the
    floor (`→ -00:00:36`, so due 23:06:24Z 12-21). The VACUUM took 98.5 s
    and was reaped 23:11:00.538Z. The key reads 0 dead, line 163,070.37,
    `over` false.
  - **Why it read 12-18 until then:** a key is written only on a dispatched
    one-shot's reap. fe's floor runs from `lastvac`, the greatest of
    `last_vacuum`, `last_autovacuum` and its newest reaped one-shot. cc-444
    read `last_vacuum` 23:06:23Z 12-20, inside Sunday's fec phase, which was
    no dispatched arm. That vacuum moved the floor to 23:06Z 12-21 and wrote
    no key.
  - No tick named fe between 23:35Z 12-20 and its arm, except one `live
    (fe-vacuum-analyze)` at 23:09:00Z 12-21 (spare 2). It was never due
    before 23:06Z 12-21.
  - What vacuumed `financial_entities` at 23:06:23Z 12-20 is not read here.
- **`votes`** reads **68.7 %** of its line (27,973 of 40,741.5). That is
  beside cc-444's 66.2 % (26,973 at 23:37:02.573Z 12-20) and cc-438's 63.3 %
  (25,773 at 04:52:12Z 12-19).
  - **The pace:** +1,000 in 23.92 h (1,004 a day) over the last day, and
    +2,200 in 66.66 h (792 a day) over two and three-quarter days. cc-444's
    own day read 674.
  - **When it reaches its line** (12,768.5 more): at 1,004 a day about
    16:54Z 2027-01-03; at 792 a day about 02:26Z 2027-01-07.
  - Its 7-day floor falls due first, at **03:13:00Z 12-23**
    (`last_reaped_succeeded` 03:13:00.116Z 12-16), so its next arm is the
    floor.

## `votes`' floor arm and the keys (cc-453, 2026-12-23)

Read 03:46–03:50Z Wed 12-23 (Tuesday evening PST), read-only. The pins read as
listed (P1, 03:46:55.820Z: `dispatch_one_unit` `e5fa4a40…`).

**The loop is not back and the guard held.** No two `armed` rows of one
`dead_tuples` job stand under 10 minutes apart since 23:36Z 12-21, no key reads
`over` true, and there is no `error` row.

### `votes`' first arm on the guard

- **It came on its floor.** Armed 03:15:00.910Z 12-23, `dead_tuples > 60% of
  trigger + floor 7 days → -00:02:00`, so due 03:13:00Z, as cc-448 worked out.
- `VACUUM (ANALYZE) public.votes;` took **3.2 s** (`last_vacuum` 03:17:00.370Z)
  and was reaped `succeeded: VACUUM` at 03:19:00.129Z.
- **Its key, the first `votes` has had:** `n_dead_tup` **28,462** on a line of
  40,973.01, `over` **false**. The three checks agree.
- **The vacuum left the count where it was.** `votes` read 27,973 at 23:31:57Z
  12-21, before it, and 28,462 after it.
  - The 12-16 vacuum did the same: 15,733 dead right after it, on 886 pages not
    all-visible (cc-427's X3 above).
  - It fits the index-vacuum bypass quoted above ("What the reads point at"): a
    `VACUUM` with `INDEX_CLEANUP` AUTO skips the index pass when the pages
    holding dead items number under 2 % of the table. `votes` has 73,085 pages,
    so the bar is 1,461.7. After this vacuum **1,450** are not all-visible
    (1.98 %), 12 under it.
  - That is a reading of the page counts, not of the vacuum's own output, which
    no committed read holds.
- **What follows from it, worked out and not read:** if the pages holding dead
  items pass 1,461.7 before the next vacuum, that one runs the index pass and
  the count falls. If they do not, the count stays again.
- **Its next arm** is its floor, about 03:19Z 12-30, unless the count reaches
  the line first. It has 12,511 to go. It gained 489 in the 28.3 h since cc-448's
  X3 and 2,689 in the 95.0 h since cc-438's, which puts the line 18 to 30 days
  out.

### Every arm since 23:36Z 12-21 (`scripts/dead-tuples-read-arms.sql`, 03:46:56.845Z)

| job | armed (Z) | reason's term | wall | reaped (Z) |
|---|---|---|---:|---|
| `fr-vacuum-analyze` | 12-22 07:49:00 | floor, `→ -00:01:59` | 9.5 s | 07:53:00 |
| `donor-rollup-refresh` | 12-22 07:57:00 | `stale_after 12 hours → -00:01:59` | 0.06 s | 08:01:00 |
| `odt-vacuum-analyze` | 12-22 08:33:02 | floor, `→ -00:01:26` | 0.1 s | 08:37:00 |
| `odbt-vacuum-analyze` | 12-22 08:37:00 | floor, `→ -00:05:26` | 0.2 s | 08:41:00 |
| `odr-mv-vacuum-analyze` | 12-22 08:41:00 | floor, `→ -00:09:21` | 1.4 s | 08:45:00 |
| `treemap-individuals-vacuum-analyze` | 12-22 08:45:00 | floor, `→ -00:13:12` | 0.5 s | 08:49:00 |
| `osar-vacuum-analyze` | 12-22 08:49:00 | floor, `→ -00:17:11` | 0.2 s | 08:53:00 |
| `osdr-vacuum-analyze` | 12-22 08:53:01 | floor, `→ -00:21:11` | 0.2 s | 08:57:00 |
| `entity-tags-vacuum-analyze` | 12-22 08:59:00 | floor, `→ -00:21:59` | 55.9 s | 09:03:00 |
| `ecs-vacuum-analyze` | 12-22 09:03:03 | floor, `→ -00:07:59` | 14.3 s | 09:07:00 |
| `ec-vacuum-analyze` | 12-22 12:55:02 | floor, `→ -00:01:58` | 8.9 s | 12:59:00 |
| `donor-rollup-refresh` | 12-22 19:57:00 | `stale_after 12 hours → -00:01:59` | 0.1 s | 20:01:00 |
| `officials-vacuum-analyze` | 12-22 21:07:01 | **`pct`**, `→ -00:00:01` | 1.2 s | 21:11:07 |
| `fe-vacuum-analyze` | 12-22 23:19:00 | floor, `→ -00:07:59` | 10.4 s | 23:23:00 |
| **`votes-vacuum-analyze`** | **12-23 03:15:01** | **floor, `→ -00:02:00`** | **3.2 s** | **03:19:00** |

- **Every reason reads `succeeded: VACUUM`** (or `CALL`) with no `; left` suffix.
- **odr armed once,** on its floor. Neither `donor-rollup-refresh` run had
  anything to write (62 and 115 ms).
- **`officials`** armed on its `pct` term after a key that read `over` false, so
  the guard has nothing to hold. An autovacuum took the table at 21:08:05Z,
  before its one-shot at 21:09:00Z, as on 12-21.
- **`dpr`** did not arm at its floor (15:25Z 12-22): an autovacuum at 15:10:25Z
  moved it to 12-29.
- **Held off, by the entries read:** odr `queued` 2 and `io` 2 (08:33–08:39Z);
  fe `queued` 1, `group busy` 2 and `live` 1 (23:13–23:21Z).

### Every key (`scripts/fix1521-read-keys.sql`, 03:49:35.811Z)

14 keys, one more than cc-448's 13 (`votes`). All 14 agree with their reaps,
none reads `over` true, and there have been 54 succeeded reaps and no `error` row
since the push. All but `xsr`'s were written since 23:36Z 12-21.

| key | `at` | dead after | line | `over` |
|---|---|---:|---:|---|
| xsr | 12-20 14:45:00Z | 0 | 18,713.04 | false |
| fr | 12-22 07:53:00Z | 0 | 194,171.86 | false |
| odt | 12-22 08:37:00Z | 0 | 255.57 | false |
| odbt | 12-22 08:41:00Z | 0 | 648 | false |
| odr | 12-22 08:45:00Z | 0 | 20,132.52 | false |
| treemap-individuals | 12-22 08:49:00Z | 0 | 38,674.02 | false |
| osar | 12-22 08:53:00Z | 0 | 801.09 | false |
| osdr | 12-22 08:57:00Z | 0 | 255.90 | false |
| entity-tags | 12-22 09:03:00Z | 0 | 174,240.42 | false |
| ecs | 12-22 09:07:00Z | 0 | 151,633.11 | false |
| ec | 12-22 12:59:00Z | 0 | 340,014.54 | false |
| officials | 12-22 21:11:06Z | 0 | 600 | false |
| fe | 12-22 23:23:00Z | 0 | 162,864.36 | false |
| **votes** | **12-23 03:19:00Z** | **28,462** | **40,973.01** | **false** |

The canary's two runs since read `vacuum_left` 13 keys, `over []`, none
malformed or superseded (C1); `votes`' key came after both.

### X3: every `dead_tuples` row against its line (03:49:36.904Z)

Fifteen rows, none over its line, sorted by share of the line.

| # | row | table | `n_dead_tup` | line | of the line | `last_vacuum` | `last_autovacuum` | arms 24 h | all-visible |
|---:|---|---|---:|---:|---:|---|---|---:|---:|
| 1 | `votes-vacuum-analyze` | votes | 28,462 | 40,973.1 | **69.5 %** | 12-23 03:17:00Z | 11-25 02:55:46Z | 1 | 0.980 |
| 2 | `entity-tags-vacuum-analyze` | entity_tags | 104,391 | 174,746.4 | **59.7 %** | 12-22 09:01:15Z | 11-05 21:17:16Z | 1 | 0.370 |
| 3 | `xsr-vacuum-analyze` | external_source_refs | 1,965 | 18,713 | 10.5 % | 12-20 14:43:00Z | — | 0 | 1.000 |
| 4 | `treemap-individuals-vacuum-analyze` | treemap_individuals_rollup | 3,072 | 38,673.9 | 7.9 % | 12-22 08:47:00Z | 12-21 08:31:47Z | 1 | 1.000 |
| 5 | `ecs-vacuum-analyze` | entity_connection_stats_mv | 221 | 151,633.2 | 0.1 % | 12-22 09:05:12Z | — | 1 | 1.000 |
| 6 | `ec-vacuum-analyze` | entity_connections | 385 | 340,014 | 0.1 % | 12-22 12:57:00Z | 12-20 04:24:23Z | 1 | 1.000 |
| 7 | `dpr-vacuum-analyze` | donor_party_rollup_mv | 0 | 37,315.1 | 0.0 % | 12-15 15:23:10Z | 12-22 15:10:25Z | 0 | 1.000 |
| 8 | `fe-vacuum-analyze` | financial_entities | 0 | 162,864.3 | 0.0 % | 12-22 23:21:02Z | — | 1 | 1.000 |
| 9 | `fr-vacuum-analyze` | financial_relationships | 0 | 194,172 | 0.0 % | 12-22 07:51:00Z | — | 1 | 1.000 |
| 10 | `odbt-vacuum-analyze` | official_donor_bracket_totals | 0 | 648 | 0.0 % | 12-22 08:39:00Z | 12-21 08:31:33Z | 1 | 1.000 |
| 11 | `odr-mv-vacuum-analyze` | official_donor_rollup_mv | 0 | 20,132.5 | 0.0 % | 12-22 08:43:00Z | 12-21 08:31:38Z | 1 | 1.000 |
| 12 | `odt-vacuum-analyze` | official_donor_totals | 0 | 255.6 | 0.0 % | 12-22 08:35:00Z | 12-21 08:31:33Z | 1 | 1.000 |
| 13 | `officials-vacuum-analyze` | officials | 0 | 600 | 0.0 % | 12-22 21:09:00Z | 12-22 21:08:05Z | 1 | 1.000 |
| 14 | `osar-vacuum-analyze` | official_sector_affinity_rollup | 0 | 801.1 | 0.0 % | 12-22 08:51:00Z | 12-21 08:31:48Z | 1 | 1.000 |
| 15 | `osdr-vacuum-analyze` | official_small_dollar_rollup | 0 | 255.9 | 0.0 % | 12-22 08:55:00Z | 12-21 08:31:48Z | 1 | 1.000 |

`entity_tags` went from 0 to 59.7 % of its line in 18.8 h. Its floor, about
09:03Z 12-23, comes before the line at that pace.
