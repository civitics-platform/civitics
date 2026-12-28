# Does a landing that sends only what changed leave the same table? (cc-488, 2026-12-28)

FIX-1533. Two drops landed twice over a scratch database on the local Postgres:
the second whole, then changed-only, then changed-only again with a kill half way.
Every row of both tables compared. No statement was sent to prod, and nothing was
written to it, to R2 or to the shared clone.

## In short

- **Yes. The tables are equal, row for row:** 1,650,440 donors and committees and
  2,665,231 donations, in every compared column. The same 108,168 rows were written
  by both.
- **Killed half way through its largest stage and resumed, it is equal too.**
- **It sent 6 % of the rows:** 247,618 instead of 4,256,995. The four stages took
  119 s instead of 287 s, and read 5 GB instead of 26 GB.
- **The second drop is made, not real.** The files of 12-20 are gone from this
  machine and FEC keeps only its latest, so 12-27's real aggregate is the first drop
  and an altered copy of it the second. The equality holds for every kind of change
  the merge knows. **The 6 % is the size of my alteration, not of a Sunday.** Sunday
  2027-01-03's shadow gives the first real size.

## The pair

The first drop is FEC's 2026 file of Sun 2026-12-27 19:10:20Z, through the real
individual stage under the `text` rule: 2.3 million donors, 1,624,498 of them with a
gift of $200 or more. The stage keeps gifts to the candidates the clone knows, a few
fewer than prod's: 1,337,544 pairs here against 1,361,829 on the night.

The second alters one donor in 20, and moves some ids:

| what changed | donors |
|---|---:|
| a new pair, to a candidate / to a committee | 10,506 / 10,550 |
| a donor gone / a new donor | 10,406 / 10,312 |
| a pair gone | 7,524 |
| the amount / the count of gifts / the latest date | 7,258 / 7,201 / 7,443 |
| the employer | 7,297 |
| under $200 now / over it now | 7,215 / 3,985 |
| one of two records to an official with two FEC ids | 3 |

Every donor's line number moves as well, which no writer sends. Each recipient below
has about 1,500 gifts:

| what happened to the id | recipient |
|---|---|
| a candidate moved to another official | H8CA49058 |
| a candidate merged into another's official | H4CA27111 into H6AR02286's |
| a candidate is new, and one left | S4WV00159; S8MS00261 |
| a committee moved to another entity | C00693515 |
| a committee we could not resolve before, and can now | C00113241 |

## The proof

| | whole | changed-only | killed, then resumed |
|---|---:|---:|---:|
| `financial_entities` rows | 1,650,440 | equal | equal |
| `financial_relationships` rows | 2,665,231 | equal | equal |
| of those, written by the second landing | 33,228 + 74,940 | the same ones | the same ones |

- **Compared:** every column but `id`, the two times the run sets, and
  `primary_source_last_seen_at`. A donation's donor is compared by its fingerprint and
  a committee by FEC's id, because a row made by the second landing has a random id.
  `updated_at` is compared as one fact: was the row written since the first landing?
- **The first comparison differed in two rows, and that was the comparison's fault.**
  It named a committee by our id. C00225573 and C00428581 were first given $200 in the
  second drop, so each landing made them a row with its own random id. Named by FEC's
  id, the rows are the same.
- **The comparison can fail.** One cent added to one donation in one database is
  reported, that row and no other.
- **Without the rule for moved ids it would have failed.** The whole landing's own
  shadow counted 5,723 rows written for donors whose gifts had not changed: 4,280
  `recipient moved`, and 1,443 `unexplained`, which are the newly resolved committee's.
  The changed-only landing sent all of them.

## The figures

