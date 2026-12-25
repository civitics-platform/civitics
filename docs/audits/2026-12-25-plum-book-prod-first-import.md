# The PLUM Book import on prod, forced dry, and what it would write (cc-479, FIX-1548, FIX-1543, FIX-1545, FIX-1549)

What prod held and what the import would write, as read before Craig was asked. The runs and the readings after are at the end. How to read a plan: OPERATIONS §Who heads an agency.
The plan file is 3,638,269 bytes, over the 1 MB line, so it is not committed: sha256 `3b215ea56a6e2bf8bec765f9fce35dbb8f224eca87478dcb62c7aa8211a37692`.

## The plan

Dry on prod, 09:12:16Z to 09:13:19Z 2026-12-25, 63 s, exit 0, 0 failed. Prod has no `plum_book_apply` row. PLUM's file is the one of 2026-10-12, the same prod already holds under the old code.

|  | prod | the clone (cc-475 and cc-476 together) |
|---|---|---|
| people inserted | 1,080 | 1,081 |
| appointments inserted | 1,189 | 1,189 |
| rows that gain only their dates | 4,683 | 4,875 |
| rows to active | 821 | 757 |
| rows to inactive | 1,436, 156 of them dropped by the file | 1,294 and 173 |
| rows with a new title | 1,352 | 1,318 |
| rows that get only a PLUM id | 94 | 76 |
| PLUM's record put beside a confirmation | 134 | 44 |
| the import's own appointments changed | 77 | 0 |
| the import's own appointments swept | 4 | 0 |
| another source's appointments changed | 0 | 0 |

**Row writes 8,744, all writes 10,148.** The estimate (decision C): 63 s for the dry run, 10,148 writes at 0.08 s each, four at a time, 203 s, and 60 s: **326 s, 5.4 minutes**. With row writes only it is 298 s. Under 7.5.

### Read against the stop conditions

- Every appointment inserted, changed or swept is of source `plum_book`. The three pairs a Wikidata head holds (Rubio, Zeldin, Noem) and the 331 a confirmation holds are left alone.
- Every row written beyond a PLUM id is a PLUM Book row; the import's own rule refuses one with a nomination id, a member's id or `merged_into`. Of 523 rows known from cc-466's and cc-474's plans to carry a nomination id, 18 are in the plan, each for its PLUM id alone.
- No name is on two new rows at one agency. None of the six the Senate confirmed gets a new row.
- 1,080 people in (line 2,000), 1,436 rows to inactive (2,500), 8,744 row writes (14,000).

### The people new to prod

| agency | people | serving | appointments | the alias used |
|---|---|---|---|---|
| DOD | 487 | 374 | 520 | OFFICE OF THE SECRETARY OF WAR |
| USDA | 479 | 340 | 520 |  |
| OMB | 70 | 50 | 80 | EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF MANAGEMENT AND BUDGET |
| ONCD | 21 | 19 | 22 | EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF THE NATIONAL CYBER DIRECTOR |
| ATBCB | 14 | 13 | 14 | U.S. ACCESS BOARD (ARCHITECTURAL AND TRANSPORTATION BARRIERS COMPLIANCE BOARD) |
| CPSC | 9 | 7 | 33 |  |

109 of the appointments go to people prod already has. 187 people come in on two ids or more and get one row each.

**Names on two new rows,** each with posts at two agencies, which the import does not join:

| name | rows |
|---|---|
| ISABELLA D'ANTONIO | DOD, SPECIAL ASSISTANT, ended 2026-05-02; ONCD, SPECIAL ASSISTANT, serving |
| ABBY MCHAN | OMB, DEPUTY TO THE ASSOCIATE DIRECTOR FOR LEGISLATIVE AFFAIRS (HOUSE), ended 2026-03-07; USDA, SENIOR ADVISOR, serving |
| JAMES BISHOP | OMB, DEPUTY DIRECTOR OFFICE OF MANAGEMENT AND BUDGET, ended 2025-11-11; DOD, DEPUTY CHIEF INFORMATION OFFICER FOR CYBERSECURITY, serving |

**The six the Senate confirmed,** and the row each takes:

