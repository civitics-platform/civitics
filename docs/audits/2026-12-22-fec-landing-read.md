# The FEC landing, read before anything is built (cc-456, 2026-12-22)

Four drop Sundays' logs by stage, who owns the reads and the write-ahead log
(WAL), which files move, and what the tree says about a nightly box on
FIX-754's resume. Read-only: no write, no push, no run of the loader. Facts
only; the build's shape is Cowork's.

Read 01:14–01:22Z Wed 12-23 (Tue 12-22 evening, Pacific). The logs are GitHub's
`fec-phase` job logs, saved whole outside the repo. The prod statements are
`scripts/fec-landing-read.sql` F1–F4, plus two spares printed at the end.

## In short

- **3.85 % of the rows sent were written:** 643,795 of 16,722,837 over four
  Sundays. The time goes to sending, not to changing: on 11-29 the committee
  writer changed 878 rows and still took 1,963.2 s.
- **An unchanged row is not free.** Postgres locks it, which dirties its page
  and writes a WAL record. The comment in `direct-pg-upsert.ts:159-160` says it
  costs nothing.
- **Three things in the tree do not hold for a landing split over nights:** the
  emit set, the connection crawl, and the row status a stopped run leaves.
- **From 2027-01-01 the nightly stops loading 2026's `indiv` file.** It moves to
  2028, whose file does not exist yet.

## G1: the four Sundays by stage

Cycle 2026, the three cursored writers. "Sent" and "written" are the two numbers
of the `N/M rows actually written` line. Failures were 0 in every stage of every
run.

| Sunday (run) | stage | from → to (Z) | seconds | rows sent | rows written | share |
|---|---|---|---:|---:|---:|---:|
| 11-29 (46310152015) | donor-entities | 21:17:05 → 21:36:12 | 1,147.2 | 1,581,068 | 43,155 | 2.73 % |
| | indiv-to-candidate | 21:36:13 → 22:14:41 | 2,308.9 | 1,295,352 | 52,031 | 4.02 % |
| | indiv-to-committee | 22:15:05 → 22:47:48 | 1,963.2 | 1,238,119 | 878 | 0.07 % |
| | **the three** | | **5,419.3** | **4,114,539** | **96,064** | **2.33 %** |
| 12-06 (47701673237) | donor-entities | 21:22:30 → 21:43:05 | 1,235.1 | 1,594,067 | 82,729 | 5.19 % |
| | indiv-to-candidate | 21:43:07 → 22:21:15 | 2,287.9 | 1,317,237 | 37,374 | 2.84 % |
| | indiv-to-committee | 22:21:33 → 22:57:46 | 2,173.5 | 1,242,840 | 23,432 | 1.89 % |
| | **the three** | | **5,696.5** | **4,154,144** | **143,535** | **3.46 %** |
| 12-13 (49163736454) | donor-entities | 21:20:48 → 21:41:38 | 1,249.7 | 1,608,811 | 45,654 | 2.84 % |
| | indiv-to-candidate | 21:41:38 → 22:20:13 | 2,314.6 | 1,321,350 | 27,053 | 2.05 % |
| | indiv-to-committee | 22:20:35 → 23:08:29 | 2,873.9 | 1,259,743 | 96,902 | 7.69 % |
| | **the three** | | **6,438.2** | **4,189,904** | **169,609** | **4.05 %** |
| 12-20 (50679832665) | donor-entities | 21:17:11 → 21:36:20 | 1,149.8 | 1,632,960 | 64,878 | 3.97 % |
| | indiv-to-candidate | 21:36:21 → 22:18:43 | 2,542.2 | 1,359,104 | 102,749 | 7.56 % |
| | indiv-to-committee | 22:18:57 → 22:57:55 | 2,338.3 | 1,272,186 | 66,960 | 5.26 % |
| | **the three** | | **6,030.3** | **4,264,250** | **234,587** | **5.50 %** |

