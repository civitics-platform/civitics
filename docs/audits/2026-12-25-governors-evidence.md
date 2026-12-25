# The state governors, by two sources

Read on 2026-12-25 (UTC) for cc-477. "Today" is that day. Nothing was repaired and nothing was built; this file recommends nothing. No state governor is in the store: a search for "pritzker" finds only Penny Pritzker. The answers as read, trimmed to the fields used, are in [2026-12-25-governors-evidence.json](2026-12-25-governors-evidence.json).

- **OpenStates** is read two ways. Its API gives names and parties and no dates. Its public repository of people files gives the dates; it was read at `615029a3` (2026-12-23).
- **Wikidata** is read two ways. "Office" is the person's own statement that they hold the governor's office (P39). "State" is the state's own statement of who heads its government (P6). Where a table says only Wikidata, it is the office reading.
- **Our rows** are the local clone's, not prod's. Prod was not contacted.

## In short

| | OpenStates | Wikidata |
|---|---|---|
| states with a governor today, of 50 | 48 | 50 |
| of those, with a start day | 48 | 50 |
| of those, with a party | 48 | 50 |

They disagree on three states: Alaska and Hawaii on the person (OpenStates has nobody), Washington on the day.

## The fifty

"Since" is the day the person first took the office without a break. OpenStates now splits six governors into terms (Alabama, California, Colorado, Connecticut, Florida, Georgia), so its current role starts in 2023 there; the table joins the terms. In the last column, "same id" means the Congress or FEC id on Wikidata's page for the governor is the one on our row.

