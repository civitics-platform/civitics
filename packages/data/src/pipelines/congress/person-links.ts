/**
 * FIX-1475 (cc-350 L5, L6) — role rows linked to a person: the plan, as pure
 * functions. The I/O half (the feed GETs, the reads, the manifest, the writes)
 * is `../../scripts/link-official-persons.ts`; the tables are
 * `supabase/migrations/20261202001000_fix1475_people_official_person_links.sql`.
 *
 * Craig's rulings (2026-11-28): a row in `officials` is a role (P1). Two rows
 * are linked only by a key or a reviewed list (P2): K1 the congress-legislators
 * feeds' own `id.fec` lists, K2 `executive.json`, K3 a reviewed list (not built
 * here). NEVER BY A NAME: `full_name` rides in the plan for the reader and
 * decides nothing. The person's page is the primary row's `/officials/[id]`, and
 * the primary is the row with the bioguide (P3).
 *
 * K1 (L5). For a listing whose bioguide is on exactly one `officials` row (the
 * primary), every OTHER row that authoritatively claims one of the listing's
 * `id.fec` is a sibling. It is linked only when it carries no bioguide, every
 * id it claims is listed for this one bioguide and no other, it is `candidate`
 * tier, and it is not linked to another person. First match wins:
 *
 *   hold_cross_bioguide  the sibling carries a bioguide, or claims an id the
 *                        feeds list for another bioguide too
 *   hold_unlisted_id     it claims an id the feeds list for no bioguide (L5's
 *                        "listed for this one bioguide" fails, and none of the
 *                        other names says why)
 *   hold_not_candidate   its tier is not `candidate`
 *   hold_other_person    it is linked to another person already
 *   link                 every test holds
 *
 * A listing whose bioguide is on no row, or on two, is `hold_no_primary` for
 * every row that would have been the person, when there are two or more of
 * them; one lone claimant is nobody to link and is counted, not listed.
 *
 * K2 (L6). A seed row (`source_ids.official_seed_id`) names an office
 * (`SEED_OFFICE`); `executive.json`'s term of that type which STARTS on the seed
 * row's `term_start` names its holder, and the holder's bioguide names the
 * primary. Office and date, never a name. A holder with no bioguide (a
 * president who never sat in Congress) is `hold_no_primary`.
 *
 * A new person is the primary's link plus at least one sibling's. An existing
 * person whose links have fallen below two and gains none here is `dissolve`.
 * Who claims an id is `authoritativeClaims()` (../fec-bulk/claims), as in
 * former-members.ts. Deterministic: sorted by person, class, then row id.
 */

import { authoritativeClaims } from "../fec-bulk/claims";
import type { FeedMember } from "./former-members";

export type EvidenceKind = "primary_bioguide" | "feed_fec_id" | "executive_bioguide" | "reviewed";

/** The DDL's CHECK, in its order. */
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ["primary_bioguide", "feed_fec_id", "executive_bioguide", "reviewed"];

export type LinkClass =
  | "primary"
  | "link"
  | "dissolve"
  | "hold_no_primary"
  | "hold_cross_bioguide"
  | "hold_unlisted_id"
  | "hold_not_candidate"
  | "hold_other_person";

/** Every class, in the manifest's order. */
export const LINK_CLASSES: readonly LinkClass[] = [
  "primary",
  "link",
  "dissolve",
  "hold_no_primary",
  "hold_cross_bioguide",
  "hold_unlisted_id",
  "hold_not_candidate",
  "hold_other_person",
];

/** The classes `--apply` writes. Every hold is listed and never written. */
export const WRITTEN_CLASSES: ReadonlySet<LinkClass> = new Set(["primary", "link", "dissolve"]);

/** K2 — the seed id → the `executive.json` term type of the office it seeds. */
export const SEED_OFFICE: Readonly<Record<string, ExecutiveOffice>> = {
  potus_current: "prez",
  vpotus_current: "viceprez",
};

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** One `officials` row as the planner reads it. */
export interface PersonRow {
  id: string;
  tier: string | null;
  role_title: string | null;
  /** Shown, never matched on. */
  full_name: string | null;
  /** YYYY-MM-DD; K2 joins a seed row on it. */
  term_start: string | null;
  source_ids: Record<string, unknown> | null;
}

export interface ExistingLink {
  official_id: string;
  person_id: string;
  evidence_kind: EvidenceKind;
}

