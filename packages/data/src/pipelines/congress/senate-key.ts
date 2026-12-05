/**
 * FIX-948 (cc-367 D1–D3) — the one Senate key: a roll file's `<member>` to an
 * official id, for every writer that stores a Senate cast.
 *
 *   - the nightly's Senate write (votes.ts, `runVotesPipeline`);
 *   - the re-read walker (votes-reread.ts, `senateFileMembers`);
 *   - the vote-rolls walker's casts step (senate-casts.ts, vote-rolls.ts).
 *
 * WHY. Until cc-367 the nightly and the re-read walker resolved a Senate cast
 * by `lastname:STATE` over the SITTING elected senators (FIX-940), with no
 * date. A roll is read for the slot's holder today, not on the roll's day: on
 * 2026-11-14 the nightly's gap pass (FIX-1407 / FIX-1408) stored 2025 rolls,
 * and Lindsey Graham's casts landed on Darline Graham's row because she held
 * `graham:SC` by then (FIX-1486). Every `<member>` carries `<lis_member_id>`,
 * and the congress-legislators feeds map it to a bioguide (`id.lis`).
 *
 * THE KEY (cc-359 D1, S1). Built once a run, in memory, from the two feeds and
 * the bioguide map (every `officials` row carrying `source_ids.congress_gov`,
 * any tier; `buildBioguideMap`, so two rows on one bioguide keep the first by
 * id). LIS id → bioguide → official id. Nothing is written to `officials`.
 *
 * THE PATHS (cc-367 D2, D3). `resolveSenateMember`:
 *   - `lis`: the run has a key and the member an LIS id. An id that resolves
 *     to no row is UNRESOLVED, named with its id, and never tried by name.
 *   - `name_no_lis`: the member carries no `<lis_member_id>`. The name map.
 *   - `name_run`: the run has no key — a feed GET failed after its retry or
 *     timed out, or fewer than SITTING_RESOLVED_FLOOR sitting senators resolve.
 *     The name map, for the whole run, and the run's sync row says so.
 *
 * Pure but for `loadSenateKey` (two GETs, bounded by one AbortSignal).
 */

import { parseLegislatorTerms, type FeedMember } from "./former-members";
import {
  CURRENT_FLOOR,
  HISTORICAL_FLOOR,
  LEGISLATORS_CURRENT_URL,
  LEGISLATORS_HISTORICAL_URL,
  fetchFeedWith,
  type FeedOf,
} from "./legislator-ids-report";
import { buildBioguideMap, senateNameKey, type BioguideRow } from "./votes-maps";

/** cc-359 D3: the fewest sitting senators whose LIS id must resolve to their row before the key is used. */
export const SITTING_RESOLVED_FLOOR = 90;

/** cc-367 Item 2: both feed GETs, both attempts, share one bound. A hang costs this, and the run takes the name map. */
export const SENATE_KEY_TIMEOUT_MS = 60_000;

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
  bioguideToOfficial: ReadonlyMap<string, string>;
  ambiguous: string[];
  /** The current feed's senators, and how many resolve LIS → bioguide → a row. */
  sitting: number;
  sittingResolved: number;
  sittingMissing: Array<{ bioguide: string; lis: string | null; name: string }>;
  bioguideCollisions: number;
  feeds: { current: FeedRef; historical: FeedRef };
}

type Refs = { current: Omit<FeedRef, "listings">; historical: Omit<FeedRef, "listings"> };

/** cc-359 D1 — the key from the two parsed feeds and the officials rows that carry a bioguide. Pure. */
export function buildLisKey(
  current: readonly FeedMember[],
  historical: readonly FeedMember[],
  officials: readonly BioguideRow[],
  refs: Refs,
): LisKey {
  const built = buildBioguideMap(officials);
  return lisKeyFromMap(current, historical, built.map, built.collisions.length, refs);
}

