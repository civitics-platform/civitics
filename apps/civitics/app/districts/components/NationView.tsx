"use client";

/**
 * The national view (cc-411, P5): `us-states.json` at 975 × 610, a click on
 * a state opens it; under it six boxes for DC and the territories, each
 * drawing its own outline; beside it the 56 places as links — the server's
 * list, which is also the no-script path, opened in place when script runs.
 */

import type { ReactNode } from "react";
import { SMALL_PLACES, placeName } from "@/lib/us-places-list";
import type { ViewBox } from "@/lib/district-maps/viewbox";
import { MapCanvas } from "./MapCanvas";
import { useShapes } from "./map-data";

const NATION_FRAME: ViewBox = { x: 0, y: 0, w: 975, h: 610 };

interface Props {
  /** false until the explorer has read the URL: a deep link to a place fetches none of the nation's files */
  ready: boolean;
  onOpen: (code: string) => void;
  children: ReactNode;
}

export function NationView({ ready, onOpen, children }: Props) {
  const { shapes, error } = useShapes(ready ? "us-states.json" : null, "states");

  // A plain click on one of the server's links opens the place here; a
  // modified click (new tab, new window) is left to the browser.
  function onListClick(e: React.MouseEvent<HTMLElement>) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element ? e.target.closest("a[data-place]") : null;
    const code = a?.getAttribute("data-place");
    if (!code) return;
    e.preventDefault();
    onOpen(code);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div>
        <MapCanvas
          base={NATION_FRAME}
          shapes={shapes}
          label="Map of the 50 states and the District of Columbia. Every state, DC and territory is also listed as a link."
          onPick={onOpen}
          hint="Pick a state on the map or from the list."
          error={error}
          idle={!ready}
        />
        <div className="mt-3">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
            DC and the territories
          </h3>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {SMALL_PLACES.map((code) => (
              <SmallPlace key={code} code={code} ready={ready} onOpen={onOpen} />
            ))}
          </ul>
        </div>
      </div>
      <nav aria-label="States, DC and territories" onClick={onListClick}>
        {children}
      </nav>
    </div>
  );
}

function SmallPlace({ code, ready, onOpen }: { code: string; ready: boolean; onOpen: (code: string) => void }) {
  const { shapes } = useShapes(ready ? `${code.toLowerCase()}.json` : null, "state");
  const name = placeName(code) ?? code;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(code)}
        className="flex min-h-[40px] w-full flex-col items-center border border-rule bg-card p-1.5 text-center hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <svg viewBox="0 0 960 600" className="aspect-[8/5] w-full" aria-hidden="true">
          {shapes?.map((s) => (
            <path
              key={s.g}
              d={s.path}
              className="fill-paper-2 stroke-ink-soft/70"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <span className="mt-1 text-xs leading-tight text-ink">{name}</span>
      </button>
    </li>
  );
}
