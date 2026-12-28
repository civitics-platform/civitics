/**
 * A row whose record stops before we know what happened next (cc-512 F).
 *
 * A city's feed can stop with people still on its council: San Francisco's did
 * in November 2018, eleven of them on the Board. The councils' pass keeps the
 * feed's last day on each such row, `metadata.record_ends`, and no end date: the
 * only ones on file were written ahead by the clerk. Such a row is not active,
 * and "Former" would say more than anybody here knows. The pages say what the
 * record says, and when it ends.
 *
 * A row without the key reads as it always did.
 */

import { recordDegradedRead, type DegradedSink } from "./degraded-render";
import { isTransientReadError } from "./person-records";
import { withDbTimeout } from "./supabase-check";

/** Beside the columns of an `officials` read. */
export const RECORD_ENDS_COLUMN = "record_ends:metadata->>record_ends";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The day the row's record ends, YYYY-MM-DD; null for a row without one, and for one that serves today. */
export function recordEndsOn(row: { record_ends?: unknown; is_active?: unknown } | null | undefined): string | null {
  const day = row?.record_ends;
  return row?.is_active === false && typeof day === "string" && DAY.test(day) ? day : null;
}

/** "November 2018", in UTC: a stored day has no hour. */
export function recordMonth(day: string): string {
  return new Date(day).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** In place of "Former Supervisor". */
export function recordEndsRole(title: string, day: string): string {
  return `${title} when the city's record ends, ${recordMonth(day)}`;
}

export function recordEndsLine(city: string | null | undefined, day: string): string {
  return `${city?.trim() || "The city"}'s public feed stops in ${recordMonth(day)}. We have no source yet for who sits on this body now.`;
}

export type OnRecord = {
  id: string;
  full_name: string;
  role_title: string | null;
  party: string | null;
  photo_url: string | null;
  district_name: string | null;
  is_synthetic: boolean | null;
};

/**
 * Who sat on a body when its record ends, for the page of one where nobody is
 * active; null when no row carries the day, and when the read did not complete,
 * which is recorded as degraded.
 */
export async function readOnRecord(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, bodyId: string, { label, ms = 3000, sink }: { label: string; ms?: number; sink?: DegradedSink },
): Promise<{ day: string; members: OnRecord[] } | null> {
  type Row = OnRecord & { record_ends: string | null; is_active: boolean | null };
  const { data, error } = await withDbTimeout(
    db.from("officials")
      .select(`id, full_name, role_title, party, photo_url, district_name, is_synthetic, is_active, ${RECORD_ENDS_COLUMN}`)
      .eq("governing_body_id", bodyId)
      .eq("is_active", false)
      .not("metadata->>record_ends", "is", null)
      .order("last_name")
      .order("id")
      .limit(500) as PromiseLike<{ data: Row[] | null; error: { message: string; code?: string } | null }>, ms, label, sink);
  if (error) {
    console.error(`[${label}] not read: ${error.message}`);
    if (isTransientReadError(error)) recordDegradedRead(label, "read failed", sink);
    return null;
  }
  const members = (data ?? []).filter((r) => recordEndsOn(r) !== null);
  // One body has one feed, so one day; the newest, should that ever differ.
  const day = members.map((r) => recordEndsOn(r)!).sort().at(-1);
  return day ? { day, members } : null;
}
