/**
 * FIX-251 · LittleSis matcher — deterministic entity resolution.
 *
 * No AI in the default path. Four indices built from existing Civitics rows:
 *   - officialsByIds       →  officials by bioguide, FEC candidate and Wikidata id
 *   - officialsByLastName  →  the same rows by surname, for the review queue only
 *   - personsBySortKey     →  individual donors from FEC bulk (FIX-239 dedup)
 *   - orgsByCanonical      →  PACs, corps, unions, party committees
 *
 * Person matching uses an alphabetical sort key on name tokens so a LittleSis
 * "Elon Musk" matches a FEC indiv "MUSK ELON R" without us needing to know
 * which slot is the surname.
 *
 * An id ties a person to an official, and a name never does (FIX-1469, cc-548).
 * Until then the surname and three letters of the first name did, and at least
 * 31,354 of prod's 41,443 ties sat on the wrong person.
 *
 * Match outcomes:
 *   high   — an official: LittleSis and our row hold the same id, and the
 *            surname agrees (`by` says which id); an org: one canonical match
 *   medium — a donor: one row of the name, whatever the state or the employer
 *   queue  — not tied, for one of these reasons; only the two about an id are
 *            stored for review (writer.ts QUEUED_REASONS), the rest are counted:
 *            a name that fits an official (`name_only`, or one of the older
 *            reasons when it fits several rows or its first name disagrees);
 *            an id without the surname (`id_surname_disagrees`); an id pair on
 *            two rows with no bioguide id between them (`id_two_rows`); a name
 *            several donors hold
 *   miss   — zero candidates; the entity becomes a hop-1 financial_entity if a
 *            future edge references it
 *
 * With `pipeline_state.littlesis_ids_apply` on (cc-549), a name ties no person
 * to a donor either: the index holds no individual by name, so there is no
 * `medium` for a person and no queue of several donors. Orgs are as before.
 */

import { canonicalizeEntityName } from "../fec-bulk/writer";
import { type LittleSisEntity, parseStateHint, streamGzipJson } from "./util";
import { isGovernorsSource } from "../../lib/governors-rows";
import { foldDiacritics } from "../congress/diacritics";
import { buildDbUrl } from "../../lib/heavy-rebuild";

// ---------------------------------------------------------------------------
// Row shapes — only the columns we need, pre-narrowed
// ---------------------------------------------------------------------------

export interface OfficialRow {
  id:         string;
  full_name:  string;
  first_name: string | null;
  last_name:  string | null;
  state_abbr: string | null;
  role_title: string | null;
}

export interface FinancialEntityRow {
  id:             string;
  canonical_name: string;
  entity_type:    string;
  /** Read only with the ids switch on. */
  littlesis_id?:  string | null;
}

/** The id both sides hold, in the order the matcher asks. Stored as `metadata.by` of the tie. */
export const TIED_BY = ["bioguide", "fec", "wikidata"] as const;
export type TiedBy = (typeof TIED_BY)[number];

/** An official as the id index holds it. */
export interface OfficialIdRow {
  id: string; full_name: string; last_name: string | null;
  has_bioguide: boolean;
}

/** Which rows hold an id: two can, for one person's two candidacies. */
export type OfficialIdIndex = Record<TiedBy, Map<string, OfficialIdRow[]>>;

export interface MatchIndex {
  officialsByIds:      OfficialIdIndex;
  officialsByLastName: Map<string, OfficialRow[]>;
  /** Empty with the ids switch on: a name ties no person to a row. */
  personsBySortKey:    Map<string, FinancialEntityRow[]>;
  orgsByCanonical:     Map<string, FinancialEntityRow[]>;
  /**
   * With the ids switch on: the rows an earlier run made of a person, by that
   * person's LittleSis id (`metadata.littlesis_id`; an individual, no donor's row).
   */
  ownRows?:            Map<number, string[]>;
}

// ---------------------------------------------------------------------------
// Build the in-memory match indices from Civitics rows
// ---------------------------------------------------------------------------

/** An `officials` row as the read returns it. */
export interface StoredOfficialName {
  id: string; full_name: string;
  first_name: string | null; last_name: string | null;
  metadata: Record<string, unknown> | null; role_title: string | null;
  source_ids: Record<string, unknown> | null;
}

