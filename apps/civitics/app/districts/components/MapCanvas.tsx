"use client";

/**
 * One drawing made of plain SVG paths (cc-411, design P5/P6/P12).
 *
 * Zoom by wheel, pinch and the three buttons, all moving the `viewBox`
 * (src/lib/district-maps/viewbox.ts); a drag pans once zoomed in. Strokes do
 * not scale. The buttons sit over the drawing's corner from `sm` up and in a
 * row under it on a phone, where they covered the Northeast (cc-458).
 * The `svg` is `role="img"` and its shapes are not tab stops: the
 * list beside every map is the keyboard and screen-reader path.
 *
 * Nothing is painted (M8): one neutral fill, one hover, one selected, one
 * "lit by search", one dimmed, one "yours" (cc-455: the viewer's own district
 * on their Desk), all from the app's tokens — no data colour, no red against
 * blue. "Yours" is teal: `accent` and `civic-blue` are the party badges and
 * amber is the search's.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Shape } from "@/lib/district-maps/decode";
import { shapeStatus, type ShapeStatus } from "@/lib/district-maps/shape-status";
import {
  clientDeltaToFrame,
  clientToFrame,
  panBy,
  viewBoxString,
  zoomAt,
  zoomCentre,
  zoomOf,
  MAX_ZOOM,
  type ViewBox,
} from "@/lib/district-maps/viewbox";

const FILL: Record<ShapeStatus, string> = {
  base: "fill-paper-2 stroke-ink-soft/50",
  lit: "fill-amber/60 stroke-ink-soft/80",
  dim: "fill-paper-2/40 stroke-ink-soft/25",
  yours: "fill-viz-2/50 stroke-viz-2",
  selected: "fill-ink-soft stroke-ink",
};

/** The key to "yours", for the line that names it: the mark is never colour alone. */
export function YoursSwatch() {
  return <span aria-hidden="true" className="inline-block h-3 w-3 shrink-0 border border-viz-2 bg-viz-2/50" />;
}

export interface MapCanvasProps {
  base: ViewBox;
  shapes: readonly Shape[] | null;
  /** the svg's accessible name */
  label: string;
  selected?: string | null;
  /** the GEOIDs a search lit; null when no search narrows the map */
  lit?: ReadonlySet<string> | null;
  /** the GEOIDs of the viewer's own district(s), marked in their own paint */
  yours?: ReadonlySet<string> | null;
  /** a path drawn under the shapes (a state's outline) */
  underlay?: string | null;
  /** a path drawn over the shapes, unfilled (a searched county's outline) */
  overlay?: string | null;
  onPick: (g: string) => void;
  /** the hover line's text for a shape */
  hoverText?: (shape: Shape) => string;
  /** the hover line when nothing is under the pointer */
  hint: string;
  /** changing it resets the zoom */
  resetKey?: string;
  error?: boolean;
  /** what the box says when the file could not be read */
  errorText?: string;
  /** what the box says with script off */
  noScriptText?: string;
  /** nothing has been asked for yet (before the URL is read): no loading line, so script-off reads only the noscript line */
  idle?: boolean;
}

