# What the three cities' clerks say of their bills, and a re-read of every one

Read on 2026-12-29 between 04:42Z and 05:20Z for cc-521 (decisions A, E, F and H, FIX-1588): the feeds
of Seattle, Austin and San Francisco, and the clone. Prod was not read and nothing was written there.
The runbook is [OPERATIONS](../OPERATIONS.md) §The cities' bills.

**5,413 of the clone's 69,093 city bills had a status their clerk does not say.** 236 read vetoed, and
none of them was: 167 Failed, 43 Rejected, 26 Withdrawn. 5,168 of Seattle's read introduced that the
council had confirmed, adopted or voted down. The eight that San Francisco's mayor did veto read
introduced, and one Disapproved read enacted, for the "approved" in it.

## A. Every word, with its count

The counts are of the feeds' matters: Seattle 14,020, Austin 21,194, San Francisco 33,880. "Before" is
what the mapper wrote until cc-521.

| the clerk's word | Seattle | Austin | San Francisco | before | now |
|---|---|---|---|---|---|
| Passed | 2,867 | 12 | 23,696 | enacted | the same |
| Agenda Ready |  | 21,180 |  | introduced | the same |
| Filed |  | 1 | 8,134 | introduced | the same |
| Heard in Committee | 3,714 |  |  | in_committee | the same |
| Confirmed | 3,388 |  |  | introduced | **enacted** |
| Adopted | 1,764 |  |  | introduced | **enacted** |
| Killed |  |  | 1,445 | introduced | the same |
| Approved | 1,388 |  |  | enacted | the same |
| Filed with City Clerk | 304 |  |  | introduced | the same |
| Retired | 259 |  |  | introduced | the same |
| Pending Committee Action |  |  | 220 | introduced | the same |
| Failed |  |  | 167 | vetoed | **failed** |
| Committee Agenda Ready | 137 |  |  | introduced | the same |
| Mayors Office |  |  | 68 | introduced | the same |
| Granted | 58 |  |  | introduced | the same |
| Rejected | 43 |  |  | vetoed | **failed** |
| In Committee | 37 |  |  | in_committee | the same |
| Unfinished Business-Final Passage |  |  | 26 | introduced | the same |
| Withdrawn |  |  | 26 | vetoed | **withdrawn** |
| Not heard in Committee | 22 |  |  | in_committee | the same |
| Did Not Pass | 16 |  |  | introduced | **failed** |
| Full Council Agenda Ready | 16 |  |  | introduced | the same |
| 30 Day Rule |  |  | 16 | introduced | the same |
| Litigation-Attorney |  |  | 13 | introduced | the same |
| For Immediate Adoption |  |  | 11 | introduced | the same |
| New Business |  | 1 | 9 | introduced | the same |
| Unfinished Business |  |  | 10 | introduced | the same |
| Special Order |  |  | 9 | introduced | the same |
| Vetoed |  |  | 8 | introduced | **vetoed** |
| Scheduled for Committee Hearing |  |  | 8 | introduced | the same |
| Proposed | 4 |  |  | introduced | the same |
| Rescinded | 3 |  |  | introduced | the same |
| First Reading |  |  | 3 | introduced | the same |
| First Reading, Consent |  |  | 2 | introduced | the same |
| To be Scheduled for Public Hearing |  |  | 2 | introduced | the same |
| 30 Day Rule Pending Approval As To Form |  |  | 2 | introduced | the same |
| Disapproved |  |  | 1 | enacted | **failed** |
| Heard |  |  | 1 | introduced | the same |
| Discussed and Filed |  |  | 1 | introduced | the same |
| Consent Agenda |  |  | 1 | introduced | the same |
| Final Passage, Consent |  |  | 1 | introduced | the same |

The clerks' own lists (`<client>/MatterStatuses`) hold 65 words. The 24 that no matter carries read as
they did, but for Austin's Tabled, which read vetoed and now reads tabled. San Francisco's "Vetoed - Line
Item" stays at introduced: the mayor struck a line of a bill that stands.

### The words left alone

These do not say what became of a bill, so they keep what they had.

- **Agenda Ready** (21,180, Austin): nearly every bill it has, 753 of 2017 among them, and 19,590 with
  the day they were passed. Austin's word says nothing of the outcome, so its bills go on reading
  introduced.
- **Filed** (8,135) and **Filed with City Clerk** (304). In San Francisco 5,074 are hearings and
  908 communications, but 916 are ordinances and 803 resolutions.
- **Killed** (1,445, San Francisco): 1,009 motions, 191 resolutions, 154 ordinances, 51 charter amendments.
  The bill is dead, but the word does not say whether it was voted down, tabled or withdrawn, and the
  feed refuses its history (14 of 14 with a 403).
- **Retired** (259, Seattle): of five read, the clerk had retired each one to three years after its
  last step, a referral or a discussion.
- **Granted** (58), **Rescinded** (3).

Of the 447 Seattle bills with a stored vote, six are left at introduced (three Granted, three Filed with
City Clerk): 1.3%. 283 were before.

## E. The re-read, timed

`data:legistar-bills -- --states`, one city a command.

| | Seattle | Austin | San Francisco |
|---|---|---|---|
| requests | 15 | 22 | 34 |
| refused | 0 | 0 | 0 |
| to read the feed and our rows | 7 s | 14 s | 22 s |
| to write | 89 s | 25 s | 131 s |
| rows written | 14,019 | 21,194 | 33,880 |
| of them, the status changes | 5,211 | 0 | 202 |
| WAL | not read | 247 MB | 499 MB |

