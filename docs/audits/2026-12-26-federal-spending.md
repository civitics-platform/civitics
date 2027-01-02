# The federal spending data, read before it is caught up (cc-493, 2026-12-26)

How old prod is, what USASpending still offers, what a stored award amount is
worth beside the award's real total, who shows it, and three repairs scored.
Read-only: no load, no code, no migration. Prod was read by seven statements
between 05:22Z and 06:02Z on 12-26; one timed out. The files are USASpending's
December archives, streamed from the zip.

Three letters are used throughout, for one award:

- **(a)** the sum of its transactions in the file;
- **(b)** the running total the file prints on its latest transaction;
- **(c)** what our loader would store from that file.

> **Built since (cc-497, the same day):** repair R2, with a check on contracts, and
> the two faults in front of it (FIX-1564). It is rehearsed on the clone and not
> loaded on prod. See "The repair, rehearsed on the clone", "The second rehearsal"
> (cc-499), "The last changes before the load" (cc-503) and "The first load on prod"
> below. Everything above them describes prod
> before any load.

## In short

- **The stored amounts are wrong, mostly far too low.** A row holds one
  transaction, not the award. In a sample of 300 awards read on prod, all 50 of
  the largest are wrong, at 2 to 3 cents on the dollar. Of the ordinary ones we
  store, 5 of 97 contracts and 59 of 119 grants are wrong.
- **The loader can no longer see new files.** Its listing request now gets a 403
  page, which it reads as an empty list. Put back on its schedule today, it
  would log "complete, nothing to do" every week.
- **The loader skips about three quarters of this year's grant dollars.**
  USASpending now codes grants `F001`, `F002` and `F010`. The loader accepts
  `02`–`05` and `11` only.
- **The deltas cannot catch us up.** The one listed starts at 11-10. Ours stop
  at 09-24 and 09-23.
- **The file's running total is right for grants and not always for contracts.**
  Two of ten contracts checked print about twice USASpending's own figure.

## 1. How old is prod?

| read | contracts | grants |
|---|---|---|
| baseline in `usaspending_bulk_state` | `20260924` | `20260923` |
| last run that wrote rows | 2026-10-10 22:37Z → 23:59Z, 2,740,848 sent | 2026-10-11 09:30Z → 09:39Z, 157,536 sent |
| newest award date in the last 2,000 rows written | 2026-09-12 | 2026-09-11 |
| hold row | since 2026-10-10 20:32:56Z | the same |

- No USASpending run is newer than 10-11, in `data_sync_log` or in the state row.
- **Nothing else writes these rows.** Since 10-11 09:45Z, 18 contract or grant
  rows were written, all on 11-18 by the IRS 990 pipeline, none with an award
  key. The nightly has no USASpending step (`pipelines/index.ts:1071`).
- **Not read:** the newest award date over all rows. No index carries it, and
  the 30,000-row version hit its 60 s limit. The dates above are from 2,000 rows
  each.

## 2. What does USASpending offer today?

**The loader's own request fails, silently.** `GET
https://files.usaspending.gov/award_data_archive/?prefix=…` answers **403** with
an HTML page (05:22Z, eight prefixes). `fetchText` (`index.ts:202`) never reads
the status, so `discoverFiles` finds no `<Key>`. Run with prod's baselines,
`planRun` returned `{"mode":"delta","files":[],"nothingToDo":true}` for both
categories. With no baseline it returns "No Full … archive found for FY2027 or
FY2026". The files themselves still download by name, and the public API lists
them: `POST https://api.usaspending.gov/api/v2/bulk_download/list_monthly_files/`.

| file | written | bytes |
|---|---|---:|
| `FY(All)_All_Contracts_Delta_20261216.zip` | 2026-12-17 03:16Z | 1,190,233,396 |
| `FY(All)_All_Assistance_Delta_20261215.zip` | 2026-12-16 22:52Z | 804,162,804 |
| `FY2026_All_Contracts_Full_20261219.zip` | 2026-12-19 07:25Z | 1,361,897,476 |
| `FY2026_All_Assistance_Full_20261219.zip` | 2026-12-19 05:45Z | 1,047,113,776 |

**The chain is broken, in both categories.** One delta is listed for each. Its
deletion rows carry the date of the day they were made, and the generator takes
them from its start date on
(`populate_monthly_delta_files.py`, `check_regex_match`): both files run
**2026-11-10 → 2026-12-16**. September's delta is gone (403), and no October or
November file is listed.

What the gap holds, measured on the FY2026 files. Each transaction in the Full
is placed by its last-modified date and looked up in the December delta:

| last modified | contract transactions | in the delta | grant transactions | in the delta |
|---|---:|---:|---:|---:|
| up to 09-23 | 5,428,081 | 27.1 % | 445,971 | 28.4 % |
| **09-24 → 10-09** | 185,011 | **73.0 %** | 65,609 | **6.8 %** |
| **10-10 → 11-09** | 246,945 | **15.3 %** | 0 | – |
| from 11-10 | 53,039 | 100 % | 4 | 100 % |

So the delta alone would miss 259,082 contract transactions ($54.6B, signs
dropped) and 61,116 grant transactions ($18.9B) of FY2026.

**Can the missing months still be had?**

- **FY2026: yes,** from its Full, dated 12-19.
- **Earlier years: yes,** each from its own Full. FY2007, 2008, 2020, 2024 and
  2025 were checked and are listed, dated 12-15 to 12-18; FY2006 is not. Six
  older files were sized: 1.1 to 3.2 GB each.
- **FY2027: not yet.** No FY2027 Full is published. An action signed from
  2026-10-01 and last changed before 11-10 is in no listed file.

The cut is approximate: the table uses the date the source system changed a row,
and the delta is cut on the date USASpending loaded it.

## 3. What does a file row say of the award?

USASpending's data dictionary could not be read: its API endpoint refused twice
and the spreadsheet once (403). The definitions below are from the code that
writes the files, in `fedspendingtransparency/usaspending-api`.

| | contracts | assistance |
|---|---|---|
| the transaction's own amount | `federal_action_obligation` | `federal_action_obligation` |
| the running total | `total_dollars_obligated` | `total_obligated_amount` |
| **where it comes from** | `("total_dollars_obligated", FPDS_TO_TRANSACTION_SEARCH_COL_MAP["total_obligated_amount"])`: the figure the contracting office's system reported on **that transaction** | `("total_obligated_amount", "award__total_obligation")`: **USASpending's own sum** for the award |
| award key | `contract_award_unique_key` | `assistance_award_unique_key` |
| transaction key | `contract_transaction_unique_key` | `assistance_transaction_unique_key` |
| last changed | `last_modified_date` | `last_modified_date` |

(`download/v2/download_column_historical_lookups.py`, last changed 2026-08-24,
`56ff361d`.)

- **USASpending's own award total is a sum.** `etl/award_helpers.py`:
  `SUM(tn.federal_action_obligation) AS total_obligation`. Its latest transaction
  is `ORDER BY tn.award_id, tn.action_date DESC, tn.modification_number DESC,
  tn.transaction_unique_id DESC`; (b) uses that order.
- **The loader's comment is wrong.** `index.ts:782` calls the key it uses
  "transaction-level". It is the award's.
- **A `D` row names a transaction, not an award.** It is built from the
  transaction key alone; its award key and its amounts are blank. "Apply `D` as
  a DELETE on the same key", one shape FIX-1298 leaves open, has no key to use.
- `award_description`, which the loader reads, is in neither header. The files
  carry `transaction_description` and `prime_award_base_transaction_description`.

## 4. How wrong is a stored amount?

Every CSV part of the four files, one pass each. The filter behind (c) is the
loader's own source text, cut from `index.ts` and run, with prod's 140 agency
names. "The last row read wins" was checked by running the loader's real
`upsertSpendingRelationshipsBatch` against a stand-in database on one shard in
sixteen of each file: 458,087 awards, 0 different. Grants here are only those
the loader accepts; the rest are in "What the loader never reads".

| file | awards | with 2+ transactions | transactions | zero | negative | negative, dollars | positive, dollars |
|---|---:|---:|---:|---:|---:|---:|---:|
| Contracts, FY2026 Full | 5,191,918 | 385,000 (7.4 %) | 5,913,076 | 638,988 | 245,716 | -$41.65B | $879.28B |
| Contracts, December delta | 1,666,396 | 263,214 (15.8 %) | 3,644,204 | 1,298,143 | 149,831 | -$115.05B | $3,272.91B |
| Grants, FY2026 Full | 353,710 | 67,314 (19.0 %) | 511,584 | 45,463 | 150,377 | -$43.04B | $367.80B |
| Grants, December delta | 127,250 | 70,756 (55.6 %) | 748,959 | 101,970 | 67,740 | -$72.77B | $1,184.22B |

Zero and negative transactions are never stored.

| (c) against (b) | Contracts, FY2026 Full | Contracts, December delta | Grants, FY2026 Full | Grants, December delta |
|---|---:|---:|---:|---:|
| equal | 4,593,548 (88.5 %) | 1,404,470 (84.3 %) | 127,653 (36.1 %) | 57,021 (44.8 %) |
| (c) over (b) | 88,461 (1.7 %) | 68,064 (4.1 %) | 7,164 (2.0 %) | 15,233 (12.0 %) |
| (c) under (b) | 168,846 (3.3 %) | 113,592 (6.8 %) | 81,989 (23.2 %) | 54,368 (42.7 %) |
| no row at all, (b) above zero | 191,890 (3.7 %) | 8,037 (0.5 %) | 111,821 (31.6 %) | 533 (0.4 %) |
| no row at all, (b) zero | 149,155 (2.9 %) | 71,586 (4.3 %) | 5,874 (1.7 %) | 60 (0.0 %) |
| no row at all, (b) below zero | 18 (0.0 %) | 647 (0.0 %) | 19,209 (5.4 %) | 35 (0.0 %) |
| **off by more than 10 %** | **427,301 (8.2 %)** | **165,890 (10.0 %)** | **212,559 (60.1 %)** | **59,512 (46.8 %)** |
| dollars: (b) in total | $4,445.63B | $3,175.36B | $1,156.13B | $1,186.80B |
| dollars: (c) in total | $473.58B | $415.31B | $237.72B | $447.54B |
| dollars over, summed | $12.98B | $18.59B | $4.27B | $7.88B |
| dollars under, summed | $3,985.02B | $2,778.64B | $922.68B | $747.14B |

(b) is the award's total since it began. A Full holds one year's transactions,
so (c) is a part of a part.

| (c) as a share of (b) | Contracts, FY2026 Full | Contracts, December delta | Grants, FY2026 Full | Grants, December delta |
|---|---:|---:|---:|---:|
| < 1% | 14,460 · $1,769.00B | 8,958 · $1,757.46B | 14,000 · $303.93B | 4,975 · $366.75B |
| 1-10% | 38,664 · $659.01B | 21,712 · $676.92B | 21,915 · $134.47B | 10,427 · $160.66B |
| 10-50% | 78,962 · $369.33B | 52,212 · $351.44B | 29,938 · $184.76B | 22,428 · $248.24B |
| 50-90% | 29,616 · $64.85B | 22,243 · $101.37B | 10,958 · $48.46B | 11,998 · $121.28B |
| 90-100% | 7,144 · $25.20B | 8,467 · $40.64B | 5,178 · $13.79B | 4,540 · $21.13B |
| = 100% | 4,593,548 · $273.30B | 1,404,470 · $160.12B | 127,653 · $128.45B | 57,021 · $210.71B |
| 100-110% | 14,770 · $5.20B | 15,983 · $16.03B | 2,446 · $2.42B | 6,117 · $38.58B |
| 110-200% | 14,965 · $5.90B | 15,808 · $6.78B | 1,872 · $3.00B | 6,503 · $14.33B |
| > 200% | 6,846 · $0.80B | 7,960 · $1.30B | 725 · $0.18B | 1,688 · $0.88B |
| stored, total <= 0 | 51,880 · -$1.36B | 28,313 · -$1.47B | 2,121 · -$0.23B | 925 · -$0.04B |
| none, total 0 | 149,155 · $0 | 71,586 · $0 | 5,874 · $0 | 60 · $0 |
| none, total not 0 | 191,908 · $1,274.41B | 8,684 · $64.79B | 131,030 · $336.91B | 568 · $4.27B |

**(a) against (b).** In a Full they differ whenever an award began before the
year. A delta usually carries every transaction of an award it names, older
years included, so there they can be compared:

- **Contracts:** of 263,214 awards with two or more transactions, 249,684
  (94.9 %) agree. 7,555 differ by more than 10 %: (b) says $385.2B, the sums
  $456.0B. The running total is what an office reported, and offices err.
- **Grants:** 56,312 of 70,756 (79.6 %) agree. Why the others differ was not
  established. USASpending's own figure sides with (b) (question 6).

**`D` rows.** 27,296 contract transactions and 661 grant transactions. Every
amount is blank, so the file gives them no dollars. The contract ones belong to
891 awards: 688 still have live transactions in these files, 203 do not. **Prod
stores 20 of those 203, $18,346,012 in all**, the largest $7,276,377. The
assistance delta also marks 301,401 rows `C` and 2,234 `L`.

### What the loader never reads

Every row of the FY2026 assistance file, by type code:

| code | transactions | net dollars | loader |
|---|---:|---:|---|
| `02` `03` `04` `05` `11` | 511,584 | $324.8B | read |
| **`F001` grant** | **243,876** | **$916.5B** | **skipped** |
| **`F002` cooperative agreement** | **71,613** | **$30.6B** | **skipped** |
| **`F010` other financial assistance** | **2,915** | **$2.6B** | **skipped** |

That is 318,404 transactions and $949.7B, **75 % of the year's grant dollars**.
244,968 of them are Health and Human Services'. When the codes changed was not
read, so how much of this prod lacks from earlier files is not known.

A further 6,943 contract transactions ($2.7B) and 3,623 grant transactions
($2.6B) in the Fulls are positive but dropped for another reason, such as an
agency name that matches none of ours.

### By agency and by recipient, the 20 largest by (b)

**Contracts, FY2026 Full, by agency**

| agency | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Department of Defense | 3,544,672 | $455.59B | $2,658.37B | $247.40B | 9.3 % |
| Department of Energy | 5,220 | $57.09B | $680.27B | $6.46B | 1.0 % |
| National Aeronautics and Space Administration | 11,279 | $21.41B | $218.53B | $6.42B | 2.9 % |
| Department of Health and Human Services | 33,635 | $30.01B | $154.29B | $21.44B | 13.9 % |
| Department of Veterans Affairs | 78,097 | $90.67B | $151.15B | $83.00B | 54.9 % |
| Department of Homeland Security | 33,356 | $73.39B | $146.24B | $46.10B | 31.5 % |
| General Services Administration | 1,269,496 | $29.40B | $112.56B | $13.23B | 11.8 % |
| Department of State | 30,861 | $9.97B | $63.00B | $5.66B | 9.0 % |
| Department of Transportation | 15,990 | $14.87B | $57.34B | $6.60B | 11.5 % |
| Department of Justice | 51,833 | $10.91B | $34.34B | $6.91B | 20.1 % |
| Department of the Interior | 27,913 | $6.84B | $26.64B | $5.57B | 20.9 % |
| Department of Agriculture | 46,336 | $10.94B | $23.46B | $9.11B | 38.8 % |
| Department of the Treasury | 9,025 | $7.07B | $21.72B | $5.72B | 26.3 % |
| Department of Commerce | 10,102 | $5.08B | $21.53B | $3.52B | 16.4 % |
| Department of Education | 945 | $2.85B | $15.52B | $0.95B | 6.1 % |
| Department of Labor | 1,824 | $2.26B | $11.85B | $0.80B | 6.8 % |
| Agency for International Development | 456 | $0.81B | $9.19B | $0 | 0.0 % |
| Environmental Protection Agency | 5,288 | $1.29B | $7.79B | $1.05B | 13.5 % |
| Social Security Administration | 2,350 | $2.33B | $6.84B | $1.49B | 21.8 % |
| National Science Foundation | 543 | $0.62B | $5.15B | $0.22B | 4.3 % |

