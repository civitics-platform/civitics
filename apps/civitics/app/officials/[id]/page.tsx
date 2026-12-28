import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { assertRenderNotDegraded, recordDegradedRead } from "@/lib/degraded-render";
import nextDynamic from "next/dynamic";
import { createPublicClient, fetchIndustryTagsByEntityId } from "@civitics/db";
import { Icon } from "@civitics/graph";
import { fetchAllRows } from "@/lib/paginate";
import { withDbTimeout } from "@/lib/supabase-check";
import { canonicalForEntity, entityPath, SITE_ORIGIN } from "@/lib/canonical";
import { castKind, castWord, issueCaption, officialVoteBreakdown, passageVotes, tabVote, voteRowLine } from "@/lib/official-votes";
// FIX-205: defer the D3 graph chunk off the initial /officials/[id] bundle.
// Most visitors land on the profile and never expand the graph; even when
// they do, the chunk loads on demand.
const OfficialGraph = nextDynamic(
  () => import("../components/OfficialGraph").then((m) => ({ default: m.OfficialGraph })),
  { ssr: false, loading: () => <div className="h-[400px] bg-paper-2" /> }
);
import { AiProfileSection } from "../components/AiProfileSection";
import { ProfileTabs } from "../components/ProfileTabs";
import { ShareButton } from "../components/ShareButton";
import { CareerHistory } from "../components/CareerHistory";
import { PromisesSection } from "../components/PromisesSection";
import { EntityComments } from "../../components/EntityComments";
import { QASection } from "../../components/QASection";
import { ClaimProfileSection } from "../components/ClaimProfileSection";
import { getSlowMode } from "@/lib/slow-mode";
import { ResponsivenessCard } from "../components/ResponsivenessCard";
import { EngagementBadges } from "../../components/EngagementBadges";
import {
  fetchEngagementRollup,
  engagedTier,
  communityTier,
  EMPTY_ENGAGEMENT,
} from "../../lib/engagement";
import { PageViewTracker } from "../../components/PageViewTracker";
import { FollowButton } from "../../components/FollowButton";
import { SourceBadge } from "../../components/SourceBadge";
import { FlagDataButton } from "../../components/FlagDataButton";
import { SourceDetailPopover } from "../../components/SourceDetailPopover";
import { getCachedOfficial } from "../_lib/get-official";
import { getOfficialContentBearing } from "../_lib/get-official-content";
import { classifyOfficialPage, getCachedOfficialPage, pageIndexed } from "../_lib/get-official-page";
import { getCachedOfficialPerson, getCachedRecordFigures } from "../_lib/get-official-person";
import { PersonRecords } from "../components/PersonRecords";
import { DonorWords } from "../components/DonorWords";
import { holdsIndexedOffice, isStateOfficeRow, moneyCell } from "@/lib/state-office-money";
import { headerRecord, headerRoleLine, personHeader, recordAnchor, recordName, recordStatus, type RecordFigures } from "@/lib/person-records";
import { recordEndsLine, recordEndsOn, recordEndsRole } from "@/lib/record-ends";
import { headerTermLine, yearsInOffice as yearsInOfficeOf, type TermFacts } from "@/lib/term-line";
import {
  SyntheticMark,
  SyntheticBanner,
  PassiveOfficialDisclaimer,
} from "../../components/integrity/Synthetic";
import { PrintLetterhead, PrintProvenance } from "../../components/print/PrintRecord";

const CivicBadge = nextDynamic(
  () => import("@civitics/graph").then((m) => ({ default: m.CivicBadge })),
  { ssr: false }
);

// Public official detail; no auth dependency. RLS allows anon SELECT on
// officials, votes, financial_relationships, ai_summary_cache, career_history,
// promises, civic_initiative_responses, financial_entities, jurisdictions,
// governing_bodies, entity_tags. Switching off createAdminClient also
// removes the build-time secret-key constraint, so the page can use real
// ISR (5-min revalidation) instead of force-dynamic + CDN cache.
export const revalidate = 300;

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata(
  { params }: { params: { id: string } }
): Promise<Metadata> {
  const [data, contentBearing, personRes] = await Promise.all([
    getCachedOfficial(params.id),
    getOfficialContentBearing(params.id),
    // FIX-1475 (G1): React.cache-shared with the page below.
    getCachedOfficialPerson(params.id),
  ]);
  if (!data) return { title: "Official" };

  // The page RPC, resolved here so a FAILED render can be noindexed — robots
  // can only be set from generateMetadata, which runs before the page body.
  // React.cache means the page below gets this same result, not a second call.
  const outcome = classifyOfficialPage(
    contentBearing,
    contentBearing ? await getCachedOfficialPage(params.id) : null,
  );

  // FIX-1475: a linked record's canonical is its person's page on every render
  // (G7); the person's page names the person's current role (G8).
  const person = personRes.status === "linked" ? personRes.person : null;
  const canonicalId = person?.pageOfficialId ?? data.id;
  const roleTitle =
    person && person.pageOfficialId === data.id
      ? personHeader(person.records, { roleTitle: data.role_title, isActive: data.is_active }).roleTitle
      : data.role_title;

  // cc-512: a row whose record ends says so, as the page's header does; not
  // where the header names another record of this person.
  const recordEnds = !person || headerRecord(person.records)?.officialId === data.id ? recordEndsOn(data) : null;

  const description = [
    recordEnds ? recordEndsRole(roleTitle, recordEnds) : roleTitle,
    data.party ? `(${data.party.charAt(0).toUpperCase() + data.party.slice(1)})` : null,
    data.district_name,
    recordEnds ? recordEndsLine(data.jurisdictions?.name, recordEnds) : null,
  ].filter(Boolean).join(" · ");

  return {
    title: data.full_name,
    description,
    openGraph: {
      title: `${data.full_name} | Civitics`,
      description,
      ...(data.photo_url ? { images: [{ url: data.photo_url }] } : {}),
    },
    // FIX-1306: from the loaded row's id, not params.id — or, for a person's
    // other record, from its person's page row (FIX-1475, G7).
    ...canonicalForEntity("official", canonicalId),
    // FIX-683: a recordless official (no votes / donations / connections) is an
    // empty shell — noindex,nofollow so crawlers stop cold-reading the heavy
    // get_official_page RPC on it. Officials with any record (and any cache
    // hiccup → fail open) stay indexed.
    //
    // ...and a FAILED render is noindexed too: the page is about to say this
    // official has no record, and that claim must not be crawled and cached. It
    // is transient by construction — the next render will index normally.
    //
    // cc-496, cc-512: a governor's page and a serving federal judge's are
    // indexed without votes or money (pageIndexed).
    ...(pageIndexed(outcome, holdsIndexedOffice(data)) ? {} : { robots: { index: false, follow: false } }),
  };
}

// ─── Types ────────────────────────────────────────────────────────────────────

type VoteRow = {
  id: string;
  vote: string;
  voted_at: string | null;
  roll_call_id: string | null;
  bill_proposal_id?: string | null;
  // FIX-1449: the roll's own question, chamber and class (vote_roll_class).
  // Absent from the body before it, so optional: a missing key reads as absent.
  vote_question?: string | null;
  chamber?: string | null;
  roll_class?: string | null;
  // `proposals` is attached at runtime by the two-step hydration (votes has no
  // direct FK to proposals), so it's optional on the statically-typed select.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proposals?: any | null;
};

type DonorRow = {
  donor_name: string;
  donor_type: string;
  industry: string | null;
  total_cents: number;
  count: number;
};

