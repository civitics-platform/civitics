import { NextResponse } from "next/server";
import { unstable_noStore as noStore } from "next/cache";
import { createPublicClient } from "@civitics/db";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import { supabaseUnavailable, unavailableResponse, withDbTimeout } from "@/lib/supabase-check";
import { parseVotesQuery } from "@/lib/official-votes";

export const dynamic = "force-dynamic";

// FIX-1482 (cc-355) — GET /api/officials/[id]/votes: one bounded page of an
// official's voting record, for the officials page's Votes tab ("Load more"
// past the page's own 100, every filter, and the span the controls are built
// from). public.official_votes_page bounds each call in its own body: 50 votes
// read, or under a filter at most 500 examined and 50 returned.
//
//   ?after=<cursor>   the key of the last vote the previous call examined
//   ?congress=<n>     1–999: a voted_at range, Jan 3 to Jan 3
//   ?cast=yea|nay|present|not_voting
//   ?kind=final|advance|other
//   ?chamber=House|Senate
//   ?span=1           also the oldest and newest vote's date and chamber
//
// Anything else — an unknown, repeated or malformed parameter, an id that is
// not a uuid — is a 400 before any database call (parseVotesQuery), which also
// means a cache-busting parameter cannot reach the database.
//
// PUBLIC, CDN-CACHED: the answer is the same for every visitor, built on
// createPublicClient (anon) — withPublicCdnCache on the 200 only, as the graph
// connections route does (FIX-796). Rate bucket: middleware's "graph" (60/min
// per client, FIX-1482's line in getRateLimitBucket).
//
// noStore(): Next 14 would otherwise answer the RPC (a POST from a GET handler)
// from its Data Cache for a year, keyed on the body — the FIX-1208 mechanism,
// which check:no-store-routes guards for the admin client only.
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const parsed = parseVotesQuery(params.id, new URL(request.url).searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  if (supabaseUnavailable()) return unavailableResponse();
  noStore();

  const q = parsed.query;
  const args: {
    p_official_id: string;
    p_after?: string;
    p_congress?: number;
    p_cast?: string;
    p_kind?: string;
    p_chamber?: string;
    p_span?: boolean;
  } = { p_official_id: q.id };
  if (q.after) args.p_after = q.after;
  if (q.congress !== null) args.p_congress = q.congress;
  if (q.cast) args.p_cast = q.cast;
  if (q.kind) args.p_kind = q.kind;
  if (q.chamber) args.p_chamber = q.chamber;
  if (q.span) args.p_span = true;

  const supabase = createPublicClient();
  const { data, error } = await withDbTimeout(
    supabase.rpc("official_votes_page", args),
    5000,
    "officials:votes-page",
  );
  if (error || data === null || typeof data !== "object") {
    console.error(
      `[officials:votes-page] official_votes_page FAILED for official_id=${q.id} ` +
        `code=${(error as { code?: unknown } | null)?.code ?? "(none)"} message=${error?.message ?? "no data"}`,
    );
    return NextResponse.json({ error: "Could not read this official's votes" }, { status: 503 });
  }
  return withPublicCdnCache(NextResponse.json(data));
}