| the clerk's word | from | to | bills |
|---|---|---|---|
| Confirmed | introduced | enacted | 3,388 |
| Adopted | introduced | enacted | 1,764 |
| Failed | vetoed | failed | 167 |
| Rejected | vetoed | failed | 43 |
| Withdrawn | vetoed | withdrawn | 26 |
| Did Not Pass | introduced | failed | 16 |
| Vetoed | introduced | vetoed | 8 |
| Disapproved | enacted | failed | 1 |

- **Every row is written once, because no row had the word.** A run after that writes what a clerk changed.
- **The writing's time is the disk's.** A 500-row statement took 0.75 s alone. During Seattle's run another
  session was scanning a large table.
- **San Francisco's feed answers for its bills** although it stopped in 2020.
- A dry run after the three plans nothing. One matter of Seattle's has no title, name or number, and is
  held by nobody.

| status | Seattle, before | after | Austin, both | San Francisco, before | after |
|---|---|---|---|---|---|
| enacted | 4,255 | 9,407 | 12 | 23,697 | 23,696 |
| introduced | 5,948 | 780 | 21,182 | 9,990 | 9,982 |
| in committee | 3,773 | 3,773 | | | |
| failed | | 59 | | | 168 |
| withdrawn | | | | | 26 |
| vetoed | 43 | | | 193 | 8 |

## F. What a changed state sets off

| what | counted on the clone |
|---|---|
| triggers on `proposals` | two, both on the row itself: the search vector is computed again (the same), and `updated_at` moves |
| rows of any other table written | 0 |
| rows into a queue that costs money | 0 |
| watermarks moved | 0 |
| `officials` or `votes` rows with a new `updated_at` | 0 |
| the 21,510 proposals that are not a city's | the same to the byte |

- **The AI tagger** picks bills with no AI tag, newest made first: neither column is read. **The AI
  summaries** take only what is open for comment, and no city bill has a comment period.
- **`enrichment_queue` holds 130,875 rows of city bills,** every one `done` or `skipped_no_source_text`.
  Only a `failed` row is ever reopened (`enqueue_enrichment`), and neither the bill's status nor its
  `updated_at` is asked. The table's count was the same before and after.
- **Nothing keeps a watermark on `proposals.updated_at`.** One function orders by it: a council page's
  "Recent Proposals" (`get_gb_page_live`). So the re-read writes the oldest matter first, and the page
  lists the newest. Before, San Francisco's five were of 2003 to 2007; now they are of autumn 2018.
- **The search index and the page stores** are rebuilt whole each day whatever changed.
- **The table:** 101 MB to 142 MB, its indexes 80 MB to 112 MB. Autovacuum came by itself four times while
  the run went on; `VACUUM (ANALYZE)` after it took 12 s. The room is used again.
- **The home page's count of active proposals** falls by 5,176, from 53,904 to 48,728.

**For prod:** no queue and no watermark stands in the way. The cost is the disk: about 12 to 15 KB of WAL a
row, near 1 GB for the three cities.

## G. What the pages print

Read in the code, not changed. No page prints a "chamber" or a "president" for these four.

| status | a bill's page | its card in a list | a council's page | the search |
|---|---|---|---|---|
| failed | Failed | Failed | Failed | Failed |
| withdrawn | Withdrawn | Withdrawn | Withdrawn | Withdrawn |
| tabled | Tabled | `tabled`, the raw word | not listed | Tabled |
| vetoed | Vetoed | `vetoed`, the raw word | not listed | Vetoed |
| enacted | Enacted | Enacted | Enacted | Enacted |

For the next app prompt:

1. **"Enacted" is untrue of what is not a law.** Of Seattle's 9,407: 3,377 are appointments the council
   confirmed, 1,117 budget actions and 247 statements of intent it approved or adopted, 632 resolutions,
   589 minutes and 542 referral calendars it adopted, and 36 clerk files. 2,867 are ordinances and bills.
   The clerk's word is on the row now, and is the better word to print.
2. **Seattle's council page gains a "Recent Proposals" list of five referral calendars,** each titled with
   a date ("December 15, 2026") and marked Enacted. It had no such list, because all 540 were introduced.
3. **The same page's line "The newest of these was introduced …" goes from December 14 to March 17, 2026,**
   for the calendars leave its list of active bills.

## H. The undated bills, and the vendor's tests

24 stored bills have no day of introduction: Austin 9, San Francisco 15, Seattle none. The feed has none
for them either. Seven of Austin's are its council's, and a council's page lists undated bills first.
What marks them is only the empty day. Eight of Austin's nine are its own business; the ninth is "Granicus test #3.".

**Nothing in the feed flags a test but its title.** "Granicus test #3." is typed as minutes and has an
agenda day of 2050-01-14, but so do the minutes of a budget session of August 2022. The rule is the title's
beginning (`isTestMatter`): "Test item", "Test file", "This is a test item", "This is also a test item",
"Granicus test". Over 69,094 matters it takes six, all of them tests, and no real bill about testing:

| city | number | title |
|---|---|---|
| Austin | 15-2516 | Granicus test #3. |
| Austin | 21-1521 | Test Item. |
| Austin | 21-1522 | Test item number two. |
| Austin | 22-1446 | This is a test item test test … |
| Austin | 22-1447 | This is also a test item Approve a resolution … |
| San Francisco | 110101 | test file for am |

The pass brings in no new one. The six already stored are left.

## Found on the way

- **`curl` is refused where node is answered.** The first request for the lists of states, by `curl`, got a
  403 from the feed's front for all three cities; the same address answers node. A 403 in a terminal
  says nothing of the feed.
