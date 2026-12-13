"use client";

/**
 * The panel (cc-411, P8): the selected shape's name, who holds it (P9, the
 * public holders route), a link to its page and, for a county, its districts
 * by layer as buttons. With nothing selected it is the open place itself: a
 * state's Senators, DC's or a territory's delegate.
 *
 * It names who holds a seat; it never says the seat is the viewer's.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { useHolders } from "./map-data";

function partyLabel(party: string | null): string | null {
  if (!party) return null;
  const p = party.trim();
  return p ? p.charAt(0).toUpperCase() + p.slice(1) : null;
}

interface Props {
  /** the kicker over the name: "Congressional district", "County", "State" */
  kicker: string;
  name: string;
  /** jurisdictions.id: read its holders when `holders` is set */
  id: string;
  holders: boolean;
  href: string;
  hrefLabel: string;
  onClear?: (() => void) | null;
  clearLabel?: string;
  children?: ReactNode;
}

export function PlacePanel({ kicker, name, id, holders, href, hrefLabel, onClear, clearLabel, children }: Props) {
  const { data, error } = useHolders(holders ? id : null);

  return (
    <section aria-label={name} className="border border-rule bg-card p-4" data-panel-id={id}>
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{kicker}</p>
      <h3 className="mt-1 font-serif text-xl font-semibold leading-snug text-ink">{name}</h3>

      {holders ? (
        <div className="mt-3" aria-live="polite">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-soft">Held by</h4>
          {error ? (
            <p className="mt-1 text-sm text-ink-soft">Who holds this could not be read just now.</p>
          ) : !data ? (
            <p className="mt-1 animate-pulse text-sm text-ink-soft">Reading the record…</p>
          ) : data.holders.length === 0 ? (
            <p className="mt-1 text-sm text-ink-soft">No current holder on record.</p>
          ) : (
            <ul className="mt-1" data-holders>
              {data.holders.map((h) => (
                <li key={h.id}>
                  <Link href={`/officials/${h.id}`} className="group flex min-h-[40px] flex-col justify-center py-1 text-sm">
                    <span className="font-semibold text-ink underline-offset-2 group-hover:text-accent group-hover:underline">
                      {h.full_name}
                    </span>
                    <span className="text-xs text-ink-soft">
                      {[h.role_title, partyLabel(h.party)].filter(Boolean).join(" · ")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {children}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <Link
          href={href}
          className="inline-flex min-h-[40px] items-center border-b border-ink font-semibold text-ink hover:border-accent hover:text-accent"
        >
          {hrefLabel} <span className="ml-1 text-accent">→</span>
        </Link>
        {onClear ? (
          <button
            type="button"
            onClick={onClear}
            className="min-h-[40px] text-ink-soft underline underline-offset-2 hover:text-ink"
          >
            {clearLabel ?? "Clear"}
          </button>
        ) : null}
      </div>
    </section>
  );
}