| name | agency | the row | id |
|---|---|---|---|
| EARL MATTHEWS | DOD | General Counsel of the Department of Defense | 0c7cec1f-b817-449d-84f3-092228defad1 |
| MICHAEL PAYNE | DOD | Director of Cost Assessment and Program Evaluation, Department of Defense | 242e5cae-5e04-42ed-9f35-4e959dca2b78 |
| KEITH BASS | DOD | an Assistant Secretary of Defense | a7fc063d-dcaf-4054-8ba0-dfa97fd16d60 |
| MICHAEL POWERS | DOD | Deputy Under Secretary of Defense | 1493c6ea-8f7f-4e49-8e87-51a15c225254 |
| DERRICK ANDERSON | DOD | an Assistant Secretary of Defense | 7d9529fd-8f51-4276-88b0-6ab505ff0567 |
| Brooke Rollins | USDA | Secretary of Agriculture | 64b577ba-a9ab-4e52-ab6a-60be83b7ec03 |

### The rows that change

| agency | to active | to inactive | new title |
|---|---|---|---|
| DHS | 79 | 135 | 137 |
| VA | 46 | 151 | 70 |
| DOJ | 53 | 135 | 118 |
| dropped, no post in the file | 0 | 156 | 0 |
| TREAS | 52 | 99 | 89 |
| DOE | 49 | 91 | 74 |
| HHS | 68 | 60 | 118 |
| EPA | 55 | 53 | 64 |
| DOS | 36 | 66 | 52 |
| DOC | 35 | 65 | 53 |
| DOT | 39 | 54 | 64 |
| DOL | 41 | 49 | 49 |
| DOI | 45 | 44 | 89 |
| NRC | 14 | 58 | 17 |
| ED | 46 | 19 | 63 |
| HUD | 25 | 38 | 36 |
| SBA | 28 | 22 | 38 |
| OPM | 11 | 34 | 24 |
| SSA | 23 | 14 | 72 |
| GSA | 13 | 18 | 26 |

Five who go from Former to serving:

| name | agency | the row said | it would say | from | to | id |
|---|---|---|---|---|---|---|
| THOMAS CORLETT | EPA | SENIOR ADVISOR TO THE ADMINISTRATOR | DEPUTY CHIEF OF STAFF FOR PROGRAM OFFICES AND REGIONAL AFFAIRS | 2026-01-25 |  | 896da074-44ea-470a-8ae6-18b33dfdbacc |
| JACK LUND | PBGC | SENIOR POLICY ADVISOR | GENERAL COUNSEL | 2026-04-25 |  | 77255cf8-2897-4ba1-b26e-48f34ca39977 |
| JAKE LEVENE | HHS | SENIOR ADVISOR FOR SPECIAL PROJECTS | DEPUTY CHIEF OF STAFF FOR SPECIAL PROJECTS | 2025-08-10 |  | 2e41820e-e7dd-464e-9e24-c47a16432e2b |
| ERIC STEIN | DOS | DEPUTY DIRECTOR | CHIEF OF STAFF | 2025-12-11 |  | 0d1bb20a-f831-4276-bbf1-f0b6846af182 |
| JESSICA CURYTO | DOC | SENIOR ADVISOR | DEPUTY ASSISTANT SECRETARY FOR TECHNOLOGY SECURITY | 2026-03-08 |  | cddcb7ef-ed55-4e35-aa7e-277642a23cec |

Five who go the other way:

| name | agency | the row said | it would say | from | to | id |
|---|---|---|---|---|---|---|
| TODD LYONS | DHS | the same title | the same title | 2025-03-16 | 2026-05-14 | 7805113f-9bfd-46d4-9827-1a90c97a8c14 |
| JENNIFER HIGGINS | DHS | DEPUTY DIRECTOR, CITIZENSHIP AND IMMIGRATION SERVICES | DIRECTOR, OFFICE NATIONAL CAPITAL REGION COORDINATION | 2025-02-09 | 2026-03-06 | 06f55c64-c528-4757-a401-16fbfad7f808 |
| VICTORIA PORTO | DHS | DIRECTOR CIVIL RIGHTS AND CIVIL LIBERTIES PROGRAMS BRANCH | DEPUTY CHIEF FINANCIAL OFFICER | 2025-08-10 | 2026-03-07 | 040b2f4b-9071-412e-a963-7c240392423a |
| CARL ALEXANDRE | DOJ | the same title | the same title | 2020-11-08 | 2026-04-30 | 38d4864f-4f58-4f29-b66d-3c0bb53bbce0 |
| MICHAEL BURGESS | EPA | the same title | the same title | 2025-03-23 | 2026-04-18 | 4607b053-3262-4ba7-a2b7-87a5b435cf9c |

