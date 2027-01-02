/**
 * FIX-1464 (cc-344 F1, F3; cc-349 R3′) — former members' `officials` rows: the plan,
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
 *   hold_multi           two or more rows claim the member's ids and R2′'s
 *                        shape (below) does not hold; the reason names the
 *                        condition that failed
 *   hold_not_stub        the one claimant is not a plain stub: tier is not
 *                        `candidate`; it carries a `plum_id` no reviewed line
 *                        passes (F2, below), a retired claim or `is_synthetic`;
 *                        its live id is not one the dataset lists for the
 *                        member (it claims through a prior id only); or its
 *                        role may not hold its own live id and H4's role line
 *                        (below) does not fit
 *   hold_office          the stub's live id is for the other chamber than the
 *                        member's last term (an H id on a former senator) —
 *                        its FEC slots need FIX-1187's prior-office write
 *   adopt                exactly one plain stub claims, and its office agrees;
 *                        or R2′'s shape holds
 *   insert               no row claims any of the member's ids, or the
 *                        dataset lists none
 *
 * R2′ (cc-415 F1, Craig's ruling H1 of 2026-12-12, replacing R2 of 11-27). Two
 * or more claimants, none carrying a bioguide, are `adopt` when exactly one of
 * them holds the last chamber's id live, that one passes the lone-stub test
 * (F2 included) and its office agrees, and every other claimant (a SIBLING) is
 * a `candidate`-tier row whose live id the dataset lists for this member. The
 * plan names the siblings; the apply writes the adopted row only, and the
 * person linker's K1 joins each sibling to the member at its next run (a
 * `candidate` row whose every claim is listed for this one bioguide is linked
 * `feed_fec_id`, person-links.ts). No merge. A sibling's `plum_id` does not
 * stop the adopt: the sibling is not written.
 *
 * adopt_after_release (cc-415 F4, ruling H3; FIX-1480's shape). A member
 * whose ONLY cross claim is one listed id X sitting as a PRIOR id
 * (`prior_fec_candidate_ids`, never the live id) on one row R that carries
 * another bioguide, where the dataset lists X for this member alone and R
 * claims no other id of the member, and whose OTHER claimants class as
 * `adopt` (the lone-stub rule or R2′). The plan names the release (R, X, R's
 * bioguide and live id) and where X goes: onto the adopted row's prior ids
 * (`adopted`) when no other remaining claimant holds it — a prior id of
 * another office is a legal claim on a member's row (FIX-1187's
 * `priorClaims`, never role-gated), so X keeps exactly one claimant — or
 * `kept:<row>` when one remaining claimant already claims it. Any other cross
 * claim, two remaining claimants of X, no other claimant, or a remainder that
 * holds stays `hold_cross_bioguide` with the reason.
 *
 * F2 (cc-415, ruling H2) — a `plum_id` on the stub to be adopted passes the
 * lone-stub test only when a `same_person` line of
 * `former-members-reviewed.tsv` names exactly the member's bioguide, the
 * stub's live FEC id and that `plum_id` (former-members-reviewed.ts). No line:
 * "carries a plum_id, not reviewed"; `not_same`: "…, reviewed: another
 * person"; `hold`: "…, reviewed: hold".
 *
 * H4 (cc-426, Craig's ruling of 2026-12-15) — the role line. A stub that fails
 * the lone-stub test on its role ALONE (every earlier check passes), whose role
 * is the candidate role of one chamber (`CANDIDATE_ROLE_OF`, read through
 * `ROLE_TO_OFFICE`) while its live id is the other chamber's H or S id, is not
 * held for it. Its class is decided as if the role agreed, so `hold_office`,
 * R2′ and the release still apply, and an adopt carries `role_fix`: the role as
 * read and the candidate role of the live id's office. The apply corrects the
 * role in the member's one transaction, guarded on that role, before the adopt
 * (scripts/promote-former-members.ts). Any other role, a P id, or an earlier
 * failing check stays `hold_not_stub` as before. Billy Long's stub
 * (`Candidate for Senator` on `H0MO07113`) is the case.
 *
 * WHO CLAIMS AN ID IS `authoritativeClaims()` (../fec-bulk/claims), never the
 * arrays, exactly as in `legislator-ids.ts`.
 *
 * R3′ (cc-349) — every adopted stub becomes the member's `former` row. cc-344's
 * F5 kept a current-cycle candidate's stub `candidate` / active, but no stored
 * field says a stub is a 2026 candidate: the cn stage writes `metadata.cycle`
 * and `fec_election_yr` at mint and never again (`candidates.ts` insert path),
 * a 2024 file gives a sitting senator the seat's next election year (Rubio,
 * Vance, Sasse), and the members who did run in 2026 read 2024. A winner is
 * taken by bioguide when seated (`officials.ts`' preload reads every tier), and
 * since FIX-1472 a `former` row keeps its CAND_ID in fec-bulk's match index.
 * The stub's year and cycle ride in the plan as facts; they decide nothing.
 * A `former` row is on neither side of a promotion pair, so the planner reads
 * no promotion input.
 *
 * Deterministic: the output is sorted by bioguide, and a member's claimants by
 * row id, so the plan does not depend on the order rows were read in.
 */

