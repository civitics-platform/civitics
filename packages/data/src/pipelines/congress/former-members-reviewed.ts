/**
 * FIX-1464 (cc-415 F2, Craig's ruling H2 of 2026-12-12) — the reviewed list of
 * former members whose one stub carries a `plum_id`.
 *
 * WHY. plum-book links an appointee by NAME to the one non-sitting row of that
 * name (`../plum-book/resolve.ts`), a candidate stub included. A stub that
 * carries a `plum_id` is therefore two claims of identity on one row: the FEC
 * candidacy and a PLUM appointee, the second made by a name. The former-members
 * planner adopts such a stub only when a human has read the pair — the
 * member, the stub's live FEC id, the PLUM person — and written a verdict here.
 *
 * THE FILE (`former-members-reviewed.tsv`, beside this module). The first line
 * is `# format: former-members-reviewed/1`; `#` lines and blank lines are
 * skipped; the first other line is the header, the seven columns in order;
 * every line after it is seven tab-separated cells: a verdict (`same_person`,
 * `not_same`, `hold`), a bioguide, the stub's live FEC id, the `plum_id`, an
 * evidence URL (one token, required on a `same_person` line), a real
 * `YYYY-MM-DD` date and a note. A triple named twice is malformed. A malformed
 * line refuses the whole run, as person-links-reviewed.tsv does.
 *
 * A line decides a pair only when it names EXACTLY the bioguide, the live FEC
 * id and the `plum_id` the planner reads on the stub. A line that names another
 * FEC id or another `plum_id` decides nothing: the stub stays "not reviewed".
 *
 * Adding, changing or removing a line is a commit; the manifest's header
 * records the list's line count and sha256, and `--apply` refuses a manifest
 * built from a list other than the one on disk (scripts/promote-former-members.ts).
 */

import { createHash } from "node:crypto";

export const FORMER_REVIEWED_FILE_NAME = "former-members-reviewed.tsv";
/** The list's first line must be `# format: <this>`. */
export const FORMER_REVIEWED_FORMAT = "former-members-reviewed/1";
export const FORMER_REVIEWED_COLUMNS = [
  "verdict", "bioguide", "fec_candidate_id", "plum_id", "evidence_url", "reviewed_on", "note",
] as const;

export type FormerReviewedVerdict = "same_person" | "not_same" | "hold";
const VERDICTS: readonly FormerReviewedVerdict[] = ["same_person", "not_same", "hold"];

export interface FormerReviewedLine {
  /** 1-based, in the file. */
  line: number;
  verdict: FormerReviewedVerdict;
  bioguide: string;
  fec_candidate_id: string;
  plum_id: string;
  evidence_url: string;
  /** YYYY-MM-DD. */
  reviewed_on: string;
  note: string;
}

/** A malformed list. The message names the file and the line. */
export class FormerReviewedListError extends Error {}

const BIOGUIDE = /^[A-Z][0-9]{6}$/;
const FEC = /^[HSP][0-9A-Z]{8}$/;
const PLUM = /^[A-Za-z0-9_-]+$/;

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** The list's text → its lines, or a `FormerReviewedListError` naming the first malformed line. */
export function parseFormerReviewedList(text: string, file = FORMER_REVIEWED_FILE_NAME): FormerReviewedLine[] {
  const fail = (n: number, why: string): never => {
    throw new FormerReviewedListError(`${file} line ${n}: ${why}`);
  };
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== `# format: ${FORMER_REVIEWED_FORMAT}`) fail(1, `the first line must be '# format: ${FORMER_REVIEWED_FORMAT}'`);
  const out: FormerReviewedLine[] = [];
  const seen = new Map<string, number>();
  let header = false;
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    const raw = lines[i]!;
    if (raw.trim() === "" || raw.startsWith("#")) continue;
    const cells = raw.split("\t");
    if (!header) {
      if (cells.join("\t") !== FORMER_REVIEWED_COLUMNS.join("\t")) fail(n, `the header must be ${FORMER_REVIEWED_COLUMNS.join(", ")}, tab-separated`);
      header = true;
      continue;
    }
    if (cells.length !== FORMER_REVIEWED_COLUMNS.length) fail(n, `${cells.length} cells, not ${FORMER_REVIEWED_COLUMNS.length}`);
    const [verdict, bioguide, fec, plum, url, on, note] = cells.map((c) => c.trim()) as [string, string, string, string, string, string, string];
    if (!(VERDICTS as readonly string[]).includes(verdict)) fail(n, `verdict '${verdict}' is not ${VERDICTS.join(", ")}`);
    if (!BIOGUIDE.test(bioguide)) fail(n, `bioguide '${bioguide}' is not a bioguide`);
    if (!FEC.test(fec)) fail(n, `fec_candidate_id '${fec}' is not an FEC candidate id`);
    if (!PLUM.test(plum)) fail(n, `plum_id '${plum}' is not a plum_id`);
    if (/\s/.test(url)) fail(n, `evidence_url '${url}' is not one token`);
    if (verdict === "same_person" && url === "") fail(n, "a same_person line needs an evidence_url");
    if (!isDate(on)) fail(n, `reviewed_on '${on}' is not a YYYY-MM-DD date`);
    if (note === "") fail(n, "the note is empty");
    const key = `${bioguide}\t${fec}\t${plum}`;
    if (seen.has(key)) fail(n, `${bioguide} ${fec} ${plum} is named on line ${seen.get(key)} already`);
    seen.set(key, n);
    out.push({
      line: n, verdict: verdict as FormerReviewedVerdict, bioguide, fec_candidate_id: fec, plum_id: plum,
      evidence_url: url, reviewed_on: on, note,
    });
  }
  if (!header) fail(lines.length, "no header line");
  return out;
}

/** The verdict of the line naming exactly this triple, or null when no line does. */
export function reviewedVerdictFor(
  lines: readonly FormerReviewedLine[],
  bioguide: string,
  fec: string | null,
  plum: string,
): FormerReviewedVerdict | null {
  if (fec === null) return null;
  const hit = lines.find((l) => l.bioguide === bioguide && l.fec_candidate_id === fec && l.plum_id === plum);
  return hit ? hit.verdict : null;
}

/** What a manifest's header records of the list: its data-line count and the sha256 of its bytes. */
export interface ReviewedIdentity {
  file: string;
  lines: number;
  sha256: string;
}

/** The sha256 is of the text with CRLF read as LF, so a checkout's line endings do not move it. */
export function reviewedIdentity(text: string, file: string, lines: readonly FormerReviewedLine[]): ReviewedIdentity {
  return { file, lines: lines.length, sha256: createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex") };
}

/** `<file> lines=<n> sha256=<hex>` — the manifest's `# reviewed:` value. */
export function renderReviewedIdentity(r: ReviewedIdentity): string {
  return `${r.file} lines=${r.lines} sha256=${r.sha256}`;
}

/** The sha256 a `# reviewed:` value names, or null. */
export function reviewedShaOf(value: string | null): string | null {
  const hit = value ? /sha256=([0-9a-f]{64})\b/.exec(value) : null;
  return hit ? hit[1]! : null;
}
