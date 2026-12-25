# The people who left, and the laws, on prod (cc-474, FIX-1541, FIX-1491)

What prod held and what the run would write, as read before Craig was asked. The runs are at the end.
How to read a plan: OPERATIONS §Who heads an agency. The plan whole:
[2026-12-25-agency-heads-prod-plan-dry.json](2026-12-25-agency-heads-prod-plan-dry.json).

## The restore

Dry at 05:44Z 2026-12-25: 203 pairs in the file of 12-24, 203 matched, none skipped. Applied on his go inside
the claim 06:37:59.317Z to 06:38:15.130Z: **203 written, 0 failed.** Dry again at 06:38Z: all 203 already carry the record.

| | prod | the clone (cc-469) |
|---|---|---|
| pairs in the file | 203 | 203 |
| written | 203 | 201 |
| skipped, another source holds the pair | 0 | 2 |

## The plan

Dry on prod, 06:38:29Z to 06:39:27Z, 57 s, exit 0, the switch on. It read 2,468 of 2,468 nominations, 0 failed.
**40 writes.**

| | prod | the clone, cc-469 and cc-470 |
|---|---|---|
| confirmations PLUM ends | 11 | 11, the same people |
| rows switched on | 15 | 8 |
| rows switched off | 9 | 9 |
| rows with new title or dates | 1 (Pritzker) | 1 |
| rows inserted | 1 (Johnson) | 1 |
| rows given a nomination id | 1 (Schwartz) | 0 |
| confirmation edges: new, ended, day moved | 1, 9, 2 | 1, 9, 2 |
| Wikidata edges | 1 (Pritzker) | 1 |

The six heads are the six: Hegseth (DOD), Wright (DOE), Rubio (DOS), Zeldin (EPA), Warsh (FRS), Rollins (USDA).
No row with a congress_gov id is written, none merged away, and `is_active` is written only on rows of this pass
and of the PLUM Book. The nominations pass writes no Wikidata edge.

### Who it ends

| who | the post | confirmed | PLUM's start | the end | reads now |
|---|---|---|---|---|---|
| William Long | Commissioner of Internal Revenue (TREAS) | 2025-06-12 | 2025-06-15 | **2025-08-19** | open |
| Michael Faulkender | Deputy Secretary of the Treasury (TREAS) | 2025-03-26 | 2025-03-27 | **2025-08-23** | open |
| Susan Monarez | Director of the Centers for Disease Control and Prevention (HHS) | 2025-07-29 | 2025-07-29 | **2025-08-27** | open |
| Preston Griffith | Under Secretary of Energy (DOE) | 2025-07-09 | 2025-07-10 | **2025-11-16** | open |
| Ho Nieh | Member of the Nuclear Regulatory Commission (NRC) | 2025-11-19 | 2025-12-04 | **2026-01-08** | open |
| Pamela Bondi | Attorney General (DOJ) | 2025-02-04 | 2025-02-05 | **2026-04-03** | 2026-08-08 |
| Casey Mulligan | Chief Counsel for Advocacy, Small Business Administration (SBA) | 2025-08-01 | 2025-08-05 | **2026-04-14** | open |
| Lori Chavez-DeRemer | Secretary of Labor (DOL) | 2025-03-10 | 2025-03-12 | **2026-04-20** | 2026-09-30 |
| Pierre Gentin | General Counsel of the Department of Commerce (DOC) | 2025-10-07 | 2025-10-16 | **2026-05-01** | open |
| Francis Cassidy | Assistant Secretary of Housing and Urban Development (HUD) | 2025-12-18 | 2026-01-05 | **2026-05-31** | open |
| Reed Rubinstein | Legal Adviser of the Department of State (DOS) | 2025-05-13 | 2025-05-27 | **2026-06-12** | open |

### Whose PLUM end it does not take

