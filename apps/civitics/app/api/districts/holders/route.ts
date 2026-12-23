/**
 * GET /api/districts/holders?id=<jurisdiction uuid>  (cc-411, design P9)
 *
 * Who holds a place drawn on /districts: a congressional district's sitting
 * Representative, a state or legislative district's members, a state's two
 * Senators, DC's or a territory's delegate; a county holds no seat. The plan
 * per row is src/lib/district-maps/holders.ts, and the reads behind it are
 * src/lib/district-maps/read-holders.ts, which the district page calls too.
 *
 *   200 {id, name, kind, holders: [{id, full_name, role_title, party}]}
 *   400 a malformed id · 404 no such row · 500 a failed read
 *
 * PUBLIC, CDN-CACHED: createPublicClient, no cookie, no viewer state, so the
 * answer is the same for everyone and the 200 (GET only) carries the hot
 * policy, set here (src/lib/cdn-cache.ts, FIX-796). noStore() keeps Next's
 * Data Cache out of it: supabase-js sends an Authorization header, and a GET
 * handler's reads are otherwise held for a year (FIX-1214's mechanism,
 * scripts/lib/no-store-routes.mjs) — the edge's five minutes is the only hold.
 */

import { NextRequest, NextResponse } from "next/server";
import { unstable_noStore as noStore } from "next/cache";
import { createPublicClient } from "@civitics/db";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import type { Holder, HoldersPayload } from "@/lib/district-maps/holders";
import { readHolders, type HolderSourceRow } from "@/lib/district-maps/read-holders";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = HolderSourceRow & { name: string | null };

function toHolder(r: { id: string; full_name: string; role_title: string | null; party: string | null }): Holder {
  return { id: r.id, full_name: r.full_name, role_title: r.role_title, party: r.party };
}

function failed(what: string): NextResponse {
  return NextResponse.json({ error: `Failed to read ${what}` }, { status: 500 });
}

export async function GET(request: NextRequest) {
  noStore();
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "id must be a jurisdiction uuid" }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = createPublicClient();

  const { data: row, error } = await db
    .from("jurisdictions")
    .select("id, type, name, short_name, census_geoid, parent_id, metadata")
    .eq("id", id)
    .maybeSingle();
  if (error) return failed("the jurisdiction");
  if (!row) return NextResponse.json({ error: "No such jurisdiction" }, { status: 404 });
  const j = row as Row;

  const read = await readHolders(db, j);
  if (read.failed !== null) return failed(read.failed);

  const body: HoldersPayload = { id: j.id, name: j.name, kind: read.kind, holders: read.holders.map(toHolder) };
  return withPublicCdnCache(NextResponse.json(body), 300, 600);
}
