# Federal posts untied from rows they were put on by name, on prod (cc-502, FIX-1469, FIX-1534)

What prod held and what the untie would take off, as read before Craig was asked. The runs and the readings after are at the end. The rules and the order: OPERATIONS §Who heads an agency, "Untying a post put on a row by name". The verdicts, a line a pair: `docs/audits/2026-12-26-name-tied-pairs.tsv`.

## The reading, 01:26:14Z 2026-12-27

197 pairs, the same 197 rows as cc-490's reading of 05:39Z 12-26: none new, none gone.

| verdict | cc-490 | now |
|---|---|---|
| same | 51 | 52 |
| unknown | 105 | 100 |
| not the same | 41 | 45 |

- **The five verdicts that moved are cc-500's reading of the pages:** Charles Tassell to the same; Robert Brady, Robert Wells, Steven Peterson and Travis Clark to not the same.
- **Five judges' rows lost their PLUM id** to CourtListener's weekly run, as the runbook says it does: Cory Wilson, James Wilkinson, Daniel Collins, Scott Wilson, Samuel Nelson. Each still holds its appointment, so each is still untied.
- Ten state legislators' titles changed with their state's own file. No pair rests on that.

## What the untie takes off

Written from the file with `--unknown`: `145 rows, 154 appointments`.

| | |
|---|---|
| rows, `not_same` and `unknown` | 45 and 100 |
| appointments | 154, 73 of them open |
| rows with a post open | 71 |
| PLUM ids, nomination ids | 124, 4 |
| marks set back to active | 51 |
| marks set to not active | 0 |
| marks left as they are | 15: 13 council members, two merged FEC rows |
| posts PLUM's file no longer lists, for the restore | 31, by cc-490's count; the store decides |

The 47 pairs nobody has read are all `unknown`, and none has a post open.

## What the import and the pass would write without it

| dry run | from, to | what it plans |
|---|---|---|
| the import, `--force` | 01:26:30Z to 01:27:03Z | 23 rows, 17 of its own appointments, 1 record beside a confirmation; 0 people in, 0 on, 0 off |
| the pass | 01:27:03Z to 01:27:55Z | nothing |

The 41 are not the untie's. PLUM edited its published file and left the dataset's date at 2026-10-12 (FIX-1559):

*2027-01-02: it did not. OpenSanctions lists a post's spellings in another order at each export, and the import takes the first (cc-547, FIX-1606).*

- 16 titles reworded, on the row and on the appointment: six at Homeland Security, five of them one office's "SECRETARY BRIEFING BOOK COORDINATOR", four at EPA, three at Justice, one each at Energy, HHS and Agriculture.
- Stuart Bender's PLUM id, on the row and on the appointment, and Emil Michael's, on the row and on the record beside the confirmation, become the ids PLUM uses now.
- The five judges' ids above would go back on, because each still holds the appointment. After the untie they do not.

## The state before

| | 01:26:20Z |
|---|---|
| confirmations, open | 533, 517 |
| PLUM's record beside a confirmation | 335 |
| nomination ids on rows of another source | 12 |
| rows the pass keeps whose mark disagrees with their appointments | 0 |
| heads | Hegseth (DOD), Wright (DOE), Rubio (DOS), Zeldin (EPA), Warsh (FRS), Rollins (USDA) |

The box at 01:26:13Z: nothing held, `pause` false, no nightly phase running, 0 startup timeouts in 3 h. The dispatcher's own landing hold ran to 03:15:51Z; the gate decides on it.

## Craig's answer

"go — untie, import, pass, restore, refresh". In the chat above the question: the counts, the five verdicts that moved, the six pairs that rest on two pages, and the pairs whose note carries a doubt. He changed none.

## The runs

| | the gate | the claim | result |
|---|---|---|---|
| the untie | ok at 01:37:59Z | 01:38:04.017Z to 01:38:15.223Z, 11.2 s | 145 rows, 154 appointments, 124 PLUM ids, 4 nomination ids, 51 marks to active |
| the import | ok at 01:38:36Z | 01:38:40.713Z to 01:39:16.632Z, 35.9 s | 85 inserted, 141 updated, 0 failed |
| the pass | ok at 01:41:33Z | 01:41:37.743Z to 01:42:31.035Z, 53.3 s | 2 inserted, 6 updated, 0 failed |
| the restore | ok at 01:42:42Z | 01:42:46.988Z to 01:42:53.828Z, 6.8 s | 31 rows, 31 posts |
| the refresh | ok at 01:47:06Z | 01:47:09.931Z to 01:47:22.074Z, 12.1 s | 140 pages, 34 changed, 106 the same |

