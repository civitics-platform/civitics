/**
 * The pair the Desk's page was rendered with, and the pick that replaced it
 * (cc-465, FIX-1539). See `app/desk/components/HomePair.tsx` for why.
 *
 * Keyed by the object, not by the user or the time: the client router's kept
 * copy of the page holds the very object the pick was made on, and a page
 * rendered anew never does. Nothing outlives the page's JavaScript context.
 */
import type { SavedPair } from "./saved-pair";

/** One object per server render of the Desk, with or without a saved pair. */
export interface StoredPair {
  readonly pair: SavedPair | null;
}

const superseded = new WeakMap<StoredPair, SavedPair | null>();

/** A save made on the page `stored` came with. null is a cleared pair. */
export function supersede(stored: StoredPair, pair: SavedPair | null): void {
  superseded.set(stored, pair);
}

/** The pair to show for that page now. */
export function currentPair(stored: StoredPair): SavedPair | null {
  return superseded.has(stored) ? (superseded.get(stored) ?? null) : stored.pair;
}
