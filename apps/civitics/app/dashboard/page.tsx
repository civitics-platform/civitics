// Dashboard uses createAdminClient() which needs the secret key — secret key
// is unavailable at Vercel build time, so the page must be force-dynamic to
// avoid build-time evaluation. CDN caching is done via the Cache-Control
// rule for /dashboard in next.config.mjs (30 min s-maxage + SWR), which gives
// us most of the ISR benefit without depending on build-time data fetching.
export const dynamic = "force-dynamic";
// Without the next line Next would keep these reads for a year, the hourly snapshot
// among them: no cookies() call tells it not to (cc-519, cc-542).
export const fetchCache = "force-no-store";
// degraded-ok: no list of its own; a part that was not read is left out, and "none" is a read that found none

import { createAdminClient } from "@civitics/db";
import { PageHeader, TabBar } from "@civitics/ui";
import { DashboardClient } from "./DashboardClient";
import { KillSwitchBanner } from "./KillSwitchBanner";
import { SitemapSection } from "./SitemapSection";
import { BrowsingFlowsSection, type PathTransition, type EntryPage } from "./BrowsingFlowsSection";
import { ModerationSection } from "./ModerationSection";
import { PageViewTracker } from "../components/PageViewTracker";
import { readStatusSnapshot } from "../api/claude/status/_lib/status-snapshot";
import { withDbTimeout, withDbTimeoutValue } from "@/lib/supabase-check";
import type { StatusData } from "./useDashboardData";

// No "| Civitics" suffix here — the root layout's title template is
// "%s | Civitics", so writing it in the page title too rendered
// "Platform Transparency | Civitics | Civitics" on prod (FIX-1076).
export const metadata = { title: "Platform Transparency" };

// ── Server-side data fetching ─────────────────────────────────────────────────

type OpenProposal = {
  id: string;
  title: string;
  agency: string;
  comment_period_end: string;
};

// `comment_period_end` lives in `metadata`, NOT as a top-level column on
// `proposals` (verified against a live `open_comment` row, FIX-206).
// PostgREST: `metadata->>comment_period_end` for filter / order, and
// `metadata->comment_period_end` to read it back through .select().
//
// null when it was not read, here and in the two below (FIX-1584): the edge holds
// this page for half an hour, and "none" is for a read that found none.
async function getOpenProposals(): Promise<OpenProposal[] | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = createAdminClient() as any;
    const now = new Date().toISOString();
    const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const { data } = await withDbTimeout(
      db
        .from("proposals")
        .select("id,title,metadata")
        .eq("status", "open_comment")
        .gt("metadata->>comment_period_end", now)
        .lt("metadata->>comment_period_end", in30)
        .order("metadata->>comment_period_end", { ascending: true })
        .limit(3) as PromiseLike<{ data: { id: string; title: string; metadata: Record<string, unknown> | null }[] | null }>,
      3000,
      "dashboard:open-proposals",
    );
    if (!data) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return data.map((p: any) => ({
      id: p.id as string,
      title: p.title as string,
      agency: (p.metadata?.agency_id as string | undefined) ?? "Federal Agency",
      comment_period_end: (p.metadata?.comment_period_end as string) ?? "",
    }));
  } catch {
    return null;
  }
}

// Total count of regulations currently in their comment-period window.
// Separate from getOpenProposals above (which limits to 3 for display).
//
// FIX-1077: this was `count: "planned"`, which returns the planner's row
// estimate rather than a count. The planner has no cross-column statistics
// for `status = 'open_comment'` AND a JSONB-path comparison on
// `metadata->>comment_period_end`, so it multiplies two independent
// selectivity guesses and bottoms out at `Plan Rows: 1` — on BOTH local and
// prod. The card rendered a literal "1" against a true 220 (local) / 314
// (prod). `count: "exact"` measured 96 ms local / 32 ms prod under the same
// filters, comfortably inside the 3 s budget below, so it needs no
// materialization. Note the FIX-206 precedent (cheap `estimated` counts)
// applies to UNFILTERED big-table counts, where the estimate is
// `pg_class.reltuples`; on a filtered count there is no such shortcut.
async function getOpenProposalCount(): Promise<number | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = createAdminClient() as any;
    const now = new Date().toISOString();
    const { count } = await withDbTimeout(
      db
        .from("proposals")
        .select("*", { count: "exact", head: true })
        .eq("status", "open_comment")
        .gt("metadata->>comment_period_end", now) as PromiseLike<{ count: number | null }>,
      3000,
      "dashboard:open-proposal-count",
    );
    return count ?? null;
  } catch {
    return null;
  }
}

