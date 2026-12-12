/**
 * FIX-762 / FIX-763 — BrowseState ↔ GroupFilter compilers + saved-view payload.
 *
 * The graph resolves cohorts through /api/graph/group, whose real capability
 * surface (verified against the route, 2026-07-07) is narrower than the
 * GroupFilter type suggests:
 *
 *   official — gb cohort (governingBody slug/uuid; chamber= is a legacy alias
 *              for the senate/house slugs, FIX-495) composed with party/state,
 *              OR the legacy no-gb path (is_active + party + state: the
 *              state's jurisdictions OR the two metadata keys,
 *              legacyStateOrFilter in src/lib/official-state.ts, cc-396).
 *   pac      — industry-tagged PACs → top recipients (industry optional).
 *   proposal — topic-tag bubble (tag REQUIRED — 400 without).
 *   agency   — ALL active agencies; every filter field is ignored.
 *   financial — FIX-772: subtype cohorts (financial_type REQUIRED —
 *              super_pac|party_committee|corporation|union; pac routes to the
 *              dedicated industry-capable mode above). 'individual' stays
 *              refused — the route 422s it (individuals aren't enumerable as
 *              a cohort). The route ignores industry here, so industry + a
 *              non-pac subtype refuses rather than minting a lying group.
 *   initiative — NOT handled: the route 400s ("Invalid entity_type"). The
 *              compiler REFUSES to emit it rather than minting silently-dead
 *              groups.
 *
 * compileBrowseToGroupFilter mirrors exactly that surface and THROWS
 * UncompilableBrowseStateError (with a user-showable reason) on anything
 * outside it — a browse state that can't become a working live group must be
 * a visible refusal, never a no-op bubble.
 *
 * Dependency-free at runtime (type-only import from @civitics/graph) so it is
 * unit-testable under `tsx --test`.
 */

import type { GroupFilter } from "@civitics/graph";
// Value import, deliberately via the `/industries` SUBPATH rather than the
// package barrel: the barrel pulls in React, d3 and lucide, which would break
// this module's "dependency-free at runtime" property above and make it
// un-runnable under `tsx --test`. industries.ts is plain data with no imports.
import { INDUSTRY_KEYS } from "@civitics/graph/industries";
import type { BrowseKind, BrowseSort, BrowseState, FacetMap, FacetValue } from "./types";
import { normalizeSort } from "./browse-state";
import { compileScope, scopeCrumbs, UnknownScopeError } from "./scope-tree";
import { validateFacets } from "./registry";

// ── Industry token map ──────────────────────────────────────────────────────────
//
// The canonical entity_tags vocabulary. FIX-908 stopped this file declaring its
// own copy of the list: the keys now come from `INDUSTRY_KEYS` in
// @civitics/graph, which mirrors VALID_INDUSTRIES in
// packages/data/src/pipelines/tags/topics.ts (apps/civitics has no dependency
// edge to @civitics/data — see packages/graph/src/industries.ts). BUILT_IN_GROUPS
// matches it 1:1; the mismatch this map exists for lives in v1 saved rows and
// legacy URLs, which carry CustomGroupForm display labels ("Energy",
// "Healthcare", "Real Estate", "Retail & Food") or the W1 legacy "energy" token.
// Unknown tokens throw — a filter that silently matches zero rows is the failure
// mode this map exists to prevent.

export { INDUSTRY_KEYS as CANONICAL_INDUSTRY_TOKENS } from "@civitics/graph/industries";

const CANONICAL_SET: ReadonlySet<string> = new Set(INDUSTRY_KEYS);

