/**
 * FIX-1476 — the graph on an official's page reads /api/graph/connections.
 *
 * OfficialGraph used to read entity_connections, votes and proposals from the
 * browser and name a peer from the edge's metadata, which carries no name, so
 * nearly every peer was `peerId.slice(0, 8)`. It now draws the route's payload.
 * The pure half (official-graph-model.ts) is tested here without a DOM:
 *
 *   W2  the embed's URL is the request /graph makes first for one official at
 *       the default view, built by the same function the hook's two fetches use;
 *   W3  no label is an id, and the component has no id fallback;
 *   W4  the presets keep the route's edge types, and every type has a label;
 *   W5  a non-200 or a thrown fetch is `failed`, a 200 with no edge `empty`;
 *   W6  the footer notes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_GRAPH_VIEW,
  graphConnectionsUrl,
  graphFetchLimits,
  type GraphConnectionsQuery,
} from "@civitics/graph";
import type { GraphEdgeV2 as GraphEdge, GraphNodeV2 as GraphNode } from "@civitics/graph";
import {
  OFFICIAL_GRAPH_PRESETS,
  edgeTypeLabel,
  footerNotes,
  fullGraphHref,
  loadOfficialGraph,
  officialGraphUrl,
  officialNodeId,
  visibleGraph,
  type OfficialGraphPayload,
} from "../../app/officials/components/official-graph-model";

const APP = join(__dirname, "..", "..");
const REPO = join(APP, "..", "..");
const COMPONENT_SRC = readFileSync(join(APP, "app", "officials", "components", "OfficialGraph.tsx"), "utf8");
const MODEL_SRC = readFileSync(join(APP, "app", "officials", "components", "official-graph-model.ts"), "utf8");
const HOOK_SRC = readFileSync(join(REPO, "packages", "graph", "src", "hooks", "useGraphData.ts"), "utf8");
const ROUTE_SRC = readFileSync(join(APP, "app", "api", "graph", "connections", "route.ts"), "utf8");

// Rep. Jimmy Panetta — Craig's look, 2026-11-29.
const PANETTA = "ca610f24-c365-4a9a-8415-6bdb581e9e14";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const HEX8_RE = /^[0-9a-f]{8}$/i;

/** Every connection type the route can return: mapEdgeType's `valid` list. */
function routeEdgeTypes(): string[] {
  const m = /const valid: EdgeType\[\] = \[([\s\S]*?)\];/.exec(ROUTE_SRC);
  assert.ok(m, "mapEdgeType's valid list not found in connections/route.ts");
  const types = [...(m[1] as string).matchAll(/"([a-z_]+)"/g)].map((x) => x[1] as string);
  assert.ok(types.length >= 13, `only ${types.length} types read off the route`);
  return types;
}

/** The hook's URL construction before FIX-1476, verbatim, for the equality check. */
function legacyHookUrl(q: GraphConnectionsQuery): string {
  const params = new URLSearchParams({
    entityId: q.entityId,
    depth: String(q.depth),
    viz: "force",
    include_procedural: String(q.includeProcedural),
    limit: String(q.donationLimit),
    votes_limit: String(q.votesLimit),
  });
  if (q.individualMode) params.set("individualMode", q.individualMode);
  if (q.connectorMin != null) params.set("connectorMin", String(q.connectorMin));
  return `/api/graph/connections?` + params;
}

// ── A payload in the route's shape (names from the clone's Panetta answer) ────

const P = (n: number) => `proposal:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const F = (n: number) => `financial_entity:00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const CENTRAL = officialNodeId(PANETTA);

