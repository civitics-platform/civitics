# State campaign money: what it would take, at no added cost

Read on 2026-12-26 (UTC) for cc-495. Nothing was loaded and nothing was built. This file recommends nothing. Prod was not contacted; "our officials" are the local clone's rows.

- **Illinois** was read from the state's own files, whole, with [`scripts/read-il-campaign-money.mjs`](../../scripts/read-il-campaign-money.mjs).
- **The other 49 states and the District** were read one page at a time, 149 page requests in all with Illinois. Each has a row in [2026-12-26-state-campaign-money-sources.tsv](2026-12-26-state-campaign-money-sources.tsv). Its `evidence` column says which facts were read on the state's own page (`page`) and which rest on another project's notes or a search (`lead`).

## In short

- **Illinois can be loaded for nothing more than we pay now.** Its files are open, dated the day they were read, and take 61 seconds to reduce. The rule below finds a committee for 171 of our 178 officials there (96 %).
- **What a page needs is small:** 11.5 MB in Postgres for 100 donors an official and cycle, 20 MB for 1,000.
- **Five states meet the same test on what was read:** New York, Connecticut, Illinois, Virginia and California, 842 officials. Hawaii and Washington (225) meet it if this site is not "commercial".
- **The words of 17 states and the District bar commercial use** of the reports, or set terms for it. Whether this site is that is a question below, not answered.

## Illinois

### The files

