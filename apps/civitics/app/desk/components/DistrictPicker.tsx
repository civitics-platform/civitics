"use client";

/**
 * The Desk's district for a user who has not verified (cc-455, K7–K10): the
 * saved pair on its state's map, or, with none saved, the nation's map to pick
 * from. A click on a state opens its congressional districts; a click on a
 * district, or on its row in the list, saves at once. A place with one
 * congressional district or none is the whole pick by itself.
 *
 * A pick is a PREFERENCE: one PUT to /api/profile/preferences with a state and
 * a number, the same pair the dropdowns save. It writes no grant and no
 * coordinate, and nothing here says the seat is verified
 * (src/lib/district-maps/picker-writes.test.ts holds that).
 *
 * The view is component state and never in the URL: the Desk is not
 * /districts.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { placeName, US_PLACES } from "@/lib/us-places-list";
import { sortByLabel } from "@/lib/district-maps/decode";
import { PLACE_FRAME } from "@/lib/district-maps/frame";
import { isMapPlace, layerFile } from "@/lib/district-maps/layers-2024";
import { pairLabel, pairOfShape, shapeOfPair, stateIsWholePick, type SavedPair } from "@/lib/district-maps/saved-pair";
import { MapCanvas, YoursSwatch } from "../../districts/components/MapCanvas";
import { shapesOf, useShapes } from "../../districts/components/map-data";
import { NationView } from "../../districts/components/NationView";
import { ShapeList } from "../../districts/components/ShapeList";
import { DistrictPickerForm } from "../../profile/DistrictPickerForm";
import { YourStateMap } from "./YourStateMap";

interface Rep {
  id: string;
  name: string;
  role: string;
  party?: string;
}

type SaveStatus = "idle" | "saving" | "saved" | "error";

const QUIET_BUTTON =
  "min-h-[40px] text-sm font-medium text-ink underline underline-offset-2 hover:text-accent";

export function DistrictPicker({
  initialState,
  initialDistrict,
  onSaved,
}: {
  initialState: string | null;
  initialDistrict: number | null;
  /** hears each pair once it is saved, from the map or the list; null when the list clears it */
  onSaved?: (pair: SavedPair | null) => void;
}) {
  const [saved, setSaved] = useState<SavedPair | null>(
    initialState ? { home_state: initialState.toUpperCase(), home_district: initialDistrict } : null,
  );
  const [picking, setPicking] = useState(!initialState);
  /** the state whose districts are open in the picker, or null for the nation */
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [reps, setReps] = useState<Rep[]>([]);
  // The dropdowns mount when their disclosure opens, and again after a save
  // from the map, so they show the pair the map saved.
  const [listOpen, setListOpen] = useState(false);
  const [listKey, setListKey] = useState(0);

  const readReps = useCallback(async () => {
    try {
      const res = await fetch("/api/graph/my-representatives", { credentials: "include" });
      const d = await res.json();
      setReps(d.configured ? (d.reps ?? []) : []);
    } catch {
      setReps([]);
    }
  }, []);

  useEffect(() => {
    if (initialState) void readReps();
  }, [initialState, readReps]);

  const save = useCallback(
    async (pair: SavedPair) => {
      setStatus("saving");
      try {
        const res = await fetch("/api/profile/preferences", {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(pair),
        });
        if (!res.ok) {
          setStatus("error");
          return;
        }
      } catch {
        setStatus("error");
        return;
      }
      setStatus("saved");
      setSaved(pair);
      onSaved?.(pair);
      setPicking(false);
      setOpen(null);
      setListKey((k) => k + 1);
      void readReps();
    },
    [readReps, onSaved],
  );

  const onState = useCallback(
    (code: string) => {
      if (status === "saving") return;
      if (stateIsWholePick(code)) void save({ home_state: code.toUpperCase(), home_district: null });
      else {
        setStatus("idle");
        setOpen(code.toUpperCase());
      }
    },
    [save, status],
  );

  // A save from the dropdowns: they show their own mark, the map follows.
  function onListSaved(state: string | null, district: number | null) {
    setStatus("idle");
    setOpen(null);
    const pair = state ? { home_state: state, home_district: district } : null;
    setSaved(pair);
    onSaved?.(pair);
    setPicking(!state);
    if (state) void readReps();
    else setReps([]);
  }

  return (
    <div className="mt-6 border border-rule bg-paper p-5 sm:p-6">
      <h3 className="font-serif text-base font-semibold text-ink">Your Congressional District</h3>
      <p className="mt-1 text-sm text-ink-soft">
        Set your home district to see your representatives here and in the connection graph.
        {picking ? " A pick on the map is saved at once." : null}
      </p>

      <div className="mt-4">
        {picking ? (
          <>
            {open ? (
              <StatePicker
                state={open}
                saved={saved}
                busy={status === "saving"}
                onBack={() => {
                  setStatus("idle");
                  setOpen(null);
                }}
                onPick={(pair) => void save(pair)}
              />
            ) : (
              <NationView ready onOpen={onState}>
                <PlaceButtons onOpen={onState} />
              </NationView>
            )}
            {saved ? (
              <button
                type="button"
                onClick={() => {
                  setStatus("idle");
                  setOpen(null);
                  setPicking(false);
                }}
                className={`mt-2 ${QUIET_BUTTON}`}
              >
                Keep {pairLabel(saved.home_state, saved.home_district)}
              </button>
            ) : null}
          </>
        ) : saved ? (
          <SavedDistrict
            pair={saved}
            onChange={() => {
              setStatus("idle");
              setPicking(true);
            }}
          />
        ) : null}
        <p
          aria-live="polite"
          className="mt-1 min-h-[1.25rem] font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-soft"
        >
          {status === "saving" ? (
            "Saving…"
          ) : status === "saved" ? (
            <span className="text-accent">Saved</span>
          ) : status === "error" ? (
            <span className="text-red-700">Not saved</span>
          ) : null}
        </p>
      </div>

      {reps.length > 0 ? <RepsPreview reps={reps} /> : null}

      <details
        className="mt-4 border-t border-rule pt-3"
        onToggle={(e) => setListOpen(e.currentTarget.open)}
      >
        <summary className="min-h-[40px] cursor-pointer py-2 text-sm font-medium text-ink hover:text-accent">
          Pick from a list
        </summary>
        {listOpen ? (
          <DistrictPickerForm
            key={listKey}
            initialState={saved?.home_state ?? null}
            initialDistrict={saved?.home_district ?? null}
            onSaved={onListSaved}
          />
        ) : null}
      </details>
    </div>
  );
}

