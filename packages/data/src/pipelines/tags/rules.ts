/**
 * Rule-based entity tagger.
 *
 * All rule-based tags have confidence: 1.0 and generated_by: 'rule'.
 * No AI calls — deterministic, zero cost, runs on every nightly sync.
 *
 * Covers three entity types (Node-side taggers only — the two heavy SQL
 * rebuilds, financial-entity size buckets + pre-vote timing, moved to the
 * pg_cron procedure run_rule_taggers in FIX-716):
 *   proposal       — urgency, agency sector, scope
 *   official       — tenure, voting pattern, donor pattern, industry (FIX-897)
 *   financial_entity — industry from name / NAICS matching
 *
 * Run standalone:
 *   pnpm --filter @civitics/data data:tag-rules
 */

import type { Client } from "pg";
import { createAdminClient, afterKey } from "@civitics/db";
import { startSync, completeSync, failSync } from "../sync-log";
import { selectDirect, rollupJsonbDirect, callHeavyProcedure } from "../../lib/heavy-rebuild";
import { withDirectClient, bulkUpsert } from "../../lib/direct-pg-upsert";
import { VALID_INDUSTRIES, industryDisplay } from "./topics";
import { tenureTag } from "./tenure";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TagInsert {
  entity_type: string;
  entity_id: string;
  tag: string;
  tag_category: string;
  display_label: string;
  display_icon: string | null;
  visibility: "primary" | "secondary" | "internal";
  // FIX-916: `curated` joins `rule` here — hand-audited industry overrides for
  // financial entities. The distinction is load-bearing, not cosmetic: the
  // rule scope (clear_financial_entity_rule_tags' predicate) is generated_by =
  // 'rule', so curated rows are owned by their own scope
  // (FE_CURATED_INDUSTRY_SCOPE below), which the same tagger writes.
  generated_by: "rule" | "curated";
  confidence: number;
  pipeline_version: string;
  metadata: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Agency → sector mapping
// ---------------------------------------------------------------------------

const AGENCY_SECTORS: Record<
  string,
  { tag: string; label: string; icon: string; category: string }
> = {
  EPA:  { tag: "environment",         label: "Environment",     icon: "🌊", category: "topic" },
  FDA:  { tag: "healthcare",          label: "Healthcare",      icon: "🏥", category: "topic" },
  FTC:  { tag: "consumer_protection", label: "Consumer",        icon: "🛡", category: "topic" },
  FAA:  { tag: "aviation",            label: "Aviation",        icon: "✈️", category: "topic" },
  SEC:  { tag: "finance",             label: "Finance",         icon: "📈", category: "topic" },
  DOE:  { tag: "energy",              label: "Energy",          icon: "⚡", category: "topic" },
  USDA: { tag: "agriculture",         label: "Agriculture",     icon: "🌾", category: "topic" },
  HHS:  { tag: "healthcare",          label: "Healthcare",      icon: "🏥", category: "topic" },
  DOT:  { tag: "transportation",      label: "Transport",       icon: "🚗", category: "topic" },
  ED:   { tag: "education",           label: "Education",       icon: "📚", category: "topic" },
  HUD:  { tag: "housing",             label: "Housing",         icon: "🏠", category: "topic" },
  DOD:  { tag: "defense",             label: "Defense",         icon: "🛡", category: "topic" },
  DOJ:  { tag: "justice",             label: "Justice",         icon: "⚖️", category: "topic" },
  DHS:  { tag: "homeland_security",   label: "Security",        icon: "🔒", category: "topic" },
  CFPB: { tag: "finance",             label: "Finance",         icon: "📈", category: "topic" },
  OSHA: { tag: "labor",               label: "Labor",           icon: "👷", category: "topic" },
  FCC:  { tag: "technology",          label: "Technology",      icon: "📡", category: "topic" },
  FERC: { tag: "energy",              label: "Energy",          icon: "⚡", category: "topic" },
  NOAA: { tag: "environment",         label: "Environment",     icon: "🌊", category: "topic" },
  FWS:  { tag: "environment",         label: "Environment",     icon: "🌊", category: "topic" },
  NRC:  { tag: "energy",              label: "Energy",          icon: "⚡", category: "topic" },
  CPSC: { tag: "consumer_protection", label: "Consumer",        icon: "🛡", category: "topic" },
  USCG: { tag: "transportation",      label: "Transport",       icon: "⚓", category: "topic" },
  FEMA: { tag: "emergency",           label: "Emergency",       icon: "🚨", category: "topic" },
  VA:   { tag: "veterans",            label: "Veterans",        icon: "🎖", category: "topic" },
  SBA:  { tag: "small_business",      label: "Small Biz",       icon: "🏪", category: "topic" },
};

// ---------------------------------------------------------------------------
// Industry keyword matching for financial entities
// ---------------------------------------------------------------------------

// Exported (FIX-908) so industry-vocabulary.test.ts can assert that every key
// here is a real vocabulary member. That invariant is load-bearing: the emit
// loop below drops any match whose key misses INDUSTRY_LABELS (`if (!info)
// continue`), and this function does an AUTHORITATIVE rebuild — it clears the
// whole 'industry' category first. So a key that stops resolving does not
// degrade, it silently ZEROES that industry on the next nightly.
export const INDUSTRY_KEYWORDS: Record<string, string[]> = {
  // FIX-908: key renamed `pharma` → `health` in lockstep with the VALID_INDUSTRIES
  // rename. This key IS the emitted tag — leaving it as `pharma` would make
  // every keyword match resolve to an INDUSTRY_LABELS miss and get dropped by
  // the `if (!info) continue` guard below, silently zeroing the largest industry
  // tag on the next nightly. The keyword list itself is unchanged and was always
  // health-sector, not pharmaceutical-sector; see the note in topics.ts.
  health: [
    "pharma", "drug", "medical", "health", "biotech",
    "pfizer", "merck", "physician", "hospital", "healthcare",
    "medicine", "surgical", "dental", "optometry", "nursing",
    "american medical", "american hospital", "american dental",
    "american nurses", "ama",
  ],
  oil_gas: [
    "petroleum", "exxon", "chevron", "koch", "pipeline",
    "natural gas", "propane", "fossil", "drilling", "mining",
    "coal", "american petroleum", "independent petroleum",
    "american gas", "conocophillips", "valero", "refin",
    // short keywords (word-boundary matched): oil, gas, bp
    "oil", "gas", "bp", "shell",
  ],
  finance: [
    "bank", "financial", "investment", "securities",
    "goldman", "jpmorgan", "wells", "capital", "credit",
    "insurance", "mortgage", "lending", "asset management",
    "hedge", "private equity", "venture", "ubs",
    "morgan stanley", "blackstone", "fidelity", "vanguard",
    "american bankers", "american financial", "american insurance",
    "independent insurance", "national association of insurance",
    "american council of life",
  ],
  tech: [
    "tech", "software", "google", "amazon", "microsoft",
    "digital", "internet", "semiconductor", "computer",
    "cyber", "telecom", "wireless", "broadband",
    "national cable", "ctia", "information technology",
    "computing", "electronic",
    // short keywords (word-boundary matched): att, meta, data
    "att", "meta", "data", "apple", "verizon", "comcast",
  ],
  defense: [
    "defense", "military", "lockheed", "boeing", "raytheon",
    "northrop", "general dynamics", "leidos", "bae systems",
    "aerospace", "veteran", "navy league", "air force",
    "national guard",
    "association of the united states army",
    // short keywords (word-boundary matched): army
    "army",
  ],
  real_estate: [
    "real estate", "realty", "housing", "property", "realtor",
    "builder", "homebuilder", "apartment",
    "national association of realtors", "national multifamily",
    "mortgage bankers", "home builders",
    "commercial real estate", "retail properties",
    "shopping center",
  ],
  labor: [
    "union", "workers", "seiu", "afscme", "teamsters",
    "ibew", "ufcw", "machinists", "steelworkers",
    "carpenters", "painters", "plumbers", "electricians",
    "teachers", "firefighters", "postal workers",
    "transit workers", "communications workers",
    "sheet metal", "ironworkers", "operating engineers",
    "laborers international",
    // short keywords (word-boundary matched): afl, cwa, police
    "afl", "cwa", "police",
  ],
  agriculture: [
    "farm", "agri", "crop", "cattle", "dairy",
    "sugar", "corn", "soybean", "wheat", "cotton",
    "tobacco", "poultry", "american farm",
    "national farmers", "farm bureau", "rural",
    "agribusiness", "food processing", "crystal sugar",
    "imperial sugar", "american sugar", "rice growers",
    // short keywords (word-boundary matched): pork, beef
    "pork", "beef",
  ],
  legal: [
    "attorney", "trial", "lawyers", "legal",
    "bar association", "american bar", "plaintiffs",
    "tort", "litigation",
    "american association for justice",
  ],
  retail: [
    "retail", "restaurant", "grocery", "walmart", "target",
    "home depot", "costco", "national retail",
    "national restaurant", "american restaurant",
    "convenience store", "drug store", "pharmacy chain",
    "fast food",
    // short keywords (word-boundary matched): food, lowes
    "food", "lowes",
  ],
  transportation: [
    "transport", "trucking", "airline", "railroad",
    "shipping", "freight", "logistics",
    "american trucking", "air transport", "pilots",
    "flight attendants", "united parcel", "fedex",
    "american airlines", "delta", "southwest",
    // short keywords (word-boundary matched): ups
    "ups",
  ],
  lobby: [
    "aipac", "american israel",
    "national rifle", "gun owners", "club for growth",
    "chamber of commerce", "business roundtable",
    "national federation of independent business",
    "citizens united",
    // short keywords (word-boundary matched): nra, nfib
    "nra", "nfib",
  ],
};

// ---------------------------------------------------------------------------
// FIX-1280 — which text the keyword pass reads
//
// A corporate or trade PAC (N/Q) is named after its sponsor, so its own name is
// the right thing to match. A super PAC or hybrid (O/U/V/W) is named after its
// CAUSE: "Common Defense Action Fund" → defense, "Workers Vote" → labor,
// "Support America's Police PAC" → labor, "Tech for Campaigns" → tech. Prod,
// 2026-10-05 (cc-196 read 3): 162 keyword rows on 158 of the 3,553 O/U/V/W
// committees, most of them cause words. For those four types the pass reads the
// FEC connected organisation instead, which is the sponsor when there is one
// (NAR Congressional Fund → "National Association of Realtors"). No sponsor
// (blank, or FEC's literal NONE) means no keyword row at all.
//
// One exception, Craig 2026-10-05: the `lobby` list names organisations, not
// causes (club for growth, nra, gun owners, aipac, chamber of commerce). A
// super PAC whose own name carries one IS that organisation's committee, so the
// list is still matched against the display name: Club for Growth Action
// ($181.1M IE), NRA Victory Fund ($22.0M) and Gun Owners Action Fund ($2.0M)
// keep `lobby` although their connected org is blank or NONE.
// ---------------------------------------------------------------------------

/** FEC committee types matched on their connected organisation (FIX-1280). */
export const SPONSOR_MATCHED_CMTE_TYPES: ReadonlySet<string> = new Set(["O", "U", "V", "W"]);

/** Keyword lists of organisation names, still read off an O/U/V/W committee's own name. */
export const SPONSOR_NAME_INDUSTRIES: ReadonlySet<string> = new Set(["lobby"]);

/** FEC's placeholders for "no connected organisation". */
const NO_CONNECTED_ORG = new Set(["", "NONE", "N/A", "NA"]);

export type KeywordMatchSourceName = "display_name" | "connected_org";

export type KeywordEntityInput = {
  display_name: string | null;
  /** metadata->>'fec_cmte_type_raw'; null for a non-FEC entity. */
  cmte_type: string | null;
  /** metadata->>'fec_connected_org_nm'. */
  connected_org: string | null;
};

/**
 * The text the keyword pass matches for one entity, or null when there is none.
 * O/U/V/W read the connected organisation (null without one); everything else,
 * including a non-FEC entity with no committee type, reads its display name.
 */
export function keywordMatchSource(
  entity: KeywordEntityInput,
): { text: string; source: KeywordMatchSourceName } | null {
  const type = (entity.cmte_type ?? "").trim().toUpperCase();
  if (!SPONSOR_MATCHED_CMTE_TYPES.has(type)) {
    return { text: String(entity.display_name ?? "").toLowerCase(), source: "display_name" };
  }
  const org = (entity.connected_org ?? "").trim();
  if (NO_CONNECTED_ORG.has(org.toUpperCase())) return null;
  return { text: org.toLowerCase(), source: "connected_org" };
}

/** ≤ 4-char keywords match on word boundaries ("oil" must not hit "soil"); longer ones as substrings. */
function matchesKeyword(textLower: string, kw: string): boolean {
  if (kw.length <= 4) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(textLower);
  }
  return textLower.includes(kw);
}

