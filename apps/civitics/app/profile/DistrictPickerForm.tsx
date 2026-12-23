"use client";

import { useState, useEffect, useRef } from "react";
import { US_PLACES } from "@/lib/us-places-list";

// cc-407 — the five territories join the list: each has a sitting delegate,
// and /api/profile/districts answers at_large: true for them. cc-411 moved the
// list to src/lib/us-places-list.ts, shared with /districts.

interface Props {
  initialState: string | null;
  initialDistrict: number | null;
  /** told of each pair this form saved, so the map above it can follow (cc-455) */
  onSaved?: (state: string | null, district: number | null) => void;
}

type SaveStatus = "idle" | "saving" | "saved" | "error";

/**
 * The Desk's picker for a user who has not verified an address, as two
 * dropdowns: their state and congressional district, saved to
 * user_preferences. State legislators come with verification (Craig,
 * 2026-12-11), so this picks nothing below the congressional district.
 *
 * cc-455: it sits under "Pick from a list" in the Desk's DistrictPicker, whose
 * map saves the same pair; that component holds the heading and lists the
 * representatives, and mounts this form again after a save from the map.
 *
 * cc-407: a pick saves at once (one PUT, a "Saved" mark, no button); the
 * district resets only when the state changes after mount, so a saved pair
 * shows on a reload.
 */
export function DistrictPickerForm({ initialState, initialDistrict, onSaved }: Props) {
  const [homeState, setHomeState] = useState(initialState ?? "");
  const [homeDistrict, setHomeDistrict] = useState<number | "">(initialDistrict ?? "");
  const [districts, setDistricts] = useState<number[]>([]);
  // cc-396 — the state's seat carries no number (the single-seat states and the
  // delegates): one disabled "At-large" entry, and the state saves with no district.
  const [atLarge, setAtLarge] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("idle");
  // The state the district list was last loaded for. The mount run matches
  // it, so the saved district survives; a later state change does not.
  const loadedStateRef = useRef(initialState ?? "");

  // Fetch the district list whenever the state changes.
  useEffect(() => {
    if (loadedStateRef.current !== homeState) {
      loadedStateRef.current = homeState;
      setHomeDistrict("");
    }
    if (!homeState) { setDistricts([]); setAtLarge(false); return; }
    fetch(`/api/profile/districts?state=${homeState}`, { credentials: "include" })
      .then(r => r.json())
      .then(d => { setDistricts(d.districts ?? []); setAtLarge(d.at_large === true); })
      .catch(() => { setDistricts([]); setAtLarge(false); });
  }, [homeState]);

  async function save(state: string, district: number | "") {
    setStatus("saving");
    try {
      const res = await fetch("/api/profile/preferences", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          home_state: state || null,
          home_district: district !== "" ? district : null,
        }),
      });
      if (!res.ok) { setStatus("error"); return; }
      setStatus("saved");
      onSaved?.(state || null, district !== "" ? district : null);
    } catch {
      setStatus("error");
    }
  }

  function pickState(state: string) {
    setHomeState(state);
    setHomeDistrict("");
    void save(state, "");
  }

  function pickDistrict(district: number | "") {
    setHomeDistrict(district);
    void save(homeState, district);
  }

  return (
    <div>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-end">
        {/* State picker */}
        <div className="flex-1">
          <label htmlFor="dp-state" className="block text-xs font-medium text-ink-soft mb-1">State</label>
          <select
            id="dp-state"
            value={homeState}
            onChange={e => pickState(e.target.value)}
            disabled={status === "saving"}
            className="w-full border border-rule bg-paper px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">Select state…</option>
            {US_PLACES.map(([abbr, name]) => (
              <option key={abbr} value={abbr}>{name}</option>
            ))}
          </select>
        </div>

        {/* District picker */}
        <div className="flex-1">
          <label htmlFor="dp-district" className="block text-xs font-medium text-ink-soft mb-1">House District</label>
          <select
            id="dp-district"
            value={homeDistrict}
            onChange={e => pickDistrict(e.target.value === "" ? "" : parseInt(e.target.value, 10))}
            disabled={!homeState || districts.length === 0 || status === "saving"}
            className="w-full border border-rule bg-paper px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-paper-2 disabled:text-ink-soft/50"
          >
            <option value="">{atLarge ? "At-large" : "Select district…"}</option>
            {districts.map(d => (
              <option key={d} value={d}>CD-{d}</option>
            ))}
          </select>
        </div>

        {/* Save mark — a pick saves at once */}
        <p
          aria-live="polite"
          className="shrink-0 min-w-[4.5rem] py-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-soft"
        >
          {status === "saving" ? "Saving…" : status === "saved" ? <span className="text-accent">Saved</span> : status === "error" ? <span className="text-red-700">Not saved</span> : null}
        </p>
      </div>
    </div>
  );
}
