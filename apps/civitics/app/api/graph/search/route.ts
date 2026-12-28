import { createAdminClient, noStoreFetch, fetchIndustryTagsByEntityId, withoutWithheldEdges } from "@civitics/db";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import { supabaseUnavailable, unavailableResponse, withDbTimeout } from "@/lib/supabase-check";
import { MERGE_SHELL_FILTERS, pickerPersons, pickerSubtitle, type PickerOfficial } from "@/lib/graph-picker";
import { groupPersonRows } from "@/lib/person-records";
import { quotedFilterValue } from "@/lib/search/postgrest-filter";
import { shownOfficials } from "@/lib/council-member";

export const dynamic = "force-dynamic";

interface SearchRow {
  id: string;
  label: string;
  entity_type: string;
  subtitle: string | null;
  party: string | null;
}

/**
 * FIX-1488 (cc-393, D6b) — official id → person id for the matched records:
 * one read, bounded by the officials read's 20. Empty on a failed read, so the
 * subtitles and the order are the route's own, as before.
 */
async function readPersonOfOfficial(
  supabase: ReturnType<typeof createAdminClient>,
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  // official_person_links is not in database.ts (FIX-1488's types are spliced, not regenerated).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  type LinkRow = { official_id: unknown; person_id: unknown };
  const { data, error } = await withDbTimeout(
    // .in() bounded: ids is the officials read's rows, `.limit(20)` — FIX-902
    sb.from("official_person_links").select("official_id, person_id").in("official_id", ids) as PromiseLike<{
      data: LinkRow[] | null;
      error: { message: string } | null;
    }>,
    5000,
    "graph-search:person-links",
  );
  if (error) {
    console.error(`[graph-search:person-links] read failed — records ungrouped: ${error.message}`);
    return out;
  }
  for (const r of data ?? []) {
    if (typeof r.official_id === "string" && typeof r.person_id === "string") out.set(r.official_id, r.person_id);
  }
  return out;
}

