# The 120th Congress's district lines (cc-506, FIX-1568)

Read and rehearsed 2026-12-27 02:40–03:45Z on the local clone. Prod was not
contacted. The runbook, with the morning of 2027-01-03 as a list:
`docs/OPERATIONS.md` §The 120th Congress's district lines.

**From 17:00Z on 2027-01-03, nine states' members sit for districts our lines do
not draw.** Our 436 congressional rows hold the 119th's shapes (TIGER 2024).
The member is found by state and number, so an address there would be placed in
its old district and answered with the new member for that number.

- **The nine:** Alabama, California, Florida, Louisiana, North Carolina, Ohio,
  Tennessee, Texas, Utah. 173 districts, of which 145 changed.
- **The load is built and rehearsed.** On the clone it changed 173 rows and
  nothing they should keep, and the way back restored every byte.
- **The drawn maps wait for the clock** (`public/maps/2026/`). The stored shapes
  wait for a person, that morning.

## 1. Which districts moved

The Census publishes, for each Congress, which district every 2020 census block
is in. The two national files were compared block by block: 8,174,955 blocks,
the same ones in both, and the same 440 district ids.

| state | districts | changed | blocks that changed district | keep under half their old area | least kept |
|---|---|---|---|---|---|
| Alabama | 7 | 4 | 23,529 of 185,976 | 0 | AL-2, 59 % |
| California | 52 | 48 | 133,426 of 519,723 | 8 | CA-41, 0 % |
| Florida | 28 | 23 | 99,385 of 390,066 | 10 | FL-23, 0 % |
| Louisiana | 6 | 6 | 40,716 of 142,874 | 2 | LA-6, 19 % |
| North Carolina | 14 | 2 | 18,826 of 236,638 | 1 | NC-3, 35 % |
| Ohio | 15 | 13 | 47,697 of 276,428 | 0 | OH-5, 63 % |
| Tennessee | 9 | 8 | 63,380 of 179,717 | 4 | TN-9, 14 % |
| Texas | 38 | 37 | 192,131 of 668,757 | 14 | TX-9, 2 % |
| Utah | 4 | 4 | 47,874 of 71,207 | 2 | UT-2, 1 % |
| **All** | **173** | **145** | **666,964** | **41** | |

- **No block moved in any other state, DC or Puerto Rico.** Missouri: none. The
  Census says it regenerated its Missouri files on 2026-10-07, after the Supreme
  Court declined on 09-23 to let the new map be used in 2026.
- The Census's page for the 120th names the same nine states.
- **28 districts in the nine states did not change**, 12 of them North
  Carolina's. The loader takes a state's file whole, so their rows are relabelled
  too. Four of the 28 get the same shape to the byte; on the other 24 the
  Census has redrawn a road or a shore, and each keeps at least 99.99 % of its
  area.

How much of its old area each changed district keeps, least first (100 % is
rounded: a few blocks moved):

- **Alabama:** 2 59 %, 1 62 %, 7 93 %, 6 94 %.
- **California:** 41 0 %, 3 16 %, 9 37 %, 51 37 %, 1 39 %, 6 41 %, 31 49 %, 47 49 %, 27 52 %, 29 52 %, 38 53 %, 4 56 %, 48 59 %, 40 59 %, 50 59 %, 13 60 %, 25 64 %, 21 71 %, 7 72 %, 35 72 %, 22 74 %, 45 80 %, 2 81 %, 8 85 %, 10 85 %, 49 87 %, 44 87 %, 33 88 %, 39 91 %, 46 91 %, 14 91 %, 32 92 %, 30 92 %, 42 92 %, 52 95 %, 28 95 %, 5 96 %, 26 97 %, 20 97 %, 23 98 %, 17 98 %, 24 100 %, 16 100 %, 18 100 %, 12 100 %, 11 100 %, 15 100 %, 19 100 %.
- **Florida:** 23 0 %, 20 3 %, 18 12 %, 26 21 %, 12 22 %, 22 26 %, 25 27 %, 15 46 %, 24 47 %, 14 50 %, 10 56 %, 13 71 %, 16 71 %, 8 73 %, 19 78 %, 17 82 %, 9 83 %, 11 83 %, 21 98 %, 27 99 %, 28 100 %, 3 100 %, 6 100 %.
- **Louisiana:** 6 19 %, 2 43 %, 4 75 %, 3 84 %, 1 93 %, 5 93 %.
- **North Carolina:** 3 35 %, 1 83 %.
- **Ohio:** 5 63 %, 6 66 %, 7 71 %, 12 73 %, 15 77 %, 2 79 %, 4 82 %, 13 85 %, 9 86 %, 8 88 %, 10 88 %, 1 93 %, 14 99 %.
- **Tennessee:** 9 14 %, 7 32 %, 5 38 %, 8 43 %, 4 54 %, 6 75 %, 3 78 %, 2 100 %.
- **Texas:** 9 2 %, 35 6 %, 22 21 %, 18 29 %, 33 30 %, 8 34 %, 29 35 %, 6 39 %, 32 39 %, 27 39 %, 15 44 %, 10 45 %, 37 49 %, 17 49 %, 20 53 %, 14 60 %, 2 69 %, 4 70 %, 5 73 %, 31 74 %, 7 75 %, 1 77 %, 36 79 %, 30 80 %, 38 83 %, 3 87 %, 24 89 %, 11 92 %, 12 94 %, 23 94 %, 34 94 %, 28 96 %, 16 96 %, 21 96 %, 25 97 %, 26 99 %, 13 100 %.
- **Utah:** 2 1 %, 1 1 %, 4 76 %, 3 99 %.

