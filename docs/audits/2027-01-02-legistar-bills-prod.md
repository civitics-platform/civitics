# The cities' bills on prod: the catch-up, and every stored bill's state read again

Written to prod between 01:48Z and 02:04Z on 2027-01-02 for cc-522 (FIX-1587, FIX-1588), on Craig's go.
The same runs on the clone are in [2026-12-28-legistar-bills-timed.md](2026-12-28-legistar-bills-timed.md)
and [2026-12-29-legistar-bill-states.md](2026-12-29-legistar-bill-states.md). The runbook is
[OPERATIONS](../OPERATIONS.md) §The cities' bills.

**Prod gained 1,940 bills, 313 meetings, 5,715 agenda items and 3,767 council votes, and 5,212 bills
already stored changed status.** No `officials` row changed.

## What came in, by city and table

| | Seattle | on the clone | Austin | on the clone |
|---|---|---|---|---|
| bills made | 602 | 601 | 1,338 | 1,337 |
| bills changed by the catch-up | 112 | 114 | 111 | 111 |
| meetings made / changed | 224 / 9 | 224 / 9 | 89 / 9 | 88 / 9 |
| agenda items made | 2,707 | 2,732 | 3,008 | 3,004 |
| council votes made | 3,767 | 3,767 | 0, its feed has none | 0 |
| bodies made | 0 | 0 | 0 | 0 |
| votes left out, of every kind | 0 | 0 | 0 | 0 |
| bills held now | 14,020 | 14,019 | 21,195 | 21,194 |
| newest bill's day | 2026-12-31 | 2026-12-14 | 2026-12-28 | 2026-12-11 |

- **Seattle's votes:** 448 rolls by ten people on 447 bills, the newest of 2026-12-15. 3,692 are yes, 44 no,
  2 abstain and 29 another word.
- **Seattle made 25 fewer agenda items than on the clone,** four days later. Why was not looked into.
- **The dry runs before the re-read planned more changed bills** (Seattle 284, Austin 877), because no row had
  the clerk's word yet. The re-read wrote it first.

## The states

Every stored row was written once, to gain the clerk's word. `data:legistar-bills -- --states`:

| | Seattle | Austin | San Francisco |
|---|---|---|---|
| rows written | 13,418 | 19,857 | 33,880 |
| of them, the status changes | 5,010 | 0 | 202 |
| to write, here and on the clone | 9 s, 89 s | 17 s, 25 s | 28 s, 131 s |

| the clerk's word | from | to | bills |
|---|---|---|---|
| Confirmed | introduced | enacted | 3,222 |
| Adopted | introduced | enacted | 1,687 |
| Failed | vetoed | failed | 167 |
| Withdrawn | vetoed | withdrawn | 26 |
| Rejected | vetoed | failed | 24 |
| Retired | in committee | introduced | 23 |
| Rejected | introduced | failed | 19 |
| Did Not Pass | introduced | failed | 14 |
| Vetoed | introduced | vetoed | 8 |
| Passed | in committee | enacted | 6 |
| Confirmed | in committee | enacted | 4 |
| Heard in Committee | introduced | in committee | 4 |
| Not heard in Committee | introduced | in committee | 2 |
| Granted | in committee | introduced | 2 |
| Passed | introduced | enacted | 2 |
| Approved | introduced | enacted | 1 |
| Disapproved | enacted | failed | 1 |

The pairs the clone did not show are bills a clerk touched between April and December: there the catch-up
had run before the re-read, and here the re-read came first.

After both, read at 02:05Z:

| status | Seattle | Austin | San Francisco |
|---|---|---|---|
| enacted | 9,407 | 12 | 23,696 |
| introduced | 781 | 21,183 | 9,982 |
| in committee | 3,773 | | |
| failed | 59 | | 168 |
| withdrawn | | | 26 |
| vetoed | | | 8 |

**All eight that read vetoed are marked "Vetoed" by their clerk.** Of the 447 Seattle bills with a stored
vote, 439 read enacted, two failed, and six introduced (three Granted, three Filed with City Clerk).

## The commands

Each in the foreground, under the gate's own claim. All times are 2027-01-02, UTC.

| command | waited for the gate | claim | held |
|---|---|---|---|
| the switch on | 90.6 s | 01:48:18 → 01:48:24 | 5.9 s |
| states, Seattle | 0.6 s | 01:48:34 → 01:48:54 | 20.7 s |
| states, Austin | 0.6 s | 01:50:39 → 01:51:12 | 32.9 s |
| states, San Francisco | 0.6 s | 01:52:39 → 01:53:29 | 50.3 s |
| bills, Austin | 0.6 s | 01:54:24 → 01:55:43 | 79.2 s |
| bills, Seattle, `--max-minutes 5` | 0.6 s | 01:56:04 → 02:01:11 | 307.1 s |
| bills, Seattle, the same again | 0.6 s | 02:02:38 → 02:03:53 | 75.3 s |

- **Seattle took two sittings.** The first ended at its minutes after 602 requests, with 2,409 items and 3,020
  votes written and the cursor at 2026-11-20. The second brought the other 298 and 747.
- **A dry run after each city plans nothing.** No request was refused in any run.
- **The cursors:** Austin's 01:54:26Z, Seattle's 02:02:40Z.

## The box

| | |
|---|---|
| disk busy, the highest two minutes | 18.5 %, over San Francisco's re-read |
| memory available, lowest | 332 MB |
| `proposals` | autovacuum by itself at 01:54:07Z, 2,163 dead rows left at 02:06Z; 157 MB, its indexes 133 MB |
| page reads cancelled, in the hour to 02:02Z | 1 |

No VACUUM was run by hand.
