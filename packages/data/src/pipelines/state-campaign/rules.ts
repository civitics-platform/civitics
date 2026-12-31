/**
 * The rules of Illinois's campaign files (cc-517 C, D): what a line says, what is
 * counted, whose committee it is, who a donor is. Pure.
 *
 * They are scripts/read-il-campaign-money.mjs's, the read behind
 * docs/audits/2026-12-26-state-campaign-money.md, which stays as it was.
 * state-campaign.test.ts runs both over the same cases, so neither can move alone.
 */

// ── A line of a file ────────────────────────────────────────────────────────

/** Dollars as the files print them, in cents. */
export const cents = (s: string): number => Math.round(Number(s || 0) * 100);

/** The two-year cycle of a day: 2025 and 2026 are 2026. */
export const cycleOf = (day: string): number => { const y = Number(day.slice(0, 4)); return y + (y % 2); };

/**
 * The cells named in `want` (ascending) of a tab-separated line; a cell the line
 * does not have reads "". Every other cell is stepped over by offset and never
 * made into a string: the files hold donors' home addresses, jobs and employers.
 */
export function pick(line: string, want: readonly number[]): string[] {
  const out: string[] = [];
  let start = 0;
  for (let cell = 0; out.length < want.length; cell++) {
    const end = line.indexOf("\t", start);
    if (cell === want[out.length]) out.push(end === -1 ? line.slice(start) : line.slice(start, end));
    if (end === -1) break;
    start = end + 1;
  }
  while (out.length < want.length) out.push("");
  return out;
}

export interface Receipt {
  committee: number; doc: number; last: string; first: string; day: string;
  cents: number; loanCents: number;
  /** 1 contributions, 2 transfers in (another committee's gift), 3 loans, 4 other receipts, 5 in-kind; 0 unreadable */
  part: number;
  /** The state's own mark: a later filing has replaced this row. It is not counted. */
  archived: boolean;
}

const RECEIPT_CELLS = 29;
const RECEIPT_WANT = [1, 2, 4, 5, 6, 7, 9, 17, 26] as const;

/** A line of Receipts.txt, or null when it has not the 29 cells the state's dictionary lists. */
export function parseReceipt(line: string): Receipt | null {
  let tabs = 0;
  for (let i = line.indexOf("\t"); i !== -1; i = line.indexOf("\t", i + 1)) tabs++;
  if (tabs !== RECEIPT_CELLS - 1) return null;
  const [committee, doc, last, first, date, amount, loan, part, archived] = pick(line, RECEIPT_WANT) as [string, string, string, string, string, string, string, string, string];
  return {
    committee: Number(committee), doc: Number(doc), last: last.trim(), first: first.trim(), day: date.slice(0, 10),
    cents: cents(amount), loanCents: cents(loan), part: Number(part[0]) || 0, archived: archived === "True",
  };
}

// ── Names ───────────────────────────────────────────────────────────────────

const SUFFIX = /\b(jr|sr|ii|iii|iv|md|phd|esq)\b/g;
const GENERATION = /\b(jr|sr|ii|iii|iv)\b/;
/** Lower case, no accents, no punctuation. */
const plain = (s: string | null | undefined): string => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ");
/** `plain`, with no suffix of a generation or a degree either. */
export const norm = (s: string | null | undefined): string => plain(s).replace(SUFFIX, " ").replace(/\s+/g, " ").trim();
/** The "sr" of "Example, Sr., Pat"; "" when the name says none. */
export const generationOf = (s: string): string => GENERATION.exec(plain(s))?.[1] ?? "";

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
export function nameCheck(full: string, last: string, first: string): "same" | "surname" | "no" {
  const f = norm(full).split(" "), l = norm(last).split(" ").filter(Boolean);
  if (!l.length || f.length < 2) return "no";
  // "Du Buclet" is "DuBuclet": the last one, two or three words, closed up.
  const width = [1, 2, 3].find((w) => w < f.length && f.slice(-w).join("") === l.join(""));
  // A double surname may print one half.
  if (width === undefined && !l.includes(f.at(-1)!) && !f.slice(1).includes(l.at(-1)!)) return "no";
  const givens = width === undefined ? f.slice(0, 1) : f.slice(0, -width);
  // "Lisa Example" against "Example, Elizabeth (Lisa)".
  const theirs = norm(first).split(" ").filter(Boolean);
  const ok = givens.some((a) => theirs.some((b) => a === b
    || (a.length >= 3 && b.startsWith(a)) || (b.length >= 3 && a.startsWith(b))
    || (a.length === 1 && b[0] === a) || (b.length === 1 && a[0] === b)
    || NICK.some((g) => g.includes(a) && g.includes(b))));
  return ok ? "same" : "surname";
}