## 2. The files

| | |
|---|---|
| the lines | TIGER/Line 2026, `tl_2026_<fips>_cd120.zip`, the nine dated 2026-11-09 on the Census's server; names, sizes and sha256 in the plan |
| their fields | `CD120FP`, `CDSESSN` 120, `GEOID`, `NAMELSAD`; UTF-8 by the `.cpg`. No `CD119FP` |
| a cartographic file | none for the 120th: `GENZ2026` answers 404 |
| the block files | `cd119.zip` (2024-05-31), `cd120.zip` (national file 2026-10-05) |
| the witness | the 2026 Gazetteer's 120th file (2026-10-23) |

## 3. The rehearsal on the clone

The two plans are committed beside this file:
`2026-12-26-district-lines-120-plan.tsv` and
`2026-12-26-district-lines-119-way-back-plan.tsv`.

| | shapes and centroids, all 436 | every other column but `updated_at` |
|---|---|---|
| before | `a09ca66582a0edafdd068ac5fd7c69d3` | `4630c0e469b4ecef4afb3765ba2d0bd6` |
| on the 120th's lines | `f966ba50403c2a4ec6c6566409b7a9ce` | `2853a9929558c29a041e9e2f6360f762`; without the two labels, equal to before |
| after the way back | `a09ca66582a0edafdd068ac5fd7c69d3` | `4630c0e469b4ecef4afb3765ba2d0bd6` |

- **What changed, row by row against a copy taken first:** `tiger_year` and
  `cd_session` on 173 rows, the shape on 169, the centroid on 132, and
  `updated_at`, which the table's trigger stamps. Nothing else on any row, and
  nothing on the other 263.
- **The Census's own points and areas.** Each of the 173 shapes is valid, holds
  the Gazetteer's interior point for its district, and has its area to within
  0.0001 %. The other 263 hold theirs too, within 0.14 %.
- **Eleven public buildings** (nine capitols, two city halls), through the same
  function an address check calls: 11 of 11 answer the district the block file
  gives. Two of them change: the Texas Capitol from 37 to 10, the Louisiana
  Capitol from 6 to 2.
- **2,410 census blocks** drawn from those eleven counties, 1,750 of them blocks
  that changed district: 2,410 of 2,410 answer the block file's district.
- **Loaded and put back three times.** The second way back read the Census's files
  afresh. The third round ran the prod command's own script
  (`district-lines-prod.ts`) from claim to release.
- **Time.** 37 MB of shapes sent in 7 to 12 s, before the transaction opens; 173
  rows written in 7 to 18 s; the vacuum 0.4 to 8 s.

## 4. What reads the shapes

| reader | what it is | from 01-03 |
|---|---|---|
| `jurisdictions_containing_point` | an address check; writes the constituent grants | right once the load has run |
| `query_districts` | a district's street map; the graph's map | the same |
| `find_representatives_by_location`, `find_jurisdictions_by_location` | `/api/representatives`, which no page here calls | the same |
| `public/maps/2024/` and `2026/` | `/districts`, a district's page, the Desk | turn at 17:00Z by the browser's clock |

`jurisdiction_page_cache` holds no congressional district, so nothing cached
waits on a rebuild. `metadata.district_jurisdiction_id` on officials names the
row's id, which does not move.

