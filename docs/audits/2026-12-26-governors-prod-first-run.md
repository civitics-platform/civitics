# The governors on prod: the first run (cc-483, FIX-1551)

**Applied once, on Craig's go, 05:05:39Z to 05:05:50Z 2026-12-26: 56 offices and 56 people
in, 0 failed. What it left is at the end, under "The applied run".** Everything before that
is the plan as it stood when he was asked; nothing had been written by then but the dry
run's own log row.

The dry run on prod, 05:02:36Z to 05:02:57Z 2026-12-26, asked Wikidata four questions
and read 2,926 statements. The whole plan is
[2026-12-26-governors-prod-plan-dry.json](2026-12-26-governors-prod-plan-dry.json). How to
read one: [OPERATIONS](../OPERATIONS.md) §Who is a state's governor.

```
{"jurisdictions":56,"governors":56,"nobody":0,"unread":0,"held":0,"statements":{"read":2926,"no_start":255,"deprecated":1},"two_in_force":1,"two_parties":1,"coming":20,"checks":{"person":4,"day":5,"unanswered":0},"offices_to_insert":56,"rows":{"insert":56,"change":0,"end":0},"end_unknown":0,"same_person":{"by_id":9,"by_name_alone":6},"duplicates":{"rows":0,"offices":0},"wikidata_requests":4}
```

- **To write:** 56 offices and 56 people, all new. No row of another source.
- **Nobody is missing, unread or held.** One place has two in office by Wikidata, Puerto
  Rico: Pedro Pierluisi's statement has no end, and the later start decides.
- **Two parties at once are stored as none:** Puerto Rico's governor again (Republican and
  New Progressive).
- **Two have no last name stored,** Guam's and American Samoa's, because the family name
  Wikidata gives does not end their name.

## The 56

| jurisdiction | governor | party | since |
|---|---|---|---|
| Alabama | Kay Ivey | R | 2017-04-10 |
| Alaska | Jonathan Kreiss-Tomkins | D | 2026-12-07 |
| Arizona | Katie Hobbs | D | 2023-01-02 |
| Arkansas | Sarah Huckabee Sanders | R | 2023-01-10 |
| California | Gavin Newsom | D | 2019-01-07 |
| Colorado | Jared Polis | D | 2019-01-08 |
| Connecticut | Ned Lamont | D | 2019-01-09 |
| Delaware | Matt Meyer | D | 2025-01-21 |
| Florida | Ron DeSantis | R | 2019-01-08 |
| Georgia | Brian Kemp | R | 2019-01-14 |
| Hawaii | Josh Green | D | 2022-12-05 |
| Idaho | Brad Little | R | 2019-01-07 |
| Illinois | JB Pritzker | D | 2019-01-14 |
| Indiana | Mike Braun | R | 2025-01-13 |
| Iowa | Kim Reynolds | R | 2017-05-24 |
| Kansas | Laura Kelly | D | 2019-01-14 |
| Kentucky | Andy Beshear | D | 2019-12-10 |
| Louisiana | Jeff Landry | R | 2024-01-08 |
| Maine | Janet T. Mills | D | 2019-01-02 |
| Maryland | Wes Moore | D | 2023-01-18 |
| Massachusetts | Maura Healey | D | 2023-01-05 |
| Michigan | Gretchen Whitmer | D | 2019-01-01 |
| Minnesota | Tim Walz | D | 2019-01-07 |
| Mississippi | Tate Reeves | R | 2020-01-14 |
| Missouri | Mike Kehoe | R | 2025-01-13 |
| Montana | Greg Gianforte | R | 2021-01-04 |
| Nebraska | Jim Pillen | R | 2023-01-05 |
| Nevada | Joe Lombardo | R | 2023-01-02 |
| New Hampshire | Kelly Ayotte | R | 2025-01-09 |
| New Jersey | Mikie Sherrill | D | 2026-01-20 |
| New Mexico | Michelle Lujan Grisham | D | 2019-01-01 |
| New York | Kathy Hochul | D | 2021-08-24 |
| North Carolina | Josh Stein | D | 2025-01-01 |
| North Dakota | Kelly M. Armstrong | R | 2024-12-15 |
| Ohio | Mike DeWine | R | 2019-01-14 |
| Oklahoma | Kevin Stitt | R | 2019-01-14 |
| Oregon | Tina Kotek | D | 2023-01-09 |
| Pennsylvania | Josh Shapiro | D | 2023-01-17 |
| Rhode Island | Daniel McKee | D | 2021-03-02 |
| South Carolina | Henry McMaster | R | 2017-01-24 |
| South Dakota | Larry Rhoden | R | 2025-01-25 |
| Tennessee | Bill Lee | R | 2019-01-19 |
| Texas | Greg Abbott | R | 2015-01-20 |
| Utah | Spencer Cox | R | 2021-01-04 |
| Vermont | Phil Scott | R | 2017-01-05 |
| Virginia | Abigail Spanberger | D | 2026-01-17 |
| Washington | Bob Ferguson | D | 2025-01-15 |
| West Virginia | Patrick Morrisey | R | 2025-01-13 |
| Wisconsin | Tony Evers | D | 2019-01-07 |
| Wyoming | Mark Gordon | R | 2019-01-07 |
| American Samoa | Pula Nikolao Pula | R | 2025-01-03 |
| District of Columbia | Muriel Bowser (mayor) | D | 2015-01-02 |
| Guam | Lou Leon Guerrero | D | 2019-01-07 |
| Northern Mariana Islands | David M. Apatang | none | 2025-07-23 |
| Puerto Rico | Jenniffer González | none | 2025-01-02 |
| U.S. Virgin Islands | Albert Bryan Jr. | D | 2019-01-07 |

