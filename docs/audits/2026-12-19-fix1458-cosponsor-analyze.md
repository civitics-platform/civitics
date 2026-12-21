# FIX-1458 — does the cosponsor arm's trailing ANALYZE change any reader's plan? Measured on the clone (cc-446, 2026-12-19)

**Under A4 as written, the outcome is KEEP. But the rule cannot see the write.**
At N = 1, three judged plans differ between s1 (no ANALYZE) and s2 (one
ANALYZE). At N = 2,600 two differ, and at N = 25,000 one. Two ANALYZEs in a
row with **no write between** also change 3 and 2 judged plans. A write with
no ANALYZE changes **0 of 121** at every size. Twelve ANALYZEs of the base
state give the plans each reader takes on a re-sample alone. Against that, no
reader takes a new plan after any of the three writes. Only the fill (state
F: ~96,100 rows into a type the statistics hold at 3,899) moves four readers
off the base's plans, and in every case the scans and indexes stay the same.
What changes is the order of the two BitmapAnd children, or which side of the
hash join is built. So the literal rule reads KEEP. The same rule applied to
the differences the writes cause reads **FLOOR at 25,000** (only F differs).
By access path the reading is **REMOVE**. Per the STOP row "A4 — KEEP",
nothing is built. FIX-1458's closure is Craig's.

Code only. The local clone only, every case inside one rolled-back
transaction. No prod connection, no push, no migration. The file is
`scripts/fix1458-measure-analyze.sql`, run as
`node scripts/db-query.mjs --local --call --timeout 50min --file scripts/fix1458-measure-analyze.sql`.
This audit is run 4 of it (02:41:54 → 02:42:58Z 12-20). Runs 2 and 3 are
under §Reproducibility.

**Ruled REMOVE by Craig (12-20 16:49 PST), built and held by cc-449:** `supabase/held/fix1458_1_ec_cosponsors_arm_no_analyze.sql` (`675d2a68…` → `93655201…`), its revert `scripts/fix1458-revert-ec-cosponsors-analyze.sql`, and `docs/OPERATIONS.md` §The crawl's pace for the push.

## How it was measured

- **The arm without its ANALYZE.** The live body
  (`675d2a6836402c235107e0f8a1686ae8`) with the four-line block cut out,
  compiled into `pg_temp` (`26f4de89…`). The merge is the live merge.
- **The states,** in one transaction:
  - C0 is the clone as it stands.
  - **F-s1:** plant 96,101 `proposal_cosponsors` rows, so the set is 100,000:
    the 537 active `congress_gov` officials × `bill_details` proposals, six
    to a bill, the unique key respected. Then merge them with no ANALYZE.
  - **P1–P3:** `ANALYZE VERBOSE`, three times. P1b is P1 EXPLAINed twice,
    the stability check.
  - **P-r4…r12:** nine more ANALYZEs. P1–P3 and P-r4…r12 are P's re-sample
    set of 12.
  - **N1, N2600, N25000:** plant n more rows, merge (s1), ANALYZE (s2), then
    nine more ANALYZEs. s2 and those nine are N's set of 10.
  - The sizes run on top of each other: a `ROLLBACK TO SAVEPOINT` would erase
    the plans recorded inside it. Each s1 therefore starts on a fresh ANALYZE.
- **The comparison.** Every reader is `EXPLAIN`ed (no ANALYZE) in every
  state. Its shape is the tree's node types, join and aggregate strategy,
  index names, relations, scan direction and child order. Costs and row
  estimates are printed, never compared.
- **The form.** A statement with parameters is planned custom and generic.
  It is judged on what its caller sends:
  - generic for a non-inlined SQL function (PG 17's `functions.c` plans it
    without its arguments);
  - custom for a PostgREST statement and for plpgsql run once per fresh
    crawl backend;
  - both for `find_entity_path`'s loop.
- **The GUCs, as each caller has them:**
  - **The crawl:** `postgres`'s role row plus `run_entity_connections_rebuild`'s
    `SET`, i.e. work_mem 64MB, parallel 0, hash_mem_multiplier 1.
  - **PostgREST:** `authenticator`'s row, i.e. parallel 0 and multiplier 1,
    with the server's work_mem. The clone's config sets none, so that is 4MB.
  - **A SQL function's own `SET` clauses** are added from its `proconfig`.
- **N1 is a control.** One row in 7 M cannot move a statistic, so any shape
  that is new at N1 belongs to the re-sample.

## The readers (A2): 75 statements, 121 reader-forms

