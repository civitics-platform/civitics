#!/usr/bin/env node
// read-il-campaign-money.mjs — Illinois's own campaign files, read end to end.
//
// WHAT THIS IS (cc-495): an evidence read, not a pipeline. It streams the flat
// files of the Illinois State Board of Elections from a local directory,
// matches our Illinois officials to their committees by the state's own
// candidate record, reduces receipts to committee × cycle × donor, and measures
// what a page's worth of that would weigh. It loads nothing.
//
//   node scripts/read-il-campaign-money.mjs --dir <folder with the .txt files>
//        [--out <report.json>] [--size-on-clone] [--dsn <local dsn>]
//
// Files read: Receipts, Candidates, CanElections, CmteCandidateLinks,
// Committees, D2Totals, FiledDocs — https://elections.il.gov/campaigndisclosuredatafiles/
// (tab-separated, Windows-1252, one header line, no quoting).
//
// THE DATABASE: officials are read from the clone, and `--size-on-clone` builds
// TEMP tables inside a transaction that ROLLs BACK. A DSN that is not loopback
// is refused before anything is opened.
//
// PRIVATE DONORS: a receipt's occupation, employer, street, city, state and ZIP
// cells, and the vendor's, are skipped by offset in `parseReceipt` and are never
// made into a string. The console and --out name organisations and officials
// only. A donor's key is the name alone, so two people of one name who gave to
// one committee in one cycle are one donor here.
//
// THE RULES, each tested in scripts/test-read-il-campaign-money.mjs:
//   counted    Archived = False. The state sets it True when a later filing
//              supersedes the row, which includes every A-1 (a gift of $1,000 or
//              more, reported in days) once the quarterly report carries it.
//   cycle      the two-year election cycle of the receipt date: 2025 and 2026 → 2026.
//   part       1 contributions, 2 transfers in (another committee's gift),
//              3 loans, 4 other receipts, 5 in-kind. A donor list is 1 + 2.
//   match      office + district + party + an election record for the seat, then
//              the name as a check. Never the name alone (playbook §E6).

import { createReadStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createGzip } from "node:zlib";
import { pathToFileURL } from "node:url";

const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
/** Windows-1252, by the pipeline's own table (files.ts, decode1252): Node 20's TextDecoder misreads 0x80 to 0x9F. */
const MARKS = "€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8DŽ\x8F\x90‘’“”•–—˜™š›œ\x9DžŸ";
export const decode1252 = (bytes) => bytes.toString("latin1").replace(/[\x80-\x9F]/g, (c) => MARKS[c.charCodeAt(0) - 0x80]);
export const PARTS = { 1: "contributions", 2: "transfers_in", 3: "loans", 4: "other", 5: "in_kind" };
export const TOP_N = [25, 100, 1000];

// ── Pure rules ─────────────────────────────────────────────────────────────

/** Refuses any DSN whose host is not this machine. */
export function dsnProblem(dsn) {
  let u;
  try { u = new URL(dsn); } catch { return "the DSN does not parse"; }
  if (!/^postgres(ql)?:$/.test(u.protocol)) return "the DSN is not a postgres one";
  if (u.searchParams.has("host") || u.searchParams.has("hostaddr")) return "the DSN names a host in its query";
  return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ? null : `the DSN's host is not this machine (${u.hostname})`;
}

export const cents = (s) => Math.round(Number(s || 0) * 100);
export const cycleOf = (date) => { const y = Number(date.slice(0, 4)); return y + (y % 2); };

/**
 * One line of Receipts.txt → the cells this read is allowed to hold, or null
 * when it does not have the 29 the dictionary lists. Cells 10–16 (occupation,
 * employer, address) and 18–25 (description, vendor) are stepped over.
 */
export function parseReceipt(line) {
  const at = new Array(29);
  let n = 0, i = -1;
  at[0] = 0;
  while ((i = line.indexOf("\t", i + 1)) !== -1) { if (++n > 28) return null; at[n] = i + 1; }
  if (n !== 28) return null;
  const cell = (k) => line.slice(at[k], at[k + 1] - 1);
  return {
    committee: Number(cell(1)), doc: Number(cell(2)), last: cell(4).trim(), first: cell(5).trim(),
    date: cell(6).slice(0, 10), cents: cents(cell(7)), loanCents: cents(cell(9)),
    part: Number(cell(17)[0]) || 0, archived: cell(26) === "True",
  };
}

