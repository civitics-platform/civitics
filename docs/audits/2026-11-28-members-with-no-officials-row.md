# Members with no `officials` row — the one cause behind both "N of M on record" shortfalls (cc-340, read-only prod)

Run 2026-11-28 03:35Z → 03:46Z (Fri 11-27 evening PST). Read-only against
Supabase Pro: ten `db-query --prod` statements, each under its own
`statement_timeout`. The first read the box health; `EXPLAIN` without ANALYZE
came before the one aggregate over `votes`. Three Congress.gov GETs through `fetchCongressApi`, nothing saved. Two
reads on the local clone are marked **local** where they appear; they are the
clone's data, not prod's. The box was quiet throughout: load1 at most 0.54 in
the 3 h ring before the first read, 0 startup timeouts in 60 min, no
dispatcher hold, `session:held` false.

**The finding in one paragraph.** At least 185 members who sat in the 117th–119th
Congresses have no `officials` row, because `members.ts` reads only
`/member?currentMember=true`. None is ambiguous: every unresolved bioguide is
`why: "none"`, and no bioguide sits on two rows. They are almost all of the
House's missing member votes: 92.5 % of the House shortfall falls in the 117th
and 118th, and 98.3 % once the 119th's second cause is set aside. That cause
is [[FIX-1465]]: 54 House rolls of May–June 2026 store a quarter of their
votes and carry 79 % of the 119th's shortfall. 185 is a floor. A member who
cosponsored no stamped measure is not seen by read 3. The 117th House alone is
short about 171 members a roll, against the 151 that read 3 sees.
`/member/congress/{n}` lists every member of a past Congress (557 for the
117th, 554 for the 118th), so it can supply the exact set. Filed as
[[FIX-1464]]. Nothing here builds a backfill.

## Read 3 — the unresolved members (stamped `congress_gov` refs)

1,516 measures carry a `detail` stamp (cc-332 read 1,249). Of those, 675 list
at least one cosponsor the resolver could not place, 6,461 cosponsor
appearances in all.

**(a) / (b): distinct bioguides in `detail.cosponsors_unresolved`.** A member is
counted once in each Congress, and once in the chamber of the measure they
cosponsored.

| Congress | chamber | members | appearances | measures |
|---|---|---|---|---|
| all | all | **185** | 6,461 | 675 |
| 117 | House | 151 | 4,502 | 282 |
| 117 | Senate | 21 | 265 | 71 |
| 117 | both | 172 | 4,767 | 353 |
| 118 | House | 76 | 1,469 | 230 |
| 118 | Senate | 17 | 146 | 38 |
| 118 | both | 93 | 1,615 | 268 |
| 119 | House | 7 | 72 | 49 |
| 119 | Senate | 3 | 7 | 5 |
| 119 | both | 10 | 79 | 54 |

`why = "many"`: **0**. The STOP row did not fire.

**(c): the 25 members on the most measures.**

| bioguide | name (Congress.gov) | measures | Congresses |
|---|---|---|---|
| C001084 | Rep. Cicilline, David N. [D-RI-1] | 95 | 117, 118 |
| P000618 | Rep. Porter, Katie [D-CA-47] | 86 | 117, 118 |
| C001078 | Rep. Connolly, Gerald E. [D-VA-11] | 84 | 117–119 |
| T000483 | Rep. Trone, David J. [D-MD-6] | 82 | 117, 118 |
| W000826 | Rep. Wild, Susan [D-PA-7] | 78 | 117, 118 |
| S001193 | Rep. Swalwell, Eric [D-CA-15] | 76 | 117–119 |
| S001207 | Rep. Sherrill, Mikie [D-NJ-11] | 74 | 117–119 |
| G000582 | Rescom. González-Colón, Jenniffer [R-PR-At Large] | 73 | 117, 118 |
| K000381 | Rep. Kilmer, Derek [D-WA-6] | 73 | 117, 118 |
| M001135 | Rep. Manning, Kathy E. [D-NC-6] | 73 | 117, 118 |
| J000032 | Rep. Jackson Lee, Sheila [D-TX-18] | 72 | 117, 118 |
| L000551 | Rep. Lee, Barbara [D-CA-13] | 72 | 117, 118 |
| L000578 | Rep. LaMalfa, Doug [R-CA-1] | 72 | 117–119 |
| A000376 | Rep. Allred, Colin Z. [D-TX-32] | 71 | 117, 118 |
| S001209 | Rep. Spanberger, Abigail Davis [D-VA-7] | 69 | 117, 118 |
| P000616 | Rep. Phillips, Dean [D-MN-3] | 66 | 117, 118 |
| B001270 | Rep. Bass, Karen [D-CA-37] | 65 | 117 |
| G000551 | Rep. Grijalva, Raúl M. [D-AZ-7] | 64 | 117, 118 |
| G000590 | Rep. Green, Mark E. [R-TN-7] | 64 | 117–119 |
| M000087 | Rep. Maloney, Carolyn B. [D-NY-12] | 64 | 117 |
| B000574 | Rep. Blumenauer, Earl [D-OR-3] | 63 | 117, 118 |
| K000380 | Rep. Kildee, Daniel T. [D-MI-8] | 63 | 117, 118 |
| E000215 | Rep. Eshoo, Anna G. [D-CA-18] | 62 | 117, 118 |
| N000192 | Rep. Newman, Marie [D-IL-3] | 60 | 117 |
| M001203 | Rep. Malinowski, Tom [D-NJ-7] | 59 | 117 |

**(d): `detail.sponsor_outcome`.**

| Congress | `set` | `unresolved_none` (measures) | unresolved sponsors (members) |
|---|---|---|---|
| 117 | 369 | 164 | 89 |
| 118 | 373 | 88 | 47 |
| 119 | 517 | 5 | 3 |
| all | 1,259 | 257 | 114 |

No other value occurs. All 114 unresolved sponsors are among the 185: no
member is missing as a sponsor only.

## Read 4 — against `officials`