/** Legacy/display tokens (lowercased, trimmed) → canonical entity_tags token. */
const INDUSTRY_ALIASES: Record<string, string> = {
  "energy":           "oil_gas",
  "oil & gas":        "oil_gas",
  "healthcare":       "health",
  // FIX-908 back-compat: `pharma` was the canonical key until the blanket rename
  // to `health`. An old URL or saved row carrying it must still resolve rather
  // than throw UnknownIndustryTokenError. `pharmaceutical` was never canonical —
  // it was a single hallucinated AI tag, deleted by FIX-909 — but it is a
  // plausible thing for a natural-language query to produce, so it keeps mapping.
  "pharma":           "health",
  "pharmaceutical":   "health",
  "health care":      "health",
  "real estate":      "real_estate",
  "retail & food":    "retail",
  "lobby / advocacy": "lobby",
  "advocacy":         "lobby",
};

export class UnknownIndustryTokenError extends Error {
  constructor(public readonly token: string) {
    super(
      `Unknown industry token "${token}" — not in the entity_tags vocabulary ` +
      `(${INDUSTRY_KEYS.join(", ")}) and no alias maps it`,
    );
    this.name = "UnknownIndustryTokenError";
  }
}

/** Normalize an industry token to the canonical entity_tags form, or throw. */
export function normalizeIndustryToken(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (CANONICAL_SET.has(key)) return key;
  const alias = INDUSTRY_ALIASES[key];
  if (alias) return alias;
  throw new UnknownIndustryTokenError(raw);
}

// ── BrowseState → GroupFilter ───────────────────────────────────────────────────

export class UncompilableBrowseStateError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "UncompilableBrowseStateError";
  }
}

/** Sole value of a facet (callers reject multi-value via isMulti first). */
function single(v: FacetValue | undefined): string | undefined {
  if (v == null) return undefined;
  return Array.isArray(v) ? v[0] : v;
}

function isMulti(v: FacetValue | undefined): boolean {
  return Array.isArray(v) && v.length > 1;
}

/** Scope facets merged with explicit facets (explicit wins) — mirrors execute.ts. */
function mergedFacets(state: BrowseState): { kind: BrowseKind | null; facets: FacetMap } {
  let compiled;
  try {
    compiled = compileScope(state.scope);
  } catch (e) {
    if (e instanceof UnknownScopeError) {
      throw new UncompilableBrowseStateError(`Unknown scope "${state.scope}"`);
    }
    throw e;
  }
  return { kind: compiled.kind, facets: { ...compiled.facets, ...state.facets } };
}

function requireSingle(facets: FacetMap, key: string, label: string): string | undefined {
  if (isMulti(facets[key])) {
    throw new UncompilableBrowseStateError(
      `Multiple ${label} values can't define one live group — pick a single ${label}`,
    );
  }
  return single(facets[key]);
}

/**
 * Compile a BrowseState into the GroupFilter /api/graph/group can actually
 * resolve. Throws UncompilableBrowseStateError with a user-showable reason for
 * anything outside the route's real surface (see module header).
 */
export function compileBrowseToGroupFilter(state: BrowseState): GroupFilter {
  if (state.q.trim() !== "") {
    throw new UncompilableBrowseStateError(
      "A text search can't define a live group — clear the search or add rows individually",
    );
  }

  const { kind, facets } = mergedFacets(state);

  if (kind === null) {
    throw new UncompilableBrowseStateError(
      "Pick a scope first — an all-records view can't be a live group",
    );
  }

  if (kind === "official") return compileOfficial(facets);
  if (kind === "financial") return compileFinancial(facets);
  if (kind === "agency") return compileAgency(facets);

  // proposal: the route needs a topic tag, which the browse substrate has no
  // facet for; initiative/jurisdiction/institution/meeting: no route mode.
  throw new UncompilableBrowseStateError(
    `${kind} records can't form a live graph group yet`,
  );
}

