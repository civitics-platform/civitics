/**
 * FIX-1464 (cc-344 F1, F3, F5) — former members' `officials` rows: the plan,
 * as pure functions. The I/O half — the two feed GETs, the reads, the writes,
 * the manifest — is `../../scripts/promote-former-members.ts`.
 *
 * WHY. `members.ts` reads only `/member?currentMember=true`, so a member who
 * left Congress after the platform started has no bioguide-keyed row, and the
 * House votes writer (`buildBioguideMap`) drops every cast they made. cc-342's
 * read 4 found that most of them already have a row: their own FEC candidate
 * stub, which claims one of the `id.fec` the congress-legislators dataset lists
 * for them. An insert beside the stub would make the name a shared key that
 * FIX-1468's G1 sends to nobody, so the work is a PROMOTION: the stub gains the
 * bioguide and becomes the member's row (R2). A member no row claims gets a new
 * row; a member two rows claim is held for a human.
 *
 * THE SET (F1). A listing of `legislators-historical.json` with SOME term
 * ending after 2021-01-03 (the 117th Congress or later; a term ending exactly
 * then is a 116th departure) and no `officials` row carrying its bioguide.
 * `parseLegislators` keeps only the last term, and the set needs every term's
 * end, so this file parses terms itself (`parseLegislatorTerms`).
 *
 * THE CLASSES (F3), first match wins, so a member lands in exactly one:
 *
 *   hold_cross_bioguide  an id the dataset lists for this member is listed for
 *                        another bioguide too, or a row carrying a bioguide
 *                        claims one (the member has none of its own, so any
 *                        bioguide on a claimant is someone else's)
 *   hold_multi           two or more rows claim the member's ids (R2)
 *   hold_not_stub        the one claimant is not a plain stub: tier is not
 *                        `candidate`; it carries a `plum_id`, a retired claim
 *                        or `is_synthetic`; its live id is not one the dataset
 *                        lists for the member (it claims through a prior id
 *                        only); or its role may not hold its own live id
 *   hold_office          the stub's live id is for the other chamber than the
 *                        member's last term (an H id on a former senator) —
 *                        its FEC slots need FIX-1187's prior-office write
 *   hold_current_candidate  an F5 stub (below) that promotion's own pass 1
 *                        pairs with a sitting row today. A kept candidate stays
 *                        a promotion input, and the RPC keeps the candidate's
 *                        `source_ids` on conflict and deletes the elected row,
 *                        so the member's bioguide would replace the sitting
 *                        member's (cc-344 read 0, STOP row 2)
 *   adopt                exactly one plain stub claims, and its office agrees
 *   insert               no row claims any of the member's ids, or the
 *                        dataset lists none
 *
 * WHO CLAIMS AN ID IS `authoritativeClaims()` (../fec-bulk/claims), never the
 * arrays, exactly as in `legislator-ids.ts`.
 *
 * F5 — an adopted stub minted from a cn{yy} file of CURRENT_CYCLE_FLOOR or
 * later (`metadata.cycle`) for an election of that year or later
 * (`metadata.fec_election_yr`) is a current-cycle candidate (R3): it keeps its
 * tier and gains only the bioguide. `current_cycle` marks it in the plan.
 * The year alone is not enough (cc-344, the clone): the cn stage writes both
 * keys at mint and never again (`candidates.ts` insert path), and a 2024-cycle
 * file lists a sitting senator with the seat's NEXT election year, so Rubio,
 * Vance and Sasse read 2028 / 2028 / 2026 and were never 2026 candidates.
 *
 * Deterministic: the output is sorted by bioguide, and a member's claimants by
 * row id, so the plan does not depend on the order rows were read in.
 */

import { authoritativeClaims, hasAnyRetiredClaim } from "../fec-bulk/claims";
import { roleMayHoldFecOffice } from "../fec-bulk/electable-role";
import { canonicalizePersonName } from "../irs990/writer";
import { currentFecId } from "./legislator-ids";

/** F1: a term must END strictly after this day (the 117th Congress opened then). */
export const SET_TERM_END_AFTER = "2021-01-03";

