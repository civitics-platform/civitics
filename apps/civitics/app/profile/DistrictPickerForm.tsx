"use client";

import { useState, useEffect, useRef } from "react";

// cc-407 — the five territories join the list: each has a sitting delegate,
// and /api/profile/districts answers at_large: true for them.
const US_STATES: [string, string][] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AS", "American Samoa"], ["AZ", "Arizona"],
  ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"],
  ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"],
  ["GU", "Guam"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"],
  ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"],
  ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"],
  ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"],
  ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"],
  ["ND", "North Dakota"], ["MP", "Northern Mariana Islands"], ["OH", "Ohio"], ["OK", "Oklahoma"],
  ["OR", "Oregon"], ["PA", "Pennsylvania"], ["PR", "Puerto Rico"], ["RI", "Rhode Island"],
  ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"],
  ["VI", "U.S. Virgin Islands"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];

interface Rep {
  id: string;
  name: string;
  role: string;
  party?: string;
}

interface Props {
  initialState: string | null;
  initialDistrict: number | null;
}

type SaveStatus = "idle" | "saving" | "saved" | "error";

/**
 * The Desk's picker for a user who has not verified an address: their state
 * and congressional district, saved to user_preferences. State legislators
 * come with verification (Craig, 2026-12-11), so this picks nothing below the
 * congressional district.
 *
 * cc-407: a pick saves at once (one PUT, a "Saved" mark, no button); the
 * district resets only when the state changes after mount, so a saved pair
 * shows on a reload.
 */
export function DistrictPickerForm({ initialState, initialDistrict }: Props) {
  const [homeState, setHomeState] = useState(initialState ?? "");
  const [homeDistrict, setHomeDistrict] = useState<number | "">(initialDistrict ?? "");
  const [districts, setDistricts] = useState<number[]>([]);
  // cc-396 — the state's seat carries no number (the single-seat states and the
  // delegates): one disabled "At-large" entry, and the state saves with no district.
  const [atLarge, setAtLarge] = useState(false);
  const [reps, setReps] = useState<Rep[]>([]);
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

  // Load representatives if we already have a configured district on mount
  useEffect(() => {
    if (!initialState) return;
    fetch("/api/graph/my-representatives", { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        if (d.configured) setReps(d.reps ?? []);
      })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      // Refresh representatives preview
      const repsRes = await fetch("/api/graph/my-representatives", { credentials: "include" });
      const d = await repsRes.json();
      setReps(d.configured ? (d.reps ?? []) : []);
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

  const partyColor = (party?: string) => {
    if (party === "democrat") return "text-civic-blue";
    if (party === "republican") return "text-accent";
    return "text-viz-7";
  };

  return (
    <div className="mt-6 border border-rule bg-paper p-6">
      <h3 className="font-serif text-base font-semibold text-ink">Your Congressional District</h3>
      <p className="mt-1 text-sm text-ink-soft">
        Set your home district to see your representatives in the connection graph.
      </p>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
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
            {US_STATES.map(([abbr, name]) => (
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

      {/* Representatives preview */}
      {reps.length > 0 && (
        <div className="mt-4 border-t border-rule pt-4">
          <p className="text-xs font-medium text-ink-soft mb-2">Your federal representatives</p>
          <ul className="space-y-1.5">
            {reps.map(rep => (
              <li key={rep.id} className="flex items-center gap-2 text-sm">
                <span className={`font-medium ${partyColor(rep.party)}`}>
                  {rep.name}
                </span>
                <span className="text-ink-soft/60">&middot; {rep.role}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-ink-soft/60">
            Your alignment with these representatives will appear on the connection graph.
          </p>
        </div>
      )}
    </div>
  );
}