Five who take a new title and stay as they were:

| name | agency | the row said | it would say | from | to | id |
|---|---|---|---|---|---|---|
| EMILY COVINGTON | DOJ | ASSISTANT DIRECTOR OF PUBLIC AFFAIRS | DIRECTOR, OFFICE OF PUBLIC AFFAIRS | 2026-03-09 |  | 68613f00-7f4f-4962-bbdf-6bb6808849e3 |
| CHARLES WALL | DHS | OFFICE DIRECTOR | DEPUTY DIRECTOR, IMMIGRATION AND CUSTOMS ENFORCEMENT | 2026-02-08 |  | a8f251c8-386a-49a1-bd1a-e0b3d8d60c17 |
| THOMAS KIMSEY | SBA | ASSOCIATE ADMINISTRATOR FOR CAPITAL ACCESS | ASSOCIATE ADMINISTRATOR FOR INTERNATIONAL TRADE | 2026-06-14 |  | 9f17fc6e-e4a6-40a8-a386-57a26b1e4982 |
| JANENE CORRADO | DHS | DEPUTY CHIEF OF STAFF | CHIEF OF STAFF | 2021-02-28 | 2025-04-05 | eb1b4ab4-336f-4209-99e4-7455c64375e2 |
| STEPHANIE HARIDOPOLOS | HHS | SENIOR ADVISOR | PRINCIPAL DEPUTY ASSISTANT SECRETARY FOR POLICY AND STRATEGY | 2026-04-19 |  | a7d90f92-876f-4b12-aeec-c79330822ad9 |

### The people the file dropped

156 rows, the same 156 the clone switched off. Their titles stay and they gain no dates. For 17 of them the clone has another row of the same name with an open post, so the row that goes inactive is most often an older copy: Michael Huckabee's (Israel) and Callista Gingrich's (Switzerland and Liechtenstein) are.

Adam Candeub, Adam Scheinman, Adam Starr, Alexander Hoehn-Saric, Andrew Stadnik, Andrew Strelcheck, Anjaneya Kovvali, Anne Witkowsky, Anthony Guglielmi, Anthony Spotswood, Benjamin Friedman, Benjamin Gibbons, Bernard Hansen, Billy Long, Bogden George, Brendan Iber, Brenton Weintraub, Brian Christine, Bridget Ohickey, Bruce Voight, Bryan Miller, Callista Gingrich, Carter Keeton, Chairty Wallace, Charles Addington, Christopher Dimuro, Christopher Oconnell, Colleen Kiko, Courtney Parella, Craig Trainor, Damon Hagan, Daniel Herman, David Applegate, Dean Borsos, Deborah Connor, Diemidio Katherine, Donald Bauer, Douglas Hickey, Earl Miller, Edward Cronin, Edward Martin, Jr., Edward Murray, Elizabeth Askey, Emily Hall, Eric Benderson, Eric Degree, Erin Gaide, Evan Howell, Fleet White, Frances Gaulke, Gaby Watts, Gary Merson, Gary Snyder, Gentry Smith, Hailey Feuer, James Deir, James Gerst, James Martin, Jana Fong-Swamidoss, Jason Bannan, Jason Lee, Jeffrey Boshek, Jessica Milano, John Battle, John Becker, John Daigle, John Desrocher, John Mitchell, John Schorn, John Walsh, Jonathan Blais, Jonathan Kurland, Jonathan Ross, Jose Fernandez, Joseph Donnelly, Joshua Jackson, Judith Dawson, Julie Turner, Justin Siberell, Karl Huth, Katerine Truitt, Kathleen Gallagher, Kendra Burnette, Kevin Bearquiver, Kevin Jinks, Kim Yuri, Kirk Howard, Kristine Brown, Lindsay Brendan, Lisa Rosenmerkel, Lisa Thomas, Logan Kossak, Louis Galarowicz, Lynne Tracy, Magaret Evans, Maisha Moore, Mallory Stewart, Manuel Davila, Marcia Sigal, Marjorie Rollinson, Mark Hulse, Marko Elez, Mary Cheng, Mary Kelleher, Mary Robinson, Matthew Campbell, Matthew Tragresser, Megan Oconnor, Mia D'Andrea, Michael Bennett, Michael Huckabee, Michael Pentony, Mojdeh Bahar, Morris Pasqual, Nathan Swinton, Nick Ivory, Nicolaos Totten, Nina Fite, Parker Zak, Patricia Collins, Patricia Mahoney, Patricia Mclaughlin, Paul Brubaker, Perkins Sara, Peter Haas, Peter Mitchener, Philip Hegseth, Prasad Chumble, Rachel Baker, Rebecca Terricciano, Reginald Cummings, Robert Chao, Robert Ivester, Robert Wellen, Roger Mishoe, Ronald Gidwitz, Rostyslav Shiller, Ryan Shaedig, Sam Le, Sean Plankey, Shanna Ratnesar-Shumate, Sigrid Gonzalez, Stephanie Allen, Stephanie Molinaro, Steven Miska, Susan Wilschke, Thomas Fuller, Timothy Oshea, Travis Riddle, Troup Hemenway, Tulinabo Mushingi, Uzra Zeya, Victor Silva Santos, Victoria Miller, Virginia Hinzman, Wendy Nilsen.

