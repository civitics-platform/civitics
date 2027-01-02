/**
 * cc-517 (FIX-1563) — Illinois's state campaign money: the rules, the files, the
 * plan and what a run may do. No database (state-campaign.clone.test.ts has it).
 *
 * Every name, address and amount here is made up. None is from the state's files.
 *
 * Runs via:  tsx --test src/pipelines/state-campaign/state-campaign.test.ts
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkWhole, dayInIllinois, decode1252, FILE_NAMES, fetchFile, fetchSitting, fileDay, heldIn, HEADERS, linesOf, removeFiles, type FileName } from "./files";
import { misread, parseArgs, refusal, runStateCampaignIl, writesNothing } from "./index";
import { planOf, type Plan } from "./plan";
import { REVIEWED, type Reviewed } from "./reviewed";
import * as rules from "./rules";
import { changesOf, countOf, isNothing } from "./store";

const DAY = "2026-12-28";
const made: string[] = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), "zz-state-campaign-")); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** One line of a file, by its column names; what is not named is "SECRET-<column>". */
const line = (file: FileName, cells: Record<string, string | number>): string => {
  const names = HEADERS[file].split("|");
  for (const k of Object.keys(cells)) assert.ok(names.includes(k), `${file} has no column ${k}`);
  return names.map((n) => String(cells[n] ?? `SECRET-${n}`)).join("\t");
};
const receipt = (cells: Record<string, string | number>) => line("Receipts", {
  ID: 1, CommitteeID: 77, FiledDocID: 900, LastOnlyName: "Example", FirstName: "Pat", RcvDate: "2025-03-04 00:00:00", Amount: "250.10", AggregateAmount: "250.10", LoanAmount: "0", D2Part: "1A", Archived: "False", ...cells,
});

// ── cc-541: the files' bytes ─────────────────────────────────────────────────

const EVERY_BYTE = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
/** What the WHATWG index for windows-1252 gives bytes 0x80 to 0x9F. Written apart from files.ts's own table. */
const INDEX_1252 = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
];
/** What TextDecoder("windows-1252") answers on Node 20.20.2, the workflow's and CI's: each byte as its own number (cc-524). */
const node20 = (bytes: Buffer) => bytes.toString("latin1");

test("cc-541: every byte of Windows-1252 is its own character, on any Node, and a chunk's edge harms none", () => {
  const points = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
  const want = Array.from({ length: 256 }, (_, i) => INDEX_1252[i - 0x80] ?? i);
  assert.deepEqual(points(decode1252(EVERY_BYTE)), want);
  assert.notDeepEqual(points(node20(EVERY_BYTE)), want, "Node 20's own answer is not this");
  for (const at of [0x80, 0x92, 0x93, 0xa0]) assert.equal(decode1252(EVERY_BYTE.subarray(0, at)) + decode1252(EVERY_BYTE.subarray(at)), decode1252(EVERY_BYTE));
});

// ── C: the rules are the script's ───────────────────────────────────────────

const cand = (id: number, last: string, first: string, party: string, ...elections: Array<[string, number, string]>): rules.Candidate =>
  ({ id, last, first, party, office: "State Representative", district: "1", elections: elections.map(([type, year, result]) => ({ type, year, result })) });

/** The ways the files write a suffix: after the surname, after a comma, after the first name. */
const SUFFIXED = [["O'Example Sr.", "Jose"], ["O'Example, Sr.", "Jose"], ["O'Example", "Jose Sr"], ["O'EXAMPLE JR", "JOSE"], ["O'Example, III", "Jo"], ["O'Example II", "Jo"]] as const;

test("cc-523 D: a donor filed Sr., Jr. or III is not an official whose name, ours or the state's, does not say the same", () => {
  const own = (official: string, ...state: Array<{ last: string; first: string }>) => SUFFIXED.map(([last, first]) => rules.isOwn(official, last, first, rules.officialGeneration(official, state)));
  assert.deepEqual(own("José O'Example"), Array(6).fill(false), "no suffix on the official");
  assert.deepEqual(own("José O'Example Jr."), [false, false, false, true, false, false], "a Jr. official: the Sr. donor is not him, the Jr. donor is");
  assert.deepEqual(own("Jo O'Example III"), [false, false, false, false, true, false]);
  assert.deepEqual(own("José O'Example", { last: "O'Example, Jr", first: "Jose" }), own("José O'Example Jr."), "the state's record says Jr. where our name leaves it out");
  assert.deepEqual(own("José O'Example Sr.", { last: "O'Example, Jr", first: "Jose" }), own("José O'Example Sr."), "ours first, where it has one");
  for (const official of ["José O'Example", "José O'Example Jr."]) assert.ok(rules.isOwn(official, "O'Example", "Jose M.", rules.generationOf(official)), "a donor filed with no suffix is the official's own, as before");
  assert.ok(!rules.isOwn("José O'Example", "O'Example", "", ""), "one name alone is an organisation");
  assert.equal(rules.nameCheck("José O'Example", "O'Example Jr.", "Jose"), "same", "whose committee it is still reads no suffix");
});

