/**
 * Illinois's campaign files (cc-517 F, G): fetched into a folder, and read from
 * one. https://elections.il.gov/campaigndisclosuredatafiles/ is remade each
 * morning, about 14:10Z. Tab-separated, Windows-1252, one header line, no quoting.
 *
 * THE FILES HOLD PEOPLE'S HOME ADDRESSES, jobs and employers. They stay in the
 * folder they were read from, and every reader here goes through `pick` or
 * `parseReceipt`, which step over those cells.
 */

import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Bytes 0x80 to 0x9F of Windows-1252, by the WHATWG index: 27 marks, and the five bytes it gives no mark stay U+0081, U+008D, U+008F, U+0090 and U+009D. */
const MARKS = "€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8DŽ\x8F\x90‘’“”•–—˜™š›œ\x9DžŸ";

/**
 * Windows-1252 bytes as a string, one character a byte, the same on every Node.
 * Not Node's TextDecoder: Node 20, the workflow's, answers 0x80 to 0x9F with control
 * characters, and wrote 32 donors' names so on 2027-01-01 (cc-524, cc-541).
 */
export const decode1252 = (bytes: Buffer): string => bytes.toString("latin1").replace(/[\x80-\x9F]/g, (c) => MARKS[c.charCodeAt(0) - 0x80]!);