/** The ids among `values`, as both sides spell them. */
const idsOf = (...values: unknown[]): string[] =>
  values.flatMap((v) => (typeof v === "string" && v.trim() ? [v.trim().toUpperCase()] : []));

/**
 * The officials by the ids LittleSis also carries. A row merged into another is
 * left out. A governor's row is in: an id names its holder, a name does not.
 * `misattributed_fec_id` is an id found on the wrong person, so it is not read.
 */
export function indexOfficialsByIds(rows: Iterable<StoredOfficialName>): OfficialIdIndex {
  const index: OfficialIdIndex = { bioguide: new Map(), fec: new Map(), wikidata: new Map() };
  for (const r of rows) {
    const ids = r.source_ids ?? {};
    if (ids["merged_into"] != null || r.metadata?.["merged_into"] != null) continue;
    const held: Record<TiedBy, string[]> = {
      bioguide: idsOf(ids["congress_gov"]),
      fec:      idsOf(ids["fec_candidate_id"], ids["fec_id"]),
      wikidata: idsOf(ids["wikidata_id"]),
    };
    const row: OfficialIdRow = { id: r.id, full_name: r.full_name, last_name: r.last_name, has_bioguide: held.bioguide.length > 0 };
    for (const by of TIED_BY) {
      for (const id of new Set(held[by])) index[by].set(id, [...(index[by].get(id) ?? []), row]);
    }
  }
  return index;
}

/** The officials by surname. A governor's row is left out: this match is by name (cc-482 D). */
export function indexOfficialsByLastName(rows: Iterable<StoredOfficialName>): Map<string, OfficialRow[]> {
  const officialsByLastName = new Map<string, OfficialRow[]>();
  for (const r of rows) {
    if (isGovernorsSource(r.metadata?.["source"] as string | undefined)) continue;
    const last = (r.last_name ?? r.full_name.split(/\s+/).pop() ?? "")
      .toUpperCase().replace(/[^A-Z]/g, "");
    if (!last) continue;
    const stateAbbr =
      (r.metadata?.["state_abbr"] as string | undefined)
      ?? (r.metadata?.["state"]      as string | undefined)
      ?? null;
    const row: OfficialRow = {
      id:         r.id,
      full_name:  r.full_name,
      first_name: r.first_name,
      last_name:  r.last_name,
      state_abbr: stateAbbr ? stateAbbr.toUpperCase() : null,
      role_title: r.role_title,
    };
    const list = officialsByLastName.get(last) ?? [];
    list.push(row);
    officialsByLastName.set(last, list);
  }
  return officialsByLastName;
}

/**
 * Alphabetical-sorted token key. Orders surname-first and first-name-first
 * variants into the same string so we can match across data sources whose
 * name conventions differ.
 *
 *   canonicalize("Elon Musk")  → "ELON MUSK"   → sort → "ELON MUSK"
 *   canonicalize("MUSK ELON")  → "MUSK ELON"   → sort → "ELON MUSK"
 *   canonicalize("Elon R Musk")→ "ELON R MUSK" → sort → "ELON MUSK R"
 *
 * Single-letter middle initials are kept in the key. That matches FIX-239's
 * decision to leave middle initials in canonical_name rather than collapse.
 */
export function personSortKey(canonical: string): string {
  return canonical
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .sort()
    .join(" ");
}

