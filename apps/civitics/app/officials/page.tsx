// Public read-only page; no auth dependency. ISR-eligible: searchParams
// only contain the optional `selected` id, so most visitors hit the same
// cached render. 5-min window matches the rest of the public surface.
export const revalidate = 300;

import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import { assertRenderNotDegraded, recordDegradedRead } from "@/lib/degraded-render";
import { fetchAllRows, fetchChunkedByIds } from "@/lib/paginate";
import { joinIds, readGovernors } from "@/lib/governor";
import { isStateOfficeRow } from "@/lib/state-office-money";
import { directoryPersonCards, isTransientReadError, type DirectoryLink } from "@/lib/person-records";
import { OfficialsList } from "./components/OfficialsList";
import { PageViewTracker } from "../components/PageViewTracker";
import { PageHeader } from "@civitics/ui";
import type { EntityTag } from "../components/tags/EntityTags";
import {
  fetchAllEngagementRollup,
  EMPTY_ENGAGEMENT,
  type EngagementRollup,
} from "../lib/engagement";

export const metadata = { title: "Officials" };

export type OfficialRow = {
  id: string;
  full_name: string;
  first_name: string | null;
  last_name: string | null;
  role_title: string;
  party: string | null;
  photo_url: string | null;
  district_name: string | null;
  term_start: string | null;
  term_end: string | null;
  is_active: boolean | null;
  state_name: string | null;
  chamber: string | null;
  chamber_type: string | null;
  tags?: EntityTag[];
  source_ids: Record<string, string>;
  is_synthetic?: boolean;
  // cc-496: a governor's or a state legislator's row, whose money is not loaded.
  state_office?: boolean;
  // FIX-618: DISPLAY-ONLY engagement rollup (claimed/engaged/active-community).
  // Attached server-side so the client "Most engaged" sort can order the full set.
  engagement?: EngagementRollup;
  // FIX-1488 (R5): set on a linked person's one card — the person's page row
  // (the card opens it) and the person's records − 1 ("+N records").
  person_page_id?: string;
  more_records?: number;
};

const LINKS_LABEL = "officials:directory-links";

/**
 * FIX-1488 (cc-393, D5) — every official_person_links row with its person's
 * page row, for R5 (the directory lists a person once). About 600 rows on
 * prod: one request, paged past PostgREST's 1,000-row cap all the same.
 * null on a failed read, and the list then renders as it did before R5: a
 * transient failure is a degraded read (this render is not cached), a
 * structural one is logged and fails open — get-official-person.ts's rule.
 */
async function readDirectoryLinks(supabase: ReturnType<typeof createPublicClient>): Promise<DirectoryLink[] | null> {
  // official_person_links / people are not in database.ts (FIX-1488's types are spliced, not regenerated).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  type LinkRow = { official_id: unknown; person_id: unknown; people: unknown };
  const { rows, error } = await fetchAllRows<LinkRow>((from, to) =>
    withDbTimeout(
      sb
        .from("official_person_links")
        .select("official_id, person_id, people!person_id(primary_official_id)")
        .order("official_id")
        .range(from, to) as PromiseLike<{ data: LinkRow[] | null; error: { message: string } | null }>,
      3000,
      LINKS_LABEL,
    ),
  );
  if (error) {
    const e = error as { code?: unknown; message?: unknown };
    const transient = isTransientReadError(error);
    console.error(
      `[${LINKS_LABEL}] read FAILED code=${typeof e.code === "string" && e.code ? e.code : "(none)"} ` +
        `message=${typeof e.message === "string" ? e.message : String(error)} ` +
        (transient ? "— degraded, this render is not cached" : "— structural, failing open"),
    );
    if (transient) recordDegradedRead(LINKS_LABEL, "read failed");
    return null;
  }
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return rows.map((r) => {
    const p = Array.isArray(r.people) ? r.people[0] : r.people;
    return {
      officialId: str(r.official_id),
      personId: str(r.person_id),
      pageOfficialId: str((p as { primary_official_id?: unknown } | null)?.primary_official_id),
    };
  });
}

