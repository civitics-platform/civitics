"use client";

import { useState } from "react";
import type { ComponentType } from "react";
import type { MultiPolygon, Polygon } from "geojson";

// The street map, on a button (cc-455, K2). Until it is pressed the page has
// loaded no mapbox-gl (about 450 kB) and no GeoJSON: the outline above it
// (DistrictOutline) is the picture every visitor gets. The press imports the
// map and reads GET /api/districts?id= side by side.
//
// Not next/dynamic({ ssr: false }): in the App Router that still pulls the
// chunk into the route's static prefetch graph, so mapbox-gl counted against
// the page's First Load JS. An `import()` inside a handler is invisible to it.

type StreetMapProps = { geometry: Polygon | MultiPolygon | null };

type Step =
  | { at: "closed" | "loading" | "failed" }
  | { at: "open"; Map: ComponentType<StreetMapProps>; geometry: Polygon | MultiPolygon };

export function DeferredDistrictMap({ id }: { id: string }) {
  const [step, setStep] = useState<Step>({ at: "closed" });

  async function show() {
    setStep({ at: "loading" });
    try {
      const [mod, res] = await Promise.all([
        import("./SingleDistrictMap"),
        fetch(`/api/districts?id=${encodeURIComponent(id)}`),
      ]);
      if (!res.ok) throw new Error(`/api/districts: ${res.status}`);
      const body = (await res.json()) as { features: Array<{ geometry: Polygon | MultiPolygon }> };
      const geometry = body.features[0]?.geometry;
      if (!geometry) throw new Error("/api/districts: no feature");
      setStep({ at: "open", Map: mod.SingleDistrictMap, geometry });
    } catch {
      setStep({ at: "failed" });
    }
  }

  if (step.at === "open") return <step.Map geometry={step.geometry} />;
  if (step.at === "loading") {
    return (
      <div
        role="status"
        className="flex h-[400px] w-full animate-pulse items-center justify-center rounded-lg border border-rule bg-paper-2 text-sm text-ink-soft"
      >
        Loading the street map…
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <button
        type="button"
        onClick={() => void show()}
        className="min-h-[40px] border border-ink bg-card px-4 text-sm font-semibold text-ink hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        Show street map
      </button>
      {step.at === "failed" ? (
        <p role="status" className="text-sm text-ink-soft">The street map could not be read just now.</p>
      ) : null}
    </div>
  );
}