test("C: every rule gives what scripts/read-il-campaign-money.mjs gives", async () => {
  const script = await import(pathToFileURL(join(__dirname, "..", "..", "..", "..", "..", "scripts", "read-il-campaign-money.mjs")).href);
  for (const s of ["1005.15", "", "-20.1", "0.1", "174773298.00"]) assert.equal(rules.cents(s), script.cents(s), s);
  for (const d of ["2025-01-01", "2026-12-31", "1999-06-30"]) assert.equal(rules.cycleOf(d), script.cycleOf(d), d);
  for (const l of [receipt({}), receipt({ Archived: "True", D2Part: "3", Amount: "", LoanAmount: "12.34" }), receipt({ FirstName: " ", D2Part: "" }), "1\t2\t3", `${receipt({})}\textra`]) {
    const mine = rules.parseReceipt(l), theirs = script.parseReceipt(l);
    assert.deepEqual(mine && (({ day, ...r }) => ({ ...r, date: day }))(mine), theirs);
  }
  assert.equal(script.decode1252(EVERY_BYTE), decode1252(EVERY_BYTE), "both read the files' bytes the same");
  const full = ["Bill Example", "Lisa Example", "Ana Del Example", "Q Example", "Ana Du Example", "Ana Example", "José O'Example Jr.", "Example", "Ana Example Sample", "Ann-Marie Example"];
  const filed = [["Example", "William"], ["Example", "Elizabeth (Lisa)"], ["Del Example", "Ana"], ["DuExample", "Ana"], ["Example Sample", "Ana"], ["Example", "Boris"], ["Sample", "Ana"], ["O'Example", "Jose"], ["", "Ana"], ["Example", ""], ["Example", "Quentin R."]] as const;
  for (const f of full) for (const [last, first] of filed) assert.equal(rules.nameCheck(f, last, first), script.nameCheck(f, last, first), `${f} / ${last}, ${first}`);
  for (const f of [...full, "José O'Example", "Jo O'Example III"]) {
    assert.equal(rules.generationOf(f), script.generationOf(f), f);
    for (const g of ["", "jr", "iii"]) for (const [last, first] of [...filed, ...SUFFIXED]) assert.equal(rules.isOwn(f, last, first, g), script.isOwn(f, last, first, g), `own: ${f} (${g}) / ${last}, ${first}`);
    for (const [last, first] of SUFFIXED) assert.equal(rules.officialGeneration(f, [{ last, first }]), script.officialGeneration(f, [{ last, first }]), f);
  }
  const pool = [
    cand(1, "Example", "Ana", "Democratic", ["GE", 2024, "Won"]), cand(2, "Example", "Ana", "Republican", ["GE", 2024, "Won"]), cand(3, "Example", "Boris", "Democratic", ["GE", 2024, "Won"]),
    cand(4, "Example", "Ana", "Democratic", ["GP", 2026, "Won"]), cand(5, "Example", "Ana", "Democratic", ["GE", 2008, "Won"]), cand(6, "Rival", "Bo", "Democratic", ["GE", 2024, "Won"]), cand(7, "Example", "Ana", "Democratic", ["GE", 2022, "Won"]),
  ];
  for (const office of ["State Representative", "State Senator", "Governor"] as const) {
    for (let mask = 0; mask < 1 << pool.length; mask++) {
      const some = pool.filter((_, i) => mask & (1 << i)), who = { name: "Ana Example", party: "democrat", office };
      const mine = rules.matchOfficial(who, some, DAY), theirs = script.matchOfficial(who, some);
      assert.deepEqual([mine.how, mine.candidates.map((c) => c.id)], [theirs.how, (theirs.candidates ?? theirs.seen).map((c: rules.Candidate) => c.id)], `${office} ${mask}`);
    }
  }
  const donors = [{ name: "B", cents: 5 }, { name: "A", cents: 5 }, { name: "C", cents: 9 }];
  assert.deepEqual(rules.topDonors(donors, 2), script.topN(donors, 2));
  assert.equal(rules.peopleOf(pool).length, script.peopleOf(pool).length);
});

test("D: which elections seat an office on a day; the legislature turns over on the second Wednesday of January, the governor on the second Monday", () => {
  const at = (office: rules.Office, day: string) => { const e = rules.seatElections(office, day); return [...e.seated, e.ballot]; };
  assert.deepEqual(at("State Representative", DAY), [2024, 2026]);
  assert.deepEqual(at("State Senator", DAY), [2022, 2024, 2026]);
  assert.deepEqual(at("Governor", DAY), [2022, 2026]);
  assert.deepEqual(at("State Representative", "2027-01-12"), [2024, 2026]);
  assert.deepEqual(at("State Representative", "2027-01-13"), [2026, 2028]);
  assert.deepEqual(at("State Senator", "2027-01-13"), [2024, 2026, 2028]);
  assert.deepEqual(at("Governor", "2027-01-10"), [2022, 2026]);
  assert.deepEqual(at("Governor", "2027-01-11"), [2026, 2030]);
  assert.deepEqual(at("Governor", "2030-12-31"), [2026, 2030]);
});

test("a donor's kind: the candidate, a person, a committee by most of its dollars, an organisation", () => {
  const kind = (over: Partial<rules.Donor>) => rules.kindOf({ own: false, person: false, cents: 100, transferCents: 0, ...over });
  assert.equal(kind({ own: true, person: true }), "candidate");
  assert.equal(kind({ person: true, transferCents: 100 }), "person");
  assert.equal(kind({ transferCents: 50 }), "committee");
  assert.equal(kind({ transferCents: 49 }), "organization");
  assert.equal(kind({}), "organization");
});

// ── The files ───────────────────────────────────────────────────────────────

test("G: pick takes the cells asked for and makes a string of no other", () => {
  assert.deepEqual(rules.pick("a\tb\tc\td", [0, 2]), ["a", "c"]);
  assert.deepEqual(rules.pick("a\tb\tc\td", [3, 9]), ["d", ""]);
  assert.deepEqual(rules.pick("", [1]), [""]);
});

