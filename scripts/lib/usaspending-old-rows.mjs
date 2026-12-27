// scripts/lib/usaspending-old-rows.mjs — which of the old API loader's contract
// rows go (FIX-1298, cc-503). No database: scripts/fix1298-old-rows-check.mjs gives
// it the output of fix1298-old-rows-read.sql and a way to ask USASpending. Tested
// by packages/data/src/pipelines/usaspending-bulk/old-rows.test.ts.
//
// THE RULE. The read has classed every row (its header says how).
//   twin                    goes
//   twin, over 25 % apart   goes when the keyed row is within 5 % of USASpending's record
//   renamed                 the same, and the pair is one Craig has seen
//   everything else         stays, and is named with its reason

/** How far the keyed row may lie from USASpending's own record. */
export const RECORD_WITHIN = 0.05;
/** So many without an answer in a row, and USASpending is refusing: stop asking. */
export const REFUSALS_IN_A_ROW = 20;
export const GAP_MS = 1_000;

/** The twelve companies with a new name that cc-499 found and Craig has said yes to: number → old name, new name. */
export const SEEN = {
  W52P1J10C0062:     ["VECTRUS SYSTEMS LLC", "V2X SYSTEMS LLC"],
  HHSM500201700002C: ["NATIONAL GOVERNMENT SERVICES, INC.", "WELLPOINT FEDERAL SOLUTIONS, INC."],
  "47QFCA24F0033":   ["VERTEX AEROSPACE LLC", "V2X AEROSPACE LLC"],
  DTFAWA10C00052:    ["LOCKHEED MARTIN SERVICES, LLC", "LEIDOS INNOVATIONS GLOBAL, INC."],
  "75FCMC20C0026":   ["NATIONAL GOVERNMENT SERVICES, INC.", "WELLPOINT FEDERAL SOLUTIONS, INC."],
  "75FCMC22C0003":   ["NATIONAL GOVERNMENT SERVICES, INC.", "WELLPOINT FEDERAL SOLUTIONS, INC."],
  NNG11FC20C:        ["LOCKHEED MARTIN INTEGRATED SYSTEMS, LLC", "LOCKHEED MARTIN CORPORATION"],
  "15DDHQ19C00000002": ["VERTEX AEROSPACE LLC", "V2X AEROSPACE LLC"],
  DOC50PAPT1200041:  ["CARDINAL INTELLECTUAL PROPERTY INC.", "CARDINAL GOVERNMENT SERVICES, INC."],
  "140D0420F0343":   ["MAXIMUS FEDERAL CONSULTING, LLC", "MAXIMUS FEDERAL TECHNOLOGY SOLUTIONS, LLC"],
  "28321321C00060001": ["COGNOSANTE, LLC", "ACCENTURE FEDERAL SERVICES LLC"],
  "68HERD21F0160":   ["MAXIMUS FEDERAL CONSULTING, LLC", "MAXIMUS FEDERAL TECHNOLOGY SOLUTIONS, LLC"],
};