### What the plan writes that the prompt does not name

**46 rows of other people's sources take a PLUM id by name:** 31 candidates from FEC's file, one from its spending file, 14 that name no source, state legislators and judges in the 13 cases the clone can show. 33 of them also gain an appointment at one of the six agencies. The match is on the name alone, with one row of that name in the store, so some may be two people. No title, date or active mark of theirs changes.

| name | row of | the new appointment | serving | id |
|---|---|---|---|---|
| Anthony Smith | a candidate | DOD, PRINCIPAL DIRECTOR TO THE DEPUTY CHIEF INFORMATION OFFICER FOR COMMAND, CONTROL AND COMMUNICATIONS | yes | d597229d-71dc-457b-b241-caad4170d2c6 |
| Charles Tassell | a candidate | USDA, STATE DIRECTOR - OHIO | yes | 0e7d5c4c-bfb7-427d-a5b8-459a99eafddc |
| Christopher Collins | a candidate | DOD, DIRECTOR, DEVELOPMENTAL TEST AND EVALUATION | no | ad26d49c-c42b-4cd0-a90b-042841a85b66 |
| Colby Jenkins | a candidate | DOD, DEPUTY ASSISTANT SECRETARY OF WAR (IRREGULAR WARFARE AND COUNTERTERRORISM) | yes | 32d1f752-cc29-4a08-8e81-cc27759f1063 |
| Connie Conway | a candidate | USDA, STATE EXECUTIVE DIRECTOR - CALIFORNIA | yes | 7ccd5f57-db35-44e4-bfd1-37e1c1621b07 |
| David Beckwith | a candidate | DOD, DEPUTY ASSISTANT SECRETARY OF WAR (STRATEGIC, SPACE, AND INTELLIGENCE PORTFOLIO MGMT) | no | 76fc77b1-0e42-4ae8-a201-5d6eb2929ef9 |
| David Matthews | a candidate | USDA, DIRECTOR OF STATE OPERATIONS | no | 044e565d-21fd-4105-adac-501724645672 |
| David Sharp | a candidate | DOD, CHIEF OF CONTRACTING | yes | 8c54e8fe-7e28-4c7e-a053-bdfede167633 |
| Elmer Roman | a candidate | DOD, DEPUTY ASSISTANT SECRETARY OF WAR (MISSION INTEGRATION) | no | a0513018-fe38-4d13-95d6-86dd2708d5b6 |
| George Kelly | a candidate | USDA, ADMINISTRATOR, RURAL HOUSING SERVICE | yes | cbc755ac-7ca9-4d3b-87dc-453d1f224a62 |
| Jason Allen | a candidate | USDA, SENIOR ADVISOR | yes | e8d99699-a8e8-4d15-8efe-ea46956a586a |
| Jennifer Horn | a candidate | USDA, CHIEF OF STAFF TO THE DEPUTY SECRETARY AND SENIOR ADVISOR TO THE OFFICE OF THE SECRETARY | yes | 600ea868-9069-41b9-8b5e-cb8c88bf07b4 |
| Jerry Sonnenberg | a candidate | USDA, STATE EXECUTIVE DIRECTOR - COLORADO | yes | 9dc9d6d2-eecd-4e58-ae04-f785f23e7624 |
| John Hill | a candidate | DOD, DEPUTY ASSISTANT SECRETARY OF WAR (SPACE POLICY) | no | a4cf49be-4966-43c0-92a7-99a1baa2f0de |
| John Whitley | a candidate | DOD, SENIOR ADVISOR TO THE DEPUTY SECRETARY OF WAR | yes | 7f85c54e-27bf-4f45-836b-0ff15cd9cfca |
| Joseph Perez | a candidate | OMB, CONFIDENTIAL ASSISTANT | yes | 5b940913-10d3-4ff9-a646-16249be445d8 |
| Kailee Buller | a candidate | USDA, CHIEF OF STAFF | no | c487b067-37a3-4474-888a-0bfb20c043f0 |
| Katherine Arrington | a candidate | DOD, DEPUTY CHIEF INFORMATION OFFICER FOR CYBERSECURITY | no | 703fa280-8605-4ca1-b76a-7a890a2af851 |
| Kevin Ball | a candidate | OMB, SENIOR ADVISOR, INTELLIGENCE AND INTERNATIONAL AFFAIRS | yes | b9cee01c-fea2-4e89-9f59-c6ba551ea7ef |
| Laurie Buckhout | a candidate | DOD, DEPUTY ASSISTANT SECRETARY OF WAR (CYBER POLICY); ONCD, ASSISTANT NATIONAL CYBER DIRECTOR FOR POLICY | no | d062a142-17cd-4b2c-a838-1411270e513d |
| Lisa Ramirez | a candidate | USDA, DIRECTOR, NATIONAL JOB CORPS | yes | 7fa5237a-a65f-4059-acf1-bdd0be28fb9d |
| Melissa Bailey | a candidate | USDA, ASSOCIATE ADMINISTRATOR | yes | 11aee30b-9eef-47ae-ba3e-5d89ad17a378 |
| Michael Foster | a candidate | USDA, STATE EXECUTIVE DIRECTOR | yes | 1517eb21-2671-4659-8db0-bb7cb9bf52f0 |
| Michelle Moore | a candidate | USDA, DEPUTY DIRECTOR FOR PROGRAM ANALYSIS | no | 8b5d7e7e-9b20-42e8-9580-b239ae8572b6 |
| Patrick Witt | a candidate | DOD, CHIEF OF STAFF, OFFICE OF STRATEGIC CAPITAL | yes | 7bbd4770-3694-4b81-9845-1fa954c288d0 |
| Robert Brady | a candidate | DOD, CHIEF OPERATING OFFICER | yes | ed98320c-8369-4619-8bfe-55c9f9cfceb8 |
| Ronald Russell | a candidate | USDA, STATE EXECUTIVE DIRECTOR - MISSOURI | yes | 337f55af-79e6-41d4-9b74-62ccedf10718 |
| Steven Brown | no source named, not on the clone | USDA, STATE EXECUTIVE DIRECTOR - INDIANA | yes | 91e7ed04-6b42-491c-ada1-e392051253c6 |
| Steven Peterson | a candidate | USDA, ASSOCIATE ADMINISTRATOR | yes | 0cc59aa6-1085-42fe-898f-f645ad399945 |
| Thomas Campbell | a candidate | USDA, STATE DIRECTOR - NORTH DAKOTA | yes | 8f5b3250-8981-478e-bb81-0c6f36096f2c |
| Thomas Harrison | a candidate | USDA, STATE DIRECTOR - WYOMING | yes | f65bae0b-ce81-4881-aebd-217616afc1a4 |
| Thomas Johnson | a candidate | DOD, DIRECTOR, LAND FORCES DIVISION | yes | 6a0a6ab1-9219-4890-9539-bad12e2c4a1a |
| Thomas Williams | a candidate | OMB, ASSOCIATE DIRECTOR FOR DEFENSE PROGRAMS | yes | b8f67293-d4b2-4d46-bbae-98334a55d426 |

