---
slug: record-pages
title: Record pages — the bill and officials pages show what Congress recorded
lanes: [app]
status: active
plan: handoff-2026-11-24b-wave-0-ratified-cc317-written-bill-page-mockup-published-stored-rolls-short-of-official-counts
steps:
  - {id: s1, kind: cc, ref: "cc-317", title: "wave 0 — the proposal page reads votes for every voted type, grouped by roll; recorded counts, never a result", done: 2026-11-26}
  - {id: s2, kind: cc, ref: "cc-325", title: "the officials page — the vote breakdown says what it counts; procedural from the roll question", done: 2026-11-26}
  - {id: s3, kind: cc, ref: "cc-327", title: "wave 1, the bill half — the congress.gov bill-details walker (FIX-1452) and the proposal_actions source key"}
  - {id: s3b, kind: design, ref: "FIX-1453", title: "the bill-details walker's schedule: a dispatcher unit beside crs-summaries (cc-318's D3 row — stale_after 2 hours, group proposals, yield_to nightly, 15-minute runs through a bill-details-request target). Waits on the co_sponsorship-edge decision (cc-327 read 4): a dispatched walker would run the fill. cc-318 moved only crs-summaries; the dispatcher's one-row end it needs (FIX-1454) is on prod"}
  - {id: s3c, kind: cc, ref: "cc-328", title: "the cosponsor EC arm becomes a merge (FIX-1456, on prod); bill-details-request deployed; the 25-measure prod chunk read 21.9 s of database time a measure, so the dispatcher row is held on FIX-1459", done: 2026-11-26}
  - {id: s3d, kind: cc, ref: "cc-330", title: "fix the walker's first-vote read (cc-329, FIX-1459), prove it with a 25-measure prod chunk (cc-330: 393 ms of database time a measure), then push the held row (20261126008000) and read the first dispatched run (FIX-1453: 132 measures, reaped succeeded: GHA)", done: 2026-11-27}
  - {id: s4, kind: cc, ref: "cc-331", title: "per-roll official totals and results (FIX-1448): vote_rolls, the nightly's write, the walker and its dispatcher unit", done: 2026-12-01}
  - {id: s5, kind: cc, ref: "cc-332", title: "the bill page shows official roll counts and results, sponsor, cosponsors, actions"}
  - {id: s5b, kind: cc, ref: "cc-414", title: "the officials page shows bills sponsored and cosponsored, after the fill is whole"}
  - {id: s5c, kind: cc, ref: "cc-340", title: "the vote-rolls walker reads first the Senate rolls whose list result reads against its count (FIX-1463); a prod census of the members with no officials row (FIX-1464) and the 54 short House rolls of 2026-05 (FIX-1465)", done: 2026-12-01}
  - {id: s5f, kind: cc, ref: "cc-342", title: "guards first: irs990, plum-book and LittleSis resolve an official by name under a stated rule and a refusal, never by row order (FIX-1468); a prod census of today's collisions, of the existing bindings the rules would not choose (FIX-1469), and of the 192 members with no bioguide row"}
  - {id: s5d, kind: design, ref: "", title: "former members get officials rows (FIX-1464): the design waits on the census — docs/audits/2026-11-28-members-with-no-officials-row.md lists what its first prompt decides", done: 2026-11-28}
  - {id: s5g, kind: cc, ref: "cc-344", title: "former members get officials rows by promoting their own FEC stub (FIX-1464): the planner, promote-former-members.ts (a manifest built on the database it applies to), and the clone rehearsal — 181 adopts, 2 inserts, 9 held; the re-read walker fills the adopted members on twenty 2022 rolls"}
  - {id: s5i, kind: cc, ref: "cc-346", title: "fec-bulk's match index sees every row that holds a CAND_ID, active or not; the name pools stay active-only (FIX-1472); the integrity-audit seat counts take the elected tier (FIX-1473). It gates s5h"}
  - {id: s5j, kind: cc, ref: "cc-349", title: "ruling R3′ in the former-members script (FIX-1464): every adopt becomes the member's former row; the current-cycle branch and hold_current_candidate removed; a manifest format line --apply and --verify refuse to miss; the cycle-donation read behind --with-cycle-donations"}
  - {id: s5h, kind: cc, ref: "cc-345", title: "the supervised prod apply of FIX-1464 from a manifest built on prod, after s5i (cc-346, FIX-1472) and s5j (cc-349, R3′); applied 12-01: 177 adopted, 2 inserted, 0 refused, 13 held", done: 2026-12-01}
  - {id: s5k, kind: cc, ref: "cc-350", title: "one page per person, the data half (FIX-1475): people + official_person_links as held DDL, the linker (K1 the feeds' FEC ids, K2 executive.json, never a name) and the clone rehearsal — 182 people, 379 links; the former-members apply refuses a bad manifest before its claim", done: 2026-11-29}
  - {id: s5l, kind: cc, ref: "cc-354", title: "the tables into supabase/migrations and pushed (FIX-1475), then the linker's prod dry run and apply from a manifest built on prod, after s5h", done: 2026-12-02}
  - {id: s5r, kind: cc, ref: "cc-361", title: "ruling R2 (FIX-1475): the linker reads a retired FEC id the member's own row claims, so a merge shell links to its member; manifest format 2, the clone rehearsal, then on Craig's go the prod apply — 242 people created, 13 extended, 265 retired links; 269 people, 561 links", done: 2026-12-04}
  - {id: s5q, kind: cc, ref: "cc-355", title: "the officials page's Votes tab reads a member's whole record (FIX-1482): official_votes_page (one class-P push), GET /api/officials/[id]/votes, Load more back to the oldest stored vote, filters by Congress, cast, kind and chamber, the badge says the cast", done: 2026-12-03}
  - {id: s5m, kind: cc, ref: "cc-370", title: "the person page: the primary row's /officials/[id] shows every linked row's facts, each on its own row (FIX-1475), before s5b; another record's URL answers 307 to it, ?record=1 keeps the record's own page", done: 2026-12-07}
  - {id: s5e, kind: cc, ref: "cc-341", title: "the cut member map's rolls repaired from their own files by the re-read walker (FIX-1465, FIX-1466): Write 1 the 158 short 119th rolls, Write 2 every House roll on Craig's go; the nightly refuses a short map or roll (FIX-1467)"}
  - {id: s5n, kind: cc, ref: "cc-352", title: "re-resolution, the code half: the votes re-read walker gets a named pass with its own cursor (FIX-1481); the bill-details walker reads a stamped measure again when an unresolved sponsor or cosponsor now has one officials row (for FIX-1452)", done: 2026-12-01}
  - {id: s5o, kind: cc, ref: "cc-358", title: "the former members' House pass on Craig's go: votes-reread.yml with chamber=house, max_minutes=45, pass=former-members, until the pass's cursor holds every stored House roll (FIX-1481's receipt)", done: 2026-12-03}
  - {id: s5p, kind: cc, ref: "cc-359", title: "the Senate casts by LIS id, on the vote-rolls walker's own read (FIX-1483): one GET and one transaction a roll, unresolved casts kept in the stamp, behind a switch row pushed class P 12-03 05:18Z", done: 2026-12-03}
  - {id: s5s, kind: cc, ref: "cc-367", title: "one Senate key (FIX-948): the nightly and the re-read walker resolve a senator by LIS id, the name map only where a file carries no id; the out-of-term census (FIX-1486) and on Craig's go the prod apply — 32 deleted, 292 moved, all in the Graham / SC slot", done: 2026-12-05}
  - {id: s5t, kind: cc, ref: "cc-375", title: "term dates from the congress-legislators feed (FIX-1487): in this chamber since, on the real day; a departed member gets the feed's end; the page never says present of an ended record; a person's header lines describe one record", done: 2026-12-08}
  - {id: s5u, kind: cc, ref: "cc-377", title: "the linker reads a reviewed list (K3, ruling 1a: 18 link, 11 never, 4 hold) and the feeds' Wikidata id on a row's own key (K4, ruling 2a narrowed); the president's seed row a page row (primary_reviewed, X1a); the two new kinds as held DDL; the page says why; a clone rehearsal; on prod a dry run only (FIX-1475)", done: 2026-12-08}
  - {id: s5v, kind: cc, ref: "cc-378", title: "on Craig's go: the held kinds file into supabase/migrations and pushed (class P), then the reviewed list and K4 applied on prod from a format-3 manifest built there (FIX-1475 closes on it); with the push, the 16 refs with no proposal deleted (ruling F)", done: 2026-12-08}
  - {id: s5w, kind: cc, ref: "cc-382", title: "the tenure tag takes the page's Years-in-office clock (FIX-1490, ruling 5a): the start of unbroken service to the end for a record that has ended, to today otherwise; no tag for an ended record with no end; code-only, the first nightly after the landing is its receipt", done: 2026-12-09}
  - {id: s5x, kind: cc, ref: "cc-386", title: "one search result a person, built and held (FIX-1488): person_search_rows(), alt_names / also_records, the rebuild writes one row a person under a switch row, the two browse reads match alt_names, the sitemap lists the page row once; a revert, a read file, the clone rehearsal and one prod read; no push", done: 2026-12-10}
  - {id: s5y, kind: cc, ref: "cc-391", title: "the push (FIX-1488): the held file into supabase/migrations/ and pushed class P, still inert (no switch row); the live pins of rebuild_entity_search_index move in search-index-former-members and work-mem-allowances", done: 2026-12-11}
  - {id: s5z, kind: cc, ref: "cc-393", title: "the readers (FIX-1488): the typeahead matches alt_names and prints the also line, the explorer rows print it, the directory lists a person once, the graph picker names the record and drops shells", done: 2026-12-11}
  - {id: s5za, kind: cc, ref: "cc-400", title: "the index's state (FIX-1496), a class-P push", done: 2026-12-12}
  - {id: s5zb, kind: cc, ref: "cc-450", title: "the switch at Craig's go (FIX-1488): the switch row on prod, after search-index-former-members' clone case reads a person's row by its header record; the next daily rebuild collapses the index. Written 01:17:28Z 12-22 from scripts/fix1488-switch-on.sql behind the gate; 52 results leave, 287 people one row each; the 06:00Z 12-22 daily applies it", done: 2026-12-22}
  - {id: s5zc, kind: cc, ref: "cc-415", title: "FIX-1464's 13 held members, the code half: R2′ (two or more stubs adopt the one holding the last chamber's id; the siblings are not written, the linker joins them), the reviewed plum_id list with PLUM's facts in the dry run (H2), FIX-1480's release then adopt in one transaction (H3), manifest format 3; the clone rehearsal; no prod contact", done: 2026-12-13}
  - {id: s5zc1, kind: cc, ref: "cc-426", title: "FIX-1464's last code and prod's dry run: a stub held on its role alone adopts on a guarded role line (H4, Billy Long), manifest format 4; a plum_id PLUM no longer holds gets <the appointee's own official page> for its evidence (H5); prod's dry run read twice (13: adopt 4, adopt_after_release 1, hold_not_stub 8; on eight scratch same_person lines all 13 write, Long on his role line); FIX-1498's owed look retired with a record", done: 2026-12-16}
  - {id: s5zd, kind: cc, ref: "cc-428", title: "the held members' supervised prod apply (FIX-1464, FIX-1480), on format 4: Craig's eight verdicts (each with its evidence page) committed to former-members-reviewed.tsv, the manifest built on prod and committed, his go, --apply, --verify, then the House re-read pass on his go", done: 2026-12-17}
  - {id: s5ze, kind: cc, ref: "cc-439", title: "the person linker joins the four sibling stubs on prod (FIX-1475): Inhofe's, Mullin's, Romney's and Sinema's earlier candidacies become records on their member's page; a manifest built on prod, Craig's go (everything: the four and Haaland's K4 pair), --apply (5 people, 10 links, 0 refused), --verify, his look", done: 2026-12-19}
  - {id: s5zf, kind: cc, ref: "cc-457", title: "the agency heads' evidence read (FIX-1527): Wikidata's agency and office pages beside the Senate's confirmations, six rules scored on prod's rows; no repair", done: 2026-12-23}
  - {id: s5zg, kind: cc, ref: "cc-459", title: "the agency heads' rule built behind a switch, dry until Craig's go (FIX-1527, FIX-1529)", done: 2026-12-23}
  - {id: s5zh, kind: cc, ref: "cc-461", title: "the Senate's confirmations read whole and keyed by their own Congress; a nominee takes by name only a row appointed at that agency (FIX-1531, FIX-1440's rule)", done: 2026-12-24}
  - {id: s5zi, kind: cc, ref: "cc-464", title: "agency-leadership's leftovers: Agriculture matched, the dead privileged line gone, a title's trailing comma", done: 2026-12-24}
  - {id: s5zj, kind: cc, ref: "cc-466", title: "the agency heads' switch on prod and the first applied run (FIX-1527)", done: 2026-12-24}
  - {id: s5zk, kind: cc, ref: "cc-469", title: "PLUM's own end ends a confirmation; PLUM's record kept beside it; a held row is active only with an open appointment (FIX-1541)", done: 2026-12-25}
  - {id: s5zl, kind: cc, ref: "cc-470", title: "the statute rows' delete built and rehearsed (FIX-1491); the CFPB's name matched; a former head keeps the office statement's title and dates; the PLUM Book's agency match read", done: 2026-12-25}
  - {id: s5zm, kind: cc, ref: "cc-472", title: "an official's page says Former in the role line and says when an ended record has no dates; the district page's Follow button and view count; Counties", done: 2026-12-25}
  - {id: s5zn, kind: cc, ref: "cc-474", title: "PLUM's ends, the held rows and the statute rows' delete on prod (FIX-1541, FIX-1491)", done: 2026-12-25}
  - {id: s5zo, kind: cc, ref: "cc-475", title: "the PLUM Book import: a row reads its current post, a confirmation's edge is left alone, Agriculture and Defense matched, a dry run (FIX-1548, FIX-1543, FIX-1545)", done: 2026-12-25}
  - {id: s5zp, kind: cc, ref: "cc-476", title: "one PLUM person one row; an ambiguous name takes the row appointed there; the import behind a switch with a prod key (FIX-1549); the OpenStates writer merges source_ids (FIX-1550)", done: 2026-12-25}
  - {id: s5zq, kind: cc, ref: "cc-477", title: "the governors' evidence read: two sources beside our states, whose row, where one shows", done: 2026-12-25}
  - {id: s5zr, kind: cc, ref: "cc-479", title: "the PLUM Book import's first run on prod: a row reads its current post, one person one row, Agriculture and Defense (FIX-1548, FIX-1543, FIX-1545, FIX-1549)", done: 2026-12-25}
  - {id: s5zs, kind: cc, ref: "cc-480", title: "the governors, from Wikidata's office holders by date, on rows of their own, behind a switch (FIX-1551)", done: 2026-12-25}
  - {id: s5zt, kind: cc, ref: "cc-482", title: "a governor's row is reached by its own pass only; the PLUM Book import takes no other source's row by name; a change of governor needs two days (FIX-1551, FIX-1555)", done: 2026-12-26}
  - {id: s5zu, kind: cc, ref: "cc-483", title: "the governors on prod (FIX-1551)", done: 2026-12-26}
  - {id: s5zv, kind: cc, ref: "cc-490", title: "people tied to a federal post by name alone: each pair read, the untie built (FIX-1469, FIX-1534)", done: 2026-12-26}
  - {id: s5zw, kind: cc, ref: "cc-491", title: "where a governor shows: the state's page with who is next, My representatives, the directory, the sitemap (FIX-1554)", done: 2026-12-26}
  - {id: s5zx, kind: cc, ref: "cc-495", title: "state campaign money: Illinois read end to end, each state's source and terms, what it would cost", done: 2026-12-26}
  - {id: s5zy, kind: cc, ref: "cc-496", title: "state campaign money: the page says it is not loaded yet; a governor's page is indexable", done: 2026-12-26}
  - {id: s5zz, kind: cc, ref: "cc-500", title: "the posts an untie would lose get a row of their own (FIX-1469)", done: 2026-12-26}
  - {id: s5zza, kind: cc, ref: "cc-501", title: "the officials directory lists people who hold office, and a state's legislators", done: 2026-12-26}
  - {id: s5zzb, kind: cc, ref: "cc-502", title: "federal posts untied from rows they were put on by name, on prod (FIX-1469, FIX-1534)", done: 2026-12-27}
  - {id: s5zzc, kind: cc, ref: "cc-504", title: "the daily refreshes the four page stores; search gives DC and the territories a level (FIX-1520, FIX-1558)", done: 2026-12-27}
  - {id: s5zzd, kind: cc, ref: "cc-505", title: "the directory lists only sources that know who serves; the graph's House map reads the sitting member (FIX-1553)", done: 2026-12-27}
  - {id: s5zze, kind: cc, ref: "cc-507", title: "who serves as a federal judge, from the Federal Judicial Center (FIX-1566)", done: 2026-12-27}
  - {id: s5zzf, kind: cc, ref: "cc-508", title: "who sits on a city council, from its own office records (FIX-1571)", done: 2026-12-27}
  - {id: s5zzg, kind: cc, ref: "cc-509", title: "a list page that timed out says so and is not held (FIX-1570)", done: 2026-12-27}
  - {id: s5zzh, kind: cc, ref: "cc-511", title: "judges and council members on prod (FIX-1573, FIX-1571)", done: 2026-12-28}
  - {id: s5zzi, kind: cc, ref: "cc-512", title: "serving judges indexed; marked rows named nowhere; a row whose record ends says so", done: 2026-12-28}
  - {id: s5zzj, kind: cc, ref: "cc-513", title: "three more list pages say they didn't load; an extra never holds the first byte; the nav's Donors link (FIX-1575, FIX-1576)", done: 2026-12-28}
  - {id: s5zzk, kind: cc, ref: "cc-514", title: "San Francisco's eleven say when their record ends; the Board's sources read", done: 2026-12-28}
  - {id: s5zzl, kind: cc, ref: "cc-517", title: "Illinois's state campaign money built and held (FIX-1563)", done: 2026-12-29}
  - {id: s5zzm, kind: cc, ref: "cc-518", title: "the cities' bills timed, a weekly pass built dry, and each list says how new it is", done: 2026-12-29}
  - {id: s5zzn, kind: cc, ref: "cc-519", title: "a held page is read as nobody; a strip not read is left out (FIX-1583, FIX-1584)", done: 2026-12-29}
  - {id: s5zzo, kind: cc, ref: "cc-520", title: "a state legislator no longer on their state's list has left, built dry; the 51 lists read (FIX-1550)", done: 2026-12-29}
  - {id: s5zzp, kind: cc, ref: "cc-521", title: "a city bill says what its clerk says; the clerk's word kept; the re-read timed", done: 2026-12-29}
  - {id: s5zzq, kind: cc, ref: "cc-522", title: "the cities' bills on prod, switched on (FIX-1587)", done: 2027-01-02}
  - {id: s5zzr, kind: cc, ref: "cc-523", title: "Illinois's seven by a reviewed file; Sr. is another person; the run fetches and removes its own files (FIX-1563)", done: 2026-12-31}
  - {id: s5zzs, kind: cc, ref: "cc-524", title: "Illinois's state campaign money on prod, loaded once by hand (FIX-1563)", done: 2027-01-01}
  - {id: s5zzt, kind: cc, ref: "cc-541", title: "Illinois's donor names decoded the same on every Node; the two tables' types", done: 2027-01-02}
  - {id: s5zzv, kind: cc, ref: "cc-542", title: "a city bill prints its clerk's own word; a former official says so in the description and share image; a state's former legislators in the directory", done: 2027-01-02}
  - {id: s5zzw, kind: cc, ref: "cc-543", title: "the search's source, the path finder and a body's list of bills, built and held (FIX-1589, FIX-1580, FIX-1603)", done: 2027-01-02}
  - {id: s5zzx, kind: cc, ref: "cc-544", title: "a body's closed bills by their last action; Illinois's monthly run built and held (FIX-1563)", done: 2027-01-02}
  - {id: s5zzz1, kind: cc, ref: "cc-546", title: "a nonprofit's officer is tied to no official by name; the stored ties' file held (FIX-1469)", done: 2027-01-02}
  - {id: s5zzz2, kind: cc, ref: "cc-548", title: "a LittleSis person is tied to an official by an id, never by the name; the repair designed on measured numbers (FIX-1469)", done: 2027-01-02}
  - {id: s5zzz3, kind: cc, ref: "cc-549", title: "LittleSis's repair built behind a switch and rehearsed on the clone (FIX-1469)", done: 2027-01-02}
  - {id: s6, kind: cc, ref: "", title: "wave 2: AI enrichment"}