export default async function OfficialsPage({
  searchParams,
}: {
  searchParams: { selected?: string; status?: string };
}) {
  const supabase = createPublicClient();
  // FIX-457: default active only; ?status=all opts into former/inactive officials
  // (now anon-visible after the FIX-456 gate relax). Note: the directory is capped
  // at PostgREST's 1000-row default, so "Include former" shows the first 1000 by
  // last name — a UX guard, not an exhaustive former-officials browser.
  const includeFormer = searchParams.status === "all";

  const OFFICIAL_SELECT =
    `id, full_name, first_name, last_name, role_title, party,
     photo_url, district_name, term_start, term_end, is_active, source_ids, record_source:metadata->>source, is_synthetic,
     jurisdictions!jurisdiction_id(name),
     governing_bodies!governing_body_id(short_name, type)`;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mapOfficial = (o: any): OfficialRow => ({
    id: o.id,
    full_name: o.full_name,
    first_name: o.first_name ?? null,
    last_name: o.last_name ?? null,
    role_title: o.role_title,
    party: o.party ?? null,
    photo_url: o.photo_url ?? null,
    district_name: o.district_name ?? null,
    term_start: o.term_start ?? null,
    term_end: o.term_end ?? null,
    is_active: o.is_active ?? null,
    state_name: o.jurisdictions?.name ?? null,
    chamber: o.governing_bodies?.short_name ?? null,
    chamber_type: o.governing_bodies?.type ?? null,
    tags: [],
    source_ids: o.source_ids ?? {},
    is_synthetic: o.is_synthetic ?? false,
    state_office: isStateOfficeRow({ record_source: o.record_source, ...o.source_ids }),
  });

  // Builder split across variable assignment; the awaited
  // db-timeout-exempt: `officialsQuery.order(...)` IS wrapped in withDbTimeout below.
  let officialsQuery = supabase.from("officials").select(OFFICIAL_SELECT);
  if (!includeFormer) officialsQuery = officialsQuery.eq("is_active", true);

  // FIX-1488 (R5): started now, alongside the list read; settled before the assert below.
  const linksRead = readDirectoryLinks(supabase);
  // cc-491 (FIX-1554): the active governors, for the same reason as the engaged officials below.
  const governorsRead = readGovernors(supabase, "all", { label: "officials:directory-governors" });

  const { data, error } = await withDbTimeout(
    officialsQuery.order("last_name"),
    3000,
    "officials:directory"
  );

  if (error) console.error("officials fetch error:", error.message);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const officials: OfficialRow[] = (data ?? []).map(mapOfficial);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sbAny = supabase as any;

  // FIX-618/619: the display-only engagement rollup. The MV only holds rows for
  // officials with an engagement signal (a claim or any Q&A/comment activity), so
  // this is a small, bounded fetch — NOT one row per official. We fetch the whole
  // official slice ONCE and use it for two things below: (a) merging in officials
  // that sort past the index's 1000-row cap, and (b) attaching the rollup to each
  // card. We deliberately do NOT filter by the ~1000 loaded ids — that builds a
  // ~40KB in(...) URL the gateway rejects, silently zeroing every badge.
  const engagementByOfficial = await fetchAllEngagementRollup(supabase, "official");

  // The index loads only the first 1000 officials by last_name (PostgREST's
  // default cap; ~27k active officials). Officials carrying an engagement signal
  // are sparse and almost always sort PAST that window (e.g. the synthetic
  // Franklin officials), and a client-side sort can't order rows it never
  // fetched. Pull the few missing rollup officials into the payload so the badges
  // + "Most engaged" sort surface exactly the officials they exist for.
  //
  // cc-491 (FIX-1554): and the active governors, whom the same cap cuts off:
  // the first 1000 by last name end at "Barletta".
  const { governors } = await governorsRead;
  const present = new Set(officials.map((o) => o.id));
  const missingIds = joinIds(engagementByOfficial.keys(), governors.map((g) => g.id)).filter((id) => !present.has(id));
  if (missingIds.length > 0) {
    // FIX-902: chunked. The feeder is the engagement rollup — one row per
    // official carrying a claim or any Q&A/comment activity — so this list
    // grows with USE, not with a fixed page size, and nothing upstream caps it.
    // It is sparse today, which is exactly how FIX-899 stayed invisible for
    // months on this same page.
    const { rows: extra, complete: extraComplete } = await fetchChunkedByIds<unknown>(
      missingIds,
      (ids, { label }) => {
        // Builder split across variable assignment; returned INTO withDbTimeout
        // db-timeout-exempt: on the next line.
        let extraQuery = supabase.from("officials").select(OFFICIAL_SELECT).in("id", ids);
        // Match the active/former view so "Active" doesn't surprise-show a former
        // official; an engaged former official appears only under ?status=all.
        if (!includeFormer) extraQuery = extraQuery.eq("is_active", true);
        return withDbTimeout(extraQuery, 3000, label);
      },
      { label: "officials:directory-extra" }
    );
    if (!extraComplete) {
      console.warn(
        "officials:directory-extra — partial read; some engaged officials or governors are missing from the index"
      );
    }
    for (const o of extra as unknown[]) {
      officials.push(mapOfficial(o));
    }
  }

  // FIX-1488 (R5): a person appears once — by the page row when it is in the
  // list, else by the first of the person's records in the list's order, which
  // opens the person's page. An unlinked row is untouched; a failed links read
  // leaves the list as it was.
  const links = await linksRead;
  if (links) {
    const byId = new Map(officials.map((o) => [o.id, o]));
    const kept: OfficialRow[] = [];
    for (const card of directoryPersonCards(officials.map((o) => o.id), links)) {
      const o = byId.get(card.id);
      if (!o) continue;
      if (card.personPageId) {
        o.person_page_id = card.personPageId;
        o.more_records = card.moreRecords;
      }
      kept.push(o);
    }
    officials.splice(0, officials.length, ...kept);
  }

  // FIX-1227: the list reads have settled — never cache a render in which one
  // ran out of time. Before the tag read on purpose: "partial tags beat no
  // tags" (below) is that read's own decision.
  assertRenderNotDegraded();

  // Pre-fetch tags for all officials.
  //
  // FIX-899: this was ONE `.in("entity_id", officialIds)` over all ~1,000
  // officials the index loads — a ~40 KB request URL that PostgREST/Kong
  // rejects with "URI too long". withDbTimeout returns {data:null} on error and
  // the `?? []` below coalesced it away, so EVERY official silently got
  // `tags: []` and the directory rendered no pills at all (the FIX-426
  // swallowed-error class). Note the comment 15 lines above already warns about
  // exactly this URL-length trap for the engagement rollup — this read did it
  // anyway. FIX-901 moved the chunking onto the shared `fetchChunkedByIds`
  // (200-id chunks, the FIX-774 URL-width bound) so the unchunked form is the
  // harder thing to write. Each chunk still times out independently and this
  // surface deliberately stays in the helper's DEFAULT non-strict mode: partial
  // tags beat no tags on a directory, so a failed chunk is reported (and
  // logged) rather than thrown.
  if (officials.length > 0) {
    const { rows: tagRows, complete: tagsComplete } = await fetchChunkedByIds<
      EntityTag & { entity_id: string }
    >(
      officials.map((o) => o.id),
      (ids, { label }) =>
        withDbTimeout(
          sbAny
            .from("entity_tags")
            .select("entity_id,tag,tag_category,display_label,display_icon,visibility,confidence,generated_by,ai_model")
            .eq("entity_type", "official")
            .in("entity_id", ids) as PromiseLike<{
              data: Array<EntityTag & { entity_id: string }> | null;
              error: { message: string } | null;
            }>,
          3000,
          label
        ),
      { label: "officials:directory-tags" }
    );
    if (!tagsComplete) {
      console.warn("officials:directory-tags — partial tag read; some cards render fewer pills");
    }

    const tagsByOfficial: Record<string, EntityTag[]> = {};
    for (const t of tagRows) {
      const eid = t.entity_id as string;
      if (!tagsByOfficial[eid]) tagsByOfficial[eid] = [];
      tagsByOfficial[eid]!.push(t as EntityTag);
    }
    for (const o of officials) {
      o.tags = tagsByOfficial[o.id] ?? [];
    }
  }

  // FIX-618: attach the display-only engagement rollup (fetched above) so the
  // client-side "Most engaged" sort + OfficialCard badges read from the payload.
  // Officials with no rollup row fall back to EMPTY_ENGAGEMENT (no badges, sorts
  // last). Runs for the merged set, including officials pulled past the cap.
  for (const o of officials) {
    o.engagement = engagementByOfficial.get(o.id) ?? EMPTY_ENGAGEMENT;
  }

  return (
    <main id="main-content" className="min-h-screen bg-paper">
      <PageViewTracker entityType="official_list" />
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <PageHeader
          title="Officials"
          description="Every elected and appointed official — votes, donors, and promises on record."
          breadcrumb={[
            { label: "Civitics", href: "/" },
            { label: "Officials" },
          ]}
        />
      </div>
      <OfficialsList
        officials={officials}
        defaultSelectedId={searchParams.selected}
        includeFormer={includeFormer}
      />
    </main>
  );
}