const SUFFIX = /\b(jr|sr|ii|iii|iv|md|phd|esq)\b/g;
const GENERATION = /\b(jr|sr|ii|iii|iv)\b/;
/** Lower case, no accents, no punctuation. */
const plain = (s) => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ");
/** `plain`, with no suffix of a generation or a degree either. */
export const norm = (s) => plain(s).replace(SUFFIX, " ").replace(/\s+/g, " ").trim();
/** The "sr" of "Example, Sr., Pat"; "" when the name says none. */
export const generationOf = (s) => GENERATION.exec(plain(s))?.[1] ?? "";

const NICK = [["william", "bill", "will", "billy"], ["robert", "bob", "rob", "bobby"], ["michael", "mike"], ["james", "jim", "jimmy"],
  ["thomas", "tom"], ["daniel", "dan", "danny"], ["david", "dave"], ["joseph", "joe"], ["christopher", "chris"], ["matthew", "matt"],
  ["elizabeth", "liz", "beth"], ["katherine", "kathy", "kate"], ["steven", "stephen", "steve"], ["anthony", "tony"], ["edward", "ed"],
  ["richard", "rich", "rick", "dick"], ["gregory", "greg"], ["patrick", "pat"], ["patricia", "pat", "patti"], ["charles", "charlie", "chuck"],
  ["nicholas", "nick"], ["lawrence", "larry"], ["terrence", "terry"], ["donald", "don"], ["kenneth", "ken"], ["ronald", "ron"],
  ["jennifer", "jen", "jenn"], ["suzanne", "sue", "suzy"], ["margaret", "maggie", "peggy"], ["abigail", "abby"], ["bradley", "brad"],
  ["jeffrey", "jeff"], ["randolph", "randy"], ["theodore", "ted"], ["timothy", "tim"], ["samuel", "sam"], ["benjamin", "ben"],
  ["alexander", "alex"], ["andrew", "andy", "drew"], ["deborah", "deb", "debbie"], ["susan", "sue"], ["jacqueline", "jackie", "jacqui"],
  ["rebecca", "becky"], ["frederick", "fred"], ["curtis", "curt"], ["bernard", "bernie"], ["leonard", "len"], ["martin", "marty"], ["norine", "nori"]];

/**
 * How an official's one-string name reads against the state's Last / First:
 * `same` both agree, `surname` only the surname does, `no` it does not.
 */
export function nameCheck(full, last, first) {
  const f = norm(full).split(" "), l = norm(last).split(" ").filter(Boolean);
  if (!l.length || f.length < 2) return "no";
  // "Du Buclet" is "DuBuclet": the last one, two or three words, closed up.
  const width = [1, 2, 3].find((w) => w < f.length && f.slice(-w).join("") === l.join(""));
  const tail = width !== undefined;
  // "Lisa Hernandez" against "Hernandez, Elizabeth (Lisa)"; a double surname may print one half.
  const half = !tail && (l.includes(f.at(-1)) || f.slice(1).includes(l.at(-1)));
  if (!tail && !half) return "no";
  const givens = tail ? f.slice(0, -width) : f.slice(0, 1);
  const theirs = norm(first).split(" ").filter(Boolean);
  const ok = givens.some((a) => theirs.some((b) => a === b
    || (a.length >= 3 && b.startsWith(a)) || (b.length >= 3 && a.startsWith(b))
    || (a.length === 1 && b[0] === a) || (b.length === 1 && a[0] === b)
    || NICK.some((g) => g.includes(a) && g.includes(b))));
  return ok ? "same" : "surname";
}

/**
 * A gift to the official's own committee from a person whose name reads as theirs.
 * A donor filed "Sr.", "Jr." or "III" is another person unless `generation`, the
 * official's own (officialGeneration), is the same; one filed with none is the
 * official (cc-523).
 */
export function isOwn(official, last, first, generation) {
  const theirs = generationOf(`${last} ${first}`);
  return first !== "" && nameCheck(official, last, first) === "same" && (theirs === "" || theirs === generation);
}

/** The "jr" or "iii" of an official: our name's, or else the state's on the records matched to them. */
export const officialGeneration = (name, matched) => [name, ...matched.map((c) => `${c.last} ${c.first}`)].map(generationOf).find((g) => g !== "") ?? "";