[The state's folder](https://elections.il.gov/campaigndisclosuredatafiles/) has 12 data files and a dictionary, tab-separated, all but the dictionary dated 2026-12-26. Seven were used. `Receipts.txt` is 1,066 MB and took 22 minutes to download; the other six are 219 MB.

| | |
|---|---|
| receipt rows | 6,595,104, from 1994 on (five counted rows carry an earlier year) |
| left out: superseded | 2,696,975, by the state's own `Archived` mark |
| left out: not 29 cells | 32 |
| counted | 3,898,097 |
| newest receipt | 2026-12-25, the day before the read |

**The rule for what is left out is one column.** The state marks a row `Archived` when a later filing replaces it: an amended report, or the short notice (A-1) of a gift of $1,000 or more once the quarterly report carries it. No counted A-1 row fell inside a period that a standing report already covers, so nothing is counted twice.

| counted rows | rows | dollars |
|---|---|---|
| contributions | 2,938,755 | 3,728,420,001 |
| transfers in (another committee's gift) | 637,474 | 2,147,154,381 |
| in-kind | 199,248 | 425,037,824 |
| other receipts (interest, refunds) | 78,782 | 222,729,057 |
| loans | 43,838 | 280,658,191 |

**How late it runs.** A gift of $1,000 or more is in the file within days. A smaller one waits for the quarterly report: one made in October shows in mid-January. The smallest are never named; the state's totals carry them as one figure, "not itemized" ($1.4 million of the $189 million our officials raised from January 2025 to September 2026).

**Do the rows agree with the state's own totals?** For our officials' committees, 7,243 of 7,339 standing reports agree with `D2Totals.txt` to the cent on every itemized line. The other 96 are off by $1.28 million together, most of it in reports from the 1990s. Since 2012, 910 of 924 official-and-cycle totals agree to the cent; the largest miss is $25,518.

### Whose committee

Office, district and party must match the state's candidate record, with an election for that seat: the winner of its last general election (House 2024, Senate 2022 or 2024, governor 2022), or, for someone appointed since, a place on its 2026 ballot. The name is then a check. The committee is the one the state links to that record.

| our 178 (177 legislators, 1 governor) | |
|---|---|
| matched as the seat's last winner | 170 |
| matched on the 2026 ballot (appointed since) | 3 |
| refused | 5 |
| **matched, with a committee of their own** | **171** |

The seven without one need a person to look, once:

- **First name differs** (the state's record in brackets): Dee Avelar, House 85 (Dagmara); Omar Williams, House 10 (Jawaharial); Lisa Hernandez, House 2 (Elizabeth); C.D. Davidsmeyer, House 100 (Christopher). Each holds the seat, party and win.
- **Surname spelled differently:** Ram Villivalam, Senate 8; the state has "Villivalim".
- **A committee tied to two names:** Suzy Glowiak Hilton, Senate 23, whose committee is also on a record under "Glowiak"; Jason Plummer, Senate 55, whose committee is also linked to William E. Brady.

Also listed, and counted as matched: Thaddeus Jones (House 29) has two active committees; Anthony DeLuca (House 80) and Mike Crawford (House 31) have one closed and one active; Amy Grant's (House 47) only one is closed. Committees that support an official and are not theirs, such as a caucus fund, are left out; eight officials have one.

### JB Pritzker

Committee 32762, JB for Governor. "The state's total" is `D2Totals.txt`: everything but in-kind, small gifts included.

| cycle | the state's total | our rows, itemized | the state's, itemized | his own money | named donors |
|---|---|---|---|---|---|
| 2017–2018 | $174,773,298.00 | $174,729,787.13 | the same | $171,500,000 | 302 |
| 2019–2020 | $7,174,428.31 | $7,171,929.95 | the same | $7,050,000 | 1 |
| 2021–2022 | $145,489,564.19 | $145,477,477.97 | the same | $145,000,000 | 7 |
| 2023–2024 | $25,325,546.82 | $25,323,545.55 | the same | $25,000,000 | 1 |
| 2025–2026, to 30 September | $90,665,432.26 | $90,660,724.65 | the same | $90,500,000 | 2 |

- **His own money is 99 % of it:** $439,050,000 of $443,428,269.58.
- **There are no ten organisations to list. There are three:** Camden Capital, $5,000; Friends of Marsha Griffin, $1,350; Bill Foster for Congress Committee, $750.
- **In-kind is apart:** $5,284,000 so far in 2025–2026, most of it in A-1 notices since September, so not yet in a quarterly report.

### Against the state's website

One report page each, for July to September 2026. The five legislators were picked by seat before their figures were seen: the lowest and highest district in each chamber, and the Speaker.

| | total receipts, the state's page | the file |
|---|---|---|
| JB Pritzker, governor | $65,048,259.49 | the same |
| Aarón Ortíz, House 1 | $0.00 | the same |
| Paul Jacobs, House 118 | $16,601.62 | the same |
| Javier Cervantes, Senate 1 | $83,070.86 | the same |
| Dale Fowler, Senate 59 | $0.00 | the same |
| Chris Welch, House 7, Speaker | $7,574,103.94 | the same |

The site prints one report a page and no total for a cycle, so the cycles are checked against `D2Totals.txt` instead. For all five, every cycle's itemized total agrees to the cent once the A-1 notices since September are set apart:

| | 2023–2024, the state's total | 2025–2026, to 30 September | A-1 notices since | named donors, 2025–2026 |
|---|---|---|---|---|
| Aarón Ortíz | $540,130.66 | $366,558.33 | $55,100.00 | 119 |
| Paul Jacobs | $53,608.73 | $126,741.76 | $6,500.00 | 63 |
| Javier Cervantes | $333,807.95 | $203,676.01 | $44,600.00 | 143 |
| Dale Fowler | $353,416.46 | $155,999.61 | $0.00 | 86 |
| Chris Welch | $16,668,176.82 | $19,505,292.91 | $1,913,920.44 | 892 |

### What it weighs

The shape: read the file outside the database, reduce it to committee, donor and two-year cycle, keep that in R2, and store in Postgres only each official's totals and first N donors a cycle. Measured in temp tables on the clone, rolled back, primary key included.

| in Postgres, 171 officials, 1,052 official-and-cycle pairs | rows | MB |
|---|---|---|
| the totals | 1,052 | 0.2 |
| first 25 donors | 24,577 | 3.6 |
| first 100 | 86,423 | 11.5 |
| first 1,000 | 155,019 | 20.1 |

- **1,000 is the whole list:** only two official-and-cycle pairs have more donors than that, and 370 rows are cut.
- **The full reduction,** every Illinois committee, is 2,186,321 rows: 112 MB, or 24.4 MB gzipped. As rows of `financial_relationships`, at the clone's 886 bytes a row, it would be about 1.8 GB.
- **The run:** 61 seconds and 1.7 GB of memory on this workstation, all in memory. The FEC loader's external sort was not needed at this size.

### What a page could show

An official's page today has a total, a donor count, top donors and industries. Illinois's files give the first three. **Industries would be thin:** for a person they need the employer or occupation, which this design drops at the parse, so only organisations could be placed.

## The states, by tier

The rule is applied to the TSV's columns, not by judgement:

- **1:** a bulk file or open API; candidate and office in the state's data; a date in December 2026 or a stated daily update; the terms read, and no bar in them but solicitation.
- **2:** some way in, with one of those missing or unread, or needing a search form driven page by page.
- **3:** a search page with no export seen, or a page that refuses a script.
- **not read:** the page was an empty script shell, or was not reached.

"If not commercial" is the same tier with words that bar commercial use.

| tier | states | legislators | governors |
|---|---|---|---|
| 1 | CA CT IL NY VA | 837 | 5 |
| 1, if not commercial | HI WA | 223 | 2 |
| 2 | AK CO DE FL ID LA MD MA MT NH NJ NM NC OK OR SC TN TX UT | 2,813 | 19 |
| 2, if not commercial | AL AZ DC IN IA KY ME MI MN NE PA WI WY | 1,744 | 12 |
| 3 | KS MS MO NV ND OH RI SD | 1,088 | 8 |
| not read | AR GA VT WV | 681 | 4 |

That is 7,386 legislators and 50 governors. Puerto Rico's 81 legislators and the five territories' governors were not read.

**The first five, by officials covered:** New York 214, Connecticut 188, Illinois 178, Virginia 141, California 121.

What each still has to prove, from its row:

- **New York:** office and district are in the filer dataset; the party is not, so the match rule has one check fewer there.
- **Connecticut:** the newest file is dated 5 December. That office is in the data is a lead.
- **Virginia:** one folder a month, the newest 1 December. Office is a lead.
- **California:** one file for everything, refreshed daily. Office is a lead, as is the size.

Two large states sit in tier 2 for want of one read each: **Texas** (182; nightly file, but the statute's page would not open) and **Massachusetts** (199; its download page and chapter 55 were not read, and a lead says the agency calls the data not for commercial use).

## What tier 1 would cost

Scaled from Illinois. Reading and R2 grow with receipts; Postgres grows with officials, because N caps each one.

| | Illinois, measured | all five, scaled |
|---|---|---|
| receipts | 6.6 million | about 57 million |
| read, a run | 61 s | about 9 minutes, plus the downloads |
| R2, one copy | 24 MB | about 210 MB |
| Postgres, first 25 and totals | 3.8 MB | about 19 MB |
| Postgres, first 100 and totals | 11.7 MB | about 57 MB |
| Postgres, first 1,000 and totals | 20.3 MB | about 100 MB; 670 MB if every cycle filled its 1,000 |

The 57 million takes 19 million for California and 18.4 million for New York (both leads), and Illinois's 6.6 million for Connecticut and for Virginia, whose counts were not read.

| | what the plan holds | what this adds |
|---|---|---|
| GitHub Actions | [free for a public repository](https://docs.github.com/en/billing/concepts/product-billing/github-actions); ours is public | $0 |
| Supabase disk | [8 GB, then $0.125 a GB a month](https://supabase.com/docs/guides/platform/manage-your-usage/disk-size) of provisioned disk; we are past the 8 GB (the clone holds 24) | $0 inside the disk already provisioned; under 1 cent a month at 57 MB if it is not; 8 cents at 670 MB |
| Supabase I/O | the disk's own limits | one write of up to 57 MB a month, beside `financial_relationships`' 8.8 GB |
| R2 | [10 GB free, then $0.0185 a GB a month](https://developers.cloudflare.com/r2/pricing/) for new subscriptions; $0.015 on older ones to 15 March 2027 | $0 while the 10 GB lasts; under half a cent a month at 210 MB if it does not; a copy kept each month is 2.5 GB a year |
| the states | no fee stated on 42 of the 51, not read on 9; none on the five | $0 |

**R2's room is not known.** The tree records no figure for the bucket. The FEC loader alone keeps a 2.76 GB zip for 2026 and adds about 132 MB a week, which passes 10 GB within about a year whatever is done here.

## Three ways to build it

| | 1. state by state, tier 1 first | 2. by shared software | 3. a cleaned set, with permission |
|---|---|---|---|
| what | one reader for each state's file, all writing Illinois's shape | one reader for each kind of site; the addresses show at least three: `PublicSite/DataDownload.aspx` (CO IN NE OK), `page.request.do` (AL MI) and Socrata (HI NY WA) | [The Accountability Project](https://publicaccountability.org/), UC Berkeley, in place of the states' files |
| added cost | $0, or cents a month as above | the same | no fee stated on the two pages read |
| officials covered | 842 in tier 1; 1,067 with HI and WA | 450, 290 and 439. Words that bar commercial use cover 6 of the 9 states, and Colorado's bar robots | over 40 states by cc-495's prompt, not read here |
| lateness | Illinois a day; Connecticut three weeks; Virginia a month | as each state | theirs, not read |
| upkeep | five formats, five amendment rules, and a match rule to prove in each | fewer readers; that one kind's files share columns was not tested | one format; matching an official to a committee is still ours |
| what stands in the way | the four checks above | the lawyer's question, for most of them | [its terms](https://publicaccountability.org/terms-of-service/): "personal and non-commercial use only", with for-profit journalism let in. Nobody has asked |

OpenSecrets is not a fourth way: [its API ended on 15 April 2025](https://www.opensecrets.org/open-data/api), and FollowTheMoney's pages are licensed for non-commercial use.

## For Craig and a lawyer

**Is this site "commercial" under each of these states' words?** Not answered here. What the tree says of the site: reading is free, the project describes a "revenue model aligned with civic mission", and it shares its infrastructure with a second product that has a token (`docs/ONBOARDING.md`).

| state | tier | the words |
|---|---|---|
| Alabama | 2 | "to solicit contributions or for commercial purposes, without the express written permission" |
| Arizona | 2 | "for a commercial purpose, the person shall provide a statement" |
| District of Columbia | 2 | "soliciting contributions or for any commercial purpose" |
| Hawaii | 1 | "for the purpose of soliciting contributions or for any commercial purpose" |
| Indiana | 2 | "may not be copied for sale or used for any commercial purpose" |
| Iowa | 2 | "shall not be copied or otherwise used for any commercial purpose" |
| Kansas | 3 | "copying names of contributors for commercial purpose prohibited" |
| Kentucky | 2 | "uses or knowingly allows the use of the public record for a commercial purpose" |
| Maine | 2 | "may not be used for any commercial purpose" |
| Michigan | 2 | "shall not be used for any commercial purpose" |
| Minnesota | 2 | "not be sold or used by an individual or association for a commercial purpose" |
| Missouri | 3 | "no information obtained ... shall be sold or utilized ... for any commercial purpose" |
| Nebraska | 2 | "shall not be sold or used ... of soliciting contributions or for commercial purposes" |
| Pennsylvania | 2 | "may not use the contents of a filed statement ... for a commercial purpose" |
| South Dakota | 3 | "No information ... for any commercial purpose or for the purpose of soliciting contributions" |
| Washington | 1 | "may not be used for commercial purposes" |
| Wisconsin | 2 | "may not be sold or utilized for any commercial purpose" |
| Wyoming | 2 | "shall not be used for commercial purposes" |

Arizona's is a condition (a statement and a fee), not a flat bar, and Alabama's, from the state's filing guide, speaks of use by political parties and committees. Arizona's and Kentucky's are general public-records laws, not campaign ones.

And with it:

1. **Do the exemptions reach a website?** Iowa and Nebraska exempt newspapers, magazines, books and similar communications; Missouri exempts "public news reporting" and wants a signed statement; Minnesota says purposes related to elections and political activities are not commercial.
2. **Does showing a donor's name let others solicit?** Illinois ([10 ILCS 5/9-17](https://www.ilga.gov/documents/legislation/ilcs/documents/001000050K9-17.htm)) bars using the reports "for the purpose of soliciting contributions or for the purpose of business solicitation", a Class B misdemeanor. It has no bar on commercial use as such. Maryland, Idaho and South Carolina also stop at solicitation or mailing lists.
3. **Which words govern where a state says two things?** Hawaii's and Washington's datasets are tagged Public Domain, while the law or the description bars commercial use. Colorado's site terms prohibit "robots" and "data mining", while the same site offers bulk files.
4. **Is loading a page agreeing to it?** Wisconsin's data page says that by accessing it a user agrees not to sell the data or use it commercially. This read opened that page once and took no data from it.

"No limit found" in the TSV means no limit was found in the pages read, mostly by searching a statute for the words. It is not a legal reading.

## Not known

- Whether prod's disk has room for this without growing, and how full R2 is. Both need prod.
- The receipt counts of Connecticut and Virginia; California's and New York's are leads.
- Whether the match rule holds outside Illinois. It was run on one state.
- How many Illinois donors share a name. The key is the name alone, because the address is dropped, so two people of one name who gave to one committee in one cycle are one donor.
- What happens in January. Illinois's new legislature sits on 13 January 2027: the winners of 2026 then hold the seats, and the rule's years move with them.
- The four states not read, and any terms that show only once a page's script runs.
- The Accountability Project's coverage, dates and price for permission.
