/**
 * The map's zoom and pan, as arithmetic on the SVG `viewBox` (cc-411, P6).
 *
 * Zooming in shrinks the viewBox around a fixed point; panning slides it.
 * Both are clamped so the view never leaves the base frame (the file's
 * `0 0 960 600`, or the nation's `0 0 975 610`) and never zooms out past it.
 * The aspect ratio is the base frame's throughout, so `preserveAspectRatio`'s
 * default (`xMidYMid meet`) maps it onto the element the same way at every zoom.
 */

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The deepest zoom: a sixteenth of the frame's width. */
export const MAX_ZOOM = 16;

export function viewBoxString(vb: ViewBox): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  return `${r(vb.x)} ${r(vb.y)} ${r(vb.w)} ${r(vb.h)}`;
}

/** How far in a viewBox is: 1 at the base frame, MAX_ZOOM at the deepest. */
export function zoomOf(vb: ViewBox, base: ViewBox): number {
  return base.w / vb.w;
}

/** Hold a viewBox inside the base frame, at a zoom between 1 and MAX_ZOOM, in the base's aspect. */
export function clampViewBox(vb: ViewBox, base: ViewBox): ViewBox {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, base.w / vb.w));
  const w = base.w / zoom;
  const h = base.h / zoom;
  const x = Math.min(base.x + base.w - w, Math.max(base.x, vb.x));
  const y = Math.min(base.y + base.h - h, Math.max(base.y, vb.y));
  return { x, y, w, h };
}

/**
 * Zoom by `factor` (> 1 in, < 1 out) keeping the frame point (px, py) where
 * it is on screen, then clamp.
 */
export function zoomAt(vb: ViewBox, base: ViewBox, factor: number, px: number, py: number): ViewBox {
  const target = Math.min(MAX_ZOOM, Math.max(1, zoomOf(vb, base) * factor));
  const real = target / zoomOf(vb, base);
  const w = vb.w / real;
  const h = vb.h / real;
  const x = px - (px - vb.x) / real;
  const y = py - (py - vb.y) / real;
  return clampViewBox({ x, y, w, h }, base);
}

/** Zoom by `factor` around the centre of the current view (the + and − buttons). */
export function zoomCentre(vb: ViewBox, base: ViewBox, factor: number): ViewBox {
  return zoomAt(vb, base, factor, vb.x + vb.w / 2, vb.y + vb.h / 2);
}

/** Slide the view by (dx, dy) frame units (a drag moves the map with the pointer, so the view moves the other way). */
export function panBy(vb: ViewBox, base: ViewBox, dx: number, dy: number): ViewBox {
  return clampViewBox({ x: vb.x - dx, y: vb.y - dy, w: vb.w, h: vb.h }, base);
}

export interface ElementRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Frame units per screen pixel under `xMidYMid meet`. */
function unitsPerPixel(rect: ElementRect, vb: ViewBox): number {
  const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
  return scale > 0 ? 1 / scale : 0;
}

/** A client (screen) point → the frame point under it, for an `<svg>` laid out at `rect`. */
export function clientToFrame(rect: ElementRect, vb: ViewBox, clientX: number, clientY: number): { x: number; y: number } {
  const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
  if (!(scale > 0)) return { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 };
  const offX = (rect.width - vb.w * scale) / 2;
  const offY = (rect.height - vb.h * scale) / 2;
  return {
    x: vb.x + (clientX - rect.left - offX) / scale,
    y: vb.y + (clientY - rect.top - offY) / scale,
  };
}

/** A client-pixel distance → frame units. */
export function clientDeltaToFrame(rect: ElementRect, vb: ViewBox, dx: number, dy: number): { dx: number; dy: number } {
  const k = unitsPerPixel(rect, vb);
  return { dx: dx * k, dy: dy * k };
}
