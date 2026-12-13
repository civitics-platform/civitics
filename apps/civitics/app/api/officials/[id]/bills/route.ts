import { NextResponse } from "next/server";
import { unstable_noStore as noStore } from "next/cache";
import { createPublicClient } from "@civitics/db";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import { supabaseUnavailable, unavailableResponse, withDbTimeout } from "@/lib/supabase-check";
import {
  COSPONSORED_PAGE,
  FIRST_CONGRESS_ON_RECORD,
  SPONSORED_CAP,
  SUMMARY_MAX_PAGES,
  SUMMARY_PAGE,
  billsCursorOf,
  buildBillsSummary,
  cosponsoredRow,
  currentCongress,
  cursorFilter,
  parseBillsQuery,
  sponsoredRow,
  type BillsCursor,
  type BillsQuery,
  type RawCosponsored,
  type RawSponsored,
} from "@/lib/official-bills";

export const dynamic = "force-dynamic";

// FIX-1512 (cc-414, record-pages s5b) — GET /api/officials/[id]/bills: the measures a
// member sponsored and cosponsored, as they are on record here, for the
// officials page's Bills tab. Built as the votes route is (FIX-1482).
//
//   ?view=summary                 per Congress from the 117th to the sitting
//                                 one: sponsored, cosponsored (withdrawn
//                                 excluded) and withdrawn counts
//   ?view=sponsored[&congress=n]  every sponsored measure, newest introduced
//                                 first, at most 1,000 (`capped` says so)
//   ?view=cosponsored[&congress=n][&after=<cursor>]
//                                 50 a call, newest date_added first (no date
//                                 last); withdrawn rows returned, marked;
//                                 `next` is the cursor while rows remain
//
// Reads, all through PostgREST on the public client:
//   sponsored    bill_details by primary_sponsor_id (index
//                shadow_bill_details_primary_sponsor), its proposal embedded
//                (bill_details_proposal_id_fkey, to-one)
//   cosponsored  proposal_cosponsors by official_id (index
//                proposal_cosponsors_official_id), the proposal and its
//                bill_details embedded (to-one each); a Congress filters on the
//                embedded bill_details.congress_number, both embeds !inner
//   summary      the same two reads with only congress_number (and
//                date_withdrawn): one request for the sponsored rows (≤ 1,000),
//                the cosponsored rows 1,000 a request in the list's own order,
//                at most 10 requests. Counted here — the counts equal the
//                lists' lengths because they are the same reads.
//
// Anything else — an unknown, repeated or malformed parameter, an id that is
// not a uuid — is a 400 before any database call (parseBillsQuery).
//
// PUBLIC, CDN-CACHED: the same answer for every visitor (anon client),
// withPublicCdnCache on the 200 only. Rate bucket: middleware's "graph"
// (60/min per client), beside the votes route's line in getRateLimitBucket.
//
// noStore(): Next 14 would otherwise answer a supabase-js read made from a GET
// handler from its Data Cache for a year (the FIX-1208 mechanism).

const SPONSORED_SELECT = "proposal_id, bill_number, congress_number, proposals!inner(id, title, introduced_at, status)";
const COSPONSORED_SELECT =
  "id, proposal_id, is_original_cosponsor, date_added, date_withdrawn, " +
  "proposals!inner(id, title, introduced_at, status, bill_details!inner(bill_number, congress_number))";
const SUMMARY_SPONSORED_SELECT = "congress_number, proposals!inner(id)";
const SUMMARY_COSPONSORED_SELECT = "id, date_added, date_withdrawn, proposals!inner(bill_details!inner(congress_number))";

const TIMEOUT_MS = 5000;

class ReadFailed extends Error {}

type Db = ReturnType<typeof createPublicClient>;

// supabase-js's generated types do not follow an order on an embedded column
// or a filter on a nested embed; the reads below are checked against the
// clone's PostgREST (cc-414 Phase 0) instead.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const from = (db: Db, table: string): any => (db as any).from(table);

async function run<T>(query: PromiseLike<{ data: unknown; error: unknown }>, label: string): Promise<T[]> {
  const { data, error } = (await withDbTimeout(query, TIMEOUT_MS, label)) as {
    data: unknown;
    error: { code?: unknown; message?: unknown } | null;
  };
  if (error || !Array.isArray(data)) {
    throw new ReadFailed(`${label}: code=${String(error?.code ?? "(none)")} message=${String(error?.message ?? "no data")}`);
  }
  return data as T[];
}