/**
 * F5 — an adopted stub of this FEC election year or later keeps `candidate`.
 * 2026's reports are still landing, and a winner is seated 2027-01-03, when
 * `officials.ts` takes the row by its bioguide and makes it `elected`.
 */
export const CURRENT_CYCLE_FLOOR = 2026;

// ---------------------------------------------------------------------------
// The feed, with every term
// ---------------------------------------------------------------------------

export interface FeedTerm {
  type: "rep" | "sen";
  /** YYYY-MM-DD. */
  start: string;
  /** YYYY-MM-DD. */
  end: string;
  state: string;
  /** House only; at-large and delegates are 0. Null for a Senate term. */
  district: number | null;
  /** The dataset's spelling ("Democrat"), or null. */
  party: string | null;
}

export interface FeedMember {
  bioguide: string;
  first: string | null;
  last: string | null;
  /** `name.official_full`, else first + last. */
  full: string;
  fec: string[];
  /** `id.lis`, the Senate roll files' key. Counted, not used (cc-344 read 3). */
  lis: string | null;
  /** In start order. Never empty. */
  terms: FeedTerm[];
}

/**
 * Parse either legislators file with every term kept. A listing with no
 * bioguide or no parseable term is dropped, as `parseLegislators` drops it.
 */
export function parseLegislatorTerms(raw: unknown): FeedMember[] {
  if (!Array.isArray(raw)) throw new Error("legislators feed is not an array");
  const out: FeedMember[] = [];
  for (const m of raw as Array<Record<string, unknown>>) {
    const id = (m["id"] ?? {}) as Record<string, unknown>;
    const bioguide = typeof id["bioguide"] === "string" && id["bioguide"] ? id["bioguide"] : null;
    if (!bioguide) continue;
    const terms: FeedTerm[] = [];
    for (const t of Array.isArray(m["terms"]) ? (m["terms"] as Array<Record<string, unknown>>) : []) {
      if (typeof t["start"] !== "string" || typeof t["end"] !== "string") continue;
      if (t["type"] !== "rep" && t["type"] !== "sen") continue;
      terms.push({
        type: t["type"],
        start: t["start"],
        end: t["end"],
        state: typeof t["state"] === "string" ? t["state"] : "",
        district: t["type"] === "rep" && typeof t["district"] === "number" ? t["district"] : null,
        party: typeof t["party"] === "string" && t["party"] ? t["party"] : null,
      });
    }
    if (terms.length === 0) continue;
    terms.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const name = (m["name"] ?? {}) as Record<string, unknown>;
    const first = typeof name["first"] === "string" && name["first"] ? name["first"] : null;
    const last = typeof name["last"] === "string" && name["last"] ? name["last"] : null;
    const full =
      typeof name["official_full"] === "string" && name["official_full"]
        ? name["official_full"]
        : [first, last].filter(Boolean).join(" ");
    const fec = Array.isArray(id["fec"])
      ? [...new Set((id["fec"] as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0))]
      : [];
    out.push({
      bioguide,
      first,
      last,
      full,
      fec,
      lis: typeof id["lis"] === "string" && id["lis"] ? id["lis"] : null,
      terms,
    });
  }
  return out;
}

export function lastTerm(m: FeedMember): FeedTerm {
  return m.terms[m.terms.length - 1]!;
}

/** The FEC office char of the member's last chamber. */
export function lastOffice(m: FeedMember): "H" | "S" {
  return lastTerm(m).type === "sen" ? "S" : "H";
}

/** F1 — the members with some term ending after SET_TERM_END_AFTER and no bioguide-keyed row. */
export function formerMemberSet(historical: readonly FeedMember[], bioguidesWithRows: ReadonlySet<string>): FeedMember[] {
  return historical
    .filter((m) => m.terms.some((t) => t.end > SET_TERM_END_AFTER) && !bioguidesWithRows.has(m.bioguide))
    .sort((a, b) => (a.bioguide < b.bioguide ? -1 : a.bioguide > b.bioguide ? 1 : 0));
}

// ---------------------------------------------------------------------------
// The classifier
// ---------------------------------------------------------------------------