| who | confirmed to | what PLUM has | why |
|---|---|---|---|
| Andrew Hughes (HUD) | Deputy Secretary of Housing and Urban Development, 2025-06-10 | CHIEF OF STAFF, 2025-01-20 to 2025-06-24 | an earlier post, begun before the confirmation |
| Cheryl Mason (VA) | Inspector General, Department of Veterans Affairs, 2025-07-31 | SENIOR ADVISOR TO THE SECRETARY, 2025-02-13 to 2025-08-03 | an earlier post, begun before the confirmation |
| David Perdue (DOS) | Ambassador Extraordinary and Plenipotentiary of the United States of America to the People's Republic of China, 2025-04-29 | CHINA - AMBASSADOR TO THE PEOPLE'S REPUBLIC OF, no days | PLUM reads them as gone and gives no day |
| Jonathan Burke (TREAS) | Assistant Secretary for Terrorist Financing, Department of the Treasury, 2025-12-18 | SENIOR ADVISOR, 2025-10-06 to 2025-12-30 | an earlier post, begun before the confirmation |
| Luke Pettit (TREAS) | Assistant Secretary of the Treasury, 2025-07-15 | SENIOR ADVISOR, 2025-07-14 to 2025-07-23 | an earlier post, begun before the confirmation |
| David Fink (DOT) | Administrator of the Federal Railroad Administration, 2025-10-07 | SENIOR ADVISOR, 2025-06-29 to 2025-10-18 | an earlier post, begun before the confirmation |
| Jeffrey Hall (EPA) | Assistant Administrator of the Environmental Protection Agency, 2025-12-18 | SENIOR ADVISOR TO THE ADMINISTRATOR, 2025-06-09 to 2026-01-01 | an earlier post, begun before the confirmation |
| Douglas Troutman (EPA) | Assistant Administrator for Toxic Substances of the Environmental Protection Agency, 2025-12-18 | SENIOR ADVISOR TO THE ADMINISTRATOR, 2025-09-07 to 2026-01-01 | an earlier post, begun before the confirmation |
| Lee Zeldin (EPA) | Administrator of the Environmental Protection Agency, 2025-01-29 | ADMINISTRATOR, no days | PLUM reads them as gone and gives no day |
| Leslie Beyer (DOI) | Assistant Secretary of the Interior, 2025-09-18 | SENIOR ADVISOR, 2025-07-14 to 2025-09-21 | an earlier post, begun before the confirmation |
| Rodney Scott (DHS) | Commissioner of U.S. Customs and Border Protection, Department of Homeland Security, 2025-06-18 | SENIOR ADVISOR, 2025-01-20 to 2025-06-17 | an earlier post, begun before the confirmation |
| Kelly Loeffler (SBA) | Administrator of the Small Business Administration, 2025-02-19 | ADMINISTRATOR, no days | PLUM reads them as gone and gives no day |

### Rows switched on

Each holds an open confirmation. The role is the row's own, and the run does not change it: for ten of the 15 it is
not the post they were confirmed to.

| who | row of | the row says | confirmed to |
|---|---|---|---|
| William Long | this pass | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Republic of Iceland | Ambassador Extraordinary and Plenipotentiary of the United States of America to the Republic of Iceland, 2026-05-18 |
| MARTIN MAKARY | PLUM Book | COMMISSIONER OF FOOD AND DRUGS | Commissioner of Food and Drugs, Department of Health and Human Services, 2025-03-25 |
| DARRELL OWENS | PLUM Book | DEPUTY ASSISTANT SECRETARY FOR CONGRESSIONAL AFFAIRS | U.S. Representative to the Organization for Security and Cooperation in Europe, with the rank of Ambassador, 2026-06-23 |
| Wesley Brooks | this pass | Assistant Secretary of State for Oceans and International Environmental and Scientific Affairs | Assistant Secretary of State for Oceans and International Environmental and Scientific Affairs, 2026-05-18 |
| CATHERINE DILLON | PLUM Book | WHITE HOUSE LIAISON | Assistant Secretary of State (Educational and Cultural Affairs), 2026-05-18 |
| YEOUK KIM | PLUM Book | DEPUTY ASSISTANT SECRETARY | Representative of the United States of America to the Association of Southeast Asian Nations, with the rank and status of Ambassador Extraordinary and Plenipotentiary, 2026-05-18 |
| WILLIAM BOYLE | PLUM Book | DIRECTOR OFF OF USED NUCLEAR FUEL DISPOSITION RESEARCH AND DEVELOPMENT | United States Attorney for the Eastern District of North Carolina, 2026-05-18 |
| Robert Cekada | this pass | Director, Bureau of Alcohol, Tobacco, Firearms, and Explosives | Director, Bureau of Alcohol, Tobacco, Firearms, and Explosives, 2026-04-29 |
| GEORGE MCMASTER | PLUM Book | Director of Policy and Planning | Assistant Secretary of the Treasury, 2026-08-07 |
| FRANCIS BROOKE | PLUM Book | COUNSELOR | Deputy Secretary of the Treasury, 2026-08-07 |
| DANIEL EDWARDS | PLUM Book | PRINCIPAL DEPUTY ASSISTANT SECRETARY FOR AVIATION AND INTERNATIONAL AFFAIRS | Assistant Secretary of Transportation, 2026-05-18 |
| JOYCE MEYER | PLUM Book | SENIOR ADVISOR | Under Secretary of Commerce for Economic Affairs, 2025-12-18 |
| Steven Haines | PLUM Book | SENIOR ADVISOR | Assistant Secretary of Commerce, 2026-05-18 |
| JOSEPH EDLOW | PLUM Book | SENIOR ADVISOR | Director of United States Citizenship and Immigration Services, Department of Homeland Security, 2025-07-15 |
| David LaCerte | this pass | a Member of the Federal Energy Regulatory Commission for the remainder of the term expiring June 30, 2026 | the same |