/** Every industry whose keyword list matches the entity, with the text it matched. */
export function matchIndustryKeywords(
  entity: KeywordEntityInput,
): Array<{ industry: string; matched_on: KeywordMatchSourceName }> {
  const primary = keywordMatchSource(entity);
  const ownName = String(entity.display_name ?? "").toLowerCase();
  const out: Array<{ industry: string; matched_on: KeywordMatchSourceName }> = [];
  for (const [industry, keywords] of Object.entries(INDUSTRY_KEYWORDS)) {
    if (primary && keywords.some((kw) => matchesKeyword(primary.text, kw))) {
      out.push({ industry, matched_on: primary.source });
    } else if (
      primary?.source !== "display_name" &&
      SPONSOR_NAME_INDUSTRIES.has(industry) &&
      keywords.some((kw) => matchesKeyword(ownName, kw))
    ) {
      out.push({ industry, matched_on: "display_name" });
    }
  }
  return out;
}

// FIX-908: the local INDUSTRY_LABELS copy that lived here is gone — the map is now
// imported from ./topics, beside VALID_INDUSTRIES, so the vocabulary and its
// labels can no longer drift apart. Runtime lookups on unvalidated keys (rollup
// values, NAICS output) go through industryDisplay().

// ---------------------------------------------------------------------------
// FIX-897 — official industry labels from donation sector affinity
//
// The derived, citeable replacement for the AI issue-area tags retired by
// FIX-896. Pure functions, exported so the shape and the vocabulary guard are
// testable without a database — the DB half (the ranked read) lives in
// tagOfficials().
// ---------------------------------------------------------------------------

/** Top 3 by dollars — see the rationale at the read site in tagOfficials(). */
export const INDUSTRY_TOP_N = 3;

export type OfficialSector = {
  industry: string;
  total_cents: number;
  donor_count: number;
  /** 1-based, by total_cents DESC. Rank 1 is the primary-visibility pill. */
  rank: number;
};

/**
 * Fail loud on vocabulary drift rather than emitting a null-labelled pill.
 * Both halves now live in topics.ts (FIX-908): VALID_INDUSTRIES is the vocabulary
 * and INDUSTRY_LABELS (read here via industryDisplay) is its label/icon table. A
 * rollup value outside either means an upstream industry tagger started emitting
 * a slug nobody registered — the FIX-889 failure one layer down, and the caller
 * would render a pill with a blank label.
 *
 * FIX-908 NOTE: official_sector_affinity_rollup STORES the industry key and is
 * refreshed incrementally off the donor dirty set, so a vocabulary key rename
 * must UPDATE that table in the same migration as entity_tags. Renaming only
 * entity_tags leaves stale keys in the rollup for every official whose donors
 * did not change, and this assert then throws and takes the whole official
 * tagger down on the next nightly.
 *
 * NOTE: `'Untagged'` — the rollup's bucket for donors with no industry tag —
 * is filtered out in SQL before this ever sees it. It is not an industry; it is
 * the absence of one, and it would (correctly) throw here.
 */
export function assertIndustryVocabulary(industries: readonly string[]): void {
  const unknown = [...new Set(industries)].filter(isOutOfVocabularyIndustry);
  if (unknown.length > 0) {
    throw new Error(
      `official_sector_affinity_rollup carries industry value(s) outside the vocabulary: ` +
        `${unknown.join(", ")}. Register them in topics.ts (VALID_INDUSTRIES + ` +
        `INDUSTRY_LABELS), or exclude them at the read — refusing to write ` +
        `null-labelled pills.`,
    );
  }
}

/** In the vocabulary AND labellable. Both halves matter — see FIX-908. */
function isOutOfVocabularyIndustry(industry: string): boolean {
  return (
    !VALID_INDUSTRIES.includes(industry as (typeof VALID_INDUSTRIES)[number]) ||
    !industryDisplay(industry)
  );
}

/**
 * FIX-920 — the officials-side read fails SOFT.
 *
 * WHY THIS IS NOT assertIndustryVocabulary(). The two call sites have opposite
 * correct failure modes, and sharing the throwing one was the bug:
 *
 *   - applyIndustryOverrides() (donor side) reads a CHECK-constrained table we
 *     control, one row per curated decision. An out-of-vocabulary value there is
 *     impossible-by-construction, so it means real drift and there is nothing
 *     sensible to degrade to — a silently dropped curated row is
 *     indistinguishable from the deliberate NULL "no industry, ever" case. It
 *     THROWS, and should keep throwing.
 *
 *   - tagOfficials() (this side) reads official_sector_affinity_rollup, whose
 *     `industry` column is an UNCONSTRAINED text mirror of whatever the donor
 *     taggers wrote. Any writer that lands one junk donor tag — the `other` rows
 *     FIX-911 traces to ai-classifier.ts, a future AI answer, a hand-edit —
 *     propagates it into the rollup for every official that donor gave to. If
 *     that value reaches rank <= 3 for even ONE official, the throw takes down
 *     the ENTIRE nightly official tagger: no tenure tags, no voting-pattern
 *     tags, no donor-profile tags, for all ~27k officials. Prod was safe only by
 *     margin — the 8 `other` donors happened not to crack any official's top 3.
 *
 * A missing pill is the right failure for a rendering path. A dead nightly is
 * not. So: drop the unknown rows, count them by key, and let the caller warn.
 *
 * The dropped rows are NOT re-ranked. Ranks come from the SQL window function
 * and are kept as-is, so an official whose rank-2 sector was junk shows its
 * rank-1 and rank-3 pills and simply has one fewer. Re-ranking would silently
 * promote a sector into primary visibility on the strength of a bug.
 *
 * Pure — no DB — so the guard is pinnable by a unit test rather than only
 * reachable through a live nightly. Same convention as FIX-917's
 * selectClassifierCandidates().
 */
export function partitionSectorRowsByVocabulary<T extends { industry: string }>(
  rows: readonly T[],
): { kept: T[]; skipped: Map<string, number> } {
  const kept: T[] = [];
  const skipped = new Map<string, number>();

  for (const row of rows) {
    if (isOutOfVocabularyIndustry(row.industry)) {
      skipped.set(row.industry, (skipped.get(row.industry) ?? 0) + 1);
      continue;
    }
    kept.push(row);
  }

  return { kept, skipped };
}

/** The counted warning for a non-empty partitionSectorRowsByVocabulary() skip set. */
export function formatSectorVocabularyWarning(skipped: ReadonlyMap<string, number>): string {
  const detail = [...skipped.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([industry, n]) => `${industry} (${n} row${n === 1 ? "" : "s"})`)
    .join(", ");
  const total = [...skipped.values()].reduce((a, b) => a + b, 0);
  return (
    `    [FIX-920] SKIPPED ${total} official_sector_affinity_rollup row(s) carrying ` +
    `industry value(s) outside the vocabulary: ${detail}. Those officials lose that ` +
    `pill; every other tag still writes. Register the key in topics.ts ` +
    `(VALID_INDUSTRIES + INDUSTRY_LABELS) or fix the donor tagger that emitted it.`
  );
}

/**
 * One `entity_tags` row per sector, shaped like the tenure/voting/donor blocks'
 * `base` object. Rank 1 is `primary` (the pill that always shows), the rest
 * `secondary` (behind "+N more").
 *
 * `metadata` carries the dollars and the donor count so the number behind the
 * label is auditable from the row itself, and `source: 'donations'` names what
 * the figure is. That wording is load-bearing: sector affinity is
 * donation-scoped by design (FIX-872) and EXCLUDES independent expenditures, so
 * the label must never imply total money raised.
 */
