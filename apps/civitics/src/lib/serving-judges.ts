/**
 * The federal judges who sit today, for the sitemap (cc-512).
 *
 * `isServingJudgeRow` asked of the table: an active row with the Judicial
 * Center's id. About 235, and the law allows fewer than 900 seats, so one
 * request holds them. No order is asked for: by id the read walks the primary
 * key and touches fifteen times the pages.
 */

import { recordDegradedRead, type DegradedSink } from "./degraded-render";
import { isTransientReadError } from "./person-records";
import { withDbTimeout } from "./supabase-check";

/** PostgREST's own ceiling for one request. */
const MOST = 1000;

/** Their ids, sorted; none when the read did not complete. */
export async function readServingJudgeIds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, { label, ms = 3000, sink }: { label: string; ms?: number; sink?: DegradedSink },
): Promise<string[]> {
  const { data, error } = await withDbTimeout(
    db.from("officials").select("id").eq("is_active", true).not("source_ids->>fjc_nid", "is", null).limit(MOST) as
      PromiseLike<{ data: { id: string }[] | null; error: { message: string; code?: string } | null }>, ms, label, sink);
  if (error) {
    console.error(`[${label}] serving judges not read: ${error.message}`);
    if (isTransientReadError(error)) recordDegradedRead(label, "read failed", sink);
    return [];
  }
  return (data ?? []).map((r) => r.id).sort();
}
