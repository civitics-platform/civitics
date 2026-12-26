import { cache } from "react";
import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import { recordDegradedRead } from "@/lib/degraded-render";
import { isTransientReadError, personFromRow, type Person, type RecordFigures } from "@/lib/person-records";

/**
 * FIX-1475 (cc-370, G1) — which person, if any, this officials row belongs to,
 * and every record linked to that person. React.cache-shared by the page and
 * `generateMetadata`, the same pattern as the three fetchers beside it.
 *
 * ONE PostgREST request: the row's link by `official_person_links`' primary
 * key, then its person and the person's links with each linked `officials`
 * row. The embed hints are named because `people` reaches `officials` two ways
 * (primary_official_id, and through the links): an unhinted `people →
 * officials` embed silently resolves to the primary only (cc-370 read 3).
 * For an unlinked row — about 36,000 of them — the outer probe finds nothing
 * and no nested read runs: 2 buffers on the clone (G10).
 *
 * Failure: a transient one (timeout, cancel, network, 5xx) renders the page
 * with no records section and is a degraded read, so that render is not cached
 * as "no person". A structural one (a PostgREST schema/embed code, a 42xxx)
 * is logged and fails OPEN to "none", the page as it was before this read:
 * recording it would make every officials page uncacheable
 * (`isTransientReadError`, person-records.ts).
 */
export const PERSON_SELECT =
  "person_id, people!person_id(id, display_name, primary_official_id, " +
  "official_person_links!person_id(evidence_kind, evidence_ref, linked_at, " +
  "officials!official_id(id, role_title, tier, is_active, term_start, term_end, district_name, " +
  "primary_source, primary_source_url, cycle:metadata->>cycle, " +
  "record_source:metadata->>source, openstates_id:source_ids->>openstates_id, congress_gov:source_ids->>congress_gov, " +
  "jurisdictions!jurisdiction_id(id, name), governing_bodies!governing_body_id(id, name, short_name))))";

export type OfficialPerson =
  | { status: "none" }
  | { status: "failed" }
  | { status: "linked"; person: Person };

function failure(label: string, id: string, error: unknown): "failed" | "none" {
  const e = error as { code?: unknown; message?: unknown };
  const transient = isTransientReadError(error);
  console.error(
    `[${label}] read FAILED for official_id=${id} ` +
      `code=${typeof e?.code === "string" && e.code ? e.code : "(none)"} ` +
      `message=${typeof e?.message === "string" ? e.message : String(error)} ` +
      (transient ? "— degraded, this render is not cached" : "— structural, failing open"),
  );
  if (!transient) return "none";
  recordDegradedRead(label, "read failed");
  return "failed";
}

export const getCachedOfficialPerson = cache(async (id: string): Promise<OfficialPerson> => {
  const supabase = createPublicClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  const { data, error } = (await withDbTimeout(
    sb.from("official_person_links").select(PERSON_SELECT).eq("official_id", id).maybeSingle() as PromiseLike<{
      data: unknown;
      error: unknown;
    }>,
    3000,
    "officials:person",
  )) as { data: unknown; error: unknown };
  if (error) return { status: failure("officials:person", id, error) };
  if (!data) return { status: "none" };
  const person = personFromRow(data);
  if (!person) {
    console.error(`[officials:person] official_id=${id} is linked but its person did not read whole — no records section`);
    return { status: "none" };
  }
  return { status: "linked", person };
});

/**
 * FIX-1475 (G2) — each OTHER record's own figures, read only on a linked
 * person's page: one `.in()` over its one or two other ids, from
 * official_homepage_stats_mv (anon-readable, keyed on official_id). The page's
 * own row is not read here: its figures are the ones the page already prints
 * (cc-370 read 4: the view's vote_count lags the page's live count — 1,629 vs
 * 1,647 for Hageman on the clone — while its money and donor records equal the
 * page's own on all three people read; official_donor_totals is not
 * anon-readable). An id the view has no row for (linked since its last daily
 * refresh) reads as not-read, never as zero. null on a failed read.
 *
 * `idsKey` is the ids joined with "," so React.cache can key on it.
 */
export const getCachedRecordFigures = cache(
  async (idsKey: string): Promise<Map<string, RecordFigures> | null> => {
    const ids = idsKey.split(",").filter(Boolean);
    if (ids.length === 0) return new Map();
    const supabase = createPublicClient();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sb = supabase as any;
    const { data, error } = (await withDbTimeout(
      sb
        .from("official_homepage_stats_mv")
        .select("official_id, vote_count, donor_count, total_donations_cents")
        .in("official_id", ids) as PromiseLike<{ data: unknown; error: unknown }>,
      3000,
      "officials:person-figures",
    )) as { data: unknown; error: unknown };
    if (error || !Array.isArray(data)) {
      if (error) failure("officials:person-figures", idsKey, error);
      return null;
    }
    const out = new Map<string, RecordFigures>();
    for (const row of data as Array<Record<string, unknown>>) {
      const id = typeof row["official_id"] === "string" ? row["official_id"] : null;
      if (!id) continue;
      const n = (v: unknown) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
      out.set(id, {
        votes: n(row["vote_count"]),
        donorRecords: n(row["donor_count"]),
        donationCents: n(row["total_donations_cents"]),
      });
    }
    return out;
  },
);