| state | OpenStates: governor, party, since | Wikidata: governor, party, since | same person | same day | our rows of that name |
|---|---|---|---|---|---|
| Alabama | Kay Ivey, Republican, 2017-04-10 | Kay Ivey, Republican, 2017-04-10 | yes | yes | 0 |
| Alaska | nobody; Mike Dunleavy's term ended 2026-12-07 | Jonathan Kreiss-Tomkins, Democratic, 2026-12-07 | **no** | – | 0 |
| Arizona | Katie Hobbs, Democratic, 2023-01-02 | Katie Hobbs, Democratic, 2023-01-02 | yes | yes | 0 |
| Arkansas | Sarah Huckabee Sanders, Republican, 2023-01-10 | Sarah Huckabee Sanders, Republican, 2023-01-10 | yes | yes | 0 |
| California | Gavin Newsom, Democratic, 2019-01-07 | Gavin Newsom, Democratic, 2019-01-07 | yes | yes | 1: Council Member, SF, not active, name only |
| Colorado | Jared Polis, Democratic, 2019-01-08 | Jared Polis, Democratic, 2019-01-08 | yes | yes | 0 |
| Connecticut | Ned Lamont, Democratic, 2019-01-09 | Ned Lamont, Democratic, 2019-01-09 | yes | yes | 0 |
| Delaware | Matt Meyer, Democratic, 2025-01-21 | Matt Meyer, Democratic, 2025-01-21 | yes | yes | 0 |
| Florida | Ron DeSantis, Republican, 2019-01-08 | Ron DeSantis, Republican, 2019-01-08 | yes | yes | 1: Candidate for President, US, name only |
| Georgia | Brian Kemp, Republican, 2019-01-14 | Brian Kemp, Republican, 2019-01-14 | yes | yes | 0 |
| Hawaii | nobody; Josh Green's term ended 2026-12-07 | Josh Green, Democratic, 2022-12-05 | **no** | – | 0 |
| Idaho | Brad Little, Republican, 2019-01-07 | Brad Little, Republican, 2019-01-07 | yes | yes | 0 |
| Illinois | J. B. Pritzker, Democratic, 2019-01-14 | JB Pritzker, Democratic, 2019-01-14 | yes | yes | 0 |
| Indiana | Mike Braun, Republican, 2025-01-13 | Mike Braun, Republican, 2025-01-13 | yes | yes | 1: Senator, not active, same id |
| Iowa | Kim Reynolds, Republican, 2017-05-24 | Kim Reynolds, Republican, 2017-05-24 | yes | yes | 0 |
| Kansas | Laura Kelly, Democratic, 2019-01-14 | Laura Kelly, Democratic, 2019-01-14 | yes | yes | 0 |
| Kentucky | Andy Beshear, Democratic, 2019-12-10 | Andy Beshear, Democratic, 2019-12-10 | yes | yes | 0 |
| Louisiana | Jeff Landry, Republican, 2024-01-08 | Jeff Landry, Republican, 2024-01-08 | yes | yes | 0 |
| Maine | Janet Mills, Democratic, 2019-01-02 | Janet T. Mills, Democratic, 2019-01-02 | yes | yes | 1: Candidate for Senator, name only |
| Maryland | Wes Moore, Democratic, 2023-01-18 | Wes Moore, Democratic, 2023-01-18 | yes | yes | 0 |
| Massachusetts | Maura Healey, Democratic, 2023-01-05 | Maura Healey, Democratic, 2023-01-05 | yes | yes | 0 |
| Michigan | Gretchen Whitmer, Democratic, 2019-01-01 | Gretchen Whitmer, Democratic, 2019-01-01 | yes | yes | 0 |
| Minnesota | Tim Walz, Democratic, 2019-01-07 | Tim Walz, Democratic, 2019-01-07 | yes | yes | 1: Candidate for Representative, same id |
| Mississippi | Tate Reeves, Republican, 2020-01-14 | Tate Reeves, Republican, 2020-01-14 | yes | yes | 0 |
| Missouri | Mike Kehoe, Republican, 2025-01-13 | Mike Kehoe, Republican, 2025-01-13 | yes | yes | 0 |
| Montana | Greg Gianforte, Republican, 2021-01-04 | Greg Gianforte, Republican, 2021-01-04 | yes | yes | 1: Candidate for Representative, same id |
| Nebraska | Jim Pillen, Republican, 2023-01-05 | Jim Pillen, Republican, 2023-01-05 | yes | yes | 0 |
| Nevada | Joe Lombardo, Republican, 2023-01-02 | Joe Lombardo, Republican, 2023-01-02 | yes | yes | 0 |
| New Hampshire | Kelly Ayotte, Republican, 2025-01-09 | Kelly Ayotte, Republican, 2025-01-09 | yes | yes | 1: Candidate for Senator, same id |
| New Jersey | Mikie Sherrill, Democratic, 2026-01-20 | Mikie Sherrill, Democratic, 2026-01-20 | yes | yes | 1: Representative, not active, same id |
| New Mexico | Michelle Lujan Grisham, Democratic, 2019-01-01 | Michelle Lujan Grisham, Democratic, 2019-01-01 | yes | yes | 1: Candidate for Representative, same id |
| New York | Kathy Hochul, Democratic, 2021-08-24 | Kathy Hochul, Democratic, 2021-08-24 | yes | yes | 0 |
| North Carolina | Josh Stein, Democratic, 2025-01-01 | Josh Stein, Democratic, 2025-01-01 | yes | yes | 0 |
| North Dakota | Kelly Armstrong, Republican, 2024-12-15 | Kelly M. Armstrong, Republican, 2024-12-15 | yes | yes | 1: Representative, not active, same id |
| Ohio | Mike DeWine, Republican, 2019-01-14 | Mike DeWine, Republican, 2019-01-14 | yes | yes | 0 |
| Oklahoma | Kevin Stitt, Republican, 2019-01-14 | Kevin Stitt, Republican, 2019-01-14 | yes | yes | 0 |
| Oregon | Tina Kotek, Democratic, 2023-01-09 | Tina Kotek, Democratic, 2023-01-09 | yes | yes | 0 |
| Pennsylvania | Josh Shapiro, Democratic, 2023-01-17 | Josh Shapiro, Democratic, 2023-01-17 | yes | yes | 0 |
| Rhode Island | Dan McKee, Democratic, 2021-03-02 | Daniel McKee, Democratic, 2021-03-02 | yes | yes | 0 |
| South Carolina | Henry McMaster, Republican, 2017-01-24 | Henry McMaster, Republican, 2017-01-24 | yes | yes | 0 |
| South Dakota | Larry Rhoden, Republican, 2025-01-25 | Larry Rhoden, Republican, 2025-01-25 | yes | yes | 0 |
| Tennessee | Bill Lee, Republican, 2019-01-19 | Bill Lee, Republican, 2019-01-19 | yes | yes | 0 |
| Texas | Greg Abbott, Republican, 2015-01-20 | Greg Abbott, Republican, 2015-01-20 | yes | yes | 0 |
| Utah | Spencer Cox, Republican, 2021-01-04 | Spencer Cox, Republican, 2021-01-04 | yes | yes | 0 |
| Vermont | Phil Scott, Republican, 2017-01-05 | Phil Scott, Republican, 2017-01-05 | yes | yes | 1: State Representative, VA, name only |
| Virginia | Abigail Spanberger, Democratic, 2026-01-17 | Abigail Spanberger, Democratic, 2026-01-17 | yes | yes | 1: Representative, not active, same id |
| Washington | Bob Ferguson, Democratic, 2025-01-09 | Bob Ferguson, Democratic, 2025-01-15 | yes | **no** | 0 |
| West Virginia | Patrick Morrisey, Republican, 2025-01-13 | Patrick Morrisey, Republican, 2025-01-13 | yes | yes | 1: Candidate for Senator, name only |
| Wisconsin | Tony Evers, Democratic, 2019-01-07 | Tony Evers, Democratic, 2019-01-07 | yes | yes | 0 |
| Wyoming | Mark Gordon, Republican, 2019-01-07 | Mark Gordon, Republican, 2019-01-07 | yes | yes | 1: Candidate for Representative, AZ, name only |