**Contracts, FY2026 Full, by recipient**

| recipient | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Lockheed Martin Corporation | 6,339 | $53.19B | $561.28B | $18.59B | 3.3 % |
| The Boeing Company | 7,632 | $29.81B | $232.17B | $18.53B | 8.0 % |
| Raytheon Company | 2,943 | $26.44B | $144.40B | $9.01B | 6.2 % |
| Electric Boat Corporation | 404 | $13.69B | $143.86B | $1.42B | 1.0 % |
| Northrop Grumman Systems Corporation | 3,910 | $15.70B | $116.72B | $5.81B | 5.0 % |
| Humana Government Business Inc | 3 | $6.19B | $63.27B | $0.08B | 0.1 % |
| Huntington Ingalls Inc | 93 | $3.74B | $59.43B | $0.28B | 0.5 % |
| The Regents Of The University Of California | 11 | $1.31B | $57.02B | $4,664,917 | 0.0 % |
| Sikorsky Aircraft Corporation | 15,525 | $3.24B | $52.16B | $2.67B | 5.1 % |
| Fluor Marine Propulsion, Llc | 2 | $4.30B | $45.52B | $0.17B | 0.4 % |
| National Technology & Engineering Solutions Of Sandia, Llc | 1 | $5.43B | $43.46B | $0.08B | 0.2 % |
| Ut-battelle Llc | 1 | $2.99B | $42.67B | $0.11B | 0.2 % |
| Lawrence Livermore National Security, Llc | 1 | $3.72B | $41.61B | $0.06B | 0.2 % |
| Leidos, Inc. | 5,519 | $7.56B | $41.58B | $2.02B | 4.8 % |
| Booz Allen Hamilton Inc | 1,197 | $7.09B | $36.42B | $1.78B | 4.9 % |
| Huntington Ingalls Incorporated | 36 | $3.97B | $36.37B | $2.01B | 5.5 % |
| Regents Of The University Of California, The | 33 | $0.05B | $35.85B | $0.01B | 0.0 % |
| Triad National Security, Llc | 1 | $5.49B | $35.41B | $1,534,653 | 0.0 % |
| Consolidated Nuclear Security, Llc | 1 | $3.34B | $34.66B | $164,444 | 0.0 % |
| Battelle Memorial Institute | 344 | $2.05B | $33.42B | $0.26B | 0.8 % |

**Grants, FY2026 Full, by agency**

| agency | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Department of Transportation | 93,015 | $114.97B | $298.12B | $109.34B | 36.7 % |
| Department of Homeland Security | 2,324 | $30.44B | $257.14B | $10.17B | 4.0 % |
| Department of Agriculture | 127,850 | $56.01B | $162.78B | $23.28B | 14.3 % |
| Department of Education | 15,956 | $51.04B | $134.30B | $34.13B | 25.4 % |
| Department of Energy | 7,967 | $4.01B | $49.01B | $4.86B | 9.9 % |
| Department of Housing and Urban Development | 30,409 | $16.22B | $41.76B | $13.84B | 33.2 % |
| Agency for International Development | 308 | $0.56B | $38.90B | $0 | 0.0 % |
| Department of Defense | 12,158 | $9.39B | $37.86B | $4.88B | 12.9 % |
| Department of State | 4,454 | $14.08B | $21.40B | $12.38B | 57.8 % |
| National Science Foundation | 12,440 | $5.94B | $20.35B | $5.09B | 25.0 % |
| Department of Veterans Affairs | 13,689 | $3.77B | $19.47B | $1.55B | 8.0 % |
| Department of Labor | 1,601 | $3.68B | $16.01B | $3.72B | 23.2 % |
| Environmental Protection Agency | 2,506 | $5.59B | $14.30B | $5.61B | 39.3 % |
| Department of Commerce | 3,587 | $1.97B | $13.77B | $3.86B | 28.0 % |
| Department of the Interior | 5,511 | $2.02B | $9.15B | $2.04B | 22.3 % |
| Department of Justice | 6,387 | $0.87B | $6.87B | $1.04B | 15.1 % |
| National Aeronautics and Space Administration | 6,594 | $1.15B | $5.67B | $0.82B | 14.4 % |
| Department of Health and Human Services | 193 | $1.70B | $2.46B | $0.95B | 38.7 % |
| Corporation for National and Community Service | 1,560 | $0.38B | $2.18B | $0 | 0.0 % |
| Millennium Challenge Corporation | 10 | -$9,065,628 | $1.05B | $0 | 0.0 % |

**Grants, FY2026 Full, by recipient**

| recipient | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Governor's Authorized Representative | 14 | $1.44B | $39.28B | $4,775,007 | 0.0 % |
| National Railroad Passenger Corporation | 16 | $5.19B | $36.12B | $5.19B | 14.4 % |
| New York State Division Of Homeland Security & Emergency Services | 45 | $2.50B | $35.18B | $0.22B | 0.6 % |
| International Bank For Reconstruction And Development | 5 | $0.05B | $27.58B | $0.05B | 0.2 % |
| Office Of Emergency Services | 96 | $0.02B | $22.53B | $0.18B | 0.8 % |
| Department Of Education California | 51 | $7.45B | $22.14B | $3.68B | 16.6 % |
| Government Of The Virgin Islands | 21 | $0.50B | $21.75B | $7,061,517 | 0.0 % |
| State Of Florida Division Of Emergency Management | 49 | $2.52B | $18.68B | $0.14B | 0.8 % |
| Agriculture, Texas Department Of | 67 | $3.61B | $17.63B | $1.23B | 7.0 % |
| Texas Division Of Emergency Management | 34 | $1.15B | $16.75B | $0.01B | 0.1 % |
| Homeland Security & Emergency | 47 | $1.03B | $14.91B | $0.05B | 0.3 % |
| Department Of Transportation California | 2,702 | $6.50B | $13.72B | $7.09B | 51.7 % |
| State Of Florida Department Of Transportation | 4,796 | $3.30B | $13.05B | $2.67B | 20.5 % |
| Texas Department Of Transportation | 3,375 | $6.21B | $12.89B | $5.65B | 43.9 % |
| New York State Education Department | 57 | $4.87B | $12.54B | $2.27B | 18.1 % |
| Tx Education Agency | 30 | $3.91B | $10.22B | $3.09B | 30.2 % |
| Metropolitan Transportation Authority | 42 | $2.62B | $10.06B | $2.33B | 23.1 % |
| Transportation North Carolina Department | 1,526 | $4.47B | $9.12B | $2.35B | 25.8 % |
| Illinois State Board Of Education | 64 | $2.63B | $8.47B | $1.02B | 12.0 % |
| Texas Office Of The Governor | 27 | $7.59B | $8.33B | $7.65B | 91.8 % |

**Contracts, December delta, by agency**

| agency | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Department of Defense | 939,025 | $1,857.49B | $1,799.92B | $229.29B | 12.7 % |
| Department of Energy | 2,913 | $503.98B | $521.38B | $5.16B | 1.0 % |
| National Aeronautics and Space Administration | 8,331 | $180.71B | $193.44B | $5.68B | 2.9 % |
| Department of Health and Human Services | 30,667 | $109.93B | $114.73B | $28.11B | 24.5 % |
| Department of Homeland Security | 23,620 | $102.18B | $106.68B | $38.89B | 36.5 % |
| Department of Veterans Affairs | 33,534 | $89.61B | $95.23B | $48.40B | 50.8 % |
| General Services Administration | 510,563 | $84.15B | $92.24B | $11.40B | 12.4 % |
| Department of Transportation | 10,244 | $48.17B | $50.90B | $7.30B | 14.3 % |
| Department of State | 13,587 | $40.53B | $45.13B | $5.30B | 11.7 % |
| Department of Justice | 23,373 | $23.63B | $25.77B | $6.24B | 24.2 % |
| Department of the Interior | 16,325 | $17.62B | $18.43B | $6.37B | 34.6 % |
| Agency for International Development | 562 | $13.65B | $15.60B | $0 | 0.0 % |
| Department of Agriculture | 27,940 | $13.71B | $15.33B | $7.47B | 48.7 % |
| Department of the Treasury | 4,856 | $13.13B | $14.38B | $4.43B | 30.8 % |
| Department of Commerce | 7,980 | $13.58B | $14.08B | $3.63B | 25.7 % |
| Department of Education | 594 | $12.47B | $13.33B | $1.02B | 7.7 % |
| Department of Labor | 1,181 | $8.46B | $9.58B | $0.97B | 10.1 % |
| Social Security Administration | 933 | $5.57B | $5.74B | $1.45B | 25.2 % |
| Environmental Protection Agency | 2,636 | $5.06B | $5.27B | $1.53B | 29.0 % |
| National Science Foundation | 285 | $1.35B | $4.70B | $0.21B | 4.5 % |

**Contracts, December delta, by recipient**

| recipient | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Lockheed Martin Corporation | 3,215 | $435.66B | $388.19B | $41.12B | 10.6 % |
| The Boeing Company | 3,689 | $203.18B | $167.10B | $13.23B | 7.9 % |
| Electric Boat Corporation | 162 | $105.88B | $122.91B | $0.64B | 0.5 % |
| Raytheon Company | 1,647 | $117.86B | $91.99B | $11.65B | 12.7 % |
| Northrop Grumman Systems Corporation | 2,599 | $90.47B | $90.02B | $6.04B | 6.7 % |
| Humana Government Business Inc | 4 | $61.20B | $63.27B | $79,334 | 0.0 % |
| Huntington Ingalls Inc | 60 | $44.92B | $50.87B | $0.54B | 1.1 % |
| Fluor Marine Propulsion, Llc | 2 | $14.99B | $45.52B | $0.13B | 0.3 % |
| National Technology & Engineering Solutions Of Sandia, Llc | 1 | $44.20B | $44.20B | $0.19B | 0.4 % |
| Ut-battelle Llc | 2 | $43.17B | $43.17B | $0.02B | 0.0 % |
| Lawrence Livermore National Security, Llc | 1 | $42.24B | $42.24B | $0.06B | 0.1 % |
| Sikorsky Aircraft Corporation | 4,427 | $50.64B | $40.32B | $2.04B | 5.1 % |
| Triad National Security, Llc | 1 | $36.34B | $36.34B | $0.01B | 0.0 % |
| Huntington Ingalls Incorporated | 22 | $35.44B | $35.92B | $0.95B | 2.7 % |
| Consolidated Nuclear Security, Llc | 1 | $35.11B | $35.11B | $0.15B | 0.4 % |
| Battelle Memorial Institute | 340 | $32.98B | $33.04B | $0.32B | 1.0 % |
| Leidos, Inc. | 2,438 | $24.19B | $30.95B | $2.37B | 7.7 % |
| Savannah River Nuclear Solutions Llc | 1 | $28.07B | $28.07B | $0.03B | 0.1 % |
| Bell Boeing Joint Project Office | 956 | $9.17B | $27.65B | $0.48B | 1.7 % |
| Booz Allen Hamilton Inc | 781 | $26.42B | $27.62B | $1.74B | 6.3 % |

**Grants, December delta, by agency**

| agency | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Department of Transportation | 93,401 | $376.38B | $378.47B | $225.05B | 59.5 % |
| Department of Homeland Security | 1,541 | $232.25B | $233.81B | $2.66B | 1.1 % |
| Department of Health and Human Services | 11,620 | $180.74B | $227.78B | $35.58B | 15.6 % |
| Department of Education | 1,386 | $178.53B | $200.50B | $108.29B | 54.0 % |
| Environmental Protection Agency | 2,207 | $26.23B | $26.34B | $24.07B | 91.4 % |
| Department of Agriculture | 4,430 | $23.64B | $24.33B | $8.99B | 36.9 % |
| Department of Energy | 1,375 | $20.08B | $20.12B | $12.48B | 62.1 % |
| Department of Veterans Affairs | 331 | $15.51B | $15.89B | $0.34B | 2.1 % |
| Department of the Interior | 2,919 | $9.67B | $10.52B | $6.27B | 59.6 % |
| Department of the Treasury | 157 | $10.11B | $10.11B | $10.11B | 100.0 % |
| Department of Housing and Urban Development | 1,556 | $9.30B | $9.28B | $5.25B | 56.6 % |
| Department of Defense | 951 | $8.06B | $8.56B | $1.18B | 13.8 % |
| National Science Foundation | 1,289 | $5.28B | $5.38B | $1.15B | 21.3 % |
| Department of Commerce | 866 | $5.00B | $5.01B | $2.60B | 52.0 % |
| Department of Labor | 340 | $3.02B | $2.89B | $1.05B | 36.2 % |
| Agency for International Development | 18 | $2.78B | $2.78B | $0 | 0.0 % |
| Department of Justice | 1,605 | $2.14B | $2.20B | $1.96B | 88.8 % |
| Corporation for National and Community Service | 163 | $1.03B | $1.10B | $0 | 0.0 % |
| National Aeronautics and Space Administration | 352 | $0.66B | $0.71B | $0.09B | 12.6 % |
| Department of State | 310 | $0.53B | $0.48B | $0.33B | 69.1 % |

**Grants, December delta, by recipient**

| recipient | awards | (a) | (b) | (c) | (c) / (b) |
|---|---:|---:|---:|---:|---:|
| Governor's Authorized Representative | 8 | $39.20B | $39.19B | $8,329,024 | 0.0 % |
| New York State Division Of Homeland Security & Emergency Services | 27 | $33.12B | $33.11B | $0.09B | 0.3 % |
| National Railroad Passenger Corporation | 18 | $32.21B | $32.99B | $12.78B | 38.8 % |
| Department Of Education California | 16 | $27.54B | $30.03B | $14.81B | 49.3 % |
| Department Of Transportation California | 2,726 | $22.66B | $22.63B | $14.43B | 63.8 % |
| Texas Department Of Transportation | 3,681 | $22.47B | $22.28B | $14.26B | 64.0 % |
| Office Of Emergency Services | 41 | $21.75B | $21.89B | $0.52B | 2.4 % |
| Government Of The Virgin Islands | 11 | $22.30B | $21.59B | $0.03B | 0.1 % |
| Illinois Department Of Healthcare & Family Services | 1 | $20.00B | $20.37B | $0.75B | 3.7 % |
| State Of Florida Division Of Emergency Management | 32 | $17.86B | $18.12B | $0.04B | 0.2 % |
| Tx Education Agency | 9 | $15.04B | $17.15B | $10.63B | 62.0 % |
| Texas Division Of Emergency Management | 24 | $16.53B | $16.67B | $0.05B | 0.3 % |
| Homeland Security & Emergency | 34 | $14.34B | $14.47B | $0.11B | 0.7 % |
| Florida Department Of Education | 9 | $11.92B | $13.09B | $6.71B | 51.3 % |
| New York State Education Department | 11 | $11.11B | $12.71B | $4.56B | 35.9 % |
| Minnesota Department Of Human Services | 22 | $12.80B | $12.49B | $0.71B | 5.6 % |
| State Of Florida Department Of Transportation | 4,293 | $11.73B | $11.69B | $5.44B | 46.6 % |
| Pennsylvania Department Of Transportation | 3,094 | $10.16B | $10.12B | $4.54B | 44.9 % |
| Metropolitan Transportation Authority | 41 | $9.35B | $9.61B | $8.08B | 84.1 % |
| Department Of Transportation New York | 3,472 | $9.21B | $9.25B | $5.30B | 57.3 % |

## 5. Does prod agree with (c)?

**No, for 77 of the 266 sampled awards it stores (29 %).** That is over the
prompt's 10 % line, so the sample is printed whole in the appendix and **no
repair below is scored on (c)**.

The sample: 25 contracts and 25 grants with the largest (b), and 125 of each by
a hash of the key. All were last changed before our last load, and the loader
would store all of them.

