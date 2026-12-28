"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Icon } from "@civitics/graph";
import { ProposalCard, type ProposalCardData } from "./ProposalCard";

type Tab = "closing_soon" | "trending" | "most_commented" | "new" | "bills" | "most_viewed";

/** A tab that was read, and its cards. `tags` draws a card's tags by its id, for cards sent before theirs were read. */
export type FeaturedTab = { id: Tab; cards: ProposalCardData[]; tags?: Record<string, ReactNode> };

const TABS: { id: Tab; label: string; icon: string; badge: string; emptyMsg: string }[] = [
  { id: "closing_soon",   label: "Closing Soon",        icon: "deadline", badge: "closing soonest", emptyMsg: "No open comment periods right now." },
  { id: "trending",       label: "Trending",            icon: "hot",      badge: "hot",             emptyMsg: "No trending proposals in the last 24 hours." },
  { id: "most_commented", label: "Most Commented",      icon: "comment",  badge: "discussed",       emptyMsg: "No proposals have comments yet." },
  { id: "new",            label: "New",                 icon: "ai",       badge: "recent",          emptyMsg: "No new proposals." },
  { id: "bills",          label: "Congressional Bills", icon: "agency",   badge: "recent",          emptyMsg: "No congressional bills found." },
  { id: "most_viewed",    label: "Most Viewed",         icon: "eye",      badge: "proposals",       emptyMsg: "No view data yet." },
];
const META = Object.fromEntries(TABS.map((t) => [t.id, t])) as Record<Tab, (typeof TABS)[number]>;

const TAB_SHAPE = "inline-flex items-center gap-1.5 rounded px-3 py-1 text-sm font-medium";
const BADGE_SHAPE = "rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums";

const Strip = createContext<{ shown: FeaturedTab; show: (tab: FeaturedTab) => void } | null>(null);

/** The strip, open on the first of `tabs`. `children` are the tabs read later, in a FeaturedTabs of their own. */
export function FeaturedSection({ tabs, children }: { tabs: FeaturedTab[]; children?: ReactNode }) {
  const [picked, show] = useState<FeaturedTab | null>(null);
  const shown = picked ?? tabs[0];
  if (!shown) return null;
  const { label, emptyMsg } = META[shown.id];

  return (
    <Strip.Provider value={{ shown, show }}>
      <section aria-labelledby="featured-heading" className="mb-12">
        {/* Tab header */}
        <div className="mb-4 flex items-center gap-2 flex-wrap">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber animate-pulse shrink-0" />
          <h2 id="featured-heading" className="sr-only">Featured proposals</h2>

          {/* Two rows of tabs in one place: the one behind has all six, unseen, so the row is as high before the later tabs come as after. */}
          <div className="grid">
            <div aria-hidden="true" className="invisible flex flex-wrap gap-1 [grid-area:1/1]">
              {TABS.map((t) => (
                <span key={t.id} className={`${TAB_SHAPE} border`}>
                  <span className="w-4" />{t.label}<span className={BADGE_SHAPE}>6 {t.badge}</span>
                </span>
              ))}
            </div>
            <div role="tablist" aria-label="Featured proposals" className="flex flex-wrap content-start gap-1 [grid-area:1/1]">
              <FeaturedTabs tabs={tabs} />
              {children}
            </div>
          </div>
        </div>

        {/* Panel */}
        <div id="featured-tab-panel" role="tabpanel" aria-label={label}>
          {shown.cards.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {shown.cards.map((p) => (
                <ProposalCard key={p.id} proposal={p} tags={shown.tags?.[p.id]} />
              ))}
            </div>
          ) : (
            <div className="border border-dashed border-rule bg-card px-8 py-10 text-center">
              <p className="text-sm text-ink-soft/70">{emptyMsg}</p>
            </div>
          )}
        </div>
      </section>
    </Strip.Provider>
  );
}

/** The buttons of the tabs that were read; one that was not has none. */
export function FeaturedTabs({ tabs }: { tabs: FeaturedTab[] }) {
  const strip = useContext(Strip);
  return (
    <>
      {tabs.map((tab) => {
        const { label, icon, badge } = META[tab.id];
        const isActive = strip?.shown.id === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            aria-controls="featured-tab-panel"
            type="button"
            onClick={() => strip?.show(tab)}
            className={`${TAB_SHAPE} transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 ${
              isActive
                ? "bg-ink text-paper"
                : "bg-card border border-rule text-ink-soft hover:border-accent hover:text-accent"
            }`}
          >
            <Icon name={icon} className="w-4 h-4" />
            {label}
            {tab.cards.length > 0 && (
              <span className={`${BADGE_SHAPE} ${isActive ? "bg-paper/20 text-paper" : "bg-ink/5 text-ink-soft"}`}>
                {tab.cards.length} {badge}
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}