---

# Record pages

The bill page and the officials page print what the record says and how much
of it is stored: a roll's recorded counts beside the source's own result
(FIX-1448), a measure's sponsor, cosponsors and actions, a member's bills
sponsored. The design of record is Cowork's wave-0 handoff (the mockup's
COLLECT blocks) and `handoff-2026-11-25e-app-lane-…` (the sizing).

- **cc-317** (wave 0) put votes for every voted type on the proposal page,
  one row per roll, through `proposal_vote_rolls(uuid)` (FIX-1447).
- **cc-325** made the officials page's vote breakdown say what it counts.
- **cc-327** (wave 1, the bill half) built the walker that fills sponsor,
  cosponsors, actions, real titles and introduced dates from congress.gov
  (`packages/data/src/pipelines/congress/bill-details.ts`, run by hand through
  `.github/workflows/bill-details.yml`; OPERATIONS §The bill-details walker),
  and re-keyed `proposal_actions` on `(proposal_id, source, source_key)`. Its
  prod fill did not run: `proposal_cosponsors` feeds the entity-connections
  rebuild's cosponsor arm, which would derive `co_sponsorship` edges (see the
  cc-327 report). FIX-1452 stays open until the voted measures are filled.

- **cc-328** made the cosponsor arm of the entity-connections crawl a merge
  (FIX-1456, `20261126007000`, on prod 2026-11-26 22:17:35Z), on Craig's
  ruling that `co_sponsorship` edges are wanted. It deployed the
  `bill-details-request` door and ran a 25-measure chunk on prod. That chunk
  read 21.9 s of database time a measure: the first-vote read plans as a
  backward scan of `votes_voted_at` (FIX-1459). So the dispatcher row was held
  (`0b631eaf` on `origin/feature/fix-328`). The chunk's 701 cosponsor rows
  give the next crawl cycle the first edges.

