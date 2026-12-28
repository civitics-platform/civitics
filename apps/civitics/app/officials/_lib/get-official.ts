import { cache } from "react";
import { createPublicClient, fetchAttributionForEntity, type AttributionShape } from "@civitics/db";
import { COUNCIL_MEMBER_COLUMN, shownOfficial } from "@/lib/council-member";
import { RECORD_ENDS_COLUMN } from "@/lib/record-ends";
import { withDbTimeout } from "@/lib/supabase-check";

// React.cache() dedupes within a single request. generateMetadata() and the
// page component both fetch the official row; without this wrapper, that's
// two identical Supabase round-trips per page render. Keep the column list
// the union of what either caller needs so the cache hit is always a hit.
//
// Uses createPublicClient (publishable key, RLS-respecting anon role) instead
// of createAdminClient. The data is already public-readable per RLS, and
// createAdminClient would force the page off real ISR — its secret key
// isn't available at build time, so any page calling it must be
// force-dynamic. The whole point of FIX-203 is to let these pages cache.

export type CachedOfficial = {
  id: string;
  full_name: string;
  first_name: string | null;
  last_name: string | null;
  role_title: string;
  party: string | null;
  photo_url: string | null;
  email: string | null;
  website_url: string | null;
  phone: string | null;
  district_name: string | null;
  term_start: string | null;
  term_end: string | null;
  is_active: boolean;
  tier: string | null;
  // SF-P2 (FIX-599): the official's own synthetic flag (entity marker).
  is_synthetic: boolean;
  // cc-414: the member's bioguide (source_ids->>congress_gov) — who gets the
  // Bills tab, and the Congress.gov link in it. A column of this read, not a read.
  congress_gov: string | null;
  // cc-496: whose money the FEC does not cover, by the row's source (state-office-money.ts).
  record_source: string | null;
  openstates_id: string | null;
  // cc-512: a serving federal judge's page is indexed (holdsIndexedOffice).
  fjc_nid: string | null;
  // cc-512: the day the city's record of this person ends (record-ends.ts).
  record_ends: string | null;
  jurisdiction_id: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  jurisdictions: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  governing_bodies: any;
  attribution: AttributionShape;
};

export const getCachedOfficial = cache(
  async (id: string): Promise<CachedOfficial | null> => {
    const supabase = createPublicClient();
    const { data, error } = await withDbTimeout(
      supabase
        .from("officials")
        .select(
          `id, full_name, first_name, last_name, role_title, party, photo_url, email, website_url, phone, district_name, term_start, term_end, is_active, tier, is_synthetic, congress_gov:source_ids->>congress_gov, record_source:metadata->>source, openstates_id:source_ids->>openstates_id, fjc_nid:source_ids->>fjc_nid, jurisdiction_id, jurisdictions!jurisdiction_id(name, is_synthetic), governing_bodies!governing_body_id(id, name, short_name), ${COUNCIL_MEMBER_COLUMN}, ${RECORD_ENDS_COLUMN}`
        )
        .eq("id", id)
        .single(),
      3000,
      "officials:cached-official"
    );
    // Surface the PostgREST error before 404ing. A swallowed error here (a broken
    // embed join, an RLS regression, or a .single() PGRST116 on >1 matched rows)
    // is indistinguishable from a genuinely-missing row once we just `return null`,
    // which is how FIX-412's municipal-official 404s went undiagnosed for so long.
    // (Same swallowed-error lesson as FIX-394.) PGRST116 = "no rows" is the normal
    // not-found case and isn't worth logging.
    if (error && error.code !== "PGRST116") {
      console.error(`[getCachedOfficial] PostgREST error for official ${id}:`, error);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = shownOfficial(data as any);
    if (!row) return null;
    const attribution = await fetchAttributionForEntity(supabase, "official", id);
    return { ...(row as Omit<CachedOfficial, "attribution">), attribution };
  }
);