// Pre-fetch the same status payload that useDashboardData would otherwise
// pull client-side via /api/claude/status/{core,quality}. Reads from the
// hourly status_snapshot (FIX-297, cadence per FIX-1411) and serves whatever
// row exists, fresh or stale (FIX-1120, below); the age is the client cue's to
// report, on STATUS_SNAPSHOT_AGING_MS / STATUS_SNAPSHOT_STALE_MS. Same source of
// truth the two status routes use, so SSR and the in-hook background refresh
// produce identical shapes.
//
// The platform/usage and platform/anthropic endpoints are NOT prefetched
// here: anthropic hits an external Admin API on every miss (slow + flaky),
// and usage is non-critical for LCP. The hook still pulls them client-side.
async function getInitialStatus(): Promise<StatusData | null> {
  try {
    const db = createAdminClient();

    // FIX-1120: withDbTimeoutValue, not withDbTimeout — readStatusSnapshot is
    // already unwrapped, so the builder wrapper's `{data:null,error}` sentinel
    // came back TRUTHY here and every guard below it read the wrong branch.
    // This page never 500'd on it only because the whole body is inside a
    // try/catch that returns null, which is exactly why it stayed invisible.
    const snapshot = await withDbTimeoutValue(
      readStatusSnapshot(db),
      2000,
      "dashboard:snapshot",
    );

    // FIX-1120: whatever snapshot exists is served, fresh or stale. There is no
    // live recompute on this path any more, and that removal is deliberate:
    //
    //   - The 5 s cap it used to race under could not win. computeStatusPayload
    //     costs 8.9–18.8 s on prod (all ten retained ticks), so the race spent
    //     5 s of blocked SSR to arrive at the stale snapshot it already had.
    //   - Raising the cap instead would mean blocking a PAGE render for ~30 s,
    //     and Vercel bills provisioned fluid-compute memory for the whole time
    //     a function sits on I/O (apps/civitics/CLAUDE.md, the withDbTimeout
    //     rule). That is the cost pattern this app explicitly defends against.
    //   - When there is no snapshot at all, returning null degrades to the
    //     client-fetch render, and /api/claude/status/core — which DOES still
    //     recompute, under a cap above the measured cost — fills the page in.
    //     Same data, same wait, without holding the shell hostage.
    //
    // The staleness itself is not silent: DashboardClient renders the FIX-1094
    // age cue from `fetched_at`.
    if (!snapshot) return null;

    const payload = snapshot.payload;
    const computeMs = snapshot.query_time_ms;
    // FIX-1094: carry the snapshot's own write time separately from `timestamp`
    // so DashboardClient's staleness cue has something real to measure.
    const fetchedAt: string = snapshot.fetched_at;

    return {
      meta: {
        query_time_ms: computeMs,
        timestamp: fetchedAt,
        fetched_at: fetchedAt,
        from_snapshot: true,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      version: payload.version as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      database: payload.database as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pipelines: payload.pipelines as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ai_costs: payload.ai_costs as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      quality: payload.quality as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      self_tests: payload.self_tests as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      activity: payload.activity as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      officials_breakdown: payload.officials_breakdown as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      chord: payload.chord as any,
      // FIX-090 — stat-card sparkline series. `as any` matches the rest of this
      // block; undefined on a pre-FIX-090 snapshot, which the cards handle.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      daily_counts: payload.daily_counts as any,
      // FIX-1308 — the dispatcher tile. Undefined until the first status half
      // after the deploy rolls status_snapshot.payload.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      dispatcher: payload.dispatcher as any,
    };
  } catch {
    return null;
  }
}

type BrowsingFlows = { transitions: PathTransition[] | null; entryPages: EntryPage[] | null };

async function getBrowsingFlows(): Promise<BrowsingFlows> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = createAdminClient() as any;
    const [{ data: tRows }, { data: eRows }] = await Promise.all([
      withDbTimeout(
        db.rpc("get_pv_top_transitions", { lim: 12, min_count: 3, days: 30 }) as PromiseLike<{
          data: { from_page: string; to_page: string; sessions: number | string }[] | null;
        }>,
        3000,
        "dashboard:pv-top-transitions",
      ),
      withDbTimeout(
        db.rpc("get_pv_entry_pages", { lim: 6, days: 30 }) as PromiseLike<{
          data: { page: string; sessions: number | string }[] | null;
        }>,
        3000,
        "dashboard:pv-entry-pages",
      ),
    ]);
    type TRow = { from_page: string; to_page: string; sessions: number | string };
    type ERow = { page: string; sessions: number | string };
    const transitions = tRows?.map((r: TRow): PathTransition => ({
      from_page: r.from_page,
      to_page: r.to_page,
      sessions: Number(r.sessions),
    })) ?? null;
    const entryPages = eRows?.map((r: ERow): EntryPage => ({
      page: r.page,
      sessions: Number(r.sessions),
    })) ?? null;
    return { transitions, entryPages };
  } catch {
    return { transitions: null, entryPages: null };
  }
}

