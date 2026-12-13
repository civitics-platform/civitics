"use client";

/**
 * A place's view (cc-411, P6–P8, P10): its outline and one layer of shapes,
 * a tab per layer the place has (src/lib/district-maps/layers-2024.ts), the
 * panel and the list beside the map. `<st>.json` (outline + congressional)
 * loads first; another layer's file loads on the first use of its tab, and
 * the counties file when a county is searched or its tab used.
 *
 * A county search narrows: its outline is drawn over the layer, the
 * districts in its `d` for that layer are lit and the rest dimmed. Nothing is
 * selected by it.
 */

import { useEffect, useMemo, useState } from "react";
import { placeName } from "@/lib/us-places-list";
import { sortByLabel, type Shape } from "@/lib/district-maps/decode";
import {
  LAYERS,
  LAYER_LABEL,
  layerFile,
  layersOf,
  type Layer,
} from "@/lib/district-maps/layers-2024";
import type { SearchShape } from "@/lib/district-maps/search";
import type { MapView } from "@/lib/district-maps/url-state";
import type { ViewBox } from "@/lib/district-maps/viewbox";
import { MapCanvas } from "./MapCanvas";
import { PlacePanel } from "./PlacePanel";
import { ShapeList, type ListedDistrict } from "./ShapeList";
import { shapesOf, useMapFile } from "./map-data";

const PLACE_FRAME: ViewBox = { x: 0, y: 0, w: 960, h: 600 };

const KIND_OF_PLACE: Record<string, string> = {
  DC: "Federal district",
  AS: "Territory",
  GU: "Territory",
  MP: "Territory",
  PR: "Territory",
  VI: "Territory",
};

const DISTRICT_KICKER: Record<Layer, string> = {
  cd: "Congressional district",
  sldu: "State Senate district",
  sldl: "State House district",
  counties: "County",
};

const LIST_HEADING: Record<Layer, string> = {
  cd: "Congressional districts",
  sldu: "State Senate districts",
  sldl: "State House districts",
  counties: "Counties",
};

/** A shape's line in the list: "District 6", "At-large", "Belknap 1", "Kitsap County". */
function itemLabel(layer: Layer, s: Shape): string {
  if (layer === "counties") return s.n;
  return /^\d+$/.test(s.l) ? `District ${s.l}` : s.l;
}

/** A district's short name on a county's buttons: "6", "26", "At-large". */
function shortLabel(s: Shape): string {
  return s.l;
}

interface Props {
  view: MapView & { state: string; layer: Layer };
  onNation: () => void;
  onLayer: (layer: Layer) => void;
  onSelect: (g: string | null) => void;
  onSelectIn: (layer: Layer, g: string, county: string | null) => void;
  onClearCounty: () => void;
  onShapes: (shapes: SearchShape[]) => void;
}

