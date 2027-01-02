import type { ReactNode } from "react";
import Link from "next/link";
import { Icon } from "@civitics/graph";
import { CommentPeriodBadge } from "./CommentPeriodBadge";
import { SubmitCommentButton } from "./SubmitCommentButton";
import { EntityTags, type EntityTag } from "../../components/tags/EntityTags";
import { ProposalShareButton } from "./ProposalShareButton";
import { SyntheticMark } from "../../components/integrity/Synthetic";
import { proposalTypeLabel } from "@/lib/proposal-detail/labels";
import { proposalStatusBadge } from "@/lib/proposal-detail/status";

export type ProposalCardData = {
  id: string;
  title: string;
  type: string;
  status: string;
  regulations_gov_id: string | null;
  congress_gov_url: string | null;
  comment_period_end: string | null;
  summary_plain: string | null;
  summary_model: string | null;
  introduced_at: string | null;
  metadata: Record<string, string>;
  is_synthetic?: boolean;
  // Resolved at query time by the page
  agency_name?: string | null;
  ai_summary?: string | null;
  tags?: EntityTag[];
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isOpenForComment(p: ProposalCardData): boolean {
  return (
    p.status === "open_comment" &&
    !!p.comment_period_end &&
    new Date(p.comment_period_end) > new Date()
  );
}

/** `tags` stands in for the proposal's own, for a page that is sent before they are read (cc-513). */
export function ProposalCard({ proposal, tags }: { proposal: ProposalCardData; tags?: ReactNode }) {
  const statusBadge = proposalStatusBadge(proposal);
  // FIX-1447 (D8): the shared label; the card has no bill number, so a federal
  // nomination reads "Appointment" here.
  const typeLabel = proposalTypeLabel(proposal.type, { metadata: proposal.metadata });
  const agencyAcronym = proposal.metadata?.agency_id ?? null;
  const docType = proposal.metadata?.document_type ?? null;
  const open = isOpenForComment(proposal);

  // Summary: prefer cached AI summary, fall back to summary_plain
  const summaryText = proposal.ai_summary ?? proposal.summary_plain ?? null;
  const isAiSummary = !!proposal.ai_summary || !!proposal.summary_model;
  const summaryTruncated = summaryText
    ? summaryText.length > 150
      ? summaryText.slice(0, 150) + "…"
      : summaryText
    : null;

  return (
    <div
      className={`group relative flex flex-col h-full border bg-card p-5 transition-all hover:shadow-sm hover:border-accent cursor-pointer ${
        open ? "border-amber/60" : "border-rule"
      }`}
    >
      {/* Stretched link — covers the whole card and sits ABOVE the static
          content, so the card body actually receives the click (FIX-1086). */}
      <Link
        href={`/proposals/${proposal.id}`}
        className="absolute inset-0 z-10"
        aria-label={proposal.title}
      />

      {/* Content wrapper is positioned but carries NO z-index — it must not
          create a stacking context, or the controls below could not be raised
          above the overlay. */}
      <div className="relative flex flex-col h-full">
        {/* Badge row */}
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          <span
            className={`border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.06em] ${statusBadge.color}`}
          >
            {open && <Icon name="deadline" className="w-3.5 h-3.5 inline-block align-[-2px] mr-1" />}{statusBadge.label}
          </span>
          {docType && (
            <span className="text-xs text-ink-soft/70">{docType}</span>
          )}
          {!docType && typeLabel && (
            <span className="text-xs text-ink-soft/70">{typeLabel}</span>
          )}
        </div>

        {/* Agency */}
        {agencyAcronym && (
          <div className="flex items-center gap-1.5 mb-2">
            <span className="border border-rule bg-paper-2 px-2 py-0.5 text-xs font-mono font-semibold text-ink">
              {agencyAcronym}
            </span>
            {proposal.agency_name && (
              <span className="text-xs text-ink-soft/70 truncate" title={proposal.agency_name}>
                ·{" "}
                {proposal.agency_name.length > 40
                  ? proposal.agency_name.slice(0, 40) + "…"
                  : proposal.agency_name}
              </span>
            )}
          </div>
        )}

        {/* Title */}
        <h3 className="font-serif text-sm font-semibold text-ink leading-snug line-clamp-2 mb-2 group-hover:text-accent transition-colors">
          {proposal.title}
          {proposal.is_synthetic && <SyntheticMark size="xs" className="ml-1.5" />}
        </h3>

        {/* Summary */}
        {summaryTruncated && (
          <div className="mb-3">
            {isAiSummary && (
              <span className="inline-block bg-civic-blue/10 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-civic-blue mb-1">
                AI summary
              </span>
            )}
            <p className="text-xs text-ink-soft leading-relaxed line-clamp-3">
              {summaryTruncated}
            </p>
          </div>
        )}

        {/* Tags — raised above the overlay; the tier-2 pills are buttons */}
        {tags ?? (proposal.tags && proposal.tags.length > 0 && (
          <div className="relative z-20">
            <EntityTags
              entityType="proposal"
              entityId={proposal.id}
              tags={proposal.tags}
              variant="compact"
            />
          </div>
        ))}

        <div className="mt-auto space-y-3">
          {/* Deadline badge */}
          {open && proposal.comment_period_end && (
            <CommentPeriodBadge
              commentPeriodEnd={proposal.comment_period_end}
              compact
            />
          )}
          {!open && proposal.introduced_at && (
            <p className="font-mono text-xs tabular-nums text-ink-soft/70">
              Introduced {formatDate(proposal.introduced_at)}
            </p>
          )}

          {/* Action row — raised ABOVE the stretched link so these keep their
              own hit target */}
          <div className="relative z-20 flex items-center gap-2">
            {open && (
              <SubmitCommentButton
                regulationsGovId={proposal.regulations_gov_id}
                congressGovUrl={proposal.congress_gov_url}
                size="sm"
              />
            )}
            <ProposalShareButton title={proposal.title} id={proposal.id} />
          </div>
        </div>
      </div>
    </div>
  );
}