- **cc-329** took the first-vote read off that walk (`bdd69660`: its own
  statement behind an `OFFSET 0` fence, read only when the placeholder rule
  consults it; prod plans `votes_bill`). The cold worst case read 978 ms against
  its 500 ms bar, so no chunk ran. The merged cosponsor arm's first cycle wrote
  the 701 `co_sponsorship` edges (FIX-1456 on prod).
- **cc-330** accepted the ~1 s cold tail and ran the second 25-measure chunk:
  393 ms of database time a measure (max 3,703), against cc-328's 21,948
  (FIX-1459 on prod). Then it pushed the held row (`20261126008000`, 04:44:59Z
  11-27), so the dispatcher runs the fill: 15 minutes when 2 hours stale,
  voted measures first. The first dispatched run (06:05–06:21Z) stamped 132
  voted measures at 113 ms of database time a measure and reaped `succeeded:
  GHA` (FIX-1453 on prod). FIX-1452 stays open until the voted measures are
  filled.

The later steps have no prompt yet, so they carry no `ref`. How the
walker is scheduled is FIX-1453's (s3b). cc-318 made the CRS walker a dispatcher
unit and kept bill-details out on Craig's call: the dispatcher would start the
fill that waits on the edge decision. When that is decided, the row is one
INSERT and the request target one allowlist line and one Vercel cron (cc-318's
D3 / D8; OPERATIONS §The CRS walker as a dispatcher unit is the model). The
walker already reports `metadata.next_due_at` on an empty selection (cc-318 D7).
- **cc-331** built `public.vote_rolls` (FIX-1448, `20261127000000`): one row
  per federal roll with the source's own yea / nay / present / not voting,
  result, title and majority requirement, because `votes` stores only members
  with an `officials` row. The nightly writes the row for each new roll; the
  vote-rolls walker seeds every stored roll, reads the six Senate session lists
  (every Senate roll gets its result, the 1,893 empty ones included) and then
  the per-roll files. Its prod chunk ran at 43 ms of database time a roll, and
  its dispatcher row (`20261127001000`, its own group) runs it 15 minutes when
  2 hours stale. FIX-1448 stays open until the House is whole. cc-332 is the
  display.
