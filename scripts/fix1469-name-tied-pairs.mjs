#!/usr/bin/env node
/**
 * FIX-1469, FIX-1534 (cc-490, cc-500) — the reviewed pairs of a name and a
 * federal post, the untie's file written from them, and the restore's file
 * written from what the untie printed.
 *
 *   facts: fill the pairs file from a store's own reading. A pair keeps its
 *     verdict, read, hint, evidence_url and note while it is the same pair: the
 *     same row by its source's key, and a PLUM or nomination id in common. Any
 *     other row comes in as `unknown`, not read. A pair the store no longer
 *     holds is left out and printed.
 *       node scripts/fix1469-name-tied-pairs.mjs facts --read <read.txt> [--tsv <verdicts.tsv>] --out <file.tsv>
 *     <read.txt> is the output of scripts/fix1469-read-name-tied-rows.sql.
 *   untie: write the SQL to run from the reviewed file, its only input: the
 *     `not_same` lines, and with --unknown the `unknown` ones. Never a `same`.
 *       node scripts/fix1469-name-tied-pairs.mjs untie --tsv <file.tsv> [--unknown] --out <file.sql>
 *   restore: write the SQL that gives the posts nothing has put back a row of
 *     their own. Its only input is the untie's kept output, all of it.
 *       node scripts/fix1469-name-tied-pairs.mjs restore --removed <untie-output.txt> --out <file.sql>
 *
 * A malformed line refuses the whole file. Changing a verdict is a commit.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FORMAT = "# format: name-tied-pairs/1";
export const COLUMNS = [
  "verdict", "name", "id", "title", "state", "source", "source_key", "active", "appointments", "open_today", "posts",
  "plum_id", "nomination_id", "post_ids", "read", "hint", "evidence_url", "note",
];
export const VERDICTS = ["same", "unknown", "not_same"];
const HEADER = [
  FORMAT,
  "# People tied to a federal post by name alone (FIX-1469, FIX-1534): a row an officials source made, and the post PLUM or a confirmation put on it.",
  "# verdict is same only with a page that ties this row's person to this post; not_same where a page, or the row's own office, shows two people; unknown otherwise.",
  "# read is yes (looked up), no (not reached), or list (already ruled in former-members-reviewed.tsv). appointments and posts count PLUM's and the confirmations' only.",
  "# What unties a row, and in what order: docs/OPERATIONS.md, Who heads an agency. scripts/fix1469-name-tied-pairs.mjs reads this file and refuses a malformed line.",
];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The file's lines. Throws on the first thing that is not as the format says. */
export function parsePairs(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== FORMAT) throw new Error(`line 1 is not "${FORMAT}"`);
  const at = lines.findIndex((l) => !l.startsWith("#"));
  if (lines[at] !== COLUMNS.join("\t")) throw new Error(`line ${at + 1} is not the header: ${COLUMNS.join(", ")}`);
  const seen = new Set();
  return lines.slice(at + 1).flatMap((l, i) => {
    if (l === "") return [];
    const n = at + 2 + i, cells = l.split("\t");
    if (cells.length !== COLUMNS.length) throw new Error(`line ${n} has ${cells.length} cells, not ${COLUMNS.length}`);
    const p = Object.fromEntries(COLUMNS.map((c, k) => [c, cells[k]]));
    if (!VERDICTS.includes(p.verdict)) throw new Error(`line ${n}: verdict "${p.verdict}" is none of ${VERDICTS.join(", ")}`);
    if (!UUID.test(p.id)) throw new Error(`line ${n}: "${p.id}" is not a row's id`);
    if (seen.has(p.id)) throw new Error(`line ${n}: ${p.id} is in the file twice`);
    seen.add(p.id);
    if (!/^\d+$/.test(p.appointments)) throw new Error(`line ${n}: appointments "${p.appointments}" is not a count`);
    if (!["yes", "no", "list"].includes(p.read)) throw new Error(`line ${n}: read "${p.read}" is none of yes, no, list`);
    if (p.name === "" || p.source === "" || p.source_key === "") throw new Error(`line ${n}: name, source and source_key are never empty`);
    if (p.verdict === "same" && !/^https?:\/\/\S+$/.test(p.evidence_url)) throw new Error(`line ${n}: same needs an evidence_url`);
    return [p];
  });
}

