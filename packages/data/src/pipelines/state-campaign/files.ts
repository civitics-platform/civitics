/**
 * Illinois's campaign files (cc-517 F, G): fetched into a folder, and read from
 * one. https://elections.il.gov/campaigndisclosuredatafiles/ is remade each
 * morning, about 14:10Z. Tab-separated, Windows-1252, one header line, no quoting.
 *
 * THE FILES HOLD PEOPLE'S HOME ADDRESSES, jobs and employers. They stay in the
 * folder they were read from, and every reader here goes through `pick` or
 * `parseReceipt`, which step over those cells.
 */

import { createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { cents, cycleOf, pick, type Candidate } from "./rules";

export const FILES_URL = "https://elections.il.gov/campaigndisclosuredatafiles";
const USER_AGENT = "state-campaign-reader/1.0";

/** The seven files read, each with the header line this code was written against; the 1 GB one last. */
export const HEADERS = {
  Candidates: "ID|LastName|FirstName|Address1|Address2|City|State|Zip|Office|DistrictType|District|ResidenceCounty|PartyAffiliation|RedactionRequested",
  CanElections: "ID|CandidateID|ElectionType|ElectionYear|IncChallOpen|WonLost|FairCampaign|LimitsOff|LimitsOffReason",
  CmteCandidateLinks: "ID|CommitteeID|CandidateID",
  Committees: "ID|TypeOfCommittee|StateCommittee|StateID|LocalCommittee|LocalID|ReferName|Name|Address1|Address2|Address3|City|State|Zip|Status|StatusDate|CreationDate|CreationAmount|DispFundsReturn|DispFundsPolComm|DispFundsCharity|DispFunds95|DispFundsDescrip|CanSuppOpp|PolicySuppOpp|PartyAffiliation|Purpose",
  D2Totals: "ID|CommitteeID|FiledDocID|BegFundsAvail|IndivContribI|IndivContribNI|XferInI|XferInNI|LoanRcvI|LoanRcvNI|OtherRctI|OtherRctNI|TotalReceipts|InKindI|InKindNI|TotalInKind|XferOutI|XferOutNI|LoanMadeI|LoanMadeNI|ExpendI|ExpendNI|IndependentExpI|IndependentExpNI|TotalExpend|DebtsI|DebtsNI|TotalDebts|TotalInvest|EndFundsAvail|Archived",
  FiledDocs: "ID|CommitteeID|FiledDocType|DocName|Amend|Comment|Pages|ElectionType|ElectionYear|RptPdBegDate|RptPdEndDate|RcvdAt|RcvdDateTime|Source|Provider|SignerLastOnlyName|SignerFirstName|SbmttrLastOnlyName|SbmttrFirstName|SbmttrAddress1|SbmttrAddress2|SbmttrCity|SbmttrState|SbmttrZip|B9SignerLastOnlyName|B9SignerFirstName|Archived|Clarification|RedactionRequested",
  Receipts: "ID|CommitteeID|FiledDocID|ETransID|LastOnlyName|FirstName|RcvDate|Amount|AggregateAmount|LoanAmount|Occupation|Employer|Address1|Address2|City|State|Zip|D2Part|Description|VendorLastOnlyName|VendorFirstName|VendorAddress1|VendorAddress2|VendorCity|VendorState|VendorZip|Archived|Country|RedactionRequested",
} as const;
export type FileName = keyof typeof HEADERS;
export const FILE_NAMES = Object.keys(HEADERS) as FileName[];

const latin = new TextDecoder("windows-1252");

/** The file's lines after its header; no CR, no blank line. A header that is not the known one throws. */
export async function* linesOf(dir: string, name: FileName): AsyncGenerator<string> {
  let carry = "", header = true;
  const check = (line: string) => {
    if (line.trimEnd().replaceAll("\t", "|") !== HEADERS[name]) throw new Error(`${name}.txt: its columns have changed, and nothing is decided`);
  };
  for await (const buf of createReadStream(join(dir, `${name}.txt`), { highWaterMark: 1 << 22 })) {
    const parts = (carry + latin.decode(buf as Buffer)).split("\n"); // one byte is one character, so a chunk's edge is safe
    carry = parts.pop()!;
    for (const p of parts) {
      if (header) { check(p); header = false; continue; }
      const line = p.endsWith("\r") ? p.slice(0, -1) : p;
      if (line) yield line;
    }
  }
  if (header) check(carry);
  else if (carry) yield carry;
}

/** A slice of a line keeps the whole 4 MB chunk it was cut from alive; a kept cell is copied out. */
export const own = (s: string): string => Buffer.from(s, "utf8").toString("utf8");

export interface Committee { id: number; type: string; name: string; status: string }
/** A filed report or notice (Illinois's A-1): the days a report covers. */
export interface Doc { notice: boolean; from: string; to: string }
/** One standing D-2 report's figures, in cents: itemized by part 1–5, and the state's two totals. */
export interface Report { committee: number; doc: number; cycle: number; from: string; to: string; itemized: [number, number, number, number, number]; total: number; inKind: number }

export interface SmallFiles {
  candidates: Map<number, Candidate>;
  committees: Map<number, Committee>;
  /** committee, candidate */
  links: Array<[number, number]>;
  docs: Map<number, Doc>;
}

/** Everything but the receipts and the report totals: about 3 seconds. */
export async function readSmallFiles(dir: string): Promise<SmallFiles> {
  const t: SmallFiles = { candidates: new Map(), committees: new Map(), links: [], docs: new Map() };
  const read = async (name: FileName, want: number[], fn: (c: string[]) => void) => { for await (const l of linesOf(dir, name)) fn(pick(l, want).map((s) => s.trim())); };
  await Promise.all([
    read("Candidates", [0, 1, 2, 8, 10, 12], ([id, last, first, office, district, party]) =>
      t.candidates.set(Number(id), { id: Number(id), last: own(last!), first: own(first!), office: own(office!), district: own(district!), party: own(party!), elections: [] })),
    read("Committees", [0, 1, 7, 14], ([id, type, name, status]) => t.committees.set(Number(id), { id: Number(id), type: own(type!), name: own(name!), status: own(status!) })),
    read("CmteCandidateLinks", [1, 2], ([cm, ca]) => t.links.push([Number(cm), Number(ca)])),
    read("FiledDocs", [0, 3, 9, 10], ([id, kind, from, to]) => t.docs.set(Number(id), { notice: kind === "A-1", from: own(from!.slice(0, 10)), to: own(to!.slice(0, 10)) })),
  ]);
  await read("CanElections", [1, 2, 3, 5], ([ca, type, year, result]) => t.candidates.get(Number(ca))?.elections.push({ type: own(type!), year: Number(year), result: own(result!) }));
  return t;
}

/** The standing reports of the committees asked for. The state marks a replaced one `Archived`. */
export async function readReports(dir: string, committees: ReadonlySet<number>, docs: ReadonlyMap<number, Doc>): Promise<Report[]> {
  const out: Report[] = [];
  for await (const l of linesOf(dir, "D2Totals")) {
    const [cm, doc, i1, i2, i3, i4, total, i5, inKind, archived] = pick(l, [1, 2, 4, 6, 8, 10, 12, 13, 15, 30]) as [string, string, string, string, string, string, string, string, string, string];
    if (!committees.has(Number(cm)) || archived.trim() === "True") continue;
    const { from, to } = docs.get(Number(doc)) ?? { from: "", to: "" };
    out.push({ committee: Number(cm), doc: Number(doc), cycle: to ? cycleOf(to) : 0, from, to, itemized: [cents(i1), cents(i2), cents(i3), cents(i4), cents(i5)], total: cents(total), inKind: cents(inKind) });
  }
  return out;
}

// ── The day the state made them ─────────────────────────────────────────────

const chicago = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });

/** A `Last-Modified` as the day it was in Illinois. */
export function dayInIllinois(lastModified: string): string {
  const at = new Date(lastModified);
  if (Number.isNaN(at.getTime())) throw new Error(`"${lastModified}" is not a date`);
  return chicago.format(at);
}

/**
 * The files' day, from the `<name>.headers` kept beside each (this module writes
 * them, and so does `curl -D`). Seven files of two days are two mornings' work:
 * a report could be there without its receipts, so it throws.
 */
export function fileDay(dir: string): string {
  const days = FILE_NAMES.map((name) => {
    const path = join(dir, `${name}.headers`);
    if (!existsSync(path)) throw new Error(`${name}.headers is not in the folder: give the files' day with --file-date`);
    const last = [...readFileSync(path, "utf8").matchAll(/^last-modified:\s*(.+?)\s*$/gim)].at(-1);
    if (!last) throw new Error(`${name}.headers has no Last-Modified: give the files' day with --file-date`);
    return dayInIllinois(last[1]!);
  });
  if (new Set(days).size > 1) throw new Error(`the files are not of one day: ${FILE_NAMES.map((n, i) => `${n} ${days[i]}`).join(", ")}`);
  return days[0]!;
}

// ── Fetching ────────────────────────────────────────────────────────────────