import { isGovernorsSource } from "../../lib/governors-rows";
import { authoritativeClaims, hasAnyRetiredClaim, priorClaims } from "../fec-bulk/claims";
import { fecOfficePrefixFor, roleMayHoldFecOffice } from "../fec-bulk/electable-role";
import { canonicalizePersonName } from "../irs990/writer";
import { reviewedVerdictFor, type FormerReviewedLine } from "./former-members-reviewed";
import { currentFecId } from "./legislator-ids";

/** F1: a term must END strictly after this day (the 117th Congress opened then). */
export const SET_TERM_END_AFTER = "2021-01-03";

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
  /** `id.wikidata` (cc-377): the person linker's K4 key. Absent reads as none. */
  wikidata?: string | null;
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
      wikidata: typeof id["wikidata"] === "string" && id["wikidata"] ? id["wikidata"] : null,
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
  | "adopt_after_release"
  | "adopt"
  | "insert";

/** Every class, in precedence order. */
export const FORMER_CLASSES: readonly FormerClass[] = [
  "hold_cross_bioguide",
  "hold_multi",
  "hold_not_stub",
  "hold_office",
  "adopt_after_release",
  "adopt",
  "insert",
];

/** The classes `--apply` writes. Every hold is listed and never written. */
export const APPLIED_CLASSES: ReadonlySet<FormerClass> = new Set(["adopt_after_release", "adopt", "insert"]);

/** The two classes that adopt a stub; `--verify`'s one rule reads both. */
export const ADOPT_CLASSES: ReadonlySet<FormerClass> = new Set(["adopt_after_release", "adopt"]);

/** cc-415 F4 — the release an `adopt_after_release` makes before its adopt, in the same transaction. */
export interface Release {
  /** The row that gives the id up (another member's). */
  official_id: string;
  /** The id, one of its prior ids. */
  fec_id: string;
  /** Its bioguide and live id, asserted by the release's UPDATE. */
  bioguide: string;
  live: string | null;
  /** Where the id is claimed after: `adopted` (appended to the adopted row's prior ids) or `kept:<row id>`. */
  to: string;
}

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
  /** `updated_at` as the read printed it (cc-415 F1: a sibling's is recorded, and `--verify` reads it unchanged). */
  updated_at?: string | null;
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
  /** `source_ids.plum_id`, or null (cc-415 F3: the dry run prints PLUM's facts for it). */
  plum_id: string | null;
}

/** cc-415 F1 — a claimant the adopt leaves as it is: a campaign record the person linker joins. */
export interface Sibling {
  id: string;
  live: string | null;
  /** Its `updated_at` at the read; `--verify` reads it unchanged. */
  updated_at: string | null;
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
  /** adopt: the stub's `metadata.fec_election_yr`. */
  fec_election_yr: number | null;
  /** adopt: the stub's `metadata.cycle`. */
  fec_cycle: number | null;
  /** adopt: the stub's `source_ids.plum_id` (a reviewed pair, F2), asserted in the UPDATE's WHERE; else null. */
  expected_plum: string | null;
  /** adopt under R2′: the other claimants, never written. Empty otherwise. */
  siblings: Sibling[];
  /** adopt_after_release: the release; else null. */
  release: Release | null;
  /** H4 (cc-426) — an adopt whose stub is held on its role alone: the role line the apply writes first; else null. */
  role_fix: RoleFix | null;
  claimants: Claimant[];
  reason: string;
}

