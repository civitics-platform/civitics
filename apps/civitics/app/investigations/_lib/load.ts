// Investigations MVP PR2 (FIX-579) — server-only SSR loaders for the index +
// case-file pages, which the edge does not hold (FIX-1583); the home page's own
// four, which it does, are home.ts's. RLS does the visibility work: reads go
// through the CALLER's cookie client (createServerClient), so an un-cleared private-person card is
// invisible to everyone but its author (PR1 RLS). Contributor / author display
// names are resolved with the SHARED comments admin resolver (fetchNameMap) — the
// same server-side pattern the comment list uses to bypass the own-row users RLS
// without leaking email — never a new SECURITY DEFINER resolver, never citizen-<id>.

// Server-only by construction: imports next/headers cookies(), which throws if
// ever evaluated in a client bundle.
import { cookies } from "next/headers";
import { createServerClient, createAdminClient } from "@civitics/db";
import { ownList, type OwnList } from "@/lib/degraded-render";
import { withDbTimeout, withDbTimeoutValue } from "@/lib/supabase-check";
import { fetchAuthorMeta } from "../../api/comments/_lib";
import { fetchChunkedByIds } from "@/lib/paginate";
import type {
  Investigation,
  EvidenceCard,
  Citation,
  Contributor,
  EvidenceRatingSummary,
  EvidenceViewerRating,
} from "./presentation";

const INVESTIGATION_COLS =
  "id, title, question, scope_type, scope_id, scope_note, status, findings_md, created_by, is_seeded, is_featured, is_synthetic, created_at, updated_at";

const CARD_COLS =
  "id, investigation_id, author_id, claim_text, claim_type, from_type, from_id, to_type, to_id, relationship_kind, status, subject_is_private_person, rating_summary, created_at, updated_at";

const CITATION_COLS =
  "id, evidence_card_id, citation_type, target_type, target_id, external_url, excerpt, created_at";

function normSummary(raw: unknown): EvidenceRatingSummary {
  const s = (raw ?? {}) as Record<string, unknown>;
  return {
    agree_up: Number(s.agree_up ?? 0),
    agree_down: Number(s.agree_down ?? 0),
    valuable_up: Number(s.valuable_up ?? 0),
    valuable_down: Number(s.valuable_down ?? 0),
  };
}

export type InvestigationListItem = {
  investigation: Investigation;
  evidence_count: number;
  contributor_count: number;
};

// Index list: featured/seeded first (is_featured DESC), then newest. The page's
// own list (FIX-1575): one that did not load is `lost`, never an empty one. Each
// row's evidence comes with it, by the foreign key, so its counts are never
// zeros that were not read; and visibility-correct — RLS already hid un-cleared
// private-person cards from non-authors.
export async function listInvestigations(): Promise<OwnList<InvestigationListItem>> {
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);

  const res = await withDbTimeout(
    supabase
      .from("investigations")
      .select(`${INVESTIGATION_COLS}, evidence_cards(author_id)`)
      .order("is_featured", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(100),
    3000,
    "investigations:list",
  );

  type Row = Investigation & { evidence_cards: { author_id: string }[] };
  const data = res.data as unknown as Row[] | null;
  const list = ownList("investigations:list", { data, count: data?.length, error: res.error });
  return {
    ...list,
    rows: list.rows.map(({ evidence_cards: cards, ...investigation }) => ({
      investigation,
      evidence_count: cards.length,
      // the creator is always a contributor ("crew")
      contributor_count: new Set([investigation.created_by, ...cards.map((c) => c.author_id)]).size,
    })),
  };
}

export type CaseFile = {
  investigation: Investigation;
  evidence: EvidenceCard[];
  contributors: Contributor[];
};

