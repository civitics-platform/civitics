#!/usr/bin/env node
/**
 * FIX-1469, FIX-1534 (cc-490) — the reviewed pairs of a name and a federal post,
 * and the untie's file written from them.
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
  if (list.length === 0) throw new Error("no line to untie");
  const literal = (x) => JSON.stringify(x).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).replace(/'/g, "''");
  const parts = sql.split("/*list*/'[]'/*end*/");
  if (parts.length !== 2) throw new Error("the template does not hold its empty list once");
  return parts.join(`/*list*/'[\n${list.map(literal).join(",\n")}\n]'/*end*/`);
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
  const out = val("--out"), tsv = val("--tsv"), read = val("--read");
  if (!out || !(mode === "facts" ? read : mode === "untie" && tsv)) {
    console.error("usage: fix1469-name-tied-pairs.mjs facts --read <read.txt> [--tsv <verdicts.tsv>] --out <file.tsv>\n       fix1469-name-tied-pairs.mjs untie --tsv <file.tsv> [--unknown] --out <file.sql>");
    process.exit(2);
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
  const template = join(dirname(fileURLToPath(import.meta.url)), "fix1469-untie-name-tied-rows.sql");
  writeFileSync(out, fillTemplate(readFileSync(template, "utf8").replace(/\r\n/g, "\n"), list));
  console.log(`${prior.length} pairs: ${count(prior)}. To untie: ${list.length} rows, ${list.reduce((n, x) => n + x.appointments, 0)} appointments`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