/** The file's lines after its header; no CR, no blank line. A header that is not the known one throws. */
export async function* linesOf(dir: string, name: FileName): AsyncGenerator<string> {
  let carry = "", header = true;
  const check = (line: string) => {
    if (line.trimEnd().replaceAll("\t", "|") !== HEADERS[name]) throw new Error(`${name}.txt: its columns have changed, and nothing is decided`);
  };
  for await (const buf of createReadStream(join(dir, `${name}.txt`), { highWaterMark: 1 << 22 })) {
    const parts = (carry + decode1252(buf as Buffer)).split("\n"); // one byte is one character, so a chunk's edge is safe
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

/** What the state said of a file as it sent it, from the `<name>.headers` beside it: this module writes them, and so does `curl -D`. */
function stated(dir: string, name: string): { modified: string | undefined; whole: number | null; etag: string } | null {
  const path = join(dir, `${name}.headers`);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  const last = (header: string) => [...text.matchAll(new RegExp(`^${header}:\\s*(.+?)\\s*$`, "gim"))].at(-1)?.[1];
  return { modified: last("last-modified"), whole: Number(last("content-length")) || null, etag: last("etag") ?? "" };
}

const sizeOf = (dir: string, name: string): number => { const path = join(dir, `${name}.txt`); return existsSync(path) ? statSync(path).size : 0; };

/** A file's bytes in a folder; `whole` is null while the state has not said. */
export interface Held { name: FileName; have: number; whole: number | null }
export const heldIn = (dir: string): Held[] => FILE_NAMES.map((name) => ({ name, have: sizeOf(dir, name), whole: stated(dir, name)?.whole ?? null }));

const n = (x: number) => x.toLocaleString("en-US");

/** A folder whose fetch has not finished throws: a file cut short is a shorter file, and nothing in it says so. */
export function checkWhole(dir: string): void {
  const short = heldIn(dir).filter((h) => h.whole !== null && h.have < h.whole);
  if (short.length) throw new Error(`the files are not whole: ${short.map((h) => `${h.name}.txt has ${n(h.have)} bytes of ${n(h.whole!)}`).join(", ")}. Go on with --fetch <minutes> --dir "${dir}"`);
}

/** Files of two days are two mornings' work: a report could be there without its receipts, so it throws. */
function checkOneDay(days: ReadonlyArray<readonly [FileName, string]>): void {
  if (new Set(days.map((d) => d[1])).size > 1) throw new Error(`the files are not of one day: ${days.map((d) => d.join(" ")).join(", ")}. The state remade them during the fetch: take the folder away with --remove and fetch again`);
}

/** The seven files' one day, from their `.headers`. */
export function fileDay(dir: string): string {
  const days = FILE_NAMES.map((name) => {
    const said = stated(dir, name);
    if (!said) throw new Error(`${name}.headers is not in the folder: give the files' day with --file-date`);
    if (!said.modified) throw new Error(`${name}.headers has no Last-Modified: give the files' day with --file-date`);
    return [name, dayInIllinois(said.modified)] as const;
  });
  checkOneDay(days);
  return days[0]![1];
}

// ── Fetching ────────────────────────────────────────────────────────────────

/** Tries in a row that bring no byte. */
const TRIES = 6;
/**
 * A file is asked for in pieces, this many at once, and written in order, so what
 * the folder has is always the file's beginning. The site gave one client 0.8 MB a
 * second on 2026-12-28, however many connections it opened; on 2026-12-30 it gave
 * each connection 0.15, and six together 1. Six is what a browser opens to a site.
 */
const LINES = 6;
const PIECE = 2_000_000;
/** When no piece comes whole for this long, all are dropped and asked for again. */
const SILENT_MS = 120_000;

export interface FetchOptions {
  ask?: typeof fetch;
  /** The wait after a failed try, times the try's number. */
  waitMs?: number;
  /** The instant to stop at, as Date.now() counts; the bytes held by then stay. */
  until?: number;
  piece?: number;
}

class Remade extends Error {}

/**
 * The state's answer to a Range. The site answers that with plain bytes and the
 * file's full size, and any other request from node with a compressed stream of no
 * stated length. With `etag`, a file remade since throws Remade.
 */
async function askRange(name: string, from: number, to: number, etag: string, ask: typeof fetch, signal: AbortSignal) {
  const headers = { "User-Agent": USER_AGENT, "Accept-Encoding": "identity", Range: `bytes=${from}-${to}`, ...(etag ? { "If-Range": etag } : {}) };
  const res = await ask(`${FILES_URL}/${name}.txt`, { headers, signal });
  if (res.status !== 206) {
    await res.body?.cancel();
    if (etag && (res.status === 200 || res.status === 416)) throw new Remade("the state has remade the file: starting again");
    throw new Error(`HTTP ${res.status}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const [, start, size] = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "") ?? [];
  const said = { modified: res.headers.get("last-modified"), whole: Number(size), etag: res.headers.get("etag") };
  if (!said.whole || !said.modified || !said.etag) throw new Error("the answer has not the file's size, its date or its ETag");
  if (Number(start) !== from || bytes.length !== to - from + 1) throw new Error(`${bytes.length} bytes from ${start}, where ${to - from + 1} from ${from} were asked for`);
  return { bytes, said };
}

/** A file's size, day and ETag, by its first byte: kept in `.headers`, beside a file that has no byte yet. */
async function askSize(dir: string, name: string, ask: typeof fetch, signal: AbortSignal): Promise<void> {
  const { said } = await askRange(name, 0, 0, "", ask, signal);
  writeFileSync(join(dir, `${name}.txt`), ""); // first, so that .headers never stand beside another file's bytes
  writeFileSync(join(dir, `${name}.headers`), `Last-Modified: ${said.modified}\nContent-Length: ${said.whole}\nETag: ${said.etag}\n`);
}

/** The rest of a file from the byte the folder has. Every piece is of the one ETag. */
async function fill(dir: string, name: string, whole: number, etag: string, piece: number, ask: typeof fetch, signal: AbortSignal, heard: () => void): Promise<void> {
  const file = await open(join(dir, `${name}.txt`), "r+");
  try {
    const lines: Array<Promise<Buffer>> = [];
    let at = sizeOf(dir, name), next = at;
    while (at < whole) {
      for (; lines.length < LINES && next < whole; next += piece) {
        const line = askRange(name, next, Math.min(next + piece, whole) - 1, etag, ask, signal).then((a) => { heard(); return a.bytes; });
        line.catch(() => {}); // read when its turn comes
        lines.push(line);
      }
      const bytes = await lines.shift()!, { bytesWritten } = await file.write(bytes, 0, bytes.length, at);
      if (bytesWritten !== bytes.length) throw new Error(`${bytesWritten} of ${bytes.length} bytes were written to disk`);
      at += bytes.length;
    }
  } finally {
    await file.close();
  }
}

/**
 * One file into `dir`; true when it is whole, false when `until` came first. It
 * goes on from the byte the folder has, in this process or a later one. A file the
 * state has remade since (another ETag) starts again; a whole one is not asked for.
 */
export async function fetchFile(dir: string, name: string, { ask = fetch, waitMs = 5_000, until = Infinity, piece = PIECE }: FetchOptions = {}): Promise<boolean> {
  let why = "";
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const have = sizeOf(dir, name), before = stated(dir, name), left = until - Date.now();
    if (before?.whole && have === before.whole) return true;
    if (left <= 0) return false;
    const stop = new AbortController();
    let over = false;
    const bound = left === Infinity ? undefined : setTimeout(() => { over = true; stop.abort(); }, left);
    let silent = setTimeout(() => stop.abort(), SILENT_MS);
    const heard = () => { if (stop.signal.aborted) return; clearTimeout(silent); silent = setTimeout(() => stop.abort(), SILENT_MS); };
    try {
      if (!before?.whole || !before.etag || have > before.whole) await askSize(dir, name, ask, stop.signal);
      const said = stated(dir, name)!;
      await fill(dir, name, said.whole!, said.etag, piece, ask, stop.signal, heard);
      return true;
    } catch (err) {
      if (over) return false;
      if (err instanceof Remade) { writeFileSync(join(dir, `${name}.txt`), ""); unlinkSync(join(dir, `${name}.headers`)); }
      why = err instanceof Error ? err.message : String(err);
      console.warn(`  ${name}.txt, try ${attempt} of ${TRIES}: ${why}`);
      if (sizeOf(dir, name) > have) attempt = 0;
      else if (attempt < TRIES) await new Promise((r) => setTimeout(r, Math.min(waitMs * attempt, Math.max(0, until - Date.now()))));
    } finally {
      clearTimeout(bound);
      stop.abort();
      clearTimeout(silent);
    }
  }
  throw new Error(`${FILES_URL}/${name}.txt was not read whole: ${TRIES} tries brought no byte: ${why}`);
}

const OURS = new Set(FILE_NAMES.flatMap((name) => [`${name}.txt`, `${name}.headers`]));

/** What a folder holds. Anything but the seven files and their `.headers` throws, a folder or a link of one of those names too. */
function onlyOurs(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true }), others = entries.filter((e) => !e.isFile() || !OURS.has(e.name));
  if (others.length) throw new Error(`${dir} holds more than the state's files, and nothing was done: ${others.slice(0, 5).map((e) => e.name).join(", ")}${others.length > 5 ? ` and ${others.length - 5} more` : ""}`);
  return entries.map((e) => e.name);
}

/**
 * One sitting of the fetch, and nothing else: into `dir`, or a new temp folder,
 * until all seven are whole or `until` comes. The next sitting goes on from the
 * bytes the folder has.
 */
export async function fetchSitting(into: string | undefined, opts: FetchOptions = {}): Promise<{ dir: string; whole: boolean }> {
  const dir = into ?? mkdtempSync(join(tmpdir(), "state-campaign-il-")), began = Date.now();
  onlyOurs(dir);
  console.info(`  the state's files go to ${dir}. They hold donors' home addresses: take the folder away with --remove when you are done with it`);
  const before = heldIn(dir).reduce((sum, h) => sum + h.have, 0);
  const sameDay = () => checkOneDay(FILE_NAMES.flatMap((name) => { const m = stated(dir, name)?.modified; return m ? [[name, dayInIllinois(m)] as const] : []; }));
  let whole = true;
  try {
    // Every file's size and day first, so that the count is of the whole and two days show before a gigabyte is fetched.
    for (const name of FILE_NAMES) if (!stated(dir, name)) {
      await askSize(dir, name, opts.ask ?? fetch, AbortSignal.timeout(20_000)).catch((err) => console.warn(`  ${name}.txt: its size is not known yet: ${err instanceof Error ? err.message : String(err)}`));
    }
    sameDay();
    for (const name of FILE_NAMES) {
      whole = await fetchFile(dir, name, opts);
      if (!whole) break;
      sameDay();
    }
  } finally {
    const held = heldIn(dir), seconds = (Date.now() - began) / 1000, got = held.reduce((sum, h) => sum + h.have, 0) - before;
    for (const h of held) console.info(`  ${`${h.name}.txt`.padEnd(23)} ${n(h.have)} of ${h.whole === null ? "a size the state has not said" : n(h.whole)}${h.have === h.whole ? "  whole" : ""}`);
    const left = held.reduce((sum, h) => sum + Math.max(0, (h.whole ?? 0) - h.have), 0);
    console.info(`  this sitting: ${n(got)} bytes in ${Math.round(seconds)} s (${(got / 1e6 / seconds).toFixed(2)} MB a second). Left: ${n(left)} bytes`);
  }
  return { dir, whole };
}

/** The seven files into a new temp folder, in one go: 1.3 GB, 25 minutes or more. */
export const fetchFiles = async (): Promise<string> => (await fetchSitting(undefined)).dir;

/**
 * Deletes the seven files and their `.headers`, then the folder. A folder that
 * holds anything else is refused, and so is one that holds none of them.
 */
export function removeFiles(dir: string): string[] {
  const names = onlyOurs(dir);
  if (!names.length) throw new Error(`${dir} holds none of the state's files, and nothing was done`);
  for (const name of names) unlinkSync(join(dir, name));
  rmdirSync(dir);
  return names;
}