export function StateView({ view, onNation, onLayer, onSelect, onSelectIn, onClearCounty, onShapes }: Props) {
  const st = view.state;
  const code = st.toUpperCase();
  const name = placeName(code) ?? code;
  const has = layersOf(st);
  const layer = view.layer;
  const missing = LAYERS.filter((l) => !has.includes(l));

  const [visited, setVisited] = useState<ReadonlySet<Layer>>(() => new Set([layer]));
  useEffect(() => {
    setVisited((v) => (v.has(layer) ? v : new Set([...v, layer])));
  }, [layer]);

  // ── The files ─────────────────────────────────────────────────────────────
  const baseFile = useMapFile(layerFile(st, "state"));
  const outline = useMemo(() => shapesOf(baseFile.topology, "state"), [baseFile.topology]);
  const cd = useMemo(() => shapesOf(baseFile.topology, "cd"), [baseFile.topology]);

  const wantCounties = has.includes("counties") && (visited.has("counties") || layer === "counties" || view.county !== null);
  const countiesFile = useMapFile(wantCounties ? layerFile(st, "counties") : null);
  const counties = useMemo(() => shapesOf(countiesFile.topology, "counties"), [countiesFile.topology]);

  const narrowCounty = view.county && counties ? counties.find((c) => c.g === view.county) ?? null : null;
  const layerShapesNow = layer === "cd" ? cd : layer === "counties" ? counties : null;
  const selectedCountyOnLayer = layer === "counties" && view.d && counties ? counties.find((c) => c.g === view.d) ?? null : null;
  // The county whose panel shows: one selected on the Counties tab, or the
  // searched county while nothing is selected.
  const countyForPanel = layer === "counties" ? selectedCountyOnLayer ?? (view.d ? null : narrowCounty) : view.d ? null : narrowCounty;

  const want = (l: "sldu" | "sldl") =>
    has.includes(l) && (visited.has(l) || layer === l || countyForPanel !== null);
  const slduFile = useMapFile(want("sldu") ? layerFile(st, "sldu") : null);
  const sldlFile = useMapFile(want("sldl") ? layerFile(st, "sldl") : null);
  const sldu = useMemo(() => shapesOf(slduFile.topology, "sldu"), [slduFile.topology]);
  const sldl = useMemo(() => shapesOf(sldlFile.topology, "sldl"), [sldlFile.topology]);

  const byLayer: Record<Layer, Shape[] | null> = { cd, sldu, sldl, counties };
  const errorOf: Record<Layer, boolean> = {
    cd: baseFile.error,
    sldu: slduFile.error,
    sldl: sldlFile.error,
    counties: countiesFile.error,
  };
  const shapes = layer === "sldu" ? sldu : layer === "sldl" ? sldl : layerShapesNow;
  const sorted = useMemo(() => (shapes ? sortByLabel(shapes) : null), [shapes]);
  const listed = useMemo(() => {
    if (layer !== "sldl" || !sldlFile.topology) return null;
    const raw = (sldlFile.topology as unknown as { listed?: ListedDistrict[] }).listed;
    return raw && raw.length ? [...raw].sort((a, b) => a.n.localeCompare(b.n, "en", { numeric: true })) : null;
  }, [layer, sldlFile.topology]);

  // ── A search's narrowing ─────────────────────────────────────────────────
  const lit = useMemo<ReadonlySet<string> | null>(() => {
    if (!narrowCounty) return null;
    if (layer === "counties") return new Set([narrowCounty.g]);
    return new Set(narrowCounty.d?.[layer] ?? []);
  }, [narrowCounty, layer]);

  // ── Unknown values from the URL are ignored once the file is in ──────────
  useEffect(() => {
    if (shapes && view.d && !shapes.some((s) => s.g === view.d)) onSelect(null);
  }, [shapes, view.d, onSelect]);
  useEffect(() => {
    if (counties && view.county && !counties.some((c) => c.g === view.county)) onClearCounty();
  }, [counties, view.county, onClearCounty]);

  // ── The open state's loaded districts, for the search box ────────────────
  const searchShapes = useMemo(() => {
    const out: SearchShape[] = [];
    for (const [l, list] of [["cd", cd], ["sldu", sldu], ["sldl", sldl]] as const) {
      if (list && has.includes(l)) for (const s of list) out.push({ layer: l, g: s.g, n: s.n, l: s.l });
    }
    return out;
    // `has` is derived from `st`, which keys this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cd, sldu, sldl]);
  useEffect(() => {
    onShapes(searchShapes);
  }, [searchShapes, onShapes]);
  useEffect(() => () => onShapes([]), [onShapes]);

  // ── The panel ────────────────────────────────────────────────────────────
  const selected = view.d && shapes ? shapes.find((s) => s.g === view.d) ?? null : null;
  const place = outline?.[0] ?? null;
  // A selection or a county from the URL whose file is still loading: hold
  // the panel rather than show (and read the holders of) the place itself.
  const pending = (view.d !== null && shapes === null) || (view.county !== null && counties === null);
  let panel: React.ReactNode = null;
  if (pending) {
    panel = (
      <section aria-label="Loading" className="border border-rule bg-card p-4">
        <p className="animate-pulse text-sm text-ink-soft">Loading…</p>
      </section>
    );
  } else if (countyForPanel) {
    panel = (
      <PlacePanel
        kicker={`County · ${name}`}
        name={countyForPanel.n}
        id={countyForPanel.id}
        holders={false}
        href={`/jurisdictions/${countyForPanel.id}`}
        hrefLabel="The county's page"
        onClear={selectedCountyOnLayer ? () => onSelect(null) : narrowCounty ? onClearCounty : null}
        clearLabel={selectedCountyOnLayer ? "Clear the selection" : "Clear the search"}
      >
        <CountyDistricts county={countyForPanel} has={has} byLayer={byLayer} onSelectIn={onSelectIn} />
      </PlacePanel>
    );
  } else if (selected && layer !== "counties") {
    panel = (
      <PlacePanel
        kicker={DISTRICT_KICKER[layer]}
        name={selected.n}
        id={selected.id}
        holders
        href={`/districts/${selected.id}`}
        hrefLabel="The district's page"
        onClear={() => onSelect(null)}
        clearLabel="Clear the selection"
      />
    );
  } else if (place) {
    panel = (
      <PlacePanel
        kicker={KIND_OF_PLACE[code] ?? "State"}
        name={name}
        id={place.id}
        holders
        href={`/jurisdictions/${place.id}`}
        hrefLabel={`${name}'s page`}
      />
    );
  }

  const layerPhrase = LIST_HEADING[layer].toLowerCase();

  return (
    <div>
      <div className="mb-3">
        <a
          href="/districts"
          onClick={(e) => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            onNation();
          }}
          className="inline-flex min-h-[40px] items-center text-sm font-semibold text-ink-soft hover:text-accent"
        >
          ← All states and territories
        </a>
        <h2 className="font-serif text-2xl font-semibold text-ink">{name}</h2>
      </div>

      <div role="group" aria-label="Layer" className="mb-2 flex flex-wrap gap-2">
        {has.map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={l === layer}
            onClick={() => onLayer(l)}
            className={`min-h-[40px] border px-3 text-sm font-medium ${
              l === layer ? "border-ink bg-ink text-paper" : "border-rule bg-card text-ink-soft hover:text-ink"
            }`}
          >
            {LAYER_LABEL[l]}
          </button>
        ))}
      </div>
      {missing.length > 0 ? (
        <p className="mb-2 text-xs text-ink-soft">
          Not drawn for {name}: {missing.map((l) => LAYER_LABEL[l]).join(", ")}.
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <MapCanvas
            base={PLACE_FRAME}
            resetKey={st}
            shapes={shapes}
            label={`Map of ${name}'s ${layerPhrase}. Each one is also listed as a button.`}
            selected={view.d}
            lit={lit}
            underlay={place?.path ?? null}
            overlay={narrowCounty?.path ?? null}
            onPick={onSelect}
            hint={`Pick a ${layer === "counties" ? "county" : "district"} on the map or from the list.`}
            error={errorOf[layer]}
          />
        </div>
        <div className="min-w-0 space-y-4">
          {panel}
          <ShapeList
            heading={LIST_HEADING[layer]}
            shapes={sorted}
            selected={view.d}
            lit={lit}
            litCaption={
              narrowCounty
                ? layer === "counties"
                  ? `The county you searched: ${narrowCounty.n}`
                  : `Districts that overlap ${narrowCounty.n}`
                : null
            }
            onClearLit={onClearCounty}
            onPick={(g) => onSelect(g)}
            itemLabel={(s) => itemLabel(layer, s)}
            listed={listed}
            listedLabel={(d) => d.n.replace(/^New Hampshire State House District /, "")}
          />
        </div>
      </div>
    </div>
  );
}

function CountyDistricts({
  county,
  has,
  byLayer,
  onSelectIn,
}: {
  county: Shape;
  has: readonly Layer[];
  byLayer: Record<Layer, Shape[] | null>;
  onSelectIn: (layer: Layer, g: string, county: string | null) => void;
}) {
  const layers = (["cd", "sldu", "sldl"] as const).filter((l) => has.includes(l));
  if (layers.length === 0) return null;
  return (
    <div className="mt-3">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-soft">Districts that overlap it</h4>
      <dl className="mt-1 space-y-2">
        {layers.map((l) => {
          const geoids = county.d?.[l] ?? [];
          const shapes = byLayer[l];
          const found = shapes ? sortByLabel(geoids.map((g) => shapes.find((s) => s.g === g)).filter((s): s is Shape => !!s)) : null;
          return (
            <div key={l}>
              <dt className="text-xs text-ink-soft">{LAYER_LABEL[l]}</dt>
              <dd className="mt-0.5 flex flex-wrap gap-1">
                {geoids.length === 0 ? (
                  <span className="text-sm text-ink-soft">None drawn.</span>
                ) : found === null ? (
                  <span className="animate-pulse text-sm text-ink-soft">Loading…</span>
                ) : (
                  found.map((s) => (
                    <button
                      key={s.g}
                      type="button"
                      onClick={() => onSelectIn(l, s.g, county.g)}
                      aria-label={`${LAYER_LABEL[l]}: ${s.n}`}
                      className="min-h-[40px] min-w-[40px] border border-rule bg-card px-2 text-sm font-medium text-ink hover:bg-paper-2"
                    >
                      {shortLabel(s)}
                    </button>
                  ))
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