Each gate opened on its first poll, after 0.4 s, with nothing blocked. No pipeline logged `skipped` inside a claim. One dispatcher line fell inside, 59118 in the import's, `skipped` for its landing hold.

- **The untie's output, whole:** `2026-12-27-untie-prod-removed.txt`. **The restore's:** `2026-12-27-untie-prod-restored.txt`.
- **What the import wrote beyond its plan without the untie:** 85 people and their appointments; ten rows and ten appointments of people who already had a PLUM Book row at that agency, whose post it now reads: Keith Allen and Aaron Lee (VA), Seth Cohen (DOE), James Mitchell (TREAS), Brian Hawkins and Brandon Brown (HUD), Richard Smith (ED), Thomas Sullivan (FCC), Michael Huckabee (DOS), Andrew McCarthy (DHS). The five judges' ids did not go back on.
- **78 pairs in `refused_by_name`,** all rows just untied. Four names stand on two new rows, at two agencies each: Robert Allen, James Miller, Charles Cunningham, William Taylor.
- **The pass's plan,** dry at 01:40:08Z to 01:41:18Z, was the four confirmations the untie took off and nothing else. It ended nobody.

## Every post taken off

| | posts |
|---|---|
| back, by the person's own row | 96 |
| back, by the id on the post | 15 |
| replaced by another post at that agency | 12 |
| restored on a row of its own | 31 |
| in all | 154 |

James Mitchell's, Michael Johnson's, Michael Murphy's and Thomas Nelson's posts each stood on two rows, so the 154 are 150 posts. 82 of the 111 read open, where 73 of the 154 did: nine had been closed on the old row by an import and PLUM lists the person as serving. They are Brandon Brown (DOL), Brian Miller, James Mitchell, Michael Johnson, Scott Moore, Thomas Nelson, and, closed on 12-25, Grace Lee, Jennifer Smith and John Kane.

The twelve replaced, found by the name at the agency and by no id:

| name | the post taken off | what stands |
|---|---|---|
| Andrew Warner | DOJ, deputy assistant attorney general, to 2025-05-03 | principal deputy, 2025-05-04 to 2025-07-26 |
| David Richardson | DHS, countering weapons of mass destruction, 2025-01-20 to 2025-12-01 | FEMA administrator, 2025-05-07 to 2025-12-01 |
| Demetrick Pennie | SBA, government contracting, to 2026-01-10 | deputy regional administrator, from 2026-01-11 |
| James Johnson | TREAS, special advisor to the deputy secretary, 2025-04-16 to 2025-10-10 | special advisor, from 2025-02-04, open |
| James Nelson | DOI, advisor to the secretary's office, to 2026-05-31 | advisor at BLM, from 2026-06-01 |
| Michael Banks | DHS, senior advisor, to 2025-06-14 | Border Patrol chief, 2025-06-15 to 2026-05-14 |
| Patrick Davis | DOJ, principal deputy, to 2025-02-22 | deputy assistant attorney general, 2025-02-23 to 2025-10-08 |
| Patrick McManus | TREAS, rapid response director, to 2026-04-18 | senior advisor, from 2026-04-19 |
| Peter Schmidt | DOC, executive secretariat, to 2025-11-29 | executive secretary, from 2025-11-30 |
| Stephanie Nguyen | FTC, chief technology officer, to 2025-01-20 | senior advisor for technology, 2025-01-20 to 2025-05-18 |
| Thomas McDermott | DHS, cyber and infrastructure, to 2025-10-04 | strategy, policy and plans, 2025-11-16 to 2026-01-02 |
| Todd Hunter | VA, mission support, to 2025-01-26 | senior advisor, from 2025-03-30 |

Eleven began later than the post they replaced. James Johnson's began earlier and is still open.

## The state after

| | 01:26Z | 01:45Z |
|---|---|---|
| rows of another source tied to a federal post | 197 | 52, all `same`, none changed |
| confirmations, open | 533, 517 | 533, 517 |
| PLUM's record beside a confirmation | 335 | 335 |
| nomination ids on rows of another source | 12 | 8, all `same` |
| rows the pass keeps whose mark disagrees with their appointments | 0 | 0 |
| heads | the six above | the same six |

The import dry again, 01:43:49Z to 01:44:15Z, and the pass, 01:44:16Z to 01:45:06Z: nothing planned.

## What is left

FIX-1534 is closed by this. FIX-1469 stays open for its other two halves, which are neither closed nor filed apart: irs990's officer bindings and LittleSis's person-to-official bindings.
