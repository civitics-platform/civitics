# `docs/receipts/` — the standing reads, as a file

One file per UTC-nominal day, written by `pnpm receipts:daily` (FIX-1176) and
committed by the `receipts` job at the end of `nightly.yml`.

```
YYYY-MM-DD.md     human — every number next to the SQL that produced it
YYYY-MM-DD.json   machine — the same data, for Cowork and any tooling
bands.json        hand-edited duration bands; the script NEVER writes this
```

**Why it exists.** Most of the "reads to bank" in a Cowork prompt are the same
dozen queries every day. None of them needs a model. Once they are a file,
*receipt = the next scheduled run* becomes *receipt = tomorrow's file*, and the
standing rule about not touching prod while a receipt is being taken shrinks
from a whole session to this job's own runtime — which every file states, in its
Instrument cost table.

---

## The nominal-day rule — read this before you look for a date

**The file is named for the nightly's NOMINAL day, not for the wall clock.**

`nightly.yml`'s cron is `0 21 * * *`: it fires at 21:00 UTC on the day *before*
the run it names (FIX-1163, because GitHub applies a large near-constant offset
to this workflow's scheduled start). Each phase job carries
`NIGHTLY_SLOT_OFFSET_HOURS=3` so the orchestrator reads the day off `now + 3h`
rather than off the clock — see `packages/data/src/pipelines/weekly-gate.ts`.
The receipts file uses the same rule, so the file and the run it describes agree
about what day it is.

Concretely: the run that fires **Fri 21:00 UTC** and starts **Fri 22:54 UTC**
lands in **`2026-09-13.md`** — Saturday's file. The window that maps to nominal
day `d` is exactly `[d − offset, d + 24h − offset)`, which is the widest correct
window and covers every offset ever observed for this workflow, including the
11h51 outlier.

Two deliberate differences from `weekly-gate.ts`, both load-bearing:

| | weekly-gate.ts | receipts-daily.ts |
|---|---|---|
| default offset when the env is absent | **0** (a plain `workflow_dispatch` wants wall clock) | **3** (this file always describes a scheduled nightly; offset 0 on a hand run would put last night's 22:5x start one day outside the window and render an empty section 1) |
| projection | local `getDay()` — correct there, GHA runners are UTC | UTC `toISOString()` — a file NAME must not move with the machine's zone |

Override with `--slot-offset N`, or with `NIGHTLY_SLOT_OFFSET_HOURS` (which the
workflow sets, mirroring the phase jobs' expression exactly, so a manual
dispatch of `nightly.yml` names its file the same way the run gated).

---

## The sections

Fixed order. Every one carries its queries in a collapsed block, so a number is
never a claim without its instrument.

| # | Section | Reads |
|---|---|---|
| 1 | The nightly | slot, `createdAt`, offset, nominal day, `isWeekly`; the run's per-**job** conclusions; per-**phase** status / duration / `peak_rss_mb` / `skip_reason`; **congress_votes read Congress N** (FIX-1552): one line for each Congress the votes step read, in order, from its row's `metadata.congresses` — bills listed (and how many of the four lists failed), and per chamber the newest roll stored, the newest asked for and the requests answered with another roll's file; `missing` when no row in the window names one, which a failed votes step also reads. Nothing judges it. JSON: `nightly.votes_congresses`; **Members merged with their candidate rows** (FIX-1556): the window's `congress_officials` row's `metadata.promotions` — one line of counts (merged, held, refused, over the cap, failed), then a line for each pair held or refused and each merge that failed: name, state, office, bioguide, the candidate's FEC id and why. A quiet night is the one line. It says when the outside dataset was not read, when `promotions-reviewed.tsv` has a malformed line and when the step failed; `missing` when no row in the window carries the block. JSON: `nightly.promotions`, each list cut at 60 with its count whole. How to decide a held pair: `docs/OPERATIONS.md` §New members' merges; **Rule taggers** (FIX-1273): the window's `tag_rules` row — rows upserted, and the FIX-1259 kept-as-another-writer's count per tagger (proposals / financial entities / officials) from its `metadata.kept_*`; `missing` when the window has no row, `(no kept metadata)` on a row written before FIX-1273 |
| 2 | pg_cron jobs vs their bands | every job in `cron.job`: last firing, duration, cron status, band, verdict |
| 3 | The 06:00 UTC daily | `units_ok`/`units`, wall, `rebuild_entity_search_index` vs its band (FIX-1152), the run's own `vm_before`, the visibility map now, and when the weekly last ran |
| 4 | Hour-04 vacuums | `ec-`/`fe-vacuum-analyze` durations — FIX-1169's series; **What each vacuum left** (cc-468): the `pipeline_state` `vacuum_left:<job>` keys (FIX-1521) as key / at / dead after / line / over, an `over` key in bold. JSON: `vacuum_left` |
| 5 | FEC | `fec_drop_probe`, `fec_indiv_watermark`, `fec_bulk_run_state`, `fec_emit_runs` latest per cycle, the emit-key population; **The newest landing** (cc-471): the newest `fec_bulk` row's `aggregate_kept` and `landing_shadow` (FIX-1533) as one table: the base and its seconds, changed donors, rows sent / would send / written / missed / failed by writer (`failed` from cc-473), the error that stopped the stage, gone pairs, recipient ids moved; a key the run did not write prints `none`. JSON: `fec.landing` |
| 6 | Interlock footprint | `prod_session_state()` now, and every `skipped` row in the last 24 h with its reason (FIX-950) |
| 7 | Canary conditions | the last `canary_check` run's keyed conditions, tier and unchanged-run counter (FIX-1036) |
| 8 | SLD linkage | total / linked / residual, and the residual by state and chamber (FIX-913 / FIX-859 / FIX-914) |
| 9 | The forker (FIX-1194) | startup timeouts by hour and by day, who was running in each burst hour, budget cancels and which path acted, box health with the restart rule's two lines (cc-468, below); **Peers** (FIX-1124): both crawls' skip counters as a 24 h delta, and crawl↔daily overlaps; the unit dispatcher line (FIX-1308); **Dispatched (24 h)** (FIX-1318): one line per reaped one-shot — registry job, armed-for time, `unit_ms` in seconds, verdict, band — plus the `missed` count, carried in the JSON as top-level `dispatched` (never in `cron_jobs[]`); **Three events, last 24 h** (cc-494): two budgets due on one backend (FIX-1425), an IO hold read from a stale mirror (FIX-1392), a reap that closed a failed unit's rows (FIX-1421) — one line when there is none, else a count and a line for each. The statement is `scripts/fix1425-fix1392-fix1421-read-events.sql`'s own text. JSON: `events` |
| 10 | FEC id divergence (FIX-1189 O2) | the latest `congress_legislator_ids_report` row: counts per class (reconciled to the population), the `double_claim` split, the top 20 `bindable` / `prior_office_live` (O1's targets), one line each for `unlisted_live_id` / `double_claim` / `cross_bioguide_claim`; **missing** when no row in 48 h |
| 11 | Not capturable here | the named reads with **no SQL surface**, listed so their absence is never read as a clean check |
| 12 | Person links (FIX-1475), **weekly only** | the person linker's dry run, `buildPlan` on this session (cc-365, ruling Z2): the three feeds' `Last-Modified`; rows, people and links as read, by kind and retired; the plan's classes, `already_linked`, `# single_row`, `# mixed_claims`; **drift**, the rows the linker would write (expected 0); holds by class, **new** and **gone** against the newest committed `docs/audits/*-person-links-manifest*.tsv`; primaries `--apply` would refuse (expected none). Gathered when §1's `isWeekly` is true (a null one: a Sunday nominal day) or with `--person-links`. A weekday file has no §12 and no JSON key. A failure is one line and the file is written whole. JSON: `person_links`. Its cost is one line under Instrument cost, outside the DB total. → `docs/OPERATIONS.md` §Person links, The weekly read |
| 13 | Money, holds and feeds (cc-494) | **The Vercel credit:** Vercel's own billing cycle, used and left, the average of the last seven days, the day the credit runs out at that average (bold when the cycle ends later) and what the cycle ends at; the latest day's spend with the burn-rate verdict; the snapshot's age when it is over 6 h. **Holds:** every hold in `rollup_watch_overrides` with its age, reason and what still schedules the pipeline, bold past 14 days; a supervised session's own holds are left out. **Each bulk feed's newest file:** by the file's own stored date, and the feeds that store none by name. JSON: `money`, `holds`, `feeds` |

**Section 9's memory series is banked here and nowhere else** (FIX-1194 /
FIX-1125, cc-183). The box's swap series lives only in the off-box Upstash ring
(`civitics:box_health:mem`, 900 samples = 30 h since FIX-1289, no TTL), so each day's summary
is written into the day's JSON as `forker.memory_day`: samples, swap-in and
swap-out pages/s (p50 / p95 / max), MemAvailable min and median, swap in use at
its peak, and the count of gaps too long to rate. A memory threshold is sized
from seven of these. It needs two repository Actions secrets,
**`UPSTASH_REDIS_REST_URL`** and **`UPSTASH_REDIS_REST_TOKEN`** (the values in
`.env.local`). `nightly.yml`'s `receipts` job already passes them through. Until
they exist, `memory_day` is `null` and §9 says why. Adding them is Craig's
action. The banked series starts the night after they exist.

**The window is fixed and banked once** (FIX-1289). `forker.window` is exactly
`[slot − 24 h, slot)`, where slot is the 21:00Z that names the nominal day
(so `2026-10-13.json` covers `2026-10-11T21:00Z → 2026-10-12T21:00Z`), and
consecutive days tile. A ring that does not reach back to `window.from` is
refused (`memory_day: null`, `mem_day.reason` names what the ring held) rather
than banked short. Every later run of the same nominal day — the schedule
fallback, a re-dispatch — keeps the committed `memory_day` and `mem_day`, and
`forker.memory_day_banked_by` names the run that banked them; the rest of the
file is rewritten as before (FIX-1218). Files before FIX-1289 carry no
`window`: their `memory_day` is the 24 h ending at whichever run wrote last.

**Section 9 banks instants and a root budget** (FIX-1386, cc-265). The ring is
30 h and a count cannot be placed once its samples age out, so
`forker.memory_day.io` carries:

- **`busy_instants`:** every sample with `io_time_pct` ≥ 90, oldest first, as
  `{at, io_time_pct, read_mbps, all_mbps, reads_ps}` (/data MB/s and reads/s;
  all disks' MB/s). The cap is 90, a 3-h throttle at the 2-min cadence. Past it
  the middle goes, the first 45 and last 45 stay, and
  `busy_instants_truncated` says how many went. §9 prints the first 8.
- **`swap_max_at`, `mem_available_min_at`:** the earliest sample at the day's
  swap peak and MemAvailable floor.
- **`root`:** `{hours, root_read_gb, data_read_gb, swap_in_gb, majfault_gb,
  swap_in_share_pct, rated, reason, root_reads, mean_read_kib, reads_hours}`,
  from the window's first and last samples
  carrying the raw counters. `rated` counts those samples, and §9 reads
  `missing` when there are fewer than two.

How to read `root`:

- **Clock:** `hours` is the span between the two samples on `route_at`. The
  per-sample rates stay on the exporter's clock. A day-long delta does not
  need it: the two differed by 0.15 h in 24 on cc-265's read.
- **Units:** GB is 10^9, the same scale as the route's MB/s.
- **Two disks are assumed:** root is Δ(`disk_all_read_bytes` −
  `disk_read_bytes`), all disks minus /data. The Micro has nvme0n1 root and
  nvme1n1 /data. A third device would make it "every disk but /data".
- **Page size:** swap-in is Δ`pswpin` × 4,096 B (x86_64).
- **`majfault_gb` is a floor on bytes, and not a file-only number.** It is
  Δ`pgmajfault` × 4,096 B, but pgmajfault counts faults while pswpin counts
  pages. One fault can read many pages (file read-around, swap clusters), and
  swap-in faults are in the count too. On cc-265's day pswpin ran 1.84×
  pgmajfault. So `majfault_gb` cannot confirm or refute "the rest of root's
  reads are file-backed", and §9 labels that clause a hypothesis.
- **Resets:** a counter that went backwards anywhere in the window nulls its
  numbers and `reason` says where. A /data device change nulls both disk
  numbers.
- **`root_reads`, `mean_read_kib`, `reads_hours`** (FIX-1397, cc-267): root's
  reads COMPLETED, Δ(`disk_all_reads` − `disk_reads`), and the mean read size,
  the same samples' root bytes / 1,024 / reads (KiB = 1,024 B). They come
  from the samples that carry the counts, so a window that spans the
  sampler's deploy starts at its first such sample; `reads_hours` says how
  much of the day that is, and §9 adds "over the last H h" when it is short.
  This is the attribution instrument: **~4–8 KiB is page-sized** (faults and
  swap, the memory ceiling spending the IO budget), **64 KiB and up is
  file-backed sequential**. The first calibration (cc-267 read 6, two
  Prometheus scrapes 68.9 s apart at 00:20Z on an idle box): root 212
  reads/s at 7.9 MB/s, mean 36.4 KiB; /data 3.6 reads/s, 15.0 KiB. §9 prints
  `root mean read **N KiB** (M reads)` on the Root budget line, or `n/a`.

**Section 9 prints the restart rule's two lines** (cc-468), banked as
`forker.memory_day.restart_lines` and judged on the same window, with the 90
minutes before it read from the same ring:

- **`line_900`** `{fired, n, samples[]}`: every sample at 900 MB or over, whether
  it is inside the backup hour (11:10–12:10Z), and, inside it, whether a
  neighbour is missing from the ring. `fired` is one outside the hour, or two
  running inside it. `samples` stops at 90; `n` counts them all.
- **`line_650`** `{fired, floor_mb, at}`: the day's highest 90-minute floor and
  the instant its 90 minutes end. `floor_mb` null means no span held 36 samples.
- **`backup_hour`**: the peak, `MemAvailable` at it, the 10:40–11:10Z median and
  the difference. Null when the hour is not whole (under 25 of its 30 samples).
- **`level`**: the day without that hour, mean / p50 / p90, the samples at 650 or
  over and their longest run.
- **`status_ticks`**: each `:00` sample against the one four minutes later.

They are printed and nothing reads them. The rule and what to do about a line:
[OPERATIONS](../OPERATIONS.md) §The dispatcher's memory dials, "When to restart
(Micro)". The whole ring also goes to R2 after the file is written (FIX-1540,
same section).

A day banked before cc-265 has none of these keys, and FIX-1289 keeps it that
way. §9 prints `n/a (banked before cc-265)` for it. A day banked before cc-267
has no read count, and the Root budget line prints `root mean read n/a`. A day
banked before cc-468 has no `restart_lines`, and §9 says so.

**How to read section 13** (cc-494). It is printed only: nothing pages on it.

- **The credit** is read from the newest `platform_usage_snapshot` row, from
  the block on Vercel's own cycle. The dashboard's overage rows count the calendar
  month (FIX-1099), so its headline can say the credit is spent when this does not.
  If Vercel's cycle was not read, the calendar month stands in and the row says so.
- **The run-out day** counts from the end of the last day in "used", at the mean of
  the last seven days. "The cycle ends at" uses the same mean. The dashboard's
  projection beside it uses the cycle's own average, so the two differ a little.
- **"No cron job, no registry row"** on a hold means nothing will start the pipeline
  by itself. A step of the nightly reads the same way, because it has neither.
- **A feed's date** comes from `pipeline_state`: `fec_indiv_watermark` by cycle,
  `usaspending_bulk_state`'s two baselines, `plum_book_state.last_change` and
  `irs990:index_watermark`. A new feed that stores its file's date joins
  `FEED_STATE_KEYS` and `feedsReceipt()` in `receipts-standing.ts`.
- **A feed is bold** past twice the cadence its pipeline's `job_registry` rule states,
  read as `list_scheduled_rollup_pipelines()` reads it: a `by` or `stale_after` rule
  states one, an `at` rule does not. No feed has one today.
- A read that fails prints **Failed** and its reason in its own place, and the rest of
  the file is written.

**Section 9's crawl skip counters are banked here too** (FIX-1124, cc-189).
`ec-crawl` and `fe-crawl` record every skip in
`pipeline_state.<ec_crawl|fe_crawl>.skips` as a LIFETIME total. Only the two
throttles (`backoff`, `peer_backoff`) also write a `data_sync_log` row; the
peer reasons, `blackout` and `cycle_cooldown` write none (FIX-1111). So each
day's JSON banks the counters as `forker.crawl_skips`, and the next file prints
the delta against the previous nominal day's file, read from the directory it
writes to. When that file is missing or predates FIX-1124, the section says
**no baseline** and prints the lifetime totals instead. Beside the table:
**crawl↔peer overlaps**, the crawl units whose running span met a
`refresh_derived_mvs` or `run_rule_taggers` run in the last 24 h. A daily that
waited in `peer_wait_gate` counts from the end of its wait. The weekly cadences
share those pipeline names, so a Tuesday row can be a weekly; the `cadence`
column says. A week of zero overlaps is the receipt that retires the blackout
(FIX-1124 part 2).

**Retired by cc-243 (2026-10-23, FIX-1124 part 2 + FIX-1331).** The blackout
is `[]` and the crawls' config `yield_to` is `[]`: the yield moved into the
dispatcher's pick (`job_registry.yield_to` / `yield_lead_seconds`, excluded
rows read `yield: <peer> live | due in <iv>`). So `crawl_gate`'s `peer_due`,
`peer_running` and `blackout` branches are inert and **their Peers counters
stop moving by design** — a zero delta there is not a quiet day. The overlap
column still reads the spans and is still the receipt. The nightly's START is
a dispatched unit from the same night (FIX-1336): its runs read `dispatched_by
dispatcher`. A §9 dispatched firing for the registry row `nightly` read
`no-band` until cc-258 gave it one (FIX-1373: 0–10573 s, the GHA run's wall,
one band for a weekday run and a drop night).

Section 11 is not filler. `57014` cancellation counts live in `postgres_logs`,
which the Supabase Logs API serves and SQL cannot reach; GHA step logs age out.
Saying so is the difference between "checked and clean" and "not checked".

**A scheduled file cannot carry the run's conclusion.** The `receipts` job is a
job *of* the run it describes, so when it reads the API the run is still in
flight and `gh` reports `conclusion: ""`. Every scheduled file shipped a blank
cell there, which reads as a missing value rather than as a fact about when the
file is written. Section 1 now renders that as *in progress (this file is
written by its last job)* and carries the per-**job** conclusions instead —
which ARE known at that moment, because the four phase jobs have all finished.
A hand run (`--date` over a past day) describes a run that has ended, so it
keeps the run-level conclusion.

---

## Verdicts

```
in-band | above | below | missing | inactive | skipped | no-band | failed | running
```

A **dispatched** one-shot (§9, FIX-1318) is judged in the same vocabulary: its
`dispatch_log.job`, the registry name, is the `bands.json` key, and `unit_ms / 1000`
is the duration. A `failed:` reap is `failed`; a reap with no run row is `missing`.

Precedence, and the reason for it:

1. **`skipped`** outranks everything. The FIX-950 prod-session interlock turns a
   firing into a `skipped` `data_sync_log` row *on purpose*; rendering that as
   `missing` reports an operator's correct action as a fault. This file reads
   `data_sync_log` directly so it can tell them apart — the shared freshness
   readers (`check_rollup_freshness`, `list_scheduled_rollup_pipelines`) count
   only `status='complete'` and therefore cannot. That is **FIX-1177**.
2. **`running`** — no `end_time`, so no duration to compare.
3. **`failed`** — the number is how long it took to die, not how long it took.
   A crash that died in 3 s must never read as `in-band`.
4. **`inactive`** — the job has `active = false` in `cron.job` *and* no firing
   in the lookback. Nothing is scheduled, so "it did not fire" is the correct
   observation about it, not a fault; the detail carries the schedule it would
   fire on if it were re-enabled. A job deactivated *mid*-lookback still has
   real firings, and those are still band-compared — `inactive` only ever
   replaces `missing`, never a measurement.
   **The dispatcher cutover:** from 2026-10-13, the 18 derived-layer jobs
   that FIX-1311 / cc-232 parked read `inactive` because of the cutover, not
   because of a fault. Each one returns only through `job_registry`; see
   `docs/cc/projects/dispatcher.md` s16. Because the cron lookback is 14 days,
   a parked job keeps showing its last pre-park firings, still band-compared,
   until those firings age out. Only after that does it read `inactive`. A
   firing dated *after* the park is the fault.
   `fr-vacuum-analyze` joins them from 2026-10-17 for a different reason: it
   MOVED to the dispatcher (FIX-1320, cc-235) rather than being parked, so its
   firings are now `disp-fr-vacuum-analyze-<epoch>` one-shots, judged in
   `dispatched[]` by registry job name (FIX-1318; band-judged since cc-258,
   FIX-1373: 0–260 s), and `vm-probe-pre-fr` (02:55Z) no longer necessarily
   precedes it — the floor firing drifts later each cycle (FIX-1323), so "what
   the vacuum FOUND" pairs with it for a day or two, then drifts apart.
   `ec-crawl`, `fe-crawl` and `rule-taggers-weekly` keep their parked cron
   rows' verdicts from 2026-10-18 (their pre-park firings until those age out,
   then `inactive`) because they RETURNED through the registry (FIX-1327,
   FIX-1328, cc-237) and the cron rows stay parked; their dispatched firings
   appear in §9's Dispatched list as `disp-<job>-<epoch>` one-shots. Since
   cc-258 (FIX-1373) the two crawls are band-judged PER UNIT (`ec-crawl` 0–1769
   s, `fe-crawl` 0–685 s); `rule-taggers-weekly` is still `no-band` (below).
   `rule-taggers-daily` joins them from 2026-10-20: it RETURNED as `by 30 6 * *
   *` (FIX-1334, cc-239) with its cron row still parked, so the cron row reads
   `inactive` once its pre-park firings age out, and its dispatched firings
   appear in §9's Dispatched list — **band-judged, not `no-band`**:
   `dispatchedFirings()` keys `bands.json` on the registry job name, and
   `rule-taggers-daily` has a band (183–260 s, the merge regime).
   `votes-vacuum-analyze` and `xsr-vacuum-analyze` join the MOVED group from
   2026-10-21 (FIX-1335, cc-240), the same way fr did. Their weekly cron rows
   are parked and read `**no**`, still band-comparing their pre-park firings
   for 14 days. Their firings become `disp-<job>-<epoch>` one-shots in
   §9's Dispatched list. **votes is band-judged** (bands.json has
   `votes-vacuum-analyze`, 0–29 s). **xsr is `no-band`** until three
   dispatched walls exist (two by 2026-11-02, below). `officials-vacuum-analyze` was NOT moved (its
   1,000-tuple trigger, cc-240) and keeps its Mon cron row.
