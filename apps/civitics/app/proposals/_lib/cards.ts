/**
 * The cards of /proposals: the list's, and the featured strip's over it.
 *
 * What the page waits for, and what it does not (cc-513). A card's AI summary
 * makes it about 100 px taller, and nothing says beforehand which card has one;
 * the strip's first tab is as high as the cards it turns out to hold. The page
 * waits for those two, so that nothing on it moves. A card's tags take one line
 * or two, which the card keeps free; the strip's other tabs are not seen until
 * they are picked. Those come when they are read.
 */

import type { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import type { EntityTag } from "../../components/tags/EntityTags";
import { AGENCY_FULL_NAMES } from "../components/agencyNames";
import type { FeaturedTab } from "../components/FeaturedSection";
import type { ProposalCardData } from "../components/ProposalCard";

type Db = ReturnType<typeof createPublicClient>;

export type ProposalRow = {
  id: string;
  title: string;
  type: string;
  status: string;
  summary_plain: string | null;
  summary_model: string | null;
  introduced_at: string | null;
  metadata: unknown;
  is_synthetic?: boolean | null;
};

/** All of `metadata` a card prints or names its type by. The strip's cards are sent to the browser whole, so the rest of it stays here. */
const CARD_METADATA = ["agency_id", "document_type", "court", "legistar_matter_type", "legistar_client", "legistar_status"] as const;

/** regulations_gov_id, congress_gov_url and comment_period_end live in proposals.metadata; the card wants them flat. */
function toCard(r: ProposalRow): ProposalCardData {
  const meta = (r.metadata ?? {}) as Record<string, string>;
  return {
    id: r.id,
    title: r.title,
    type: r.type,
    status: r.status,
    regulations_gov_id: meta.regulations_gov_id ?? null,
    congress_gov_url: meta.congress_gov_url ?? null,
    comment_period_end: meta.comment_period_end ?? null,
    summary_plain: r.summary_plain,
    summary_model: r.summary_model,
    introduced_at: r.introduced_at,
    metadata: Object.fromEntries(CARD_METADATA.flatMap((k) => (meta[k] ? [[k, meta[k]]] : []))),
    is_synthetic: r.is_synthetic ?? false,
    agency_name: meta.agency_id ? (AGENCY_FULL_NAMES[meta.agency_id] ?? null) : null,
    ai_summary: null,
  };
}

/** The rows as cards, each with its cached AI summary. One not read is left off its card. */
export async function withSummaries(db: Db, rows: readonly ProposalRow[]): Promise<ProposalCardData[]> {
  if (rows.length === 0) return [];
  // ai_summary_cache may not be in generated types — cast to bypass
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = db as any;
  const { data } = await withDbTimeout<{ data: { entity_id: string; summary_text: string }[] | null }>(
    // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
    sb.from("ai_summary_cache").select("entity_id,summary_text")
      .eq("entity_type", "proposal")
      // .in() bounded: a page of the list (20), or the strip's tabs at `.limit(6)` each — FIX-902
      .in("entity_id", [...new Set(rows.map((r) => r.id))]),
    3000,
    "proposals:summaries",
  );
  const byId = new Map<string, string>();
  for (const s of data ?? []) if (!byId.has(s.entity_id)) byId.set(s.entity_id, s.summary_text);
  return rows.map((r) => ({ ...toCard(r), ai_summary: byId.get(r.id) ?? null }));
}

export type TagsById = Record<string, EntityTag[]>;

/** The tags of these proposals, by id; null when they were not read. */
export async function readTags(db: Db, ids: readonly string[]): Promise<TagsById | null> {
  if (ids.length === 0) return {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = db as any;
  const { data, error } = await withDbTimeout<{ data: (EntityTag & { entity_id: string })[] | null; error: unknown }>(
    // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
    sb.from("entity_tags").select("entity_id,tag,tag_category,display_label,display_icon,visibility,confidence")
      .eq("entity_type", "proposal")
      // .in() bounded: a page of the list (20) with the first tab's 6, or the other five tabs' 30 — FIX-902
      .in("entity_id", [...new Set(ids)]),
    3000,
    "proposals:tags",
  );
  if (error || !data) return null;
  const byId: TagsById = {};
  for (const { entity_id, ...tag } of data) (byId[entity_id] ??= []).push(tag);
  return byId;
}

// ── The featured strip (FIX-029) ────────────────────────────────────────────

/** Its first tab, the soonest to close; null when it was not read. */
export async function readClosingSoon(db: Db, now: string): Promise<ProposalCardData[] | null> {
  const { data, error } = await withDbTimeout(
    db
      .from("proposals")
      .select("id,title,type,status,summary_plain,summary_model,introduced_at,metadata,is_synthetic")
      .eq("status", "open_comment")
      .gt("metadata->>comment_period_end", now)
      .order("metadata->>comment_period_end", { ascending: true })
      .limit(6),
    3000,
    "proposals:featured-open",
  );
  return error || !data ? null : withSummaries(db, data);
}

type Ranked = { data: { proposal_id: string }[] | null; error?: unknown };

/** The proposals a view ranks, in its order; null when either read did not complete. */
async function ranked(db: Db, ids: PromiseLike<Ranked>, label: string): Promise<ProposalRow[] | null> {
  const { data, error } = await ids;
  if (error || !data) return null;
  if (data.length === 0) return [];
  const order = data.map((r) => r.proposal_id);
  const cards = await withDbTimeout(
    db
      .from("proposals")
      .select("id,title,type,status,summary_plain,summary_model,introduced_at,metadata,is_synthetic")
      // .in() bounded: each of the three views is read at `.limit(6)`, max 6 — FIX-902
      .in("id", order),
    3000,
    label,
  );
  if (cards.error || !cards.data) return null;
  return [...cards.data].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/**
 * The strip's other five tabs, their cards whole; one that was not read is left
 * out, and its "none right now" is for a read that found none. Trending and most
 * viewed are materialized views refreshed nightly (FIX-200), most commented a live one.
 */
export async function readLaterTabs(db: Db): Promise<FeaturedTab[]> {
  // The three views are not in the generated types — cast to read them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = db as any;
  const newest = async (label: string, bills: boolean): Promise<ProposalRow[] | null> => {
    const all = db // db-timeout-exempt: wrapped in withDbTimeout just below; the filter splits the lexical enclosure
      .from("proposals")
      .select("id,title,type,status,summary_plain,summary_model,introduced_at,metadata,is_synthetic");
    const { data, error } = await withDbTimeout(
      (bills ? all.eq("type", "bill") : all).order("introduced_at", { ascending: false, nullsFirst: false }).limit(6),
      3000,
      label,
    );
    return error ? null : data;
  };

  const read = await Promise.all([
    ranked(db, withDbTimeout<Ranked>(
      // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
      sb.from("proposal_trending_24h").select("proposal_id, trending_score").order("trending_score", { ascending: false, nullsFirst: false }).limit(6),
      3000, "proposals:trending-ids"), "proposals:featured-trending"),
    ranked(db, withDbTimeout<Ranked>(
      // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
      sb.from("proposal_comment_stats").select("proposal_id, comment_count").order("comment_count", { ascending: false, nullsFirst: false }).limit(6),
      3000, "proposals:most-commented-ids"), "proposals:featured-most-commented"),
    newest("proposals:featured-newest", false),
    newest("proposals:featured-bills", true),
    ranked(db, withDbTimeout<Ranked>(
      // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
      sb.from("proposal_popularity_24h").select("proposal_id").order("view_count", { ascending: false }).limit(6),
      3000, "proposals:top-viewed-ids"), "proposals:featured-most-viewed"),
  ]);

  const rows = read.flatMap((r) => r ?? []);
  const [cards, tags] = await Promise.all([withSummaries(db, rows), readTags(db, rows.map((r) => r.id))]);
  const byId = new Map(cards.map((c) => [c.id, { ...c, tags: tags?.[c.id] ?? [] }]));
  return (["trending", "most_commented", "new", "bills", "most_viewed"] as const).flatMap((id, i) => {
    const mine = read[i];
    return mine ? [{ id, cards: mine.map((r) => byId.get(r.id)!) }] : [];
  });
}
