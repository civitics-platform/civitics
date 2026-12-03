/**
 * FIX-1483 (cc-359 D1, D4–D7, D10) — a Senate roll's casts by LIS member id: the
 * pure half of the vote-rolls walker's casts step (vote-rolls.ts).
 *
 * WHY. The nightly resolves a Senate cast by `lastname:STATE` over the sitting,
 * elected senators (FIX-940), so a former senator's row takes no Senate vote,
 * and nothing reads a stored Senate roll's file again. Every `<member>` of a
 * roll file carries `<lis_member_id>`, and the congress-legislators feeds map
 * that id to a bioguide (`id.lis`).
 *
 * THE KEY (D1, S1). Built at each run, in memory, from the two feeds
 * (`parseLegislatorTerms` keeps `lis`) and the nightly's bioguide map (every
 * `officials` row carrying `source_ids.congress_gov`, any tier;
 * `buildBioguideMap`, so two rows on one bioguide keep the first by id). LIS id
 * → bioguide → official id. A member with no LIS id, an id the feeds lack, an
 * id the feeds list for two bioguides, or a bioguide with no row is
 * UNRESOLVED. No name is in the path, and there is no fallback to one. Nothing
 * is written to `officials`.
 *
 * THE PLAN is the re-read walker's `planRoll`, unchanged, with the file's
 * members keyed by LIS id: its refusals (`insert_exceeds_gap` above all) are
 * this step's too. Two things are reported and never repaired (D7): a stored
 * cast that differs from the file's (`disagreements`) and a stored row whose
 * official no LIS id of the file reaches (`stored_unreached`).
 *
 * THE STAMP (D5, S2). `vote_rolls.casts_detail`: what the read inserted, why
 * it was refused, what it reported, and each unresolved member's cast as
 * printed, so a later resolution costs no request (D10: `planFromStamp`).
 */

import type { FeedMember } from "./former-members";
import { parseSenateRoll, senateMemberFields, senateMemberList } from "./votes";
import { buildBioguideMap, type BioguideRow } from "./votes-maps";
import { planRoll, type CastDisagreement, type FileMember, type RollPlan, type SkipReason, type StoredVote } from "./votes-reread";

/** D3: the fewest sitting senators whose LIS id must resolve to their row before the Senate half runs. */
export const SITTING_RESOLVED_FLOOR = 90;

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

export interface FeedRef {
  url: string;
  last_modified: string | null;
  listings: number;
}

export interface LisKey {
  /** LIS id → bioguide, from both feeds. An id listed for two bioguides is absent here and named in `ambiguous`. */
  lisToBioguide: Map<string, string>;
  /** bioguide → official id: the nightly's bioguide map. */
  bioguideToOfficial: Map<string, string>;
  ambiguous: string[];
  /** The current feed's senators, and how many resolve LIS → bioguide → a row. */
  sitting: number;
  sittingResolved: number;
  sittingMissing: Array<{ bioguide: string; lis: string | null; name: string }>;
  bioguideCollisions: number;
  feeds: { current: FeedRef; historical: FeedRef };
}

/** D1 — the key from the two parsed feeds and the officials rows that carry a bioguide. Pure. */
export function buildLisKey(
  current: readonly FeedMember[],
  historical: readonly FeedMember[],
  officials: readonly BioguideRow[],
  refs: { current: Omit<FeedRef, "listings">; historical: Omit<FeedRef, "listings"> },
): LisKey {
  const seen = new Map<string, Set<string>>();
  for (const m of [...current, ...historical]) {
    if (!m.lis) continue;
    (seen.get(m.lis) ?? seen.set(m.lis, new Set()).get(m.lis)!).add(m.bioguide);
  }
  const lisToBioguide = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const [lis, bioguides] of seen) {
    if (bioguides.size === 1) lisToBioguide.set(lis, [...bioguides][0]!);
    else ambiguous.push(lis);
  }
  const built = buildBioguideMap(officials);
  const key: LisKey = {
    lisToBioguide, bioguideToOfficial: built.map, ambiguous: ambiguous.sort(),
    sitting: 0, sittingResolved: 0, sittingMissing: [], bioguideCollisions: built.collisions.length,
    feeds: {
      current: { ...refs.current, listings: current.length },
      historical: { ...refs.historical, listings: historical.length },
    },
  };
  for (const m of current) {
    if (m.terms[m.terms.length - 1]?.type !== "sen") continue;
    key.sitting += 1;
    if (resolveLis(key, m.lis).officialId) key.sittingResolved += 1;
    else key.sittingMissing.push({ bioguide: m.bioguide, lis: m.lis, name: m.full });
  }
  return key;
}