const PARTY = { democrat: "democratic", republican: "republican" };
/** The general elections whose winner still holds the seat at the end of 2026. */
export const SEATED = { "State Representative": [2024], "State Senator": [2022, 2024], Governor: [2022] };

/**
 * Decision C. `candidates` are the state's records for one office and district.
 * won     the seat's last general election was won under this party and name
 * ballot  not its winner, but on the seat's 2026 ballot under this party and name
 *         (an appointment since)
 */
export function matchOfficial(official, candidates) {
  const seated = SEATED[official.office];
  const party = PARTY[official.party] ?? official.party;
  const has = (c, f) => c.elections.some(f);
  const winner = (e) => e.type === "GE" && seated.includes(e.year) && e.result === "Won";
  const on2026 = (e) => e.year === 2026;
  const sameParty = candidates.filter((c) => norm(c.party) === party);
  const named = (c) => nameCheck(official.name, c.last, c.first);
  for (const [how, test] of [["won", winner], ["ballot", on2026]]) {
    const hits = sameParty.filter((c) => has(c, test) && named(c) === "same");
    if (hits.length) return { how, candidates: hits };
  }
  const surname = sameParty.filter((c) => (has(c, winner) || has(c, on2026)) && named(c) === "surname");
  if (surname.length) return { how: null, why: "surname agrees, first name does not", seen: surname };
  const any = candidates.filter((c) => named(c) === "same");
  if (any.some((c) => norm(c.party) !== party)) return { how: null, why: "the seat's record under this name has another party", seen: any };
  if (any.length) return { how: null, why: "on record for the seat, but on no ballot for its present term", seen: any };
  const holders = sameParty.filter((c) => has(c, winner));
  return { how: null, why: holders.length ? "the seat's last winner has another name, and no 2026 record has this one" : "no winner on record for the seat and party", seen: holders };
}

/** The people a committee is tied to: one per surname whose first names agree. */
export function peopleOf(records) {
  const people = [];
  for (const r of records) if (!people.some((p) => nameCheck(`${p.first} ${p.last}`, r.last, r.first) === "same")) people.push(r);
  return people;
}

export const topN = (donors, n) => [...donors].sort((a, b) => b.cents - a.cents || (a.name < b.name ? -1 : 1)).slice(0, n);

// ── Files ──────────────────────────────────────────────────────────────────

/** Lines of a Windows-1252 file: no header, no CR, no blank line (Committees.txt has one). */
async function* linesOf(path) {
  let carry = "", header = true;
  for await (const buf of createReadStream(path, { highWaterMark: 1 << 22 })) {
    const parts = (carry + decode1252(buf)).split("\n"); // one byte is one character, so a chunk edge is safe
    carry = parts.pop();
    for (const p of parts) { if (header) { header = false; continue; } const l = p.endsWith("\r") ? p.slice(0, -1) : p; if (l) yield l; }
  }
  if (carry && !header) yield carry;
}

async function load(dir) {
  const t = {};
  const read = async (name, fn) => { for await (const l of linesOf(join(dir, `${name}.txt`))) fn(l.split("\t")); };
  t.candidates = new Map();
  t.committees = new Map();
  t.links = [];
  t.docs = new Map();
  await Promise.all([
    // Addresses in Candidates and Committees are not taken either.
    read("Candidates", (c) => t.candidates.set(Number(c[0]), { id: Number(c[0]), last: c[1].trim(), first: c[2].trim(), office: c[8].trim(), district: c[10].trim(), party: c[12].trim(), elections: [] })),
    read("Committees", (c) => t.committees.set(Number(c[0]), { id: Number(c[0]), type: c[1].trim(), name: c[7].trim(), status: c[14].trim() })),
    read("CmteCandidateLinks", (c) => t.links.push([Number(c[1]), Number(c[2])])),
    read("FiledDocs", (c) => t.docs.set(Number(c[0]), { kind: c[3].trim(), from: c[9].slice(0, 10), to: c[10].slice(0, 10), archived: c[26] === "True" })),
  ]);
  await read("CanElections", (c) => t.candidates.get(Number(c[1]))?.elections.push({ type: c[2].trim(), year: Number(c[3]), result: c[5].trim() }));
  return t;
}

