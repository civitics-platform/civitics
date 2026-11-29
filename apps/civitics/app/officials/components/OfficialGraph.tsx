"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { ForceGraph, defaultGraphConnectionsQuery } from "@civitics/graph";
import {
  OFFICIAL_GRAPH_PRESETS as PRESETS,
  countByType,
  edgeTypeLabel,
  footerNotes,
  fullGraphHref,
  loadOfficialGraph,
  officialNodeId,
  visibleGraph,
  type OfficialGraphLoad,
} from "./official-graph-model";

// FIX-1476 — reads /api/graph/connections, the route /graph reads, with the
// request /graph makes first for this official (official-graph-model.ts). The
// route names every node; this component reads no table.

type LoadState = { state: "loading" } | OfficialGraphLoad;

// ── Placeholder animated graph (empty state visual) ───────────────────────────

function PlaceholderNodes() {
  const positions = [
    { cx: "30%", cy: "35%", r: 18, delay: "0s" },
    { cx: "65%", cy: "25%", r: 14, delay: "0.4s" },
    { cx: "75%", cy: "60%", r: 16, delay: "0.8s" },
    { cx: "45%", cy: "70%", r: 12, delay: "1.2s" },
    { cx: "20%", cy: "65%", r: 14, delay: "0.6s" },
  ];
  return (
    <svg className="absolute inset-0 h-full w-full opacity-20" aria-hidden>
      <style>{`
        @keyframes float {
          0%, 100% { transform: translateY(0px); }
          50%       { transform: translateY(-8px); }
        }
      `}</style>
      {positions.map((p, i) => (
        <g key={i} style={{ animation: `float 3s ease-in-out ${p.delay} infinite` }}>
          <circle cx={p.cx} cy={p.cy} r={p.r} fill="rgb(var(--c-paper-2))" stroke="rgb(var(--c-ink-soft))" strokeWidth="1.5" />
        </g>
      ))}
      <line x1="30%" y1="35%" x2="65%" y2="25%" stroke="rgb(var(--c-rule))" strokeWidth="1" strokeDasharray="4,3" />
      <line x1="65%" y1="25%" x2="75%" y2="60%" stroke="rgb(var(--c-rule))" strokeWidth="1" strokeDasharray="4,3" />
      <line x1="30%" y1="35%" x2="20%" y2="65%" stroke="rgb(var(--c-rule))" strokeWidth="1" strokeDasharray="4,3" />
      <line x1="75%" y1="60%" x2="45%" y2="70%" stroke="rgb(var(--c-rule))" strokeWidth="1" strokeDasharray="4,3" />
    </svg>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

// officialName / officialParty: the route names the focus node and carries its
// party, so neither is read here; the three mounts still pass them.
export function OfficialGraph({
  officialId,
}: {
  officialId: string;
  officialName: string;
  officialParty: string | null;
}) {
  const [load, setLoad] = useState<LoadState>({ state: "loading" });
  const [activePreset, setActivePreset] = useState("full_picture");
  const [activeFilters, setActiveFilters] = useState<string[]>([]);

  // Cache the load per official, in flight included, so a re-select (or a dev
  // StrictMode double effect) never asks twice. A failed load leaves the
  // cache, so a retry or a re-select asks again.
  const cache = useRef<Map<string, Promise<OfficialGraphLoad>>>(new Map());
  // The official the latest request is for; a slower answer for an earlier
  // selection is dropped.
  const current = useRef(officialId);

  const fetchData = useCallback(async (id: string) => {
    current.current = id;
    let pending = cache.current.get(id);
    if (!pending) {
      setLoad({ state: "loading" });
      pending = loadOfficialGraph(id);
      cache.current.set(id, pending);
    }
    const result = await pending;
    if (result.state === "failed" && cache.current.get(id) === pending) cache.current.delete(id);
    if (current.current === id) setLoad(result);
  }, []);

  useEffect(() => {
    setActivePreset("full_picture");
    setActiveFilters([]);
    fetchData(officialId);
  }, [officialId, fetchData]);

  const data = load.state === "ready" || load.state === "empty" ? load.data : null;
  const centralId = officialNodeId(officialId);

  // Apply filters to compute visible nodes/edges
  const { nodes: visibleNodes, edges: visibleEdges } = data
    ? visibleGraph(data, activeFilters, centralId)
    : { nodes: [], edges: [] };
  const typeCounts = data ? countByType(data.edges) : {};

  const preset = PRESETS.find((p) => p.id === activePreset) ?? PRESETS[0]!;
  const hasAnyData = load.state === "ready";

  // Decide which edge types to show as pills (only those present in data)
  const availableTypes = Object.keys(typeCounts);
  const notes = data ? footerNotes(data, defaultGraphConnectionsQuery(officialId).votesLimit) : [];

  return (
    <div className="flex flex-col bg-paper">
      {/* Section header */}
      <div className="border-b border-t border-rule bg-card px-5 py-3">
        <p className="font-mono text-xs font-semibold uppercase tracking-wider text-ink-soft/70">
          Connection Graph
        </p>
      </div>

      {/* Preset buttons */}
      <div className="border-b border-rule bg-card px-5 py-3">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                setActivePreset(p.id);
                setActiveFilters(p.filters);
              }}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                activePreset === p.id
                  ? "border-ink bg-ink text-paper"
                  : "border-rule bg-card text-ink-soft hover:border-accent hover:text-accent"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Filter pills — only shown when there's data */}
        {hasAnyData && availableTypes.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {availableTypes.map((type) => {
              const isActive = activeFilters.length === 0 || activeFilters.includes(type);
              const count = typeCounts[type] ?? 0;
              return (
                <button
                  key={type}
                  onClick={() => {
                    setActivePreset("custom");
                    setActiveFilters((prev) => {
                      const base = prev.length === 0 ? availableTypes : prev;
                      if (base.includes(type)) {
                        const next = base.filter((t) => t !== type);
                        return next.length === 0 ? availableTypes : next;
                      }
                      return [...base, type];
                    });
                  }}
                  className={`flex items-center gap-1 border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    isActive
                      ? "border-rule bg-card text-ink"
                      : "border-rule/60 bg-paper text-ink-soft/60"
                  }`}
                >
                  <span>{edgeTypeLabel(type)}</span>
                  <span className={`rounded-full px-1 font-mono tabular-nums ${isActive ? "bg-ink/5 text-ink-soft" : "bg-ink/5 text-ink-soft/50"}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Graph area */}
      <div className="relative" style={{ height: 420 }}>
        {load.state === "loading" ? (
          <div className="flex h-full items-center justify-center">
            <div className="flex flex-col items-center gap-2">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              <p className="text-xs text-ink-soft">Loading connections…</p>
            </div>
          </div>
        ) : load.state === "failed" ? (
          // Failed load — never the empty state's art or copy
          <div className="flex h-full flex-col items-center justify-center">
            <div className="mx-auto max-w-xs text-center">
              <p className="text-sm font-medium text-ink-soft">
                {load.rateLimited
                  ? "Too many requests just now. Wait a moment, then try again."
                  : "The connections could not be loaded."}
              </p>
              <button
                onClick={() => fetchData(officialId)}
                className="mt-2 text-xs text-accent hover:underline"
              >
                Try again
              </button>
            </div>
          </div>
        ) : load.state === "empty" ? (
          // A 200 with no edge
          <div className="relative flex h-full flex-col items-center justify-center">
            <PlaceholderNodes />
            <div className="relative z-10 mx-auto max-w-xs text-center">
              <p className="text-sm font-medium text-ink-soft">No connections on record for this official.</p>
            </div>
          </div>
        ) : visibleEdges.length === 0 ? (
          // Per-filter empty state
          <div className="relative flex h-full flex-col items-center justify-center">
            <PlaceholderNodes />
            <div className="relative z-10 mx-auto max-w-xs text-center">
              <p className="text-sm font-medium text-ink-soft">{preset.emptyMsg}</p>
              <button
                onClick={() => { setActivePreset("full_picture"); setActiveFilters([]); }}
                className="mt-2 text-xs text-accent hover:underline"
              >
                Show full picture instead
              </button>
            </div>
          </div>
        ) : (
          <ForceGraph
            nodes={visibleNodes}
            edges={visibleEdges}
            className="h-full w-full"
          />
        )}
      </div>

      {/* Footer note */}
      {hasAnyData && (
        <div className="border-t border-rule bg-card px-5 py-2.5">
          <p className="font-mono text-xs tabular-nums text-ink-soft">
            {visibleNodes.length} nodes · {visibleEdges.length} connections visible
            {notes.map((n) => ` · ${n}`).join("")} ·{" "}
            <span className="text-ink-soft/60">Drag to reposition · scroll to zoom · click node for details</span>
          </p>
          <p className="mt-1 text-xs">
            <Link href={fullGraphHref(officialId)} className="text-accent hover:underline">
              Open in the full graph
            </Link>
          </p>
        </div>
      )}
    </div>
  );
}