export async function loadCaseFile(id: string): Promise<CaseFile | null> {
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);

  const { data: invRow } = await withDbTimeout(
    supabase
      .from("investigations")
      .select(INVESTIGATION_COLS)
      .eq("id", id)
      .maybeSingle(),
    3000,
    "investigations:case-file",
  );
  if (!invRow) return null;
  const investigation = invRow as unknown as Investigation;

  const { data: cardRows } = await withDbTimeout(
    supabase
      .from("evidence_cards")
      .select(CARD_COLS)
      .eq("investigation_id", id)
      .order("created_at", { ascending: true }),
    3000,
    "investigations:case-file-cards",
  );
  const cards = (cardRows ?? []) as unknown as Array<Omit<EvidenceCard, "author_name" | "citations" | "rating_summary" | "my_rating"> & {
    rating_summary: unknown;
  }>;

  // FIX-902: chunked (this list and the viewer-ratings read below). The card
  // read above is scoped to one investigation but has no `.limit()`, so a large
  // case file blows the URL bound and every card renders with zero citations
  // and an unset rating control — on an HTTP 200.
  const cardIds = cards.map((c) => c.id);
  const citationsByCard = new Map<string, Citation[]>();
  if (cardIds.length > 0) {
    const { rows: citations, complete } = await fetchChunkedByIds<Citation>(
      cardIds,
      (ids, { label }) =>
        withDbTimeout(
          supabase.from("citations").select(CITATION_COLS).in("evidence_card_id", ids),
          3000,
          label,
        ),
      { label: "investigations:case-file-citations" },
    );
    if (!complete) console.warn("investigations:case-file-citations — partial read; some cards show no sources");
    for (const c of citations) {
      const list = citationsByCard.get(c.evidence_card_id) ?? [];
      list.push(c);
      citationsByCard.set(c.evidence_card_id, list);
    }
  }

  // FIX-801: seed each card's rating control with the viewer's OWN ballot so a
  // rated card stays selected across reloads (same own-state class as FIX-798,
  // but this substrate is per-viewer SSR, not an edge-cached list, so we read it
  // here instead of via the /api/viewer/engagement overlay). RLS
  // (evidence_ratings_select_own) scopes the read to the caller's rows; anon
  // callers get an empty map and every card falls back to zeros.
  const myRatingByCard = new Map<string, EvidenceViewerRating>();
  if (cardIds.length > 0) {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      const { rows: mine, complete } = await fetchChunkedByIds<{
        evidence_id: string;
        agree: number | null;
        valuable: number | null;
      }>(
        cardIds,
        (ids, { label }) =>
          withDbTimeout(
            supabase.from("evidence_ratings").select("evidence_id, agree, valuable").in("evidence_id", ids),
            3000,
            label,
          ),
        { label: "investigations:case-file-my-ratings" },
      );
      if (!complete) {
        console.warn("investigations:case-file-my-ratings — partial read; some cards lose the viewer's own ballot");
      }
      for (const r of mine) {
        myRatingByCard.set(r.evidence_id, {
          agree: r.agree ?? 0,
          valuable: r.valuable ?? 0,
        });
      }
    }
  }

  // Resolve crew + author display names via the shared admin resolver.
  const contributorIds = Array.from(
    new Set<string>([investigation.created_by, ...cards.map((c) => c.author_id)]),
  );
  const admin = createAdminClient();
  const metaMap = await fetchAuthorMeta(admin as never, contributorIds);

  const evidence: EvidenceCard[] = cards.map((c) => ({
    ...c,
    author_name: metaMap.get(c.author_id)?.name ?? "",
    author_is_synthetic: metaMap.get(c.author_id)?.isSynthetic ?? false,
    rating_summary: normSummary(c.rating_summary),
    my_rating: myRatingByCard.get(c.id) ?? { agree: 0, valuable: 0 },
    citations: (citationsByCard.get(c.id) ?? []).sort(
      (a, b) => a.created_at.localeCompare(b.created_at),
    ),
  }));

  const cardCountByAuthor = new Map<string, number>();
  for (const c of cards) cardCountByAuthor.set(c.author_id, (cardCountByAuthor.get(c.author_id) ?? 0) + 1);

  const contributors: Contributor[] = contributorIds.map((uid) => ({
    user_id: uid,
    name: metaMap.get(uid)?.name ?? "",
    card_count: cardCountByAuthor.get(uid) ?? 0,
    is_creator: uid === investigation.created_by,
    is_synthetic: metaMap.get(uid)?.isSynthetic ?? false,
  }));

  return { investigation, evidence, contributors };
}

export type ViewerCapState = {
  signedIn: boolean;
  /** null when it was not read. */
  openCount: number | null;
  /** MAX_OPEN_INVESTIGATIONS_PER_USER (mirrors PR1; new-account halving + the
   *  daily cap are still enforced server-side and surfaced via the 429). */
  cap: number;
};

export async function viewerCapState(): Promise<ViewerCapState> {
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);
  const auth = await withDbTimeoutValue(supabase.auth.getUser(), 3000, "investigations:viewer");
  const user = auth?.data.user;
  if (!user) return { signedIn: false, openCount: null, cap: 3 };

  const { count } = await withDbTimeout(
    supabase
      .from("investigations")
      .select("id", { count: "exact", head: true })
      .eq("created_by", user.id)
      .eq("status", "open"),
    3000,
    "investigations:viewer-cap",
  );

  return { signedIn: true, openCount: count, cap: 3 };
}
