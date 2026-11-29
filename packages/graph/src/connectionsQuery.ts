/**
 * packages/graph/src/connectionsQuery.ts
 *
 * Pure builder for the /api/graph/connections request (FIX-1476). Both of
 * useGraphData's fetches of the route (a focus entity, an incremental expand)
 * build their URL here, and so does the graph on an official's page, which
 * asks for exactly what /graph asks for first: one freshly added entity at the
 * default view. One string means one shared-cache entry (the route's 200 is
 * `s-maxage=300`, viewer-independent). No React / fetch / state.
 */

import type { GraphView, IndividualDisplayMode } from './types';
import { DEFAULT_GRAPH_VIEW } from './presets';
import { VOTE_CONNECTION_TYPES, DEFAULT_DONATION_LIMIT, DEFAULT_VOTES_LIMIT } from './connections';

export const GRAPH_CONNECTIONS_PATH = '/api/graph/connections';

export interface GraphConnectionsQuery {
  entityId: string;
  depth: number;
  includeProcedural: boolean;
  /** FIX-802 — named donors by rollup rank (route param `limit`). */
  donationLimit: number;
  /** FIX-802 — vote rows, most recent first (route param `votes_limit`). */
  votesLimit: number;
  /** Sent only when set; the route defaults to 'bracket'. */
  individualMode?: IndividualDisplayMode;
  /** Sent only when set; the route defaults to 2. */
  connectorMin?: number;
}

/** FIX-802 — the server-side fetch caps, read off the per-type connection settings. */
export function graphFetchLimits(connections: GraphView['connections']): { donationLimit: number; votesLimit: number } {
  return {
    donationLimit: connections['donation']?.fetchLimit ?? DEFAULT_DONATION_LIMIT,
    votesLimit:
      VOTE_CONNECTION_TYPES.map(t => connections[t]?.fetchLimit).find(v => v != null) ??
      DEFAULT_VOTES_LIMIT,
  };
}

/** Parameter order is the cache key: never reorder. */
export function graphConnectionsParams(q: GraphConnectionsQuery): URLSearchParams {
  const params = new URLSearchParams({
    entityId: q.entityId,
    depth: String(q.depth),
    viz: 'force',
    include_procedural: String(q.includeProcedural),
    limit: String(q.donationLimit),
    votes_limit: String(q.votesLimit),
  });
  if (q.individualMode) params.set('individualMode', q.individualMode);
  if (q.connectorMin != null) params.set('connectorMin', String(q.connectorMin));
  return params;
}

export function graphConnectionsUrl(q: GraphConnectionsQuery): string {
  return `${GRAPH_CONNECTIONS_PATH}?` + graphConnectionsParams(q);
}

/** What /graph sends first for one freshly added entity at the default view. */
export function defaultGraphConnectionsQuery(entityId: string): GraphConnectionsQuery {
  const force = DEFAULT_GRAPH_VIEW.style.vizOptions.force;
  return {
    entityId,
    depth: DEFAULT_GRAPH_VIEW.focus.depth,
    includeProcedural: DEFAULT_GRAPH_VIEW.focus.includeProcedural,
    ...graphFetchLimits(DEFAULT_GRAPH_VIEW.connections),
    ...(force?.individualDisplayMode ? { individualMode: force.individualDisplayMode } : {}),
    ...(force?.connectorMinRecipients != null ? { connectorMin: force.connectorMinRecipients } : {}),
  };
}