Rows sent per second: donors 1,287–1,420, candidate pairs 535–576, committee
pairs 438–631.

### The other stages, seconds (rows sent)

These writers print no "actually written" line, so **their rows written are not
readable**. The log prints, for the pac writer, `Relationships — upserted:
136847  failed: 0`, where "upserted" is rows sent.

| stage | 11-29 | 12-06 | 12-13 | 12-20 |
|---|---:|---:|---:|---:|
| 2024 pac entities | 9.8 (4,480) | 9.7 (4,480) | 11.0 (4,480) | 11.0 (4,480) |
| 2024 pac relationships | 41.7 (136,886) | 41.7 (136,886) | 43.6 (136,839) | 40.7 (136,847) |
| 2024 IE | 6.1 (4,005) | 6.8 (4,005) | 7.8 (4,005) | 3.7 (4,005) |
| 2026 pac entities | 10.0 (4,248) | 9.4 (4,271) | 18.0 (4,280) | 17.0 (4,287) |
| 2026 pac relationships | 66.1 (123,404) | 72.9 (124,605) | 93.9 (126,679) | 73.5 (128,380) |
| 2026 recipient-entities | 20.1 (5,691) | 11.2 (5,720) | 15.9 (5,723) | 11.3 (5,727) |
| 2026 small-dollar brackets | 2.1 (10,369) | 2.4 (10,468) | 2.5 (10,496) | 0.6 (10,505) |
| small-dollar rollup | 497.4 | 362.1 | 366.6 | 371.6 |
| 2026 IE | 7.8 (5,309) | 8.7 (5,312) | 8.9 (5,326) | 5.1 (5,330) |
| cross-cycle entity totals | 9.8 (5,333) | 9.8 (5,349) | 11.0 (5,353) | 16.1 (5,359) |
| IE totals, with the `financial_entities` vacuum | 112.1 (91.4) | 121.4 (102.2) | 120.0 (97.7) | 121.6 (99.7) |
| watermark, emit stamps, state cleared | 277.7 | 191.8 | 205.7 | 26.0 |

In the vacuum row the bracket is the vacuum's own seconds.

### Before the first write

| seconds | 11-29 | 12-06 | 12-13 | 12-20 |
|---|---:|---:|---:|---:|
| the nightly's daily steps, to the pipeline's start | 181.1 | 446.1 | 183.7 | 143.1 |
| pipeline start → first cycle (seeds, officials index) | 13.2 | 14.9 | 11.3 | 6.2 |
| 2026's small files, read and parsed | 7.0 | 9.4 | 9.7 | 6.1 |
| 2026's two pac writers (they write) | 76.1 | 82.3 | 111.9 | 90.5 |
| `indiv` stage start → first `indiv` write | 335.3 | 379.4 | 509.1 | 359.8 |
| — download / extract / stream and sort / merge | 46.4 / 32.0 / 184.4 / 72.4 | 48.0 / 37.0 / 207.8 / 86.2 | 56.2 / 47.7 / 289.5 / 115.5 | 36.7 / 41.9 / 206.7 / 74.5 |
| **what a resumed night spends again** (the four rows after the daily steps) | **431.6** | **486.0** | **642.0** | **462.6** |

- **The first FEC rows go out with the 2024 pac writer,** 202.5, 470.4, 203.3
  and 154.5 s into the phase. A resumed weekday narrows to the pending cycle, so it skips
  2024.
- **Not in these figures: a resumed night first vacuums both big tables** (G4,
  row 4). No run has resumed since 10-25, so no log times it.

### Resumes, checkpoints, errors

- **No `[fec-resume]` line, no `RESUMING` line, no reset cursor, no failed
  chunk and no timeout** in any of the four logs. The one retry is the Senate
  vote fetch on 12-20 (`Roll 334: blocked, then answered on retry 1 after 30 s`).
- **Every Sunday started on the drop probe** (`NEW DROP PENDING (FIX-903)`) and
  cleared its state at the end.
- **Checkpoint lines** (`ok / failed / throttled`):