### The District and the territories, counted apart

| place | OpenStates | Wikidata | same person | same day | our rows of that name |
|---|---|---|---|---|---|
| American Samoa | no file | Pula Nikolao Pula, Republican, 2025-01-03 | **no** | – | 0 |
| District of Columbia | Muriel Bowser, Democratic, 2015-01-02 | Muriel Bowser, Democratic, 2015-01-02 | yes | yes | 0 |
| Guam | no file | Lou Leon Guerrero, Democratic, 2019-01-07 | **no** | – | 0 |
| Northern Mariana Islands | no file | David M. Apatang, no party, 2025-07-23 | **no** | – | 0 |
| Puerto Rico | Jenniffer González-Colón, Partido Nuevo Progresista, 2025-01-02 | Jenniffer González, Republican Party and New Progressive Party, 2025-01-02 | yes | yes | 1: Representative, not active, same id |
| United States Virgin Islands | no file | Albert Bryan Jr., Democratic, 2019-01-07 | **no** | – | 0 |

OpenStates files the District's mayor under the role `governor`.

### Where Wikidata's two readings differ

The state's page was read as the agency heads' page is: the newest start among the statements still in force.

| state | the state's page | the office |
|---|---|---|
| Indiana | Eric Holcomb, 2017-01-09, no end | Mike Braun, 2025-01-13 |
| New Hampshire | Chris Sununu, 2017-01-05, no end | Kelly Ayotte, 2025-01-09 |
| North Dakota | Doug Burgum, 2016-12-15, no end | Kelly M. Armstrong, 2024-12-15 |
| South Dakota | Larry Rhoden, 2025-01-05 | Larry Rhoden, 2025-01-25 |
| Vermont | Phil Scott, 2017-01-06 | Phil Scott, 2017-01-05 |
| West Virginia | Patrick Morrisey, 2025 (the year only) | Patrick Morrisey, 2025-01-13 |

Six states also have more than one statement in force on the state's page: Colorado, Kansas, Louisiana, Oklahoma, Washington and West Virginia. The newest start is the right person in all six.

## What each source covers