export type UnresolvedWhy = "no_lis" | "lis_not_in_feeds" | "lis_ambiguous" | "no_row";

export interface Resolution {
  officialId: string | null;
  bioguide: string | null;
  why: UnresolvedWhy | null;
}

/** One LIS id through the key. */
export function resolveLis(key: LisKey, lis: string | null): Resolution {
  if (!lis) return { officialId: null, bioguide: null, why: "no_lis" };
  if (key.ambiguous.includes(lis)) return { officialId: null, bioguide: null, why: "lis_ambiguous" };
  const bioguide = key.lisToBioguide.get(lis) ?? null;
  if (!bioguide) return { officialId: null, bioguide: null, why: "lis_not_in_feeds" };
  const officialId = key.bioguideToOfficial.get(bioguide) ?? null;
  return officialId ? { officialId, bioguide, why: null } : { officialId: null, bioguide, why: "no_row" };
}

/** D3 — why the key may not be used this run, or null. */
export function keyRefusal(key: LisKey): string | null {
  if (key.sittingResolved < SITTING_RESOLVED_FLOOR) {
    return `${key.sittingResolved} of ${key.sitting} sitting senators resolve from an LIS id to their row (floor ${SITTING_RESOLVED_FLOOR})`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The file's members, keyed by LIS id
// ---------------------------------------------------------------------------

export interface SenateFileMember extends FileMember {
  lis: string | null;
  memberFull: string;
  state: string;
  bioguide: string | null;
  why: UnresolvedWhy | null;
}

/** A Senate LIS roll's members resolved by LIS id, or null when the body is not a roll. `key` is the LIS id. */
export function senateFileMembersByLis(body: string, key: LisKey): SenateFileMember[] | null {
  const root = parseSenateRoll(body);
  if (!root) return null;
  return senateMemberList(root).map((m) => {
    const f = senateMemberFields(m);
    const r = resolveLis(key, f.lisMemberId);
    return {
      key: f.lisMemberId ?? `(no lis) ${f.memberFull || `${f.lastName}:${f.state}`}`,
      officialId: r.officialId,
      cast: f.cast,
      livePairWith: f.livePairWith,
      lis: f.lisMemberId,
      memberFull: f.memberFull,
      state: f.state,
      bioguide: r.bioguide,
      why: r.why,
    };
  });
}

// ---------------------------------------------------------------------------
// The stamp
// ---------------------------------------------------------------------------

/** An unresolved member's cast, as the file printed it (S2). */
export interface UnresolvedCast {
  lis: string | null;
  member_full: string;
  state: string;
  cast: string;
  live_pair_with: string | null;
  why: UnresolvedWhy;
  /** The feeds' bioguide for the id, when they have one (why `no_row`). */
  bioguide: string | null;
}

/** D5 — `vote_rolls.casts_detail` after a read of the roll's file. */
export interface CastsStamp {
  in_file: number;
  /** Stored rows when the file was read. */
  stored: number;
  inserted: number;
  refused: { reason: SkipReason; detail: string | null } | null;
  disagreements: CastDisagreement[];
  stored_unreached: string[];
  unresolved: UnresolvedCast[];
  /** D10: rows inserted later from this stamp's entries, no request made. */
  from_stamp: number;
}

/** D8 — a roll that already stores its four counts. */
export const COMPLETE_STAMP = { complete: true } as const;

/** D7 — the stored rows whose official no member of the file reaches, by official id. */
export function storedUnreached(stored: readonly StoredVote[], members: readonly FileMember[]): string[] {
  const reached = new Set(members.map((m) => m.officialId).filter((x): x is string => !!x));
  return [...new Set(stored.map((r) => r.official_id))].filter((id) => !reached.has(id)).sort();
}

export function unresolvedCasts(members: readonly SenateFileMember[]): UnresolvedCast[] {
  return members.filter((m) => !m.officialId).map((m) => ({
    lis: m.lis, member_full: m.memberFull, state: m.state, cast: m.cast,
    live_pair_with: m.livePairWith, why: m.why ?? "no_lis", bioguide: m.bioguide,
  }));
}

/**
 * D4 — the plan for one roll read from its file, and the stamp it leaves.
 * `inserted` is the plan's count; the caller sets the INSERT's row count.
 */
export function castsPlan(roll: string, stored: readonly StoredVote[], members: readonly SenateFileMember[]): { plan: RollPlan; stamp: CastsStamp } {
  const plan = planRoll(roll, stored, members);
  return {
    plan,
    stamp: {
      in_file: members.length,
      stored: stored.length,
      inserted: plan.skip ? 0 : plan.insert.length,
      refused: plan.skip ? { reason: plan.skip, detail: plan.skipDetail } : null,
      disagreements: plan.disagreements,
      stored_unreached: storedUnreached(stored, members),
      unresolved: unresolvedCasts(members),
      from_stamp: 0,
    },
  };
}

/** A stamp as the database holds it: a read stamp, or D8's `{"complete": true}`, or a file error. Null when it is none of them. */
export function readStamp(raw: unknown): CastsStamp | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r["unresolved"]) || typeof r["in_file"] !== "number") return null;
  return {
    in_file: r["in_file"],
    stored: typeof r["stored"] === "number" ? r["stored"] : 0,
    inserted: typeof r["inserted"] === "number" ? r["inserted"] : 0,
    refused: (r["refused"] as CastsStamp["refused"]) ?? null,
    disagreements: Array.isArray(r["disagreements"]) ? (r["disagreements"] as CastDisagreement[]) : [],
    stored_unreached: Array.isArray(r["stored_unreached"]) ? (r["stored_unreached"] as string[]) : [],
    unresolved: r["unresolved"] as UnresolvedCast[],
    from_stamp: typeof r["from_stamp"] === "number" ? r["from_stamp"] : 0,
  };
}