/** H4 (cc-426) — the role line: the stub's `role_title` as the dry run read it, and the one the apply sets before the adopt. */
export interface RoleFix {
  from: string;
  to: string;
}

/**
 * H4 — each chamber's candidate role: what a role line writes. Read through
 * `fecOfficePrefixFor` (ROLE_TO_OFFICE) in `roleLineFor`, and a test holds the
 * two to one another.
 */
export const CANDIDATE_ROLE_OF: Readonly<Record<"H" | "S", string>> = {
  H: "Candidate for Representative",
  S: "Candidate for Senator",
};

/**
 * H4 — the role line for a stub whose role may not hold its live id, or null
 * when the rule does not fit: the role must be exactly one chamber's candidate
 * role (ROLE_TO_OFFICE maps it to H or S) and the live id the other chamber's.
 * A P id, `Candidate for President`, a sitting role (`Senator`), a role the map
 * lacks, or a role that agrees all read null.
 */
export function roleLineFor(role: string | null, live: string | null): RoleFix | null {
  const office = live?.[0];
  if (role === null || (office !== "H" && office !== "S")) return null;
  const other = office === "H" ? "S" : "H";
  if (role !== CANDIDATE_ROLE_OF[other] || fecOfficePrefixFor(role) !== other) return null;
  return { from: role, to: CANDIDATE_ROLE_OF[office] };
}

function strOf(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function carrier(r: ClaimRow): { source_ids: Record<string, string> } {
  return { source_ids: (r.source_ids ?? {}) as Record<string, string> };
}

/** The lone-stub test's answer: why the claimant is held (null: it passes), and the role line it needs to pass (H4). */
interface StubTest {
  why: string | null;
  role_fix: RoleFix | null;
}

/**
 * Why a claimant is not a plain stub to adopt, or `why: null` when it is (F2:
 * a `plum_id` passes on a `same_person` line). The checks run in this order
 * and the first failing one is the reason; the role is LAST, so H4's role line
 * is reached only by a stub that passes every other check.
 */
function stubTest(r: ClaimRow, m: FeedMember, reviewed: readonly FormerReviewedLine[]): StubTest {
  const held = (why: string): StubTest => ({ why, role_fix: null });
  const s = r.source_ids ?? {};
  const live = strOf(s["fec_candidate_id"]);
  if (r.tier !== "candidate") return held(`tier ${r.tier ?? "(none)"}`);
  const plum = strOf(s["plum_id"]);
  if (plum) {
    const verdict = reviewedVerdictFor(reviewed, m.bioguide, live, plum);
    if (verdict === null) return held("carries a plum_id, not reviewed");
    if (verdict === "not_same") return held("carries a plum_id, reviewed: another person");
    if (verdict === "hold") return held("carries a plum_id, reviewed: hold");
  }
  if (hasAnyRetiredClaim(carrier(r))) return held("carries a retired claim");
  if (r.is_synthetic === true) return held("is_synthetic");
  if (!live || !m.fec.includes(live)) return held(`live id ${live ?? "(none)"} is not listed for ${m.bioguide}`);
  if (!roleMayHoldFecOffice(r.role_title, live[0])) {
    const fix = roleLineFor(r.role_title, live);
    return fix ? { why: null, role_fix: fix } : held(`role '${r.role_title ?? ""}' may not hold its live id ${live}`);
  }
  return { why: null, role_fix: null };
}

/** The reason's note for a role line. */
function roleLineNote(fix: RoleFix | null): string {
  return fix ? `; role line '${fix.from}' → '${fix.to}'` : "";
}

/**
 * F3 — one class per member of the set.
 *
 * `listings` is every listing of both files (for the cross-bioguide test);
 * `rows` is at least every row that claims an id some member of `set` lists.
 * Extra rows are harmless: only claims of a member's own ids are read.
 * `reviewed` is `former-members-reviewed.tsv`'s lines (F2); none by default.
 */
export function planFormerMembers(
  set: readonly FeedMember[],
  listings: readonly FeedMember[],
  rows: readonly ClaimRow[],
  reviewed: readonly FormerReviewedLine[] = [],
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
          plum_id: strOf(r.source_ids?.["plum_id"]),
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
      fec_election_yr: null as number | null,
      fec_cycle: null as number | null,
      expected_plum: null as string | null,
      siblings: [] as Sibling[],
      release: null as Release | null,
      role_fix: null as RoleFix | null,
      claimants,
    };

    const feedCross: string[] = [];
    for (const id of base.fec) {
      const others = [...(listedFor.get(id) ?? [])].filter((b) => b !== m.bioguide).sort();
      if (others.length > 0) feedCross.push(`${id} also listed for ${others.join(", ")}`);
    }
    const bound = claimants.filter((c) => c.bioguide !== null);
    const cross = [...feedCross, ...bound.map((c) => `claimed by ${c.id} (bioguide ${c.bioguide})`)];
    if (cross.length > 0) {
      out.push({ ...base, ...classifyRelease(m, feedCross, bound, claimants, claimantRows, reviewed, cross.join("; ")) });
      continue;
    }
    out.push({ ...base, ...classifyStubs(m, claimants, claimantRows, reviewed) });
  }
  return out;
}