**(a) Rows with `source_ids ? 'congress_gov'`:** 542. Of those, 539 are
`tier = 'elected'` and `is_active`, and 3 are `tier = 'former'` and not active
(FIX-409's reconcile flips). **(b)** No bioguide sits on two rows.

**(c) The 185 under any other key.** The match is the Congress.gov name
`Last, First M.`, parsed into `last_name` and a first name. It counts when
`last_name` is equal and either `first_name` is equal or `full_name` starts
with the first name, ignoring case. All 185 names parsed.

- **136 of the 185 have a same-name row with no bioguide.** That is 164 rows,
  every one `tier = 'candidate'` and keyed by `fec_candidate_id`: 158 active
  rows (131 members) and 6 inactive (6 members). Some members have several:
  Colin Allred has 3, Sherrod Brown 2. They are FEC candidate stubs for the
  same people.
- **49 have no row under any name.**
- **1 shares a name with a sitting bioguide row.** Sen. Robert Menendez
  (M000639, NJ) has none of his own. Row `747c96d0-962a-4448-a405-e055dbce8f69`
  "Robert Menendez" (`elected`, active, keys `congress_gov`, `fec_candidate_id`,
  `prior_fec_candidate_ids`) is the sitting Rep. Rob Menendez of NJ.

Ten of the same-name rows:

| bioguide | Congress.gov name | row id | `full_name` | tier / active | keys |
|---|---|---|---|---|---|
| A000376 | Rep. Allred, Colin Z. | 4b0432cc-b13d-42bf-8a47-9240c1a7df38 | Colin Allred | candidate / true | fec_candidate_id |
| A000376 | Rep. Allred, Colin Z. | 29eee756-b8e1-4f5d-b52d-50d9b2b9a177 | Colin Allred | candidate / true | fec_candidate_id |
| A000376 | Rep. Allred, Colin Z. | 252c05cb-e0f0-4d9c-9864-3f87ee67a19d | Colin Allred | candidate / true | fec_candidate_id |
| A000377 | Rep. Armstrong, Kelly | 31c4fb8d-6650-4389-b63e-76a042f50a2b | Kelly Armstrong | candidate / true | fec_candidate_id |
| B000574 | Rep. Blumenauer, Earl | dcdeacd4-02a3-477f-8531-80048de7ff75 | Earl Blumenauer | candidate / true | fec_candidate_id |
| B000575 | Sen. Blunt, Roy | 88fcef99-6ecd-43eb-95e8-c12971a4c7a4 | Roy Blunt | candidate / true | fec_candidate_id |
| B000755 | Rep. Brady, Kevin | 6a09e6c8-fd08-42a2-b1f4-9b8299f39e8c | Kevin Brady | candidate / true | fec_candidate_id |
| B000944 | Sen. Brown, Sherrod | d758a091-fa36-47d4-b2b0-e264d41f1fc2 | Sherrod Brown | candidate / true | fec_candidate_id |
| B000944 | Sen. Brown, Sherrod | ac03bb85-dccf-4ad9-98a3-08696ef05211 | Sherrod Brown | candidate / true | fec_candidate_id |
| B001135 | Sen. Burr, Richard | 5e80ab02-d193-4d13-989e-032d590e1abc | Richard Burr | candidate / true | fec_candidate_id |

## Read 5 — the vote shortfall by Congress

The statement read stored rows per roll from `votes_roll_call`. The plan, read
first: `Index Only Scan using votes_roll_call on votes v` under a
`GroupAggregate`, merge-joined to `vote_rolls_pkey`. It joined those counts to
`vote_rolls` rows that carry all four counts, and ran once.

| chamber | Congress | rolls | official casts | stored rows | shortfall | median stored a roll |
|---|---|---|---|---|---|---|
| House | 117 | 913 | 393,142 | 236,630 | 156,512 | 260 |
| House | 118 | 979 | 425,633 | 316,939 | 108,694 | 324 |
| House | 119 | 682 | 294,850 | 273,261 | 21,589 | 428 |
| Senate | 119 | 110 | 10,998 | 10,998 | 0 | 100 |

The 119th's mean shortfall is 31.7 a roll. Its median is about 4 (428 stored
of about 432 cast), which does not fit 7 missing members. One more statement
split it by short roll, using a per-roll count from the same index:

| 119th House rolls | rolls | official | stored | shortfall | median short | stored range | ids | dates |
|---|---|---|---|---|---|---|---|---|
| stored ≥ 60 % of official | 628 | 271,627 | 267,055 | 4,572 | 5 | 374–437 | 2025-house-003 … 2026-house-327 | 2025-01-03 … 2026-11-19 |
| stored < 60 % | **54** | 23,223 | 6,206 | **17,017** | 324 | 98–193 | 2026-house-156 … 2026-house-209 | 2026-05-12 … 2026-06-08 |

On the local clone, the short rolls carry both parties and nearly every surname
initial (2026-house-160: 106 rows; 2026-house-176: 98). That points to a
truncated write, not missing members. The nightly's House leg skips any roll id
already present in `votes` (the FIX-463 skip-check in `votes.ts`), so nothing
re-reads one. Filed as **[[FIX-1465]]**.

**The Senate 117th–118th is unread on prod.** No Senate roll there has all four
counts yet: every one is list-only, and the walker's 110 Senate details are all
119th. A **local** read compared the list's yea + nay with stored `yes` / `no`
rows:

| Senate (local clone) | rolls | list yea + nay | stored yes / no | short |
|---|---|---|---|---|
| 117 | 693 | 66,707 | 52,274 | 14,433 (21.6 %) |
| 118 | 605 | 57,394 | 48,631 | 8,763 (15.3 %) |
| 119 | 591 | 57,074 | 55,975 | 1,099 (1.9 %) |

## Read 6 — Congress.gov `/member/congress/{n}`