// ── Whose committee ─────────────────────────────────────────────────────────

export type Office = "State Representative" | "State Senator" | "Governor";
export interface Official {
  id: string; name: string; party: string; district: string; office: Office;
  /** The governor's row may have none. */
  openstates_id: string | null;
}
export interface Candidate {
  id: number; last: string; first: string; office: string; district: string; party: string;
  elections: Array<{ type: string; year: number; result: string }>;
}

/** The nth given weekday (0 Sunday) of a January. */
function januaryDay(year: number, weekday: number, nth: number): string {
  const first = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  return `${year}-01-${String(1 + ((weekday - first + 7) % 7) + 7 * (nth - 1)).padStart(2, "0")}`;
}

/**
 * On a day: the general elections whose winner holds the seat, and the next one,
 * whose ballot shows who was appointed since. A House seat is filled every two
 * years and a Senate seat at one of the last two elections, from the second
 * Wednesday of January; the governor's every four, from its second Monday.
 */
export function seatElections(office: Office, day: string): { seated: number[]; ballot: number } {
  const y = Number(day.slice(0, 4));
  if (office === "Governor") {
    const begun = [y, y - 1, y - 2, y - 3].find((s) => s % 4 === 3 && day >= januaryDay(s, 1, 2)) ?? y - 4;
    return { seated: [begun - 1], ballot: begun + 3 };
  }
  const begun = y % 2 === 0 ? y - 1 : day >= januaryDay(y, 3, 2) ? y : y - 2;
  return { seated: office === "State Senator" ? [begun - 3, begun - 1] : [begun - 1], ballot: begun + 1 };
}

const PARTY: Record<string, string> = { democrat: "democratic", republican: "republican" };

export type Match =
  | { how: "won" | "ballot"; candidates: Candidate[] }
  | { how: null; why: string; candidates: Candidate[] };

/** What a candidate record must say to be the official's, their name apart. */
function seatTests(official: Pick<Official, "party" | "office">, day: string) {
  const { seated, ballot } = seatElections(official.office, day);
  return {
    party: PARTY[official.party] ?? official.party,
    won: (c: Candidate) => c.elections.some((e) => e.type === "GE" && seated.includes(e.year) && e.result === "Won"),
    running: (c: Candidate) => c.elections.some((e) => e.year === ballot),
  };
}

/**
 * The seat's records that hold it under the official's party, whatever name they
 * give; null when none does. For a committee a person has reviewed (reviewed.ts).
 */
export function seatHeld(official: Pick<Official, "party" | "office">, candidates: readonly Candidate[], day: string): Match | null {
  const { party, won, running } = seatTests(official, day);
  for (const [how, test] of [["won", won], ["ballot", running]] as const) {
    const hits = candidates.filter((c) => norm(c.party) === party && test(c));
    if (hits.length) return { how, candidates: hits };
  }
  return null;
}

/**
 * D: office, district and party, with an election for the seat, then the name as
 * a check. Never the name alone (playbook §E6). `candidates` are the state's
 * records for the official's office and district.
 *   won     the seat's last winner under this party and name
 *   ballot  on the seat's next ballot under this party and name: appointed since
 */
