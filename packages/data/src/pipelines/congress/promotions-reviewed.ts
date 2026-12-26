/**
 * cc-486 (M4) — the reviewed list of candidate → member merges.
 *
 * WHY. A merge deletes a row. The nightly runs one unattended only when the
 * congress-legislators dataset names the candidate row's own FEC id as the
 * member's current one (`promote-candidates.ts`). A pair found by name, state
 * and office alone is held, and a line here is how Craig decides it.
 *
 * THE FILE (`promotions-reviewed.tsv`, beside this module), in the form of the
 * other two reviewed lists. The first line is `# format: promotions-reviewed/1`;
 * `#` lines and blank lines are skipped; the first other line is the header, the
 * six columns in order; every line after it is six tab-separated cells: a
 * verdict, the member's bioguide, the candidate row's FEC id, an evidence URL
 * (one token, required on a `merge` line), a real `YYYY-MM-DD` date and a note.
 *
 *   merge   runs the held pair
 *   never   refuses the pair, whichever key found it
 *   hold    not decided: the pair is as it would be with no line, so the
 *           dataset can still confirm it
 *
 * A line decides only the pair of exactly its two keys.
 *
 * A MALFORMED LINE IS NOT AN EXCEPTION HERE, unlike the other two lists: the
 * nightly reads this one, and a typing error must not stop the merges the
 * dataset confirms. It makes `errors` non-empty, and then no `merge` line is
 * acted on. A `never` line still refuses its pair while both its keys can be
 * read, even when something else on the line is wrong.
 */

import fs from "node:fs";
import path from "node:path";

export const PROMOTIONS_REVIEWED_FILE_NAME = "promotions-reviewed.tsv";
export const PROMOTIONS_REVIEWED_FILE = path.join(__dirname, PROMOTIONS_REVIEWED_FILE_NAME);
/** The list's first line must be `# format: <this>`. */
export const PROMOTIONS_REVIEWED_FORMAT = "promotions-reviewed/1";
export const PROMOTIONS_REVIEWED_COLUMNS = [
  "verdict", "bioguide", "fec_candidate_id", "evidence_url", "reviewed_on", "note",
] as const;

export type PromotionVerdict = "merge" | "never" | "hold";
const VERDICTS: readonly string[] = ["merge", "never", "hold"] satisfies PromotionVerdict[];

export interface PromotionReviewedLine {
  /** 1-based, in the file. */
  line: number;
  verdict: PromotionVerdict;
  bioguide: string;
  fec_candidate_id: string;
}

export interface PromotionsReviewed {
  lines: PromotionReviewedLine[];
  /** Every malformed line, each naming the file and the line. Non-empty: no `merge` line is acted on. */
  errors: string[];
}

export const NO_PROMOTIONS_REVIEWED: PromotionsReviewed = { lines: [], errors: [] };

const BIOGUIDE = /^[A-Z][0-9]{6}$/;
/** A House or Senate candidacy: a presidential one is never a side of these pairs. */
const FEC = /^[HS][0-9A-Z]{8}$/;

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** What is wrong with one data line's cells, or null. */
function cellsError(cells: string[]): string | null {
  if (cells.length !== PROMOTIONS_REVIEWED_COLUMNS.length) return `${cells.length} cells, not ${PROMOTIONS_REVIEWED_COLUMNS.length}`;
  const [verdict, bioguide, fec, url, on, note] = cells as [string, string, string, string, string, string];
  if (!VERDICTS.includes(verdict)) return `verdict '${verdict}' is not ${VERDICTS.join(", ")}`;
  if (!BIOGUIDE.test(bioguide)) return `bioguide '${bioguide}' is not a bioguide`;
  if (!FEC.test(fec)) return `fec_candidate_id '${fec}' is not a House or Senate FEC candidate id`;
  if (/\s/.test(url)) return `evidence_url '${url}' is not one token`;
  if (verdict === "merge" && url === "") return "a merge line needs an evidence_url";
  if (!isDate(on)) return `reviewed_on '${on}' is not a YYYY-MM-DD date`;
  if (note === "") return "the note is empty";
  return null;
}

/** The list's text → its lines and every malformed one. Never throws. Pure. */
export function parsePromotionsReviewed(text: string, file = PROMOTIONS_REVIEWED_FILE_NAME): PromotionsReviewed {
  const out: PromotionsReviewed = { lines: [], errors: [] };
  const bad = (n: number, why: string) => out.errors.push(`${file} line ${n}: ${why}`);
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== `# format: ${PROMOTIONS_REVIEWED_FORMAT}`) bad(1, `the first line must be '# format: ${PROMOTIONS_REVIEWED_FORMAT}'`);
  const pairs = new Map<string, number>();
  const mergedIds = new Map<string, number>();
  let header = false;
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    const raw = lines[i]!;
    if (raw.trim() === "" || raw.startsWith("#")) continue;
    const cells = raw.split("\t").map((c) => c.trim());
    if (!header) {
      header = true;
      if (cells.join("\t") === PROMOTIONS_REVIEWED_COLUMNS.join("\t")) continue;
      // Read on: this may be a data line whose header is missing.
      bad(n, `the header must be ${PROMOTIONS_REVIEWED_COLUMNS.join(", ")}, tab-separated`);
    }
    const [verdict = "", bioguide = "", fec = ""] = cells;
    const why = cellsError(cells);
    if (why) bad(n, why);
    const readable = VERDICTS.includes(verdict) && BIOGUIDE.test(bioguide) && FEC.test(fec);
    if (!readable || (why && verdict !== "never")) continue;

    const pair = `${bioguide}\t${fec}`;
    if (pairs.has(pair)) bad(n, `${bioguide} ${fec} is named on line ${pairs.get(pair)} already`);
    else pairs.set(pair, n);
    if (verdict === "merge") {
      if (mergedIds.has(fec)) bad(n, `${fec} is on the merge line ${mergedIds.get(fec)} already; a candidate row belongs to one member`);
      else mergedIds.set(fec, n);
    }
    out.lines.push({ line: n, verdict: verdict as PromotionVerdict, bioguide, fec_candidate_id: fec });
  }
  if (!header) bad(lines.length, "no header line");
  return out;
}

/** The committed list. A file that cannot be read is an error of the list, not of the run. */
export function loadPromotionsReviewed(file = PROMOTIONS_REVIEWED_FILE): PromotionsReviewed {
  try {
    return parsePromotionsReviewed(fs.readFileSync(file, "utf8"), path.basename(file));
  } catch (err) {
    return { lines: [], errors: [`${path.basename(file)}: ${err instanceof Error ? err.message : String(err)}`] };
  }
}

/** The line naming exactly this pair, or null. A pair named twice is malformed; its `never` line is the one that counts. */
export function reviewedPromotionFor(
  reviewed: PromotionsReviewed,
  bioguide: string | null,
  fec: string | null,
): PromotionReviewedLine | null {
  const hits = reviewed.lines.filter((l) => l.bioguide === bioguide && l.fec_candidate_id === fec);
  return hits.find((l) => l.verdict === "never") ?? hits[0] ?? null;
}