// FIX-270: super-PAC IE rows are politically distinct from donations —
// money spent on the candidate's behalf (or against them) under Schedule E,
// not capped contributions to the campaign. We surface them as separate
// lists so the legal and political distinction stays visible.
type OutsideSpenderRow = {
  spender_id: string;
  spender_name: string;
  spender_type: string;
  total_cents: number;
  count: number;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatMoney(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(1)}M`;
  if (dollars >= 1_000) return `$${(dollars / 1_000).toFixed(0)}K`;
  if (dollars > 0) return `$${dollars.toLocaleString()}`;
  return "$0";
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

// ─── Issue keyword taxonomy ───────────────────────────────────────────────────

const ISSUE_KEYWORDS: Record<
  string,
  { label: string; icon: string; keywords: string[]; color: string }
> = {
  healthcare: {
    label: "Healthcare",
    icon: "healthcare",
    color: "rgb(var(--c-viz-1))",
    keywords: [
      "health", "medicare", "medicaid", "hospital", "prescription", "drug",
      "pharma", "insurance", "care act", "patient", "medical", "mental health",
      "opioid", "vaccine", "public health",
    ],
  },
  climate: {
    label: "Climate & Energy",
    icon: "energy",
    color: "rgb(var(--c-viz-2))",
    keywords: [
      "climate", "clean energy", "renewable", "carbon", "emission",
      "environment", "pollution", "solar", "wind energy", "fossil", "oil",
      "gas pipeline", "green", "conservation", "wildlife", "ocean",
      "water quality",
    ],
  },
  economy: {
    label: "Economy",
    icon: "economy",
    color: "rgb(var(--c-viz-3))",
    keywords: [
      "tax", "budget", "spending", "economic", "inflation", "trade", "tariff",
      "jobs", "employment", "wage", "financial", "bank", "housing", "debt",
      "appropriation", "fund", "relief",
    ],
  },
  education: {
    label: "Education",
    icon: "education",
    color: "rgb(var(--c-viz-4))",
    keywords: [
      "education", "school", "student", "teacher", "college", "university",
      "loan", "learning", "child", "youth", "early childhood",
    ],
  },
  defense: {
    label: "Defense & Security",
    icon: "defense",
    color: "rgb(var(--c-viz-5))",
    keywords: [
      "defense", "military", "national security", "armed forces", "veteran",
      "army", "navy", "air force", "pentagon", "nato", "authorization act",
      "homeland",
    ],
  },
  immigration: {
    label: "Immigration",
    icon: "immigration",
    color: "rgb(var(--c-viz-6))",
    keywords: [
      "immigration", "border", "asylum", "refugee", "citizenship", "visa",
      "daca", "migrant", "deportation", "undocumented",
    ],
  },
  justice: {
    label: "Justice & Rights",
    icon: "legal",
    color: "rgb(var(--c-viz-7))",
    keywords: [
      "justice", "civil rights", "voting rights", "police", "criminal",
      "prison", "court", "constitutional", "amendment", "equal",
      "discrimination", "freedom", "privacy",
    ],
  },
};

function tagIssues(title: string): string[] {
  const lower = title.toLowerCase();
  return Object.entries(ISSUE_KEYWORDS)
    .filter(([, cfg]) => cfg.keywords.some((kw) => lower.includes(kw)))
    .map(([id]) => id);
}

// ─── Vote display styles ───────────────────────────────────────────────────────

// FIX-1482 (V10): the badge says what was cast — Yea, Nay, Present, Not voting
// (castWord), toned by the cast filter it falls under.
const CAST_TONE: Record<string, string> = {
  yea: "bg-green-ink/10 text-green-ink",
  nay: "bg-accent/10 text-accent",
  present: "bg-ink/5 text-ink-soft",
  not_voting: "bg-ink/5 text-ink-soft/70",
};

// Independents stay ink-outline — no purple token exists by design.
const PARTY_STYLES: Record<string, { border: string; badge: string; label: string }> = {
  democrat:    { border: "border-l-4 border-l-civic-blue", badge: "bg-civic-blue/10 text-civic-blue", label: "Democrat" },
  republican:  { border: "border-l-4 border-l-accent",     badge: "bg-accent/10 text-accent",         label: "Republican" },
  independent: { border: "border-l-4 border-l-ink",        badge: "border border-ink/40 text-ink",    label: "Independent" },
};
const DEFAULT_PARTY = { border: "border-l-4 border-l-rule", badge: "bg-ink/5 text-ink-soft", label: "Unknown" };

const DONOR_TYPE_LABELS: Record<string, string> = {
  individual:  "Individual",
  corporation: "Corporation",
  pac:         "PAC",
  super_pac:   "Super PAC",
  party:       "Political Party",
  union:       "Union",
  nonprofit:   "Nonprofit",
  foreign:     "Foreign Entity",
};

// FIX-635: hard cap on the stale-MV donor fallback. When
// official_donor_rollup_mv has no rows for an official but donations exist, the
// request path reads at most this many financial_relationships rows (top by
// amount) — never the old up-to-50,000-row live scan that detonated under a
// stale MV. The result is explicitly marked partial in the UI.
const DONOR_FALLBACK_LIMIT = 200;

// FIX-646: shape returned by get_official_page(uuid). Sections arrive pre-shaped
// to match what the render code already consumes (votes carry `proposals`
// inline, so the old two-step hydration is gone). Loosely typed — downstream
// code re-casts each section to its concrete row type. FIX-1449 removed
// `spending` (the ten largest awards in the database, not the official's) and
// put each vote's question, chamber and roll class on both vote lists.
type GetOfficialPage = {
  vote_count: number;
  recent_votes: unknown[];
  all_votes: unknown[];
  ai_summary: { summary_text: string | null } | null;
  career_history: unknown[];
  promises: unknown[];
  civic_responses: unknown[];
  passive_answer_count: number;
};

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function OfficialProfilePage({
  params,
}: {
  params: { id: string };
}) {
  const supabase = createPublicClient();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;

  // FIX-683 (item 4): skip the heavy get_official_page RPC + donor rollup for an
  // empty official (no votes / donations / connections) — they'd return only
  // empty sections anyway, and a crawl walking the ~17k recordless shells was
  // cold-reading the RPC on every one. React.cache shares this with
  // generateMetadata (which ran first → warm hit). Fails open to true, so a real
  // official never loses its sections on a DB hiccup.
  const contentBearing = await getOfficialContentBearing(params.id);

  // Fetch official + joins in parallel with votes, donor count, donor amounts, AI summary, career history, promises.
  // Official itself comes from the React.cache()-wrapped fetcher so generateMetadata
  // and this page share a single Supabase round-trip.
  // Fetch official (React.cache-shared with generateMetadata) + the consolidated
  // page sections (get_official_page, FIX-646) + the donor rollup in parallel.
  // get_official_page collapses ~13 render-path reads (vote count, recent/all
  // votes with proposal hydration done in SQL, AI summary, career, promises,
  // civic responses, synthetic answer-count) into one RPC. The donor
  // rollup MV read + FIX-635 fallback stay separate to avoid a ~10k-row payload.
  const [officialData, pageRes, donorRollupRes, engagementRollup, personRes] =
    await Promise.all([
      getCachedOfficial(params.id),
      // FIX-683: empty official → skip the RPC; page.* all default to []/null/0
      // below, so every section renders its empty state.
      contentBearing ? getCachedOfficialPage(params.id) : Promise.resolve({ data: null }),
      // FIX-518 — donor + IE aggregations read official_donor_rollup_mv: per
      // (official, relationship_type) the top-1000 donors (rank 1..1000) plus
      // one tail-bucket row (rank 1001, donor_id NULL, tail_donor_count set),
      // donor_name/entity_type/industry_label denormalized at refresh time.
      // Replaces both the donor-count head query and the 50k-row fetchAllRows
      // donation scan that JS-aggregated per render and silently undercounted
      // heavily-funded officials at the ceiling (the whale: 308,847 rows /
      // $268M). relationship_type ∈ ('donation','ie_support','ie_oppose')
      // (FIX-270). Paginated: up to 3×1001 rows exceeds the 1000-row PostgREST
      // cap, which would silently drop the donation tail row (rank 1001 — where
      // most of a small-dollar official's money lives) and the IE rows. The
      // (official_id, relationship_type, rank) unique key is a stable total
      // order. ORDER BY rank is materialized — no request-time sort. EXISTS-
      // gated fallback (below) preserves correctness if the MV is stale/missing.
      // FIX-683: a non-content-bearing official has no financial_relationships by
      // definition, so the rollup is empty — skip the read entirely.
      !contentBearing
        ? Promise.resolve({ data: [] })
        : (async () => {
        const { rows } = await fetchAllRows<{
          relationship_type: string;
          rank: number;
          donor_id: string | null;
          donor_name: string | null;
          entity_type: string | null;
          industry_label: string | null;
          total_cents: number;
          tx_count: number;
          tail_donor_count: number | null;
        }>((f, t) =>
          withDbTimeout(
            sb
              .from("official_donor_rollup_mv")
              .select("relationship_type, rank, donor_id, donor_name, entity_type, industry_label, total_cents, tx_count, tail_donor_count")
              .eq("official_id", params.id)
              .order("relationship_type", { ascending: true })
              .order("rank", { ascending: true })
              .range(f, t),
            3000,
            "officials:donor-rollup",
          ),
          { maxRows: 10000 },
        );
        return { data: rows };
      })(),
      // FIX-906 — display-only engagement rollup for the identity-block badges
      // (Claimed / Responsive / Active community). One id, so the by-ids reader
      // is the right one — this is the "single detail page" caller its docstring
      // names, and nowhere near the ~200-id in(...) URL bound. Fails open: the
      // reader is withDbTimeout-wrapped and returns an empty Map on any error,
      // and EngagementBadges renders nothing when there is nothing to show, so a
      // stale or missing MV can never break the profile.
      fetchEngagementRollup(sb, "official", [params.id]),
      // FIX-1475 (G1): which person this row belongs to — a warm React.cache
      // hit (generateMetadata asked first). An unlinked row: one PK probe.
      getCachedOfficialPerson(params.id),
    ]);

  // Shim the get_official_page payload back into the per-section result shapes the
  // render code already consumes. recent/all votes arrive with `proposals`
  // pre-attached by the RPC, so the old two-step proposal hydration is removed.
  // FIX-1180's sibling — tell a FAILED RPC apart from the FIX-683 skip BEFORE
  // shimming, because `data ?? {}` erases the difference and every section then
  // renders its empty state as though the record really were empty.
  const pageOutcome = classifyOfficialPage(contentBearing, pageRes as { data: unknown; error?: unknown });
  if (pageOutcome === "failed") {
    // Never let a cancel be cached as an empty official. `revalidate = 300` at
    // module scope would otherwise hand this render to the next 5 minutes of
    // visitors. A timeout or 57014 is already recorded by withDbTimeout; this
    // records ANY failure of the page RPC, and assertRenderNotDegraded() below
    // opts THIS render out (FIX-1227 folded the old direct noStore() into it).
    recordDegradedRead("officials:page-rpc", "get_official_page failed");
  }
  const page = ((pageRes as { data: GetOfficialPage | null }).data ?? {}) as Partial<GetOfficialPage>;
  const voteCountRes = { count: page.vote_count ?? 0 };
  const votesRes = { data: page.recent_votes ?? [] };
  const allVotesRes = { data: page.all_votes ?? [] };
  const aiSummaryRes = { data: page.ai_summary ?? null };
  const careerHistoryRes = { data: page.career_history ?? [] };
  const promisesRes = { data: page.promises ?? [] };
  const responsivenessRes = { data: page.civic_responses ?? [] };
  // FIX-906: missing id → EMPTY (the MV only holds rows for entities with an
  // engagement signal at all), same fallback OfficialCard uses.
  const engagement = engagementRollup.get(params.id) ?? EMPTY_ENGAGEMENT;

  if (!officialData) {
    // A timed-out official read must not become a cached 404 (FIX-1227).
    assertRenderNotDegraded();
    notFound();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = officialData as any;
  const official = {
    id: o.id as string,
    full_name: o.full_name as string,
    role_title: o.role_title as string,
    party: (o.party ?? null) as string | null,
    photo_url: (o.photo_url ?? null) as string | null,
    email: (o.email ?? null) as string | null,
    website_url: (o.website_url ?? null) as string | null,
    phone: (o.phone ?? null) as string | null,
    district_name: (o.district_name ?? null) as string | null,
    term_start: (o.term_start ?? null) as string | null,
    term_end: (o.term_end ?? null) as string | null,
    is_active: (o.is_active ?? null) as boolean | null,
    tier: (o.tier ?? "elected") as string,
    // cc-414: the bioguide decides the Bills tab (ProfileTabs).
    congress_gov: (typeof o.congress_gov === "string" && o.congress_gov.trim() ? o.congress_gov.trim() : null) as string | null,
    // SF-P2 (FIX-599): the official's own synthetic flag + the parent
    // jurisdiction's, for the entity marker and the inherited scope banner.
    is_synthetic: (o.is_synthetic ?? false) as boolean,
    jurisdiction_is_synthetic: (o.jurisdictions?.is_synthetic ?? false) as boolean,
    jurisdiction_id: (o.jurisdiction_id ?? null) as string | null,
    state_name: (o.jurisdictions?.name ?? null) as string | null,
    chamber: (o.governing_bodies?.short_name ?? null) as string | null,
    // FIX-474 — link the official to their governing body (institution page).
    governing_body_id: (o.governing_bodies?.id ?? null) as string | null,
    governing_body_name: (o.governing_bodies?.name ?? o.governing_bodies?.short_name ?? null) as string | null,
    attribution: o.attribution,
  };

  // cc-496 (FIX-1561): the donor figures are the FEC's, federal races only. On a
  // governor's or a state legislator's row a zero says so instead.
  const stateOffice = isStateOfficeRow(o);

  // FIX-246: candidate-tier officials skip incumbent-only sections (votes,
  // committees, promises, career history) since their data is empty by design.
  const isCandidate = official.tier === "candidate";

  // SF-P11 (FIX-599): a synthetic official that has never answered a question is
  // "records-only / non-participating" (bible §4.6) → show the passive-official
  // disclaimer. The count runs ONLY for synthetic officials (≈0 cost; 0 such
  // rows today), so real officials add no extra query.
  // FIX-646: passive-synthetic disclaimer signal now comes from get_official_page
  // (passive_answer_count). The page still gates on is_synthetic.
  const isPassiveSynthetic =
    official.is_synthetic && (page.passive_answer_count ?? 0) === 0;

  // ── Donor + IE view (FIX-518) ───────────────────────────────────────────────
  // Built from official_donor_rollup_mv (ranked top-1000 donors + tail bucket
  // per relationship_type). totalDonations / donorCount include the tail so the
  // headline figures are the TRUE totals past the leaf cap; topDonors and the
  // industry breakdown render the ranked rows (the tail has no per-donor / per-
  // industry identity). EXISTS-gated fallback re-runs the pre-FIX-518 live
  // fetchAllRows aggregation when the MV has no rows for this official but
  // donations exist (stale/missing refresh) — never an empty list pretending
  // to be a real zero.
  type RollupRow = {
    relationship_type: string;
    rank: number;
    donor_id: string | null;
    donor_name: string | null;
    entity_type: string | null;
    industry_label: string | null;
    total_cents: number;
    tx_count: number;
    tail_donor_count: number | null;
  };

  function buildIeFromRollup(rows: RollupRow[]): { rows: OutsideSpenderRow[]; total: number } {
    const total = rows.reduce((s, r) => s + Number(r.total_cents ?? 0), 0);
    const ranked = rows
      .filter((r) => r.donor_id !== null)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 50)
      .map((r) => ({
        spender_id:   r.donor_id as string,
        spender_name: r.donor_name ?? "Unknown",
        spender_type: r.entity_type ?? "other",
        total_cents:  Number(r.total_cents ?? 0),
        count:        Number(r.tx_count ?? 0),
      }));
    return { rows: ranked, total };
  }

  let topDonors: DonorRow[] = [];
  let totalDonations = 0;
  let donorCount = 0;
  let industrySummary: { sector: string; totalCents: number; pct: number }[] = [];
  let ieSupport: { rows: OutsideSpenderRow[]; total: number } = { rows: [], total: 0 };
  let ieOppose:  { rows: OutsideSpenderRow[]; total: number } = { rows: [], total: 0 };
  // FIX-635: true when the donor view came from the bounded stale-MV fallback
  // (top-N only, sums are lower bounds), so the UI can mark the data partial.
  let donorDataPartial = false;

  const rollupRows = (donorRollupRes.data ?? []) as RollupRow[];

  if (rollupRows.length > 0) {
    const donationRows = rollupRows.filter((r) => r.relationship_type === "donation");
    const rankedDonations = donationRows.filter((r) => r.donor_id !== null);

    totalDonations = donationRows.reduce((s, r) => s + Number(r.total_cents ?? 0), 0);
    donorCount     = donationRows.reduce((s, r) => s + Number(r.tx_count ?? 0), 0);

    topDonors = rankedDonations
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 50)
      .map((r) => ({
        donor_name:  r.donor_name ?? "Unknown",
        donor_type:  r.entity_type ?? "other",
        industry:    r.industry_label ?? null,
        total_cents: Number(r.total_cents ?? 0),
        count:       Number(r.tx_count ?? 0),
      }));

    const bySector = new Map<string, number>();
    for (const r of rankedDonations) {
      const sector = r.industry_label ?? r.entity_type ?? "Other";
      bySector.set(sector, (bySector.get(sector) ?? 0) + Number(r.total_cents ?? 0));
    }
    industrySummary = [...bySector.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([sector, cents]) => ({
        sector,
        totalCents: cents,
        pct: totalDonations > 0 ? Math.round((cents / totalDonations) * 100) : 0,
      }));

    ieSupport = buildIeFromRollup(rollupRows.filter((r) => r.relationship_type === "ie_support"));
    ieOppose  = buildIeFromRollup(rollupRows.filter((r) => r.relationship_type === "ie_oppose"));
  } else if (contentBearing) {
    // FIX-683: only probe the stale-MV fallback for content-bearing officials —
    // a non-content-bearing official provably has no financial_relationships, so
    // the probe would always come back empty.
    // EXISTS probe (cheap — never COUNT(*), which seq-scans for a whale): does
    // this official have ANY donation row despite an empty MV? If so the MV is
    // stale/unrefreshed → fall back to a BOUNDED top-N read.
    const { data: probe } = await withDbTimeout(
      sb
        .from("financial_relationships")
        .select("id")
        .eq("relationship_type", "donation")
        .eq("to_type", "official")
        .eq("to_id", params.id)
        .limit(1) as PromiseLike<{ data: Array<{ id: string }> | null }>,
      3000,
      "officials:donor-fallback-probe"
    );

    if (probe && probe.length > 0) {
      // FIX-635: this branch previously ran fetchAllRows up to 50,000
      // financial_relationships rows (plus chunked financial_entities) PER
      // PUBLIC RENDER. A stale/empty MV — exactly what the failed 2026-06-21
      // refresh left — turned every funded official's page into that 50k-row
      // scan and was a co-factor in the connection-pool exhaustion. We now read
      // only a BOUNDED top-N by amount (amount_cents>0 uses the FIX-503 partial
      // DESC index instead of a parallel seq scan) and mark the result partial.
      // The MV is the source of truth; its refresh restores exact totals. A
      // stale MV must degrade gracefully, never detonate.
      donorDataPartial = true;
      const { data: boundedRaw } = await withDbTimeout(
        sb
          .from("financial_relationships")
          .select("from_id, amount_cents, relationship_type")
          .in("relationship_type", ["donation", "ie_support", "ie_oppose"])
          .eq("to_type", "official")
          .eq("to_id", params.id)
          .eq("from_type", "financial_entity")
          .gt("amount_cents", 0)
          .order("amount_cents", { ascending: false })
          .limit(DONOR_FALLBACK_LIMIT) as PromiseLike<{ data: Array<{ from_id: string; amount_cents: number | null; relationship_type: string }> | null }>,
        3000,
        "officials:donor-fallback-bounded"
      );
      const inflowRaw = (boundedRaw ?? []) as Array<{ from_id: string; amount_cents: number | null; relationship_type: string }>;
      const fromEntityIds = [...new Set(inflowRaw.map((d) => d.from_id))];
      const entityInfo = new Map<string, { display_name: string; industry: string | null; entity_type: string | null }>();
      if (fromEntityIds.length > 0) {
        const industryByEntityId = await fetchIndustryTagsByEntityId(supabase, fromEntityIds);
        // ≤ DONOR_FALLBACK_LIMIT distinct ids — a single bounded .in(), no chunk loop.
        const { data: entities } = await withDbTimeout(
          supabase
            .from("financial_entities")
            .select("id, display_name, entity_type")
            .in("id", fromEntityIds),
          3000,
          "officials:donor-fallback-entities"
        );
        for (const e of entities ?? []) {
          entityInfo.set(e.id, {
            display_name: e.display_name,
            industry:     industryByEntityId.get(e.id)?.display_label ?? null,
            entity_type:  e.entity_type,
          });
        }
      }
      const enriched = inflowRaw.map((r) => {
        const info = entityInfo.get(r.from_id);
        return {
          from_id:           r.from_id,
          donor_name:        info?.display_name ?? "Unknown",
          donor_type:        info?.entity_type ?? "other",
          industry:          info?.industry ?? null,
          amount_cents:      r.amount_cents,
          relationship_type: r.relationship_type,
        };
      });
      const donations = enriched.filter((r) => r.relationship_type === "donation");

      const donorMap = new Map<string, { donor_type: string; industry: string | null; total_cents: number; count: number }>();
      for (const row of donations) {
        const existing = donorMap.get(row.donor_name);
        if (existing) {
          existing.total_cents += row.amount_cents ?? 0;
          existing.count += 1;
        } else {
          donorMap.set(row.donor_name, {
            donor_type: row.donor_type,
            industry: row.industry ?? null,
            total_cents: row.amount_cents ?? 0,
            count: 1,
          });
        }
      }
      topDonors = Array.from(donorMap.entries())
        .map(([donor_name, v]) => ({ donor_name, ...v }))
        .sort((a, b) => b.total_cents - a.total_cents)
        .slice(0, 50);
      totalDonations = donations.reduce((sum, r) => sum + (r.amount_cents ?? 0), 0);
      donorCount = donations.length;

      const bySector = new Map<string, number>();
      for (const row of donations) {
        const sector = row.industry ?? row.donor_type ?? "Other";
        bySector.set(sector, (bySector.get(sector) ?? 0) + (row.amount_cents ?? 0));
      }
      industrySummary = [...bySector.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([sector, cents]) => ({
          sector,
          totalCents: cents,
          pct: totalDonations > 0 ? Math.round((cents / totalDonations) * 100) : 0,
        }));

      const aggregateOutsideSpenders = (rows: typeof enriched): { rows: OutsideSpenderRow[]; total: number } => {
        const map = new Map<string, OutsideSpenderRow>();
        let total = 0;
        for (const r of rows) {
          total += r.amount_cents ?? 0;
          const existing = map.get(r.from_id);
          if (existing) {
            existing.total_cents += r.amount_cents ?? 0;
            existing.count       += 1;
          } else {
            map.set(r.from_id, {
              spender_id:   r.from_id,
              spender_name: r.donor_name,
              spender_type: r.donor_type,
              total_cents:  r.amount_cents ?? 0,
              count:        1,
            });
          }
        }
        const aggregated = [...map.values()].sort((a, b) => b.total_cents - a.total_cents).slice(0, 50);
        return { rows: aggregated, total };
      };
      ieSupport = aggregateOutsideSpenders(enriched.filter((r) => r.relationship_type === "ie_support"));
      ieOppose  = aggregateOutsideSpenders(enriched.filter((r) => r.relationship_type === "ie_oppose"));
    }
  }

  // ── Issue tagging + vote breakdown ──────────────────────────────────────────
  // FIX-1449: all_votes is the last 500, newest first, each with its roll's
  // class. The breakdown says it counts the last 500; procedural is the roll's
  // class (vote_roll_class), never a pattern on the bill's title; the issue
  // bars count only votes on passage among those rows.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allVotesRaw = (allVotesRes.data ?? []) as any[];

  const voteBreakdown = officialVoteBreakdown(allVotesRaw);
  const issueStatsCaption = issueCaption(allVotesRaw);

  const taggedVotes = passageVotes(allVotesRaw).map((v) => {
    const bd = Array.isArray(v.proposals?.bill_details) ? v.proposals.bill_details[0] : v.proposals?.bill_details;
    return {
      vote: v.vote as string,
      title: (v.proposals?.title ?? "") as string,
      billNumber: (bd?.bill_number ?? undefined) as string | undefined,
      issues: tagIssues(v.proposals?.title ?? ""),
    };
  });

  const issueStats = Object.entries(ISSUE_KEYWORDS)
    .map(([issue, cfg]) => {
      const issueVotes = taggedVotes.filter((v) => v.issues.includes(issue));
      const yes = issueVotes.filter(
        (v) => v.vote === "yes" || v.vote === "paired_yes"
      ).length;
      const no = issueVotes.filter(
        (v) => v.vote === "no" || v.vote === "paired_no"
      ).length;
      const total = yes + no;
      return {
        issue,
        label: cfg.label,
        icon: cfg.icon,
        color: cfg.color,
        yes,
        no,
        total,
        yesRate: total > 0 ? Math.round((yes / total) * 100) : 0,
        recentBills: issueVotes
          .filter((v) => v.title)
          .slice(0, 3)
          .map((v) => v.title),
      };
    })
    .filter((s) => s.total > 0)
    .sort((a, b) => b.total - a.total);

  // Map recent votes for VotesTab display. `proposals` is attached at runtime by
  // the two-step hydration above; the typed select doesn't include it, so cast.
  // FIX-1482: tabVote also keeps roll_call_id, so the tab can build the 100th
  // row's cursor; the route's rows go through the same mapping.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allVotesForTab = ((votesRes.data ?? []) as any[]).map(tabVote);

  const voteCount = voteCountRes.count ?? 0;
  // donorCount is derived from the rollup MV above (SUM of tx_count over the
  // official's donation rows) — see the FIX-518 donor-view block.
  const cachedAiProfile: string | null = aiSummaryRes?.data?.summary_text ?? null;
  // QWEN-ADDED: Extract career history data for CareerHistory component
  const careerHistory = (careerHistoryRes.data ?? []) as Array<{
    id: string;
    organization: string;
    role_title: string | null;
    started_at: string | null;
    ended_at: string | null;
    is_government: boolean;
    revolving_door_flag: boolean;
    revolving_door_explanation: string | null;
  }>;

  // QWEN-ADDED: Extract promises data for PromisesSection component
  const promises = (promisesRes.data ?? []) as Array<{
    id: string;
    title: string;
    description: string | null;
    status: 'made' | 'in_progress' | 'kept' | 'broken' | 'partially_kept' | 'expired' | 'modified';
    made_at: string | null;
    deadline: string | null;
    resolved_at: string | null;
    source_url: string | null;
    source_quote: string | null;
  }>;

  // ── Responsiveness score ──────────────────────────────────────────────────────
  const now = new Date();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const responsivenessRows = (responsivenessRes.data ?? []) as any[];
  let civicResponded   = 0;
  let civicNoResponse  = 0;
  let civicOpen        = 0;
  for (const r of responsivenessRows) {
    if (r.responded_at)                                    civicResponded++;
    else if (new Date(r.window_closes_at) < now)           civicNoResponse++;
    else                                                   civicOpen++;
  }
  const civicTotalClosed   = civicResponded + civicNoResponse;

  // FIX-905: counts only — the A-F grade and the response-rate percentage that
  // fed it are gone. The responsiveness JUDGMENT is the tiered EngagementBadges
  // in the identity block above; this is the ledger behind it.
  const responsivenessData = {
    responded:     civicResponded,
    no_response:   civicNoResponse,
    open:          civicOpen,
    total_closed:  civicTotalClosed,
    recent: responsivenessRows.slice(0, 10).map((r) => {
      const p = Array.isArray(r.proposals) ? r.proposals[0] : r.proposals;
      const details = p?.initiative_details
        ? (Array.isArray(p.initiative_details) ? p.initiative_details[0] : p.initiative_details)
        : null;
      return {
        initiative_id:    r.initiative_id as string,
        initiative_title: (p?.title ?? "Unknown initiative") as string,
        scope:            (details?.scope ?? "federal") as string,
        response_type:    r.response_type as string,
        responded_at:     r.responded_at as string | null,
        window_closes_at: r.window_closes_at as string,
        window_opened_at: r.window_opened_at as string,
      };
    }),
  };

  const party = PARTY_STYLES[official.party ?? ""] ?? DEFAULT_PARTY;
  const recentVotes = (votesRes.data ?? []) as VoteRow[];

  // ── FIX-1475: one person, many records (cc-370) ───────────────────────────
  // personPage: this row IS a linked person's page — the records section, the
  // header's current role (G8), each money label naming this record (G4/G9).
  // otherRecordOf: this row is one of a person's OTHER records, reached with
  // ?record=1 (or past a failed-open middleware list) — it renders as before,
  // plus one line naming the person (G7). Neither: the page is unchanged.
  // A person left with one record (a link deleted, before the linker's next
  // run dissolves it) is no longer many records: the page renders unlinked.
  const linkedPerson = personRes.status === "linked" && personRes.person.records.length >= 2 ? personRes.person : null;
  const personPage = linkedPerson && linkedPerson.pageOfficialId === official.id ? linkedPerson : null;
  const otherRecordOf = linkedPerson && !personPage ? linkedPerson : null;
  const pageRecord = personPage?.records.find((r) => r.officialId === official.id) ?? null;
  const pageRecordName = pageRecord ? recordName(pageRecord) : null;
  const recordFigures = new Map<string, RecordFigures>();
  if (personPage) {
    // G2: the other records' own figures, one .in() over their ids. A failed
    // read prints no figures on those rows (and a transient one is recorded,
    // so assertRenderNotDegraded below keeps this render out of the cache).
    const otherIds = personPage.records.map((r) => r.officialId).filter((id) => id !== official.id).sort();
    for (const [id, f] of (await getCachedRecordFigures(otherIds.join(","))) ?? []) recordFigures.set(id, f);
    // This record's own: the figures this page already prints (cc-370 read 4).
    // A failed page RPC or the FIX-635 partial fallback is not read as a figure.
    recordFigures.set(official.id, {
      votes: pageOutcome === "failed" ? null : voteCount,
      donorRecords: donorDataPartial ? null : donorCount,
      donationCents: donorDataPartial ? null : totalDonations,
    });
  }
  const header = personPage
    ? personHeader(personPage.records, { roleTitle: official.role_title, isActive: official.is_active })
    : { roleTitle: official.role_title, former: official.is_active === false, active: official.is_active === true };
  // G4/G9: where a label could be read as the person's total, it names the record.
  const ofRecord = (label: string) => (pageRecordName ? `${label} (${pageRecordName} record)` : label);

  // FIX-1487 (cc-375 T8): on a person's page every header line under the role
  // describes the record the role line names (records[0]) — the governing body,
  // the place, the chamber pill, the Term line and Years in office. A line that
  // record cannot fill is absent, never borrowed from this page's own row.
  // Unlinked (or another record of a person): this page's own row, as before.
  const hRec = personPage ? headerRecord(personPage.records) : null;
  const headerLines: {
    bodyId: string | null;
    bodyName: string | null;
    stateName: string | null;
    jurisdictionId: string | null;
    districtName: string | null;
    chamber: string | null;
    term: TermFacts;
  } = hRec
    ? {
        bodyId: hRec.bodyId,
        bodyName: hRec.bodyName,
        stateName: hRec.stateName,
        jurisdictionId: hRec.jurisdictionId,
        districtName: hRec.districtName,
        chamber: hRec.bodyShortName,
        term: { termStart: hRec.termStart, termEnd: hRec.termEnd, isActive: hRec.isActive },
      }
    : {
        bodyId: official.governing_body_id,
        bodyName: official.governing_body_name,
        stateName: official.state_name,
        jurisdictionId: official.jurisdiction_id,
        districtName: official.district_name,
        chamber: official.chamber,
        term: { termStart: official.term_start, termEnd: official.term_end, isActive: official.is_active },
      };
  // cc-512: a city's feed that stopped says who sat then, not who left or when.
  // Only where the header describes this page's own row.
  const recordEnds = hRec && hRec.officialId !== official.id ? null : recordEndsOn(o);
  if (recordEnds) headerLines.term = { ...headerLines.term, termEnd: null };
  // T7: counted to the end of a record that has ended, to today otherwise.
  const yearsInOffice = yearsInOfficeOf(headerLines.term, new Date());
  // T8: where the count is not this page's own record's, its label names the record.
  const yearsLabel = hRec && hRec.officialId !== official.id ? `Years in office (${recordName(hRec)} record)` : "Years in office";
  // cc-472: the record the role line names is a candidacy, not an office held.
  const headerIsCandidacy = hRec ? recordStatus(hRec) === "candidacy" : isCandidate;
  const roleLine = recordEnds ? recordEndsRole(header.roleTitle, recordEnds) : headerRoleLine(header, headerIsCandidacy);
  const termText = headerTermLine(headerLines.term, headerIsCandidacy, now);

  // ── JSON-LD structured data (schema.org/Person) ───────────────────────────
  const officialJsonLd = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: official.full_name,
    jobTitle: header.roleTitle,
    // FIX-1306: the same URL as the canonical.
    url: `${SITE_ORIGIN}${entityPath("official", official.id)}`,
    ...(official.photo_url ? { image: official.photo_url } : {}),
    ...(official.email ? { email: official.email } : {}),
    ...(official.website_url ? { sameAs: official.website_url } : {}),
    ...(official.district_name ? { description: official.district_name } : {}),
    affiliation: {
      "@type": "Organization",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      name: (official as any).governing_bodies?.short_name ?? "U.S. Government",
    },
    ...(official.party
      ? {
          memberOf: {
            "@type": "Organization",
            name:
              official.party.charAt(0).toUpperCase() + official.party.slice(1),
          },
        }
      : {}),
  };

  // FIX-1227: every labelled read above has settled — never cache a render in
  // which one ran out of time.
  assertRenderNotDegraded();

  // C1 Wave C: slow-mode flag — the motivating case is a scandal-day official
  // page. Cheap PK lookup; statements get mode + slow mode but no position card.
  const slowMode = await getSlowMode("official", official.id);

  return (
    <div className="min-h-screen bg-paper">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(officialJsonLd) }}
      />
      {/* FIX-398: attribution payload embedded for the FIX-399 SourceBadge
          hydration hook. Not visually rendered. */}
      <script
        type="application/json"
        data-civitics-attribution="official"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(official.attribution) }}
      />
      <PageViewTracker entityType="official" entityId={params.id} />

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">

        {/* Print-only letterhead — record pages print as filed public documents (FIX-713). */}
        <PrintLetterhead />

        {/* FIX-1180's sibling — get_official_page failed (57014 against anon's
            3s bound, a client-side timeout, or a schema-cache miss). The
            sections below are empty because the READ failed, not because this
            official has no record, and saying so is the whole point: without
            this banner the page is indistinguishable from a genuinely empty
            one, which is what 17.9 % of calls rendered (cc-137 §3). The render
            is also noindexed (generateMetadata) and uncached
            (assertRenderNotDegraded above), so neither a crawler nor the next
            visitor inherits the claim. Measured (cc-161 read 6): on an ISR
            render that noStore() ENDS the render — a first render answers
            500, a revalidation keeps the last good page — so this banner is
            seen only where the render is dynamic (e.g. `next dev`). */}
        {pageOutcome === "failed" && (
          <div
            role="status"
            className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            <strong className="font-semibold">
              This official&rsquo;s record could not be loaded right now
            </strong>
            <span className="block">
              Try again in a minute. Their voting record, funding and history are not
              missing &mdash; this page just could not read them.
            </span>
          </div>
        )}

        {/* SF-P2 (FIX-599): inherited demonstration banner when this official is
            scoped under a synthetic jurisdiction (the State of Franklin). */}
        {official.jurisdiction_is_synthetic && (
          <SyntheticBanner scope="entity" className="mb-4" />
        )}

        {/* FIX-1475 (G7): one of a person's other records, shown on its own. */}
        {otherRecordOf && (
          <p role="note" className="mb-4 border border-rule bg-paper-2/60 px-4 py-2.5 text-sm text-ink">
            This is one of {otherRecordOf.displayName || "this person"}&rsquo;s {otherRecordOf.records.length} records, shown
            on its own.{" "}
            <a
              href={`/officials/${otherRecordOf.pageOfficialId}#${recordAnchor(official.id)}`}
              className="font-medium text-accent hover:underline"
            >
              {otherRecordOf.displayName || "Their"}&rsquo;s page lists every record &rarr;
            </a>
          </p>
        )}

        {/* ── HEADER ─────────────────────────────────────────────────────── */}
        <div className={`border border-rule bg-card overflow-hidden print:break-inside-avoid ${party.border}`}>
          <div className="p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-5">
              {/* Avatar + mini badge */}
              <div className="flex flex-row items-center gap-4 sm:flex-col sm:items-center sm:gap-2 shrink-0">
                {official.photo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={official.photo_url}
                    alt={official.full_name}
                    className="h-20 w-20 rounded-full border-2 border-rule object-cover"
                  />
                ) : (
                  <div className="flex h-20 w-20 items-center justify-center rounded-full border-2 border-rule bg-paper-2 font-serif text-2xl font-bold text-ink-soft">
                    {initials(official.full_name)}
                  </div>
                )}
                {(voteCount > 0 || donorCount > 0) && (
                  <div className="w-12 h-12" title="Connection profile">
                    <CivicBadge
                      entityId={official.id}
                      entityLabel={official.full_name}
                      size="small"
                      party={official.party ?? undefined}
                    />
                  </div>
                )}
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className={`rounded px-2.5 py-0.5 text-xs font-semibold ${party.badge}`}>
                    {party.label}
                  </span>
                  {isCandidate && (
                    <span className="rounded px-2 py-0.5 text-[10px] font-semibold bg-amber/25 text-ink">
                      Candidate
                    </span>
                  )}
                  {headerLines.chamber && (
                    <span className="border border-rule px-1.5 py-0.5 font-mono text-[10px] text-ink-soft">
                      {headerLines.chamber.toUpperCase()}
                    </span>
                  )}
                  {/* FIX-1475 (G8): on a person's page, Former only when no
                      linked record is an office held now. Unlinked: as before. */}
                  {header.former && !recordEnds && (
                    <span className="rounded px-2.5 py-0.5 text-xs font-semibold bg-ink/5 text-ink-soft">
                      Former
                    </span>
                  )}
                  {header.active && (
                    <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium bg-green-ink/10 text-green-ink">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-ink animate-pulse inline-block" />
                      Active
                    </span>
                  )}
                  <SourceDetailPopover
                    entityType="official"
                    entityId={params.id}
                    attribution={official.attribution}
                  >
                    <SourceBadge attribution={official.attribution} />
                  </SourceDetailPopover>
                  <FlagDataButton
                    entityType="official"
                    entityId={official.id}
                    source={official.attribution?.primary?.source ?? null}
                  />
                </div>

                <h1 className="font-serif text-2xl font-bold text-ink leading-tight">
                  {official.full_name}
                  {official.is_synthetic && <SyntheticMark withIcon className="ml-2" />}
                </h1>
                {/* FIX-1475 (G8): a person's page names the current role — the
                    first record in the records section's order. cc-472 A:
                    "Former" in words, not in the pill alone. */}
                <p className="mt-0.5 text-base text-ink-soft">{roleLine}</p>
                {recordEnds && (
                  <p className="mt-1 max-w-prose text-sm text-ink-soft">
                    {recordEndsLine(official.state_name, recordEnds)}
                  </p>
                )}
                {/* FIX-474 — link to the official's governing body (institution page).
                    FIX-1487 (T8): these lines read headerLines — one record. */}
                {headerLines.bodyId && headerLines.bodyName && (
                  <p className="mt-0.5 text-sm text-ink-soft">
                    <a
                      href={`/institutions/${headerLines.bodyId}`}
                      className="hover:text-accent hover:underline transition-colors"
                    >
                      {headerLines.bodyName}
                    </a>
                  </p>
                )}
                {headerLines.stateName && (
                  <p className="mt-0.5 text-sm text-ink-soft">
                    {headerLines.jurisdictionId ? (
                      <a
                        href={`/jurisdictions/${headerLines.jurisdictionId}`}
                        className="hover:text-accent hover:underline transition-colors"
                      >
                        {headerLines.stateName}
                      </a>
                    ) : (
                      headerLines.stateName
                    )}
                    {headerLines.districtName ? ` · ${headerLines.districtName}` : ""}
                  </p>
                )}

                {/* Term — FIX-1487 (T7): never "present" of a record that has ended;
                    cc-472 B: an ended record with neither date says so. */}
                {termText && (
                  <p className="mt-2 font-mono text-xs tabular-nums text-ink-soft/80">
                    Term: {termText}
                  </p>
                )}

                {/* FIX-906 — display-only Claimed / Engaged / Active-community
                    badges, same position they hold on the directory card. This
                    is the canonical responsiveness signal now that the A-F grade
                    is gone (FIX-905): tiered, not scored, and small-n disciplined. */}
                <EngagementBadges
                  className="mt-2"
                  entityType="official"
                  isClaimed={engagement.isClaimed}
                  engaged={engagedTier(engagement)}
                  community={communityTier(engagement)}
                />

                {/* Contact */}
                <div className="mt-3 flex flex-wrap gap-3">
                  {official.email && (
                    <a
                      href={`mailto:${official.email}`}
                      className="text-xs text-ink-soft hover:text-accent transition-colors"
                    >
                      {official.email}
                    </a>
                  )}
                  {official.phone && (
                    <span className="font-mono text-xs tabular-nums text-ink-soft">{official.phone}</span>
                  )}
                </div>

                {/* Action buttons — interactive chrome, hidden on the printed record. */}
                <div className="mt-4 flex flex-wrap gap-2 print:hidden">
                  <a
                    href={`/graph?entity=${official.id}`}
                    className="inline-flex items-center gap-1.5 bg-ink px-3 py-1.5 text-xs font-medium text-paper hover:bg-accent transition-colors"
                  >
                    <span>◎</span>
                    View in Graph
                  </a>
                  <ShareButton
                    name={official.full_name}
                    url={`/officials/${official.id}`}
                  />
                  <FollowButton
                    entityType="official"
                    entityId={official.id}
                    entityLabel={official.full_name}
                  />
                  {official.website_url && (
                    <a
                      href={official.website_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 border border-rule px-3 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent transition-colors"
                    >
                      Official site ↗
                    </a>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Quick stats */}
          <div className="grid grid-cols-2 gap-px border-t border-rule bg-rule sm:grid-cols-5">
            <StatCell value={voteCount.toLocaleString()} label="Votes on record" />
            {/* FIX-931: "Donor records", not "Donors on record". The value is
                SUM(tx_count) over official_donor_rollup_mv, which counts
                financial_relationships ROWS — and that table is unique on
                (relationship_type, from_id, to_id, cycle_year), so a donor
                giving across two cycles is two rows. Measured for Ossoff:
                16,646 rows vs 15,761 distinct donors vs 26,520 underlying FEC
                transactions — the old label overstated donors by 5.6% and was
                not a transaction count either. The MV cannot produce a
                distinct-donor count without a grain change, so this is a
                relabel rather than a recompute. */}
            <StatCell
              {...moneyCell(stateOffice, donorCount, donorCount.toLocaleString())}
              label={ofRecord("Donor records")}
            />
            {/* FIX-931: "Itemized donations", not "Total raised". This is the
                ALL-CYCLE sum of itemized donation rows only. It excludes
                unitemized individual contributions (51% of Ossoff's receipts —
                FEC never discloses them at any grain, so not a closeable
                coverage gap), joint-fundraising transfers, independent
                expenditures, loans and other receipts. The chosen string also
                survives the removal of the $200 per-transaction floor. Scope is
                the other half of the gap: official_donor_rollup_mv carries no
                cycle_year, so a per-cycle figure is a schema change (FIX-932).
                The caveat lives under the grid, not in `note` — that slot is
                already taken by the IE support/oppose totals. */}
            <StatCell
              {...moneyCell(stateOffice, totalDonations, formatMoney(totalDonations))}
              label={ofRecord("Itemized donations")}
              {...(ieSupport.total > 0 || ieOppose.total > 0
                ? { note: `+${formatMoney(ieSupport.total)} support · ${formatMoney(ieOppose.total)} oppose` }
                : {})}
            />
            <StatCell
              value={yearsInOffice !== null ? `${yearsInOffice}y` : "—"}
              label={yearsLabel}
            />
            {/* FIX-905: a count, not a grade. No letter, no percentage — the
                A-F grade this cell used to publish had no minimum-sample floor. */}
            <StatCell
              value={
                civicTotalClosed > 0
                  ? `${civicResponded}/${civicTotalClosed}`
                  : civicOpen > 0
                  ? `${civicOpen} open`
                  : "—"
              }
              label="Civic responsiveness"
              note={
                civicTotalClosed > 0
                  ? `windows answered${civicOpen > 0 ? ` · ${civicOpen} open` : ""}`
                  : undefined
              }
            />
          </div>

          {/* FIX-931: coverage + scope caveat for the two money cells above.
              Rendered as its own full-width row rather than a StatCell `note`
              (that slot carries the IE support/oppose totals) or a title
              attribute (invisible on touch), so it is readable at every
              viewport width without interaction. */}
          {(totalDonations > 0 || donorCount > 0) && (
            <p className="border-t border-rule bg-card px-4 py-2 text-[10px] leading-relaxed text-ink-soft/60">
              {pageRecordName && (
                <>
                  Both figures are the {pageRecordName} record&apos;s own; each other record&apos;s
                  are under Records below.{" "}
                </>
              )}
              Itemized donations is the sum of FEC-itemized contributions across{" "}
              <span className="whitespace-nowrap">all cycles</span> on record. It excludes two
              different things: giving the FEC never discloses at all (a donor whose cycle total
              with a committee stays under $200 is never itemized), and{" "}
              <span className="whitespace-nowrap">sub-$200</span> giving that IS disclosed but
              which we count separately rather than as a donation record. It also excludes
              joint-fundraising transfers, loans and other receipts. It is therefore lower than
              this official&apos;s total receipts, and lower again than any single-cycle figure
              published by the FEC. Donor records counts donor-and-cycle pairs, not distinct
              donors.
            </p>
          )}
        </div>

        {/* FIX-1475 (G3/G4/G5): every record linked to this person, each with
            its own figures and why it is linked. Absent for an unlinked row. */}
        {personPage && (
          <PersonRecords person={personPage} pageOfficialId={official.id} figures={recordFigures} />
        )}

        {/* SF-P11 (FIX-599): synthetic records-only officials carry the
            demonstration disclaimer alongside (not instead of) the claim +
            responsiveness framing. */}
        {isPassiveSynthetic && <PassiveOfficialDisclaimer />}

        {/* FIX-558: "Is this you?" self-serve profile claim. Client island so
            the page stays ISR — per-user claim state comes from
            /api/officials/claim-status at request time. */}
        <div className="print:hidden">
          <ClaimProfileSection officialId={official.id} officialName={official.full_name} />
        </div>

        {/* QWEN-ADDED: Promises Section - flagship feature, shown below basic info */}
        {/* FIX-246: hide incumbent-only sections for tier='candidate' rows */}
        {!isCandidate && <PromisesSection promises={promises} />}

        {/* ── TABS ────────────────────────────────────────────────────────── */}
        <ProfileTabs
          officialId={official.id}
          isCandidate={isCandidate}
          bioguide={official.congress_gov}
          voteCount={voteCount}
          donorCount={donorCount}
          issueStats={issueStats}
          issueStatsCaption={issueStatsCaption}
          voteBreakdown={voteBreakdown}
          allVotes={allVotesForTab}
          recordNote={
            pageRecordName
              ? `The votes${official.congress_gov && !isCandidate ? ", bills" : ""} and donations in these tabs are the ${pageRecordName} record's own. Each other record's figures are under Records above.`
              : undefined
          }
          overview={
            <div className="p-6 space-y-6">
              {/* AI Summary */}
              {cachedAiProfile ? (
                <div className="border border-civic-blue/20 bg-civic-blue/5 px-4 py-3">
                  <p className="text-sm text-ink leading-relaxed">{cachedAiProfile}</p>
                  <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-civic-blue/70">Civic profile · AI generated</p>
                </div>
              ) : (voteCount > 0 || donorCount > 0) ? (
                <AiProfileSection officialId={official.id} />
              ) : null}

              {/* QWEN-ADDED: Career History Section */}
              {!isCandidate && <CareerHistory items={careerHistory} />}

              {/* Civic responsiveness */}
              <ResponsivenessCard data={responsivenessData} />

              {/* Quick vote breakdown */}
              {!isCandidate && recentVotes.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-ink mb-3">Recent Votes</h3>
                  <div className="divide-y divide-rule/60 border border-rule overflow-hidden">
                    {recentVotes.slice(0, 5).map((v) => {
                      const vs = { label: castWord(v.vote), cls: CAST_TONE[castKind(v.vote) ?? ""] ?? "bg-ink/5 text-ink-soft" };
                      const proposal = v.proposals;
                      // FIX-1449 (D4): the roll's question and chamber under the title.
                      const line = voteRowLine({
                        title: proposal?.short_title ?? proposal?.title ?? null,
                        vote_question: v.vote_question,
                        chamber: v.chamber,
                        roll_class: v.roll_class,
                      });
                      return (
                        <div key={v.id} className="flex items-center gap-3 px-4 py-3">
                          <span className={`shrink-0 px-1.5 py-0.5 font-mono text-[10px] font-bold ${vs.cls}`}>
                            {vs.label}
                          </span>
                          <div className="flex-1 min-w-0">
                            {proposal?.id ? (
                              <a
                                href={`/proposals/${proposal.id}`}
                                className="block truncate text-xs text-ink hover:text-accent hover:underline transition-colors"
                              >
                                {line.title}
                              </a>
                            ) : (
                              <p className="truncate text-xs text-ink">{line.title}</p>
                            )}
                            {(line.detail || line.classWord) && (
                              <p className="truncate text-[10px] text-ink-soft/70">
                                {line.detail}
                                {line.detail && line.classWord ? " · " : ""}
                                {line.classWord && <span className="italic">{line.classWord}</span>}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Top donors preview */}
              {topDonors.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-ink mb-3">{ofRecord("Top Donors")}</h3>
                  <div className="divide-y divide-rule/60 border border-rule overflow-hidden">
                    {topDonors.slice(0, 5).map((d, i) => (
                      <div key={i} className="flex items-center gap-3 px-4 py-3">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink/5 font-mono text-[10px] font-bold tabular-nums text-ink-soft">
                          {i + 1}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className="truncate text-xs font-medium text-ink">{d.donor_name}</p>
                          <p className="truncate text-[10px] text-ink-soft/70">
                            {d.industry ?? d.donor_type}
                          </p>
                        </div>
                        <p className="shrink-0 font-mono text-xs font-semibold tabular-nums text-ink">
                          {formatMoney(d.total_cents)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          }
          donations={
            <div>
              {/* FIX-635: stale-MV fallback served a bounded top-N, not the true
                  aggregate — say so plainly rather than imply these are totals. */}
              {donorDataPartial && (
                <div className="px-5 py-3 border-b border-amber/60 bg-amber/10">
                  <p className="text-xs text-ink">
                    <span className="font-semibold">Partial — donor data refreshing.</span>{" "}
                    Showing the top {DONOR_FALLBACK_LIMIT} contributions by amount; full totals return after the next finance sync.
                  </p>
                </div>
              )}
              {/* Industry breakdown */}
              {industrySummary.length > 0 && (
                <div className="p-5 border-b border-rule">
                  <h3 className="font-mono text-xs font-semibold text-ink-soft/70 uppercase tracking-wide mb-3">
                    By Industry/Type
                  </h3>
                  <div className="space-y-2">
                    {industrySummary.map((item) => (
                      <div key={item.sector}>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-ink font-medium truncate max-w-[60%]">
                            {item.sector}
                          </span>
                          <span className="font-mono text-ink-soft tabular-nums">
                            {item.pct}% · {formatMoney(item.totalCents)}
                          </span>
                        </div>
                        <div className="h-1.5 bg-ink/5 overflow-hidden">
                          <div
                            className="h-full bg-ink transition-all"
                            style={{ width: `${item.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* Donor list */}
              <div className="divide-y divide-rule/60">
                {topDonors.map((d, i) => (
                  <div key={i} className="flex items-center gap-3 px-5 py-3">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink/5 font-mono text-[10px] font-bold tabular-nums text-ink-soft">
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="truncate text-xs font-medium text-ink">{d.donor_name}</p>
                      <p className="truncate text-[10px] text-ink-soft/70">
                        {DONOR_TYPE_LABELS[d.donor_type] ?? d.donor_type}
                        {d.industry ? ` · ${d.industry}` : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-xs font-semibold tabular-nums text-ink">{formatMoney(d.total_cents)}</p>
                      <p className="font-mono text-[10px] tabular-nums text-ink-soft/70">
                        {d.count} transaction{d.count !== 1 ? "s" : ""}
                      </p>
                    </div>
                  </div>
                ))}
                <DonorWords stateOffice={stateOffice} listed={topDonors.length > 0} />
              </div>

              {/* FIX-270: super-PAC independent expenditures (FEC Schedule E).
                  Money spent on behalf of (ie_support) or against (ie_oppose)
                  the candidate. Politically distinct from capped donations
                  above — kept in separate sections so the legal and
                  accountability distinction stays visible. */}
              <OutsideSpendingList
                title="Outside spending supporting"
                subtitle="Super-PAC IEs supporting this official (uncapped Schedule E)"
                spenders={ieSupport.rows}
                total={ieSupport.total}
                accent="support"
              />
              <OutsideSpendingList
                title="Outside spending opposing"
                subtitle="Super-PAC IEs opposing this official (uncapped Schedule E)"
                spenders={ieOppose.rows}
                total={ieOppose.total}
                accent="oppose"
              />
            </div>
          }
          connections={
            <div className="p-0">
              <OfficialGraph
                officialId={official.id}
                officialName={official.full_name}
                officialParty={official.party}
              />

              {/* Opponents / Election Data */}
              <div className="border-t border-rule p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Election &amp; Opponents</h3>
                    <p className="text-xs text-ink-soft/70 mt-0.5">Upcoming and recent election data</p>
                  </div>
                  <span className="text-[10px] bg-amber/15 text-ink border border-amber/60 rounded px-2 py-0.5 font-medium">
                    Coming soon
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {/* Next election placeholder */}
                  <div className="border border-dashed border-rule p-4 bg-paper-2/50">
                    <div className="flex items-center gap-2 mb-2">
                      <Icon name="vote" className="w-5 h-5" />
                      <span className="text-xs font-medium text-ink-soft">Next Election</span>
                    </div>
                    <p className="text-xs text-ink-soft/70 leading-relaxed">
                      Election date, ballot position, and district info will appear here.
                    </p>
                    <div className="mt-3 h-1 bg-rule overflow-hidden">
                      <div className="h-full w-0 bg-civic-blue" />
                    </div>
                    <p className="text-[10px] text-ink-soft/70 mt-1">Polling data not yet available</p>
                  </div>

                  {/* Opponents placeholder */}
                  <div className="border border-dashed border-rule p-4 bg-paper-2/50">
                    <div className="flex items-center gap-2 mb-2">
                      <Icon name="users" className="w-5 h-5" />
                      <span className="text-xs font-medium text-ink-soft">Opponents</span>
                    </div>
                    <p className="text-xs text-ink-soft/70 leading-relaxed">
                      Declared candidates and challengers will be listed here with their donor networks for comparison.
                    </p>
                    <div className="mt-3 flex gap-2">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="h-8 w-8 rounded-full bg-rule animate-pulse" />
                      ))}
                      <div className="h-8 w-8 rounded-full border-2 border-dashed border-rule flex items-center justify-center">
                        <span className="text-ink-soft/70 text-xs">+</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Comparison teaser */}
                <div className="mt-4 bg-civic-blue/5 border border-civic-blue/20 p-4">
                  <div className="flex items-center gap-3">
                    <Icon name="legal" className="w-7 h-7" />
                    <div>
                      <p className="text-xs font-medium text-ink">
                        Side-by-side comparison coming soon
                      </p>
                      <p className="text-xs text-ink-soft mt-0.5">
                        Compare donor networks, voting records, and alignment scores between candidates.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          }
        />

        {/* C1 Wave D (FIX-538): citizen↔official Q&A lane. Questions live only
            here, not in the discussion list (decision 8), so 'question' is
            dropped from the discussion composer's allowedKinds below. */}
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 print:hidden">
          <QASection
            entityId={official.id}
            entityType="official"
            entityName={official.full_name}
            lensEnabled
            constituentJurisdictionId={official.jurisdiction_id ?? null}
          />
        </div>

        {/* Community Comments */}
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 print:hidden">
          <EntityComments
            entityType="official"
            entityId={official.id}
            allowedKinds={["discussion", "concern", "evidence", "stakeholder_impact"]}
            stanceEnabled
            lensEnabled
            constituentJurisdictionId={official.jurisdiction_id ?? null}
            statementsEnabled
            slowMode={slowMode}
          />
        </div>

        {/* Print-only provenance footer — stamps the record's URL + print date. */}
        <PrintProvenance />

      </main>

      <footer className="mt-16 border-t border-rule bg-card print:hidden">
        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-ink-soft">
              Civitics — open civic infrastructure. Beta · All data is public record.
            </p>
            <a href="/officials" className="text-xs text-ink-soft/70 hover:text-accent transition-colors">
              ← Back to all officials
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

function StatCell({
  value,
  label,
  note,
}: {
  value: string;
  label: string;
  note?: string;
}) {
  return (
    <div className="bg-card px-4 py-3 text-center">
      <p className="font-mono text-lg font-bold tabular-nums text-ink">{value}</p>
      <p className="mt-0.5 text-[10px] text-ink-soft/70">{label}</p>
      {note && <p className="text-[9px] text-ink-soft/50">{note}</p>}
    </div>
  );
}

function OutsideSpendingList({
  title,
  subtitle,
  spenders,
  total,
  accent,
}: {
  title: string;
  subtitle: string;
  spenders: OutsideSpenderRow[];
  total: number;
  accent: "support" | "oppose";
}) {
  if (spenders.length === 0) return null;
  const accentCls =
    accent === "support"
      ? "border-green-ink/20 bg-green-ink/5"
      : "border-accent/20 bg-accent/5";
  const totalCls = accent === "support" ? "text-green-ink" : "text-accent";
  return (
    <div className={`border-t ${accentCls}`}>
      <div className="px-5 py-4 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          <p className="text-[11px] text-ink-soft mt-0.5">{subtitle}</p>
        </div>
        <p className={`shrink-0 font-mono text-sm font-bold tabular-nums ${totalCls}`}>
          {formatMoney(total)}
        </p>
      </div>
      <div className="divide-y divide-rule/60 bg-card">
        {spenders.map((s, i) => (
          <div key={s.spender_id} className="flex items-center gap-3 px-5 py-3">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink/5 font-mono text-[10px] font-bold tabular-nums text-ink-soft">
              {i + 1}
            </span>
            <div className="flex-1 min-w-0">
              <a
                href={`/donors/${s.spender_id}`}
                className="truncate text-xs font-medium text-ink hover:text-accent hover:underline transition-colors block"
              >
                {s.spender_name}
              </a>
              <p className="truncate text-[10px] text-ink-soft/70">
                {DONOR_TYPE_LABELS[s.spender_type] ?? s.spender_type}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-mono text-xs font-semibold tabular-nums text-ink">{formatMoney(s.total_cents)}</p>
              <p className="font-mono text-[10px] tabular-nums text-ink-soft/70">
                {s.count} expenditure{s.count !== 1 ? "s" : ""}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