| governors, the 50 states | OpenStates | Wikidata |
|---|---|---|
| named today | 48 | 50 |
| party | 48 | 50 |
| start day | 48 (repository only) | 50 |
| day the current term ends | 48 (repository only) | 20, all in states with a named successor |
| an end for the governor before, where one took office in 2025 or 2026 (11) | 11; Alaska's has no successor | 11 |
| governors-elect named, of the 36 states that voted in November 2026 | 0 | 20, and Alaska's, who has taken office |
| the governor's number (45th, 47th) | never | 46 |
| requests this run | 80 to the API; 1 to the bulk file; 1 clone and 3 reads of the repository | 29 to the query service; 34 to the site's page history |

**What each cannot give**

- **The OpenStates API** has no dates for an executive. `current_role` holds a title, a class, and an empty district and division.
- **The bulk file** `people/current/il.csv` has no executive: 177 rows, 118 lower and 59 upper.
- **The API's limit is 10 requests a minute** and 250 a day. The legislators' pipeline waits 1 s between people requests (`PEOPLE_SLEEP_MS`); at that pace 24 of 69 requests were refused, and at 7 s none of 11.
- **OpenStates carries no Wikidata id** on any of its 201 executive files.
- **Wikidata's office has undated holders:** 226 statements in 21 states with no start and no end, most of them past governors. Two are television characters (Tommy Carcetti in Maryland, Todd Chavez in California). A read has to require a start.
- **Wikidata's 2026 election items** name a winner for California and the Virgin Islands, and for no other of the 39.

### The other statewide offices, the 50 states, counts only

| office | OpenStates: named / with start / with party | Wikidata: has an item / serving holder with a start / with party | next holder already named by Wikidata |
|---|---|---|---|
| lieutenant governor | 40 / 40 / 40 | 45 / 44 / 39 | 8 |
| attorney general | 47 / 47 / 47 | 50 / 50 / 39 | 1 |
| secretary of state | 26 / 10 / 26 | 48 / 31 / 25 | 2 |

- Secretary of state includes "Secretary of the Commonwealth". OpenStates also has a role "chief election officer", counted in none of these.
- Wikidata's figure is the newest-starting holder still in force. A few offices also have an old or invented holder in force; one of New York's two attorney general items has the television character Chuck Rhoades from 2018.
- Some states do not have the office. Which ones was not read, so a gap here is not always a miss.

## How each source says a governorship ended, and how soon it knew

- **OpenStates:** the role gets an `end_date`, and the file later moves from `executive/` to `retired/`. The end date is written in advance, as the end of the term.
- **Two of its own dates do not meet.** Washington's file ends Jay Inslee on 2025-01-15, the day Wikidata starts Bob Ferguson, and starts Ferguson on 01-09. West Virginia's ends Jim Justice on 2025-01-03, ten days before Patrick Morrisey.
- **It missed a short term.** Wikidata has Bethany Hall-Long as Delaware's governor from 2025-01-07 to 01-21. OpenStates has John Carney until 01-21 and no one between.
- **Wikidata:** the office statement gets an end (P582). All 11 states with a change have it. The state's page still has no end for the former governors of Indiana, New Hampshire and North Dakota.

Each source's cell is the day its public record first named the new governor, with the days after the inauguration. For OpenStates that is the day the file reached its main branch. For Wikidata it is the day the statement was added; its dates may have been filled in later.