export function buildOfficialIndustryTags(
  officialId: string,
  sectors: readonly OfficialSector[],
): TagInsert[] {
  const out: TagInsert[] = [];
  for (const s of sectors) {
    const info = industryDisplay(s.industry);
    // Unreachable once assertIndustryVocabulary has run (it throws first) —
    // belt-and-braces so a future caller that skips the assert drops the pill
    // rather than rendering a null-labelled one.
    if (!info) continue;
    out.push({
      entity_type: "official",
      entity_id: officialId,
      tag: s.industry,
      tag_category: "industry",
      display_label: info.label,
      display_icon: info.icon,
      visibility: s.rank === 1 ? "primary" : "secondary",
      generated_by: "rule",
      confidence: 1.0,
      pipeline_version: "v1",
      metadata: {
        rank: s.rank,
        total_cents: s.total_cents,
        donor_count: s.donor_count,
        source: "donations",
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// FIX-916 — curated industry overrides for financial entities
//
// WHY THIS LIVES INSIDE tagFinancialEntities() AND NOWHERE ELSE
// ------------------------------------------------------------
// tagFinancialEntities() OWNS the whole `industry` category: every
// entity_type='financial_entity' AND generated_by='rule' AND
// tag_category='industry' row the fresh keyword+NAICS set does not hold is
// deleted, and the set is written over what is left (FIX-1517; before it, the
// whole category was cleared and re-inserted). An override applied ANYWHERE
// ELSE — a post-hoc row edit, a separate job, a migration — is therefore
// shadowed by the keyword tag on the very next nightly. That is the exact trap
// FIX-897 hit with the official industry pills (which is why THAT block also
// had to move inside tagOfficials) and the co-owned-rows failure class of
// FIX-808. The override has to be the last word inside the same function that
// owns the category.
//
// The rows are written generated_by='curated', outside the rule scope. So this
// function owns them through a second scope of its own
// (FE_CURATED_INDUSTRY_SCOPE), in the same statement. That makes a re-run a
// no-op instead of an accumulation, and it means an override whose industry
// CHANGES (or is removed from the table entirely) cannot leave a stale curated
// row behind.
//
// The source list is the 2026-07-27 dollar-weighted audit, committed at
// docs/audits/2026-07-27-industry-tag-overrides.tsv and seeded into
// public.financial_entity_industry_overrides. Keyed on fec_committee_id, not
// financial_entities.id — UUIDs are not portable across a re-seed.
// ---------------------------------------------------------------------------

export type IndustryOverride = {
  /**
   * financial_entities.id. Resolved via the fec_committee_id join for a
   * committee-keyed row, or taken straight from financial_entity_id for a
   * FIX-922 uuid-keyed one.
   */
  entity_id: string;
  /**
   * The table's primary key. 'C…' for a committee-keyed row; the synthetic
   * 'fe:<uuid>' for a FIX-922 uuid-keyed one, which is what lands in
   * entity_tags.metadata so a reader can tell the two provenances apart.
   */
  fec_committee_id: string;
  /**
   * NULL is a POSITIVE ASSERTION — "this donor carries no industry, ever" — not
   * "unknown". It is the 362 rows written NONE in the audit TSV: leadership
   * PACs, party committees and abstract vanity PACs (WinRed, NRSC, Save
   * America, Huck PAC, AmeriPAC), which are not industries at all. It must
   * SUPPRESS tagging, not merely omit it — several of them trip the keyword
   * list on their own names.
   */
  industry: string | null;
  audited_sector: string | null;
  source: string;
};

/**
 * Apply the curated overrides as the last word over the computed keyword+NAICS
 * industry set.
 *
 * For every overridden entity: drop EVERY keyword/NAICS-derived industry tag it
 * would otherwise have carried, then emit exactly ONE curated row with the
 * override's industry — or none at all when `industry` is NULL.
 *
 * Exactly-one-tag is deliberate and has a second payoff beyond correctness: it
 * collapses 96.4% of the multi-tag donation dollar mass ($328.4M of $340.8M
 * across 478 multi-tag donating donors, measured 2026-07-27) down to a single
 * tag at the source, leaving the alphabetical `DISTINCT ON … ORDER BY tag`
 * tie-break on the eight consuming surfaces almost nothing to arbitrate. That
 * tie-break is NOT changed here — see FIX-918, filed not fixed.
 *
 * Non-industry categories pass through untouched: this function owns the
 * `industry` category only.
 *
 * Pure — no DB. The caller supplies the resolved overrides.
 */
export function applyIndustryOverrides(
  computed: readonly TagInsert[],
  overrides: readonly IndustryOverride[],
): TagInsert[] {
  // Fail loud on vocabulary drift rather than silently dropping a curated row.
  // The DB CHECK constraint already pins `industry` to VALID_INDUSTRIES, so a
  // miss here means INDUSTRY_LABELS drifted away from the vocabulary — and a
  // silent drop would mean the donor keeps NO tag while looking overridden,
  // which is indistinguishable from the NULL case. Same contract as
  // assertIndustryVocabulary() on the officials side.
  assertIndustryVocabulary(
    overrides.map((o) => o.industry).filter((i): i is string => i !== null),
  );

  const overridden = new Set(overrides.map((o) => o.entity_id));

  // Drop every computed industry tag for an overridden entity. Deliberately
  // done here rather than by an early `continue` in the keyword/NAICS loops so
  // that ONE place owns the rule and it stays unit-testable without a database.
  const out = computed.filter(
    (t) => !(t.tag_category === "industry" && overridden.has(t.entity_id)),
  );

  for (const o of overrides) {
    if (o.industry === null) continue; // positive "no industry, ever"
    const info = industryDisplay(o.industry);
    if (!info) continue; // unreachable — assertIndustryVocabulary threw first
    out.push({
      entity_type: "financial_entity",
      entity_id: o.entity_id,
      tag: o.industry,
      tag_category: "industry",
      display_label: info.label,
      display_icon: info.icon,
      // Always primary: a hand-audited assignment is the most confident label
      // this entity will ever carry, and it is now the only one.
      visibility: "primary",
      generated_by: "curated",
      confidence: 1.0,
      pipeline_version: "v1",
      // `audited_sector` is the finer-grained sector the auditor actually
      // recorded (e.g. `credit_union`, `labor_union`, `electric_utility`), kept
      // so the number behind the coarse label stays auditable from the row —
      // mirrors the FIX-897 metadata shape.
      metadata: {
        source: o.source,
        audited_sector: o.audited_sector,
        fec_committee_id: o.fec_committee_id,
      },
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// FIX-651: lightweight phase timing. The 2026-06-22 nightly's rule tagger
// burned ~96 min before dying; the rollup reads are now confirmed+lifted (donor
// 34.6s, bipartisan 113.9s on prod, both direct-pg), but whether the remaining
// budget is the entity_tags upserts (2.4 GB / 3.39M rows, capped PostgREST
// path) or the paginated reads is the open deliverable-C question. These logs
// let the next nightly answer it without guessing. Cheap (one Date.now pair per
// phase) — safe to leave in.
async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    return await fn();
  } finally {
    console.info(`    [timing] ${label}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

function daysBetween(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

// TagInsert field order — the row arrays handed to bulkUpsert align to this.
const TAG_COLUMNS = [
  "entity_type", "entity_id", "tag", "tag_category",
  "display_label", "display_icon", "visibility",
  "generated_by", "confidence", "pipeline_version", "metadata",
] as const;

// FIX-651: direct-pg bulk upsert (was PostgREST .upsert in 500-row chunks with a
// 3× backoff). The financial-industry write measured 92.7s for ~21k rows on
// local Docker (uncapped); on prod's 2.4 GB / 3.39M-row entity_tags under the 8s
// service_role cap the same chunked PostgREST path is slower and retry-prone —
// a material share of the 2026-06-22 rule-tagger 96-min burn. bulkUpsert
// collapses ~N/500 capped round-trips into ~N/4000 uncapped ones over one
// session-statement_timeout-raised connection (the FIX-462 pattern). Conflict
// arbiter is the full unique constraint
// entity_tags_entity_type_entity_id_tag_tag_category_key (verified via \d),
// so ON CONFLICT (cols) DO UPDATE matches PostgREST merge-duplicates byte-for-
// byte. A non-zero `failed` now signals a real data/constraint problem rather
// than a swallowed timeout drop.
//
// FIX-949: takes the CALLER's client rather than opening its own, so the upsert
// lands inside the caller's delete+upsert transaction (see withTagRebuild
// below). It stays a plain bulkUpsert — the transaction is opened one level up,
// never around bulkUpsert itself, whose autocommit-per-chunk behaviour FIX-754's
// resume support depends on.
//
// FIX-1259: a writer overwrites only rows of its OWN provenance. The conflict
// key has no generated_by in it, so a rule tag landing on the key of an ai row
// used to rewrite that row as 'rule' — and the next nightly's rule clear then
// deleted it. Prod lost 51 ai industry rows that way across two tails (2,126 →
// 2,075, cc-180 read 4), and neither ai writer re-classifies an entity that
// already holds an industry tag, so they never came back. Now a conflict with
// an ai (or curated, or manual) row leaves that row exactly as it was and the
// incoming row is not written; the entity keeps the other writer's judgment.
//
// FIX-1517: unchanged rows are skipped too (skipUnchangedRows). Every caller
// deletes only its scope's STALE rows first (deleteStaleTags), so most of the
// fresh set lands on a row of its own provenance that is already there. A row
// whose seven written columns all match is left alone: no new tuple, no dead
// one, no index entries, and it keeps its id and created_at. A row that differs
// is updated in place. The provenance guard and the skip compose by AND.
//
// FIX-1273: returns the kept count beside rows processed, so runRuleBasedTagger
// can stamp it into the tag_rules data_sync_log row. Until then it existed only
// as the GHA log line below, and a regression in it was invisible to receipts.
// FIX-1517: kept is COUNTED, not derived. `upserted − changed` held only while
// every same-provenance row was rewritten; with unchanged rows skipped, the
// shortfall is kept + unchanged. countTagWrites below reads it from the table.
export interface TagUpsertCount {
  /** Rows processed — every row handed to bulkUpsert, kept ones included. */
  upserted: number;
  /** Fresh rows whose key holds a row of another provenance (left alone). */
  kept: number;
  /** Fresh rows written as new rows (created by this transaction). */
  written_inserted: number;
  /** Fresh rows that rewrote a row of their own provenance in place. */
  written_updated: number;
  /** Fresh rows equal to the row of their own provenance already there. */
  unchanged: number;
}

/** One tagger's write: the stale delete beside the upsert's counts. */
export interface TagWriteCount extends TagUpsertCount {
  /** Rows of the tagger's scope that the fresh set no longer holds, deleted. */
  deleted_stale: number;
}

export const ZERO_TAG_WRITE: TagWriteCount = Object.freeze({
  upserted: 0, kept: 0, written_inserted: 0, written_updated: 0, unchanged: 0, deleted_stale: 0,
});

/**
 * FIX-1517 — the fresh set's keys and provenance, staged in a temp table the
 * stale delete and the counts both read. One statement stages any size of set:
 * five parallel arrays reach the server as five parameters through unnest.
 *
 * WHY A TEMP TABLE AND NOT unnest IN PLACE (measured on the clone, cc-423; the
 * prompt's D2 allowed either): the planner has no statistics for unnest, and
 * the scope's constants (entity_type = 'official' AND generated_by = 'rule')
 * pass through the anti-join's equalities onto the unnest side, where each
 * estimates 0.5 %. The officials' stale delete then planned as a Merge Anti
 * Join on tag_category alone — 26.4M row pairs filtered, 4.3 s for 9,738 rows —
 * and the 74,937-row financial count hashed all 3.65M rows of entity_tags
 * (5.1 s, the whole heap read). From an ANALYZEd temp table: a Hash Anti Join,
 * 29 ms (officials) and 111 ms (financial entities).
 *
 * Not ON COMMIT DROP, so it works the same inside a transaction or out: it is
 * dropped first if a previous call on this session left it, a rollback takes
 * its creation back, and the session's end drops it (withTagRebuild closes its
 * connection after each tagger). pg_temp-qualified everywhere (the FIX-1248
 * convention).
 */
const FRESH = "pg_temp.tag_rules_fresh";

async function stageFreshKeys(client: Client, tags: readonly TagInsert[]): Promise<void> {
  await client.query(
    `DROP TABLE IF EXISTS ${FRESH};
     CREATE TEMP TABLE tag_rules_fresh (
       entity_type  text NOT NULL,
       entity_id    uuid NOT NULL,
       tag          text NOT NULL,
       tag_category text NOT NULL,
       generated_by text NOT NULL
     );`,
  );
  await client.query(
    `INSERT INTO ${FRESH} (entity_type, entity_id, tag, tag_category, generated_by)
     SELECT * FROM unnest($1::text[], $2::uuid[], $3::text[], $4::text[], $5::text[])`,
    [
      tags.map((t) => t.entity_type),
      tags.map((t) => t.entity_id),
      tags.map((t) => t.tag),
      tags.map((t) => t.tag_category),
      tags.map((t) => t.generated_by),
    ],
  );
  await client.query(`ANALYZE ${FRESH}`);
}

/**
 * FIX-1517 D4/D5 — what the upsert did, read from the table inside the
 * transaction, after it. One statement over the staged fresh keys:
 *   kept      — the key holds a row of another provenance;
 *   own       — the key holds a row of the fresh row's provenance;
 *   inserted  — that row was created by this transaction. `created_at` takes
 *               its default, now(), on insert and is never in the SET list, so
 *               an updated or unchanged row keeps the instant it was first
 *               written, and now() is the transaction's start in every
 *               statement of it (a savepoint included, unlike xmin).
 * The server's own rowCount (`changed`) is inserted + updated, so updated is
 * changed − inserted and unchanged is own − changed. kept + own is counted, not
 * assumed: it equals rows processed only when every fresh key holds a row after
 * the upsert, which is the identity the tag_rules row lets a reader check.
 *
 * One probe of the key a fresh row: LATERAL … LIMIT 1 is not flattened into a
 * join, so it cannot plan as a hash over the whole table (1.9 s and every heap
 * page on the clone, even from the ANALYZEd temp table); it reads only the rows
 * the upsert has just visited (569 ms for 74,937 on the clone). The key is
 * unique, so LIMIT 1 changes no count.
 */
async function countTagWrites(
  client: Client,
  processed: number,
  changed: number,
): Promise<TagUpsertCount> {
  const res = await client.query(
    `SELECT count(*) FILTER (WHERE e.generated_by <> f.generated_by)::int AS kept,
            count(*) FILTER (WHERE e.generated_by = f.generated_by)::int AS own,
            count(*) FILTER (WHERE e.generated_by = f.generated_by
                               AND e.created_at = now())::int AS inserted
       FROM ${FRESH} f
       CROSS JOIN LATERAL (
             SELECT x.generated_by, x.created_at
               FROM public.entity_tags x
              WHERE x.entity_type  = f.entity_type
                AND x.entity_id    = f.entity_id
                AND x.tag          = f.tag
                AND x.tag_category = f.tag_category
              LIMIT 1) e`,
  );
  const row = (res.rows[0] ?? {}) as { kept?: unknown; own?: unknown; inserted?: unknown };
  const kept = Number(row.kept ?? 0);
  const own = Number(row.own ?? 0);
  const inserted = Number(row.inserted ?? 0);
  const out: TagUpsertCount = {
    upserted: processed,
    kept,
    written_inserted: inserted,
    written_updated: changed - inserted,
    unchanged: own - changed,
  };
  if (kept + own !== processed || out.written_updated < 0 || out.unchanged < 0) {
    // Not thrown: the write itself succeeded (bulkUpsert throws on a failed
    // chunk). A miss here means a fresh key lost its row between the upsert and
    // this read, or the arithmetic's premise moved; the row records it as is.
    console.warn(
      `    entity_tags counts do not reconcile (FIX-1517): processed ${processed}, ` +
        `kept ${kept} + own ${own}, changed ${changed}, inserted ${inserted}`,
    );
  }
  return out;
}

/**
 * The upsert and its counts. `staged`: the caller has already staged this same
 * set (writeTagDiff does, before its stale delete); otherwise it is staged here,
 * after the upsert, for the counts.
 */
export async function upsertTags(
  client: Client,
  tags: TagInsert[],
  opts: { staged?: boolean } = {},
): Promise<TagUpsertCount> {
  if (tags.length === 0) {
    return { upserted: 0, kept: 0, written_inserted: 0, written_updated: 0, unchanged: 0 };
  }
  const rows = tags.map((t) => [
    t.entity_type, t.entity_id, t.tag, t.tag_category,
    t.display_label, t.display_icon, t.visibility,
    t.generated_by, t.confidence, t.pipeline_version, t.metadata,
  ]);
  const { upserted, failed, changed } = await bulkUpsert(client, {
    table: "entity_tags",
    columns: [...TAG_COLUMNS],
    conflictColumns: ["entity_type", "entity_id", "tag", "tag_category"],
    updateOnlyIfSame: ["generated_by"],
    skipUnchangedRows: true,
    jsonbColumns: ["metadata"],
    rows,
    label: "entity_tags",
  });
  if (failed > 0) {
    // Inside a transaction a failed chunk has already aborted it — every later
    // statement errors and the COMMIT in withTagRebuild degrades to a ROLLBACK.
    // Throw rather than return a short count so the caller rolls back loudly
    // instead of reporting a partial write as a success.
    throw new Error(`entity_tags bulk upsert: ${failed} row(s) failed`);
  }
  if (!opts.staged) await stageFreshKeys(client, tags);
  const counts = await countTagWrites(client, upserted, changed);
  console.info(`    entity_tags: ${counts.kept} row(s) kept as another writer's provenance (FIX-1259)`);
  return counts;
}

// ---------------------------------------------------------------------------
// FIX-1517 — the three taggers' scopes. Each is EXACTLY the predicate of the
// clear it replaced; the stale delete deletes inside it and nowhere else.
// Unqualified on purpose: they are spliced into the stale delete's outer WHERE,
// where the only table in scope is entity_tags, and FE_RULE_INDUSTRY_SCOPE is
// compared as text with clear_financial_entity_rule_tags' body by a test.
// ---------------------------------------------------------------------------

/** tagProposals' scope: every proposal rule row. */
export const PROPOSAL_RULE_SCOPE = "entity_type = 'proposal' AND generated_by = 'rule'";

/**
 * tagOfficials' scope: every official rule row, unscoped by category on
 * purpose (FIX-897) — see the NOTE above the write in tagOfficials.
 */
export const OFFICIAL_RULE_SCOPE = "entity_type = 'official' AND generated_by = 'rule'";

/**
 * clear_financial_entity_rule_tags(['industry'])'s predicate, restated inline
 * (FIX-1517 D2). The function stays in the database, untouched, and no longer
 * has a caller in the tagger: a function call cannot take the fresh set's
 * anti-join, and its old `SET statement_timeout = '120s'` was stripped by
 * FIX-1128 as inert anyway. rule-tag-diff.test.ts pins this string against the
 * function's body in the newest migration that defines it.
 */
export const FE_RULE_INDUSTRY_SCOPE =
  "entity_type = 'financial_entity' AND generated_by = 'rule' AND tag_category = ANY(ARRAY['industry'])";

/**
 * FIX-916 — the CURATED financial-entity industry rows, owned by the same
 * tagger. The rule scope is generated_by='rule', so curated rows sit outside it
 * by design (that is what stops the keyword pass from shadowing a hand audit).
 * The consequence is that nothing else would ever remove one: an override whose
 * industry changed, or a row deleted from financial_entity_industry_overrides
 * entirely, would leave a stale curated tag behind forever, and the entity would
 * carry TWO industries — breaking the exactly-one invariant that decision 7
 * buys. This was clearCuratedIndustryTags' predicate until FIX-1517.
 */
export const FE_CURATED_INDUSTRY_SCOPE =
  "entity_type = 'financial_entity' AND tag_category = 'industry' AND generated_by = 'curated'";

/** tagFinancialEntities' scope: both of the above, in one statement. */
export const FE_INDUSTRY_SCOPE = `(${FE_RULE_INDUSTRY_SCOPE}) OR (${FE_CURATED_INDUSTRY_SCOPE})`;

/**
 * FIX-1517 D2 — the stale delete, which replaces the clear. Deletes the rows
 * inside `scope` that have no row in the fresh set with the same four key
 * columns AND the same generated_by. Provenance is in the match on purpose: a
 * key that moves from rule to curated (an override added) or back must lose its
 * old row here, or the upsert's FIX-1259 guard would keep the old provenance.
 *
 * An EMPTY fresh set deletes the whole scope, exactly as the clear did (D6):
 * the callers decide when a set is empty, and this does not second-guess them.
 *
 * Reads the staged set (stageFreshKeys), so it runs after the staging.
 */
async function deleteStaleTags(client: Client, scope: string): Promise<number> {
  const res = await client.query(
    `DELETE FROM public.entity_tags e
      WHERE (${scope})
        AND NOT EXISTS (
              SELECT 1
                FROM ${FRESH} f
               WHERE f.entity_type  = e.entity_type
                 AND f.entity_id    = e.entity_id
                 AND f.tag          = e.tag
                 AND f.tag_category = e.tag_category
                 AND f.generated_by = e.generated_by)`,
  );
  return res.rowCount ?? 0;
}

/**
 * FIX-1517 D1 — one tagger's write, on the caller's transaction client, in
 * this order: stage the fresh keys, the stale delete, the upsert (unchanged
 * rows skipped), the counts. withTagRebuild wraps it, so a kill anywhere leaves
 * the table as it was (FIX-945 / FIX-949), and the reads stay outside and
 * before it (FIX-443).
 */
export async function writeTagDiff(
  client: Client,
  scope: string,
  tags: TagInsert[],
): Promise<TagWriteCount> {
  await stageFreshKeys(client, tags);
  const deleted_stale = await deleteStaleTags(client, scope);
  const written = await upsertTags(client, tags, { staged: true });
  return { ...written, deleted_stale };
}

function describeWrite(w: TagWriteCount): string {
  return (
    `${w.deleted_stale} stale deleted · ${w.written_inserted} inserted · ` +
    `${w.written_updated} updated · ${w.unchanged} unchanged · ${w.kept} kept ` +
    `(of ${w.upserted} processed)`
  );
}

/**
 * FIX-949 / FIX-945 — run one rule tagger's write as a single transaction:
 * stale delete + upsert + counts (writeTagDiff, FIX-1517; a clear + upsert
 * until then), all-or-nothing, on one connection.
 *
 * The bug this exists to close: every tagger cleared its category in one
 * transaction and then upserted the recomputed set in a series of separate
 * autocommitted chunks. A process death anywhere in that upsert window — the
 * cancelled nightly of 2026-07-30 05:30 UTC — left the DELETEs committed and
 * the INSERTs half-applied. Prod lost 16k of 40k `rule` industry rows and ALL
 * 425 `curated` ones, and the loss propagated into the sector-affinity rollups
 * before anyone noticed. Ordering discipline (FIX-443) cannot buy this: it
 * guards against exceptions, and by the time the process is killed the DELETEs
 * have already committed.
 *
 * Scope is ONE transaction per tagger, not one across the run — the three
 * categories are independent, and a green proposals rebuild should not be rolled
 * back by a financial-entity failure. Largest single transaction is the
 * financial-entity industry set (~40.5k rows); proposals ~16.5k, officials ~7.1k.
 *
 * The reads stay OUTSIDE, before this opens. FIX-443's ordering is still correct
 * and still load-bearing — the two mechanisms cover different halves: ordering
 * guards against a partial READ reaching the stale delete (a short fresh set
 * reads as stale rows, and the delete would take them), this guards against a
 * partial WRITE surviving the delete.
 */
async function withTagRebuild<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withDirectClient((client) => runTagRebuildTransaction(client, fn));
}

/**
 * The BEGIN/COMMIT/ROLLBACK core of withTagRebuild, split out so it can be
 * driven by a fake client in tests (opening a real connection is the one part
 * that cannot be). Exported for tests only — production callers want
 * withTagRebuild, which owns the connection lifecycle.
 */
export async function runTagRebuildTransaction<T>(
  client: Client,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  try {
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    // Best-effort — if the connection itself is gone the server rolls back for
    // us, which is precisely the kill case this exists for.
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Pagination — several tables here exceed the 1,000-row PostgREST cap
// (supabase/config.toml max_rows). Unpaginated selects silently truncate to the
// first 1,000 rows (FIX-427). Mirrors the fetchAll helper in
// enrichment/seed-backlog.ts. NOTE: set-returning RPCs are ALSO subject to the
// cap, so the rollup .rpc() calls below paginate through this same helper.
// ---------------------------------------------------------------------------

// FIX-984: 1000, PostgREST's max_rows. It was 500 -- half the cap, so every
// walk here paid twice the round-trips for no ceiling-related reason.
const PAGE_SIZE = 1000;
const MAX_ATTEMPTS = 5;

// Retry transient PostgREST/fetch failures. Both the local Kong/PostgREST stack
// and Pro occasionally drop a connection mid-pipeline ("TypeError: fetch
// failed"), especially around the heavier rollup RPCs. Crucially this THROWS
// after MAX_ATTEMPTS rather than returning a short result — a partial load must
// never be silently consumed as if complete (that is the FIX-426/427 failure
// mode, and tagOfficials/tagProposals DELETE-then-reinsert on the result).
async function callWithRetry<T>(
  label: string,
  fn: () => Promise<{ data: T | null; error: { message: string } | null }>,
): Promise<T | null> {
  let lastErr = "unknown error";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const { data, error } = await fn();
      if (!error) return data;
      lastErr = error.message;
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt - 1)));
    }
  }
  throw new Error(`${label} failed after ${MAX_ATTEMPTS} attempts: ${lastErr}`);
}

// FIX-984: keyset, not OFFSET. `loader` receives the cursor (null on the first
// page) and the page size, and must `.order(<key>)`, `.limit(limit)` and pass
// the cursor through `afterKey(q, "<key>", after)` -- all three naming the same
// unique column. Retry semantics are unchanged (callWithRetry, MAX_ATTEMPTS,
// throws rather than returning a short set: tagProposals/tagOfficials
// DELETE-then-reinsert on the result, so a partial load is data loss).
async function fetchAllPaged<T>(
  label: string,
  loader: (
    after: string | null,
    limit: number,
  ) => Promise<{ data: T[] | null; error: { message: string } | null }>,
  key: (row: T) => string,
): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (;;) {
    const rows =
      (await callWithRetry<T[]>(
        `${label} page after ${after ?? "<start>"}`,
        () => loader(after, PAGE_SIZE),
      )) ?? [];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    const next = key(rows[rows.length - 1]!);
    if (next === after) {
      throw new Error(`${label}: keyset cursor did not advance past ${next} -- key is not unique`);
    }
    after = next;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Proposal rules
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tagProposals(db: any): Promise<TagWriteCount> {
  console.info("\n  [1/3] Tagging proposals...");

  // Paginated -- proposals is 91,302 rows (prod, as of 2026-09-04), far past
  // the 1,000-row cap (FIX-427). The comment said ~73k until FIX-976 re-counted.
  const proposals = await fetchAllPaged<{
    id: string;
    title: string | null;
    type: string | null;
    status: string | null;
    introduced_at: string | null;
    created_at: string | null;
    metadata: Record<string, unknown> | null;
  }>(
    "proposals",
    (after, limit) => afterKey(
      db
        .from("proposals")
        .select("id, title, type, status, introduced_at, created_at, metadata")
        .order("id", { ascending: true })
        .limit(limit), "id", after),
    (r) => r.id,
  );

  if (proposals.length === 0) {
    console.info("    No proposals found. Skipping.");
    return { ...ZERO_TAG_WRITE };
  }

  console.info(`    Processing ${proposals.length} proposals`);
  const now = new Date();
  const allTags: TagInsert[] = [];

  for (const p of proposals) {
    const tags: TagInsert[] = [];
    const base = { entity_type: "proposal", entity_id: p.id as string, generated_by: "rule" as const, confidence: 1.0, pipeline_version: "v1" };

    // ── Urgency from comment_period_end (lives in metadata post-cutover) ────
    const commentPeriodEnd =
      (p.metadata as Record<string, string> | null)?.["comment_period_end"] ?? null;
    if (commentPeriodEnd) {
      const closeDate = new Date(commentPeriodEnd);
      const days = daysBetween(now, closeDate);

      if (days >= 0 && days <= 7) {
        tags.push({
          ...base,
          tag: "urgent",
          tag_category: "urgency",
          display_label: "Urgent",
          display_icon: "⚡",
          visibility: "primary",
          metadata: { days_until_close: days },
        });
      } else if (days > 7 && days <= 14) {
        tags.push({
          ...base,
          tag: "closing_soon",
          tag_category: "urgency",
          display_label: "Closing Soon",
          display_icon: "⏰",
          visibility: "primary",
          metadata: { days_until_close: days },
        });
      }
    }

    // ── New (added in last 7 days) ────────────────────────────────────────
    if (p.created_at) {
      const createdDaysAgo = daysBetween(new Date(p.created_at as string), now);
      if (createdDaysAgo <= 7) {
        tags.push({
          ...base,
          tag: "new",
          tag_category: "urgency",
          display_label: "New",
          display_icon: "🆕",
          visibility: "secondary",
          metadata: {},
        });
      }
    }

    // ── Agency → sector ───────────────────────────────────────────────────
    const agencyId = (p.metadata as Record<string, string> | null)?.agency_id ?? null;
    if (agencyId && AGENCY_SECTORS[agencyId]) {
      const sector = AGENCY_SECTORS[agencyId];
      tags.push({
        ...base,
        tag: sector.tag,
        tag_category: sector.category,
        display_label: sector.label,
        display_icon: sector.icon,
        visibility: "primary",
        metadata: { agency_id: agencyId },
      });
    }

    // ── Proposal type → scope ─────────────────────────────────────────────
    const type = p.type as string | null;
    if (type === "regulation" || type === "bill" || type === "executive_order") {
      tags.push({
        ...base,
        tag: "national",
        tag_category: "scope",
        display_label: "National Scope",
        display_icon: null,
        visibility: "secondary",
        metadata: { proposal_type: type },
      });
    }

    allTags.push(...tags);
  }

  // This function OWNS every proposal rule row: the fresh set is the whole
  // truth for its scope. Upsert-only writes would leave stale, time-sensitive
  // tags — 'urgent'/'closing_soon' from elapsed comment windows and 'new' tags
  // older than 7 days — accumulating indefinitely, so the scope's rows the set
  // no longer holds are deleted first (FIX-1517: only those; until then the
  // whole scope was cleared and every row inserted again each night).
  //
  // FIX-949: the write runs in ONE transaction (withTagRebuild) on one direct-pg
  // client. Two bugs closed at once. (1) Atomicity: this was clear-in-its-own-txn
  // then autocommitted upsert chunks, so a kill mid-upsert stranded the DELETE
  // without its INSERTs — the FIX-945 shape, which hit the financial-entity path
  // only because that is where the cancelled nightly landed. (2) The old
  // `.delete()` error was console.error'd and then execution FELL THROUGH into
  // the upsert, writing the fresh set onto a table that was never cleared — the
  // exact stale-table outcome FIX-443's ordering was written to prevent, never
  // applied here. A pg error throws, so a failed delete aborts the write.
  const written = await withTagRebuild((client) =>
    timed(`proposal tags write (n=${allTags.length})`, () =>
      writeTagDiff(client, PROPOSAL_RULE_SCOPE, allTags),
    ),
  );
  console.info(`    proposal tags: ${describeWrite(written)}`);
  return written;
}

// ---------------------------------------------------------------------------
// 2. Official rules
// ---------------------------------------------------------------------------

// Exported (FIX-897) so the industry block can be exercised — and, critically,
// re-run — in isolation. The property that matters is that a SECOND run
// reproduces the same industry row count rather than zeroing it: this function's
// authoritative DELETE owns every official rule tag, so anything that wrote
// industry rows from outside would silently vanish on the next nightly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function tagOfficials(db: any): Promise<TagWriteCount> {
  // [3/3] since FIX-959 — runs AFTER tagFinancialEntities + the sector-affinity
  // refresh, so the industry pills read a rollup that already reflects tonight's
  // donor tag changes.
  console.info("\n  [3/3] Tagging officials...");

  // Paginated -- officials is 37,294 rows (prod, as of 2026-09-04), past the
  // 1,000-row cap (FIX-427). The comment said ~27k until FIX-976 re-counted.
  const officials = await timed("officials fetch (paged)", () =>
    fetchAllPaged<{
      id: string;
      full_name: string;
      party: string | null;
      term_start: string | null;
      term_end: string | null;
      is_active: boolean;
    }>(
      "officials",
      (after, limit) => afterKey(
        db
          .from("officials")
          .select("id, full_name, party, term_start, term_end, is_active")
          .order("id", { ascending: true })
          .limit(limit), "id", after),
      (r) => r.id,
    ),
  );

  if (officials.length === 0) {
    console.info("    No officials found. Skipping.");
    return { ...ZERO_TAG_WRITE };
  }

  console.info(`    Processing ${officials.length} officials`);
  const now = new Date();

  // Donor + bipartisan rollups computed server-side (FIX-427 / FIX-426). The raw
  // donations (~1.4M) and votes (~590k) can't be loaded into Node and joined
  // without re-truncating at the 1,000-row cap, and the old `.in(donorIds)`
  // lookup would blow the URL-length limit once the donation load was
  // un-truncated (550k+ distinct donor ids). Each RPC returns its whole result
  // as one jsonb array — a SETOF shape would itself be capped at 1,000 rows, and
  // paginating it with .range() would re-run the aggregation per page.
  //
  // FIX-651: both rollups run over a DIRECT pg.Client (rollupJsonbDirect), not
  // the capped admin.rpc()+callWithRetry path. Measured on prod 2026-06-22:
  // get_official_donor_rollup 34.6s (> the 8s service_role cap) and
  // get_official_bipartisan_stats 113.9s (> the ~100s gateway cap). On
  // admin.rpc() the latter blew the gateway on every one of its 5 retries while
  // the 114s function kept running server-side ×5, lock-contending on votes —
  // the core of the enrichment statement_timeout cascade. The per-function
  // ALTER FUNCTION statement_timeout=300s does not re-arm the outer statement's
  // timer; only a session-level raise over a direct connection does.
  // rollupJsonbDirect THROWS on error (no silent partial), preserving the
  // FIX-426/427 contract that tagOfficials DELETE-then-reinserts on the result.
  const donorRollup = await timed("get_official_donor_rollup (direct-pg)", () =>
    rollupJsonbDirect<{
      official_id: string;
      total_cents: number;
      pac_cents: number;
      individual_cents: number;
      donor_count: number;
    }>("get_official_donor_rollup"),
  );
  const donorByOfficial = new Map<string, { total: number; pac: number; count: number }>();
  for (const r of donorRollup) {
    donorByOfficial.set(r.official_id, {
      total: Number(r.total_cents ?? 0),
      pac: Number(r.pac_cents ?? 0),
      count: Number(r.donor_count ?? 0),
    });
  }

  const bipartisanRollup = await timed("get_official_bipartisan_stats (direct-pg)", () =>
    rollupJsonbDirect<{
      official_id: string;
      total_votes: number;
      yes_votes: number;
      bipartisan_yes: number;
    }>("get_official_bipartisan_stats"),
  );
  const voteStatsByOfficial = new Map<
    string,
    { totalVotes: number; yesVotes: number; bipartisanYes: number }
  >();
  for (const r of bipartisanRollup) {
    voteStatsByOfficial.set(r.official_id, {
      totalVotes: Number(r.total_votes ?? 0),
      yesVotes: Number(r.yes_votes ?? 0),
      bipartisanYes: Number(r.bipartisan_yes ?? 0),
    });
  }

  // ── Donation sector affinity → industry labels (FIX-897) ──────────────────
  // The derived replacement for the AI issue-area tags retired by FIX-896.
  // Source is public.official_sector_affinity_rollup (FIX-777): per-(official,
  // industry) donation dollars + distinct donor count, refreshed daily off the
  // FIX-704/832 donor dirty set, deduped by FIX-872/875.
  //
  // Read over direct pg (selectDirect), NOT PostgREST: the rollup is ~18k rows,
  // well past the 1,000-row cap, and a bare .select() would silently truncate —
  // most officials would just quietly lose their labels with no error (FIX-427
  // class). Ranking happens server-side so only the top N rows cross the wire.
  //
  // 'Untagged' is the rollup's bucket for donors carrying no industry tag (4,174
  // of 4,326 officials on prod). It is NOT a member of VALID_INDUSTRIES and is
  // not an industry — it is the absence of one. Excluded here rather than
  // rendered as a meaningless pill.
  //
  // Top 3 by dollars (INDUSTRY_TOP_N): measured on prod 2026-07-26, top-3
  // captures 81.4% of an official's classified donation dollars on average
  // (top-4 85.8%, top-5 89.2%), and the rollup averages ~4.2 industries per
  // labelled official, so three is where the marginal pill stops carrying its
  // own weight. It also matches the EntityTags tier-1 budget of 3.
  type SectorRow = { official_id: string; industry: string; total_cents: string; donor_count: string; rank: string };
  const sectorRows = await timed("official_sector_affinity_rollup (direct-pg)", () =>
    selectDirect<SectorRow>(
      `SELECT official_id, industry, total_cents, donor_count, rank
         FROM (
           SELECT r.official_id,
                  r.industry,
                  r.total_cents,
                  r.donor_count,
                  row_number() OVER (
                    PARTITION BY r.official_id
                    ORDER BY r.total_cents DESC, r.industry
                  ) AS rank
             FROM public.official_sector_affinity_rollup r
             JOIN public.officials o ON o.id = r.official_id
            WHERE o.is_active
              AND r.industry <> 'Untagged'
              AND r.total_cents > 0
         ) ranked
        WHERE rank <= $1`,
      [INDUSTRY_TOP_N],
    ),
  );

  // FIX-920: skip-with-warning, NOT assertIndustryVocabulary(). The rollup's
  // `industry` is an unconstrained text mirror of the donor taggers' output, so
  // one junk donor tag reaching rank <= 3 for a single official used to throw
  // here and kill the tagging run for all ~27k officials — tenure and voting
  // tags included. See partitionSectorRowsByVocabulary() for the full rationale.
  const { kept: renderableSectorRows, skipped: skippedIndustries } =
    partitionSectorRowsByVocabulary(sectorRows);
  if (skippedIndustries.size > 0) {
    console.warn(formatSectorVocabularyWarning(skippedIndustries));
  }

  const sectorsByOfficial = new Map<string, OfficialSector[]>();
  for (const r of renderableSectorRows) {
    const list = sectorsByOfficial.get(r.official_id) ?? [];
    list.push({
      industry: r.industry,
      total_cents: Number(r.total_cents),
      donor_count: Number(r.donor_count),
      rank: Number(r.rank),
    });
    sectorsByOfficial.set(r.official_id, list);
  }
  console.info(
    `    Industry labels: ${renderableSectorRows.length} rows across ${sectorsByOfficial.size} officials ` +
      `(top ${INDUSTRY_TOP_N} by donation dollars)` +
      (skippedIndustries.size > 0
        ? `, ${sectorRows.length - renderableSectorRows.length} row(s) skipped as out-of-vocabulary`
        : ""),
  );

  const allTags: TagInsert[] = [];

  for (const official of officials) {
    const base = { entity_type: "official", entity_id: official.id as string, generated_by: "rule" as const, confidence: 1.0, pipeline_version: "v1" };

    // ── Tenure ───────────────────────────────────────────────────────────
    // FIX-1490: the record page's Years-in-office clock (./tenure.ts): start
    // to the end for a record that has ended, to `now` otherwise; an ended
    // record with no end on record gets no tag.
    const tenure = tenureTag(
      { termStart: official.term_start, termEnd: official.term_end, isActive: official.is_active },
      now,
    );
    if (tenure) {
      allTags.push({
        ...base,
        tag: tenure.tag,
        tag_category: "pattern",
        display_label: tenure.label,
        display_icon: null,
        visibility: "secondary",
        metadata: { years_in_office: tenure.years, through: tenure.through },
      });
    }

    // ── Voting pattern (bipartisan/partisan) ─────────────────────────────
    // Thresholds unchanged; inputs now come from the full-data SQL rollup.
    const voteStats = voteStatsByOfficial.get(official.id as string);
    const officialParty = official.party;

    if (voteStats && voteStats.totalVotes > 0 && officialParty) {
      const bipartisanPct =
        voteStats.yesVotes > 0 ? voteStats.bipartisanYes / voteStats.yesVotes : 0;

      if (bipartisanPct > 0.20) {
        allTags.push({
          ...base,
          tag: "bipartisan",
          tag_category: "pattern",
          display_label: "Bipartisan",
          display_icon: "🤝",
          visibility: "primary",
          metadata: { bipartisan_pct: Math.round(bipartisanPct * 100) },
        });
      } else if (bipartisanPct < 0.05 && voteStats.totalVotes > 50) {
        allTags.push({
          ...base,
          tag: "partisan",
          tag_category: "pattern",
          display_label: "Partisan",
          display_icon: null,
          visibility: "secondary",
          metadata: { bipartisan_pct: Math.round(bipartisanPct * 100) },
        });
      }
    }

    // ── Donor pattern ─────────────────────────────────────────────────────
    // Thresholds unchanged; totals now come from the full-data SQL rollup.
    const donor = donorByOfficial.get(official.id as string);
    if (donor && donor.count > 0) {
      const total = donor.total;
      const pacTotal = donor.pac;
      const donorCount = donor.count;
      const avgDonation = total / donorCount;

      if (total > 0) {
        const pacPct = pacTotal / total;

        if (pacPct > 0.5) {
          allTags.push({
            ...base,
            tag: "pac_heavy",
            tag_category: "pattern",
            display_label: "PAC-Heavy",
            display_icon: "💰",
            visibility: "primary",
            metadata: { pac_percentage: Math.round(pacPct * 100), pac_total_cents: pacTotal },
          });
        }

        if (avgDonation < 50000 && donorCount > 100) {
          allTags.push({
            ...base,
            tag: "grassroots",
            tag_category: "pattern",
            display_label: "Grassroots",
            display_icon: "🌱",
            visibility: "primary",
            metadata: { avg_donation_cents: Math.round(avgDonation), donor_count: donorCount },
          });
        }

        if (avgDonation > 500000) {
          allTags.push({
            ...base,
            tag: "large_donor_funded",
            tag_category: "pattern",
            display_label: "Large Donors",
            display_icon: null,
            visibility: "secondary",
            metadata: { avg_donation_cents: Math.round(avgDonation) },
          });
        }
      }
    }

    // ── Industry (donation sector affinity) ───────────────────────────────
    // FIX-897 — the derived, citeable replacement for the AI issue-area tags
    // retired by FIX-896. Every pill here is backed by a dollar figure and a
    // donor count carried in metadata, not by a model's guess about a named
    // person.
    allTags.push(
      ...buildOfficialIndustryTags(
        official.id as string,
        sectorsByOfficial.get(official.id as string) ?? [],
      ),
    );
  }

  // This function OWNS every official rule row: the scope's rows the fresh set
  // no longer holds are deleted, and the set is written over the rest (FIX-1517;
  // until then the whole scope was cleared and inserted again each night).
  // Upsert-only writes would leave stale false positives — e.g.
  // large_donor_funded tags computed from the truncated pre-FIX-427 prefix, or
  // both freshman AND sophomore once an official crosses a tenure boundary.
  //
  // NOTE (FIX-897): this scope (OFFICIAL_RULE_SCOPE) is (entity_type,
  // generated_by) with NO tag_category filter, so it owns EVERY official rule
  // tag — pattern AND industry. That is exactly why the industry block above
  // lives inside this function: industry rows written by any other job or
  // pipeline would be silently deleted on the next nightly run (the co-owned-rows
  // failure class, cf. FIX-808). If you ever need to write official rule tags
  // from elsewhere, this scope must gain a tag_category filter FIRST. FIX-949
  // moved it to direct pg and FIX-1517 to the stale delete, and neither
  // narrowed it — the unscoped ownership is the protection.
  //
  // FIX-949: the write is one transaction (withTagRebuild) on one direct-pg
  // client. Same two bugs as tagProposals — a kill mid-upsert used to strand a
  // committed DELETE (FIX-945's shape, ~7.1k rows here), and a failed
  // `.delete()` used to log and then upsert onto an uncleared table. A pg error
  // throws, so the write aborts instead.
  //
  // FIX-1517: the tenure tag's metadata.through is the run's UTC day for every
  // sitting member, so those rows are updated in place each night; the rest of
  // the set is written only when it moved.
  const written = await withTagRebuild((client) =>
    timed(`official tags write (n=${allTags.length})`, () =>
      writeTagDiff(client, OFFICIAL_RULE_SCOPE, allTags),
    ),
  );
  console.info(`    official tags: ${describeWrite(written)}`);
  return written;
}

// ---------------------------------------------------------------------------
// NAICS 2-digit → industry tag (for USASpending contractors)
// More-specific 6/4/3-digit entries override the 2-digit bucket.
// ---------------------------------------------------------------------------

// FIX-909: five sector-level corrections. These touch only ~78 contractor rows so
// the dollar impact is nil, but each was the same category error the taxonomy
// audit found in entity_tags, written down a second time — left alone they would
// reseed it on every nightly.
const NAICS2_INDUSTRY: Record<string, string> = {
  "11": "agriculture",
  "21": "oil_gas",         // NAICS 21 — Mining, Quarrying, and Oil and Gas Extraction (kept on oil_gas; see decision 4)
  "22": "utilities",       // NAICS 22 — Utilities. WAS oil_gas: sector 22 IS Utilities; this is the mis-bucketing the audit named
  "31": "manufacturing",   // NAICS 31 — Manufacturing (food/textile/apparel). WAS agriculture
  "32": "manufacturing",   // NAICS 32 — Manufacturing (paper/chemical/plastics). WAS pharma
  "33": "manufacturing",   // NAICS 33 — Manufacturing (metal/machinery/electrical/transport equip). WAS defense
  "42": "retail",
  "44": "retail",
  "45": "retail",
  "48": "transportation",
  "49": "transportation",
  "51": "tech",
  "52": "finance",
  "53": "real_estate",
  // NAICS 54 — Professional, Scientific and Technical Services: engineering,
  // consulting, architecture, design, advertising, "other professional". The
  // blanket `tech` made it the largest NAICS source of `tech` (12,834 of 19,222
  // prod tags, 2026-09-30) and the largest cross-industry disagreements with
  // the keyword and ai tags. Most of it has no right bucket in this
  // vocabulary, so the entry is REMOVED rather than repointed (the sector-56
  // precedent below): naicsToIndustry returns null and the row goes untagged,
  // and the contract chord's NAICS fallback label 'Professional Services'
  // carries it. The four sub-sectors that DO have a bucket stay, in
  // NAICS_OVERRIDE: 5411 legal, 5412 finance, 5415 and 5417 tech (FIX-1246).
  "55": "finance",
  // NAICS 56 — Administrative/Support and Waste Management: staffing, security
  // and waste firms, NOT unions. Mapping it to `labor` was a category error and
  // there is no right bucket in this vocabulary, so the entry is REMOVED rather
  // than repointed — naicsToIndustry returns null and the row goes untagged,
  // which is the honest answer.
  "62": "health",          // NAICS 62 — Health Care and Social Assistance (key renamed from pharma)
  "92": "lobby",
};

// 6/4/3-digit overrides beat the 2-digit bucket, most specific first. FIX-909
// left these alone except where the 2-digit rename forced a rewrite, per
// decision 8 ("only if the change is clean — skip if it spiders").
const NAICS_OVERRIDE: Record<string, string> = {
  // FIX-1255: 524114 Direct Health and Medical Insurance Carriers → health. It
  // has to be the six-digit code, not 5241 Insurance Carriers: 5241 is also
  // direct life (524113), property and casualty (524126), title (524127) and
  // other (524128), which stay finance through "52". On prod 2026-10-02 (cc-180
  // read 2) 524114 is the dominant code of 64 contractors, every one of them
  // buying or selling health cover or care: Humana Government Business ($78.6B,
  // which the "52" bucket moved from Health Care to Finance & Insurance once
  // FIX-1252 made it the dominant code), Health Net Federal Services, Optum
  // Public Sector Solutions, TriWest, the Medicare administrative contractors
  // and the US Family Health Plan providers (22 contractors), plus 42 foreign
  // carriers and clinics ($32.9M combined) selling the State Department
  // local-staff medical cover. Some of those 42 are life or property carriers
  // at home; the code tags them by what they sold the government.
  "524114": "health",
  "334": "tech",
  "335": "tech",
  // "336" — Transportation Equipment Manufacturing. Kept on `defense` rather
  // than moved to `manufacturing`: 336 is where the aerospace/defense primes
  // actually sit (3364 Aerospace Product and Parts), and `defense` is the more
  // specific true answer for this contractor set. Its parent 33 now correctly
  // resolves to `manufacturing`, so autos and the rest of 336 that are NOT
  // defense primes are the open question — deliberately left as a follow-up
  // rather than swept in here, because splitting 3361/3363 (autos) from 3364
  // (aerospace) is a real classification call, not a typo fix.
  "336": "defense",
  // 325/326 — Chemical and Plastics/Rubber Manufacturing. WERE `pharma`, which
  // was only ever right for 3254 (Pharmaceutical and Medicine Manufacturing);
  // bulk chemicals and plastics are manufacturing, and `chemicals` is one of the
  // buckets the audit named as missing. 3254 keeps its true home via the 4-digit
  // entry below, which is checked first.
  "3254": "health",
  "325": "manufacturing",
  "326": "manufacturing",
  // FIX-1246: the "541" → tech catch-all is gone with its "54" parent above;
  // only the sub-sectors with a true home map.
  "5411": "legal",    // Legal Services
  "5412": "finance",  // Accounting, Tax Preparation, Bookkeeping, and Payroll Services
  "5415": "tech",     // Computer Systems Design and Related Services
  "5417": "tech",     // Scientific Research and Development Services
};

// Exported (FIX-909) for the same reason as INDUSTRY_KEYWORDS — the NAICS emit
// loop drops unresolvable keys just as silently.
export const NAICS_MAPS = { NAICS2_INDUSTRY, NAICS_OVERRIDE } as const;

export function naicsToIndustry(code: string): string | null {
  const clean = code.trim();
  return (
    NAICS_OVERRIDE[clean] ??              // FIX-1255: the full code, for 524114
    NAICS_OVERRIDE[clean.slice(0, 4)] ??
    NAICS_OVERRIDE[clean.slice(0, 3)] ??
    NAICS2_INDUSTRY[clean.slice(0, 2)] ??
    null
  );
}

/**
 * The NAICS emit loop of tagFinancialEntities, lifted out so it can be pinned
 * by a test (FIX-919). One `rule` industry row per rollup entity whose code
 * maps; an unmapped sector (23/56/61/71/72/81, and 54 outside 5411/5412/5415/
 * 5417 — FIX-1246) or a key outside the vocabulary emits nothing.
 *
 * Confidence 0.85 sits above both keyword confidences (0.8 for a single match,
 * 0.7 when a name matches several industries), and that ordering is what lets
 * primary_industry_tag() rank a contract code over a name match (FIX-918).
 */
export function buildNaicsIndustryTags(
  rollup: ReadonlyArray<{ entity_id: string; naics_code: string | null }>,
): TagInsert[] {
  const out: TagInsert[] = [];
  for (const r of rollup) {
    if (!r.naics_code) continue;
    const industry = naicsToIndustry(r.naics_code);
    if (!industry) continue;
    const info = industryDisplay(industry);
    if (!info) continue;
    out.push({
      entity_type: "financial_entity",
      entity_id: r.entity_id,
      tag: industry,
      tag_category: "industry",
      display_label: info.label,
      display_icon: info.icon,
      visibility: "primary",
      confidence: 0.85,
      generated_by: "rule",
      pipeline_version: "v1",
      metadata: { naics_code: r.naics_code },
    });
  }
  return out;
}

/**
 * Dedupe by (entity_id, tag, tag_category), first wins — keyword + NAICS can
 * both emit the same industry for one entity, and the batched upsert (ON
 * CONFLICT) cannot affect the same row twice in one statement. Keyword tags are
 * pushed before NAICS, so a same-tag collision keeps the keyword row. A NAICS
 * tag for a DIFFERENT industry is kept alongside the keyword one: that
 * two-tag donor is the state primary_industry_tag() ranks (FIX-918).
 */
export function dedupeIndustryTags<T extends { entity_id: string; tag: string; tag_category: string }>(
  tags: readonly T[],
): T[] {
  const seen = new Set<string>();
  return tags.filter((t) => {
    const k = `${t.entity_id}|${t.tag}|${t.tag_category}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------------------
// 3. Financial entity rules (industry — size buckets moved to pg_cron, FIX-716)
// ---------------------------------------------------------------------------

// Exported (FIX-916) for the same reason tagOfficials is: the property that
// matters cannot be unit-tested. A SECOND run must reproduce the same industry
// row count rather than zeroing it or doubling it — this function's scope
// (FE_INDUSTRY_SCOPE: the rule industry rows and the curated ones) owns every
// such industry row on the table, so anything written from outside is deleted on
// the next nightly and anything written twice from inside accumulates.
export async function tagFinancialEntities(_db: unknown): Promise<TagWriteCount> {
  // [2/3] since FIX-959 — the donor-side tag writes must land before the
  // sector-affinity refresh and tagOfficials read them.
  console.info("\n  [2/3] Tagging financial entities...");

  // ── Donation size tags — RELOCATED to pg_cron (FIX-716) ──────────────────
  // rebuild_financial_entity_size_tags() (the DELETE('size') + INSERT…SELECT of
  // ~2.33M size tags) and its FIX-652 donation-signature skip gate moved to the
  // pg_cron procedure run_rule_taggers('weekly') — donation-derived, off this
  // nightly critical path, under the 6h role-default budget. The SQL gate reads
  // the SAME pipeline_state key ('size_tags:donation_watermark') with the SAME
  // count+max(created_at)+max(updated_at) signature shape, so continuity holds.
  // This function now writes only the INDUSTRY tags below (keyword + NAICS); the
  // 'size' category is owned entirely by the pg_cron procedure. See
  // supabase/migrations/20260703000100_fix716_rule_taggers_pgcron.sql.

  // NAICS-only rollup (FIX-443): replaces the donation-bearing rollup for the
  // industry path. One row per contract/grant entity carrying a NAICS code — the
  // contractor slice, not the donor universe — so the payload is safe to fetch
  // (~63k rows, measured on the clone 2026-09-27).
  //
  // FIX-910: read over a DIRECT pg.Client (rollupJsonbDirect), not the capped
  // PostgREST db.rpc()+callWithRetry path — the last of this function's three
  // reads to be lifted (the keyword fetch went in FIX-444, the two official
  // rollups in FIX-651). rollupJsonbDirect raises statement_timeout at the
  // SESSION level, so the gateway cap does not apply and the pipeline does not
  // depend on which plan a given env's stats happen to produce. THROWS on error
  // (no silent partial), preserving the FIX-426/427 contract that the
  // clear+rebuild below runs only on a full read.
  //
  // FIX-919: until 2026-09-27 this returned [] on BOTH envs — it aggregated
  // fr.from_id, but the NAICS-bearing contracts are agency → financial_entity,
  // so the contractor is to_id. It now reads both sides in one heap pass over
  // the contract slice: 33.2 s cold on the clone (287,584 buffers), where the
  // old from_id-only plan cost 79 ms because it matched nothing. That is now
  // the real price of the NAICS pass.
  // (20260927020100_fix919_naics_contractor_side.sql).
  const naicsRollup = await timed("get_financial_entity_naics (direct-pg)", () =>
    rollupJsonbDirect<{ entity_id: string; naics_code: string | null }>(
      "get_financial_entity_naics",
    ),
  );

  // ── Curated overrides (FIX-916) ──────────────────────────────────────────
  // Fetched BEFORE any clear, alongside the other reads, so a failure here
  // aborts the rebuild rather than wiping tags and then discovering the
  // override table is unreachable (the FIX-443 ordering contract).
  //
  // LEFT JOIN, not INNER: an override row whose fec_committee_id no longer
  // resolves to a financial_entity is surfaced and counted rather than silently
  // vanishing. The migration RAISEs on orphans at seed time (they were zero on
  // both envs at seed), so any orphan seen here is post-seed drift — almost
  // certainly a FIX-544 entity merge that re-pointed or dropped a committee id.
  // Logged loudly but NOT thrown: the right response to a merged committee is to
  // re-point one override row, not to stop tagging 228,959 entities every night
  // (prod count as of 2026-09-04; this comment said ~78k until FIX-976).
  //
  // FIX-922: TWO arms. A committee-keyed row (financial_entity_id IS NULL)
  // resolves through fec_committee_id as it always has; a uuid-keyed row
  // resolves through financial_entities.id, which is the only way to address a
  // donor that has no committee id at all — $416,500 across four donors on prod,
  // two of them oil_gas escapees of exactly the kind FIX-921 swept.
  //
  // Written as two LEFT JOINs rather than `ON a = b OR c = d` so each arm is an
  // index lookup the planner can actually use (financial_entities_fec_committee
  // unique index / the pkey) instead of a join filter. The uuid arm is joined
  // rather than COALESCE'd straight off the column ON PURPOSE: there is no FK
  // (see the migration header), so a dangling uuid must land in the orphan
  // warning below exactly like a dangling committee id does.
  type OverrideRow = {
    entity_id: string | null;
    fec_committee_id: string;
    financial_entity_id: string | null;
    industry: string | null;
    audited_sector: string | null;
    source: string;
  };
  const overrideRows = await timed("financial_entity_industry_overrides (direct-pg)", () =>
    selectDirect<OverrideRow>(
      `SELECT COALESCE(fe_id.id, fe_cmte.id) AS entity_id,
              o.fec_committee_id,
              o.financial_entity_id,
              o.industry,
              o.audited_sector,
              o.source
         FROM public.financial_entity_industry_overrides o
         LEFT JOIN public.financial_entities fe_cmte
                ON o.financial_entity_id IS NULL
               AND fe_cmte.fec_committee_id = o.fec_committee_id
         LEFT JOIN public.financial_entities fe_id
                ON fe_id.id = o.financial_entity_id
        ORDER BY o.fec_committee_id`,
    ),
  );

  const orphanOverrides = overrideRows.filter((r) => !r.entity_id);
  if (orphanOverrides.length > 0) {
    console.error(
      `    [FIX-916] ${orphanOverrides.length} override(s) reference a financial entity ` +
        `absent from financial_entities — these donors keep their uncurated tags: ` +
        `${orphanOverrides.slice(0, 10).map((r) => r.fec_committee_id).join(", ")}` +
        `${orphanOverrides.length > 10 ? ", …" : ""}`,
    );
  }

  const overrides: IndustryOverride[] = overrideRows
    .filter((r): r is OverrideRow & { entity_id: string } => r.entity_id !== null)
    .map((r) => ({
      entity_id: r.entity_id,
      fec_committee_id: r.fec_committee_id,
      industry: r.industry,
      audited_sector: r.audited_sector,
      source: r.source,
    }));

  const allTags: TagInsert[] = [];

  // -- Industry from display_name keyword matching (FEC PACs / orgs) --------
  // (O/U/V/W committees match their connected org instead — FIX-1280, see
  // keywordMatchSource above.)
  // Scoped to NON-individual entities (FIX-437). Un-truncating the old select
  // would keyword-match the 4,975,895 individual donors by surname (e.g. anyone
  // named "Koch" -> oil_gas, "Wells" -> finance) -- false positives on people.
  // The non-individual set is 228,959 PAC/super_pac/party/union/corp/nonprofit/
  // other rows (prod, as of 2026-09-04). Both figures were written as "~1.05M"
  // and "~78k" until FIX-976 re-counted: the scoped set has grown 2.9x.
  //
  // FIX-444: fetched over a DIRECT pg.Client (selectDirect), not PostgREST.
  // OFFSET-paginating `entity_type <> 'individual'` is an index scan over
  // financial_entities that discards the interleaved individual rows page by
  // page; the deep pages measured ~18s on prod -- past the 8s PostgREST role
  // timeout -- so the PostgREST path could never complete the keyword pass (the
  // failure FIX-443's gateway death used to mask). Staying on direct pg: no 8s
  // role cap, no 1,000-row max_rows cap.
  //
  // FIX-976: keyset-CHUNKED rather than one 228,959-row buffer, and each chunk
  // is keyword-matched before the next is fetched, so peak resident rows are
  // FE_KEYWORD_CHUNK rather than the whole set. This does NOT reduce the scan's
  // I/O -- that is FIX-975's visibility-map work -- it bounds MEMORY and
  // per-statement time. `financial_entities_nonindividual_id` is
  // (id) INCLUDE (display_name, entity_type) WHERE entity_type <> 'individual',
  // i.e. exactly this page: measured on prod 2026-09-04 as an Index Only Scan,
  // cost 489 for a chunk. The `entity_type <> 'individual'` predicate is
  // load-bearing (FIX-437) and is reproduced verbatim so the partial index
  // still matches. Keyword vocab/confidence/visibility below are unchanged.
  const FE_KEYWORD_CHUNK = 20_000;
  type KeywordEntity = {
    id: string;
    display_name: string | null;
    entity_type: string | null;
  };
  // FIX-1280: the committee type and connected org of every O/U/V/W committee,
  // read ONCE before the chunks. NOT added to the chunk select: that would turn
  // the index-only scan into a heap fetch of every non-individual row (63,063
  // heap blocks against 4,361 index pages on the clone, 2026-10-05). These
  // committees are all `pac` or `super_pac` (cmteTypeToEntityType in
  // fec-bulk/writer.ts writes the type and the entity_type from the same code,
  // and is the only writer of fec_cmte_type_raw), so financial_entities_type
  // narrows the read to ~10k rows (6,701 buffers on the clone). An entity
  // absent from this map is matched on its display name, exactly as before.
  const sponsorRows = await timed("O/U/V/W committee sponsors (direct-pg)", () =>
    selectDirect<{ id: string; cmte_type: string; connected_org: string | null }>(
      `SELECT id,
              metadata->>'fec_cmte_type_raw'   AS cmte_type,
              metadata->>'fec_connected_org_nm' AS connected_org
         FROM public.financial_entities
        WHERE entity_type IN ('pac', 'super_pac')
          AND metadata->>'fec_cmte_type_raw' IN ('O', 'U', 'V', 'W')`,
    ),
  );
  const sponsorById = new Map(sponsorRows.map((r) => [r.id, r]));

  let feAfterId: string | null = null;
  let feScanned = 0;
  for (;;) {
    const entities: KeywordEntity[] = await selectDirect<KeywordEntity>(
      "SELECT id, display_name, entity_type FROM public.financial_entities " +
        "WHERE entity_type <> 'individual' " +
        "AND ($1::uuid IS NULL OR id > $1::uuid) " +
        "ORDER BY id LIMIT " + FE_KEYWORD_CHUNK,
      [feAfterId],
    );
    if (entities.length === 0) break;
    feScanned += entities.length;

    for (const entity of entities) {
      const sponsor = sponsorById.get(entity.id);
      const matches = matchIndustryKeywords({
        display_name: entity.display_name,
        cmte_type: sponsor?.cmte_type ?? null,
        connected_org: sponsor?.connected_org ?? null,
      });

      if (matches.length > 0) {
        const baseConfidence = matches.length > 1 ? 0.7 : 0.8;
        const base = { entity_type: "financial_entity", entity_id: entity.id as string, generated_by: "rule" as const, pipeline_version: "v1" };
        for (const { industry, matched_on } of matches) {
          const info = industryDisplay(industry);
          if (!info) continue;
          allTags.push({
            ...base,
            confidence: baseConfidence,
            tag: industry,
            tag_category: "industry",
            display_label: info.label,
            display_icon: info.icon,
            visibility: baseConfidence >= 0.8 ? "primary" : "secondary",
            // FIX-1280: `matched_on` says which text the keyword hit, so a
            // super PAC's row can be told from a sponsor-named PAC's.
            metadata: { matched_count: matches.length, matched_on },
          });
        }
      }
    }

    if (entities.length < FE_KEYWORD_CHUNK) break;
    feAfterId = entities[entities.length - 1]!.id;
  }
  console.info(
    `    keyword pass: ${feScanned} non-individual entities scanned in chunks of ${FE_KEYWORD_CHUNK}`,
  );

  // ── NAICS → industry for USASpending contractors (from the rollup) ────────
  // First NAICS per entity. Keyword match takes priority on an industry/entity
  // collision (deduped below — keyword tags are pushed first). Applies to all
  // entities: NAICS is a real contract industry code, not a name guess (and is
  // only ~78 rows). Confidence/visibility unchanged. Source is now the tiny
  // NAICS-only RPC (FIX-443), not the OOM-prone donation rollup.
  allTags.push(...buildNaicsIndustryTags(naicsRollup));

  const deduped = dedupeIndustryTags(allTags);

  // ── Curated overrides — the last word (FIX-916) ──────────────────────────
  // Runs AFTER the keyword pass and the NAICS pass, over their deduped output:
  // every keyword/NAICS industry tag for an overridden donor is dropped, and
  // exactly one curated row replaces it (or none, for the 362 `industry IS NULL`
  // committees that are not industries at all). See the block comment above
  // applyIndustryOverrides for why this cannot live outside this function.
  const withOverrides = applyIndustryOverrides(deduped, overrides);

  const curatedCount = withOverrides.filter((t) => t.generated_by === "curated").length;
  const suppressed = overrides.filter((o) => o.industry === null).length;
  console.info(
    `    Curated overrides: ${overrides.length} resolved ` +
      `(${curatedCount} re-assigned, ${suppressed} de-tagged)`,
  );

  // The write of the INDUSTRY category only (FIX-443 — 'size' is owned
  // server-side by rebuild_financial_entity_size_tags). Runs only AFTER both the
  // keyword fetch and the NAICS rollup succeeded (each throws on failure), so a
  // partial load can never reach the stale delete, which would read every row
  // the short set misses as stale.
  //
  // FIX-949 / FIX-945: the delete and the upsert run in ONE transaction on ONE
  // direct-pg connection. This is the site the 2026-07-30 05:30 UTC nightly
  // cancellation actually hit: both DELETEs had committed, the single batched
  // upsert of ~40.5k rows was mid-flight, and the kill left prod with 24,000 of
  // 40,148 `rule` rows and ZERO of 425 `curated` ones — applyIndustryOverrides
  // appends the curated rows to the END of the array, so the tail is exactly
  // what a truncated upsert drops. FIX-443's ordering was working as designed
  // and could not help: it guards against a partial READ, not a killed process.
  //
  // FIX-1517: ONE stale delete over both scopes — the rule rows
  // (clear_financial_entity_rule_tags' predicate, restated inline; the function
  // is no longer called) and the curated rows (FIX-916: a changed or removed
  // override must not strand a stale tag and break the exactly-one-industry
  // invariant). A key whose provenance flips between rule and curated loses its
  // old row here and is inserted fresh by the upsert.
  const industryWritten = await withTagRebuild((client) =>
    timed(`financial industry tags write (n=${withOverrides.length})`, () =>
      writeTagDiff(client, FE_INDUSTRY_SCOPE, withOverrides),
    ),
  );
  // [FIX-716] size tags moved to pg_cron run_rule_taggers('weekly'); this
  // function now returns only the industry tag count.
  console.info(`    financial industry tags: ${describeWrite(industryWritten)} (size tags on pg_cron)`);
  return industryWritten;
}

// ---------------------------------------------------------------------------
// 4. Pre-vote timing flags — RELOCATED to pg_cron (FIX-716)
// ---------------------------------------------------------------------------
// rebuild_pre_vote_timing_tags() (the DELETE + INSERT…SELECT of the
// 'pre_vote_timing' tags) moved to the pg_cron procedure run_rule_taggers('daily')
// — vote-derived, off this nightly critical path under the 6h role-default
// budget. See supabase/migrations/20260703000100_fix716_rule_taggers_pgcron.sql.

// ---------------------------------------------------------------------------
// FIX-958 — sector-affinity refresh off donor industry-tag changes
// ---------------------------------------------------------------------------

/**
 * CALL refresh_sector_affinity_from_tag_changes() — the content-signature-gated
 * targeted rebuild of official_sector_affinity_rollup. The procedure computes a
 * signature over the (entity_id, tag) industry set, no-ops when it is unchanged
 * (the common night), and rebuilds ONLY the officials who received from a
 * changed donor when it moved. Cold start / signature-store miss falls back to
 * the chunked full backfill. See supabase/migrations/20260801010000.
 *
 * Deliberately NON-fatal (FIX-959): a stale rollup is the pre-existing
 * condition this whole mechanism replaces, and a dead nightly is strictly worse
 * (the FIX-920 lesson). On failure tagOfficials still runs against the prior
 * rollup state, the signature store is not advanced, and the canary's
 * check_sector_affinity_tag_staleness() escalates if the strand persists past
 * one nightly cycle.
 */
async function refreshSectorAffinityFromTagChanges(): Promise<void> {
  try {
    await callHeavyProcedure("refresh_sector_affinity_from_tag_changes");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `    [FIX-958] sector-affinity refresh FAILED — official_sector_affinity_rollup ` +
        `may be stale; the FIX-959 canary staleness check escalates if this persists: ${msg}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

const TAG_RULES_COUNT_KEYS = [
  "kept", "deleted_stale", "written_inserted", "written_updated", "unchanged",
] as const;

/**
 * The tag_rules row's metadata: `<count>_<tagger>` and `<count>_total` for each
 * of kept (FIX-1273's keys, unchanged) and FIX-1517's deleted_stale,
 * written_inserted, written_updated and unchanged. Flat, like the kept keys the
 * receipts already read (receipts-daily.ts Q_TAG_RULES_KEPT).
 */
export function tagRulesMetadata(
  byTagger: Record<"proposals" | "financial_entities" | "officials", TagWriteCount>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of TAG_RULES_COUNT_KEYS) {
    let total = 0;
    for (const [tagger, w] of Object.entries(byTagger)) {
      out[`${key}_${tagger}`] = w[key];
      total += w[key];
    }
    out[`${key}_total`] = total;
  }
  return out;
}

export async function runRuleBasedTagger(): Promise<{ tagsCreated: number }> {
  console.info("\n=== Rule-based tagger ===");
  const logId = await startSync("tag_rules");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = createAdminClient() as any;

  try {
    const proposalTags     = await timed("phase: tagProposals", () => tagProposals(db));
    // FIX-959 — financial entities BEFORE officials. tagOfficials() reads
    // official_sector_affinity_rollup to write the FIX-897 industry pills, and
    // that rollup is rebuilt (targeted, signature-gated — FIX-958) from
    // TONIGHT's donor industry-tag changes by the refresh between the two
    // phases. The old order (officials → financialEntities) meant the pills
    // were derived before that night's donor tag changes even existed, so even
    // a perfect change-trigger left them lagging a full night.
    const financialTags    = await timed("phase: tagFinancialEntities", () => tagFinancialEntities(db));
    await timed("phase: sector-affinity refresh (FIX-958)", () => refreshSectorAffinityFromTagChanges());
    const officialTags     = await timed("phase: tagOfficials", () => tagOfficials(db));
    // [FIX-716] pre-vote timing tags moved to pg_cron run_rule_taggers('daily').
    const tagsCreated      = proposalTags.upserted + officialTags.upserted + financialTags.upserted;

    console.info("\n  ─────────────────────────────────────────────────");
    console.info("  Rule-based tagger report");
    console.info("  ─────────────────────────────────────────────────");
    console.info(`  ${"Proposal tags:".padEnd(32)} ${proposalTags.upserted}`);
    console.info(`  ${"Official tags:".padEnd(32)} ${officialTags.upserted}`);
    console.info(`  ${"Financial entity tags:".padEnd(32)} ${financialTags.upserted}`);
    console.info(`  ${"Total:".padEnd(32)} ${tagsCreated}`);

    // FIX-1273: the FIX-1259 kept counts ride the FIX-911 metadata channel, so
    // the receipts read them from data_sync_log rather than the GHA log.
    // FIX-1517 D5: the three top-level counts keep their meaning
    // (rows_inserted is rows processed; the receipts and bands read them), and
    // metadata gains what the diff write did, per tagger and in total. For each
    // tagger written_inserted + written_updated + unchanged + kept equals its
    // rows processed; deleted_stale stands beside them.
    await completeSync(logId, {
      inserted: tagsCreated,
      updated: 0,
      failed: 0,
      estimatedMb: 0,
      metadata: tagRulesMetadata({
        proposals: proposalTags,
        financial_entities: financialTags,
        officials: officialTags,
      }),
    });
    return { tagsCreated };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("  Rule-based tagger fatal error:", msg);
    await failSync(logId, msg);
    return { tagsCreated: 0 };
  }
}

// ---------------------------------------------------------------------------
// Standalone entry point
// ---------------------------------------------------------------------------

if (require.main === module) {
  (async () => {
    try {
      await runRuleBasedTagger();
      process.exit(0);
    } catch (err) {
      console.error("Fatal:", err);
      process.exit(1);
    }
  })();
}
