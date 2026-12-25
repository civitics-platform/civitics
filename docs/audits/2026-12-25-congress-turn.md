# The Congress turn, read (cc-478, no code changed)

Read 2026-12-25 08:21–08:45Z at `5faabbdd`: the tree, the local clone through
`node scripts/db-query.mjs --local`, and five outside GETs (§3). No prod
contact. Counts marked "clone" are the clone's, whose House rolls end
2026-09-16. Prod's own numbers are quoted from committed files and named.

**The 120th Congress convenes Sunday 2027-01-03 at 17:00Z. The first nightly
after it starts at 21:00Z that day.**

Filed from this read: FIX-1552 (the nightly's Congress) and FIX-1553 (the
graph's district map).

**Verdict**

- **No site writes a wrong row from 01-03 as written.** The votes pipeline goes
  on reading the 119th and asks for nothing of the 120th: no bill, no House
  roll, no Senate roll. Every night closes `complete` and nothing goes red.
- **The members' list turns by itself**, on the night Congress.gov changes it.
- **Missed votes can be read later. Some missed bills cannot:** the bills step
  reads only the 50 most recently updated of each kind.
- **Two traps wait for whoever turns the number.** senate.gov answers a request
  for the 120th's vote list with the 119th's list and a 200. And the votes
  pipeline never compares a roll file's own Congress with the one it asked for.

## 1. The census

How it was taken: every `117`–`120`, every year literal and every year
derivation in `packages/`, `apps/`, `scripts/` and `.github/workflows/`, with
comments stripped; then every SQL body in `public` on the clone (331 functions,
3 views, 13 materialized views) and its CHECK constraints, index definitions,
column defaults, policies and `pipeline_state` keys.

**No SQL body carries the number.** 0 of the 331 functions hold `119`,
`senate-1…` or a year from 2025 to 2027. Three derive or order by a Congress;
they are in the second table.

### 1a. Sites that hold the number

Paths are under `packages/data/src/pipelines/` unless they start with
`packages/` or `apps/`.

| site | what it decides | on 2027-01-04, as written |
|---|---|---|
| `congress/members.ts:10`, `:14` | `SITTING_CONGRESS = 119`; `CURRENT_CONGRESS` is `CONGRESS_OVERRIDE` or that | stays 119 |
| `congress/votes.ts:812` | the bills lists, `bill/119/<type>`, 50 of each of four kinds | reads the 119th's; **asks for no 120th bill** |
| `congress/votes.ts:848`–`849` | the Congress stamped on each listed bill | 119, right for what it reads |
| `congress/votes.ts:876`–`880` | the House's two years | 2025 and 2026; **asks for no 2027 roll** |
| `congress/votes.ts:965`–`986` | a House roll's bill key and mint | from the constant, not from the file's `<congress>`; right while the years match |
| `congress/votes.ts:1101`, `:1134`–`1143`, `:1165` | the Senate's stored ids, folder, file and bill keys | `vote1191` and `vote1192`; **asks for no 120th roll** |
| `congress/votes.ts:1120`, `:1259` | the Senate's record of unstored rolls | `congress_votes:senate_rolls:119` |
| `congress/votes.ts:786`, `congress/votes-maps.ts:195` | the short-roll guard: on only when the two constants are equal | on, for the 119th |
| `congress/votes-reread.ts:448`, `:784` | which short Senate rolls `--chamber senate` takes; which unmatched members are named | the 119th's only (run by hand) |
| `congress/votes-backfill.ts:25` | `[117, 118, 119]` | no 120th (run by hand) |
| `packages/data/src/scripts/promote-former-members.ts:184` | the `--cross-check` roster | the 119th's (run by hand) |
| `districts-tiger/index.ts:39`, `:200`, `:226`, `:255` | TIGER 2024, `cd119`, the property `CD119FP`, the default `cd_session` | the 119th's shapes (run by hand). **Moving `CD_SESSION` alone loads nothing:** a `cd120` file has no `CD119FP`, so every feature is skipped |
| `packages/data/src/scripts/bake-district-maps.ts:313`, `bake-district-maps-lib.ts:19`, `:56` | the same `CD119FP`, `cd119` and 2024, for the drawn maps | the 119th's shapes (run by hand) |
| `jurisdictions-boundary-backfill/index.ts:65` | TIGER 2024 | no change (run by hand) |
| `apps/civitics/src/lib/district-maps/layers-2024.ts:17` | `MAP_YEAR = 2024`, the files under `public/maps/2024/` | the 119th's lines, with the 120th's members on them |
| `.github/workflows/egress-probe.yml:51` | a probe's default URLs | still valid; a diagnostic run by hand |

### 1b. Sites that derive it

| site | from | on 2027-01-04 |
|---|---|---|
| `agency-leadership/index.ts:269`–`281` | the run's day; both Congresses for the first 60 days | turns by itself; its first run after the turn is Sat 01-09 |
| `congress/vote-roll-row.ts:125` | the roll id's shape | turns by itself |
| `congress/bill-details-parse.ts:114`, `bill-details.ts:400`, the CRS walker | the bill key | turns by itself, once a 120th bill is stored |
| `apps/civitics/src/lib/official-votes.ts:318` | a vote's date | turns by itself |
| `apps/civitics/src/lib/official-bills.ts:32` | now, at 00:00Z on 3 January | turns 17 hours early, harmlessly: the control lists only a Congress that holds a row (`:327`) |
| SQL `official_votes_page` | `make_date(1787 + 2 * p_congress, 1, 3)` | turns by itself |
| SQL `get_institution_recent_votes` | orders by `vote_rolls.congress` | turns by itself |
| SQL `cron_prev_slot`, `cron_next_slot` | the year of the instant asked about | not a Congress; right across a year end |

### 1c. Sites that turn on the calendar and touch the turn

| site | what happens |
|---|---|
| `congress/votes.ts:1252`, `congress/senate-unstored.ts:174` | **closes the 119th's Senate session on 1 January, two days before it ends** (§5) |
| `apps/civitics/src/lib/term-line.ts:64` | from 01-03 a Representative's record whose end is 2027-01-03 reads as ended, sitting or not, until the feed gives the new term. Clone: 436 rows |
| `apps/civitics/app/api/officials/claim/_lib.ts` `computeExpiry` | an official's claimed access ends at the stored term end. A re-elected Representative's access lapses on 01-03 and has to be granted again |
| `integrity-audit/checks/officials.ts:27`, `:71` | expects exactly 100 senators and 441 House members. It reports an error and exits 0. First after the turn: Tue 01-05 17:00Z. Prod's last one (12-22) read 100 and 438 |
| `congress/committees.ts:358`–`369` | replaces members only for a committee the feed lists. A committee missing from the new file keeps its 119th members (weekly; first after the turn Sat 01-09) |
| `elections/index.ts:34` | one next-election date for every federal official, senators included; it moved to 2028-11-07 after this November's election, and 01-03 changes nothing |

Yearly values that have nothing to do with Congress are in
`docs/OPERATIONS.md` §What turns with the calendar.

## 2. The nightly as written, night by night

The nightly starts at 21:00Z and takes the next UTC day as its own
(`NIGHTLY_SLOT_OFFSET_HOURS` 3). So **Sat 01-02 21:00Z is the weekly run** and
Sun 01-03 21:00Z is an ordinary weekday run.

| night | fetched | not fetched | the `congress_votes` row |
|---|---|---|---|
| Sat 01-02 | the members' list; 119th bills; 2025 and 2026 House rolls; Senate gaps | the Senate's new rolls, if Friday's run closed the session (§5) | `complete` |
| Sun 01-03 | the same | **every 120th bill and roll.** The House can hold rolls that afternoon: `2021-house-003` is dated Sunday 2021-01-03, `2025-house-003`–`005` 2025-01-03 | `complete`; `rows_inserted` 0 or a late 119th roll; `rows_updated` up to 200, the 119th's bills |
| Mon 01-04 | the same | the same | the same |
| the first night after a 120th roll | the same | that roll | the same; nothing in the row says a roll was held |

The first two House rolls of a Congress would not be stored in any case: they
are the quorum call and the Speaker's election and name no bill. The clone's
2021 and 2025 both begin at roll 3; its 2023 begins at roll 21, on 01-09. The
Senate's first stored rolls are dated 2021-01-20, 2023-01-23 and 2025-01-09.

**What the canary and the receipts would show: nothing.**

- No watch list names `congress_votes`: not `rollup_watch_overrides`, not
  `job_registry`.
- The receipts print one line about votes, and only when a roll was skipped for
  want of a bill (`receipts-format.ts:496`).
- The row's `rows_updated` stays above zero because the 119th's bills keep
  being updated.
- The vote-rolls unit takes its work from stored votes, so with none it rests
  and reads as healthy.

**So the run completes with nothing new, and it looks like a recess.** One
thing could go red, and it belongs to the members' turn: `votes.ts:778` throws
when fewer than 90 active senators have rows (`votes-maps.ts:154`). If
Congress.gov drops the departed senators some nights before it lists the new
ones, and more than ten left, `congress_votes` fails and the phase exits 1
until the list is whole.

## 3. What the sources serve for the 120th today

One GET each, no retry, 2026-12-25 08:26:12–08:26:36Z, from this machine. The
nightly runs on GitHub's, where senate.gov has been answering 403 (FIX-1372).

| request | status | ms | answer |
|---|---|---|---|
| `clerk.house.gov/evs/2027/roll001.xml` | 200 | 272 | 65 bytes: `Error sanitizing file "roll001.xml"`. The Clerk's way of saying there is no such roll; the walk counts a miss and stops after three |
| `senate.gov/…/roll_call_lists/vote_menu_120_1.xml` | 200 | 393 | **the 119th's second session**: `<congress>119</congress>`, `<session>2</session>`, newest roll 00340 of 20 December, `Last-Modified` 2026-12-21 15:40:15 GMT |
| `api.congress.gov/v3/bill/120?limit=1` | 200 | 10,764 | `count` 0 |
| `api.congress.gov/v3/member/congress/120?limit=1` | 200 | 5,852 | `count` 0 |
| `api.congress.gov/v3/member?currentMember=true&limit=1` | 200 | 5,681 | `count` 538, the 119th's; prod holds 538 elected members (receipts of 12-25) |

- **All three hosts are ready to be asked and none has anything yet.** An empty
  answer is a 200 from every one, so asking early costs a few requests and
  fails nothing.
- **The Senate's answer is the dangerous one.** The vote-rolls walker already
  refuses it: `vote-rolls.ts:1084` compares the file's Congress and session with
  what it asked for. **`votes.ts` has no such check** on a roll file: it names
  the roll from the URL. Whether senate.gov also answers a missing 120th roll
  with another roll's file was not asked. If it does, a derived number would
  store the 119th's casts under `senate-120-…`.

## 4. The members' turn

### What the officials step does the night the list changes

Everything below is one run of `congress/officials.ts`, in this order.

| case | what happens |
|---|---|
| a listed member with a row | matched by bioguide (`source_ids.congress_gov`, `:184`) and updated: role, chamber, district, party, `is_active`, `tier = 'elected'`. A House member who moved to the Senate keeps the same row |
| a listed member with no row | inserted (`:264`) as `elected`, with `metadata` empty; `term_start` from the congress-legislators feed, or 3 January of the listed year when the feed lacks them |
| a new member's old candidate row | the promotion step (`:329`) pairs it by the dataset's FEC id, or by name, state and office when exactly one candidate matches. The **candidate's** row is kept and becomes the member; the row inserted that night is deleted and its id redirected |
| — how fast | at most **25 a night**, in name order (`promote-candidates.ts:377`). The rest wait, and until then the person has two rows, the donations on the candidate's |
| a stored member no longer listed | flipped to `is_active = false`, `tier = 'former'` (`reconcile-former-members.ts:180`), only when the list holds at least 500 names |
| a departed member's dates | set the same night from the feed: `term_end` 2027-01-03 |
| a re-elected Representative's end | moves to 2029-01-03 the night after the feed lists the new term |

The promotion's pairs go to the run's log and nowhere else: no sync row holds
them.

### What follows a flip with nobody running anything

| surface | follows? |
|---|---|
| district pages, `/districts`, My representatives | **yes, at once.** They read the sitting member by state and district number, live |
| the search index | **yes, at the next 06:00Z daily rebuild.** The departed read `Former Representative`; a new member and their candidate row both show until promoted |
| the state pages' list of officials | **no.** `jurisdiction_page_cache` is June's (FIX-1520) |
| the sitemap's officials | **no**, same cause (FIX-1520). A departed member stays listed and a new one is absent |
| the AI profile summary | **no.** Cached by official and prompt version; a flip clears nothing. A new member gets one when they have votes or donors |
| committee membership | weekly, from the feed (§1c) |
| the graph's district map | **no, and it shows the wrong party.** See below |

**The graph's district map** (`apps/civitics/app/api/graph/voting-divergence/route.ts:174`–`176`)
finds a House member by the key `metadata.district_jurisdiction_id` and does
not ask whether the row is active. Only the districts pipeline writes that key,
and it runs by hand. So after the turn a departed member goes on colouring the
district and the successor is missing. It is wrong already: on the clone GA-13
and FL-20 have no sitting member and are drawn for David Scott and Sheila
Cherfilus-McCormick. 354 of the 437 sitting Representatives carry the key.

### Counts on the clone

| | rows |
|---|---|
| active Representatives, tier `elected` | 437 |
| active Senators, tier `elected` | 100 |
| former Representatives / Senators | 165 / 28 |
| Representatives whose term ends 2027-01-03 | 436 (the other is Kevin Hern, 2026-11-30) |
| Senators with a stored end | 0 |

**How many the turn will move.** The last one is the best guide: 54
Representatives and 10 Senators on the clone ended 2025-01-03, and 64 and 9 now
sitting began that day. So expect about 65 departures and 75 arrivals, three
nights or more of promotions, and one update to each of the roughly 540 listed.

### The districts' lines

`jurisdictions` holds 436 congressional shapes, all `cd_session` 119. An address
is placed on those shapes and the member is then found by district number. In a
state that voted on new lines in 2026, some addresses will be given the wrong
120th member. Which states those are was not read here. The literals are in §1a;
the new shapes are the app lane's.

## 5. The 119th's last days

**Rolls held after the last nightly that would read them**

| rolls | read by |
|---|---|
| House, Sat 01-02 21:00Z to Sun 01-03 17:00Z | as written, Sunday's nightly, if the Clerk files them under 2026, the session's year. **If the number simply turns, nobody** |
| Senate, from Fri 01-01 21:00Z to Sun 01-03 17:00Z | **nobody, as written.** Friday's run sees that 2026 is past, finds no roll beyond the last, and marks the session closed (`senate-unstored.ts:174`). A closed session is never walked again |

The clone has no Senate roll later than 22 December in either earlier Congress,
so the Senate gap is unlikely to hold a roll. It costs one condition to shut.

**Who still needs the old number, and how long**

| reader | needs the 119th? |
|---|---|
| the bills lists | **yes, for weeks.** A bill passed in December can be signed in January. `Became Public Law` reaches a stored bill only through this list (`votes.ts:837`, `bill-status.ts:43`); no other scheduled step writes `enacted` |
| the House and Senate walks | for the first nights, to collect the last rolls and any the sources post late |
| the short-roll guard | yes, for any Congress the nightly reads. It is off whenever the two constants differ |
| the re-read walker's `--chamber senate` | yes, or a short 119th roll needs `--only-ids` |
| the bill-details, CRS and vote-rolls walkers | no. They work from stored keys and will go on filling the 119th for months |

agency-leadership already answers "how long" with 60 days.

## 6. Ids and derived reads

| reader | where the Congress comes from | `2027-house-…`, `senate-120-1-…`, `120-HR-1` pass? |
|---|---|---|
| `vote_rolls` | the id's shape: 2027 → `(2027 − 1789) / 2 + 1` = 120, session 1 | yes; the session CHECK allows 1 and 2 |
| `proposal_vote_rolls` | none; it groups by roll id | yes |
| `official_votes_page` | the vote's date, 3 January to 3 January, UTC | yes. A 119th roll held on the morning of 01-03 would be listed under the 120th |
| `bill_details` | `congress_number` and `session` as written by the pipeline | yes; unique on jurisdiction, session and number, so the 120th's HR 1 is a second row |
| `entity_search_index` | none. A bill is indexed by title and type | yes. A bill still titled by its number shows twice, with nothing to tell the two apart |
| `external_source_refs` | the key, `120-HR-1` | yes |

## 7. Tests that pin the 119th as "now"

**None fails on 2027-01-03 by the clock.** The app's tests pass their own dates.

| test | how it pins |
|---|---|
| `congress/votes-short-roll.test.ts:121`, `:135`, `:142` | imports `SITTING_CONGRESS`; its rolls are 2026's. Holds for any value |
| `congress/senate-unstored.test.ts:173`–`178` | `closesTail` by year: `:173` asserts that a past year closes, which is the early close of §5 |
| `congress/votes-senate-roll-probe.test.ts:72`, `congress/roll-probe-polite.test.ts:40` | build `senate-119-2-…` ids by hand |
| `congress/votes-reread.test.ts:253` | reads the committed manifest of 119th rolls |
| `congress/vote-rolls.test.ts:192`, `vote-rolls-casts.test.ts:98`, `votes-reread.test.ts:441` | fixed clocks in November 2026 |
| `apps/civitics/src/lib/official-bills.test.ts:43`, `:54`–`59`, `:108`, `:251` | fixed `NOW`; already asserts the 120th from 2027-01-03 |
| `agency-leadership/leadership-run.test.ts:494`–`505` | asserts both sides of the turn |

The rest of the tree's 119s are fixtures: real rolls and bills of the 119th,
which stay true. No test covers a 120th roll or bill in `votes.ts`.

## What has to turn, and what must not turn by itself

| site | is a number derived from the day right? | both Congresses for a time? | wait on a person? |
|---|---|---|---|
| the bills lists | yes | **yes**, 60 days, for January's signatures | no |
| the House walk and its bill keys | yes, with the key taken from the roll's own year | yes, the first nights | no |
| the Senate walk | **only with a check** that the file's Congress, session and number are the ones asked for | yes, the first nights | no |
| the second session of a new Congress | ask only for a session that has begun. As built the walk asks for 2028 first: three requests, or up to nine and 7.5 minutes of waiting if each answers 403 | — | no |
| the Senate session's close | no: it should follow the Congress's end, not 1 January | — | no |
| the short-roll guard, the re-read walker | yes, as "a Congress the nightly reads" | yes | no |
| the members' list | it is not by number | — | the flip, no: the 500 floor holds it. **The candidate merges, Craig's call:** about 75 row-deleting merges, some on name alone, seen only in a log |
| the hand-run scripts (backfill, former members) | yes | — | no |
| the district shapes, the baked maps, the map year | **no.** They turn when Census publishes the lines and someone loads them, and three literals move together | no | **yes** |
| the graph's district map | not a number: read the member by state and district, active only | — | no |

**One more thing the turn needs: a line that says so.** Nothing records which
Congress a night read. With the highest House and Senate roll per Congress on
the `congress_votes` row, a silent night would be visible.

**If nothing lands before 01-02 21:00Z,** votes are late, not lost: the walks
start from roll 1 whenever they are first pointed at the 120th. Bills updated in
the meantime can be lost, except those that come to a vote.