| stage | 11-29 | 12-06 | 12-13 | 12-20 |
|---|---|---|---|---|
| donor-entities | 54 / 0 / 343 | 58 / 0 / 342 | 59 / 0 / 345 | 54 / 0 / 356 |
| indiv-to-candidate | 103 / 0 / 222 | 99 / 0 / 232 | 100 / 0 / 232 | 115 / 0 / 226 |
| indiv-to-committee | 85 / 0 / 226 | 93 / 0 / 219 | 109 / 0 / 207 | 101 / 0 / 218 |

## F1: the statements (01:19:35.134Z)

**These sums are complete, not a floor.** `dealloc` is 0 and the view holds
4,094 of 5,000 entries, so nothing has been evicted since `stats_reset`
2026-10-25T13:25:52Z. That span holds nine drop Sundays and eight Saturdays
(F4). A batch over 4,000 rows goes out as one statement of 4,000 and a second
of the few left over (`bulkUpsert`'s chunk), so one writer needs about 100
entries. `track` is `top`; `track_io_timing` is off, so there are no read
seconds.

| class | entries | calls | rows | seconds | GB read | of the loader's reads | GB dirtied | WAL GB | of the loader's WAL |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| INSERT `financial_relationships` | 100 | 8,273 | 1,317,856 | 27,247.0 | 334.2 | 48.8 % | 191.3 | 54.1 | 63.6 % |
| `donor_fingerprint = ANY` probes | 1 | 5,442 | 15,191,440 | 8,146.9 | 108.3 | 15.8 % | 5.6 | 1.9 | 2.2 % |
| INSERT `financial_entities`, donors | 10 | 3,455 | 707,936 | 9,233.2 | 105.9 | 15.5 % | 103.6 | 25.3 | 29.8 % |
| INSERT `fec_emit_keys` | 1 | 5,476 | 26,136,317 | 4,429.2 | 100.8 | 14.7 % | 108.6 | 0 | 0 |
| UPDATE `fec_emit_runs` (the stamp) | 1 | 52 | 52 | 995.7 | 24.3 | 3.5 % | 19.3 | 0 | 0 |
| INSERT `financial_entities`, committees | 42 | 1,312 | 308,222 | 801.8 | 11.2 | 1.6 % | 10.1 | 3.8 | 4.4 % |
| INSERT `financial_entities`, name-only spenders | 2 | 34 | 51 | 0.1 | 0 | 0 | 0 | 0 | 0 |
| DELETE `fec_emit_keys` | 1 | 52 | **0** | 0.1 | 0 | 0 | 0 | 0 | 0 |
| `WITH superseded` / INSERT `fec_emit_runs` | 2 | 104 | 52 | 0 | 0 | 0 | 0 | 0 | 0 |
| **the loader** | 160 | 24,200 | | **50,853.9** | **684.7** | | **438.6** | **85.0** | |

- **Against the whole view:** 8.6 % of its 7,971.2 GB read, 17.6 % of its
  484.0 GB of WAL.
- **The emit set is 18.3 % of the loader's reads (125.1 GB) and none of its
  WAL.** Both emit tables are `UNLOGGED`.
- **`financial_relationships` has one column list**, the loader's, so no other
  writer is mixed into that row.
- **Other classes naming the four tables, over 1 % of the view's reads:** the
  LittleSis matcher's page scan of `financial_entities`
  (`littlesis/matcher.ts:234`) 206.4 GB in 432 calls; `VACUUM (ANALYZE)` of
  `financial_entities` 144.7 GB read, 22.1 GB WAL, 62 calls, 46.5 s on average;
  of `financial_relationships` 128.2 GB, 15.9 GB WAL, 58 calls, 38.6 s.
- **The classes do not reach the ring's bytes.** 684.7 GB over nine Sundays is
  at most 76 GB a landing; the ring reads 171–211 GB from `/data` (the prompt's
  figure, not re-read). The view
  counts 8 kB blocks asked for, the ring counts bytes off the disk, read-ahead
  included, and the rollup, the IE totals and the vacuum sit outside these
  classes. The split is not readable here.

### An unchanged row is still locked

`skipUnchangedRows` adds `WHERE (col IS DISTINCT FROM EXCLUDED.col OR …)`. The
Postgres 17 manual on that `WHERE`: "Only rows for which this expression returns
true will be updated, although all rows will be locked when the ON CONFLICT DO
UPDATE action is taken." A row lock is written in the row's header: the page is
dirtied and a WAL record is written.

The counts agree. The `financial_relationships` INSERTs wrote 49,618,958 WAL
records. The 1,317,856 rows they changed could account for at most 27,674,976
(the heap and 20 indexes each). The emit ledger alone counts 26,136,317 rows
sent.

## F2: the tables (01:19:36.420Z)

The counters run since 2026-10-25T13:25:53Z (`pg_stat_wal.stats_reset`; the
database's own `stats_reset` is null). `fec_emit_keys`' inserts equal the emit
ledger's sum exactly, which dates them the same way.

| table | rows (planner) | heap / indexes GB | heap read GB | index read GB | inserted | updated (in place) | deleted |
|---|---:|---|---:|---:|---:|---:|---:|
| `financial_relationships` | 16,178,488 | 5.71 / 8.76 (20) | 1,405.3 | 435.8 | 558,660 | 846,908 (0) | 8,820 |
| `financial_entities` | 5,427,812 | 2.01 / 1.70 (15) | 1,080.1 | 213.6 | 169,812 | 2,385,884 (517,075) | 0 |
| `fec_emit_keys` | 26,105,368 | 3.46 / 4.00 (1) | 34.4 | 104.2 | 26,136,317 | 0 | **0** |
| `fec_emit_runs` | 52 | 0 / 0 (1) | 0 | 0 | 52 | 52 (52) | 0 |

- **The loader's INSERTs are at most 18.2 %** of the reads of
  `financial_relationships` (334.2 of 1,841.1 GB).
- **Its most-read index is the loader's own conflict check:**
  `financial_relationships_relcycle_unique`, 0.98 GB, 139.8 GB read, 26,477,793
  scans. Next: `donation_size_rollup` 64.5, `derivation` 40.2, `from` 26.8,
  `donor_rollup_idx` 25.9 GB.
- **`financial_entities`:** `pkey` 60.7, `canonical_trgm` 57.5,
  `donor_fingerprint_unique` 25.4, `donor_fingerprint_pattern` 20.5,
  `donated_positive` 15.8 GB (0 scans).
- **`fec_emit_keys_slice_idx`:** 4.00 GB, 104.2 GB read, 103 scans.
- **The server:** 8,282.1 GB read, 527.9 GB of WAL. The loader's 85.0 GB is
  16.1 % of it.

## F3: the state (01:19:36.938Z)

**The emit ledger holds 52 runs, all complete, none superseded, 26,136,317
keys.** The oldest started 2026-10-25T21:10:19Z. No run's keys have ever been
deleted, so every week since 10-25 is still there: 7.46 GB.

| started | 2026 candidate keys | change | 2026 committee keys | change | 2026 pac keys | 2024 pac keys |
|---|---:|---:|---:|---:|---:|---:|
| 11-08 | 1,033,555 | | 1,218,870 | | 120,433 | 135,449 |
| 11-15 | 1,123,952 | +90,397 | 1,231,314 | +12,444 | 122,315 | 135,449 |
| 11-22 | 1,266,327 | +142,375 | 1,237,958 | +6,644 | 122,990 | 135,233 |
| 11-29 | 1,295,352 | +29,025 | 1,238,119 | +161 | 123,404 | 136,886 |
| 12-06 | 1,317,237 | +21,885 | 1,242,840 | +4,721 | 124,605 | 136,886 |
| 12-13 | 1,321,350 | +4,113 | 1,259,743 | +16,903 | 126,679 | 136,839 |
| 12-20 | 1,359,104 | +37,754 | 1,272,186 | +12,443 | 128,380 | 136,847 |

- `fec_bulk_run_state` is absent. `fec_drop_probe` reads `pending: false`, 2026
  level at `Sun, 20 Dec 2026 19:18:23 GMT`, probed 21:09:08Z 12-22.
- `fec_indiv_watermark` is in G3's table.

## F4: the runs since 10-25 (01:19:37.415Z)

17 rows, every one `complete`, 0 failed.

| Sunday | started (Z) | seconds | rows sent | `fec` phase, s | Saturday before | seconds |
|---|---|---:|---:|---:|---|---:|
| 10-25 | 21:09:39 | 6,306.8 | 3,837,027 | 6,533.8 | (before the floor) | |
| 11-01 | 21:07:58 | 6,328.0 | 3,882,757 | 6,456.3 | 10-31 | 335.8 |
| 11-08 | 21:13:10 | 6,781.3 | 4,003,473 | 7,220.7 | 11-07 | 297.0 |
| 11-15 | 21:09:25 | 8,113.3 | 4,159,334 | 8,331.7 | 11-14 | 217.9 |
| 11-22 | 21:08:41 | 8,017.3 | 4,361,804 | 8,192.0 | 11-21 | 280.5 |
| 11-29 | 21:08:46 | 6,870.1 | 4,404,798 | 7,052.3 | 11-28 | 225.8 |
| 12-06 | 21:13:16 | 6,992.5 | 4,445,676 | 7,439.8 | 12-05 | 227.3 |
| 12-13 | 21:08:54 | 7,910.4 | 4,483,493 | 8,095.4 | 12-12 | 288.8 |
| 12-20 | 21:08:27 | 7,123.2 | 4,559,567 | 7,266.6 | 12-19 | 243.9 |

`rows_inserted` is rows sent, never rows changed. A Saturday run sends the pac
and IE rows only (276,269–288,275).

## G3: the files (01:15:08Z)

| cycle | bytes | `Last-Modified` now | our watermark | |
|---|---:|---|---|---|
| 2020 | 5,865,170,563 | Sun, 29 Dec 2024 22:08:04 | the same | level |
| 2022 | 5,215,646,088 | **Sun, 20 Dec 2026 19:04:57** | Sun, 02 Aug 2026 15:59:09 | moved since |
| 2024 | 4,247,590,901 | **Sun, 20 Dec 2026 21:54:59** | Sun, 08 Mar 2026 21:45:42 | moved since |
| 2026 | 2,759,390,982 | Sun, 20 Dec 2026 19:18:23 | the same | level |
| 2028 | — | `404 Not Found` | none | not published |

- **2022's and 2024's `indiv` files moved on the last drop Sunday,** and nothing
  collects them. The nightly's comment says closed cycles' files "don't move
  week-to-week" (`pipelines/index.ts:812-813`).
- **Whether they move every week is not proven by one HEAD.** 2024's sister file
  does: the logs read `pas224.zip` stamped 11-29 19:37:43, 12-06 21:46:21 and
  12-13 21:52:05.
- **What ran, in each of the last eight weeks and the one before:** 2026 `indiv`
  every Sunday; 2024 and 2026 pac and IE every Saturday and every Sunday; 2020
  and 2022 never.

## G4: the box's premises

Paths are under `packages/data/src/pipelines/` unless given.
`fec-bulk/writer.ts` is "writer", `fec-bulk/index.ts` is "fec index".

| # | premise | mark | what the tree says |
|---|---|---|---|
| 1a | there is a clean place to stop between two batches | HOLDS | each batch commits by itself; the loop is writer:214 |
| 1b | something can stop it there on time | NOT IN THE TREE | no deadline or budget in the loop or in `bulkUpsert` |
| 1c | the cursor is saved at the stop | DOES NOT | saved at most every 20 s, forced only at a stage's end (`run-state.ts:232, 267`) |
| 2a | a stopped run's row says so | NOT IN THE TREE | a throw ends `complete`, a kill ends `failed`; nothing writes `partial` |
| 2b | `fec_bulk_run_state` is kept, the watermark does not advance, the emit run stays unstamped | HOLDS | all three happen only when the cycle finishes |
| 2c | `mark-killed` leaves a run that ended by itself alone | HOLDS | it reads the `nightly_cron` phase row; `partial` is terminal |
| 3a | the next weeknight resumes | HOLDS | state present → run, narrowed to that cycle; the drop probe is skipped |
| 3b | Saturday's run resumes the same way | DOES NOT | it resumes, but runs 2024's pac too and skips the vacuum |
| 3c | a new drop restarts the landing | HOLDS | the state is discarded and the new file starts at row 0 that night |
| 3d | the cursor survives the night | HOLDS, on one condition | the rebuilt row count must equal the saved one exactly |
| 4 | a resumed night reaches its first write quickly | DOES NOT | 431.6–642.0 s, plus a vacuum of both big tables |
| 5a | the emit set is whole when a stage spans two nights | DOES NOT | the second night deletes the first night's keys, then records only the rest |
| 5b | a stage finished on an earlier night is stamped | DOES NOT | only stages opened by the finishing run are stamped |
| 5c | the retraction runs after a landing | NOT IN THE TREE | by hand only |
| 5d | old runs' keys are deleted | DOES NOT | only a never-completed run's |
| 6a | the canary's clock takes a `partial` | DOES NOT | it counts `complete` rows only |
| 6b | a box night is too short to set the landing hold | DOES NOT | the bar is a 30-minute nightly |
| 6c | the crawl runs between box nights | DOES NOT | it defers while the state is under 24 h old |
| 7a | an unchanged row's `updated_at` is not written | HOLDS | the row is not updated, so the trigger does not fire |
| 7b | an unchanged row costs no write | DOES NOT | it is locked (F1) |

### 1. Between two batches

`writer:214-264`, in order: probe the batch's donor ids (`prepareBatch`, :226),
the INSERT (:239), the emit INSERT (:258), the checkpoint (:264):

```ts
for await (const batch of batchByGroup(spec.source, batchSize, spec.groupKeyOf)) {
  if (consumed + batch.length <= startItem) { consumed += batch.length; continue; }
  …
  if (spec.resume) await spec.resume.onProgress(consumed, spec.totalItems, client);
```

The array writers are off the pipeline's path. Their loop is `bulkUpsert`'s
(`lib/direct-pg-upsert.ts:409`), with only `onChunkProcessed` (:456) between two
chunks.

### 2. How a stopped run is left

- **A throw inside a writer is swallowed** (fec index:2229, `indiv stage failed:
  … — continuing without indiv data`). The run goes on through IE and the
  totals, and closes with `completeSync(logId, result)` (:2762), whose default
  status is `complete`.
- **A SIGTERM** closes the row `failed` (`sync-log.ts:63`).
- **`completeSync` does accept `"partial"`** (`sync-log.ts`, FIX-1274).
  `fec_bulk` never passes it.
- **`mark-killed`:** `TERMINAL_STATUSES = ["complete", "partial", "failed",
  "skipped"]` (`scripts/mark-killed.ts:230`); its own finished run is a no-op
  (:324). It never reads the `fec_bulk` row.

### 3. How the next night decides

- **Weeknights, Sunday's drop night included:** `runFec && !isWeekly && !held`
  reads the state (`fec-hold.ts`), and `shouldProbeDrop` is false while one
  exists. `fecResumeState && !isWeekly` narrows both cycle lists to it
  (`pipelines/index.ts:821`).
- **Saturday 21:05Z is the nominal Sunday, `isWeekly`.** The orchestrator does
  not load the state. The pipeline does (fec index:1331) and still resumes, with
  cycles 2024 and 2026 and no vacuum first.
- **A new drop is seen by the pipeline's own HEAD** (fec index:1715). A
  different `Last-Modified` is `"stale"` (:1772): state cleared, fresh start.
- **If that HEAD fails,** the cycle runs from row 0 without saving a cursor
  (`"unverifiable"`, :1780).
- **The condition on the cursor** (`run-state.ts`, `resolveResumeCursor`): `if
  (progress?.total_rows !== actualTotalRows) return { start: 0, reset: true }`.
  The count depends on which committees map to candidates, so on 2026's
  committee, candidate and linkage files. The first two are re-published every
  day at about 06:40Z (the logs' stored and live stamps are one day apart, sizes
  different); the third carries the same time of day. A reset puts that stage
  back to row 0. The candidate writer took 2,288–2,542 s on each of the four
  Sundays; a 35-minute box is 2,100 s. No reset has been observed, because no
  run has resumed.

### 4. A resumed night, before its first `indiv` write

- **First the vacuum** (`pipelines/index.ts:883`, FIX-1100): `VACUUM (ANALYZE)`
  of `financial_relationships`, then `financial_entities`. Nearest timings:
  230.0 s for the first on its own the morning after 12-20
  (`2026-12-11-swap-step.md`), 91.4–102.2 s for the second at a landing's end
  (G1).
- **Then G1's 431.6–642.0 s.** The pac writers run whole again, and open a new
  emit run each night (their identity is the process's start time, fec
  index:1375).
- **Then the sorted files are read again up to the cursor,** without touching
  the database. Not timed in any log.
- **If all four `indiv` stages are done,** the download and the stream are
  skipped (fec index:1767).

### 5. The emit set across nights

- **`begin()` deletes this run's own keys each time a process opens the stage**
  (`emit-set.ts:141`), and the loop then skips the rows before the cursor
  without recording them (writer:217). Its comment says a resumed run "re-emits
  its whole cycle into a clean set" (:208). It does not: it re-emits from the
  cursor.
- **That set is then stamped complete,** with its count read from the table, so
  the audit's two guards (stamped; recorded count equals rows present) both
  pass on a set holding only the last part.
- **A stage that finished on an earlier night is not opened again,** so it is
  not in `emitSinks` (fec index:2609) and its run is never stamped. The audit
  refuses that slice.
- **The retraction is `data:remediate:fec-residue`,** run by hand from a
  manifest. No workflow, cron job or pipeline calls it. By default it sweeps
  recipients with no emitted row at all.
- **A new drop does take a stopped run's keys with it** (`emit-set.ts:131-135`:
  same slice, never completed).

### 6. Who reads the row, and who reads the state

| reader | reads | on a `partial` row, or a state left overnight |
|---|---|---|
| the canary's clock (252 h report, 420 h escalate) | `fec_bulk`, `complete` only | a `partial` does not move it; walkers alone may close on `partial` (`20261219003000:442-448`) |
| the canary's drop check | newest `complete` (`canary-check.ts:834`) and the probe | the watermark has not moved, so `pending` stays true; escalates once the last `complete` is over 2 days before the probe (`canary-fec-drop.ts:120`). Sunday's drop, last `complete` on Saturday: by Tuesday's probe |
| the receipts | the three keys, `fec_emit_runs` | print the state whole and `IN FLIGHT` |
| the watermark | its own code path | no row is read; it does not advance |
| the weekday drop probe | the state, then the watermark | skipped while the state exists |
| the landing hold | the `nightly_cron` wall | at 30 minutes or more (`landing_after_minutes` 30, `landing_quiet_factor` 3 on prod) it holds 3 × the wall, up to 12 h |
| the connection crawl, the donor totals crawl, the inbound rollup | `fec_bulk_interlock_state()`: the loader's lock and the state | **all three defer while the state is under 24 h old** (`20260826000000:479, 514`) |
| the crawl's donations target | `updated_at`, one hour behind now | not the row |
| the dashboard | the latest row's status | `partial` ranks with "no run yet", below `complete` (`DashboardClient.tsx:1125`) |

**On the crawl:** the state's age counts from its last checkpoint, and nights
start 24 h apart, so a state refreshed each night never goes stale in between.
Prod's four bodies match the clone's by md5. Prod has no `deferred` row for the
three since 10-25: each landing finished in one night and cleared its state.

### 7. What `skipUnchangedRows` compares

Every column the statement would SET (`direct-pg-upsert.ts:316, 341`):

- **relationships:** `from_type`, `to_type`, `amount_cents`, `occurred_at`,
  `started_at`, `ended_at`, `source_url`, `metadata` (which carries `tx_count`);
- **donors:** `canonical_name`, `display_name`, `entity_type`,
  `fec_committee_id`, `metadata`. The two totals are inserted, never SET.

`updated_at` is not among them. A BEFORE UPDATE trigger sets it, on rows that
are updated.

## G5: a diff, sized

| Sunday | rows sent, three writers | rows a changed-only writer would send | emit keys stamped (`indiv`, both) | net change in keys |
|---|---:|---:|---:|---:|
| 11-29 | 4,114,539 | 96,064 | 2,533,471 | +29,186 |
| 12-06 | 4,154,144 | 143,535 | 2,560,077 | +26,606 |
| 12-13 | 4,189,904 | 169,609 | 2,581,093 | +21,016 |
| 12-20 | 4,264,250 | 234,587 | 2,631,290 | +50,197 |

- **Keys new and keys gone are not readable separately** from F3 or the tree:
  the ledger gives the net only.
- **The pac writers send 260,290–265,227 rows a Sunday;** how many change is not
  logged.
- **Is last week's aggregate kept?** Not as a file, partly in tables:
  - the runner's sort files are deleted at the end of the stage;
  - R2 holds the raw zip under one name per cycle (`fec/2026/indiv26.zip`, fec
    index:305), so each drop overwrites the last;
  - `fec_emit_keys` keeps every run's keys since 10-25, without amounts, and is
    emptied by a crash (`UNLOGGED`);
  - `financial_relationships` and `financial_entities` hold the last value
    written for each row, in the compared columns.

## Also found

- **From 2027-01-01 the nightly asks for 2028.** `currentFecCycle()` turns with
  the calendar year. The drop probe HEADs `indiv28.zip`, a 404 reads as a failed
  HEAD, and a failed HEAD is "no drop" (`util.ts:141`, `drop-check.ts`). The run
  takes cycles 2026 and 2028 with `indiv` for 2028 only, so 2026's `indiv` file
  is not loaded by the nightly after Sunday 12-27, while its pac file still is.
  The canary reports the probe blind after three misses.

## Not readable

- Rows written by the pac, committee and IE writers, a run.
- The vacuum a resumed night runs first, and the skip to the cursor.
- F1 split by landing, and the split of the disk's bytes beyond the loader's
  classes.
- Whether 2022's and 2024's `indiv` files move every week.

## Every prod statement, as run

From the primary checkout's `scripts/db-query.mjs --prod --raw --timeout 30s`,
one at a time. `session:held` read `held=false`, `live_writers=0` at 01:14:41Z,
01:19:27Z and 01:22:05Z.

| # | what | read at (Z) |
|---|---|---|
| 1 (spare) | the newest 14 `dispatch_log` rows: nothing live, `next: fe-crawl in 00:23:00` | 01:19:27.248 |
| 2 | F1, once | 01:19:35.134 |
| 3 | F2 | 01:19:36.420 |
| 4 | F3 | 01:19:36.938 |
| 5 | F4 | 01:19:37.415 |
| 6 (spare) | md5 of the interlock, the two crawls, the inbound rollup and `dispatch_one_unit`; `platform_dials`; `deferred` rows since 10-25 (none) | 01:22:05.010 |

On the clone F1–F4 cost 371.81, 209.70, 87.54 and 218.58 by `EXPLAIN`, and the
second spare 34.91.
