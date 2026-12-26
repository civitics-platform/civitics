/**
 * Who governs a state, the District or a territory, read one way (cc-491, FIX-1554).
 *
 * THE ROW. The governors' pass keeps one `officials` row a governor (OPERATIONS
 * §Who is a state's governor), and it is found by three filters and never by a
 * title or a name: `metadata.source`, `is_active`, and the jurisdiction. Prod
 * has 56, one a place. Should a place ever hold two, the later start is the one.
 *
 * WHO IS NEXT. The pass keeps them on the office's row, `metadata.next_holder`,
 * once Wikidata has listed the same person, name and day on two days.
 * `takesOfficeLine` is the one sentence made of it.
 *
 * The callers hand in their own client. Every read is bounded, and one that did
 * not complete is recorded as degraded, so a `revalidate` page does not keep a
 * render without its governor as if there were none.
 */

import { recordDegradedRead, type DegradedSink } from "./degraded-render";
import { isStateJurisdictionType, OFFICIAL_STATE_EMBED_INNER, onStateJurisdiction } from "./official-state";
import { isTransientReadError } from "./person-records";
import { withDbTimeout } from "./supabase-check";

/** `officials.metadata.source` of the pass's rows: packages/data/src/lib/governors-rows.ts, which the app does not import. */
export const GOVERNORS_SOURCE = "wikidata_governors";

export type Governor = {
  id: string;
  full_name: string;
  role_title: string;
  party: string | null;
  photo_url: string | null;
  district_name: string | null;
  is_synthetic: boolean;
  term_start: string | null;
  jurisdiction_id: string;
  office: { id: string; name: string; metadata: Record<string, unknown> | null } | null;
};

const SELECT =
  "id, full_name, role_title, party, photo_url, district_name, is_synthetic, term_start, jurisdiction_id, office:governing_bodies!governing_body_id(id, name, metadata)";

/** Of two rows of one place, the later `term_start`; one with none is the earlier. */
function onePerPlace(rows: readonly Governor[]): Governor[] {
  const newest = [...rows].sort((a, b) => (b.term_start ?? "").localeCompare(a.term_start ?? "") || a.id.localeCompare(b.id));
  return newest.filter((g, i) => newest.findIndex((x) => x.jurisdiction_id === g.jurisdiction_id) === i);
}

/** Jurisdictions by id, a state by its postal code, or every place. */
export type GovernorsOf = { jurisdictionIds: readonly string[] } | { state: string } | "all";

/** `label` names the read in the logs. `sink` is for a test: a page's own is the default. */
export type GovernorsRead = { label: string; ms?: number; sink?: DegradedSink };

/**
 * The active governors asked for, one a place. On a failed read `governors` is
 * empty and `error` says why: a caller that must tell "none stored" from "not
 * read" looks at `error`.
 */
export async function readGovernors(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, of: GovernorsOf, { label, ms = 3000, sink }: GovernorsRead,
): Promise<{ governors: Governor[]; error: string | null }> {
  const byState = of !== "all" && "state" in of;
  let query = db.from("officials").select(byState ? `${SELECT}, ${OFFICIAL_STATE_EMBED_INNER}` : SELECT)
    .eq("metadata->>source", GOVERNORS_SOURCE)
    .eq("is_active", true);
  if (byState) query = onStateJurisdiction(query, of.state);
  // .in() bounded: at most the 56 places that have a governor, and the state's page asks for one.
  else if (of !== "all") query = query.in("jurisdiction_id", of.jurisdictionIds);

  const { data, error } = await withDbTimeout(
    query as PromiseLike<{ data: Governor[] | null; error: { message: string; code?: string } | null }>, ms, label, sink);
  if (error) {
    console.error(`[${label}] governors not read: ${error.message}`);
    if (isTransientReadError(error)) recordDegradedRead(label, "read failed", sink);
    return { governors: [], error: error.message };
  }
  return { governors: onePerPlace(data ?? []), error: null };
}

/**
 * The governor a jurisdiction's page names, or null. A county or a city has
 * none and pays no read; only the row's type says so.
 */
export async function governorOfPlace(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, place: { id: string; type: string | null }, read: GovernorsRead,
): Promise<Governor | null> {
  if (!isStateJurisdictionType(place.type)) return null;
  return (await readGovernors(db, { jurisdictionIds: [place.id] }, read)).governors[0] ?? null;
}

// ── The words ───────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A stored day in full ("January 4, 2027"), in UTC: it is a date with no hour. */
export function longDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The day it is in a zone, YYYY-MM-DD; in UTC when there is no zone, or one this runtime does not know. */
export function dayIn(timeZone: string | null | undefined, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const of = (type: string) => parts.find((p) => p.type === type)?.value;
    return `${of("year")}-${of("month")}-${of("day")}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * "Takes office January 4, 2027: Xavier Becerra. Source: Wikidata." while that
 * day is still to come in the place's own zone; null from the day itself on, and
 * when the office's row names nobody.
 */
export function takesOfficeLine(office: Governor["office"], timeZone: string | null | undefined, now: Date = new Date()): string | null {
  const next = office?.metadata?.["next_holder"] as { name?: unknown; starts?: unknown } | null | undefined;
  const { name, starts } = next ?? {};
  if (typeof name !== "string" || name.trim() === "" || typeof starts !== "string" || !DAY.test(starts)) return null;
  if (starts <= dayIn(timeZone, now)) return null;
  const who = name.trim();
  return `Takes office ${longDay(starts)}: ${who}${who.endsWith(".") ? "" : "."} Source: Wikidata.`;
}

// ── The lists a governor joins ──────────────────────────────────────────────

/** `ids`, then those of `more` it does not hold, each once. */
export function joinIds(ids: Iterable<string>, ...more: Array<Iterable<string>>): string[] {
  return [...new Set([...ids, ...more.flatMap((m) => [...m])])];
}
