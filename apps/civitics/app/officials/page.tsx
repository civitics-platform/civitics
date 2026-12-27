// Public read-only page; no auth dependency. It reads searchParams (state,
// status, selected), so Next renders it per request; the 5 minutes it is held
// are the CDN's (next.config.mjs), whose key is the whole URL, query included:
// one state's page is never another's.
export const revalidate = 300;

import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import { assertListLoaded, recordDegradedRead } from "@/lib/degraded-render";
import { directoryCards, directoryDescription, leftOutLine } from "@/lib/officials-directory";
import { directoryAsk, readDirectory, readEngagedOutside } from "@/lib/officials-directory-read";
import { fetchAllRows, fetchChunkedByIds } from "@/lib/paginate";
import { isTransientReadError, type DirectoryLink } from "@/lib/person-records";
import { US_PLACES } from "@/lib/us-places-list";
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
  role_title: string;
  party: string | null;
  photo_url: string | null;
  district_name: string | null;
  term_start: string | null;
  term_end: string | null;
  is_active: boolean | null;
  state_name: string | null;
  // The seat as printed: a legislature's chamber ("House", "NH House"), or another
  // body ("CA9", "City Council"), and the office's level ("Federal", "State", …).
  chamber: string | null;
  body: string | null;
  level: string | null;
  tags?: EntityTag[];
  is_synthetic?: boolean;
  // cc-496: a governor's or a state legislator's row, whose money is not loaded.
  state_office: boolean;
  // cc-505: whose votes the card speaks of when it holds none: a member of
  // Congress, sitting or former, or a state legislator. null for anyone else.
  votes: "congress" | "state" | null;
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
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const supabase = createPublicClient();
  const ask = directoryAsk(searchParams);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sbAny = supabase as any;

  // cc-501: who is listed, and why, is officials-directory-read.ts. The links are
  // FIX-1488's (a person appears once), and the rollup is FIX-618/619's: only
  // officials with an engagement signal have a row in it, so it is read whole,
  // never by the ids of the list (an in(...) that long is refused).
  const [{ listed, leftOut, judgesListed, former, selected, lost }, rollup, links] = await Promise.all([
    readDirectory(supabase, ask),
    fetchAllEngagementRollup(supabase, "official"),
    readDirectoryLinks(supabase),
  ]);
  // FIX-1570: a list that did not load is a 500, never "0 officials". Before the
  // reads that build on it.
  assertListLoaded(lost);

  const engagementByOfficial = rollup ?? new Map<string, EngagementRollup>();
  const present = new Set(listed.map((o) => o.id));
  const engaged = await readEngagedOutside(supabase, [...engagementByOfficial.keys()].filter((id) => !present.has(id)), ask);

  const { cards: officials, selectedId } = directoryCards({ listed, added: [...engaged, ...former], selected, links });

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
  let tagsLoaded = true;
  if (officials.length > 0) {
    const { rows: tagRows, complete: tagsComplete } = await fetchChunkedByIds<
      EntityTag & { entity_id: string }
    >(
      officials.map((o) => o.id),
      (ids, { label }) =>
        withDbTimeout(
          sbAny
            .from("entity_tags")
            .select("entity_id,tag,tag_category,display_label,display_icon,visibility,confidence")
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
    tagsLoaded = tagsComplete;
    if (!tagsComplete) {
      console.warn("officials:directory-tags — partial tag read; some cards render fewer pills");
    }

    const tagsByOfficial: Record<string, EntityTag[]> = {};
    // One object for each distinct tag: React writes a repeated object into the
    // page once and refers to it after, and a few dozen tags cover the whole list.
    const distinct = new Map<string, EntityTag>();
    for (const { entity_id, ...tag } of tagRows) {
      const key = JSON.stringify(tag);
      if (!distinct.has(key)) distinct.set(key, tag);
      (tagsByOfficial[entity_id] ??= []).push(distinct.get(key)!);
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
          description={directoryDescription(judgesListed)}
          breadcrumb={[
            { label: "Civitics", href: "/" },
            { label: "Officials" },
          ]}
        />
      </div>
      <OfficialsList
        officials={officials}
        places={US_PLACES}
        state={ask.state}
        leftOut={leftOutLine(leftOut, judgesListed)}
        defaultSelectedId={selectedId ?? undefined}
        includeFormer={ask.includeFormer}
        tagsLoaded={tagsLoaded}
        engagementLoaded={rollup !== null}
      />
    </main>
  );
}