export function matchOfficial(official: Pick<Official, "name" | "party" | "office">, candidates: readonly Candidate[], day: string): Match {
  const { party, won, running } = seatTests(official, day);
  const named = (c: Candidate) => nameCheck(official.name, c.last, c.first);
  const sameParty = candidates.filter((c) => norm(c.party) === party);
  for (const [how, test] of [["won", won], ["ballot", running]] as const) {
    const hits = sameParty.filter((c) => test(c) && named(c) === "same");
    if (hits.length) return { how, candidates: hits };
  }
  const surname = sameParty.filter((c) => (won(c) || running(c)) && named(c) === "surname");
  if (surname.length) return { how: null, why: "surname agrees, first name does not", candidates: surname };
  const any = candidates.filter((c) => named(c) === "same");
  if (any.some((c) => norm(c.party) !== party)) return { how: null, why: "the seat's record under this name has another party", candidates: any };
  if (any.length) return { how: null, why: "on record for the seat, but on no ballot for its present term", candidates: any };
  const holders = sameParty.filter(won);
  return { how: null, why: holders.length ? "the seat's last winner has another name, and no record on its next ballot has this one" : "no winner on record for the seat and party", candidates: holders };
}

/**
 * The "jr" or "iii" of an official: our name's, or else the state's on the records
 * matched to them. Ours mostly leave it out, and the state's has it for a "Jr."
 * whose own gifts and loans are filed "Jr.".
 */
export const officialGeneration = (name: string, matched: readonly Pick<Candidate, "last" | "first">[]): string =>
  [name, ...matched.map((c) => `${c.last} ${c.first}`)].map(generationOf).find((g) => g !== "") ?? "";

/** The people a committee is tied to: one per surname whose first names agree. */
export function peopleOf(records: readonly Candidate[]): Candidate[] {
  const people: Candidate[] = [];
  for (const r of records) if (!people.some((p) => nameCheck(`${p.first} ${p.last}`, r.last, r.first) === "same")) people.push(r);
  return people;
}

// ── Donors ──────────────────────────────────────────────────────────────────

export type Kind = "person" | "organization" | "committee" | "candidate";
export interface Donor {
  /** As filed, on its newest gift: "Last, First", or an organisation's one name. */
  name: string;
  newest: string;
  cents: number; gifts: number;
  /** Of `cents`, what was filed as transfers in: another committee's gift. */
  transferCents: number;
  person: boolean;
  /** Its name reads as the official's own. */
  own: boolean;
}

/** A donor's name as filed, and the key two filings of it share. */
export function donorName(last: string, first: string): { name: string; key: string } {
  const name = (first ? `${last}, ${first}` : last).replace(/\s+/g, " ");
  return { name, key: name.toUpperCase() };
}

/**
 * A gift to the official's own committee from a person whose name reads as theirs.
 * A donor filed "Sr.", "Jr." or "III" is another person unless `generation`, the
 * official's own (officialGeneration), is the same; one filed with none is the
 * official.
 */
export function isOwn(official: string, last: string, first: string, generation: string): boolean {
  const theirs = generationOf(`${last} ${first}`);
  return first !== "" && nameCheck(official, last, first) === "same" && (theirs === "" || theirs === generation);
}

export function kindOf(d: Pick<Donor, "own" | "person" | "cents" | "transferCents">): Kind {
  if (d.own) return "candidate";
  if (d.person) return "person";
  return d.transferCents > 0 && d.transferCents * 2 >= d.cents ? "committee" : "organization";
}

/** The first n by dollars, then by name. */
export function topDonors<T extends Pick<Donor, "name" | "cents">>(donors: Iterable<T>, n: number): T[] {
  const key = (d: T) => d.name.toUpperCase();
  return [...donors].sort((a, b) => b.cents - a.cents || (key(a) < key(b) ? -1 : 1)).slice(0, n);
}
