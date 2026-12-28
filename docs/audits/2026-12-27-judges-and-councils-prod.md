# Judges and council members on prod (cc-511; FIX-1573, FIX-1571, FIX-1574, FIX-1577)

**Prod says 235 federal judges and 20 city council members serve.** It stopped calling 34 people
serving judges, and 1,546 people council members who never were one. Applied 2026-12-28, on
Craig's go for both.

| | at | made | changed | failed | the dry run after it |
|---|---|---|---|---|---|
| CourtListener's judges, for the links | 23:42Z to 23:47Z 12-27 | 0 | 355 | 0 | |
| the judges | 01:14:46Z to 01:15:17Z 12-28 | 110 | 364 | 0 | plans nothing |
| the councils | 01:17:17Z to 01:17:36Z 12-28 | 1 | 1,646 | 0 | plans nothing |

2,121 rows of `officials` were written from 01:14:40Z on: the 2,010 the two plans change and the 111
made. None is outside them. The plans, with every row's `before`, are
[2026-12-27-federal-judges-prod-plan.json](2026-12-27-federal-judges-prod-plan.json) and
[2026-12-27-council-membership-prod-plan.json](2026-12-27-council-membership-prod-plan.json). The
second gives an id and no name for anyone who never sat on a council. The rules, the switches and
the way back: [OPERATIONS](../OPERATIONS.md) §Which federal judges serve and §Who sits on a city's
council.

## Prod and the clone

- **Judges:** the same 32 have left. 110 were made, where cc-507 made 111 on the clone: Cory Wilson
  is matched to his own row by the seven-day rule. Three rows match no judge, where the clone had 11:
  CourtListener's links settled seven, and that rule Wilson's.
- **Councils:** the same 1,646 rows, each with the same change.

## The Supreme Court

| justice | title | since |
|---|---|---|
| Clarence Thomas | Associate Justice | 1991-10-18 |
| John Roberts | Chief Justice | 2005-09-29 |
| Samuel A. Alito Jr. | Associate Justice | 2006-01-31 |
| Sonia Sotomayor | Associate Justice | 2009-08-06 |
| Elena Kagan | Associate Justice | 2010-08-06 |
| Neil M. Gorsuch | Associate Justice | 2017-04-08 |
| Brett M. Kavanaugh | Associate Justice | 2018-10-06 |
| Amy Barrett | Associate Justice | 2020-10-26 |
| Ketanji Brown Jackson | Associate Justice | 2022-04-08 |

## The courts

| court | seats | read serving before | in active service | senior | made |
|---|---|---|---|---|---|
| Supreme Court | 9 | 6 | 9 | 0 | 5 |
| First Circuit | 6 | 4 | 6 | 1 | 6 |
| Second Circuit | 13 | 12 | 13 | 6 | 10 |
| Third Circuit | 14 | 13 | 14 | 5 | 10 |
| Fourth Circuit | 15 | 11 | 15 | 2 | 7 |
| Fifth Circuit | 17 | 11 | 17 | 1 | 8 |
| Sixth Circuit | 16 | 17 | 16 | 8 | 10 |
| Seventh Circuit | 11 | 9 | 11 | 3 | 9 |
| Eighth Circuit | 11 | 9 | 11 | 1 | 6 |
| Ninth Circuit | 29 | 31 | 29 | 10 | 13 |
| Tenth Circuit | 12 | 10 | 12 | 5 | 7 |
| Eleventh Circuit | 12 | 8 | 12 | 2 | 6 |
| District of Columbia Circuit | 11 | 4 | 11 | 0 | 7 |
| Federal Circuit | 12 | 10 | 12 | 3 | 6 |

## Who stopped reading as serving (34)