test("the files' day is Illinois's, one for all seven, and is asked for when the folder does not say", () => {
  assert.equal(dayInIllinois("Mon, 28 Dec 2026 14:15:07 GMT"), "2026-12-28");
  assert.equal(dayInIllinois("Tue, 29 Dec 2026 04:15:07 GMT"), "2026-12-28");
  const dir = folder(), put = (name: string, day: number) => writeFileSync(join(dir, `${name}.headers`), `HTTP/1.1 200 OK\r\nlast-modified: Mon, ${day} Dec 2026 14:15:07 GMT\r\n`);
  assert.throws(() => fileDay(dir), /--file-date/);
  for (const n of FILE_NAMES) put(n, 28);
  assert.equal(fileDay(dir), "2026-12-28");
  put("D2Totals", 27);
  assert.throws(() => fileDay(dir), /not of one day: .*D2Totals 2026-12-27/);
});

// ── cc-523 E, F: the fetch in sittings, and the removal ─────────────────────

/**
 * The state's folder as a stub, as it answered in December 2026: a Range gets 206
 * and the full size; an If-Range that no longer holds gets 200. `text` is what each
 * file holds now, `etag` and `day` what it says of it. A piece past `stall` is never
 * answered; `down` pieces get 503, and `cut` ones come a byte short.
 */
function site() {
  type Of<T> = Partial<Record<FileName, T>>;
  const s = {
    text: Object.fromEntries(FILE_NAMES.map((f) => [f, `${f}-0123456789`])) as Record<FileName, string>,
    etag: {} as Of<string>, day: {} as Of<number>, stall: {} as Of<number>, down: {} as Of<number>, cut: {} as Of<number>,
    asked: [] as string[], open: 0, most: 0,
    ask: (async (url: string, init: RequestInit) => {
      const name = /\/(\w+)\.txt$/.exec(url)![1] as FileName, h = init.headers as Record<string, string>, etag = s.etag[name] ?? "1", text = s.text[name];
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(h["Range"]!)!, headers = { "last-modified": `Mon, ${s.day[name] ?? 28} Dec 2026 14:15:07 GMT`, etag };
      assert.equal(h["Accept-Encoding"], "identity");
      s.asked.push(`${name} ${from}-${to}`);
      s.most = Math.max(s.most, ++s.open);
      try {
        await new Promise((answer, drop) => {
          init.signal!.addEventListener("abort", () => drop(new Error("dropped")));
          if (Number(to) < (s.stall[name] ?? Infinity)) setTimeout(answer, 1);
        });
      } finally { s.open--; }
      if (s.down[name]) { s.down[name]!--; return new Response("no", { status: 503 }); }
      if (h["If-Range"] && h["If-Range"] !== etag) return new Response(text, { status: 200, headers });
      const short = s.cut[name] ? (s.cut[name]!--, 1) : 0;
      return new Response(text.slice(Number(from), Number(to) + 1 - short), { status: 206, headers: { ...headers, "content-range": `bytes ${from}-${to}/${text.length}` } });
    }) as unknown as typeof fetch,
  };
  return s;
}
const holds = (dir: string, name: FileName) => { const h = heldIn(dir).find((x) => x.name === name)!; return `${h.have}/${h.whole}`; };
const text = (dir: string, name: FileName) => readFileSync(join(dir, `${name}.txt`), "utf8");
/** Pieces of 4 bytes, and no wait between tries. "Receipts-0123456789" is 19 bytes: five pieces. */
const fast = { piece: 4, waitMs: 0 };

test("F: a dropped piece is asked for again from the byte held, six pieces at once at the most, and written in order", async () => {
  const s = site(), dir = folder(), long = Array.from({ length: 50 }, (_, i) => String(i).padStart(4, "0")).join("");
  s.text.Receipts = long; s.cut.Receipts = 1; s.down.D2Totals = 2;
  assert.equal(await fetchFile(dir, "Receipts", { ...fast, ask: s.ask }), true);
  assert.equal(text(dir, "Receipts"), long);
  assert.equal(s.most, 6);
  assert.match(readFileSync(join(dir, "Receipts.headers"), "utf8"), /^Last-Modified: Mon, 28 Dec 2026.*\nContent-Length: 200\nETag: 1\n$/);
  assert.equal(await fetchFile(dir, "D2Totals", { ...fast, ask: s.ask }), true);
  s.down.Committees = 99;
  await assert.rejects(fetchFile(dir, "Committees", { ...fast, ask: s.ask }), /not read whole: 6 tries brought no byte: HTTP 503/);
});

test("cc-523 E: a sitting ends at its bound with what it has; the next goes on from there and asks for no whole file", async () => {
  const s = site(), dir = folder();
  s.stall.Receipts = 8;
  const began = Date.now(), first = await fetchSitting(dir, { ...fast, ask: s.ask, until: began + 800 });
  assert.deepEqual(first, { dir, whole: false });
  assert.ok(Date.now() - began < 5_000, "it does not wait for the silent pieces");
  assert.deepEqual(s.asked.slice(0, FILE_NAMES.length), FILE_NAMES.map((f) => `${f} 0-0`), "every size first");
  assert.deepEqual(FILE_NAMES.map((f) => holds(dir, f)).at(-1), "8/19");
  assert.throws(() => checkWhole(dir), /^Error: the files are not whole: Receipts\.txt has 8 bytes of 19\. Go on with --fetch/);

  delete s.stall.Receipts; s.asked.length = 0;
  assert.deepEqual(await fetchSitting(dir, { ...fast, ask: s.ask, until: Date.now() + 5_000 }), { dir, whole: true });
  assert.deepEqual(s.asked, ["Receipts 8-11", "Receipts 12-15", "Receipts 16-18"]);
  checkWhole(dir);
  assert.equal(fileDay(dir), "2026-12-28");
  for (const f of FILE_NAMES) assert.equal(text(dir, f), s.text[f]);
  s.asked.length = 0;
  assert.equal((await fetchSitting(dir, { ask: s.ask })).whole, true);
  assert.deepEqual(s.asked, [], "all seven whole: nothing is asked");
  assert.equal((await fetchSitting(folder(), { ask: s.ask, until: Date.now() - 1 })).whole, false, "a bound already past fetches no file");
});