function compileOfficial(facets: FacetMap): GroupFilter {
  // A multi-chamber cohort (the people/officials/federal/congress node compiles
  // chamber:[senate,house]) has no single-gb representation on the route.
  if (isMulti(facets["chamber"])) {
    throw new UncompilableBrowseStateError(
      "A whole-Congress cohort spans both chambers — pick Senate or House",
    );
  }
  const chamber = requireSingle(facets, "chamber", "chamber");
  const party = requireSingle(facets, "party", "party");
  const state = requireSingle(facets, "state", "state");
  const level = requireSingle(facets, "jurisdiction_level", "level");
  const status = requireSingle(facets, "status", "status");

  if (status !== undefined && status !== "active") {
    throw new UncompilableBrowseStateError(
      `Graph groups only resolve active officials — the "${status}" status filter can't apply`,
    );
  }

  const filter: GroupFilter = { entity_type: "official" };

  if (chamber !== undefined) {
    if (chamber !== "senate" && chamber !== "house") {
      // 'senate'/'house' are the only gb slugs the chamber facet maps onto
      // (people/officials/federal/congress compiles chamber:[senate,house] —
      // a whole-Congress cohort has no single-gb representation).
      throw new UncompilableBrowseStateError(
        `Chamber "${chamber}" has no graph cohort — pick Senate or House`,
      );
    }
    // FIX-495: governingBody slug is the canonical cohort key; chamber= is a
    // legacy alias for the same route branch. Federal level is implied.
    filter.governingBody = chamber;
  } else if (level !== undefined) {
    // Without a chamber the route falls to the legacy no-gb path (is_active +
    // party + state by jurisdiction or metadata key, legacyStateOrFilter),
    // which cannot scope by jurisdiction level.
    throw new UncompilableBrowseStateError(
      `A "${level}"-level officials cohort isn't resolvable as a live group — drill into Senate or House, or filter by state/party only`,
    );
  }

  if (party !== undefined) filter.party = party;
  if (state !== undefined) filter.state = state;
  return filter;
}

// FIX-772 — subtypes the route's entity_type=financial branch resolves (top-1000
// cohort by entity_search_index.amount_cents + donation/contract edge
// aggregation). 'pac' compiles to the dedicated industry-capable mode instead;
// 'individual' is refused (the route 422s — not enumerable as a cohort).
const GROUPABLE_FINANCIAL_TYPES: ReadonlySet<string> = new Set([
  "super_pac", "party_committee", "corporation", "union",
]);

function compileFinancial(facets: FacetMap): GroupFilter {
  const financialType = requireSingle(facets, "financial_type", "entity type");
  const industryRaw = requireSingle(facets, "industry", "industry");

  if (financialType === undefined) {
    throw new UncompilableBrowseStateError(
      "Money records only form live groups per entity type — drill into PACs, Super PACs, Party committees, or Corporations first",
    );
  }

  // PAC cohorts keep the dedicated route mode, which is the only one that
  // understands the industry filter.
  if (financialType === "pac") {
    const filter: GroupFilter = { entity_type: "pac" };
    if (industryRaw !== undefined) {
      try {
        filter.industry = normalizeIndustryToken(industryRaw);
      } catch (e) {
        if (e instanceof UnknownIndustryTokenError) {
          throw new UncompilableBrowseStateError(e.message);
        }
        throw e;
      }
    }
    return filter;
  }

  if (!GROUPABLE_FINANCIAL_TYPES.has(financialType)) {
    throw new UncompilableBrowseStateError(
      financialType === "individual"
        ? "Individual donors can't form a live group — they aren't enumerable as a cohort"
        : `"${financialType}" money entities can't form a live group yet`,
    );
  }

  // The route ignores industry for non-pac financial cohorts — emitting the
  // filter anyway would mint a group whose name lies about its members (the
  // same rule the agency branch applies to its ignored facets).
  if (industryRaw !== undefined) {
    throw new UncompilableBrowseStateError(
      "Industry filters only apply to PAC cohorts — clear the industry filter or drill into PACs",
    );
  }

  return {
    entity_type: "financial",
    financial_type: financialType as NonNullable<GroupFilter["financial_type"]>,
  };
}

function compileAgency(facets: FacetMap): GroupFilter {
  // The route ignores every agency filter field and returns ALL active
  // agencies — emitting a filter for a narrowed agency scope would mint a
  // group whose name lies about its members.
  const keys = Object.keys(facets);
  if (keys.length > 0) {
    throw new UncompilableBrowseStateError(
      "Agency groups can't be filtered yet — the graph resolves all active agencies only",
    );
  }
  return { entity_type: "agency" };
}

