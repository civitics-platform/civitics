/**
 * A governor's `officials` row is reached by its own pass only (FIX-1551,
 * cc-482 D). It is active, `elected`, carries a Q id and a name other people
 * have, so any pass that looks a row up by name or by Q id could take it: the
 * PLUM Book import would give the Governor of Tennessee a federal employee's
 * post. Each such pass leaves these rows out of what it reads, and so decides as
 * it would with no governor stored. A new one joins the list in OPERATIONS §Who
 * is a state's governor.
 *
 * It imports nothing, so every pipeline can.
 */

/** `officials.metadata.source` of a row pipelines/governors made. */
export const GOVERNORS_SOURCE = "wikidata_governors";

/** Whether a row whose `metadata.source` is this is a governor's. */
export const isGovernorsSource = (source: string | null | undefined): boolean => source === GOVERNORS_SOURCE;
