# LittleSis ingestion pipeline (FIX-251)

## Attribution — required by license

> Data ingested by this pipeline is sourced from **LittleSis**
> (<https://littlesis.org>), a project of the Public Accountability Initiative.
>
> LittleSis data is licensed under the **Creative Commons
> Attribution-ShareAlike 4.0 International** license:
> <https://creativecommons.org/licenses/by-sa/4.0/>
>
> Any derivative dataset Civitics publishes that contains rows derived from
> LittleSis (rows in `external_relationships` where `source='littlesis'`, plus
> any `entity_connections` edge whose `evidence_source='external_relationships'`
> aggregates a LittleSis row) **must also be licensed CC-BY-SA 4.0 and
> attribute LittleSis**.

The attribution string is also embedded in the pipeline source
(`util.ts:ATTRIBUTION`), the migration that creates `external_relationships`
(`supabase/migrations/20260511000001_external_relationships.sql`), and the
RPC extension migration. Any new surface that exposes LittleSis-derived edges
to end users must surface attribution per CC-BY-SA 4.0.

## What this pipeline ingests

LittleSis publishes two daily-ish gzipped JSON bulk dumps:

- `entities.json.gz`        — every person + organization in LittleSis (~600k records)
- `relationships.json.gz`   — every relationship between them (~1M+ records)

We ingest a **2-hop** subset of that graph:

1. **0-hop edges** — both endpoints already exist as Civitics entities
   (officials, financial_entities). These are the highest-value rows.
2. **1-hop entities** — LittleSis entities one edge away from a known
   Civitics entity. These are inserted as new `financial_entities` rows
   keyed via `external_source_refs` (source='littlesis').
3. **2-hop edges** — relationships between any combination of the anchor
   set and the 1-hop set.

LittleSis category 5 (Donation) is intentionally dropped — FEC bulk is
authoritative for campaign donations and overlapping rows would skew totals.
See `util.ts:SKIPPED_CATEGORIES`.

## Category → connection_type mapping

| LittleSis cat | Name        | connection_type     | Notes                                |
|---------------|-------------|---------------------|--------------------------------------|
| 1             | Position    | `appointment`       | reuses existing enum                 |
| 3             | Membership  | `member_of`         | new in migration `…000000`           |
| 5             | Donation    | **DROPPED**         | FEC authoritative                    |
| 6             | Transaction | `business_partner`  | reuses existing enum                 |
| 7             | Lobbying    | `lobbying`          | deduped vs FR.lobbying_spend in RPC  |
| 10            | Ownership   | `owns`              | new                                  |
| 11            | Hierarchy   | `parent_of`         | new — entity1 is parent of entity2   |
| 12            | Generic     | `affiliated_with`   | new — weakest strength               |

## Matching is deterministic-only

No AI in the default code path (`matcher.ts`).

**An id ties a person to an official, and a name never does** (FIX-1469). Each
entity's `attributes` say who a politician is:

| LittleSis | our `officials.source_ids` | `metadata.by` of the tie |
|---|---|---|
| `extensions.ElectedRepresentative.bioguide_id` | `congress_gov` | `bioguide` |
| `extensions.PoliticalCandidate.house_fec_id`, `senate_fec_id`, `pres_fec_id` | `fec_candidate_id`, `fec_id` | `fec` |
| `qid` | `wikidata_id` | `wikidata` |

- The surname has to agree too, by the name, `name_last` or an alias. One person at
  LittleSis carries another member's bioguide id. If it does not agree, the person is
  queued as `id_surname_disagrees`.
- Two rows hold the ids (one person's two candidacies): the row with a bioguide id.
  With none, or two, nobody is tied, and the person is queued as `id_two_rows`.
- A row merged into another is no candidate. A governor's row is, by its Wikidata id.
- `misattributed_fec_id` is never read.

A tie stored before this rule still wins (`known` in `pass1AnchorMatch`), until the
repair in `docs/audits/2027-01-02-littlesis-ties.md`. It has no `metadata.by`.

### The ids switch

`pipeline_state.littlesis_ids_apply`, exactly `{"enabled": true}`, is read once at the
start of a run, printed, and kept on the run's `data_sync_log` row as
`metadata.ids_apply` (cc-549). Absent, or any other value, a run ties people as the rest
of this section says. A switch that cannot be read fails the run. On:

1. **An id beats a stored tie to a `financial_entities` row.** The person's tie, and the
   relationships the file still lists, move to the official. A relationship LittleSis has
   since dropped stays on the old row: nothing stored says which person it was.
2. **A name ties no person to any row.** No donor is asked for by name, and neither is
   `resolve_entity_by_canonical`. Two people of one name get two rows. A person with no
   tie first takes the row an earlier run made of them, which carries their id in
   `metadata.littlesis_id`: of several, the one a relationship points at, else the lowest
   id, and none that another LittleSis person is tied to. Only then is a row made.
3. **A stored tie to a `financial_entities` row that no id contradicts stays.**

Orgs are matched alike in both. The row's `metadata` then also says `ids_moved`,
`own_rows` and `new_rows`. The switch goes on with the release, never by itself first:
`docs/OPERATIONS.md` §LittleSis's repair.

Everyone else, by `canonicalizeEntityName` (the cross-pipeline normalizer from
`fec-bulk/writer.ts`):

- **high** — an org: one row of the canonical name
- **medium** — a donor: one row of the name, and no official of the surname. It is the
  name alone, whatever the state or the employer. Not with the ids switch on
- **queue** — the name fits an official: `name_only` when it fits one, by the surname and
  the first three letters of the first name, else one of the older reasons. Or several
  donors or orgs hold the name
- **miss** — none of these. Missed and queued alike, the entity becomes a hop-1
  `financial_entity` if something we hold has an edge to it

**What is stored for review** in `external_relationships_review_queue` is a person an id
points at and something holds back: `id_two_rows` and `id_surname_disagrees`
(`QUEUED_REASONS` in `writer.ts`, cc-549). Every other reason is a shared name and
no work for anybody, so a run prints one line of each with its count and stores none.
Nobody reads the queue yet, and nothing in it is ever linked by itself. A person is
queued once: a run asks who has a row already, whatever its status, and inserts the
rest (FIX-1605). The rows stored before stay until Craig says what becomes of them.

Matching a person to a donor uses an alphabetical-token sort key so that
`"Elon Musk"` (LittleSis FIRST-LAST) and `"MUSK ELON R"` (FEC indiv
LAST-FIRST-MIDDLE) hash to the same lookup key.

## Idempotency

Run again on the same dumps → zero new rows:

- `external_relationships UNIQUE(source, source_id)` — LittleSis relationship id
- `external_source_refs UNIQUE(source, external_id)` — LittleSis entity id binding
- hop-1 rows of `financial_entities`: no key stops a second one. A tied entity makes
  none, and with the ids switch on a person's own earlier row is taken first
- `pipeline_state.littlesis_state.{entities_sha, relationships_sha}` — both
  SHA256s match → `skipSync(reason='dumps_unchanged')`, full pipeline
  short-circuits

To bypass the freshness gate (e.g. after a schema change that reshapes
metadata), pass `--force`:

```bash
pnpm --filter @civitics/data data:littlesis -- --force
```

## Memory profile + abort thresholds

`expand.ts:pass1AnchorMatch` holds the parsed entity payload in memory through
pass 2 + pass 3 so hop-1 materialization can find each entity by its
LittleSis id. LittleSis ships ~600k entities; ~500 bytes parsed each →
~300 MB. Hard abort if RSS exceeds 1.5 GB or `byId.size > 2_000_000`.

Run with `NODE_OPTIONS=--max-old-space-size=4096` (4 GB) or higher. Default
Node heap is 4 GB on most environments so the pipeline runs without override
for current dump sizes.

Peak RSS is captured automatically by `completeSync` → `metadata.peak_rss_mb`.
Duration is `completed_at - started_at` in `data_sync_log`.

## What this pipeline does NOT do

- **It does not write `entity_connections` directly.** That table is
  derivation-only post-cutover (see `packages/db/CLAUDE.md`). Edges are
  materialized by the nightly `rebuild_entity_connections()` RPC, which now
  has a block 10 aggregating from `external_relationships`.
- **It does not use the LittleSis API.** The API is reserved for future
  incremental hydration (per-entity lookups when a user views an
  unseen-in-bulk profile). Initial seed is bulk-only.
- **It does not link a doubtful match.** No screen for the review queue exists, and
  none is planned. FIX-252, which this line used to name as that plan, was the licence
  text on `/about/sources`.

## Surfaces that need attention later

- **The licence text** is on `/about/sources` (FIX-252, done). A new surface that shows
  these edges links to it: CC-BY-SA 4.0 attribution is a hard license obligation.
- **Removed-upstream edges.** LittleSis rarely retracts relationships.
  v1 doesn't tombstone vanished rows on re-fetch; the row stays until
  manually cleaned. Track if it becomes a problem.