export const renderPairs = (pairs) =>
  [...HEADER, COLUMNS.join("\t"), ...pairs.map((p) => COLUMNS.map((c) => String(p[c] ?? "").replace(/\s+/g, " ").trim()).join("\t"))].join("\n") + "\n";

const orNone = (v) => (v === null || v === undefined ? "none" : v);
const isPost = (p) => p.source === "plum_book" || p.source === "congress_nominations";

/** One row of the read, as a line with no verdict of its own. */
export function factsOf(row) {
  const posts = row.posts.filter(isPost), { plum_id = "", congress_nomination_id: nomination = "" } = row.source_ids;
  const ids = posts.flatMap((p) => [p.plum_id, p.nomination_id, p.beside?.plum_person_id]).filter((x) => x && x !== plum_id && x !== nomination);
  return {
    verdict: "unknown", name: row.name, id: row.id, title: row.title, state: [row.office_state ?? row.state, row.district].filter(Boolean).join(" "),
    source: orNone(row.source), source_key: row.source_key, active: String(row.active), appointments: String(posts.length),
    open_today: posts.some((p) => p.end === null) ? "yes" : "no",
    posts: posts.map((p) => `${p.agency}, ${p.title} (${p.source === "plum_book" ? "PLUM" : "confirmed"}, ${p.start ?? "no start"} to ${p.end ?? "now"})`).join(" | "),
    plum_id, nomination_id: nomination, post_ids: [...new Set(ids)].join(" "), read: "no", hint: "", evidence_url: "", note: "not read",
  };
}

const idsOf = (p) => [p.plum_id, p.nomination_id, ...p.post_ids.split(" ")].filter(Boolean);

/** The store's rows as pairs, each with the verdict `prior` has of the same pair. Sorted same, unknown, not_same, then open posts first, then by name. */
export function mergeFacts(rows, prior = []) {
  const byKey = new Map(prior.map((p) => [p.source_key, p])), used = new Set();
  const pairs = rows.map((row) => {
    const f = factsOf(row), was = byKey.get(f.source_key);
    if (!was || !idsOf(was).some((x) => idsOf(f).includes(x))) return f;
    used.add(was);
    return { ...f, verdict: was.verdict, read: was.read, hint: was.hint, evidence_url: was.evidence_url, note: was.note };
  });
  const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  pairs.sort((a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict) || by(b.open_today, a.open_today) || by(a.name, b.name) || by(a.id, b.id));
  return { pairs, gone: prior.filter((p) => !used.has(p)) };
}

/** What the untie asks of each row, from the reviewed lines: every `not_same`, the `unknown` ones only when asked, never a `same`. */
export function untieList(pairs, { unknown = false } = {}) {
  return pairs.filter((p) => p.verdict === "not_same" || (unknown && p.verdict === "unknown")).map((p) => ({
    id: p.id, name: p.name, source: p.source === "none" ? null : p.source, source_key: p.source_key,
    plum_id: p.plum_id || null, nomination_id: p.nomination_id || null, appointments: Number(p.appointments),
  }));
}

/** The template with its list. ASCII only, so no client encoding changes a name. */
export function fillTemplate(sql, list) {
  if (list.length === 0) throw new Error("no line to untie or restore");
  const literal = (x) => JSON.stringify(x).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).replace(/'/g, "''");
  const parts = sql.split("/*list*/'[]'/*end*/");
  if (parts.length !== 2) throw new Error("the template does not hold its empty list once");
  return parts.join(`/*list*/'[\n${list.map(literal).join(",\n")}\n]'/*end*/`);
}

const REMOVED = /^NOTICE:  FIX-1469 removed (\{.*\})$/;
const UNTIED = /^NOTICE:  FIX-1469: untied (\d+) rows: (\d+) plum ids, (\d+) nomination ids, (\d+) appointments;/;
const SOURCES = ["plum_book", "congress_nominations"];

/**
 * What the untie took, from its kept output: a line a row, each appointment
 * whole. Throws on a line that is not as the untie prints it, and when the lines
 * do not add up to the untie's own closing count. On prod db-query prints the
 * statement before it runs it, behind `[db-query]`: those lines are not output.
 */