5. **`missing`** — an **active** job with no firing in the lookback window.
   Reserved for that: four prod jobs are permanently disabled
   (`entity-connection-stats-rebuild`, `financial-entity-totals-incremental`,
   `rebuild-ec-incremental`, `rebuild-ec-incremental-mon`), and rendering them
   `missing` put four standing false alarms in every file, which is how a reader
   learns to skim the verdict column.
6. **`no-band`** — nobody has written down what normal is. This is **not a
   pass**. "Nobody wrote it down" and "this is normal" are different facts, and
   collapsing them is how a detector quietly stops covering what it enumerates.
7. Only then is the duration compared against the band. Both bounds are
   inclusive.

`failed` and `running` are additions to cc-123 D2's list. D2 assumed every
firing yields a duration; `cron.job_run_details.status` does not. `inactive` is
a later addition for the same class of reason: D2 assumed every job in
`cron.job` is one that should be firing.

---

## `bands.json`

```json
{
  "rule-taggers-daily": { "lo_s": 183, "hi_s": 260, "source": "cc-169 — re-based on 7 post-merge runs" }
}
```

- **Keyed by pg_cron job NAME.** Never by `jobid` — jobids differ between prod
  and the local clone and are not portable (CLAUDE.md, FIX-946).
- **A key containing `:` is a `job:unit` band**, compared against that unit's
  entry in the run row's `unit_seconds` rather than the job's wall time. Today
  there is one: `refresh-derived-mvs-daily:rebuild_entity_search_index`.
