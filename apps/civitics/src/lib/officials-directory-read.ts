/**
 * Who the officials directory lists, and the reads that list them (cc-501).
 *
 * THE LIST is the people who hold office: every active row that is not a
 * candidate, a state legislator or an agency appointee. By the row's source and
 * tier, never by its title: "Governor" is also a seat on the Postal Service's
 * board, and "Representative" a state legislator's title.
 *
 * It read the first 1,000 active rows by last name before, of a table that is
 * mostly candidates, so 19 of the clone's 537 sitting members were in it and
 * the page's own search could not find the rest.
 *
 * LEFT OUT of it (cc-505): the rows of a source that does not record who still
 * serves (`leftOutAs` below). `?selected=` still opens one.
 *
 * A STATE (`?state=NH`) brings its legislators and keeps that state's rows of
 * the list. `?status=all` adds former members of Congress, and with a state
 * picked that state's former legislators too (cc-542): without one the list has
 * no legislators to add them to. `?selected=<id>` adds that one row, whatever it is.
 *
 * Every read pages past PostgREST's 1,000-row cap, is bounded, and is recorded
 * as degraded when it did not complete. The list, and the former members when
 * they are asked for, are what the page is about: `lost` names the ones that did
 * not load, and the page then answers 500 (FIX-1570).
 */

import type { OfficialRow } from "../../app/officials/page";
import { shownOfficials } from "./council-member";
import { lostRead, recordDegradedRead, type DegradedSink, type LostRead } from "./degraded-render";
import { onStateJurisdiction } from "./official-state";
import { fetchAllRows, fetchChunkedByIds } from "./paginate";
import { isTransientReadError } from "./person-records";
import { isGovernorRow, isStateOfficeRow } from "./state-office-money";
import type { LeftOut } from "./officials-directory";
import { withDbTimeout } from "./supabase-check";
import { placeName } from "./us-places-list";

// ── What the URL asks for ───────────────────────────────────────────────────