- **cc-332** put both on the bill page, with no migration
  (`apps/civitics/src/lib/proposal-detail/vote-rolls.ts`, `bill-record.ts`).
  Each roll now prints the source's result with a requirement that has a
  fraction ("Result: Failed · two-thirds required"). Beside it are the official
  count (present and not voting only when the file carried them), "N of M
  member votes on record", the roll's title, a tie-breaker, and on final and
  advance rolls the clerk's party totals (FIX-1461). For federal bills and
  resolutions the page also prints: the shorter of the stored and short titles
  as the heading; the sponsor; the source's cosponsor count with the rows on
  record and their party split; the actions, one line per date and text; the
  policy area; and a "not collected yet" sentence for a measure the walker
  has not reached (FIX-1462). On prod at 11-27 23:50Z, 1,249 of 9,782
  congress_gov refs were stamped. 504 of those hold fewer cosponsor rows than
  the source counts, 450 of them in the 117th and 118th Congresses; each
  ref's `detail.cosponsors_unresolved` names the members who did not resolve.
  The officials page's "bills sponsored" waits for the whole fill (s5b).
- **cc-340** moved the Senate rolls whose session-list result reads against
  its own count to the front of the walker's Senate pick (FIX-1463). On prod at
  11-28 03:40Z there were 132 of them: 67 more-yeas rows under a negative word
  (three-fifths, two-thirds, a veto sustained, an acquittal) and 65 ties, 39 of
  them under an affirmative word. Its census
  (`docs/audits/2026-11-28-members-with-no-officials-row.md`) found at least 185
  members of the 117th–119th Congresses with no `officials` row. They account
  for 92.5 % of the House's missing member votes, which fall in the 117th and
  118th, and for every unresolved cosponsor and sponsor (FIX-1464). The census
  also found a second cause: 54 House rolls of May–June 2026 store a quarter
  of their votes (FIX-1465). The backfill is s5d's design.
- **cc-341** found FIX-1465 wider than 54 rolls. From about 04-24 to 06-09 the
  votes writer's member map held only the first 1,000 `officials` rows
  (FIX-545 fixed the read, nothing repaired the rolls). On prod at 11-28 that
  left 154 House rolls of the 119th short by more than 10 (19,735 votes) and
  four Senate rolls short (170). The 117th–118th House backfill of 04-29 ran
  inside the window: 43 sitting members with a row have no 118th vote and 35
  no 117th vote (FIX-1466). The re-read walker (`votes-reread.ts`) inserts
  what a stored roll's own file says it is missing and changes no stored row.
  Write 1 takes the 158 short 119th rolls from the terminal; Write 2, on
  Craig's go, takes every House roll from `votes-reread.yml`. The nightly now
  refuses a member map under its floor and a 119th roll under 97 % resolved
  (FIX-1467).
- **cc-342** put the guards in before any former-member row exists (FIX-1468).
  irs990's officer index resolves a shared name to its one active elected
  row, else to nobody; on prod at 11-28 that sends 1,980 of 2,943 shared keys
  to nobody. plum-book drops sitting members, links one row or none, and never
  writes a member's `is_active`. LittleSis binds a lone surname only on a
  first-name agreement. Its census
  (`docs/audits/2026-11-28-name-keyed-resolvers-census.md`) found existing
  bindings the rules would not choose: 12 of 58 irs990 officers, 69 of 191
  PLUM name links, and at least 31,354 of 41,443 LittleSis bindings. No run
  re-derives them (FIX-1469). It also found that **190 of the 192** members
  with no bioguide row already have an `officials` row, the FEC candidate stub
  that claims their `id.fec`. So s5d is mostly a promotion of those stubs,
  not an insert.
- **cc-344** built the promotion (FIX-1464). `former-members.ts` is the pure
  plan: the set and seven classes. `promote-former-members.ts` builds a
  manifest on the database it runs against, applies only `adopt` and
  `insert` (one guarded transaction a member), and reads the result back.
  The clone rehearsal put 181 stubs in `adopt`, 2 in `insert` and 9 in a
  hold. The re-read walker then put 2,646 votes on 134 adopted rows across
  twenty 2022 rolls.
  - **F5** needs the stub's cn cycle as well as its year. A 2024 file gives a
    sitting senator the seat's next election year.
  - **FIX-1472.** fec-bulk's match index does not see an inactive claimant,
    so an adopted `former` stub stops taking its CAND_ID's money. Decide
    FIX-1472 before the prod apply (cc-345, s5h).
