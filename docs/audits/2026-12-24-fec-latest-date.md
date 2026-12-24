# The latest-gift date is chosen as text, month first (cc-463, 2026-12-24)

FIX-1535. How many donations carry the wrong date, what correcting them in one
landing would rewrite, and who reads the date. Measured on FEC's real 2026 files
on a workstation. No statement was sent to prod, and nothing was written to it
or to R2.

## In short

- **638,605 of cycle 2026's 2,736,665 donation rows carry the wrong date,
  23.3 %.** That is 32.0 % of gifts to committees, 15.7 % of individual gifts to
  candidates and 17.3 % of PAC gifts to candidates.
- **99.8 % of them say 2025 and should say 2026.** The median error is about
  nine months. Amounts and counts are right.
- **The right rule is built and off** (`FEC_LATEST_DATE_RULE=date`). Turning it
  on rewrites those rows at once. A Sunday changes 96,064 to 234,587 today.
- **It took any year FEC prints,** and would have moved three donations to one
  candidate to the year 3312. Since cc-467 it refuses a date after the file's own
  day: see [The bound](#the-bound-cc-467).

## The fault

FEC writes a date as `MMDDYYYY`. Two aggregations kept the largest one as text,
so the month is compared first and the year last: `12152025` beats `06012026`.
At `99f0da0a`:

- `fec-bulk/indiv.ts:666`, both individual routes:
  `maxDt: (b.maxDt ?? "") > (a.maxDt ?? "") ? b.maxDt : a.maxDt,`
- `fec-bulk/index.ts:1100`, PAC gifts:
  `if (dtStr && dtStr > (existing.latestDate ?? "")) existing.latestDate = dtStr;`

The writers store the winner as `financial_relationships.occurred_at`. A row is
one giver, one recipient and one cycle, so it has one date for all its gifts.

Every date comparison under `fec-bulk/` and in the scripts that import it:

| site | form there | |
|---|---|---|
| `indiv.ts:666` | raw | **wrong** |
| `index.ts:1100` | raw | **wrong** |
| `indep-exp.ts:295, 328` | ISO | right |
| `writer.ts:1009, 1121, 1254, 1466, 1572` | ISO | right |
| `scripts/fec-phase0-floor-measure.ts:178-180` | turned to `YYYYMMDD` first | right |

`lib/external-sort.test.ts:47` holds a copy of the text comparison as its sample
fold. It tests the sort and stores nothing.

## The measure

The real individual stage ran twice over the whole file, once a rule, and the
real PAC aggregation twice.

| file | FEC's `Last-Modified` | bytes | from |
|---|---|---|---|
| `indiv26.zip` | Sun 20 Dec 2026 19:18:23 | 2,759,390,982 | R2, read only |
| `pas226.zip` | Sun 20 Dec 2026 19:18:54 | 10,097,372 | R2, read only |
| `ccl26.zip` | Wed 23 Dec 2026 06:43:36 | 91,869 | fec.gov |
| `cm26.zip` | Wed 23 Dec 2026 06:43:32 | 888,703 | fec.gov |

The candidate ids came from the local clone, restored 2026-08-10. Against prod's
own 12-20 run of the same file, committee pairs are equal at 1,272,186.
Candidate pairs are 1,336,316 against 1,359,104, because the clone knows fewer
candidates. At the same share, prod's candidate route would move about 213,400
rows and not 209,829.

**The two runs differ by the date alone.** `fec-aggregate-diff.mjs` read 0 new,
0 gone, 0 with cents moved and 0 with count moved, over 3,824,497 groups.

### How many

| route | pairs | wrong | share | pairs at $200 | wrong | share |
|---|---|---|---|---|---|---|
| individual → candidate | 1,780,562 | 246,749 | 13.86 % | 1,336,316 | **209,829** | **15.70 %** |
| individual → committee | 2,043,935 | 485,884 | 23.77 % | 1,272,186 | **406,609** | **31.96 %** |
| PAC → candidate | 128,522 | 22,170 | 17.25 % | 128,163 | **22,167** | **17.30 %** |

Only a pair at $200 or more becomes a row.

### Which years

Pairs at $200, by the year each rule keeps:

| route | year | text (today) | date |
|---|---|---|---|
| individual → candidate | 2025 | 552,138 | 343,202 |
| | 2026 | 782,784 | 992,247 |
| individual → committee | 2025 | 809,834 | 404,223 |
| | 2026 | 461,559 | 867,770 |
| PAC → candidate | 2025 | 65,715 | 43,582 |
| | 2026 | 62,424 | 84,577 |

Half of the committee rows dated 2025 had a gift in 2026.

| moved from → to | individual | PAC |
|---|---|---|
| 2025 → 2026 | 615,300 | 22,147 |
| 2024 → 2025 | 741 | 13 |
| 2024 → 2026 | 278 | 6 |
| 2023 → 2025 or 2026 | 109 | 1 |
| 2025 → **3312** | **3** | 0 |
| any other | 7 | 0 |

### Which months the right date falls in

| 2026 | individual | PAC |
|---|---|---|
| January | 18,628 | 994 |
| February | 22,483 | 2,278 |
| March | 35,432 | 4,847 |
| April | 24,004 | 1,704 |
| May | 27,556 | 2,434 |
| June | 40,936 | 3,569 |
| July | 33,735 | 1,614 |
| August | 43,454 | 1,223 |
| **September** | **245,088** | 3,343 |
| October | 87,374 | 145 |
| November | 36,984 | 2 |

The other moved rows, 764 individual and 14 PAC, land outside 2026.

The distance between the two dates: median 274 days and 90th percentile 333 for
individuals, 266 and 350 for PACs.

### The widest

Giver cut to eight characters. The first three are FEC's typing errors.

| giver | recipient | dollars | gifts | text | date | days |
|---|---|---|---|---|---|---|
| `COLEMANO` | H8TX21307 | 550 | 3 | 2025-03-03 | 3312-01-01 | 470,005 |
| `BREWER J` | H8TX21307 | 1,078 | 28 | 2025-08-04 | 3312-01-01 | 469,851 |
| `WHITE ST` | H8TX21307 | 764 | 33 | 2025-08-07 | 3312-01-01 | 469,848 |
| `BLACK DI` | C00931220 | 481 | 6 | 2020-10-16 | 2026-01-13 | 1,915 |
| `FRENCH S` | S6NC00407 | 1,000 | 3 | 2022-07-21 | 2026-05-29 | 1,408 |
| `WOO JEFF` | H8CA11116 | 1,600 | 3 | 2023-05-15 | 2026-05-13 | 1,094 |

The next 14 run from 1,084 days down to 1,054. All but one are gifts to
H8CA11116, dated 2023 today and 2026 by the right rule. The run line below
prints them. Among PACs the widest is 670 days (`C0015888` to H4NC13116).

### Dates no gift can have

Pairs at $200 dated after the file itself (2026-12-20): **3 today, 6 under the
right rule**, all on the candidate route. `parseFecDate` accepts any eight
digits. Text hides a mistyped year unless its month and day also win; the right
rule always picks the largest year. 24 committee pairs have no date at all, and
the writer stores January 1 of the cycle year for them under either rule.

## What the clone holds

Donation rows of cycle 2026 by the year of `occurred_at`. Read from the clone
restored **2026-08-10 05:41Z**, so it is prod four and a half months ago.

| route | before 2025 | 2025 | 2026 | later | rows |
|---|---|---|---|---|---|
| individual → official | 1,681 | 492,869 | 357,948 | 1 (2036) | 852,499 |
| individual → committee | 268 | 453,386 | 201,994 | 0 | 655,648 |
| PAC → official | 25 | 89,789 | 41,234 | 0 | 131,048 |

A row can move only if it is dated before its true latest gift, so nearly every
mover is in the 2025 column. That was 1,036,044 rows in August. The file read
today puts the movers at 638,605.

## What turning it on sets off

**When.** The two aggregations would not move on the same night.

- **PAC rows move on the first `fec` phase after the setting,** a Saturday
  included, in every listed cycle. That is 2026's 22,167, and 2024's, which were
  not measured.
- **Individual rows move at the next drop.** The stage is skipped while FEC's
  file is no newer than our watermark.
- **Not while a resume is pending.** A resumed night skips the rows its cursor
  has passed, and those would keep the old date until the next drop. (Since
  cc-467 a resumed night keeps the rule its landing began with.)

**How many.** 638,605 rows of cycle 2026, against 96,064 to 234,587 changed on a
Sunday now (`2026-12-22-fec-landing-read.md`, G1). Some of them would have been
rewritten that night anyway, for a new gift. `skipUnchangedRows` compares
`occurred_at`, so a moved date alone is enough to write the row.

**What follows.** Each write fires `financial_relationships_updated_at`
(`BEFORE UPDATE`, `set_updated_at()`), and `updated_at` is how the consumers find
work. The movers are 485,288 individual givers, 1,992 PACs and up to 5,514
recipients.

| consumer | what it takes up | what a moved date alone makes it write |
|---|---|---|
| donation edges (`rebuild_ec_donations_incr_window`) | every edge of each touched giver | the edges whose first date, last date or evidence order moved |
| donor rollup (`donor_rollup_rebuild_bulk`) | each touched official | deletes and re-inserts that official's rows, with the same values |
| party rollup (`donor_party_rollup_rebuild_donors`) | each touched giver | the same: delete and re-insert, same values |
| inbound rollup (`refresh_fe_inbound_rollup_unit`) | each touched committee | the same: delete and re-insert, same values |
| giver and receiver totals (`run_fe_totals_crawl`) | each touched giver and recipient | nothing: it writes only a total that differs |
| size tags (`run_rule_taggers('weekly')`) | a signature over all donations | recomputes; the amounts give the same tags |
| pre-vote tag (`run_rule_taggers('daily')`) | all donations, every day | adds and removes tags: see below |
| agency staffing | contracts and grants only | nothing |

So most of the work that follows rewrites rows with the values they had.

**Building "land only what changed" (FIX-1533) first makes this harder.** Two
kept aggregates made by different rules differ by 616,438 pairs at $200 that FEC
did not change. Each manifest now names its rule (`latest_date_rule`).

## Who reads the date

Every SQL function whose body names `occurred_at` (20 on the clone), and every
use under `apps/` and `packages/`:

| reader | what it does with a donation's date | wrong today |
|---|---|---|
| `rebuild_pre_vote_timing_tags_scan` | tags a giver whose gift came 1 to 91 days before a vote by its recipient | **yes, both ways:** a tag from a 2025 vote that the latest gift did not precede, and none for the 2026 vote it did. 720,256 givers carry it on the clone |
| the donation arms of `entity_connections` | keep an edge's first date (`occurred_at`) and last (`ended_at`), and order its evidence by date | yes: both dates |
| the graph's connection sheet (`EdgeSheet.tsx:139`) | prints "Date" on a donation edge when the graph is centred on a giver or committee, or expanded a step | **yes, and a visitor sees it.** It is the edge's first date: the oldest cycle's row |
| the graph's CSV download (`csv.ts:95`) | the `occurred_at` column | yes, the same date |
| the graph centred on an official | takes donations from the donor rollup, which has no date | no |
| official, donor and home pages; the graph's other views | read donation amounts, never the date | no |
| `get_agency_page_live`, `get_jurisdiction_page_live`, the donor page's awards | the date of contracts and grants | no: not FEC rows |

- **The pre-vote tag is the one analysis that sets a gift beside a vote.** Its
  visibility is `internal`. No page or route shows it: each read of `entity_tags`
  under `apps/` is of officials or proposals, or leaves internal tags out.
- **It has a limit the right rule does not lift.** A row has one date for a whole
  cycle, so the tag tests the latest gift only.
- **No page sorts donations by date,** and there is no donation timeline.

## Not measured

- **The closed cycles, 2020 to 2024.** They have the same fault: their files span
  two years too. The nightly would correct 2024's PAC rows as it loads them. It
  does not load the closed cycles' individual files, so those rows would stay.
- Prod's own rows. The clone and the file bound them.
- How many pre-vote tags would be added and removed.
- How long the landing or the work after it would take.

## The bound (cc-467)

Added 2026-12-24. The rule is still off. It turns on for the drop of Sunday
2027-01-10, by a later prompt.

### What was built

- **A date after the file's own day is refused under `date`.** The file's day is
  the UTC day of its FEC `Last-Modified`: the indiv file's for individual gifts,
  the pas2 file's for PAC gifts, and the run's own day where the HEAD failed.
- **It is refused as the row is read** (`admitFecDate`), not where two gifts are
  combined. A pair with one gift is never combined.
- **A pair left with no date stores January 1 of the cycle year,** by the same
  line of each writer that the 24 dateless pairs take.
- **There is no lower bound.** A gift dated before the cycle's first day is kept,
  as it is today.
- **A landing keeps the rule it began with.** The run state carries
  `latest_date_rule`. A resumed night reads it there, and a state without the
  field is `text`. The PAC rows have no cursor and are all sent every run, so
  they follow the setting.
- **The kept aggregate names the bound** (`latest_date_bound`, null under
  `text`), and `fec-aggregate-diff.mjs` prints it.
- **Under `text` nothing changed.** The records pinned at `99f0da0a` are the same
  with a bound handed in.

### What it refuses on the real files

The individual stage ran once more over the same extracted file, under `date`
with the bound of 2026-12-20.

**Six pairs, all at $200 and all gifts to candidates.** Between the rule without a
bound and the rule with it, `fec-aggregate-diff.mjs` read those six dates and
nothing else: 0 new, 0 gone, 0 with cents moved, 0 with count moved, over
3,824,497 groups.

| giver | recipient | dollars | gifts | `text` (today) | `date`, no bound | `date` with it |
|---|---|---|---|---|---|---|
| `BREWER J` | H8TX21307 | 1,078 | 28 | 2025-08-04 | 3312-01-01 | 2025-08-04 |
| `COLEMANO` | H8TX21307 | 550 | 3 | 2025-03-03 | 3312-01-01 | 2025-03-03 |
| `WHITE ST` | H8TX21307 | 764 | 33 | 2025-08-07 | 3312-01-01 | 2025-08-07 |
| `SMITH SH` | H6GA01166 | 3,000 | 2 | 2026-12-31 | 2026-12-31 | 2025-12-19 |
| `ROSNER R` | H6IL09228 | 500 | 1 | 2027-08-21 | 2027-08-21 | none: stores 2026-01-01 |
| `PATEL PR` | H8TN02119 | 1,000 | 1 | 2036-03-05 | 2036-03-05 | none: stores 2026-01-01 |

**A near-future typing error is refused only until its day comes.** The bound moves
with each file, so `SMITH SH`'s 2026-12-31 is accepted from the first file
published on or after that day.

Against today's rule the bounded one moves the same totals as cc-463 measured,
**209,829** candidate pairs and **406,609** committee pairs at $200. Three are not
the same pairs: the three dated 3312 no longer move, and the last three above now
do.

Pairs at $200 dated before the cycle's first day, which nothing refuses:

| route | first day | text (today) | bounded |
|---|---|---|---|
| individual → candidate, 2026 | 2025-01-01 | 1,392 | 862 |
| individual → committee, 2026 | 2025-01-01 | 769 | 169 |
| PAC → candidate, 2026 | 2025-01-01 | 24 | 4 |
| PAC → candidate, 2024 | 2023-01-01 | 13 | 3 |

Every date the 2026 individual run kept is a day on the calendar.

### 2024's PAC file

`pas224.zip`, `Last-Modified` Sun 20 Dec 2026 21:55:34, 24,733,914 bytes, from
fec.gov: R2's copy was older. The candidate ids are the clone's, 19,437.

| PAC → candidate | pairs | wrong | share | pairs at $200 | wrong | share | refused |
|---|---|---|---|---|---|---|---|
| 2026 | 128,522 | 22,170 | 17.25 % | 128,163 | **22,167** | **17.30 %** | 0 |
| 2024 | 137,566 | 24,057 | 17.49 % | 136,929 | **24,053** | **17.57 %** | 0 |

Of 2024's, 24,043 say 2023 and should say 2024. The median error is 275 days.

### What turning it on would move

On the 12-20 files:

| when | rows |
|---|---|
| the first `fec` phase after the setting | 46,220 PAC rows: 22,167 of 2026 and 24,053 of 2024 |
| the drop | 616,438 individual rows: 209,829 to candidates and 406,609 to committees |

### Not re-read

- Prod's own rows, and 2020's and 2022's PAC files. The nightly lists neither.
- 2024's individual file. The nightly does not load it, so those rows would stay.

## To repeat it

```bash
pnpm --filter @civitics/data data:fec:latest-date -- --step fetch  --work <dir> [--cycle 2026]
pnpm --filter @civitics/data data:fec:latest-date -- --step inputs --work <dir>
pnpm --filter @civitics/data data:fec:latest-date -- --step stage  --work <dir> --rule text
pnpm --filter @civitics/data data:fec:latest-date -- --step stage  --work <dir> --rule date
pnpm --filter @civitics/data data:fec:latest-date -- --step stage  --work <dir> --rule bounded
pnpm --filter @civitics/data data:fec:latest-date -- --step moved  --work <dir> [--older date --newer bounded]
pnpm --filter @civitics/data data:fec:latest-date -- --step pac    --work <dir>
node scripts/fec-aggregate-diff.mjs <dir>/text <dir>/bounded
```

`date` has no bound; `bounded` is what the pipeline runs under
`FEC_LATEST_DATE_RULE=date`. The `stage` runs can go side by side: 5.5 to 6
minutes, 2 GB of memory each and 10 GB of disk for 2026's file. For a PAC file
alone, give `fetch` and `inputs` `--only pas2` and run `pac`: ten seconds.
