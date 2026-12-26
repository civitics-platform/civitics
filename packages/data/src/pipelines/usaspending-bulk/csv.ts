/**
 * A CSV reader that keeps only the named columns.
 *
 * USASpending's files are Postgres `COPY … CSV`: 116 to 299 columns, a field
 * quoted only when it must be, a quote inside one doubled, newlines allowed
 * inside quotes. The reduction needs a dozen of those columns and csv-parse
 * builds all of them, at 80 to 230 s for each million rows (cc-493). This scans
 * past the rest. Values are trimmed, as the csv-parse call was told to.
 *
 * A wanted column that the header does not have is an error. The old code read
 * it as `undefined` on every row and skipped them all in silence.
 */

import { StringDecoder } from "string_decoder";

const COMMA = 44;
const QUOTE = 34;
const LF = 10;

export class CsvColumnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvColumnError";
  }
}

/**
 * Batches of rows, one batch per input chunk. A row is an array aligned to
 * `want`. A column in `optional` may be missing from the header: it reads "".
 */
export async function* csvBatches(
  input:    AsyncIterable<Buffer | string>,
  want:     readonly string[],
  optional: ReadonlySet<string> = new Set(),
): AsyncGenerator<string[][]> {
  const decoder = new StringDecoder("utf8");
  let buf = "";
  /** file column → index in `want`, or -1. null until the header is read. */
  let slot: Int32Array | null = null;

  const takeHeader = (names: string[]): void => {
    const clean = names.map((n) => n.replace(/^\uFEFF/, "").trim());
    const missing = want.filter((w) => !optional.has(w) && !clean.includes(w));
    if (missing.length > 0) {
      throw new CsvColumnError(`the file has no column ${missing.join(", ")} (its header has ${clean.length})`);
    }
    slot = Int32Array.from(clean, (n) => want.indexOf(n));
  };

  /** Every complete row in `buf`; what is left over stays in it. */
  const drain = (final: boolean): string[][] => {
    const rows: string[][] = [];
    const len = buf.length;
    let start = 0;
    scan: while (start < len) {
      const header = slot === null;
      const row: string[] = header ? [] : new Array<string>(want.length).fill("");
      let i = start;
      let col = 0;
      let blank = true;
      for (;;) {
        const at = header ? col : slot && col < slot.length ? slot[col]! : -1;
        let from: number;
        let to: number;
        let doubled = false;
        if (i < len && buf.charCodeAt(i) === QUOTE) {
          from = i + 1;
          to = from;
          for (;;) {
            to = buf.indexOf('"', to);
            // A quote that ends the chunk may be the first half of a doubled one.
            if (to < 0 || (to === len - 1 && !final)) {
              if (!final) break scan;
              if (to < 0) to = len;
              break;
            }
            if (buf.charCodeAt(to + 1) !== QUOTE) break;
            doubled = true;
            to += 2;
          }
          i = to + 1;
          while (i < len && buf.charCodeAt(i) !== COMMA && buf.charCodeAt(i) !== LF) i++;
        } else {
          from = i;
          while (i < len && buf.charCodeAt(i) !== COMMA && buf.charCodeAt(i) !== LF) i++;
          to = i;
        }
        if (i >= len && !final) break scan;
        if (at >= 0) {
          const raw = buf.slice(from, to);
          row[at] = (doubled ? raw.replace(/""/g, '"') : raw).trim();
        }
        if (to > from) blank = false;
        if (i >= len || buf.charCodeAt(i) === LF) {
          i++;
          break;
        }
        i++;
        col++;
      }
      start = i;
      if (blank && col === 0) continue;   // an empty line
      if (header) takeHeader(row);
      else rows.push(row);
    }
    buf = start >= len ? "" : buf.slice(start);
    return rows;
  };

  for await (const chunk of input) {
    buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
    const rows = drain(false);
    if (rows.length > 0) yield rows;
  }
  buf += decoder.end();
  const rows = drain(true);
  if (rows.length > 0) yield rows;
}
