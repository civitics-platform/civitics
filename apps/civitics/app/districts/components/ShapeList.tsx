"use client";

/**
 * The list beside every map (cc-411, P7): the layer's shapes as buttons, in
 * natural order of their label, each selecting its shape exactly as a click
 * on the map does. It is the keyboard and screen-reader path, and the answer
 * for a district too small to click.
 *
 * When a county search narrows the map, the list holds the lit shapes under
 * "Districts that overlap <county>" with a button that clears it.
 */

import Link from "next/link";
import type { Shape } from "@/lib/district-maps/decode";

export interface ListedDistrict {
  id: string;
  n: string;
}

interface Props {
  heading: string;
  shapes: readonly Shape[] | null;
  selected: string | null;
  lit: ReadonlySet<string> | null;
  litCaption: string | null;
  onClearLit: () => void;
  onPick: (g: string) => void;
  itemLabel: (shape: Shape) => string;
  /** New Hampshire's floterials: listed, not drawn */
  listed?: readonly ListedDistrict[] | null;
  listedLabel?: (d: ListedDistrict) => string;
}

const ITEM =
  "flex min-h-[40px] w-full items-center px-3 py-2 text-left text-sm text-ink hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent";

export function ShapeList({
  heading,
  shapes,
  selected,
  lit,
  litCaption,
  onClearLit,
  onPick,
  itemLabel,
  listed,
  listedLabel,
}: Props) {
  const shown = shapes ? (lit ? shapes.filter((s) => lit.has(s.g)) : shapes) : null;
  const hidden = shapes && lit ? shapes.length - (shown?.length ?? 0) : 0;

  return (
    <section aria-label={heading} className="border border-rule bg-card">
      <h3 className="border-b border-rule px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
        {heading}
      </h3>
      {lit && litCaption ? (
        <div className="flex items-center justify-between gap-2 border-b border-rule bg-amber/15 px-3 py-1">
          <p className="text-sm text-ink">{litCaption}</p>
          <button
            type="button"
            onClick={onClearLit}
            className="min-h-[40px] shrink-0 px-2 text-sm font-medium text-ink underline underline-offset-2 hover:text-accent"
          >
            Clear
          </button>
        </div>
      ) : null}
      <div className="max-h-[22rem] overflow-y-auto lg:max-h-[26rem]">
        {shown === null ? (
          <p className="px-3 py-3 text-sm text-ink-soft">Loading the list…</p>
        ) : shown.length === 0 ? (
          <p className="px-3 py-3 text-sm text-ink-soft">None on this layer.</p>
        ) : (
          <ul className="divide-y divide-rule/60">
            {shown.map((s) => (
              <li key={s.g}>
                <button
                  type="button"
                  aria-pressed={s.g === selected}
                  data-g={s.g}
                  onClick={() => onPick(s.g)}
                  className={`${ITEM} ${s.g === selected ? "bg-ink-soft font-semibold text-paper hover:bg-ink-soft" : ""}`}
                >
                  {itemLabel(s)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {hidden > 0 ? (
          <p className="border-t border-rule px-3 py-2 text-xs text-ink-soft">
            {hidden} other{hidden === 1 ? "" : "s"} on this layer: clear to list {hidden === 1 ? "it" : "them"}.
          </p>
        ) : null}
        {listed && listed.length > 0 && !lit ? (
          <div className="border-t border-rule">
            <h4 className="px-3 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-soft">
              Floterial districts (listed, not drawn)
            </h4>
            <p className="px-3 pb-1 pt-1 text-xs text-ink-soft">
              Each one overlaps several of the districts above; its page names who holds it.
            </p>
            <ul className="divide-y divide-rule/60">
              {listed.map((d) => (
                <li key={d.id}>
                  <Link href={`/districts/${d.id}`} className={`${ITEM} underline-offset-2 hover:underline`}>
                    {listedLabel ? listedLabel(d) : d.n}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