| state | took office | OpenStates | Wikidata, the office | Wikidata, the state's page |
|---|---|---|---|---|
| North Carolina, Josh Stein | 2025-01-01 | 2026-08-27 (603) | 2025-01-02 (1) | 2025-11-21 (324) |
| New Hampshire, Kelly Ayotte | 2025-01-09 | 2026-08-27 (595) | 2025-01-09 (0) | never |
| Indiana, Mike Braun | 2025-01-13 | 2026-08-27 (591) | 2025-06-29 (167) | never |
| Missouri, Mike Kehoe | 2025-01-13 | 2026-08-27 (591) | 2025-06-29 (167) | 2025-11-07 (298) |
| West Virginia, Patrick Morrisey | 2025-01-13 | 2026-04-30 (472) | 2025-01-13 (0) | 2025-01-17 (4) |
| Washington, Bob Ferguson | 2025-01-15 | 2026-02-12 (393) | 2025-06-29 (165) | 2025-11-08 (297) |
| Delaware, Matt Meyer | 2025-01-21 | 2026-08-27 (583) | 2025-06-29 (159) | by 2025-02-02 (12) |
| South Dakota, Larry Rhoden | 2025-01-25 | 2026-04-30 (460) | 2025-01-29 (4) | 2025-01-27 (2) |
| Virginia, Abigail Spanberger | 2026-01-17 | 2026-08-27 (222) | 2025-11-05 (73 before) | 2026-01-18 (1) |
| New Jersey, Mikie Sherrill | 2026-01-20 | 2026-08-27 (219) | 2025-11-14 (67 before) | 2026-02-06 (17) |
| Alaska, Jonathan Kreiss-Tomkins | 2026-12-07 | not yet (18 so far) | 2026-11-15 (22 before) | 2026-11-15 (22 before) |
| *Puerto Rico, Jenniffer González* | 2025-01-02 | 2026-08-27 (602) | 2025-09-13 (254) | 2025-02-18 (47) |
| *American Samoa, Pula Nikolao Pula* | 2025-01-03 | no file | 2025-11-09 (310) | 2025-11-09 (310) |
| *Northern Mariana Islands, David M. Apatang* | 2025-07-23 | no file | 2025-11-09 (109) | 2025-11-09 (109) |

North Dakota's Kelly Armstrong took office on 2024-12-15, just outside the window: OpenStates 620 days, Wikidata's office 196, the state's page never.

- **OpenStates carried 10 of the 11 states, 219 to 603 days late.**
- **In between it was empty, or wrong.** Once an end date passes, the API stops listing the person: Alaska and Hawaii return nobody today. South Dakota went the other way. Kristi Noem's file kept an end of 2027-01-04, so it named her until 2026-04-30.
- **34 of its 48 current terms end between 2027-01-01 and 2027-01-20,** re-elected governors included. Josh Green shows that a sitting governor drops out too: his term ended in the file on 2026-12-07, and Wikidata still has him in office.

## The governors-elect of November 2026

OpenStates names none. No role in its executive files starts after today.

Wikidata names 20 with a start day. In all 20 the sitting governor's end is that same day. OpenStates' end day for the sitting governor agrees in 18; Georgia is a day earlier (01-11) and Texas nine (01-10).

| state | governor-elect | party | starts | our rows of that name |
|---|---|---|---|---|
| Alabama | Tommy Tuberville | R | 2027-01-18 | Senator, same id |
| California | Xavier Becerra | D | 2027-01-04 | Candidate for Representative, same id |
| Colorado | Phil Weiser | D | 2027-01-12 | 0 |
| Florida | Byron Donalds | R | 2027-01-05 | Representative, same id; two Candidate for Representative |
| Georgia | Keisha Lance Bottoms | D | 2027-01-12 | 0 |
| Iowa | Rob Sand | D | 2027-01-12 | 0 |
| Kansas | Cindy Holscher | D | 2027-01-11 | State Senator |
| Maine | Hannah Pingree | D | 2027-01-06 | 0 |
| Michigan | Jocelyn Benson | D | 2027-01-01 | 0 |
| Minnesota | Amy Klobuchar | D | 2027-01-04 | Senator, same id; Candidate for President |
| Nevada | Aaron D. Ford | D | 2027-01-04 | 0 |
| New Mexico | Deb Haaland | D | 2027-01-01 | Representative, not active, same id; Secretary of the Interior, not active, same id |
| Ohio | Amy Acton | D | 2027-01-11 | 0 |
| Oklahoma | Mike Mazzei | R | 2027-01-11 | 0 |
| Rhode Island | Helena Foulkes | D | 2027-01-05 | 0 |
| South Carolina | Alan Wilson | R | 2027-01-13 | 0 |
| Tennessee | Marsha Blackburn | R | 2027-01-16 | Senator, same id; Candidate for Representative |
| Texas | Gina Hinojosa | D | 2027-01-19 | State Representative |
| Wisconsin | David Crowley | D | 2027-01-04 | 0 |
| Wyoming | Eric Barlow | R | 2027-01-04 | State Senator |

