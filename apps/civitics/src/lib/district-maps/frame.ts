/**
 * A frame fitted to one shape, inside its file's frame (cc-455, K1).
 *
 * The district page opens on its district with room for the neighbours: the
 * bounding box grown by its own size on each side, held to the file frame's
 * aspect (so the box on the page keeps one height, known before the file
 * lands) and kept inside the frame. It never opens deeper than /districts
 * zooms: the shapes are simplified to about a pixel of the whole frame, so a
 * city seat a few units wide is shown among its neighbours, not blown up.
 */
import { MAX_ZOOM, type ViewBox } from "./viewbox";

/** Every per-state file's frame. */
export const PLACE_FRAME: ViewBox = { x: 0, y: 0, w: 960, h: 600 };

export type Bbox = readonly [minX: number, minY: number, maxX: number, maxY: number];

export function fitFrame(bbox: Bbox, frame: ViewBox = PLACE_FRAME): ViewBox {
  const [minX, minY, maxX, maxY] = bbox;
  const aspect = frame.w / frame.h;
  // Three times the shape each way, in the frame's aspect.
  const wanted = Math.max((maxX - minX) * 3, (maxY - minY) * 3 * aspect, frame.w / MAX_ZOOM);
  const w = Math.min(frame.w, wanted);
  const h = w / aspect;
  const inside = (centre: number, size: number, start: number, length: number) =>
    Math.min(start + length - size, Math.max(start, centre - size / 2));
  return {
    x: inside((minX + maxX) / 2, w, frame.x, frame.w),
    y: inside((minY + maxY) / 2, h, frame.y, frame.h),
    w,
    h,
  };
}
