/**
 * USASpending's assistance type codes, sorted into the ones we store as grants
 * and the ones we skip.
 *
 * USASpending recoded assistance in 2026. Its own map of old codes to new:
 * `02 03 04` → `F001`, `05` → `F002`, `11` → `F010`. A file carries both, so
 * both are read. Until this list held the F codes, three quarters of FY2026's
 * grant dollars were skipped (cc-493).
 *
 * A code in neither set is skipped like the others, but the run names it: the
 * next recoding must not pass unseen.
 */

/** Grants, cooperative agreements and other financial assistance. */
export const GRANT_CODES = new Set([
  "02", "03", "04", "05", "11",
  "F001", "F002", "F010",
]);

/**
 * Loans, insurance and direct payments: the relationship enum has no row for them.
 * Nor for F008, "Asset Forfeiture / Equitable Sharing", and F009, "Sale, Exchange,
 * or Donation of Property and Goods" (USASpending's own names).
 */
export const NON_GRANT_CODES = new Set([
  "06", "07", "08", "09", "10",
  "F003", "F004", "F005", "F006", "F007", "F008", "F009",
]);

export function classifyAssistanceCode(code: string): "grant" | "not a grant" | "unknown" {
  if (GRANT_CODES.has(code)) return "grant";
  return NON_GRANT_CODES.has(code) ? "not a grant" : "unknown";
}