- **Alaska voted too,** and its new governor took office on 2026-12-07.
- **The other 15 of the 36** have no next governor in either source: Arizona, Arkansas, Connecticut, Hawaii, Idaho, Illinois, Maryland, Massachusetts, Nebraska, New Hampshire, New York, Oregon, Pennsylvania, South Dakota, Vermont. Neither source says whether the sitting governor won.
- **The Virgin Islands' election** names Stacey Plaskett as the winner, with no start day. She has two rows here: Representative and Candidate for Representative, both the same id.

## Whose row

**14 of the 50 governors have a row of the same name, one each; 36 have none.**

| what the row is | n | who |
|---|---|---|
| a candidate for federal office | 8 | Ron DeSantis, Janet Mills, Tim Walz, Greg Gianforte, Kelly Ayotte, Michelle Lujan Grisham, Patrick Morrisey, Mark Gordon |
| a former member of Congress | 4 | Mike Braun, Kelly Armstrong, Mikie Sherrill, Abigail Spanberger |
| a city council member | 1 | Gavin Newsom, San Francisco |
| a state legislator | 1 | Phil Scott, a State Representative in Virginia |

- **8 are the same person by an id Wikidata holds:** Braun, Walz, Gianforte, Armstrong, Ayotte, Sherrill, Lujan Grisham, Spanberger.
- **6 match by name only:** Newsom, DeSantis, Mills, Scott, Morrisey, Gordon. Two are in another state: Scott in Virginia, and Gordon, a candidate in Arizona.
- **A name in another form is not counted.** Walz's row reads "Timothy Walz" and was found by its id. "Ronald Desantis" (Candidate for President) and "William Lee" (Candidate for Representative, Tennessee) were seen and not judged.
- **Of the 20 governors-elect, 9 have at least one row,** 14 rows in all. Three are sitting senators and one a sitting representative.
- **By OpenStates' own id, no governor meets a row.** None of its 201 executive files' ids is on the clone.

## How a governor would be keyed here

| column | what it needs | what fills it for a state legislator |
|---|---|---|
| `officials.full_name`, `role_title`, `jurisdiction_id` | NOT NULL, no default | the source's name; "State Senator" or "State Representative"; the state's row |
| `officials.governing_body_id` | may be null | the chamber, found or made by `resolveGoverningBodies` |
| `officials.tier` | NOT NULL, default `elected`; one of `elected`, `candidate`, `former` (17,965, 18,931 and 1,990 rows) | the default |
| `officials.party` | may be null; seven values | `mapParty`. Every one of the 48 reads the same from both sources. The Partido Nuevo Progresista reads `other` |
| `officials.term_start`, `term_end` | may be null | nothing: 0 of 7,467 active legislators has either |
| `officials.last_name` | may be null | nothing: 0 of 7,467 |
| `officials.source_ids` | NOT NULL, default `{}` | `openstates_id` alone, replaced whole at each import (FIX-1550) |
| `external_source_refs` | one row a source id | `openstates`, the person's id, `official`: the key the writer looks up |

- **A state's row exists for all fifty,** and for the District and the five territories. The abbreviation is `jurisdictions.short_name`.
- **No state has an executive body.** `governing_bodies` has the type `executive`, and one row of it: the Office of the President. A state's bodies are its two chambers.
- **Stable keys:** OpenStates' `ocd-person/…`, the same kind of id its legislators have, and Wikidata's Q id, which the agency heads use as `source_ids.wikidata_id`.

## Where a governor would show

JB Pritzker's row and an "Office of the Governor of Illinois" were made on the clone in one transaction and rolled back. The row went in with the columns above and no other. The clone had 38,886 officials before and after.