/** Sponsored measures, newest introduced first, at most SPONSORED_CAP. */
async function readSponsored(db: Db, q: BillsQuery) {
  let query = from(db, "bill_details")
    .select(SPONSORED_SELECT)
    .eq("primary_sponsor_id", q.id);
  query = q.congress !== null ? query.eq("congress_number", q.congress) : query.gte("congress_number", FIRST_CONGRESS_ON_RECORD);
  const rows = await run<RawSponsored>(
    query
      .order("proposals(introduced_at)", { ascending: false, nullsFirst: false })
      .order("proposal_id", { ascending: false })
      .limit(SPONSORED_CAP),
    "officials:bills-sponsored",
  );
  return { rows: rows.map(sponsoredRow), capped: rows.length >= SPONSORED_CAP };
}

/** One page of cosponsored rows in the list's order, from a cursor. */
function cosponsoredQuery(db: Db, select: string, id: string, congress: number | null, after: BillsCursor | null, limit: number) {
  let query = from(db, "proposal_cosponsors").select(select).eq("official_id", id);
  query =
    congress !== null
      ? query.eq("proposals.bill_details.congress_number", congress)
      : query.gte("proposals.bill_details.congress_number", FIRST_CONGRESS_ON_RECORD);
  if (after) query = query.or(cursorFilter(after));
  return query
    .order("date_added", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .limit(limit);
}

async function readCosponsored(db: Db, q: BillsQuery) {
  const rows = await run<RawCosponsored>(
    cosponsoredQuery(db, COSPONSORED_SELECT, q.id, q.congress, q.after, COSPONSORED_PAGE + 1),
    "officials:bills-cosponsored",
  );
  const page = rows.slice(0, COSPONSORED_PAGE);
  const last = page[page.length - 1];
  return {
    rows: page.map(cosponsoredRow),
    next: rows.length > COSPONSORED_PAGE && last ? billsCursorOf(last) : null,
  };
}

type SummaryCosponsored = {
  id: string;
  date_added: string | null;
  date_withdrawn: string | null;
  proposals: { bill_details: { congress_number: number | null } | null } | null;
};

async function readSummary(db: Db, q: BillsQuery) {
  const sponsoredP = run<{ congress_number: number | null }>(
    from(db, "bill_details")
      .select(SUMMARY_SPONSORED_SELECT)
      .eq("primary_sponsor_id", q.id)
      .gte("congress_number", FIRST_CONGRESS_ON_RECORD)
      .limit(SPONSORED_CAP),
    "officials:bills-summary-sponsored",
  );
  const cosponsoredP = (async () => {
    const out: SummaryCosponsored[] = [];
    let after: BillsCursor | null = null;
    for (let i = 0; i < SUMMARY_MAX_PAGES; i++) {
      const page: SummaryCosponsored[] = await run<SummaryCosponsored>(
        cosponsoredQuery(db, SUMMARY_COSPONSORED_SELECT, q.id, null, after, SUMMARY_PAGE),
        "officials:bills-summary-cosponsored",
      );
      out.push(...page);
      if (page.length < SUMMARY_PAGE) return { rows: out, capped: false };
      const last = page[page.length - 1]!;
      after = { dateAdded: last.date_added?.slice(0, 10) ?? null, id: last.id };
    }
    return { rows: out, capped: true };
  })();
  const [sponsored, cosponsored] = await Promise.all([sponsoredP, cosponsoredP]);
  return buildBillsSummary({
    sponsored,
    cosponsored: cosponsored.rows.map((r) => ({
      congress_number: r.proposals?.bill_details?.congress_number ?? null,
      withdrawn: r.date_withdrawn !== null,
    })),
    current: currentCongress(),
    capped: cosponsored.capped || sponsored.length >= SPONSORED_CAP,
  });
}

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const parsed = parseBillsQuery(params.id, new URL(request.url).searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  if (supabaseUnavailable()) return unavailableResponse();
  noStore();

  const q = parsed.query;
  const db = createPublicClient();
  try {
    const body =
      q.view === "summary" ? await readSummary(db, q) : q.view === "sponsored" ? await readSponsored(db, q) : await readCosponsored(db, q);
    return withPublicCdnCache(NextResponse.json(body));
  } catch (err) {
    console.error(
      `[officials:bills] view=${q.view} FAILED for official_id=${q.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return NextResponse.json({ error: "Could not read this member's bills" }, { status: 503 });
  }
}
