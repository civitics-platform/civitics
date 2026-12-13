/**
 * FIX-1508 (cc-409) — a preset keeps the YOU node's alignment edges.
 *
 * GraphPage draws an alignment edge from YOU to each representative. ForceGraph
 * hides an edge whose type is disabled in view.connections, and a node whose
 * every edge is hidden. Follow the Money (the empty state's Force card, and
 * /graph?preset=follow-the-money) built its connections with only `donation`
 * enabled, so applying it hid all six representatives of a verified user and
 * the canvas drew YOU alone. applyPreset now keeps the current view's
 * alignment entry: a preset picks the data's connection types, and the YOU
 * row's toggle and the Alignment type's toggle own the alignment layer.
 *
 * packages/graph's own *.test.ts files have no runner in CI, so this lives in
 * the app suite and loads the presets by relative path (as
 * graph-view-handoff.test.ts does).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPreset,
  BUILT_IN_PRESETS,
  DEFAULT_GRAPH_VIEW,
} from "../../../../packages/graph/src/presets";
import type { GraphView } from "../../../../packages/graph/src/types";

function preset(id: string) {
  const p = BUILT_IN_PRESETS.find((x) => x.meta.presetId === id);
  assert.ok(p, `built-in preset ${id} exists`);
  return p;
}

test("FIX-1508: the default view has alignment enabled", () => {
  assert.equal(DEFAULT_GRAPH_VIEW.connections.alignment?.enabled, true);
});

test("FIX-1508: Follow the Money keeps alignment enabled from the default view", () => {
  const view = applyPreset(preset("follow-the-money"), DEFAULT_GRAPH_VIEW);
  assert.equal(view.connections.alignment?.enabled, true);
});

test("FIX-1508: every built-in preset applied to the default view keeps alignment enabled", () => {
  const off = BUILT_IN_PRESETS
    .filter((p) => applyPreset(p, DEFAULT_GRAPH_VIEW).connections.alignment?.enabled !== true)
    .map((p) => p.meta.presetId);
  assert.deepEqual(off, []);
});

test("FIX-1508: a preset keeps alignment off when the user turned it off", () => {
  const current: GraphView = {
    ...DEFAULT_GRAPH_VIEW,
    connections: {
      ...DEFAULT_GRAPH_VIEW.connections,
      alignment: { ...DEFAULT_GRAPH_VIEW.connections.alignment!, enabled: false },
    },
  };
  for (const p of BUILT_IN_PRESETS) {
    assert.equal(
      applyPreset(p, current).connections.alignment?.enabled,
      false,
      `${p.meta.presetId} keeps the user's alignment toggle`,
    );
  }
});

test("FIX-1508: every other connection type still comes from the preset", () => {
  const p = preset("follow-the-money");
  const view = applyPreset(p, DEFAULT_GRAPH_VIEW);
  for (const [type, conn] of Object.entries(p.connections)) {
    if (type === "alignment") continue;
    assert.deepEqual(view.connections[type], conn, type);
  }
  assert.equal(view.connections.donation?.enabled, true);
  assert.equal(view.connections.vote_yes?.enabled, false);
});