/**
 * FIX-1159 — pass 1 of 2: which person sort keys will this run ever ask about?
 *
 * `personsBySortKey` is read in exactly ONE place — `matchPerson` below — and
 * only ever with `personSortKey(canonicalizeEntityName(ent.name))` for a
 * LittleSis `primary_ext === "Person"` entity. Every other key in that map is
 * dead weight that can never be looked up. On the prod clone (2026-09-04) the
 * map held 2,551,270 keys and the build peaked at 1,282 MB RSS, past the ~1 GB
 * bound the code was sized against.
 *
 * The LittleSis side is enumerable BEFORE the financial_entities walk: the
 * pipeline downloads entities.json.gz (index.ts) and only then builds the
 * index, so the dump is already on disk. Streaming it once to collect the keys
 * costs one extra pass over a file we are about to stream anyway, and turns an
 * "every individual donor in America" map into a "the people LittleSis has
 * heard of" map.
 *
 * DELIBERATELY A SUPERSET of what `matchPerson` can look up: it collects a key
 * for every Person entity with a 2+-token canonical name, including entities
 * that `pass1AnchorMatch` will skip as already-bound and entities that will
 * match an official and never reach the donor branch. A superset costs a few
 * unused keys; a subset would silently lose matches, so the asymmetry is the
 * whole point.
 *
 * The mirrored predicate — `canonicalizeEntityName`, the `< 2 tokens` bail, and
 * `personSortKey` — must stay in step with `matchPerson`. If that guard ever
 * changes, change it in both places or the filter starts dropping candidates.
 */
export async function collectLittleSisPersonKeys(
  entitiesPath: string,
): Promise<Set<string>> {
  const keys = new Set<string>();
  let seen = 0;
  const t0 = process.hrtime.bigint();
  for await (const ent of streamGzipJson<LittleSisEntity>(entitiesPath)) {
    if (!ent || ent.primary_ext !== "Person" || typeof ent.name !== "string") continue;
    seen++;
    const canonical = canonicalizeEntityName(ent.name);
    if (!canonical) continue;
    // Same bail as matchPerson: a single-name LittleSis entry is too risky to
    // match on, so it never reaches personsBySortKey and needs no key here.
    if (canonical.split(/\s+/).filter(Boolean).length < 2) continue;
    const key = personSortKey(canonical);
    if (key) keys.add(key);
  }
  const secs = (Number(process.hrtime.bigint() - t0) / 1e9).toFixed(1);
  console.info(
    `[littlesis] person key-set built in ${secs}s from ${seen.toLocaleString()} Person entities: ` +
      `${keys.size.toLocaleString()} distinct sort keys`,
  );
  return keys;
}

/** File a page of the financial_entities walk. `ids`: the switch (cc-549). Returns the individuals seen. */
export function indexEntityRows(
  rows: readonly FinancialEntityRow[],
  into: Pick<MatchIndex, "personsBySortKey" | "orgsByCanonical"> & { ownRows: Map<number, string[]> },
  opts: { personKeys?: ReadonlySet<string>; ids?: boolean } = {},
): number {
  let individuals = 0;
  for (const r of rows) {
    if (!r.canonical_name) continue;
    if (r.entity_type !== "individual") {
      const list = into.orgsByCanonical.get(r.canonical_name) ?? [];
      list.push(r);
      into.orgsByCanonical.set(r.canonical_name, list);
      continue;
    }
    if (opts.ids) {
      individuals++;
      const lsId = Number(r.littlesis_id ?? NaN);
      if (Number.isInteger(lsId)) into.ownRows.set(lsId, [...(into.ownRows.get(lsId) ?? []), r.id]);
      continue;
    }
    const key = personSortKey(r.canonical_name);
    if (!key) continue;
    individuals++;
    // FIX-1159 — the lever. A key the LittleSis dump never asks about can
    // never be looked up (matchPerson is the only reader, and it only ever
    // looks up a key derived from a LittleSis Person name), so holding its rows
    // is pure memory cost. The walk still STREAMS every individual — there is
    // no SQL twin of personSortKey, so the key has to be computed here — but it
    // RETAINS only members.
    if (opts.personKeys && !opts.personKeys.has(key)) continue;
    const list = into.personsBySortKey.get(key) ?? [];
    list.push(r);
    into.personsBySortKey.set(key, list);
  }
  return individuals;
}