/** What `classifyStubs` / `classifyRelease` decide; merged over the entry's base. */
type StubOutcome = Pick<PlanEntry, "cls" | "reason"> &
  Partial<Pick<PlanEntry, "official_id" | "expected_live" | "fec_election_yr" | "fec_cycle" | "expected_plum" | "siblings" | "release" | "role_fix">>;

/**
 * cc-415 F4 — a cross claim that is FIX-1480's shape is `adopt_after_release`;
 * every other is `hold_cross_bioguide` (`crossReason`, plus why a releasable
 * one still holds). `bound` are the claimants carrying a bioguide.
 */
function classifyRelease(
  m: FeedMember,
  feedCross: readonly string[],
  bound: readonly Claimant[],
  claimants: readonly Claimant[],
  rowsById: ReadonlyMap<string, ClaimRow>,
  reviewed: readonly FormerReviewedLine[],
  crossReason: string,
): StubOutcome {
  const hold = (why?: string): StubOutcome => ({ cls: "hold_cross_bioguide", reason: why ? `${crossReason}; ${why}` : crossReason });
  // The only cross claim: no id listed for another bioguide, one claimant carrying a bioguide.
  if (feedCross.length > 0 || bound.length !== 1) return hold();
  const r = bound[0]!;
  const row = rowsById.get(r.id)!;
  const mine = authoritativeClaims(carrier(row)).filter((id) => m.fec.includes(id));
  if (mine.length !== 1) return hold();
  const x = mine[0]!;
  // A prior id, never the live one.
  if (r.live === x || !priorClaims(carrier(row)).includes(x)) return hold();
  const rest = claimants.filter((c) => c.id !== r.id);
  if (rest.length === 0) return hold(`releasable ${r.id}:${x}, but no other row claims the member's ids`);
  const after = classifyStubs(m, rest, rowsById, reviewed);
  if (after.cls !== "adopt") return hold(`releasable ${r.id}:${x}, but without it ${after.cls}: ${after.reason}`);
  const keepers = rest.filter((c) => authoritativeClaims(carrier(rowsById.get(c.id)!)).includes(x));
  if (keepers.length > 1) return hold(`releasable ${r.id}:${x}, but ${keepers.length} other rows claim ${x}`);
  const to = keepers.length === 1 ? `kept:${keepers[0]!.id}` : "adopted";
  return {
    ...after,
    cls: "adopt_after_release",
    release: { official_id: r.id, fec_id: x, bioguide: r.bioguide!, live: r.live, to },
    reason:
      `release ${x} from ${r.id} (bioguide ${r.bioguide}, live ${r.live ?? "-"}), then ${after.reason}; ` +
      `${x} → ${to === "adopted" ? `${after.official_id}'s prior ids` : `kept on ${keepers[0]!.id}`}`,
  };
}

