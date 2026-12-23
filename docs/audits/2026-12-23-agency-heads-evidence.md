# Agency heads, the evidence side by side (FIX-1527)

The rows were read on prod at 2026-12-23T04:52:30.848809+00:00; Wikidata was read from 2026-12-23T04:52:49.091Z to 2026-12-23T04:54:00.345Z, 60 requests. "Today" is 2026-12-23 (UTC). Nothing was repaired, and this file recommends nothing. Every binding as read is in the .json beside it.

## The properties, in Wikidata's words

| property | English label | description | rows it has written |
|---|---|---|---|
| P488 | chairperson | presiding member of an organization, group or body | 46 |
| P457 | foundational text | text through which an institution or object has been created or established | 18 |
| P3764 | pole position | person, who starts race at first row (leader in the starting grid) | 0 |
| P6774 | Mod DB game ID | identifier of a video game on moddb.com | 0 |
| P7628 | none | – | 0 |
| P1037 | director / manager | person who manages any kind of group or organisation | not mapped |
| P2388 | position held by head of the organization | position of the head of this item | not mapped |
| P39 | position held | subject currently or formerly holds the object position or public office | not mapped |

## R0 beside prod's rows

R0 picks 19 people; 19 `Head of` rows read active. Active and not picked: 0. Picked and not active: 0.

## The agencies with a `Head of` row

A rule's cell says whether it keeps the row's active head. `not R0's pick` means the row is active and today's statements no longer pick it.

| agency | prod's active head, statement's start | O1: the office page's holder, start | confirmed to the head's title | R1 | R2a | R2b | R3 | R4 |
|---|---|---|---|---|---|---|---|---|
| DHS | Kristi Noem, 2025-01-25 | Markwayne Mullin, 2026-03-24 | Markwayne Mullin, 2026-03-23 | yes | no | no | no | no |
| DOC | Penny Pritzker, no start (a statement deprecated by Wikidata) | Howard Lutnick, 2025-02-19 | – | no | no | no | no | no |
| DOD | Pete Hegseth, 2025-01-25 | Pete Hegseth, 2025-09-05 | – | yes | yes | yes | yes | yes |
| DOE | Chris Wright, 2025-02-04 | Chris Wright, 2025-02-03 | – | yes | yes | yes | yes | yes |
| DOI | Deb Haaland, 2021-03-16 | Doug Burgum, 2025-02-01 | – | yes | no | no | yes | no |
| DOJ | Pam Bondi, 2025-01-01 | Todd Blanche, 2026-08-08 | TODD BLANCHE, 2026-08-08 | yes | no | no | no | no |
| DOL | Julie Su, 2023-03-11 | Keith Sonderling, 2026-04-20 | Keith Sonderling, 2026-09-30 | yes | yes | no | no | no |
| DOS | Marco Rubio, 2025-01-21 | Marco Rubio, 2025-01-21 | – | yes | yes | yes | yes | yes |
| DOT | Anthony Foxx, no start | Sean Duffy, 2025-01-28 | – | no | no | no | no | no |
| ED | John King Jr., no start | Linda McMahon, 2025-03-03 | Linda McMahon, 2025-03-03 | no | no | no | no | no |
| EEOC | Q109146906, 2021-01-20 | no holder read as serving | – | no | no | no | no | no |
| EPA | Lee Zeldin, 2025-01-29 | Lee Zeldin, 2025-01-29 | – | yes | yes | yes | yes | yes |
| FCC | none active | no holder read as serving | – | – | – | – | – | – |
| FDIC | Martin J. Gruenberg, no start | no holder read as serving | – | no | no | no | no | no |
| FRS | Kevin Warsh, 2026-05-22 | Kevin Warsh, 2026-05-22 | – | yes | yes | yes | yes | yes |
| HUD | Shaun Donovan, no start | Scott Turner, 2025-02-05 | – | no | no | no | no | no |
| NRC | Shirley Ann Jackson, 1995-01-01 | no office named | – | yes | yes | no | yes | yes |
| SBA | Linda McMahon, no start | Kelly Loeffler, 2025-02-20 | – | no | no | no | no | no |
| SEC | none active | no holder read as serving | – | – | – | – | – | – |
| USDA | Brooke Rollins, 2025-02-13 | Brooke Rollins, 2025-02-13 | – | yes | yes | yes | yes | yes |
| VA | Robert A. McDonald, 2014-07-30 | Doug Collins, 2025-02-05 | – | yes | no | no | yes | no |