export async function GET(req: Request) {
  if (supabaseUnavailable()) return unavailableResponse();
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return withPublicCdnCache(Response.json([]));

  const supabase = createAdminClient({ fetch: noStoreFetch });

  // search_graph_entities RPC was retired in the shadow→public promotion.
  // Direct ILIKE queries across the four entity tables; results merged below.
  const like = `%${q}%`;
  const [officialsRes, agenciesRes, financialRes, proposalsRes] = await Promise.all([
    withDbTimeout(
      // FIX-1488 (D6a): a merge shell leaves the read — FIX-939's test, the
      // one the index rebuild uses. D6b: tier, is_active, term_start and the
      // cycle name a linked record and order a person's rows (G3).
      // cc-512: nor is anybody named who never sat on a council.
      shownOfficials(MERGE_SHELL_FILTERS.reduce(
        (q, [column, operator, value]) => q.filter(column, operator, value),
        supabase
          .from("officials")
          .select("id, full_name, role_title, party, tier, is_active, term_start, cycle:metadata->>cycle")
          .ilike("full_name", like),
      )).limit(20),
    ),
    withDbTimeout(
      supabase
        .from("agencies")
        .select("id, name, acronym, agency_type")
        // cc-404 — quoted: a comma in q broke the or() (PostgREST 400, the
        // agencies dropped from the answer in silence).
        .or(`name.ilike.${quotedFilterValue(like)},acronym.ilike.${quotedFilterValue(like)}`)
        .limit(20),
    ),
    withDbTimeout(
      supabase
        .from("financial_entities")
        // FIX-503: scope to non-individuals so the partial display_name trgm
        // index serves this ILIKE instead of a seq scan (prod cost 219k→27).
        .select("id, display_name, entity_type")
        .neq("entity_type", "individual")
        .ilike("display_name", like)
        .limit(20),
    ),
    withDbTimeout(
      supabase
        .from("proposals")
        .select("id, title, type")
        .ilike("title", like)
        .limit(20),
    ),
  ]);

  type OfficialRow = PickerOfficial & { full_name: string; party: string | null };
  type AgencyRow = { id: string; name: string; acronym: string | null; agency_type: string | null };
  type FinancialRow = { id: string; display_name: string; entity_type: string | null };
  type ProposalRow = { id: string; title: string; type: string | null };

  const officialRows = ((officialsRes as { data: OfficialRow[] | null }).data ?? []);
  const financialRows = ((financialRes as { data: FinancialRow[] | null }).data ?? []);
  const [industryByEntityId, personOfOfficial] = await Promise.all([
    fetchIndustryTagsByEntityId(
      supabase,
      financialRows.map((f) => f.id),
    ),
    readPersonOfOfficial(supabase, officialRows.map((o) => o.id)),
  ]);
  const persons = pickerPersons(officialRows, personOfOfficial);

  const rows: SearchRow[] = [];
  for (const o of officialRows) {
    rows.push({
      id: o.id,
      label: o.full_name,
      entity_type: "official",
      subtitle: pickerSubtitle(o, persons.has(o.id)),
      party: o.party,
    });
  }
  for (const a of ((agenciesRes as { data: AgencyRow[] | null }).data ?? [])) {
    rows.push({
      id: a.id,
      label: a.acronym ? `${a.acronym} — ${a.name}` : a.name,
      entity_type: "agency",
      subtitle: a.agency_type,
      party: null,
    });
  }
  for (const f of financialRows) {
    rows.push({
      id: f.id,
      label: f.display_name,
      entity_type: "financial_entity",
      subtitle: industryByEntityId.get(f.id)?.display_label ?? f.entity_type,
      party: null,
    });
  }
  for (const p of ((proposalsRes as { data: ProposalRow[] | null }).data ?? [])) {
    rows.push({ id: p.id, label: p.title, entity_type: "proposal", subtitle: p.type, party: null });
  }

  // Attach connection counts for all result entities
  // .in() bounded: rows is the union of four search reads at `.limit(20)` each,
  // max 80 — feeds the two count reads below and the officials read after them
  // — FIX-902
  const allIds = rows.map((r) => r.id);
  if (allIds.length === 0) return withPublicCdnCache(Response.json([]));

  // withheld-edges (c): ids only, but they become connectionCount and the sort,
  // so a withheld edge alone would make an official look connected — cut applied.
  const [fromRes, toRes] = await Promise.all([
    withoutWithheldEdges(supabase.from("entity_connections").select("from_id")).in("from_id", allIds),
    withoutWithheldEdges(supabase.from("entity_connections").select("to_id")).in("to_id", allIds),
  ]);

  const countMap = new Map<string, number>();
  for (const r of fromRes.data ?? []) countMap.set(r.from_id, (countMap.get(r.from_id) ?? 0) + 1);
  for (const r of toRes.data ?? []) countMap.set(r.to_id, (countMap.get(r.to_id) ?? 0) + 1);

  // Identify federal officials (have a congress_gov source ID) so they rank
  // above state legislators regardless of alphabetical order.
  const officialIds = rows.filter((r) => r.entity_type === "official").map((r) => r.id);
  const federalIds = new Set<string>();
  if (officialIds.length > 0) {
    const { data: offData } = await supabase
      .from("officials")
      .select("id, source_ids")
      .in("id", officialIds);
    for (const o of (offData ?? []) as { id: string; source_ids: Record<string, string> | null }[]) {
      if (o.source_ids?.["congress_gov"]) federalIds.add(o.id);
    }
  }

  const qLower = q.toLowerCase();

  const results = rows
    .map((r) => ({
      id: r.id,
      label: r.label,
      type: r.entity_type as "official" | "agency" | "proposal" | "financial_entity",
      subtitle: r.subtitle ?? undefined,
      party: r.party ?? undefined,
      connectionCount: countMap.get(r.id) ?? 0,
    }))
    .sort((a, b) => {
      const priority = (r: (typeof results)[0]): number => {
        const name = r.label.toLowerCase();
        if (name === qLower) return 0;
        const lastName = (r.label.split(" ").pop() ?? "").toLowerCase();
        if (lastName === qLower) return 1;
        if (name.startsWith(qLower)) return 2;
        const isFederal = r.type === "official" && federalIds.has(r.id);
        if (isFederal && r.connectionCount > 0) return 3;
        if (isFederal) return 4;
        if (r.connectionCount > 0) return 5;
        return 6;
      };
      const pa = priority(a);
      const pb = priority(b);
      if (pa !== pb) return pa - pb;
      if (b.connectionCount !== a.connectionCount) return b.connectionCount - a.connectionCount;
      return a.label.localeCompare(b.label);
    });

  // FIX-1488 (D6c, R6a): a person's rows sit together at the best-ranked one's
  // place, in G3's order. No row is added and none is merged: a node is a record.
  const grouped = groupPersonRows(results, (r) => (r.type === "official" ? persons.get(r.id) ?? null : null));

  return withPublicCdnCache(Response.json(grouped));
}
