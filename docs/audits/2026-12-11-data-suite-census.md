# The data suite, measured (cc-395)

**Run:** 2026-12-11, 04:11–05:47Z. Local clone only, head `20261211002000` / 598. **No prod.**
**Tree:** `feature/fix-cc-395` on `73bb01b6`. The timings were taken on `7053148c`, and no test file changed after it.
**Nothing moved:** no test was moved, skipped, deleted, edited or re-ordered.

This is a measurement. It proposes no retirement rule: Craig rules on one from these numbers.

**The data, beside this file:**
- [`2026-12-11-data-suite-census.json`](./2026-12-11-data-suite-census.json): M4's census, from
  `scripts/data-suite-census.mjs`. Its clone input sits beside it:
  [`.clone.sql`](./2026-12-11-data-suite-census.clone.sql) and
  [`.clone.json`](./2026-12-11-data-suite-census.clone.json).
- The two timed runs with the clone:
  [`2026-12-11-data-suite-timings-run1.json`](./2026-12-11-data-suite-timings-run1.json) and
  [`-run2.json`](./2026-12-11-data-suite-timings-run2.json).
- Two more timing files:
  - [`-noclone.json`](./2026-12-11-data-suite-timings-noclone.json), the same mode without the
    clone, which is what a case's "db" column comes from;
  - [`-overhead.json`](./2026-12-11-data-suite-timings-overhead.json), the spawn overhead.
- [`2026-12-11-data-suite-classes.json`](./2026-12-11-data-suite-classes.json): every case's
  class, its tags, the gate's label, and each file's proves / still-catches line.

## Headline

1. **Pass 2 is 98.6 % of the clone suite's time.**
   - Pass 1 took 23.9 s (20.2 and 27.7) for 2,116 cases.
   - Pass 2 took 1,672.8 s (1,761.2 and 1,584.3) for 748 cases.
   - Without the clone the suite takes 63–77 s, and CI's last green `tests.yml` took 2 min 39 s
     for the whole workflow.
2. **Eleven cases are 87 % of pass 2.** Each one runs on the clone for 10 s or more, 1,456.1 s
   between them. The 496 cases that need no database take 6.2 s together.