/** Non-throwing wrapper for UI gating (button enable/disable + reason line). */
export function tryCompileBrowseToGroupFilter(
  state: BrowseState,
): { ok: true; filter: GroupFilter } | { ok: false; reason: string } {
  try {
    return { ok: true, filter: compileBrowseToGroupFilter(state) };
  } catch (e) {
    if (e instanceof UncompilableBrowseStateError) return { ok: false, reason: e.reason };
    throw e;
  }
}

// ── GroupFilter (v1) → BrowseState up-compile ───────────────────────────────────
//
// v1 user_custom_groups rows are bounded by the route's parseFilter:
// { entity_type: official|pac|agency, chamber?, party?, state?, industry? }.
// (gb/committee/tag groups were never persisted.) industry carries v1 display
// labels — normalize through the token map; unknown tokens throw so the rail
// renders the row as unloadable instead of silently matching zero rows.

export interface V1GroupFilter {
  entity_type: "official" | "pac" | "agency";
  chamber?: "senate" | "house";
  party?: string;
  state?: string;
  industry?: string;
}

export function compileGroupFilterToBrowse(filter: V1GroupFilter): BrowseState {
  const base: BrowseState = { scope: "", facets: {}, q: "", sort: "connections_desc", cursor: null };

  if (filter.entity_type === "official") {
    const facets: FacetMap = {};
    if (filter.party) facets["party"] = filter.party;
    if (filter.state) facets["state"] = filter.state;
    const scope = filter.chamber
      ? `people/officials/federal/congress/${filter.chamber}`
      : "officials";
    return { ...base, scope, facets };
  }

  if (filter.entity_type === "pac") {
    const facets: FacetMap = {};
    if (filter.industry) facets["industry"] = normalizeIndustryToken(filter.industry);
    // money/pacs contributes financial_type:'pac' as a scope facet, so the
    // round-trip back through compileBrowseToGroupFilter lands on the pac mode.
    return { ...base, scope: "money/pacs", facets };
  }

  if (filter.entity_type === "agency") {
    return { ...base, scope: "government/agencies" };
  }

  throw new UncompilableBrowseStateError(
    `v1 group filter entity_type "${(filter as { entity_type: string }).entity_type}" has no browse scope`,
  );
}

// ── Saved-view payload (user_custom_groups.filter, FIX-763) ────────────────────

export interface SavedViewPayloadV2 {
  v: 2;
  scope: string;
  facets: FacetMap;
  q: string;
  sort: BrowseSort;
}

export function buildSavedViewPayload(state: BrowseState): SavedViewPayloadV2 {
  return { v: 2, scope: state.scope, facets: state.facets, q: state.q, sort: state.sort };
}

export class InvalidSavedViewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSavedViewError";
  }
}

export interface ParsedSavedView {
  version: 1 | 2;
  state: BrowseState;
}

function parseFacetMap(input: unknown): FacetMap {
  if (input == null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new InvalidSavedViewError("facets must be an object");
  }
  const out: FacetMap = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v as string[];
    else throw new InvalidSavedViewError(`facet "${k}" must be a string or string[]`);
  }
  return out;
}

/**
 * Parse a user_custom_groups.filter JSONB payload into a BrowseState —
 * detecting shape: `v:2` rows are BrowseState-native; rows with `entity_type`
 * are v1 GroupFilters and up-compile. Read-only — no row is ever rewritten.
 * Throws InvalidSavedViewError / UnknownIndustryTokenError on malformed or
 * unmappable payloads (callers surface the row as unloadable).
 */