The endpoint exists (Cowork's memory of the name was right). Three GETs at
`limit=250`:

| request | `pagination.count` | first page |
|---|---|---|
| `/member/congress/118` | **554** | 250, `next` set |
| `/member/congress/117` | **557** | 250, `next` set |
| `/member/congress/117?currentMember=false` | 557 | the same first item (a sitting senator) |

Each item carries `bioguideId`, `name` (`Last, First`), `partyName`, `state`
(the full name), `district` (that Congress's: Slotkin is 8 in the 117th and 7
in the 118th), `depiction`, `updateDate` and `terms.item[]`. Those terms span
the whole career, as `{chamber: "House of Representatives" | "Senate",
startYear, endYear}`, not that Congress's alone. All 250 items on each page
had all five fields. **`currentMember=false` is ignored on this path**, so the
former members must be found by diffing the list against the bioguide-keyed
rows. A Congress is three pages.

## The four answers

**1. How many, and whether any is ambiguous.** At least 185 distinct members
have no row: 172 sat in the 117th (151 House, 21 Senate), 93 in the 118th (76,
17) and 10 in the 119th (7, 3). A member who served in several Congresses
counts in each. None is `many`, and no bioguide is on two rows. 185 is a floor.
The 117th House's stored rolls are short about 171 members a roll and the
118th's about 111, against read 3's 151 and 76. The exact set is the paged
`/member/congress/117`, `/118` and `/119` lists, less the 542 bioguide-keyed
rows.

**2. The 117th and 118th share.** In the House, 265,206 of 286,795 missing
member votes are in the 117th and 118th: **92.5 %** (117th 54.6 %, 118th
37.9 %). Set aside FIX-1465's 54 short rolls and the share is 265,206 of
269,778, **98.3 %**. The 119th's remaining 4,572 is a median 5 a roll, about
the 7 members read 3 sees there plus vacancies. In the Senate, prod cannot
answer yet: the 119th's 110 detailed rolls are short 0 of 10,998, and the
117th–118th carry no present / not-voting counts. The local clone's yea / nay
comparison puts 95.5 % of the Senate's gap in the 117th and 118th.

> **2026-11-28, cc-341 read 4 (FIX-1466).** Not all of the House's 117th–118th
> gap is former members. The backfill of 04-29 ran with the votes writer's
> member map cut at 1,000 `officials` rows. So sitting members who have a
> bioguide-keyed row today have no vote in that Congress at all: **43 in the
> 118th** (of 375 with a row, 454 who sat) and **35 in the 117th** (of 303,
> 457). Read 4 excludes four whose House term ended on 3 January of the
> Congress's first year (Budd and Welch; Luján and Marshall). These members ×
> the rolls of their tenure are about **40,000** of the 118th's 108,694 and
> about **30,000** of the 117th's 156,512. The 119th's cut-map rolls outside
> FIX-1465's 54 add 2,718 (65 rolls of 2025, 35 of April 2026). So the
> former-member share of FIX-1464's 269,778 is nearer **197,000**: a distinct
> person counts once, while a seat counts once a roll. cc-341's Write 2 sync
> rows give the measured figure. The members are listed in cc-341's report.
>
> **Measured, 2026-11-28 10:35Z (cc-341 Write 2).** The re-read walker read
> all 2,574 House rolls from their files. It inserted 29,679 member votes on
> the 117th's 913 rolls and 40,160 on the 118th's 979. Write 1 had already
> added 19,334 on 158 short 119th rolls, and Write 2 added 13 more on 2026's.
> What the files still carry and no `officials` row matches is the former-member
> share. That is 126,833 casts in the 117th (about 139 a roll) and 68,534 in
> the 118th (about 70). With the 119th's remainder, about 2,400 (ten departed
> members, and vacancies), FIX-1464's figure is about **197,800**, not 269,778.
> Read 4 again finds no sitting member with a row and no vote in their
> Congress, only the four boundary terms.

**3. The code that would create the rows.** `officials.ts` preloads
bioguide-keyed rows with no tier filter (`existingMap`, last write wins on a
duplicate bioguide, 0 today). It updates a match, deleting `source_ids` and
`metadata` from the payload first, and inserts the rest in batches of 50.
Every row it writes is `is_active: true`, `tier: 'elected'` (the FIX-409
comment says it is "only ever applied to current congress members"),
`term_start` from the last term's `startYear`, and `term_end` hard-coded to
`2027-01-03` for a Representative. After the loop it runs promotion, then
`reconcile-former-members.ts`, which treats the roster it was passed as "the
feed". That roster's floor is 500. Read 6's endpoint returns the same item
shape `officials.ts` already consumes. So fed `/member/congress/117` as is,
`officials.ts` would:

- write 557 rows as sitting members;
- run promotion against them;
- flip every sitting member who was not in the 117th to `former`, because 557
  clears the floor.

A backfill needs its own writer, or an explicit "this is not the current
roster" mode: `tier = 'former'`, `is_active = false`, term dates from
`terms.item[]`, and no reconcile.

**4. The name-keyed resolvers a new `tier = 'former'` row would enter.** The
survey covered every write-time path that resolves `officials` by name. The
ones with no `is_active` or `tier` filter would see a former row:

| resolver | resolves | key | filter | duplicate names | a former namesake would |
|---|---|---|---|---|---|
| `irs990/writer.ts:257-305` | 990 officer → official | canonical first + last, and canonical `full_name` | none | **last write wins** on first + last (`map.set`), keyset by `id` | take the match from a sitting namesake when its id sorts later, at `match_confidence 1.0` |
| `plum-book/index.ts:422-464` | PLUM appointee with no `plum_id` | lower-cased `full_name` | none | **first wins**, in an unordered select | take the match by row order, then get `is_active` set from the appointee's `isCurrent` (`:545`) |
| `littlesis/matcher.ts:175-357` | LittleSis person → anchor | surname, then state, then first 3 letters | none | lists; 2 or more go to review, but a lone surname binds with no first-name check | turn a sitting member's bind into a review item, or bind alone by surname |
| `agency-leadership/index.ts:265-296` | confirmed nominee → appointment | `ilike full_name` | none | refuses 2 or more, then inserts a new row | turn a unique adopt into a duplicate insert; an adopted row is written `is_active: true` (`:287`) |
| `agency-leadership/index.ts:657-672` | Wikidata leader (insert-error recovery) | `ilike full_name`, `.maybeSingle()` | none | 2 or more → counted `failed` | fail the recovery |

These would not see a former row (`is_active = false`):

| resolver | why |
|---|---|
| `fec-bulk/index.ts` `matchRow` (`:726-795`) and `perCycleNameFallback` (`:826-885`) | `.eq("is_active", true)` on `loadOfficials` |
| `congress/votes.ts:373-386` (Senate casts, `senateNameKey` last name : state) | `is_active` and `tier = 'elected'` (`currentGoverningBodyMembers`) |
| `congress/promote-candidates.ts:240-282` | the elected side is `is_active`; the candidate side is `tier = 'candidate'` |

The bioguide-keyed resolvers are the reason to backfill, and none of them
filters on tier:

- `votes-maps.ts` `buildBioguideMap`, the House casts, which loads every
  official;
- `bill-details-parse.ts` `buildBioguideResolver`, which resolves `none`,
  `one` or `many`;
- `officials.ts`' preload.