| | stored | prod = (b) | prod = (c) | prod = neither | absent |
|---|---:|---:|---:|---:|---:|
| contracts, by hash | 97 | 92 | 96 | 1 | 28 |
| contracts, largest | 25 | 0 | 2 | 23 | 0 |
| grants, by hash | 119 | 60 | 89 | 30 | 6 |
| grants, largest | 25 | 0 | 2 | 23 | 0 |

**Why "neither":** prod holds a different transaction of the same award.

- 14 of the 77 equal another FY2026 transaction in the file.
- The other 63 all carry a date before FY2026. 41 are found in the December
  delta as **one older transaction of that award, amount and date both equal**.
  The other 22 awards are not in that delta, so they could not be checked.
- Example: Humana's military health contract is stored as $67,000,000 dated
  2018-09-26. Its last transaction in the FY2026 file is $80,000,000.

So (c) has the right rule but not the right file. The September deltas carried
awards' whole histories, and the last line read could be from any year.

**Dollars.** The 25 largest contracts: $8.86B stored, $374.3B by (b). The 25
largest grants: $4.89B stored, $188.2B by (b).

**Absent.** 27 of the 28 contracts are Defense's. Defense actions are published
90 days late (general knowledge, not read in this run), which can explain the 14
signed in July and August. The 13 signed in April and June are not explained.

## 6. A third witness: USASpending's own award record

20 of the stored awards, one request each a second apart (06:00Z): the largest
six of each kind, four contracts of two or more transactions, and four grants
stored at something other than (b). They were picked to be informative, so the
share that is wrong here says nothing about the whole.

| award | recipient | USASpending's own figure | (b) in the file | (b) / theirs | ours, on prod | ours / theirs |
|---|---|---:|---:|---:|---:|---:|
| `CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-` | Humana Government Business Inc | $51,274,764,117.03 | $51,274,827,023.03 | 1.0000 | $67,000,000.00 | 0.00131 |
| `CONT_AWD_DEAC0343SF00048_8900_-NONE-_-NONE-` | The Regents Of The University Of California | $18,009,881,071.27 | $37,009,975,424.27 | 2.0550 | $15,545,575.68 | 0.00086 |
| `CONT_AWD_DEAC3243AL00036_8900_-NONE-_-NONE-` | Regents Of The University Of California, The | $35,295,925,219.18 | $35,295,925,219.18 | 1.0000 | $49,773,754.00 | 0.00141 |
| `CONT_AWD_N0002417C2117_9700_-NONE-_-NONE-` | Electric Boat Corporation | $32,341,314,343.00 | $33,867,538,652.00 | 1.0472 | $2,644,813,959.00 | 0.08178 |
| `CONT_AWD_N0002418C2130_9700_-NONE-_-NONE-` | Fluor Marine Propulsion, Llc | $14,998,714,887.05 | $30,762,510,255.05 | 2.0510 | $33,932,587.42 | 0.00226 |
| `CONT_AWD_HT940216C0002_9700_-NONE-_-NONE-` | Health Net Federal Services, Llc | $23,484,451,360.07 | $23,484,451,360.07 | 1.0000 | $519,140.00 | 0.00002 |
| `ASST_NON_4339DRPRP00000001_070` | Governor's Authorized Representative | $35,211,473,227.82 | $35,214,739,555.04 | 1.0001 | $1,029,176.51 | 0.00003 |
| `ASST_NON_4340DRVIP00000001_070` | Government Of The Virgin Islands | $21,298,380,756.44 | $21,303,168,116.97 | 1.0002 | $76,450.00 | 0.00000 |
| `ASST_NON_4480DRNYP00000001_070` | New York State Division Of Homeland Security & Emergency Services | $17,300,087,874.91 | $17,302,039,175.56 | 1.0001 | $21,906.92 | 0.00000 |
| `ASST_NON_69A36522503700AMTDC_069` | National Railroad Passenger Corporation | $15,642,357,036.58 | $15,642,357,036.58 | 1.0000 | $3,128,000,000.00 | 0.19997 |
| `ASST_NON_4482DRCAP00000001_070` | Office Of Emergency Services | $14,757,470,641.63 | $14,757,470,641.63 | 1.0000 | $86,259,478.29 | 0.00585 |
| `ASST_NON_4485DRTXP00000001_070` | Texas Division Of Emergency Management | $14,406,047,158.82 | $14,406,056,593.54 | 1.0000 | $4,591,640.75 | 0.00032 |
| `CONT_AWD_N4008526F0391_9700_N4008526D0011_9700` | Hampton Roads Mechanical Of Virginia, Llc | $95,772.35 | $95,772.35 | 1.0000 | $110,000.00 | 1.14856 |
| `CONT_AWD_2031JW24F00111_2046_NNG15SC71B_8000` | Fcn, Inc. | $14,222.24 | $14,222.24 | 1.0000 | $5,108.89 | 0.35922 |
| `CONT_AWD_47QSSC26P1SS8_4732_-NONE-_-NONE-` | Kaufman Company, Inc. | $0.00 | $0.00 | both 0 | $73.33 | theirs is 0 |
| `CONT_AWD_HSCG8316JPP2002_7008_GS00P08BSD0560_4740` | Virginia Electric And Power Company | $8,412,446.84 | $8,412,446.84 | 1.0000 | $51,149.00 | 0.00608 |
| `ASST_NON_NC06900000123D_086` | North Wilkesboro Housing Auth | $674,419.00 | $674,419.00 | 1.0000 | $55,826.00 | 0.08278 |
| `ASST_NON_693JJ22430000Y001IA0035087_069` | Iowa Department Of Transportation | $3,431,899.96 | $3,431,899.96 | 1.0000 | $32,895.16 | 0.00959 |
| `ASST_NON_2237795_049` | University Of New Mexico | $800,000.00 | $800,000.00 | 1.0000 | $17,000.00 | 0.02125 |
| `ASST_NON_MO00100005625D_086` | St. Louis Housing Authority | $314,432.00 | $314,432.00 | 1.0000 | $78,478.00 | 0.24959 |

- **(b) equals theirs to the cent for 12 of 20**, and within 0.1 % for 17.
- The four grants that differ are within 0.03 %. Three contracts differ by more:
  4.7 %, and two at 2.05 times.
- **The sum of the award's transactions** could be tested on the 12 awards the
  December delta holds. For the five contracts it is within 0.6 % of theirs,
  including one where (b) is double. For the seven grants it is within 3.4 %, and
  (b) is nearer.
- **Prod equals theirs for none**, and is within 10 % for none.

## 7. Who shows these numbers?

| what a visitor sees | what it does with the rows | fed by |
|---|---|---|
| `/donors/[id]`, "Federal spending awards" | **prints one row's amount**, the 50 largest | the table itself |
| `/donors/[id]`, "Federal spending" | sums all | `financial_entities` totals, Tue 00:47Z |
| `/institutions/[id]`, "Spending on record" and its table | the 100 largest rows, grouped by recipient, type and year; the box sums the top 10 groups | `agency_page_cache`, nightly |
| `/jurisdictions/[id]`, "Spending" | the same, over the agencies based there | `jurisdiction_page_cache`, nightly |
| `/graph`, Spending: "Government Contract Flows" | sums and ranks, contracts above 0 | `contract_agency_sector_rollup`, `contract_recipient_rollup`, Thu 14:00Z |
| `/graph`, Sankey | ranks the 5,000 largest contract rows, then sums | the table itself |
| `/graph`, Hierarchy, and the org chart on `/agencies` | sums contracts by agency | the table itself |
| `/graph`, "Agencies by Staffing" | sums each kind by agency | `agency_staffing_rollup`, Tue 00:05Z |
| `/graph`, Connections: contract edges, the edge sheet, node size, sunburst, cohorts, the CSV export | sums by agency and recipient; the sum also sets an edge's strength | `entity_connections`, the crawl's contracts arm |
| `/search`, the amount column and chip | prints the recipient's total, sortable | `entity_search_index`, daily 06:00Z |
| a recipient's industry label | ranks its industry codes by dollars; prints no amount | the rule tagger, daily |

**Any of these can be wrong by more than 10 %.** In the Fulls every awarding
agency's total is (70 of 70 for contracts, 36 of 36 for grants), as are 52,423
of 92,252 contract recipients and 35,963 of 53,751 grant recipients. The largest
awards are the most wrong, and most of these views rank by size.

**Checks.** No CHECK constraint on `financial_relationships`,
`entity_connections`, `financial_entities` or the rollups concerns an amount. A
zero or negative amount is accepted everywhere. Two readers would leave it out:
`refresh_contract_flow_rollups` (`fr.amount_cents > 0`) and the Sankey route
(`.gt("amount_cents", 0)`). So would two fallback functions,
`chord_contract_flows_full` and `treemap_recipients_by_contracts_full`.

**Two totals are wrong for a reason of their own**, not FIX-1298's:

- **The org chart** (`api/graph/hierarchy/route.ts:89`) asks for every contract
  row of up to 200 agencies in one request, and a request returns at most 1,000
  rows. The same query on the clone returned 1,000 of 3,277,322 rows: two
  agencies with money, $2.09B of $2,590B, and nothing for Defense. Not run on
  prod; the code and the cap are the same.
- **"Spending on record"** is the sum of ten groups out of the 100 largest
  awards, printed as if it were the agency's total
  (`institutions/[id]/page.tsx:414`).

**Three labels are also untrue:** "procurement contracts >$1M · current FY" (no
minimum applies, and rows go back to 1993 at least), "sized by FY
contract budget", and, on an agency with no rows, "syncs weekly from
USASpending.gov".

## 8. What would a repair rewrite?

Prod's planner counts: 4,333,440 contract rows, 662,704 grant rows, 16,163,513
rows in `financial_relationships`; 11,308,905 in `entity_connections`.

**Rows, for FY2026, scaled from question 5's hash sample.** The samples are
small; the ranges are 95 %.

| | awards the sample speaks for | amount would change | row would be added |
|---|---:|---:|---:|
| contracts | 4,402,147 | 176,000 (5.2 % of stored; 2.2–11.5 %) | 986,000 (22.4 %; 16.0–30.5 %) |
| grants | 175,697 | 82,000 (49.6 %; 40.8–58.4 %) | 8,000 (4.8 %; 2.2–10.1 %) |

Outside the sample are 789,771 contract and 178,013 grant awards changed since
our load or never stored, the `F` codes, and prod's awards whose last action
was before FY2026. How many of the last there are was not read.

**Measured rates**, cc-215 and cc-217, supervised, one connection:

| | minutes | rows read | sent | changed | sent a second |
|---|---:|---:|---:|---:|---:|
| contracts | 77.9 | 4,274,410 | 2,740,848 | 926,251 | 586 |
| assistance | about 66 | 6,384,581 | 1,635,404 | about 1.27M | about 410 |