function psql(dsn, sql, input) {
  const args = [dsn, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"];
  const r = spawnSync("psql", args, { input: input === undefined ? sql : `${sql}${input}`, encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
  if (r.error || r.status !== 0) throw new Error(`psql: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Legislators by their OpenStates id, not their title: one is stored as "Senator" (district 59). */
function readOfficials(dsn) {
  const sql = `BEGIN READ ONLY;
    SELECT coalesce(json_agg(json_build_object('id', o.id, 'name', o.full_name, 'party', o.party, 'district', coalesce(o.district_name, ''),
      'office', CASE WHEN o.role_title = 'Governor' THEN 'Governor' WHEN o.metadata->>'org_classification' = 'upper' THEN 'State Senator'
                     WHEN o.metadata->>'org_classification' = 'lower' THEN 'State Representative' END) ORDER BY o.id), '[]')
    FROM officials o JOIN jurisdictions j ON j.id = o.jurisdiction_id
    WHERE j.name = 'Illinois' AND j.type = 'state' AND o.is_active AND (o.source_ids ? 'openstates_id' OR o.role_title = 'Governor');
    ROLLBACK;`;
  return JSON.parse(psql(dsn, sql));
}

/** Postgres's own answer for the three sizes: temp tables, filled, measured, rolled back. */
function sizeOnClone(dsn, totals, donors) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\t/g, " ");
  const out = {};
  const measure = (ddl, rows) => {
    const sql = `BEGIN;\n${ddl}\nCOPY t FROM STDIN;\n${rows.join("\n")}\n\\.\nANALYZE t;\nSELECT count(*), pg_relation_size('t'), pg_indexes_size('t'), pg_total_relation_size('t') FROM t;\nROLLBACK;\n`;
    const [n, heap, index, total] = psql(dsn, sql).split("|").map(Number);
    return { rows: n, heap_mb: +(heap / 1048576).toFixed(2), index_mb: +(index / 1048576).toFixed(2), total_mb: +(total / 1048576).toFixed(2), bytes_a_row: Math.round(total / n) };
  };
  out.totals = measure("CREATE TEMP TABLE t (official_id uuid, cycle smallint, total_cents bigint, itemized_cents bigint, own_cents bigint, in_kind_cents bigint, loan_cents bigint, donors int, gifts int, as_of date, PRIMARY KEY (official_id, cycle));",
    totals.map((r) => [r.official, r.cycle, r.total, r.itemized, r.own, r.inKind, r.loans, r.donors, r.gifts, r.asOf].join("\t")));
  for (const n of TOP_N) {
    out[`top_${n}`] = measure("CREATE TEMP TABLE t (official_id uuid, cycle smallint, rank smallint, donor text, is_org boolean, cents bigint, gifts int, last_on date, PRIMARY KEY (official_id, cycle, rank));",
      donors.filter((d) => d.rank <= n).map((d) => [d.official, d.cycle, d.rank, esc(d.name), d.org, d.cents, d.gifts, d.last].join("\t")));
  }
  return out;
}

// ── The read ───────────────────────────────────────────────────────────────

async function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
  const dir = opt("--dir"), dsn = opt("--dsn") ?? LOCAL_DSN;
  const bad = dsnProblem(dsn);
  if (bad) { console.error(`read-il-campaign-money: refused — ${bad}`); return 2; }
  if (!dir || !existsSync(join(dir, "Receipts.txt"))) { console.error("usage: read-il-campaign-money.mjs --dir <folder with the state's .txt files> [--out <file>] [--size-on-clone]"); return 2; }
  const t0 = performance.now();
  const lap = {};
  const mark = (k, from) => { lap[k] = +((performance.now() - from) / 1000).toFixed(1); };

  const officials = readOfficials(dsn);
  let s = performance.now();
  const t = await load(dir);
  mark("small_files", s);

  // C: official → candidate records → committees
  const byCandidate = new Map(), byCommittee = new Map();
  for (const [cm, ca] of t.links) {
    (byCandidate.get(ca) ?? byCandidate.set(ca, []).get(ca)).push(cm);
    (byCommittee.get(cm) ?? byCommittee.set(cm, []).get(cm)).push(ca);
  }
  const seat = new Map();
  for (const c of t.candidates.values()) { const k = `${c.office}|${c.district.replace(/^0+/, "")}`; (seat.get(k) ?? seat.set(k, []).get(k)).push(c); }
  const governors = [...t.candidates.values()].filter((c) => c.office === "Governor");
  const owner = new Map(); // committee → official
  const people = officials.map((o) => {
    const pool = o.office === "Governor" ? governors : seat.get(`${o.office}|${o.district}`) ?? [];
    const m = matchOfficial(o, pool);
    const row = { ...o, how: m.how, why: m.why, generation: officialGeneration(o.name, m.candidates ?? []), seen: (m.seen ?? []).map((c) => `${c.first} ${c.last}`), committees: [], shared: [], supporters: [] };
    for (const c of m.how ? m.candidates : []) for (const id of byCandidate.get(c.id) ?? []) {
      const cm = t.committees.get(id);
      if (!cm || row.committees.concat(row.shared, row.supporters).some((x) => x.id === id)) continue;
      const tied = peopleOf(byCommittee.get(id).map((x) => t.candidates.get(x)).filter(Boolean));
      const item = { id, name: cm.name, status: cm.status, type: cm.type };
      if (cm.type !== "Candidate") row.supporters.push(item);
      else if (tied.length > 1) row.shared.push({ ...item, people: tied.map((p) => `${p.first} ${p.last}`) });
      else { row.committees.push(item); if (owner.has(id)) item.also = owner.get(id).name; else owner.set(id, row); }
    }
    return row;
  });

  // D-2 totals, the state's own per report
  s = performance.now();
  const d2 = new Map(); // doc → row, for the owned committees' standing reports
  for await (const l of linesOf(join(dir, "D2Totals.txt"))) {
    const c = l.split("\t"), cm = Number(c[1]);
    if (!owner.has(cm) || c[30] === "True") continue;
    const doc = t.docs.get(Number(c[2]));
    d2.set(Number(c[2]), { cm, cycle: doc?.to ? cycleOf(doc.to) : 0, from: doc?.from ?? "", to: doc?.to ?? "", kind: doc?.kind ?? "?",
      item: { 1: cents(c[4]), 2: cents(c[6]), 3: cents(c[8]), 4: cents(c[10]), 5: cents(c[13]) },
      not: { 1: cents(c[5]), 2: cents(c[7]), 3: cents(c[9]), 4: cents(c[11]), 5: cents(c[14]) },
      total: cents(c[12]), inKind: cents(c[15]), end: cents(c[29]) });
  }
  const covered = new Map(); // committee → [from, to] of its standing D-2 reports
  for (const r of d2.values()) if (r.from) (covered.get(r.cm) ?? covered.set(r.cm, []).get(r.cm)).push([r.from, r.to]);
  mark("d2_totals", s);

  // Receipts, one pass
  s = performance.now();
  const count = { rows: 0, malformed: 0, archived: 0, counted: 0, no_part: 0, future_dated: 0, a1_inside_a_report: 0 };
  const parts = {}, years = {}, archivedParts = {}, docSum = new Map(), pairs = new Map();
  const today = new Date().toISOString().slice(0, 10);
  let newest = "", newestReport = "", peak = 0;
  const own = new Map(); // `${committee}` → Map(`cycle\tname`) for the officials' page
  for await (const line of linesOf(join(dir, "Receipts.txt"))) {
    if ((++count.rows & 0x3ffff) === 0) peak = Math.max(peak, process.memoryUsage().rss);
    const r = parseReceipt(line);
    if (!r) { count.malformed++; continue; }
    const p = PARTS[r.part] ?? "none";
    if (r.archived) { count.archived++; const a = (archivedParts[p] ??= { rows: 0, cents: 0 }); a.rows++; a.cents += r.cents; continue; }
    count.counted++;
    const amount = r.part === 3 && !r.cents ? r.loanCents : r.cents;
    const q = (parts[p] ??= { rows: 0, cents: 0 }); q.rows++; q.cents += amount;
    if (p === "none") { count.no_part++; continue; }
    const y = r.date.slice(0, 4); years[y] = (years[y] ?? 0) + 1;
    if (r.date > today) { count.future_dated++; } else if (r.date > newest) newest = r.date;
    const doc = t.docs.get(r.doc);
    if (doc && doc.kind !== "A-1" && r.date <= today && r.date > newestReport) newestReport = r.date;
    const name = (r.first ? `${r.last}, ${r.first}` : r.last).toUpperCase().replace(/\s+/g, " ");
    const cycle = cycleOf(r.date);
    if (r.part <= 2) {
      const k = `${r.committee}\t${cycle}\t${r.first ? "P" : "O"}\t${name}`;
      const v = pairs.get(k);
      if (v) { v[0] += amount; v[1]++; if (r.date > v[2]) v[2] = r.date; } else pairs.set(k, [amount, 1, r.date]);
    }
    if (!owner.has(r.committee)) continue;
    if (doc?.kind === "A-1" && covered.get(r.committee)?.some(([a, b]) => r.date >= a && r.date <= b)) count.a1_inside_a_report++;
    const ds = docSum.get(r.doc) ?? docSum.set(r.doc, { cm: r.committee, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }).get(r.doc);
    ds[r.part] += amount;
    const official = owner.get(r.committee);
    const mine = own.get(official.id) ?? own.set(official.id, new Map()).get(official.id);
    const cy = mine.get(cycle) ?? mine.set(cycle, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, own: { gifts: 0, loans: 0 }, a1: 0, donors: new Map(), gifts: 0 }).get(cycle);
    cy[r.part] += amount;
    const theirs = isOwn(official.name, r.last, r.first, official.generation);
    if (theirs && r.part <= 2) cy.own.gifts += amount;
    if (theirs && r.part === 3) cy.own.loans += amount;
    if (doc?.kind === "A-1") cy.a1 += r.part <= 4 ? amount : 0;
    if (r.part <= 2) {
      cy.gifts++;
      const d = cy.donors.get(name) ?? cy.donors.set(name, { name, org: !r.first, own: theirs, cents: 0, gifts: 0, last: "" }).get(name);
      d.cents += amount; d.gifts++; if (r.date > d.last) d.last = r.date;
    }
  }
  mark("receipts", s);
  peak = Math.max(peak, process.memoryUsage().rss);

  // The state's itemised figure for each report against our rows for it
  const agree = { reports: 0, same: 0, off: 0, off_cents: 0, worst: [] };
  for (const [doc, r] of d2) {
    const mine = docSum.get(doc) ?? { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const diff = [1, 2, 3, 4, 5].reduce((n, p) => n + Math.abs(mine[p] - r.item[p]), 0);
    agree.reports++;
    if (diff === 0) agree.same++; else { agree.off++; agree.off_cents += diff; agree.worst.push({ doc, committee: r.cm, to: r.to, kind: r.kind, dollars: diff / 100 }); }
  }
  agree.worst = agree.worst.sort((a, b) => b.dollars - a.dollars).slice(0, 10);

  // Per official and cycle: the page's figures, ours beside the state's
  const page = [], pageDonors = [], detail = {};
  for (const o of people) {
    const mine = own.get(o.id) ?? new Map();
    const reports = [...d2.values()].filter((r) => owner.get(r.cm) === o);
    const cycles = new Set([...mine.keys(), ...reports.map((r) => r.cycle).filter(Boolean)]);
    for (const cycle of [...cycles].sort()) {
      const m = mine.get(cycle), rs = reports.filter((r) => r.cycle === cycle);
      const sum = (f) => rs.reduce((n, r) => n + f(r), 0);
      const d2Total = sum((r) => r.total), d2Item = sum((r) => r.item[1] + r.item[2] + r.item[3] + r.item[4]);
      const itemized = m ? m[1] + m[2] + m[3] + m[4] : 0;
      const donors = m ? [...m.donors.values()] : [];
      const asOf = donors.reduce((x, d) => (d.last > x ? d.last : x), rs.reduce((x, r) => (r.to > x ? r.to : x), "")) || today;
      page.push({ official: o.id, cycle, total: d2Total + (m?.a1 ?? 0), itemized, own: (m?.own.gifts ?? 0) + (m?.own.loans ?? 0), inKind: sum((r) => r.inKind), loans: m?.[3] ?? 0, donors: donors.length, gifts: m?.gifts ?? 0, asOf });
      (detail[o.id] ??= []).push({ cycle, d2_total: d2Total / 100, d2_itemized: d2Item / 100, d2_not_itemized: (d2Total - d2Item) / 100, d2_in_kind: sum((r) => r.inKind) / 100, reports: rs.length,
        receipts_itemized: itemized / 100, since_last_report_a1: (m?.a1 ?? 0) / 100, contributions: (m?.[1] ?? 0) / 100, transfers_in: (m?.[2] ?? 0) / 100, loans: (m?.[3] ?? 0) / 100, other: (m?.[4] ?? 0) / 100, in_kind: (m?.[5] ?? 0) / 100,
        own_gifts: (m?.own.gifts ?? 0) / 100, own_loans: (m?.own.loans ?? 0) / 100, donors: donors.length, gifts: m?.gifts ?? 0 });
      topN(donors, Math.max(...TOP_N)).forEach((d, i) => pageDonors.push({ official: o.id, cycle, rank: i + 1, ...d }));
    }
  }

  // What the whole reduction weighs, gzipped, as R2 would hold it. Counted, never written.
  s = performance.now();
  const keys = [...pairs.keys()].sort();
  let gz = 0, raw = 0;
  await new Promise((done, fail) => {
    const z = createGzip({ level: 6 });
    z.on("data", (b) => { gz += b.length; }).on("end", done).on("error", fail);
    let batch = [];
    for (const k of keys) { const v = pairs.get(k); batch.push(`${k}\t${v[0]}\t${v[1]}\t${v[2]}\n`); if (batch.length === 20000) { const b = Buffer.from(batch.join("")); raw += b.length; z.write(b); batch = []; } }
    const b = Buffer.from(batch.join("")); raw += b.length; z.end(b);
  });
  mark("reduce_and_gzip", s);
  peak = Math.max(peak, process.memoryUsage().rss);

  const orgs = (id, cycle) => topN((own.get(id)?.get(cycle)?.donors ? [...own.get(id).get(cycle).donors.values()] : []).filter((d) => d.org), 10).map((d) => ({ name: d.name, dollars: d.cents / 100, gifts: d.gifts }));
  const governor = people.find((o) => o.office === "Governor");
  const report = {
    read_at: new Date().toISOString(), rows: count, by_part: parts, archived_by_part: archivedParts, by_year: years,
    newest_receipt: newest, newest_receipt_in_a_report: newestReport,
    officials: { total: people.length, won: people.filter((o) => o.how === "won").length, ballot: people.filter((o) => o.how === "ballot").length, unmatched: people.filter((o) => !o.how).length,
      with_a_committee: people.filter((o) => o.committees.length).length, matched_no_committee: people.filter((o) => o.how && !o.committees.length).length,
      two_active_committees: people.filter((o) => o.committees.filter((c) => c.status === "A").length > 1).length, a_shared_committee: people.filter((o) => o.shared.length).length },
    people, agree, detail,
    governor_orgs: governor && { all: topN([...(own.get(governor.id)?.values() ?? [])].flatMap((c) => [...c.donors.values()]).filter((d) => d.org).reduce((m, d) => { const x = m.get(d.name); if (x) { x.cents += d.cents; x.gifts += d.gifts; } else m.set(d.name, { ...d }); return m; }, new Map()).values(), 14).map((d) => ({ name: d.name, dollars: d.cents / 100, gifts: d.gifts })), y2026: orgs(governor.id, 2026) },
    reduction: { groups: pairs.size, committees: new Set(keys.map((k) => k.slice(0, k.indexOf("\t")))).size, raw_mb: +(raw / 1048576).toFixed(1), gz_mb: +(gz / 1048576).toFixed(1) },
    page: { official_cycles: page.length, donor_rows: Object.fromEntries(TOP_N.map((n) => [n, pageDonors.filter((d) => d.rank <= n).length])) },
  };
  if (argv.includes("--size-on-clone")) { s = performance.now(); report.postgres = sizeOnClone(dsn, page, pageDonors); mark("size_on_clone", s); }
  report.seconds = { ...lap, all: +((performance.now() - t0) / 1000).toFixed(1) };
  report.peak_rss_mb = Math.round(Math.max(peak, process.memoryUsage().rss) / 1048576);
  if (opt("--out")) writeFileSync(opt("--out"), JSON.stringify(report, null, 1));
  const { people: _p, detail: _d, by_year: _y, ...brief } = report;
  console.log(JSON.stringify(brief, null, 1));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
