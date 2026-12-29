/**
 * FIX-1584 (cc-519): /dashboard is held for half an hour, so a part of it that was
 * not read is left out, and "none" or a zero is a read's own. The page, compiled and
 * rendered (render-tsx.ts) over a stubbed API under the real client.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsx, settle } from "./render-tsx";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["SUPABASE_SECRET_KEY"] = "test-key";
process.env["NEXT_RUNTIME"] = "nodejs";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type Answer = { status?: number; body: unknown; count?: number };
const LATE: Answer = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
const NONE: Answer = { body: [], count: 0 };
const LOADED: Record<string, Answer> = {
  open: { body: [{ id: "p1", title: "The open rule", metadata: { agency_id: "EPA", comment_period_end: "2099-01-05T00:00:00Z" } }] },
  count: { body: null, count: 314 },
  get_pv_top_transitions: { body: [{ from_page: "/", to_page: "/officials", sessions: 12 }] },
  get_pv_entry_pages: { body: [{ page: "/proposals", sessions: 9 }] },
};

const nothing = () => null;
/** What the hourly snapshot holds; null when it was not read. */
let snapshot: unknown = null;
/** A component of the design system, as the words it is given. */
const words = (...props: string[]) => function Words(p: Record<string, unknown>) {
  return createElement(Fragment, null, " ", ...props.map((k) => createElement(Fragment, { key: k }, p[k] as ReactNode, " ")));
};
const UI: Record<string, unknown> = {
  PageHeader: words("title"), TabBar: nothing, StatsRow: words("children"), StatCard: words("label", "value"), SectionCard: words("children"), SectionHeader: words("title"),
  EmptyState: words("title"), CommentPeriodCard: words("title"), formatNumber: String, formatRelativeTime: String,
};
const STAND: Record<string, unknown> = {
  "@civitics/ui": new Proxy(UI, { get: (t, k) => t[k as string] ?? nothing }),
  "@civitics/graph": { Icon: nothing },
  "next/dynamic": { __esModule: true, default: () => nothing },
  "lucide-react": new Proxy({}, { get: () => nothing }),
  "@/lib/use-is-admin": { useIsAdmin: () => false },
  "../components/PageViewTracker": { PageViewTracker: nothing },
  "../api/claude/status/_lib/status-snapshot": { readStatusSnapshot: async () => snapshot },
  "./KillSwitchBanner": { KillSwitchBanner: nothing }, "./SitemapSection": { SitemapSection: nothing }, "./ModerationSection": { ModerationSection: nothing },
};

async function visit(tab: string, over: Record<string, Answer> = {}): Promise<string> {
  console.error = nothing;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const table = new URL(String(input instanceof Request ? input.url : input)).pathname.split("/").pop()!;
    const label = table !== "proposals" ? table : init?.method === "HEAD" ? "count" : "open";
    const a = over[label] ?? LOADED[label] ?? assert.fail(`not stubbed: ${table}`);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (a.count !== undefined) headers["content-range"] = `*/${a.count}`;
    return new Response(init?.method === "HEAD" ? null : JSON.stringify(a.body), { status: a.status ?? 200, headers });
  }) as typeof fetch;
  const Page = loadTsx("dashboard/page.tsx", STAND)["default"] as (p: unknown) => Promise<ReactNode>;
  const html = renderToStaticMarkup(createElement("div", null, await settle(await Page({ searchParams: { tab } }), true)));
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("the open comment periods and their count: there when they were read, none and 0 when there are none, and absent when they were not read", async () => {
  assert.match(await visit("transparency"), /Open Proposals 314 .*Open Comment Periods .*The open rule/);
  assert.match(await visit("transparency", { open: NONE, count: NONE }), /Open Proposals 0 .*Open Comment Periods .*No comment periods currently open/);
  const lost = await visit("transparency", { open: LATE });
  assert.match(lost, /Open Proposals 314/);
  assert.doesNotMatch(lost, /Open Comment Periods|No comment periods/);
  const uncounted = await visit("transparency", { count: LATE });
  assert.match(uncounted, /Votes .*The open rule/);
  assert.doesNotMatch(uncounted, /Open Proposals/);
});

test("how people explore the site: each half by its own read, and nothing of it when neither came", async () => {
  const [whole, none] = [await visit("operations"), await visit("operations", { get_pv_top_transitions: NONE, get_pv_entry_pages: NONE })];
  assert.match(whole, /How People Explore .*Where visitors start .*9 sessions .*Common next steps .*12/);
  assert.match(none, /No entry-page data yet .*Not enough data yet/);
  const half = await visit("operations", { get_pv_top_transitions: LATE });
  assert.match(half, /Where visitors start .*9 sessions/);
  assert.doesNotMatch(half, /Common next steps|Not enough data/);
  assert.doesNotMatch(await visit("operations", { get_pv_top_transitions: LATE, get_pv_entry_pages: LATE }), /How People Explore|data yet/);
});

test("the site's page views: none and 0 are the snapshot's own, and the part is absent while it is not read", async () => {
  const activity = (top_pages: unknown[], page_views: number) => ({ fetched_at: "2026-01-05T00:00:00Z", query_time_ms: 1, payload: { activity: { top_pages, page_views, lookback_days: 7 }, self_tests: [], pipelines: { partial: true }, quality: { partial: true }, database: { partial: true }, ai_costs: { partial: true } } });
  try {
    assert.doesNotMatch(await visit("operations"), /Site Activity|No activity data/);
    snapshot = activity([], 0);
    assert.match(await visit("operations"), /Site Activity .*No activity data/);
    snapshot = activity([{ path: "/proposals", views: 41 }], 41);
    assert.match(await visit("operations"), /Site Activity .*41 views/);
  } finally {
    snapshot = null;
  }
});
