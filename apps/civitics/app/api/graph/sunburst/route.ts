import { NextResponse } from "next/server";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import type { NextRequest } from "next/server";
import { createAdminClient, noStoreFetch, fetchIndustryTagsByEntityId, withoutWithheldEdges } from "@civitics/db";
import { supabaseUnavailable, unavailableResponse, withDbTimeout } from "@/lib/supabase-check";
import type { GroupFilter } from "@civitics/graph";
import { fetchChunkedByIds, ID_CHUNK_SIZE } from "@/lib/paginate";
import { COUNCIL_MEMBER_COLUMN, markedOfficialIds, shownOfficials } from "@/lib/council-member";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (supabaseUnavailable()) return unavailableResponse();
  try {
    const { searchParams } = new URL(req.url);
    const entityId       = searchParams.get("entityId");
    const entityLabel    = searchParams.get("entityLabel");
    const groupId        = searchParams.get("groupId");
    const groupFilterRaw = searchParams.get("groupFilter");
    const groupNameParam = searchParams.get("groupName");
    const ring1    = searchParams.get("ring1") ?? "connection_types";
    const ring2    = searchParams.get("ring2") ?? "top_entities";
    const maxRing1 = parseInt(searchParams.get("maxRing1") ?? "8");
    const maxRing2 = parseInt(searchParams.get("maxRing2") ?? "10");

    const supabase = createAdminClient({ fetch: noStoreFetch });

    // cc-512 — of the ids buildNameMap has read, those of somebody who never
    // sat on a council: buildChildren leaves them out.
    const marked = new Set<string>();

    // ── Helper: resolve names for a list of to_ids ─────────────────────────
    const buildNameMap = async (allToIds: string[]): Promise<Map<string, { name: string; entityType: string; party?: string }>> => {
      const nameMap = new Map<string, { name: string; entityType: string; party?: string }>();
      if (allToIds.length === 0) return nameMap;

      // FIX-902: chunked. The single-entity callers pass ≤200 (their edge reads
      // are `.limit(200)`), but the GROUP caller passes the distinct to_ids of
      // `get_group_connections` at p_limit 500 — 2.5× the URL bound, on the one
      // path where a name lookup failing silently is most visible: every ring-2
      // slice falls back to a raw uuid or "Unknown". Chunking here fixes all
      // four reads and every caller at once.
      const [officialsRes, proposalsRes, agenciesRes, financialRes] = await Promise.all([
        fetchChunkedByIds<{ id: string; full_name: string; party: string | null; council_member: string | null }>(
          allToIds,
          (ids) => supabase.from("officials").select(`id, full_name, party, ${COUNCIL_MEMBER_COLUMN}`).in("id", ids),
          { label: "sunburst:official-names" },
        ),
        fetchChunkedByIds<{ id: string; title: string }>(
          allToIds,
          (ids) => supabase.from("proposals").select("id, title").in("id", ids),
          { label: "sunburst:proposal-names" },
        ),
        fetchChunkedByIds<{ id: string; name: string }>(
          allToIds,
          (ids) => supabase.from("agencies").select("id, name").in("id", ids),
          { label: "sunburst:agency-names" },
        ),
        fetchChunkedByIds<{ id: string; display_name: string; entity_type: string | null }>(
          allToIds,
          (ids) => supabase.from("financial_entities").select("id, display_name, entity_type").in("id", ids),
          { label: "sunburst:financial-names" },
        ),
      ]);

      if (!officialsRes.complete || !proposalsRes.complete || !agenciesRes.complete || !financialRes.complete) {
        console.warn("[sunburst] name lookup incomplete — some slices render with unresolved labels");
      }

      for (const id of markedOfficialIds(officialsRes.rows)) marked.add(id);
      for (const o of officialsRes.rows) {
        nameMap.set(o.id, { name: o.full_name, entityType: "official", party: o.party ?? undefined });
      }
      for (const p of proposalsRes.rows) {
        nameMap.set(p.id, { name: p.title, entityType: "proposal" });
      }
      for (const a of agenciesRes.rows) {
        nameMap.set(a.id, { name: a.name, entityType: "agency" });
      }
      for (const f of financialRes.rows) {
        nameMap.set(f.id, { name: f.display_name, entityType: f.entity_type ?? "financial" });
      }

      return nameMap;
    };

    // ── Helper: sort ring2 children by the selected mode ──────────────────
    const sortByRing2 = <T extends { value?: number; strength?: number }>(items: T[]): T[] => {
      switch (ring2) {
        case 'by_amount':
          return [...items].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
        case 'by_count':
          // TODO: needs connection count field from DB
          return [...items].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
        case 'top_entities':
        default:
          return [...items].sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0));
      }
    };

    // ── Helper: build children hierarchy from connections ──────────────────
    const buildChildren = (
      connections: Array<{ connection_type: string | null; to_id: string; strength: number; amount_cents: number | null }>,
      nameMap: Map<string, { name: string; entityType: string; party?: string }>
    ) => {
      const byType = new Map<string, typeof connections>();
      for (const conn of connections) {
        if (marked.has(conn.to_id)) continue;
        const type = conn.connection_type ?? "other";
        if (!byType.has(type)) byType.set(type, []);
        byType.get(type)!.push(conn);
      }

      return Array.from(byType.entries())
        .map(([type, conns]) => ({
          name: type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          type,
          children: sortByRing2(
            conns.map((c) => {
              const entity = nameMap.get(c.to_id);
              return {
                name: entity?.name ?? c.to_id,
                entityId: c.to_id,
                entityType: entity?.entityType ?? "unknown",
                party: entity?.party,
                value: c.amount_cents ?? Math.round(c.strength * 1_000_000),
                strength: c.strength,
                type,
              };
            })
          ).slice(0, maxRing2),
        }))
        .filter((c) => c.children.length > 0)
        .sort((a, b) => {
          const aTotal = a.children.reduce((s, c) => s + (c.value ?? 0), 0);
          const bTotal = b.children.reduce((s, c) => s + (c.value ?? 0), 0);
          return bTotal - aTotal;
        });
    };

    // ── Group mode ─────────────────────────────────────────────────────────
    if (groupId && groupFilterRaw) {
      let groupFilter: GroupFilter | null = null;
      try {
        try {
          groupFilter = JSON.parse(decodeURIComponent(groupFilterRaw)) as GroupFilter;
        } catch {
          groupFilter = JSON.parse(groupFilterRaw) as GroupFilter;
        }
      } catch (e) {
        console.error("[sunburst] groupFilter parse error:", e);
      }

      if (!groupFilter) {
        return NextResponse.json({ error: "Invalid groupFilter" }, { status: 400 });
      }

      // Resolve member IDs via RPC
      // QWEN-ADDED: Add generic type to withDbTimeout for get_officials_by_filter RPC
      const { data: memberData, error: memberError } = await withDbTimeout<{
        data: Array<{ id: string }> | null;
        error: { message: string } | null;
      }>(
        supabase.rpc("get_officials_by_filter", {
          p_chamber: groupFilter.chamber ?? undefined,
          p_party:   groupFilter.party   ?? undefined,
          p_state:   groupFilter.state   ?? undefined,
        })
      );

      if (memberError) console.error("[sunburst] getMemberIds error:", memberError);
      const memberIds = (memberData ?? []).map((m: { id: string }) => m.id);

      if (memberIds.length === 0) {
        return withPublicCdnCache(NextResponse.json({ name: groupNameParam ?? "Group", groupId, isGroup: true, children: [], meta: { totalConnections: 0, connectionTypes: [] } }));
      }

      // ── Group mode: donation_industries ─────────────────────────────────────
      if (ring1 === "donation_industries") {
        const { data: sectorData, error: sectorError } = await withDbTimeout<{ data: Array<{ sector: string; total_usd: number }> | null; error: unknown }>(
          supabase.rpc("get_group_sector_totals", {
            p_member_ids: memberIds,
            p_min_usd: 0,
          })
        );

        if (sectorError) console.error("[sunburst] group sector error:", sectorError);

        const children = (sectorData ?? [])
          .slice(0, maxRing1)
          .map((row) => ({
            name: row.sector,
            type: "donation",
            value: Math.round(row.total_usd),
            children: [] as Array<{ name: string; value: number; type: string }>,
          }));

        return withPublicCdnCache(NextResponse.json({
          name: groupNameParam ?? "Group",
          groupId,
          isGroup: true,
          children,
          meta: {
            ring1: "donation_industries",
            totalConnections: children.length,
            connectionTypes: children.map((c) => c.name),
          },
        }));
      }

      // ── Fetch all group connections via RPC (avoids .in() URL limit) ─────────
      // QWEN-ADDED: Add generic type to withDbTimeout for get_group_connections RPC
      const { data: groupConns, error: connsError } = await withDbTimeout<{
        data: Array<{ connection_type: string | null; to_id: string; strength: number; amount_cents: number | null; from_id: string }> | null;
        error: { message: string } | null;
      }>(
        supabase.rpc("get_group_connections", {
          p_member_ids: memberIds,
          p_limit: 500,
        })
      );

      if (connsError) {
        console.error("[sunburst] group conns error:", (connsError as { message?: string }).message ?? connsError);
        return withPublicCdnCache(NextResponse.json({ name: groupNameParam ?? "Group", groupId, isGroup: true, children: [], meta: { totalConnections: 0, connectionTypes: [] } }));
      }

      // ── Group mode: vote_categories ──────────────────────────────────────────
      if (ring1 === "vote_categories") {
        const voteTypes = new Set(["vote_yes", "vote_no", "vote_abstain", "nomination_vote_yes", "nomination_vote_no"]);
        const voteConns = (groupConns ?? []).filter((c) => voteTypes.has(c.connection_type ?? ""));

        const aggregatedVotes = new Map<string, { connection_type: string; to_id: string; strength: number; amount_cents: number }>();
        for (const conn of voteConns) {
          const key = `${conn.connection_type ?? "other"}::${conn.to_id}`;
          const existing = aggregatedVotes.get(key);
          if (existing) {
            existing.amount_cents += conn.amount_cents ?? 0;
            existing.strength = Math.max(existing.strength, conn.strength);
          } else {
            aggregatedVotes.set(key, {
              connection_type: conn.connection_type ?? "other",
              to_id: conn.to_id,
              strength: conn.strength,
              amount_cents: conn.amount_cents ?? 0,
            });
          }
        }

        const flatVoteConns = Array.from(aggregatedVotes.values());
        const proposalIds = [...new Set(flatVoteConns.map((c) => c.to_id))];
        const { data: proposals } = await supabase
          .from("proposals")
          .select("id, title")
          // .in() bounded: explicit `.slice(0, 100)`, max 100 — FIX-902
          .in("id", proposalIds.slice(0, 100));

        const proposalMap = new Map((proposals ?? []).map((p) => [p.id, p.title]));

        const byType = new Map<string, typeof flatVoteConns>();
        for (const c of flatVoteConns) {
          const t = c.connection_type;
          if (!byType.has(t)) byType.set(t, []);
          byType.get(t)!.push(c);
        }

        const children = [...byType.entries()]
          .map(([type, conns]) => ({
            name: type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
            type,
            children: sortByRing2(
              conns.map((c) => ({
                name: proposalMap.get(c.to_id) ?? c.to_id,
                entityId: c.to_id,
                entityType: "proposal",
                value: c.amount_cents || Math.round(c.strength * 1_000_000),
                strength: c.strength,
                type,
              }))
            ).slice(0, maxRing2),
          }))
          .filter((c) => c.children.length > 0)
          .sort((a, b) => b.children.length - a.children.length)
          .slice(0, maxRing1);

        return withPublicCdnCache(NextResponse.json({
          name: groupNameParam ?? "Group",
          groupId,
          isGroup: true,
          children,
          meta: {
            ring1: "vote_categories",
            totalConnections: voteConns.length,
            connectionTypes: children.map((c) => c.name),
          },
        }));
      }

      // ── Group mode: connection_types (default) ────────────────────────────────
      // Aggregate to_id totals per connection_type
      const aggregated = new Map<string, { connection_type: string | null; to_id: string; strength: number; amount_cents: number | null }>();
      for (const conn of groupConns ?? []) {
        const key = `${conn.connection_type ?? "other"}::${conn.to_id}`;
        const existing = aggregated.get(key);
        if (existing) {
          existing.amount_cents = (existing.amount_cents ?? 0) + (conn.amount_cents ?? 0);
          existing.strength = Math.max(existing.strength, conn.strength);
        } else {
          aggregated.set(key, { ...conn });
        }
      }

      const flatConns = Array.from(aggregated.values());
      const allToIds = [...new Set(flatConns.map((c) => c.to_id))];
      const nameMap = await buildNameMap(allToIds);
      const children = buildChildren(flatConns, nameMap);

      return withPublicCdnCache(NextResponse.json({
        name: groupNameParam ?? "Group",
        groupId,
        isGroup: true,
        children,
        meta: {
          totalConnections: groupConns?.length ?? 0,
          connectionTypes: children.map((c) => c.name),
        },
      }));
    }

    // ── Individual mode ────────────────────────────────────────────────────
    if (!entityId) {
      return NextResponse.json({ error: "entityId or groupId required" }, { status: 400 });
    }

    // Look up the center entity's own name
    // QWEN-ADDED: Add generic type to withDbTimeout for officials single query
    const { data: centerEntity } = await withDbTimeout<{
      data: { full_name: string | null; party: string | null; role_title: string | null } | null;
      error: { message: string } | null;
    }>(
      shownOfficials(supabase
        .from("officials")
        .select("full_name, party, role_title")
        .eq("id", entityId))
        .single()
    );

    const centerName = centerEntity?.full_name ?? entityLabel ?? entityId;

    // ── MODE: donation_industries ──────────────────────────────────────────
    if (ring1 === "donation_industries") {
      // FIX-374: post-cutover, financial_relationships.{donor_name,donor_type,
      // industry} were dropped — donor identity now flows through the
      // polymorphic from_id → financial_entities lookup, and industry comes
      // from entity_tags via fetchIndustryTagsByEntityId. Pattern mirrors
      // apps/civitics/app/officials/[id]/page.tsx donor enrichment.
      // QWEN-ADDED: Add generic type to withDbTimeout for financial_relationships query
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: donationsRaw } = await withDbTimeout<any>(
        supabase
          .from("financial_relationships")
          .select("from_id, amount_cents, metadata")
          .eq("relationship_type", "donation")
          .eq("from_type", "financial_entity")
          .eq("to_type", "official")
          .eq("to_id", entityId)
          .order("amount_cents", { ascending: false })
          .limit(200)
      );

      // .in() bounded: the donations read above is `.limit(200)`, so this is
      // ≤200 distinct donors and the chunk loop below never actually splits.
      // The batch constant was 300 — harmless here only because the feeder is
      // capped, but 300 is ABOVE the URL bound, so it was a correct-looking
      // number waiting to be copied to a site with an uncapped feeder (which is
      // exactly what sector-affinity and treemap-individuals had done). Pinned
      // to the shared ID_CHUNK_SIZE so the number can't drift again — FIX-902
      const fromEntityIds = [
        ...new Set(((donationsRaw ?? []) as Array<{ from_id: string }>).map((d) => d.from_id)),
      ];

      const entityInfo = new Map<string, { display_name: string; entity_type: string | null; industry: string | null }>();
      if (fromEntityIds.length > 0) {
        const industryByEntityId = await fetchIndustryTagsByEntityId(supabase, fromEntityIds);
        const BATCH = ID_CHUNK_SIZE;
        for (let i = 0; i < fromEntityIds.length; i += BATCH) {
          const batch = fromEntityIds.slice(i, i + BATCH);
          const { data: entities } = await supabase
            .from("financial_entities")
            .select("id, display_name, entity_type")
            .in("id", batch);
          for (const e of entities ?? []) {
            entityInfo.set(e.id, {
              display_name: e.display_name,
              entity_type:  e.entity_type,
              industry:     industryByEntityId.get(e.id)?.display_label ?? null,
            });
          }
        }
      }

      const bySector = new Map<string, Array<{ name: string; value: number }>>();
      let kept = 0;
      for (const d of (donationsRaw ?? []) as Array<{ from_id: string; amount_cents: number | null; metadata: unknown }>) {
        const info = entityInfo.get(d.from_id);
        if (!info) continue;
        // FIX-374: replaces the pre-cutover `donor_name ILIKE '%PAC/Committee%'`
        // exclusion. Real target is the synthetic aggregate placeholder rows
        // whose display_name carries the literal "PAC/Committee" string —
        // same intent as apps/civitics/app/api/graph/group/route.ts:178.
        if (/PAC\/Committee/i.test(info.display_name)) continue;
        const sector = info.industry ?? "Other";
        if (!bySector.has(sector)) bySector.set(sector, []);
        bySector.get(sector)!.push({
          name: info.display_name,
          value: ((d.amount_cents as number | null) ?? 0) / 100,
        });
        kept++;
      }

      const children = [...bySector.entries()]
        .map(([sector, donors]) => ({
          name: sector,
          type: "donation",
          children: sortByRing2(donors)
            .slice(0, maxRing2)
            .map(d => ({ name: d.name, value: d.value, type: "donation" })),
        }))
        .sort((a, b) => {
          const aTotal = a.children.reduce((s, c) => s + c.value, 0);
          const bTotal = b.children.reduce((s, c) => s + c.value, 0);
          return bTotal - aTotal;
        })
        .slice(0, maxRing1);

      return withPublicCdnCache(NextResponse.json({
        name: centerName,
        entityId,
        party: centerEntity?.party,
        role: centerEntity?.role_title,
        children,
        meta: { ring1: "donation_industries", totalConnections: kept },
      }));
    }

    // ── MODE: vote_categories ──────────────────────────────────────────────
    if (ring1 === "vote_categories") {
      // QWEN-ADDED: Add generic type to withDbTimeout for entity_connections votes query
      const { data: votes } = await withDbTimeout<{
        data: Array<{ connection_type: string | null; to_id: string; strength: number }> | null;
        error: { message: string } | null;
      }>(
        // withheld-edges (b): the five vote types only; LittleSis writes none of them.
        supabase
          .from("entity_connections")
          .select("connection_type, to_id, strength")
          .eq("from_id", entityId)
          .in("connection_type", ["vote_yes", "vote_no", "vote_abstain", "nomination_vote_yes", "nomination_vote_no"])
          .limit(200)
      );

      // .in() bounded: the vote-edge read above is `.limit(200)`, max 200 —
      // exactly at ID_CHUNK_SIZE, so any raise to that limit needs chunking — FIX-902
      const proposalIds = [...new Set((votes ?? []).map(v => v.to_id))];
      const { data: proposals } = await supabase
        .from("proposals")
        .select("id, title")
        .in("id", proposalIds);

      const proposalMap = new Map((proposals ?? []).map(p => [p.id, p.title]));

      const byType = new Map<string, typeof votes>();
      for (const v of votes ?? []) {
        const type = v.connection_type ?? "other";
        if (!byType.has(type)) byType.set(type, []);
        byType.get(type)!.push(v);
      }

      const children = [...byType.entries()]
        .map(([type, voteList]) => ({
          name: type.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
          type,
          children: sortByRing2(
            (voteList ?? []).map(v => ({
              name: proposalMap.get(v.to_id) ?? v.to_id,
              entityId: v.to_id,
              entityType: "proposal",
              value: Math.round(v.strength * 1_000_000),
              strength: v.strength,
              type,
            }))
          ).slice(0, maxRing2),
        }))
        .filter(c => c.children.length > 0)
        .sort((a, b) => b.children.length - a.children.length)
        .slice(0, maxRing1);

      return withPublicCdnCache(NextResponse.json({
        name: centerName,
        entityId,
        party: centerEntity?.party,
        role: centerEntity?.role_title,
        children,
        meta: { ring1: "vote_categories", totalConnections: votes?.length ?? 0 },
      }));
    }

    // ── MODE: connection_types (default) ───────────────────────────────────
    // QWEN-ADDED: Add generic type to withDbTimeout for entity_connections query
    const { data: connections, error } = await withDbTimeout<{
      data: Array<{ connection_type: string | null; to_id: string; strength: number; amount_cents: number | null }> | null;
      error: { message: string } | null;
    }>(
      // withheld-edges (a): every type of the entity's outbound edges; the cut is
      // in the WHERE so the 200 cap counts only edges that will be shown.
      withoutWithheldEdges(supabase
        .from("entity_connections")
        .select("connection_type, to_id, strength, amount_cents"))
        .eq("from_id", entityId)
        .limit(200)
    );

    if (error) {
      console.error("[sunburst]", error.message);
      return withPublicCdnCache(NextResponse.json({ name: centerName, entityId, entityType: "official", children: [], meta: { totalConnections: 0, connectionTypes: [] } }));
    }

    const allToIds = [...new Set((connections ?? []).map((c) => c.to_id))];
    const nameMap = await buildNameMap(allToIds);
    const rawChildren = buildChildren(connections ?? [], nameMap);
    // Apply maxRing1 / maxRing2
    const children = rawChildren
      .slice(0, maxRing1)
      .map(c => ({ ...c, children: c.children.slice(0, maxRing2) }));

    return withPublicCdnCache(NextResponse.json({
      name: centerName,
      entityId,
      entityType: "official",
      party: centerEntity?.party ?? undefined,
      role: centerEntity?.role_title ?? undefined,
      children,
      meta: {
        totalConnections: connections?.length ?? 0,
        connectionTypes: children.map((c) => c.name),
      },
    }));
  } catch (e) {
    console.error("[sunburst]", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}