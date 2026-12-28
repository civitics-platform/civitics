/**
 * Whose page says that state campaign money is not loaded (cc-496, FIX-1561).
 *
 * The donor figures are the FEC's, which covers federal races only. A governor
 * and a state legislator raise their money under their state's own reporting,
 * and none of it is loaded, so on their rows a zero is not "took no money".
 *
 * WHO: by the row's source, never by its title (five of the Postal Service's
 * board are titled Governor). A row the governors' pass wrote, or one with an
 * `openstates_id`. A row that also carries a bioguide is a member of Congress,
 * whose money the FEC does cover: it keeps the usual words.
 *
 * Pure, with no imports: the directory's client card reads it too.
 */

/** `officials.metadata.source` of the pass's rows: packages/data/src/lib/governors-rows.ts, which the app does not import. */
export const GOVERNORS_SOURCE = "wikidata_governors";

/** Three columns of an `officials` row, as the page's, the directory's and the records' reads alias them. */
export type RowSource = {
  /** `metadata->>source` */
  record_source?: unknown;
  /** `source_ids->>openstates_id` */
  openstates_id?: unknown;
  /** `source_ids->>congress_gov` */
  congress_gov?: unknown;
};

/** Two more, for `isServingJudgeRow`. */
export type JudgeRow = {
  /** `source_ids->>fjc_nid`: the Federal Judicial Center's id of a judge. */
  fjc_nid?: unknown;
  is_active?: unknown;
};

const has = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

export function isGovernorRow(row: RowSource): boolean {
  return row.record_source === GOVERNORS_SOURCE;
}

/**
 * A federal judge who sits today (cc-512): an active row matched to the Judicial
 * Center's own list, which says who has left (packages/data/src/pipelines/federal-judges).
 */
export function isServingJudgeRow(row: JudgeRow): boolean {
  return row.is_active === true && has(row.fjc_nid);
}

/** Holds an office whose page is indexed though it shows no vote, money or connection (`pageIndexed`). */
export function holdsIndexedOffice(row: RowSource & JudgeRow): boolean {
  return isGovernorRow(row) || isServingJudgeRow(row);
}

/** A governor's row or a state legislator's: money raised for this office is not on record here. */
export function isStateOfficeRow(row: RowSource): boolean {
  return isGovernorRow(row) || (has(row.openstates_id) && !has(row.congress_gov));
}

// ── The words ───────────────────────────────────────────────────────────────

export const STATE_MONEY_HEADING = "State campaign money isn't loaded yet";

export const STATE_MONEY_LINE =
  "The donations on Civitics come from the Federal Election Commission, which covers federal races only. " +
  "Money raised for state office is reported to each state, and we haven't loaded those records.";

/** Under a list of federal donors: they ran for federal office on this same row. */
export const FEDERAL_ONLY_LINE = "Federal races only. Money raised for state office isn't loaded yet.";

/**
 * One money figure's cell: `amount` is what it counts, `text` how it prints.
 * A zero on a state office's row prints a dash and says why.
 */
export function moneyCell(stateOffice: boolean, amount: number, text: string): { value: string; note?: string } {
  if (amount !== 0) return { value: text };
  return stateOffice ? { value: "—", note: STATE_MONEY_HEADING } : { value: text, note: "FEC sync weekly" };
}

/** A linked record that holds neither votes nor donations (PersonRecords). */
export function nothingHeldLine(stateOffice: boolean): string {
  return stateOffice
    ? `This record holds no votes of its own. ${STATE_MONEY_HEADING}.`
    : "This record holds no votes or donations of its own.";
}