function claimantLine(c: Claimant): string {
  return `${c.id} ${c.tier ?? "?"} live ${c.live ?? "-"} yr ${c.fec_election_yr ?? "-"}${c.holds_last_chamber_id ? " (last chamber's id)" : ""}`;
}

/**
 * The classes after the cross-bioguide test: no claimant (insert), one (the
 * lone-stub rule), two or more (R2′). `claimants` carry no bioguide here.
 */
function classifyStubs(
  m: FeedMember,
  claimants: readonly Claimant[],
  rowsById: ReadonlyMap<string, ClaimRow>,
  reviewed: readonly FormerReviewedLine[],
): StubOutcome {
  const office = lastOffice(m);
  const chamber = office === "S" ? "Senate" : "House";
  if (claimants.length === 0) {
    return { cls: "insert", reason: m.fec.length === 0 ? "the dataset lists no FEC id" : "no row claims a listed id" };
  }
  const adoptOf = (row: ClaimRow, live: string, roleFix: RoleFix | null): StubOutcome => ({
    cls: "adopt",
    official_id: row.id,
    expected_live: live,
    fec_election_yr: row.fec_election_yr,
    fec_cycle: row.fec_cycle,
    expected_plum: strOf(row.source_ids?.["plum_id"]),
    role_fix: roleFix,
    reason: `${row.id} holds ${live}${roleLineNote(roleFix)}`,
  });
  if (claimants.length === 1) {
    const row = rowsById.get(claimants[0]!.id)!;
    const live = claimants[0]!.live;
    const t = stubTest(row, m, reviewed);
    if (t.why !== null) return { cls: "hold_not_stub", reason: `${row.id}: ${t.why}` };
    // H4: a role line decides nothing here — the office test reads the live id.
    if (!live!.startsWith(office)) return { cls: "hold_office", reason: `${row.id} holds ${live} live; the last term is ${chamber}` };
    return adoptOf(row, live!, t.role_fix);
  }

  // R2′ — two or more.
  const all = claimants.map(claimantLine).join("; ");
  const multi = (why: string): StubOutcome => ({ cls: "hold_multi", reason: `${why} — ${all}` });
  const flagged = claimants.filter((c) => c.holds_last_chamber_id);
  if (flagged.length === 0) return multi("no claimant holds the last chamber's id");
  if (flagged.length > 1) return multi(`${flagged.length} claimants hold a last chamber's id`);
  const primary = flagged[0]!;
  const row = rowsById.get(primary.id)!;
  const t = stubTest(row, m, reviewed);
  if (t.why !== null) return multi(`${row.id} holds the last chamber's id, but ${t.why}`);
  if (!primary.live!.startsWith(office)) return multi(`${row.id} holds ${primary.live} live; the last term is ${chamber}`);
  const siblings: Sibling[] = [];
  for (const c of claimants) {
    if (c.id === primary.id) continue;
    if (c.tier !== "candidate") return multi(`sibling ${c.id} is tier ${c.tier ?? "(none)"}, not candidate`);
    if (!c.live || !m.fec.includes(c.live)) return multi(`sibling ${c.id}'s live id ${c.live ?? "(none)"} is not listed for ${m.bioguide}`);
    siblings.push({ id: c.id, live: c.live, updated_at: rowsById.get(c.id)!.updated_at ?? null });
  }
  return {
    ...adoptOf(row, primary.live!, t.role_fix),
    siblings,
    reason: `${row.id} holds ${primary.live} (the last chamber's id)${roleLineNote(t.role_fix)}; not written: ${siblings.map((s) => `${s.id} ${s.live}`).join(", ")}`,
  };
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
  /** `metadata.source`. */
  source?: string | null;
}

export type NameIndex = Map<string, NameRow[]>;

/** plum-book's key (lower-cased, whitespace collapsed `full_name`) and the two irs990 tied an officer by until cc-546, namespaced. */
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
    if (isGovernorsSource(r.source)) continue; // neither resolver reads a governor's row (cc-482 D)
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
