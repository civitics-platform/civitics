"use client";

import { useState } from "react";
import { Icon } from "@civitics/graph";
import { ProposalCard, type ProposalCardData } from "./ProposalCard";

type Tab = "closing_soon" | "trending" | "most_commented" | "new" | "bills" | "most_viewed";

/** Each tab's cards; null when they were not read, and the tab is then left out. */
type Cards = ProposalCardData[] | null;

interface FeaturedSectionProps {
  closingSoon:   Cards;
  bills:         Cards;
  mostViewed:    Cards;
  trending:      Cards;
  mostCommented: Cards;
  newest:        Cards;
}

const TABS: { id: Tab; label: string; icon: string; emptyMsg: string }[] = [
  {
    id:       "closing_soon",
    label:    "Closing Soon",
    icon:     "deadline",
    emptyMsg: "No open comment periods right now.",
  },
  {
    id:       "trending",
    label:    "Trending",
    icon:     "hot",
    emptyMsg: "No trending proposals in the last 24 hours.",
  },
  {
    id:       "most_commented",
    label:    "Most Commented",
    icon:     "comment",
    emptyMsg: "No proposals have comments yet.",
  },
  {
    id:       "new",
    label:    "New",
    icon:     "ai",
    emptyMsg: "No new proposals.",
  },
  {
    id:       "bills",
    label:    "Congressional Bills",
    icon:     "agency",
    emptyMsg: "No congressional bills found.",
  },
  {
    id:       "most_viewed",
    label:    "Most Viewed",
    icon:     "eye",
    emptyMsg: "No view data yet.",
  },
];

const BADGE: Record<Tab, string> = {
  closing_soon: "closing soonest", trending: "hot", most_commented: "discussed", new: "recent", bills: "recent", most_viewed: "proposals",
};

export function FeaturedSection({ closingSoon, bills, mostViewed, trending, mostCommented, newest }: FeaturedSectionProps) {
  const cards: Record<Tab, Cards> = {
    closing_soon: closingSoon, trending, most_commented: mostCommented, new: newest, bills, most_viewed: mostViewed,
  };
  const tabs = TABS.filter((t) => cards[t.id] !== null);
  const [picked, setPicked] = useState<Tab>("closing_soon");

  const activeTabMeta = tabs.find((t) => t.id === picked) ?? tabs[0];
  if (!activeTabMeta) return null;
  const activeTab = activeTabMeta.id;
  const proposals = cards[activeTab] ?? [];

  // Count badge copy per tab
  function badge(tab: Tab): string | null {
    const n = cards[tab]?.length ?? 0;
    return n > 0 ? `${n} ${BADGE[tab]}` : null;
  }

  return (
    <section aria-labelledby="featured-heading" className="mb-12">
      {/* Tab header */}
      <div className="mb-4 flex items-center gap-2 flex-wrap">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber animate-pulse shrink-0" />
        <h2 id="featured-heading" className="sr-only">Featured proposals</h2>

        <div
          role="tablist"
          aria-label="Featured proposals"
          className="flex gap-1 flex-wrap"
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            const count = badge(tab.id);
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                aria-controls="featured-tab-panel"
                type="button"
                onClick={() => setPicked(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 ${
                  isActive
                    ? "bg-ink text-paper"
                    : "bg-card border border-rule text-ink-soft hover:border-accent hover:text-accent"
                }`}
              >
                <Icon name={tab.icon} className="w-4 h-4" />
                {tab.label}
                {count && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                      isActive ? "bg-paper/20 text-paper" : "bg-ink/5 text-ink-soft"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Panel */}
      <div
        id="featured-tab-panel"
        role="tabpanel"
        aria-label={activeTabMeta.label}
      >
        {proposals.length > 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {proposals.map((p) => (
              <ProposalCard key={p.id} proposal={p} />
            ))}
          </div>
        ) : (
          <div className="border border-dashed border-rule bg-card px-8 py-10 text-center">
            <p className="text-sm text-ink-soft/70">{activeTabMeta.emptyMsg}</p>
          </div>
        )}
      </div>
    </section>
  );
}