- **cc-346** fixed FIX-1472. The match index now reads every row that holds a
  claim, active or not, and both name pools drop an inactive row at
  construction. On the clone all 212 indexable ids of the inactive
  claimants (181 of them the rehearsal's) resolve to their own row, and
  the name pools are byte-identical. Five ids an active row had taken as
  `fec_id` go back to their inactive owner; FIX-1474 owns the money
  already written there. The seat counts now take `tier = 'elected'`
  (FIX-1473). The run writes `inactive_claimants_indexed` to its sync row.
- **cc-349** put ruling R3′ into the script (FIX-1464). Every adopted stub
  becomes the member's `former` row. F5, its SQL and `hold_current_candidate`
  are gone, because no stored field marks a 2026 candidate. There are six
  classes now, and the dry run no longer reads promotion's populations. The
  manifest carries `# format: former-members/2`, and `--apply` and `--verify`
  refuse any other format or none, so cc-344's rehearsal manifest cannot be
  applied. The cycle-donation count is filled only under
  `--with-cycle-donations`. `--verify` reads one rule: every applied row is
  `former`, inactive, on one row, with its expected live id. cc-345 (s5h)
  runs it on prod.
- **cc-350** built the data half of one page per person (FIX-1475, Craig's
  P1–P6): two tables held at `supabase/held/`, and a linker that joins a
  person's rows by the feeds' FEC ids or executive.json and never by a name. On
  the clone it made 182 people with 379 links. Sanders' two presidential stubs
  are not among them, because the feeds do not list those ids; they go to the
  reviewed list, whose input is the 82-pair `--candidates` report.
- **cc-348** read the walkers on prod (12-01 02:45–02:51Z) and recorded three
  FIXes:
  - **FIX-1463:** no list-only Senate roll reads against its count, 39 rows
    carry the Vice President's tie-breaker, and HR 1's Senate passage is read.
  - **FIX-1448:** all 2,574 House rolls are detailed and every Senate roll is
    listed. No roll stores more rows than its source counts. The Senate
    trickle has 1,733 rolls left and ends about 12-14.
  - **FIX-1467:** three nightlies closed `complete` under the floor, and none
    refused a roll.

  FIX-1452 stays open. Every voted measure is stamped, but 739 stamped
  measures hold fewer cosponsor rows than the source counts, each short by
  members who did not resolve. 174 of those 186 members now have a row, and
  nothing re-resolves the stamps.
- **cc-352** wrote the code half of re-resolution:
  - **The votes re-read walker** takes `--pass <name>`, a cursor of its own
    (FIX-1481). cc-341 finished every House roll under the pass-less cursor,
    so the former members' House pass (s5o) needs a new name. On the clone,
    the first 30 House rolls of 2021 took 5,168 rows, 4,264 of them for
    officials carrying `former_member_promotion`.
  - **The bill-details walker** reads a stamped measure again when a member
    its stamp could not resolve now has exactly one `officials` row. The
    re-reads run after the unstamped voted measures and before the unvoted
    fill. On the clone, 13 re-reads added 21 cosponsor rows and one sponsor.
    Every re-read measure now equals the source's count except 119-S-3627,
    which waits on M001190 (no row). This reaches prod with the merge, on the
    dispatcher's next run. FIX-1452's record is the prod read after the
    re-reads drain.
- **cc-354** pushed the two person tables and ran the linker on prod (s5l).
  It made 27 people with 54 links, where the clone made 182 with 379. On
  prod, 158 of the clone's sibling stubs are merge shells: each stub's own
  FEC id is retired into `merged_fec_candidate_ids`, so K1 does not reach
  it. Whether K1 should read a retired id is for the prompt after it.
- **cc-361** (s5r) read the retired id when the member's own row claims it
  (Craig's R2). On prod that linked 265 merge shells: 242 new people and 13
  extended, so prod holds 269 people and 561 links (Collins, Wicker, Schiff
  and Marshall among them). One shell holds: Ruiz's points at a deleted row
  (FIX-1485).
- **cc-365** gave the linker a weekly read (Craig's Z2): the Sunday receipts
  file's §12 prints its dry run (drift rows, holds against the newest
  manifest, refused primaries) and writes nothing; the linker still runs by hand.
- **cc-359** (s5p) gave the vote-rolls walker the Senate casts by LIS id
  (FIX-1483) and pushed its switch on 12-03 at 05:18Z. From the next
  dispatched run, each Senate roll it reads takes the casts its file has and
  `votes` lacks, the former senators' first. The six held members' casts wait
  in each roll's stamp.
- **cc-355** (s5q) put a member's whole voting record on the officials page
  (FIX-1482): `official_votes_page` reads 50 a call in the page's order, or
  under a filter at most 500 examined, and the person page can call it as it
  is, with the primary row's id.
- **cc-358** ran the former members' House pass on prod (s5o): two runs read
  all 2,583 stored House rolls and inserted 189,225 votes, every one for the 158
  former members cc-345 promoted. The House now lacks only the eight held
  members' rolls (FIX-1464). FIX-1452 closed, and FIX-1466 and FIX-1481 were
  recorded on prod.
- **cc-363** read the app lane's records on 12-05 and recorded two on prod.
  - FIX-1466: the vote arm took the House pass in one 92.3 s unit at 06:47Z
    12-03.
  - FIX-1482: the Votes tab's route made six calls, the slowest 13.8 ms,
    with no cancellation.
  - The Senate casts were not recorded. The nightly had stored Lindsey
    Graham's casts on Darline Graham's row on 32 rolls of early 2025, and the
    walker added his own beside them (FIX-1486).
- **cc-367** (s5s) put every Senate writer on the LIS id (FIX-948) and
  repaired the Graham slot on prod at 09:05:20Z 12-05. It deleted the 32
  doubled rows and moved 292 rows to their own member: 269 of Lindsey
  Graham's casts off Darline Graham's row, and 23 of hers off his. Each
  Graham's Votes tab now holds only that senator's own casts.
- The person page (s5m) comes before the officials page's bills sponsored
  (s5b, P6). s5l pushes the tables and runs the linker on prod after cc-345
  (s5h), so the former members cc-345 adopts are already primaries when it runs.
- **cc-370** (s5m) built the person page; it changed no table, function or
  migration.
  - **The page.** The primary row's `/officials/[id]` lists every record linked
    to the person under Records, in a set order: offices held now, then
    offices that ended, then campaigns. Each row carries its own figures, its
    source and why it is linked. When two or more records hold money, a sum
    line under the rows is labelled as a sum across them.
  - **The header** names the current role (Vance: Vice President). The tabs and
    the money figures stay the primary record's own, and their labels say so.
  - **The 307.** Another record's URL answers 307 to the person's page at that
    record's row, from a second middleware list. `?record=1` keeps the record's
    own page, which then names the person and canonicalises to that page.
  - **Not yet.** Search, the directory, the sitemap and the graph still list
    each record on its own (filed at landing). The reviewed list (X1) is still
    to come; the page prints any link kind it does not know as stored.
  - The runbook is OPERATIONS §Person links, "The person page and its 307".
- **cc-374** read the app lane's records on 12-07 and recorded five on prod.
  - FIX-1486: a day after the repair, nothing is left to move. Each Graham's
    vote edges match that senator's own rows: 97 Senate votes for Darline
    Graham, 2,138 for Lindsey Graham.
  - FIX-1483: 46 runs of the Senate casts walker inserted 5,838 votes and
    refused none. 856 rolls are left in queue A, which ends about 12-13.
  - FIX-1456: each of the eight cosponsor units since 12-01 wrote exactly
    the rows that existed before it.
  - FIX-1472: Sunday's fec-bulk run indexed 257 inactive claimants and made
    no row on a former member's id.
  - FIX-1459: 487 ms of database time a measure over 3,687 measures, settled
    on Craig's ruling.
  - Not recorded: FIX-948, because no nightly has written a Senate roll since
    the key landed, and FIX-1453, because three bill refs have lost their
    proposal and can never be stamped.
- **cc-375** (s5t) took term dates from the congress-legislators feed
  (FIX-1487). The officials phase writes the first day of a member's unbroken
  service in the chamber, and a departed member's real end. The pages never say
  "present" of a record that has ended, and a person's header lines all
  describe the record its role line names. The runbook is OPERATIONS §Term
  dates.
- **cc-377** (s5u) gave the linker its reviewed list and its Wikidata key
  (FIX-1475). The list is a file in the repo, one line a pair of source keys
  with a verdict, a date and an evidence URL; adding a line is a commit. On the
  clone all 18 `link` lines link, the president's campaign stub joins his seed
  row as his page, and K4 joins four executive rows to their members by the
  feeds' Wikidata id. K4 reads only a `wikidata_id` the agency-leadership
  pipeline created; a `Q` in `plum_id` can come from a name match and decides
  nothing. Prod holds neither new kind yet, so its dry run (34 links, 13
  people) waits on s5v. The runbook is OPERATIONS §Person links.
- **cc-378** (s5v) put the reviewed list and the Wikidata key on prod on
  Craig's go (FIX-1475). One push carried the two new link kinds and, behind
  them, the delete of the 16 bill refs whose proposal is gone (ruling F; their
  rows are kept in `docs/audits/2026-12-08-fix1453-refs-with-no-proposal.tsv`).
  The apply then wrote the 34 links of a manifest built on prod that matched
  cc-377's row for row: 13 new people, 6 people extended, nothing refused.
  Prod went from 269 people and 561 links to 282 and 595. The president's
  campaign stub now belongs to his page, and Rubio, Zeldin and Zinke each have
  their executive row on their member page. What is left is owned elsewhere:
  the 61 pairs of members with no bioguide row (FIX-1464's held members), and
  search, the directory, the sitemap and the graph (FIX-1488).
- **cc-376** read the app lane's records on 12-09 and recorded three on prod.
  - FIX-1487: the 12-08 nightly wrote term dates from the feed. It set 539
    sitting rows and kept none, and re-dated 158 departed rows, one with its
    end held back (Gomez). Both Grahams' rows read as planned, and the dry run
    after it plans nothing.
  - FIX-948: the same nightly stored the Senate's rolls 294–296. All 300
    votes resolved through the LIS key, with no member unresolved, and the
    out-of-term dry run plans nothing.
  - FIX-1453, on ruling F: nothing is unstamped, each of the unit's rests
    held, and no ref is left without a proposal.
  - Not recorded: FIX-1490. Its fix (cc-382) has not landed, so the tenure
    tag still counts years to today on 176 of the 183 departed rows.
- **cc-382** (s5w) put the tenure tag on the page's clock (FIX-1490): a
  former member's tag counts to their end, and an ended record with no end
  on record gets none. On the clone no sitting row moved and 146 of 395
  departed rows changed bucket; the first nightly after the landing is the
  receipt.
- **cc-386** (s5x) built one search result a person and held it (FIX-1488).
  `supabase/held/fix1488_person_search_rows.sql` writes, under a switch row,
  one index row a person: the page row's own name and figures, the label of
  the header record, an "also" list of the other records and their names to
  match. On the clone 197 results left, "adam schiff" found Schiff's page row
  instead of his two candidacies, and with the switch off every row equalled
  today's. On prod 47 results would leave. Nothing is pushed and no reader
  uses it; s5y pushes it and s5z ships the readers. Runbook: OPERATIONS
  §Person links, "One result a person".
- **cc-391** (s5y) pushed it, inert, as two files at 02:18Z 12-11 (FIX-1488).
  It took 1.5 s, and search answered byte for byte as before; the sitemap's
  first 2,500 now list 0 linked records where there were 56. The switch stays
  off and no reader uses the columns; s5z is next.
- **cc-392** read the app lane's records on 12-11 and recorded three on prod.
  - FIX-1490: the 12-09 and 12-10 nightlies ran the tenure tag on the page's
    clock. Suozzi, Kim and Schiff read sophomore, and McCarthy reads senior
    with 16 years. All 182 tagged former members count to their end, and
    Gomez, with no end, has no tag.
  - FIX-1434: Craig's look at /graph with no entity "loaded very fast".
  - FIX-1435: Craig's look at Roger Marshall's Full Record graph. It opened on
    him with more than a thousand connections drawn. Its slowness is filed on
    its own.
  - The four looks of 12-08 (20:22–20:30 PST), in Craig's words:
    - the Full Record graph "loaded, but with tons of connections (like
      1k+?) - very slow", and "~10sec to load, then jittery graphics due to
      all the nodes moving";
    - /graph with no entity "loaded very fast";
    - Sherrod Brown's Votes tab under the 117th / 118th filter "good";
    - the two Graham Votes tabs "good".
  - Read and filed, not fixed: the search index has no state for 234 of the
    539 sitting members. Runbook: OPERATIONS §Person links, "The index's
    state".
- **cc-393** (s5z) shipped the readers (FIX-1488): inert in search until the
  switch, while /officials lists a person once and the graph picker drops
  shells from the deploy on; the clone was switched on, then put back because
  a former-members clone case reads Vance's one row as wrong (s5zb fixes it).
- **cc-397** read the app lane's records on 12-12 and recorded none, because
  FIX-1488 is open. The first daily rebuild on the new body (06:03Z 12-11) took
  153.1 s against 169.1 the day before. It left 33,202 officials, both new
  columns empty and 'schiff' at 2 rows. The bill-details unit stamped the 12-10
  nightly's 41 measures at 04:10Z 12-11. The 12-11 nightly's 27 wait for the
  unit's 06:21Z 12-12 run.
- **cc-400** pushed FIX-1496 at 07:22:13Z 12-12: the index reads an official's
  state from the jurisdiction (236 rows gain one at the 12-13 daily, none
  loses or changes one). The former-members case reads a person's row by its
  header record, and the clone stays switched on for the look.
- **cc-415** (s5zc) wrote the code half for FIX-1464's 13 held members, under
  Craig's rulings H1–H3 of 12-12. Manifest format 3.
  - Two or more stubs: the stub holding the last chamber's id is adopted.
    The others are siblings, never written, and the linker's K1 joins them.
  - A `plum_id` stub is adopted only on a `same_person` line of the new
    `former-members-reviewed.tsv`. It lands empty, and the dry run prints
    PLUM's name, title and agency for each such stub.
  - Menendez: `adopt_after_release` takes the father's id off the son's row
    and adopts the father's stub, in one transaction. The id goes onto the
    adopted row's prior ids.
  - The clone rehearsal adopted Inhofe, Mullin, Romney, Sinema and Menendez,
    and left them adopted. `--verify` held, and the siblings were unmoved.
    Mullin's adopted row took 30 House votes of 2021 under pass
    `cc-415-former-members`.
  - A scratch list showed Bishop, Molinaro and Waltz adopting. Long stays
    held on his stub's role (`Candidate for Senator` on an H id).
  - Long's, Molinaro's and Waltz's `plum_id`s are no longer in today's PLUM
    file.
  - The release ran as plain SQL inside one rolled-back transaction.
  - The apply on prod is s5zd.
- **cc-426** (s5zc1) built Craig's rulings of 12-15 and read prod's dry run
  twice. Manifest format 4.
  - A stub held on its role alone adopts on a guarded role line. Billy Long's
    stub (`Candidate for Senator` on `H0MO07113`) is set to `Candidate for
    Representative` in the member's one transaction, just before the adopt.
  - Under a `plum_id` the PLUM file no longer holds, the line to complete
    asks for the appointee's own official page.
  - Prod, as the empty list stands: 13 members, `adopt` 4, `adopt_after_release`
    1, `hold_not_stub` 8 (the eight `plum_id` stubs, "not reviewed").
  - On a scratch list of eight `same_person` lines all 13 write, Long on his
    role line. Long's row on prod reads as the clone's.
  - FIX-1498's owed look is retired with a record (Craig's ruling 3).
  - s5zd waits on Craig's eight verdicts.
- **cc-428** (s5zd) applied the 13 held members on prod, on Craig's go, and
  ran the House pass `held-members` on his second.
  - His eight verdicts of 12-15, all `same_person`, are the reviewed list's
    eight lines. The F2 test that pinned the list empty now pins those eight.
  - The apply (00:57:01–06Z 12-17) wrote 13 and refused 0: 12 adopts, Long
    on his role line, and Menendez after the release of `H2NJ13075`.
    `--verify` held 13 of 13, and a second dry run's set is 0.
  - The pass inserted 8,564 House votes, each member's count equal to
    cc-358's unmatched one, and no row to anyone else.
  - FIX-1464 and FIX-1480 are recorded. The linker's joins of the four
    sibling stubs and the day-after read are next.
- **cc-439** (s5ze) ran the person linker on prod, on Craig's go, from
  manifest 5, built there at 07:06:34Z 12-19. No code changed.
  - Each of Inhofe, Mullin, Romney and Sinema is now a person: the adopted
    row as its primary, and the sibling stub as a `feed_fec_id` record on the
    same page. Haaland's DOI row joined her adopted row by K4, because her
    member has a bioguide row now. That made 5 people and 10 links, with 0
    refused.
  - The tables went from 282 people and 595 links to 287 and 605.
    `--verify` held, and a second dry run planned nothing.
  - Menendez's two holds left with the four's. 23 holds remain (11 keys
    `hold_no_primary`, and Ruiz), none of them new.
  - Craig's look: "as expected". Mullin's page lists his House candidacy,
    and the stub's URL lands on it.
- **cc-450** (s5zb) switched FIX-1488 on, on prod, on Craig's go ("go —
  switch on"). The switch row was written at 01:17:28Z 12-22 from
  `scripts/fix1488-switch-on.sql`, behind the gate (claim 5.9 s). Its
  rollback is `scripts/fix1488-switch-off.sql`.
  - Prod's premises read first: 287 people and 605 links, all 287 person
    rows qualify, and there are no anomalies.
  - With the switch on, 52 results leave search (other records of 49
    people) and 0 rows enter. The 06:03Z 12-22 daily wrote 33,454
    officials; the index held 33,437 before it.
  - FIX-1488 closed on cc-452: that rebuild's read, and Craig's look, "all as
    expected" (OPERATIONS §One result a person, "The switch on prod").
- **cc-457** (s5zf) read the evidence for the agency heads (FIX-1527) and scored
  six rules on prod's 19 active heads: `docs/audits/2026-12-23-agency-heads-evidence.md`.
  Nothing was repaired; the rule is Craig's to choose.
- **cc-459** (s5zg) built the rule Craig chose into agency-leadership, and ended
  the two passes' closing of each other's edges (FIX-1529). It is proved on the
  clone: six current heads, and a repeat run writes nothing. On prod the pass
  runs dry until its switch row is written (OPERATIONS §Who heads an agency).
- **cc-461** (s5zh) made that pass read the whole Congress (FIX-1531): 532
  confirmations against 265 on the clone, the January 2025 cabinet's among them.
  A nominee now takes by name only a row already appointed at the agency, which
  is the rule FIX-1440 asked for. The rows already split are not merged.
- **cc-464** (s5zi) matched Agriculture's 14 confirmations (FIX-1537): a leading
  "U.S." is not part of an agency's name. The pass keeps 546 on the clone, and
  its plan file lists the 38 organizations it does not match.
- **cc-466** (s5zj) switched the pass on, on prod, on Craig's go, and ran it once:
  983 writes, the six heads, 13 people who stopped, and a dry run after it that
  planned nothing. FIX-1527 stays open: two people's edges read ended with the end
  unknown. The 18 statute rows were left as they are.
- **cc-469** (s5zk) made a confirmation end on the PLUM Book's own end of that post
  (FIX-1541), and keep PLUM's record beside it. On the clone eleven people read as
  having left, Bondi and Chavez-DeRemer months earlier than before. Prod's code is
  the same from the landing on; prod's records wait for the restore, a supervised
  prompt.
- **cc-470** (s5zl) built the delete of the 18 rows named after laws (FIX-1491) and
  ran it on the clone; prod's is a supervised step. It matched the CFPB's one
  confirmation (FIX-1544) and gave Penny Pritzker's row the office statement's title
  and dates (FIX-1546). It read why the PLUM Book import holds no post at Agriculture
  or Defense, and filed it: FIX-1545.
- **cc-474** (s5zn) did both on prod, on Craig's go: 203 PLUM records put back, one
  applied run of 40 writes that ended the same eleven, the 18 rows named after laws
  deleted, and the agency pages refreshed once. Craig's looks were good, which closed
  FIX-1527. Makary, Reitz and Slater still read as serving, until the import runs there.
- **cc-475** (s5zo) repaired that import: a PLUM Book row reads its person's current
  post with its dates, on every import (FIX-1548), a confirmation's edge is left alone
  with PLUM's record beside it (FIX-1543), and Agriculture, Defense and four more agencies
  are matched (FIX-1545). It has a dry run and a plan file. Proved on the clone; prod's
  first import with it is forced by hand, supervised.
- **cc-476** (s5zp) made that import give one new person one row, and an ambiguous name
  the row already appointed at the agency (FIX-1549). A person the file dropped stops
  reading as serving. It writes only behind a switch, and has a prod key under the claim.
  The OpenStates writer keeps another source's id on a legislator's row (FIX-1550). Proved
  on the clone; prod's import is the next prompt's: the plan, the switch, the import, the
  pass.
- **cc-479** (s5zr) ran that import on prod, on Craig's go: the switch row, 10,148 writes,
  0 failed, the pass, which ended Makary, Reitz, Slater and Caggy, and one refresh of the
  agency pages. PLUM Book rows that read Former while serving went from 817 to 0. The
  switch stays on: a week PLUM's file changes is imported unattended.
- **cc-480** (s5zs) built the governors' pass: who holds each state's governorship today,
  by Wikidata's office and by date, on a row and in an office of its own (OPERATIONS §Who
  is a state's governor). It landed dry and FIX-1551 stays open: the PLUM Book import, by
  name, and agency-leadership, by Q id, can each reach a governor's row. Both have to leave
  it alone before the switch.
- **cc-482** (s5zt) made every pass that looks a row up by name or by Q id leave a governor's
  alone, and gave the PLUM Book import the nominee's rule: another source's row is taken by
  name only where it is already appointed. A change of governor is written on the second
  day's word. The clone holds the 56 with the switch on; prod's switch is the next prompt's.
- **cc-483** (s5zu) switched the governors on, on prod, on Craig's go: 56 offices and 56
  people, 0 failed, and a dry run after it that planned nothing. The nightly writes from
  then on; the first changes are Michigan's and New Mexico's on 2027-01-01. Where a governor
  shows beyond search and the office's own page is FIX-1554.
- **cc-490** (s5zv) read the 197 people on prod whom a federal post was tied to by name
  alone, and proposed a verdict for each: 51 the same person, 41 not, 105 unknown. It built
  the untie from that file and proved it on the clone. The verdicts are Craig's; the untie on
  prod is the next, supervised prompt's, with a way to put back 31 posts PLUM no longer lists.
- **cc-491** (s5zw) put the governor where people look: at the top of the state's page, with
  who takes office next once Wikidata has said it on two days, in My representatives, in the
  directory and in the sitemap (OPERATIONS §Who is a state's governor, "Where a governor
  shows"). FIX-1554 closed; search's missing level for the District and the territories was
  split off it.
- **cc-495** (s5zx) read what state campaign money would take, and loaded nothing: Illinois whole,
  from the state's own files (171 of our 178 officials there matched to a committee, 12 MB in
  Postgres for the first 100 donors a cycle), and every state's source and words on reuse
  (docs/audits/2026-12-26-state-campaign-money.md). Five states are ready on what was read. For
  15 more, whether this site is "commercial" comes first, and that is Craig's and a lawyer's.
- **cc-496** (s5zy) made a governor's and a state legislator's page say that state campaign
  money isn't loaded yet, where an empty donor list read as "took no money", and took the
  noindex off a governor's page (FIX-1561; OPERATIONS §Who is a state's governor, "State
  campaign money is not loaded"). The words are picked by the row's source.
- **cc-500** (s5zz) built the restore: a post the untie takes off, and nothing puts back, gets
  a row of its own from the untie's kept output, last in the order (OPERATIONS §Who heads an
  agency, "The restore"). All 31 of prod's came back in the rehearsal on the clone. It read the
  22 pairs left with a post open today; in all 52 are the same person, 45 not, 100 unknown. The
  untie on prod is cc-502's, supervised.