test("cc-523 E: a file the state has remade between sittings starts again; one of another day is refused", async () => {
  for (const day of [28, 29]) {
    const s = site(), dir = folder();
    s.stall.Receipts = 8;
    await fetchSitting(dir, { ...fast, ask: s.ask, until: Date.now() + 800 });
    assert.equal(holds(dir, "Receipts"), "8/19");
    delete s.stall.Receipts; s.asked.length = 0;
    s.text.Receipts = "Remade, shorter"; s.etag.Receipts = "2"; s.day.Receipts = day;
    const next = fetchSitting(dir, { ...fast, ask: s.ask });
    if (day === 28) assert.equal((await next).whole, true);
    else await assert.rejects(next, /not of one day: .*Receipts 2026-12-29\. The state remade them.*--remove/);
    assert.deepEqual(s.asked.slice(-5), ["Receipts 0-0", "Receipts 0-3", "Receipts 4-7", "Receipts 8-11", "Receipts 12-14"]);
    assert.equal(text(dir, "Receipts"), "Remade, shorter");
  }
  const s = site(); s.day.D2Totals = 27;
  await assert.rejects(fetchSitting(folder(), { ask: s.ask }), /not of one day/);
  assert.deepEqual(s.asked, FILE_NAMES.map((f) => `${f} 0-0`), "two days show before a file is fetched");
});

