import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { cookies } from "next/headers";
import { createServerClient, createAdminClient } from "@civitics/db";
import { PageViewTracker } from "../../components/PageViewTracker";
import { SyntheticMark } from "../../components/integrity/Synthetic";
import { UpvoteButton } from "./components/UpvoteButton";
import { VersionHistory } from "./components/VersionHistory";
import { InlineEditor } from "./components/InlineEditor";
import { EntityComments } from "../../components/EntityComments";
import { PositionSection } from "../../components/PositionSection";
import { CommentHighlightsStrip } from "../../components/CommentHighlightsStrip";
import { getSlowMode } from "@/lib/slow-mode";
import { withDbTimeout } from "@/lib/supabase-check";
import { canonicalForEntity } from "@/lib/canonical";
import { clerksWord } from "@/lib/proposal-detail/status";
import { INITIATIVE_STAGE_KINDS, type InitiativeStage } from "@civitics/db";
import { QualityGate } from "./components/QualityGate";
import { SignaturePanel } from "./components/SignaturePanel";
import { ResponseWindowStatus, type ResponseRow } from "./components/ResponseWindowStatus";
import { FollowButton } from "./components/FollowButton";
import { InitiativeCommentPanel, type CommentableProposal } from "./components/InitiativeCommentPanel";
import { TurnIntoInitiativeButton } from "./components/TurnIntoInitiativeButton";

export const dynamic = "force-dynamic";

export async function generateStaticParams() {
  return [];
}

// QWEN-ADDED: SEO/OG metadata for initiative detail pages
export async function generateMetadata(
  { params }: { params: { id: string } }
): Promise<Metadata> {
  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);
  const { data: proposal } = await withDbTimeout(
    supabase
      .from("proposals")
      .select("id, title, summary_plain, initiative_details!initiative_details_proposal_id_fkey(stage, scope)")
      .eq("id", params.id)
      .eq("type", "initiative")
      .maybeSingle(),
    3000,
    "initiatives:metadata"
  );

  if (!proposal || !proposal.initiative_details) return { title: "Initiative" };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const details: any = Array.isArray(proposal.initiative_details)
    ? proposal.initiative_details[0]
    : proposal.initiative_details;

  const description = proposal.summary_plain
    ? proposal.summary_plain.slice(0, 160)
    : `${details.scope} · ${details.stage}`;

  return {
    title: proposal.title,
    description,
    openGraph: {
      title: `${proposal.title} | Civitics`,
      description,
    },
    // FIX-1306: from the loaded row's id, not params.id.
    ...canonicalForEntity("initiative", proposal.id),
  };
}

// ─── Types ────────────────────────────────────────────────────────────────────

type InitiativeDetail = {
  id: string;
  title: string;
  summary: string | null;
  body_md: string;
  stage: "problem" | "draft" | "deliberate" | "mobilise" | "resolved";
  scope: "federal" | "state" | "local";
  authorship_type: "individual" | "community";
  primary_author_id: string | null;
  // SF-P2 (FIX-599): an initiative is synthetic when its primary author is
  // synthetic (or the underlying proposal row is flagged).
  is_synthetic: boolean;
  issue_area_tags: string[];
  target_district: string | null;
  quality_gate_score: Record<string, unknown>;
  mobilise_started_at: string | null;
  resolved_at: string | null;
  resolution_type: string | null;
  created_at: string;
  updated_at: string;
};


// ─── Constants ────────────────────────────────────────────────────────────────

const STAGE_STYLES: Record<string, { label: string; color: string; description: string }> = {
  problem:    { label: "Problem",      color: "bg-accent/10 text-accent border-accent/25", description: "Open problem — seeking community input" },
  draft:      { label: "Draft",        color: "bg-ink/5 text-ink-soft border-rule",   description: "Private draft — only visible to you" },
  deliberate: { label: "Deliberating", color: "bg-amber/25 text-ink border-amber/60", description: "Open for community deliberation" },
  mobilise:   { label: "Mobilising",   color: "bg-civic-blue/10 text-civic-blue border-civic-blue/25", description: "Gathering signatures" },
  resolved:   { label: "Resolved",     color: "bg-green-ink/10 text-green-ink border-green-ink/25", description: "Resolved" },
};


// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function renderMarkdown(md: string): string {
  // Very lightweight Markdown → HTML (server-side, no deps)
  return md
    .split("\n")
    .map((line) => {
      if (/^### /.test(line)) return `<h3 class="text-base font-bold text-ink mt-5 mb-1">${line.slice(4)}</h3>`;
      if (/^## /.test(line))  return `<h2 class="text-lg font-bold text-ink mt-6 mb-2">${line.slice(3)}</h2>`;
      if (/^# /.test(line))   return `<h1 class="text-xl font-bold text-ink mt-6 mb-2">${line.slice(2)}</h1>`;
      if (/^- /.test(line))   return `<li class="ml-4 text-ink-soft">${line.slice(2)}</li>`;
      if (line.trim() === "") return "<br/>";
      // Bold + italic inline
      const processed = line
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/_(.+?)_/g, "<em>$1</em>");
      return `<p class="text-ink-soft leading-relaxed">${processed}</p>`;
    })
    .join("\n");
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function InitiativeDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const { id } = params;

  const cookieStore = await cookies();
  const supabase = createServerClient(cookieStore);

  // Fetch initiative + counts in parallel
  const [proposalRes, { data: { user } }, totalSigsRes, verifiedSigsRes, upvoteRes, followRes, linkedProposalsRes] =
    await Promise.all([
      withDbTimeout(
        supabase
          .from("proposals")
          .select("*, initiative_details!initiative_details_proposal_id_fkey(*)")
          .eq("id", id)
          .eq("type", "initiative")
          .maybeSingle(),
        3000,
        "initiatives:detail"
      ),
      supabase.auth.getUser(),
      withDbTimeout(
        supabase
          .from("civic_initiative_signatures")
          .select("*", { count: "exact", head: true })
          .eq("initiative_id", id),
        3000,
        "initiatives:total-sigs"
      ),
      withDbTimeout(
        supabase
          .from("civic_initiative_signatures")
          .select("*", { count: "exact", head: true })
          .eq("initiative_id", id)
          .eq("verification_tier", "district"),
        3000,
        "initiatives:verified-sigs"
      ),
      withDbTimeout(
        supabase
          .from("civic_initiative_upvotes")
          .select("*", { count: "exact", head: true })
          .eq("initiative_id", id),
        3000,
        "initiatives:upvotes"
      ),
      withDbTimeout(
        supabase
          .from("civic_initiative_follows")
          .select("*", { count: "exact", head: true })
          .eq("initiative_id", id),
        3000,
        "initiatives:follows"
      ),
      withDbTimeout(
        supabase
          .from("civic_initiative_proposal_links")
          .select("proposal_id, proposals!proposal_id(id, title, short_title, status, metadata, bill_details(bill_number))")
          .eq("initiative_id", id)
          .limit(10),
        3000,
        "initiatives:linked-proposals"
      ),
    ]);

  if (proposalRes.error || !proposalRes.data || !proposalRes.data.initiative_details) {
    notFound();
  }

  const proposal = proposalRes.data;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const details: any = Array.isArray(proposal.initiative_details)
    ? proposal.initiative_details[0]
    : proposal.initiative_details;

  // SF-P2 (FIX-599): an initiative inherits synthetic-ness from its primary
  // author (bible: civic_initiatives has no own column). The author's
  // users.is_synthetic is RLS-protected for other users, so resolve it via the
  // admin client. OR in the proposal row's own flag as a belt-and-braces.
  let initiativeIsSynthetic = (proposal as { is_synthetic?: boolean }).is_synthetic === true;
  if (!initiativeIsSynthetic && details.primary_author_id) {
    const { data: authorRow, error: authorErr } = await withDbTimeout(
      createAdminClient()
        .from("users")
        .select("is_synthetic")
        .eq("id", details.primary_author_id)
        .maybeSingle(),
      3000,
      "initiatives:author-synthetic"
    );
    // A timeout returns { data: null, error: Error("…timed out…") } — degrade
    // the synthetic label to false rather than crashing the render (Vercel cost
    // defense). A genuine query error still throws so we never silently drop the
    // label on a real schema fault.
    const isTimeout = authorErr instanceof Error && /timed out/.test(authorErr.message);
    if (authorErr && !isTimeout) throw authorErr; // never silently drop the label
    initiativeIsSynthetic = (authorRow as { is_synthetic?: boolean } | null)?.is_synthetic === true;
  }

  const initiative: InitiativeDetail = {
    id:                   proposal.id,
    title:                proposal.title,
    summary:              proposal.summary_plain,
    body_md:              details.body_md,
    stage:                details.stage,
    scope:                details.scope,
    authorship_type:      details.authorship_type,
    primary_author_id:    details.primary_author_id,
    is_synthetic:         initiativeIsSynthetic,
    issue_area_tags:      details.issue_area_tags ?? [],
    target_district:      details.target_district,
    quality_gate_score:   details.quality_gate_score ?? {},
    mobilise_started_at:  details.mobilise_started_at,
    resolved_at:          proposal.resolved_at,
    resolution_type:      details.resolution_type,
    created_at:           proposal.created_at,
    updated_at:           proposal.updated_at,
  };
  const isAuthor = user?.id === initiative.primary_author_id;
  const canEdit = isAuthor && (initiative.stage === "draft" || initiative.stage === "deliberate" || initiative.stage === "problem");
  const stageStyle = (STAGE_STYLES[initiative.stage] ?? STAGE_STYLES.draft)!;
  const upvoteCount   = upvoteRes.count ?? 0;
  const followCount   = followRes.count ?? 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const linkedProposals = ((linkedProposalsRes.data ?? []) as any[])
    .map((row) => {
      const p = row.proposals;
      if (!p) return null;
      const bd = Array.isArray(p.bill_details) ? p.bill_details[0] : p.bill_details;
      const meta = (p.metadata ?? {}) as Record<string, unknown>;
      return {
        id:                 p.id,
        title:              p.title,
        short_title:        p.short_title,
        status:             p.status,
        // cc-542: a city's bill prints its clerk's own word.
        clerks_word:        clerksWord(meta),
        bill_number:        bd?.bill_number ?? null,
        regulations_gov_id: meta.regulations_gov_id ?? null,
        congress_gov_url:   meta.congress_gov_url ?? null,
        comment_period_end: meta.comment_period_end ?? null,
      };
    })
    .filter(Boolean) as CommentableProposal[];

  // Fetch official responses
  const { data: responses } = await withDbTimeout(
    supabase
      .from("civic_initiative_responses")
      .select("id,official_id,response_type,body_text,committee_referred,window_opened_at,window_closes_at,responded_at,is_verified_staff")
      .eq("initiative_id", id),
    3000,
    "initiatives:responses"
  );

  const officialResponses = (responses ?? []) as ResponseRow[];

  // C1 Wave C: slow-mode flag (initiatives ARE proposals; cheap PK lookup).
  const slowMode = await getSlowMode("proposal", initiative.id);

  return (
    <div className="min-h-screen bg-paper-2">
      <PageViewTracker entityType="initiative" entityId={id} />

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        {/* Breadcrumb */}
        <nav className="mb-6 flex items-center gap-2 text-sm text-ink-soft/70">
          <Link href="/initiatives" className="hover:text-ink">Initiatives</Link>
          <span>/</span>
          <span className="line-clamp-1 text-ink">{initiative.title}</span>
        </nav>

        <div className="lg:grid lg:grid-cols-[1fr_280px] lg:gap-8">
          {/* ── Main column ──────────────────────────────────────────── */}
          <div>
            {/* Header */}
            <div className="mb-6">
              {/* Stage + badges */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${stageStyle.color}`}>
                  {stageStyle.label}
                </span>
                <span className="rounded-full bg-paper-2 px-2.5 py-0.5 text-xs font-medium text-ink-soft capitalize">
                  {initiative.scope}
                </span>
                {initiative.authorship_type === "community" && (
                  <span className="rounded-full bg-green-ink/10 px-2.5 py-0.5 text-xs font-medium text-green-ink">
                    Community
                  </span>
                )}
                {initiative.issue_area_tags.map((t) => (
                  <Link
                    key={t}
                    href={`/initiatives?tag=${t}`}
                    className="rounded-full bg-paper-2 px-2.5 py-0.5 text-xs text-ink-soft capitalize hover:bg-rule/40"
                  >
                    {t.replace(/_/g, " ")}
                  </Link>
                ))}
              </div>

              {/* Title + edit button */}
              <div className="flex items-start justify-between gap-3">
                <h1 className="text-2xl font-bold text-ink leading-tight">
                  {initiative.title}
                  {initiative.is_synthetic && <SyntheticMark withIcon className="ml-2 align-middle" />}
                </h1>
                {canEdit && (
                  <div className="relative flex-shrink-0 pt-0.5">
                    <InlineEditor
                      initiativeId={initiative.id}
                      currentTitle={initiative.title}
                      currentSummary={initiative.summary}
                      currentBody={initiative.body_md}
                      currentScope={initiative.scope}
                      currentTags={initiative.issue_area_tags}
                    />
                  </div>
                )}
              </div>

              {/* Summary */}
              {initiative.summary && (
                <p className="mt-2 text-base text-ink-soft leading-relaxed">
                  {initiative.summary}
                </p>
              )}

              {/* Meta */}
              <p className="mt-3 text-xs text-ink-soft/70">
                Started {formatDate(initiative.created_at)}
                {initiative.updated_at !== initiative.created_at && (
                  <> · Updated {formatDate(initiative.updated_at)}</>
                )}
                {initiative.target_district && (
                  <> · {initiative.target_district}</>
                )}
              </p>
            </div>

            {/* Stage description banner */}
            {initiative.stage === "draft" && isAuthor && (
              <div className="mb-6 flex items-start gap-3 rounded-lg border border-amber/60 bg-amber/20 px-4 py-3">
                <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="text-sm text-ink">
                  <span className="font-semibold">This is a private draft.</span> Only you can see it.
                  Edit the proposal until you&apos;re ready to open it for deliberation.
                </p>
              </div>
            )}

            {/* Problem stage — public but no solution yet */}
            {initiative.stage === "problem" && (
              <div className="mb-6 rounded-lg border border-amber/60 bg-amber/20 px-4 py-4">
                <div className="flex items-start gap-3">
                  <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-ink" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.347.347A3.977 3.977 0 0112 15.75a3.977 3.977 0 01-2.79-1.153l-.347-.347z" />
                  </svg>
                  <div className="flex-1">
                    <p className="text-sm font-semibold text-ink">Open problem — community input welcome</p>
                    <p className="mt-0.5 text-xs text-ink-soft">
                      This is a problem statement, not a full proposal. The community can discuss
                      causes, share experiences, and help develop solutions.
                    </p>
                    {isAuthor && (
                      <TurnIntoInitiativeButton initiativeId={initiative.id} />
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Quality gate — shown to author on draft + deliberate stages */}
            {isAuthor && (initiative.stage === "draft" || initiative.stage === "deliberate") && (
              <QualityGate
                initiativeId={initiative.id}
                currentStage={initiative.stage}
              />
            )}

            {/* Proposal / problem body */}
            <div className="border border-rule bg-card p-6 shadow-sm">
              <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-ink-soft/70">
                {initiative.stage === "problem" ? "Problem description" : "Proposal"}
              </h2>
              <div
                className="prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(initiative.body_md) }}
              />
            </div>

            {/* Official response windows */}
            <ResponseWindowStatus
              initiativeId={id}
              responses={officialResponses}
            />

            {/* Official comment submission — shown in mobilise stage when linked proposals have open dockets */}
            {initiative.stage === "mobilise" && (
              <InitiativeCommentPanel
                initiativeTitle={initiative.title}
                initiativeSummary={initiative.summary}
                proposals={linkedProposals}
              />
            )}

            {/* Position spine (C1) — hidden on problem/draft; visible from deliberate onward */}
            {["deliberate", "mobilise", "resolved"].includes(initiative.stage) && (
              <PositionSection entityType="proposal" entityId={initiative.id} heading="Positions" />
            )}

            {/* Common-ground / steelman highlights, pinned above list + map */}
            <CommentHighlightsStrip entityType="proposal" entityId={initiative.id} />

            {/* Argument board — unified comments substrate (C0), stage-aware vocab.
                C1 (FIX-526): side is a stance now, so the composer enables stance. */}
            <EntityComments
              entityType="proposal"
              entityId={initiative.id}
              allowedKinds={[...(INITIATIVE_STAGE_KINDS[initiative.stage as InitiativeStage] ?? ["discussion"])]}
              stanceEnabled
              stanceGrouped={["deliberate", "mobilise"].includes(initiative.stage)}
              composerEnabled={["problem", "deliberate", "mobilise"].includes(initiative.stage)}
              heading="Argument board"
              subheading="Best-supported comments rise. Rate the reasoning you find valuable."
              statementsEnabled
              slowMode={slowMode}
            />

            <VersionHistory initiativeId={initiative.id} />
          </div>

          {/* ── Sidebar ──────────────────────────────────────────────── */}
          <aside className="mt-8 space-y-4 lg:mt-0">
            {/* Upvote + follow card */}
            <div className="border border-rule bg-card p-5 shadow-sm">
              <p className="mb-3 text-sm font-semibold text-ink">Support this initiative</p>
              <UpvoteButton initiativeId={initiative.id} initialCount={upvoteCount} />
              <p className="mt-2 text-xs text-ink-soft/70">
                Upvotes help advance to deliberation.
              </p>
              <div className="mt-3 border-t border-rule pt-3">
                <FollowButton initiativeId={initiative.id} initialCount={followCount} />
                <p className="mt-1.5 text-xs text-ink-soft/70">
                  Follow to get updates on this initiative.
                </p>
              </div>
            </div>

            {/* Signature panel (shown in mobilise stage) */}
            {initiative.stage === "mobilise" && (
              <SignaturePanel
                initiativeId={initiative.id}
                mobiliseStartedAt={initiative.mobilise_started_at}
                initialTotal={totalSigsRes.count ?? 0}
                initialConstituent={verifiedSigsRes.count ?? 0}
              />
            )}

            {/* Meta card */}
            <div className="border border-rule bg-card p-5 shadow-sm">
              <p className="mb-3 text-sm font-semibold text-ink">Details</p>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-ink-soft/70">Stage</dt>
                  <dd className="font-medium text-ink capitalize">{initiative.stage}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-soft/70">Scope</dt>
                  <dd className="font-medium text-ink capitalize">{initiative.scope}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-soft/70">Authorship</dt>
                  <dd className="font-medium text-ink capitalize">{initiative.authorship_type}</dd>
                </div>
                {initiative.target_district && (
                  <div className="flex justify-between">
                    <dt className="text-ink-soft/70">District</dt>
                    <dd className="font-medium text-ink">{initiative.target_district}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-ink-soft/70">Started</dt>
                  <dd className="font-medium text-ink">{formatDate(initiative.created_at)}</dd>
                </div>
              </dl>
            </div>
            {/* Linked proposals */}
            {linkedProposals.length > 0 && (
              <div className="border border-rule bg-card p-5 shadow-sm">
                <p className="mb-3 text-sm font-semibold text-ink">Linked legislation</p>
                <div className="space-y-2">
                  {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                  {linkedProposals.map((p: any) => (
                    <a
                      key={p.id}
                      href={`/proposals/${p.id}`}
                      className="block rounded-lg border border-rule bg-paper-2 px-3 py-2 text-xs transition-colors hover:border-accent hover:bg-accent/10"
                    >
                      <span className="font-medium text-ink-soft line-clamp-2">
                        {p.bill_number ? `${p.bill_number} · ` : ""}{p.short_title ?? p.title}
                      </span>
                      <span className={`mt-0.5 block text-ink-soft/70 ${p.clerks_word ? "" : "capitalize"}`}>
                        {p.clerks_word ?? p.status?.replace(/_/g, " ")}
                      </span>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
