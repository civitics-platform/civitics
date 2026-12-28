// Public read-only page; no auth dependency. It reads searchParams (state,
// status, selected), so Next renders it per request; the 5 minutes it is held
// are the CDN's (next.config.mjs), whose key is the whole URL, query included:
// one state's page is never another's.
export const revalidate = 300;

import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import { assertListLoaded, recordDegradedRead } from "@/lib/degraded-render";
import { extra } from "@/lib/extra";
import { directoryCards, directoryDescription, leftOutLine } from "@/lib/officials-directory";
import { directoryAsk, readDirectory, readEngagedOutside } from "@/lib/officials-directory-read";
import { fetchAllRows, fetchChunkedByIds } from "@/lib/paginate";
import { isTransientReadError, type DirectoryLink } from "@/lib/person-records";
import { US_PLACES } from "@/lib/us-places-list";
import { HandOver } from "../components/HandOver";
import { Late } from "../components/Late";
import { OfficialsList, type Engagement, type Tags } from "./components/OfficialsList";
import { PageViewTracker } from "../components/PageViewTracker";
import { PageHeader } from "@civitics/ui";
import type { EntityTag } from "../components/tags/EntityTags";
import { fetchAllEngagementRollup } from "../lib/engagement";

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
  is_synthetic?: boolean;
  // cc-496: a governor's or a state legislator's row, whose money is not loaded.
  state_office: boolean;
  // cc-505: whose votes the card speaks of when it holds none: a member of
  // Congress, sitting or former, or a state legislator. null for anyone else.
  votes: "congress" | "state" | null;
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

/**
 * The tags of these officials (FIX-899: read by 200 ids at a time, as one read of
 * them all is an address too long to be answered). A chunk that failed leaves the
 * others: a card then shows what was read, and `complete` says that a filter by
 * tag would find too few. Each distinct tag is written once, and officials name
 * theirs by its place: a few dozen tags cover the whole list.
 */
async function readTags(supabase: ReturnType<typeof createPublicClient>, address: string, ids: string[]): Promise<Tags> {
  // entity_tags is not in the generated types — cast to read it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb = supabase as any;
  type TagRow = EntityTag & { entity_id: string };
  const { rows, complete } = await fetchChunkedByIds<TagRow>(
    ids,
    (chunk, { label }) =>
      withDbTimeout(
        sb
          .from("entity_tags")
          .select("entity_id,tag,tag_category,display_label,display_icon,visibility,confidence")
          .eq("entity_type", "official")
          .in("entity_id", chunk) as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>,
        3000,
        label,
      ),
    { label: "officials:directory-tags" },
  );
  if (!complete) console.warn("officials:directory-tags — partial tag read; some cards render fewer pills");
  const places = new Map<string, number>(), distinct: EntityTag[] = [], of: Record<string, number[]> = {};
  for (const { entity_id, ...tag } of rows) {
    const key = JSON.stringify(tag);
    if (!places.has(key)) places.set(key, distinct.push(tag) - 1);
    (of[entity_id] ??= []).push(places.get(key)!);
  }
  return { address, complete, distinct, of };
}

export default async function OfficialsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const supabase = createPublicClient();
  const ask = directoryAsk(searchParams);
  const address = JSON.stringify(ask);

  // Beside the list. The links decide who is on it, a person once (FIX-1488), and
  // so its count: the page waits for them. The rollup is FIX-618/619's: only
  // officials with an engagement signal have a row in it, so it is read whole,
  // never by the ids of the list (an in(...) that long is refused).
  const linksRead = extra(LINKS_LABEL, readDirectoryLinks(supabase));
  const rollupRead = extra("engagement:all-rollup", fetchAllEngagementRollup(supabase, "official"));

  // cc-501: who is listed, and why, is officials-directory-read.ts.
  const { listed, leftOut, judgesListed, former, selected, lost } = await readDirectory(supabase, ask);
  // FIX-1570: a list that did not load is a 500, never "0 officials". The first
  // byte leaves after this, and carries the status.
  assertListLoaded(lost);

  const links = await linksRead;
  const { cards: officials, selectedId } = directoryCards({ listed, added: former, selected, links });

  // What the list is worked with, not what it is (cc-513): read after it, and
  // handed to it when it comes (components/HandOver.tsx).
  const tags = extra("officials:directory-tags", readTags(supabase, address, officials.map((o) => o.id)));
  const engagement = extra("officials:engagement", rollupRead.then(async (rollup): Promise<Engagement | null> => {
    if (!rollup) return null;
    // Those with a signal whom the list does not hold join it under "Most
    // engaged", which is what they are read for; its other orders stay as they are.
    const here = new Set([...listed, ...officials].map((o) => o.id));
    const outside = await readEngagedOutside(supabase, [...rollup.keys()].filter((id) => !here.has(id)), ask);
    const more = directoryCards({ listed, added: [...outside, ...former], selected, links }).cards.filter((o) => !here.has(o.id));
    return { address, rollups: Object.fromEntries(rollup), more };
  }));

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
        address={address}
        late={
          <>
            <Late key={`tags ${address}`} read={tags}>{(value) => <HandOver name="tags" value={value} />}</Late>
            <Late key={`engagement ${address}`} read={engagement}>{(value) => <HandOver name="engagement" value={value} />}</Late>
          </>
        }
      />
    </main>
  );
}