- **`source` is required.** An entry without one is ignored (the job reads
  `no-band`). An unsourced band is folklore; say where the numbers came from and
  over how many runs.
- **The script never writes this file.** Bands are a human judgement about what
  normal is; letting the job move its own goalposts is how a creep becomes
  invisible.

### Known limitation — one band per job

The schema is one band per job name, but `donor-rollup-refresh` fires twice a
day with two different expected costs (≤ 400 s at 09:00, ≈ 0 at 12:00 when there
is nothing dirty). The looser ceiling is used, so the 12:00 firing is trivially
in-band. Expressing a per-firing-hour band needs a schema change; it has not
been made because nothing has yet been missed by the loose ceiling.

### Adding a band

1. Take the measurements. `docs/receipts/*.json` is the series once a few days
   have accumulated — `jq '.cron_jobs[] | select(.jobname=="X") | .duration_s'`.
2. Add the entry with `lo_s`, `hi_s` and a `source` naming the window and `n`.
3. Commit it on its own. A band change is a claim about what normal is, and it
   should be reviewable as one.

### Dispatched jobs: the bands census (FIX-1373)

A dispatched `job_registry` row is band-judged in §9 by its registry job name,
so every dispatched row needs a key or reads `no-band`. The census that seeds
them is a read-only prod query (`db-query --prod`): `dispatch_log` rows with
`decision = 'reaped' AND reason LIKE 'succeeded%'` since the dispatcher's start
(2026-10-14), per job, `unit_ms / 1000` as the wall. A reap whose unit's
`data_sync_log` row (the job's pipeline, `started_at` in [armed_for − 90 s,
the reap]) is only `skipped` is not a wall. **Three or more walls → a key at
`[0, ceil(1.5 × max)]`**; fewer → the line below, with the count. A crawl's key
is a per-unit band (one `disp-` one-shot is one unit); the nightly's unit is
the GHA run. Exclude an outlier only by name, with its reason, in the
`source` (the donor-party full-mode precedent).

