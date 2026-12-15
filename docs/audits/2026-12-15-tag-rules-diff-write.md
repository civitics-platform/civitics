# The nightly rule tagger writes only the rows that changed — the clone's proof (FIX-1517, cc-423)

**Run:** 2026-12-15 05:01–05:17Z, on the local clone (Docker, Postgres 17.6),
from the worktree `fix-cc-423`. No prod connection.
**Code proved:** `a41c2e3c`: the stale delete, the upsert with unchanged rows
skipped, and the counts, all reading an ANALYZEd temp table of the fresh keys.
It was `18f003e4` when it ran, before the rebase onto cc-421 and cc-424; no
file under `packages/data/src/pipelines` differs. It ran against `main`'s
`rules.ts` at `541e4eb5` (clear + insert).
**Files:** `scripts/fix1517-snapshot-scopes.sql`,
`scripts/fix1517-perturb-entity-tags.sql`, `scripts/fix1517-compare-snapshots.sql`,
`scripts/fix1517-table-counters.sql`. Each is run with
`node scripts/db-query.mjs --local --file <file>`.

## The answer

- **Equal to today's rebuild.** Today's tagger wrote snapshot 3. The table was
  then perturbed with 3,007 changes inside the three scopes, and the new tagger
  wrote snapshot 4. Each holds **101,740 rows**. `EXCEPT ALL` returns **0 rows
  in each direction**, on every column but `id` and `created_at`. No clock tag
  was needed as an excuse: the clone has none (0 `urgent` / `closing_soon` /
  `new` rows).
- **A second run writes nothing.** Run again at once, the new tagger deleted
  0, inserted 0 and updated 0. It reported 101,740 unchanged and 17 kept, and
  `pg_stat_user_tables`' `n_tup_ins` / `n_tup_upd` / `n_tup_del` /
  `n_dead_tup` moved by 0.
- **What it saves.** Over an unchanged set, today's path deletes and
  re-inserts **101,740** rows. That leaves 101,740 dead tuples and about
  611–682 MiB of WAL, and takes the visibility map from 100.0 % to 89.9–90.2 %
  all-visible. The new path writes **0** rows, leaves the map at **100.0 %**,
  and writes 5.6–42 MiB of WAL, all of it row locks (below). Over the
  perturbed set it wrote exactly the 3,017 rows that had moved.