/**
 * FIX-294 — load the index via a direct pg.Client, not PostgREST `.range()`
 * pagination.
 *
 * The old path paginated ~2.45M `financial_entities` (+28.6K officials) into
 * memory through Kong as ~2,480 sequential PostgREST round-trips. Under prod
 * IOWait that round-trip storm stalls and eats the shared 120-min nightly
 * enrichment budget, so the GHA job gets cancelled and the orphan reaper marks
 * the run failed (`reaped_orphan`, 2026-06-07 / 2026-05-17).
 *
 * Direct-pg (via `buildDbUrl()` — same resolution local Docker vs prod pooler
 * used by `selectDirect`/`runHeavyRebuild`) collapses that into a handful of
 * streamed queries with no 8s role cap and no 1,000-row PostgREST max_rows cap.
 * The FE scan is keyset-chunked (`WHERE id > $last ORDER BY id LIMIT 100k`) so
 * peak RSS stays flat rather than buffering 2.45M rows at once.
 *
 * Behaviour-preserving: the in-memory Map shapes, the persons-vs-orgs split,
 * `personSortKey`, and every column read are identical to the paginated path —
 * only the load mechanism changed. Match outputs are invariant by construction.
 */
export async function buildMatchIndex(
  /**
   * FIX-1159 — pass 2 of 2. When given (the normal path, from
   * `collectLittleSisPersonKeys`), an individual is retained ONLY if its sort
   * key is one this run can actually ask about. Omitted, every individual is
   * retained — the pre-FIX-1159 behaviour, kept so a caller without a dump
   * still gets a working index.
   */
  personKeys?: ReadonlySet<string>,
  /** The ids switch (cc-549): no individual is held by name, and the rows a person's own id is on are. */
  ids = false,
): Promise<MatchIndex> {
  const personsBySortKey    = new Map<string, FinancialEntityRow[]>();
  const orgsByCanonical     = new Map<string, FinancialEntityRow[]>();
  const ownRows             = new Map<number, string[]>();
  let officialsByIds: OfficialIdIndex;
  let officialsByLastName: Map<string, OfficialRow[]>;
  let personsSeen = 0;

  const t0 = process.hrtime.bigint();
  const { Client } = await import("pg");
  const client = new Client({ connectionString: buildDbUrl() });
  await client.connect();
  try {
    // A few wide reads; the FE scan can take minutes on prod. Raise the
    // SESSION timeout past the gateway/role caps (mirrors heavy-rebuild.ts).
    await client.query("SET statement_timeout = '90min'");

    // -- officials (single direct query; 37,294 rows) ---------------------
    // FIX-976: was "~28.6k". Re-counted on prod 2026-09-04.
    const officials = await client.query<StoredOfficialName>(
      "SELECT id, full_name, first_name, last_name, metadata, role_title, source_ids FROM officials");
    officialsByIds = indexOfficialsByIds(officials.rows);
    officialsByLastName = indexOfficialsByLastName(officials.rows);

    // -- financial_entities, keyset-chunked to bound memory (5,204,854 rows) --
    //
    // Individuals (4,975,895 FEC indiv donors) build only the sort-key index,
    // not a name-token-prefix index, to keep memory bounded. Non-individuals
    // are 228,959. Reading in id-ordered chunks keeps peak RSS flat -- a single
    // 5.2M-row buffer would spike past the ~1 GB the paginated path peaked at.
    //
    // FIX-976: every figure above was re-counted on prod 2026-09-04. The
    // comment had said ~2.45M total / ~2.37M individuals / ~30k orgs, sized
    // when the table was less than half its current size -- the org side is up
    // 7.5x. CHUNK is UNCHANGED at 100,000: this walk was already keyset (it is
    // the only one in the repo that was), and the chunk is a memory knob, not a
    // page-cap knob.
    //
    // THE ~1 GB BOUND WAS ALREADY EXCEEDED, and FIX-1159 is the lever this
    // comment named. A full UNFILTERED build measured on the local prod clone
    // 2026-09-04: 93.9 s, peak RSS 1,282 MB, persons=2,551,270 orgs=224,379.
    // The cost was the two Maps this loop fills, not the page buffer, so
    // lowering CHUNK never would have helped -- the lever was not holding every
    // individual in `personsBySortKey`, and it is now pulled: `personKeys`
    // retains only the sort keys the LittleSis dump can actually ask about.
    //
    // CHUNK is UNCHANGED at 100,000 and remains a memory knob, not a page-cap
    // knob. The run prints rss and both map sizes on every build, so read that
    // line rather than this comment before deciding anything.
    const CHUNK  = 100_000;
    // A donor's metadata is not opened: only a row LittleSis made holds the id.
    const ownId  = ids ? ", CASE WHEN entity_type = 'individual' AND donor_fingerprint IS NULL THEN metadata->>'littlesis_id' END AS littlesis_id" : "";
    let   lastId = "00000000-0000-0000-0000-000000000000";
    while (true) {
      const page = await client.query<FinancialEntityRow>(
        `SELECT id, canonical_name, entity_type${ownId} FROM financial_entities ` +
          "WHERE id > $1 ORDER BY id LIMIT $2",
        [lastId, CHUNK],
      );
      const rows = page.rows;
      if (rows.length === 0) break;
      personsSeen += indexEntityRows(rows, { personsBySortKey, orgsByCanonical, ownRows }, { personKeys, ids });
      lastId = rows[rows.length - 1]!.id;
      if (rows.length < CHUNK) break;
    }
  } finally {
    await client.end();
  }

  const secs  = (Number(process.hrtime.bigint() - t0) / 1e9).toFixed(1);
  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  console.info(
    `[littlesis] match index built in ${secs}s, rss=${rssMb}MB, ` +
    `officials=${officialsByLastName.size}, persons=${personsBySortKey.size}, orgs=${orgsByCanonical.size}` +
    (ids
      ? ` (ids switch on: ${personsSeen.toLocaleString()} individuals streamed, none held by name, ` +
        `${ownRows.size.toLocaleString()} people have a row of their own)`
      : personKeys
      ? ` (FIX-1159: ${personsSeen.toLocaleString()} individuals streamed, ` +
        `${personsBySortKey.size.toLocaleString()} keys retained against a ` +
        `${personKeys.size.toLocaleString()}-key LittleSis set)`
      : " (FIX-1159 filter OFF — every individual retained)"),
  );

  return { officialsByIds, officialsByLastName, personsBySortKey, orgsByCanonical, ...(ids ? { ownRows } : {}) };
}