Two of these cut against a backfill. The **Senate** casts resolve by name and
state against sitting elected senators only, so a former senator's row would
not take a single 117th or 118th Senate vote until that resolver changes. And
the one known namesake, Menendez, is exactly the irs990 / plum-book / LittleSis
case: a former Sen. Robert Menendez row beside the sitting Rep. Robert Menendez,
both NJ.

CourtListener (`courtlistener/writer.ts`) and fec-bulk's `writer.ts` key on
external ids, not names. The supervised scripts (`move-stub-senate-votes.ts`,
`merge-same-person-official-dupes.ts`) filter on `elected` and `is_active`, or
on `elected` / `candidate`.

## What a former-member backfill's first prompt would have to decide

- **Where the rows come from.** `/member/congress/117`, `/118` and `/119`, paged
  at three GETs each, diffed against bioguide-keyed rows of any tier. Which
  Congresses: the 117th is where the votes start.
- **Which writer.** Not `officials.ts` as it stands (answer 3). Decide the
  former row's `tier`, `is_active`, `role_title`, term dates and
  `governing_body_id` from `terms.item[]`.
- **The candidate stubs.** 136 of the 185 have FEC `candidate` rows by name. Do
  the former rows absorb them through the row-deleting promote RPC, or stay
  beside them? Promotion today pairs only active `elected` rows.
- **The name-keyed resolvers** (answer 4). Filter irs990, plum-book and
  LittleSis to sitting members before the rows land, or land them and measure
  what moves.
- **Re-resolution.** A House cast with no row was counted and not written. A
  117th–118th re-run (`votes-backfill.ts` runs `votes.ts` per Congress) would
  add on the order of 265 k rows, plus the vote arm's edges. The watermark and
  vacuum rules apply. The Senate needs its resolver changed first.
  `bill-details` stamps carry the bioguides, so cosponsors and sponsors
  re-resolve from the stamp with no GET.

> **2026-11-28, cc-344 — the rehearsal on the local clone (FIX-1464).**
> `promote-former-members.ts` built its manifest on the clone. The two feeds
> were the same files cc-342 read (`Last-Modified: Thu, 24 Sep 2026 10:21:30
> GMT`). The set is **192** (165 House, 27 Senate), as on prod.
>
> | class | members |
> |---|---|
> | `adopt` | **181** (0 current-cycle) |
> | `insert` | 2: Laphonza R. Butler, George S. Helmy (no `id.fec`) |
> | `hold_multi` | 5 |
> | `hold_not_stub` | 4 |
> | `hold_cross_bioguide`, `hold_office`, `hold_current_candidate` | 0 |
>
> The `hold_multi` five, each with the claimant that holds the last chamber's
> id first:
>
> - Inhofe: S4OK00083, and an H6OK01102 stub.
> - Robert Menendez: S6NJ00289, and the H2NJ13075 row. On prod that row is
>   the sitting Rep. Rob Menendez.
> - Mullin: S2OK00186, and H2OK02083.
> - Romney: S8UT00176, and an S4MA00143 stub.
> - Sinema: S8AZ00197, and H2AZ09019.
>
> The `hold_not_stub` four each carry a `plum_id`: Dan Bishop, Billy Long,
> Marcus Molinaro and Michael Waltz.
>
> The apply wrote 183 rows in 6.2 s and refused none. A second dry run lists
> only the nine held members. The re-read walker then ran on twenty local
> 2022 House rolls (`2022-house-100` … `119`), which stored 260 each. It
> inserted 3,306 votes. 2,646 of them went to 134 adopted rows. The other 660
> went to 33 sitting members whose votes cc-341 had already restored on prod.
> Each roll now stores 425–427, and only four File members stay unmatched:
> Bishop, Long, Mullin and Waltz, all held.
>
> The clone's ids predate the 09-17 promotions, so prod's classes are prod's
> own dry run (cc-345).

> **2026-11-28, cc-346 — fec-bulk's match index sees every claimant
> (FIX-1472).** `loadOfficials` read `is_active = true` only, so the 181
> adopted `former` rows were in neither id pass. `loadOfficialsByFecIds`
> still counted each one as its id's holder, so nothing re-minted them. The
> loader now reads active rows plus every row that holds a claim
> (`fec_candidate_id`, `fec_id`, `prior_fec_candidate_ids`). Both name pools
> still drop inactive rows at construction. Read on the clone with the
> tree's own `loadOfficials` + `buildMatchIndex`, before and after:
>
> | | before | after |
> |---|---|---|
> | rows loaded | 33,238 (all active) | 33,565 (33,238 active + 327 inactive) |
> | inactive rows that hold a claim | 327: 181 rehearsal, 28 `candidate`, 115 `elected` Council Members, 3 `former` | same |
> | their indexable keys | 212 (181 rehearsal + 31 other) | 212 |
> | held by their own row | 0 (207 missing, 5 held by another active row) | **212** |
> | `byFecId` size | 19,230 | 19,437 (+207; 5 keys change holder) |
> | `inactive_claimants_indexed` | — | 212 |
> | FIX-941 collision lines | 151 | 156 |
> | name pools (surname keys / members / sha256) | 9,813 / 19,455 / `9cb977044fa096e3` | byte-identical |
>
> The 115 Council Members each hold only an H/S/P `fec_id`, which pass 2's
> role gate refuses. That gate is unchanged, so they index nothing, and the
> receipt counts 212, not 327.
>
> The five keys that change holder are the five new collisions. Each is an
> inactive cn row's `fec_candidate_id` that an active candidate row also
> holds as `fec_id`. Pass 1 outranks pass 2, so the owner keeps the slot:
> H2CA01177 (Brian Hawkins), H2NJ01138 (Charles Park), H4FL07137 (Jennifer
> Adams; the second row is Samuel Adams), H4IL09090 (Seth Cohen; the second
> row is Jeff Cohen) and H6MT02150 (Brian Miller). No collision pairs an
> inactive row with an active `elected` one, and none names a rehearsal row.
>
> **Ids already on another row.** 9 ids of inactive claimants sit as
> `fec_id` on 10 other rows, none of them rehearsal rows. Five are the
> collisions above. In the other four, a `Candidate for Senator`,
> `Candidate for President` or Council Member row holds an H id that its
> role does not admit. Those rows keep their past donation rows, because
> the writer never retires a binding (FIX-934). Filed as FIX-1474; the prod
> census and the repair are its own prompt's.
>
> **Every `is_active` under `pipelines/fec-bulk/`** (M5):
>
> | site | reads | answer |
> |---|---|---|
> | `index.ts` `loadOfficials` | `is_active = true` | (a) feeds the id passes: now active OR holds a claim |
> | `index.ts` `buildMatchIndex` name pool | `is_active` (new) | (b) a name pool: active only, at construction |
> | `index.ts` `perCycleNameFallback` | `is_active` (new) | (b) the second name pool: active only. Its has-an-id rule already excluded every claimant; the rule is now stated where the pool is built |
> | `index.ts` Senate coverage line (end of run) | `is_active = true`, `role_title = 'Senator'` | (c) a console coverage metric of sitting senators, not a lookup; unchanged |
> | `candidates.ts` cn insert, `mint-ie-targets.ts` IE-target insert | `is_active: true` | (c) a newly minted candidate row, a write; unchanged |
>
> Every consumer of an index hit writes correctly to an inactive row (M4).
> The pas2, indiv and IE writers, the small-dollar replace and
> `small_dollar_rebuild_officials`, and `persistNewFecIds` read no
> activity. The only trigger on `financial_relationships` is `updated_at`.
> `persistNewFecIds` is reached only by a name match, which can no longer
> be an inactive row. The IE path's resolve step already reached inactive
> rows through `existingByFecCandId`. One route moves: a former member's
> ccl-linked committees now count as candidate-authorized, as every indexed
> member's do. Their money then goes to the member's row rather than to the
> committee route.
>
> **Sherrod Brown's stub** (`d758a091…`, `S6OH00163`), traced with the
> functions (read 3):
>
> - **Before.** The loader did not return his row, so `S6OH00163` was in
>   neither the index nor pas2's candidate set. The name fallback's OH
>   Brown pool was M Brown (a merge stub) and Shontel M. Brown. The
>   first-name gate refused both (`SHE`), so no row would have taken the
>   id, and `persistNewFecIds` would have written nothing. For a default
>   2020–2026 run his pas2 and indiv money would be skipped in 2020, 2022
>   and 2024, and 2024's small-dollar slice would have been replaced
>   without him. In 2024 the IE stage resolves his unmatched IE target
>   through `existingByFecCandId` and adds the id to the index. Only from
>   2026 on would his rows match by id.
> - **After.** His row is loaded and `matchRow` hits by id
>   (`byFecId: true`). The name fallback is never reached, so all four
>   refusal counters read 0. Every cycle's pas2, indiv and IE writes to his
>   row.

