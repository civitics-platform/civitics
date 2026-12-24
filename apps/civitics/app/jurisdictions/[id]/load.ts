import { cache } from "react";
import { createClient } from "@supabase/supabase-js";
import { recordDegradedRead } from "@/lib/degraded-render";
import { lookupJurisdictionCache } from "@/lib/jurisdiction-cache";
import { withDbTimeout } from "@/lib/supabase-check";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function anonClient(): any {
  return createClient(
    process.env["NEXT_PUBLIC_SUPABASE_URL"]!,
    process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]!
  );
}

// Plain-node unit tests load a react that has no `cache` (degraded-render.ts).
const perRequest: <F extends (...args: never[]) => unknown>(fn: F) => F =
  typeof cache === "function" ? cache : (fn) => fn;

/**
 * The jurisdiction row and, when it has one, its page payload. Read once a
 * request: the layout asks first (it sends a district to its own page,
 * cc-465), the page asks again and gets the same answer.
 *
 * `jurisdiction` is null when no row has the id, and also when the read that
 * would have said so did not complete; the second is recorded as a degraded
 * read, so `assertRenderNotDegraded()` ends that render.
 */
export const loadJurisdiction = perRequest(async (id: string): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  jurisdiction: any;
}> => {
  const supabase = anonClient();

  // FIX-634: ONE consolidating RPC replaces the ~11-query request-path fan-out
  // (parent, boundary, children, institutions, officials, proposals, meetings,
  // initiatives, activity, + two spending queries). The 2026-06-21 incident was
  // a crawl across hundreds of unique ids — every hit a full cache-miss render
  // firing ~37 Supabase calls, which blew past the connection pool (522 → 504s).
  // One call = one connection. Each section of the page mirrors the exact shape
  // the old per-section queries returned, so its .map() shaping is unchanged.
  //
  // FIX-683 (item 4): the empty district/county leaves (~10k, not in
  // jurisdiction_page_cache) were the ones a crawl hammered, and on a cache miss
  // get_jurisdiction_page falls back to _live — which still fires the expensive
  // boundary PostGIS/geometry read. We now read the cache table BY PK directly:
  //   * member with cached payload → render from it (skips the RPC wrapper).
  //   * empty leaf (definite miss)  → leave payload null → the base-row shell
  //     renders WITHOUT ever cold-reading the geometry.
  //   * cache lookup degraded       → fall back to the RPC wrapper (handles a
  //     cold cache + _live), preserving correctness on a hiccup.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let payload: any = null;
  const lookup = await lookupJurisdictionCache(supabase, id, true);
  if (lookup.payload) {
    payload = lookup.payload;
  } else if (lookup.isMember === null) {
    const { data } = await withDbTimeout(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase.rpc("get_jurisdiction_page", { p_id: id }) as PromiseLike<{ data: any }>,
      3000,
      "jurisdiction:page-rpc",
    );
    payload = data ?? null;
  }
  // else: empty leaf → payload stays null → the base-row shell renders.

  // Safe fallback: a DB hiccup must not 500 the page. If the RPC errored, still
  // resolve the base jurisdiction row so the shell renders (sections empty);
  // the page is a 404 only when the jurisdiction genuinely doesn't exist.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let jurisdiction: any = payload?.jurisdiction ?? null;
  if (!jurisdiction) {
    const { data: base, error } = await withDbTimeout(
      supabase
        .from("jurisdictions")
        .select("id, name, short_name, type, parent_id, population, timezone, fips_code, is_synthetic")
        .eq("id", id)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .maybeSingle() as PromiseLike<{ data: any; error: { message: string } | null }>,
      3000,
      "jurisdiction:base-fallback",
    );
    // This read decides a 404, so any failure of it counts, not a timeout alone.
    if (error) recordDegradedRead("jurisdiction:base-fallback", error.message);
    jurisdiction = base ?? null;
  }
  return { payload, jurisdiction };
});