## Other agencies where R0 picks someone

None.

## The counts

| rule | of 19 active heads, kept | who | of 21 agencies with a row, left with no head |
|---|---|---|---|
| R1 | 12 | Kristi Noem, Pete Hegseth, Chris Wright, Deb Haaland, Pam Bondi, Julie Su, Marco Rubio, Lee Zeldin, Kevin Warsh, Shirley Ann Jackson, Brooke Rollins, Robert A. McDonald | 9 |
| R2a | 8 | Pete Hegseth, Chris Wright, Julie Su, Marco Rubio, Lee Zeldin, Kevin Warsh, Shirley Ann Jackson, Brooke Rollins | 13 |
| R2b | 6 | Pete Hegseth, Chris Wright, Marco Rubio, Lee Zeldin, Kevin Warsh, Brooke Rollins | 15 |
| R3 | 9 | Pete Hegseth, Chris Wright, Deb Haaland, Marco Rubio, Lee Zeldin, Kevin Warsh, Shirley Ann Jackson, Brooke Rollins, Robert A. McDonald | 12 |
| R4 | 7 | Pete Hegseth, Chris Wright, Marco Rubio, Lee Zeldin, Kevin Warsh, Shirley Ann Jackson, Brooke Rollins | 14 |

| count | n | which |
|---|---|---|
| agencies asked | 47 | – |
| name an office (P2388) | 27 | CFPB, CPSC, DHS, DOC, DOD, DOE, DOI, DOJ, DOL, DOS, DOT, ED, EEOC, EPA, FCC, FDIC, FRS, GSA, HUD, NASA, SBA, SEC, SSA, TREAS, USDA, USPS, VA |
| the office page names a serving holder (O1) | 20 | DHS, DOC, DOD, DOE, DOI, DOJ, DOL, DOS, DOT, ED, EPA, FRS, GSA, HUD, NASA, SBA, TREAS, USDA, USPS, VA |
| of those, no officials row by Q id | 13 | DHS Markwayne Mullin, DOC Howard Lutnick, DOI Doug Burgum, DOJ Todd Blanche, DOL Keith Sonderling, DOT Sean Duffy, GSA Emily Webster Murphy, HUD Scott Turner, NASA Jared Isaacman, SBA Kelly Loeffler, TREAS Scott Bessent, USPS David P. Steiner, VA Doug Collins |
| of those, no officials row by name | 4 | GSA Emily Webster Murphy, HUD Scott Turner, USPS David P. Steiner, VA Doug Collins |
| T matched a confirmed title | 5 | DHS, DOJ, DOL, ED, GSA |

### The office page's holders and their rows