**No band yet** (cc-258 census, 2026-10-14 → 2026-11-02; each reads `no-band`
until it has three walls): `agency-staffing-rollup-refresh` 1 (71.0 s),
`refresh-derived-mvs-weekly` 1 (1,166.6 s), `rule-taggers-weekly` 2 (493.4 /
750.6 s), `xsr-vacuum-analyze` 2 (2.0 / 2.1 s), `dpr-vacuum-analyze` 0. Keyed
already and left as they are: `ec-vacuum-analyze` (8 walls, max 127.8 s, in
its 0–140), `fe-vacuum-analyze` (5, max 95.7 s, in 0–140),
`votes-vacuum-analyze` (2, max 3.0 s, in 0–29), `donor-party-rollup-refresh`
(1, 198.5 s, above its 0–119 crawl-mode band by its catch-up design, cc-254).

`contract-flow-rollups-refresh` was re-based on its third dispatched wall
(cc-271): 2,791.6 / 2,995.0 / 3,049.4 s, all on the 64MB + parallel 0 body,
gives 0–4575. It replaces cc-211's LOOSE 0–8839, which came from the 256MB
body's 09-17 outlier. FIX-1384 stays open, because the 11-12 wall is above the
2,856 s bar.

### Re-basing a band after a mechanism change