export function parseSavedViewFilter(input: unknown): ParsedSavedView {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InvalidSavedViewError("filter must be an object");
  }
  const f = input as Record<string, unknown>;

  if (f["v"] === 2) {
    const scope = typeof f["scope"] === "string" ? f["scope"] : "";
    let kind: BrowseKind | null;
    try {
      kind = compileScope(scope).kind;
    } catch {
      throw new InvalidSavedViewError(`unknown scope "${scope}"`);
    }
    const facets = parseFacetMap(f["facets"]);
    const check = validateFacets(kind, facets);
    if (!check.ok) {
      throw new InvalidSavedViewError(`unknown facet key(s): ${check.unknownKeys.join(", ")}`);
    }
    return {
      version: 2,
      state: {
        scope,
        facets,
        q: typeof f["q"] === "string" ? f["q"] : "",
        sort: normalizeSort(typeof f["sort"] === "string" ? f["sort"] : null),
        cursor: null,
      },
    };
  }

  if (typeof f["entity_type"] === "string") {
    if (!["official", "pac", "agency"].includes(f["entity_type"])) {
      throw new InvalidSavedViewError(`v1 entity_type "${f["entity_type"]}" is not loadable`);
    }
    const v1: V1GroupFilter = { entity_type: f["entity_type"] as V1GroupFilter["entity_type"] };
    if (typeof f["chamber"] === "string" && (f["chamber"] === "senate" || f["chamber"] === "house")) {
      v1.chamber = f["chamber"];
    }
    if (typeof f["party"] === "string" && f["party"]) v1.party = f["party"];
    if (typeof f["state"] === "string" && f["state"]) v1.state = f["state"];
    if (typeof f["industry"] === "string" && f["industry"]) v1.industry = f["industry"];
    return { version: 1, state: compileGroupFilterToBrowse(v1) };
  }

  throw new InvalidSavedViewError("filter is neither a v2 saved view nor a v1 group filter");
}

// ── Display-name suggestion ─────────────────────────────────────────────────────