- **cc-501** (s5zza) made /officials list the people who hold office, where it had the first
  1,000 names of a table that is mostly candidates (FIX-1565): 809 on the clone, all 537 sitting
  members of Congress among them, and a state picked brings its legislators. Candidates and
  agency appointees left the page for the search, which the page links to. Who is in it, by
  source and tier, is `apps/civitics/src/lib/officials-directory-read.ts`.
- **cc-502** (s5zzb) untied them on prod, on Craig's go: 154 posts off 145 rows, 111 back on a
  row of the appointee's own, 12 given way to another post of theirs, 31 restored. The 52 pairs
  read as one person stay tied. FIX-1534 closed; FIX-1469 keeps its irs990 and LittleSis halves
  (OPERATIONS §Who heads an agency, "On prod (cc-502, 2026-12-27)").
- **cc-504** (s5zzc) gave the four page stores an owner: the 06:03Z daily refreshes them, four
  units more, 56.5 s of its 223.2 s on prod the first morning (FIX-1520). Until then a hand had
  to run each one. The search index gives the District and the territories the level `state`, so
  the State filter finds their officials: 102 on prod had none (FIX-1558). On /search their own
  rows print "Federal district" and "Unincorporated territory"; an official's row there prints
  State (OPERATIONS §The page caches and the sitemap's officials set; §The index's level).