> **2026-12-01, cc-345: the prod apply (FIX-1464).** The dry run built
> `docs/audits/2026-11-30-former-members-manifest.tsv` on prod at 02:25:10Z,
> exit 0, in 10.9 s. The feeds read `Last-Modified: Tue, 01 Dec 2026
> 02:01:45 GMT`, not the 24 Sep files the rehearsal read. The set is still
> **192** (165 House, 27 Senate). 542 rows were bioguide-keyed before the
> apply; no bioguide sat on two rows and no candidate row carried one.
>
> | class | prod (cc-345) | clone (cc-344, cc-349) |
> |---|---|---|
> | `adopt` | **177** (158 House, 19 Senate) | 181 |
> | `insert` | 2: Laphonza R. Butler, George S. Helmy (no `id.fec`) | 2, the same two |
> | `hold_cross_bioguide` | 1 | 0 |
> | `hold_multi` | 4 | 5 |
> | `hold_not_stub` | 8 | 4 |
> | `hold_office` | 0 | 0 |
>
> The held members, with their claimants. The row that holds the last
> chamber's id is marked *last*.
>
> - `hold_cross_bioguide`. **Robert Menendez** `M000639` (Senate, NJ). The
>   claimants are `747c96d0…`, which is `elected`, carries bioguide `M001226`,
>   has live `H2NJ08232` and holds `H2NJ13075` as a prior id, and
>   `92809489…`, a candidate with `S6NJ00289` (*last*). On the clone he was
>   `hold_multi`, because the son's row there was a stub.
> - `hold_multi`:
>   - **James M. Inhofe** `I000024`: `864b9770…` `S4OK00083` (2026, *last*)
>     and `658195bc…` `H6OK01102`.
>   - **Markwayne Mullin** `M001190`: `2d4b9674…` `S2OK00186` (2026, *last*)
>     and `6cf209a4…` `H2OK02083` (2022).
>   - **Mitt Romney** `R000615`: `d80048d6…` `S8UT00176` (2024, *last*) and
>     `c38782bf…` `S4MA00143`.
>   - **Kyrsten Sinema** `S001191`: `9d0d8222…` `S8AZ00197` (2024, *last*)
>     and `b22ae238…` `H2AZ09019` (2018).
> - `hold_not_stub`. The one claimant carries a `plum_id`:
>   - Dan Bishop `B001311`: `c1768483…` `H0NC09187`.
>   - Lori Chavez-DeRemer `C001135`: `6e5d3218…` `H2OR05209`.
>   - Debra A. Haaland `H001080`: `9c8e881a…` `H8NM01331`.
>   - Billy Long `L000576`: `b95c3431…` `H0MO07113`.
>   - Kelly Loeffler `L000594`: `6e532cb6…` `S0GA00526`.
>   - Sean Patrick Maloney `M001185`: `49001d74…` `H2NY22139`.
>   - Marcus J. Molinaro `M001221`: `a65e5d9b…` `H2NY19127`.
>   - Michael Waltz `W000823`: `98425a89…` `H8FL06148`.
>
>   Chavez-DeRemer, Haaland, Loeffler and Maloney are new against the clone,
>   where they were adopts. Prod carries the plum-book bindings the clone
>   does not.
>
> **Read 4: who holds `H2NJ13075`.** On prod one row claims it:
> `747c96d0-962a-4448-a405-e055dbce8f69`, Robert Menendez, `elected`,
> Representative, active. Its `source_ids` are `{"congress_gov": "M001226",
> "fec_candidate_id": "H2NJ08232", "prior_fec_candidate_ids":
> ["H2NJ13075"]}`. The feed lists `H2NJ13075` for `M000639`, the father, and
> only `H2NJ08232` for `M001226`. Filed as FIX-1480. The manifest's row for
> `M000639` reads `hold_cross_bioguide`, "claimed by 747c96d0… (bioguide
> M001226)".
>
> **`not_in_feed`:** 0. Congress.gov `/member/congress/119` lists 555.
>
> **The current members with no row:** 1, `T000493`, Mark Tedford (OK-1, from
> 2026-11-30). That is `officials.ts`' insert, not this script's. The
> 12-01 feed seats Kevin Hern (`H001082`) as Senator from Oklahoma by special
> election from 2026-11-30, and copies his `name.official_full`, "Kevin
> Hern", onto Tedford's listing. The dry run prints `T000493 Kevin Hern` for
> that reason.
>
> **The apply.** On Craig's go, after a gate wait that opened at 02:27:46Z
> on its first poll. The sync row spans 02:27:57.458Z–02:28:31.557Z: adopted
> 177, inserted 2, refused 0, `already_applied` 0. The 13 holds were listed
> and not written. `--verify` read back 179 of 179: bioguide map 721
> entries, 0 collisions. A second dry run's set is the 13 held members
> (adopt 0, insert 0). Bioguide-keyed rows now read `elected` / active 538
> (unchanged) and `former` / inactive 183 (4 + 179). 179 rows carry
> `former_member_promotion`, each `former`, inactive and with
> `primary_source = 'congress_gov'`.

