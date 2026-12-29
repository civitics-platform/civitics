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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dayInIllinois, FILE_NAMES, fetchFile, fileDay, HEADERS, type FileName } from "./files";
import { parseArgs, refusal } from "./index";
import { planOf, type Plan } from "./plan";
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

// ── C: the rules are the script's ───────────────────────────────────────────

const cand = (id: number, last: string, first: string, party: string, ...elections: Array<[string, number, string]>): rules.Candidate =>
  ({ id, last, first, party, office: "State Representative", district: "1", elections: elections.map(([type, year, result]) => ({ type, year, result })) });

test("C: every rule gives what scripts/read-il-campaign-money.mjs gives", async () => {
  const script = await import(pathToFileURL(join(__dirname, "..", "..", "..", "..", "..", "scripts", "read-il-campaign-money.mjs")).href);
  for (const s of ["1005.15", "", "-20.1", "0.1", "174773298.00"]) assert.equal(rules.cents(s), script.cents(s), s);
  for (const d of ["2025-01-01", "2026-12-31", "1999-06-30"]) assert.equal(rules.cycleOf(d), script.cycleOf(d), d);
  for (const l of [receipt({}), receipt({ Archived: "True", D2Part: "3", Amount: "", LoanAmount: "12.34" }), receipt({ FirstName: " ", D2Part: "" }), "1\t2\t3", `${receipt({})}\textra`]) {
    const mine = rules.parseReceipt(l), theirs = script.parseReceipt(l);
    assert.deepEqual(mine && (({ day, ...r }) => ({ ...r, date: day }))(mine), theirs);
  }
  const full = ["Bill Example", "Lisa Example", "Ana Del Example", "Q Example", "Ana Du Example", "Ana Example", "José O'Example Jr.", "Example", "Ana Example Sample", "Ann-Marie Example"];
  const filed = [["Example", "William"], ["Example", "Elizabeth (Lisa)"], ["Del Example", "Ana"], ["DuExample", "Ana"], ["Example Sample", "Ana"], ["Example", "Boris"], ["Sample", "Ana"], ["O'Example", "Jose"], ["", "Ana"], ["Example", ""], ["Example", "Quentin R."]] as const;
  for (const f of full) for (const [last, first] of filed) assert.equal(rules.nameCheck(f, last, first), script.nameCheck(f, last, first), `${f} / ${last}, ${first}`);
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

test("F: a dropped download goes on from its byte, and starts again when the state has remade the file", async () => {
  const text = "0123456789", asked: Array<[string, string | undefined]> = [];
  /** The site, as it answered on 2026-12-28: a Range gets 206 and the full size; an If-Range that no longer holds gets 200. Each answer sends `send` bytes. */
  const server = (answers: Array<{ etag: string; send: number }>) => (async (_url: unknown, init?: RequestInit) => {
    const h = init?.headers as Record<string, string>, from = Number(/^bytes=(\d+)-$/.exec(h["Range"]!)![1]), a = answers.shift()!;
    asked.push([h["Range"]!, h["If-Range"]]);
    assert.equal(h["Accept-Encoding"], "identity");
    if (h["If-Range"] && h["If-Range"] !== a.etag) return new Response(text, { status: 200, headers: { "last-modified": "x" } });
    return new Response(text.slice(from, from + a.send), { status: 206, headers: { "content-range": `bytes ${from}-9/10`, "last-modified": "Mon, 28 Dec 2026 14:15:07 GMT", etag: a.etag } });
  }) as typeof fetch;
  const dir = folder(), got = (n: string) => readFileSync(join(dir, `${n}.txt`), "utf8");
  await fetchFile(dir, "A", server([{ etag: "1", send: 4 }, { etag: "1", send: 6 }]), 0);
  assert.equal(got("A"), text);
  assert.deepEqual(asked.splice(0), [["bytes=0-", undefined], ["bytes=4-", "1"]]);
  await fetchFile(dir, "B", server([{ etag: "1", send: 4 }, { etag: "2", send: 6 }, { etag: "2", send: 10 }]), 0);
  assert.equal(got("B"), text);
  assert.deepEqual(asked.splice(0), [["bytes=0-", undefined], ["bytes=4-", "1"], ["bytes=0-", undefined]]);
  assert.match(readFileSync(join(dir, "A.headers"), "utf8"), /^Last-Modified: Mon, 28 Dec 2026/);
  const down = (async () => new Response("no", { status: 503 })) as typeof fetch;
  await assert.rejects(fetchFile(dir, "C", down, 0), /not read whole after 6 tries: HTTP 503/);
});

// ── The plan, from a folder of made-up files ────────────────────────────────

const ANA: rules.Official = { id: "00000000-0000-0000-0000-00000000000a", name: "Ana Example", party: "democrat", district: "1", office: "State Representative" };
const BO: rules.Official = { id: "00000000-0000-0000-0000-00000000000b", name: "Bo Sample", party: "republican", district: "2", office: "State Senator" };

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

test("a file whose columns have changed decides nothing", async () => {
  const dir = files();
  writeFileSync(join(dir, "D2Totals.txt"), HEADERS.D2Totals.replace("TotalReceipts|", "").replaceAll("|", "\t"));
  await assert.rejects(planOf(dir, [ANA], { day: DAY, fileDate: DAY }), /D2Totals\.txt: its columns have changed/);
});

// ── F: what a run may do ────────────────────────────────────────────────────

test("F: files cut short, misread, or a match that has come apart are refused", () => {
  const good = { receipts: 6_595_104, malformed: 32, officials: 178, with_a_committee: 171, pairs_since_2012: 924, agree_since_2012: 910 } as Plan["counts"];
  assert.equal(refusal(good), null);
  assert.match(refusal({ ...good, receipts: 5_000_000 })!, /not whole/);
  assert.match(refusal({ ...good, malformed: 7_000 })!, /have not the cells/);
  assert.match(refusal({ ...good, with_a_committee: 159 })!, /159 officials have a committee, under 160 of the 178 seats/);
  assert.equal(refusal({ ...good, officials: 204 }), null, "those who left in January are still in our list, beside the new");
  assert.match(refusal({ ...good, agree_since_2012: 800 })!, /800 of 924/);
});

test("F: an unknown flag is an error, and a day goes with a folder", () => {
  assert.deepEqual(parseArgs(["--", "--allow-prod", "--dir", "d", "--file-date", "2026-12-28", "--dry-run"]), { dir: "d", fileDate: "2026-12-28", dryRun: true, planFile: undefined });
  for (const bad of [["--dryrun"], ["--dir"], ["--dir", "--dry-run"], ["--file-date", "2026-12-28"], ["--dir", "d", "--file-date", "yesterday"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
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
  const src = ["index", "plan", "store", "files", "rules"].map((f) => readFileSync(join(__dirname, `${f}.ts`), "utf8")).join("\n");
  assert.deepEqual([...new Set([...src.matchAll(/\bpublic\.(\w+)/g)].map((m) => m[1]))].sort(), ["jurisdictions", "officials", "pipeline_state", "state_campaign_donors", "state_campaign_totals"]);
  assert.doesNotMatch(src, /\b(INSERT INTO|UPDATE|DELETE FROM) public\./, "every write is by TABLES' names");
  const workflow = readFileSync(join(__dirname, "..", "..", "..", "..", "..", ".github", "workflows", "state-campaign-il.yml"), "utf8").replace(/#.*$/gm, "");
  assert.match(workflow, /^on:\s*\n\s+workflow_dispatch: \{\}\s*\n\s*\npermissions:/m);
  assert.doesNotMatch(workflow, /schedule|cron|upload-artifact|actions\/cache/);
});