- **Martin Makary goes on, and PLUM has him gone on 2026-05-12.** His pair is one of the three the restore does not
  reach, so the store holds an open confirmation and no record of an end. His row reads inactive today.
- **William Boyle:** the row's role is an Energy Department post on nuclear fuel, the confirmation a United States
  Attorney. They may be two people of one name. Not read.

### Rows switched off

All nine are PLUM Book rows: Cassidy, Monarez, Rubinstein, Bondi, Faulkender, Nieh, Gentin, Chavez-DeRemer and
Mulligan. Griffith keeps an open post at State, so his row stays on; Long's row goes on for
Iceland while his IRS post ends.

### The other three

- **Brian Johnson (CFPB):** a new row and an open edge, "Director, Bureau of Consumer Financial Protection",
  confirmed 2026-12-20. Not marked as the head. A House candidate of the same name is left alone.
- **Penny Pritzker (DOC):** "Head of DOC" with no dates becomes "Secretary of Commerce", 2013-06-26 to 2017-01-20,
  on the row and the edge.
- **Erica Schwartz (HHS), not in the prompt:** a State Representative row takes the nomination id 119-932-00 again.
  The run of 12-24 wrote it; the OpenStates import sets `source_ids` whole
  (`packages/data/src/pipelines/openstates/writer.ts:208`) and dropped it. Nothing else of the row changes. Whether
  she is the nominee is FIX-1534; the import is FIX-1550.

## The rows named after laws

Read at 06:39:28Z: 18 rows, 17 active, 18 edges, 6 of them open. None fails a guard. **No refuse line holds a row**, and no page
view of any of the 18 is stored. The hash is the one cc-466 read, `c670a12b…`.

| store | rows | what happens |
|---|---|---|
| officials | 18 | deleted |
| entity_connections, the P457 edges | 18 | deleted |
| official_content_ids, the sitemap list | 18 | deleted |
| entity_search_index | 17 | deleted |
| enrichment_queue | 1 | deleted |
| page_views, entity_tags | 0 | |
| entity_connection_stats_mv | 18 | its own crawl clears it |
| official_homepage_stats_mv | 18 | the 06:00Z daily clears it |
| agency_page_cache | 9 pages | the refresh after the run |

## Craig's answers

1. The restore: "go — put the records back".
2. The run and the delete: "go — the run and the delete". The question named Makary, Boyle and Schwartz first.
3. The pages: "good".

## The runs

| | the gate | the claim | result |
|---|---|---|---|
| the restore | ok at 06:37:54Z | 06:37:59.317Z to 06:38:15.130Z, 15.8 s | 203 written, 0 failed |
| the applied run | ok at 06:42:43Z | 06:42:47.584Z to 06:43:39.877Z, 52.3 s | 1 inserted, 39 updated, 0 failed |
| the delete | ok at 06:44:00Z | 06:44:04.682Z to 06:44:12.792Z, 8.1 s | 18 officials, 18 edges, 18 sitemap ids, 17 search rows, 1 queue row |
| the refresh | ok at 06:44:31Z | 06:44:36.092Z to 06:44:48.155Z, 12.1 s | 140 pages, 57 changed, 83 the same |

Each gate opened on its first poll with nothing blocked, and no pipeline logged `skipped` inside a claim. One
dispatcher tick fell inside the applied run's claim, 57688 at 06:43:00Z, `nothing_due`; the other three had none.

**The applied plan was the dry run's, write for write.** The two files differ in the `dry_run` flag and two
timestamps, so the committed file also holds what the run replaced.

| | before, 05:44:17Z | after, 06:44:58Z |
|---|---|---|
| confirmations | 532 | 533 |
| open | 529 | 521 |
| ended and current at once | 0 | 0 |
| marked as the head's | 20 | 20 |
| carrying PLUM's record | 0 | 203 |
| ended by a later confirmation | 3 | 1 (Noem) |
| ended by the PLUM Book | 0 | 11 |
| kept rows active with no open appointment | 2 | 0 |
| kept rows inactive with one | 15 | 0 |
| rows with a nomination id, active | 512 of 530 | 520 of 532 |
| rows of a state or candidate source, `is_active` moved | | 0 |
| Wikidata heads that read active | 6 | the same 6 |
| the rows named after laws | 18, hash `c670a12b…` | 0 |
| linked people's headers | | unchanged |

**A second dry run, 06:45:02Z to 06:45:54Z, planned 0 rows and 0 edges.** The statute read at 06:44:17Z counts 0
victims and 0 rows in all 64 lines.