// ── Tab config ────────────────────────────────────────────────────────────────

const DASHBOARD_TABS = [
  { id: "transparency", label: "Transparency", href: "?tab=transparency" },
  { id: "operations",   label: "Operations",   href: "?tab=operations" },
];

// ── Page ─────────────────────────────────────────────────────────────────────

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: { tab?: string };
}) {
  const tab = searchParams?.tab === "operations" ? "operations" : "transparency";
  const isOps = tab === "operations";

  // FIX-347: dashboard is edge-cached for 30 min, so any admin-only content
  // baked into the SSR HTML leaks to anon visitors for the cache lifetime.
  // KillSwitchBanner / ModerationSection / PlatformCostsSection admin
  // surfaces all fetch client-side on mount, gated by /api/admin/me.
  const [openProposals, openProposalCount, browsingFlows, initialStatus] = await Promise.all([
    getOpenProposals(),
    getOpenProposalCount(),
    isOps ? getBrowsingFlows() : Promise.resolve<BrowsingFlows>({ transitions: null, entryPages: null }),
    getInitialStatus(),
  ]);

  return (
    // Terminal Wave 1 (FIX-720): everything below the site masthead is a dark
    // live instrument. The data-theme scope re-binds every semantic token, so
    // bg-paper renders as term-bg and the tokenized @civitics/ui components
    // (FIX-719) go dark without forking. text-ink must be restated here so the
    // inherited body color re-resolves inside the scope.
    <div data-theme="terminal" className="min-h-screen bg-paper text-ink">
      <PageViewTracker entityType="dashboard" />
      <main id="main-content">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <p className="mb-3 flex items-center gap-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.22em] text-amber">
            <span className="h-[7px] w-[7px] animate-pulse rounded-full bg-amber motion-reduce:animate-none" />
            Platform transparency — Live
          </p>
          <PageHeader
            title="Platform Transparency"
            description="Live data on what Civitics tracks, how pipelines are performing, and what the platform costs to run. This page is our receipt."
            breadcrumb={[
              { label: "Civitics", href: "/" },
              { label: "Transparency" },
            ]}
          />

          <div className="mb-6">
            <TabBar tabs={DASHBOARD_TABS} activeTab={tab} />
          </div>

          <KillSwitchBanner />

          <DashboardClient
            openProposals={openProposals}
            openProposalCount={openProposalCount}
            tab={tab}
            initialStatus={initialStatus}
          />

          {/* Transparency-only: Sitemap */}
          {!isOps && (
            <div className="mt-6">
              <SitemapSection />
            </div>
          )}

          {/* Operations-only: Browsing Flows + Moderation */}
          {isOps && (
            <div className="mt-6 space-y-6">
              {(browsingFlows.transitions || browsingFlows.entryPages) && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <BrowsingFlowsSection
                    transitions={browsingFlows.transitions}
                    entryPages={browsingFlows.entryPages}
                  />
                </div>
              )}
              <ModerationSection />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