test("cc-523 E: a site that fails for a moment costs no byte held; a folder with anything else in it is not fetched into", async () => {
  const s = site(), dir = folder();
  s.stall.Receipts = 8;
  await fetchSitting(dir, { ...fast, ask: s.ask, until: Date.now() + 800 });
  delete s.stall.Receipts; s.down.Receipts = 3; s.asked.length = 0;
  assert.equal((await fetchSitting(dir, { ...fast, ask: s.ask })).whole, true);
  assert.ok(s.asked.every((a) => Number(/ (\d+)-/.exec(a)![1]) >= 8), "nothing before the eighth byte is asked for again");
  const other = folder(); writeFileSync(join(other, "package.json"), "{}"); s.asked.length = 0;
  await assert.rejects(fetchSitting(other, { ask: s.ask }), /holds more than the state's files, and nothing was done: package\.json/);
  assert.deepEqual(s.asked, []);
});

test("cc-523 F: the removal takes the fourteen files and the folder; a fifteenth, a folder or an empty one is refused", async () => {
  const fourteen = () => { const dir = folder(); for (const f of FILE_NAMES) for (const end of ["txt", "headers"]) writeFileSync(join(dir, `${f}.${end}`), "x"); return dir; };
  const dir = fourteen();
  assert.equal(removeFiles(dir).length, 14);
  assert.ok(!existsSync(dir));
  const more = fourteen(); writeFileSync(join(more, "Expenditures.txt"), "x");
  assert.throws(() => removeFiles(more), /nothing was done: Expenditures\.txt/);
  assert.equal(readdirSync(more).length, 15);
  const nested = folder(); mkdirSync(join(nested, "Receipts.txt"));
  assert.throws(() => removeFiles(nested), /nothing was done: Receipts\.txt/);
  assert.throws(() => removeFiles(folder()), /holds none of the state's files/);
  const byFlag = fourteen(), args = parseArgs(["--remove", "--dir", byFlag]);
  assert.ok(!("error" in args) && writesNothing(args));
  await runStateCampaignIl(args, { yields: true });
  assert.ok(!existsSync(byFlag));
});

// ── The plan, from a folder of made-up files ────────────────────────────────

const ANA: rules.Official = { id: "00000000-0000-0000-0000-00000000000a", name: "Ana Example", party: "democrat", district: "1", office: "State Representative", openstates_id: "ocd-person/a" };
const BO: rules.Official = { id: "00000000-0000-0000-0000-00000000000b", name: "Bo Sample", party: "republican", district: "2", office: "State Senator", openstates_id: "ocd-person/b" };

function files(over: Partial<Record<FileName, string[]>> = {}): string {
  const dir = folder();
  const report = (id: number, ni: number, itemized: number) => ({ CommitteeID: 77, FiledDocID: id, IndivContribI: itemized, IndivContribNI: ni, XferInI: 300, XferInNI: 0, LoanRcvI: 0, LoanRcvNI: 0, OtherRctI: 5, OtherRctNI: 0, TotalReceipts: itemized + ni + 305, InKindI: 40, InKindNI: 2, TotalInKind: 42, Archived: "False" });
  const text: Record<FileName, string[]> = {
    Candidates: [
      line("Candidates", { ID: 1, LastName: "Example", FirstName: "Ana", Office: "State Representative", District: "01", PartyAffiliation: "Democratic" }),
      line("Candidates", { ID: 2, LastName: "Sample", FirstName: "Bo", Office: "State Senator", District: "2", PartyAffiliation: "Republican" }),
    ],
    CanElections: [line("CanElections", { ID: 1, CandidateID: 1, ElectionType: "GE", ElectionYear: 2024, WonLost: "Won" }), line("CanElections", { ID: 2, CandidateID: 2, ElectionType: "GE", ElectionYear: 2024, WonLost: "Lost" })],
    CmteCandidateLinks: [line("CmteCandidateLinks", { ID: 1, CommitteeID: 77, CandidateID: 1 }), line("CmteCandidateLinks", { ID: 2, CommitteeID: 88, CandidateID: 1 })],
    Committees: [line("Committees", { ID: 77, TypeOfCommittee: "Candidate", Name: "Friends of Ana Example", Status: "A" }), line("Committees", { ID: 88, TypeOfCommittee: "Political Action", Name: "People for Example", Status: "A" })],
    FiledDocs: [
      line("FiledDocs", { ID: 900, CommitteeID: 77, DocName: "Quarterly", RptPdBegDate: "2025-01-01 00:00:00", RptPdEndDate: "2025-03-31 00:00:00" }),
      line("FiledDocs", { ID: 901, CommitteeID: 77, DocName: "A-1", RptPdBegDate: "", RptPdEndDate: "" }),
    ],
    D2Totals: [line("D2Totals", report(900, 10, 1250.1)), line("D2Totals", { ...report(900, 0, 999999), Archived: "True" })],
    Receipts: [
      receipt({}),
      receipt({ LastOnlyName: "EXAMPLE", FirstName: "PAT", RcvDate: "2025-02-01 00:00:00", Amount: "500" }),
      receipt({ LastOnlyName: "Example", FirstName: "Ana M.", Amount: "500" }),
      receipt({ LastOnlyName: "Some Other Committee", FirstName: "", Amount: "300", D2Part: "2A" }),
      receipt({ LastOnlyName: "A Bank", FirstName: "", Amount: "5", D2Part: "4A" }),
      receipt({ LastOnlyName: "A Printer", FirstName: "", Amount: "40", D2Part: "5A" }),
      receipt({ Amount: "77777", Archived: "True" }),
      receipt({ CommitteeID: 88, Amount: "66666" }),
      receipt({ FiledDocID: 901, LastOnlyName: "Example Works LLC", FirstName: "", RcvDate: "2026-12-20 00:00:00", Amount: "1000" }),
      "1\t2\t3",
    ],
    ...over,
  };
  // CRLF, and no line break at the end of the last, as some of the state's are
  for (const n of FILE_NAMES) writeFileSync(join(dir, `${n}.txt`), Buffer.from([HEADERS[n].replaceAll("|", "\t"), ...text[n]].join("\r\n"), "latin1"));
  return dir;
}

test("A to G: one official's row and donors, the one not matched, and no cell that is not asked for", async () => {
  const plan = await planOf(files(), [ANA, BO], { day: DAY, fileDate: "2026-12-28" });
  const key = { official_id: ANA.id, state: "IL", cycle: 2026 };
  assert.deepEqual(plan.totals, [{
    ...key, committees: [{ id: 77, name: "Friends of Ana Example", status: "A" }],
    state_total_cents: 156510, contributions_cents: 125010, transfers_in_cents: 30000, loans_cents: 0, other_receipts_cents: 500, not_itemized_cents: 1000,
    in_kind_cents: 4000, in_kind_not_itemized_cents: 200, own_gifts_cents: 50000, own_loans_cents: 0, named_donors: 4,
    reports_through: "2025-03-31", notices: 1, notices_cents: 100000, notices_in_kind_cents: 0, itemized_agrees: true, file_date: "2026-12-28",
  }]);
  assert.deepEqual(plan.donors, [
    { ...key, rank: 1, donor: "Example Works LLC", kind: "organization", amount_cents: 100000, gifts: 1 },
    { ...key, rank: 2, donor: "Example, Pat", kind: "person", amount_cents: 75010, gifts: 2 }, // two spellings, the newer gift's shown
    { ...key, rank: 3, donor: "Example, Ana M.", kind: "candidate", amount_cents: 50000, gifts: 1 },
    { ...key, rank: 4, donor: "Some Other Committee", kind: "committee", amount_cents: 30000, gifts: 1 },
  ]);
  assert.deepEqual(plan.unmatched, [{ id: BO.id, name: BO.name, office: BO.office, district: "2", party: "republican", why: "on record for the seat, but on no ballot for its present term", on_record: ["Bo Sample"] }]);
  assert.deepEqual([plan.counts.receipts, plan.counts.malformed, plan.counts.superseded, plan.counts.counted, plan.counts.newest_receipt, plan.counts.notices_inside_a_report], [10, 1, 1, 8, "2026-12-20", 0]);
  assert.doesNotMatch(JSON.stringify(plan), /SECRET/);
});

test("E: a cycle whose itemized rows are not the state's is kept, and marked", async () => {
  const plan = await planOf(files({ Receipts: [receipt({})] }), [ANA], { day: DAY, fileDate: DAY });
  assert.deepEqual(plan.totals.map((t) => [t.itemized_agrees, t.contributions_cents, t.state_total_cents, t.not_itemized_cents]), [[false, 25010, 156510, 1000]]);
});

test("D: a committee two of our officials match is neither's; one tied to two names is nobody's", async () => {
  const twin = { ...ANA, id: "00000000-0000-0000-0000-00000000000c" };
  const both = await planOf(files(), [ANA, twin], { day: DAY, fileDate: DAY });
  assert.equal(both.totals.length, 0);
  assert.deepEqual(both.unmatched.map((u) => u.why), Array(2).fill("their committee is matched to another of our officials too"));
  const tied = await planOf(files({ CmteCandidateLinks: [1, 2].map((c) => line("CmteCandidateLinks", { ID: c, CommitteeID: 77, CandidateID: c })) }), [ANA], { day: DAY, fileDate: DAY });
  assert.deepEqual(tied.unmatched.map((u) => [u.why, u.on_record]), [["a committee tied to two names", ["Friends of Ana Example (77): Ana Example, Bo Sample"]]]);
});

test("cc-523 D: a Sr. donor of an official with no suffix is a person, and neither the gift nor the loan is the official's own", async () => {
  const [last, first] = ["Example, Sr.", "Ana"], plan = await planOf(files({ Receipts: [receipt({ LastOnlyName: last, FirstName: first }), receipt({ LastOnlyName: last, FirstName: first, D2Part: "3A", LoanAmount: "70", Amount: "70" }), receipt({ FirstName: "Ana", Amount: "9" })] }), [ANA], { day: DAY, fileDate: DAY });
  assert.deepEqual(plan.donors.map((d) => [d.donor, d.kind, d.amount_cents]), [["Example, Sr., Ana", "person", 25010], ["Example, Ana", "candidate", 900]]);
  assert.deepEqual(plan.totals.map((t) => [t.own_gifts_cents, t.own_loans_cents, t.loans_cents]), [[900, 0, 7000]]);

  // The state's record of the seat has her as Jr.: her own loan filed Jr. is hers, by the rule and by a reviewed row, and the Sr.'s gift is not.
  const Receipts = [receipt({ LastOnlyName: last, FirstName: first }), receipt({ LastOnlyName: "EXAMPLE JR", FirstName: "ANA", D2Part: "3A", LoanAmount: "70", Amount: "70" })];
  for (const reviewed of [[], [row("ocd-person/a", 77)]]) {
    const jr = await planOf(files({ ...zed({ LastName: "Example, Jr", FirstName: "Ana" }), Receipts }), [ANA], { day: DAY, fileDate: DAY, reviewed });
    assert.deepEqual(jr.totals.map((t) => [t.own_gifts_cents, t.own_loans_cents, t.contributions_cents]), [[0, 7000, 25010]]);
  }
});

// ── cc-523 A, B: a committee a person has reviewed ──────────────────────────

const row = (openstates_id: string, committee: number): Reviewed => ({ openstates_id, official: "Ana Example", committee, candidate: "Zed Example", why: "first name differs", reviewed: "reviewed by a test" });
/** The state's record for House 1 under a first name the rule refuses, with `over` on it. */
const zed = (over: Record<string, string | number> = {}, election: Record<string, string | number> = {}) => ({
  Candidates: [line("Candidates", { ID: 1, LastName: "Example", FirstName: "Zed", Office: "State Representative", District: "01", PartyAffiliation: "Democratic", ...over })],
  CanElections: [line("CanElections", { ID: 1, CandidateID: 1, ElectionType: "GE", ElectionYear: 2024, WonLost: "Won", ...election })],
});
const reviewedPlan = (over: Parameters<typeof files>[0], officials: rules.Official[], ...reviewed: Reviewed[]) => planOf(files(over), officials, { day: DAY, fileDate: DAY, reviewed });

test("B: a reviewed row stands in for the name, and the official has that committee alone", async () => {
  const without = await reviewedPlan(zed(), [ANA]);
  assert.deepEqual(without.unmatched.map((u) => u.why), ["surname agrees, first name does not"]);
  const plan = await reviewedPlan(zed(), [ANA], row("ocd-person/a", 77));
  assert.deepEqual([plan.unmatched, plan.reviewed_not_taken, plan.counts.reviewed, plan.counts.won, plan.counts.with_a_committee], [[], [], 1, 1, 1]);
  assert.deepEqual(plan.totals.map((t) => [t.official_id, t.committees.map((c) => c.id), t.state_total_cents]), [[ANA.id, [77], 156510]]);
  const ballot = await reviewedPlan(zed({}, { ElectionType: "GP", ElectionYear: 2026 }), [ANA], row("ocd-person/a", 77));
  assert.deepEqual([ballot.counts.ballot, ballot.totals.length], [1, 1], "appointed since, and on the seat's next ballot");

  // Two names on two committees, each linked to both people's records: only the reviewed one comes.
  const two = {
    Committees: [77, 99].map((ID) => line("Committees", { ID, TypeOfCommittee: "Candidate", Name: `Committee ${ID}`, Status: "A" })),
    CmteCandidateLinks: [[77, 1], [77, 2], [99, 1], [99, 2]].map(([CommitteeID, CandidateID], i) => line("CmteCandidateLinks", { ID: i, CommitteeID: CommitteeID!, CandidateID: CandidateID! })),
    Receipts: [receipt({}), receipt({ CommitteeID: 99, Amount: "4000" })],
  };
  assert.deepEqual((await reviewedPlan(two, [ANA])).unmatched.map((u) => u.why), ["a committee tied to two names"]);
  const named = await reviewedPlan(two, [ANA], row("ocd-person/a", 77));
  assert.deepEqual(named.totals.map((t) => [t.committees.map((c) => c.id), t.contributions_cents]), [[[77], 25010]]);
});

test("B: a reviewed row whose record no longer fits the seat is not taken, and says what the record is", async () => {
  for (const [what, over] of [
    ["another district", zed({ District: "2" })], ["another office", zed({ Office: "State Senator" })], ["another party", zed({ PartyAffiliation: "Republican" })],
    ["the seat lost", zed({}, { WonLost: "Lost" })], ["an old election", zed({}, { ElectionYear: 2016 })],
  ] as const) {
    const plan = await reviewedPlan(over, [ANA], row("ocd-person/a", 77));
    assert.equal(plan.totals.length, 0, what);
    assert.equal(plan.unmatched.length, 1, what);
    assert.match(plan.reviewed_not_taken[0]!.why, /do not hold State Representative 1 under the official's party: Zed Example, State/, what);
  }
  const gone = await reviewedPlan(zed(), [ANA], row("ocd-person/a", 12345)), pac = await reviewedPlan(zed(), [ANA], row("ocd-person/a", 88));
  for (const p of [gone, pac]) assert.deepEqual([p.totals.length, p.reviewed_not_taken.map((r) => r.why)], [0, ["the state has no candidate committee of this number"]]);
  const byRule = await reviewedPlan({}, [ANA], row("ocd-person/a", 88));
  assert.deepEqual([byRule.totals.length, byRule.counts.reviewed, byRule.reviewed_not_taken.length], [1, 0, 1], "the rule still finds her own committee");
});

test("B: a reviewed committee another of our officials matches is nobody's; an id we do not have harms nothing", async () => {
  const zedToo = { ...ANA, id: "00000000-0000-0000-0000-00000000000c", name: "Zed Example", openstates_id: "ocd-person/c" };
  const both = await reviewedPlan(zed(), [ANA, zedToo], row("ocd-person/a", 77));
  assert.equal(both.totals.length, 0);
  assert.deepEqual(both.unmatched.map((u) => u.why), Array(2).fill("their committee is matched to another of our officials too"));
  assert.deepEqual([both.counts.reviewed, both.reviewed_not_taken.map((r) => r.why)], [0, ["another of our officials matches the committee too"]]);
  const two = await reviewedPlan(zed(), [ANA, { ...zedToo, name: "Yan Example" }], row("ocd-person/a", 77), row("ocd-person/c", 77));
  assert.deepEqual([two.totals.length, two.counts.reviewed], [0, 0], "one committee reviewed for two");
  // The other's match is to a committee tied to two names: the rule gives it to neither, and the review does not either.
  const tied = await reviewedPlan({ CmteCandidateLinks: [1, 2].map((c) => line("CmteCandidateLinks", { ID: c, CommitteeID: 77, CandidateID: c })) }, [ANA, { ...zedToo, name: "Ana B Example" }], row("ocd-person/a", 77));
  assert.equal(tied.totals.length, 0);

  const plain = await reviewedPlan({}, [ANA]), stranger = await reviewedPlan({}, [ANA], row("ocd-person/nobody", 77));
  assert.deepEqual([stranger.totals, stranger.donors], [plain.totals, plain.donors]);
  assert.deepEqual(stranger.reviewed_not_taken, [{ official: "Ana Example", openstates_id: "ocd-person/nobody", committee: 77, why: "no serving official of ours has this id" }]);
});

test("A: the reviewed file's own shape: an OpenStates id and a committee once each, who said so and when", () => {
  assert.equal(REVIEWED.length, 7);
  for (const r of REVIEWED) {
    assert.match(r.openstates_id, /^ocd-person\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, r.official);
    assert.ok(Number.isInteger(r.committee) && r.committee > 0, r.official);
    assert.match(r.reviewed, /^reviewed by \S.*, \d{4}-\d{2}-\d{2}$/, r.official);
    for (const text of [r.official, r.candidate, r.why]) assert.equal(text.trim(), text);
    assert.ok(r.official && r.candidate && r.why, r.official);
  }
  assert.equal(new Set(REVIEWED.map((r) => r.openstates_id)).size, REVIEWED.length);
  assert.equal(new Set(REVIEWED.map((r) => r.committee)).size, REVIEWED.length);
});

test("a file whose columns have changed decides nothing", async () => {
  const dir = files();
  writeFileSync(join(dir, "D2Totals.txt"), HEADERS.D2Totals.replace("TotalReceipts|", "").replaceAll("|", "\t"));
  await assert.rejects(planOf(dir, [ANA], { day: DAY, fileDate: DAY }), /D2Totals\.txt: its columns have changed/);
});

test("cc-541: a file's marks reach the stored names: Casey\\x92s General Store is Casey’s, and a dash is a dash", async () => {
  const marks = String.fromCharCode(...EVERY_BYTE.subarray(0x80, 0xa0)); // files() writes each as its one byte
  const donors = ["Casey\x92s General Store", "Example \x96 Sample", `All ${marks}`];
  const dir = files({ Receipts: donors.map((LastOnlyName, i) => receipt({ LastOnlyName, FirstName: "", Amount: 300 - i })) });
  assert.ok(readFileSync(join(dir, "Receipts.txt")).includes(Buffer.from([0x43, 0x61, 0x73, 0x65, 0x79, 0x92, 0x73])), "the file holds the byte itself");
  const read: string[] = [];
  for await (const l of linesOf(dir, "Receipts")) read.push(l.split("\t")[4]!);
  const want = ["Casey’s General Store", "Example – Sample", `All ${String.fromCharCode(...INDEX_1252)}`];
  assert.deepEqual(read, want);
  assert.notDeepEqual(donors.map((d) => node20(Buffer.from(d, "latin1"))), want, "Node 20's own answer fails this case");
  const plan = await planOf(dir, [ANA], { day: DAY, fileDate: DAY });
  assert.deepEqual(plan.donors.map((d) => d.donor), want);
});

test("cc-541 D: a name that holds a control character is refused, a donor's or a committee's, and the run says whose", async () => {
  const bad = async (over: Parameters<typeof files>[0]) => misread(await planOf(files(over), [ANA], { day: DAY, fileDate: DAY }), [ANA]);
  const giftsOf = (...names: string[]) => ({ Receipts: names.map((LastOnlyName, i) => receipt({ LastOnlyName, FirstName: "", Amount: 300 - i })) });
  assert.deepEqual(await bad(giftsOf("Casey\x92s General Store", "Jos\xe9 \x93Pat\x94 Example", "No\xa0Break")), [], "marks and accents are names");
  // U+0000 to U+001F but the five that are white space (a donor's name closes those up to one space), U+007F, and the five bytes with no mark.
  const controls = [...Array.from({ length: 0x20 }, (_, i) => i).filter((i) => i < 9 || i > 13), 0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d];
  for (const c of controls) assert.deepEqual(await bad(giftsOf(`A${String.fromCharCode(c)}B`)), [`"A\\x${c.toString(16).toUpperCase().padStart(2, "0")}B" (Ana Example)`]);
  assert.deepEqual(await bad({ Committees: [line("Committees", { ID: 77, TypeOfCommittee: "Candidate", Name: "Friends of Ana\x9d", Status: "A" })] }), ['"Friends of Ana\\x9D" (Ana Example)']);
  const read20 = { totals: [], donors: [{ official_id: ANA.id, donor: node20(Buffer.from("Casey\x92s", "latin1")) }] } as unknown as Plan;
  assert.deepEqual(misread(read20, [ANA]), ['"Casey\\x92s" (Ana Example)'], "what Node 20 made of the 32 on prod");
});

// ── F: what a run may do ────────────────────────────────────────────────────

test("F: files cut short, misread, or a match that has come apart are refused", () => {
  const good = { receipts: 6_595_104, malformed: 32, officials: 178, with_a_committee: 171, pairs_since_2012: 924, agree_since_2012: 910 } as Plan["counts"];
  const no = (over: Partial<Plan["counts"]> = {}) => refusal({ ...good, ...over }, 0);
  assert.equal(refusal(good, 32), "32 name(s) to store hold a control character");
  assert.equal(no(), null);
  assert.match(no({ receipts: 5_000_000 })!, /not whole/);
  assert.match(no({ malformed: 7_000 })!, /have not the cells/);
  assert.match(no({ with_a_committee: 159 })!, /159 officials have a committee, under 160 of the 178 seats/);
  assert.equal(no({ officials: 204 }), null, "those who left in January are still in our list, beside the new");
  assert.match(no({ agree_since_2012: 800 })!, /800 of 924/);
});

test("F: an unknown flag is an error, and a day goes with a folder", () => {
  assert.deepEqual(parseArgs(["--", "--allow-prod", "--dir", "d", "--file-date", "2026-12-28", "--dry-run"]), { dir: "d", fileDate: "2026-12-28", dryRun: true, planFile: undefined, fetchMinutes: undefined, remove: false });
  for (const bad of [["--dryrun"], ["--dir"], ["--dir", "--dry-run"], ["--file-date", "2026-12-28"], ["--dir", "d", "--file-date", "yesterday"],
    ["--fetch"], ["--fetch", "0"], ["--fetch", "soon"], ["--fetch", "9000"], ["--fetch", "9", "--dry-run"], ["--fetch", "9", "--plan", "p"], ["--remove"], ["--remove", "--dir", "d", "--fetch", "9"], ["--remove", "--dir", "d", "--dry-run"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
});

test("cc-523 E: --fetch and --remove write nothing, so they take no claim; a plain run does", () => {
  const nothing = (argv: string[]) => { const a = parseArgs(argv); assert.ok(!("error" in a), argv.join(" ")); return writesNothing(a); };
  assert.deepEqual([["--fetch", "9"], ["--fetch", "0.5", "--dir", "d"], ["--remove", "--dir", "d"], ["--dry-run"], ["--dir", "d"], []].map(nothing), [true, true, true, true, false, false]);
});

test("F: the same rows are no change; a changed, a new and a gone one are one each", async () => {
  const { totals, donors } = await planOf(files(), [ANA], { day: DAY, fileDate: DAY });
  const stored = JSON.parse(JSON.stringify({ totals, donors })) as typeof plan, plan = { totals, donors };
  assert.ok(isNothing(changesOf(plan, stored)));
  stored.donors[0]!.gifts = 9; stored.donors[3]!.rank = 5;
  assert.deepEqual(countOf(changesOf(plan, stored)), { totals: { add: 0, change: 0, gone: 0 }, donors: { add: 1, change: 1, gone: 1 } });
  assert.throws(() => changesOf({ totals, donors: [...donors, donors[0]!] }, stored), /two donors rows under one key/);
});

test("A, I: the pipeline names no table but its two, officials with its jurisdiction, and the switch's; its workflow starts by hand alone", () => {
  const src = ["index", "plan", "store", "files", "rules", "reviewed"].map((f) => readFileSync(join(__dirname, `${f}.ts`), "utf8")).join("\n");
  assert.deepEqual([...new Set([...src.matchAll(/\bpublic\.(\w+)/g)].map((m) => m[1]))].sort(), ["jurisdictions", "officials", "pipeline_state", "state_campaign_donors", "state_campaign_totals"]);
  assert.doesNotMatch(src, /\b(INSERT INTO|UPDATE|DELETE FROM) public\./, "every write is by TABLES' names");
  assert.doesNotMatch(src, /new TextDecoder/, "its answer is the Node version's (cc-541)");
  const workflow = readFileSync(join(__dirname, "..", "..", "..", "..", "..", ".github", "workflows", "state-campaign-il.yml"), "utf8").replace(/#.*$/gm, "");
  assert.match(workflow, /^on:\s*\n\s+workflow_dispatch: \{\}\s*\n\s*\npermissions:/m);
  assert.doesNotMatch(workflow, /schedule|cron|upload-artifact|actions\/cache/);
});