export type DirectoryAsk = { state: string | null; includeFormer: boolean; selected: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A state that is not one of the 56 places, or an id that is not one, is no ask at all. */
export function directoryAsk(params: Record<string, string | string[] | undefined>): DirectoryAsk {
  const one = (key: string): string => { const v = params[key]; return typeof v === "string" ? v.trim() : ""; };
  const state = one("state").toUpperCase();
  const selected = one("selected").toLowerCase();
  return {
    state: placeName(state) ? state : null,
    includeFormer: one("status") === "all",
    selected: UUID.test(selected) ? selected : null,
  };
}

// ── The rows ────────────────────────────────────────────────────────────────

/** The PLUM Book's rows and the Senate's confirmations: each agency's page lists its own. */
export const APPOINTEE_SOURCES = ["plum_book", "congress_nominations"] as const;

/** `is.null` is said out loud: `not.in` alone drops a row with no source, which is most of the list. */
const NOT_AN_APPOINTEE = `metadata->>source.is.null,metadata->>source.not.in.(${APPOINTEE_SOURCES.join(",")})`;
/** isStateOfficeRow's rule: a member of Congress who was a state legislator is a member. */
const NOT_A_STATE_LEGISLATOR = "source_ids->>openstates_id.is.null,source_ids->>congress_gov.not.is.null";
const A_MEMBER_OR_A_STATE_LEGISLATOR = "source_ids->>congress_gov.not.is.null,source_ids->>openstates_id.not.is.null";

/**
 * Whom `is_active` is not true of, by the source that wrote it (cc-505).
 *
 * CourtListener's positions often carry no end, and its writer marks a judge
 * active for want of one: O'Connor, Souter and Stevens among them. A judge with
 * an `fjc_nid` was matched to the Federal Judicial Center's own list (cc-507),
 * which does say, and is listed. San Francisco's Legistar feed is years old.
 */
export function leftOutAs(sourceIds: Record<string, unknown> | null | undefined): keyof LeftOut | null {
  const has = (key: string): boolean => sourceIds?.[key] != null;
  if (has("courtlistener_person_id") && !has("fjc_nid")) return "judges";
  return has("legistar:sfgov") ? "supervisors" : null;
}

const select = (ofState: boolean): string =>
  `id, full_name, role_title, party, photo_url, district_name, term_start, term_end, is_active, tier,
   source_ids, record_source:metadata->>source, is_synthetic,
   jurisdictions!jurisdiction_id${ofState ? "!inner" : ""}(name, type),
   governing_bodies!governing_body_id(short_name, type)`;

/**
 * OpenStates files a legislature of one chamber as an upper house. The District
 * has a Council and Nebraska one Legislature, and neither has a senate beside a
 * house, so the stored short name is not printed.
 */
const ONE_CHAMBER: Record<string, string> = { "DC Senate": "DC Council", "NE Senate": "NE Legislature" };

/** The level of the office held, by the type of the place its row sits on. A member of Congress's is a state. */
const LEVEL: Record<string, string> = {
  country: "Federal",
  state: "State",
  federal_district: "District",
  unincorporated_territory: "Territory",
  county: "Local",
  city: "Local",
};

/**
 * The body the row holds a seat in, as printed (a legislature's chamber apart
 * from a court, a council or the presidency), and the office's level. A
 * candidate holds none of them: the row names the seat they seek.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function seat(o: any): Pick<OfficialRow, "chamber" | "body" | "level"> {
  if (o.tier === "candidate") return { chamber: null, body: null, level: null };
  const name: string | null = o.governing_bodies?.short_name ?? null;
  const legislature = ["legislature_upper", "legislature_lower"].includes(o.governing_bodies?.type);
  return {
    chamber: legislature && name ? (ONE_CHAMBER[name] ?? name) : null,
    body: legislature ? null : name,
    level: o.source_ids?.congress_gov ? "Federal" : (LEVEL[o.jurisdictions?.type] ?? null),
  };
}

/** What the list and the card print, and no more: about 800 of these are in the page twice, as markup and as props. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toOfficialRow(o: any): OfficialRow {
  const source = { record_source: o.record_source, ...o.source_ids };
  return {
    id: o.id,
    full_name: o.full_name,
    role_title: o.role_title,
    party: o.party ?? null,
    photo_url: o.photo_url ?? null,
    district_name: o.district_name ?? null,
    term_start: o.term_start ?? null,
    term_end: o.term_end ?? null,
    is_active: o.is_active ?? null,
    state_name: o.jurisdictions?.name ?? null,
    ...seat(o),
    is_synthetic: o.is_synthetic ?? false,
    state_office: isStateOfficeRow(source),
    votes: o.source_ids?.congress_gov != null ? "congress" : isStateOfficeRow(source) && !isGovernorRow(source) ? "state" : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
type ReadOptions = { ms?: number; sink?: DegradedSink };
type Stored = { source_ids: Record<string, unknown> | null };

/** Every row `narrow` leaves, in the list's order; a failed read is logged, and is `lost`. */
async function readRows(
  db: Db, state: string | null, narrow: (query: Db) => Db, label: string, { ms = 3000, sink }: ReadOptions,
): Promise<{ rows: Stored[]; lost: LostRead[] }> {
  const { rows, error } = await fetchAllRows<Stored>((from, to) => {
    const query = narrow(db.from("officials").select(select(state !== null)));
    return withDbTimeout(
      (state ? onStateJurisdiction(query, state) : query).order("last_name").order("id").range(from, to) as
        PromiseLike<{ data: Stored[] | null; error: { message: string } | null }>,
      ms, label, sink);
  });
  if (error) {
    console.error(`[${label}] officials not read: ${error.message}`);
    if (isTransientReadError(error)) recordDegradedRead(label, "read failed", sink);
    return { rows: [], lost: [lostRead(label, error)] };
  }
  return { rows, lost: [] };
}

const NOT_ASKED: { rows: Stored[]; lost: LostRead[] } = { rows: [], lost: [] };

/** The three reads the URL asks for, at once; and whom the list leaves out of this view, which the page says. */
export async function readDirectory(
  db: Db, ask: DirectoryAsk, options: ReadOptions = {},
): Promise<{ listed: OfficialRow[]; leftOut: LeftOut; judgesListed: boolean; former: OfficialRow[]; selected: OfficialRow | null; lost: LostRead[] }> {
  const [active, former, selected] = await Promise.all([
    readRows(db, ask.state, (q) => {
      const holders = q.eq("is_active", true).neq("tier", "candidate").or(NOT_AN_APPOINTEE);
      return ask.state ? holders : holders.or(NOT_A_STATE_LEGISLATOR);
    }, "officials:directory", options),
    ask.includeFormer
      ? readRows(db, ask.state, (q) => {
        const left = q.eq("is_active", false);
        return ask.state ? left.or(A_MEMBER_OR_A_STATE_LEGISLATOR) : left.not("source_ids->>congress_gov", "is", null);
      }, "officials:directory-former", options)
      : NOT_ASKED,
    ask.selected ? readRows(db, null, (q) => shownOfficials(q.eq("id", ask.selected)), "officials:directory-selected", options) : NOT_ASKED,
  ]);
  const kinds = active.rows.map((r) => leftOutAs(r.source_ids));
  const listed = active.rows.filter((_, i) => kinds[i] === null);
  return {
    listed: listed.map(toOfficialRow),
    leftOut: { judges: kinds.includes("judges"), supervisors: kinds.includes("supervisors") },
    judgesListed: listed.some((r) => r.source_ids?.["courtlistener_person_id"] != null || r.source_ids?.["fjc_nid"] != null),
    former: former.rows.map(toOfficialRow),
    selected: selected.rows.map(toOfficialRow)[0] ?? null,
    lost: [...active.lost, ...former.lost],
  };
}

/**
 * The officials with an engagement signal (a claim, a question, a comment) that
 * the list does not hold, so "Most engaged" can order them; a former one only
 * beside the former members, and never one the list leaves out. The ids are the
 * rollup's, which grows with use, so the read is chunked (FIX-902).
 */
export async function readEngagedOutside(
  db: Db, ids: readonly string[], ask: DirectoryAsk, { ms = 3000, sink }: ReadOptions = {},
): Promise<OfficialRow[]> {
  if (ids.length === 0) return [];
  const { rows, complete } = await fetchChunkedByIds<Stored>(
    [...ids],
    (chunk, { label }) => {
      let query = shownOfficials<Db>(db.from("officials").select(select(ask.state !== null)).in("id", chunk));
      if (!ask.includeFormer) query = query.eq("is_active", true);
      return withDbTimeout(ask.state ? onStateJurisdiction(query, ask.state) : query, ms, label, sink) as
        PromiseLike<{ data: Stored[] | null; error: { message: string } | null }>;
    },
    { label: "officials:directory-extra" },
  );
  if (!complete) console.warn("officials:directory-extra — partial read; some engaged officials are missing from the list");
  return rows.filter((r) => leftOutAs(r.source_ids) === null).map(toOfficialRow);
}