**What follows any load:** the contracts arm of the crawl (424 s for 219,168
rows on 10-11, then the external arm, 1,176 s; the front door failed its check
during them), recipients' totals and staffing on Tuesday, the contract rollups
on Thursday, the page caches nightly, search daily, and the table's vacuum
(131 s and 235 s after October's two loads).

**Evenings.** The weekday nightly ended at 21:18Z on 12-25. The table's vacuum no
longer starts at 03:00Z: it is started on its dead rows, and it defers to a held
session (cc-503). That leaves about 21:30Z to 05:00Z. Sunday and
Monday nights belong to the FEC landing and its pass. So: Tuesday to Saturday,
from Tue 12-29 21:30Z on. No load of this size has run on a weekday evening.

## The three repairs, scored

No recommendation is made here. Right or wrong is judged by question 6.

All three first need the two faults the prompt did not know of: the listing
(question 2) and the `F` codes (question 4).

| | **R1: as it is** | **R2: the running total** | **R3: a row a transaction** |
|---|---|---|---|
| **is the amount then right?** | No. Prod matches USASpending on 0 of 20 | Grants: yes, within 0.03 % on all ten. Contracts: 6 of 10 exact, 7 within 0.1 %, one 4.7 % over, two at double | If every transaction is loaded: contracts within 0.6 % on five of five, grants within 3.4 % on seven of seven. With FY2026 alone the sum is one year's money, not the award's total |
| **can a delta alone keep it right?** | No | Grants: yes; the delta's total equals the Full's for 57,677 of 57,677. Contracts: for 98.8 %; 15,153 of 1,298,712 differ, by $23.6B in all | Grants: every transaction is there for 57,677 of 57,677 awards. Contracts: for 98.1 %. `D` can be applied exactly, by transaction key |
| **what an unbroken chain needs** | a run while each month's file is listed | the same | the same |
| **rows, first load** | contracts 2.18M rows pass the filter, grants 0.58M | FY2026: up to 5.04M contracts and 0.35M grants sent, one an award | FY2026: 5.27M contract and 0.47M grant transactions added, their award rows removed; about 5 GB with indexes at the clone's 886 bytes a row |
| **hours, first load** | about 2.1, and the gap stays | about 2.6 if every award is sent; less if equal rows are left out first | about 2.8 to add, if inserts keep the sent rate (unmeasured), plus the removal |
| **older years** | not repaired | each year's Full, for awards already stored: 19 years, two files each | the same files, and every transaction in them: millions of rows a year |
| **`D`** | not applied | tells us to re-read the award. If the deleted transaction was the latest, the total before it must come from another row | delete that transaction |
| **what readers must change** | nothing | sums and ranks: nothing. Labels: an amount becomes the award's total to date, so "current FY" and the agency page's year column no longer fit | every reader that prints or ranks single rows: the award list, the agency and jurisdiction pages, the Sankey. Every "contracts" or "txs" count. The unique key on the award id is replaced |
| **what is undone, and how** | nothing to undo | old amounts are overwritten; keep a copy of id, amount and date first, and write it back | delete by transaction key, put the kept award rows back |

**What a visitor is told meanwhile.** Nothing on the site says these figures are
partial. The pages that print or rank one that can be over 10 % wrong are all
those in question 7's table except the industry label. `/donors/[id]` prints
single awards, so it can be checked line by line against usaspending.gov.

## The repair, rehearsed on the clone (cc-497)

One award in sixteen by a hash of the key, and the 20 of question 6, from both
FY2026 Fulls and then both December deltas, through the loader's own entry point.
The first contracts run was killed on purpose at line 1,500,000 and resumed. The
clone was put back afterwards: 211,027 rows, equal by checksum.

**Are the amounts right?** 19 of the 20 audited awards are within 1 % of
USASpending's own record, read again that evening.

| award | clone before | prod today | after | theirs | taken from | within 1 % |
|---|---:|---:|---:|---:|---|---|
| `CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-` | $80,000,000 | $67,000,000 | $51,274,827,023 | $51,274,764,117 | running_total | yes |
| `CONT_AWD_DEAC0343SF00048_8900_-NONE-_-NONE-` | $14,000 | $15,545,576 | $37,009,975,424 | $18,009,881,071 | running_total | **no** |
| `CONT_AWD_DEAC3243AL00036_8900_-NONE-_-NONE-` | $236,000 | $49,773,754 | $35,295,925,219 | $35,295,925,219 | running_total | yes |
| `CONT_AWD_N0002417C2117_9700_-NONE-_-NONE-` | $153,784,050 | $2,644,813,959 | $32,165,933,631 | $32,341,314,343 | sum | yes |
| `CONT_AWD_N0002418C2130_9700_-NONE-_-NONE-` | $36,609,980 | $33,932,587 | $15,005,156,440 | $14,998,714,887 | sum | yes |
| `CONT_AWD_HT940216C0002_9700_-NONE-_-NONE-` | $14,851 | $519,140 | $23,484,451,360 | $23,484,451,360 | running_total | yes |
| `ASST_NON_4339DRPRP00000001_070` | $99,936 | $1,029,177 | $35,214,739,555 | $35,211,473,228 | running_total | yes |
| `ASST_NON_4340DRVIP00000001_070` | $1,098,496 | $76,450 | $21,303,168,117 | $21,298,380,756 | running_total | yes |
| `ASST_NON_4480DRNYP00000001_070` | $219,927 | $21,907 | $17,302,039,176 | $17,300,087,875 | running_total | yes |
| `ASST_NON_69A36522503700AMTDC_069` | $3,130,357,037 | $3,128,000,000 | $15,642,357,037 | $15,642,357,037 | running_total | yes |
| `ASST_NON_4482DRCAP00000001_070` | $2 | $86,259,478 | $14,757,470,642 | $14,757,470,642 | running_total | yes |
| `ASST_NON_4485DRTXP00000001_070` | $305,014 | $4,591,641 | $14,406,056,594 | $14,406,047,159 | running_total | yes |
| `CONT_AWD_N4008526F0391_9700_N4008526D0011_9700` | $110,000 | $110,000 | $95,772 | $95,772 | running_total | yes |
| `CONT_AWD_2031JW24F00111_2046_NNG15SC71B_8000` | - | $5,109 | $14,222 | $14,222 | running_total | yes |
| `CONT_AWD_47QSSC26P1SS8_4732_-NONE-_-NONE-` | $73 | $73 | $0 | $0 | running_total | yes |
| `CONT_AWD_HSCG8316JPP2002_7008_GS00P08BSD0560_4740` | $810,068 | $51,149 | $8,412,447 | $8,412,447 | running_total | yes |
| `ASST_NON_NC06900000123D_086` | - | $55,826 | $674,419 | $674,419 | running_total | yes |
| `ASST_NON_693JJ22430000Y001IA0035087_069` | $32,895 | $32,895 | $3,431,900 | $3,431,900 | running_total | yes |
| `ASST_NON_2237795_049` | $57,999 | $17,000 | $800,000 | $800,000 | running_total | yes |
| `ASST_NON_MO00100005625D_086` | $26,202 | $78,478 | $314,432 | $314,432 | running_total | yes |

The miss is the University of California's laboratory contract. The office reports
about double, and no December file holds the award's whole history, so nothing can
contradict it.

- **Every stored row equals the fold:** 335,706 contracts and 35,392 grants,
  checked by separate code. The first pass had 2 contracts wrong; the fault was
  fixed and both files of each category were run again.
- **The witness**, 100 awards of each kind: contracts 80 equal, 94 within 1 %, 2
  off by over 5 %; grants 84, 95 and 2. The limit is 5 of 100.
- **A second run of all four files** read 449,000 awards, added none and rewrote 18.

**The rule for contracts.** The sum is taken when the archive holds the award's
whole history and the running total is over 1 % away from it.

| what the file shows (December delta) | awards | FY2026 money missing from the delta |
|---|---:|---:|
| modification 0, one row, running total disagrees | 25,681 | 7,400 awards |
| modification 0 and two rows or more | 260,693, of which 224,157 are in the Full too | 507 awards, 0.2 % |

A modification 0 alone is therefore no proof; with a second row it is. On 60 awards
where the two figures disagree by over 1 %, read from USASpending's own record:

| | awards | sum nearer | sum's total error | running total's total error |
|---|---:|---:|---:|---:|
| 2 or more transaction-number series, 30 largest gaps | 27 | 27 | $1.1B | $117.6B |
| one series, 30 largest gaps | 3 | 2 | $4.2B | $3.4B |
| 2 or more series, by hash | 7 | 5 | $0.9B | $1.1B |
| one series, by hash | 23 | 12 | $0.01B | $0.03B |

- **Why the running total fails:** a contract can be booked under several
  transaction numbers, and each prints its own total. An F-15 contract
  (`FA862511C6600`) prints $4.76B; its real total is $31.74B. This was not known
  when the repair was chosen.
- **With one series it is close to a coin toss.** Most of the awards where the
  running total was right had a new transaction in USASpending's record since the
  file was made: Defense's actions are published 90 days late, and the office's
  figure already counts them. There the sum catches up with a later delta.
- **What no check reaches:** of the 500 largest contracts in the two December
  files, 135 ($613B) keep a running total that could not be checked. Of all
  contracts 309,440 do ($1,506B). Another 416 of them show two or more series; for
  those, adding up each series' last running total gives $99B against the $80B
  that is stored. That was not built.

**Measured** (the clone's walls are not prod's):

| | contracts | grants |
|---|---:|---:|
| fold, Full / delta | 166 s / 118 s | 59 s / 51 s |
| fold, peak memory | 559 MB | 506 MB |
| fold, peak disk beside the archive | 253 MB | 39 MB |
| rows sent, Full / delta | 313,987 / 23,629 | 31,236 / 5,022 |
| of them new | 126,520 / 20,537 | 11,781 / 1,235 |
| seconds to load, without the witness | about 260 | about 45 |
| write-ahead log | 6.3 GB | 2.7 GB |
| dead rows left in `financial_relationships` | about 240,000 | cleared by autovacuum |

The log is 18 KB a contract row, because one award in sixteen touches nearly as
many pages as all of them would. A whole load writes less for each row; how much
less was not measured.

**89 % of the contract rewrites change no amount** (168,610 of 188,651): the row
only gains `amount_basis` and `as_of`. That is decision B5's price.

**Other things the files showed:**
- `F009` is a new assistance code in neither list: 1,827 rows in the December
  delta. It is skipped and named in the run's metadata. What it means was not read.
- Awards we store that only deletions name: 1 contract ($128,773) and 1 grant
  ($7.5M) in the sixteenth.
- Agencies in the files that match none of ours, largest first, by running total in
  the FY2026 Fulls (`F` codes not included): Agency for International Development
  ($38.9B grants, $9.2B contracts), Corporation for National and Community Service
  ($2.2B, $0.2B), Smithsonian Institution ($2.1B contracts), Millennium Challenge
  Corporation ($1.1B, $0.5B), National Archives ($0.8B contracts), Election
  Assistance Commission ($0.7B grants). Their awards are not stored.

## The second rehearsal (cc-499)

What was built after the first one: a one-payment award that is right is left
alone; the largest contracts no file can check take USASpending's own total; every
overwritten row is kept in an undo file; the old API loader's rows can be deleted.
Then the same sixteenth and 20 awards again, with the 1,500 largest unchecked
contracts and the keyed rows of all 1,925 old numbers added, and one older year,
which no run had tried. The clone was put back by the undo script, and is equal by
checksum.

- **Every stored row equals its file's answer or the record's,** by separate code:
  170,998 contracts and 35,392 grants rewritten or added, 177,228 contracts left
  alone and right, 0 wrong.
- **All 20 audited awards are now within 1 % of USASpending's figure.** The
  University of California contract reads $18,009,881,071.
- **An award of one payment really is in one year's file only.** Of the 4,541,324 in
  the FY2026 Full, FY2025's Full names none.

| | cc-497 | cc-499 |
|---|---:|---:|
| contract rows sent | 337,616 | 171,792 |
| write-ahead log, contracts | 6.3 GB | 2.2 GB |
| seconds to load the contracts, without the questions to USASpending | about 260 | about 300 |
| grant rows sent / log | 36,258 / 2.7 GB | 36,258 / 0.5 GB |
| the older year: rows, log, seconds | not tried | 1,736 / 0.1 GB / about 100 |
| undo files | - | 7.8 MB for 209,786 rows |

The seconds did not fall with the rows: in a sixteenth, most of the time goes to
reading the folds. On prod it goes to writing.

**The largest contracts.** 900 were asked for and 899 answered, at one a second.

| | |
|---|---|
| the files' total for them | $906.0B |
| USASpending's own | $906.3B |
| off by over 5 % / over 25 % | 98 / 38 |
| the file too high | 28 contracts, $32.8B |
| the file too low | 70 contracts, $32.2B |

The two errors nearly cancel, which is why no total showed them. Three things this
does not mend:

- **Two old contracts, where USASpending's record is the wrong one.** Its total is the
  sum of the transactions it holds, and it seems to hold little from before late 1999:
  four contracts numbered 1943 to 1997 are dated October to December 1999 there.
  `N0002488C2055`, a Navy contract of 1988, reads $33.5M there and $4,248M in the
  file; `MSFC0198806DNAS836200`, NASA's Space Shuttle tank, reads -$2.0M and $3,453M.
  As built, both rows take the record's figure (since cc-503 they do not). The other six contracts of that age
  that differ are nearer: Livermore's and the F-22's are at twice the record, the
  known fault of the office's figure.
- **A contract whose printed total is far too small is not among the largest.**
  `HQ027610C0001` prints $125M, one of its two transaction numbers, and is worth
  $3,093M. 351 unchecked contracts ($6.9B as printed) show two numbers or more and
  rank below the first 1,000. Asking for those too would take 6 minutes (cc-503 does).
- **The rest:** 233,399 contracts ($1,504.6B) are unchecked in the December files; the
  1,000 largest hold $927.1B of it.

**The older year** (`--fy 2025 --only-stored`, contracts) read 5.8 million awards and
changed 1,736 rows of the rehearsal's. It ended `partial`: 2 of its 30 witness awards
were off by over 5 %, `HQ027610C0001` and a Defense contract whose newest actions are
not published yet. An older year may well end so on prod. Every line is loaded; the
next step can start.

**The old API loader's rows,** after the load, on the clone:

| class | rows | April's total | the keyed rows' |
|---|---:|---:|---:|
| twin: same number, same recipient, reached | 1,084 | $1,659.9B | $1,733.8B |
| the same, not reached by FY2025 or FY2026 | 21 | $11.8B | $0.2B |
| the number is another recipient's | 23 | $20.5B | |
| no keyed row | 797 | $483.9B | |

- **The load itself moves rows between the classes,** because it brings each award's
  recipient up to date. Of the 16 whose number only another recipient carried before
  it, 5 became twins (Sandia's $48.1B among them), and 12 others joined: their
  company has been renamed. So the read is run after step 1, not before.
- **12 of the 23 are the same contract under a new name:** one keyed row, and an amount
  near April's. They would count twice, $8.2B in all, and the delete does not take
  them, because the recipient differs.

```text
number              old row                                    April $M  keyed row                                    now $M
W52P1J10C0062       VECTRUS SYSTEMS LLC                         4,815.7  V2X SYSTEMS LLC                             4,814.5
HHSM500201700002C   NATIONAL GOVERNMENT SERVICES, INC.            505.3  WELLPOINT FEDERAL SOLUTIONS, INC.             505.3
47QFCA24F0033       VERTEX AEROSPACE LLC                          498.7  V2X AEROSPACE LLC                             674.2
DTFAWA10C00052      LOCKHEED MARTIN SERVICES, LLC                 491.5  LEIDOS INNOVATIONS GLOBAL, INC.               504.3
75FCMC20C0026       NATIONAL GOVERNMENT SERVICES, INC.            467.3  WELLPOINT FEDERAL SOLUTIONS, INC.             631.5
75FCMC22C0003       NATIONAL GOVERNMENT SERVICES, INC.            423.6  WELLPOINT FEDERAL SOLUTIONS, INC.             566.0
NNG11FC20C          LOCKHEED MARTIN INTEGRATED SYSTEMS, LLC       360.2  LOCKHEED MARTIN CORPORATION                   376.2
15DDHQ19C00000002   VERTEX AEROSPACE LLC                          223.1  V2X AEROSPACE LLC                             223.1
DOC50PAPT1200041    CARDINAL INTELLECTUAL PROPERTY INC.           193.4  CARDINAL GOVERNMENT SERVICES, INC.            191.9
140D0420F0343       MAXIMUS FEDERAL CONSULTING, LLC               106.3  MAXIMUS FEDERAL TECHNOLOGY SOLUTIONS, LLC     106.3
28321321C00060001   COGNOSANTE, LLC                                72.4  ACCENTURE FEDERAL SERVICES LLC                 76.8
68HERD21F0160       MAXIMUS FEDERAL CONSULTING, LLC                24.3  MAXIMUS FEDERAL TECHNOLOGY SOLUTIONS, LLC      26.2
```

- **The other 11 are other companies' contracts** that happen to share the number, and
  stay: `0059` and `0089` (KBR, $6,062.9M and $4,609.6M), `75A50123F61003`,
  `75F40121F19001`, `75FCMC18F0001`, `0002`, `DOCT0002`, `0005`, `0046`, `0032`, `0001`.
- **78 twins are over 25 % apart,** 64 of them because the award has grown since April.
  The delete needs each in one of its two lists. In $M, April's total and the keyed
  row's now:

```text
693KA821F00222       Harris Corporation                              6346.1    2366.7
HT940223C0001        HUMANA GOVERNMENT BUSINESS INC                  5980.1    9928.8
HT940223C0002        TRIWEST HEALTHCARE ALLIANCE CORP                5676.4    9558.7
N0002423C2305        BATH IRON WORKS CORPORATION                     5027.3    6855.5
36C10B22N0051EHRM    ORACLE HEALTH GOVERNMENT SERVICES, INC.         1148.7    2120.6
DTFAWA10C00080       The MITRE Corporation                           2411.1    1701.7
70B02C22C00000016    GENERAL ATOMICS AERONAUTICAL SYSTEMS, INC.       555.2    1039.9
47QFCA24F0020        SALIENT CRGT, INC.                               459.0     933.4
DJJODT8C0001         CORECIVIC, INC.                                 1032.9     566.8
47QFCA24F0037        BOOZ ALLEN HAMILTON INC                          496.3     898.3
47QFCA24F0043        HII MISSION TECHNOLOGIES CORP                    473.9     805.1
91990019C0051        Educational Testing Service                      436.2     125.5
70T04024C7672N001    TECHFLOW, INC.                                   512.7     822.5
47QFRA24F0005        CACI, INC. - FEDERAL                             713.4     983.1
47QFCA24F0002        PERATON INC.                                     651.0     914.4
70B04C24F00001129    CACI, INC. - FEDERAL                             469.0     718.1
693KA923F00076       PTSI MANAGED SERVICES INC                        506.4     736.3
19AQMM21F0326        ALUTIIQ ESSENTIAL SERVICES LLC                   272.6      44.5
47QFMA24F0014        CACI, INC. - FEDERAL                             414.2     639.6
36C10B22N0047EHRM    ORACLE HEALTH GOVERNMENT SERVICES, INC.          519.0     736.2
70T01022F7663N012    DELOITTE CONSULTING LLP                          331.9     133.1
140D0423F0882        GUIDEHOUSE INC.                                  403.1     600.3
75FCMC23F0010        SERCO INC                                        589.3     786.1
19AQMM24C0062        CGI FEDERAL INC.                                 324.1     495.0
19AQMM21F7091        DELOITTE CONSULTING LLP                          398.5     235.9
70SBUR23C00000009    AMENTUM SERVICES, INC.                           194.0     339.4
75A50124F61008       ADVANCED TECHNOLOGY INTERNATIONAL                418.7     563.7
80GSFC24CA001        LOCKHEED MARTIN CORPORATION                      363.4     506.7
36C10B21N0048EHRM    ORACLE HEALTH GOVERNMENT SERVICES, INC.          369.0     502.4
36C10D23N0010        INTERNATIONAL BUSINESS MACHINES CORPORATION      357.9     489.2
47QFCA23F0039        LEIDOS, INC.                                     275.5     404.3
693KA723F00002       RAYTHEON COMPANY                                 104.3     209.4
89233123CNA000308    NUCLEAR FUEL SERVICES INC                        185.7     288.1
70B04C24F00000739    LEIDOS, INC.                                     229.2     318.4
70B04C24F00000413    FOUR POINTS TECHNOLOGY, L.L.C.                   139.7     227.2
28321324FA0010214    FOUR POINTS TECHNOLOGY, L.L.C.                   150.4     234.8
6973GH23F01933       TEXTRON AVIATION INC                             132.0      57.0
86615121F00003       Ernst & Young LLP                                140.7      70.3
2032H524F00310       MINBURN TECHNOLOGY GROUP, LLC                    173.0     241.7
12319822F0019        DELOITTE CONSULTING LLP                          174.8     106.9
12314422F0069        LUMEN TECHNOLOGIES GOVERNMENT SOLUTIONS, INC     134.5     200.7
2032H523F00382       FOUR LLC                                         194.4     259.4
86615424C00013       SALIENT CRGT, INC.                                94.8     159.2
15JPSS24F00000331    MINDPOINT GROUP LLC                               90.3     153.9
HUDCPHI01077PHIT0001 HONEYWELL INC                                     55.1     109.8
12314424F0350        MICROSOFT CORPORATION                             58.5     107.3
15F06724F0001275     BOOZ ALLEN HAMILTON INC                           89.6     137.6
140D0423F0623        MAGELLAN FEDERAL, INC.                           111.7     153.7
12314423F0369        ENVIRONMENTAL SYSTEMS RESEARCH INSTITUTE, IN     111.0      76.2
1331L521F13350347    DELOITTE CONSULTING LLP                           78.8      45.1
1605C223C0029        HOME BUILDERS INSTITUTE                           86.5     119.3
15F06723F0001542     XPECT SOLUTIONS LLC                               57.2      88.6
1333BJ21F00280021    BOOZ ALLEN HAMILTON INC                           79.7     110.4
693KA821F00083       AT&T ENTERPRISES, LLC                             77.1     105.4
15F06722F0000818     VERIZON BUSINESS NETWORK SERVICES LLC             64.4      92.6
1605C424F00015       SERCO INC                                         49.6      73.5
1605C223C0026        UBC NATIONAL JOB CORPS TRAINING FUND INC          64.7      88.4
1305M224F0196        LYNKER CORPORATION                                37.4      58.9
86614124F00029       CAPITOL MANAGEMENT CONSULTING SERVICES, INC.      30.7      52.1
1605JE23C0001        EDUCATION & TRAINING RESOURCES LLC                58.5      79.0
86614124F00033       SP TECHNOLOGIES, LLC                              30.4      50.9
68HERC24F0515        S C & A INC                                       34.5      52.8
15F06722F0001536     KADIAK LLC                                        42.6      60.8
12314424F0376        AMAZON WEB SERVICES, INC                          36.4      54.0
12314422F0254        XEROX CORPORATION                                 30.5      47.5
15PTDE22F00000031    INSERSO CORPORATION                               45.3      61.8
68HE0423F0051        C M C, INC.                                       30.0      45.0
91990024F0014        T-REX SOLUTIONS LLC                               33.3      46.4
12760423F0176        DYNAMO TECHNOLOGIES, LLC                          33.3      45.6
86615524C00004       GUIDEHOUSE INC.                                   21.5       9.9
86615623C00018       HUNTON ANDREWS KURTH LLP                          29.8      40.6
28321321FDX030006    United Parcel Service, Inc.                       27.3      16.8
86615324C00012       REVERSE MARKET INSIGHT, INC.                      23.7      34.0
86615323F00007       PHOENIX OVERSIGHT GROUP LLC                       28.9      39.2
28321322FDX030142    FOUR POINTS TECHNOLOGY, L.L.C.                    17.4      24.7
28321324FDX030042    COLOSSAL CONTRACTING LLC                           9.0      13.4
86615323F00014       HARTWOOD-ARMEDIA JV LLC                           10.1      13.6
86615622C00007       ARLLUK TECHNOLOGY SOLUTIONS LLC                    8.1      11.6
```

- **The delete was not rehearsed on them** (cc-503 did). 1,901 of the 1,925 rows have their id in a
  `contract_award` edge, and cc-499's rule was to stop there. The edges are built
  whole again by each cycle of the ec-crawl unit. No other column of 139 tables holds
  one. The delete and its revert ran on planted rows, rolled back.

## The last changes before the load (cc-503)

**A record that is plainly short is refused.** Where USASpending's record is under a
tenth of the files' figure the running total stands. Of cc-499's 899 answers, those
under half of the file's figure:

| contract | files | record | share | USASpending holds |
|---|---:|---:|---:|---|
| `MSFC0198806DNAS836200` | $3,452.8M | -$2.0M | below 0 | 6 transactions from 2004 on: short |
| `N0002488C2055` | $4,248.2M | $33.5M | 0.8 % | 38, of a contract of 1988: short |
| `CONT_IDV_80LARC23DA003` | $467.9M | $17.1M | 3.7 % | 4, all since 2026-11-09: short |
| `CONT_IDV_80JSC021DA020` | $238.4M | $15.5M | 6.5 % | 4, all since 2026-11-09: short |
| `H9240824C6972` | $207.1M | $42.0M | 20 % | 36 up to 2025-03; the file's line is of 2024-02: right |
| `BA02` under `W91QUZ11D0017` | $212.6M | $63.0M | 30 % | 40; the file's figure is over the ceiling of $104.4M: right |
| `FA852616F0007` | $351.2M | $130.2M | 37 % | 10; the file's figure is about the ceiling, $347.4M: probably right |
| `HT003826FE013` | $261.1M | $97.0M | 37 % | its one transaction, $97.0M: right |
| `DEAC0343SF00048` | $37,010.0M | $18,009.9M | 49 % | the office's doubled total: right |
| `F3365791C0006` | $7,412.7M | $3,693.5M | 50 % | the same: right |

Nothing lies between 7 and 20 %, so a tenth parts the two kinds. The two NASA vehicles
were not known before: USASpending had just made their records again and holds nothing
older than a month. Their rows keep the office's figure too.

**A contract booked under two numbers is asked for.** 359 unchecked contracts of ours
($7.0B as printed) show two transaction numbers or more and rank below the 1,000
largest; 8 of them only when both files are read together. Asked on 12-26 they
read $20.5B: 311 of the 356 taken were over 5 % too low, 2 too high. The Missile Defense
Agency's `HQ027610C0001` goes from $125M to $3,093M. Three more old contracts among
them were refused by the tenth.

**The old rows go by rule** (`scripts/fix1298-old-rows-check.mjs`), no longer by the
lists above. On the clone, on the real rows, in two passes with a sitting between:

| | rows | April's total |
|---|---:|---:|
| go: a twin within 25 % | 1,120 | $1,729.6B |
| go: over 25 % apart, and USASpending agrees with the keyed row | 75 | $57.4B |
| go: a new company name, cc-499's twelve | 12 | $8.2B |
| wait for Craig's yes: a new company name nobody had looked at | 2 | $0.3B |
| stay: over 25 % apart, and USASpending does not agree yet | 3 | $0.7B |
| stay: the load did not reach the keyed row | 75 | $33.3B |
| stay: the number is other awards' | 13 | $20.4B |
| stay: no keyed row | 625 | $326.3B |

- **1,207 of 1,925 go, $1,795.2B,** in 0.7 and 0.3 seconds. That is more than the 1,084
  above, because this rehearsal added every award of an old number that the files hold,
  as the load on prod will.
- **The two that wait:** `36C10B19N10150045`, Booz Allen Hamilton then, Liberty IT
  Solutions now, $320.4M; and `91003118F0036`, Tantus Technologies then, Sikich Federal
  now, $29.0M. April's amount, the keyed row and USASpending are equal to the dollar.
- **The three that stay** (`47QFCA24F0037`, `693KA723F00002`, `693KA821F00083`): USASpending
  shows 6 to 19 % more than the December files do. They count twice until a later delta
  brings their keyed row nearer; then the check takes them.
- **In the middle of a load** thirteen pairs stayed in the first pass, most of them because
  the delta had not yet corrected their keyed row. The second pass took ten.
- **The edges.** 751 contract edges held a deleted id. The contracts arm, run once, took
  185 s, and none did.

**The read of the old rows had to change.** It scanned the whole index of award keys,
twice. On the clone that is 7 s warm and 115 s cold. Right after a load it would be far
longer, because most of the table's pages are then not marked visible and each of the
keys is looked up in the table. It now asks for each number's own keys: 0.3 s, the same
1,931 lines. The ranges lean on how the database orders text, so
`scripts/fix1298-old-rows-prove.sql` shows on prod, before the load, that both ways find
the same rows.

**Three sittings in place of one run,** on the clone, for the 4,243 awards these numbers and
the 359 name: the first stopped by the clock in the middle of the questions, the second in
the middle of the Full, the third went to the end. One undo file; 637 questions, none
asked twice; 3,918 rows equal to their answer by separate code, 0 wrong. A sitting starts
in 7 to 32 s, nearly all of it USASpending's file list. The first reads the folds for 48 s
more, the one that reaches the delta 16 s.

## The first load on prod

**How it is undone.** Each sitting keeps what it overwrites in one file a run,
`~/civitics-undo/usaspending/` on the machine that runs it, under 100 MB for step 1.
`scripts/usaspending-undo.mjs` puts it back (OPERATIONS §The USASpending loader), about
1.5 hours on prod for step 1. The old rows come back first, with
`scripts/fix1298-old-rows-revert.sql`; the order is not needed, only tidier.

**Sizes.** Step 1 rewrites or adds about 2.0 million rows (1.7 to 2.7). A row costs
2.8 ms (1.9 to 4.9), from October's two prod runs: 1.6 hours. The questions are 1,359, at
1.4 s each on 12-26: 32 minutes. With the rests, the reads and each sitting's start,
about 3 hours (2 to 4.5), so three or four sittings of 55 minutes (two to five).

**The evening of step 1,** in PST. It is open until 21:00: whatever starts by itself before
05:00Z either does not write these tables or defers to a held session.

| from | what | Craig |
|---|---|---|
| 15:00 | the proof on the award keys; the hold, to 21:15 | says go |
| 15:15 | sitting 1: the questions, then the first rows | |
| 16:15 | the front door's census, 1 minute; sitting 2, and so on | only if the census fails |
| about 18:30 (17:15 to 20:00) | the last sitting ends; the read and the check of the old rows, 3 minutes | |
| + 5 minutes | the delete | says yes: to the delete, and to any new name |
| + 15 minutes | the second hold: 3 times the minutes loaded, 12 hours at most | done |
| overnight | the hold ends, at about 04:00 to 08:00; the dispatcher starts one unit at a time: the table's vacuum, the crawl's contract edges, the late daily refreshes | |

- **Which evening:** Wednesday first. `contract-flow-rollups-refresh` is due Thursday at
  14:00Z, so the graph's Spending view reads the new totals the next morning, once each.
  Thursday and Friday evenings are quiet too, but that view then waits a week. Tuesday
  evening puts Wednesday's weekly units under the hold. Not Saturday to Monday: the weekly
  nightly, the FEC landing and their own holds.
- **How it is stopped:** by not starting the next sitting. The rows that are in stay in,
  and the same command goes on another evening from its line. The old rows are deleted
  for what was reached; the check and the delete run again after the next one.
- **The folds are made already** and lie in `~/civitics-undo/folds/`, 151 MB; copy them to
  the temp folder's `usaspending-bulk/` first (since cc-516: a sweep deleted the ones there).
  Without them sitting 1 downloads 2.4 GB and folds for 5 minutes. They count for as long
  as USASpending lists the same two files; when a new delta comes the run starts over.

| step | evening | command (`:prod`) | hours | repairs | left after it |
|---|---|---|---:|---|---|
| 1 | 1 | `--category contracts --force --max-minutes 55 --breather-s 20`, again and again | about 3 (2 to 4.5) | every contract with an action in FY2026, and those changed since 11-10 | contracts 7.8 % |
| 1b | 1 | the old rows: read, check, delete | 0.2 | the double count, about $1,800B | the same |
| 2 | 2 | `--category assistance --force --max-minutes 55` | 0.7 | grants the same way, and about 200,000 new ones under the `F` codes | grants 37.8 % |
| 3 | 2 | `--fy 2025 --only-stored --records 300`, both | 1.0 | awards last paid in FY2025 | 3.1 % / 23.8 % |
| 4 | 2 | `--fy 2024 --only-stored --records 300`, both | 1.0 | FY2024 | 1.9 % / 12.7 % |
| 5 | 3 | `--fy 2023`, then `2022`, both | 2.0 | FY2023 and FY2022 | 1.0 % / 3.4 % |
| 6 | 3 on | `--fy 2021` back to `2007`, both | about 13 | the rest | under 0.1 % |

"Left" is the share of stored rows no step has reached, on the clone. Every evening has
its two holds.

- **Older years** ask for up to 600 split contracts as well. FY2025's Full shows 359 that
  no FY2026 file does, $30.7B as printed. Each year is a download of 1.5 to 2 GB, 23
  minutes on this line on 12-26, which can be done the same day: put it in the temp
  folder's `usaspending-bulk/` under its own name, and the run takes it.
- **After an older year** the old rows' read and check run again: a keyed row it reached
  may have a twin that stayed.
- **The December archives:** the two contracts zips are in `~/civitics-undo/archives/`. The
  two assistance zips are gone from cc-493's scratch folder (cc-516), so step 2 downloads
  1.85 GB first.
- **Order.** Newest year first: a newer year's file holds the later answer, and an older
  one never overwrites it.
- **What can wait:** steps 5 and 6. Steps 1 to 4 reach all but 1.9 % of contracts and
  12.7 % of grants.
- **FY2027 has no Full.** An action signed since 10-01 and last changed before 11-10 is
  in no listed file. An award with one shows its total before that action until the
  next delta that names it, and an award signed in that window is missing. When the
  Full is out: `--fy 2027`, without `--only-stored`.
- **When step 2 is done:** `AWARD_AMOUNTS_PARTIAL` (cc-498) can go to `false`, if Craig
  accepts what is still left; otherwise after step 4.

## How this was checked

- Every total in question 4 was computed twice from the kept per-award lines, by
  a Node script and by a separate Python one: 16 totals a file, all equal.
- Question 7 was read in the tree. A sub-agent did the sweep; the base readers,
  the SQL and the two totals above were then re-read by hand.
- The scripts and files are in the session's temp folder, not in the repo.

## Appendix: question 5's sample, whole

`neither*` means prod equals a different FY2026 transaction of that award.

```text
set      type      stored       stored date  (b)                     (c)                    verdict   award key
largest  contract        67,000,000.00  2018-09-26      51,274,827,023.03        80,000,000.00  neither  CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-
largest  contract        15,545,575.68  2006-02-10      37,009,975,424.27         1,294,859.00  neither  CONT_AWD_DEAC0343SF00048_8900_-NONE-_-NONE-
largest  contract        49,773,754.00  1993-06-07      35,295,925,219.18           236,000.00  neither  CONT_AWD_DEAC3243AL00036_8900_-NONE-_-NONE-
largest  contract     2,644,813,959.00  2024-11-20      33,867,538,652.00        99,630,035.00  neither  CONT_AWD_N0002417C2117_9700_-NONE-_-NONE-
largest  contract        33,932,587.42  2024-09-26      30,762,510,255.05       159,740,000.00  neither  CONT_AWD_N0002418C2130_9700_-NONE-_-NONE-
largest  contract           519,140.00  2017-12-28      23,484,451,360.07            14,851.00  neither  CONT_AWD_HT940216C0002_9700_-NONE-_-NONE-
largest  contract         3,199,532.00  2024-09-23      14,709,720,525.04           275,000.00  neither  CONT_AWD_N0002416C2116_9700_-NONE-_-NONE-
largest  contract           844,000.00  2026-03-25      14,681,517,781.68       323,815,000.00  neither* CONT_AWD_FA821920C0006_9700_-NONE-_-NONE-
largest  contract         3,210,837.31  2022-12-22      11,993,062,476.48           265,088.00  neither  CONT_AWD_HT940223C0001_9700_-NONE-_-NONE-
largest  contract            76,358.00  2024-11-27      11,567,102,922.60           300,000.00  neither  CONT_AWD_HT940223C0002_9700_-NONE-_-NONE-
largest  contract       340,940,179.00  2019-07-19      10,562,019,541.20       385,501,244.00  neither  CONT_AWD_HQ014717C0032_9700_-NONE-_-NONE-
largest  contract         1,551,352.00  2014-01-24      10,560,504,771.54           600,000.00  neither  CONT_AWD_DEAC2708RV14800_8900_-NONE-_-NONE-
largest  contract     1,324,960,459.00  2026-05-06       8,717,470,813.83     1,324,960,459.00  c        CONT_AWD_N0002423C2307_9700_-NONE-_-NONE-
largest  contract         5,122,598.00  2023-01-31       8,505,199,605.01         3,000,000.00  neither  CONT_AWD_N0001918C1037_9700_-NONE-_-NONE-
largest  contract        24,087,527.40  2023-11-30       8,414,690,724.25       235,428,244.00  neither  CONT_AWD_FA880219C0001_9700_-NONE-_-NONE-
largest  contract       253,520,000.00  2026-03-31       7,635,893,819.81         8,700,039.00  neither* CONT_AWD_FA868224CB001_9700_-NONE-_-NONE-
largest  contract           291,213.00  2025-06-17       7,135,370,532.89            30,371.00  neither  CONT_AWD_N0002423C2305_9700_-NONE-_-NONE-
largest  contract           600,000.00  2024-08-30       6,962,254,342.74           391,179.00  neither  CONT_AWD_N0002418C2307_9700_-NONE-_-NONE-
largest  contract           209,000.00  2018-10-31       6,626,786,800.69         5,327,795.00  neither  CONT_AWD_N0002408C2110_9700_-NONE-_-NONE-
largest  contract         3,000,000.00  2026-04-10       6,380,301,953.24           600,000.00  neither* CONT_AWD_FA863418C2701_9700_-NONE-_-NONE-
largest  contract     3,025,924,314.00  2026-05-27       5,860,476,897.03     3,025,924,314.00  c        CONT_AWD_N0001924C0025_9700_-NONE-_-NONE-
largest  contract       400,000,000.00  2025-11-24       5,733,961,754.73        34,500,000.00  neither* CONT_AWD_HQ085621C0001_9700_-NONE-_-NONE-
largest  contract       650,746,530.00  2022-03-31       5,665,942,206.88           241,628.00  neither  CONT_AWD_N0002422C5500_9700_-NONE-_-NONE-
largest  contract         1,003,405.00  2025-08-01       5,506,656,016.86             4,902.00  neither  CONT_AWD_N0002418C2305_9700_-NONE-_-NONE-
largest  contract        10,160,509.00  2017-07-28       5,379,341,886.12         2,000,000.00  neither  CONT_AWD_N0001913C9999_9700_-NONE-_-NONE-
hash     contract               361.10  2026-01-13                 361.10               361.10  b and c  CONT_AWD_SPE2DV26FVKX9_9700_SPE2DV17D2016_9700
hash     contract            50,052.60  2026-05-14              50,052.60            50,052.60  b and c  CONT_AWD_SPE2D826F30TH_9700_SPE2DX22D0029_9700
hash     contract                51.50  2026-02-17                  51.50                51.50  b and c  CONT_AWD_SPE2D326F6083_9700_SPE2D018D0002_9700
hash     contract           110,000.00  2026-01-30              95,772.35           110,000.00  c        CONT_AWD_N4008526F0391_9700_N4008526D0011_9700
hash     contract               618.93  2026-02-24                 618.93               618.93  b and c  CONT_AWD_SPE3SU26F9HF5_9700_SPE30023DS401_9700
hash     contract               227.31  2026-02-04                 227.31               227.31  b and c  CONT_AWD_SPE3SU26F83BC_9700_SPE30025DSA88_9700
hash     contract               209.45  2026-03-25                 209.45               209.45  b and c  CONT_AWD_SPE3SU26FCBSK_9700_SPE30021DS369_9700
hash     contract            64,980.00  2026-07-29              64,980.00            64,980.00  b and c  CONT_AWD_140P1526P0073_1443_-NONE-_-NONE-
hash     contract             3,787.56  2025-11-17               3,787.56             3,787.56  b and c  CONT_AWD_SPE2DR26FCP6F_9700_SPE2DR25D1100_9700
hash     contract                    -  -                          293.62               293.62  absent   CONT_AWD_SPE2DM26FW0BP_9700_SPE2DM20D0703_9700
hash     contract            26,826.40  2025-12-09              26,826.40            26,826.40  b and c  CONT_AWD_SPE7LX26F001P_9700_SPE7LX19D0029_9700
hash     contract               525.34  2025-10-08                 525.34               525.34  b and c  CONT_AWD_SPE3SU26F0N93_9700_SPE30023DSA05_9700
hash     contract               378.54  2026-05-29                 378.54               378.54  b and c  CONT_AWD_SPE2DM26FAWYA_9700_SPE2DM20D6005_9700
hash     contract                    -  -                          619.05               619.05  absent   CONT_AWD_SPE2D626F9WN5_9700_SPE2DE22D0014_9700
hash     contract             1,884.66  2026-07-29               1,884.66             1,884.66  b and c  CONT_AWD_47QSSC26FBALG_4732_GS28FW0002_4730
hash     contract                    -  -                          443.88               443.88  absent   CONT_AWD_SPE30026F1C2G_9700_SPE30025DPA03_9700
hash     contract             7,867.72  2026-01-12               7,867.72             7,867.72  b and c  CONT_AWD_SPE2DV26FTNLM_9700_SPE2DV17D0200_9700
hash     contract                    -  -                          137.60               137.60  absent   CONT_AWD_SPE30026F270V_9700_SPE30022D3335_9700
hash     contract                    -  -                        3,082.74             3,082.74  absent   CONT_AWD_SPE60726FEAZW_9700_SPE60726D0072_9700
hash     contract                    -  -                          268.08               268.08  absent   CONT_AWD_SPE8ES26F44LQ_9700_SPE8ES24D0005_9700
hash     contract                    -  -                          777.66               777.66  absent   CONT_AWD_SPE60726FEEFL_9700_SPE60723D0046_9700
hash     contract               470.48  2026-01-15                 470.48               470.48  b and c  CONT_AWD_SPE3SU26F6Q1D_9700_SPE30024DS423_9700
hash     contract                    -  -                          361.66               361.66  absent   CONT_AWD_SPE8ES26F45KP_9700_SPE8ES24D0005_9700
hash     contract                    -  -                      926,059.09           926,059.09  absent   CONT_AWD_HS002125PE008_9700_-NONE-_-NONE-
hash     contract                    -  -                        2,675.20             2,675.20  absent   CONT_AWD_SPE2DM26FYGYE_9700_SPE2DM20D1012_9700
hash     contract                25.87  2026-07-16                  25.87                25.87  b and c  CONT_AWD_47QSSC26FAP89_4732_47QSHA23D0011_4732
hash     contract               384.13  2025-10-27                 384.13               384.13  b and c  CONT_AWD_SPE3SU26F22ML_9700_SPE30025DSA57_9700
hash     contract                28.20  2025-12-10                  28.20                28.20  b and c  CONT_AWD_47QSCC26F0M18_4732_47QSCC21A0001_4732
hash     contract                48.25  2026-01-23                  48.25                48.25  b and c  CONT_AWD_47QSCC26F1HK8_4732_47QSCC20D0010_4732
hash     contract                    -  -                          316.53               316.53  absent   CONT_AWD_SPE60726FE79S_9700_SPE60723D0086_9700
hash     contract               319.86  2025-10-08                 319.86               319.86  b and c  CONT_AWD_SPE3SU26F0L3E_9700_SPE30023DS404_9700
hash     contract                    -  -                        2,189.27             2,189.27  absent   CONT_AWD_SPE7LX26F80F5_9700_SPE7M117D0001_9700
hash     contract               368.36  2026-07-27                 368.36               368.36  b and c  CONT_AWD_47QSCC26F5QQH_4732_47QSCC26A0001_4732
hash     contract             2,062.90  2025-10-28               2,062.90             2,062.90  b and c  CONT_AWD_SPE4A626P3807_9700_-NONE-_-NONE-
hash     contract               144.35  2026-04-03                 144.35               144.35  b and c  CONT_AWD_SPE2DM26FD5VH_9700_SPE2DM20D4009_9700
hash     contract            11,677.58  2025-11-05              11,677.58            11,677.58  b and c  CONT_AWD_SPE2DR26F3NKN_9700_SPE2DR25D2104_9700
hash     contract                 6.80  2026-08-13                   6.80                 6.80  b and c  CONT_AWD_47QSSC26FC5WL_4732_47QSSC26A0001_4732
hash     contract                84.00  2026-01-21                  84.00                84.00  b and c  CONT_AWD_SPE7L126V4736_9700_-NONE-_-NONE-
hash     contract               805.74  2026-02-12                 805.74               805.74  b and c  CONT_AWD_SPE2DV26F5XN6_9700_SPE2DV17D1046_9700
hash     contract               135.39  2026-03-31                 135.39               135.39  b and c  CONT_AWD_47QSSC26F638E_4732_GS03FGA010_4732
hash     contract             6,010.19  2026-02-17               6,010.19             6,010.19  b and c  CONT_AWD_SPE7M426F0596_9700_SPE4A124G0002_9700
hash     contract             5,108.89  2026-08-20              14,222.24             5,108.89  c        CONT_AWD_2031JW24F00111_2046_NNG15SC71B_8000
hash     contract               665.80  2026-07-14                 665.80               665.80  b and c  CONT_AWD_47QSSC26FAJ28_4732_GS03FGA010_4732
hash     contract               129.54  2026-06-05                 129.54               129.54  b and c  CONT_AWD_47QSSC26F93WY_4732_GS03FGA010_4732
hash     contract             9,000.00  2026-03-20               9,000.00             9,000.00  b and c  CONT_AWD_47PE5426F0118_4740_47PF0022A0011_4740
hash     contract                    -  -                            2.04                 2.04  absent   CONT_AWD_SPE8ES26F15LG_9700_SPE8ES24D0005_9700
hash     contract               457.90  2026-01-15                 457.90               457.90  b and c  CONT_AWD_SPE3SU26F6R20_9700_SPE30023DS401_9700
hash     contract               197.36  2025-11-19                 197.36               197.36  b and c  CONT_AWD_SPE2DR26FD956_9700_SPE2DR25D1103_9700
hash     contract                    -  -                          133.56               133.56  absent   CONT_AWD_47QSCC26F73FS_4732_47QSCC26D0001_4732
hash     contract               694.24  2025-11-22                 694.24               694.24  b and c  CONT_AWD_SPE60726FABLA_9700_SPE60723D0106_9700
hash     contract             2,374.24  2026-05-18               2,374.24             2,374.24  b and c  CONT_AWD_SPE4A626FZ8AU_9700_SPE4AX16D9008_9700
hash     contract               236.68  2025-10-09                 236.68               236.68  b and c  CONT_AWD_SPE3SU26F0RAT_9700_SPE30025DSB02_9700
hash     contract               315.21  2026-02-05                 315.21               315.21  b and c  CONT_AWD_SPE3SU26F87P5_9700_SPE30023DS406_9700
hash     contract               422.53  2026-03-30                 422.53               422.53  b and c  CONT_AWD_SPE3SU26FCK57_9700_SPE30025DS438_9700
hash     contract                73.33  2026-05-29                   0.00                73.33  c        CONT_AWD_47QSSC26P1SS8_4732_-NONE-_-NONE-
hash     contract                    -  -                           19.56                19.56  absent   CONT_AWD_SPE7MX26F9953_9700_SPE7MX21D0016_9700
hash     contract             3,183.20  2026-01-27               3,183.20             3,183.20  b and c  CONT_AWD_SPE2DV26FYYKY_9700_SPE2DV17D0250_9700
hash     contract             2,641.64  2026-08-20               2,641.64             2,641.64  b and c  CONT_AWD_47QSCC26F6D0C_4732_47QSCC26A0001_4732
hash     contract             1,115.53  2025-12-03               1,115.53             1,115.53  b and c  CONT_AWD_SPE3SU26F4MTJ_9700_SPE30024DS421_9700
hash     contract               154.00  2026-05-22                 154.00               154.00  b and c  CONT_AWD_SPE3SU26FFNQ2_9700_SPE30025DSA57_9700
hash     contract               498.84  2026-01-02                 498.84               498.84  b and c  CONT_AWD_SPE3SU26F5RFU_9700_SPE30025DSA88_9700
hash     contract               453.02  2025-10-14                 453.02               453.02  b and c  CONT_AWD_SPE3SU26F12JQ_9700_SPE30023DS401_9700
hash     contract            55,182.20  2025-12-07              55,182.20            55,182.20  b and c  CONT_AWD_36C24626P0182_3600_-NONE-_-NONE-
hash     contract               718.58  2026-01-05                 718.58               718.58  b and c  CONT_AWD_SPE2DM26FZFQ8_9700_SPE2DM20D6005_9700
hash     contract               346.20  2025-12-08                 346.20               346.20  b and c  CONT_AWD_SPE3SU26F4W1T_9700_SPE30022DSA19_9700
hash     contract                    -  -                       24,276.91            24,276.91  absent   CONT_AWD_SPE2DR26F7GW4_9700_SPE2DR25D3504_9700
hash     contract               605.50  2026-07-16                 605.50               605.50  b and c  CONT_AWD_47QSWA26P15S8_4732_-NONE-_-NONE-
hash     contract                    -  -                          371.25               371.25  absent   CONT_AWD_SPE2D626F2VP0_9700_SPE2DE22DA001_9700
hash     contract            51,149.00  2021-07-15           8,412,446.84            57,594.00  neither  CONT_AWD_HSCG8316JPP2002_7008_GS00P08BSD0560_4740
hash     contract               500.00  2025-12-19                 500.00               500.00  b and c  CONT_AWD_HQ085926FG285_9700_HQ085926DG385_9700
hash     contract                    -  -                          274.60               274.60  absent   CONT_AWD_SPE2DM26FU6FG_9700_SPE2DM20D0702_9700
hash     contract                    -  -                          393.12               393.12  absent   CONT_AWD_SPE4A626FCWCA_9700_SPE4AX16D9008_9700
hash     contract                    -  -                        3,961.60             3,961.60  absent   CONT_AWD_SPE2DM26FAQZN_9700_SPE2DM20D6005_9700
hash     contract               161.79  2025-10-24                 161.79               161.79  b and c  CONT_AWD_SPE2DM26FDF35_9700_SPE2DM20D2032_9700
hash     contract                    -  -                        2,761.20             2,761.20  absent   CONT_AWD_SPE30026F2BE7_9700_SPE30022D3341_9700
hash     contract                    -  -                        6,120.64             6,120.64  absent   CONT_AWD_SPE2DR26FX4PN_9700_SPE2DR25D7062_9700
hash     contract               112.91  2025-12-30                 112.91               112.91  b and c  CONT_AWD_47QSSC26P0J60_4732_-NONE-_-NONE-
hash     contract             1,567.32  2026-05-27               1,567.32             1,567.32  b and c  CONT_AWD_SPE60726FDY5E_9700_SPE60726D0036_9700
hash     contract               726.24  2026-01-15                 726.24               726.24  b and c  CONT_AWD_SPE2DM26FTUKC_9700_SPE2DM20D3507_9700
hash     contract               146.25  2025-11-03                 146.25               146.25  b and c  CONT_AWD_SPE4A626FZ845_9700_SPE4AX16D9008_9700
hash     contract                    -  -                       48,760.65            48,760.65  absent   CONT_AWD_SPE8EL26FJ7K9_9700_SPE8EJ21D0025_9700
hash     contract                26.94  2026-05-07                  26.94                26.94  b and c  CONT_AWD_47QSCC26F45ZT_4732_47QSCC25D0003_4732
hash     contract               170.94  2026-02-25                 170.94               170.94  b and c  CONT_AWD_SPE2DM26FA0BL_9700_SPE2DM20D2004_9700
hash     contract                    -  -                        2,633.16             2,633.16  absent   CONT_AWD_SPE2DM26FQCL3_9700_SPE2DM20D9007_9700
hash     contract                    -  -                            3.42                 3.42  absent   CONT_AWD_SPE7LX26F66U6_9700_SPE7M117D0001_9700
hash     contract                    -  -                          378.05               378.05  absent   CONT_AWD_SPE3SU26FG438_9700_SPE30025DS780_9700
hash     contract               296.08  2026-02-02                 296.08               296.08  b and c  CONT_AWD_SPE3SU26F7VVL_9700_SPE30025DS438_9700
hash     contract             1,440.00  2026-02-20               1,440.00             1,440.00  b and c  CONT_AWD_SPE4A626V8832_9700_-NONE-_-NONE-
hash     contract             5,325.62  2025-12-15               5,325.62             5,325.62  b and c  CONT_AWD_SPE2DR26F9Q0P_9700_SPE2DR25D3020_9700
hash     contract               262.10  2025-11-21                 262.10               262.10  b and c  CONT_AWD_SPE3SU26F47V1_9700_SPE30022DS753_9700
hash     contract               720.00  2025-12-10                 720.00               720.00  b and c  CONT_AWD_SPEFA526P0111_9700_-NONE-_-NONE-
hash     contract                    -  -                       92,429.09            92,429.09  absent   CONT_AWD_SPE7L126P8268_9700_-NONE-_-NONE-
hash     contract                38.86  2026-04-16                  38.86                38.86  b and c  CONT_AWD_SPE2DR26FAYJE_9700_SPE2DR25D6028_9700
hash     contract            15,471.08  2026-02-19              15,471.08            15,471.08  b and c  CONT_AWD_SPE60726FBPDN_9700_SPE60723D0019_9700
hash     contract               108.24  2026-03-06                 108.24               108.24  b and c  CONT_AWD_SPE2D626F92UN_9700_SPE2DF25D0001_9700
hash     contract             1,089.00  2026-02-26               1,089.00             1,089.00  b and c  CONT_AWD_SPE2D826F0FZ8_9700_SPE2DX22D0030_9700
hash     contract               316.05  2026-03-06                 316.05               316.05  b and c  CONT_AWD_SPE3SU26FB9TB_9700_SPE30023DS406_9700
hash     contract               871.76  2026-02-18                 871.76               871.76  b and c  CONT_AWD_47QSCC26F23V5_4732_47QSCC24D000H_4732
hash     contract                20.00  2026-04-13                  20.00                20.00  b and c  CONT_AWD_47QSWA26P0PGM_4732_-NONE-_-NONE-
hash     contract            69,534.05  2026-06-27              69,534.05            69,534.05  b and c  CONT_AWD_12024B26M0199_12C2_12024B25T7046_12C2
hash     contract               796.37  2025-11-12                 796.37               796.37  b and c  CONT_AWD_SPE3SU26F3M9F_9700_SPE30025DSA50_9700
hash     contract               109.54  2026-05-19                 109.54               109.54  b and c  CONT_AWD_SPE2D626F7R7D_9700_SPE2DF26D0001_9700
hash     contract                11.55  2026-01-12                  11.55                11.55  b and c  CONT_AWD_SPE7L126FA6X5_9700_SPE7LX22D0068_9700
hash     contract            37,714.00  2026-02-19              37,714.00            37,714.00  b and c  CONT_AWD_47QMCA26F11HB_4732_47QMCA22D000N_4732
hash     contract               161.46  2026-03-09                 161.46               161.46  b and c  CONT_AWD_SPE3SU26FBC23_9700_SPE30026DS785_9700
hash     contract               722.86  2026-02-04                 722.86               722.86  b and c  CONT_AWD_SPE2DR26F48AP_9700_SPE2DR25D2101_9700
hash     contract                74.28  2026-01-12                  74.28                74.28  b and c  CONT_AWD_47QSSC26F2NYK_4732_47QSWA22D0009_4732
hash     contract               109.88  2026-01-07                 109.88               109.88  b and c  CONT_AWD_47QSSC26F2G3V_4732_47QSWA22D0009_4732
hash     contract               223.20  2025-12-15                 223.20               223.20  b and c  CONT_AWD_SPE30026FXVY9_9700_SPE30025DA073_9700
hash     contract                    -  -                        6,227.57             6,227.57  absent   CONT_AWD_SPE2DR26F7N7L_9700_SPE2DR25D3013_9700
hash     contract           890,695.44  2026-05-18             890,695.44           890,695.44  b and c  CONT_AWD_1202SA26M0519_12C2_1202SA23T9102_12C2
hash     contract           126,092.61  2026-03-04             126,092.61           126,092.61  b and c  CONT_AWD_SPE8EL26FH0S7_9700_SPE8EJ21D0023_9700
hash     contract            39,530.08  2026-01-15             118,590.24            39,530.08  c        CONT_AWD_W912PM24P0032_9700_-NONE-_-NONE-
hash     contract            22,800.00  2025-12-18              22,800.00            22,800.00  b and c  CONT_AWD_70Z08526PLREP0044_7008_-NONE-_-NONE-
hash     contract               149.10  2026-01-22                 149.10               149.10  b and c  CONT_AWD_SPE3SU26F7747_9700_SPE30022DS750_9700
hash     contract             4,059.73  2025-12-09               4,059.73             4,059.73  b and c  CONT_AWD_SPE2D626F945S_9700_SPE2DE24DA001_9700
hash     contract                31.52  2026-01-28                  31.52                31.52  b and c  CONT_AWD_SPE2DM26FKYGW_9700_SPE2DM20D2008_9700
hash     contract               706.28  2026-03-25                 706.28               706.28  b and c  CONT_AWD_SPE2DR26FMLG2_9700_SPE2DR25D9901_9700
hash     contract             1,109.46  2025-11-05               1,109.46             1,109.46  b and c  CONT_AWD_SPE3SU26F30XT_9700_SPE30023DS401_9700
hash     contract               159.43  2026-03-16                 159.43               159.43  b and c  CONT_AWD_SPE3SU26FBSXM_9700_SPE30026DS785_9700
hash     contract               240.59  2025-12-02                 240.59               240.59  b and c  CONT_AWD_SPE3SU26F4GVN_9700_SPE30023DS404_9700
hash     contract             8,165.68  2026-01-23               8,165.68             8,165.68  b and c  CONT_AWD_SPE2DR26F0A1L_9700_SPE2DR25D3103_9700
hash     contract                81.10  2026-04-03                  81.10                81.10  b and c  CONT_AWD_SPE2D626F9N63_9700_SPE2DE23D0013_9700
hash     contract                54.11  2025-12-05                  54.11                54.11  b and c  CONT_AWD_47QSCC26F0HKD_4732_GS23FGA020_4732
hash     contract               145.00  2026-07-18                 145.00               145.00  b and c  CONT_AWD_47QSSC26P2765_4732_-NONE-_-NONE-
largest  grant            1,029,176.51  2025-04-02      35,214,739,555.04            65,824.68  neither  ASST_NON_4339DRPRP00000001_070
largest  grant               76,450.00  2020-04-17      21,303,168,116.97           342,003.70  neither  ASST_NON_4340DRVIP00000001_070
largest  grant               21,906.92  2024-01-30      17,302,039,175.56        16,034,855.75  neither  ASST_NON_4480DRNYP00000001_070
largest  grant        3,128,000,000.00  2024-11-01      15,642,357,036.58     3,130,357,036.58  neither  ASST_NON_69A36522503700AMTDC_069
largest  grant           86,259,478.29  2025-02-06      14,757,470,641.63                 2.00  neither  ASST_NON_4482DRCAP00000001_070
largest  grant            4,591,640.75  2023-03-29      14,406,056,593.54         1,267,761.43  neither  ASST_NON_4485DRTXP00000001_070
largest  grant           71,866,325.00  2015-07-29      13,363,736,200.18        55,993,288.22  neither  ASST_NON_4085DRNYP0000001_070
largest  grant        1,189,000,000.00  2023-06-15       5,945,000,000.00     1,189,000,000.00  c        ASST_NON_69A36522503710AMTDC_069
largest  grant                3,278.62  2025-06-09       4,926,216,317.01           252,032.22  neither  ASST_NON_4486DRFLP00000001_070
largest  grant                4,882.50  2024-10-07       3,688,241,024.76         1,973,212.20  neither  ASST_NON_4611DRLAP00000001_070
largest  grant               23,620.29  2025-04-03       3,490,656,383.90           578,922.87  neither  ASST_NON_4496DRMAP00000001_070
largest  grant            4,441,535.56  2026-05-13       3,275,651,075.85         3,678,252.71  neither* ASST_NON_4491DRMDP00000001_070
largest  grant              106,920.00  2022-01-18       3,223,978,140.19                 0.16  neither  ASST_NON_4559DRLAP00000001_070
largest  grant            4,473,237.29  2023-03-07       3,221,911,018.23             3,517.79  neither  ASST_NON_4488DRNJP00000001_070
largest  grant                5,363.00  2020-05-01       2,999,144,718.29           205,745.30  neither  ASST_NON_4332DRTXP00000001_070
largest  grant              438,210.03  2022-06-14       2,984,272,326.67           803,628.76  neither  ASST_NON_4481DRWAP00000001_070
largest  grant            2,627,520.72  2025-01-10       2,917,378,548.19           358,130.19  neither  ASST_NON_4673DRFLP00000001_070
largest  grant               21,272.42  2025-05-30       2,848,206,341.33            94,428.77  neither  ASST_NON_4827DRNCP00000001_070
largest  grant          276,911,267.00  2025-10-15       2,598,363,588.00       401,369,343.00  neither* ASST_NON_266TX332N1199_012
largest  grant                8,012.00  2020-05-01       2,403,599,532.39           145,781.82  neither  ASST_NON_4337DRFLP00000001_070
largest  grant              759,894.39  2022-04-06       2,391,862,778.90            45,808.64  neither  ASST_NON_1603DRLAP0000001_070
largest  grant               15,538.00  2021-08-06       2,349,107,657.86            50,194.83  neither  ASST_NON_4506DRPAP00000001_070
largest  grant          114,892,943.00  2026-07-01       2,319,590,189.00       114,892,943.00  c        ASST_NON_S010A260005_091
largest  grant               12,197.28  2025-04-02       2,303,126,290.73         1,312,903.36  neither  ASST_NON_4086DRNJP0000001_070
largest  grant            8,346,259.64  2026-08-27       2,299,912,363.27           225,948.32  neither* ASST_NON_4399DRFLP00000001_070
hash     grant               55,826.00  2023-11-16             674,419.00             3,679.00  neither  ASST_NON_NC06900000123D_086
hash     grant               32,895.16  2025-12-01           3,431,899.96            32,895.16  c        ASST_NON_693JJ22430000Y001IA0035087_069
hash     grant               17,000.00  2026-06-18             800,000.00            17,000.00  c        ASST_NON_2237795_049
hash     grant               78,478.00  2025-08-27             314,432.00            26,202.00  neither  ASST_NON_MO00100005625D_086
hash     grant              149,750.00  2025-07-30             807,750.00           106,000.00  neither  ASST_NON_2236637_049
hash     grant              500,000.00  2026-07-26             500,000.00           500,000.00  b and c  ASST_NON_2616182_049
hash     grant              139,354.00  2023-11-16           1,683,501.00             9,182.00  neither  ASST_NON_OH00500000323D_086
hash     grant              381,155.00  2026-04-28             381,155.00           381,155.00  b and c  ASST_NON_00000746740260C4_012
hash     grant              740,000.00  2026-05-14           1,049,895.00            85,426.00  neither* ASST_NON_693JJ22630000YS30IN2401559_069
hash     grant                  136.00  2026-01-31                 136.00               136.00  b and c  ASST_AGG_26040218.0391934_036
hash     grant              110,686.00  2025-12-31             110,686.00           110,686.00  b and c  ASST_AGG_26030114.0392668_036
hash     grant              509,528.57  2026-04-28             853,390.14           509,528.57  c        ASST_NON_693JJ22430000Y909SCP038788_069
hash     grant              207,623.00  2026-07-31             207,623.00           207,623.00  b and c  ASST_NON_2606147_049
hash     grant              151,611.00  2024-12-18             596,188.00            49,680.00  neither  ASST_NON_AL11800000125D_086
hash     grant            1,177,513.00  2026-03-24           1,177,513.00         1,177,513.00  b and c  ASST_NON_B-25-UC-06-0509_086
hash     grant              478,000.00  2022-02-04           2,640,000.00         2,640,000.00  neither  ASST_NON_693JJ22130000Z40ECA5060377_069
hash     grant                6,648.00  2026-06-23               6,648.00             6,648.00  b and c  ASST_NON_AMAS000001706073_012
hash     grant              491,000.00  2023-03-13           1,430,000.00           939,000.00  neither  ASST_NON_DESC0023658_089
hash     grant               25,033.89  2026-07-06           1,264,091.75           625,098.53  neither* ASST_NON_693JJ22630000YS30LAH016677_069
hash     grant              201,757.00  2026-06-25             201,757.00           201,757.00  b and c  ASST_NON_2555785_049
hash     grant                1,396.07  2026-05-14               1,395.33             1,396.07  c        ASST_NON_00000746526251WS_012
hash     grant              192,648.60  2025-12-18              77,131.44           192,648.60  c        ASST_NON_693JJ22330000Y001WVNBIS355_069
hash     grant              232,903.00  2026-06-26             232,903.00           232,903.00  b and c  ASST_NON_693JJ22630000Y300COM455149_069
hash     grant              222,650.00  2026-02-03             222,650.00           222,650.00  b and c  ASST_NON_26VITA0254_020
hash     grant               76,036.00  2025-11-30              76,036.00            76,036.00  b and c  ASST_AGG_25021208.0392678_036
hash     grant                    0.40  2026-05-18             957,426.40                 0.40  c        ASST_NON_693JJ22630000Y301TX2025945_069
hash     grant               22,063.00  2026-04-14              22,063.00            22,063.00  b and c  ASST_NON_00000748B052418G_012
hash     grant              633,833.00  2026-05-15             633,833.00           633,833.00  b and c  ASST_NON_2606272_049
hash     grant                9,431.00  2026-01-31               9,431.00             9,431.00  b and c  ASST_AGG_26040218.0391390_036
hash     grant                3,708.00  2026-01-08               3,708.00             3,708.00  b and c  ASST_NON_AMAS000001654553_012
hash     grant              610,000.00  2026-04-02             610,000.00           610,000.00  b and c  ASST_NON_693JJ22630000Y607MN5626008_069
hash     grant              300,000.00  2025-12-22             300,000.00           300,000.00  b and c  ASST_NON_20266701545735_012
hash     grant              548,365.00  2026-05-14             548,365.00           548,365.00  b and c  ASST_NON_MD0021L3B012518_086
hash     grant              309,505.00  2023-06-28           1,535,621.00           309,505.00  c        ASST_NON_P047M220625_091
hash     grant               66,605.00  2024-04-11             109,474.00            42,869.00  neither  ASST_NON_693JJ22430000Y308WAB043001_069
hash     grant               15,250.02  2026-02-23          49,459,669.53           213,432.71  neither* ASST_NON_693JJ22530000Y460LAH015308_069
hash     grant               34,703.06  2025-08-20           5,047,392.00             2,003.83  neither  ASST_NON_693JJ22430000Y001FLD422028_069
hash     grant                       -  -                      576,043.00           576,043.00  absent   ASST_NON_693JJ2263000024MPALPLES027_069
hash     grant               49,323.00  2026-02-05              49,323.00            49,323.00  b and c  ASST_NON_FSS26PR6807_086
hash     grant            1,070,000.00  2025-11-05           1,120,000.00         1,070,000.00  c        ASST_NON_693JJ22540000Y603ALA220954_069
hash     grant               75,476.00  2026-03-06              89,280.52            75,476.00  c        ASST_NON_693JJ22630000YS30OHE250770_069
hash     grant               41,943.00  2026-01-15              41,943.00            41,943.00  b and c  ASST_NON_693JJ22630000Z233NY9755841_069
hash     grant              309,500.00  2025-09-18           1,535,596.00           309,500.00  c        ASST_NON_P047A220335_091
hash     grant              982,694.00  2015-08-01         192,542,114.84         1,563,473.88  neither  ASST_NON_IL5782_036
hash     grant               39,403.45  2025-02-13          17,572,922.00            10,340.81  neither  ASST_NON_693JJ22330000Y001FLD122002_069
hash     grant              130,279.60  2026-08-14             211,279.60           130,279.60  c        ASST_NON_693JJ22630000YS30OHE251151_069
hash     grant            4,164,288.91  2026-06-16           4,543,995.10           379,706.19  neither* ASST_NON_693JJ22640000Y602CA3059026_069
hash     grant               35,854.00  2021-08-02              52,173.00            52,173.00  neither  ASST_NON_693JJ22130000Z233NY4GN0051_069
hash     grant               48,130.00  2026-07-02              73,950.00            48,130.00  c        ASST_NON_693JJ22650000Y606NY6755601_069
hash     grant                       -  -                   17,592,506.00        17,592,506.00  absent   ASST_NON_693JJ22640000RA18HI0192076_069
hash     grant                4,663.00  2025-11-30               4,663.00             4,663.00  b and c  ASST_AGG_25021208.0392276_036
hash     grant               36,598.00  2025-12-22             959,215.00           276,404.00  neither* ASST_NON_264CT332N2020_012
hash     grant                4,350.00  2026-04-08               4,350.00             4,350.00  b and c  ASST_NON_SFHDG0046989249_012
hash     grant              170,353.00  2025-12-31             170,353.00           170,353.00  b and c  ASST_AGG_26030114.0390814_036
hash     grant                7,692.00  2026-01-07               7,692.00             7,692.00  b and c  ASST_NON_AMAS000001653943_012
hash     grant               21,863.00  2026-07-13              21,863.00            21,863.00  b and c  ASST_NON_S060A260733_091
hash     grant              120,000.00  2022-06-09           3,547,212.81         1,185,282.81  neither  ASST_NON_693JJ22230000Y230GA0015530_069
hash     grant              188,496.00  2026-01-21             578,773.00           188,496.00  c        ASST_NON_80NSSC24K1138_080
hash     grant              485,698.00  2026-04-02             490,689.00           485,698.00  c        ASST_NON_NY28P03450126_086
hash     grant                2,904.00  2026-06-23               2,904.00             2,904.00  b and c  ASST_NON_AMAS000001706189_012
hash     grant                  144.27  2026-07-13                 144.27               144.27  b and c  ASST_NON_693JJ22650000L55EIN26P6100_069
hash     grant               30,501.00  2026-08-10             362,317.00            30,501.00  c        ASST_NON_W91ZRS2624101_097
hash     grant               36,437.00  2023-09-22             219,079.00             1,194.00  neither  ASST_NON_OH00700004523D_086
hash     grant            2,880,238.00  2026-03-24           2,880,238.00         2,880,238.00  b and c  ASST_NON_693JJ22630000Y301TX2026691_069
hash     grant              207,256.00  2023-07-19           1,213,974.00             6,620.00  neither  ASST_NON_CO00100055323D_086
hash     grant               54,608.75  2026-08-13             184,357.38            54,608.75  c        ASST_NON_693JJ22630000Y124WV2023058_069
hash     grant               22,800.00  2026-03-26              22,800.00            22,800.00  b and c  ASST_NON_AMAS000001676103_012
hash     grant                2,044.85  2025-12-23             548,358.46             2,044.85  c        ASST_NON_M25-MC090202_086
hash     grant               22,632.00  2026-04-30              22,632.00            22,632.00  b and c  ASST_NON_AMAS000001687818_012
hash     grant              289,774.00  2026-03-06             289,774.00           289,774.00  b and c  ASST_NON_693JJ22430000YS30CA5447047_069
hash     grant              959,752.00  2026-04-13             959,752.00           959,752.00  b and c  ASST_NON_97T44301_068
hash     grant               75,136.00  2026-01-08              75,136.00            75,136.00  b and c  ASST_NON_69A3602541687DTG0WA_069
hash     grant              276,569.00  2026-04-02             279,410.00           276,569.00  c        ASST_NON_IL01P07350126_086
hash     grant              117,798.00  2025-03-03             353,615.00           121,729.00  neither  ASST_NON_2340751_049
hash     grant                  184.96  2026-06-15                 184.96               184.96  b and c  ASST_NON_693JJ22630000M0E1IN2100801_069
hash     grant              166,576.00  2026-04-02             168,284.00           166,576.00  c        ASST_NON_MO01P06250126_086
hash     grant                       -  -                        8,664.04                72.93  absent   ASST_NON_693JJ22130000Z231MO0221010_069
hash     grant                6,030.00  2026-04-09              81,658.00             6,030.00  c        ASST_NON_AL08100000126D_086
hash     grant                5,925.00  2025-12-31               5,925.00             5,925.00  b and c  ASST_AGG_26030114.0391208_036
hash     grant              649,840.19  2026-07-07             649,840.19           649,840.19  b and c  ASST_NON_693JJ22630000Y233TX2023134_069
hash     grant                  516.00  2026-01-02                 516.00               516.00  b and c  ASST_NON_AMAS000001652955_012
hash     grant              270,806.00  2025-11-24             270,806.00           270,806.00  b and c  ASST_NON_953A0239_068
hash     grant            4,032,179.00  2026-08-27           4,032,179.00         4,032,179.00  b and c  ASST_NON_CA-2026-169_069
hash     grant               12,000.00  2026-05-07              12,000.00            12,000.00  b and c  ASST_NON_2621104_049
hash     grant               46,770.00  2026-05-15              71,786.00             9,529.00  neither* ASST_NON_S041B263954_091
hash     grant              371,407.00  2026-04-02             383,134.00           371,407.00  c        ASST_NON_MS26P08350126_086
hash     grant              212,612.00  2025-08-27             851,853.00            70,984.00  neither  ASST_NON_MO01000000125D_086
hash     grant              135,727.00  2025-11-30             135,727.00           135,727.00  b and c  ASST_AGG_25021208.0392929_036
hash     grant              100,000.00  2026-07-01             202,500.00           102,500.00  neither* ASST_NON_693JJ22630000YS30NY5037161_069
hash     grant              137,419.00  2026-05-15             137,419.00           137,419.00  b and c  ASST_NON_348SBGP2292026_069
hash     grant                  370.80  2026-05-01                -451.11               370.80  c        ASST_NON_00000747335222AK_012
hash     grant                    2.00  2026-08-18                 315.00                 2.00  c        ASST_NON_DC00100521023D_086
hash     grant                2,850.00  2026-01-31               2,850.00             2,850.00  b and c  ASST_AGG_26040218.0392316_036
hash     grant           15,813,883.00  2026-07-01          15,813,883.00        15,813,883.00  b and c  ASST_NON_S369A260010_091
hash     grant              475,720.00  2026-03-27           8,943,724.00           475,720.00  c        ASST_NON_693JJ22330000Y001NY8B22024_069
hash     grant                       -  -                       24,523.00            24,523.00  absent   ASST_NON_693JJ22630000Y400COM110136_069
hash     grant               68,532.00  2025-11-30              68,532.00            68,532.00  b and c  ASST_AGG_25021208.0390398_036
hash     grant              599,996.00  2023-08-30           1,399,974.00           200,000.00  neither  ASST_NON_DESC0020639_089
hash     grant                  296.75  2026-07-07                 296.75               296.75  b and c  ASST_NON_12FA00PY96776889PC2942_012
hash     grant                6,804.00  2025-12-31               6,804.00             6,804.00  b and c  ASST_AGG_26030114.0390558_036
hash     grant               45,470.00  2026-07-22              45,470.00            45,470.00  b and c  ASST_NON_2629484_049
hash     grant               11,278.00  2019-02-13             480,166.00            39,083.00  neither  ASST_NON_MFSC176170_086
hash     grant               50,000.00  2026-08-25             150,000.00            50,000.00  c        ASST_NON_80NSSC24K1610_080
hash     grant              199,100.00  2025-11-03             199,100.00           199,100.00  b and c  ASST_NON_693JJ22640000ER05CA15T5001_069
hash     grant               42,627.71  2026-05-12              42,627.71            42,627.71  b and c  ASST_NON_12FA00PY96569749PC7610_012
hash     grant               97,172.11  2025-12-03              97,172.11            97,172.11  b and c  ASST_NON_693JJ22630000Y116IN1702255_069
hash     grant               18,349.00  2026-04-07              18,349.00            18,349.00  b and c  ASST_NON_00000740546260WH_012
hash     grant               19,332.00  2024-12-18              81,643.00             6,803.00  neither  ASST_NON_MO09200000125D_086
hash     grant              315,013.00  2026-04-30             315,013.00           315,013.00  b and c  ASST_NON_000007493272601Y_012
hash     grant                       -  -                        1,080.00             1,080.00  absent   ASST_NON_AMAS000001725786_012
hash     grant            1,134,705.00  2025-11-20          13,617,287.00         1,134,705.00  c        ASST_NON_NY00500514025D_086
hash     grant              162,654.00  2026-05-07             162,654.00           162,654.00  b and c  ASST_NON_33600220672026_069
hash     grant            4,156,100.00  2023-05-11           3,806,141.56               700.00  neither  ASST_NON_693JJ22330000Y001CAP057072_069
hash     grant                       -  -                       97,000.00            97,000.00  absent   ASST_NON_CLSS00000119371_012
hash     grant               26,805.00  2026-01-31              26,805.00            26,805.00  b and c  ASST_AGG_26040218.0391319_036
hash     grant               52,750.00  2025-11-25              62,638.00            52,750.00  c        ASST_NON_693JJ22630000Y306FLD126002_069
hash     grant                2,500.00  2026-01-12               2,500.00             2,500.00  b and c  ASST_NON_SFHDG0046973556_012
hash     grant               31,323.00  2026-07-29              31,323.00            31,323.00  b and c  ASST_NON_S358A261622_091
hash     grant            3,000,000.00  2025-12-02           3,000,000.00         3,000,000.00  b and c  ASST_NON_693JJ22640000Y603IA4252606_069
hash     grant               65,469.00  2025-03-11              65,469.00            65,469.00  b and c  ASST_NON_AK0087Y0C012403_086
hash     grant            1,253,278.00  2025-02-11           5,774,999.00         1,280,150.00  neither  ASST_NON_W911NF2310096_097
hash     grant                  854.80  2025-11-17              58,286.24               854.80  c        ASST_NON_0000748B05230KE_012
hash     grant            5,173,339.22  2026-01-06           5,173,339.22         5,173,339.22  b and c  ASST_NON_693JJ22630000YS30OHE210024_069
hash     grant              200,987.00  2025-12-10             628,649.85           200,987.00  c        ASST_NON_693JJ22530000Y606AZCYMC026_069
hash     grant            1,014,200.00  2023-09-05             961,087.61           961,048.10  neither  ASST_NON_693JJ22330000Y240MI23A0915_069
```

## Before the load (cc-515)

Read Monday evening 12-28 PST (02:05Z to 02:21Z 12-29), for Wednesday's first load. Read
only; nothing was made, moved or deleted.

**W1, the old rows' proof on prod,** `scripts/fix1298-old-rows-prove.sql`, once, with no
unit live, 74 s:

```json
{"ok": true, "differ": {"keyed_keys": 0, "old_numbers": 0}, "provider": "i", "collation": "en_US.UTF-8", "keyed_keys": 2492, "old_numbers": 1925}
```

The ranges find every row the whole index does, so the old rows' read and delete can be used on
prod. The 1,925 old numbers are the clone's. **The keyed keys are not: 2,492 on prod, 1,390 on
the clone.** Prod already holds 1,102 more awards under the new keys whose number is an old
row's. Why is not read here. The read after a sitting lists these pairs, so the list may be
longer than the rehearsal's.

**W2, prod** (02:09:18Z):

- **The loader:** `usaspending_bulk_state` holds two baselines and no run in progress:
  contracts `20260924` (last run 2026-10-10 23:59Z), assistance `20260923` (2026-10-11
  09:39Z). `usaspending_award_records`, the split contracts' answers, does not exist yet.
- **`financial_relationships`:** 16.18 million rows. Heap 5.71 GB, indexes 8.77 GB, 14.48
  GB with everything. 0 dead rows, every page marked visible, vacuumed 07:53:14Z 12-28.
- **The database:** 45.79 GB.
- **The dispatcher's hold:** none in force. The last landing's ended at 05:53:21Z 12-28;
  the last manual one is November's.
- **The copy of the old rows,** `public.fix1298_old_rows`: not there, as it should be before
  the delete.

**W3, this machine:**

- **Both folds are in the temp folder's `usaspending-bulk/`,** each with its
  `.reduced.json` stamp, and nothing else is: no `contracts.records.jsonl`.

  | fold | bytes | its archive's bytes | version | awards |
  |---|---:|---:|---:|---:|
  | `FY2026_All_Contracts_Full_20261219.zip.reduced.gz` | 117,054,088 | 1,361,897,476 | 1 | 5,191,918 |
  | `FY(All)_All_Contracts_Delta_20261216.zip.reduced.gz` | 41,840,339 | 1,190,233,396 | 1 | 1,666,396 |

  They were written at 05:11Z 12-27, during cc-503's run.
- **With no record file, sitting 1 asks all its questions:** about 1,359, 32 minutes.
- **`~/civitics-undo/`** holds one empty folder, `usaspending/`. The disk has 103 GB free.
- **The December archives** are all four in cc-493's scratch folder: contracts 1,361,897,476
  and 1,190,233,396 bytes, assistance 1,047,113,776 and 804,162,804.

**W4, USASpending's list** (02:07:21Z): **the same two files.** FY2027 has no Full, so a
`--force` run falls back to FY2026's, then takes the delta after the baseline `20260924`.

| file | date | bytes today | the fold's stamp |
|---|---|---:|---|
| `FY2026_All_Contracts_Full_20261219.zip` | 2026-12-19 | 1,361,897,476 | equal |
| `FY(All)_All_Contracts_Delta_20261216.zip` | 2026-12-16 | 1,190,233,396 | equal |

## The first evening (cc-516): nothing loaded

Wednesday 12-30, started 17:01 PST, a minute after its window had closed, on Craig's word. **No row was
written to `financial_relationships`.** Sitting 1 ended by itself after 10 seconds.

| UTC, 12-31 | what |
|---|---|
| 01:02:40 to 01:03:00 | `TempSweep` runs on this machine, 10 minutes after the logon: 17,743 items older than 3 days deleted, both folds among them |
| 01:02:50 | both folds read in the temp folder, equal to USASpending's list; the sweep had not reached them yet |
| 01:12:21 | `prod_op_gate(3300)` open. At 01:03:00 it was shut on one watchdog run of 1.577 s |
| 01:17:19 | the first hold, to 07:18Z; the tick of 01:19:00 `skipped` under it |
| 01:19:24 | sitting 1. No fold, so it asked for the Full: HTTP 403. Exit 1 at 01:19:34 |
| 01:24:35 | the same request answers 200. The refusal was USASpending's front server, and it passed |
| 01:47:20 | the hold ended early on Craig's word; `fe-crawl` started at 01:49:02 |

- **Why the loader did not refuse:** a missing fold is a normal case for it. It downloads.
  Since cc-537 a sitting can refuse before its claim and read the folds where they are kept:
  `--work-dir` and `--require-folds`, `docs/OPERATIONS.md` §The USASpending loader, *In sittings*, step 0.
- **Left on prod:** `usaspending_bulk_state.contracts.runInProgress`, begun 01:19:31Z, with
  the two December files and no line loaded; and one `failed` row, `a78450c8`. The baseline
  is still `20260924`. While USASpending lists the same files, the next run goes on with it and
  prints `Resuming a full run` where a first one prints `Forced full re-run`.
- **Not run:** the old rows' read, check and delete. No row had been reached.
- **The folds were made again** the same evening with the loader's own `reduceArchive`, from
  new downloads, and lie in `~/civitics-undo/folds/`:

  | fold | bytes | awards | transactions | against the lost one |
  |---|---:|---:|---:|---|
  | `FY2026_All_Contracts_Full_20261219.zip.reduced.gz` | 117,054,088 | 5,191,918 | 5,913,076 | the same bytes and counts |
  | `FY(All)_All_Contracts_Delta_20261216.zip.reduced.gz` | 41,840,339 | 1,666,396 | 3,644,204 | the same bytes and counts |

  The two zips are beside them in `~/civitics-undo/archives/`. They took 27 and 40 minutes to
  download; USASpending dropped the second once, and its server does not go on from a part.
