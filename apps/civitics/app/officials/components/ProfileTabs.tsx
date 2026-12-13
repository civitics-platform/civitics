"use client";

import { useState } from "react";
import { VotesTab, IssueStats } from "./VotesTab";
import { BillsTab } from "./BillsTab";
import type { TabVote, VoteBreakdown } from "@/lib/official-votes";

type Tab = "overview" | "votes" | "bills" | "donations" | "connections";

interface ProfileTabsProps {
  /** FIX-1482: the Votes tab reads the rest of the record through /api/officials/[id]/votes. */
  officialId: string;
  overview: React.ReactNode;
  donations: React.ReactNode;
  connections: React.ReactNode;
  voteCount: number;
  donorCount: number;
  issueStats: IssueStats[];
  /** FIX-1449: what the issue bars count ("On passage votes among the last 500"). */
  issueStatsCaption: string | null;
  voteBreakdown: VoteBreakdown;
  /** get_official_page's recent_votes (the newest 100), as tab rows. */
  allVotes: TabVote[];
  /** Tier='candidate' rows have no votes by design — hide the Votes tab. FIX-246 */
  isCandidate?: boolean;
  /**
   * cc-414: the member's bioguide (source_ids.congress_gov). A row with one,
   * sitting or former, gets the Bills tab; no other row does. Its label has no
   * count, so the page's server render reads nothing for it.
   */
  bioguide?: string | null;
  /**
   * FIX-1475 (G9): on a linked person's page, one line atop the Votes and
   * Donations tabs naming whose figures they are — the page's own record's.
   */
  recordNote?: string;
}

export function ProfileTabs({
  officialId,
  overview,
  donations,
  connections,
  voteCount,
  donorCount,
  issueStats,
  issueStatsCaption,
  voteBreakdown,
  allVotes,
  isCandidate = false,
  bioguide = null,
  recordNote,
}: ProfileTabsProps) {
  const [active, setActive] = useState<Tab>("overview");
  // FIX-1482: once opened, the Votes tab stays mounted (hidden when another tab
  // is active), so its loaded votes, its filters and its one span request
  // survive a switch to another tab and back.
  const [votesOpened, setVotesOpened] = useState(false);
  // cc-414: the Bills tab likewise — loaded when first opened, then kept.
  const [billsOpened, setBillsOpened] = useState(false);
  const showBills = !isCandidate && !!bioguide;

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    ...(isCandidate ? [] : [{ id: "votes" as Tab, label: "Votes", count: voteCount }]),
    ...(showBills ? [{ id: "bills" as Tab, label: "Bills" }] : []),
    { id: "donations", label: "Donations", count: donorCount },
    { id: "connections", label: "Connections" },
  ];

  return (
    <div className="mt-6">
      {/* Tab bar */}
      <div className="border-b border-rule bg-card overflow-hidden">
        <div className="flex px-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setActive(tab.id);
                if (tab.id === "votes") setVotesOpened(true);
                if (tab.id === "bills") setBillsOpened(true);
              }}
              className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${
                active === tab.id
                  ? "border-accent text-accent"
                  : "border-transparent text-ink-soft hover:text-ink hover:border-rule"
              }`}
            >
              {tab.label}
              {tab.count !== undefined && tab.count > 0 && (
                <span
                  className={`text-xs rounded-full px-1.5 py-0.5 font-mono tabular-nums ${
                    active === tab.id
                      ? "bg-accent/10 text-accent"
                      : "bg-ink/5 text-ink-soft"
                  }`}
                >
                  {tab.count.toLocaleString()}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab content */}
      <div className="bg-card border border-t-0 border-rule overflow-hidden">
        {recordNote && (active === "votes" || active === "bills" || active === "donations") && (
          <p className="border-b border-rule bg-paper-2/50 px-5 py-2 text-[11px] text-ink-soft">{recordNote}</p>
        )}
        {active === "overview" && overview}
        {!isCandidate && (active === "votes" || votesOpened) && (
          <div hidden={active !== "votes"}>
            <VotesTab
              officialId={officialId}
              voteCount={voteCount}
              issueStats={issueStats}
              issueStatsCaption={issueStatsCaption}
              voteBreakdown={voteBreakdown}
              recentVotes={allVotes}
            />
          </div>
        )}
        {showBills && bioguide && (active === "bills" || billsOpened) && (
          <div hidden={active !== "bills"}>
            <BillsTab officialId={officialId} bioguide={bioguide} />
          </div>
        )}
        {active === "donations" && donations}
        {active === "connections" && connections}
      </div>
    </div>
  );
}