**The browser's clock.** The map files are asked for by the page's script, never
by the server's render, so no cached page carries a folder. A page view keeps
the instant of its first request for all of them. A visitor whose own clock runs
fast sees the new lines early, and one whose clock is slow sees them late.

**The drawn files.** 19 files and a manifest, 0.8 MB. Cut to the outline, each
state's districts tile it exactly. The first two bakes were too big (`us-cd.json`
473 KB): the cut leaves points on the outline that neither the outline nor the
next state has, and some of the Census's own points carry more than six
decimals, so edges that should be one line were stored as two. `dropCutPoints`
keeps a point only when it is the outline's own, exactly as written, or shared
by two districts. Texas is 32 KB, against 31 KB on the 119th's lines.

**The look,** on a local build with the clock set five minutes past the turn and
again with today's, at 1280 and 380 px: the nation, Texas, California, Utah,
Salt Lake County, Texas 10's page, Washington, and the Desk's picker opened on
Texas. After the turn the nine states' files come from `2026` and every other
from `2024`; today none comes from `2026`. No page reads `us-cd.json` in either
folder.

## 5. Who is already placed

A verified constituent's grant names a district row. Loading lines moves nobody:

- They go on being shown their old number, with the 120th's member for it, on
  the Desk and in the graph (`readUserDistricts` reads the grant's row, then the
  member by state and number). The picture beside it is the new shape.
- It ends when they verify an address again, which ends the grants the new
  answer does not match, or two years after the check.
- Constituent marks on past comments and positions were stamped when written.
- Someone who picked a district by hand has the same trouble: the saved pair is
  a state and a number.

How many on prod: `scripts/fix1568-count-placed-constituents.sql`, read-only. It
was run on the clone only (none there). No repair is built.

## 6. The state legislatures, read only

TIGER 2026's `sldu` and `sldl` files (102 files, 209.5 MB) against the clone's
6,775 drawn legislative rows, by id. No id is new or gone, and no name differs.
Every state was read. DC's wards and Puerto Rico's districts have no row here,
as before.

| chamber | districts over 1 % different | what it is |
|---|---|---|
| Michigan Senate | 14 of 38: 1–11, 13, 23, 24 | redrawn: up to 321 % of the old area differs |
| Mississippi Senate | 9 of 52: 1, 2, 11, 19, 34, 41, 42, 44, 45 | redrawn, up to 380 % |
| Mississippi House | 5 of 122: 16, 22, 36, 39, 41 | redrawn, up to 109 % |
| West Virginia House | 1 of 100: 70, 9.1 % | its land grew 4.6 % |
| Florida House 60, 61, 65, 71 and Senate 14, 18; Missouri House 66, 67, 69; South Carolina House 111 | 1.0 to 2.8 % | water: the land is equal within 0.05 % |
| Minnesota House 54A; Utah House 20; Wyoming House 29 | 1.1 to 1.9 % | an edge redrawn: the land differs by 0.4 to 1.3 % |

The first three are FIX-1572. When their members took or take their seats on the
new lines was not read by cc-506; §7 has it.

## 7. The three chambers: when the lines hold, and which are loaded (cc-510, FIX-1572)

Read and rehearsed 2026-12-27 19:30–20:00Z on the local clone. Prod was not
contacted.

| chamber | the 2026 file's lines | on 2027-01-03 | loaded |
|---|---|---|---|
| Michigan Senate | the court-approved plan of 2024 ("Crane A1") | **they hold** | yes, that morning |
| Mississippi Senate, Mississippi House | the plans a court ordered in 2025 | **they do not hold** | no |

**Michigan.**

- *Agee v. Benson*, W.D. Mich. 1:22-cv-272, opinion and order of 2024-07-26:
  the Secretary of State "may proceed to implement the Commission's remedial
  Senate plan for the next election cycle", and "the State will hold its next
  Senate elections in 2026."
- Michigan Constitution, art. XI § 2 (legislature.mi.gov, rendered 2026-12-21):
  the terms of members of the legislature "shall begin at twelve o'clock noon on
  the first day of January next succeeding their election". Art. IV § 2: four
  years, elected with the governor.
- So the lines hold from 2027-01-01 at noon. The commission's own page answered
  403 and was not read.

**Mississippi.** The 2026 files were collected while the 2025 plans stood. They
do not any more:

- 2026-05-18: the Supreme Court vacated the judgment and sent it back in light
  of *Louisiana v. Callais* (No. 25-234; the judgment issued 2026-06-22).