- **Faster, not slower.** The write phases took 4.2 s (proposals 0.7,
  financial 3.0, officials 0.5) against at least 15.6 s for today's upserts
  alone (1.6 / 13.3 / 0.7; today's clears were not timed). The run walls were
  18.9–21.7 s against 36.9 s.

## The six steps (final code)

Counter deltas are `pg_stat_user_tables` for `public.entity_tags`, read before
and after each step with `fix1517-table-counters.sql`. WAL is
`pg_wal_lsn_diff` of `pg_current_wal_lsn()` across the step; it is the
cluster's, and the clone ran nothing else that wrote. The map is
`relallvisible / relpages` after an `ANALYZE`, taken after the counters
because ANALYZE re-estimates `n_dead_tup`.

| step | what | wall s (time / tag_rules row) | write phases s (prop / fin / off) | ins | upd | del | dead tuples | WAL | map after |
|---|---|---|---|---:|---:|---:|---:|---|---|
| 0 | `VACUUM (ANALYZE)` | | | | | | → 21 | | 100.0 % (83,328 / 83,343) |
| 1 | today's tagger (`541e4eb5`) | 39.5 / 36.9 | 1.6 / 13.3 / 0.7 (upserts; clears untimed) | **+101,740** | 0 | **+101,740** | **+101,740** | **611.5 MiB** | **89.9 %** (77,188 / 85,828) |
| — | snapshot 3 | | | | | | | | |
| 2 | perturb (3,007 changes) | | | +993 | +1,014 | +1,000 | +2,014 | | |
| 3 | the new tagger | 21.1 / 18.9 | 0.7 / 3.0 / 0.5 | **+1,010** | **+1,004** | **+1,003** | +1,974 | 7.5 MiB | |
| — | snapshot 4; compare 3 vs 4: **0 + 0 rows** | | | | | | | | |
| 5 | the new tagger again, at once | 23.4 / 21.7 | 0.7 / 2.9 / 0.5 | **0** | **0** | **0** | **0** | 31.6 MiB | |
| 6a | `VACUUM (ANALYZE)` | | | | | | → 0 | | 100.0 % (85,927 / 85,927) |
| 6b | the new tagger on the clean map | 23.6 / 21.6 | 0.6 / 3.1 / 0.4 | 0 | 0 | 0 | 0 | 5.6 MiB | **100.0 %** (85,927 / 85,927) |

The first run's 39.5 s is on a warm cache. The same step in the first pass
(below), cold, took 144.7 s; `get_financial_entity_naics` is most of a cold
run (92.4 s), and the tagger's write is not.

### Step 3's counts: the `tag_rules` row and the identity

The run's `data_sync_log` row closed `complete`. `rows_inserted` is
**101,757** (rows processed; unchanged meaning), `rows_updated` 0,
`rows_failed` 0. Its `metadata`:

| tagger | processed | written_inserted | written_updated | unchanged | kept | sum of four | deleted_stale |
|---|---:|---:|---:|---:|---:|---:|---:|
| proposals | 17,065 | 334 | 336 | 16,395 | 0 | 17,065 | 334 |
| financial_entities | 74,954 | 343 | 334 | 74,260 | 17 | 74,954 | 343 |
| officials | 9,738 | 333 | 334 | 9,071 | 0 | 9,738 | 326 |
| total | 101,757 | 1,010 | 1,004 | 99,726 | 17 | 101,757 | 1,003 |

`written_inserted + written_updated + unchanged + kept` equals rows processed
for each tagger and in total. Each column also traces back to the perturbation:

- **inserted** = the 1,000 rows deleted (334 / 333 / 333), plus the 10
  financial keys whose provenance was flipped. Each flipped row is deleted and
  then inserted with the fresh provenance.
- **updated** = the 1,004 rows whose `metadata` or `display_label` was changed
  (336 / 334 / 334).
- **deleted_stale** = the 993 bogus rows (334 / 333 / 326), plus the 10
  flipped rows (all financial).
- The table's own counters agree: **ins +1,010, upd +1,004, del +1,003.**

Step 5's row: processed 101,757; deleted_stale 0, written_inserted 0,
written_updated 0, unchanged 101,740, kept 17.

### The perturbation (`fix1517-perturb-entity-tags.sql`)

Rows are picked by `md5(id)` order within each `entity_type`, from disjoint
ranges, so no row is perturbed twice:

| kind | proposal | official | financial_entity |
|---|---:|---:|---:|
| deleted | 334 | 333 | 333 |
| `metadata` changed (a key added) | 168 | 167 | 167 |
| `display_label` changed (a suffix) | 168 | 167 | 167 |
| inserted, tag `fix1517_perturb`, generated_by `rule` | 334 | 326 | 333 |
| rule → curated (industry) | | | 5 |
| curated → rule (industry) | | | 5 |

Seven official inserts collided with a key already planted on the same
entity and category, and the script's `ON CONFLICT DO NOTHING` skipped them:
326 of 333 landed in this pass, 328 in the first.

## Where the new path's time goes (financial entities, 74,954 rows)

From `pg_stat_statements` on the clone, per call:

| statement | ms |
|---|---:|
| stage the keys: `INSERT INTO pg_temp.tag_rules_fresh … unnest(…)` | 73–128 |
| `ANALYZE pg_temp.tag_rules_fresh` | ≤ 81 |
| the stale delete (Hash Anti Join over the scope's bitmap scan on `entity_tags_fe_industry_content`) | 95–105 |
| the upsert: 19 chunks of 4,000, each row an `ON CONFLICT` probe | ≈ 2,200 (by difference) |
| the counts (one unique-key probe a fresh row) | 374–548 |

## The first pass: `unnest` in place, superseded

The first pass ran the same steps on `421eb6d9`, which read the fresh keys
through `unnest(…)` inside the delete and the count. It was equal as well:
snapshots 1 and 2 matched, 0 + 0 rows. The second run wrote 0 / 0 / 0, and
on the clean map the run left 100.0 % (83,343 / 83,343).

Two of its plans were bad:

| statement | plan with `unnest` | time | plan from the ANALYZEd temp table | time |
|---|---|---:|---|---:|
| officials' stale delete (9,738) | Merge Anti Join on `tag_category` alone, 26,375,517 row pairs removed by the join filter | 4,295 ms | Hash Anti Join | 29 ms |
| financial count (74,937) | Hash Join hashing all 3,654,075 rows of `entity_tags`, 8 batches, 83,343 heap buffers | 5,155 ms | `LATERAL … LIMIT 1` probe a row (a plain join from the temp table still seq-scanned the table: 1,920 ms) | 569 ms |

**The cause.** The planner has no statistics for `unnest`. The scope's
constants (`entity_type = 'official' AND generated_by = 'rule'`) pass through
the anti-join's equalities onto the `unnest` side, where each estimates
0.5 %, so the planner expected about 1 fresh row. D2 allowed a temp table
"if `unnest` is measurably worse on the clone". It was, so the code stages the
keys (`a41c2e3c`).

| first pass | wall s (time / row) | write phases s (prop / fin / off) | ins | upd | del | WAL | map after |
|---|---|---|---:|---:|---:|---|---|
| today's tagger (cold) | 144.7 / 141.3 | 6.3 / 22.8 / 1.0 (upserts) | +101,740 | 0 | +101,750 | 682.1 MiB | 100.0 → 90.2 % |
| new, perturbed (3,009 changes) | 117.0 / 113.7 | 0.9 / 10.7 / 3.0 | +1,010 | +1,004 | +1,005 | 8.3 MiB | |
| new, again | 33.8 / 31.3 | 0.8 / 8.9 / 2.8 | 0 | 0 | 0 | (a snapshot inside) | |
| new, on the clean map | 37.9 / 35.5 | 0.9 / 12.8 / 2.8 | 0 | 0 | 0 | 41.8 MiB | 100.0 → 100.0 % |

Today's first-pass run deleted 10 more rows than it inserted (101,750 /
101,740). The clone's official rule rows dated from 12-09's run (9,748), and
tonight's set held 9,738.

## What a run with nothing to write still writes: row locks

`ON CONFLICT … DO UPDATE … WHERE` locks the conflicting row before it
evaluates the `WHERE`. So every unchanged row is locked: a lock record in the
WAL, plus a full-page image on a page's first touch after a checkpoint. That
is the 5.6–41.8 MiB of WAL a no-write run left above. The amount depends on
where the checkpoint fell: 5.6 MiB right after a vacuum had already touched
the pages, 31.6–41.8 MiB otherwise.

A lock leaves no dead tuple and clears a page's all-**frozen** bit, not its
all-visible bit (`heap_lock_tuple`). The canary's `vm_degraded` reads
all-visible, and the map stayed at 100.0 %.

Filtering unchanged rows out before the `INSERT` would avoid the locks. That
means comparing them against the table from the staged keys, with every
written column staged. It is not done here: D3 named `skipUnchangedRows`.

## What will write each night on prod

- **Sitting members' tenure tags are updated every night.** The tenure tag's
  `metadata.through` is the run's UTC day for a sitting member. On the clone,
  694 of 1,095 tenure rows carry today's date.
- **Proposals with a comment window are updated as it counts down.** The
  `urgent` / `closing_soon` tag's `metadata.days_until_close` changes as the
  window counts down, and a `new` tag ages out after 7 days. The clone holds
  none of these; prod does.
- **Everything else is written only when its inputs moved.** That covers donor
  rollups, NAICS, overrides and vote stats.

The first nightly on this code is the measurement (FIX-1517's `owed` line in
cc-423's report).

## The clone as left

- **Scratch table:** `public.scratch_fix1517_snap` (snapshots 1–4, 101,740
  rows each) was dropped after the last step, about 05:18Z.
- **The perturbed rows:** the step-3 runs put every one back. Snapshot
  equality shows it, and each later run reported 0 stale deleted, 0
  inserted and 0 updated.
- **`entity_tags` after the last run:** vacuumed at 05:16:57Z and analyzed at
  05:17:36Z, with 85,927 pages, 100.0 % all-visible and 0 dead tuples.
- **`data_sync_log`:** 8 `tag_rules` rows from 05:01–05:17Z, all `complete`.