| judge | court | left | why |
|---|---|---|---|
| Stephen Trott | Ninth Circuit | 2026-12-12 | retirement |
| Michael Melloy | Eighth Circuit | 2026-10-20 | death |
| David Souter | Supreme Court | 2025-05-08 | death |
| Bruce Selya | First Circuit | 2025-02-22 | death |
| Walter Stapleton | Third Circuit | 2024-11-23 | death |
| Chester Straub | Second Circuit | 2024-07-13 | death |
| Diane Wood | Seventh Circuit | 2024-04-30 | retirement |
| Sandra O'Connor | Supreme Court | 2023-12-01 | death |
| Rosemary Pooler | Second Circuit | 2023-08-10 | death |
| Paul Watford | Ninth Circuit | 2023-05-31 | resignation |
| Norman Stahl | First Circuit | 2023-04-08 | death |
| William Riley | Eighth Circuit | 2023-01-27 | death |
| Dolores Sloviter | Third Circuit | 2022-10-12 | death |
| Dennis Shedd | Fourth Circuit | 2022-05-02 | retirement |
| Kathleen O'Malley | Federal Circuit | 2022-03-11 | retirement |
| Gilbert Merritt | Sixth Circuit | 2022-01-17 | death |
| Harry Wellford | Sixth Circuit | 2021-04-17 | death |
| Ralph Winter | Second Circuit | 2020-12-08 | death |
| Thomas Reavley | Fifth Circuit | 2020-12-01 | death |
| Juan Torruella | First Circuit | 2020-10-26 | death |
| John Stevens | Supreme Court | 2019-07-16 | death |
| Thomas Vanaskie | Third Circuit | 2019-01-02 | retirement |
| Diana Murphy | Eighth Circuit | 2018-05-16 | death |
| Edward Prado | Fifth Circuit | 2018-04-02 | retirement |
| Stephen Reinhardt | Ninth Circuit | 2018-03-29 | death |
| Ann Williams | Seventh Circuit | 2018-01-16 | retirement |
| Harry Pregerson | Ninth Circuit | 2017-11-25 | death |
| Richard Posner | Seventh Circuit | 2017-09-02 | retirement |
| John Noonan | Ninth Circuit | 2017-04-17 | death |
| Franklin Van Antwerpen | Third Circuit | 2016-07-25 | death |
| Herbert Milburn | Sixth Circuit | 2016-04-01 | death |
| John Tinder | Seventh Circuit | 2015-10-09 | retirement |

The other two match no judge on the Center's list: Robert Colville, whom CourtListener puts on a
circuit court abolished in 1911, and John Owen, whom it puts on the Ninth Circuit.

## Who started

Amy Barrett, Carl Stewart (Fifth Circuit) and Norman Smith (Ninth Circuit, senior) had rows that read
as not serving. These 110 got a row:

- **Eleventh Circuit** (6): Nancy Gbana Abudu, Andrew Lynn Brasher, Adalberto Jose Jordan, Embry Jerode Kidd, Barbara Lagoa, Robert Joshua Luck.
- **First Circuit** (6): Seth Robert Aframe, David Jeremiah Barron, Joshua Dale Dunlap, Gustavo Antonio Gelpí Jr., Lara Elizabeth Montecalvo, Julie Rikelman.
- **Fourth Circuit** (7): G. Steven Agee, DeAndrea Gist Benjamin, Nicole Gina Berner, Albert Diaz, Roger L. Gregory, Pamela Ann Harris, Robert Bruce King.
- **Supreme Court** (5): Samuel A. Alito Jr., Neil M. Gorsuch, Ketanji Brown Jackson, Elena Kagan, Brett M. Kavanaugh.
- **Tenth Circuit** (7): Robert Edwin Bacharach, Daniel Desmond Domenico, Richard Edward Neel Federico, Harris L. Hartz, Jerome A. Holmes, Scott Milne Matheson Jr., Carolyn Baldwin McHugh.
- **Second Circuit** (10): Joseph Frank Bianco, Maria Araujo Kahn, Eunice Cheryl Lee, Raymond Joseph Lohier Jr., Sarah Ann Leilani Merriam, Alison Julie Nathan, Myrna Pérez, Beth Robinson, Matthew Alexander Schwartz, Richard Joseph Sullivan.
- **Sixth Circuit** (10): Rachel Sarah Bloomekatz, Eric L. Clay, Stephanie Dawkins Davis, Benjamin Michael Flowers, Richard Allen Griffin, Whitney Downs Hermandorfer, Raymond M. Kethledge, Andre Bernard Mathis, Kevin Gafford Ritz, Amul Roger Thapar.
- **Third Circuit** (10): Emil Joseph Bove III, Michael A. Chagares, Cindy Kyounga Chung, Arianna Julia Freeman, Thomas Michael Hardiman, Cheryl Ann Krause, Jennifer Lee Mascott, Tamika Renee Montgomery-Reeves, Peter Joseph Phipps, Luis Felipe Restrepo.
- **Ninth Circuit** (13): Consuelo Maria Callahan, Morgan Christen, Ana Isabel de Alba, Roopali H. Desai, Michelle Taryn Friedland, Ronald Murray Gould, Anthony Devos Johnstone, Lucy Haeran Koh, Salvador Mendoza Jr., Gabriel Patrick Sanchez, Jennifer Sung, Holly Aiyisha Thomas, Eric Chunyee Tung.
- **Federal Circuit** (6): Raymond T. Chen, Tiffany Patrice Cunningham, Timothy B. Dyk, Todd Michael Hughes, Alan David Lourie, Leonard Philip Stark.
- **Eighth Circuit** (6): Steven M. Colloton, Raymond W. Gruender, Jane Louise Kelly, James B. Loken, Justin Daniel Smith, Daniel Mack Traynor.
- **Fifth Circuit** (8): Dana Marie Douglas, Jennifer Walker Elrod, Kurt Damian Engelhardt, James Earl Graves Jr., Catharina Haynes, Stephen Andrew Higginson, Edith Hollan Jones, Irma Carrillo Ramirez.
- **Seventh Circuit** (9): Frank Hoover Easterbrook, Candace Rae Jackson-Akiwumi, Thomas Lee Kirsch II, Joshua Paul Kolar, John Zihun Lee, Nancy Lee Maldonado, Doris Lenea Pryor, Amy Joan St. Eve, Rebecca Liane Taibleson.
- **District of Columbia Circuit** (7): Bradley Nelson Garcia, Karen LeCraft Henderson, Patricia Ann Millett, Florence Y. Pan, Cornelia Thayer Livingston Pillard, Srikanth Srinivasan, Robert Leon Wilkins.

## The councils

| | rows | serving before | serving now | left | never sat on the council |
|---|---|---|---|---|---|
| Seattle | 627 | 9 | 9 | 24 | 595 |
| San Francisco | 409 | 11 | 0 | 46 | 363 |
| Austin | 611 | 12 | 11 | 12 | 588 |

### Seattle

| serving | title | since |
|---|---|---|
| Dan Strauss | Council Member | 2020-01-01 |
| Joy Hollingsworth | Council President | 2024-01-02 |
| Robert Kettle | Council Member | 2024-01-02 |
| Maritza Rivera | Council Member | 2024-01-02 |
| Rob Saka | Council Member | 2024-01-02 |
| Alexis Mercedes Rinck | Council Member | 2024-11-26 |
| Eddie Lin | Council Member | 2025-11-25 |
| Dionne Foster | Council Member | 2026-01-01 |
| Nilu Jenks | Council Member | 2026-11-24 |