3. **The slow cases are live, not history.**
   - Every one of the eleven is `clone-live`. Each re-applies or runs a body that is still the
     newest definer, over the clone's full data.
   - Seven carry `proof`: old body against new, or new against an independent reader. An
     eighth, `fix1409`'s 110 s, compares the live rebuild against an independent spec.
   - Classes that "pushed and superseded" would remove (`clone-superseded` + `text-history`):
     255 cases (34 % of pass 2's), **20.8 s (1.2 %)**.
4. **What an archive rule would remove:**
   - as M8 words it, whole files only: **4 files, 48 cases, 11.8 s** (0.7 %);
   - case by case: 255 cases in 34 files, 20.8 s.

## Method, in ten lines

1. The runner's new timing mode (`CIVITICS_TEST_TIMINGS`, off by default) times pass 1 as one wall, then each pass-2 file in its own `tsx --test` spawn, in the default order. Each spawn writes TAP to a temp file, and its counts and every case's `duration_ms` go into one JSON.
2. Two clone runs, back to back, 04:24–05:23Z, each cut into parts that fit one tool call (`_RANGE` / `_BUDGET`, merged into one JSON). Before and after every part, `cc-*.running` showed only `cc-395.running`.
3. One more run without the clone gives each case's database need. A case that skips or is absent without the clone is a clone case.
4. Spawn overhead: `fix1493-read-pass` (94 lines, the smallest clone-class file) with the clone unset, three times: 793 / 760 / 806 ms. The first is committed.
5. M4's census script reads the test files, git and `done.log`, plus one `--local` statement's output. It never connects to a database itself.
6. The vocabulary was tested on the eleven files the rule picks (every sixth from the first). It held with one class added, `unit-live` (below).
7. Pass 2's 748 cases were labelled in four batches by fresh classifier agents. Each got the vocabulary, its files, the census facts and the measured database flag, and read every file in full.
8. The judgment gate: a fifth agent labelled the sixteen gate files (every fourth from the second) from the same vocabulary, with no access to the first labels.
9. A sixth agent labelled pass 1's 35 migration-reading files (415 cases) for M8's pass-1 count.
10. Every table below is generated from the JSON files; none is hand-copied.

## Where the time goes

| run | pass 1 | pass 2 | wall |
|---|---|---|---|
| read 3, no variable (CI's shape), before the change | 2,116 / 2,096 / 20 skip / 0 fail, reporter 26.3 s | 728 / 496 / 232 / 0, reporter 48.6 s | 76.7 s |
| Item 1, no variable, after the change | 2,116 / 2,096 / 20 / 0 | 728 / 496 / 232 / 0 | 63.2 s |
| timed, clone, run 1 (04:24–04:55Z) | 20.2 s, 2,116 / 2,096 / 20 / 0 | 1,761.2 s, 748 / 746 / 2 / 0 | 1,781.4 s |
| timed, clone, run 2 (04:55–05:23Z) | 27.7 s, same counts | 1,584.3 s, same counts | 1,612.0 s |
| timed, no clone | 26.8 s | 75.2 s, 728 / 496 / 232 / 0 | 102.0 s |

- **The two runs agree:**
  - pass 2's walls are 11.2 % apart, under the prompt's 20 % (no third run);
  - every count is equal, and no case went red.
- **The timing mode costs about 0.4 s a file.** Without the clone, pass 2 takes 75.2 s as 63
  spawns against the default's 48.6 s reporter time. A default clone run of pass 2 is
  therefore about 27 s shorter than these walls.
- **Two cases skip even with the clone:**
  - `search-index-person-rows` 51.8 (heavy-gated);
  - `prod-session` 53.x, "a live heavy writer refuses the claim" (heavy-gated).
- **Eighteen files' two walls differ by more than 30 %** (bold in the table):
  - fourteen are under 5 s, where the 0.2–0.3 s spawn variance dominates
    (run 2's sub-second files were ~0.25 s slower each);
  - the large ones: `contract-flow-stage` 258.8 / 194.9 s, `fix1439-ec-contracts-merge`
    325.2 / 229.3 s, `fix1448-vote-rolls-row` 3.4 / 2.4 s, `fix1493-read-pass` 2.1 / 0.9 s.

| # | file | run 1 s | run 2 s | mean s | apart | cases | classes |
|---:|---|---:|---:|---:|---:|---:|---|
| 1 | `__tests__/contract-flow-stage.test.ts` | 258.8 | 194.9 | 226.8 | **33 %** | 13 | TL 10 · CL 2 · TH 1 |
| 2 | `__tests__/dispatcher-r10.test.ts` | 1.4 | 1.6 | 1.5 | 18 % | 14 | TH 8 · CL 3 · CS 2 · TL 1 |
| 3 | `__tests__/dispatcher-r11.test.ts` | 1.5 | 1.7 | 1.6 | 17 % | 15 | TH 8 · CS 3 · CL 3 · TL 1 |
| 4 | `__tests__/dispatcher-r12.test.ts` | 4.2 | 5.5 | 4.9 | 29 % | 12 | TH 8 · CS 4 |
| 5 | `__tests__/dispatcher-r13.test.ts` | 1.7 | 2.3 | 2.0 | **37 %** | 10 | TH 7 · CS 3 |
| 6 | `__tests__/dispatcher-r14.test.ts` | 3.6 | 4.8 | 4.2 | **33 %** | 18 | TH 13 · CS 5 |
| 7 | `__tests__/dispatcher-r15.test.ts` | 2.7 | 3.0 | 2.9 | 10 % | 23 | TH 8 · CL 7 · TL 5 · UL 2 · CS 1 |
| 8 | `__tests__/dispatcher-r16.test.ts` | 13.6 | 12.6 | 13.1 | 8 % | 23 | CL 8 · TH 6 · TL 6 · UL 1 · CS 1 · O 1 |
| 9 | `__tests__/dispatcher-r17.test.ts` | 1.0 | 1.4 | 1.2 | **35 %** | 13 | TH 8 · CL 3 · CS 2 |
| 10 | `__tests__/dispatcher-r18.test.ts` | 2.4 | 2.8 | 2.6 | 16 % | 22 | CL 13 · TH 6 · TL 2 · CS 1 |
| 11 | `__tests__/dispatcher-r19.test.ts` | 1.6 | 2.1 | 1.9 | **31 %** | 15 | TH 7 · CL 7 · CS 1 |
| 12 | `__tests__/dispatcher-r20.test.ts` | 3.4 | 4.8 | 4.1 | **41 %** | 14 | CL 8 · TL 6 |
| 13 | `__tests__/dispatcher-r3.test.ts` | 0.6 | 0.9 | 0.7 | **44 %** | 8 | TH 7 · CL 1 |
| 14 | `__tests__/dispatcher-r4.test.ts` | 0.7 | 1.0 | 0.9 | **41 %** | 18 | TH 14 · CL 3 · TL 1 |
| 15 | `__tests__/dispatcher-r5.test.ts` | 0.7 | 1.0 | 0.9 | **42 %** | 14 | TH 9 · CL 3 · TL 1 · O 1 |
| 16 | `__tests__/dispatcher-r6.test.ts` | 0.7 | 0.9 | 0.8 | 27 % | 8 | TH 5 · TL 1 · CS 1 · CL 1 |
| 17 | `__tests__/dispatcher-r7.test.ts` | 1.3 | 1.5 | 1.4 | 18 % | 11 | TH 6 · CS 2 · CL 2 · TL 1 |
| 18 | `__tests__/dispatcher-r8.test.ts` | 0.6 | 0.9 | 0.8 | **35 %** | 8 | TH 7 · CS 1 |
| 19 | `__tests__/dispatcher-r9.test.ts` | 1.1 | 1.5 | 1.3 | **36 %** | 28 | TH 20 · TL 3 · CL 3 · CS 2 |
| 20 | `__tests__/dispatcher-v2.test.ts` | 0.6 | 0.8 | 0.7 | **31 %** | 8 | TH 7 · CL 1 |
| 21 | `__tests__/fix1309-static-budgets.test.ts` | 0.7 | 0.9 | 0.8 | **36 %** | 2 | TL 1 · CL 1 |
| 22 | `__tests__/fix1317-canary-reads-registry.test.ts` | 10.7 | 13.5 | 12.1 | 26 % | 21 | CS 7 · CL 6 · TH 5 · TL 3 |
| 23 | `__tests__/fix1356-gucs.test.ts` | 0.6 | 0.8 | 0.7 | **33 %** | 5 | TH 4 · CL 1 |
| 24 | `__tests__/fix1357-caps.test.ts` | 0.6 | 0.8 | 0.7 | **40 %** | 6 | TH 4 · O 1 · CL 1 |
| 25 | `__tests__/fix1358-felock.test.ts` | 0.6 | 0.8 | 0.7 | 28 % | 5 | TH 4 · CL 1 |
| 26 | `__tests__/fix1409-vote-edge-rule.test.ts` | 164.7 | 166.1 | 165.4 | 1 % | 13 | TL 8 · CL 4 · TH 1 |
| 27 | `__tests__/fix1422-vote-edge-stale-pairs.test.ts` | 11.9 | 13.2 | 12.5 | 10 % | 16 | TL 9 · CL 7 |
| 28 | `__tests__/fix1425-one-cancel-per-backend.test.ts` | 35.4 | 34.3 | 34.8 | 3 % | 13 | CL 7 · TL 6 |
| 29 | `__tests__/fix1439-ec-contracts-merge.test.ts` | 325.2 | 229.3 | 277.2 | **42 %** | 6 | TL 5 · CL 1 |
| 30 | `__tests__/fix1441-ec-donations-incr-merge.test.ts` | 255.3 | 199.4 | 227.4 | 28 % | 11 | TL 8 · CL 3 |
| 31 | `__tests__/fix1443-conn-windows-upper-bound.test.ts` | 319.9 | 337.4 | 328.7 | 5 % | 8 | TL 5 · CL 3 |
| 32 | `__tests__/fix1447-proposal-vote-rolls.test.ts` | 3.3 | 3.4 | 3.3 | 5 % | 9 | TL 6 · CL 3 |
| 33 | `__tests__/fix1448-vote-rolls-row.test.ts` | 3.4 | 2.4 | 2.9 | **40 %** | 7 | TH 4 · CL 2 · CS 1 |
| 34 | `__tests__/fix1448-vote-rolls-table.test.ts` | 1.8 | 1.9 | 1.8 | 3 % | 6 | TL 3 · CL 2 · TH 1 |
| 35 | `__tests__/fix1449-official-page-votes.test.ts` | 2.1 | 2.4 | 2.2 | 14 % | 10 | TL 7 · CL 3 |
| 36 | `__tests__/fix1453-bill-details-row.test.ts` | 1.7 | 1.8 | 1.8 | 8 % | 7 | TH 4 · CL 2 · CS 1 |
| 37 | `__tests__/fix1456-ec-cosponsors-merge.test.ts` | 10.8 | 12.3 | 11.5 | 14 % | 6 | TL 5 · CL 1 |
| 38 | `__tests__/fix1475-people-links-ddl.test.ts` | 1.4 | 1.4 | 1.4 | 4 % | 11 | TL 5 · CL 5 · CS 1 |
| 39 | `__tests__/fix1475-person-link-kinds-ddl.test.ts` | 1.0 | 1.0 | 1.0 | 3 % | 4 | TL 3 · CL 1 |
| 40 | `__tests__/fix1482-official-votes-page.test.ts` | 8.4 | 9.2 | 8.8 | 10 % | 12 | TL 6 · CL 6 |
| 41 | `__tests__/fix1483-vote-rolls-casts-ddl.test.ts` | 1.8 | 1.9 | 1.8 | 6 % | 5 | TL 2 · CS 2 · TH 1 |
| 42 | `__tests__/fix1484-crawl-dials.test.ts` | 1.3 | 1.4 | 1.3 | 10 % | 6 | TH 3 · CS 2 · TL 1 |
| 43 | `__tests__/fix1484-crawl-pace.test.ts` | 1.3 | 1.5 | 1.4 | 11 % | 8 | TH 5 · CL 2 · TL 1 |
| 44 | `__tests__/fix1493-crawl-box-dials.test.ts` | 1.3 | 1.4 | 1.3 | 11 % | 8 | CS 3 · CL 2 · TH 1 · UL 1 · TL 1 |
| 45 | `__tests__/fix1493-crawl-unit-box.test.ts` | 184.2 | 191.6 | 187.9 | 4 % | 13 | CL 8 · TL 5 |
| 46 | `__tests__/fix1493-read-pass.test.ts` | 2.1 | 0.9 | 1.5 | **140 %** | 2 | TL 1 · CL 1 |
| 47 | `__tests__/prod-op-gate-recut.test.ts` | 8.4 | 8.2 | 8.3 | 2 % | 31 | CL 16 · TH 15 |
| 48 | `__tests__/prod-session-signals.test.ts` | 17.3 | 17.4 | 17.3 | 1 % | 15 | UL 12 · CL 3 |
| 49 | `__tests__/rate-regression-fix1338.test.ts` | 1.1 | 1.1 | 1.1 | 0 % | 10 | TL 7 · CL 3 |
| 50 | `__tests__/search-index-former-members.test.ts` | 1.1 | 1.2 | 1.2 | 2 % | 4 | TH 2 · CL 2 |
| 51 | `__tests__/search-index-person-rows.test.ts` | 1.1 | 1.0 | 1.1 | 3 % | 8 | TL 6 · CL 2 |
| 52 | `__tests__/withheld-edges-sql.test.ts` | 1.9 | 1.8 | 1.8 | 6 % | 6 | TL 3 · CL 3 |
| 53 | `lib/prod-session.test.ts` | 1.3 | 1.3 | 1.3 | 1 % | 22 | UL 19 · CL 3 |
| 54 | `pipelines/congress/bill-details.test.ts` | 4.2 | 4.1 | 4.1 | 3 % | 18 | UL 10 · CL 8 |
| 55 | `pipelines/congress/vote-rolls.test.ts` | 2.7 | 2.8 | 2.8 | 4 % | 12 | CL 6 · UL 4 · TL 2 |
| 56 | `pipelines/congress/votes-reread.test.ts` | 2.0 | 2.1 | 2.1 | 1 % | 30 | UL 27 · CL 2 · TL 1 |
| 57 | `pipelines/fec-bulk/inactive-claimant.test.ts` | 4.1 | 3.8 | 4.0 | 9 % | 12 | UL 11 · CL 1 |
| 58 | `pipelines/integrity-audit/checks/officials-seat-tier.test.ts` | 1.4 | 1.4 | 1.4 | 0 % | 2 | UL 1 · CL 1 |
| 59 | `scripts/backfill-crs-summaries.test.ts` | 1.9 | 1.9 | 1.9 | 1 % | 9 | CL 5 · UL 4 |
| 60 | `scripts/canary-gha-dispatch.test.ts` | 0.8 | 0.8 | 0.8 | 1 % | 18 | UL 16 · TL 1 · CL 1 |
| 61 | `scripts/fix1416-nomination-rolls.test.ts` | 53.4 | 53.5 | 53.5 | 0 % | 11 | UL 10 · CL 1 |
| 62 | `scripts/link-official-persons.test.ts` | 2.9 | 3.0 | 3.0 | 2 % | 14 | UL 10 · CL 4 |
| 63 | `scripts/promote-former-members.test.ts` | 2.1 | 2.2 | 2.2 | 5 % | 11 | UL 7 · CL 4 |

## Pass 2 by class (M5)

Mean of the two runs. A case's seconds are its own duration; a parent's own time excludes its subtests. "Outside any case" is the spawn, module load and hooks.

| class | files | cases | seconds | share of pass 2's wall |
|---|---:|---:|---:|---:|
| `clone-live` | 57 | 206 | 1,560.7 | 93.3 % |
| `clone-superseded` | 21 | 46 | 19.3 | 1.2 % |
| `text-live` | 39 | 149 | 3.2 | 0.2 % |
| `text-history` | 33 | 209 | 1.5 | 0.1 % |
| `unit-live` | 15 | 135 | 0.8 | 0.05 % |
| `other` | 3 | 3 | 8.1 | 0.5 % |
| outside any case | 63 | — | 79.2 | 4.7 % |
| **pass 2** | **63** | **748** | **1,672.8** | |

**Live against not live:**
- live (`clone-live` + `text-live` + `unit-live`): 490 cases, 1,564.8 s;
- not live (`clone-superseded` + `text-history`): 255 cases, 20.8 s;
- `other`: 3 cases, 8.1 s (0.4 % of cases, under the 10 % line).

**Inside `clone-live`:**

| tags | cases | seconds | what they are |
|---|---:|---:|---|
| `proof` (any) | 21 | 1,169.6 | an equivalence: old body against new, or new against an independent reader |
| `reapply`, not `proof` | 37 | 96.6 | migration or revert text runs in the case's transaction first |
| neither | 148 | 294.5 | reads the clone or runs live pipeline code |

**All 46 `clone-superseded` cases carry `reapply`.** None carries `proof`.

**The three `other` cases:**
- `dispatcher-r16` 8.21 (8.1 s): it probes Postgres's own `transaction_timeout` semantics with a `pg_temp` procedure and touches no repo object.
- Two cases that check only the test's own fixture arithmetic, 15.8 and 24.1.

### The vocabulary as used, and why

The eleven files the rule picks were read first (1, 7, 13, 19, 25, 31, 37, 43, 49, 55, 61; the prompt expected ten from 63 files). The five classes fitted every case but one shape: **`unit-live` was added.**
- It means no database and not a text assertion: the case runs live TS or JS code, and would go red if that code regressed.
- Without it, the beside-source files' parsers, CLI readers and child processes would have been `other` (135 cases, 18 %), over the 10 % line.

**Decision rules, stated before labelling:**
- A migration is live for a case while it is still the newest definer of the objects that case is about (the census).
- A data-only migration (row writes, cron MOVEs / RETURNs) and its revert are history.
- A tree tripwire ("this file is the newest definer of X") is `text-live`. "Sorts above prod's head at writing" is `text-history`.
- `reapply` and `proof` are tags, not classes.

**Where the classifiers found the vocabulary thin** (none was over 10 %; each is a judgment the gate can see):
1. **Re-applying a data-only file as fixture.** A clone case that re-applies one only to set up a check of live `dispatch_one_unit` behaviour went `clone-live` by "what would turn it red". By the data-only rule it would be `clone-superseded`.
2. **A shim before a live file.** The FIX-1317 cases run `fix1317ToOld` and then re-apply file 1, which is still the newest definer. They were split by what the assertions are about. Six of the gate's disagreements sit here or beside it.
3. **Partial supersession.** A file can be superseded for its routines but still the only definer of the columns a case checks: `platform_dials` columns, `swap_ceiling_mb`, `anchor_cadence`. Those cases are `text-live`.
   - The census sees routines, tables, views, indexes, triggers and cron names, not added columns or CHECKs. So it marks `20261210001000_fix1488_1` and `20261203001000_fix1483` (`ALTER TABLE … ADD COLUMN`) as data-only.
4. **A one-shot script.** `fix1416-nomination-rolls`'s ten unit cases test code that ran once on prod and will not run again. They are labelled `unit-live`, and they are 0.0 s.
5. **`proof` drew different boundaries.** One classifier counted an old-against-new approach. Another left out a comparison against an independent spec (`fix1409` 26.12, 110 s), so that case is not counted in `proof`'s 1,169.6 s.

### The ten slowest files, by case (M3)

**What the slow cases do:**

| # | file | what its slow case does |
|---:|---|---|
| 31 | `fix1443` | runs the revert, the old stats arm to convergence over the clone's 16 windows, a perturbation, then old and new passes compared row by row |
| 29 | `fix1439` | runs the contracts EC arm, old body against new, over all the clone's contracts |
| 30 | `fix1441` | runs the donations arm's windows, new body twice and old once, over the 08-20 landing |
| 1 | `contract-flow-stage` | runs the stage INSERT and both `_full` readers over every contract row |
| 45 | `fix1493-crawl-unit-box` | runs crawl cycles of `run_entity_connections_rebuild`, `pg_temp` copies of the new and old bodies |
| 26 | `fix1409` | runs the vote-edge `_votes_full()` rebuild several times, then the incremental arm |
| 61 | `fix1416` | runs the re-point / merge / retire transaction and the votes EC rebuild, then rolls back |
| 28 | `fix1425` | waits on a sleeper backend (`pg_sleep`) through six cancel scenarios |
| 48 | `prod-session-signals` | waits on child processes it signals; 15.7 s of its 17.3 s is outside any case |
| 8 | `dispatcher-r16` | waits out a `transaction_timeout` (8.1 s) |

**The six slowest are 84.5 % of pass 2.** Their FIX status in `done.log`:

| file | FIX status |
|---|---|
| fix1443 | closed 11-28 |
| fix1439 | **no `done.log` row** |
| fix1441 | closed 12-08 |
| contract-flow-stage | FIX-1384, no FIX in its name |
| fix1493-crawl-unit-box | FIX-1493 open |
| fix1409 | closed 11-20 |

**31. `__tests__/fix1443-conn-windows-upper-bound.test.ts`: 328.7 s, 8 cases (TL 5 · CL 3)**

| s | class | tags | case |
|---:|---|---|---|
| 282.2 | clone-live | reapply, proof | clone D4 (stats): from one perturbed state, the old and new sixteen returns and the resulting tables are equal |
| 45.3 | clone-live | reapply, proof | clone D4 (search): per window, old EXCEPT ALL new and new EXCEPT ALL old are both 0 |
| 0.4 | | | the other 6 case(s) together |
| 0.8 | | | outside any case (spawn, load, hooks) |

**29. `__tests__/fix1439-ec-contracts-merge.test.ts`: 277.2 s, 6 cases (TL 5 · CL 1)**

| s | class | tags | case |
|---:|---|---|---|
| 274.5 | clone-live | reapply, proof | clone (f): equal to the old body under the 2026-11-21 ruling, then 0 written, then 18 planted grants write at most 18 |
| 0.9 | | | the other 5 case(s) together |
| 1.9 | | | outside any case (spawn, load, hooks) |

**30. `__tests__/fix1441-ec-donations-incr-merge.test.ts`: 227.4 s, 11 cases (TL 8 · CL 3)**

| s | class | tags | case |
|---:|---|---|---|
| 225.6 | clone-live | reapply, proof | clone: on the 08-20 landing, untouched rows keep id/ctid/derived_at, a second pass writes 0, and the old body leaves the same edges |
| 0.9 | | | the other 10 case(s) together |
| 0.9 | | | outside any case (spawn, load, hooks) |

**1. `__tests__/contract-flow-stage.test.ts`: 226.8 s, 13 cases (TL 10 · CL 2 · TH 1)**

| s | class | tags | case |
|---:|---|---|---|
| 226.1 | clone-live | reapply, proof | clone: the stage-derived SELECTs equal treemap_recipients_by_contracts_full(500) and chord_contract_flows_full() |
| 0.1 | | | the other 12 case(s) together |
| 0.7 | | | outside any case (spawn, load, hooks) |

**45. `__tests__/fix1493-crawl-unit-box.test.ts`: 187.9 s, 13 cases (CL 8 · TL 5)**

| s | class | tags | case |
|---:|---|---|---|
| 95.1 | clone-live | reapply, proof | clone (a) M5: with no dial, one cycle on the new body reads the same unit sequence as the old body on the same landing |
| 82.0 | clone-live | reapply | clone (f) M4: this cycle's request, young and unconsumed → an empty unit; requested past the wait → it goes on; after VACUUM (ANALYZE) → it probes and takes windows |
| 4.4 | clone-live | reapply, proof | clone (d): box 60 — a unit that ran a generic arm reaches the stats arm and caps before window 1, as the old body does |
| 4.3 | clone-live | reapply | clone (e) M3: the accumulator at the dial → the unit caps at the stats arm's entry with no fingerprint call, stamps the request and zeroes the total; below the dial → it probes, as today |
| 1.3 | | | the other 9 case(s) together |
| 0.8 | | | outside any case (spawn, load, hooks) |

**26. `__tests__/fix1409-vote-edge-rule.test.ts`: 165.4 s, 13 cases (TL 8 · CL 4 · TH 1)**

| s | class | tags | case |
|---:|---|---|---|
| 110.0 | clone-live | — | clone: _votes_full() is a merge — equal to the rule 0/0, exact counts from a perturbed state, then 0 written |
| 52.5 | clone-live | — | clone: the incremental arm, on a dirty set of ten rolls' votes, leaves those pairs equal to the full set |
| 2.1 | clone-live | — | clone: vote_roll_class() ≡ voteQuestionClass() on every distinct (vote_question, roll_call_id) |
| 0.2 | | | the other 10 case(s) together |
| 0.7 | | | outside any case (spawn, load, hooks) |

**61. `scripts/fix1416-nomination-rolls.test.ts`: 53.5 s, 11 cases (UL 10 · CL 1)**

| s | class | tags | case |
|---:|---|---|---|
| 52.7 | clone-live | — | clone (D8): re-point, merge and retire in one transaction, measured, then ROLLBACK leaves the clone as it was |
| 0.0 | | | the other 10 case(s) together |
| 0.8 | | | outside any case (spawn, load, hooks) |

**28. `__tests__/fix1425-one-cancel-per-backend.test.ts`: 34.8 s, 13 cases (CL 7 · TL 6)**

| s | class | tags | case |
|---:|---|---|---|
| 5.7 | clone-live | — | clone: one cancel per backend — (a)–(f) with a sleeper standing in for the crawl |
| 4.8 | clone-live | — | (d) a run over its job budget, its pid's window cancelled inside the grace → not cancelled, no ledger row, deferred names it |
| 4.7 | clone-live | — | (b) a job-level cancel of the pid dated now → not cancelled; one deferral row, none on a second call |
| 3.7 | clone-live | — | (c) the grace: 301 s reaches the probe, 299 s defers; the real window with a 301 s sibling is cancelled |
| 3.2 | clone-live | — | (a) a window over its budget, no sibling → cancelled; one canceled row; the marker |
| 3.2 | clone-live | — | (e) the same with the window cancel 301 s old → cancelled, the ledger row written |
| 3.2 | clone-live | — | (f) the 11-16 replay: job budget AND window budget due on one pid, ONE call → one cancel, the marker |
| 0.0 | | | the other 6 case(s) together |
| 6.2 | | | outside any case (spawn, load, hooks) |

**48. `__tests__/prod-session-signals.test.ts`: 17.3 s, 15 cases (UL 12 · CL 3)**

| s | class | tags | case |
|---:|---|---|---|
| 1.6 | | | the other 15 case(s) together |
| 15.7 | | | outside any case (spawn, load, hooks) |

**8. `__tests__/dispatcher-r16.test.ts`: 13.1 s, 23 cases (CL 8 · TH 6 · TL 6 · UL 1 · CS 1 · O 1)**

| s | class | tags | case |
|---:|---|---|---|
| 8.1 | other | — | clone E: transaction_timeout set LOCAL in a procedure arms at the SET, its COMMIT ends it; statement_timeout is inert |
| 1.5 | clone-live | — | clone E: the real staging dies at a 1 s bound and leaves nothing a cancel would not |
| 1.2 | clone-live | reapply | clone B/D/E/F: each revert restores its md5s and the file re-applies, inside one rolled-back transaction |
| 1.6 | | | the other 20 case(s) together |
| 0.7 | | | outside any case (spawn, load, hooks) |

### Per file: what it proves, and what would still catch a regression

From the first labels: one line per file, as the classifier wrote it. CL / CS / TL / TH / UL / O are the classes.

| # | file | FIX in name (done.log) | proves | what would still catch a regression |
|---:|---|---|---|---|
| 1 | `__tests__/contract-flow-stage.test.ts` | — | FIX-1384's one-pass stage, 20261116000000_fix1384 (still the newest refresh_contract_flow_rollups / contract_flow_stage definer), and its revert. | 1.12 pins the live body md5 e19b470b; 1.13 proves the stage-derived SELECTs equal the two _full readers on the clone. |
| 2 | `__tests__/dispatcher-r10.test.ts` | — | FIX-1371's RETURN of contract-flow-rollups-refresh (20261101000000, data-only) and its revert; FIX-1384's body shape. | 2.12 pins the live body md5; 2.13/2.14 drive the live dispatch_one_unit tick, group-busy and I6 cooldown ladder. |
| 3 | `__tests__/dispatcher-r11.test.ts` | — | FIX-1374's RETURN of the five monthly sweeps (20261102000000, data-only) and its revert. | 3.6/3.12 pin the five live reconcile_* bodies (M3 still their definer); 3.14/3.15 drive the live dispatcher chain and cooldown. |
| 4 | `__tests__/dispatcher-r12.test.ts` | — | FIX-1378's four hold-to-cadence conversions (20261104001000-004000, data-only) and their revert. | Little: clone cases re-apply data-only files; the seed's verdict check touches live check_pipeline_rate_regression() incidentally. |
| 5 | `__tests__/dispatcher-r13.test.ts` | — | FIX-1380's group_donor_rollup_refresh hold conversion (20261104006000, data-only) and its revert. | Little: only the incidental check_pipeline_rate_regression() seed check in 5.9. |
| 6 | `__tests__/dispatcher-r14.test.ts` | — | FIX-1382 (20261106000000) and FIX-1383 (20261107000000) hold-to-cadence conversions, both data-only, and their reverts. | Little: only the incidental check_pipeline_rate_regression() seed check in 6.9. |
| 7 | `__tests__/dispatcher-r15.test.ts` | — | cc-264: FIX-1375 io rung (20261108000000, bodies superseded), FIX-1376 estimates (20261108002000, live) and FIX-1381's registry row (data-only). | Clone 7.16-7.22 exercise live record_box_health_mem, box_is_saturated, dispatch_one_unit and refresh_platform_counts; 7.13/7.14 run the live registry checker. |
| 8 | `__tests__/dispatcher-r16.test.ts` | — | cc-267's push: FIX-1396 MOVEs, FIX-1397/1398, FIX-1399, FIX-1392, FIX-1393, FIX-1293 (20261111000000-005000) and their reverts. | B/D/E/F text checks on newest definers; clone 8.15-8.23 exercise the live mirror, box gate, prod_op_gate, donor bulk bound and ec crawl health. |
| 9 | `__tests__/dispatcher-r17.test.ts` | — | cc-292: FIX-1421's reap close (20261119000000, body superseded), FIX-1423 and FIX-1424 row writes (data-only), and their reverts. | 9.9-9.11 exercise the reap close in the live dispatch_one_unit. |
| 10 | `__tests__/dispatcher-r18.test.ts` | — | cc-303: FIX-1444/FIX-1445 (20261126002000; body superseded by fix1484_1, the four dial columns still its own). | Clone 10.9-10.20 and 10.22 drive the live dispatch_one_unit's hold, strike, ramp, dials and restarted-run reap. |
| 11 | `__tests__/dispatcher-r19.test.ts` | — | cc-318: FIX-1454 one-row GHA reap (20261126004000, body superseded) and FIX-1455's crs-summaries row MOVE, with both reverts. | Clone 11.8-11.14 exercise the live body's one-row GHA reap and the crs-summaries row in the pick. |
| 12 | `__tests__/dispatcher-r20.test.ts` | — | FIX-1484 file 1 / FIX-1367 (20261203002000), the live dispatch_one_unit body af6f430d. | All of it: text checks on the newest definer, and clone cases that apply it with old-vs-new equivalence proofs. |
| 13 | `__tests__/dispatcher-r3.test.ts` | — | FIX-1349 (20261026000000, data-only MOVE of ec/fe vacuums to the dispatcher) and its revert script | Only 13.8: the clone's ec/fe rows on the dead_tuples rule, phase-locked (fe per FIX-1358), crons parked |
| 14 | `__tests__/dispatcher-r4.test.ts` | — | FIX-1354 (20261027000000 box gate memory rules; all three routines since redefined) and FIX-1355 (data-only RETURN of refresh-derived-mvs-daily) | Clone cases calling live box_is_saturated / dispatch_one_unit / get_dispatcher_status (memory ceiling, headroom rung, stale fail-open), the RETURNed row read, and the swap_ceiling_mb column DDL |
| 15 | `__tests__/dispatcher-r5.test.ts` | — | FIX-1361 / FIX-1362 (20261029000000 anchor_cadence + headroom rung after live; dispatch_one_unit since redefined by fix1484) | Clone ticks on the live dispatch_one_unit (per-cadence anchor, live before headroom), the four-shared-rows invariant, and the anchor_cadence column DDL |
| 16 | `__tests__/dispatcher-r6.test.ts` | — | FIX-1363 (20261029001000, data-only RETURN of refresh-derived-mvs-weekly) and its revert | 16.3's SESSION_HOLD_PREFIX cross-check against prod-session.ts, and 16.8's read of the RETURNed row / hold note / parked cron |
| 17 | `__tests__/dispatcher-r7.test.ts` | — | FIX-1365 (20261030000000, data-only RETURN of donor-party-rollup-refresh, crawl-first) | The live refresh_donor_party_rollup_incremental md5 (17.3 text, 17.10 clone) and the live dispatcher arming a by-row as DUE (17.11) |
| 18 | `__tests__/dispatcher-r8.test.ts` | — | FIX-1366 (20261030001000, data-only MOVE of dpr-vacuum-analyze) and its revert | Nothing live: every text case reads data-only or superseded files, and the clone case replays the move after a MOVED_LINEAGE revert |
| 19 | `__tests__/dispatcher-r9.test.ts` | — | FIX-1368 / FIX-1369 / FIX-1370 (20261031000000-002000, data-only RETURNs of treemap, agency-staffing and group-donor rollups) | Text pins of the three live bodies (fix1295 / fix1194 / fix950 + fix1296) and their clone md5s, and the clone ticks on the live dispatcher's group-busy census |
| 20 | `__tests__/dispatcher-v2.test.ts` | — | FIX-1335 (20261021000000, data-only MOVE of votes/xsr vacuums) and its revert | Only 20.8: the clone's votes/xsr rows on the dead_tuples rule with both crons parked |
| 21 | `__tests__/fix1309-static-budgets.test.ts` | FIX-1309 closed 2026-12-10 | FIX-1309: static cron_job_budget rows kept and checked equal to job_registry (no migration) | Both cases: the newest dispatch_one_unit's one-shot naming vs DISPATCH_ONE_SHOT_PATTERN, and every static budget row equal to its registry row |
| 22 | `__tests__/fix1317-canary-reads-registry.test.ts` | FIX-1317 closed 2026-12-11 | FIX-1317: file 1 (20261211001000, list_scheduled_rollup_pipelines reads job_registry) and the sweeps file (20261211002000, data-only), with both reverts | Body text vs FIX-1221 and C2, the newest-migration tree check (22.1), and clone cases on the live body's registry cadence, orphans, holds and the session-release sweep |
| 23 | `__tests__/fix1356-gucs.test.ts` | FIX-1356 closed 2026-11-04 | FIX-1356 (20261028000000, data-only role GUCs max_parallel_workers_per_gather 0 / hash_mem_multiplier 1) and its revert | 23.5: the clone's role settings and a fresh postgres login reading them |
| 24 | `__tests__/fix1357-caps.test.ts` | FIX-1357 closed 2026-10-29 | FIX-1357 (20261028001000, data-only cap_mb halving of 33 registry rows) and its revert | 24.6: the clone registry caps at their post-file values (red if any cap later moves) |
| 25 | `__tests__/fix1358-felock.test.ts` | FIX-1358 closed 2026-10-29 | FIX-1358 (20261028002000, data-only fe-vacuum-analyze phase_lock false) and its revert | 25.5: fe phase_lock false and ec true on the clone |
| 26 | `__tests__/fix1409-vote-edge-rule.test.ts` | FIX-1409 closed 2026-11-20 | FIX-1409 (20261117000000: vote_question_class, vote_roll_class, _votes_full merge; incremental arm since redefined by FIX-1422) | SQL helpers vs passage-questions.json and FEDERAL_ROLL_CALL_ID, the newest-definer tree check, and the clone's class equivalence and edge-set equality for both arms |
| 27 | `__tests__/fix1422-vote-edge-stale-pairs.test.ts` | FIX-1422 closed 2026-12-01 | FIX-1422 (20261126006000: vote_edge_stale_pairs queue, capture trigger, incremental vote arm) | All of it: live body, trigger and grant text, the newest-definer tree check, and clone behaviour of the capture triggers and the arm |
| 28 | `__tests__/fix1425-one-cancel-per-backend.test.ts` | FIX-1425 closed 2026-12-01 | FIX-1425 (20261202000000: one cancel per backend in enforce_ec_window_budget / enforce_cron_job_budgets) | Live-body text and the clone (a)-(f) cancel scenarios, which skip unless the clone runs this file's bodies |
| 29 | `__tests__/fix1439-ec-contracts-merge.test.ts` | FIX-1439 open | FIX-1439 (20261122001000: rebuild_entity_connections_contracts merges; FIX still open in done.log) | Live-body text, the newest-definer tree check, and the clone merge's idempotency and planted-grant counts (alongside its old==new proof) |
| 30 | `__tests__/fix1441-ec-donations-incr-merge.test.ts` | FIX-1441 closed 2026-12-08 | 20261122000000_fix1441 (FIX-1441, closed): rebuild_ec_donations_incr_window merges a dirty donor's edges instead of delete + insert. | Clone cases on the live window body (md5 419d…, merge counts, untouched tuples, each branch) and the newest-definer tree check. |
| 31 | `__tests__/fix1443-conn-windows-upper-bound.test.ts` | FIX-1443 closed 2026-11-28 | 20261122002000_fix1443 (FIX-1443, closed): stats and search conn windows bound their index scans on both sides. | Clone D3 generic-plan check and D4 old/new equivalence of the live bodies; the newest-definer tree check. |
| 32 | `__tests__/fix1447-proposal-vote-rolls.test.ts` | FIX-1447 closed 2026-11-26 | 20261126000000_fix1447 (FIX-1447, closed): public.proposal_vote_rolls(uuid), one row per roll. | Clone cases on the live function against a direct GROUP BY, anon grant and plan; allow-list and no-redefiner checks. |
| 33 | `__tests__/fix1448-vote-rolls-row.test.ts` | FIX-1448 closed 2026-12-01 | 20261127001000_fix1448_vote_rolls_registry_row (FIX-1448, closed): the vote-rolls job_registry row, a data-only write. | 33.5 / 33.6: the live dispatch_one_unit arms, excludes and reaps the live vote-rolls row. |
| 34 | `__tests__/fix1448-vote-rolls-table.test.ts` | FIX-1448 closed 2026-12-01 | 20261127000000_fix1448_vote_rolls (FIX-1448, closed): the vote_rolls table, RLS and grants. | Clone grants and the parser's row round-tripping through the live table; the column text check against live seedRow. |
| 35 | `__tests__/fix1449-official-page-votes.test.ts` | FIX-1449 closed 2026-11-26 | 20261126001000_fix1449 (FIX-1449, closed): get_official_page's vote lists carry question, chamber and class; spending dropped. | Clone cases on the live get_official_page (md5, keys, order, anon); the no-later-redefiner tree check. |
| 36 | `__tests__/fix1453-bill-details-row.test.ts` | FIX-1453 closed 2026-12-09 | 20261126008000_fix1453_bill_details_registry_row (FIX-1453, closed): the bill-details job_registry row, a data-only write. | 36.5 / 36.6: the live dispatch_one_unit arms, group-busies and reaps the live bill-details row. |
| 37 | `__tests__/fix1456-ec-cosponsors-merge.test.ts` | FIX-1456 closed 2026-12-08 | 20261126007000_fix1456 (FIX-1456, closed): the cosponsors arm merges its set instead of delete + insert. | 37.6's old/new equivalence and merge branches on the live body; the newest-definer tree check. |
| 38 | `__tests__/fix1475-people-links-ddl.test.ts` | FIX-1475 closed 2026-12-08 | 20261202001000_fix1475_people_official_person_links (FIX-1475, closed): the people and official_person_links tables. | The which-migrations-name-the-tables tree check; clone FK cascade, uniqueness and grant cases on the live tables. |
| 39 | `__tests__/fix1475-person-link-kinds-ddl.test.ts` | FIX-1475 closed 2026-12-08 | 20261208000000_fix1475_person_link_kinds (FIX-1475, closed): six evidence kinds, one page-row link per person. | The new-kind namers tree check, EVIDENCE_KINDS order vs the CHECK, and the clone revert/apply round trip. |
| 40 | `__tests__/fix1482-official-votes-page.test.ts` | FIX-1482 closed 2026-12-05 | 20261203000000_fix1482 (FIX-1482, closed): official_votes_page, the paged per-official votes read. | Clone cases on the live official_votes_page against get_official_page and plain reads; the tree check. |
| 41 | `__tests__/fix1483-vote-rolls-casts-ddl.test.ts` | FIX-1483 closed 2026-12-08 | 20261203001000_fix1483_vote_rolls_casts (FIX-1483, closed): two casts columns on vote_rolls and the walker's switch row. | 41.2 / 41.3 tie the file and its revert to the live CASTS_SWITCH_KEY and DETAIL_WRITE_COLUMNS. |
| 42 | `__tests__/fix1484-crawl-dials.test.ts` | FIX-1484 closed 2026-12-08 | 20261203004000_fix1484_3_crawl_dials_on and the four fix1484 reverts (FIX-1484, closed). | Little: 42.4 holds the dispatcher and crawl_gate reverts to their predecessors; the clone cases replay the push. |
| 43 | `__tests__/fix1484-crawl-pace.test.ts` | FIX-1484 closed 2026-12-08 | 20261203003000_fix1484_2 (FIX-1484, closed): crawl_gate's waiver and the procedure's D1 / D3 / D7 / E1 / E2. | 43.1's crawl_gate text and 43.7 / 43.8's crawl_gate waiver behaviour, still the live body 449f…. |
| 44 | `__tests__/fix1493-crawl-box-dials.test.ts` | FIX-1493 open | 20261208003000_fix1493_2 dials / blackout / gates (data-only) and the three fix1493 reverts (FIX-1493, open). | 44.2 (check-job-registry parser), 44.7 (box revert on live state), 44.8 (blackout gating by the live dispatcher and crawl_gate). |
| 45 | `__tests__/fix1493-crawl-unit-box.test.ts` | FIX-1493 open | 20261208002000_fix1493_1 (FIX-1493, open): crawl unit box and probe-after-vacuum in run_entity_connections_rebuild. | All of it: the live procedure's text hunks, and pg_temp copies of the live body exercising box, M3, M4 and backoff. |
| 46 | `__tests__/fix1493-read-pass.test.ts` | FIX-1493 open | scripts/fix1484-read-pass.sql P2 / P3 read a boxed unit's windows apart (FIX-1493 M10, open). | Both cases: the live read-pass script's text and its P2 / P3 output over planted rows. |
| 47 | `__tests__/prod-op-gate-recut.test.ts` | — | 20261025000000_fix1342 and 20261108001000_fix1377_fix1353 prod_op_gate re-cuts, both superseded by 20261111003000. | Clone subtests (4) and (6) call the live prod_op_gate (70a799ab…); every text case is history. |
| 48 | `__tests__/prod-session-signals.test.ts` | — | FIX-1337 and FIX-1387: withProdSession releases on signals and on a lost lock connection (live lib code). | All of it: live prod-session.ts / session-lock.ts unit behaviour and real child-process releases on the local DB. |
| 49 | `__tests__/rate-regression-fix1338.test.ts` | FIX-1338 closed 2026-11-13 | 20261104000000_fix1338_rate_regression_work_done_denominator.sql (FIX-1338, closed): the desired_rows denominator and the D3 registry predicate | the latest-definer tree check, the text pins of the newest definer, and the three clone cases on the live check_pipeline_rate_regression |
| 50 | `__tests__/search-index-former-members.test.ts` | — | 20261201001000_fix1478_search_index_keeps_former_members.sql (FIX-1478), whose rebuild_entity_search_index body fix1488_2 since replaced | 50.3's md5 pin of the live rebuild body (fix1488_2's) and 50.4's former-row shape on the clone index |
| 51 | `__tests__/search-index-person-rows.test.ts` | — | 20261210001000_fix1488_1 and 20261210002000_fix1488_2 (FIX-1488): person search rows, alt_names columns and index | every text pin of the newest file 2 and its revert, and the clone person_search_rows case |
| 52 | `__tests__/withheld-edges-sql.test.ts` | — | 20261201000000_fix1477_withheld_edges_sql_readers.sql (FIX-1477): W1 predicate in find_entity_path and get_group_connections | all six: the exported predicate, the newest file and its revert, and the clone's live bodies tied to the switch |
| 53 | `lib/prod-session.test.ts` | — | FIX-950 claim preflight, FIX-1310 own-writer exemption, FIX-1373 not-acquired refusal in lib/prod-session.ts | the whole refusal matrix (live classifyPreflight) and the real claim/label round trip on the clone |
| 54 | `pipelines/congress/bill-details.test.ts` | — | FIX-1452 bill-details walker, FIX-1459 first-vote plan, cc-352 re-read on resolution (B1-B8) | all of it: units on live walker functions, and the clone runs of runBillDetails / selectTargets |
| 55 | `pipelines/congress/vote-rolls.test.ts` | — | FIX-1448 vote-rolls walker (cc-331) and cc-340 D1 Senate pick order | all of it: live walker units, its exported SQL constants, and the clone runs of runVoteRolls |
| 56 | `pipelines/congress/votes-reread.test.ts` | — | FIX-1466 votes re-read walker, FIX-1481 named pass, FIX-948 Senate key on the sync row | all of it: live planRoll/readers/cursor/CLI/runner units, the workflow text, and the clone re-read |
| 57 | `pipelines/fec-bulk/inactive-claimant.test.ts` | — | FIX-1472: the fec-bulk match index resolves inactive claimants by id; name pools stay active-only | all of it: live buildMatchIndex/matchRow units and the clone loadOfficials read |
| 58 | `pipelines/integrity-audit/checks/officials-seat-tier.test.ts` | — | FIX-1473: the four federal seat checks in officials.ts take tier = 'elected' | both: the live officialsChecks SQL on a fake query and on the clone |
| 59 | `scripts/backfill-crs-summaries.test.ts` | — | FIX-1455 CRS summaries walker and its cursor | all of it: live CLI/summary units and the clone runs of runCrsSummaries |
| 60 | `scripts/canary-gha-dispatch.test.ts` | — | FIX-1218 dispatcher canary, FIX-1424 weekly stems, FIX-1460 registry-driven limits | all of it: live classifyGhaDispatch units and the clone registry read |
| 61 | `scripts/fix1416-nomination-rolls.test.ts` | FIX-1416 closed 2026-12-03 | FIX-1416 (closed 2026-12-03, prod-only): the one-shot nomination-roll re-point, merge and stub retire script | little: the script has run on prod; the clone case still exercises live rebuild_entity_connections_votes_full's merge |
| 62 | `scripts/link-official-persons.test.ts` | — | FIX-1475 person linker (cc-350/361/377), 20261202001000 tables and 20261208000000 link kinds | the linker's CLI/manifest/read-back units and the clone applies against the live people tables and promote_candidate_to_elected |
| 63 | `scripts/promote-former-members.test.ts` | — | FIX-1464 promote-former-members script (cc-344, cc-349, cc-350 L8) | all of it: live CLI/manifest/read-back units and the clone adopt/insert writes |

## The two gates (M7)

**Transcription: exact.**
- Every one of the 63 files' labelled cases equals the reporter's count for that file. Over the files: 748 = 748.
- The class seconds (1,593.6 s) plus the time outside any case (79.2 s) equal the summed walls (1,672.8 s).
- The outside-case time is the spawn overhead (63 × 0.79 s ≈ 50 s, median 0.77 s a file) plus 29 s of hooks and waits. Three files hold most of that 29 s:
  - `prod-session-signals` 15.7 s;
  - `fix1425` 6.2 s;
  - `fix1448-vote-rolls-row` 2.5 s.

**Judgment: 182 / 188 at case level, and 182 / 188 at live against not live (96.8 %).**
- All six disagreements cross the headline, and together they are 0.7 s of case time.
- Neither label was changed.
- The gate's class counts over its sixteen files equal the first labels' except `text-live` 37 against 33 and `text-history` 56 against 60.

| id | file | case | first | gate | ms | first's reason | gate's reason |
|---|---|---|---|---|---:|---|---|
| 22.4 | `__tests__/fix1317-canary-reads-registry.test.ts` | C4's ten in parts (cc-390, R1): the file's parts are the revert's; each lead keeps its prefix, each old clause mirrors and each new one does not, each pointer names a revert on disk; no md5 of a note in C4 or in the revert's ten | text-history | text-live | 4 | C4's one-time override-note rewrite parts in file 1 and its revert | File 1's C4 parts and its revert; file 1 is newest definer. |
| 22.5 | `__tests__/fix1317-canary-reads-registry.test.ts` | R1 / R2 on prod's five notes (the before-file, cc-380): the old state is recognised, the verdict and every byte after the clause are kept, the pointer gains this file's revert, and the inverse gives every byte back | text-history | text-live | 3 | C4 note transform checked on prod's pre-push before-file notes | File 1's C4 replacement over prod's before-file notes. |
| 22.6 | `__tests__/fix1317-canary-reads-registry.test.ts` | C5's seven still cross-check by md5 (their notes are equal on prod and the clone); the five sweeps carry the sweeps file's note (R3), and the read-back admits it | text-history | text-live | 3 | C5 one-time note rows and the sweeps note cross-check by md5 | File 1's C5 block and its revert's rows. |
| 22.7 | `__tests__/fix1317-canary-reads-registry.test.ts` | cc-253: no guard in either file reads a hold, so both apply under the gate's session hold | text-history | text-live | 1 | Push-time property of file 1 / revert guards (no hold read) | File 1 and its revert read no hold. |
| 22.18 | `__tests__/fix1317-canary-reads-registry.test.ts` | clone, cc-253: under the gate's session hold on all seventeen rows, the file applies and reads back; the release's sweep keeps all seventeen; the revert applies | clone-live | clone-superseded | 618 | Live SESSION_HOLD_PREFIX/NOTE release sweep keeps the seventeen rows; live body under holds | Push mechanics under the gate's session hold; file and revert apply. |
| 38.11 | `__tests__/fix1475-people-links-ddl.test.ts` | clone: a second application in the same transaction changes nothing | clone-superseded | clone-live | 70 | Asserts re-applying 20261202001000, whose index and CHECK 20261208000000 redefined, changes nothing. | Second application leaves the live objects and rows unchanged. |

## What an archive rule would remove (M8)

The rule: a file leaves the default run once every case in it is `clone-superseded` or `text-history`.

| reading | files | cases | seconds | of pass 2 |
|---|---:|---:|---:|---:|
| strict, whole files only | 4 (`dispatcher-r8`, `-r12`, `-r13`, `-r14`) | 48 | 11.8 | 0.7 % |
| by case | 34 touched | 255 | 20.8 | 1.2 % |
| ├ `clone-superseded` | 21 | 46 | 19.3 | |
| └ `text-history` | 33 | 209 | 1.5 | |

**With the gate's labels on its sixteen files** the by-case reading is 251 cases and about 21.3 s. The gate held, so no range is needed.

**Pass 1, count only:**
- Its 35 migration-reading files hold 415 cases:
  - `text-history` 173, `text-live` 112, `clone-live` 64, `unit-live` 63, `clone-superseded` 2, `other` 1.
- Four of those files are all not-live: `dispatcher-by` (6), `dispatcher-e1` (9), `dispatcher-v1` (7) and `fix1312-park-vote-stats-refresh` (7).

**The day a later migration redefines one of the six slow files' objects:**
- That file's re-applying cases turn `clone-superseded`.
- They still cost the same seconds.

## What a file filter would have run (M8)

The filter: run only the clone-class files that name an object the push touches. Two readings:
- **(a)** M4's object lists: a file is in when a migration it names creates or replaces an object the push creates or replaces, or when it names a pushed file.
- **(b)** looser: the file's text names such an object, or a table the push writes.

It is measured against today's tree, not each push's.

| push | full pass 2 | (a) | (b) | red files (a) misses |
|---|---|---|---|---|
| cc-388, FIX-1493 | 63 files, 1,673 s | 10 files, 578 s | 49 files, 1,636 s | `dispatcher-r18` (red in the push's prep) |
| cc-391, FIX-1488 | 63, 1,673 s | 5, 345 s | 42, 1,630 s | none |
| cc-394, FIX-1317 | 63, 1,673 s | **1, 12 s** | 15, 64 s | `dispatcher-r4`, `dispatcher-r6` |

**cc-390's sixteen reds:**
- Under (a), a filter on FIX-1317's objects would have run **13 of them**. It runs `fix1317-canary-reads-registry` but neither `dispatcher-r4` nor `dispatcher-r6`, which read `rollup_watch_overrides` rows, not the routine.
- Under (b) it runs all sixteen.

**Neither reading catches cc-394's other four reds:**
- the two `fix1493` files' CI-only `supabase/held/` ENOENT;
- `fix1493-read-pass`, whose cause was cc-389's script literals;
- `job-registry-seed`, in pass 1.

- **cc-388 (FIX-1493)**: objects `routine:run_entity_connections_rebuild`; tables written `data_sync_log`, `entity_connections`, `job_registry`, `pipeline_state`.
  - (a) by M4's object lists: **10 files, 578 s** (dispatcher-r16, dispatcher-r3, dispatcher-r4, fix1425-one-cancel-per-backend, fix1443-conn-windows-upper-bound, fix1484-crawl-dials, fix1484-crawl-pace, fix1493-crawl-box-dials, fix1493-crawl-unit-box, prod-op-gate-recut).
  - (b) the text names an object or a written table: **49 files, 1636 s**.
  - red: `dispatcher-r18.test.ts` (pass 2): (a) **misses it**, (b) runs it; the ramp and dials cases read gated: blackout inside FIX-1492's window (cc-384, 2256ce92).
- **cc-391 (FIX-1488)**: objects `index:entity_search_index_alt_names_trgm`, `routine:get_browse_facets`, `routine:get_browse_page`, `routine:get_sitemap_official_ids`, `routine:person_search_rows`, `routine:rebuild_entity_search_index`; tables written `_conn`, `_person_rec`, `entity_search_index`, `pipeline_state`.
  - (a) by M4's object lists: **5 files, 345 s** (dispatcher-r16, fix1443-conn-windows-upper-bound, fix1475-people-links-ddl, search-index-former-members, search-index-person-rows).
  - (b) the text names an object or a written table: **42 files, 1630 s**.
  - red: `fix1475-people-links-ddl.test.ts` (pass 2): (a) runs it, (b) runs it; L3: a held file's reads of people / official_person_links showed only after the move (739ba052).
- **cc-394 (FIX-1317)**: objects `routine:list_scheduled_rollup_pipelines`; tables written `pg_temp.fix1317_c4`, `rollup_watch_overrides`.
  - (a) by M4's object lists: **1 files, 12 s** (fix1317-canary-reads-registry).
  - (b) the text names an object or a written table: **15 files, 64 s**.
  - red: `fix1317-canary-reads-registry.test.ts` (pass 2): (a) runs it, (b) runs it; cc-390 rehearsal: 13 clone cases asserted FIX-1221's body (6340880e).
  - red: `dispatcher-r4.test.ts` (pass 2): (a) **misses it**, (b) runs it; cc-390 rehearsal: refresh_derived_mvs cadence_hours 24 → NULL (6340880e).
  - red: `dispatcher-r6.test.ts` (pass 2): (a) **misses it**, (b) runs it; cc-390 rehearsal: 2 cases, the same row and fix1363's guard (6340880e).
  - red: `fix1493-crawl-box-dials.test.ts` (pass 2): (a) **misses it**, (b) **misses it**; cc-394, CI only: readdirSync(supabase/held) ENOENT once the move emptied it (c287e919).
  - red: `fix1493-crawl-unit-box.test.ts` (pass 2): (a) **misses it**, (b) **misses it**; cc-394, CI only: the same ENOENT (c287e919).
  - red: `fix1493-read-pass.test.ts` (pass 2): (a) **misses it**, (b) **misses it**; cc-394: not the push's cause (cc-389's script literals moved) (c287e919).
  - red: `job-registry-seed.test.ts` (pass 1): (a) **misses it**, (b) **misses it**; cc-394, pass 1: the seed found by the suffix _job_registry.sql, which file 1 also carries (c287e919).

## Pass 1 (M6)

| | |
|---|---|
| wall | 20.2 / 27.7 s with the clone; 26.8 s without it |
| cases | 2,116 tests, 2,096 pass, 20 skipped, 0 fail, 5 suites |
| files | 162 files, 41,401 lines |
| migration readers | 35 read migration text; 3 of the 35 name a live md5 |

**34 of its files open a database client.** They take no `CIVITICS_CLONE_TESTS` gate: they ran against the local Docker database because it was up. The pass-1 classifier labelled 64 cases `clone-live` in the migration readers alone.

**The 32 migration-reading files that name no live md5:**

| file | lines | migrations named (superseded / data-only) | lists the dir |
|---|---:|---|---|
| `__tests__/box-backoff-gate.test.ts` | 246 | 1 (1 / 0) |  |
| `__tests__/comment-kinds-drift.test.ts` | 282 | 1 (1 / 0) |  |
| `__tests__/cron-job-run-details-retention.test.ts` | 219 | 0 (0 / 0) | yes |
| `__tests__/cron-startup-burst-weight.test.ts` | 145 | 0 (0 / 0) | yes |
| `__tests__/cron-startup-streak-minutes.test.ts` | 139 | 0 (0 / 0) | yes |
| `__tests__/dispatcher-b1.test.ts` | 486 | 5 (3 / 1) | yes |
| `__tests__/dispatcher-by.test.ts` | 96 | 3 (0 / 3) | yes |
| `__tests__/dispatcher-e1.test.ts` | 152 | 3 (0 / 3) | yes |
| `__tests__/dispatcher-m1.test.ts` | 347 | 2 (2 / 0) | yes |
| `__tests__/dispatcher-v1.test.ts` | 110 | 2 (1 / 1) | yes |
| `__tests__/dispatcher.test.ts` | 265 | 1 (1 / 0) | yes |
| `__tests__/donor-party-full-rebuild.test.ts` | 416 | 1 (1 / 0) |  |
| `__tests__/ec-donation-edges-for-donors.test.ts` | 289 | 2 (1 / 0) |  |
| `__tests__/fix1291-reaper-heartbeat.test.ts` | 205 | 2 (1 / 0) | yes |
| `__tests__/fix1311-park-derived-layer.test.ts` | 192 | 1 (0 / 1) | yes |
| `__tests__/fix1312-park-vote-stats-refresh.test.ts` | 156 | 1 (0 / 1) | yes |
| `__tests__/homepage-stats-mv.test.ts` | 313 | 3 (3 / 0) |  |
| `__tests__/job-registry-seed.test.ts` | 196 | 3 (1 / 0) | yes |
| `__tests__/prod-op-gate.test.ts` | 350 | 0 (0 / 0) | yes |
| `__tests__/prod-session-claimant.test.ts` | 211 | 1 (0 / 0) |  |
| `__tests__/rollup-freshness-holds.test.ts` | 183 | 1 (1 / 0) | yes |
| `__tests__/rollup-industry-labels.test.ts` | 351 | 2 (1 / 0) |  |
| `__tests__/source-priority-drift.test.ts` | 160 | 1 (1 / 0) |  |
| `__tests__/weekly-size-tags-merge.test.ts` | 268 | 3 (3 / 0) | yes |
| `__tests__/work-mem-allowances.test.ts` | 828 | 17 (13 / 0) | yes |
| `lib/prod-session-holds.test.ts` | 151 | 1 (1 / 0) |  |
| `pipelines/congress/map-vote.test.ts` | 164 | 1 (1 / 0) |  |
| `pipelines/congress/promote-rpc-precedence.test.ts` | 452 | 2 (1 / 0) |  |
| `pipelines/congress/status-rank.test.ts` | 177 | 0 (0 / 0) | yes |
| `pipelines/tags/industry-overrides.test.ts` | 880 | 7 (1 / 4) |  |
| `pipelines/tags/pre-vote-timing-merge.test.ts` | 338 | 1 (1 / 0) |  |
| `pipelines/tags/size-tags-merge.test.ts` | 531 | 2 (2 / 0) | yes |

**Its ten largest files by lines:**

| file | lines | test( + it( | migrations named | created |
|---|---:|---:|---:|---|
| `scripts/receipts-format.test.ts` | 2054 | 131 | 0 | 2026-09-11 |
| `pipelines/fec-bulk/match-row.test.ts` | 918 | 42 | 0 | 2026-07-28 |
| `scripts/donor-party-bootstrap-runner.test.ts` | 912 | 61 | 0 | 2026-09-22 |
| `pipelines/tags/industry-overrides.test.ts` | 880 | 51 | 7 | 2026-07-27 |
| `__tests__/work-mem-allowances.test.ts` | 828 | 41 | 17 | 2026-10-08 |
| `scripts/merge-shared-id.test.ts` | 782 | 51 | 0 | 2026-09-15 |
| `pipelines/congress/person-links.test.ts` | 716 | 39 | 0 | 2026-11-29 |
| `scripts/remediation-manifest.test.ts` | 697 | 36 | 0 | 2026-09-07 |
| `lib/cancellation-census.test.ts` | 652 | 47 | 0 | 2026-09-18 |
| `lib/direct-pg-upsert.test.ts` | 550 | 28 | 0 | 2026-06-01 |

## Growth and upkeep

**Pass 2's cases, by the week each file was created** (seconds are today's mean walls). From 11-09 to 11-29, three weeks brought 26 files, 315 cases and 1,356 s, 81 % of pass 2's time.

| week created (Mon) | files | cases | seconds (mean) |
|---|---:|---:|---:|
| 2026-W37 (09-07) | 1 | 22 | 1 |
| 2026-W39 (09-21) | 1 | 18 | 1 |
| 2026-W43 (10-19) | 3 | 54 | 26 |
| 2026-W44 (10-26) | 11 | 125 | 10 |
| 2026-W45 (11-02) | 6 | 88 | 17 |
| 2026-W46 (11-09) | 3 | 49 | 405 |
| 2026-W47 (11-16) | 4 | 41 | 559 |
| 2026-W48 (11-23) | 19 | 225 | 392 |
| 2026-W49 (11-30) | 8 | 68 | 55 |
| 2026-W50 (12-07) | 7 | 58 | 206 |

**Commits after creation:**
- pass 1's files carry 230 later commits, and pass 2's 126;
- eight of the ten most-revised files are in pass 1.

| file | pass | commits after creation | created | lines |
|---|---:|---:|---|---:|
| `scripts/receipts-format.test.ts` | 1 | 30 | 2026-09-11 | 2054 |
| `scripts/donor-party-bootstrap-runner.test.ts` | 1 | 14 | 2026-09-22 | 912 |
| `__tests__/box-health-probe.test.ts` | 1 | 8 | 2026-09-23 | 520 |
| `__tests__/dispatcher-n2.test.ts` | 1 | 8 | 2026-10-22 | 417 |
| `__tests__/work-mem-allowances.test.ts` | 1 | 8 | 2026-10-08 | 828 |
| `lib/cancellation-census.test.ts` | 1 | 8 | 2026-09-18 | 652 |
| `__tests__/dispatcher-r16.test.ts` | 2 | 6 | 2026-11-10 | 777 |
| `__tests__/dispatcher-r17.test.ts` | 2 | 6 | 2026-11-17 | 520 |
| `__tests__/prod-op-gate.test.ts` | 1 | 6 | 2026-09-22 | 350 |
| `lib/prod-op-gate.test.ts` | 1 | 6 | 2026-09-22 | 438 |

## Findings for Craig (named, not filed)

1. **`ec-donation-edges-for-donors.test.ts` guards an old body** (pass 1, text, green).
   - Its drift check says `rebuild_ec_donation_edges_for_donors`'s aggregations are a copy of `rebuild_ec_donations_incr_window` as `20260819030000_fix1069` defines it.
   - `20261122000000_fix1441` replaced that function, so the check compares against a body prod no longer runs.
2. **FIX-1439 has no `done.log` row.** Its migration (`20261122001000_fix1439_ec_contracts_arm_merge.sql`) is on the tree, and its test is pass 2's second-slowest file.
3. **34 pass-1 files open a database client without the clone gate.** pass 1 runs concurrently, which is the FIX-1388 class the serial pass exists for.

## The gate (cc-402)

**Craig's ruling, 12-10 22:56 PST:** the eleven slow cases are gated. Each one runs when a push touches what it proves, and all eleven run weekly. Everything else runs as it did, and there is no archive rule. FIX-1501. No test was deleted, archived, re-ordered or rewritten. Each of the eight files gains one import and a `skip` on its slow case or cases.

**How it reads, with `CIVITICS_CLONE_TESTS=1`:**
- `CIVITICS_CLONE_PROOFS` unset or `auto`. The changed set is `git diff --name-only origin/main...HEAD`, plus the working tree's uncommitted and untracked files. A case runs when one of those files is among its **sources**, or when a file under `supabase/migrations/`, `supabase/held/` or `scripts/` names one of its **objects** as a whole word anywhere in its text, comments included. If git cannot answer (no `origin/main`, or a shallow clone), every gated case runs, and the run says why.
- `all` runs all eleven, and `none` runs none of them. A comma list of object names runs the cases that declare one of them.
- Without `CIVITICS_CLONE_TESTS` the gate is `false`. Each case then skips inside its body, as before and with the same reason, so CI's counts do not move.
- After pass 2 the runner prints one block: what ran and on what, what skipped, and the seconds the skipped cases took in cc-395's runs. It then prints the age of `<promptsDir>/suite/proofs-last-full.json`, with `FULL RUN DUE` when the file is absent or over 8 days old. A run under `all` with no failure writes that stamp.
- The timing mode lists any pass-2 case with an own time of 10 s or more and no declaration as "slow, ungated". It is a list, not a failure.
- The declarations are in `CLONE_PROOFS` in `packages/data/src/__tests__/lib/proof-gate.ts`. `proof-gate.test.ts` (pass 1, no database) holds each declaration to its test line, its sources on disk, and object names that a migration carries.

**How each declaration was read** (from the test's text and from the newest body of each routine it runs):
- **objects:** the routines the slow part re-applies or executes;
  - their callees one level down, named as calls or as quoted names (the crawl's `EXECUTE format(… %I …)` arms);
  - the tables written by the case's own SQL and by those bodies (temp tables left out).
- **sources:** the files the case re-applies or cuts statements from, the script it drives, and the lists it reads.

### The eleven and what each waits for

| s (cc-395) | key | case | objects | sources |
|---:|---|---|---|---|
| 282.2 | `fix1443 D4 (stats)` | `fix1443-conn-windows-upper-bound` · clone D4 (stats) | `rebuild_entity_connection_stats_window`, `entity_connection_stats_mv`, `entity_connections` | `20261122002000_fix1443_…`, `scripts/fix1443-revert-conn-windows-upper-bound.sql` |
| 274.5 | `fix1439 (f)` | `fix1439-ec-contracts-merge` · clone (f) | `rebuild_entity_connections_contracts`, `entity_connections`, `financial_relationships` | `20261122001000_fix1439_…`, `scripts/fix1439-revert-ec-contracts-arm.sql` |
| 226.1 | `contract-flow-stage` | `contract-flow-stage` · clone: the stage-derived SELECTs | `refresh_contract_flow_rollups`, `treemap_recipients_by_contracts_full`, `chord_contract_flows_full`, `primary_industry_tag`, `contract_flow_stage` | `20261116000000_fix1384_…` (the statements it cuts) |
| 225.6 | `fix1441 08-20 landing` | `fix1441-ec-donations-incr-merge` · clone: on the 08-20 landing | `rebuild_ec_donations_incr_window`, `entity_connections`, `pipeline_state`, `ec_donations_incr_dirty` | `20261122000000_fix1441_…`, `scripts/fix1441-revert-ec-donations-incr-window.sql` |
| 110.0 | `fix1409 _votes_full` | `fix1409-vote-edge-rule` · clone: `_votes_full()` is a merge | `rebuild_entity_connections_votes_full`, `vote_roll_class`, `watermark_horizon`, `entity_connections`, `pipeline_state` | `20261117000000_fix1409_…`, `pipelines/congress/passage-questions.json`, `pipelines/congress/bill-status.ts` (its expected set) |
| 95.1 | `fix1493 (a) M5` | `fix1493-crawl-unit-box` · clone (a) M5 | `run_entity_connections_rebuild`, its 23 callees (below), `data_sync_log`, `pipeline_state`, `financial_relationships` | `20261208002000_fix1493_1_…`, `20261203003000_fix1484_2_…` (the new and old copies) |
| 82.0 | `fix1493 (f) M4` | `fix1493-crawl-unit-box` · clone (f) M4 | `run_entity_connections_rebuild`, its 23 callees, `data_sync_log`, `pipeline_state` | the same two |
| 52.7 | `fix1416 D8` | `fix1416-nomination-rolls` · clone (D8) | `rebuild_entity_connections_votes_full`, `vote_roll_class`, `watermark_horizon`, `votes`, `entity_connections`, `pipeline_state`, `bill_details`, `proposals`, `external_source_refs`, `entity_tags`, `entity_search_index`, `enrichment_queue` | `packages/data/src/scripts/fix1416-nomination-rolls.ts` |
| 52.5 | `fix1409 incremental` | `fix1409-vote-edge-rule` · clone: the incremental arm | `rebuild_entity_connections_votes`, `rebuild_entity_connections_votes_full`, `vote_roll_class`, `watermark_horizon`, `entity_connections`, `pipeline_state`, `vote_edge_stale_pairs`, `votes` | as `_votes_full`, and `20261126006000_fix1422_…` (the arm's live definer) |
| 45.3 | `fix1443 D4 (search)` | `fix1443-conn-windows-upper-bound` · clone D4 (search) | `entity_search_conn_window` | as D4 (stats) |
| 10.4 | `fix1456 merge` | `fix1456-ec-cosponsors-merge` · clone: equal to the old body | `rebuild_entity_connections_cosponsors`, `entity_connections`, `proposal_cosponsors` | `20261126007000_fix1456_…`, `scripts/fix1456-revert-ec-cosponsors-arm.sql` |

**The crawl's 23 callees** (`run_entity_connections_rebuild`, as `20261208002000` and `20261203003000` both name them):
- `ec_arm_source_fingerprint`, `ec_crawl_gate`, `ec_crawl_record_unit`, `fec_bulk_interlock_state`, `fr_watermark_horizon`, `prod_session_state`;
- `rebuild_ec_donations_full_prepare`, `rebuild_ec_donations_full_window`, `rebuild_ec_donations_incr_close`, `rebuild_ec_donations_incr_prepare`, `rebuild_ec_donations_incr_window`;
- `rebuild_entity_connection_stats_window`;
- `rebuild_entity_connections_{appointments, contracts, cosponsors, external, gifts, holds, investigation, lobbying, oversight, votes, votes_full}`.

The seconds are cc-395's means and sum to 1,456.1 s.

**Not sources:** the test files. This run edits all eight, and a test file that triggered itself would run all eleven on this branch. A session that edits a gated case runs it with `CIVITICS_CLONE_PROOFS=<one of its objects>` (`docs/cc/PROMPT_TEMPLATE.md` §Verification).

### The measured runs (cc-402, 12-12, local clone)

The clone was at head `20261211002000` / 598, with `search_index_person_rows` absent (the person switch off). The search index was last rebuilt at 12-11 06:45Z (360,284 rows). Every run went through the timing mode, one tool call each, with only `cc-402.running` in the prompts folder. The cells read tests / pass / skipped / fail.

| run | at (Z) | pass 1 | pass 2 | wall | the gate |
|---|---|---|---|---|---|
| read 2: before any edit, clone, no flag (`b69cc866`) | 03:27:04–03:47:40 | 28.2 s · 2,126 / 2,106 / 20 / 0 | 1,205.9 s · 750 / 748 / 2 / 0 | 20 min 36 s | — |
| `auto` on this branch (`14286001`) | 03:51:00–03:54:55 | 21.2 s · 2,141 / 2,121 / 20 / 0 | **211.4 s** · 750 / 737 / 13 / 0 | **3 min 55 s** | 0 ran, 11 skipped; `FULL RUN DUE` (no stamp yet) |
| `all` | 03:55:15–04:16:09 | 21.9 s · 2,141 / 2,121 / 20 / 0 | 1,229.0 s · 750 / 748 / 2 / 0 | 20 min 54 s | 11 ran, 0 fail; stamp written |
| list `entity_connection_stats_mv,entity_search_conn_window` | 04:16:25–04:22:58 | 23.1 s · 2,141 / 2,121 / 20 / 0 | 367.9 s · 750 / 739 / 11 / 0 | 6 min 33 s | exactly fix1443's two ran |
| no clone variable | 04:27:16–04:28:38 | 22.5 s · 2,141 / 2,121 / 20 / 0 | 59.0 s · 730 / 498 / 232 / 0 | 1 min 22 s | no block, no gate entry (G9) |

- **Beside cc-395:**
  - **Clone runs:** cc-395's two clone runs averaged 28.3 min, and read 2 took 20.6 min on today's clone, with the same eleven cases slowest. Its pass 2 was 1,205.9 s against 1,672.8 s, and the eleven took 1,017 s of it.
  - **No-clone run:** cc-395's no-clone pass 2 was 728 / 496 / 232 / 0. The +2 are cc-401's two new text cases in `fix1317-canary-reads-registry`, and the skipped count is equal.
  - **Pass 1:** its +25 cases are cc-401's 10 and this run's `proof-gate.test.ts` (15).
- **The stamp** is `<promptsDir>/suite/proofs-last-full.json`:
  - `at` 2026-12-12T04:16:08.898Z, `head` `14286001`;
  - 11 of 11 ran, 0 failed;
  - counts 2,891 / 2,869 / 22 skipped / 0;
  - `wall_s` 1,250.9.
  - A clone run prints its age, and `FULL RUN DUE` again after 2026-12-20T04:16Z.
- **`rebuild_entity_connection_stats_window` alone is not fix1443's two.** That list runs D4 (stats) and fix1493's (a) and (f), because the crawl procedure calls the function. It does not run D4 (search), which declares only `entity_search_conn_window`. The list that names exactly fix1443's two is the one above.
- **"Slow, ungated" listed two cases once.** In the `auto` run, fix1493 (d) took 27.7 s and (e) took 11.7 s. They took 2.9 and 3.0 s in read 2, under 5 s in `all`, and 7.2 s and under 5 s in the list run. Each comes right after (a) M5, whose 70 s cycle reads the same windows first. When (a) skips, (d) pays the cold read. They are not gated: G2 changes no other case. The cost moves from (a) to (d); it is not added.
- **`fix1456 merge`** took 7.2 s and 6.8 s here, under 10 s. It stays gated, as the ruling named it.

### G5: what `auto` would have run for the last three pushes

The changed set for each row is the push's two migration files, read at its last commit. The same push's whole diff (its `scripts/` revert and read files included) gives the same rows. Seconds are cc-395's means. The other 52 cases of pass 2 always run: about 211 s today.

| push | `auto` runs | seconds | decided on | cc-395 Lead 5: (a) M4's object lists · (b) any name |
|---|---|---:|---|---|
| cc-388, FIX-1493 (`20261208002000`, `…3000`) | 9 of 11: all but `contract-flow-stage` and `fix1443 D4 (search)` | 1,184.7 | file 1 redefines `run_entity_connections_rebuild`, which names every arm, so every arm's proof runs | 10 files, 578 s · 49 files, 1,636 s |
| cc-391, FIX-1488 (`20261210001000`, `…2000`) | 11 of 11 | 1,456.1 | `pipeline_state` in file 1 (six cases); `entity_connection_stats_mv`, `entity_connections`, `primary_industry_tag` and `entity_search_conn_window` in file 2 | 5 files, 345 s · 42 files, 1,630 s |
| cc-394, FIX-1317 (`20261211001000`, `…2000`) | 2: fix1493 (a), (f) | 177.1 | `data_sync_log` in file 1 | 1 file, 12 s · 15 files, 64 s |

**Where the generosity comes from:**
- **The tables a case writes as setup** carry most of it: `pipeline_state` and `entity_connections`, which most pipeline migrations name.
- **Without `pipeline_state` and `data_sync_log`:** cc-388 is unchanged at 9 and 1,184.7 s, cc-391 drops to 9 and 1,279.0 s, and cc-394 to 0.
- **Without every written table:** cc-388 stays at 9 and 1,184.7 s, cc-391 drops to 2 and 271.4 s (`contract-flow-stage`, `fix1443 D4 (search)`), and cc-394 to 0.
- **The ruling:** G2 says "the tables it writes", so the declarations keep them. Narrowing them is Craig's call, and these are the numbers for it.

## The rule, narrowed (cc-406)

**Craig's ruling, 12-11 21:28 PST ("recs good"):** the gate reads a changed file without its comments or its function bodies, and a case names the `pipeline_state` rows it reads in place of the table. FIX-1502. The declarations' objects are unchanged but for the two tables, and no gated test file changed.

**The rule, in four lines:**
- **The text.** A changed file under `supabase/migrations/`, `supabase/held/` or `scripts/` is read as `gateText()`. Comments go first (`--` to the end of the line, and `/* … */`, nested). Then every dollar-quoted body goes, any tag and `$$` included, except a `DO` block's (`DO` is the last keyword before the tag, with or without `LANGUAGE <name>`). String literals stay.
- **What names a case.** A declared object or state key matches as a whole word in that text. So a `CREATE OR REPLACE` header, an `ALTER TABLE`, a top-level write or a `DO` block names it. A function body that calls a routine or reads a table does not, and neither does a comment.
- **State keys.** `pipeline_state` and `data_sync_log` left every `objects` list. Each case now lists the `pipeline_state` keys its slow part reads or writes, in `stateKeys`. `CIVITICS_CLONE_PROOFS=<key>` runs a case as an object name does.
- **Unchanged:** sources (read before names), the three modes, the list mode, the three dirs, the changed set, and "git cannot answer → every gated case runs".

**Each case's keys.** They come from the test's own SQL and from the bodies it runs, one callee down, at the line quoted:

| case | `stateKeys` | read from |
|---|---|---|
| `fix1441 08-20 landing` | `entity_connections_donations` | the test's `windows()` resets its windows; `rebuild_ec_donations_incr_window`'s `c_key` (`20261122000000`, lines 119, 131, 311–325) |
| `fix1409 _votes_full` | `entity_connections_votes` | `_votes_full()`'s watermark write (`20261117000000`, line 470) |
| `fix1409 incremental` | `entity_connections_votes` | the test sets the watermark; `rebuild_entity_connections_votes` reads and advances it (`20261126006000`, lines 164, 231, 303) |
| `fix1416 D8` | `entity_connections_votes` | through its merge, `_votes_full()`; the script and the test name no key |
| `fix1493 (a) M5`, `(f) M4` | the crawl's fourteen, below | |
| the other five | none | No body they run names `pipeline_state`. `contract-flow-stage` runs three statements cut from `20261116000000`, and the routine's `contract_flow_rollups_state` write (line 341) is not one of them. |

**The crawl's fourteen:**
- **`run_entity_connections_rebuild`** (`20261208002000`) reads or writes ten of them:
  - `ec_crawl` (lines 314, 459, 1076, 1634–1663);
  - `entity_connections_rebuild_cursor`, `entity_connections_rebuild_budget` and `entity_connections_rebuild_written`;
  - `entity_connection_stats_progress` and `entity_connections_window_inflight`;
  - `ec_arm_parked` and `ec_arm_source_fingerprints`;
  - `vacuum_request:ec-vacuum-analyze` (lines 1184, 1705) and `entity_connections_donations` (lines 577, 1638).
- **One callee down:**
  - `fec_bulk_run_state`, read by `fec_bulk_interlock_state`;
  - `prod_session`, read by `prod_session_state`;
  - `entity_connections_votes`, from the two vote arms;
  - the donations steps and `ec_arm_source_fingerprint` repeat keys already listed above.
  - `ec_crawl_gate` and `ec_crawl_record_unit` pass `ec_crawl` and the cursor key on to `crawl_gate`.
- **The test's own setup only:** `fe_crawl`, whose backoff `quiet()` clears.
- **Not declared:** `data_sync_log`'s pipeline `entity_connections_rebuild`. The case reads the rows it wrote itself, inside its own transaction. The old body and the new one read the same sensor history, and `quiet()` parks the backoff.

**G5 again: the same three pushes.** The changed set is the same six files. Each file was committed once, so the tree's text is the push's text. Seconds are cc-395's means.

| push | cc-402's rule | cc-406's rule | seconds | decided on |
|---|---|---|---:|---|
| cc-388, FIX-1493 (`20261208002000`, `…3000`) | 9 of 11, 1,184.7 s | 2: fix1493 (a), (f) | 177.1 | file 1 is a source of both |
| cc-391, FIX-1488 (`20261210001000`, `…2000`) | 11 of 11, 1,456.1 s | 1: `fix1416 D8` | 52.7 | `entity_search_index`, in file 1's `ALTER TABLE` |
| cc-394, FIX-1317 (`20261211001000`, `…2000`) | 2 of 11, 177.1 s | 0 | 0 | none |

- **Against Cowork's harness:** every row's cases and seconds are equal. The one difference is in "decided on". cc-388's two cases run on file 1 as a source, because sources are read before names. By name alone they would run on file 1's `CREATE OR REPLACE` header. By key alone they would run on file 2's `DO` block, which reads and updates the `ec_crawl` row. `proof-gate.test.ts` pins both.
- **cc-391's file 2** counts the `search_index_person_rows` row. No case declares that key, so nothing runs on it.
- **Where the rule and the reason for it (prompt H4) part, on these files.** None of the three changes a row.
  - `20261208002000`'s read-back `DO` block names `ec_crawl_record_unit` in a `pg_proc` read. That checks that the body did not move.
  - `20261208003000` names `prod_session` as a `job_registry` gate value (`'{prod_session}'::text[]`), not as the `pipeline_state` row. The same `DO` block rewrites `ec_crawl`.
  - `20261210002000` names `entity_search_index` in an `information_schema` read-back and in a `CREATE INDEX`. File 1's `ALTER TABLE` decides that row first.

**Measured (cc-406, 12-12, local clone).**
- The clone: head `20261212001000` / 599. The person switch is on (`{"enabled": true}`, cc-400), and the index holds 360,087 rows.
- Every run went through the timing mode, one tool call each. Only `cc-406.running` was in the folder.
- The cells read tests / pass / skipped / fail.

| run | at (Z) | pass 1 | pass 2 | wall | the gate |
|---|---|---|---|---|---|
| no clone variable, main (`56df40eb`) | 22:02:49–22:04:59 | 39.1 s · 2,141 / 2,121 / 20 / 0 | 89.8 s · 735 / 502 / 233 / 0 | 2 min 10 s | none (G9) |
| no clone variable, this branch (`8293849a`) | 22:05:13–22:07:23 | 38.1 s · 2,149 / 2,129 / 20 / 0 | 89.5 s · 735 / 502 / 233 / 0 | 2 min 10 s | none (G9) |
| `auto`, this branch (`c71ccb3d`), cold | 22:08:11–22:15:22 | 28.7 s · 2,149 / 2,129 / 20 / 0 | 398.6 s · 755 / 742 / 13 / 0 | 7 min 11 s | 0 ran, 11 skipped |
| `auto` again, warm | 22:16:08–22:20:28 | 29.9 s · 2,149 / 2,129 / 20 / 0 | 227.4 s · 755 / 742 / 13 / 0 | **4 min 20 s** | 0 ran, 11 skipped |

- **CI's shape is unchanged (H7).** Without the clone variable, pass 2 equals main's. Pass 1 is +8: this run's eight new `proof-gate.test.ts` cases.
- **Main moved since cc-402.** It was 2,141 / 730 then; the +5 pass-2 cases are other runs' work, and both clone runs count them.
- **The cold run's extra three minutes** are one file. `fix1493-crawl-unit-box` took 148.1 s, and its (d) alone took 119.6 s. Its "slow, ungated" list named (d), (e) (25.6 s), `fix1409`'s `vote_roll_class` (17.6 s) and `fix1422`'s 5,000 votes (11.2 s).
  - The same file, timed alone straight after, took 11.8 s, with (d) at 4.4 s.
  - The clone had sat idle since cc-400's runs, and (d) pays the cold read that (a) pays when it runs (cc-402's note above).
  - The warm run listed nothing as slow, ungated.
- **Beside cc-402's 3 min 55 s,** the warm run is 25 s longer. Pass 1 took +8.7 s and pass 2 +16.0 s, with five more pass-2 cases.
- **The stamp** read 0.8 days old, so there was no `FULL RUN DUE` and no `all` run.

**What the rule still misses (H6).** These are written down, not closed; the weekly full run is their net.
- **A callee two levels down.** `crawl_gate`, under `ec_crawl_gate`, is one.
- **A body that changes what it passes to an unchanged arm.** A changed caller is read only as a body.
- **A `--` or a `$tag$` inside a string literal.** The text reads the rest of that line as a comment, or the quote as a body.
