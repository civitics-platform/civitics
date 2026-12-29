# The three cities' bills: one timed run each, and what a week of them sets off

Read on the clone between 00:59Z and 01:31Z on 2026-12-29 for cc-518 (decisions A and B, FIX-1587).
Prod was not read and nothing was written there. The runbook is
[OPERATIONS](../OPERATIONS.md) §The cities' bills.

**An average week of Seattle's and Austin's bills is about 80 requests and 35 seconds. It makes
about 54 bills, 9 meetings, 160 agenda items, 105 votes and as many vote edges.**

## What the run found before it could be timed

The ingest had never stored an agenda item or a vote, for any city. Three things were wrong, and each
hid the next:

1. **The address.** It asked `EventItems?$filter=EventItemEventId eq <id>`, which the feed answers with
   a 403 for every meeting tried (5 of 5). `Events/<id>/EventItems` answers. As it stood, each of the
   339 meetings of the catch-up would have waited 30 s and brought nothing: close to three hours.
2. **The items.** It asked for votes on items with `EventItemRollCallFlag` = 1. That is the attendance
   call: it names no bill and has no votes. The votes are on the items the clerk marked passed or
   failed.
3. **The words.** Seattle writes "In Favor" and "Opposed", and the mapping knew neither.

A vote would also have been dated by the run, not by its meeting, and a meeting's hour depended on the
zone of the machine that ran it. All five are mended, and the runs below are by the mended pass.

## A. The runs

| | Seattle | Austin | San Francisco |
|---|---|---|---|
| cursor it began from | 2026-04-23 | 2026-04-23 | none: every bill |
| requests | 1,010; **694** as the pass now is | 103 | 39 |
| wall | 412 s; **about 297 s** as the pass now is | 69 s | 101 s |
| refused | 0 | 0 | 2, both for its meetings |
| waited after a refusal | 0 s | 0 s | 30 s |
| a request, median and 90th | 195 and 261 ms | 225 and 407 ms | |
| peak memory | 122 MB | 136 MB | |
| bills made / changed | 601 / 114 | 1,337 / 111 | 0 / 0 of 33,880 |
| meetings made / changed | 224 / 9 | 88 / 9 | 0 |
| agenda items made | 2,732 | 3,004 | 0 |
| votes made | 5,296; **3,767** as the pass now is | 0 | 0 |
| bodies made, `officials` rows made or changed | 0 | 0 | 0 |

- **Seattle was timed with its committees' votes, which the pass then stopped taking** (below). The
  second figure is the run less those 316 requests, by the request log. It was not run again.
- **The cursors were April's, not July's.** The run of 2026-07-17 wrote no row and moved no cursor.
- **Austin's feed holds no vote:** no item of its 97 meetings is marked passed or failed, and 64 items
  asked for their votes one by one had none.
- **The next runs wrote nothing:** 45 requests, 19 s for both cities.

## San Francisco

Its feed ends. The newest bill is of 2020-09-17, 73 were introduced after 2018-11-16, when the
council's own record ends, and the last change to any was on 2025-11-03. All 33,880 bills we hold read
as they did. It refuses every request for meetings with a 400: a setting the city has not made
("'Agenda Draft Status' … is not setup in settings").

## B. What a week sets off

The catch-up is 35.7 weeks. The worst week is by the day a bill was introduced or a meeting held.

| what | an average week | the worst | what reads it |
|---|---|---|---|
| requests to the feed | about 80 | about 115 | |
| new bills | 54, and 6 changed | 127 | the search index, the cities' pages, the taggers |
| new meetings | 9 | 14 | the cities' and the councils' pages; 4 in 10 have a title, and only those are in the search index |
| new agenda items | 160 | | no public page while meetings are hidden (`MEETINGS_ENABLED`) |
| new votes | 105 | 396 | the vote arm, the vote totals, a member's page, a bill's page |
| `external_source_refs` rows | 224 | | |
| vote edges | 104 | about 390 | the graph |
| votes naming a row marked never a member | 0 | 0 | |
| votes of a person with no row | 0 | 0 | |
| `officials` rows made or changed | 0 | 0 | |

- **The vote arm:** the 3,767 votes make 3,729 edges (3,686 yes, 41 no, 2 abstain) from ten people to
  447 bills, all at 0.500. It took 15 s for the whole catch-up with the committees' votes in it, and
  0.6 s for 17 pairs. It reads a vote an hour after it is written.
- **The page stores and the search index are rebuilt whole every day** whether a bill is new or not. On
  the clone the jurisdictions' store took 40 s and the bodies' 5.5 s. The search index did not finish
  in the 3 minutes given to it: it was still on its own check of `entity_connections`.
- **The vote totals** gain ten people (729 in all), 4.5 s.
- **The AI tagger** takes untagged bills, newest first, to 10 cents a night. 54 a week is a cent or
  two. The catch-up's 1,938 would fill its nights for about a week. The AI summaries take none.

## Whose votes

A committee votes on a bill before the council does, and its clerk writes "pass" or "confirm" where the
council's writes "passed" or "confirmed". The first run brought in both: 316 rolls of committees and
448 of the council. Our pages head every city roll "Votes on passage or confirmation", because
`vote_roll_class` classes federal rolls alone, so a committee's advice read as the council's decision
(CB 121338's vote of 2026-11-16). **The pass takes the council's own votes only.** 446 of the 447 bills
have one such roll. The other, CB 121283, was passed and then sustained over a veto. The 1,529
committee votes are off the clone.

## How late a vote is entered

Of the 764 rolls the first run read: 465 on the meeting's day, 273 the next, 25 within 5 days, and 1
after 13. The pass asks again for 14 days behind its cursor.

## The bound

15 minutes and 1,500 requests a city. The whole eight-month catch-up fits in it twice over, and the
worst week is a tenth of it. It is there for a feed that slows or repeats itself, inside a phase that
has 120 minutes.
