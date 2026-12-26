/**
 * What the pages say of federal contracts and grants, beside the amounts
 * themselves (FIX-1560, cc-498). Pure, with no imports.
 */

/**
 * An award's own page on USASpending, if its row holds the address.
 *
 * Only the full key opens one. The old API loader's 1,925 contract rows (the
 * clone, 2026-12-26), the largest on record among them, hold the bare contract
 * number instead, and USASpending answers that with a 404. Those get no link.
 */
export function awardHref(sourceUrl: string | null | undefined): string | null {
  return sourceUrl && /^https:\/\/www\.usaspending\.gov\/award\/(CONT|ASST)_[^/]+\/?$/.test(sourceUrl)
    ? sourceUrl
    : null;
}

/** get_agency_page returns an agency's largest awards, this many at most. */
export const AGENCY_PAGE_AWARDS = 100;

/**
 * The agency page's money box.
 *
 * Under the limit the page has every award, so their sum is the agency's own
 * total. At the limit it has the largest 100, and the box adds up the rows the
 * page lists: one row a recipient, type and year, so a recipient can be in it
 * twice (39 of the clone's 69 agencies).
 */
export function agencySpendingBox(
  awards: Array<{ amount_cents: number }>,
  listed: Array<{ totalCents: number }>,
): { cents: number; label: string } {
  if (awards.length < AGENCY_PAGE_AWARDS) {
    return { cents: awards.reduce((sum, a) => sum + a.amount_cents, 0), label: "Spending on record" };
  }
  return {
    cents: listed.reduce((sum, g) => sum + g.totalCents, 0),
    label: `${listed.length === 10 ? "Ten largest" : "Largest"} recipients, by type and year`,
  };
}