/** The saved pair on its state's map, one line naming it, and Change (K7). */
function SavedDistrict({ pair, onChange }: { pair: SavedPair; onChange: () => void }) {
  const place = isMapPlace(pair.home_state) ? pair.home_state : null;
  const { shapes } = useShapes(place ? layerFile(place, "cd") : null, "cd");
  const own = shapes ? shapeOfPair(shapes, pair.home_district) : null;
  const yours = useMemo(() => new Set(own ? [own.g] : []), [own]);

  return (
    <div data-saved-district>
      {place ? <YourStateMap state={place} yours={yours} /> : null}
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink">
        <span className="flex items-center gap-2 font-semibold">
          {own ? <YoursSwatch /> : null}
          {pairLabel(pair.home_state, pair.home_district)}
        </span>
        <button type="button" onClick={onChange} className={QUIET_BUTTON}>
          Change
        </button>
      </p>
    </div>
  );
}

/** One state's congressional districts, on the map and in the list beside it (K8, M9). */
function StatePicker({
  state,
  saved,
  busy,
  onBack,
  onPick,
}: {
  state: string;
  saved: SavedPair | null;
  busy: boolean;
  onBack: () => void;
  onPick: (pair: SavedPair) => void;
}) {
  const name = placeName(state) ?? state;
  const { shapes, topology, error } = useShapes(layerFile(state, "cd"), "cd");
  const outline = shapesOf(topology, "state")?.[0]?.path ?? null;
  const sorted = useMemo(() => (shapes ? sortByLabel(shapes) : null), [shapes]);
  const [picked, setPicked] = useState<string | null>(null);
  const own = shapes && saved?.home_state === state ? shapeOfPair(shapes, saved.home_district) : null;
  const yours = useMemo(() => new Set(own ? [own.g] : []), [own]);

  function pick(g: string) {
    const shape = shapes?.find((s) => s.g === g);
    if (!shape || busy) return;
    setPicked(g);
    onPick(pairOfShape(state, shape));
  }

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-[40px] items-center text-sm font-semibold text-ink-soft hover:text-accent"
      >
        ← All states and territories
      </button>
      <h4 className="font-serif text-lg font-semibold text-ink">{name}</h4>
      <div className="mt-1 grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          <MapCanvas
            base={PLACE_FRAME}
            resetKey={state}
            shapes={shapes}
            label={`Map of ${name}'s congressional districts. Each one is also listed as a button.`}
            selected={picked}
            yours={yours}
            underlay={outline}
            onPick={pick}
            hint="Pick your district on the map or from the list."
            error={error}
            errorText="The map could not be read just now. The list below still saves your district."
            noScriptText="The map needs JavaScript."
          />
        </div>
        <ShapeList
          heading="Congressional districts"
          shapes={sorted}
          selected={picked}
          lit={null}
          litCaption={null}
          onClearLit={() => undefined}
          onPick={pick}
          itemLabel={(s) => `District ${s.l}`}
        />
      </div>
    </div>
  );
}

/** The 56 places as buttons beside the national map: its keyboard path. */
function PlaceButtons({ onOpen }: { onOpen: (code: string) => void }) {
  return (
    <section className="border border-rule bg-card">
      <h4 className="border-b border-rule px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
        States, DC and territories
      </h4>
      <ul className="max-h-[22rem] divide-y divide-rule/60 overflow-y-auto lg:max-h-[26rem]">
        {US_PLACES.map(([code, name]) => (
          <li key={code}>
            <button
              type="button"
              data-pick={code}
              onClick={() => onOpen(code)}
              className="flex min-h-[40px] w-full items-center justify-between px-3 py-2 text-left text-sm text-ink hover:bg-paper-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
            >
              <span>{name}</span>
              <span className="font-mono text-xs text-ink-soft">{code}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function partyColor(party?: string): string {
  if (party === "democrat") return "text-civic-blue";
  if (party === "republican") return "text-accent";
  return "text-viz-7";
}

/** Who holds the saved pair's seats, and the state's governor, from the my-representatives route. */
function RepsPreview({ reps }: { reps: Rep[] }) {
  return (
    <div className="mt-4 border-t border-rule pt-4">
      <p className="mb-2 text-xs font-medium text-ink-soft">Your representatives</p>
      <ul className="space-y-1.5" data-reps>
        {reps.map((rep) => (
          <li key={rep.id} className="flex items-center gap-2 text-sm">
            <span className={`font-medium ${partyColor(rep.party)}`}>{rep.name}</span>
            <span className="text-ink-soft/60">&middot; {rep.role}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-ink-soft/60">
        Your alignment with your members of Congress will appear on the connection graph.
      </p>
    </div>
  );
}
