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