> **2026-12-13, cc-415 — the 13 held members, the code half, rehearsed on the
> local clone (FIX-1464, FIX-1480).** Craig's rulings of 12-12 (H1–H3) are
> in the former-members planner, manifest format 3
> (OPERATIONS §Former members' rows):
>
> - H1, R2′: two or more stubs adopt the one holding the last chamber's id.
>   The others are siblings, never written; the linker's K1 joins them.
> - H2: a `plum_id` stub is adopted only on a `same_person` line of
>   `former-members-reviewed.tsv`. The list lands empty.
> - H3: `adopt_after_release` takes the father's id off the son's row, then
>   adopts the father's stub, in one transaction.
>
> Feeds `Last-Modified: Wed, 02 Dec 2026 19:24:00 GMT`; PLUM `us_plum_book`
> version `20261213001206-lbt` (`last_change` 2026-10-12T11:00:35).
>
> | member | cc-345's clone class | cc-345's prod class | cc-415 on the clone | expected on prod (dry run unread) |
> |---|---|---|---|---|
> | Inhofe `I000024` | `hold_multi` | `hold_multi` | `adopt` `864b9770…` (`S4OK00083`); sibling `658195bc…` (`H6OK01102`) | `adopt`, the same pair |
> | Mullin `M001190` | `hold_multi` | `hold_multi` | `adopt` `2d4b9674…` (`S2OK00186`); sibling `6cf209a4…` (`H2OK02083`, carries a `plum_id`) | `adopt`, the same pair |
> | Romney `R000615` | `hold_multi` | `hold_multi` | `adopt` `d80048d6…` (`S8UT00176`); sibling `c38782bf…` (`S4MA00143`) | `adopt`, the same pair |
> | Sinema `S001191` | `hold_multi` | `hold_multi` | `adopt` `9d0d8222…` (`S8AZ00197`); sibling `b22ae238…` (`H2AZ09019`) | `adopt`, the same pair |
> | Menendez `M000639` | `hold_multi` | `hold_cross_bioguide` | `adopt` `92809489…` (`S6NJ00289`); sibling `747c96d0…` (`H2NJ13075`): the clone has no cross claim | `adopt_after_release`: `H2NJ13075` off `747c96d0…` (the son, `M001226`), then `92809489…`, with `H2NJ13075` as its prior id |
> | Bishop `B001311` | `hold_not_stub` | `hold_not_stub` | `hold_not_stub`, not reviewed | the same until a line; `adopt` on `same_person` |
> | Long `L000576` | `hold_not_stub` | `hold_not_stub` | `hold_not_stub`, not reviewed; on a `same_person` line still held: role `Candidate for Senator` may not hold `H0MO07113` | the same, if prod's stub has the same role |
> | Molinaro `M001221` | `hold_not_stub` | `hold_not_stub` | `hold_not_stub`, not reviewed; `adopt` on `same_person` | the same |
> | Waltz `W000823` | `hold_not_stub` | `hold_not_stub` | `hold_not_stub`, not reviewed; `adopt` on `same_person` | the same |
> | Chavez-DeRemer `C001135`, Haaland `H001080`, Loeffler `L000594`, Maloney `M001185` | `adopt` (applied by cc-344's rehearsal) | `hold_not_stub` | not in the set: their rows carry the bioguide here | `hold_not_stub` until a line each |
>
> **The apply (F7.3).** The five adopts were applied on the clone and left
> applied. `--verify`: 5 of 5 read back, 5 siblings read with `updated_at`
> unchanged, bioguide map 728, 0 collisions. A second dry run's set is the
> four `plum_id` members. Each adopted row is `former`, inactive, `Senator`,
> `primary_source = 'congress_gov'`; each sibling is still `candidate`,
> active, with no bioguide.
>
> **The PLUM facts the clone could print (F3):**
>
> - Bishop's stub `c1768483…` (`H0NC09187`), named "James Bishop": PLUM
>   person JAMES BISHOP — UNITED STATES ATTORNEY, NORTH CAROLINA, MIDDLE
>   DISTRICT / DEPARTMENT OF JUSTICE (current, from 2026-06-04).
> - Mullin's sibling `6cf209a4…` (`H2OK02083`): Markwayne Mullin — SECRETARY
>   OF THE DEPARTMENT OF HOMELAND SECURITY / DEPARTMENT OF HOMELAND SECURITY
>   (current, from 2026-03-24). The sibling is not written.
> - Long's `usplum-5ac4…`, Molinaro's `usplum-92e7…` and Waltz's
>   `usplum-10e2…`: not in today's dataset.
>
> **F2's path (F7.4).** A scratch list held `same_person` lines for the four.
> Bishop, Molinaro and Waltz then read `adopt`. Long stays `hold_not_stub` on
> his stub's role. `--apply` refused that manifest before the claim: its
> `# reviewed:` sha256 is not the committed list's. Nothing was applied.
>
> **F4's path (F7.5).** These are the statements, not the script's path. In
> ONE transaction, rolled back, the run:
>
> - planted prod's shape: `H2NJ13075` as a prior id on the son's elected row
>   `ac7de9f0…`, and the clone's stub `747c96d0…` set aside (its live id
>   dropped);
> - ran `RELEASE_SQL` and then `APPEND_PRIOR_SQL`, the script's own text with
>   the values bound;
> - read `H2NJ13075`'s claimants: before, `ac7de9f0…` alone; after,
>   `92809489…` alone.
>
> The son's row kept `M001226` and `H2NJ08232` and lost the array; the
> father's row gained `["H2NJ13075"]`. A read after the rollback shows all
> three rows as before.
>
> **The votes (F7.6).**
>
> - The re-read walker read `2021-house-003` … `036`, the first 30 House
>   rolls of 2021 on the clone, under pass `cc-415-former-members`. It
>   inserted 30 rows, one a roll, all to Mullin's adopted row `2d4b9674…`
>   (0 before). Bishop, Long and Waltz stay unmatched on all 30.
> - The vote-rolls walker's dry run, on the two Senate rolls whose stamps
>   name the adopted senators, planned from the stamps with no request:
>   `senate-117-1-00477` 4 (Inhofe, Menendez, Romney, Sinema) and
>   `senate-119-1-00372` 1 (Mullin).

> **2026-12-16, cc-426 — prod's dry run of the 13 held members, twice, and
> Billy Long's role line (FIX-1464, FIX-1480).** Craig's ruling 1 of 12-15
> is in the planner (H4, OPERATIONS §Former members' rows): a stub held on
> its role alone, a chamber's candidate role on the other chamber's id,
> adopts on a guarded role line. Manifest format 4. Both runs read prod
> only, behind a quiet gate (04:53:53Z), from the code on `main` at
> `9e5853d0`. Feeds `Last-Modified: Tue, 15 Dec 2026 18:42:04 GMT`; PLUM
> `us_plum_book` version `20261216001205-kqt` (`last_change`
> 2026-10-12T11:00:35, `updated_at` 2026-12-16T00:12:05). Nothing was written
> to the database.
>
> **D1, as the committed list stands** (`--cross-check`, 04:54:07–04:54:27Z,
> 20.2 s; `docs/audits/2026-12-16-former-members-dry-run.tsv`; the list has
> 0 lines, sha256 `f9a89728…`). Bioguide-keyed rows 722, 0 on two rows; the
> set is 13; `/member/congress/119` lists 556, `not_in_feed` 0.
>
> | member | class | the stub | why |
> |---|---|---|---|
> | Inhofe `I000024` | `adopt` | `864b9770…` `S4OK00083` | the last chamber's id; sibling `658195bc…` `H6OK01102` not written |
> | Mullin `M001190` | `adopt` | `2d4b9674…` `S2OK00186` | the same; sibling `6cf209a4…` `H2OK02083` (carries a `plum_id`) |
> | Romney `R000615` | `adopt` | `d80048d6…` `S8UT00176` | the same; sibling `c38782bf…` `S4MA00143` |
> | Sinema `S001191` | `adopt` | `9d0d8222…` `S8AZ00197` | the same; sibling `b22ae238…` `H2AZ09019` |
> | Menendez `M000639` | `adopt_after_release` | `92809489…` `S6NJ00289` | `H2NJ13075` off `747c96d0…` (the son, `M001226`, live `H2NJ08232`), then onto `92809489…`'s prior ids |
> | Bishop `B001311` | `hold_not_stub` | `c1768483…` `H0NC09187` | carries a `plum_id`, not reviewed |
> | Chavez-DeRemer `C001135` | `hold_not_stub` | `6e5d3218…` `H2OR05209` | the same |
> | Haaland `H001080` | `hold_not_stub` | `9c8e881a…` `H8NM01331` | the same |
> | Long `L000576` | `hold_not_stub` | `b95c3431…` `H0MO07113` | the same |
> | Loeffler `L000594` | `hold_not_stub` | `6e532cb6…` `S0GA00526` | the same |
> | Maloney `M001185` | `hold_not_stub` | `49001d74…` `H2NY22139` | the same |
> | Molinaro `M001221` | `hold_not_stub` | `a65e5d9b…` `H2NY19127` | the same |
> | Waltz `W000823` | `hold_not_stub` | `98425a89…` `H8FL06148` | the same |
>
> The son's row `747c96d0…` holds donation 5,338 rows (cycles 2020–2026),
> `ie_oppose` 3 (2024) and `ie_support` 11 (2022–2026); `external_source_refs`
> keys 0 rows by `H2NJ13075`, and the part of the money that came in under it
> cannot be told from the rest.
>
> **The eight pairs, as prod's PLUM facts print them:**
>
> | member | stub, live id | `plum_id` | PLUM's own name — title / agency, as printed |
> |---|---|---|---|
> | Bishop | `c1768483…` `H0NC09187` | `usplum-f61b2cc5…` | JAMES BISHOP — UNITED STATES ATTORNEY, NORTH CAROLINA, MIDDLE DISTRICT / DEPARTMENT OF JUSTICE (current, from 2026-06-04) |
> | Chavez-DeRemer | `6e5d3218…` `H2OR05209` | `Q115522128` | LORI CHAVEZ-DEREMER — SECRETARY OF LABOR / DEPARTMENT OF LABOR (ended, from 2025-03-12, to 2026-04-20) |
> | Haaland | `9c8e881a…` `H8NM01331` | `Q54860790` | not in the dataset |
> | Long | `b95c3431…` `H0MO07113` | `usplum-5ac499b9…` | not in the dataset |
> | Loeffler | `6e532cb6…` `S0GA00526` | `Q76570207` | KELLY LOEFFLER — ADMINISTRATOR / SMALL BUSINESS ADMINISTRATION (current, from 2025-02-20) |
> | Maloney | `49001d74…` `H2NY22139` | `Q2262244` | not in the dataset |
> | Molinaro | `a65e5d9b…` `H2NY19127` | `Q6758333` | MARCUS MOLINARO — ADMINISTRATOR / DEPARTMENT OF TRANSPORTATION (ended, from 2025-08-04, to 2026-02-20); SENIOR ADVISOR / DEPARTMENT OF TRANSPORTATION (ended, from 2025-06-15, to 2025-08-03) |
> | Waltz | `98425a89…` `H8FL06148` | `Q55386653` | MICHAEL WALTZ — four positions, verbatim in the D1 manifest's `plum_facts` cell: USUN UNGA (AMB/COM) - REPRESENTATIVE … TO THE UNITED NATIONS / DEPARTMENT OF STATE (current, from 2025-10-01); ASSISTANT TO THE PRESIDENT AND NATIONAL SECURITY ADVISOR / EXECUTIVE OFFICE OF THE PRESIDENT - WHITE HOUSE OFFICE (ended, from 2025-01-20, to 2025-04-30); USUN (AMB/COM) - REPRESENTATIVE OF THE UNITED STATES OF AMERICA TO THE UNITED NATIONS, … / DEPARTMENT OF STATE (ended, from 2025-09-20, to 2026-05-28); ADVISOR / EXECUTIVE OFFICE OF THE PRESIDENT - WHITE HOUSE OFFICE (ended, from 2025-01-21, to 2025-09-19) |
>
> Under the three that are not in the dataset, the line to complete carries
> `<the appointee's own official page>` for its evidence (ruling 2). Prod's
> `plum_id`s for Molinaro and Waltz are not the clone's (`usplum-92e7…`,
> `usplum-10e2…`), and both are in today's file.
>
> **D2, as eight `same_person` verdicts would make it** (a scratch list
> outside the repo, keys from D1's lines; 04:54:50–04:54:56Z, 5.3 s; the
> manifest written outside the repo; never appliable). All 13 are in a
> writing class: `adopt` 12, `adopt_after_release` 1. Long `adopt` with the
> role line `Candidate for Senator` → `Candidate for Representative`; no
> other member carries one. Feed id `H0MO07113`: claimed by `b95c3431…`
> alone.
>
> **Long's row, prod beside the clone.**
>
> | | tier | role | live id | `plum_id` |
> |---|---|---|---|---|
> | prod (D1, D2) | `candidate` | `Candidate for Senator` | `H0MO07113` | `usplum-5ac499b9…` |
> | clone (12-16) | `candidate` | `Candidate for Senator` | `H0MO07113` | `usplum-5ac499b9…` |
>
> The feed lists one id for Long, `H0MO07113`. On the clone a second row
> named Billy Long, `ef88b5b4…` (`candidate`, active, `Candidate for
> Senator`), holds `S2MO00726` live and carries `H0MO07113` only under the
> legacy key `fec_id`, which is not a claim. The feed does not list
> `S2MO00726`. A third row, `1839f398…` "BILLY LONG" (`former`, active,
> SENIOR ADVISOR TO THE DIRECTOR), carries another `plum_id`
> (`usplum-5660437e…`) and no FEC id. Neither row was read on prod.

> **2026-12-17, cc-428 — the 13 held members applied on prod, and the House
> pass `held-members` (FIX-1464, FIX-1480).** Craig's eight verdicts of
> 12-15 are all `same_person`. They are the reviewed list's eight lines,
> appended byte for byte (`former-members-reviewed.tsv lines=8
> sha256=9ac076e8…`). The clone rehearsed first: set 4, Bishop and Long
> adopted (Long on his role line), Molinaro and Waltz held on the clone's own
> `plum_id`s; `--verify` 2 of 2. Prod's manifest
> (`docs/audits/2026-12-17-former-members-manifest.tsv`) was built at
> 00:49:40Z from feeds of `Wed, 16 Dec 2026 23:41:42 GMT` and PLUM
> `20261217001435-bgp`. Its set is 13: `adopt` 12, `adopt_after_release` 1,
> every hold 0, `insert` 0, role lines 1.
>
> **The apply** (Craig's go; gate open 00:56:51Z; sync row `5d6ba878…`
> 00:57:01.922–00:57:06.027Z, 3,736 ms): 13 written, 0 refused, 0 already
> applied.
>
> | member | class | row (live id) | what else |
> |---|---|---|---|
> | Inhofe `I000024` | `adopt` (R2′) | `864b9770…` (`S4OK00083`) | sibling `658195bc…` not written |
> | Mullin `M001190` | `adopt` (R2′) | `2d4b9674…` (`S2OK00186`) | sibling `6cf209a4…` not written |
> | Romney `R000615` | `adopt` (R2′) | `d80048d6…` (`S8UT00176`) | sibling `c38782bf…` not written |
> | Sinema `S001191` | `adopt` (R2′) | `9d0d8222…` (`S8AZ00197`) | sibling `b22ae238…` not written |
> | Menendez `M000639` | `adopt_after_release` | `92809489…` (`S6NJ00289`) | `H2NJ13075` off `747c96d0…` (`M001226`) onto this row's prior ids |
> | Bishop `B001311` | `adopt` | `c1768483…` (`H0NC09187`) | |
> | Chavez-DeRemer `C001135` | `adopt` | `6e5d3218…` (`H2OR05209`) | |
> | Haaland `H001080` | `adopt` | `9c8e881a…` (`H8NM01331`) | |
> | Long `L000576` | `adopt` | `b95c3431…` (`H0MO07113`) | role `Candidate for Senator` → `Candidate for Representative`, then the adopt |
> | Loeffler `L000594` | `adopt` | `6e532cb6…` (`S0GA00526`) | |
> | Maloney `M001185` | `adopt` | `49001d74…` (`H2NY22139`) | |
> | Molinaro `M001221` | `adopt` | `a65e5d9b…` (`H2NY19127`) | |
> | Waltz `W000823` | `adopt` | `98425a89…` (`H8FL06148`) | |
>
> Every row reads `former`, inactive, with its bioguide on that row alone.
> `--verify` held 13 of 13, with 4 siblings unchanged, 1 release, 1 role line,
> and the bioguide map at 735 with 0 collisions. `H2NJ13075`'s one claimant
> is now `92809489…`. The son's row keeps `M001226` and live `H2NJ08232`. A
> second dry run's set is **0**. Bioguide-keyed rows: 735 (538 elected and
> active, 197 former and inactive), from 722 (538, 184).
>
> **The House pass** (Craig's second go), two runs of `votes-reread.yml`
> under `held-members` (`108eeee7…` 01:07–01:52Z, `5b451f29…`
> 01:53–02:14Z): 2,610 rolls read, 8,564 rows inserted. Every one went to the
> eight House members cc-358 left unmatched, and each count equals cc-358's
> (Waltz 1,907, Bishop 1,892, Chavez-DeRemer 979, Molinaro 979, Long 913,
> Maloney 913, Mullin 913, Haaland 68). By Congress: 117th 4,633, 118th 3,916,
> 119th 15. `unmatched_distinct` 0. Nothing failed, skipped or disagreed.
> The Senate casts of Inhofe, Loeffler, Menendez, Mullin, Romney and Sinema
> wait on the vote-rolls walker's next run; that count is owed (cc-428's
> report).
