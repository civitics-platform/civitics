"use client";

/**
 * The state's congressional districts with the user's own marked (cc-455, K6
 * and K7). A click opens /districts at that district; it saves nothing. A
 * territory has no congressional shape, so its map is its outline alone.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { placeName } from "@/lib/us-places-list";
import { PLACE_FRAME } from "@/lib/district-maps/frame";
import { layerFile } from "@/lib/district-maps/layers-2024";
import { serializeView } from "@/lib/district-maps/url-state";
import { MapCanvas } from "../../districts/components/MapCanvas";
import { shapesOf, useShapes } from "../../districts/components/map-data";

export function YourStateMap({ state, yours }: { state: string; yours: ReadonlySet<string> }) {
  const router = useRouter();
  const st = state.toLowerCase();
  const name = placeName(state) ?? state;
  const { shapes, topology, error } = useShapes(layerFile(st, "cd"), "cd");
  const outline = shapesOf(topology, "state")?.[0]?.path ?? null;

  const onPick = useCallback(
    (g: string) => router.push(`/districts${serializeView({ state: st, layer: "cd", d: g, county: null })}`),
    [router, st],
  );

  return (
    <div className="max-w-xl">
      <MapCanvas
        base={PLACE_FRAME}
        resetKey={st}
        shapes={shapes}
        label={
          shapes?.length === 0
            ? `Outline of ${name}.`
            : `Map of ${name}'s congressional districts${yours.size > 0 ? ", with yours marked" : ""}.`
        }
        yours={yours}
        underlay={outline}
        onPick={onPick}
        hint={
          shapes?.length === 0
            ? "The Census files draw no congressional district here."
            : "Pick a district to see who holds it."
        }
        error={error}
        errorText="The map could not be read just now."
        noScriptText="The map needs JavaScript."
      />
    </div>
  );
}