| A2 item | statements | what |
|---|---:|---|
| 1. the arm's own merge | 3 | the DELETE, UPDATE and INSERT of `20261126007000`:135/149/170, with `_ec_cosponsors_set` built as the arm builds it |
| 2. the stats pass | 1 | `rebuild_entity_connection_stats_window` (`20261122002000`:107), its whole statement: the four `UNION ALL` reads, the upsert and the two orphan deletes |
| 3. the type counts | 2 | `get_connection_type_counts()` reads `public.connection_type_counts` and **not** `entity_connections` (`20260524100000`:24). `refresh_connection_type_counts()`'s exact `GROUP BY` fallback (`20261108002000`:93). The *value* reader is below. |
| 4. the request path | 37 | `api/graph/connections` C1–C12 (`route.ts`:288–732; C2, the official page's `IN (oversight, appointment, co_sponsorship, revolving_door, contract_award)` read, at three foci), the agency graph, staffing, individual donors, leadership tenure, group G1–G4, search Q1–Q2, snapshot N1–N4, sunburst B1–B2, and the RPCs R1–R7 from the app |
| 5. every other statement that filters or groups by `connection_type` | 32 | the other arms' deletes and the contracts merge, the votes arm's delete, the donation full window, incremental window ×3 and donors repair, agency staffing ×2, the group donor rollup, the two orphan sweeps, `promote_candidate_to_elected` ×4, reject/unpromote, the stats arm's fingerprint, `get_connection_counts`, `get_quality_counts`, `entity_search_conn_window` |

Each is listed with its file and line in §Appendix C (R5). These were read
but not EXPLAINed:

- **`rebuild_entity_connections_votes_full`'s four statements.** Their input
  is a set built from every vote, and only a full rebuild (the votes
  watermark absent) calls them.
- **`refresh_platform_counts`' `entity_connections` row.** It reads
  `reltuples`, not rows.
- **`investigation_citation_target_exists`.** It reads by primary key.

The votes arm's INSERT reads `votes`, not `entity_connections`.

## M1 — the plans

| comparison | what it is | judged forms that differ | any form |
|---|---|---:|---:|
| stable | P1 against P1b, the same state twice | 0 | 0 |
| F | the fill unanalyzed (F-s1) against P1 | 6 | 7 |
| noise12 / noise23 | P1 → P2 / P2 → P3, no write between | 3 / 2 | 4 / 2 |
| **N1** | N1-s1 → N1-s2 (A4's pair) | **3** | 4 |
| **N2600** | N2600-s1 → s2 | **2** | 3 |
| **N25000** | N25000-s1 → s2 | **1** | 1 |
| w1 / w2600 / w25000 | the write alone: the last analyzed state → s1 | 0 / 0 / 0 | 0 / 0 / 0 |

**The re-sample test (R3c).** A shape counts as NEW when P's twelve ANALYZEs
never produced it:

| reader | P's shapes | F | N1 | N2600 | N25000 |
|---|---:|---|---|---|---|
| arm:delete (judged) | 1 | **NEW** | in | in | in |
| arm:update (judged) | 1 | **NEW** | in | in | in |
| arm:insert (judged) | 2 | **NEW** | in | in | in |
| staffing: dirty agencies (judged custom) | 1 | **NEW** | in | in | in |
| req:R6 `get_cohort_top_donors` (custom; judged generic) | 1 | in | NEW 1/10 | NEW 1/10 | in |
| C3 investigation, C11 top-10 from, the oversight delete, promote ×3 | 2 each | in | in | in | in |

The other 109 reader-forms take one shape in F-s1 and in all 45 re-sampled
states.

**What differs, read from the plans (§Appendix B):**

- **F, the arm's three statements and the staffing read.** These have the same
  nodes, the same indexes and the same hash join. Only the order inside the
  `BitmapAnd` swaps (`entity_connections_type` first or
  `entity_connections_evidence_source` first), and for the INSERT, which side
  is hashed. The fill moves the `co_sponsorship` estimate from 5,825 rows to
  105,123. The staffing read's `derived_at` window has the same nodes, with
  the `BitmapAnd` children swapped.
- **N1 / N2600 / N25000.**
  - **The arm's INSERT** swaps `Hash Anti Join` (the set outer) and
    `Hash Right Anti Join` (the edges outer), at an estimated 18,855 against
    19,026. It does the same between P1, P2 and P3 with no write.
  - **C3** (`evidence_source = 'investigation'`, one edge on the clone) and
    **C11** (the top-10 officials' edges) move between an Index Scan and a
    Bitmap scan. They move in noise12 or noise23 too.
  - **R6's custom form** (not the form it is judged on) takes a shape at N1
    that P's twelve never did. A one-row write cannot cause that, so twelve
    re-samples do not exhaust the noise. This is the floor the larger sizes
    were read against, and none exceeds it.
- **The official page's `co_sponsorship` read (C2),** at the heaviest member,
  a median member and a cosponsored bill, takes one shape in every state:
  `Limit → Sort → Bitmap Heap Scan (BitmapOr of from_id / to_id)`. So does
  the stats window (generic, its `UNION ALL` of Index Only Scans). So does
  every other request-path reader's judged form except C3 and C11, whose
  two shapes are both in P's set.

**A4's last line.** No reader is unstable between two EXPLAINs of one state
(stable 0 / 121). The instability A4 did not foresee is between two ANALYZEs.
ANALYZE samples 30,000 of 329,008 pages at random, so a reader on the edge
between two plans flips on a re-sample whether or not anything was written.

## The value reader the plans miss: `refresh_connection_type_counts()`

FIX-1376's body publishes `most_common_freqs × reltuples` for each type. The
`co_sponsorship` count on the dashboard is therefore a reading of the last
ANALYZE. The daily `platform-counts-daily` (03:53Z) calls it. What it would
publish, over each set's ANALYZEs (R1b):

| set | ANALYZEs | true | min | mean | max | spread, % of true |
|---|---:|---:|---:|---:|---:|---:|
| P | 12 | 100,000 | 92,438 | 103,231 | 114,152 | 21.7 |
| N1 | 11 | 100,001 | 89,686 | 101,398 | 115,234 | 25.5 |
| N2600 | 11 | 102,601 | 85,123 | 98,660 | 107,153 | 21.5 |
| N25000 | 11 | 127,601 | 115,673 | 127,712 | 144,974 | 23.0 |

A walker run's 2,600 rows (2.6 %) sit inside one ANALYZE's ±11 %. Ten runs'
25,000 (25 %) do not. Without the trailing ANALYZE the published count would
trail a large write until the next ANALYZE of any kind (§M2). For the fill,
that is `ec-vacuum-analyze`'s daily floor at the latest, because 96,101 sits
under autovacuum's line.

## M2 — what would have analyzed anyway

| merge | writes (ins / upd / del) | `n_mod_since_analyze` would be | autovacuum's analyze line (50 + 0.02 × reltuples) | % of the line |
|---|---|---:|---:|---:|
| F (the fill) | 96,101 / 0 / 0 | 96,101 | 139,856 | 68.7 |
| N1 | 1 / 0 / 0 | 1 | 141,895 | 0.0 |
| N2600 | 2,600 / 0 / 0 | 2,600 | 142,024 | 1.8 |
| N25000 | 25,000 / 0 / 0 | 25,000 | 143,005 | 17.5 |

The reloptions set `autovacuum_analyze_scale_factor = 0.02` and no
threshold (default 50). On prod, from the tree and the reports on `main`:

- **`ec-vacuum-analyze`:**
  - runs `VACUUM (ANALYZE)` on `dead_tuples > 60% of trigger + floor 24 hours`;
  - **once a day** on its floor (11-27 → 11-30 at 14:33–14:37Z, 8.8–18.4 s,
    OPERATIONS §"Three days on prod (cc-348)"; 12-13 13:25–13:27Z, cc-408);
  - and **on the crawl's request** when a cycle writes 10,000 rows or more
    (12-14 10:41Z, 118.3 s, cc-419).
- **The other arms' trailing ANALYZEs** run only when an arm is not gated.
  - cc-419's pass (12-14) gated all eight but votes and cosponsors.
  - cc-408's (12-13) ran oversight (22.37 s) and external (1,224.23 s).
  - The contracts arm has been gated in 47 of 47 units since 11-25 (cc-422).
  - So on a quiet cycle the cosponsor arm's ANALYZE is often the only one.
- **On prod the cosponsor unit** ran 47.6 s over a set of 103,810 on 12-14
  and wrote 1 / 0 / 0 (cc-419). One inserted row, so it analyzed. How much
  of the 47.6 s the ANALYZE took is on no report.

## M3 — the ANALYZE's own cost

`ANALYZE VERBOSE public.entity_connections` on the clone. Blocks are
`pg_stat_get_xact_blocks_fetched / _hit` deltas, because PG 17.6's manual
`ANALYZE VERBOSE` prints no buffer lines:

| run | state | seconds | pages sampled | blocks fetched | of them hit | read |
|---|---|---:|---|---:|---:|---:|
| a1 | P | 1.372 | 30,000 of 329,008 | 30,011 | 246 | 29,765 |
| a2 | P | 0.383 | 30,000 of 329,008 | 30,011 | 276 | 29,735 |
| a3 | P | 0.389 | 30,000 of 329,008 | 30,011 | 299 | 29,712 |
| a4 | after the 25,000-row merge | 0.322 | 30,000 of 329,008 | 30,011 | 295 | 29,716 |

- **All 45 ANALYZEs of the run:** median 0.333 s (plain) and 0.386 s
  (VERBOSE), max 2.898 s, 30,011 blocks each, ~29,500 of them outside
  shared_buffers (128 MB on the clone).
- **Each ANALYZE reads ~230 MB of heap pages, sampled across the table.** On
  this clone they come from the OS cache. cc-328 measured 3.58–4.23 s on the
  same clone on 11-26, so the seconds depend on how warm that cache is; the
  block count does not change.
- **The merges themselves (no ANALYZE):** F 5.93 s, N1 0.39 s, N2600 0.51 s,
  N25000 1.47 s.
- **Prod's figure is unread.** Prod is IO-bound where this clone is warm, so
  these seconds are a floor. `pg_stat_statements`' row for
  `ANALYZE public.entity_connections` is prod's own answer (see the report's
  "For the push").

## A9 — the other seven arms (counted, not changed)

| arm | md5 on the clone | its ANALYZE | shape | edges on the clone | last prod record on `main` |
|---|---|---|---|---:|---|
| appointments | `31bf9d28…` | unconditional | scoped delete + insert | 0 | gated in cc-408's and cc-419's passes |
| contracts | `cfbbd4d1…` | unconditional | merge (FIX-1439) | 188,234 | 11-18 15:17Z, 219,185 rows in 419.0 s (FIX-1439); 47 of 47 units gated since 11-25 (cc-422) |
| external | `aa1f9f3a…` | unconditional | delete by `evidence_source` + insert `ON CONFLICT DO NOTHING` | 573,705 | 12-13 05:09Z, 580,639 rows in 1,224.23 s (cc-408); gated 12-14 |
| gifts | `9cbbb198…` | unconditional | scoped delete + insert | 0 | gated in both passes |
| holds | `3a7e0a7a…` | unconditional | scoped delete + insert | 0 | gated in both passes |
| lobbying | `7d927435…` | unconditional | scoped delete + insert | 0 | gated in both passes |
| oversight | `242eb525…` | unconditional | scoped delete + insert | 0 | 12-13 05:01Z, 22.37 s (cc-408); gated 12-14 |

Whether M1's answer carries, one reading each, for Craig:

- **Contracts.** It is a merge like the cosponsor arm, but its ANALYZE has no
  condition, so a cycle that writes 0 / 0 / 0 still analyzes the whole table.
  M1's answer covers its small writes. FIX-1456's D3 condition alone would
  remove the zero-write ANALYZE. It is not moved here (FIX-1439 holds open
  receipts).
- **External.** Each run rewrites its whole scope: ~580 K deletes and inserts,
  8 times autovacuum's line. Autovacuum would analyze after the commit anyway,
  so the trailing ANALYZE only brings that forward by its naptime. A write
  this size was not measured here, and it is the unit under Saturday's swap
  peak.
- **Appointments, gifts, holds, lobbying, oversight.** On the clone each
  deletes and inserts zero rows and then analyzes 7 M. Their prod sizes are
  not on `main`. M1 says nothing about a whole-type rewrite, but an empty one
  needs no ANALYZE.

## A10 — the clone before and after

| | before (02:35:19Z) | after (02:46:05Z) |
|---|---|---|
| the arm's md5 | `675d2a6836402c235107e0f8a1686ae8` | `675d2a6836402c235107e0f8a1686ae8` |
| `pg_statistic` (md5 of the table's rows) | `1ec0be59…` (15 rows) | `1ec0be59…` (15 rows) |
| rows: `entity_connections` / `co_sponsorship` / `proposal_cosponsors` | 7,004,626 / 3,899 / 3,906 | 7,004,626 / 3,899 / 3,906 |
| `reltuples` / `relpages` | 7,017,565 / 329,008 | 7,020,471 / 329,008 |
| `relallvisible` | 315,736 | **329,008** |
| `n_dead_tup` | 37,429 | **0** |
| `last_analyze` / `analyze_count` | 02:27:41Z / 12 | **02:46:05Z / 118** |
| `last_autovacuum` | — | **02:44:11Z** (`autovacuum_count` 1) |

**What did not roll back, and why.**

- **The stamps, `reltuples` and `relallvisible`.** ANALYZE writes
  `relpages` / `reltuples` / `relallvisible` in place, and reports
  `last_analyze`, `analyze_count` and the live/dead estimates to the
  cumulative stats at once, even inside a transaction that rolls back. The
  prompt's "an ANALYZE inside a rolled-back transaction leaves no statistics
  behind" holds for `pg_statistic` only. The two baseline suite runs before
  this audit did the same (21:44:13Z / 8 → 02:27:41Z / 12, `reltuples`
  6,976,988 → 7,017,565, `pg_statistic` unchanged).
- **The autovacuum.** Four full rolled-back runs (1–4; the dry run stopped
  before the merge) left ~124 K aborted tuples each in existing pages. That
  crossed the vacuum line (0.05). The autovacuum that followed (02:44:11Z, after run 4) set every page
  all-visible and extrapolated `reltuples` to 8,319,776.
- **What was put back.** One more ANALYZE inside a rolled-back transaction
  re-estimated `reltuples` (7,020,471) and left `pg_statistic` as it was.
- **Not put back:** the stamps and the visibility map. The map is now truer
  than before. Nothing in this run can return the stamps.

## Reproducibility

Run 1 stopped at its last result query (a `round()` on a double). Runs 2, 3
and 4 differ only in the results the file prints.

- **Run 2** (no re-sample sets): the literal pairs differed in 1 / 4 / 4
  judged forms at N1 / N2600 / N25000; noise12 1 and noise23 3.
- **Run 3** (12 / 10 re-samples): 1 / 0 / 2 against noise 2 / 3.
  - R3c: F NEW for the same four readers.
  - At N1 and N25000: NEW 1/10 for `promote` to-dupes and move-to_id and R6
    custom, one in ten each.
  - C3 custom and generic: NEW 1/10 at N25000 only. This is the one NEW in
    any run that has no twin at N1. It is a third shape of a reader that
    already flips between two shapes on a re-sample, and run 4 did not
    reproduce it.

In every run the KEEP pair at N1 is a reader that also flips with no write.
The writes alone (w) changed 0 plans in runs 2 and 4. Run 3's w pairs
compared across nine re-samples (fixed for run 4), so they measure nothing.

## What a build would be, if Craig rules FLOOR or REMOVE

It would be the same file A7 names, built on `675d2a68…`:

- **FLOOR:** the condition becomes
  `v_deleted + v_updated + v_inserted >= c_analyze_floor`, with
  `c_analyze_floor CONSTANT bigint := 25000` and one comment line: "FIX-1458:
  only the fill moved a plan on the clone (cc-446)."
- **REMOVE:** the four lines go.

The measurement file's guard refuses any body but `675d2a68…`. It measures
the body as it stands, before any build.

---

The rest of this file is run 4's output, verbatim.

## Appendix A — R3, the shape matrix (one line per reader-form)

```text
== R3 the shape matrix (= equal, ≠ differs; * the judged form)
 grp |                             id                             |   form    |                                      comparisons
-----+------------------------------------------------------------+-----------+---------------------------------------------------------------------------------------
 1   | arm:delete                                                 | plain *   | stable =  F ≠  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 1   | arm:update                                                 | plain *   | stable =  F ≠  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 1   | arm:insert                                                 | plain *   | stable =  F ≠  noise12 ≠  noise23 ≠  N1 ≠  N2600 =  N25000 ≠  w1 =  w2600 =  w25000 =
 2   | stats:window                                               | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 2   | stats:window                                               | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 3   | type counts: get_connection_type_counts                    | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C1 votes (official page)                               | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C1 votes (official page)                               | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 oversight types incl co_sponsorship (official page) | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 oversight types incl co_sponsorship (official page) | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 at a cosponsored bill                               | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 at a cosponsored bill                               | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 at a median member                                  | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C2 at a median member                                  | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C3 investigation                                       | custom *  | stable =  F ≠  noise12 ≠  noise23 =  N1 ≠  N2600 ≠  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C3 investigation                                       | generic   | stable =  F ≠  noise12 ≠  noise23 =  N1 ≠  N2600 ≠  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C4 donation                                            | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C4 donation                                            | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C5 opposition                                          | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C5 opposition                                          | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C6 depth-2 from                                        | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C6 depth-2 from                                        | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C7 depth-2 to                                          | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C7 depth-2 to                                          | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C8 estimated count                                     | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C9 fallback from_type official                         | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C10 fallback to_type official                          | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C11 top-10 from                                        | custom *  | stable =  F ≠  noise12 =  noise23 ≠  N1 ≠  N2600 ≠  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C11 top-10 from                                        | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C12 top-10 to                                          | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:C12 top-10 to                                          | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:A1 agency graph                                        | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:A1 agency graph                                        | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:S1 agency staffing fallback                            | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:S1 agency staffing fallback                            | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:D1 individual donors                                   | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:D1 individual donors                                   | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:T1 leadership tenure                                   | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:T1 leadership tenure                                   | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G1/G3 group donations                                  | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G1/G3 group donations                                  | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G2 group oversight                                     | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G2 group oversight                                     | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G4 group contracts                                     | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:G4 group contracts                                     | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:Q1 search from                                         | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:Q1 search from                                         | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:Q2 search to                                           | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:Q2 search to                                           | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N1 snapshot force, focused                             | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N1 snapshot force, focused                             | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N1 snapshot force, table-wide                          | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N2 snapshot depth-2 from                               | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N2 snapshot depth-2 from                               | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N3 snapshot depth-2 to                                 | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N3 snapshot depth-2 to                                 | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N4 snapshot sunburst                                   | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:N4 snapshot sunburst                                   | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:B1 sunburst votes ring                                 | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:B1 sunburst votes ring                                 | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:B2 sunburst connection_types ring                      | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:B2 sunburst connection_types ring                      | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R3 find_entity_path first hop (side a)                 | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R3 find_entity_path first hop (side a)                 | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R1 get_top_connected_officials                         | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R1 get_top_connected_officials                         | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R2 get_group_connections                               | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R2 get_group_connections                               | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R4 check_senate_reference_cohort                       | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R4 check_senate_reference_cohort                       | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R5 official_is_content_bearing                         | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R5 official_is_content_bearing                         | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R6 get_cohort_top_donors                               | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R6 get_cohort_top_donors                               | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R7 get_agency_page_live                                | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 4   | req:R7 get_agency_page_live                                | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:appointments delete                                    | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:gifts delete                                           | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:holds delete                                           | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:lobbying delete                                        | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:oversight delete                                       | plain *   | stable =  F =  noise12 ≠  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:external delete                                        | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:investigation delete                                   | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations_full delete                                  | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations (legacy) delete                              | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:contracts delete                                       | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:contracts update                                       | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:contracts insert                                       | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:votes delete                                           | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations full window delete                           | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations full window delete                           | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations incr window delete                           | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations incr window delete                           | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations incr window update                           | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | arm:donations incr window insert                           | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | repair:donors delete                                       | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | repair:donors delete                                       | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | staffing:rebuild agencies                                  | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | staffing:rebuild agencies                                  | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | staffing:dirty agencies                                    | custom *  | stable =  F ≠  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | staffing:dirty agencies                                    | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | group donor rollup base                                    | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | reconcile donation edge orphans                            | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | reconcile stats orphans                                    | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: delete from-dupes                                 | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: delete from-dupes                                 | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: move from_id                                      | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: move from_id                                      | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: delete to-dupes                                   | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: delete to-dupes                                   | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: move to_id                                        | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | promote: move to_id                                        | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | reject/unpromote evidence edge                             | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | reject/unpromote evidence edge                             | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | stats arm fingerprint                                      | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 3   | connection type counts: exact fallback                     | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | get_connection_counts (no app caller)                      | custom *  | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | get_connection_counts (no app caller)                      | generic   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | get_quality_counts (no app caller)                         | plain *   | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | search index: entity_search_conn_window                    | generic * | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
 5   | search index: entity_search_conn_window                    | custom    | stable =  F =  noise12 =  noise23 =  N1 =  N2600 =  N25000 =  w1 =  w2600 =  w25000 =
(121 rows)
```

## Appendix A2 — R3b, R3c, R3d

```text
== R3b the count of differing pairs per comparison (judged forms / all forms)
 o  |    k    | judged_differ | any_form_differ | pairs
----+---------+---------------+-----------------+-------
  1 | stable  |             0 |               0 |   121
  2 | F       |             6 |               7 |   121
  3 | noise12 |             3 |               4 |   121
  4 | noise23 |             2 |               2 |   121
  5 | N1      |             3 |               4 |   121
  6 | N2600   |             2 |               3 |   121
  7 | N25000  |             1 |               1 |   121
  8 | w1      |             0 |               0 |   121
  9 | w2600   |             0 |               0 |   121
 10 | w25000  |             0 |               0 |   121
(10 rows)
SELECT 45
== R3c the re-sample test: shapes after the write that P's twelve ANALYZEs never produce (* judged form)
 grp |              id              |   form   | p_shapes |                 after_write
-----+------------------------------+----------+----------+----------------------------------------------
 1   | arm:delete                   | plain *  |        1 | F NEW  N1 in  N2600 in  N25000 in
 1   | arm:update                   | plain *  |        1 | F NEW  N1 in  N2600 in  N25000 in
 1   | arm:insert                   | plain *  |        2 | F NEW  N1 in  N2600 in  N25000 in
 4   | req:C3 investigation         | custom * |        2 | F in  N1 in  N2600 in  N25000 in
 4   | req:C3 investigation         | generic  |        2 | F in  N1 in  N2600 in  N25000 in
 4   | req:C11 top-10 from          | custom * |        2 | F in  N1 in  N2600 in  N25000 in
 4   | req:R6 get_cohort_top_donors | custom   |        1 | F in  N1 NEW 1/10  N2600 NEW 1/10  N25000 in
 5   | arm:oversight delete         | plain *  |        2 | F in  N1 in  N2600 in  N25000 in
 5   | staffing:dirty agencies      | custom * |        1 | F NEW  N1 in  N2600 in  N25000 in
 5   | promote: delete from-dupes   | custom * |        2 | F in  N1 in  N2600 in  N25000 in
 5   | promote: delete to-dupes     | custom * |        2 | F in  N1 in  N2600 in  N25000 in
 5   | promote: move to_id          | custom * |        2 | F in  N1 in  N2600 in  N25000 in
(12 rows)
== R3d the readers whose every set is one shape and whose writes add none (count)
 one_shape_everywhere | reader_forms
----------------------+--------------
                  112 |          121
(1 row)
```

## Appendix B — R4, every differing pair and each NEW shape, plans in full

```text
== R4 every differing pair of A4's comparisons, and each NEW shape beside P's, plans in full
### F · arm:delete · plain
--- F-s1
Aggregate  (cost=3902.86..3902.87 rows=1 width=8)
  CTE gone
    ->  Delete on entity_connections ec  (cost=212.61..3902.75 rows=5 width=12)
          ->  Hash Right Anti Join  (cost=212.61..3902.75 rows=5 width=12)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=56)
                ->  Hash  (cost=212.51..212.51 rows=5 width=66)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=192.49..212.51 rows=5 width=66)
                            Recheck Cond: ((connection_type = 'co_sponsorship'::connection_type) AND (evidence_source = 'cosponsorship'::text))
                            ->  BitmapAnd  (cost=192.49..192.49 rows=5 width=0)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
  ->  CTE Scan on gone  (cost=0.00..0.10 rows=5 width=0)
--- P1
Aggregate  (cost=13077.74..13077.75 rows=1 width=8)
  CTE gone
    ->  Delete on entity_connections ec  (cost=9306.20..13042.82 rows=1552 width=12)
          ->  Hash Right Anti Join  (cost=9306.20..13042.82 rows=1552 width=12)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=56)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=65)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=65)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on gone  (cost=0.00..31.04 rows=1552 width=0)
### F · arm:insert · plain
--- F-s1
Aggregate  (cost=7652.61..7652.62 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=212.61..5402.61 rows=100000 width=204)
          ->  Hash Anti Join  (cost=212.61..5402.61 rows=100000 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
                ->  Hash  (cost=212.51..212.51 rows=5 width=60)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=192.49..212.51 rows=5 width=60)
                            Recheck Cond: ((connection_type = 'co_sponsorship'::connection_type) AND (evidence_source = 'cosponsorship'::text))
                            ->  BitmapAnd  (cost=192.49..192.49 rows=5 width=0)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
  ->  CTE Scan on added  (cost=0.00..2000.00 rows=100000 width=0)
--- P1
Aggregate  (cost=18236.55..18236.56 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=9306.20..15990.89 rows=99807 width=204)
          ->  Hash Anti Join  (cost=9306.20..15990.89 rows=99807 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=59)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=59)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..1996.14 rows=99807 width=0)
### noise12 · arm:insert · plain
--- P1
Aggregate  (cost=18236.55..18236.56 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=9306.20..15990.89 rows=99807 width=204)
          ->  Hash Anti Join  (cost=9306.20..15990.89 rows=99807 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=59)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=59)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..1996.14 rows=99807 width=0)
--- P2
Aggregate  (cost=19861.36..19861.37 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=8236.86..17617.01 rows=99749 width=204)
          ->  Hash Right Anti Join  (cost=8236.86..17617.01 rows=99749 width=204)
                Hash Cond: ((ec.from_type = s.from_type) AND (ec.from_id = s.from_id) AND (ec.to_type = s.to_type) AND (ec.to_id = s.to_id))
                ->  Bitmap Heap Scan on entity_connections ec  (cost=3596.86..10280.83 rows=1765 width=59)
                      Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                      ->  BitmapAnd  (cost=3596.86..3596.86 rows=1765 width=0)
                            ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1783.86 rows=111924 width=0)
                                  Index Cond: (evidence_source = 'cosponsorship'::text)
                            ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1811.86 rows=111924 width=0)
                                  Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                ->  Hash  (cost=2640.00..2640.00 rows=100000 width=100)
                      ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
  ->  CTE Scan on added  (cost=0.00..1994.98 rows=99749 width=0)
### noise23 · arm:insert · plain
--- P2
Aggregate  (cost=19861.36..19861.37 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=8236.86..17617.01 rows=99749 width=204)
          ->  Hash Right Anti Join  (cost=8236.86..17617.01 rows=99749 width=204)
                Hash Cond: ((ec.from_type = s.from_type) AND (ec.from_id = s.from_id) AND (ec.to_type = s.to_type) AND (ec.to_id = s.to_id))
                ->  Bitmap Heap Scan on entity_connections ec  (cost=3596.86..10280.83 rows=1765 width=59)
                      Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                      ->  BitmapAnd  (cost=3596.86..3596.86 rows=1765 width=0)
                            ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1783.86 rows=111924 width=0)
                                  Index Cond: (evidence_source = 'cosponsorship'::text)
                            ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1811.86 rows=111924 width=0)
                                  Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                ->  Hash  (cost=2640.00..2640.00 rows=100000 width=100)
                      ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
  ->  CTE Scan on added  (cost=0.00..1994.98 rows=99749 width=0)
--- P3
Aggregate  (cost=17212.32..17212.33 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=8658.10..14965.88 rows=99842 width=204)
          ->  Hash Anti Join  (cost=8658.10..14965.88 rows=99842 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
                ->  Hash  (cost=8629.74..8629.74 rows=1418 width=58)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3226.86..8629.74 rows=1418 width=58)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3226.86..3226.86 rows=1418 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1600.95 rows=100336 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1624.95 rows=100336 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..1996.84 rows=99842 width=0)
### N1 · arm:insert · plain
--- N1-s1
Aggregate  (cost=18855.17..18855.18 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=9752.13..16609.71 rows=99798 width=204)
          ->  Hash Anti Join  (cost=9752.13..16609.71 rows=99798 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.01 rows=100001 width=100)
                ->  Hash  (cost=9719.21..9719.21 rows=1646 width=59)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3474.52..9719.21 rows=1646 width=59)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3474.52..3474.52 rows=1646 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1722.72 rows=108039 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1750.72 rows=108039 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..1995.96 rows=99798 width=0)
--- N1-s2
Aggregate  (cost=19026.18..19026.19 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=8092.06..16781.13 rows=99780 width=204)
          ->  Hash Right Anti Join  (cost=8092.06..16781.13 rows=99780 width=204)
                Hash Cond: ((ec.from_type = s.from_type) AND (ec.from_id = s.from_id) AND (ec.to_type = s.to_type) AND (ec.to_id = s.to_id))
                ->  Bitmap Heap Scan on entity_connections ec  (cost=3452.03..9619.06 rows=1625 width=58)
                      Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                      ->  BitmapAnd  (cost=3452.03..3452.03 rows=1625 width=0)
                            ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1711.48 rows=107607 width=0)
                                  Index Cond: (evidence_source = 'cosponsorship'::text)
                            ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1739.48 rows=107607 width=0)
                                  Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                ->  Hash  (cost=2640.01..2640.01 rows=100001 width=100)
                      ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.01 rows=100001 width=100)
  ->  CTE Scan on added  (cost=0.00..1995.60 rows=99780 width=0)
### N25000 · arm:insert · plain
--- N25000-s1
Aggregate  (cost=18154.46..18154.47 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=7901.48..15286.16 rows=127480 width=204)
          ->  Hash Anti Join  (cost=7901.48..15286.16 rows=127480 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..3368.01 rows=127601 width=100)
                ->  Hash  (cost=7876.20..7876.20 rows=1264 width=59)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3043.72..7876.20 rows=1264 width=59)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3043.72..3043.72 rows=1264 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1509.42 rows=95065 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1533.42 rows=95065 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..2549.60 rows=127480 width=0)
--- N25000-s2
Aggregate  (cost=27759.39..27759.40 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=10353.06..24901.39 rows=127022 width=204)
          ->  Hash Right Anti Join  (cost=10353.06..24901.39 rows=127022 width=204)
                Hash Cond: ((ec.from_type = s.from_type) AND (ec.from_id = s.from_id) AND (ec.to_type = s.to_type) AND (ec.to_id = s.to_id))
                ->  Bitmap Heap Scan on entity_connections ec  (cost=4433.03..14442.48 rows=2683 width=59)
                      Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                      ->  BitmapAnd  (cost=4433.03..4433.03 rows=2683 width=0)
                            ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..2197.72 rows=138305 width=0)
                                  Index Cond: (evidence_source = 'cosponsorship'::text)
                            ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..2233.72 rows=138305 width=0)
                                  Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                ->  Hash  (cost=3368.01..3368.01 rows=127601 width=100)
                      ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..3368.01 rows=127601 width=100)
  ->  CTE Scan on added  (cost=0.00..2540.44 rows=127022 width=0)
### noise12 · arm:oversight delete · plain
--- P1
Delete on entity_connections  (cost=0.43..7.67 rows=0 width=0)
  ->  Index Scan using entity_connections_type on entity_connections  (cost=0.43..7.67 rows=1 width=6)
        Index Cond: (connection_type = 'oversight'::connection_type)
        Filter: (evidence_source = 'agency_oversight'::text)
--- P2
Delete on entity_connections  (cost=0.43..6.72 rows=0 width=0)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..6.72 rows=1 width=6)
        Index Cond: (evidence_source = 'agency_oversight'::text)
        Filter: (connection_type = 'oversight'::connection_type)
### F · arm:update · plain
--- F-s1
Aggregate  (cost=3902.63..3902.64 rows=1 width=8)
  CTE changed
    ->  Update on entity_connections ec  (cost=212.61..3902.61 rows=1 width=70)
          ->  Hash Join  (cost=212.61..3902.61 rows=1 width=70)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                Join Filter: ((ec.strength IS DISTINCT FROM s.strength) OR (ec.occurred_at IS DISTINCT FROM s.occurred_at) OR (ec.evidence_count IS DISTINCT FROM s.evidence_count) OR (ec.evidence_ids IS DISTINCT FROM s.evidence_ids))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=106)
                ->  Hash  (cost=212.51..212.51 rows=5 width=119)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=192.49..212.51 rows=5 width=119)
                            Recheck Cond: ((connection_type = 'co_sponsorship'::connection_type) AND (evidence_source = 'cosponsorship'::text))
                            ->  BitmapAnd  (cost=192.49..192.49 rows=5 width=0)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..96.12 rows=5825 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
  ->  CTE Scan on changed  (cost=0.00..0.02 rows=1 width=0)
--- P1
Aggregate  (cost=12996.22..12996.23 rows=1 width=8)
  CTE changed
    ->  Update on entity_connections ec  (cost=9306.20..12996.20 rows=1 width=70)
          ->  Hash Join  (cost=9306.20..12996.20 rows=1 width=70)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                Join Filter: ((ec.strength IS DISTINCT FROM s.strength) OR (ec.occurred_at IS DISTINCT FROM s.occurred_at) OR (ec.evidence_count IS DISTINCT FROM s.evidence_count) OR (ec.evidence_ids IS DISTINCT FROM s.evidence_ids))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=106)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=118)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=118)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on changed  (cost=0.00..0.02 rows=1 width=0)
### F · req:C11 top-10 from · custom
--- F-s1
Limit  (cost=50685.63..50688.13 rows=1000 width=180)
  ->  Sort  (cost=50685.63..50721.18 rows=14220 width=180)
        Sort Key: id
        ->  Bitmap Heap Scan on entity_connections  (cost=439.80..49905.96 rows=14220 width=180)
              Recheck Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
              ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..436.22 rows=14916 width=0)
                    Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
--- P1
Limit  (cost=21506.85..21509.35 rows=1000 width=179)
  ->  Sort  (cost=21506.85..21520.90 rows=5618 width=179)
        Sort Key: id
        ->  Index Scan using entity_connections_from_id_connection_type on entity_connections  (cost=0.43..21198.83 rows=5618 width=179)
              Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
### noise23 · req:C11 top-10 from · custom
--- P2
Limit  (cost=20676.94..20679.44 rows=1000 width=179)
  ->  Sort  (cost=20676.94..20690.37 rows=5371 width=179)
        Sort Key: id
        ->  Index Scan using entity_connections_from_id_connection_type on entity_connections  (cost=0.43..20382.46 rows=5371 width=179)
              Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
--- P3
Limit  (cost=33918.78..33921.28 rows=1000 width=178)
  ->  Sort  (cost=33918.78..33941.63 rows=9139 width=178)
        Sort Key: id
        ->  Bitmap Heap Scan on entity_connections  (cost=278.41..33417.70 rows=9139 width=178)
              Recheck Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
              ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..276.10 rows=9565 width=0)
                    Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
### N1 · req:C11 top-10 from · custom
--- N1-s1
Limit  (cost=19722.60..19725.10 rows=1000 width=179)
  ->  Sort  (cost=19722.60..19735.41 rows=5126 width=179)
        Sort Key: id
        ->  Index Scan using entity_connections_from_id_connection_type on entity_connections  (cost=0.43..19441.54 rows=5126 width=179)
              Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
--- N1-s2
Limit  (cost=42888.20..42890.70 rows=1000 width=178)
  ->  Sort  (cost=42888.20..42917.79 rows=11833 width=178)
        Sort Key: id
        ->  Bitmap Heap Scan on entity_connections  (cost=340.23..42239.41 rows=11833 width=178)
              Recheck Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
              ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..337.25 rows=12386 width=0)
                    Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
### N2600 · req:C11 top-10 from · custom
--- N2600-s1
Limit  (cost=10483.95..10486.45 rows=1000 width=179)
  ->  Sort  (cost=10483.95..10490.78 rows=2730 width=179)
        Sort Key: id
        ->  Index Scan using entity_connections_from_id_connection_type on entity_connections  (cost=0.43..10334.27 rows=2730 width=179)
              Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
--- N2600-s2
Limit  (cost=31652.05..31654.55 rows=1000 width=179)
  ->  Sort  (cost=31652.05..31673.19 rows=8457 width=179)
        Sort Key: id
        ->  Bitmap Heap Scan on entity_connections  (cost=272.99..31188.36 rows=8457 width=179)
              Recheck Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
              Filter: ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text)))
              ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..270.85 rows=8866 width=0)
                    Index Cond: (from_id = ANY ('{ca610f24-c365-4a9a-8415-6bdb581e9e14,cb978fa2-77e9-46d7-b937-ef897fae7817,8d75e15a-9963-4ad3-b6db-a6162b65849d,9e8936a0-82e8-4c5a-b0a8-b1585306027e,e07587df-5a7e-4888-8090-842d03f04dd2,99f998b0-b940-4900-8669-c7a0eb08ec03,50c9a915-4a01-48f0-932a-6e49196349e1,737cb828-f289-4dda-9508-792e366c5a26,e3489960-7d46-4e26-a7a0-f733ec7543ba,4a6a87b3-6a51-4c10-8b8a-87461629fef4}'::uuid[]))
### F · req:C3 investigation · custom
--- F-s1
Limit  (cost=0.43..8.46 rows=1 width=180)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=180)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid))
--- P1
Limit  (cost=23.50..27.52 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=23.50..27.52 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)))
        ->  BitmapAnd  (cost=23.50..23.50 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=17.04..17.04 rows=557 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.05 rows=83 width=0)
                          Index Cond: (from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..11.99 rows=474 width=0)
                          Index Cond: (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
### noise12 · req:C3 investigation · custom
--- P1
Limit  (cost=23.50..27.52 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=23.50..27.52 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)))
        ->  BitmapAnd  (cost=23.50..23.50 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=17.04..17.04 rows=557 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.05 rows=83 width=0)
                          Index Cond: (from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..11.99 rows=474 width=0)
                          Index Cond: (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
--- P2
Limit  (cost=0.43..6.72 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..6.72 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid))
### N1 · req:C3 investigation · custom
--- N1-s1
Limit  (cost=0.43..8.46 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid))
--- N1-s2
Limit  (cost=23.52..27.54 rows=1 width=178)
  ->  Bitmap Heap Scan on entity_connections  (cost=23.52..27.54 rows=1 width=178)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)))
        ->  BitmapAnd  (cost=23.52..23.52 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.22 rows=238 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=17.05..17.05 rows=558 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.07 rows=85 width=0)
                          Index Cond: (from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..11.98 rows=473 width=0)
                          Index Cond: (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
### N2600 · req:C3 investigation · custom
--- N2600-s1
Limit  (cost=0.43..8.46 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid))
--- N2600-s2
Limit  (cost=23.53..27.55 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=23.53..27.55 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) OR (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)))
        ->  BitmapAnd  (cost=23.53..23.53 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=17.07..17.07 rows=561 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.05 rows=82 width=0)
                          Index Cond: (from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..12.02 rows=479 width=0)
                          Index Cond: (to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid)
### F · req:C3 investigation · generic
--- F-s1
Limit  (cost=0.43..8.46 rows=1 width=180)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=180)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = $1) OR (to_id = $1))
--- P1
Limit  (cost=25.17..29.19 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=25.17..29.19 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = $1) OR (to_id = $1)))
        ->  BitmapAnd  (cost=25.17..25.17 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=18.71..18.71 rows=779 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.09 rows=88 width=0)
                          Index Cond: (from_id = $1)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..13.62 rows=691 width=0)
                          Index Cond: (to_id = $1)
### noise12 · req:C3 investigation · generic
--- P1
Limit  (cost=25.17..29.19 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=25.17..29.19 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = $1) OR (to_id = $1)))
        ->  BitmapAnd  (cost=25.17..25.17 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=18.71..18.71 rows=779 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.09 rows=88 width=0)
                          Index Cond: (from_id = $1)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..13.62 rows=691 width=0)
                          Index Cond: (to_id = $1)
--- P2
Limit  (cost=0.43..6.72 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..6.72 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = $1) OR (to_id = $1))
### N1 · req:C3 investigation · generic
--- N1-s1
Limit  (cost=0.43..8.46 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = $1) OR (to_id = $1))
--- N1-s2
Limit  (cost=25.15..29.17 rows=1 width=178)
  ->  Bitmap Heap Scan on entity_connections  (cost=25.15..29.17 rows=1 width=178)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = $1) OR (to_id = $1)))
        ->  BitmapAnd  (cost=25.15..25.15 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.22 rows=238 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=18.69..18.69 rows=776 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.11 rows=90 width=0)
                          Index Cond: (from_id = $1)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..13.58 rows=686 width=0)
                          Index Cond: (to_id = $1)
### N2600 · req:C3 investigation · generic
--- N2600-s1
Limit  (cost=0.43..8.46 rows=1 width=179)
  ->  Index Scan using entity_connections_evidence_source on entity_connections  (cost=0.43..8.46 rows=1 width=179)
        Index Cond: (evidence_source = 'investigation'::text)
        Filter: ((from_id = $1) OR (to_id = $1))
--- N2600-s2
Limit  (cost=25.18..29.20 rows=1 width=179)
  ->  Bitmap Heap Scan on entity_connections  (cost=25.18..29.20 rows=1 width=179)
        Recheck Cond: ((evidence_source = 'investigation'::text) AND ((from_id = $1) OR (to_id = $1)))
        ->  BitmapAnd  (cost=25.18..25.18 rows=1 width=0)
              ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..6.21 rows=237 width=0)
                    Index Cond: (evidence_source = 'investigation'::text)
              ->  BitmapOr  (cost=18.72..18.72 rows=780 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..5.08 rows=87 width=0)
                          Index Cond: (from_id = $1)
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..13.64 rows=694 width=0)
                          Index Cond: (to_id = $1)
### F · staffing:dirty agencies · custom
--- F-s1
Aggregate  (cost=136.87..136.88 rows=1 width=32)
  ->  Sort  (cost=136.86..136.87 rows=1 width=16)
        Sort Key: to_id
        ->  Bitmap Heap Scan on entity_connections ec  (cost=132.83..136.85 rows=1 width=16)
              Recheck Cond: ((derived_at > '2026-12-19 02:41:55.051437+00'::timestamp with time zone) AND (derived_at <= '2026-12-20 02:41:55.051437+00'::timestamp with time zone) AND (to_type = 'agency'::text))
              Filter: (connection_type = 'appointment'::connection_type)
              ->  BitmapAnd  (cost=132.83..132.83 rows=1 width=0)
                    ->  Bitmap Index Scan on entity_connections_derived_at  (cost=0.00..4.84 rows=41 width=0)
                          Index Cond: ((derived_at > '2026-12-19 02:41:55.051437+00'::timestamp with time zone) AND (derived_at <= '2026-12-20 02:41:55.051437+00'::timestamp with time zone))
                    ->  Bitmap Index Scan on entity_connections_to  (cost=0.00..127.74 rows=6291 width=0)
                          Index Cond: (to_type = 'agency'::text)
--- P1
Aggregate  (cost=2389.20..2389.21 rows=1 width=32)
  ->  Sort  (cost=2389.17..2389.19 rows=6 width=16)
        Sort Key: to_id
        ->  Bitmap Heap Scan on entity_connections ec  (cost=1889.97..2389.09 rows=6 width=16)
              Recheck Cond: ((to_type = 'agency'::text) AND (derived_at > '2026-12-19 02:41:55.051437+00'::timestamp with time zone) AND (derived_at <= '2026-12-20 02:41:55.051437+00'::timestamp with time zone))
              Filter: (connection_type = 'appointment'::connection_type)
              ->  BitmapAnd  (cost=1889.97..1889.97 rows=126 width=0)
                    ->  Bitmap Index Scan on entity_connections_to  (cost=0.00..180.19 rows=9017 width=0)
                          Index Cond: (to_type = 'agency'::text)
                    ->  Bitmap Index Scan on entity_connections_derived_at  (cost=0.00..1709.53 rows=99710 width=0)
                          Index Cond: ((derived_at > '2026-12-19 02:41:55.051437+00'::timestamp with time zone) AND (derived_at <= '2026-12-20 02:41:55.051437+00'::timestamp with time zone))
### NEW in N1 · req:R6 get_cohort_top_donors · custom (first at N1-r7)
Result  (cost=41229.70..41229.71 rows=1 width=32)
  CTE inst
    ->  Merge Join  (cost=17424.08..41109.73 rows=1378 width=55)
          Merge Cond: (ec.from_id = fe.id)
          ->  GroupAggregate  (cost=17423.66..18065.31 rows=22053 width=28)
                Group Key: ec.from_id
                ->  Sort  (cost=17423.66..17487.59 rows=25572 width=24)
                      Sort Key: ec.from_id
                      ->  Index Only Scan using entity_connections_donation_to_official_idx on entity_connections ec  (cost=0.56..15551.50 rows=25572 width=24)
                            Index Cond: (to_id = ANY ('{c6195aa4-2d75-4e12-8c1d-f844a3d0f3a8,4acb4354-50cd-4084-8940-53a2237f16b8,442e7a70-f213-4643-bbc8-22881516a7f1,41ba4cf5-8011-46e7-92cb-b17d2e4a38a4,6d871965-c58b-4472-b05b-826a4f30f9ea,838ab3f3-760f-4e65-9f3a-08bb474a8692,c1db8f77-f5fe-477b-91c9-616ef912f8fd,41414b83-d889-4bf5-b769-a4cf46498a4b,48d00a31-e153-4503-9e8a-5519739fb8e5,543cdfb3-bcbb-422c-a789-b6502a770cf0,4713fea2-48e5-4aca-b33d-e2fc5fd3bf08,b7a5d478-7d3a-4f07-bc08-22afd56b071f,df7b7d78-1a73-4a20-a2f7-ff5dea800bda,b7741259-ffea-4c27-b23d-891e1a6ace25,847f3e43-391b-4962-9389-33c56a9379f2,a82935e7-bb8f-4860-a186-c8ea46250e4e,a060ecc9-08eb-4d29-8c53-f787d7cc94ba,64c31391-3064-4ac4-9e2a-0de4e3000e76,f29bbd4e-944f-4840-adbd-16a4706a3c02,4f9c372a-f214-4d51-b287-815244a9f1f7,d0ac116d-2f62-4dd3-8589-53e4756882bc,b7dca556-1290-48b5-9ab6-45ad1a80171d,bbc34e0b-65ec-426e-9c62-853eb20d42b1,39f3c4e6-b7b2-4b63-a7eb-39b2e6488794,0ab4c5ec-0dd0-453e-9d32-b7f6a72cc54b,22a4b727-05b3-4cf5-9a56-c28be63c8254,3f20419e-a77f-4b27-9671-4805c74416da,38af3cc3-7068-4341-a6ee-2db1ed046d5e,817dd7ae-b68f-4b52-8756-acf236541174,58d9c2cc-6331-440b-9d0b-5a8aeb968db6,5c0f123b-92b9-40ff-9145-5bc8f5e2c4d0,b507141a-2bc8-4a8e-84fc-8fbef8a86f81,77f2b4c7-d1d0-4f44-bef9-2b5158385d5e,45498fc7-1b0c-4f16-b700-476b01792f83,320149cf-feb8-4cdd-acc4-e9c7c5a82297,903b82c7-aa29-4920-963c-911407a8e5fc,8f4e4de5-d4f9-44d5-946e-2e24ba44f94e,73dc0acf-c8a3-48e3-a7ae-f6071962cb4a,5527a121-a0f5-4bd4-b536-8103b7127d56,3ec127b3-b8be-401e-ab92-c3e90c40a7b7,380c47ba-e2b2-4008-8847-1c405343ffc2,b6711b52-e68a-4dc9-94e9-0b4183adfe98,26876d52-5b98-4352-a560-361048d95cdc,d51b47ea-28ee-4df7-a494-6b4fda22fa27,4621cde4-07ef-4bbe-b0c2-0af4f4ecaedc,cf1e6414-2ce8-445d-a9a9-562658b46676,e4b7de2c-2537-433a-911e-02fbf99ab6ba,0e8eb264-c9cd-4346-85f1-03fd88377e6e,e1824501-eb21-4c20-8596-b8a86b543ccd,b8f492a2-47cc-4101-820e-a727de36bedb}'::uuid[]))
          ->  Index Only Scan using financial_entities_nonindividual_id on financial_entities fe  (cost=0.42..22400.09 rows=230170 width=43)
                Filter: (COALESCE(display_name, ''::text) !~* 'PAC/Committee'::text)
  CTE top_n
    ->  Limit  (cost=66.45..66.51 rows=25 width=92)
          ->  Sort  (cost=66.45..69.89 rows=1378 width=92)
                Sort Key: inst.total_cents DESC, inst.donor_id
                ->  CTE Scan on inst  (cost=0.00..27.56 rows=1378 width=92)
  InitPlan 4
    ->  Aggregate  (cost=21.86..21.87 rows=1 width=32)
          InitPlan 3
            ->  CTE Scan on top_n  (cost=0.00..0.50 rows=25 width=16)
          ->  Sort  (cost=20.42..20.73 rows=125 width=124)
                Sort Key: t.total_cents DESC, t.donor_id
                ->  Hash Right Join  (cost=1.06..16.06 rows=125 width=124)
                      Hash Cond: (ind.entity_id = t.donor_id)
                      ->  Function Scan on primary_industry_tag ind  (cost=0.25..10.25 rows=1000 width=48)
                      ->  Hash  (cost=0.50..0.50 rows=25 width=92)
                            ->  CTE Scan on top_n t  (cost=0.00..0.50 rows=25 width=92)
  InitPlan 5
    ->  Aggregate  (cost=31.01..31.02 rows=1 width=8)
          ->  CTE Scan on inst inst_1  (cost=0.00..27.56 rows=1378 width=0)
  InitPlan 6
    ->  Aggregate  (cost=0.56..0.58 rows=1 width=8)
          ->  CTE Scan on top_n top_n_1  (cost=0.00..0.50 rows=25 width=8)
--- P1 (P's set: 1 shape(s))
Result  (cost=36285.83..36285.84 rows=1 width=32)
  CTE inst
    ->  Hash Join  (cost=13178.83..36182.69 rows=1140 width=55)
          Hash Cond: (fe.id = ec.from_id)
          ->  Index Only Scan using financial_entities_nonindividual_id on financial_entities fe  (cost=0.42..22400.09 rows=230170 width=43)
                Filter: (COALESCE(display_name, ''::text) !~* 'PAC/Committee'::text)
          ->  Hash  (cost=12950.46..12950.46 rows=18236 width=28)
                ->  HashAggregate  (cost=12631.33..12950.46 rows=18236 width=28)
                      Group Key: ec.from_id
                      ->  Index Only Scan using entity_connections_donation_to_official_idx on entity_connections ec  (cost=0.56..12476.66 rows=20623 width=24)
                            Index Cond: (to_id = ANY ('{c6195aa4-2d75-4e12-8c1d-f844a3d0f3a8,4acb4354-50cd-4084-8940-53a2237f16b8,442e7a70-f213-4643-bbc8-22881516a7f1,41ba4cf5-8011-46e7-92cb-b17d2e4a38a4,6d871965-c58b-4472-b05b-826a4f30f9ea,838ab3f3-760f-4e65-9f3a-08bb474a8692,c1db8f77-f5fe-477b-91c9-616ef912f8fd,41414b83-d889-4bf5-b769-a4cf46498a4b,48d00a31-e153-4503-9e8a-5519739fb8e5,543cdfb3-bcbb-422c-a789-b6502a770cf0,4713fea2-48e5-4aca-b33d-e2fc5fd3bf08,b7a5d478-7d3a-4f07-bc08-22afd56b071f,df7b7d78-1a73-4a20-a2f7-ff5dea800bda,b7741259-ffea-4c27-b23d-891e1a6ace25,847f3e43-391b-4962-9389-33c56a9379f2,a82935e7-bb8f-4860-a186-c8ea46250e4e,a060ecc9-08eb-4d29-8c53-f787d7cc94ba,64c31391-3064-4ac4-9e2a-0de4e3000e76,f29bbd4e-944f-4840-adbd-16a4706a3c02,4f9c372a-f214-4d51-b287-815244a9f1f7,d0ac116d-2f62-4dd3-8589-53e4756882bc,b7dca556-1290-48b5-9ab6-45ad1a80171d,bbc34e0b-65ec-426e-9c62-853eb20d42b1,39f3c4e6-b7b2-4b63-a7eb-39b2e6488794,0ab4c5ec-0dd0-453e-9d32-b7f6a72cc54b,22a4b727-05b3-4cf5-9a56-c28be63c8254,3f20419e-a77f-4b27-9671-4805c74416da,38af3cc3-7068-4341-a6ee-2db1ed046d5e,817dd7ae-b68f-4b52-8756-acf236541174,58d9c2cc-6331-440b-9d0b-5a8aeb968db6,5c0f123b-92b9-40ff-9145-5bc8f5e2c4d0,b507141a-2bc8-4a8e-84fc-8fbef8a86f81,77f2b4c7-d1d0-4f44-bef9-2b5158385d5e,45498fc7-1b0c-4f16-b700-476b01792f83,320149cf-feb8-4cdd-acc4-e9c7c5a82297,903b82c7-aa29-4920-963c-911407a8e5fc,8f4e4de5-d4f9-44d5-946e-2e24ba44f94e,73dc0acf-c8a3-48e3-a7ae-f6071962cb4a,5527a121-a0f5-4bd4-b536-8103b7127d56,3ec127b3-b8be-401e-ab92-c3e90c40a7b7,380c47ba-e2b2-4008-8847-1c405343ffc2,b6711b52-e68a-4dc9-94e9-0b4183adfe98,26876d52-5b98-4352-a560-361048d95cdc,d51b47ea-28ee-4df7-a494-6b4fda22fa27,4621cde4-07ef-4bbe-b0c2-0af4f4ecaedc,cf1e6414-2ce8-445d-a9a9-562658b46676,e4b7de2c-2537-433a-911e-02fbf99ab6ba,0e8eb264-c9cd-4346-85f1-03fd88377e6e,e1824501-eb21-4c20-8596-b8a86b543ccd,b8f492a2-47cc-4101-820e-a727de36bedb}'::uuid[]))
  CTE top_n
    ->  Limit  (cost=54.97..55.03 rows=25 width=92)
          ->  Sort  (cost=54.97..57.82 rows=1140 width=92)
                Sort Key: inst.total_cents DESC, inst.donor_id
                ->  CTE Scan on inst  (cost=0.00..22.80 rows=1140 width=92)
  InitPlan 4
    ->  Aggregate  (cost=21.86..21.87 rows=1 width=32)
          InitPlan 3
            ->  CTE Scan on top_n  (cost=0.00..0.50 rows=25 width=16)
          ->  Sort  (cost=20.42..20.73 rows=125 width=124)
                Sort Key: t.total_cents DESC, t.donor_id
                ->  Hash Right Join  (cost=1.06..16.06 rows=125 width=124)
                      Hash Cond: (ind.entity_id = t.donor_id)
                      ->  Function Scan on primary_industry_tag ind  (cost=0.25..10.25 rows=1000 width=48)
                      ->  Hash  (cost=0.50..0.50 rows=25 width=92)
                            ->  CTE Scan on top_n t  (cost=0.00..0.50 rows=25 width=92)
  InitPlan 5
    ->  Aggregate  (cost=25.65..25.66 rows=1 width=8)
          ->  CTE Scan on inst inst_1  (cost=0.00..22.80 rows=1140 width=0)
  InitPlan 6
    ->  Aggregate  (cost=0.56..0.58 rows=1 width=8)
          ->  CTE Scan on top_n top_n_1  (cost=0.00..0.50 rows=25 width=8)
### NEW in N2600 · req:R6 get_cohort_top_donors · custom (first at N2600-r11)
Result  (cost=42169.38..42169.39 rows=1 width=32)
  CTE inst
    ->  Merge Join  (cost=18320.35..42044.39 rows=1449 width=55)
          Merge Cond: (ec.from_id = fe.id)
          ->  GroupAggregate  (cost=18319.93..18996.43 rows=23181 width=28)
                Group Key: ec.from_id
                ->  Sort  (cost=18319.93..18387.64 rows=27083 width=24)
                      Sort Key: ec.from_id
                      ->  Index Only Scan using entity_connections_donation_to_official_idx on entity_connections ec  (cost=0.56..16325.94 rows=27083 width=24)
                            Index Cond: (to_id = ANY ('{c6195aa4-2d75-4e12-8c1d-f844a3d0f3a8,4acb4354-50cd-4084-8940-53a2237f16b8,442e7a70-f213-4643-bbc8-22881516a7f1,41ba4cf5-8011-46e7-92cb-b17d2e4a38a4,6d871965-c58b-4472-b05b-826a4f30f9ea,838ab3f3-760f-4e65-9f3a-08bb474a8692,c1db8f77-f5fe-477b-91c9-616ef912f8fd,41414b83-d889-4bf5-b769-a4cf46498a4b,48d00a31-e153-4503-9e8a-5519739fb8e5,543cdfb3-bcbb-422c-a789-b6502a770cf0,4713fea2-48e5-4aca-b33d-e2fc5fd3bf08,b7a5d478-7d3a-4f07-bc08-22afd56b071f,df7b7d78-1a73-4a20-a2f7-ff5dea800bda,b7741259-ffea-4c27-b23d-891e1a6ace25,847f3e43-391b-4962-9389-33c56a9379f2,a82935e7-bb8f-4860-a186-c8ea46250e4e,a060ecc9-08eb-4d29-8c53-f787d7cc94ba,64c31391-3064-4ac4-9e2a-0de4e3000e76,f29bbd4e-944f-4840-adbd-16a4706a3c02,4f9c372a-f214-4d51-b287-815244a9f1f7,d0ac116d-2f62-4dd3-8589-53e4756882bc,b7dca556-1290-48b5-9ab6-45ad1a80171d,bbc34e0b-65ec-426e-9c62-853eb20d42b1,39f3c4e6-b7b2-4b63-a7eb-39b2e6488794,0ab4c5ec-0dd0-453e-9d32-b7f6a72cc54b,22a4b727-05b3-4cf5-9a56-c28be63c8254,3f20419e-a77f-4b27-9671-4805c74416da,38af3cc3-7068-4341-a6ee-2db1ed046d5e,817dd7ae-b68f-4b52-8756-acf236541174,58d9c2cc-6331-440b-9d0b-5a8aeb968db6,5c0f123b-92b9-40ff-9145-5bc8f5e2c4d0,b507141a-2bc8-4a8e-84fc-8fbef8a86f81,77f2b4c7-d1d0-4f44-bef9-2b5158385d5e,45498fc7-1b0c-4f16-b700-476b01792f83,320149cf-feb8-4cdd-acc4-e9c7c5a82297,903b82c7-aa29-4920-963c-911407a8e5fc,8f4e4de5-d4f9-44d5-946e-2e24ba44f94e,73dc0acf-c8a3-48e3-a7ae-f6071962cb4a,5527a121-a0f5-4bd4-b536-8103b7127d56,3ec127b3-b8be-401e-ab92-c3e90c40a7b7,380c47ba-e2b2-4008-8847-1c405343ffc2,b6711b52-e68a-4dc9-94e9-0b4183adfe98,26876d52-5b98-4352-a560-361048d95cdc,d51b47ea-28ee-4df7-a494-6b4fda22fa27,4621cde4-07ef-4bbe-b0c2-0af4f4ecaedc,cf1e6414-2ce8-445d-a9a9-562658b46676,e4b7de2c-2537-433a-911e-02fbf99ab6ba,0e8eb264-c9cd-4346-85f1-03fd88377e6e,e1824501-eb21-4c20-8596-b8a86b543ccd,b8f492a2-47cc-4101-820e-a727de36bedb}'::uuid[]))
          ->  Index Only Scan using financial_entities_nonindividual_id on financial_entities fe  (cost=0.42..22400.09 rows=230170 width=43)
                Filter: (COALESCE(display_name, ''::text) !~* 'PAC/Committee'::text)
  CTE top_n
    ->  Limit  (cost=69.87..69.93 rows=25 width=92)
          ->  Sort  (cost=69.87..73.49 rows=1449 width=92)
                Sort Key: inst.total_cents DESC, inst.donor_id
                ->  CTE Scan on inst  (cost=0.00..28.98 rows=1449 width=92)
  InitPlan 4
    ->  Aggregate  (cost=21.86..21.87 rows=1 width=32)
          InitPlan 3
            ->  CTE Scan on top_n  (cost=0.00..0.50 rows=25 width=16)
          ->  Sort  (cost=20.42..20.73 rows=125 width=124)
                Sort Key: t.total_cents DESC, t.donor_id
                ->  Hash Right Join  (cost=1.06..16.06 rows=125 width=124)
                      Hash Cond: (ind.entity_id = t.donor_id)
                      ->  Function Scan on primary_industry_tag ind  (cost=0.25..10.25 rows=1000 width=48)
                      ->  Hash  (cost=0.50..0.50 rows=25 width=92)
                            ->  CTE Scan on top_n t  (cost=0.00..0.50 rows=25 width=92)
  InitPlan 5
    ->  Aggregate  (cost=32.60..32.61 rows=1 width=8)
          ->  CTE Scan on inst inst_1  (cost=0.00..28.98 rows=1449 width=0)
  InitPlan 6
    ->  Aggregate  (cost=0.56..0.58 rows=1 width=8)
          ->  CTE Scan on top_n top_n_1  (cost=0.00..0.50 rows=25 width=8)
--- P1 (P's set: 1 shape(s))
Result  (cost=36285.83..36285.84 rows=1 width=32)
  CTE inst
    ->  Hash Join  (cost=13178.83..36182.69 rows=1140 width=55)
          Hash Cond: (fe.id = ec.from_id)
          ->  Index Only Scan using financial_entities_nonindividual_id on financial_entities fe  (cost=0.42..22400.09 rows=230170 width=43)
                Filter: (COALESCE(display_name, ''::text) !~* 'PAC/Committee'::text)
          ->  Hash  (cost=12950.46..12950.46 rows=18236 width=28)
                ->  HashAggregate  (cost=12631.33..12950.46 rows=18236 width=28)
                      Group Key: ec.from_id
                      ->  Index Only Scan using entity_connections_donation_to_official_idx on entity_connections ec  (cost=0.56..12476.66 rows=20623 width=24)
                            Index Cond: (to_id = ANY ('{c6195aa4-2d75-4e12-8c1d-f844a3d0f3a8,4acb4354-50cd-4084-8940-53a2237f16b8,442e7a70-f213-4643-bbc8-22881516a7f1,41ba4cf5-8011-46e7-92cb-b17d2e4a38a4,6d871965-c58b-4472-b05b-826a4f30f9ea,838ab3f3-760f-4e65-9f3a-08bb474a8692,c1db8f77-f5fe-477b-91c9-616ef912f8fd,41414b83-d889-4bf5-b769-a4cf46498a4b,48d00a31-e153-4503-9e8a-5519739fb8e5,543cdfb3-bcbb-422c-a789-b6502a770cf0,4713fea2-48e5-4aca-b33d-e2fc5fd3bf08,b7a5d478-7d3a-4f07-bc08-22afd56b071f,df7b7d78-1a73-4a20-a2f7-ff5dea800bda,b7741259-ffea-4c27-b23d-891e1a6ace25,847f3e43-391b-4962-9389-33c56a9379f2,a82935e7-bb8f-4860-a186-c8ea46250e4e,a060ecc9-08eb-4d29-8c53-f787d7cc94ba,64c31391-3064-4ac4-9e2a-0de4e3000e76,f29bbd4e-944f-4840-adbd-16a4706a3c02,4f9c372a-f214-4d51-b287-815244a9f1f7,d0ac116d-2f62-4dd3-8589-53e4756882bc,b7dca556-1290-48b5-9ab6-45ad1a80171d,bbc34e0b-65ec-426e-9c62-853eb20d42b1,39f3c4e6-b7b2-4b63-a7eb-39b2e6488794,0ab4c5ec-0dd0-453e-9d32-b7f6a72cc54b,22a4b727-05b3-4cf5-9a56-c28be63c8254,3f20419e-a77f-4b27-9671-4805c74416da,38af3cc3-7068-4341-a6ee-2db1ed046d5e,817dd7ae-b68f-4b52-8756-acf236541174,58d9c2cc-6331-440b-9d0b-5a8aeb968db6,5c0f123b-92b9-40ff-9145-5bc8f5e2c4d0,b507141a-2bc8-4a8e-84fc-8fbef8a86f81,77f2b4c7-d1d0-4f44-bef9-2b5158385d5e,45498fc7-1b0c-4f16-b700-476b01792f83,320149cf-feb8-4cdd-acc4-e9c7c5a82297,903b82c7-aa29-4920-963c-911407a8e5fc,8f4e4de5-d4f9-44d5-946e-2e24ba44f94e,73dc0acf-c8a3-48e3-a7ae-f6071962cb4a,5527a121-a0f5-4bd4-b536-8103b7127d56,3ec127b3-b8be-401e-ab92-c3e90c40a7b7,380c47ba-e2b2-4008-8847-1c405343ffc2,b6711b52-e68a-4dc9-94e9-0b4183adfe98,26876d52-5b98-4352-a560-361048d95cdc,d51b47ea-28ee-4df7-a494-6b4fda22fa27,4621cde4-07ef-4bbe-b0c2-0af4f4ecaedc,cf1e6414-2ce8-445d-a9a9-562658b46676,e4b7de2c-2537-433a-911e-02fbf99ab6ba,0e8eb264-c9cd-4346-85f1-03fd88377e6e,e1824501-eb21-4c20-8596-b8a86b543ccd,b8f492a2-47cc-4101-820e-a727de36bedb}'::uuid[]))
  CTE top_n
    ->  Limit  (cost=54.97..55.03 rows=25 width=92)
          ->  Sort  (cost=54.97..57.82 rows=1140 width=92)
                Sort Key: inst.total_cents DESC, inst.donor_id
                ->  CTE Scan on inst  (cost=0.00..22.80 rows=1140 width=92)
  InitPlan 4
    ->  Aggregate  (cost=21.86..21.87 rows=1 width=32)
          InitPlan 3
            ->  CTE Scan on top_n  (cost=0.00..0.50 rows=25 width=16)
          ->  Sort  (cost=20.42..20.73 rows=125 width=124)
                Sort Key: t.total_cents DESC, t.donor_id
                ->  Hash Right Join  (cost=1.06..16.06 rows=125 width=124)
                      Hash Cond: (ind.entity_id = t.donor_id)
                      ->  Function Scan on primary_industry_tag ind  (cost=0.25..10.25 rows=1000 width=48)
                      ->  Hash  (cost=0.50..0.50 rows=25 width=92)
                            ->  CTE Scan on top_n t  (cost=0.00..0.50 rows=25 width=92)
  InitPlan 5
    ->  Aggregate  (cost=25.65..25.66 rows=1 width=8)
          ->  CTE Scan on inst inst_1  (cost=0.00..22.80 rows=1140 width=0)
  InitPlan 6
    ->  Aggregate  (cost=0.56..0.58 rows=1 width=8)
          ->  CTE Scan on top_n top_n_1  (cost=0.00..0.50 rows=25 width=8)
```

## Appendix C — R5, every reader with its file and line, and its judged shape in P1

(Column padding squeezed; the columns are grp | id | src | form | shape.)

```text
1 | arm:delete | 20261126007000_fix1456_ec_cosponsors_arm_merge.sql:135 | plain | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Right Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte gone)
1 | arm:update | 20261126007000_fix1456_ec_cosponsors_arm_merge.sql:149 | plain | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Hash Join:Inner (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte changed)
1 | arm:insert | 20261126007000_fix1456_ec_cosponsors_arm_merge.sql:170 | plain | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Hash Join:Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte added)
2 | stats:window | 20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql:107 | generic | Result (InitPlan:Aggregate:Hashed <CTE agg> (Outer:Append (Member:Result (Outer:Index Only Scan:Forward using entity_connections_from_id_connection_type on entity_connections), Member:Result (Outer:Index Only Scan:Forward using entity_connections_to_id_connection_type on entity_connections), Member:Result (Outer:Seq Scan on entity_connections), Member:Result (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type)))), InitPlan:ModifyTable:Insert on entity_connection_stats_mv <CTE ups> (Outer:CTE Scan cte agg), InitPlan:ModifyTable:Delete on entity_connection_stats_mv <CTE del_bounded> (Outer:Result (Outer:Hash Join:Anti (Outer:Bitmap Heap Scan on entity_connection_stats_mv (Outer:Bitmap Index Scan using entity_connection_stats_mv_pkey), Inner:Hash (Outer:CTE Scan cte agg)))), InitPlan:ModifyTable:Delete on entity_connection_stats_mv <CTE del_open> (Outer:Result (Outer:Hash Join:Anti (Outer:Seq Scan on entity_connection_stats_mv, Inner:Hash (Outer:CTE Scan cte agg)))), InitPlan:Aggregate:Plain <InitPlan 5> (Outer:CTE Scan cte ups), InitPlan:Aggregate:Plain <InitPlan 6> (Outer:CTE Scan cte del_bounded), InitPlan:Aggregate:Plain <InitPlan 7> (Outer:CTE Scan cte del_open), InitPlan:Aggregate:Plain <InitPlan 8> (Outer:CTE Scan cte agg))
3 | type counts: get_connection_type_counts | 20260524100000_fix_a_connection_type_counts_rpc_uses_mv.sql:24 | plain | Sort (Outer:Seq Scan on connection_type_counts)
4 | req:C1 votes (official page) | apps/civitics/app/api/graph/connections/route.ts:288 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C2 oversight types incl co_sponsorship (official page) | apps/civitics/app/api/graph/connections/route.ts:329 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C2 at a cosponsored bill | apps/civitics/app/api/graph/connections/route.ts:329 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C2 at a median member | apps/civitics/app/api/graph/connections/route.ts:329 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C3 investigation | apps/civitics/app/api/graph/connections/route.ts:347 | custom | Limit (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C4 donation | apps/civitics/app/api/graph/connections/route.ts:477 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C5 opposition | apps/civitics/app/api/graph/connections/route.ts:491 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:C6 depth-2 from | apps/civitics/app/api/graph/connections/route.ts:593 | custom | Limit (Outer:Sort (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections))
4 | req:C7 depth-2 to | apps/civitics/app/api/graph/connections/route.ts:600 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type)))
4 | req:C8 estimated count | apps/civitics/app/api/graph/connections/route.ts:665 | plain | Seq Scan on entity_connections
4 | req:C9 fallback from_type official | apps/civitics/app/api/graph/connections/route.ts:693 | plain | Limit (Outer:Seq Scan on entity_connections)
4 | req:C10 fallback to_type official | apps/civitics/app/api/graph/connections/route.ts:694 | plain | Limit (Outer:Seq Scan on entity_connections)
4 | req:C11 top-10 from | apps/civitics/app/api/graph/connections/route.ts:728 | custom | Limit (Outer:Sort (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections))
4 | req:C12 top-10 to | apps/civitics/app/api/graph/connections/route.ts:732 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type)))
4 | req:A1 agency graph | apps/civitics/app/agencies/[slug]/components/AgencyGraph.tsx:88 | custom | Limit (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type)))
4 | req:S1 agency staffing fallback | apps/civitics/app/api/graph/agency-staffing/route.ts:76 | custom | Limit (Outer:Sort (Outer:Index Scan:Forward using entity_connections_to on entity_connections))
4 | req:D1 individual donors | apps/civitics/app/api/graph/individual-donors/route.ts:66 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type)))
4 | req:T1 leadership tenure | apps/civitics/app/api/graph/leadership-tenure/route.ts:69 | custom | Limit (Outer:Index Scan:Forward using entity_connections_to on entity_connections)
4 | req:G1/G3 group donations | apps/civitics/app/api/graph/group/route.ts:857 | custom | Limit (Outer:Sort (Outer:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections))
4 | req:G2 group oversight | apps/civitics/app/api/graph/group/route.ts:1086 | custom | Limit (Outer:Index Scan:Forward using entity_connections_type on entity_connections)
4 | req:G4 group contracts | apps/civitics/app/api/graph/group/route.ts:1311 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_to_id_connection_type, Member:Bitmap Index Scan using entity_connections_from))))
4 | req:Q1 search from | apps/civitics/app/api/graph/search/route.ts:162 | custom | Limit (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections)
4 | req:Q2 search to | apps/civitics/app/api/graph/search/route.ts:163 | custom | Limit (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type))
4 | req:N1 snapshot force, focused | apps/civitics/app/api/graph/snapshot/route.ts:328 | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from_id_connection_type, Member:Bitmap Index Scan using entity_connections_to_id_connection_type))))
4 | req:N1 snapshot force, table-wide | apps/civitics/app/api/graph/snapshot/route.ts:328 | plain | Limit (Outer:Sort (Outer:Seq Scan on entity_connections))
4 | req:N2 snapshot depth-2 from | apps/civitics/app/api/graph/snapshot/route.ts:355 | custom | Limit (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections)
4 | req:N3 snapshot depth-2 to | apps/civitics/app/api/graph/snapshot/route.ts:362 | custom | Limit (Outer:Index Scan:Forward using entity_connections_to_id_connection_type on entity_connections)
4 | req:N4 snapshot sunburst | apps/civitics/app/api/graph/snapshot/route.ts:780 | custom | Limit (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections)
4 | req:B1 sunburst votes ring | apps/civitics/app/api/graph/sunburst/route.ts:448 | custom | Limit (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections)
4 | req:B2 sunburst connection_types ring | apps/civitics/app/api/graph/sunburst/route.ts:510 | custom | Limit (Outer:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections)
4 | req:R3 find_entity_path first hop (side a) | 20261201000000_fix1477_withheld_edges_sql_readers.sql:88 (route: apps/civitics/app/api/graph/pathfinder/route.ts:25) | custom | ModifyTable:Insert on _fix693_bbfs (Outer:Subquery Scan (Subquery:Unique (Outer:Sort (Outer:Result (Outer:Append (Member:Nested Loop:Inner (Outer:Bitmap Heap Scan on _fix693_bbfs (Outer:Bitmap Index Scan using _fix693_bbfs_pkey), Inner:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections), Member:Nested Loop:Inner (Outer:Index Scan:Forward using _fix693_bbfs_pkey on _fix693_bbfs, Inner:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type))))))))
4 | req:R3 find_entity_path first hop (side a) | 20261201000000_fix1477_withheld_edges_sql_readers.sql:88 (route: apps/civitics/app/api/graph/pathfinder/route.ts:25) | generic | ModifyTable:Insert on _fix693_bbfs (Outer:Subquery Scan (Subquery:Unique (Outer:Sort (Outer:Result (Outer:Append (Member:Nested Loop:Inner (Outer:Bitmap Heap Scan on _fix693_bbfs (Outer:Bitmap Index Scan using _fix693_bbfs_pkey), Inner:Index Scan:Forward using entity_connections_from_id_connection_type on entity_connections), Member:Nested Loop:Inner (Outer:Index Scan:Forward using _fix693_bbfs_pkey on _fix693_bbfs, Inner:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type))))))))
4 | req:R1 get_top_connected_officials | 20260603000001_top_connected_officials_rpc.sql:14 (route: connections/route.ts:684) | custom | Limit (Outer:Sort (Outer:Aggregate:Hashed (Outer:Append (Member:Index Only Scan:Forward using entity_connections_from on entity_connections, Member:Seq Scan on entity_connections))))
4 | req:R2 get_group_connections | 20261201000000_fix1477_withheld_edges_sql_readers.sql:257 (route: sunburst/route.ts:210) | custom | Limit (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_from_id_connection_type)))
4 | req:R4 check_senate_reference_cohort | 20260822100000_fix1093_1094_selftest_readers.sql:48 (route: claude/status/_lib/sections.ts:1002) | generic | Result (InitPlan:Bitmap Heap Scan on officials <CTE cohort> (Outer:Bitmap Index Scan using officials_tier_idx), InitPlan:Limit <CTE sample> (Outer:Sort (Outer:CTE Scan cte cohort)), InitPlan:Aggregate:Plain <InitPlan 3> (Outer:CTE Scan cte cohort), InitPlan:Aggregate:Plain <InitPlan 4> (Outer:Aggregate:Sorted (Outer:Sort (Outer:Nested Loop:Inner (Outer:CTE Scan cte cohort, Inner:Index Only Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections)))), InitPlan:CTE Scan cte sample <InitPlan 5>, InitPlan:CTE Scan cte sample <InitPlan 6>)
4 | req:R5 official_is_content_bearing | 20260627001100_fix683_content_bearing_predicates.sql:35 (route: officials/_lib/get-official-content.ts:25) | generic | Result (InitPlan:Index Only Scan:Forward using votes_official on votes <InitPlan 1>, InitPlan:Index Only Scan:Forward using financial_relationships_to on financial_relationships <InitPlan 2>, InitPlan:Bitmap Heap Scan on entity_connections <InitPlan 3> (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_from, Member:Bitmap Index Scan using entity_connections_to)))
4 | req:R6 get_cohort_top_donors | 20260927020000_fix918_primary_industry_tag.sql:2269 (route: group/route.ts:687) | generic | Result (InitPlan:Nested Loop:Inner <CTE inst> (Outer:Aggregate:Hashed (Outer:Index Only Scan:Forward using entity_connections_donation_to_official_idx on entity_connections), Inner:Index Only Scan:Forward using financial_entities_nonindividual_id on financial_entities), InitPlan:Limit <CTE top_n> (Outer:Sort (Outer:CTE Scan cte inst)), InitPlan:Aggregate:Plain <InitPlan 4> (InitPlan:CTE Scan cte top_n <InitPlan 3>, Outer:Sort (Outer:Hash Join:Right (Outer:Function Scan, Inner:Hash (Outer:CTE Scan cte top_n)))), InitPlan:Aggregate:Plain <InitPlan 5> (Outer:CTE Scan cte inst), InitPlan:Aggregate:Plain <InitPlan 6> (Outer:CTE Scan cte top_n))
4 | req:R7 get_agency_page_live | 20260627001000_fix681_agency_gb_page_cache.sql:77 (route: institutions/[id]/page.tsx:359) | generic | Result (InitPlan:Index Scan:Forward using agencies_pkey on agencies <CTE a>, InitPlan:Result <CTE key> (InitPlan:CTE Scan cte a <InitPlan 2>, InitPlan:CTE Scan cte a <InitPlan 3>), InitPlan:Limit <CTE conns> (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapOr (Member:Bitmap Index Scan using entity_connections_to_id_connection_type, Member:Bitmap Index Scan using entity_connections_from_id_connection_type))), InitPlan:CTE Scan cte a <InitPlan 6>, InitPlan:Aggregate:Plain <InitPlan 9> (Outer:Sort (Outer:Subquery Scan (Subquery:Limit (InitPlan:CTE Scan cte key <InitPlan 8>, Outer:Sort (Outer:Bitmap Heap Scan on proposals (Outer:Bitmap Index Scan using idx_proposals_metadata_agency_id))))), SubPlan:Limit <SubPlan 7> (Outer:Index Scan:Forward using bill_details_pkey on bill_details)), InitPlan:Aggregate:Plain <InitPlan 12> (Outer:Limit (InitPlan:CTE Scan cte key <InitPlan 11>, Outer:Sort (Outer:Bitmap Heap Scan on proposals (Outer:Bitmap Index Scan using idx_proposals_metadata_agency_id))), SubPlan:Limit <SubPlan 10> (Outer:Index Scan:Forward using bill_details_pkey on bill_details)), InitPlan:Aggregate:Plain <InitPlan 13> (Outer:Limit (Outer:Nested Loop:Left (Outer:Index Only Scan:Forward using financial_relationships_agency_spend_lateral on financial_relationships, Inner:Index Scan:Forward using financial_entities_pkey on financial_entities))), InitPlan:Aggregate:Plain <InitPlan 15> (InitPlan:CTE Scan cte key <InitPlan 14>, Outer:Bitmap Heap Scan on proposals (Outer:Bitmap Index Scan using idx_proposals_metadata_agency_id)), InitPlan:Aggregate:Plain <InitPlan 17> (InitPlan:CTE Scan cte key <InitPlan 16>, Outer:Index Scan:Forward using proposals_metadata_comment_period_end_expr on proposals), InitPlan:Aggregate:Plain <InitPlan 18> (Outer:CTE Scan cte conns), InitPlan:Aggregate:Plain <InitPlan 19> (Outer:Nested Loop:Inner (Outer:Aggregate:Hashed (Outer:CTE Scan cte conns), Inner:Index Scan:Forward using officials_pkey on officials)), InitPlan:Index Scan:Forward using agencies_pkey on agencies <InitPlan 21> (InitPlan:CTE Scan cte a <InitPlan 20>), InitPlan:Aggregate:Plain <InitPlan 22> (Outer:Limit (Outer:Sort (Outer:Bitmap Heap Scan on agencies (Outer:Bitmap Index Scan using agencies_parent_agency_id)))))
5 | arm:appointments delete | 20260713000000_fix808_scope_appointment_delete.sql:33 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_evidence_source on entity_connections)
5 | arm:gifts delete | 20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:116 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_type on entity_connections)
5 | arm:holds delete | 20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:170 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_type on entity_connections)
5 | arm:lobbying delete | 20260902130000_fix985_search_index_vocab_and_arm_delete_scope.sql:62 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_type on entity_connections)
5 | arm:oversight delete | 20260905000000_fix1136_ec_arm_delete_scopes.sql:185 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_type on entity_connections)
5 | arm:external delete | 20260523000000_entity_connections_autovacuum_tuning.sql:470 | plain | ModifyTable:Delete on entity_connections (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_evidence_source))
5 | arm:investigation delete | 20260614020000_rebuild_entity_connections_investigation.sql:25 | plain | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_evidence_source on entity_connections)
5 | arm:donations_full delete | 20260905000000_fix1136_ec_arm_delete_scopes.sql:231 | plain | ModifyTable:Delete on entity_connections (Outer:Seq Scan on entity_connections)
5 | arm:donations (legacy) delete | 20260903010000_fix983_fr_watermark_horizon.sql:2230 | plain | ModifyTable:Delete on entity_connections (Outer:Nested Loop:Inner (Outer:Seq Scan on _dirty_from_ids, Inner:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections))
5 | arm:contracts delete | 20261122001000_fix1439_ec_contracts_arm_merge.sql:98 | plain | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Anti (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_type), Inner:Hash (Outer:Seq Scan on _ec_contracts_set))), Outer:CTE Scan cte gone)
5 | arm:contracts update | 20261122001000_fix1439_ec_contracts_arm_merge.sql:98 | plain | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Hash Join:Inner (Outer:Seq Scan on _ec_contracts_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_type)))), Outer:CTE Scan cte changed)
5 | arm:contracts insert | 20261122001000_fix1439_ec_contracts_arm_merge.sql:98 | plain | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Merge Join:Anti (Outer:Sort (Outer:Seq Scan on _ec_contracts_set), Inner:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_type)))), Outer:CTE Scan cte added)
5 | arm:votes delete | 20261126006000_fix1422_vote_edge_stale_pairs.sql:148 | plain | ModifyTable:Delete on entity_connections (Outer:Nested Loop:Inner (Outer:Seq Scan on _dirty_vote_keys, Inner:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_from, Member:Bitmap Index Scan using entity_connections_to))))
5 | arm:donations full window delete | 20260705000400_fix747_opposition_derivation.sql:47 | custom | ModifyTable:Delete on entity_connections (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_from_id_connection_type))
5 | arm:donations incr window delete | 20261122000000_fix1441_ec_donations_incr_window_merge.sql:109 | custom | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Anti (Outer:Nested Loop:Inner (Outer:Index Scan:Forward using ec_donations_incr_dirty_pkey on ec_donations_incr_dirty, Inner:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections), Inner:Hash (Outer:Seq Scan on _ec_donations_window_set))), Outer:CTE Scan cte gone)
5 | arm:donations incr window update | 20261122000000_fix1441_ec_donations_incr_window_merge.sql:109 | plain | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Nested Loop:Inner (Outer:Seq Scan on _ec_donations_window_set, Inner:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections)), Outer:CTE Scan cte changed)
5 | arm:donations incr window insert | 20261122000000_fix1441_ec_donations_incr_window_merge.sql:109 | plain | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Nested Loop:Anti (Outer:Seq Scan on _ec_donations_window_set, Inner:Index Only Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections)), Outer:CTE Scan cte added)
5 | repair:donors delete | 20261003020000_fix1211_scoped_donation_edge_rebuild.sql:44 | custom | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE del> (Outer:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections), Outer:CTE Scan cte del)
5 | staffing:rebuild agencies | 20260715020000_fix778_materialize_agency_staffing_rollup.sql:67 | custom | Aggregate:Plain (InitPlan:ModifyTable:Insert on agency_staffing_rollup <CTE ins> (Outer:Hash Join:Left (Outer:Hash Join:Right (Outer:Aggregate:Sorted (Outer:Index Only Scan:Forward using financial_relationships_agency_spend_lateral on financial_relationships), Inner:Hash (Outer:Index Only Scan:Forward using agencies_pkey on agencies)), Inner:Hash (Outer:Subquery Scan (Subquery:Aggregate:Sorted (Outer:Index Scan:Forward using entity_connections_to on entity_connections))))), Outer:CTE Scan cte ins)
5 | staffing:dirty agencies | 20261003030000_fix1194_p1a_box_backoff_gates.sql:1280 | custom | Aggregate:Plain (Outer:Sort (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_to, Member:Bitmap Index Scan using entity_connections_derived_at))))
5 | group donor rollup base | 20261013010000_fix1296_group_donor_work_mem_64mb.sql:43 | plain | Hash Join:Inner (Outer:Seq Scan on entity_connections, Inner:Hash (Outer:Index Only Scan:Forward using financial_entities_nonindividual_id on financial_entities))
5 | reconcile donation edge orphans | 20261010020000_fix1295_work_mem_m3.sql:370 | plain | ModifyTable:Delete on entity_connections (Outer:Merge Join:Anti (Outer:Sort (Outer:Seq Scan on entity_connections), Inner:Sort (Outer:Seq Scan on financial_relationships)))
5 | reconcile stats orphans | 20261010020000_fix1295_work_mem_m3.sql:700 | plain | ModifyTable:Delete on entity_connection_stats_mv (Outer:Hash Join:Anti (Outer:Hash Join:Right Anti (Outer:Seq Scan on entity_connections, Inner:Hash (Outer:Seq Scan on entity_connection_stats_mv)), Inner:Hash (Outer:Seq Scan on entity_connections)))
5 | promote: delete from-dupes | 20261126005000_fix1427_promote_moves_data_flags.sql:58 | custom | ModifyTable:Delete on entity_connections (Outer:Merge Join:Inner (Outer:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections, Inner:Materialize (Outer:Index Scan:Forward using entity_connections_from_type_from_id_to_type_to_id_connecti_key on entity_connections)))
5 | promote: move from_id | 20261126005000_fix1427_promote_moves_data_flags.sql:58 | custom | ModifyTable:Update on entity_connections (Outer:Index Scan:Forward using entity_connections_from on entity_connections)
5 | promote: delete to-dupes | 20261126005000_fix1427_promote_moves_data_flags.sql:58 | custom | ModifyTable:Delete on entity_connections (Outer:Hash Join:Inner (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to), Inner:Hash (Outer:Index Scan:Forward using entity_connections_to on entity_connections)))
5 | promote: move to_id | 20261126005000_fix1427_promote_moves_data_flags.sql:58 | custom | ModifyTable:Update on entity_connections (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to))
5 | reject/unpromote evidence edge | 20260614010000_investigation_promotion.sql:268,305 | custom | ModifyTable:Delete on entity_connections (Outer:Index Scan:Forward using entity_connections_evidence_source on entity_connections)
5 | stats arm fingerprint | 20260828040000_fix1117b_arm_gate_disable_escape.sql:48 | plain | Aggregate:Plain (Outer:Seq Scan on entity_connections)
3 | connection type counts: exact fallback | 20261108002000_fix1376_platform_counts_estimated_four_tables_connection_type_mcv.sql:93 | plain | Aggregate:Hashed (Outer:Seq Scan on entity_connections)
5 | get_connection_counts (no app caller) | 20260422000008_restore_chord_treemap_rpcs.sql:79 | custom | Aggregate:Hashed (Outer:Append (Member:Index Only Scan:Forward using entity_connections_from_id_connection_type on entity_connections, Member:Index Only Scan:Forward using entity_connections_to_id_connection_type on entity_connections))
5 | get_quality_counts (no app caller) | 20260523020000_get_quality_counts.sql:16 | plain | Result (InitPlan:Aggregate:Plain <InitPlan 1> (Outer:Aggregate:Sorted (Outer:Index Only Scan:Forward using idx_proposals_vote_category on proposals)), InitPlan:Aggregate:Plain <InitPlan 2> (Outer:Index Only Scan:Forward using financial_entities_type on financial_entities), InitPlan:Aggregate:Plain <InitPlan 3> (Outer:Merge Join:Semi (Outer:Sort (Outer:Index Scan:Forward using financial_entities_type on financial_entities), Inner:Index Only Scan:Forward using entity_tags_fe_industry_content on entity_tags)), InitPlan:Aggregate:Plain <InitPlan 4> (Outer:Index Only Scan:Forward using entity_connections_type on entity_connections))
5 | search index: entity_search_conn_window | 20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql:195 | generic | Aggregate:Hashed (Outer:Append (Member:Result (Outer:Index Only Scan:Forward using entity_connections_from_id_connection_type on entity_connections), Member:Result (Outer:Index Only Scan:Forward using entity_connections_to_id_connection_type on entity_connections), Member:Result (Outer:Seq Scan on entity_connections), Member:Result (Outer:Bitmap Heap Scan on entity_connections (Outer:Bitmap Index Scan using entity_connections_to_id_connection_type))))
```

## Appendix D — R6, the full P1 plans of A2 items 1 and 2 and the official page's co_sponsorship read

(Reformatted from run 4's aligned R6 table: one block per reader, the plan as EXPLAIN printed it.)

```text

### arm:delete · plain · work_mem=64MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Aggregate  (cost=13077.74..13077.75 rows=1 width=8)
  CTE gone
    ->  Delete on entity_connections ec  (cost=9306.20..13042.82 rows=1552 width=12)
          ->  Hash Right Anti Join  (cost=9306.20..13042.82 rows=1552 width=12)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=56)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=65)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=65)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on gone  (cost=0.00..31.04 rows=1552 width=0)

### arm:update · plain · work_mem=64MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Aggregate  (cost=12996.22..12996.23 rows=1 width=8)
  CTE changed
    ->  Update on entity_connections ec  (cost=9306.20..12996.20 rows=1 width=70)
          ->  Hash Join  (cost=9306.20..12996.20 rows=1 width=70)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                Join Filter: ((ec.strength IS DISTINCT FROM s.strength) OR (ec.occurred_at IS DISTINCT FROM s.occurred_at) OR (ec.evidence_count IS DISTINCT FROM s.evidence_count) OR (ec.evidence_ids IS DISTINCT FROM s.evidence_ids))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=106)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=118)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=118)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on changed  (cost=0.00..0.02 rows=1 width=0)

### arm:insert · plain · work_mem=64MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Aggregate  (cost=18236.55..18236.56 rows=1 width=8)
  CTE added
    ->  Insert on entity_connections  (cost=9306.20..15990.89 rows=99807 width=204)
          ->  Hash Anti Join  (cost=9306.20..15990.89 rows=99807 width=204)
                Hash Cond: ((s.from_type = ec.from_type) AND (s.from_id = ec.from_id) AND (s.to_type = ec.to_type) AND (s.to_id = ec.to_id))
                ->  Seq Scan on _ec_cosponsors_set s  (cost=0.00..2640.00 rows=100000 width=100)
                ->  Hash  (cost=9275.16..9275.16 rows=1552 width=59)
                      ->  Bitmap Heap Scan on entity_connections ec  (cost=3374.74..9275.16 rows=1552 width=59)
                            Recheck Cond: ((evidence_source = 'cosponsorship'::text) AND (connection_type = 'co_sponsorship'::connection_type))
                            ->  BitmapAnd  (cost=3374.74..3374.74 rows=1552 width=0)
                                  ->  Bitmap Index Scan on entity_connections_evidence_source  (cost=0.00..1672.86 rows=105123 width=0)
                                        Index Cond: (evidence_source = 'cosponsorship'::text)
                                  ->  Bitmap Index Scan on entity_connections_type  (cost=0.00..1700.86 rows=105123 width=0)
                                        Index Cond: (connection_type = 'co_sponsorship'::connection_type)
  ->  CTE Scan on added  (cost=0.00..1996.14 rows=99807 width=0)

### stats:window · generic · work_mem=64MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1;search_path=public, pg_catalog;work_mem=64MB
Result  (cost=1203309.47..1203309.49 rows=1 width=32)
  CTE agg
    ->  HashAggregate  (cost=1013959.84..1013961.84 rows=200 width=34)
          Group Key: entity_connections.from_id
          ->  Append  (cost=0.43..881488.54 rows=4817138 width=20)
                ->  Result  (cost=0.43..16881.37 rows=35595 width=20)
                      One-Time Filter: ($2 IS NOT NULL)
                      ->  Index Only Scan using entity_connections_from_id_connection_type on entity_connections  (cost=0.43..16881.37 rows=35595 width=20)
                            Index Cond: ((from_id >= $1) AND (from_id < $2))
                ->  Result  (cost=0.43..18361.80 rows=35595 width=20)
                      One-Time Filter: ($2 IS NOT NULL)
                      ->  Index Only Scan using entity_connections_to_id_connection_type on entity_connections entity_connections_1  (cost=0.43..18361.80 rows=35595 width=20)
                            Index Cond: ((to_id >= $1) AND (to_id < $2))
                ->  Result  (cost=0.00..417994.53 rows=2372974 width=20)
                      One-Time Filter: ($2 IS NULL)
                      ->  Seq Scan on entity_connections entity_connections_2  (cost=0.00..417994.53 rows=2372974 width=20)
                            Filter: (from_id >= $1)
                ->  Result  (cost=45494.98..404165.16 rows=2372974 width=20)
                      One-Time Filter: ($2 IS NULL)
                      ->  Bitmap Heap Scan on entity_connections entity_connections_3  (cost=45494.98..404165.16 rows=2372974 width=20)
                            Recheck Cond: (to_id >= $1)
                            ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..44901.74 rows=2372974 width=0)
                                  Index Cond: (to_id >= $1)
  CTE ups
    ->  Insert on entity_connection_stats_mv t  (cost=0.00..4.00 rows=200 width=34)
          Conflict Resolution: UPDATE
          Conflict Arbiter Indexes: entity_connection_stats_mv_pkey
          Conflict Filter: ((t.connection_count IS DISTINCT FROM excluded.connection_count) OR (t.vote_count IS DISTINCT FROM excluded.vote_count) OR (t.has_donation IS DISTINCT FROM excluded.has_donation) OR (t.has_vote IS DISTINCT FROM excluded.has_vote))
          ->  CTE Scan on agg  (cost=0.00..4.00 rows=200 width=34)
  CTE del_bounded
    ->  Delete on entity_connection_stats_mv d  (cost=616.47..39922.82 rows=19661 width=46)
          ->  Result  (cost=616.47..39922.82 rows=19661 width=46)
                One-Time Filter: ($2 IS NOT NULL)
                ->  Hash Anti Join  (cost=616.47..39922.82 rows=19661 width=46)
                      Hash Cond: (d.entity_id = a.entity_id)
                      ->  Bitmap Heap Scan on entity_connection_stats_mv d  (cost=609.97..39668.07 rows=19662 width=22)
                            Recheck Cond: ((entity_id >= $1) AND (entity_id < $2))
                            ->  Bitmap Index Scan on entity_connection_stats_mv_pkey  (cost=0.00..605.05 rows=19662 width=0)
                                  Index Cond: ((entity_id >= $1) AND (entity_id < $2))
                      ->  Hash  (cost=4.00..4.00 rows=200 width=56)
                            ->  CTE Scan on agg a  (cost=0.00..4.00 rows=200 width=56)
  CTE del_open
    ->  Delete on entity_connection_stats_mv d_1  (cost=6.50..119477.74 rows=1310741 width=46)
          ->  Result  (cost=6.50..119477.74 rows=1310741 width=46)
                One-Time Filter: ($2 IS NULL)
                ->  Hash Anti Join  (cost=6.50..119477.74 rows=1310741 width=46)
                      Hash Cond: (d_1.entity_id = a_1.entity_id)
                      ->  Seq Scan on entity_connection_stats_mv d_1  (cost=0.00..102921.29 rows=1310808 width=22)
                            Filter: (entity_id >= $1)
                      ->  Hash  (cost=4.00..4.00 rows=200 width=56)
                            ->  CTE Scan on agg a_1  (cost=0.00..4.00 rows=200 width=56)
  InitPlan 5
    ->  Aggregate  (cost=4.50..4.51 rows=1 width=8)
          ->  CTE Scan on ups  (cost=0.00..4.00 rows=200 width=0)
  InitPlan 6
    ->  Aggregate  (cost=442.37..442.38 rows=1 width=8)
          ->  CTE Scan on del_bounded  (cost=0.00..393.22 rows=19661 width=0)
  InitPlan 7
    ->  Aggregate  (cost=29491.67..29491.68 rows=1 width=8)
          ->  CTE Scan on del_open  (cost=0.00..26214.82 rows=1310741 width=0)
  InitPlan 8
    ->  Aggregate  (cost=4.50..4.51 rows=1 width=8)
          ->  CTE Scan on agg agg_1  (cost=0.00..4.00 rows=200 width=0)

### req:C2 oversight types incl co_sponsorship (official page) · custom · work_mem=4MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Limit  (cost=249.84..249.96 rows=49 width=179)
  ->  Sort  (cost=249.84..249.96 rows=49 width=179)
        Sort Key: amount_cents DESC NULLS LAST
        ->  Bitmap Heap Scan on entity_connections  (cost=44.90..248.46 rows=49 width=179)
              Recheck Cond: (((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))) OR ((to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))))
              Filter: ((connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])) AND ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text))))
              ->  BitmapOr  (cost=44.90..44.90 rows=51 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..22.26 rows=8 width=0)
                          Index Cond: ((from_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..22.61 rows=44 width=0)
                          Index Cond: ((to_id = 'ca610f24-c365-4a9a-8415-6bdb581e9e14'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))

### req:C2 at a cosponsored bill · custom · work_mem=4MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Limit  (cost=249.84..249.96 rows=49 width=179)
  ->  Sort  (cost=249.84..249.96 rows=49 width=179)
        Sort Key: amount_cents DESC NULLS LAST
        ->  Bitmap Heap Scan on entity_connections  (cost=44.90..248.46 rows=49 width=179)
              Recheck Cond: (((from_id = '703ed81b-8bab-42dc-8607-df9de1d8fbe6'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))) OR ((to_id = '703ed81b-8bab-42dc-8607-df9de1d8fbe6'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))))
              Filter: ((connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])) AND ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text))))
              ->  BitmapOr  (cost=44.90..44.90 rows=51 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..22.26 rows=8 width=0)
                          Index Cond: ((from_id = '703ed81b-8bab-42dc-8607-df9de1d8fbe6'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..22.61 rows=44 width=0)
                          Index Cond: ((to_id = '703ed81b-8bab-42dc-8607-df9de1d8fbe6'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))

### req:C2 at a median member · custom · work_mem=4MB;max_parallel_workers_per_gather=0;hash_mem_multiplier=1
Limit  (cost=3915.51..3916.76 rows=500 width=179)
  ->  Sort  (cost=3915.51..3917.87 rows=943 width=179)
        Sort Key: amount_cents DESC NULLS LAST
        ->  Bitmap Heap Scan on entity_connections  (cost=54.70..3868.92 rows=943 width=179)
              Recheck Cond: (((from_id = '1e6efe79-ed26-416d-aa75-908d6f9a1ff4'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))) OR ((to_id = '1e6efe79-ed26-416d-aa75-908d6f9a1ff4'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[]))))
              Filter: ((connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])) AND ((evidence_source IS NULL) OR (evidence_source <> 'external_relationships'::text) OR ((from_type <> 'official'::text) AND (to_type <> 'official'::text))))
              ->  BitmapOr  (cost=54.70..54.70 rows=988 width=0)
                    ->  Bitmap Index Scan on entity_connections_from_id_connection_type  (cost=0.00..22.26 rows=8 width=0)
                          Index Cond: ((from_id = '1e6efe79-ed26-416d-aa75-908d6f9a1ff4'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))
                    ->  Bitmap Index Scan on entity_connections_to_id_connection_type  (cost=0.00..31.96 rows=981 width=0)
                          Index Cond: ((to_id = '1e6efe79-ed26-416d-aa75-908d6f9a1ff4'::uuid) AND (connection_type = ANY ('{oversight,appointment,co_sponsorship,revolving_door,contract_award}'::connection_type[])))
```

## Appendix D2 — R6b, the arm's three statements in C0, F-s1 and P1

```text
== R6b the arm's three statements: C0 (the clone as it stands), F-s1 (the fill, unanalyzed), P1
     id     | state |                                                                                                                                                                                         shape
------------+-------+---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 arm:delete | C0    | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Right Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte gone)
 arm:delete | F-s1  | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Right Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte gone)
 arm:delete | P1    | Aggregate:Plain (InitPlan:ModifyTable:Delete on entity_connections <CTE gone> (Outer:Hash Join:Right Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte gone)
 arm:insert | C0    | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Hash Join:Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte added)
 arm:insert | F-s1  | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Hash Join:Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte added)
 arm:insert | P1    | Aggregate:Plain (InitPlan:ModifyTable:Insert on entity_connections <CTE added> (Outer:Hash Join:Anti (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte added)
 arm:update | C0    | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Hash Join:Inner (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte changed)
 arm:update | F-s1  | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Hash Join:Inner (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_type, Member:Bitmap Index Scan using entity_connections_evidence_source))))), Outer:CTE Scan cte changed)
 arm:update | P1    | Aggregate:Plain (InitPlan:ModifyTable:Update on entity_connections <CTE changed> (Outer:Hash Join:Inner (Outer:Seq Scan on _ec_cosponsors_set, Inner:Hash (Outer:Bitmap Heap Scan on entity_connections (Outer:BitmapAnd (Member:Bitmap Index Scan using entity_connections_evidence_source, Member:Bitmap Index Scan using entity_connections_type))))), Outer:CTE Scan cte changed)
(9 rows)
```

## Appendix E — R2b, R1b

```text
== R2b ANALYZE public.entity_connections, every run: seconds and blocks
     kind     | runs | min_s | median_s | max_s | min_blocks | max_blocks | avg_blocks_read
--------------+------+-------+----------+-------+------------+------------+-----------------
 plain        |   41 | 0.302 |    0.333 | 2.898 |      30011 |      30011 |           29544
 VERBOSE (M3) |    4 | 0.322 |    0.386 | 1.372 |      30011 |      30011 |           29732
(2 rows)
== R1b what refresh_connection_type_counts() would publish for co_sponsorship (MCV freq × reltuples), per set
  sset  | analyzes | true_count | min_est | avg_est | max_est | spread_pct_of_true
--------+----------+------------+---------+---------+---------+--------------------
 P      |       12 |     100000 |   92438 |  103231 |  114152 |               21.7
 N1     |       11 |     100001 |   89686 |  101398 |  115234 |               25.5
 N2600  |       11 |     102601 |   85123 |   98660 |  107153 |               21.5
 N25000 |       11 |     127601 |  115673 |  127712 |  144974 |               23.0
(4 rows)
```

## Appendix E2 — R7, R8

```text
== R7 M2: the writes each merge made, beside autovacuum's analyze line
   merge    |  ins  | upd | del | n_mod_since_analyze_would_be | autoanalyze_line | pct_of_line
------------+-------+-----+-----+------------------------------+------------------+-------------
 C0         | 96101 |   0 |   0 |                        96101 |           139856 |       68.71
 N1-pre     |     1 |   0 |   0 |                            1 |           141895 |        0.00
 N2600-pre  |  2600 |   0 |   0 |                         2600 |           142024 |        1.83
 N25000-pre | 25000 |   0 |   0 |                        25000 |           143005 |       17.48
(4 rows)
ROLLBACK
BEGIN
ANALYZE
ROLLBACK
 pg_stat_force_next_flush
--------------------------

(1 row)
== R8 the clone after
             arm_md5              |         pg_statistic_md5         | reltuples | relpages | relallvisible | ec_rows | cosp_edges | pc_rows | planted_left | incr_dirty
----------------------------------+----------------------------------+-----------+----------+---------------+---------+------------+---------+--------------+------------
 675d2a6836402c235107e0f8a1686ae8 | 1ec0be5900103178e6fc5033ab66cf8c |   7017675 |   329008 |        286963 | 7004626 |       3899 |    3906 |            0 |          0
(1 row)
```

## Appendix F — R1 snapshots and R2 timings

```text
== R1 snapshots
   state    |      at      | reltuples | relpages | relallvisible | xact_ins | xact_upd | xact_del | cosp_edges | cosp_mcv_freq | cosp_estimate | stat_md5
------------+--------------+-----------+----------+---------------+----------+----------+----------+------------+---------------+---------------+----------
 C0         | 02:41:55.091 |   6990279 |   329008 |        284193 |        0 |        0 |        0 |       3899 |      0.000833 |          5825 | 1ec0be59
 F-s1       | 02:42:20.474 |   6990279 |   329008 |        284193 |    96101 |        0 |        0 |     100000 |      0.000833 |          5825 | 1ec0be59
 P1         | 02:42:22.149 |   7118922 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.014767 |        105123 | ae71d13c
 P2         | 02:42:23.093 |   7098753 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.015767 |        111924 | 15974d0e
 P3         | 02:42:23.756 |   7099236 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.014133 |        100336 | 1e77505e
 P-r4       | 02:42:24.421 |   7101912 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.014867 |        105582 | 471b78cd
 P-r5       | 02:42:25.034 |   7090188 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.016100 |        114152 | f77dda1f
 P-r6       | 02:42:25.674 |   7109468 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.014300 |        101665 | 193b7372
 P-r7       | 02:42:26.357 |   7081426 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.015133 |        107166 | 08664ccc
 P-r8       | 02:42:27.029 |   7085615 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.014267 |        101088 | 6eaf97a9
 P-r9       | 02:42:27.637 |   7107790 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.013100 |         93112 | 64f56a1e
 P-r10      | 02:42:28.247 |   7094531 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.013833 |         98141 | 4fd62aad
 P-r11      | 02:42:28.875 |   7092404 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.013033 |         92438 | f07931b3
 P-r12      | 02:42:29.637 |   7092261 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.015233 |        108039 | cc70db61
 N1-pre     | 02:42:29.924 |   7092261 |   329008 |        287645 |    96101 |        0 |        0 |     100000 |      0.015233 |        108039 | cc70db61
 N1-s1      | 02:42:30.336 |   7092261 |   329008 |        287645 |    96102 |        0 |        0 |     100001 |      0.015233 |        108039 | cc70db61
 N1-s2      | 02:42:30.944 |   7126280 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.015100 |        107607 | 6603b642
 N1-r3      | 02:42:31.593 |   7097317 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.014600 |        103621 | 46014395
 N1-r4      | 02:42:32.613 |   7100245 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.014033 |         99640 | c057ed5a
 N1-r5      | 02:42:33.261 |   7117924 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.012600 |         89686 | 44bdf903
 N1-r6      | 02:42:33.940 |   7097810 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.015367 |        109070 | 316010aa
 N1-r7      | 02:42:34.536 |   7098578 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.016233 |        115234 | 971afb6e
 N1-r8      | 02:42:35.150 |   7110444 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.014400 |        102390 | 8102bd0b
 N1-r9      | 02:42:35.771 |   7124284 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.012967 |         92378 | 2a0b9fe4
 N1-r10     | 02:42:36.395 |   7135898 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.014033 |        100140 | 77daab6b
 N1-r11     | 02:42:36.997 |   7076578 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.014133 |        100016 | 18035bd1
 N1-r12     | 02:42:37.646 |   7098677 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.013467 |         95596 | 382d2e4f
 N2600-pre  | 02:42:37.989 |   7098677 |   329008 |        287644 |    96102 |        0 |        0 |     100001 |      0.013467 |         95596 | 382d2e4f
 N2600-s1   | 02:42:38.515 |   7098677 |   329008 |        287644 |    98702 |        0 |        0 |     102601 |      0.013467 |         95596 | 382d2e4f
 N2600-s2   | 02:42:39.135 |   7106463 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013633 |         96885 | 04fc3236
 N2600-r3   | 02:42:39.744 |   7118680 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.014433 |        102746 | d05fc671
 N2600-r4   | 02:42:40.327 |   7092393 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.014933 |        105913 | db856e3a
 N2600-r5   | 02:42:40.913 |   7065063 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.015167 |        107153 | f1e6021f
 N2600-r6   | 02:42:44.181 |   7103820 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013700 |         97322 | 56248783
 N2600-r7   | 02:42:44.783 |   7133190 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.011933 |         85123 | 6fe05b42
 N2600-r8   | 02:42:45.383 |   7092316 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.014367 |        101893 | 17538284
 N2600-r9   | 02:42:45.982 |   7106255 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013033 |         92618 | 3b7f0fb7
 N2600-r10  | 02:42:46.581 |   7109062 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013533 |         96209 | ee33e323
 N2600-r11  | 02:42:47.163 |   7081053 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.014733 |        104328 | 437ce036
 N2600-r12  | 02:42:47.739 |   7147743 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013300 |         95065 | bdf971ed
 N25000-pre | 02:42:48.602 |   7147743 |   329008 |        287580 |    98702 |        0 |        0 |     102601 |      0.013300 |         95065 | bdf971ed
 N25000-s1  | 02:42:50.092 |   7147743 |   329008 |        287580 |   123702 |        0 |        0 |     127601 |      0.013300 |         95065 | bdf971ed
 N25000-s2  | 02:42:50.735 |   7129121 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.019400 |        138305 | 871fee0d
 N25000-r3  | 02:42:51.371 |   7102833 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.018933 |        134480 | a163fcdb
 N25000-r4  | 02:42:51.971 |   7147951 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.019033 |        136049 | d68b2e22
 N25000-r5  | 02:42:52.574 |   7146613 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.017867 |        127686 | 4a68662b
 N25000-r6  | 02:42:53.174 |   7158841 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.017500 |        125280 | ce5b4dd9
 N25000-r7  | 02:42:53.794 |   7147808 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.016600 |        118654 | 82d7ea9b
 N25000-r8  | 02:42:54.402 |   7111069 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.016267 |        115673 | ef9c2734
 N25000-r9  | 02:42:54.992 |   7195361 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.016300 |        117284 | 344bc975
 N25000-r10 | 02:42:55.581 |   7182892 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.017067 |        122588 | 7b5170f8
 N25000-r11 | 02:42:56.165 |   7145834 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.017333 |        123861 | 09bb0a33
 N25000-r12 | 02:42:56.759 |   7106551 |   329008 |        286963 |   123702 |        0 |        0 |     127601 |      0.020400 |        144974 | 6efe69d2
(53 rows)
== R2 timings and blocks (M3; the merges and the plant)
     step     | seconds | blocks_fetched | blocks_hit | blocks_read
--------------+---------+----------------+------------+-------------
 plant        |   5.833 |              0 |          0 |           0
 F:merge      |   5.927 |         103926 |     101188 |        2738
 a1           |   1.372 |          30011 |        246 |       29765
 a2           |   0.383 |          30011 |        276 |       29735
 a3           |   0.389 |          30011 |        299 |       29712
 P-r4         |   0.373 |          30011 |        332 |       29679
 P-r5         |   0.350 |          30011 |        320 |       29691
 P-r6         |   0.381 |          30011 |        373 |       29638
 P-r7         |   0.386 |          30011 |        404 |       29607
 P-r8         |   0.405 |          30011 |        410 |       29601
 P-r9         |   0.342 |          30011 |        443 |       29568
 P-r10        |   0.329 |          30011 |        476 |       29535
 P-r11        |   0.363 |          30011 |        472 |       29539
 P-r12        |   0.491 |          30011 |        530 |       29481
 N1:merge     |   0.394 |           7628 |       7479 |         149
 aN1          |   0.350 |          30011 |        530 |       29481
 N1-r3        |   0.378 |          30011 |        551 |       29460
 N1-r4        |   0.755 |          30011 |        571 |       29440
 N1-r5        |   0.371 |          30011 |        598 |       29413
 N1-r6        |   0.402 |          30011 |        659 |       29352
 N1-r7        |   0.326 |          30011 |        684 |       29327
 N1-r8        |   0.347 |          30011 |        706 |       29305
 N1-r9        |   0.353 |          30011 |        668 |       29343
 N1-r10       |   0.342 |          30011 |        754 |       29257
 N1-r11       |   0.333 |          30011 |        767 |       29244
 N1-r12       |   0.385 |          30011 |        784 |       29227
 N2600:merge  |   0.507 |          10419 |      10353 |          66
 aN2600       |   0.335 |          30011 |        235 |       29776
 N2600-r3     |   0.331 |          30011 |        285 |       29726
 N2600-r4     |   0.315 |          30011 |        327 |       29684
 N2600-r5     |   0.322 |          30011 |        317 |       29694
 N2600-r6     |   2.898 |          30011 |        319 |       29692
 N2600-r7     |   0.319 |          30011 |        331 |       29680
 N2600-r8     |   0.329 |          30011 |        373 |       29638
 N2600-r9     |   0.332 |          30011 |        377 |       29634
 N2600-r10    |   0.321 |          30011 |        410 |       29601
 N2600-r11    |   0.310 |          30011 |        455 |       29556
 N2600-r12    |   0.311 |          30011 |        488 |       29523
 N25000:merge |   1.472 |          34670 |      34051 |         619
 a4           |   0.322 |          30011 |        295 |       29716
 N25000-r3    |   0.352 |          30011 |        315 |       29696
 N25000-r4    |   0.311 |          30011 |        347 |       29664
 N25000-r5    |   0.315 |          30011 |        364 |       29647
 N25000-r6    |   0.312 |          30011 |        396 |       29615
 N25000-r7    |   0.325 |          30011 |        389 |       29622
 N25000-r8    |   0.326 |          30011 |        429 |       29582
 N25000-r9    |   0.303 |          30011 |        432 |       29579
 N25000-r10   |   0.309 |          30011 |        475 |       29536
 N25000-r11   |   0.306 |          30011 |        514 |       29497
 N25000-r12   |   0.302 |          30011 |        555 |       29456
(50 rows)
CREATE TABLE
INSERT 0 10
```

## Appendix G — ANALYZE VERBOSE and the merge NOTICEs

```text
NOTICE:  [fix1458-measure] no-ANALYZE arm: live 675d2a6836402c235107e0f8a1686ae8 → cut 26f4de896c05a54ed17409a588148472
NOTICE:  [cosponsors] merge: deleted 0 / updated 0 / inserted 96101 / untouched 3899
INFO:  analyzing "public.entity_connections"
INFO:  "entity_connections": scanned 30000 of 329008 pages, containing 649126 live rows and 36555 dead rows; 30000 rows in sample, 7118922 estimated total rows
INFO:  analyzing "public.entity_connections"
INFO:  "entity_connections": scanned 30000 of 329008 pages, containing 647287 live rows and 37375 dead rows; 30000 rows in sample, 7098753 estimated total rows
INFO:  analyzing "public.entity_connections"
INFO:  "entity_connections": scanned 30000 of 329008 pages, containing 647331 live rows and 35748 dead rows; 30000 rows in sample, 7099236 estimated total rows
NOTICE:  [cosponsors] merge: deleted 0 / updated 0 / inserted 1 / untouched 100000
NOTICE:  [cosponsors] merge: deleted 0 / updated 0 / inserted 2600 / untouched 100001
NOTICE:  [cosponsors] merge: deleted 0 / updated 0 / inserted 25000 / untouched 102601
INFO:  analyzing "public.entity_connections"
INFO:  "entity_connections": scanned 30000 of 329008 pages, containing 650056 live rows and 36078 dead rows; 30000 rows in sample, 7129121 estimated total rows
```
