"use client";

/**
 * /districts' one client island (cc-411, P2): the search box, then the
 * nation or one place. It holds the view and mirrors it into the URL
 * (P11: `history.replaceState`, read once after mount); the server page
 * never reads it, so the page stays one static, edge-cached document.
 *
 * `children` is the server's list of the 56 places as links: beside the
 * national map it is that map's list, and with script off it is the page.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { placeName } from "@/lib/us-places-list";
import { defaultLayer, LAYER_LABEL, layersOf, type Layer } from "@/lib/district-maps/layers-2024";
import { STATE_LIKE_KINDS, type SearchResult, type SearchShape } from "@/lib/district-maps/search";
import { NATION, parseView, serializeView, type MapView } from "@/lib/district-maps/url-state";
import { NationView } from "./NationView";
import { PlaceSearch } from "./PlaceSearch";
import { StateView } from "./StateView";

const layerLabel = (l: string) => LAYER_LABEL[l as Layer] ?? l;

export function DistrictExplorer({ children }: { children: ReactNode }) {
  const [view, setView] = useState<MapView>(NATION);
  const [ready, setReady] = useState(false);
  const [shapes, setShapes] = useState<SearchShape[]>([]);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setView(parseView(window.location.search));
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const url = `${window.location.pathname}${serializeView(view)}${window.location.hash}`;
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, "", url);
    }
  }, [view, ready]);

  const bringIntoView = useCallback(() => {
    const el = topRef.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  }, []);

  const openPlace = useCallback(
    (code: string, county: string | null = null) => {
      const st = code.toLowerCase();
      setView((v) => {
        const has = layersOf(st);
        const layer = v.layer && has.includes(v.layer) ? v.layer : defaultLayer(st);
        return { state: st, layer, d: null, county };
      });
      bringIntoView();
    },
    [bringIntoView],
  );

  const onNation = useCallback(() => {
    setView(NATION);
    bringIntoView();
  }, [bringIntoView]);
  const onLayer = useCallback((layer: Layer) => setView((v) => ({ ...v, layer, d: null })), []);
  const onSelect = useCallback((g: string | null) => setView((v) => ({ ...v, d: g })), []);
  const onSelectIn = useCallback(
    (layer: Layer, g: string, county: string | null) => setView((v) => ({ ...v, layer, d: g, county })),
    [],
  );
  const onClearCounty = useCallback(() => setView((v) => ({ ...v, county: null })), []);

  const onSearchPick = useCallback(
    (r: SearchResult) => {
      if (r.type === "shape") {
        // A district picked by its name: the list's choice, typed.
        setView((v) => ({ ...v, layer: r.shape.layer as Layer, d: r.shape.g }));
        return;
      }
      const [kind, st, key] = r.entry;
      if (STATE_LIKE_KINDS.has(kind)) openPlace(st);
      // A county opens its state narrowed to it; no district is selected.
      else openPlace(st, key);
    },
    [openPlace],
  );

  const open = view.state && view.layer ? (view as MapView & { state: string; layer: Layer }) : null;

  return (
    <div ref={topRef} className="scroll-mt-4">
      <div className="mb-4 min-h-[44px]">
        {ready ? (
          <PlaceSearch
            shapes={open ? shapes : []}
            layerLabel={layerLabel}
            stateName={open ? placeName(open.state) : null}
            onPick={onSearchPick}
          />
        ) : null}
      </div>
      {open ? (
        <StateView
          key={open.state}
          view={open}
          onNation={onNation}
          onLayer={onLayer}
          onSelect={onSelect}
          onSelectIn={onSelectIn}
          onClearCounty={onClearCounty}
          onShapes={setShapes}
        />
      ) : (
        <NationView ready={ready} onOpen={(code) => openPlace(code)}>
          {children}
        </NationView>
      )}
    </div>
  );
}