**Against cc-480's table of 2026-12-25: all 56 the same,** by name, party and day.

## Where the state's own page says otherwise

The same nine as cc-480's. The office's answer is the one written.

| | the office | the state's page |
|---|---|---|
| American Samoa | Pula Nikolao Pula, 2025-01-03 | Pula Nikolao Pula, 2025 |
| District of Columbia | Muriel Bowser, 2015-01-02 | nobody in office |
| Indiana | Mike Braun, 2025-01-13 | Eric Holcomb, 2017-01-09 |
| North Dakota | Kelly M. Armstrong, 2024-12-15 | Doug Burgum, 2016-12-15 |
| New Hampshire | Kelly Ayotte, 2025-01-09 | Chris Sununu, 2017-01-05 |
| Puerto Rico | Jenniffer González, 2025-01-02 | Jenniffer González, 2025 |
| South Dakota | Larry Rhoden, 2025-01-25 | Larry Rhoden, 2025-01-05 |
| Vermont | Phil Scott, 2017-01-05 | Phil Scott, 2017-01-06 |
| West Virginia | Patrick Morrisey, 2025-01-13 | Patrick Morrisey, 2025 |

## Who is coming

The same 20 as cc-480's. None is written before their day.

| day | state | ends | starts |
|---|---|---|---|
| 2027-01-01 | Michigan | Gretchen Whitmer | Jocelyn Benson |
| 2027-01-01 | New Mexico | Michelle Lujan Grisham | Deb Haaland |
| 2027-01-04 | California | Gavin Newsom | Xavier Becerra |
| 2027-01-04 | Minnesota | Tim Walz | Amy Klobuchar |
| 2027-01-04 | Nevada | Joe Lombardo | Aaron D. Ford |
| 2027-01-04 | Wisconsin | Tony Evers | David Crowley |
| 2027-01-04 | Wyoming | Mark Gordon | Eric Barlow |
| 2027-01-05 | Florida | Ron DeSantis | Byron Donalds |
| 2027-01-05 | Rhode Island | Daniel McKee | Helena Foulkes |
| 2027-01-06 | Maine | Janet T. Mills | Hannah Pingree |
| 2027-01-11 | Kansas | Laura Kelly | Cindy Holscher |
| 2027-01-11 | Ohio | Mike DeWine | Amy Acton |
| 2027-01-11 | Oklahoma | Kevin Stitt | Mike Mazzei |
| 2027-01-12 | Colorado | Jared Polis | Phil Weiser |
| 2027-01-12 | Georgia | Brian Kemp | Keisha Lance Bottoms |
| 2027-01-12 | Iowa | Kim Reynolds | Rob Sand |
| 2027-01-13 | South Carolina | Henry McMaster | Alan Wilson |
| 2027-01-16 | Tennessee | Bill Lee | Marsha Blackburn |
| 2027-01-18 | Alabama | Kay Ivey | Tommy Tuberville |
| 2027-01-19 | Texas | Greg Abbott | Gina Hinojosa |