| left | title | from | to |
|---|---|---|---|
| Debora Juarez | Council Member | 2016-01-01 | 2026-11-24 |
| Sara Nelson | Council President | 2022-01-01 | 2025-12-31 |
| Mark Solomon | Council Member | 2025-01-27 | 2025-11-25 |
| Cathy Moore | Council Member | 2024-01-02 | 2025-07-07 |
| Tammy J. Morales | Council Member | 2020-01-01 | 2025-01-06 |
| Tanya Woo | Council Member | 2024-01-23 | 2024-11-26 |
| Teresa Mosqueda | Council Member | 2017-11-30 | 2024-01-02 |
| Andrew Lewis | Council Member | 2020-01-01 | 2023-12-31 |
| Alex Pedersen | Council Member | 2019-11-26 | 2023-12-31 |
| Lisa Herbold | Council Member | 2016-01-01 | 2023-12-31 |
| Kshama Sawant | Council Member | 2014-01-01 | 2023-12-31 |
| M. Lorena González | Council Member | 2015-11-25 | 2021-12-31 |
| Bruce Harrell | Council President | 2012-01-01 | 2019-12-31 |
| Sally Bagshaw | Council Member | 2014-01-01 | 2019-12-31 |
| Mike O'Brien | Council Member | 2014-01-01 | 2019-12-31 |
| Abel Pacheco | Council Member | 2019-04-22 | 2019-11-26 |
| Rob Johnson | Council Member | 2016-01-01 | 2019-04-05 |
| Kirsten Harris-Talley | Council Member | 2017-10-06 | 2017-11-30 |
| Tim Burgess | Council Member | 2012-01-01 | 2017-09-18 |
| Jean Godden | Council Member | 2012-01-01 | 2015-12-31 |
| Tom Rasmussen | Council Member | 2012-01-01 | 2015-12-31 |
| Nick Licata | Council Member | 1998-01-01 | 2015-12-31 |
| Sally Clark | Council Member | 2012-01-01 | 2015-04-11 |
| John Okamoto | Council Member | not on record | not on record |

### San Francisco