| stage | rows sent, whole | changed-only | seconds, whole | changed-only | blocks read, whole | changed-only |
|---|---:|---:|---:|---:|---:|---:|
| donors | 1,624,559 | 69,346 | 52.6 | 30.0 | 136,088 | 94,018 |
| to candidates | 1,346,453 | 105,384 | 123.5 | 55.6 | 1,485,386 | 293,093 |
| recipient committees | all | all | 4.9 | 4.8 | 9,240 | 9,213 |
| to committees | 1,285,983 | 72,888 | 106.0 | 28.3 | 1,819,216 | 269,305 |
| **together** | **4,256,995** | **247,618** | **287** | **119** | **3,449,930** | **665,629** |

- **The comparison with the base** took 14 s in every arm, 13 of them the merge. The
  base came from a directory, so R2's download is not in it.
- **A changed-only stage's seconds include reading the file twice,** once to count and
  once to send.
- **Write-ahead log:** 4.2 GB whole, 2.8 GB changed-only. The written rows are the same
  rows, so most of it stays.
- **Peak memory of the loader:** 454 MB whole, 483 MB changed-only.
- **89,496 donors changed.** The two donation routes sent more than those donors' own
  records (105,384 against 80,292 to candidates) because of the moved ids: a donor with
  one record to a moved candidate goes with all of them.
- **The resumed night** sent 85,378 candidate rows from its saved cursor. The sums in
  `landed.json` are the uninterrupted landing's exactly, over two nights.
- **These seconds are a workstation's.** Prod took 94 minutes for the same three writers
  on 12-27, about 760 rows a second. At that rate 247,618 rows are under 6 minutes.

## What a changed-only landing does not see

It sends nothing for a donor whose gifts did not change. So what somebody else does to
that donor's rows between two landings stays until the next whole one, the first drop of
the next month at the latest. A whole landing puts it right the same week.

| who writes | what | does the next landing repair it? |
|---|---|---|
| `promote_candidate_to_elected()`, in the nightly | the candidate's row becomes the official's: the elected row's donations move to it, and of two that collide the elected row's is deleted | **yes:** an FEC id the elected row held has moved, so its donors go whole. Where it held none there is nothing to repair |
| `merge-same-person-official-dupes.ts` | the same, or sums two rows that collide | yes where the FEC id moved. **No** where the survivor already held the id |
| whatever edits an official's FEC ids (the nightly's id binding, `restore-fec-ids.ts`) | no donation; the map moves | yes |
| `remediate-cross-person-misattribution.ts`, `remediate-role-ineligible-holders.ts` | delete the wrong holder's rows, and write a fresher amount and a mark on the owner's | yes where the id moved. **No** for the owner's row: the amount and the mark stay |
| `remediate-bound-cross-person.ts`, `remediate-fec-emit-residue.ts` | delete rows | a whole landing would not send them again either |
| `merge-cross-source-fe-collisions.ts` | merges entities; may delete a donor's row, or move a committee's | yes for a committee whose FEC id moved. **No** for a donor |
| `backfill-individual-canonical-name.ts` | donors' names, by the writer's own function | no difference to repair |
| a **scoped** run by hand (`FEC_INDIV_TX_TYPES`, `FEC_INDIV_STAGES`, `FEC_INDIV_RECIPIENT_CMTES`) | partial sums over whole ones | **no** |
| a hand run of **another cycle** | donors shared with this one: name, place, job | **no** |
| any other `UPDATE` or `DELETE` by hand | | **no** |

**Of these only the promotion and the id binding run on a schedule, and both are seen.**
After any of the others, make the next landing whole.

One fault of the loader's own is not seen either. A landing that may not save its state
notes its drop as it begins; if that one write fails, the landing dies, and a newer drop
comes before a retry, a donor that changed and changed back stays wrong until the month's
whole landing.

## To run it again

`packages/data/src/scripts/fec-landing-rehearsal.ts` has the steps at its top. It took 45 s
to make the pair, 5 minutes for the first landing and its indexes, and 2 to 6 minutes an arm.
It makes its own databases, 3 GB each, and `--step drop` removes them. Allow 30 GB with FEC's
files. With two real drops in `pair/base` and `pair/next` the same steps measure a real week.
