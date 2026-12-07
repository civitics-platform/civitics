// FIX-1475 (cc-370, G6) — a person's other records answer 307 to the person's
// page.
//
// /officials/<other record> → /officials/<the person's page row>#record-<other
// record>, from the middleware, before the page renders (a page-level redirect
// under officials/[id]/loading.tsx degrades to a 200: FIX-418/433/439).
//
// It is the FIX-1278 resolver (official-redirects.ts) over a second list: one
// PostgREST read per isolate per hour (60 s after a failure), the same timeout
// and single in-flight load, and it FAILS OPEN — a miss or a failed load
// returns null and the page renders as before. Its log prefix is
// `[person-redirects]`.
//
// The list: every link that is not a person's own page row
// (`evidence_kind=neq.primary_bioguide`), each with its person's
// `primary_official_id`; `redirectPairs` (person-records.ts) drops a self row,
// a malformed row, and a person whose page row is itself someone else's record.
// 292 rows on prod at cc-370's read 8 (2026-12-07), under ROW_CAP; the
// resolver logs when a read reaches the cap.
//
// 307, not 308: a link is one DELETE from undone, and a person's page row can
// change. `?record=1` skips it, so the record's own page (its donors, its
// sources) stays reachable; the records section links each record that way.
// The retired-official 308 (FIX-1278) is asked first and wins.

import {
  createRedirectResolver,
  type RedirectResolver,
  type RedirectResolverOptions,
  type RedirectSource,
} from "./official-redirects";
import { recordAnchor, redirectPairs, skipsPersonRedirect } from "./person-records";

export const PERSON_REDIRECTS: RedirectSource = {
  name: "person-redirects",
  query: "official_person_links?select=official_id,people!person_id(primary_official_id)&evidence_kind=neq.primary_bioguide",
  // Documentation only: the rows are nested, so `pairs` maps them.
  from: "official_id",
  to: "people.primary_official_id",
  foldCase: true,
  pairs: (body) => redirectPairs(body),
};

export function createPersonRedirectResolver(opts: Omit<RedirectResolverOptions, "source">): RedirectResolver {
  return createRedirectResolver({ ...opts, source: PERSON_REDIRECTS });
}

export type OfficialRedirect =
  | { status: 308; pathname: string }
  | { status: 307; pathname: string; hash: string };

/**
 * What /officials/<id> answers before the page, in order: a retired id's 308
 * to its survivor (FIX-1278); else, unless `?record=1`, a person's other
 * record's 307 to the person's page at that record's row; else null (render).
 */
export async function decideOfficialRedirect(
  id: string,
  searchParams: { get(name: string): string | null },
  resolvers: { retired: RedirectResolver; person: RedirectResolver },
): Promise<OfficialRedirect | null> {
  const survivor = await resolvers.retired.resolve(id);
  if (survivor) return { status: 308, pathname: `/officials/${survivor}` };
  if (skipsPersonRedirect(searchParams)) return null;
  const page = await resolvers.person.resolve(id);
  if (!page) return null;
  return { status: 307, pathname: `/officials/${page}`, hash: `#${recordAnchor(id)}` };
}