export type FormerClass =
  | "hold_cross_bioguide"
  | "hold_multi"
  | "hold_not_stub"
  | "hold_office"
  | "hold_current_candidate"
  | "adopt"
  | "insert";

/** Every class, in precedence order. */
export const FORMER_CLASSES: readonly FormerClass[] = [
  "hold_cross_bioguide",
  "hold_multi",
  "hold_not_stub",
  "hold_office",
  "hold_current_candidate",
  "adopt",
  "insert",
];

/** The classes `--apply` writes. Every hold is listed and never written. */
export const APPLIED_CLASSES: ReadonlySet<FormerClass> = new Set(["adopt", "insert"]);

/** One `officials` row that claims some CAND_ID, as the classifier reads it. */
export interface ClaimRow {
  id: string;
  tier: string | null;
  role_title: string | null;
  is_synthetic: boolean | null;
  source_ids: Record<string, unknown> | null;
  /** `metadata.fec_election_yr`, as a number, or null. */
  fec_election_yr: number | null;
  /** `metadata.cycle`: the cn{yy} file the stub was minted from, or null. */
  fec_cycle: number | null;
}

/** A claimant as the plan reports it. */
export interface Claimant {
  id: string;
  tier: string | null;
  live: string | null;
  bioguide: string | null;
  fec_election_yr: number | null;
  fec_cycle: number | null;
  /** The claimant holds the member's last chamber's id live. */
  holds_last_chamber_id: boolean;
}

export interface PlanEntry {
  bioguide: string;
  name: string;
  chamber: "House" | "Senate";
  state: string;
  district: number | null;
  term_start: string;
  term_end: string;
  fec: string[];
  cls: FormerClass;
  /** adopt: the stub. */
  official_id: string | null;
  /** adopt: the stub's `fec_candidate_id`, asserted in the UPDATE's WHERE. */
  expected_live: string | null;
  /** F5: an adopted current-cycle candidate. */
  current_cycle: boolean;
  /** adopt: the stub's `metadata.fec_election_yr`. */
  fec_election_yr: number | null;
  /** adopt: the stub's `metadata.cycle`. */
  fec_cycle: number | null;
  claimants: Claimant[];
  reason: string;
}

