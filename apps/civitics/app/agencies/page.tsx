export const dynamic = "force-dynamic";
// The edge holds this page for everyone, so it is read as nobody (FIX-1583). Without
// the next line Next would keep these reads for a year: no cookies() call tells it not to.
export const fetchCache = "force-no-store";

// TODO: deprecate post Stage 3 — see FIX-418. Stage 3 collapses agencies
// into governing_bodies; the institutions index page replaces this one.

import { createPublicClient, agencyFullName } from "@civitics/db";
import { assertListLoaded, ownList } from "@/lib/degraded-render";
import { extra } from "@/lib/extra";
import { withDbTimeout } from "@/lib/supabase-check";
import { HandOver } from "../components/HandOver";
import { Late } from "../components/Late";
import { AgenciesList } from "./components/AgenciesList";
import { AgencyActivityChart } from "./components/AgencyActivityChart";
import { GroupBuilderWidget } from "./components/GroupBuilderWidget";
import { HierarchyEmbed } from "./components/HierarchyEmbed";
import { PageViewTracker } from "../components/PageViewTracker";
import { PageHeader } from "@civitics/ui";

export const metadata = { title: "Agencies" };

export type AgencyRow = {
  id: string;
  name: string;
  short_name: string | null;
  acronym: string | null;
  agency_type: string;
  website_url: string | null;
  description: string | null;
  totalProposals: number;
  openProposals: number;
  is_synthetic?: boolean;
};

/** One of this page's. It has no counts while they are not here: not yet, or not read. */
export type ListedAgency = Omit<AgencyRow, "totalProposals" | "openProposals"> & Partial<Pick<AgencyRow, "totalProposals" | "openProposals">>;

/** An agency's proposals, by its acronym, or its name when it has none. */
export type AgencyCounts = Record<string, { total: number; open: number }>;

/**
 * FIX-330 — homepage_agency_counts_mv, refreshed nightly, under 1 s; the FIX-303
 * RPC it stands for when it gives nothing (a fresh database, or a truncated one),
 * under 5 s. null when neither was read.
 */
async function readCounts(supabase: ReturnType<typeof createPublicClient>): Promise<AgencyCounts | null> {
  type Counts = { data: { agency_id: string; total: number | string; open: number | string }[] | null; error: { message: string } | null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sbAny = supabase as any;
  const mv = await withDbTimeout<Counts>(
    // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
    sbAny.from("homepage_agency_counts_mv").select("agency_id,total,open"),
    1000,
    "agencies:counts",
  );
  if (mv.error) console.error("agency counts MV read error:", mv.error.message);
  let rows = mv.data ?? [];
  if (rows.length === 0) {
    const rpc = await withDbTimeout<Counts>(
      // db-timeout-exempt: already wrapped — generic-typed withDbTimeout<…>( form the lexical guard's regex misses
      sbAny.rpc("get_proposal_counts_by_agency"),
      5000,
      "agencies:counts-rpc",
    );
    if (rpc.error || !rpc.data) {
      console.error("agency counts RPC error:", rpc.error?.message);
      return null;
    }
    rows = rpc.data;
  }
  return Object.fromEntries(rows.map((r) => [r.agency_id, { total: Number(r.total), open: Number(r.open) }]));
}

export default async function AgenciesPage() {
  const supabase = createPublicClient();

  // Beside the list, which the page does not keep waiting for them (cc-513).
  const countsRead = extra("agencies:counts", readCounts(supabase));

  const list = ownList("agencies:list", await withDbTimeout(
    supabase
      .from("agencies")
      .select("id, name, short_name, acronym, agency_type, website_url, description, is_synthetic, featured:metadata->>featured", { count: "exact" })
      .eq("is_active", true)
      .order("name")
      .limit(200),
    3000,
    "agencies:list",
  ));
  // FIX-1575: a list that did not load is a 500, never "0 total". The first byte
  // leaves after this, and carries the status.
  assertListLoaded(list.lost);

  const agencies: ListedAgency[] = list.rows.map((agency) => ({
    id: agency.id,
    name: agencyFullName(agency.acronym) ?? agency.name,
    short_name: agency.short_name ?? null,
    acronym: agency.acronym ?? null,
    agency_type: agency.agency_type,
    website_url: agency.website_url ?? null,
    description: agency.description ?? null,
    is_synthetic: agency.is_synthetic ?? false,
  }));
  const featured = list.rows.find((r) => r.featured === "true");

  const chartRows = (counts: AgencyCounts) => agencies
    .map((a) => ({ name: a.name, acronym: a.acronym, count: counts[a.acronym ?? a.name]?.total ?? 0 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  return (
    <div className="min-h-screen bg-paper-2">
      <PageViewTracker entityType="agency_list" />
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <PageHeader
          title="Agencies"
          description="Federal agencies, their active rulemaking, and open comment periods."
          breadcrumb={[
            { label: "Civitics", href: "/" },
            { label: "Agencies" },
          ]}
        />
        <HierarchyEmbed />
        <div className="grid gap-6 lg:grid-cols-[1fr,260px]">
          {/* Twelve bars, and the margin under them. */}
          <Late read={countsRead} room="27.125rem">{(counts) => <AgencyActivityChart rows={chartRows(counts)} />}</Late>
          <GroupBuilderWidget />
        </div>
      </div>
      <AgenciesList
        agencies={agencies}
        total={list.total ?? agencies.length}
        featuredId={featured?.id}
        late={<Late read={countsRead}>{(counts) => <HandOver name="counts" value={counts} />}</Late>}
      />
    </div>
  );
}