export function parseRemoved(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => !line.startsWith("[db-query]"));
  const seen = new Set();
  const removed = lines.filter(({ line }) => line.includes("FIX-1469 removed")).map(({ line, n }) => {
    const bad = (why) => new Error(`line ${n}: ${why}`);
    const json = REMOVED.exec(line)?.[1];
    if (json === undefined) throw bad("not a removed line as the untie prints it");
    let x;
    try { x = JSON.parse(json); } catch { throw bad("its JSON does not parse"); }
    if (Object.keys(x).sort().join() !== "active,appointments,id,name,nomination_id,plum_id") throw bad(`its keys are ${Object.keys(x).join(", ")}`);
    if (!UUID.test(x.id) || !x.name || !Array.isArray(x.appointments)) throw bad("no row id, name or appointments");
    if (seen.has(x.id)) throw bad(`${x.id} is in the output twice`);
    seen.add(x.id);
    for (const e of x.appointments) {
      if (e.from_id !== x.id || e.from_type !== "official" || e.to_type !== "agency" || e.connection_type !== "appointment" || !SOURCES.includes(e.evidence_source)) throw bad("an appointment is not the row's own federal post");
      if (!UUID.test(e.id) || !UUID.test(e.to_id) || !e.metadata?.position_title) throw bad("an appointment has no id, agency or title");
      if (!e.metadata[e.evidence_source === "plum_book" ? "plum_person_id" : "congress_nomination_id"]) throw bad("an appointment does not say whose it is");
    }
    return x;
  });
  const closing = lines.flatMap(({ line }) => { const m = UNTIED.exec(line); return m ? [m.slice(1).map(Number)] : []; });
  if (closing.length !== 1) throw new Error(`${closing.length} closing counts in the output, not one`);
  const has = [removed.length, removed.filter((x) => x.plum_id).length, removed.filter((x) => x.nomination_id).length, removed.reduce((n, x) => n + x.appointments.length, 0)];
  if (has.join() !== closing[0].join()) throw new Error(`the lines hold ${has.join(", ")} rows, plum ids, nomination ids and appointments; the untie counted ${closing[0].join(", ")}`);
  return removed;
}

/** The reading inside db-query's output: its one JSON line. */
export function parseRead(text) {
  const line = text.split("\n").find((l) => l.startsWith("{"));
  if (!line) throw new Error("no JSON line in the reading");
  return JSON.parse(line);
}

function main(argv) {
  const [mode, ...rest] = argv;
  const val = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  const out = val("--out"), tsv = val("--tsv"), read = val("--read"), kept = val("--removed");
  if (!out || !(mode === "facts" ? read : mode === "restore" ? kept : mode === "untie" && tsv)) {
    console.error("usage: fix1469-name-tied-pairs.mjs facts --read <read.txt> [--tsv <verdicts.tsv>] --out <file.tsv>\n       fix1469-name-tied-pairs.mjs untie --tsv <file.tsv> [--unknown] --out <file.sql>\n       fix1469-name-tied-pairs.mjs restore --removed <untie-output.txt> --out <file.sql>");
    process.exit(2);
  }
  const template = (name) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), name), "utf8").replace(/\r\n/g, "\n");
  if (mode === "restore") {
    const removed = parseRemoved(readFileSync(kept, "utf8"));
    writeFileSync(out, fillTemplate(template("fix1469-restore-untied-posts.sql"), removed));
    console.log(`the untie took ${removed.reduce((n, x) => n + x.appointments.length, 0)} appointments off ${removed.length} rows; the store decides which are missing`);
    return;
  }
  const prior = tsv ? parsePairs(readFileSync(tsv, "utf8")) : [];
  const count = (pairs) => VERDICTS.map((v) => `${pairs.filter((p) => p.verdict === v).length} ${v}`).join(", ");
  if (mode === "facts") {
    const { pairs, gone } = mergeFacts(parseRead(readFileSync(read, "utf8")).rows, prior);
    writeFileSync(out, renderPairs(pairs));
    console.log(`${pairs.length} pairs: ${count(pairs)}; ${pairs.filter((p) => p.read === "yes").length} read`);
    for (const p of gone) console.log(`no longer the same pair in the store: ${p.verdict} ${p.name} (${p.source_key})`);
    return;
  }
  const list = untieList(prior, { unknown: rest.includes("--unknown") });
  writeFileSync(out, fillTemplate(template("fix1469-untie-name-tied-rows.sql"), list));
  console.log(`${prior.length} pairs: ${count(prior)}. To untie: ${list.length} rows, ${list.reduce((n, x) => n + x.appointments, 0)} appointments`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