export interface ExistingPerson {
  id: string;
  primary_official_id: string;
}

/** One file of the congress-legislators feeds, named for the evidence. */
export interface FeedFile {
  file: string;
  listings: readonly FeedMember[];
}

export type ExecutiveOffice = "prez" | "viceprez";

export interface ExecutiveEntry {
  bioguide: string | null;
  fec: string[];
  terms: Array<{ type: ExecutiveOffice; start: string; end: string }>;
}

/** `executive.json`: every entry, its bioguide when it has one, its prez / viceprez terms. */
export function parseExecutive(raw: unknown): ExecutiveEntry[] {
  if (!Array.isArray(raw)) throw new Error("executive.json is not an array");
  const out: ExecutiveEntry[] = [];
  for (const e of raw as Array<Record<string, unknown>>) {
    const id = (e["id"] ?? {}) as Record<string, unknown>;
    const terms: ExecutiveEntry["terms"] = [];
    for (const t of Array.isArray(e["terms"]) ? (e["terms"] as Array<Record<string, unknown>>) : []) {
      if ((t["type"] === "prez" || t["type"] === "viceprez") && typeof t["start"] === "string" && typeof t["end"] === "string") {
        terms.push({ type: t["type"], start: t["start"], end: t["end"] });
      }
    }
    if (terms.length === 0) continue;
    out.push({
      bioguide: typeof id["bioguide"] === "string" && id["bioguide"] ? id["bioguide"] : null,
      fec: Array.isArray(id["fec"]) ? (id["fec"] as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0) : [],
      terms,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export interface PlanEntry {
  /** The person's key: the primary's bioguide (the listing's, or the executive holder's, when held). */
  person_key: string;
  cls: LinkClass;
  /** What a written link records; null on a hold or a dissolve. */
  evidence_kind: EvidenceKind | null;
  /** The key itself: the bioguide, the feed file and ids, the executive.json term. */
  evidence_ref: string;
  official_id: string;
  /** The primary row, or null when there is none. */
  primary_official_id: string | null;
  /** The existing person, or null for a new one. */
  person_id: string | null;
  tier: string | null;
  role_title: string | null;
  /** The row's own name, for the reader. */
  name: string;
  live: string | null;
  /** `authoritativeClaims`, sorted. The apply re-reads them. */
  claims: string[];
  seed_id: string | null;
  term_start: string | null;
  reason: string;
}

export interface PersonPlan {
  entries: PlanEntry[];
  /** Rows the plan would link that are linked so already (a resumed or repeated run). */
  already_linked: number;
  /** Listings with no bioguide row that one row alone claims: nobody to link. */
  single_row: number;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const claimsOf = (r: PersonRow): string[] => authoritativeClaims({ source_ids: (r.source_ids ?? {}) as Record<string, string> });
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function planPersonLinks(input: {
  feeds: readonly FeedFile[];
  executive: readonly ExecutiveEntry[];
  rows: readonly PersonRow[];
  links: readonly ExistingLink[];
  people: readonly ExistingPerson[];
}): PersonPlan {
  // The feeds: one listing a bioguide (both files merged), and who each id is listed for.
  const listing = new Map<string, { file: string; m: FeedMember; fec: Set<string> }>();
  const listedFor = new Map<string, Set<string>>();
  for (const f of input.feeds) {
    for (const m of f.listings) {
      const l = listing.get(m.bioguide) ?? { file: f.file, m, fec: new Set<string>() };
      for (const id of m.fec) l.fec.add(id);
      listing.set(m.bioguide, l);
      for (const id of m.fec) {
        const s = listedFor.get(id) ?? new Set<string>();
        s.add(m.bioguide);
        listedFor.set(id, s);
      }
    }
  }

  const rowById = new Map<string, PersonRow>();
  for (const r of input.rows) if (!rowById.has(r.id)) rowById.set(r.id, r);
  const rows = [...rowById.values()].sort((a, b) => byString(a.id, b.id));
  const holders = new Map<string, PersonRow[]>();
  const claimants = new Map<string, PersonRow[]>();
  for (const r of rows) {
    const b = str(r.source_ids?.["congress_gov"]);
    if (b) holders.set(b, [...(holders.get(b) ?? []), r]);
    for (const id of claimsOf(r)) claimants.set(id, [...(claimants.get(id) ?? []), r]);
  }
  const linkOf = new Map(input.links.map((l) => [l.official_id, l]));
  const personById = new Map(input.people.map((p) => [p.id, p]));
  const personOfPrimary = new Map(input.people.map((p) => [p.primary_official_id, p]));

  const entries: PlanEntry[] = [];
  let already = 0;
  let single = 0;
  /** primary id → its written entries so far (links), and the person key. */
  const groups = new Map<string, { key: string; primary: PersonRow; links: PlanEntry[] }>();
  /** Rows this plan links, to the primary they join. */
  const planned = new Map<string, string>();

  const entry = (key: string, cls: LinkClass, r: PersonRow, primary: PersonRow | null, extra: Partial<PlanEntry>): PlanEntry => ({
    person_key: key,
    cls,
    evidence_kind: null,
    evidence_ref: "",
    official_id: r.id,
    primary_official_id: primary?.id ?? null,
    person_id: primary ? personOfPrimary.get(primary.id)?.id ?? null : null,
    tier: r.tier,
    role_title: r.role_title,
    name: r.full_name ?? "",
    live: str(r.source_ids?.["fec_candidate_id"]),
    claims: [...claimsOf(r)].sort(),
    seed_id: str(r.source_ids?.["official_seed_id"]),
    term_start: r.term_start,
    reason: "",
    ...extra,
  });

  /** The hold, or null, for a row that would link to `primary`'s person (both keys). */
  const otherPerson = (r: PersonRow, primary: PersonRow): string | null => {
    const l = linkOf.get(r.id);
    const mine = personOfPrimary.get(primary.id);
    if (l && l.person_id !== mine?.id) {
      return `linked to person ${l.person_id} (primary ${personById.get(l.person_id)?.primary_official_id ?? "?"})`;
    }
    const p = planned.get(r.id);
    if (p !== undefined && p !== primary.id) return `this plan links it to the person of ${p}`;
    return null;
  };

  const addLink = (key: string, primary: PersonRow, e: PlanEntry): void => {
    const l = linkOf.get(e.official_id);
    const mine = personOfPrimary.get(primary.id);
    if (l && mine && l.person_id === mine.id) {
      already++;
      return;
    }
    const g = groups.get(primary.id) ?? { key, primary, links: [] };
    g.links.push(e);
    groups.set(primary.id, g);
    planned.set(e.official_id, primary.id);
  };

  // K1 — the feeds' ids.
  for (const b of [...listing.keys()].sort()) {
    const l = listing.get(b)!;
    const held = holders.get(b) ?? [];
    const claiming = new Map<string, PersonRow>();
    for (const id of [...l.fec].sort()) for (const r of claimants.get(id) ?? []) claiming.set(r.id, r);
    if (held.length !== 1) {
      const would = new Map<string, PersonRow>([...held.map((r) => [r.id, r] as [string, PersonRow]), ...claiming]);
      if (would.size >= 2) {
        const why = held.length === 0 ? `no row carries ${b}` : `${b} is on ${held.length} rows`;
        for (const r of [...would.values()].sort((x, y) => byString(x.id, y.id))) {
          entries.push(entry(b, "hold_no_primary", r, null, { reason: why }));
        }
      } else if (held.length === 0 && would.size === 1) {
        single++;
      }
      continue;
    }
    const primary = held[0]!;
    for (const r of [...claiming.values()].sort((x, y) => byString(x.id, y.id))) {
      if (r.id === primary.id) continue;
      const claims = claimsOf(r);
      const otherBio = str(r.source_ids?.["congress_gov"]);
      const crossed = claims.flatMap((id) => {
        const others = [...(listedFor.get(id) ?? [])].filter((x) => x !== b).sort();
        return others.length ? [`${id} also listed for ${others.join(", ")}`] : [];
      });
      const unlisted = claims.filter((id) => !listedFor.has(id));
      const other = otherPerson(r, primary);
      const hold = (cls: LinkClass, reason: string) => entries.push(entry(b, cls, r, primary, { reason }));
      if (otherBio) hold("hold_cross_bioguide", `carries bioguide ${otherBio}`);
      else if (crossed.length) hold("hold_cross_bioguide", crossed.join("; "));
      else if (unlisted.length) hold("hold_unlisted_id", `${unlisted.join(", ")} listed for no bioguide`);
      else if (r.tier !== "candidate") hold("hold_not_candidate", `tier ${r.tier ?? "(none)"}`);
      else if (other) hold("hold_other_person", other);
      else {
        const ids = claims.filter((id) => l.fec.has(id)).sort();
        addLink(b, primary, entry(b, "link", r, primary, {
          evidence_kind: "feed_fec_id",
          evidence_ref: `${l.file} ${b} id.fec ${ids.join(",")}`,
          reason: `claims ${ids.join(",")}, listed for ${b} only`,
        }));
      }
    }
  }

  // K2 — executive.json, by office and term start.
  for (const r of rows.filter((x) => str(x.source_ids?.["official_seed_id"])).sort((x, y) => byString(str(x.source_ids?.["official_seed_id"])!, str(y.source_ids?.["official_seed_id"])!))) {
    const seed = str(r.source_ids?.["official_seed_id"])!;
    const office = SEED_OFFICE[seed];
    const held = (reason: string, key = seed) => entries.push(entry(key, "hold_no_primary", r, null, { reason }));
    if (!office) { held(`seed id ${seed} names no office this build maps`); continue; }
    if (!r.term_start) { held(`the seed row has no term_start to join executive.json on`); continue; }
    const terms = input.executive.filter((e) => e.terms.some((t) => t.type === office && t.start === r.term_start));
    if (terms.length !== 1) { held(`executive.json has ${terms.length} ${office} terms starting ${r.term_start}`); continue; }
    const holder = terms[0]!;
    if (!holder.bioguide) { held(`executive.json gives no bioguide for the ${office} term starting ${r.term_start}`); continue; }
    const b = holder.bioguide;
    const on = holders.get(b) ?? [];
    if (on.length !== 1) { held(on.length === 0 ? `no row carries ${b}` : `${b} is on ${on.length} rows`, b); continue; }
    const primary = on[0]!;
    const otherBio = str(r.source_ids?.["congress_gov"]);
    const other = otherPerson(r, primary);
    if (otherBio) entries.push(entry(b, "hold_cross_bioguide", r, primary, { reason: `carries bioguide ${otherBio}` }));
    else if (other) entries.push(entry(b, "hold_other_person", r, primary, { reason: other }));
    else {
      addLink(b, primary, entry(b, "link", r, primary, {
        evidence_kind: "executive_bioguide",
        evidence_ref: `executive.json ${office} ${r.term_start} ${b}`,
        reason: `${seed}: executive.json's ${office} term starting ${r.term_start} is ${b}`,
      }));
    }
  }

  // The people: a primary entry where the person or its primary link is new.
  for (const g of groups.values()) {
    const mine = personOfPrimary.get(g.primary.id);
    const primaryLink = linkOf.get(g.primary.id);
    if (primaryLink && primaryLink.person_id !== mine?.id) {
      for (const e of g.links) {
        entries.push({ ...e, cls: "hold_other_person", evidence_kind: null, evidence_ref: "",
          reason: `the primary ${g.primary.id} is linked to person ${primaryLink.person_id}` });
      }
      continue;
    }
    if (!mine || !primaryLink) {
      entries.push(entry(g.key, "primary", g.primary, g.primary, {
        evidence_kind: "primary_bioguide",
        evidence_ref: g.key,
        reason: mine ? "the person's primary link is missing" : `a new person: the row carrying ${g.key}`,
      }));
    }
    entries.push(...g.links);
  }

  // An existing person under two links that gains none here.
  const linksOfPerson = new Map<string, number>();
  for (const l of input.links) linksOfPerson.set(l.person_id, (linksOfPerson.get(l.person_id) ?? 0) + 1);
  for (const p of [...input.people].sort((a, b) => byString(a.id, b.id))) {
    const n = linksOfPerson.get(p.id) ?? 0;
    if (n >= 2 || groups.has(p.primary_official_id)) continue;
    const r = rowById.get(p.primary_official_id);
    const key = str(r?.source_ids?.["congress_gov"]) ?? p.primary_official_id;
    entries.push({
      ...entry(key, "dissolve", r ?? { id: p.primary_official_id, tier: null, role_title: null, full_name: null, term_start: null, source_ids: null }, null, {}),
      primary_official_id: p.primary_official_id,
      person_id: p.id,
      reason: `${n} link${n === 1 ? "" : "s"}`,
    });
  }

  const rank = new Map(LINK_CLASSES.map((c, i) => [c, i]));
  entries.sort((a, b) => byString(a.person_key, b.person_key) || rank.get(a.cls)! - rank.get(b.cls)! || byString(a.official_id, b.official_id));
  return { entries, already_linked: already, single_row: single };
}

export function linkClassCounts(entries: readonly PlanEntry[]): Record<LinkClass, number> {
  const counts = Object.fromEntries(LINK_CLASSES.map((c) => [c, 0])) as Record<LinkClass, number>;
  for (const e of entries) counts[e.cls]++;
  return counts;
}

/** Distinct person keys a class covers. */
export function personCount(entries: readonly PlanEntry[], cls: LinkClass): number {
  return new Set(entries.filter((e) => e.cls === cls).map((e) => e.person_key)).size;
}

// ---------------------------------------------------------------------------
// The apply's guard and the verify's invariants (pure halves)
// ---------------------------------------------------------------------------

/** The row as the apply re-reads it, under FOR UPDATE. */
export interface LiveRow {
  id: string;
  tier: string | null;
  term_start: string | null;
  source_ids: Record<string, unknown> | null;
}

/**
 * Why a manifest's link row may not be written now, or null. It re-reads what
 * the manifest saw: for K1 the tier, no bioguide and the same claims; for K2
 * the same seed id and term start and no bioguide; for the primary the
 * bioguide it was keyed on.
 */
export function linkGuardFailure(
  row: { cls: string; evidence_kind: string; person_key: string; claims: string; seed_id: string; term_start: string },
  live: LiveRow | undefined,
): string | null {
  if (!live) return "row_gone";
  const bio = str(live.source_ids?.["congress_gov"]);
  if (row.cls === "primary") return bio === row.person_key ? null : `primary carries ${bio ?? "no bioguide"}, not ${row.person_key}`;
  if (bio) return `carries bioguide ${bio}`;
  if (row.evidence_kind === "feed_fec_id") {
    if (live.tier !== "candidate") return `tier_changed ${live.tier ?? "(none)"}`;
    const now = [...authoritativeClaims({ source_ids: (live.source_ids ?? {}) as Record<string, string> })].sort().join(",");
    return now === row.claims ? null : `claims_moved ${now || "(none)"}`;
  }
  if (row.evidence_kind === "executive_bioguide") {
    const seed = str(live.source_ids?.["official_seed_id"]);
    if (seed !== row.seed_id) return `seed_moved ${seed ?? "(none)"}`;
    return live.term_start === row.term_start ? null : `term_start_moved ${live.term_start ?? "(none)"}`;
  }
  return `evidence_kind ${row.evidence_kind} is never written by the linker`;
}

/** One link as `--verify` reads it, with its row's bioguide and its person's primary. */
export interface VerifyLink {
  person_id: string;
  official_id: string;
  evidence_kind: string;
  bioguide: string | null;
  primary_official_id: string;
}

/**
 * The four invariants (L7) over every link: a person holds at most one
 * bioguide; a non-primary link's row carries none, so no link joins a second
 * bioguide; every person's primary is one of its links, as its primary link;
 * no person has fewer than two links. `people` is every person (one with no
 * link at all is caught too). Returns the failures.
 */
export function invariantFailures(people: readonly ExistingPerson[], links: readonly VerifyLink[]): string[] {
  const out: string[] = [];
  const of = new Map<string, VerifyLink[]>();
  for (const l of links) of.set(l.person_id, [...(of.get(l.person_id) ?? []), l]);
  for (const p of [...people].sort((a, b) => byString(a.id, b.id))) {
    const mine = of.get(p.id) ?? [];
    const bios = [...new Set(mine.map((l) => l.bioguide).filter((b): b is string => b !== null))].sort();
    if (bios.length > 1) out.push(`person ${p.id} holds ${bios.length} bioguides (${bios.join(", ")})`);
    for (const l of mine) {
      if (l.official_id !== p.primary_official_id && l.bioguide !== null) {
        out.push(`person ${p.id}: the ${l.evidence_kind} link ${l.official_id} carries bioguide ${l.bioguide}`);
      }
    }
    const pl = mine.find((l) => l.official_id === p.primary_official_id);
    if (!pl) out.push(`person ${p.id}: its primary ${p.primary_official_id} is not one of its links`);
    else if (pl.evidence_kind !== "primary_bioguide") out.push(`person ${p.id}: its primary is linked as ${pl.evidence_kind}`);
    if (mine.length < 2) out.push(`person ${p.id} has ${mine.length} link${mine.length === 1 ? "" : "s"}`);
  }
  return out;
}