## The same person's other rows

The same 15 as the clone's. Listed for the person linker; the run writes to none of them.

| | governor | the other row | tied by |
|---|---|---|---|
| Indiana | Mike Braun | Mike Braun, Senator, IN, not active | bioguide B001310, FEC S8IN00171 |
| Minnesota | Tim Walz | Timothy Walz, Candidate for Representative, MN | FEC H6MN01174 |
| Montana | Greg Gianforte | Greg Gianforte, Candidate for Representative, MT | FEC H8MT01182 |
| New Hampshire | Kelly Ayotte | Kelly Ayotte, Candidate for Senator, NH | FEC S0NH00235 |
| New Jersey | Mikie Sherrill | Mikie Sherrill, Representative, NJ, not active | bioguide S001207, FEC H8NJ11142 |
| New Mexico | Michelle Lujan Grisham | Michelle Lujan Grisham, Candidate for Representative, NM | FEC H8NM01257 |
| North Dakota | Kelly M. Armstrong | Kelly Armstrong, Representative, ND, not active | bioguide A000377, FEC H8ND00096 |
| Puerto Rico | Jenniffer González | Jenniffer González-Colón, Representative, PR, not active | bioguide G000582, FEC H6PR00082 |
| Virginia | Abigail Spanberger | Abigail Davis Spanberger, Representative, VA, not active | bioguide S001209, FEC H8VA07094 |
| California | Gavin Newsom | Gavin Newsom, Council Member, SF, not active | the name alone |
| Florida | Ron DeSantis | Ron Desantis, Candidate for President, US | the name alone |
| Maine | Janet T. Mills | Janet Mills, Candidate for Senator, ME | the name alone |
| Vermont | Phil Scott | Phil Scott, State Representative, VA | the name alone |
| West Virginia | Patrick Morrisey | Patrick Morrisey, Candidate for Senator, WV | the name alone |
| Wyoming | Mark Gordon | Mark Gordon, Candidate for Representative, AZ | the name alone |

## Prod before the run (05:02:29Z)

| | |
|---|---|
| the switch row | none |
| governors' rows | 0 |
| executive bodies in the 56 places | 0; the one elsewhere is the presidency |
| the pass's log rows | one, the nightly's of 21:09:57Z 12-25: dry, complete, 0 failed, the same counts |

That nightly ran before cc-482's landing, so its log row keeps no `answers`. It is also the
only earlier run: cc-483's prompt expected three.

## The applied run

| | |
|---|---|
| Craig's answer | "go — switch on and one run" |
| the switch row | claim 05:05:15.882Z to 05:05:21.756Z, 5.9 s: `governors_apply inserted` |
| the run | claim 05:05:37.391Z to 05:05:51.187Z, 13.8 s |
| its own counts | 112 inserted, 0 updated, 0 failed; 56 office slugs filled |

**Its plan was the dry run's:** the two files are the same but for the `dry_run` flag, so
the committed one is what the run wrote. The gate opened at the first poll both times, with
no blocking token. No dispatcher tick and no `skipped` log row fell inside either claim.

| | before, 05:02:29Z | after, 05:06:11Z |
|---|---|---|
| the switch row | none | `{"enabled": true}` |
| governors' rows, active | 0 | 56, 56 |
| offices in the 56 places | 0 | 56, each with its own slug |
| places with no active governor | 56 | 0 |
| places with two active, or with two offices | 0 | 0 |
| governors' rows with no office, another source's id, or an edge | 0 | 0 |
| another source's rows of a governor's name changed in the last hour | 0 | 0 |

All 56 stored rows read the plan's name, party, Q id and start day, with no end.

**A second dry run, 05:06Z the same day, planned 0 offices, 0 rows and 0 held.** Both runs'
log rows keep `answers` for all 56, so the next day's run has an earlier day to compare with.