function fixture(): OfficialGraphPayload {
  const types = routeEdgeTypes();
  const nodes: GraphNode[] = [
    { id: CENTRAL, type: "official", name: "Jimmy Panetta", party: "democrat" },
    { id: `bracket:${PANETTA}:mega`, type: "individual_bracket", name: "Mega Donors", metadata: { isBracketNode: true, donorCount: 15 } },
    { id: `tail:donation:${PANETTA}`, type: "individual_bracket", name: "2,786 smaller donors", metadata: { isTailNode: true, donorCount: 2786 } },
  ];
  const edges: GraphEdge[] = [];
  types.forEach((t, i) => {
    const peer = t.startsWith("vote") || t.startsWith("nomination") || t === "co_sponsorship" ? P(i) : F(i);
    nodes.push({ id: peer, type: peer.startsWith("proposal") ? "proposal" : "pac", name: peer.startsWith("proposal") ? "Water Resources Development Act of 2026" : "VOTEVETS" });
    edges.push({ fromId: peer.startsWith("proposal") ? CENTRAL : peer, toId: peer.startsWith("proposal") ? peer : CENTRAL, connectionType: t, strength: 0.5 });
  });
  edges.push({ fromId: `bracket:${PANETTA}:mega`, toId: CENTRAL, connectionType: "donation", strength: 0.5 });
  edges.push({ fromId: `tail:donation:${PANETTA}`, toId: CENTRAL, connectionType: "donation", strength: 0.5 });
  return { nodes, edges, count: edges.length + 13 };
}

// ── W2 ────────────────────────────────────────────────────────────────────────

test("W2: the embed's URL is /graph's first request for one official at the default view", () => {
  // useGraphData.fetchEntities for a handoff-added entity (no per-entity depth).
  const force = DEFAULT_GRAPH_VIEW.style.vizOptions.force;
  const hookDefault = graphConnectionsUrl({
    entityId: PANETTA,
    depth: DEFAULT_GRAPH_VIEW.focus.depth,
    includeProcedural: DEFAULT_GRAPH_VIEW.focus.includeProcedural,
    ...graphFetchLimits(DEFAULT_GRAPH_VIEW.connections),
    individualMode: force?.individualDisplayMode,
    connectorMin: force?.connectorMinRecipients,
  });
  assert.equal(officialGraphUrl(PANETTA), hookDefault);
  // The string read 6 curled on the clone: one shared-cache entry with /graph.
  assert.equal(
    officialGraphUrl(PANETTA),
    `/api/graph/connections?entityId=${PANETTA}&depth=1&viz=force&include_procedural=false&limit=25&votes_limit=50`,
  );
});

