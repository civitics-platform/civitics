# Who sits on San Francisco's Board of Supervisors, by five sources

Read on 2026-12-28 between 02:23Z and 02:27Z for cc-514 (decision F). Nothing was built, and nothing
of ours was changed by these reads. Our own source, the city's Legistar API, stopped in 2018
([OPERATIONS](../OPERATIONS.md) §Who sits on a city's council).

**Recommended: the city's Legistar site**, whose pages still run beside the API that stopped. It is
the only source read that names all eleven with the day each one joined, and it is the clerk's own.
The city's page on `sf.gov` adds the district and who presides, in one more request.

## The sources

| source | the eleven | start day | district | an id that lasts | requests | terms | of Mandelman |
|---|---|---|---|---|---|---|---|
| **Legistar site**, `sfgov.legistar.com/People.aspx` and a page a person | 11 of 11 | 11 of 11 | no | yes, a number and a GUID | 12: the list, then each person | no `robots.txt` (404), no terms on the pages read | Supervisor, 7/12/2018 to 1/8/2027. Does not say he presides |
| **The Board's page**, `sf.gov/departments--board-supervisors` | 11 of 11 | none | 11 of 11 | the profile's address, made from the name | 1 | `robots.txt` allows it; the disclaimer page limits liability and says nothing on copying | President of the Board, District 8 |
| **Open-data portal**, `data.sf.gov`, dataset `cqbw-m5m3` "Current Supervisor Districts" | 11 of 11 | none | 11 of 11 | the district's number; none for the person | 1 | public domain (PDDL) | District 8. Does not say he presides |
| **Wikidata**, member of the San Francisco Board of Supervisors (Q116005093) | 5 of 11 | 5 of 11 | none | yes, the Q number | 1 | CC0 | member since 2018-07-11, president since 2025-01-08 |
| **Former supervisors**, `sf.gov/former-supervisors` | those who left | by term | no | no | 1 | "may be copied or distributed", credit requested | not on it |

`sfbos.org`'s front page now leads to `sf.gov`. The addresses in our rows' `metadata.website` are dead:
the two tried, Mandelman's and Peskin's, end in a "not found" on an archive.

## The eleven, as read

| district | supervisor | on the Board since (Legistar site) | term end the clerk wrote | on Wikidata |
|---|---|---|---|---|
| 1 | Connie Chan | 2021-01-07 | 2029-01-08 | since 2021-01-08 |
| 2 | Stephen Sherrill | 2024-12-18 | 2027-01-08 | since 2024-12-18 |
| 3 | Danny Sauter | 2025-01-08 | 2029-01-08 | not as a member |
| 4 | Alan Wong | 2025-12-01 | 2035-12-01 | not as a member |
| 5 | Bilal Mahmood | 2025-01-08 | 2029-01-08 | not as a member |
| 6 | Matt Dorsey | 2022-05-09 | 2027-01-08 | nobody found by the name |
| 7 | Myrna Melgar | 2021-01-07 | 2029-01-08 | not as a member |
| 8 | Rafael Mandelman, President | 2018-07-12 | 2027-01-08 | since 2018-07-11 |
| 9 | Jackie Fielder | 2025-01-08 | 2027-01-08 | since 2025-01-08 |
| 10 | Shamann Walton | 2019-01-08 | 2027-01-08 | not as a member |
| 11 | Chyanne Chen | 2025-01-08 | 2029-01-08 | since 2025-01-08 |

## What a build has to know

- **Never read an end date here.** The clerk still writes them ahead: Alan Wong's is ten years after
  his start, and Jackie Fielder's is 2027 beside 2029 for the others who joined that day. Someone
  sits while they are on the people list.
- **The Board turns over on 2027-01-08.** The even districts' terms end then, Mandelman's among them.
  The site says it is current through 12/4/2026, so it had not been changed for that yet.
- **The site's ids are not the API's.** Mandelman is 196476 on the site and 729 in the API, and the
  two GUIDs differ. The first join to our rows is by name, once, and the site's number is stored
  as a ref of its own.
- **Four who sit have the name of a row we marked as never a member.** The 2018 feed has a Connie
  Chan, a Myrna Melgar, a Shamann Walton and an Alan Wong among people who were not on the Board
  then. Whether each is the same person was not read. If so, the row is reused and the mark comes
  off; until then such a page answers "not found".
- **It is a page, not an API.** The table is read out of HTML, so a build should refuse an answer
  that does not hold eleven people.

## Why not the others

- **The Board's page and the portal** have no start day, so a row could not say since when. The
  portal's copy was last loaded on 2025-12-02.
- **Wikidata** has six of the eleven missing, and four people with neither a start nor an end, Ross
  Mirkarimi among them, who read as sitting.
- **The former supervisors' page** gives terms, not departures. It has Mark Farrell until
  2019-01-08, and the feed has him gone on 2018-01-24; it has Matt Haney until 2023-01-08, and
  Wikidata until 2022-05-03. So it does not settle the day the ten others left. It does say each of
  them had left by 2026.