function strOf(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function carrier(r: ClaimRow): { source_ids: Record<string, string> } {
  return { source_ids: (r.source_ids ?? {}) as Record<string, string> };
}

/** F5 — minted from the current cycle's file, for an election of the current cycle or later. */
export function isCurrentCycleStub(r: Pick<ClaimRow, "fec_election_yr" | "fec_cycle">): boolean {
  return (
    r.fec_election_yr !== null && r.fec_election_yr >= CURRENT_CYCLE_FLOOR &&
    r.fec_cycle !== null && r.fec_cycle >= CURRENT_CYCLE_FLOOR
  );
}

/** Why a lone claimant is not a plain stub, or null when it is. */
function notPlainStub(r: ClaimRow, m: FeedMember): string | null {
  const s = r.source_ids ?? {};
  const live = strOf(s["fec_candidate_id"]);
  if (r.tier !== "candidate") return `tier ${r.tier ?? "(none)"}`;
  if (strOf(s["plum_id"])) return "carries a plum_id";
  if (hasAnyRetiredClaim(carrier(r))) return "carries a retired claim";
  if (r.is_synthetic === true) return "is_synthetic";
  if (!live || !m.fec.includes(live)) return `live id ${live ?? "(none)"} is not listed for ${m.bioguide}`;
  if (!roleMayHoldFecOffice(r.role_title, live[0])) return `role '${r.role_title ?? ""}' may not hold its live id ${live}`;
  return null;
}

/**
 * F3 — one class per member of the set.
 *
 * `listings` is every listing of both files (for the cross-bioguide test);
 * `rows` is at least every row that claims an id some member of `set` lists.
 * Extra rows are harmless: only claims of a member's own ids are read.
 * `promotionPaired` is the candidate ids `selectPromotionPairs` pairs today.
 */
export function planFormerMembers(
  set: readonly FeedMember[],
  listings: readonly FeedMember[],
  rows: readonly ClaimRow[],
  promotionPaired: ReadonlySet<string> = new Set(),
): PlanEntry[] {
  const listedFor = new Map<string, Set<string>>();
  for (const l of listings) {
    for (const id of l.fec) {
      const s = listedFor.get(id) ?? new Set<string>();
      s.add(l.bioguide);
      listedFor.set(id, s);
    }
  }
  const claimsOf = new Map<string, ClaimRow[]>();
  const byId = new Map<string, ClaimRow>();
  for (const r of rows) if (!byId.has(r.id)) byId.set(r.id, r);
  for (const r of byId.values()) {
    for (const id of authoritativeClaims(carrier(r))) {
      const list = claimsOf.get(id) ?? [];
      list.push(r);
      claimsOf.set(id, list);
    }
  }

  const out: PlanEntry[] = [];
  for (const m of [...set].sort((a, b) => (a.bioguide < b.bioguide ? -1 : a.bioguide > b.bioguide ? 1 : 0))) {
    const t = lastTerm(m);
    const office = lastOffice(m);
    // The last chamber's id is the dataset's current-office id for the last
    // term (legislator-ids.ts' rule: the prefix, then state and district).
    const cur = currentFecId({ bioguide: m.bioguide, name: m.full, fec: m.fec, currentType: t.type, state: t.state, district: t.district });
    const isLastChamberId = (live: string | null): boolean =>
      live !== null && (cur.kind === "ok" ? live === cur.id : cur.kind === "ambiguous" && cur.candidates.includes(live));
    const claimantRows = new Map<string, ClaimRow>();
    for (const id of m.fec) for (const r of claimsOf.get(id) ?? []) claimantRows.set(r.id, r);
    const claimants: Claimant[] = [...claimantRows.values()]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((r) => {
        const live = strOf(r.source_ids?.["fec_candidate_id"]);
        return {
          id: r.id,
          tier: r.tier,
          live,
          bioguide: strOf(r.source_ids?.["congress_gov"]),
          fec_election_yr: r.fec_election_yr,
          fec_cycle: r.fec_cycle,
          holds_last_chamber_id: isLastChamberId(live),
        };
      });
    const base = {
      bioguide: m.bioguide,
      name: m.full,
      chamber: (t.type === "sen" ? "Senate" : "House") as PlanEntry["chamber"],
      state: t.state,
      district: t.district,
      term_start: t.start,
      term_end: t.end,
      fec: [...m.fec].sort(),
      official_id: null as string | null,
      expected_live: null as string | null,
      current_cycle: false,
      fec_election_yr: null as number | null,
      fec_cycle: null as number | null,
      claimants,
    };

    const cross: string[] = [];
    for (const id of base.fec) {
      const others = [...(listedFor.get(id) ?? [])].filter((b) => b !== m.bioguide).sort();
      if (others.length > 0) cross.push(`${id} also listed for ${others.join(", ")}`);
    }
    for (const c of claimants) if (c.bioguide !== null) cross.push(`claimed by ${c.id} (bioguide ${c.bioguide})`);
    if (cross.length > 0) {
      out.push({ ...base, cls: "hold_cross_bioguide", reason: cross.join("; ") });
      continue;
    }
    if (claimants.length >= 2) {
      out.push({
        ...base,
        cls: "hold_multi",
        reason: claimants
          .map((c) => `${c.id} ${c.tier ?? "?"} live ${c.live ?? "-"} yr ${c.fec_election_yr ?? "-"}${c.holds_last_chamber_id ? " (last chamber's id)" : ""}`)
          .join("; "),
      });
      continue;
    }
    if (claimants.length === 0) {
      out.push({ ...base, cls: "insert", reason: m.fec.length === 0 ? "the dataset lists no FEC id" : "no row claims a listed id" });
      continue;
    }
    const row = claimantRows.get(claimants[0]!.id)!;
    const live = claimants[0]!.live;
    const why = notPlainStub(row, m);
    if (why !== null) {
      out.push({ ...base, cls: "hold_not_stub", reason: `${row.id}: ${why}` });
      continue;
    }
    if (!live!.startsWith(office)) {
      out.push({
        ...base,
        cls: "hold_office",
        reason: `${row.id} holds ${live} live; the last term is ${base.chamber}`,
      });
      continue;
    }
    const yr = row.fec_election_yr;
    const currentCycle = isCurrentCycleStub(row);
    if (currentCycle && promotionPaired.has(row.id)) {
      out.push({
        ...base,
        cls: "hold_current_candidate",
        fec_election_yr: yr,
        fec_cycle: row.fec_cycle,
        reason: `${row.id} (yr ${yr}) is paired by promotion's pass 1 today; a kept candidate with a bioguide would overwrite the sitting row's`,
      });
      continue;
    }
    out.push({
      ...base,
      cls: "adopt",
      official_id: row.id,
      expected_live: live,
      current_cycle: currentCycle,
      fec_election_yr: yr,
      fec_cycle: row.fec_cycle,
      reason: `${row.id} holds ${live}`,
    });
  }
  return out;
}

export function classCounts(plan: readonly PlanEntry[]): Record<FormerClass, number> {
  const counts = Object.fromEntries(FORMER_CLASSES.map((c) => [c, 0])) as Record<FormerClass, number>;
  for (const e of plan) counts[e.cls]++;
  return counts;
}

// ---------------------------------------------------------------------------
// What a written row carries (F4, F6)
// ---------------------------------------------------------------------------

/** `officials.ts`' `district_name`: "District N" for a numbered House seat, else null. */
export function districtName(t: FeedTerm): string | null {
  return t.type === "rep" && t.district !== null && t.district > 0 ? `District ${t.district}` : null;
}

export function memberUrl(bioguide: string): string {
  return `https://www.congress.gov/member/${bioguide}`;
}

// ---------------------------------------------------------------------------
// The name-collision class (the census's keys, cc-342 read 4)
// ---------------------------------------------------------------------------

/** One `officials` row as the collision index reads it. */
export interface NameRow {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  tier: string | null;
  is_active: boolean | null;
  bioguide: boolean;
  plum_id: boolean;
}

export type NameIndex = Map<string, NameRow[]>;

/** plum-book's key (lower-cased, whitespace collapsed `full_name`) and irs990's two, namespaced. */
export function nameKeys(n: { full: string | null; first: string | null; last: string | null }): string[] {
  const keys = new Set<string>();
  const plum = (n.full ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (plum) keys.add(`p:${plum}`);
  const fl = canonicalizePersonName([n.first ?? "", n.last ?? ""].join(" "));
  if (fl) keys.add(`i:${fl}`);
  const full = canonicalizePersonName(n.full ?? "");
  if (full) keys.add(`i:${full}`);
  return [...keys];
}

export function buildNameIndex(rows: Iterable<NameRow>): NameIndex {
  const idx: NameIndex = new Map();
  for (const r of rows) {
    for (const k of nameKeys({ full: r.full_name, first: r.first_name, last: r.last_name })) {
      const list = idx.get(k) ?? [];
      list.push(r);
      idx.set(k, list);
    }
  }
  return idx;
}

const COLLISION_ORDER = ["sitting member", "candidate stub", "plum_id row", "other"] as const;

/**
 * The census's class of every OTHER row either resolver key finds for the
 * name the member's row will carry: "sitting member", "candidate stub",
 * "plum_id row", "other", joined with " + ", or "—".
 */
export function nameCollisionClass(
  n: { full: string | null; first: string | null; last: string | null },
  ownRowId: string | null,
  idx: NameIndex,
): string {
  const found = new Set<string>();
  for (const k of nameKeys(n)) {
    for (const r of idx.get(k) ?? []) {
      if (r.id === ownRowId) continue;
      if (r.bioguide && r.is_active === true && r.tier === "elected") found.add("sitting member");
      else if (r.plum_id) found.add("plum_id row");
      else if (r.tier === "candidate") found.add("candidate stub");
      else found.add("other");
    }
  }
  const parts = COLLISION_ORDER.filter((c) => found.has(c));
  return parts.length > 0 ? parts.join(" + ") : "—";
}