With an id and no new appointment: Brandon Smith, Brian Birdwell, Brian Kennedy, Bruce Starr, Carl Anderson, Charles Cunningham, Cory Wilson, Daniel Collins, James Wilkinson, Jeffrey Graham, Michael Johnson, Samuel Nelson, Scott Wilson. Robert Allen (Defense) and James Miller (Agriculture), candidates whose rows already hold a PLUM id, gain an appointment too.

**77 of the import's own appointments change and 4 are swept.** The old code put a person's ids on whichever row of the name came first; the new rule takes the row appointed at the agency. 15 change to ended, 19 to open, and 43 keep their state and change a title, a day or an id. The 4 swept are on the rows of John Kane, Jennifer Smith and Grace Lee, state representatives on the clone, and of Timothy Watkins (DOL).

**134 PLUM records go beside confirmations,** where the clone had 44: 32 at Defense, 11 at Agriculture, the rest at agencies where prod's older run had taken the pair first. 132 had none; 2 change an id.

### Who the pass after it would end

Read from the records above by the rule of 12-24: PLUM has them from the confirmation day or later, and gone since. The pass itself is planned after the import.

| who | agency | PLUM's start | the end |
|---|---|---|---|
| Aaron Reitz | DOJ | 2025-04-01 | 2025-06-11 |
| Abigail Slater | DOJ | 2025-03-12 | 2026-02-12 |
| James Caggy | DOD | 2025-12-22 | 2026-05-09 |
| Martin Makary | HHS | 2025-03-25 | 2026-05-12 |