test("W2: both of the hook's fetches of the route use the shared builder", () => {
  assert.equal(HOOK_SRC.match(/fetch\(graphConnectionsUrl\(/g)?.length, 2);
  assert.ok(!HOOK_SRC.includes("/api/graph/connections"), "the hook spells the route itself");
  assert.ok(HOOK_SRC.includes("graphFetchLimits(connections)"));
});

test("W2: the builder makes the string the hook made before it, for every option shape", () => {
  for (const depth of [1, 2])
    for (const includeProcedural of [false, true])
      for (const [donationLimit, votesLimit] of [[25, 50], [100, 500]] as const)
        for (const individualMode of [undefined, "bracket", "connector", "off"] as const)
          for (const connectorMin of [undefined, 3]) {
            const q: GraphConnectionsQuery = { entityId: PANETTA, depth, includeProcedural, donationLimit, votesLimit, individualMode, connectorMin };
            assert.equal(graphConnectionsUrl(q), legacyHookUrl(q));
          }
});

// ── W3 ────────────────────────────────────────────────────────────────────────

test("W3: no node label is an id or an eight-hex prefix", () => {
  const { nodes } = visibleGraph(fixture(), [], CENTRAL);
  assert.ok(nodes.length > 10);
  for (const n of nodes) {
    assert.ok(n.name.trim().length > 0, `${n.id} has no name`);
    assert.ok(!UUID_RE.test(n.name), `${n.id} is labelled with an id: ${n.name}`);
    assert.ok(!HEX8_RE.test(n.name), `${n.id} is labelled with an id prefix: ${n.name}`);
    assert.notEqual(n.name, n.id);
  }
});

test("W1/W3: the component reads no table and has no id fallback", () => {
  for (const [file, src] of [["OfficialGraph.tsx", COMPONENT_SRC], ["official-graph-model.ts", MODEL_SRC]] as const) {
    assert.ok(!src.includes("slice(0, 8)"), `${file} slices an id`);
    assert.ok(!/@civitics\/db/.test(src), `${file} imports the database client`);
    assert.ok(!/createBrowserClient|\.from\(/.test(src), `${file} reads a table`);
  }
});

// ── W4 ────────────────────────────────────────────────────────────────────────

function presetTypes(id: string): Set<string> {
  const p = OFFICIAL_GRAPH_PRESETS.find((x) => x.id === id);
  assert.ok(p, `preset ${id}`);
  return new Set(visibleGraph(fixture(), p.filters, CENTRAL).edges.map((e) => e.connectionType));
}

test("W4: each preset keeps the edge types it names", () => {
  assert.deepEqual(presetTypes("full_picture"), new Set(routeEdgeTypes()));
  assert.deepEqual(presetTypes("follow_money"), new Set(["donation", "opposition", "lobbying"]));
  assert.deepEqual(
    presetTypes("votes_bills"),
    new Set(["vote_yes", "vote_no", "vote_abstain", "nomination_vote_yes", "nomination_vote_no", "co_sponsorship"]),
  );
  assert.deepEqual(presetTypes("revolving_door"), new Set(["revolving_door", "appointment"]));
});

test("W4: a filtered view keeps the focus official and only the nodes its edges reference", () => {
  const { nodes, edges } = visibleGraph(fixture(), ["opposition"], CENTRAL);
  assert.equal(edges.length, 1);
  assert.deepEqual(new Set(nodes.map((n) => n.id)), new Set([CENTRAL, edges[0]!.fromId]));
});

test("W4: every edge type the route can return has a label, and no label is the raw key", () => {
  for (const t of routeEdgeTypes()) {
    const label = edgeTypeLabel(t);
    assert.notEqual(label, t, `${t} prints its raw key`);
    assert.notEqual(label, "Other", `${t} has no label`);
  }
  assert.equal(edgeTypeLabel("lobbying"), "Lobbying");
  assert.equal(edgeTypeLabel("not_a_route_type"), "Other");
});

// ── W5 ────────────────────────────────────────────────────────────────────────

function fakeFetch(answer: () => Response): { calls: string[]; impl: typeof fetch } {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return answer();
  }) as typeof fetch;
  return { calls, impl };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("W5: a 500, a 503, a 429 and a thrown fetch are the failed state", async () => {
  for (const status of [500, 503, 429]) {
    const f = fakeFetch(() => json(status, { error: "x" }));
    const r = await loadOfficialGraph(PANETTA, f.impl);
    assert.deepEqual(r, { state: "failed", rateLimited: status === 429 }, `HTTP ${status}`);
    assert.deepEqual(f.calls, [officialGraphUrl(PANETTA)]);
  }
  const thrown = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
  assert.deepEqual(await loadOfficialGraph(PANETTA, thrown), { state: "failed", rateLimited: false });
  const garbled = fakeFetch(() => new Response("<html>", { status: 200 }));
  assert.equal((await loadOfficialGraph(PANETTA, garbled.impl)).state, "failed");
});

test("W5: a 200 with no edge is the empty state; with edges, ready", async () => {
  const empty = await loadOfficialGraph(PANETTA, fakeFetch(() => json(200, { nodes: [], edges: [], count: 0 })).impl);
  assert.equal(empty.state, "empty");
  const ready = await loadOfficialGraph(PANETTA, fakeFetch(() => json(200, fixture())).impl);
  assert.equal(ready.state, "ready");
  assert.ok(ready.state === "ready" && ready.data.edges.length > 0);
});

// ── W6 ────────────────────────────────────────────────────────────────────────

const votes = (n: number): GraphEdge[] =>
  Array.from({ length: n }, (_, i) => ({ fromId: CENTRAL, toId: P(i), connectionType: i % 2 ? "vote_no" : "vote_yes", strength: 0.5 }));

test("W6: count above the edges returned is grouped donors, not missing ones: no note", () => {
  // Panetta on the clone: count 90, 77 edges, the 13 inside the Mega Donors bracket.
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(10), count: 90 }, 50), []);
});

test("W6: the vote read at its cap says so", () => {
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(50), count: 90 }, 50), ["the 50 most recent votes"]);
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(49) }, 50), []);
});

test("W6: partial or a truncated depth 2 says some connections are not shown", () => {
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(3), partial: true }, 50), ["some connections are not shown"]);
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(3), meta: { depth2Truncated: true } }, 50), ["some connections are not shown"]);
  assert.deepEqual(footerNotes({ nodes: [], edges: votes(3) }, 50), []);
});

test("W6: Open in the full graph hands /graph the official", () => {
  assert.equal(fullGraphHref(PANETTA), `/graph?addEntityIds=${PANETTA}&addEntityTypes=official`);
});