| reader | where read | the condition | result |
|---|---|---|---|
| the state's page, officials | `get_jurisdiction_page_live`; the page shows the first 50 | active, ordered by `role_title` then `last_name` | **does not show in 48 of 50 states.** "Candidate for…" sorts first. In Illinois all 51 rows read are candidates. It would show in North Dakota and South Dakota |
| the state's page, institutions | the same | an active body in the state | shows the new governor's office |
| search, and browse | `rebuild_entity_search_index`, officials block | `is_active`, and not a merge shell | **shows after the next rebuild,** as "Governor", with state, party and level; no chamber |
| search, one result a person | `person_search_rows` | the row is linked to a person | not read for an unlinked row, which keeps its own result |
| the district reader, a state | `readHolders`, `holderPlan` | title exactly "Senator", active, with a `congress_gov` id | does not show |
| the district reader, a legislative district | `readHolders` | `metadata.district_jurisdiction_id` is the district | does not show |
| "My representatives" | `readUserRepresentatives`, through `/api/graph/my-representatives` | the same two tests | does not show |
| by location | `find_representatives_by_location`, through `/api/representatives` | active, with a body, and the point inside the state | passes, among 443 House candidates; no page calls the route |
| the officials directory | `app/officials/page.tsx` | active, among the first 1,000 by `last_name` | shows only up to "Barletta": Abbott, Armstrong and Ayotte. A row with no `last_name` sorts last |
| the directory's filters | `OfficialsList.tsx` | chamber is "Senate" or "House"; party; state | passes party and state, never chamber |
| the sitemap | `refresh_official_content_ids`, `official_is_content_bearing` | has a vote, money or a connection | does not show; a new row has none |

## What no source gives

- Whether the sitting governor won, in the 15 states where nobody else is named.
- A governor of Guam, the Virgin Islands, American Samoa or the Northern Marianas from OpenStates.
- A party for the governor of the Northern Mariana Islands.
- An end day for a governor's term from Wikidata, before a successor is named.

## What is unread

- Prod's rows: the same-name counts and the page positions are the clone's.
- Whether the six name-only rows are the governor.
- Whether Wikidata holds an OpenStates id for a person. The property asked returned nothing, and it may not be the right one.
- Which states have no lieutenant governor or secretary of state.
- Which source is right on Washington's day, or on Alaska and Hawaii.
- How long OpenStates' API trails its own repository. Today the two list the same executives.

## Three ways to build it

No recommendation; the order is the prompt's.

| | from OpenStates, beside the legislators | from Wikidata, as the agency heads are read | from both, one deciding and one checking |
|---|---|---|---|
| what a run asks | the API: 50 requests, 5 minutes at 10 a minute, a fifth of the day's 250, and no dates. Or the repository's files, which have dates and no key | 4 queries for all fifty: the states, the state's page, the office's holders, their parties | both |
| how often | the bulk people import is daily, the API run weekly | the agency heads' pass is weekly | the slower of the two |
| the key | `ocd-person/…` | the Q id | both on one row, which FIX-1550 would drop at each import if the OpenStates writer is the one used |
| the start | the role's start; the terms must be joined in six states | the office's start. "The earlier of the two" is wrong in South Dakota (01-05) and West Virginia (the year only) | the two agree on 47 of 48 |
| the end | the term's end, written years ahead | the office's end, when someone writes it | either |
| right today | 48 of 50; nobody in two | the office alone: 50. Both pages required, as for an agency: 47, and nobody in Indiana, New Hampshire and North Dakota | agree on the person in 48; the check is silent in two |
| on an inauguration day | the old governor drops out by date. The new one appears when a volunteer adds the file: 219 to 603 days for the last ten | the 20 named now change over by date, with no edit. Of the last 11 changes the office had 7 by the fourth day, 3 of them before it, and 4 after 159 to 167 days | the old one ends on time; the new one is unchecked until OpenStates has the file |
| a governor with a row of the same name | the writer looks up its own id only, so all 14 get a second row | an id match finds 8 of the 14; the other 6 are a name alone | the same as Wikidata |
| what stays wrong | empty states after every inauguration, re-elected governors among them; a wrong name when a term is cut short (South Dakota, 460 days) | anyone can edit it; undated and invented holders must be filtered; a change nobody writes is not seen (four took over five months) | which one wins must be chosen for each disagreement; three today |