export function MapCanvas({
  base,
  shapes,
  label,
  selected = null,
  lit = null,
  yours = null,
  underlay = null,
  overlay = null,
  onPick,
  hoverText,
  hint,
  resetKey,
  error = false,
  errorText = "The map could not be read. The list still names every place.",
  noScriptText = "The map needs JavaScript. Every state, DC and territory is listed with it.",
  idle = false,
}: MapCanvasProps) {
  const [vb, setVb] = useState<ViewBox>(base);
  const [hover, setHover] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const vbRef = useRef(vb);
  vbRef.current = vb;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const pinch = useRef<number | null>(null);

  useEffect(() => {
    setVb(base);
    setHover(null);
  }, [base, resetKey]);

  const zoom = zoomOf(vb, base);
  const zoomed = zoom > 1.0001;
  const hasSvg = shapes !== null;

  // Wheel zoom: a non-passive listener, so the page does not scroll under the
  // map while it zooms. At the frame (or the deepest zoom) the wheel is left
  // to the page, so the map never traps a scroll it cannot use.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      const current = vbRef.current;
      const z = zoomOf(current, base);
      const inward = e.deltaY < 0;
      if ((!inward && z <= 1.0001) || (inward && z >= MAX_ZOOM - 0.0001)) return;
      e.preventDefault();
      const p = clientToFrame(svg.getBoundingClientRect(), current, e.clientX, e.clientY);
      const step = e.deltaMode === 1 ? 0.05 : 0.0015;
      setVb(zoomAt(current, base, Math.exp(-e.deltaY * step), p.x, p.y));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
    // hasSvg: the svg mounts only once the shapes are in.
  }, [base, hasSvg]);

  const gOf = (target: EventTarget | null): string | null => {
    const el = target instanceof Element ? target.closest("[data-g]") : null;
    return el?.getAttribute("data-g") ?? null;
  };

  const onPointerDown = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      start.current = { x: e.clientX, y: e.clientY };
      dragged.current = false;
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      dragged.current = true;
    }
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const svg = svgRef.current;
      if (e.pointerType === "mouse" && pointers.current.size === 0) setHover(gOf(e.target));
      const prev = pointers.current.get(e.pointerId);
      if (!prev || !svg) return;
      const rect = svg.getBoundingClientRect();
      const current = vbRef.current;
      if (pointers.current.size === 1) {
        const s = start.current;
        if (!dragged.current && s && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 5) return;
        if (zoomOf(current, base) <= 1.0001) return;
        if (!dragged.current) {
          dragged.current = true;
          svg.setPointerCapture?.(e.pointerId);
        }
        const d = clientDeltaToFrame(rect, current, e.clientX - prev.x, e.clientY - prev.y);
        setVb(panBy(current, base, d.dx, d.dy));
      } else if (pointers.current.size === 2 && pinch.current) {
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [a, b] = [...pointers.current.values()];
        const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        const mid = clientToFrame(rect, current, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
        setVb(zoomAt(current, base, dist / pinch.current, mid.x, mid.y));
        pinch.current = dist;
        return;
      }
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    },
    [base],
  );

  const endPointer = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  }, []);

  const onClick = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (dragged.current) {
        dragged.current = false;
        return;
      }
      const g = gOf(e.target);
      if (g) onPick(g);
    },
    [onPick],
  );

  const paths = useMemo(
    () =>
      (shapes ?? []).map((s) => {
        const status = shapeStatus(s.g, { selected, yours, lit });
        return (
          <path
            key={s.g}
            d={s.path}
            data-g={s.g}
            data-status={status}
            className={`${FILL[status]} cursor-pointer`}
            strokeWidth={status === "selected" || status === "yours" ? 1.5 : 0.75}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        );
      }),
    [shapes, selected, yours, lit],
  );

  const selectedShape = selected ? shapes?.find((s) => s.g === selected) ?? null : null;
  const hoverShape = hover ? shapes?.find((s) => s.g === hover) ?? null : null;
  const caption = hoverShape ? (hoverText ? hoverText(hoverShape) : hoverShape.n) : hint;

  const button =
    "flex h-10 w-10 items-center justify-center border border-rule bg-card text-lg leading-none text-ink hover:bg-paper-2 disabled:text-ink-faint disabled:hover:bg-card";

  return (
    <div className="relative">
      <p className="mb-1 min-h-[1.5rem] truncate text-sm text-ink-soft" aria-hidden="true">
        {caption}
      </p>
      <div className="relative">
        <div className="relative border border-rule bg-card" style={{ aspectRatio: `${base.w} / ${base.h}` }}>
          {shapes ? (
            <svg
              ref={svgRef}
              role="img"
              aria-label={label}
              viewBox={viewBoxString(vb)}
              className={`absolute inset-0 h-full w-full select-none ${zoomed ? "cursor-grab active:cursor-grabbing" : ""}`}
              style={{ touchAction: zoomed ? "none" : "pan-y" }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endPointer}
              onPointerCancel={endPointer}
              onPointerLeave={(e) => {
                if (e.pointerType === "mouse") setHover(null);
              }}
              onClick={onClick}
            >
              {underlay ? (
                <path
                  d={underlay}
                  className="fill-paper-2 stroke-ink-soft/60"
                  strokeWidth={0.75}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              ) : null}
              <g>{paths}</g>
              {selectedShape ? (
                <path
                  d={selectedShape.path}
                  className="fill-none stroke-ink"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              ) : null}
              {overlay ? (
                <path
                  d={overlay}
                  data-overlay="county"
                  className="fill-none stroke-ink"
                  strokeWidth={2.5}
                  strokeDasharray="6 3"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              ) : null}
              {hoverShape ? (
                <path
                  d={hoverShape.path}
                  className="fill-ink/10 stroke-ink"
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              ) : null}
            </svg>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-ink-soft">
              {error ? (
                errorText
              ) : (
                <>
                  {idle ? null : (
                    <span className="animate-pulse" aria-hidden="true">Loading the map…</span>
                  )}
                  <noscript>{noScriptText}</noscript>
                </>
              )}
            </div>
          )}
        </div>
        {/* The row's height is held while the file loads, so nothing under the map moves. */}
        <div className="mt-1 h-10 sm:absolute sm:right-[9px] sm:top-[9px] sm:mt-0 sm:h-auto">
          {shapes ? (
            <div className="flex justify-end gap-1 sm:flex-col" role="group" aria-label="Zoom">
              <button type="button" className={button} aria-label="Zoom in" disabled={zoom >= MAX_ZOOM - 0.0001} onClick={() => setVb((v) => zoomCentre(v, base, 2))}>
                +
              </button>
              <button type="button" className={button} aria-label="Zoom out" disabled={!zoomed} onClick={() => setVb((v) => zoomCentre(v, base, 0.5))}>
                −
              </button>
              <button type="button" className={`${button} text-xs`} aria-label="Reset zoom" disabled={!zoomed} onClick={() => setVb(base)}>
                ⟲
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
