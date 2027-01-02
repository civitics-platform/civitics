# LittleSis's ties: what stands on an id, what stands on a name, and the repair

cc-548, 2027-01-02, for FIX-1469. Counts only; no person is named. They come from
`packages/data/src/scripts/littlesis-ties.ts`, over LittleSis's two public files as
fetched at 09:30Z that day and the local clone (restored from prod
2026-08-10, its last LittleSis run 2026-08-09). Four catalog or indexed reads of prod are marked as prod's.

A *tie* is a row of `external_source_refs` that says a LittleSis person is a row of
ours. An *edge* is a row of `entity_connections`.

## The short of it

- **An id ties 1,220 LittleSis people to an official.** From cc-548 on, nothing else does.
- **40,343 of the clone's 41,007 stored ties to an official rest on a name that no id bears out.** Prod has 41,475.
- **After the repair, 12,302 edges stand on 1,085 officials,** where 69,845 stand on 7,670 today.
- **On the donors' side about half of the ties look right, and for most we cannot say which.** 3,972 of 30,346 are borne out by a gift or an employer.
- **Letting the import repair itself is not enough.** It would put 4,728 people on a donor's row by name, leave 11,124 on the wrong official, and miss 528 that an id ties.

## 1. The officials' side

### The matcher over the whole file, no stored tie known

| | people |
|---|---:|
| in the file | 308,812 |
| sharing an id with a row of ours | 1,229 |
| tied | **1,220** |
| … by the bioguide id / an FEC candidate id / the Wikidata id | 729 / 486 / 5 |
| held back: the surname disagrees | 3 |
| held back: two rows hold the ids, and not exactly one has a bioguide id | 6 |
| two rows hold the ids | 74, in 68 of which one has the bioguide id |
| our 730 rows with a bioguide id, reached by an id | 703 |
| fits an official by name, now queued as `name_only` | 10,846 |

(The body of commit `12b81ef4` says 728 and 487. The split is 729 and 486.)

Of the 1,220, 659 are tied to an official today, 528 to a `financial_entities` row, and 33 to nothing.

### The 41,007 stored ties, on 9,885 officials

| | ties |
|---|---:|
| an id proves the tie | 602 |
| an id proves another row | 57 |
| the person has a federal id, and no row of ours holds it | 1,016 |
| no federal id: the name alone | 39,327 |
| the person is no longer in the file | 5 |

Of the 40,343 people who lose their official, 6,221 agree on the whole first and last name.

### What today's import would make of those 40,343, were the stored tie let go

| | people |
|---|---:|
| a new `individual` row with no money | 24,491, on 23,247 rows: people of one name share one |
| a donor's row of the name | 4,728, of which 4,235 have money |
| nothing: no edge to anything we hold, so the old tie stays stored | 11,124 |

### Edges on officials

| | relationships | edges | officials | with a bioguide id | sitting members |
|---|---:|---:|---:|---:|---:|
| today | 75,226 | 69,845 | 7,670 | 405 | |
| after, if only the ties to an official move | 7,110 | 6,764 | 573 | 399 | 267 |
| after, if the 528 on other rows move too | 12,920 | **12,302** | **1,085** | 703 | 523 |

## 2. The donors' side

56,454 ties go from a LittleSis person to an FEC donor's row by the name alone. The row has
money in 30,346 of them, and the tables below are over those.

### The gifts

LittleSis lists a person's own gifts (category 5, which the import drops). Each side names the
recipient by an FEC or bioguide id, so no name is compared. A gift is read only if our tables
would hold it: dated since 2021, and large enough to leave $200 in a cycle.

| | ties | the same people against a stranger's row |
|---|---:|---:|
| agrees: our row gave to the same recipient in the same cycle | 862 | 16 |
| … and the sum agrees within 1 % | 714 | |
| contradicts: our row gave to none of them | 402 | 1,248 |
| no evidence: no gift that could be compared | 29,082 | 29,082 |

**"Contradicts" says the row is wrong, not always the person.** For 247 of the 402, another row
of ours with the same surname and first name holds one of the gifts. A donor gets a row per
spelling and ZIP code, so that can be the same person's second row, or a namesake's.

### The employer

LittleSis's positions against the employer the donor wrote on the FEC form, where both sides have one:

| | ties | against a stranger's row |
|---|---:|---:|
| agrees | 3,229 | 7 |
| differs | 9,380 | 12,024 |
| no evidence | 17,737 | 18,315 |