/** The key from a bioguide map already built (the nightly's `officialMap`). Pure. */
export function lisKeyFromMap(
  current: readonly FeedMember[],
  historical: readonly FeedMember[],
  bioguideToOfficial: ReadonlyMap<string, string>,
  bioguideCollisions: number,
  refs: Refs,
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
  const key: LisKey = {
    lisToBioguide, bioguideToOfficial, ambiguous: ambiguous.sort(),
    sitting: 0, sittingResolved: 0, sittingMissing: [], bioguideCollisions,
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

/** cc-359 D3 — why the key may not be used this run, or null. */
export function keyRefusal(key: LisKey): string | null {
  if (key.sittingResolved < SITTING_RESOLVED_FLOOR) {
    return `${key.sittingResolved} of ${key.sitting} sitting senators resolve from an LIS id to their row (floor ${SITTING_RESOLVED_FLOOR})`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// One member, by path (cc-367 D1–D3)
// ---------------------------------------------------------------------------

export type SenatePath = "lis" | "name_no_lis" | "name_run";

/** The fields of a `<member>` the paths read (`senateMemberFields` gives them). */
export interface SenateMemberRef {
  lisMemberId: string | null;
  lastName: string;
  state: string;
}

export interface SenateResolution {
  officialId: string | null;
  path: SenatePath;
  /** Null when resolved. An LIS reason on the `lis` path; `name_miss` on a name path. */
  why: Exclude<UnresolvedWhy, "no_lis"> | "name_miss" | null;
  /** The feeds' bioguide for the id, on the `lis` path. */
  bioguide: string | null;
  /** The `lastname:STATE` key, on a name path ("" when the file prints neither). */
  nameKey: string | null;
}

/**
 * cc-367 D1–D3 — a `<member>` to an official id. `key` null is a run on the
 * name map (D2's second case). On the `lis` path the name map is never read.
 */
export function resolveSenateMember(
  m: SenateMemberRef,
  key: LisKey | null,
  nameMap: ReadonlyMap<string, string>,
): SenateResolution {
  if (key && m.lisMemberId) {
    const r = resolveLis(key, m.lisMemberId);
    return {
      officialId: r.officialId,
      path: "lis",
      why: r.why === "no_lis" ? null : r.why,
      bioguide: r.bioguide,
      nameKey: null,
    };
  }
  const nameKey = senateNameKey(m.lastName, m.state);
  const officialId = nameKey ? (nameMap.get(nameKey) ?? null) : null;
  return {
    officialId,
    path: key ? "name_no_lis" : "name_run",
    why: officialId ? null : "name_miss",
    bioguide: null,
    nameKey,
  };
}

/** How an unresolved member is named: its LIS id first when it has one (D3). */
export function unresolvedLabel(m: SenateMemberRef, r: SenateResolution): string {
  const name = senateNameKey(m.lastName, m.state) || `${m.lastName}:${m.state}`;
  return r.path === "lis" ? `${m.lisMemberId}/${name}` : name;
}

// ---------------------------------------------------------------------------
// The run's key (cc-367 D2, Item 2)
// ---------------------------------------------------------------------------

export interface SenateKeyFeeds {
  current: FeedOf<FeedMember>;
  historical: FeedOf<FeedMember>;
}

/** The two feeds, each under its floor, through the tree's one fetch (one retry), both under `signal`. */
export async function loadSenateKeyFeeds(signal?: AbortSignal): Promise<SenateKeyFeeds> {
  const [current, historical] = await Promise.all([
    fetchFeedWith(LEGISLATORS_CURRENT_URL, CURRENT_FLOOR, parseLegislatorTerms, signal),
    fetchFeedWith(LEGISLATORS_HISTORICAL_URL, HISTORICAL_FLOOR, parseLegislatorTerms, signal),
  ]);
  return { current, historical };
}

export interface SenateKeyRun {
  /** The key the run resolves with, or null: the run is on the name map. */
  key: LisKey | null;
  mode: "lis" | "name";
  /** Why the run is on the name map, or null. */
  reason: string | null;
  /** The key as built, also when refused (its counts are the reason). */
  built: LisKey | null;
  ms: number;
}

/** The run that never built a key (a test, or a writer handed none): the name map, and why. */
export function nameRun(reason: string): SenateKeyRun {
  return { key: null, mode: "name", reason, built: null, ms: 0 };
}

/**
 * cc-367 D2 — the run's key: two GETs under one bound, and the bioguide map the
 * caller already holds. Never throws: a failed or timed-out GET, or a key under
 * its floor, is a run on the name map with the reason.
 */
export async function loadSenateKey(
  bioguide: { map: ReadonlyMap<string, string>; collisions: number },
  deps: { loadFeeds?: (signal: AbortSignal) => Promise<SenateKeyFeeds>; timeoutMs?: number } = {},
): Promise<SenateKeyRun> {
  const t0 = Date.now();
  const timeoutMs = deps.timeoutMs ?? SENATE_KEY_TIMEOUT_MS;
  let feeds: SenateKeyFeeds;
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    feeds = await (deps.loadFeeds ?? loadSenateKeyFeeds)(signal);
  } catch (err) {
    const msg = err instanceof Error ? `${err.name === "TimeoutError" || err.name === "AbortError" ? `no answer in ${timeoutMs / 1000} s: ` : ""}${err.message}` : String(err);
    return { key: null, mode: "name", reason: `feeds: ${msg}`.slice(0, 240), built: null, ms: Date.now() - t0 };
  }
  const ref = (f: FeedOf<FeedMember>) => ({ url: f.ref.url, last_modified: f.ref.last_modified });
  const built = lisKeyFromMap(
    feeds.current.listings, feeds.historical.listings, bioguide.map, bioguide.collisions,
    { current: ref(feeds.current), historical: ref(feeds.historical) },
  );
  const why = keyRefusal(built);
  return why
    ? { key: null, mode: "name", reason: why, built, ms: Date.now() - t0 }
    : { key: built, mode: "lis", reason: null, built, ms: Date.now() - t0 };
}

// ---------------------------------------------------------------------------
// The run's tally: the sync row's fields and the log lines
// ---------------------------------------------------------------------------

export interface SenateKeyTally {
  run: SenateKeyRun;
  /** Members resolved, by path. */
  resolved: Record<SenatePath, number>;
  /** Unresolved members by label (LIS id first): why, and on how many rolls. */
  unresolved: Map<string, { why: string; rolls: number }>;
}

export function newSenateTally(run: SenateKeyRun): SenateKeyTally {
  return { run, resolved: { lis: 0, name_no_lis: 0, name_run: 0 }, unresolved: new Map() };
}

/** Count one member of one roll. */
export function tallyMember(t: SenateKeyTally, m: SenateMemberRef, r: SenateResolution): void {
  if (r.officialId) {
    t.resolved[r.path] += 1;
    return;
  }
  const label = unresolvedLabel(m, r);
  const was = t.unresolved.get(label);
  t.unresolved.set(label, { why: r.why ?? "name_miss", rolls: (was?.rolls ?? 0) + 1 });
}

const UNRESOLVED_KEPT = 50;

/** The sync row's fields (cc-367 Item 2). */
export function senateKeyMetadata(t: SenateKeyTally): Record<string, unknown> {
  const k = t.run.built;
  return {
    senate_key: t.run.mode,
    senate_key_reason: t.run.reason,
    senate_key_ms: t.run.ms,
    senate_sitting: k ? { sitting: k.sitting, resolved: k.sittingResolved, missing: k.sittingMissing.map((m) => `${m.bioguide} ${m.lis ?? "(no lis)"} ${m.name}`) } : null,
    senate_feeds_last_modified: k ? { current: k.feeds.current.last_modified, historical: k.feeds.historical.last_modified } : null,
    senate_resolved: t.resolved,
    senate_unresolved: [...t.unresolved]
      .sort((a, b) => b[1].rolls - a[1].rolls || a[0].localeCompare(b[0]))
      .slice(0, UNRESOLVED_KEPT)
      .map(([member, v]) => ({ member, why: v.why, rolls: v.rolls })),
    senate_unresolved_distinct: t.unresolved.size,
  };
}

/** The run's key, in one log line. */
export function senateKeyLine(run: SenateKeyRun): string {
  const k = run.built;
  const sitting = k ? ` · sitting ${k.sittingResolved}/${k.sitting}` : "";
  const lm = k ? ` · feeds Last-Modified ${k.feeds.current.last_modified ?? "?"} / ${k.feeds.historical.last_modified ?? "?"}` : "";
  return run.mode === "lis"
    ? `  FIX-948: Senate key lis — ${k!.lisToBioguide.size} LIS ids, ${k!.bioguideToOfficial.size} bioguide rows${sitting}${lm} (${run.ms} ms)`
    : `  ⚠ FIX-948: Senate key name — the run resolves every Senate member by lastname:STATE: ${run.reason}${sitting} (${run.ms} ms)`;
}

/** The unresolved members, most rolls first, one line each. */
export function senateUnresolvedLines(t: SenateKeyTally): string[] {
  return [...t.unresolved]
    .sort((a, b) => b[1].rolls - a[1].rolls || a[0].localeCompare(b[0]))
    .map(([member, v]) => `      ${member.padEnd(28)} ${v.why.padEnd(16)} ${v.rolls} roll(s)`);
}
