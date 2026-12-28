/**
 * A row of nobody who sat on a council (FIX-1574, cc-508).
 *
 * A city's Legistar feed lists everyone its clerk ever named, and each was once
 * given a row titled Council Member. The councils' pass marks the ones who never
 * sat there `metadata.council_member: false`
 * (packages/data/src/pipelines/legistar/council-membership.ts). They are private
 * people, most of them city staff: their row answers as one that is not there.
 *
 * cc-512: so does every read that could print its name or title. Such a row is
 * inactive and sits on no body, so a list of who serves never holds one. A search
 * by name, a read by id, and an edge or a donation can: money was matched to some
 * of these rows by name alone. council-member.test.ts reads every `officials`
 * read in this app and fails on one that is neither filtered nor explained.
 *
 * No mark is the usual case, a real council member's row among them.
 */

/** Beside the columns of an `officials` read; `->>` gives a JSON false as text. */
export const COUNCIL_MEMBER_COLUMN = "council_member:metadata->>council_member";

/** The row, or null as a missing one gives: a marked row is not shown. */
export function shownOfficial<T extends { council_member?: unknown }>(row: T | null | undefined): T | null {
  return !row || row.council_member === "false" ? null : row;
}

/**
 * The same rule in a read's WHERE, so a `.limit()` counts only rows that are
 * shown. `officials.metadata` is NOT NULL, so no unmarked row is lost to it.
 */
export function shownOfficials<Q extends { not(column: string, operator: string, value: unknown): Q }>(query: Q): Q {
  return query.not("metadata", "cs", '{"council_member":false}');
}

/** The ids of the marked rows of a read that asked for `COUNCIL_MEMBER_COLUMN`: for a line or an edge that names one. */
export function markedOfficialIds(rows: ReadonlyArray<{ id: string; council_member?: unknown }>): Set<string> {
  return new Set(rows.filter((r) => shownOfficial(r) === null).map((r) => r.id));
}

/** The edges that touch no marked row. A donation matched by name to somebody who holds no office is not drawn. */
export function edgesOfShown<E extends { from_id: string; to_id: string }>(edges: E[], marked: ReadonlySet<string>): E[] {
  return marked.size === 0 ? edges : edges.filter((e) => !marked.has(e.from_id) && !marked.has(e.to_id));
}
