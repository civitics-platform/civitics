"use client";

/**
 * The saved pair the Desk's header prints under the user's name (cc-458, L5).
 *
 * The header is above the picker and rendered on the server, so its line used
 * to keep the old pick until a reload. Both now read one value: the page puts
 * the stored pair in, and `DeskDistrictPicker` replaces it when the picker
 * says a pick is saved. Nothing is fetched and no route is refreshed.
 */

import { createContext, useContext, useState, type ReactNode } from "react";
import { homeLine, type SavedPair } from "@/lib/district-maps/saved-pair";
import { DistrictPicker } from "./DistrictPicker";

const HomePair = createContext<{ pair: SavedPair | null; setPair: (pair: SavedPair | null) => void }>({
  pair: null,
  setPair: () => undefined,
});

export function HomePairProvider({ initial, children }: { initial: SavedPair | null; children: ReactNode }) {
  const [pair, setPair] = useState(initial);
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

/** The picker, telling the header of each save. */
export function DeskDistrictPicker(props: { initialState: string | null; initialDistrict: number | null }) {
  const { setPair } = useContext(HomePair);
  return <DistrictPicker {...props} onSaved={setPair} />;
}