const TRIES = 6;
/** A connection that sends nothing for this long is dropped and taken up again. */
const SILENT_MS = 120_000;

/**
 * One file into `dir`, whole. It always asks by Range: the site answers that with
 * plain bytes and the file's full size, and any other request from node with a
 * compressed stream of no stated length. A dropped connection goes on from the
 * byte it reached; a file remade meanwhile (another ETag) starts again.
 */
export async function fetchFile(dir: string, name: string, ask: typeof fetch = fetch, waitMs = 5_000): Promise<void> {
  const path = join(dir, `${name}.txt`), url = `${FILES_URL}/${name}.txt`;
  let etag = "", why = "";
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const have = etag ? statSync(path).size : 0;
    const stop = new AbortController();
    let timer = setTimeout(() => stop.abort(), SILENT_MS);
    try {
      const headers = { "User-Agent": USER_AGENT, "Accept-Encoding": "identity", Range: `bytes=${have}-`, ...(have ? { "If-Range": etag } : {}) };
      const res = await ask(url, { headers, signal: stop.signal });
      if (res.status !== 206 || !res.body) {
        etag = "";
        await res.body?.cancel();
        throw new Error(have && res.status === 200 ? "the state has remade the file: starting again" : `HTTP ${res.status}`);
      }
      const whole = Number(/^bytes \d+-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
      const modified = res.headers.get("last-modified");
      if (!whole || !modified) throw new Error("the answer has not the file's size, or not its date");
      const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
      body.on("data", () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), SILENT_MS); });
      const file = createWriteStream(path, { flags: have ? "a" : "w" });
      etag = res.headers.get("etag") ?? "";
      await pipeline(body, file);
      const got = statSync(path).size;
      if (got !== whole) throw new Error(`${got} bytes of ${whole}`);
      writeFileSync(join(dir, `${name}.headers`), `Last-Modified: ${modified}\nContent-Length: ${whole}\n`);
      return;
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
      console.warn(`  ${name}.txt, try ${attempt} of ${TRIES}: ${why}`);
      if (attempt < TRIES) await new Promise((r) => setTimeout(r, waitMs * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`${url} was not read whole after ${TRIES} tries: ${why}`);
}

/**
 * The seven files into a new temp folder: 1.3 GB, about 25 minutes. One after
 * another, because the site gives one client about 0.8 MB a second however many
 * connections it opens (four on 2026-12-28).
 */
export async function fetchFiles(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "state-campaign-il-"));
  console.info(`  the state's files go to ${dir}. They hold donors' home addresses: delete the folder when you are done with it`);
  for (const name of FILE_NAMES) await fetchFile(dir, name);
  return dir;
}
