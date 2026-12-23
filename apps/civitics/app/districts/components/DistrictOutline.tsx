"use client";

/**
 * A district's own picture (cc-455, K1): its layer's shapes with this one
 * filled, in a frame fitted to it with room for the neighbours, and beside it
 * the whole state with the district filled. One baked file, no database, no
 * map service; the street map is a button under it (DeferredDistrictMap).
 *
 * Both boxes take their height from the file frame's aspect, so nothing moves
 * when the file lands. A district no file draws (New Hampshire's floterials,
 * M12) shows its state and says so (K3).
 */

import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { fitFrame, PLACE_FRAME } from "@/lib/district-maps/frame";
import { shapeSource } from "@/lib/district-maps/jurisdiction-shape";
import { isMapPlace, layerFile, layerObject } from "@/lib/district-maps/layers-2024";
import { outlineOf } from "@/lib/district-maps/outline";
import { viewBoxString } from "@/lib/district-maps/viewbox";
import { MapCanvas } from "./MapCanvas";
import { shapesOf, useMapFile } from "./map-data";

const UNREAD = "The map could not be read just now.";
const NO_SCRIPT = "The map needs JavaScript.";
const NOT_DRAWN = "This district is listed, not drawn. The Census files hold the base districts only.";

interface Props {
  /** jurisdictions.id: the shape is the one that carries it */
  id: string;
  name: string;
  /** the state's postal code */
  state: string | null;
  stateName: string;
  /** `metadata.chamber`: congressional, upper or lower */
  chamber: string | null;
  /** a derived row: no file draws it, so only the state's outline is read */
  listedOnly: boolean;
}

export function DistrictOutline({ id, name, state, stateName: bareStateName, chamber, listedOnly }: Props) {
  const router = useRouter();
  const stateName = bareStateName === "District of Columbia" ? `the ${bareStateName}` : bareStateName;
  const source = listedOnly ? null : shapeSource({ type: "district", chamber }, state);
  const file = source?.file ?? (state && isMapPlace(state) ? layerFile(state, "state") : null);
  const object = source?.object ?? layerObject("state");

  const { topology, error } = useMapFile(file);
  const shapes = useMemo(() => shapesOf(topology, object), [topology, object]);
  const outline = useMemo(() => (topology ? outlineOf(topology, object) : null), [topology, object]);
  const own = source ? shapes?.find((s) => s.id === id) ?? null : null;
  const base = useMemo(() => (own ? fitFrame(own.bbox) : PLACE_FRAME), [own]);

  const onPick = useCallback(
    (g: string) => {
      const picked = shapes?.find((s) => s.g === g);
      if (picked && picked.id !== id) router.push(`/districts/${picked.id}`);
    },
    [shapes, id, router],
  );

  if (!source || (shapes && !own)) {
    return (
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
        {file ? (
          <div className="relative border border-rule bg-card" style={{ aspectRatio: `${PLACE_FRAME.w} / ${PLACE_FRAME.h}` }}>
            {outline ? (
              <svg
                role="img"
                aria-label={`Outline of ${stateName}`}
                viewBox={viewBoxString(PLACE_FRAME)}
                className="absolute inset-0 h-full w-full"
              >
                <path d={outline} className="fill-paper-2 stroke-ink-soft/60" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              </svg>
            ) : (
              <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-ink-soft">
                {error ? UNREAD : <span className="animate-pulse">Loading the map…</span>}
              </p>
            )}
          </div>
        ) : null}
        <p className="text-sm leading-relaxed text-ink-soft">{NOT_DRAWN}</p>
      </div>
    );
  }

  const alone = shapes?.length === 1;
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
      <div className="min-w-0">
        <MapCanvas
          // A new canvas when the file lands, so its first drawing is already fitted.
          key={own ? own.g : "loading"}
          base={base}
          shapes={shapes}
          label={
            alone
              ? `Map of ${name}, which is the whole of ${stateName}.`
              : `Map of ${name} among its neighbours. Every district of ${stateName} is listed on the Districts page.`
          }
          selected={own?.g ?? null}
          onPick={onPick}
          hint={alone ? `One district covers ${stateName}.` : "Pick a neighbouring district to open its page."}
          error={error}
          errorText={UNREAD}
          noScriptText={NO_SCRIPT}
        />
      </div>
      <figure className="max-w-[12rem] sm:mt-7">
        <svg
          role="img"
          aria-label={`Where ${name} is in ${stateName}`}
          viewBox={viewBoxString(PLACE_FRAME)}
          className="aspect-[8/5] w-full border border-rule bg-card"
          data-locator
        >
          {outline ? (
            <path d={outline} className="fill-paper-2 stroke-ink-soft/60" strokeWidth={0.75} vectorEffect="non-scaling-stroke" />
          ) : null}
          {own ? (
            <path
              d={own.path}
              data-g={own.g}
              className="fill-ink-soft stroke-ink"
              strokeWidth={1}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
        <figcaption className="mt-1 text-xs text-ink-soft">In {stateName}</figcaption>
      </figure>
    </div>
  );
}