PLUM also has an end for Kramer, Szabo, Turner and Busterud (EPA), Shumate (DOJ) and Hamilton (DHS). Each is an earlier post, most often Senior Advisor.

## Prod before

`scripts/fix1549-read-plum-book.sql` at 09:12:13Z and `scripts/fix1527-read-after-apply.sql` at 09:12:15Z. The box at 09:12:04Z: nothing held, `pause` false, no nightly running, 0 startup timeouts in 3 h.

|  | 09:12Z |
|---|---|
| PLUM Book rows | 9,435 |
| active | 5,444 |
| with a date | 0 |
| active with no open appointment | 1,462 |
| inactive and holding an open post that reads current: PLUM Book rows | 817 |
| the same, rows of other sources | 18 |
| EPA: open posts, of them on a row that reads Former | 162, 56 |
| DHS: open posts, of them on a row that reads Former | 459, 79 |
| NRC: open posts, of them on a row that reads Former | 70, 14 |
| PLUM Book appointments at the six agencies | 0 |
| confirmations, open | 533, 521 |
| confirmations carrying PLUM's record | 203 |
| dead tuples: officials, entity_connections | 46, 1,786 |

## Craig's answer

"go — switch on, import, then the pass". The question named the 46 rows taken by name alone and the four the pass would end.

## The runs

| | the gate | the claim | result |
|---|---|---|---|
| the switch row | ok at 09:26:31Z | 09:26:35.964Z to 09:26:41.864Z, 5.9 s | one row, `{"enabled": true}` |
| the import | ok at 09:26:48Z | 09:26:51.811Z to 09:30:43.877Z, 232.1 s | 1,080 inserted, 9,068 updated, 0 failed |
| the pass | ok at 09:33:28Z | 09:33:33.403Z to 09:34:40.491Z, 67.1 s | 0 inserted, 8 updated, 0 failed |
| the refresh | ok at 09:34:55Z | 09:35:00.866Z to 09:35:12.931Z, 12.1 s | 140 pages, 41 changed, 99 the same |

Each gate opened on its first poll with nothing blocked. The pass's waited 90.7 s, the pacer that keeps a launch off the half hour.

