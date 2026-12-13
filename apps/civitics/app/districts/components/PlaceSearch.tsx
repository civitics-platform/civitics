"use client";

/**
 * The search box (cc-411, P10): the names we hold. `us-places.json` (states,
 * DC, territories, counties) is read on the box's first focus; inside an open
 * state the box also matches that state's loaded shapes by name and label.
 *
 * Picking a state-like place opens it. Picking a county narrows the map to
 * the districts it overlaps and selects none: a place we hold is not an
 * address, so only a click or the list picks a district.
 */

import { useId, useMemo, useRef, useState } from "react";
import { placeName } from "@/lib/us-places-list";
import { searchAll, STATE_LIKE_KINDS, type SearchResult, type SearchShape } from "@/lib/district-maps/search";
import { usePlaces } from "./map-data";

const KIND_LABEL: Record<string, string> = {
  state: "State",
  federal_district: "Federal district",
  territory: "Territory",
};

interface Props {
  shapes: readonly SearchShape[];
  layerLabel: (layer: string) => string;
  stateName: string | null;
  onPick: (result: SearchResult) => void;
}

function resultText(r: SearchResult, layerLabel: (layer: string) => string, stateName: string | null): [string, string] {
  if (r.type === "shape") return [r.shape.n, `${layerLabel(r.shape.layer)}${stateName ? ` · ${stateName}` : ""}`];
  const [kind, st, , name] = r.entry;
  if (STATE_LIKE_KINDS.has(kind)) return [name, KIND_LABEL[kind] ?? kind];
  return [name, placeName(st) ?? st];
}

export function PlaceSearch({ shapes, layerLabel, stateName, onPick }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [enabled, setEnabled] = useState(false);
  const places = usePlaces(enabled);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const listId = `${id}-results`;

  const results = useMemo(() => searchAll(places ?? [], shapes, query), [places, shapes, query]);
  const showList = open && query.trim().length > 0;

  function pick(r: SearchResult) {
    setQuery("");
    setOpen(false);
    setActive(0);
    inputRef.current?.blur();
    onPick(r);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, Math.max(0, results.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      const r = results[active] ?? results[0];
      if (showList && r) {
        e.preventDefault();
        pick(r);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const placeholder = stateName
    ? `Search a state, a county, or a district in ${stateName}…`
    : "Search a state or a county…";

  return (
    <div className="relative">
      <label htmlFor={`${id}-input`} className="sr-only">
        Search states, counties and districts
      </label>
      <input
        ref={inputRef}
        id={`${id}-input`}
        type="search"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && results[active] ? `${id}-opt-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={query}
        placeholder={placeholder}
        onFocus={() => {
          setEnabled(true);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className="min-h-[44px] w-full border border-rule bg-card px-3 py-2 text-base text-ink placeholder:text-ink-soft/70 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent sm:text-sm"
      />
      {showList ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Matches"
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-[60vh] overflow-y-auto border border-rule bg-card shadow-lg"
        >
          {results.length === 0 ? (
            <li className="px-3 py-3 text-sm text-ink-soft" role="presentation">
              {places ? "No state, county or district by that name." : "Reading the names…"}
            </li>
          ) : (
            results.map((r, i) => {
              const [main, sub] = resultText(r, layerLabel, stateName);
              return (
                <li
                  key={r.type === "shape" ? `s:${r.shape.layer}:${r.shape.g}` : `p:${r.entry[0]}:${r.entry[2]}`}
                  id={`${id}-opt-${i}`}
                  role="option"
                  aria-selected={i === active}
                  // mousedown would blur the input first and close the list
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(r)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex min-h-[44px] cursor-pointer flex-col justify-center px-3 py-1.5 ${i === active ? "bg-paper-2" : ""}`}
                >
                  <span className="text-sm font-medium text-ink">{main}</span>
                  <span className="text-xs text-ink-soft">{sub}</span>
                </li>
              );
            })
          )}
        </ul>
      ) : null}
    </div>
  );
}