**A differing employer proves nothing.** It also differs for 144 of the 263 ties whose gifts agree
and that have an employer on both sides: people change jobs, and LittleSis lists some of them.

### How many are right: a reckoning

- Where the gifts prove the tie, the employer agrees in 119 of 263, or 45 %.
- Where there is no gift to compare, it agrees in 3,033 of 12,215, or 25 %.
- A wrong tie almost never agrees: 7 in 12,031.
- So **about 55 % of those ties would be right** (48 to 63 %, from the size of the sample of 263 alone).

Together, a gift or the employer bears out **3,972 ties of 30,346**. They carry 15,236 of the 63,190
edge ends the site shows on these donors.

### What this cannot tell

- **Which of the other 26,374 are right.** It gives a share and no names.
- **Anything for the 16,867 ties with neither a gift nor an employer.** The 55 % is not theirs.
- **Whether the 263 are typical.** LittleSis lists gifts for prominent donors, whose names may be rarer. Then the true share is lower.
- **The state.** LittleSis's file has no address. Its tags give a state for 11 of its 308,812 people, and none of those is among these ties.

## 3. The people with no money (FIX-1479)

| `individual` rows LittleSis made | rows |
|---|---:|
| all, and not one has money | 240,627 |
| each with a `/donors/[id]` page headed "Total donated", $0 | 240,627 |
| with an edge the site shows | 174,479 |
| no tie points at the row | 65,016 |
| … and no edge either | 65,012 |
| in the search index | 0 |

- **46,903 LittleSis ids were minted two or more times,** 64,608 rows beyond the first of each. The bullet's 21,302 counted only the rows whose `primary_source` says LittleSis.
- **It has stopped.** The untied rows were made in May (3,876) and June 2026 (61,140), and none since.

## 4. The repair

The ties are deleted, and the weekly import makes them again under its own rule. So `known` needs no
exception: a deleted tie is not known. Sizes are the clone's. Prod's ties to an official are 1.1 % more.

| | step | class | rows | wall | way back |
|---|---|---|---:|---|---|
| R1 | **Code.** An id beats a stored tie to a `financial_entities` row. A person gets a row of their own, one each, and joins a donor's only as question 1 decides | none | – | – | the commit |
| R2 | **Delete the ties to an official that carry no `metadata.by`, and the relationships on officials** | B | 41,007 and 75,226 | 1.7 s and 2.9 s on the clone | the deleted rows kept in a file, and a restore script |
| R2b | On question 1's answer **a**: delete the donors' ties nothing bears out, in the same window | B | 26,374 | a few seconds, by R2's rate | the same |
| R3 | **The Saturday import,** on R1's code | scheduled | up to 29,219 new rows (R2b adds up to 26,374), 528 ties moved, 659 tied again; the relationships it rewrites each week anyway | its usual 32 min, and 1 to 2 min for the new people | none needed |
| R4 | **The edges,** by the crawl's external arm: it deletes and writes all of LittleSis's edges when they changed | scheduled | about 580,000 | 1,224 s on prod, 12-13 | the next run |
| R5 | **Read prod:** every tie to an official has `metadata.by`; the edges are near 12,302 on 1,085 | read | – | seconds | – |
| R6 | **FIX-1471's two steps:** the switch and its deploy, and the push of its two revert files | P | – | under 60 s | the switch back on, and the two files' own migrations |
| R7 | **Delete the LittleSis rows nothing points at** | B | 61,137 | 54 s on the clone, then a vacuum | the deleted rows kept in a file |
| R8 | **The queue's doubles,** by question 4 | P or B | 385,886 on the clone, about 870,000 on prod | 7.0 s on the clone | the next import writes each person once |

**The order.**

- R1 before R2, and R2 before a Saturday's 21:00Z. The import skips a week when neither file has changed. Then it needs `--force`.
- R6 only after R5. Before R4 has run, the switch would show the wrong edges.
- R7 after R4, because moved ties leave more rows that nothing points at. It covers the untied rows that have no donor fingerprint; 3,875 more have one and need a look first.
- R8 stands alone.

**What a visitor sees in between: nothing wrong that is not there today.** Officials' LittleSis edges
are withheld throughout. After R4 about 67,900 relationships that were hidden on the wrong official show on the
person's own row.

**Why the import alone is not enough.** If `known` merely stopped winning for an official:

- 659 ties would be made again by id, and that part is right.
- 228 relationships would stay on an official, because the import does not write them again.
- 11,124 people would stay tied to the wrong official, because the import never deletes a tie.
- 4,728 people would trade a wrong official for an unproven donor, on the side that is shown.
- 528 people an id ties would stay where they are, with 5,538 edges on officials and 304 of the members.

