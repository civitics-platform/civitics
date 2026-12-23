"use client";

/**
 * "Your districts" for a verified user (cc-455, K6): their state's map with
 * their congressional district marked, then one link per granted jurisdiction
 * with a picture of it. The rows come from the grants on the server
 * (readUserDistricts); the pictures are the baked files, matched by id.
 *
 * `<st>.json` (the outline and the congressional districts) loads first and
 * the other files after it. A row no file draws (a floterial, M12) keeps its
 * link and has no picture.
 */

import { useMemo } from "react";
import { shapeSource } from "@/lib/district-maps/jurisdiction-shape";
import { isMapPlace, layerFile } from "@/lib/district-maps/layers-2024";
import { YoursSwatch } from "../../districts/components/MapCanvas";
import { shapesOf, useMapFile, useShapes } from "../../districts/components/map-data";
import { ShapeThumb } from "../../districts/components/ShapeThumb";
import type { DeskDistrict } from "./VerificationModule";
import { YourStateMap } from "./YourStateMap";

export function DeskDistricts({ state, districts }: { state: string | null; districts: DeskDistrict[] }) {
  const place = state && isMapPlace(state) ? state : null;
  const base = useMapFile(place ? layerFile(place, "state") : null);
  const settled = base.topology !== null || base.error;

  const marked = useMemo(() => {
    const ids = new Set(districts.map((d) => d.id));
    return (shapesOf(base.topology, "cd") ?? []).filter((s) => ids.has(s.id));
  }, [base.topology, districts]);
  const yours = useMemo(() => new Set(marked.map((s) => s.g)), [marked]);

  return (
    <>
      {place ? (
        <div className="mt-3">
          <YourStateMap state={place} yours={yours} />
          <p className="mt-2 flex min-h-[1.25rem] items-center gap-2 text-sm text-ink">
            {marked.length > 0 ? (
              <>
                <YoursSwatch /> Yours: {marked.map((s) => s.n).join(", ")}
              </>
            ) : null}
          </p>
        </div>
      ) : null}
      <ul className="mt-3 divide-y divide-rule">
        {districts.map((d) => (
          <DistrictRow key={d.id} district={d} state={place} settled={settled} />
        ))}
      </ul>
    </>
  );
}

function DistrictRow({ district, state, settled }: { district: DeskDistrict; state: string | null; settled: boolean }) {
  const source = shapeSource(district, state);
  const inBase = source?.layer === "state" || source?.layer === "cd";
  const { shapes } = useShapes(source && (inBase || settled) ? source.file : null, source?.object ?? "");
  const shape = shapes?.find((s) => s.id === district.id) ?? null;

  return (
    <li className="py-1">
      <a href={district.href} className="group flex min-h-[44px] items-center gap-3 text-sm font-medium text-ink hover:text-accent">
        {/* The slot is held while a file loads, so the names do not move. */}
        <span className="flex h-10 w-14 shrink-0 items-center justify-center">
          {shape ? <ShapeThumb shape={shape} className="h-full w-full" /> : null}
        </span>
        <span>{district.name}</span>
      </a>
    </li>
  );
}