- **cc-505** (s5zzd) took 156 federal judges and 11 San Francisco supervisors off /officials,
  whose sources do not record when someone left (FIX-1569): 642 people on the clone, and the
  page says who is left out. A judge comes back when cc-507's pass gives the row an `fjc_nid`.
  The graph's House map colors a district by its sitting member, by state and number
  (FIX-1553, `apps/civitics/src/lib/district-maps/map-officials.ts`): 80 blank districts
  became 4, all vacant.
- **cc-507** (s5zze) took who serves as a federal judge from the Federal Judicial Center's list,
  where a missing end date had been read as serving: on the clone 32 of 156 had left. The Supreme
  Court reads its nine and each court of appeals its seats, 111 judges got a row, and
  CourtListener's writer keeps other sources' ids (FIX-1566). It is dry on prod until its switch
  is on, supervised (OPERATIONS §Which federal judges serve).
- **cc-508** (s5zzf) took who sits on Seattle's, San Francisco's and Austin's councils from their own
  office records, behind a switch that is off on prod: 102 people ever did, and 1,546 of our rows are
  of people who did not (FIX-1574). OPERATIONS §Who sits on a city's council.
- **cc-509** (s5zzg) made the four pages that read searchParams answer 500, and say "This page
  didn't load", when their own list timed out: /officials, /proposals, /institutions and
  /jurisdictions printed "0 officials" and the like on a 200 the edge held for five minutes
  (FIX-1570). `degraded-render.ts` says which page calls which helper. They have no
  `loading.tsx`: the skeleton is drawn on the page while a filter is pending, and a nav link
  marks itself on the click. An in-app click's answer is not held for these four. Left to do:
  /agencies, /commons and /investigations (FIX-1575).