Nobody: its newest record began on 2018-07-16. **Rafael Mandelman reads as having left on 2019-01-31, and presides
over the board today** (the board's own page, spring 2026). It takes another source.

| left | title | from | to |
|---|---|---|---|
| Hillary Ronen | Supervisor | 2017-01-09 | 2021-01-31 |
| Sandra Lee Fewer | Supervisor | 2017-01-09 | 2021-01-31 |
| Ahsha Safai | Supervisor | 2017-01-09 | 2021-01-31 |
| Norman Yee | Supervisor | 2013-01-08 | 2021-01-31 |
| Aaron Peskin | Supervisor | 2001-01-08 | 2021-01-31 |
| Vallie Brown | Supervisor | 2018-07-16 | 2019-01-31 |
| Rafael Mandelman | Supervisor | 2018-07-12 | 2019-01-31 |
| Catherine Stefani | Supervisor | 2018-01-30 | 2019-01-31 |
| Katy Tang | Supervisor | 2013-02-27 | 2019-01-31 |
| Malia Cohen | Supervisor | 2011-01-08 | 2019-01-31 |
| Jane Kim | Supervisor | 2011-01-08 | 2019-01-31 |
| Jeff Sheehy | Supervisor | 2017-01-06 | 2018-07-11 |
| London N. Breed | Supervisor | 2013-01-08 | 2018-07-11 |
| Mark Farrell | Supervisor | 2011-01-08 | 2018-01-24 |
| David Campos | Supervisor | 2008-12-04 | 2017-01-08 |
| Eric Mar | Supervisor | 2009-01-08 | 2017-01-08 |
| John Avalos | Supervisor | 2009-01-08 | 2017-01-08 |
| Scott Wiener | Supervisor | 2011-01-08 | 2016-12-04 |
| Julie Christensen | Supervisor | 2015-01-08 | 2015-12-07 |
| David Chiu | Supervisor | 2009-01-08 | 2014-12-01 |
| Carmen Chu | Supervisor | 2007-09-24 | 2013-02-26 |
| Christina Olague | Supervisor | 2012-01-09 | 2013-01-07 |
| Sean Elsbernd | Supervisor | 2004-08-06 | 2013-01-07 |
| Ross Mirkarimi | Supervisor | 2005-01-08 | 2012-01-08 |
| Michela Alioto-Pier | Supervisor | 2004-01-26 | 2011-01-07 |
| Bevan Dufty | Supervisor | 2002-12-11 | 2011-01-07 |
| Sophie Maxwell | Supervisor | 2001-01-08 | 2011-01-07 |
| Chris Daly | Supervisor | 2001-01-08 | 2011-01-07 |
| Jake McGoldrick | Supervisor | 2001-01-08 | 2009-01-07 |
| Gerardo Sandoval | Supervisor | 2001-01-08 | 2009-01-03 |
| Tom Ammiano | Supervisor | 1995-01-08 | 2008-11-30 |
| Ed Jew | Supervisor | 2006-12-05 | 2007-09-23 |
| Fiona Ma | Supervisor | 2002-12-11 | 2006-12-04 |
| Matt Gonzalez | Board President | 2001-01-08 | 2005-01-07 |
| Tony Hall | Supervisor | 2001-01-08 | 2004-08-05 |
| Gavin Newsom | Supervisor | 1997-02-13 | 2004-01-08 |
| Leland Y. Yee | Supervisor | 1997-01-08 | 2002-12-01 |
| Mark Leno | Supervisor | 1998-04-22 | 2002-12-01 |
| Alicia Becerril | Supervisor | 1999-01-25 | 2001-01-07 |
| Barbara Kaufman | Supervisor | 1993-01-08 | 2001-01-07 |
| Michael Yaki | Supervisor | 1995-02-05 | 2001-01-07 |
| Mabel Teng | Supervisor | 1995-01-08 | 2001-01-07 |
| Leslie Katz | Supervisor | 1996-06-01 | 2001-01-07 |
| Amos Brown | Supervisor | 1996-05-29 | 2001-01-07 |
| Sue Bierman | Supervisor | 1993-01-08 | 2001-01-07 |
| Jose Medina | Supervisor | 1997-01-08 | 1999-01-21 |

### Austin

| serving | title | since |
|---|---|---|
| Vanessa Fuentes | Mayor Pro Tem | 2025-01-06 |
| Kirk Watson | Mayor | 2025-01-06 |
| Zohaib 'Zo' Qadri | Council Member | 2023-01-06 |
| José Velásquez | Council Member | 2023-01-06 |
| Ryan Alter | Council Member | 2023-01-06 |
| Natasha Harper-Madison | Council Member | not on record |
| Paige Ellis | Council Member | not on record |
| José 'Chito' Vela | Council Member | 2025-01-06 |
| Krista Laine | Council Member | 2025-01-02 |
| Mike Siegel | Council Member | 2025-01-02 |
| Marc Duchen | Council Member | 2025-01-02 |

| left | title | from | to |
|---|---|---|---|
| Leslie Pool | Mayor Pro Tem | 2017-01-01 | 2025-01-01 |
| Mackenzie Kelly | Council Member | 2021-01-01 | 2025-01-01 |
| Alison Alter | Council Member | 2017-01-01 | 2025-01-01 |
| Sabino "Pio" Renteria | Council Member | 2015-01-06 | 2019-01-06 |
| Ellen Troxclair | Council Member | not on record | not on record |
| Jimmy Flannigan | Council Member | not on record | not on record |
| Ann Kitchen | Council Member | not on record | not on record |
| Gregorio Casar | Council Member | not on record | not on record |
| Delia Garza | Council Member | not on record | not on record |
| Ora Houston | Council Member | not on record | not on record |
| Kathie Tovo | Mayor Pro Tem | not on record | not on record |
| Steve Adler | Mayor | not on record | not on record |

## The sitemap

An official whose only record is an edge the site withholds has an empty page, and no longer counts as
having one (FIX-1577, pushed 23:42:12Z 12-27). 4,030 of the 18,521 officials in the sitemap were such:
2,115 candidates, 1,522 state legislators, 196 judges, 189 rows of the three councils, and 8 others.
Their pages carry `noindex` since. The set itself is rebuilt by the 06:03Z daily, and will hold 14,492.
