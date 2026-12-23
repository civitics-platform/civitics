/**
 * The district page's words (cc-458, L2–L4): the number in its header, the
 * district line on a holder's card, and what the list says with nobody in it.
 */

/**
 * The header's number. A congressional `district_id` is a Census code: "06"
 * reads "District 6", "00" is an at-large seat and "98" a delegate's. A
 * legislative one is printed as stored ("District 026").
 */
export function headerNumber(chamber: string | null, districtId: string | null): string | null {
  if (!districtId) return null;
  if (chamber === "congressional" && /^\d+$/.test(districtId)) {
    const n = parseInt(districtId, 10);
    if (n === 0) return "At-large";
    if (n === 98) return "Delegate";
    return `District ${n}`;
  }
  return `District ${districtId}`;
}

/**
 * The card's district line. The stored name already says "District" for a
 * House member and for some legislators ("District 6"), and is bare for the
 * rest ("26", "Worcester and Middlesex"). On a congressional page there is no
 * line: the page is the district.
 */
export function cardDistrictLine(chamber: string | null, districtName: string | null): string | null {
  const name = districtName?.trim();
  if (!name || chamber === "congressional") return null;
  return /^district/i.test(name) ? name : `District ${name}`;
}

/** What the list says when nobody is on record. */
export function nobodyLine(chamber: string | null): string {
  return chamber === "congressional"
    ? "No sitting member is on record for this seat."
    : "No active officials are currently linked to this district. The cross-link is built from OpenStates district names and may miss some districts.";
}