- **cc-511** (s5zzh) turned both passes on on prod, on Craig's go: 235 judges and 20 council members
  serve, 34 people stopped reading as serving judges, and 1,546 city employees as council members
  (FIX-1573, FIX-1571, FIX-1574; `docs/audits/2026-12-27-judges-and-councils-prod.md`). San
  Francisco shows nobody serving until another source is found. An official with nothing but
  withheld edges left the sitemap (FIX-1577). The graph's picker and a donor's page still printed
  a city employee's old title until cc-512.
- **cc-512** (s5zzi) indexed the 235 serving judges' pages and put them in the sitemap, as the
  governors' are (`holdsIndexedOffice`). It left a row marked never a council member out of every
  read of `officials` that could name one (FIX-1579): `council-member.test.ts` fails on a read that
  is neither filtered nor explained. A row that carries `metadata.record_ends` (cc-514) reads
  "Supervisor when the city's record ends, November 2018", and its council's page lists who was on
  it then (`record-ends.ts`). Left to do: the path finder writes its names in SQL (FIX-1580).
- **cc-513** (s5zzj) gave /agencies, /commons and /investigations the same 500 (FIX-1575), and
  the render guard now sees any index the edge holds, however it came to be rendered per
  request. The seven list pages send themselves when their list is here: with trending and tags
  held, /proposals' first byte went from 6.2 s to 0.1. What comes later is drawn in room kept
  for it (`components/Late.tsx`). Four reads are still awaited, as their height or rows are not
  known before: /proposals' closing-soon tab and AI summaries, /jurisdictions' featured places,
  /officials' person links. The nav's Donors link opens the search on them (FIX-1576). Left to
  do: the home page and the dashboard still say "none" when a read timed out (FIX-1584), and a
  signed-in reader's own view of an investigation is held for everyone (FIX-1583).
- **cc-514** (s5zzk) stopped a dead feed from ending anybody: eleven San Francisco supervisors had read
  as having left on dates the clerk wrote ahead, and their rows now say the city's record ends on
  2018-11-16 (FIX-1578), on prod since 03:24Z 12-28, on Craig's go. Nobody reads as serving there yet.
  Left to do: the Board from the city's Legistar site (FIX-1585;
  `docs/audits/2026-12-28-san-francisco-board-sources.md`). The Board turns over on 2027-01-08.
- **cc-517** (s5zzl) built Illinois's state campaign money and held it (FIX-1563): two tables of its own,
  loaded on the clone for 171 of our 178 officials there, dry until a switch is on, with a workflow that
  starts by hand only. No page reads them and prod has neither table. The order for prod is in OPERATIONS
  §State campaign money, Illinois. Left to do: that order, and Craig's verdicts on the seven not loaded
  (`docs/audits/2026-12-28-il-campaign-money-not-loaded.md`). The legislature turns over on 2027-01-13.
- **cc-518** (s5zzm) timed the cities' bills on the clone and built their weekly pass, dry until a switch
  is on (FIX-1587). The ingest had never stored an agenda item or a vote: it asked the wrong address.
  Seattle's council votes now come in, 3,767 since April on the clone; Austin's feed has none. A city's
  page says when its newest bill was introduced, and San Francisco's that its bills end in 2020. Left to
  do: the supervised run on prod (OPERATIONS §The cities' bills; numbers in
  `docs/audits/2026-12-28-legistar-bills-timed.md`), and a class for committees' votes, which the pass
  leaves out.
- **cc-521** (s5zzp) made a city bill's status say what its clerk says (FIX-1588): failed and withdrawn
  bills had read as vetoed, and 5,152 the Seattle council adopted or confirmed as introduced. The clerk's
  own word is on the row, `metadata.legistar_status`. Every bill's state was read again on the clone; on
  prod that goes after the switch and before the catch-up (OPERATIONS §The cities' bills). Left to do, for
  the app: the pages print "Enacted" for an appointment confirmed and for minutes adopted, and could print
  the clerk's word instead (`docs/audits/2026-12-29-legistar-bill-states.md`).
- **cc-520** (s5zzo) built the pass that marks a state legislator who has left, dry until a switch is on
  (FIX-1590): whoever their state's own list no longer names. Prod shows 697 of them as serving, 202 in New
  Hampshire. Left to do: the supervised run on prod (OPERATIONS §Who serves in a state legislature). The
  lists run one to three weeks behind, so January's new members come late
  (`docs/audits/2026-12-29-state-legislators-lists.md`). FIX-1550 was cc-476's already.
- **cc-522** (s5zzq) put the cities' bills on prod and switched the weekly run on, on Craig's go (FIX-1587):
  1,940 bills, 313 meetings, 5,715 agenda items and 3,767 Seattle council votes came in, and 5,212 stored bills
  changed status to what their clerk says (`docs/audits/2027-01-02-legistar-bills-prod.md`). Left to do: the
  clerk's own word on the pages (cc-521's note above), and a class for committees' votes (FIX-1594).
- **cc-523** (s5zzr) took the last seven of Illinois's 178 officials, each to one committee Craig named, and
  loaded all 178 on the clone (FIX-1563). A donor filed "Sr." is no longer the official, and one filed "Jr." or
  "III" is only where the state's own record has the official so. The run fetches the state's files itself in
  sittings under ten minutes and removes them by a flag. Left to do: the order for prod (OPERATIONS §State
  campaign money, Illinois), then the page. A council committee's votes are filed on their own (FIX-1594).
- **cc-524** (s5zzs) put it on prod, on Craig's go: two tables, 1,103 rows of totals for 180 officials and
  90,682 donor rows, from the state's files of 31 December 2026. The state's site answers a GitHub runner, but the
  runner's Node 20 misreads curly quotes and dashes, and its run left 32 donor names on prod with a control
  character. Left to do: the decoding in `files.ts`, then the monthly slot with its registry row and the
  canary's line, then the page, which needs the two tables in `packages/db/src/types/database.ts` first.
- **cc-541** (s5zzt) gave that decoding a table of its own (FIX-1599), so a run stores "Casey’s General Store" on
  any Node, and a run now refuses a name with a control character. The two tables are in
  `packages/db/src/types/database.ts`. Left to do: a run on prod, which puts the 32 names right, then the monthly
  slot with its registry row and the canary's line, then the page.
- **cc-414** (s5b) gave a member's page a Bills tab (FIX-1512): the measures
  they sponsored, then cosponsored, counted by Congress and labelled as what is
  on record here, with a link to their Congress.gov page; one route, two indexed
  reads, no migration (OPERATIONS §The Bills tab's read).
- **cc-405** read the app lane's records on 12-13 and recorded two on prod:
  FIX-1475 on Sunday's §12 (people 282, links 595, drift 0, 0 new and 0 gone)
  and FIX-1496, which closes: the 06:03Z 12-13 daily ran on `fd45f82f…` in
  153.9 s and left 0 of 538 sitting members without a state in the index (233
  the day before). The bill-details unit stamped the 27 at 06:25Z 12-12 and has
  0 of 9,400 unstamped. On prod the 17 double-encoded counties are cc-413's 17,
  the five map digests equal the baked files', no official profile summary is
  stored, and Eleanor Holmes Norton's 874 cosponsored rows are the Bills tab's
  largest read (median 134).
