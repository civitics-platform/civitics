/**
 * FIX-1476 — the pure half of OfficialGraph: the request, the load, the state
 * it lands in, the presets, the pill labels and the footer. No React, no DOM,
 * so the app suite tests it directly (src/lib/official-graph.test.ts).
 *
 * The graph on an official's page reads /api/graph/connections, the route
 * /graph reads, with the request /graph makes first for one freshly added
 * official at the default view (defaultGraphConnectionsQuery). The route
 * resolves every name; nothing here relabels a node.
 */

import {
  CONNECTION_TYPE_REGISTRY,
  defaultGraphConnectionsQuery,
  graphConnectionsUrl,
  makeNodeId,
} from "@civitics/graph";
import type { GraphNodeV2 as GraphNode, GraphEdgeV2 as GraphEdge } from "@civitics/graph";
import { VOTE_EDGE_TYPES } from "@/lib/graph-vote-tier";

/** The route's 200 body (route.ts, the final Response.json). */
export type OfficialGraphPayload = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  count?: number;
  partial?: boolean;
  meta?: { depth2Truncated?: boolean };
};

export type OfficialGraphLoad =
  | { state: "ready"; data: OfficialGraphPayload }
  | { state: "empty"; data: OfficialGraphPayload }
  | { state: "failed"; rateLimited: boolean };

export function officialGraphUrl(officialId: string): string {
  return graphConnectionsUrl(defaultGraphConnectionsQuery(officialId));
}

/** The route keys a node `${type}:${uuid}`; the focus official is `official:<id>`. */
export function officialNodeId(officialId: string): string {
  return makeNodeId("official", officialId);
}

export function fullGraphHref(officialId: string): string {
  return `/graph?addEntityIds=${encodeURIComponent(officialId)}&addEntityTypes=official`;
}

/**
 * One request. A non-200 (the route's 500 / 503, the middleware's 429) or a
 * thrown fetch is `failed`; a 200 with no edge is `empty`. The two never share
 * a rendering.
 */
export async function loadOfficialGraph(
  officialId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OfficialGraphLoad> {
  let res: Response;
  try {
    res = await fetchImpl(officialGraphUrl(officialId));
  } catch {
    return { state: "failed", rateLimited: false };
  }
  if (res.status !== 200) return { state: "failed", rateLimited: res.status === 429 };

  let body: Partial<OfficialGraphPayload> | null;
  try {
    body = (await res.json()) as Partial<OfficialGraphPayload> | null;
  } catch {
    return { state: "failed", rateLimited: false };
  }
  if (!body || !Array.isArray(body.nodes) || !Array.isArray(body.edges)) {
    return { state: "failed", rateLimited: false };
  }
  const data: OfficialGraphPayload = {
    nodes: body.nodes,
    edges: body.edges,
    ...(typeof body.count === "number" ? { count: body.count } : {}),
    ...(body.partial ? { partial: true } : {}),
    ...(body.meta?.depth2Truncated ? { meta: { depth2Truncated: true } } : {}),
  };
  return { state: data.edges.length === 0 ? "empty" : "ready", data };
}

// ── Presets ──────────────────────────────────────────────────────────────────

export type OfficialGraphPreset = { id: string; label: string; filters: string[]; emptyMsg: string };

export const OFFICIAL_GRAPH_PRESETS: OfficialGraphPreset[] = [
  {
    id: "full_picture",
    label: "Full Picture",
    filters: [], // empty = all
    emptyMsg: "No connections on record for this official yet.",
  },
  {
    id: "follow_money",
    label: "Follow the Money",
    filters: ["donation", "opposition", "lobbying"],
    emptyMsg: "No donation, opposition or lobbying connections found for this official yet — donor data loads when the FEC pipeline runs.",
  },
  {
    id: "votes_bills",
    label: "Votes & Bills",
    filters: ["vote_yes", "vote_no", "vote_abstain", "nomination_vote_yes", "nomination_vote_no", "co_sponsorship"],
    emptyMsg: "No vote connections found for this official yet.",
  },
  {
    id: "revolving_door",
    label: "Revolving Door",
    filters: ["revolving_door", "appointment"],
    emptyMsg: "No revolving-door connections found for this official yet.",
  },
];

// ── Pill labels ──────────────────────────────────────────────────────────────

// The route can return `lobbying` (its mapEdgeType list); the registry has no
// entry for it.
const LOCAL_EDGE_LABELS: Record<string, string> = {
  lobbying: "Lobbying",
};

/** The registry's label, else the local one; never the raw key. */
export function edgeTypeLabel(type: string): string {
  return CONNECTION_TYPE_REGISTRY[type]?.label ?? LOCAL_EDGE_LABELS[type] ?? "Other";
}

// ── Filtering ────────────────────────────────────────────────────────────────

export function countByType(edges: GraphEdge[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of edges) counts[e.connectionType] = (counts[e.connectionType] ?? 0) + 1;
  return counts;
}

/** Edges of the filtered types, and the nodes they reference plus the focus official. */
export function visibleGraph(
  data: OfficialGraphPayload,
  filters: string[],
  centralNodeId: string,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const filterSet = filters.length > 0 ? new Set(filters) : null;
  const edges = filterSet ? data.edges.filter((e) => filterSet.has(e.connectionType)) : data.edges;
  const referenced = new Set<string>([centralNodeId]);
  for (const e of edges) {
    referenced.add(e.fromId);
    referenced.add(e.toId);
  }
  return { nodes: data.nodes.filter((n) => referenced.has(n.id)), edges };
}

// ── Footer ───────────────────────────────────────────────────────────────────

/**
 * What the footer says beyond the visible counts. Not `count`: for a focused
 * official the route's `count` is the rows it read before individual donors
 * were grouped into bracket nodes (Panetta: 90 against 77 edges, the 13 inside
 * the "Mega Donors" bracket), so "showing N of M" off it would call grouped
 * donors missing. What is cut is the vote read: `votes_limit` most recent.
 */
export function footerNotes(data: OfficialGraphPayload, votesLimit: number): string[] {
  const notes: string[] = [];
  const voteTypes = new Set<string>(VOTE_EDGE_TYPES);
  const voteEdges = data.edges.filter((e) => voteTypes.has(e.connectionType)).length;
  if (voteEdges >= votesLimit) notes.push(`the ${votesLimit} most recent votes`);
  if (data.partial || data.meta?.depth2Truncated) notes.push("some connections are not shown");
  return notes;
}
