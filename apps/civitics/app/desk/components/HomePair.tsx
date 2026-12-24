"use client";

/**
 * The saved pair the Desk's header prints under the user's name (cc-458, L5).
 *
 * The header is above the picker and rendered on the server, so its line used
 * to keep the old pick until a reload. Both now read one value: the page puts
 * the stored pair in, and `DeskDistrictPicker` replaces it when the picker
 * says a pick is saved. Nothing is fetched and no route is refreshed.
 *
 * BACK (cc-465, FIX-1539). Leaving the Desk by a client navigation (its map
 * goes to /districts) and pressing Back shows the page the client router kept:
 * the same props, made before the pick, with no request to /desk. So a pick
 * also marks the copy it was made on: `stored` is one object per render of the
 * page on the server, the router hands the same object back with its kept
 * copy, and `superseded` holds the pair that replaced it. A page rendered
 * anew brings a new object, which nothing has superseded, so a pick made in
 * another tab, or another user's Desk, is never covered by an old one.
 */

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { homeLine, type SavedPair } from "@/lib/district-maps/saved-pair";
import { currentPair, supersede, type StoredPair } from "@/lib/district-maps/stored-pair";
import { DistrictPicker } from "./DistrictPicker";

const HomePair = createContext<{ pair: SavedPair | null; setPair: (pair: SavedPair | null) => void }>({
  pair: null,
  setPair: () => undefined,
});

export function HomePairProvider({ stored, children }: { stored: StoredPair; children: ReactNode }) {
  const [pair, setShown] = useState(() => currentPair(stored));
  const setPair = useCallback(
    (next: SavedPair | null) => {
      supersede(stored, next);
      setShown(next);
    },
    [stored],
  );
  return <HomePair.Provider value={{ pair, setPair }}>{children}</HomePair.Provider>;
}

/** The header's line for a user who has not verified: "WA-6", or nothing with no pick. */
export function HomeLine() {
  const line = homeLine(useContext(HomePair).pair);
  return line ? (
    <p className="mt-1 text-sm text-ink-soft" data-home-line>
      {line}
    </p>
  ) : null;
}

/**
 * The picker, telling the header of each save. It starts from the pair as it
 * is when it mounts and keeps its own state from there: handed the live pair,
 * it would read the representatives a second time after each pick.
 */
export function DeskDistrictPicker() {
  const { pair, setPair } = useContext(HomePair);
  const [first] = useState(pair);
  return (
    <DistrictPicker
      initialState={first?.home_state ?? null}
      initialDistrict={first?.home_district ?? null}
      onSaved={setPair}
    />
  );
}
