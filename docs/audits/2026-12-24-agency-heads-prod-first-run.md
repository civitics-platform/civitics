# The agency heads on prod: the first run (cc-466, FIX-1527)

**Applied once, on Craig's go, at 07:47:55Z 2026-12-24: 983 writes, 0 failed. What it
left is at the end, under "The applied run".** Everything before that is the plan as it
stood when he was asked.

The dry run on prod, 06:34:33Z to 06:37:17Z 2026-12-24 (165 s), wrote nothing but
its own log row. It read 2,468 of 2,468 nominations, 0 failed, and Wikidata
answered for every agency. The whole plan is
[2026-12-24-agency-heads-prod-plan-dry.json](2026-12-24-agency-heads-prod-plan-dry.json).
How to read one: OPERATIONS §Who heads an agency.

## Two effects no earlier report names

**1. The run would switch on 44 officials rows that read inactive today.** A
nominee who takes an existing row sets it active. On prod 44 of the 198 PLUM Book
rows it would take are inactive. 43 of the 44 keep an open confirmed post after
the run. The other is Pamela Bondi's "ATTORNEY GENERAL" row: the same run ends her
there and leaves the row active.

**2. The run would replace 23 PLUM Book edges that record an end.** 21 of them
become open. For nine of the 21, PLUM records the end in the same post the Senate
confirmed them to:

| agency | who | post in PLUM | PLUM's end |
|---|---|---|---|
| DOC | Pierre Gentin | General Counsel | 2026-05-01 |
| DOE | Preston Griffith | Under Secretary Of Energy | 2025-11-16 |
| DOS | Reed Rubinstein | Legal Adviser Of The Department Of State | 2026-06-12 |
| HHS | Susan Monarez | Director Of The Centers For Disease Control And Prevention | 2025-08-27 |
| HUD | Francis Cassidy | Assistant Secretary For Housing, Federal Housing Commissioner | 2026-05-31 |
| NRC | Ho Nieh | Commissioner | 2026-01-08 |
| SBA | Casey Mulligan | Chief Counsel For Advocacy | 2026-04-14 |
| TREAS | Michael Faulkender | Deputy Secretary Of The Treasury | 2025-08-23 |
| TREAS | William Long | Commissioner Of Internal Revenue | 2025-08-19 |

Three more (David Perdue, Lee Zeldin, Kelly Loeffler) carry one PLUM end, 2026-09-06,
and no start, so that day may be the file's and not a departure. The other nine ended
an earlier post, most often "Senior Advisor", around their confirmation. Bondi's and
Lori Chavez-DeRemer's PLUM ends (2026-04-03, 2026-04-20) become the day their successor
was confirmed (2026-08-08, 2026-09-30).

On the clone all nine read open after its applied runs too. No report said so.

## Who reads as head

| agency | head | role after the run | since |
|---|---|---|---|
| DOD | Pete Hegseth | Secretary of Defense | 2025-01-25 |
| DOE | Chris Wright | Secretary of Energy | 2025-02-03 |
| DOS | Marco Rubio | Secretary of State | 2025-01-21 |
| EPA | Lee Zeldin | Administrator of the Environmental Protection Agency | 2025-01-29 |
| FRS | Kevin Warsh | Chair of the Federal Reserve | 2026-05-22 |
| USDA | Brooke Rollins | Secretary of Agriculture | 2025-02-13 |

These are the six the clone has. Thirteen more read active today and stop:

| agency | who | role after the run | end | where the end came from |
|---|---|---|---|---|
| DHS | Kristi Noem | Secretary of Homeland Security | 2026-03-24 | the office statement |
| DOC | Penny Pritzker | Head of DOC | unknown | Wikidata withdrew the statement |
| DOI | Deb Haaland | Secretary of the Interior | 2025-01-20 | the office statement |
| DOJ | Pam Bondi | Attorney General | 2026-04-02 | the office statement |
| DOL | Julie Su | Head of DOL | 2025-01-20 | the next holder's start |
| DOT | Anthony Foxx | Secretary of Transportation | 2017-01-20 | the office statement |
| ED | John King Jr. | Secretary of Education | 2017-01-20 | the office statement |
| EEOC | Charlotte Burrows | Head of EEOC | unknown | no source has one |
| FDIC | Martin J. Gruenberg | Head of FDIC | unknown | no source has one |
| HUD | Shaun Donovan | Secretary of Housing and Urban Development | 2014-07-28 | the office statement |
| NRC | Shirley Ann Jackson | Head of NRC | unknown | no source has one |
| SBA | Linda McMahon | Administrator of the Small Business Administration | 2019-04-12 | the office statement |
| VA | Robert A. McDonald | Secretary of Veterans Affairs | 2017-01-20 | the office statement |

**2 edges would end on the run's own day with the end unknown:** Charlotte Burrows (EEOC), Martin J. Gruenberg (FDIC).
Both are open today and no source has an end, so the rule writes the run's day once
and marks it `end_known: false`. The clone's first applied run did the same on 12-23.
The prompt's read after the run expects none.

## The Senate's confirmations