- 2026-06-09: the Secretary of State's letter to the Lieutenant Governor and the
  Speaker: "I have instructed my team to begin preparing the Statewide Elections
  Management System (SEMS) for a reversion to the original 2022 legislative
  district maps".
- 2026-09-16: the Secretary of State's office to the circuit clerks. A court had
  denied the NAACP's motion for a restraining order and "found the previous
  judgment approving the 2025 redistricting lines was stripped of its binding
  effect"; "most of the affected counties have completed the changes to revert
  back to the 2022 redistricting lines"; the rest had "between December 10, 2026
  and December 31, 2026".
- 2026-12-11: the press reported that the Legislature had passed new maps for
  both chambers, by joint resolution, in a special session. The resolution was
  not read. The next general election for all seats is in November 2027.
- Our rows are TIGER 2024's, published before the 2025 plans. **They hold the
  2022 lines, so an address in Mississippi is placed as the state places it.**

Both letters were read as the copies the Mississippi Free Press published on
2026-09-21. No page of sos.ms.gov was read.

**How much of its old area each redrawn district keeps,** least first, against
the 2026 file:

- **Michigan Senate (14, loaded on 01-03):** 8 0 %, 10 12 %, 24 28 %, 6 35 %, 11 38 %, 13 48 %, 3 57 %, 1 58 %, 23 61 %, 2 74 %, 5 86 %, 9 88 %, 7 96 %, 4 97 %.
- **Mississippi Senate (9, not loaded):** 45 8 %, 19 36 %, 2 40 %, 44 47 %, 11 80 %, 41 83 %, 34 84 %, 1 85 %, 42 95 %.
- **Mississippi House (5, not loaded):** 16 51 %, 22 74 %, 39 85 %, 36 88 %, 41 93 %.

The Census's block files say the same of Michigan: 23,770 of 254,730 blocks
changed district, in exactly those 14, in five counties (Wayne 11,185, Oakland
8,223, Macomb 3,815, Lapeer 433, Genesee 114).

**The files,** beside the bake's saved sources
(`%TEMP%/civitics-district-maps/2026/`), read from there with `--files`:

| file | on the Census's server | md5 |
|---|---|---|
| `tl_2026_26_sldu.zip` | 2026-10-06 | `8a8923040ef221280ea298bc1160bbae` |
| `tl_2026_28_sldu.zip` | 2026-10-06 | `f4e9c56976742eca47a1af568038f8bb` |
| `tl_2026_28_sldl.zip` | 2026-10-06 | `ea13398ca62b229656965e21fcae40f5` |
| `tl_2024_26_sldu.zip`, the way back | | `a1c658c32f05b72909bc9a452368e7e0` |
| `sldu26.zip`, the block file (the witness) | 2026-08-31 | `4b7bea591cbfadceebb986c4c66892a0` |

**The rehearsal,** Michigan's Senate, twice. The second time the 120th's 173 rows
were loaded beside it, as they will be that morning.

| | the 38 shapes and centroids | their other columns, but `updated_at` |
|---|---|---|
| before | `846d9023306213ebd655f90055e852be` | `7a3d3943c8fd6cd2905ab96bf00c93b9` |
| on the 2026 lines | `6648e659e6c8fd1937d46dd78328a4d8` | `3f917dbd32e3dff9b54db809e330f2e9`; without the two labels, equal to before |
| after the way back | `846d9023306213ebd655f90055e852be` | `7a3d3943c8fd6cd2905ab96bf00c93b9` |

- The other 10,510 rows of the table did not change, `updated_at` included.
- Each of the 38 shapes is valid, holds the 2026 Gazetteer's interior point and
  has its area within 0.0001 %.
- 2,418 census blocks in nine counties, 1,788 of them moved, asked through the
  function an address check calls: 2,418 answer the block file's district.
- The Detroit Public Library goes from 3 to 1 and Warren's city hall from 3 to
  10. The block files say the same of both.
- 38 shapes sent in 1.7 s, written in 0.4 s, vacuumed in 0.4 s.

**Who holds the seats, on the clone.** Each of the 28 has one sitting legislator.
The 14 in Michigan are the outgoing Senate's, whose terms end on 2027-01-01; who
won on 2026-11-03 was not read.
The 14 in Mississippi are the winners of 2025-11-04 (Wikipedia's two election
pages). One is out of date: Senate 34 is listed there as vacant, Juan Barnett
having resigned, and our row still has Barnett in it. OpenStates gives none of
the 28 a start or an end date.