- **The applied import was the dry run's, write for write:** the two plan files differ in the `dry_run` flag alone. The applied one is 3,638,270 bytes, sha256 `fcac077c61ba842d0bae12306df2ba2bdbcfc4923d9cb4fe4ad9f90929c91e6c`.
- **The time:** 232 s against the 326 s estimated, about 170 s of it writing.
- **Inside the import's claim** one pipeline logged `skipped`, `financial_entity_totals_refresh` at 09:27:00Z, for the held session, and four dispatcher lines fell: 57785 to 57788, two reaps and two `nothing_due`. The other three claims had neither.
- **The pass's plan,** dry at 09:30:53Z, 51 s: 4 confirmations ended, 4 rows to inactive, nothing else. It held every condition, so no second question was asked.

| who the pass ended | the post | confirmed | the day |
|---|---|---|---|
| Aaron Reitz | an Assistant Attorney General (DOJ) | 2025-03-26 | 2025-06-11 |
| Abigail Slater | an Assistant Attorney General (DOJ) | 2025-03-11 | 2026-02-12 |
| James Caggy | an Assistant Secretary of Defense (DOD) | 2025-12-18 | 2026-05-09 |
| Martin Makary | Commissioner of Food and Drugs (HHS) | 2025-03-25 | 2026-05-12 |

## Prod after

The same two files, at 09:35:13Z and 09:35:15Z.

| | before, 09:12Z | after, 09:35Z |
|---|---|---|
| PLUM Book rows | 9,435 | 10,515 |
| active | 5,444 | 5,629 |
| with a date | 0 | 8,494 |
| with neither date, active and inactive | 5,444 and 3,991 | 283 and 1,738 |
| active with no open appointment | 1,462 | 0 |
| inactive and holding an open post that reads current: PLUM Book rows | 817 | 0 |
| the same, rows of other sources | 18 | 19 |
| EPA, DHS, NRC: open posts on a row that reads Former | 56, 79, 14 | 0, 0, 0 |
| Defense appointments, open | 0 | 520, 396 |
| Agriculture | 0 | 520, 365 |
| OMB | 0 | 80, 54 |
| Consumer Product Safety | 0 | 33, 16 |
| National Cyber Director | 0 | 22, 19 |
| Access Board | 0 | 14, 13 |
| names on two rows made by the run at one agency | | 0 |
| Brooke Rollins's rows | 2 | 2 |
| confirmations, open | 533, 521 | 533, 517 |
| confirmations carrying PLUM's record | 203 | 335 |
| confirmations ended by the PLUM Book | 11 | 15 |
| confirmations written over by another source | 0 | 0 |
| kept rows whose active mark disagrees with their appointments | 0 | 0 |
| the six heads | | the same |

**A second dry run of each, ended by 09:36:07Z, planned 0 rows and 0 edges.**

- **The 283 active rows with neither date** are the 236 that carry a nomination id, which the pass keeps, and 47 whose record in PLUM has no start.
- **The 1,738 inactive ones** read "dates not on record". The clone has 247. Prod holds more PLUM Book rows, 10,515 against 9,188: the older import made them, and the file does not reach an inactive row it no longer lists.
- **The 19 who serve and read Former on a row of another source:**

| the row | who |
|---|---|
| a candidate or a former member, from FEC (10) | Anthony Ramirez, Charles King, Connie Conway, Dan Bishop, James Miller, Michael Waltz, Michelle Steel, Seth Cohen, Jessica Taylor, Kelly Loeffler |
| a council member (5) | Alex Parker, Jane Kim, John Carroll, John Walker, Patricia Lee |
| a judge (1) | Samuel Nelson |
| a former agency head, from Wikidata (3) | Janet Dhillon (EEOC), Kristi Noem (DHS), Linda McMahon (SBA) |

Connie Conway is the one added: her row, a former Representative's, took PLUM's post at Agriculture. The import never writes these rows' active mark.

## The two tables

| | officials | entity_connections |
|---|---|---|
| dead before | 46 | 1,786 |
| dead at 09:35:13Z | 4 | 1,984 |
| last vacuum | autovacuum, 09:30:49Z 12-25, six seconds after the import | dispatched, 12:57:02Z 12-24 |
| its dispatched vacuum is due | at 600 dead, or 2027-01-01T09:30Z | at 340,833 dead, or 12:57Z 12-25 |

No vacuum was run by hand.
