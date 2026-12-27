"use client";

/**
 * The explorer's reads (cc-411). Every map file is fetched at most once per
 * page view and shared by every component that asks for it; nothing here
 * touches a database or a third party: the files are the app's own static
 * `/maps/<year>/…`, and the one API read is the public holders route.
 */

import { useEffect, useMemo, useState } from "react";
import type { Topology } from "topojson-specification";
import { decodeObject, type Shape } from "@/lib/district-maps/decode";
import { mapUrl } from "@/lib/district-maps/layers-2024";
import { indexPlaces, type IndexedPlace, type PlaceEntry } from "@/lib/district-maps/search";
import type { HoldersPayload } from "@/lib/district-maps/holders";

const files = new Map<string, Promise<unknown>>();

/**
 * When this page view first asked for a map file. Every file it reads after is
 * read as of that instant, so a page open across the turn to the 120th
 * Congress's lines (lines-2026.ts) never lays one Congress's districts over
 * the other's county lists. The effects below run only in the browser, so
 * nothing rendered ahead of time carries a folder; a new load asks again.
 */
let viewAt: number | null = null;

const loadMap = <T,>(file: string): Promise<T> => loadJson<T>(mapUrl(file, (viewAt ??= Date.now())));

function loadJson<T>(url: string): Promise<T> {
  let p = files.get(url) as Promise<T> | undefined;
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return r.json() as Promise<T>;
    });
    // A failed read is not remembered, so the next ask retries it.
    p.catch(() => files.delete(url));
    files.set(url, p);
  }
  return p;
}

/** A baked file by name ("wa.json"), or null while it loads; `error` when the read failed. */
export function useMapFile(file: string | null): { topology: Topology | null; error: boolean } {
  const [state, setState] = useState<{ file: string | null; topology: Topology | null; error: boolean }>({
    file: null,
    topology: null,
    error: false,
  });
  useEffect(() => {
    if (!file) return;
    let live = true;
    loadMap<Topology>(file).then(
      (topology) => live && setState({ file, topology, error: false }),
      () => live && setState({ file, topology: null, error: true }),
    );
    return () => {
      live = false;
    };
  }, [file]);
  if (!file || state.file !== file) return { topology: null, error: false };
  return { topology: state.topology, error: state.error };
}

const decoded = new WeakMap<Topology, Map<string, Shape[]>>();

/** One object's shapes, decoded once per file. */
export function shapesOf(topology: Topology | null, object: string): Shape[] | null {
  if (!topology) return null;
  let byObject = decoded.get(topology);
  if (!byObject) {
    byObject = new Map();
    decoded.set(topology, byObject);
  }
  let shapes = byObject.get(object);
  if (!shapes) {
    shapes = decodeObject(topology, object);
    byObject.set(object, shapes);
  }
  return shapes;
}

/** A file's shapes for one object: null while loading. */
export function useShapes(file: string | null, object: string): { shapes: Shape[] | null; topology: Topology | null; error: boolean } {
  const { topology, error } = useMapFile(file);
  const shapes = useMemo(() => shapesOf(topology, object), [topology, object]);
  return { shapes, topology, error };
}

/** `us-places.json`, indexed for the search box, read only once `enabled` turns true. */
export function usePlaces(enabled: boolean): IndexedPlace[] | null {
  const [places, setPlaces] = useState<IndexedPlace[] | null>(null);
  useEffect(() => {
    if (!enabled || places) return;
    let live = true;
    loadMap<PlaceEntry[]>("us-places.json").then(
      (rows) => live && setPlaces(indexPlaces(rows)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [enabled, places]);
  return places;
}

/** Who holds a jurisdiction (GET /api/districts/holders), or null for no id. */
export function useHolders(id: string | null): { data: HoldersPayload | null; error: boolean } {
  const [state, setState] = useState<{ id: string | null; data: HoldersPayload | null; error: boolean }>({
    id: null,
    data: null,
    error: false,
  });
  useEffect(() => {
    if (!id) return;
    let live = true;
    loadJson<HoldersPayload>(`/api/districts/holders?id=${encodeURIComponent(id)}`).then(
      (data) => live && setState({ id, data, error: false }),
      () => live && setState({ id, data: null, error: true }),
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (!id || state.id !== id) return { data: null, error: false };
  return { data: state.data, error: state.error };
}