/**
 * D10 — the plan for a stamped roll's entries that now resolve, with no
 * request. planRoll, unchanged: the members are the resolving entries, and the
 * file's other members (which the stamp does not carry) stand in unresolved, so
 * its `insert_exceeds_gap` and `casts_disagree` read the file's own size.
 */
export function planFromStamp(
  roll: string,
  stored: readonly StoredVote[],
  stamp: CastsStamp,
  key: LisKey,
): { plan: RollPlan; resolving: UnresolvedCast[] } {
  const resolving = stamp.unresolved.filter((u) => resolveLis(key, u.lis).officialId);
  const members: FileMember[] = resolving.map((u) => ({
    key: u.lis!, officialId: resolveLis(key, u.lis).officialId, cast: u.cast, livePairWith: u.live_pair_with,
  }));
  for (let i = members.length; i < stamp.in_file; i++) {
    members.push({ key: "(in the file, not in the stamp)", officialId: null, cast: "", livePairWith: null });
  }
  return { plan: planRoll(roll, stored, members), resolving };
}

/**
 * D10 — the stamp after `planFromStamp`'s write: a resolving entry whose
 * official the roll now stores (inserted, or stored by another writer) leaves
 * it; a refusal is recorded and the roll leaves the queue (D6).
 */
export function mergeStamp(
  stamp: CastsStamp,
  plan: RollPlan,
  resolving: readonly UnresolvedCast[],
  inserted: number,
  key: LisKey,
): CastsStamp {
  if (plan.skip) return { ...stamp, refused: { reason: plan.skip, detail: plan.skipDetail } };
  const gone = new Set(resolving.map((u) => u.lis));
  const seen = new Set(stamp.disagreements.map((d) => d.official_id));
  const reached = new Set(resolving.map((u) => resolveLis(key, u.lis).officialId));
  return {
    ...stamp,
    unresolved: stamp.unresolved.filter((u) => !gone.has(u.lis)),
    disagreements: [...stamp.disagreements, ...plan.disagreements.filter((d) => !seen.has(d.official_id))],
    stored_unreached: stamp.stored_unreached.filter((id) => !reached.has(id)),
    from_stamp: stamp.from_stamp + inserted,
  };
}