function titleize(value: string): string {
  const s = value.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Human name for a browse state ("Senate · Democrat · TX"), for group/view saves. */
export function suggestedViewName(state: BrowseState): string {
  const parts: string[] = [];
  try {
    const crumbs = scopeCrumbs(state.scope);
    const last = crumbs[crumbs.length - 1];
    if (last) parts.push(last.label);
  } catch {
    // unknown scope — facets alone will have to carry the name
  }
  for (const value of Object.values(state.facets)) {
    const vals = Array.isArray(value) ? value : [value];
    for (const v of vals) parts.push(v.length <= 3 ? v.toUpperCase() : titleize(v));
  }
  if (state.q) parts.push(`“${state.q}”`);
  return parts.join(" · ") || "All records";
}

// ── GroupFilter field coverage manifest ─────────────────────────────────────────
//
// One entry per GroupFilter field, stating which BrowseState part produces it
// (or why none can). The unit test asserts this manifest stays exhaustive over
// keyof GroupFilter, so a new GroupFilter field forces a conscious decision
// here instead of silently falling outside the compiler.

export const GROUP_FILTER_FIELD_COVERAGE: Record<keyof GroupFilter, string> = {
  entity_type:      "kind official → 'official'; kind financial + f_financial_type=pac → 'pac'; kind financial + f_financial_type super_pac|party_committee|corporation|union → 'financial' (FIX-772); kind agency → 'agency'. 'initiative' is never emitted (route 400s); 'proposal' unreachable (needs tag).",
  governingBody:    "f_chamber senate|house → gb slug (FIX-495 canonical cohort key)",
  chamber:          "never emitted — chamber compiles to governingBody; the route aliases chamber= to the same gb branch",
  party:            "f_party (single value)",
  state:            "f_state (single value, index carries abbreviations)",
  industry:         "f_industry (single value, normalized through the token map; pac cohorts only — refused with a non-pac financial subtype, which the route ignores)",
  tag:              "unreachable — the browse registry has no topic-tag facet (proposal scopes refuse to compile)",
  committeeId:      "unreachable — no committee facet in the browse registry",
  officialIds:      "handoff/bundle-only field; no browse-state source; compiler never emits it (FIX-886 — BrowseState is a predicate and cannot express a hand-picked id list, so an ids group is in-session only and does not round-trip through a saved view)",
  official_role:    "unreachable — no role facet; the route also ignores it today",
  financial_type:   "f_financial_type: pac is consumed to select the pac mode; super_pac|party_committee|corporation|union are emitted on the filter (FIX-772); individual is refused (route 422s — not enumerable)",
  proposal_type:    "unreachable — proposal scopes refuse to compile (route needs tag)",
  agency_type:      "never emitted — the route ignores it, so a narrowed agency filter would lie about its members",
  initiative_stage: "unreachable — initiative scopes refuse to compile (no route mode)",
};

// ---------------------------------------------------------------------------
// FIX-888 — session-scoped groups, and saying so.
//
// A saved view's payload IS a BrowseState (v2) — a PREDICATE. Two kinds of
// focus group cannot be expressed as one:
//
//   * an ids-group, from /search BUNDLE AS GROUP → /graph?groupIds=… , whose
//     membership is a hand-picked list (FIX-886);
//   * a selection group, from a shift-click selection, whose membership is an
//     explicit set of already-loaded node ids (FIX-826).
//
// compileBrowseToGroupFilter never emits officialIds and has no way to emit
// memberIds, so saving a view while one of those is in focus silently stores
// the FILTERS instead of the cohort. Reapplied later it resolves a predicate —
// for a bare officials group, every active official (27,753 on prod), answering
// about the whole platform under the user's group name.
//
// Craig's decision on 2026-09-19 is (b): persist nothing, and make the UI say
// so. (a) — snapshot the ids into the saved view — was declined because a
// snapshot drifts: the stored ids silently stop meaning what the user picked as
// officials leave office or merge. (c) — a real user_custom_groups membership
// table — was declined as a feature, not a fix.
//
// So the drop stops being SILENT. This is the copy, as a pure function, so the
// branch is testable without React.
// ---------------------------------------------------------------------------

/** The subset of FocusGroup this needs. Structural, so callers need no cast. */
export interface SessionScopedGroupLike {
  name: string;
  filter?: { officialIds?: string[] } | undefined;
  memberIds?: string[] | undefined;
}

/**
 * True when a group's membership cannot be reconstructed from a saved view —
 * i.e. it is hand-picked rather than derived from a predicate.
 */
export function isSessionScopedGroup(group: SessionScopedGroupLike): boolean {
  if (Array.isArray(group.memberIds)) return true;
  const ids = group.filter?.officialIds;
  return Array.isArray(ids) && ids.length > 0;
}

/**
 * The line shown before a save is confirmed, or null when nothing in focus is
 * session-scoped and the save is lossless.
 *
 * Deliberately states WHAT is lost and HOW MUCH, not just that something is:
 * "this won't be saved" invites the reader to assume the graph is what gets
 * saved. Naming the group and its size makes the trade legible.
 */
export function sessionScopedSaveNotice(
  groups: readonly SessionScopedGroupLike[],
): string | null {
  const scoped = groups.filter(isSessionScopedGroup);
  if (scoped.length === 0) return null;

  const members = (g: SessionScopedGroupLike) =>
    g.memberIds?.length ?? g.filter?.officialIds?.length ?? 0;

  if (scoped.length === 1) {
    const g = scoped[0]!;
    const n = members(g);
    return (
      `This view saves the filters, not the hand-picked group “${g.name}” ` +
      `(${n} ${n === 1 ? "member" : "members"}). Groups you pick by hand live ` +
      `only in this session.`
    );
  }

  const total = scoped.reduce((sum, g) => sum + members(g), 0);
  return (
    `This view saves the filters, not the ${scoped.length} hand-picked groups ` +
    `in focus (${total} members in total). Groups you pick by hand live only in ` +
    `this session.`
  );
}

/** The short affordance next to a session-scoped group in the focus list. */
export const SESSION_ONLY_LABEL = "session only";

/** Its tooltip. Same fact as the save notice, from the other direction. */
export const SESSION_ONLY_TITLE =
  "Hand-picked membership — this group lives only in this session. " +
  "Saving a view stores the filters, not these members.";