// ---------------------------------------------------------------------------
// Match result types
// ---------------------------------------------------------------------------

export type MatchResult =
  | { kind: "high"; civitics_type: "official"; civitics_id: string; by: TiedBy }
  | { kind: "high" | "medium"; civitics_type: "financial_entity"; civitics_id: string }
  | { kind: "queue";  candidates: Array<{ id: string; type: string; reason: string }>; reason: string }
  | { kind: "miss" };

/**
 * FIX-1468 — the lone-surname branch's first name: `first_name`, or the first
 * token of `full_name` when the row carries none (17,157 of prod's 39,380 rows,
 * 2026-11-28; 9,494 of them PLUM appointees). The surname key already falls
 * back to `full_name`'s last token in `buildMatchIndex`; this is the other end
 * of the same name. Letters only, upper-cased, like the LittleSis side.
 */
function officialFirstName(o: OfficialRow): string {
  const first = o.first_name?.trim() || (o.full_name ?? "").trim().split(/\s+/)[0] || "";
  return first.toUpperCase().replace(/[^A-Z]/g, "");
}

// ---------------------------------------------------------------------------
// Official match, by id
// ---------------------------------------------------------------------------

const NAME_SUFFIXES: ReadonlySet<string> = new Set(["JR", "SR", "II", "III", "IV", "V", "MD", "PHD", "ESQ"]);