| agency | office | holder, start | row by Q id | rows by name |
|---|---|---|---|---|
| DHS | United States Secretary of Homeland Security | Markwayne Mullin, 2026-03-24 | none | 3: Senator (fec_bulk_cn, not active); Secretary of Homeland Security (congress_nominations, active); Candidate for Representative (fec_bulk_cn, active) |
| DOC | United States Secretary of Commerce | Howard Lutnick, 2025-02-19 | none | 1: SECRETARY (plum_book, active) |
| DOD | United States Secretary of War (deprecated by Wikidata); United States Secretary of Defense | Pete Hegseth, 2025-09-05 | Head of DOD, active | 1: Head of DOD (wikidata_agency_leadership, active) |
| DOE | United States Secretary of Energy | Chris Wright, 2025-02-03 | Head of DOE, active | 2: Candidate for Representative (fec_bulk_cn, active); Head of DOE (wikidata_agency_leadership, active) |
| DOI | United States Secretary of the Interior | Doug Burgum, 2025-02-01 | none | 1: Candidate for President (fec_bulk_cn, active) |
| DOJ | United States Attorney General | Todd Blanche, 2026-08-08 | none | 1: DEPUTY ATTORNEY GENERAL (plum_book, active) |
| DOL | United States Secretary of Labor | Keith Sonderling, 2026-04-20 | none | 4: Secretary of Labor (congress_nominations, active); DEPUTY SECRETARY OF LABOR (plum_book, not active); Deputy Secretary of Labor (congress_nominations, active); DEPUTY SECRETARY OF LABOR (plum_book, not active) |
| DOS | United States Secretary of State | Marco Rubio, 2025-01-21 | Head of DOS, active | 3: Head of DOS (wikidata_agency_leadership, active); Candidate for President (fec_bulk_cn, active); Senator (fec_bulk_cn, not active) |
| DOT | United States Secretary of Transportation | Sean Duffy, 2025-01-28 | none | 2: Candidate for Representative (fec_bulk_cn, not active); SECRETARY (plum_book, active) |
| ED | United States Secretary of Education | Linda McMahon, 2025-03-03 | Head of SBA, active | 3: Secretary of Education. (congress_nominations, active); Head of SBA (wikidata_agency_leadership, active); Candidate for Representative (fec_bulk_cn, active) |
| EPA | Administrator of the Environmental Protection Agency | Lee Zeldin, 2025-01-29 | Head of EPA, active | 2: Head of EPA (wikidata_agency_leadership, active); ADMINISTRATOR (plum_book, active) |
| FRS | Chair of the Federal Reserve | Kevin Warsh, 2026-05-22 | Head of FRS, active | 3: Chairman of the Board of Governors of the Federal Reserve System (congress_nominations, active); Head of FRS (wikidata_agency_leadership, active); a Member of the Board of Governors of the Federal Reserve System (congress_nominations, active) |
| GSA | Administrator of General Services | Emily Webster Murphy, 2017-12-12 | none | 0 |
| HUD | United States Secretary of Housing and Urban Development | Scott Turner, 2025-02-05 | none | 0 |
| NASA | Administrator of NASA | Jared Isaacman, 2025-12-18 | none | 1: ADMINISTRATOR (plum_book, active) |
| SBA | Administrator of the Small Business Administration | Kelly Loeffler, 2025-02-20 | none | 2: ADMINISTRATOR (plum_book, active); Senator (fec_bulk_ie, not active) |
| TREAS | United States Secretary of the Treasury | Scott Bessent, 2025-01-28 | none | 1: SECRETARY (plum_book, active) |
| USDA | United States Secretary of Agriculture | Brooke Rollins, 2025-02-13 | Head of USDA, active | 1: Head of USDA (wikidata_agency_leadership, active) |
| USPS | United States Postmaster General | David P. Steiner, 2025-07-15 | none | 0 |
| VA | United States Secretary of Veterans Affairs; Administrator of Veterans Affairs | Doug Collins, 2025-02-05 | none | 0 |

### Confirmed titles that begin like a head's

T compares the title with the English label of the office the agency names.

