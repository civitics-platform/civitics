/**
 * The org chart's tree: /api/graph/hierarchy, drawn on /agencies and in the
 * graph's Hierarchy view (FIX-1560, cc-498).
 *
 * THE MONEY COMES FROM A ROLLUP. The route used to ask for every contract row
 * of up to 200 agencies in one request. PostgREST answers with 1,000 rows at
 * most and no error, so two agencies had money and Defense had none.
 *
 * It is read through chord_contract_flows(), not from the table: that function
 * returns contract_agency_sector_rollup as ONE jsonb. The table holds more than
 * 1,000 rows itself (1,136 on the clone, 2026-12-26), so a plain select of it is
 * cut the same way.
 */

export interface HierarchyNode {
  id: string;
  name: string;
  acronym: string | null;
  agency_type: string;
  /** Contract cents on record for this agency alone. The UI may roll children up. */
  budget_cents: number;
  award_count: number;
  /** Direct child agencies (parent_agency_id = this.id). */
  children: HierarchyNode[];
}

export interface HierarchyBody {
  tree: HierarchyNode | null;
  total_budget_cents: number;
  /** When the rollup behind the amounts was last rebuilt; null when no amount was read. */
  spending_refreshed_at: string | null;
}

interface AgencyRow {
  id: string;
  parent_agency_id: string | null;
  name: string;
  short_name: string | null;
  acronym: string | null;
  agency_type: string;
}

interface FlowRow {
  agency_id: string;
  total_cents: number | string | null;
  award_count: number | string | null;
}

export type HierarchyResult =
  | { ok: false; error: string }
  /** `amounts` false: the money read failed. The tree is whole, with no amount in it. */
  | { ok: true; amounts: boolean; body: HierarchyBody };

const largestFirst = (x: HierarchyNode, y: HierarchyNode) =>
  y.budget_cents - x.budget_cents || x.name.localeCompare(y.name);

function sortChildren(node: HierarchyNode): void {
  node.children.sort(largestFirst);
  for (const child of node.children) sortChildren(child);
}

export async function loadAgencyHierarchy(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  { agencyType, root }: { agencyType: string; root: string | null },
): Promise<HierarchyResult> {
  const [agencyRes, flowRes, stampRes] = await Promise.all([
    // Federal departments fit in well under the 1k row limit.
    supabase
      .from("agencies")
      .select("id, parent_agency_id, name, short_name, acronym, agency_type")
      .eq("agency_type", agencyType)
      .eq("is_active", true)
      .order("name")
      .limit(1000),
    supabase.rpc("chord_contract_flows"),
    supabase
      .from("contract_agency_sector_rollup")
      .select("updated_at")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (agencyRes.error) return { ok: false, error: agencyRes.error.message };
  const agencies = (agencyRes.data ?? []) as AgencyRow[];

  const amounts = !flowRes.error && Array.isArray(flowRes.data);
  if (!amounts) {
    console.error("[graph/hierarchy] contract totals:", flowRes.error?.message ?? "not an array");
  }
  if (stampRes.error) console.error("[graph/hierarchy] rollup date:", stampRes.error.message);

  const spend = new Map<string, { cents: number; awards: number }>();
  for (const row of (amounts ? flowRes.data : []) as FlowRow[]) {
    const cur = spend.get(row.agency_id) ?? { cents: 0, awards: 0 };
    cur.cents += Number(row.total_cents) || 0;
    cur.awards += Number(row.award_count) || 0;
    spend.set(row.agency_id, cur);
  }

  const nodes = new Map<string, HierarchyNode>();
  let total = 0;
  for (const a of agencies) {
    const s = spend.get(a.id) ?? { cents: 0, awards: 0 };
    total += s.cents;
    nodes.set(a.id, {
      id: a.id,
      name: a.short_name ?? a.name,
      acronym: a.acronym,
      agency_type: a.agency_type,
      budget_cents: s.cents,
      award_count: s.awards,
      children: [],
    });
  }

  const roots: HierarchyNode[] = [];
  for (const a of agencies) {
    const node = nodes.get(a.id)!;
    const parent = a.parent_agency_id ? nodes.get(a.parent_agency_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  let tree: HierarchyNode | null = null;
  if (root) {
    tree = nodes.get(root) ?? null;
  } else if (agencies.length > 0) {
    // Synthetic root grouping all top-level agencies together.
    tree = {
      id: "root",
      name: agencyType === "federal" ? "Federal Government" : agencyType,
      acronym: null,
      agency_type: agencyType,
      budget_cents: 0,
      award_count: 0,
      children: roots,
    };
  }
  if (tree) sortChildren(tree);

  return {
    ok: true,
    amounts,
    body: {
      tree,
      total_budget_cents: tree ? total : 0,
      spending_refreshed_at: amounts ? ((stampRes.data?.updated_at as string | undefined) ?? null) : null,
    },
  };
}