/** A name's words: accents and punctuation folded, the suffix dropped. */
function nameWords(name: string | null | undefined): string[] {
  const words = foldDiacritics(name ?? "").toUpperCase().replace(/['’‘`.]/g, "").split(/[^A-Z0-9]+/).filter(Boolean);
  while (words.length > 0 && NAME_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words;
}

/**
 * Whether the official's surname is one the entity goes by: its `name_last`, or
 * words after the first of its name or of an alias ("Nancy Kassebaum Baker" goes
 * by Kassebaum). Compared with the spaces out, so "Miller-Meeks" is "Miller
 * Meeks" and "De Fazio" is "DeFazio". One word of a double surname is enough
 * from four letters up: "Leger Fernandez" is LittleSis's "Fernandez".
 */
export function surnameAgrees(ent: LittleSisEntity, official: Pick<OfficialIdRow, "full_name" | "last_name">): boolean {
  const own = nameWords(official.last_name);
  const ours = own.length > 0 ? own : nameWords(official.full_name).slice(-1);
  const surname = ours.join("");
  if (!surname) return false;
  const theirs = [nameWords(ent.extensions?.Person?.name_last), ...[ent.name, ...(ent.aliases ?? [])].map((n) => nameWords(n).slice(1))];
  return theirs.some((words) => words.some((word, from) =>
    (word.length >= 4 && ours.includes(word)) || words.some((_, to) => to >= from && words.slice(from, to + 1).join("") === surname)));
}

/** The official who holds one of the person's ids; null when no row of ours does. */
export function matchOfficialById(ent: LittleSisEntity, idx: OfficialIdIndex): MatchResult | null {
  const candidate = ent.extensions?.PoliticalCandidate;
  const held: Record<TiedBy, string[]> = {
    bioguide: idsOf(ent.extensions?.ElectedRepresentative?.bioguide_id),
    fec:      idsOf(candidate?.house_fec_id, candidate?.senate_fec_id, candidate?.pres_fec_id),
    wikidata: idsOf(ent.qid),
  };
  // Each row once, under the first kind of id that reached it.
  const hits = new Map<string, { row: OfficialIdRow; by: TiedBy }>();
  for (const by of TIED_BY) {
    for (const id of held[by]) {
      for (const row of idx[by].get(id) ?? []) if (!hits.has(row.id)) hits.set(row.id, { row, by });
    }
  }
  if (hits.size === 0) return null;

  const all = [...hits.values()];
  const queue = (reason: string, rows: typeof all): MatchResult => ({
    kind: "queue", reason,
    candidates: rows.slice(0, 5).map((h) => ({ id: h.row.id, type: "official", reason: `same_${h.by}_id` })),
  });
  // Two rows: one person's two candidacies. The member's row is the one with a bioguide id.
  const members = all.filter((h) => h.row.has_bioguide);
  const only = all.length === 1 ? all[0]! : members.length === 1 ? members[0]! : null;
  if (!only) return queue("id_two_rows", all);
  // An id can be wrong at LittleSis: one person there carries another member's.
  if (!surnameAgrees(ent, only.row)) return queue("id_surname_disagrees", [only]);
  return { kind: "high", civitics_type: "official", civitics_id: only.row.id, by: only.by };
}

// ---------------------------------------------------------------------------
// Person match (LittleSis primary_ext === "Person")
//
// Order:
//   1. An official by id. The only way a person is tied to one.
//   2. An official by surname: the person is queued, never tied.
//   3. No official of the surname: a donor by sort key.
//   4. Otherwise: miss.
// ---------------------------------------------------------------------------

export function matchPerson(ent: LittleSisEntity, idx: MatchIndex): MatchResult {
  if (ent.primary_ext !== "Person") return { kind: "miss" };

  const byId = matchOfficialById(ent, idx.officialsByIds);
  if (byId) return byId;

  const canonical = canonicalizeEntityName(ent.name);
  if (!canonical) return { kind: "miss" };
  const tokens = canonical.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return { kind: "miss" };  // single-name LittleSis entries are too risky

  // ── Officials of the surname: queued, never tied ────────────────────────
  // LittleSis Person names are FIRST-LAST order: last token is surname.
  const lsLast  = tokens[tokens.length - 1]!.replace(/[^A-Z]/g, "");
  const lsFirst = tokens[0]!.replace(/[^A-Z]/g, "");
  const officials = idx.officialsByLastName.get(lsLast) ?? [];

  if (officials.length > 0) {
    const stateHint = parseStateHint(ent);
    const stateNarrowed = stateHint
      ? officials.filter((o) => o.state_abbr === stateHint)
      : officials;
    const pool = stateNarrowed.length > 0 ? stateNarrowed : officials;

    // `name_only` is what this block tied until FIX-1469: one row left, and its
    // first name starts with the first three letters of the LittleSis first
    // token (FIX-1468). On prod that put 547 people on one row.
    if (pool.length === 1) {
      const only = pool[0]!;
      if (lsFirst.length >= 3 && officialFirstName(only).startsWith(lsFirst.slice(0, 3))) {
        return {
          kind: "queue",
          reason: "name_only",
          candidates: [{ id: only.id, type: "official", reason: "lone_surname" }],
        };
      }
      return {
        kind: "queue",
        reason: "lone_surname_first_mismatch",
        candidates: [{ id: only.id, type: "official", reason: "lone_surname" }],
      };
    }

    if (lsFirst.length >= 3) {
      const firstNarrowed = pool.filter((o) =>
        (o.first_name ?? "").toUpperCase().replace(/[^A-Z]/g, "").startsWith(lsFirst.slice(0, 3)),
      );
      if (firstNarrowed.length === 1) {
        return {
          kind: "queue",
          reason: "name_only",
          candidates: [{ id: firstNarrowed[0]!.id, type: "official", reason: "narrowed_by_state_and_first" }],
        };
      }
      if (firstNarrowed.length > 1) {
        return {
          kind: "queue",
          reason: "multi_after_state_and_first_prefix",
          candidates: firstNarrowed.slice(0, 5).map((o) => ({
            id: o.id, type: "official", reason: "narrowed_by_state_and_first",
          })),
        };
      }
    }

    return {
      kind: "queue",
      reason: pool.length <= 5 ? "multi_after_state_narrow" : "too_many_lastname_hits",
      candidates: pool.slice(0, 5).map((o) => ({
        id: o.id, type: "official", reason: "lastname_match",
      })),
    };
  }

  // ── Financial-entity individual match (donor side) ──────────────────────
  const key   = personSortKey(canonical);
  const hits  = idx.personsBySortKey.get(key) ?? [];
  if (hits.length === 1) {
    return {
      kind: "medium",
      civitics_type: "financial_entity",
      civitics_id:   hits[0]!.id,
    };
  }
  if (hits.length > 1) {
    return {
      kind: "queue",
      reason: "multi_individual_donors",
      candidates: hits.slice(0, 5).map((h) => ({
        id: h.id, type: "financial_entity", reason: "sort_key_collision",
      })),
    };
  }
  return { kind: "miss" };
}

// ---------------------------------------------------------------------------
// Org match (LittleSis primary_ext === "Org")
// ---------------------------------------------------------------------------

export function matchOrg(ent: LittleSisEntity, idx: MatchIndex): MatchResult {
  if (ent.primary_ext !== "Org") return { kind: "miss" };

  const canonical = canonicalizeEntityName(ent.name);
  if (!canonical) return { kind: "miss" };

  const hits = idx.orgsByCanonical.get(canonical) ?? [];
  if (hits.length === 1) {
    return {
      kind: "high",
      civitics_type: "financial_entity",
      civitics_id:   hits[0]!.id,
    };
  }
  if (hits.length > 1) {
    // Prefer the hit whose entity_type aligns with LittleSis types[]. e.g.
    // a LittleSis "PoliticalFundraising" Org should resolve to a PAC over a
    // generic corporation if both exist under the same canonical_name.
    const types = (ent.types ?? []).map((s) => s.toLowerCase());
    const prefer = (et: string): number => {
      if (types.some((t) => t.includes("political_fundraising") || t.includes("politicalfundraising")) && (et === "pac" || et === "super_pac")) return 2;
      if (types.some((t) => t.includes("labor")) && et === "union") return 2;
      if (types.some((t) => t.includes("business") || t.includes("publiccompany")) && et === "corporation") return 2;
      return 0;
    };
    const ranked = [...hits].sort((a, b) => prefer(b.entity_type) - prefer(a.entity_type));
    if (prefer(ranked[0]!.entity_type) > 0 && prefer(ranked[1]?.entity_type ?? "") < prefer(ranked[0]!.entity_type)) {
      return {
        kind: "medium",
        civitics_type: "financial_entity",
        civitics_id:   ranked[0]!.id,
      };
    }
    return {
      kind: "queue",
      reason: "multi_canonical_org",
      candidates: hits.slice(0, 5).map((h) => ({
        id: h.id, type: "financial_entity", reason: `canonical_match (${h.entity_type})`,
      })),
    };
  }
  return { kind: "miss" };
}