| | prod's plan | the clone, three runs |
|---|---|---|
| nominee rows inserted | 142 | 142 |
| rows taken by name | 203 | 202 |
| other row changes | 73 (46 heads, 27 nominees) | 96 |
| nominee edges added | 142 | 158 |
| nominee edges changed | 377 | about 418 |
| Wikidata edges changed | 46 | 47 |
| **all writes** | **983** | about 1,060 |

The rows taken by name: 198 plum_book, 4 fec_bulk_cn, 1 no source (a state row). All 174 nominee edges that read ended and current today reopen.

A later confirmation ends three:

- DOJ Pamela Bondi, confirmed 2025-02-04, ended 2026-08-08 by Todd Blanche
- DHS Kristi Noem, confirmed 2025-01-25, ended 2026-03-23 by Markwayne Mullin
- DOL Lori Chavez-DeRemer, confirmed 2025-03-10, ended 2026-09-30 by Keith Sonderling

**One person is head on two rows** (a Wikidata one and a confirmed one) at DOD, DOE, DOS, EPA and USDA.

## Nominees on a row from a state or FEC source (FIX-1534)

Five take one by name in this run. The PLUM Book import had already placed each at the agency:

| agency | who | the row's role | the post |
|---|---|---|---|
| DOS | Herschel Walker | Candidate for Senator | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Commonwealth of The Bahamas |
| DOJ | Jeanine Pirro | Candidate for Senator | United States Attorney for the District of Columbia for the term of four years |
| DOJ | Matthew Harvey | Candidate for Senator | United States Attorney for the Northern District of West Virginia for the term of four years |
| DOS | Matthew Whitaker | Candidate for Senator | United States Permanent Representative on the Council of the North Atlantic Treaty Organization, with the rank and status of Ambassador Extraordinary and Plenipotentiary |
| HHS | Erica Schwartz | State Representative | the edge is already open and does not change (nomination 119-932-00) |

Seven already carry a nomination id from earlier runs, and their ended edges reopen:

| agency | who | the row's role | active | the post |
|---|---|---|---|---|
| DOJ | Dan Bishop | Representative | no | United States Attorney for the Middle District of North Carolina for the term of four years |
| DOS | David Brat | Candidate for Representative | yes | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Commonwealth of Australia |
| NASA | Matthew Anderson | Candidate for Representative | yes | Deputy Administrator of the National Aeronautics and Space Administration |
| DOS | Michael Vance | Candidate for Representative | yes | an Assistant Secretary of State (Intelligence and Research) |
| DOS | Michelle Steel | Representative | no | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Republic of Korea |
| DOD | Brian Birdwell | State Senator | yes | an Assistant Secretary of Defense |
| DOS | Daniel Perez | Representative | yes | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Federative Republic of Brazil |

## Linked people

| person | page header now | after |
|---|---|---|
| Deb Haaland | Head of DOI | Former Secretary of the Interior |
| Marco Rubio | Head of DOS | Secretary of State |
| Lee Zeldin | Head of EPA | Administrator of the Environmental Protection Agency |

Ryan Zinke's header stays "Representative"; his other record reads "Secretary of the
Interior" in place of "Head of DOI". The after column is computed from the plan by
person_search_rows()'s own order.

## Prod before the run (06:33:05Z)

| | |
|---|---|
| the switch row | none |
| Wikidata heads that read active | 19 |
| nominee edges: all, open, ended and current | 187, 13, 174 |
| heads' edges ended on the last run's day (12-19) with no end | 14 |
| nomination ids of another Congress than the 119th | 0 |
| Rubio at State, Rollins at Agriculture | neither stored |
| rows with a nomination id | 129 congress_nominations, 50 plum_book, 5 fec_bulk_cn, 2 no_source |
| the 18 statute rows | 17 active, hash `c670a12b…` |

## The applied run

| | |
|---|---|
| the first try for the switch row | 06:47:11Z to 06:52:11Z: the gate stayed shut (7 renders lost to timeouts in 60 min, limit 6), nothing written |
| the switch row | written 07:47:42Z; claim 07:47:37.688Z to 07:47:43.626Z |
| the run | claim 07:47:53.629Z to 07:50:06.687Z, 133 s |
| its own counts | 142 inserted, 841 updated, 0 failed |

**Its plan was the dry run's, write for write:** the same 983, each with the same values
before and after. So the committed plan file also holds what the run replaced. Craig
chose "go — switch on and run once", with the two effects at the top in the question.

| | before, 06:33:05Z | after, 07:50:12Z |
|---|---|---|
| Wikidata heads that read active | 19 | 6 |
| nominee edges | 187 | 532 |
| open | 13 | 529 |
| ended and current at once | 174 | 0 |
| marked as the head's | 0 | 20 |
| ended by a later confirmation | 0 | 3 |
| heads' edges ended on the last run's day with no end | 14 | 2 (Burrows, Gruenberg) |
| Rubio at State, Rollins at Agriculture | neither | both, open |
| ids of another Congress than the 119th | 0 | 0 |
| rows with a nomination id, active | 169 of 186 | 513 of 531 |
| the 18 statute rows | hash `c670a12b…` | the same hash |

The four linked people's headers read as the table above computed them.

**A second dry run, 07:50:19Z to 07:51:06Z, planned 0 rows and 0 edges.**
