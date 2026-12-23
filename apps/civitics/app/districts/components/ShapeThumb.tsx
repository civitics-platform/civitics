/**
 * One shape in its own box, unzoomed (cc-455, K6): the picture beside a
 * district's name on the Desk. Decoration beside a link that already names
 * the place, so it is hidden from a screen reader.
 */
import type { Shape } from "@/lib/district-maps/decode";

export function ShapeThumb({ shape, className }: { shape: Shape; className?: string }) {
  const [x0, y0, x1, y1] = shape.bbox;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.04;
  return (
    <svg
      viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`}
      className={className}
      aria-hidden="true"
      data-thumb={shape.g}
    >
      <path
        d={shape.path}
        className="fill-paper-2 stroke-ink-soft/70"
        strokeWidth={1}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