| agency | nominee | title | confirmed | T | the office's label |
|---|---|---|---|---|---|
| DHS | JOSEPH EDLOW | Director of United States Citizenship and Immigration Services, Department of Homeland Security | 2025-07-15 | no | United States Secretary of Homeland Security |
| DHS | Markwayne Mullin | Secretary of Homeland Security | 2026-03-23 | match | United States Secretary of Homeland Security |
| DHS | Cameron Hamilton | Administrator of the Federal Emergency Management Agency, Department of Homeland Security | 2026-08-07 | no | United States Secretary of Homeland Security |
| DHS | David Cummins | Administrator of the Transportation Security Administration | 2026-08-07 | no | United States Secretary of Homeland Security |
| DOD | Daniel Driscoll | Secretary of the Army | 2025-02-25 | no | United States Secretary of War (deprecated by Wikidata); United States Secretary of Defense |
| DOD | Troy Meink | Secretary of the Air Force | 2025-05-13 | no | United States Secretary of War (deprecated by Wikidata); United States Secretary of Defense |
| DOD | Roger Mason | Director of the National Reconnaissance Office | 2026-08-07 | no | United States Secretary of War (deprecated by Wikidata); United States Secretary of Defense |
| DOE | Conner Prochaska | Director of the Advanced Research Projects Agency-Energy, Department of Energy | 2025-09-18 | no | United States Secretary of Energy |
| DOI | Brian Nesvik | Director of the United States Fish and Wildlife Service | 2025-08-01 | no | United States Secretary of the Interior |
| DOI | Ned Mamula | Director of the United States Geological Survey | 2025-10-07 | no | United States Secretary of the Interior |
| DOI | Stevan Pearce | Director of the Bureau of Land Management | 2026-05-18 | no | United States Secretary of the Interior |
| DOJ | Terrance Cole | Administrator of Drug Enforcement | 2025-07-22 | no | United States Attorney General |
| DOJ | GADYACES SERRALTA | Director of the United States Marshals Service | 2025-07-31 | no | United States Attorney General |
| DOJ | TODD BLANCHE | Attorney General | 2026-08-08 | match | United States Attorney General |
| DOL | Brett Matsumoto | Commissioner of Labor Statistics, Department of Labor, | 2026-08-07 | no | United States Secretary of Labor |
| DOL | Keith Sonderling | Secretary of Labor | 2026-09-30 | match | United States Secretary of Labor |
| DOS | Barbera Thornhill | Director of the Office to Monitor and Combat Trafficking, with the rank of Ambassador at Large | 2026-08-07 | no | United States Secretary of State |
| DOT | Jonathan Morrison | Administrator of the National Highway Traffic Safety Administration | 2025-09-18 | no | United States Secretary of Transportation |
| DOT | PAUL ROBERTI | Administrator of the Pipeline and Hazardous Materials Safety Administration, Department of Transportation | 2025-09-18 | no | United States Secretary of Transportation |
| DOT | Sean McMaster | Administrator of the Federal Highway Administration | 2025-09-18 | no | United States Secretary of Transportation |
| DOT | STEPHEN CARMEL | Administrator of the Maritime Administration | 2025-12-18 | no | United States Secretary of Transportation |
| ED | Linda McMahon | Secretary of Education. | 2025-03-03 | match | United States Secretary of Education |
| FRS | Kevin Warsh | Chairman of the Board of Governors of the Federal Reserve System | 2026-05-13 | no | Chair of the Federal Reserve |
| GSA | Edward Forst | Administrator of General Services | 2025-12-18 | match | Administrator of General Services |
| HHS | JAYANTA BHATTACHARYA | Director of the National Institutes of Health | 2025-03-25 | no | – |
| HHS | MARTIN MAKARY | Commissioner of Food and Drugs, Department of Health and Human Services | 2025-03-25 | no | – |
| HHS | Erica Schwartz | Director of the Centers for Disease Control and Prevention | 2026-08-05 | no | – |
| HHS | MARK CRUZ | Director of the Indian Health Service, Department of Health and Human Services, for the term of four years | 2026-08-07 | no | – |
| NASA | Jared Isaacman | Administrator of the National Aeronautics and Space Administration | 2025-12-17 | no | Administrator of NASA |
| OSM | Lanny Erdos | Director of the Office of Surface Mining Reclamation and Enforcement | 2025-10-07 | no | – |

## Q109146906

| what | value |
|---|---|
| label (mul) | Charlotte Burrows |
| description (en) | American politician |
| P31 | human (Q5) |

The statements that name it: EEOC P488: 2021-01-20 → no end, rank normal, a human.

## The appointment edges on prod

| source | edges | open | is_current true | true and ended | the five commonest ended_at days |
|---|---|---|---|---|---|
| wikidata | 64 | 11 | 11 | 0 | 2026-12-19 (27), 2021-01-20 (4), 2017-01-20 (4), 2025-01-20 (3), 2025-01-01 (2) |
| congress_nominations | 187 | 13 | 187 | 174 | 2026-10-24 (67), 2026-08-16 (37), 2026-07-19 (34), 2026-10-10 (11), 2026-10-31 (9) |

Of the 19 active heads, 14 have an edge that reads ended: Kristi Noem 2026-12-19, Penny Pritzker 2026-12-19, Pete Hegseth 2026-12-19, Chris Wright 2026-12-19, Deb Haaland 2026-12-19, Pam Bondi 2026-12-19, Julie Su 2026-12-19, Marco Rubio 2026-12-19, Anthony Foxx 2026-12-19, John King Jr. 2026-12-19, Lee Zeldin 2026-12-19, Kevin Warsh 2026-12-19, Shirley Ann Jackson 2026-12-19, Linda McMahon 2026-12-19. The last run started 2026-12-19T22:31:40.642+00:00; 14 of them end on that day.

## The Deputy Head rows (FIX-1491)

18 rows, 17 active.