A band is never measured across a mechanism change (rule 74). When a job's
mechanism changes, re-base its band from the runs after the change only. Wait
until at least five such runs exist. The band is `[P10 − 10 %, P90 + 15 %]` of
those runs' `cron.job_run_details` walls, where P10 and P90 are
`percentile_cont`. Round `lo_s` down and `hi_s` up to whole seconds. The
`source` names the window, `n`, the percentiles and the band it supersedes.

The first re-base was `rule-taggers-daily` in cc-169 (FIX-1178). The daily's
DELETE-all + INSERT-all rewrite (713–858 s) became a scan/delete/insert merge on
2026-09-23. Seven merge runs at 203–226 s gave a band of 183–260 s.

**`entity_tags` was compacted on 2026-10-24 UTC** (FIX-1258, cc-244). It was
repacked once with pg_repack, inside the Sat 00:30–02:20Z claim, and it was a
physical rewrite, not a mechanism change. The heap had been about 1.72× its
packed size, the residue of the weekly DELETE-all + INSERT-all that FIX-1248's
merge retired. The exact instants and the before → after sizes are in
FIX-1258's prod record in `done.log`. Every `entity_tags` scan gets cheaper
after it, so a `rule-taggers-daily` / `rule-taggers-weekly` run (their `scan`
phase above all) or any `entity_tags`-bound wall measured across that date
straddles it. A later band re-cut for either tagger cites this date and takes
its runs from after it only. The last pre-compaction readings were
`rule-taggers-daily` on 10-23 (`scan` 173.7 s of 209.3 s, `data_sync_log`) and
`rule-taggers-weekly` on 10-20 (`scan` 63.4 s of 493.4 s). The weeklies after
it read `scan` 64.8 s (10-27), 65.0 s (11-03) and 64.6 s (11-10, on an
`entity_tags` at 100 % all-visible, 0 dead, relpages 132,405). The repack did
not make the weekly scan cheaper, and vacuuming cannot either. **The `< 63.4 s`
receipt that FIX-1258 and FIX-1381 carried is retired** (Craig 11-10, cc-271):
the weekly scan is recorded as a reading, never against a bound. §2 shows both
taggers' last *pg_cron* firings (10-13), because they are dispatched now. Read
the dispatched runs from §9 or `data_sync_log`, not §2.

---

## Running it by hand

```bash
pnpm receipts:daily --local --dry-run          # print, write nothing
pnpm receipts:daily --prod  --dry-run          # same, against prod (read-only)
pnpm receipts:daily --prod                     # write docs/receipts/<nominal day>.{md,json}
pnpm receipts:daily --prod --date 2026-09-10   # a specific nominal day
pnpm receipts:daily --local --person-links     # §12 on a day that is not the weekly one
```

**It cannot write to the database.** The session sets
`default_transaction_read_only = on` before its first read, so a write would
fail with SQLSTATE 25006 rather than land. `statement_timeout` is 15 s per
statement and a statement that fails degrades its section rather than killing
the run — a receipts file that is 90 % present beats no file at all on the night
something is broken, which is exactly the night it is worth having.