## 5. Questions for Craig

**1. A donor's LittleSis edges that stand on a name alone.** About half are on the right person.
- **a. Keep the 3,972 ties a gift or an employer bears out; give the other people a row of their own. (Recommended.)** No edge is lost. It stops saying that a donor of that name holds that post.
- b. Withhold them all, as the officials' are.
- c. Leave them.

**2. What the site says of a person with no money.** 240,627 pages say "Total donated $0".
- **a. The page says "Person, from LittleSis", lists their posts, shows no money figure, and is not indexed. (Recommended.)**
- b. No page.
- c. As today.

**3. Do the officials' LittleSis edges come back after R5?**
- **a. Yes, on all 1,085, in the words "LittleSis lists: Director, Example Corp, 2011 to 2014", with a link to its page. (Recommended.)** Each one rests on an id.
- b. Only on the 703 with a bioguide id.
- c. No.

**4. The review queue's stored doubles on prod:** about 1,003,000 rows, 1,499 MB, and nothing reads them.
- **a. Empty the table once. (Recommended.)** The next import writes each person once, under today's reasons. It frees the 1.5 GB. Check first that no row is settled: none is on the clone.
- b. Delete all but each person's first row. The space is reused, not given back.
- c. Leave them. It no longer grows by more than the new people.

## Also seen

- **Some rows hold another person's FEC id in `fec_id`.** In 4 of the 6 two-row cases a city council member of the same surname holds the politician's id, and in one of them a candidate does too. The surname check cannot catch that, because the surname is how the id got there. No tie rests on one today: all 486 FEC ties are by `fec_candidate_id`.
- **A governor who ran for the Senate can have two rows,** a candidacy and the governor's, with no bioguide id on either. The rule then ties nobody. One person today.

## 6. What cc-549 built, and what it changed in the design (2027-01-02)

The repair is built behind a switch, and the clone has had it: the release, its way back, the release again, and two
imports. The steps for prod are in [OPERATIONS §LittleSis's repair](../OPERATIONS.md), which is the one to follow.
Nothing ran on prod.

**What the clone holds after it.** 1,220 ties to an official on 1,186 rows, each by an id. 12,302 edges on 1,085
officials, 703 with a bioguide id and 523 of them sitting: §1's table to the edge. Of the 41,007 people who were on an
official, 602 are on the same one, 57 on another, 29,183 have a new row, 36 took a row an earlier run had made of them,
and 11,129 have no tie (10,226 after the second import).

**What changed in the design.**

- **R2 also puts the officials' stored source right.** `officials.primary_source` reads LittleSis on 7,016 of the clone's
  officials and 7,226 of prod's, and the page prints it. Deleting the ties alone would have left it there for good. Of the
  7,016, 5,590 went to the FEC and 1,426 to no source. After the import 483 read LittleSis again, each tied by an id; 478 are
  federal candidates (FIX-1607).
- **R3 needs no flag.** The release takes the two files' fingerprint out, so the import cannot skip.
- **R1 lets no name tie a person in any of three places,** where the design named one: the donor branch,
  `resolve_entity_by_canonical`, and the grouping of new people by name.
- **The "two people of one name share one" of §1 is gone,** so 29,183 people got 29,183 rows, not 23,247.
- **R8's queue takes less.** Only `id_two_rows` and `id_surname_disagrees` are stored now: 4 people on the clone.
- **The walls.** The release 1 to 3 s, the way back 13 s. The import took 2.5 minutes on the clone.

**What R2b would leave behind (question 1).** Were the ties nothing bears out deleted (26,307 after the release), the next
import would write 49,825 of their relationships again on the person's own row. **191 would stay on the donor:** 182 because
nothing else we hold is near the person, and 9 because LittleSis no longer lists them. 403 more on those rows are another
person's. So R2b has to delete the relationships with the ties, as R2 does. 20,615 of the people would get a row, and 5,692
would have no tie.

**53 people got a second row.** Each has an older one that LittleSis made in May and that now carries a donor's
fingerprint. The rule takes no such row. None of the 53 has money, and nobody else is tied to one. They are among the
3,875 that R7 says need a look first.

**A correction to "Also seen".** The council members' FEC ids listed there are not on prod. FIX-1153 and FIX-1164 took all
119 off on 2026-09-08 (the evening of the 7th, Pacific), and the clone is of 08-10. So nothing is filed for them.
