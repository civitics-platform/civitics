import { NextResponse } from "next/server";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import type { NextRequest } from "next/server";
import { createAdminClient, noStoreFetch } from "@civitics/db";
import { supabaseUnavailable, unavailableResponse } from "@/lib/supabase-check";
import { loadAgencyHierarchy } from "@/lib/agency-hierarchy";

export const dynamic = "force-dynamic";

/** The agency tree, each node with its contract dollars on record: see @/lib/agency-hierarchy. */
export async function GET(req: NextRequest) {
  if (supabaseUnavailable()) return unavailableResponse();

  const { searchParams } = new URL(req.url);
  const result = await loadAgencyHierarchy(createAdminClient({ fetch: noStoreFetch }), {
    agencyType: searchParams.get("agencyType") ?? "federal",
    root: searchParams.get("root"),
  });

  if (!result.ok) {
    console.error("[graph/hierarchy] agency fetch:", result.error);
    return NextResponse.json({ error: result.error }, { status: 500 });
  }
  // The tree without its amounts is worth drawing and never worth caching.
  if (!result.amounts) {
    return NextResponse.json(result.body, { headers: { "Cache-Control": "no-store" } });
  }
  return withPublicCdnCache(
    NextResponse.json(result.body, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400" },
    }),
  );
}
