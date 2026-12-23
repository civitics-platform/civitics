/**
 * Who holds a mapped place: the one reader (cc-458, L1). It takes a
 * `jurisdictions` row the caller has already read, asks `holderPlan` which
 * read answers for it, reads the parent's postal code when the plan needs it,
 * and returns the holders, or names the read that failed.
 *
 * Two callers: `GET /api/districts/holders` (the panel on /districts) and the
 * district page's list, so the two never name different people for one seat.
 * A failed read is never an empty list: an empty `holders` means nobody is on
 * record. Each caller hands in its own client and bounds its own wait.
 */

import { recordDegradedRead, requestDegradedSink, type DegradedSink } from "@/lib/degraded-render";
import { pickRepresentatives, readSittingMembersOfState } from "@/lib/official-state";
import { withDbTimeoutValue } from "@/lib/supabase-check";
import { holderPlan, needsParentState, type Holder, type HolderJurisdictionRow, type HolderKind } from "./holders";

/** A holder with the seat's stored name, which the page prints and the route's payload leaves out. */
export interface SeatHolder extends Holder {
  district_name: string | null;
}

export type HoldersRead =
  | { kind: HolderKind; holders: SeatHolder[]; failed: null }
  | { failed: string; message: string };

export type HolderSourceRow = HolderJurisdictionRow & { parent_id: string | null };

function toSeatHolder(r: SeatHolder): SeatHolder {
  return { id: r.id, full_name: r.full_name, role_title: r.role_title, party: r.party, district_name: r.district_name };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readHolders(db: any, row: HolderSourceRow): Promise<HoldersRead> {
  let parentState: string | null = null;
  if (needsParentState(row) && row.parent_id) {
    const { data: parent, error } = await db
      .from("jurisdictions")
      .select("short_name")
      .eq("id", row.parent_id)
      .maybeSingle();
    if (error) return { failed: "the parent jurisdiction", message: error.message };
    parentState = (parent as { short_name: string | null } | null)?.short_name ?? null;
  }

  const plan = holderPlan(row, parentState);

  if (plan.read === "senators") {
    const { rows, error } = await readSittingMembersOfState(db, plan.state, "Senator");
    if (error) return { failed: "the senators", message: error };
    return { kind: plan.kind, holders: rows.map(toSeatHolder), failed: null };
  }
  if (plan.read === "representative") {
    const { rows, error } = await readSittingMembersOfState(db, plan.state, "Representative");
    if (error) return { failed: "the representatives", message: error };
    return { kind: plan.kind, holders: pickRepresentatives(rows, plan.number).map(toSeatHolder), failed: null };
  }
  if (plan.read === "district_officials") {
    const { data, error } = await db
      .from("officials")
      .select("id, full_name, role_title, party, district_name")
      .filter("metadata->>district_jurisdiction_id", "eq", row.id)
      .eq("is_active", true)
      .order("full_name");
    if (error) return { failed: "the officials", message: error.message };
    return { kind: plan.kind, holders: ((data ?? []) as SeatHolder[]).map(toSeatHolder), failed: null };
  }
  return { kind: plan.kind, holders: [], failed: null };
}

/**
 * `readHolders` for a page render: at most three seconds, and null when the
 * read timed out or failed. Either one is recorded as a degraded read, so the
 * page's `assertRenderNotDegraded()` keeps that render out of the cache: it
 * would otherwise be held for five minutes as a seat nobody holds. `sink` is
 * for tests; a page never passes it.
 */
export async function readHoldersForRender(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  row: HolderSourceRow,
  label: string,
  { ms = 3000, sink = requestDegradedSink() }: { ms?: number; sink?: DegradedSink } = {},
): Promise<SeatHolder[] | null> {
  const read = await withDbTimeoutValue(readHolders(db, row), ms, label, sink);
  if (read === null) return null; // timed out, and recorded by the wrapper
  if (read.failed !== null) {
    console.error(`[${label}] failed to read ${read.failed}: ${read.message}`);
    recordDegradedRead(label, `failed to read ${read.failed}`, sink);
    return null;
  }
  return read.holders;
}