const plain = (name) => String(name ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
const seen = (row) => {
  const pair = Object.hasOwn(SEEN, row.number) ? SEEN[row.number] : null;
  return pair !== null && plain(pair[0]) === plain(row.recipient) && plain(pair[1]) === plain(row.keyed_recipient);
};
export const dollars = (cents) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

/** The read's `row` lines. Throws when the file is cut off: the last line says how many there are. */
export function parseRead(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
  const rows = lines.filter((l) => l.section === "row");
  const ends = lines.filter((l) => l.section === "end");
  if (ends.length !== 1) throw new Error(`the read's output has ${ends.length} \`end\` lines, not one: is it whole, and of one run?`);
  if (ends[0].rows !== rows.length) throw new Error(`the read's output holds ${rows.length} rows and says ${ends[0].rows}: it is cut off`);
  return rows;
}

/**
 * Ask for the record of every pair the rule needs it for, one a second. `known`
 * holds the answers of an earlier run and gains the new ones; an award that was
 * asked for and not answered is null, and is asked for again next time.
 */
export async function askRecords(rows, known, { total, sleep, nowMs = Date.now, onAnswer = () => {} }) {
  const keys = rows.filter((r) => r.class === "twin, over 25 % apart" || r.class === "renamed").map((r) => r.key)
    .filter((k) => typeof known.get(k) !== "number");
  let silent = 0, asked = 0;
  for (const key of keys) {
    const t0 = nowMs();
    const cents = await total(key);
    asked++;
    known.set(key, cents);
    onAnswer(key, cents);
    silent = cents === null ? silent + 1 : 0;
    if (silent >= REFUSALS_IN_A_ROW) break;
    await sleep(Math.max(0, GAP_MS - (nowMs() - t0)));
  }
  return { asked, refused: silent >= REFUSALS_IN_A_ROW };
}

const agrees = (row, record) => Math.abs(row.keyed_cents - record) <= RECORD_WITHIN * Math.abs(record);

function whyItStays(row, record) {
  switch (row.class) {
    case "twin, over 25 % apart":
    case "renamed":
      if (typeof record !== "number") return "USASpending did not answer";
      return `the keyed row is not within 5 % of USASpending's ${dollars(record)}`;
    case "keyed row not reached": return "the load has not reached its keyed row";
    case "several of the company": return `${row.keyed_rows} keyed rows under the number, more than one of the same company`;
    case "several other awards": return `the number is ${row.keyed_rows} other awards', the largest ${row.keyed_recipient}, ${dollars(row.keyed_cents)}`;
    case "another company": return `the number is another company's: ${row.keyed_recipient}, ${dollars(row.keyed_cents)}`;
    case "no keyed row": return "no keyed row: April's total is all we hold";
    default: throw new Error(`the read has a class this script does not know: ${row.class}`);
  }
}

/**
 * The four lists, and the renamed pairs that wait for Craig's yes. `yes` holds the
 * numbers he has said it to. A pair that waits is kept, so the copy can be run as
 * it is.
 */
export function sortRows(rows, records, yes = new Set()) {
  const out = { twins: [], agreed: [], renamed: [], stays: [], waits: [] };
  for (const row of rows) {
    const record = row.key === null ? null : records.get(row.key) ?? null;
    if (row.class === "twin") out.twins.push(row);
    else if (row.class === "twin, over 25 % apart" && record !== null && agrees(row, record)) out.agreed.push({ ...row, record });
    else if (row.class === "renamed" && record !== null && agrees(row, record)) {
      if (seen(row) || yes.has(row.number)) out.renamed.push({ ...row, record });
      else out.waits.push({ ...row, record });
    } else out.stays.push({ ...row, record, why: whyItStays(row, record) });
  }
  return out;
}

const literal = (s) => `'${s.replace(/'/g, "''")}'`;

/** The delete with its four constants filled in. */
export function fillDelete(sql, { twins, agreed, renamed, stays, waits }) {
  const keep = [...stays, ...waits].filter((r) => r.class === "twin, over 25 % apart" || r.class === "renamed").map((r) => r.number).sort();
  const map = (list) => literal(JSON.stringify(Object.fromEntries(list.map((r) => [r.number, r.record]))));
  const values = {
    "c_expected CONSTANT integer := NULL;":  `c_expected CONSTANT integer := ${twins.length + agreed.length + renamed.length};`,
    "c_take     CONSTANT jsonb   := '{}';":  `c_take     CONSTANT jsonb   := ${map(agreed)};`,
    "c_renamed  CONSTANT jsonb   := '{}';":  `c_renamed  CONSTANT jsonb   := ${map(renamed)};`,
    "c_keep     CONSTANT text[]  := '{}';":  `c_keep     CONSTANT text[]  := ARRAY[${keep.map(literal).join(", ")}]::text[];`,
  };
  let out = sql;
  for (const [from, to] of Object.entries(values)) {
    if (out.split(from).length !== 2) throw new Error(`the delete does not hold \`${from}\` once: is it the committed file?`);
    if (to.includes("$$")) throw new Error(`a number holds $$: ${to}`);
    out = out.replace(from, () => to);
  }
  return out;
}

const sum = (list, of) => dollars(list.reduce((s, r) => s + (r[of] ?? 0), 0));
const pair = (r) => {
  const names = r.recipient === r.keyed_recipient ? r.recipient : `${r.recipient} → ${r.keyed_recipient}`;
  return `${r.number}  ${names}  April ${dollars(r.old_cents)}  now ${dollars(r.keyed_cents)}  USASpending ${dollars(r.record)}`;
};

/** What is printed, as lines: `limit` rows of a list on the screen, all of them in the file. */
export function report(lists, limit = Infinity) {
  const { twins, agreed, renamed, stays, waits } = lists;
  const out = [];
  const part = (title, list, line) => {
    out.push("", title);
    for (const r of list.slice(0, limit)) out.push(`  ${line(r)}`);
    if (list.length > limit) out.push(`  … and ${list.length - limit} more`);
  };
  if (waits.length > 0) part(`NEW, FOR CRAIG'S YES: ${waits.length} pair(s) under a new company name that nobody has looked at. They stay until he says so`, waits, pair);
  part(`GO, a new company name and USASpending agrees: ${renamed.length}, April's ${sum(renamed, "old_cents")}`, renamed, pair);
  part(`GO, over 25 % apart and USASpending agrees with the keyed row: ${agreed.length}, April's ${sum(agreed, "old_cents")}`, agreed, pair);
  part(`GO, a twin within 25 %: ${twins.length}, April's ${sum(twins, "old_cents")}`, twins, (r) => `${r.number}  ${r.recipient}  April ${dollars(r.old_cents)}  now ${dollars(r.keyed_cents)}`);
  const byClass = new Map();
  for (const r of stays) byClass.set(r.class, [...(byClass.get(r.class) ?? []), r]);
  for (const [name, list] of [...byClass].sort((a, b) => a[1].length - b[1].length)) {
    part(`STAY, ${name}: ${list.length}, April's ${sum(list, "old_cents")}`, list, (r) => `${r.number}  ${r.recipient}  April ${dollars(r.old_cents)}: ${r.why}`);
  }
  return out;
}

/** USASpending's own total for one award, in cents. null when it gave none. The loader's witness.ts asks the same way. */
export async function fetchAwardTotal(key) {
  try {
    const res = await fetch(`https://api.usaspending.gov/api/v2/awards/${encodeURIComponent(key)}/`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const total = (await res.json()).total_obligation;
    return typeof total === "number" ? Math.round(total * 100) : null;
  } catch {
    return null;
  }
}
