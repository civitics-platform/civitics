/**
 * Congress bills/proposals + individual member vote records pipeline.
 *
 * Proposals are fetched from the Congress.gov v3 API (which has no /vote endpoint).
 * Individual member vote records are fetched from the official XML feeds:
 *   - House: https://clerk.house.gov/evs/{year}/roll{NNN}.xml
 *   - Senate: https://www.senate.gov/legislative/LIS/roll_call_votes/vote{congress}{session}/vote_{congress}_{session}_{NNNNN}.xml
 *
 * Post-cutover, single-write against public. The shadow schema is gone; votes
 * land directly in public.votes which now keys on (roll_call_id, official_id)
 * and FKs through bill_details.proposal_id.
 *
 * Run standalone:  pnpm --filter @civitics/data data:votes
 */

import {
  createAdminClient,
  currentGoverningBodyMembers,
  rowsOrThrow,
  selectAllKeyset,
  afterKey,
} from "@civitics/db";
import type { Database } from "@civitics/db";
import {
  assertMemberMapFloor,
  buildBioguideMap,
  buildSenatorNameStateMap,
  isShortRoll,
  type MapCollision,
} from "./votes-maps";
import { congressesOfRun, sessionEnded } from "./congress-clock";
import {
  fetchCongressApi,
  fetchText,
  mapLegislationType,
  mapVote,
  sleep,
} from "./members";
import {
  resolveBillsBatch,
  upsertBillProposalsBatch,
  chamberForBillType,
  presentBillDetailIds,
  landBillDetails,
  advanceProposalStatuses,
  emptyAdvance,
  mergeAdvance,
  type BillKeyConflict,
  type BillProposalArgs,
} from "./bills";
import {
  mapBillStatus,
  rollPassageAdvances,
  stampMintStatuses,
  MINT_FLOOR,
} from "./bill-status";
import {
  guardBillDetails,
  writeRollVotes,
  type BillDetailsGuardDeps,
  type InsertFailure,
  type SkippedRoll,
} from "./vote-bill-guard";
import {
  BLOCKED_LIMIT,
  BLOCKED_RETRY_DELAYS_MS,
  looksLikeRoll,
  probeSessionRolls,
  type RollProbeSummary,
} from "./roll-probe";
import {
  closesTail,
  mergeSenateUnstored,
  readSenateUnstored,
  senateSkipSets,
  senateUnstoredLine,
  writeSenateUnstored,
  SENATE_PACE_MS,
} from "./senate-unstored";
import {
  checkRollFile,
  detailUpsertRow,
  houseRollFields,
  newestRoll,
  rollIdentity,
  senateRollFields,
  writeVoteRollRows,
  type DetailSource,
  type DetailUpsert,
  type RollFields,
} from "./vote-roll-row";
import { XMLParser } from "fast-xml-parser";
import {
  loadSenateKey,
  newSenateTally,
  resolveSenateMember,
  senateKeyLine,
  senateKeyMetadata,
  senateUnresolvedLines,
  tallyMember,
  type SenateKeyTally,
} from "./senate-key";
import { startSync, completeSync, failSync } from "../sync-log";
import { selectDirect } from "../../lib/heavy-rebuild";

// ---------------------------------------------------------------------------
// Type aliases
// ---------------------------------------------------------------------------

type ProposalType = Database["public"]["Enums"]["proposal_type"];
type VoteInsert = Database["public"]["Tables"]["votes"]["Insert"];

// ---------------------------------------------------------------------------
// Exported interfaces
// ---------------------------------------------------------------------------

export interface VotesPipelineOptions {
  apiKey: string;
  federalId: string;
  senateGovBodyId: string;
  houseGovBodyId: string;
}

export interface VotesPipelineResult {
  proposalsUpserted: number;
  votesInserted: number;
}

/** One chamber of a {@link CongressRead}. */
export interface ChamberRead {
  /** The newest roll in `votes` when the run ended; null for none, or for a set that could not be read. */
  newest_stored: string | null;
  /** The skip-check's read of the stored rolls failed, so `newest_stored` holds only what this run wrote. */
  stored_unread: boolean;
  /** The newest roll asked for, stored or not; null when none was. */
  newest_asked: string | null;
  /** Requests answered with another roll's file. */
  refused: number;
}

/** FIX-1552: what a run read of one Congress; the sync row's `metadata.congresses`, in the order read. */
export interface CongressRead {
  congress: number;
  bills_listed: number;
  /** Of the four bills lists, how many could not be fetched. */
  bill_lists_failed: number;
  house: ChamberRead;
  senate: ChamberRead;
}

/** What a run reads and writes through. Only a test passes its own (votes-turn.test.ts). */
export interface VotesRunIo {
  now: () => Date;
  db: typeof createAdminClient;
  fetchCongressApi: typeof fetchCongressApi;
  fetchText: typeof fetchText;
  selectDirect: typeof selectDirect;
  loadSenateKey: typeof loadSenateKey;
  sleep: typeof sleep;
  startSync: typeof startSync;
  completeSync: typeof completeSync;
  failSync: typeof failSync;
}

const LIVE_IO: VotesRunIo = {
  now: () => new Date(),
  db: createAdminClient,
  fetchCongressApi, fetchText, selectDirect, loadSenateKey, sleep, startSync, completeSync, failSync,
};

// ---------------------------------------------------------------------------
// Internal types (Congress.gov bill list)
// ---------------------------------------------------------------------------

interface BillListResponse {
  bills: BillSummary[];
  pagination: { count: number; next?: string };
}

interface BillSummary {
  congress: number;
  number: string;
  type: string; // "HR", "S", "HJRES", etc.
  title: string;
  originChamber?: string;
  latestAction?: {
    actionDate?: string;
    text?: string;
  };
  updateDate?: string;
  introducedDate?: string;
  url?: string;
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

function chamberGovBodyId(
  billType: string,
  senateId: string,
  houseId: string
): string {
  const t = billType.toUpperCase();
  if (t === "S" || t === "SJRES" || t === "SRES" || t === "SCONRES" || t === "SAMDT") {
    return senateId;
  }
  return houseId;
}

function congressGovBillUrl(congress: number, type: string, number: string): string {
  const typeMap: Record<string, string> = {
    HR: "house-bill",
    S: "senate-bill",
    HJRES: "house-joint-resolution",
    SJRES: "senate-joint-resolution",
    HRES: "house-resolution",
    SRES: "senate-resolution",
    HCONRES: "house-concurrent-resolution",
    SCONRES: "senate-concurrent-resolution",
    HAMDT: "house-amendment",
    SAMDT: "senate-amendment",
  };
  const path = typeMap[type.toUpperCase()] ?? "other";
  return `https://congress.gov/bill/${congress}th-congress/${path}/${number}`;
}

/**
 * Parse House Clerk legis-num strings.
 *
 * The Clerk uses space-separated format without dots: "H R 29", "H RES 5",
 * "H J RES 2", "H CON RES 5". Older documents may use dotted format:
 * "H.R. 1", "H.RES. 5". We normalize to handle both.
 *
 * Returns null for procedural strings like "QUORUM" or "ELECTION OF SPEAKER"
 * where no bill number is present.
 */
function parseHouseLegisNum(legisNum: string): { type: string; number: string } | null {
  if (!legisNum || !legisNum.trim()) return null;

  const s = legisNum.trim().toUpperCase().replace(/\./g, " ").replace(/\s+/g, " ").trim();

  if (s.startsWith("H J RES ")) {
    const num = s.slice("H J RES ".length).trim();
    return num ? { type: "HJRES", number: num } : null;
  }
  if (s.startsWith("H CON RES ")) {
    const num = s.slice("H CON RES ".length).trim();
    return num ? { type: "HCONRES", number: num } : null;
  }
  if (s.startsWith("H RES ")) {
    const num = s.slice("H RES ".length).trim();
    return num ? { type: "HRES", number: num } : null;
  }
  if (s.startsWith("H R ")) {
    const num = s.slice("H R ".length).trim();
    return num ? { type: "HR", number: num } : null;
  }
  if (s.startsWith("S J RES ")) {
    const num = s.slice("S J RES ".length).trim();
    return num ? { type: "SJRES", number: num } : null;
  }
  if (s.startsWith("S CON RES ")) {
    const num = s.slice("S CON RES ".length).trim();
    return num ? { type: "SCONRES", number: num } : null;
  }
  if (s.startsWith("S RES ")) {
    const num = s.slice("S RES ".length).trim();
    return num ? { type: "SRES", number: num } : null;
  }
  if (/^S \d/.test(s)) {
    const num = s.slice(2).trim();
    return num ? { type: "S", number: num } : null;
  }

  return null;
}

/**
 * Normalize Senate document_type strings to our bill type codes. Returns
 * null for any type the caller should handle separately (e.g. PN for
 * Presidential Nominations) or for genuinely unrecognized strings.
 *
 * The previous fallthrough `return "S"` silently mapped PN votes (and any
 * other novel doc type) into fake "S {N}" bill rows — see FIX-162/164/165.
 */
function normalizeSenateDocType(docType: string): string | null {
  const t = docType.trim().toUpperCase();
  if (t === "S." || t === "S") return "S";
  if (t === "H.R." || t === "H.R") return "HR";
  if (t === "S.RES." || t === "S.RES" || t === "S. RES.") return "SRES";
  if (t === "H.RES." || t === "H.RES" || t === "H. RES.") return "HRES";
  if (t === "S.J.RES." || t === "S.J.RES" || t === "S.J. RES.") return "SJRES";
  if (t === "H.J.RES." || t === "H.J.RES" || t === "H.J. RES.") return "HJRES";
  if (t === "S.CON.RES." || t === "S.CON.RES" || t === "S. CON. RES.") return "SCONRES";
  if (t === "H.CON.RES." || t === "H.CON.RES" || t === "H. CON. RES.") return "HCONRES";
  return null;
}

/** FIX-1261's receipt: what this run minted, by status. */
function countMinted(minted: readonly BillProposalArgs[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of minted) {
    const s = a.status ?? "introduced";
    out[s] = (out[s] ?? 0) + 1;
  }
  return out;
}

/**
 * Parse House action-date like "03-Jan-2025" → "2025-01-03"
 */
function parseHouseDate(dateStr: string): string | null {
  if (!dateStr) return null;
  const match = dateStr.match(/^(\d{1,2})-([A-Za-z]+)-(\d{4})$/);
  if (!match) return null;

  const [, day, mon, year] = match;
  const months: Record<string, string> = {
    jan: "01", feb: "02", mar: "03", apr: "04",
    may: "05", jun: "06", jul: "07", aug: "08",
    sep: "09", oct: "10", nov: "11", dec: "12",
  };
  const mm = months[mon.toLowerCase()];
  if (!mm) return null;
  return `${year}-${mm}-${day.padStart(2, "0")}`;
}

/**
 * Parse Senate vote_date — two formats observed:
 *   "January 9, 2025,  02:54 PM"  (Senate LIS XML)
 *   "01-03-2025"                  (older MM-DD-YYYY format)
 */
function parseSenateDate(dateStr: string): string | null {
  if (!dateStr) return null;

  const longMatch = dateStr.match(/^(\w+)\s+(\d{1,2}),\s+(\d{4})/);
  if (longMatch) {
    const months: Record<string, string> = {
      january: "01", february: "02", march: "03", april: "04",
      may: "05", june: "06", july: "07", august: "08",
      september: "09", october: "10", november: "11", december: "12",
    };
    const mm = months[longMatch[1].toLowerCase()];
    if (mm) return `${longMatch[3]}-${mm}-${longMatch[2].padStart(2, "0")}`;
  }

  const shortMatch = dateStr.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (shortMatch) {
    const [, mm, dd, yyyy] = shortMatch;
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

// ---------------------------------------------------------------------------
// buildOfficialMaps helper
// ---------------------------------------------------------------------------

export interface OfficialMaps {
  /** bioguideId → official UUID (for House members) */
  officialMap: Map<string, string>;
  /** "lastName:stateAbbr" → official UUID: the Senate's fallback (FIX-948, senate-key.ts D2). */
  senatorByNameState: Map<string, string>;
  /** Bioguides two rows claim (the first by id keeps the slot): the Senate key's count. */
  bioguideCollisions?: number;
}

// .in() lists above ~200 ids overflow the Kong/PostgREST URL budget and 400
// out — which supabase-js surfaces as an error the old code logged and
// skipped past, leaving the senator map empty (FIX-545).
const IN_CHUNK = 200;

/** Print a refused map overwrite loudly — see votes-maps.ts for the rationale. */
function reportCollisions(mapLabel: string, collisions: readonly MapCollision[]): void {
  if (collisions.length === 0) return;
  console.warn(
    `  ⚠ FIX-940: ${collisions.length} collision(s) refused on the ${mapLabel} map — ` +
      `two officials rows claim one key. The FIRST id keeps the slot; the second is ` +
      `left unresolved (its votes will surface as unmatched, which is recoverable — ` +
      `a silent overwrite is not).`,
  );
  for (const c of collisions) {
    console.warn(`      key='${c.key}'  kept=${c.kept}  refused=${c.refused}`);
  }
}

/** The member maps every votes writer resolves with: this nightly and the re-read walker (votes-reread.ts). */
export async function buildOfficialMaps(
  db: ReturnType<typeof createAdminClient>,
  senateGovBodyId: string
): Promise<OfficialMaps> {
  // FIX-545: this read was both log-and-continue (a transient error left the
  // bioguide map empty and every House vote unmatched) and unpaginated —
  // officials holds ~28.6k rows (2026-06-09), so the old single .select()
  // silently truncated at PostgREST's 1,000-row cap.
  const allOfficials = await selectAllKeyset<{ id: string; source_ids: unknown }, string>(
    "votes bioguide-map officials preload",
    (after, limit) => afterKey(
      db.from("officials").select("id, source_ids").order("id").limit(limit), "id", after),
    { key: (r) => r.id },
  );
  const bioguide = buildBioguideMap(
    allOfficials.map((o) => ({
      id:         o.id as string,
      source_ids: o.source_ids as Record<string, string> | null,
    })),
  );
  const officialMap = bioguide.map;
  console.info(`  Built bioguide map with ${officialMap.size} entries`);
  reportCollisions("bioguide", bioguide.collisions);

  // FIX-940: the Senate governing body carries ~1.95k `tier='candidate'` rows
  // minted by the FEC cn{yy} stage (FIX-246) alongside the 100 sitting Senators,
  // and the map used to be built from ALL of them. `currentGoverningBodyMembers`
  // applies the is_active + tier='elected' predicate the rest of the platform
  // already agreed for exactly this pollution (see packages/db governing-bodies).
  // The unfiltered count is read first purely so the drop is visible in the run
  // output — a pool that does NOT shrink on a polluted DB means the predicate
  // did not apply, and is worth stopping to look at.
  const { count: rawPoolCount, error: rawPoolErr } = await db
    .from("officials")
    .select("id", { count: "exact", head: true })
    .eq("governing_body_id", senateGovBodyId);
  if (rawPoolErr) {
    console.warn(`  Senate pool pre-count unavailable: ${rawPoolErr.message}`);
  }

  // Still past the 1,000-row cap even after filtering is applied server-side,
  // so the paginated read stays.
  const senators = await selectAllKeyset<
    { id: string; last_name: string | null; jurisdiction_id: string | null }, string
  >(
    "votes senator preload",
    (after, limit) => afterKey(currentGoverningBodyMembers(
      db
        .from("officials")
        .select("id, last_name, jurisdiction_id")
        .eq("governing_body_id", senateGovBodyId),
    )
      .order("id")
      .limit(limit), "id", after),
    { key: (r) => r.id },
  );
  console.info(
    `  Senate pool: ${rawPoolCount ?? "?"} rows in the governing body → ` +
      `${senators.length} current members after the is_active + tier='elected' filter`,
  );
  if (rawPoolCount != null && senators.length >= rawPoolCount && rawPoolCount > 200) {
    console.warn(
      `  ⚠ FIX-940: the current-member filter removed nothing from a ${rawPoolCount}-row ` +
        `Senate pool. Expected ~100 sitting Senators — check that officials.tier is populated.`,
    );
  }

  let senatorByNameState = new Map<string, string>();
  if (senators.length > 0) {
    const jidSet = new Set(senators.map((s) => s.jurisdiction_id).filter(Boolean));
    const jids = Array.from(jidSet) as string[];

    const jMap = new Map<string, string>();
    for (let i = 0; i < jids.length; i += IN_CHUNK) {
      const page = rowsOrThrow(
        await db
          .from("jurisdictions")
          .select("id, short_name")
          .in("id", jids.slice(i, i + IN_CHUNK)),
        "votes senator-jurisdictions preload",
      );
      for (const j of page) jMap.set(j.id as string, (j.short_name as string | null) ?? "");
    }

    const built = buildSenatorNameStateMap(
      senators.map((s) => ({
        id:        s.id as string,
        last_name: (s.last_name as string | null) ?? null,
        state:     s.jurisdiction_id ? (jMap.get(s.jurisdiction_id as string) ?? null) : null,
      })),
    );
    senatorByNameState = built.map;
    console.info(`  Built senator name:state map with ${senatorByNameState.size} entries`);
    reportCollisions("senator name:state", built.collisions);
  }

  return { officialMap, senatorByNameState, bioguideCollisions: bioguide.collisions.length };
}

// ---------------------------------------------------------------------------
// XML parser instance (shared)
// ---------------------------------------------------------------------------

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  isArray: (name) => ["recorded-vote", "member"].includes(name),
});

/** FIX-1552: the refused roll files named on the sync row; `count` holds the rest. */
const REFUSED_FILES_KEPT = 25;

const SENATE_ROLL_ROOT = "roll_call_vote";
const HOUSE_ROLL_ROOT = "rollcall-vote";

/**
 * A body the parser should never see: no root element, or XML that throws.
 * FIX-1324 — fast-xml-parser throws `TypeError … 'tagName'` on senate.gov's
 * HTML page (an inline-script `<` before an unclosed quote), so the guard runs
 * before the parse, and the parse cannot throw past it.
 */
function parseRollRoot(xmlText: string, rootTag: string): Record<string, unknown> | null {
  if (!looksLikeRoll(xmlText, rootTag)) return null;
  try {
    const root = xmlParser.parse(xmlText)?.[rootTag];
    return root && typeof root === "object" ? (root as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A Senate LIS roll's `<roll_call_vote>` root, or null when the body is not one. */
export function parseSenateRoll(xmlText: string): Record<string, unknown> | null {
  return parseRollRoot(xmlText, SENATE_ROLL_ROOT);
}

/**
 * FIX-1430 — a parsed element's text. The shared parser keeps attributes, so
 * an element that carries one parses to `{"#text": …, "@_…": …}` rather than a
 * string: LIS's live pair is `<vote_cast crp=" " pair="S375">Present, Giving
 * Live Pair</vote_cast>`, and `String()` of that node is `[object Object]`. A
 * string stays itself, a number is stringified, an object gives its `#text`,
 * anything else gives "".
 */
export function xmlText(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (node && typeof node === "object" && "#text" in node) return xmlText((node as Record<string, unknown>)["#text"]);
  return "";
}

/** A Senate roll's `<members><member>` list (one member parses as an object, not an array). */
export function senateMemberList(root: Record<string, unknown>): unknown[] {
  const container = root["members"] as Record<string, unknown> | null;
  const raw = container?.["member"];
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

/**
 * The fields the Senate writer keys on, each read by its text. `livePairWith`
 * is a live pair's partner, `<vote_cast pair="S375">`: the LIS member id of
 * the absent senator the pair is given to, or null. `lisMemberId` is the
 * member's own `<lis_member_id>` (cc-359: the vote-rolls walker's key), and
 * `memberFull` the `<member_full>` the file prints ("Baldwin (D-WI)").
 */
export function senateMemberFields(m: unknown): {
  lastName: string;
  state: string;
  cast: string;
  livePairWith: string | null;
  lisMemberId: string | null;
  memberFull: string;
} {
  const mObj = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
  const castNode = mObj["vote_cast"];
  const pair = castNode && typeof castNode === "object"
    ? xmlText((castNode as Record<string, unknown>)["@_pair"]).trim()
    : "";
  const lis = xmlText(mObj["lis_member_id"]).trim();
  return {
    lastName: xmlText(mObj["last_name"]).trim(),
    state: xmlText(mObj["state"]).trim().toUpperCase(),
    cast: xmlText(castNode),
    livePairWith: pair || null,
    lisMemberId: lis || null,
    memberFull: xmlText(mObj["member_full"]).trim(),
  };
}

/** A House Clerk roll's metadata and vote data, or null when the body is not one. */
export function parseHouseRoll(
  xmlText: string,
): { meta: Record<string, unknown>; voteData: Record<string, unknown> } | null {
  const root = parseRollRoot(xmlText, HOUSE_ROLL_ROOT);
  const meta = root?.["vote-metadata"];
  const voteData = root?.["vote-data"];
  if (!meta || typeof meta !== "object" || !voteData || typeof voteData !== "object") return null;
  return { meta: meta as Record<string, unknown>, voteData: voteData as Record<string, unknown> };
}

/**
 * FIX-1260 — the result a Senate LIS roll carries. The XML has `<vote_result>`
 * ("Bill Passed", "Cloture Motion Agreed to") and `<vote_result_text>` (the
 * same with the tally); it has no `<result>`, which is what this read until
 * FIX-1260 — so every stored Senate roll has vote_result ''. `<result>` stays as
 * a fallback, in case the feed ever grows the old name.
 */
export function senateRollResult(root: Record<string, unknown>): { resultStr: string; resultText: string } {
  const text = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
  return {
    resultStr: text(root["vote_result"] ?? root["result"]),
    resultText: text(root["vote_result_text"]),
  };
}

/**
 * A Senate vote row's `metadata`. FIX-1408 adds `amendment_number` only when
 * the roll names one, so every other roll's metadata is byte-identical to what
 * it was. Nothing else rides per row (~100 rows a roll): the purpose and the
 * title stay at `source_url`. FIX-1430 adds `live_pair_with` to the one row
 * whose cast gives a live pair, the partner's LIS member id.
 */
export function senateVoteMetadata(
  roll: {
    resultStr: string;
    resultText: string;
    amendmentNumber: string | null;
  },
  livePairWith: string | null = null,
): { vote_result: string; vote_result_text?: string; amendment_number?: string; live_pair_with?: string } {
  return {
    vote_result: roll.resultStr,
    ...(roll.resultText ? { vote_result_text: roll.resultText } : {}),
    ...(roll.amendmentNumber ? { amendment_number: roll.amendmentNumber } : {}),
    ...(livePairWith ? { live_pair_with: livePairWith } : {}),
  };
}

/** What a Senate roll's mint args need beyond the roll itself. */
export interface SenateBillRefContext {
  congress: number;
  /** parseSenateDate() of the roll's `<vote_date>`. */
  votedAt: string | null;
  federalId: string;
  senateGovBodyId: string;
  houseGovBodyId: string;
}

export interface SenateBillRef {
  /** `119-HR-4`, `119-PN-1129`, … or null: the roll names no proposal the parser can read. */
  billKey: string | null;
  /** The proposal to mint when billKey is novel; null exactly when billKey is. */
  args: BillProposalArgs | null;
  /** `<amendment><amendment_number>` as the Senate wrote it ("S.Amdt. 454"), or null when empty. */
  amendmentNumber: string | null;
  /** Lines for the run log: a document type or an amendment target the parser cannot read. */
  warnings: string[];
}

/** A Senate measure (S., H.R., S.Con.Res., …) by its LIS type string and number, or null for a type normalizeSenateDocType() does not know. */
function senateMeasureRef(
  rawType: string,
  number: string,
  ctx: SenateBillRefContext,
): { billKey: string; args: BillProposalArgs } | null {
  const billType = normalizeSenateDocType(rawType);
  if (!billType) return null;
  const billKey = `${ctx.congress}-${billType}-${number}`;
  const introducedIso = ctx.votedAt ? new Date(ctx.votedAt).toISOString() : null;
  return {
    billKey,
    args: {
      billKey,
      title:           `${billType} ${number}`,
      billNumber:      `${billType} ${number}`,
      billType,
      chamber:         chamberForBillType(billType),
      type:            mapLegislationType(billType) as ProposalType,
      status:          MINT_FLOOR, // FIX-1261: stamped at flush
      jurisdictionId:  ctx.federalId,
      governingBodyId: chamberGovBodyId(billType, ctx.senateGovBodyId, ctx.houseGovBodyId),
      congressGovUrl:  congressGovBillUrl(ctx.congress, billType, number),
      introducedAt:    introducedIso,
      lastActionAt:    introducedIso,
      congressNumber:  ctx.congress,
      session:         String(ctx.congress),
    },
  };
}

/**
 * The proposal a Senate LIS roll is stored against, and the args to mint it
 * with when it is novel — Step 4's bill-reference block, lifted out so it can
 * be tested on the fixtures. Pure: the caller logs `warnings` and keeps the
 * first roll's args for a key.
 *
 * `<document>` first (a measure, or a PN); when it yields no key, the
 * amendment's target (FIX-1408). Neither readable → billKey null, and the
 * writer records the roll `no_proposal_reference`. `amendmentNumber` is read
 * whichever route found the key.
 */
export function senateBillRef(
  root: Record<string, unknown>,
  rollCallId: string,
  ctx: SenateBillRefContext,
): SenateBillRef {
  const warnings: string[] = [];
  let ref: { billKey: string; args: BillProposalArgs } | null = null;

  const docBlock = root["document"] as Record<string, unknown> | null;
  if (docBlock) {
    const rawDocType = String(docBlock["document_type"] ?? "");
    const docNumber  = String(docBlock["document_number"] ?? "");
    if (rawDocType && docNumber) {
      // Presidential Nominations (cabinet, judicial, ambassador
      // confirmations) — the XML's <document_title> is the nominee
      // string; route them as type='appointment' with a PN identifier
      // so they don't end up as fake "S {N}" bills.
      if (rawDocType.trim().toUpperCase() === "PN") {
        const documentTitle = String(docBlock["document_title"] ?? "").trim();
        const introducedIso = ctx.votedAt ? new Date(ctx.votedAt).toISOString() : null;
        const billKey = `${ctx.congress}-PN-${docNumber}`;
        ref = {
          billKey,
          args: {
            billKey,
            title:           (documentTitle || `Presidential Nomination ${docNumber}`).slice(0, 500),
            billNumber:      `PN ${docNumber}`,
            billType:        "PN",
            chamber:         "senate",
            type:            "appointment" as ProposalType,
            status:          MINT_FLOOR, // FIX-1261: stamped at flush
            jurisdictionId:  ctx.federalId,
            governingBodyId: ctx.senateGovBodyId,
            congressGovUrl:  `https://www.congress.gov/nomination/${ctx.congress}th-congress/${docNumber}`,
            introducedAt:    introducedIso,
            lastActionAt:    introducedIso,
            congressNumber:  ctx.congress,
            session:         String(ctx.congress),
          },
        };
      } else {
        ref = senateMeasureRef(rawDocType, docNumber, ctx);
        if (!ref) warnings.push(`    ${rollCallId}: unrecognized Senate document_type '${rawDocType}', skipping bill ref`);
      }
    }
  }

  // FIX-1408: an amendment roll's <document> is `S.Amdt.` with an EMPTY
  // number (roll 119-1-62), so it yields no key; the bill the amendment
  // amends is <amendment><amendment_to_document_number> ("S.Con.Res. 7"). The
  // roll is stored against that bill, as the House's amendment rolls are.
  const amdtBlock = root["amendment"] && typeof root["amendment"] === "object"
    ? (root["amendment"] as Record<string, unknown>)
    : null;
  const amdtText = (k: string) => String(amdtBlock?.[k] ?? "").trim();
  if (!ref) {
    const target = amdtText("amendment_to_document_number");
    // One trailing integer; everything before it is the type.
    const m = /^(.*?)\s*(\d+)$/.exec(target);
    ref = m ? senateMeasureRef(m[1]!, m[2]!, ctx) : null;
    if (!ref) warnings.push(`    ${rollCallId}: unrecognized amendment target '${target}', skipping bill ref`);
  }

  return {
    billKey: ref?.billKey ?? null,
    args: ref?.args ?? null,
    amendmentNumber: amdtText("amendment_number") || null,
    warnings,
  };
}

/**
 * FIX-1448 (cc-331 D3) — a roll's vote_rolls row from the XML already parsed:
 * no new request. A roll whose row cannot be built gets none and is counted;
 * the walker (vote-rolls.ts) seeds and fills it later.
 */
export function buildRollRow(
  rollCallId: string,
  url: string,
  source: DetailSource,
  read: () => RollFields,
  at: string = new Date().toISOString(),
): DetailUpsert | null {
  try {
    const id = rollIdentity(rollCallId);
    if (!id) return null;
    return detailUpsertRow({ ...id, source_url: url }, source, at, read());
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

export async function runVotesPipeline(
  options: VotesPipelineOptions,
  io: VotesRunIo = LIVE_IO,
): Promise<VotesPipelineResult> {
  const { apiKey, federalId, senateGovBodyId, houseGovBodyId } = options;

  // FIX-1552: the clock is read here and nowhere else in the run, so a run
  // that crosses the turn reads one list to its end.
  const startedAt = io.now();
  const toRead = congressesOfRun(startedAt);

  console.info(`Starting Congress bills + XML member votes pipeline (Congress ${toRead.map((c) => c.congress).join(", then ")})...`);
  const logId = await io.startSync("congress_votes");

  const db = io.db();

  let proposalsUpserted = 0;
  let votesInserted = 0;
  // FIX-1238 — rolls not written because their bill has no bill_details row,
  // and rolls whose insert failed for any other reason. Both are rows_failed.
  const skippedRolls: SkippedRoll[] = [];
  const insertFailures: InsertFailure[] = [];
  // FIX-1256 — bill keys not bound to exactly one proposal (a key-holder that
  // carries a different ref, or a key taken mid-write). Also rows_failed.
  const billKeyConflicts: BillKeyConflict[] = [];
  // FIX-1257 — every status this run moved (Step 1's sync evidence and the
  // vote path's passage rolls) and every pair the rule held.
  const statusResult = emptyAdvance();
  // FIX-1552 — roll files that were not the roll asked for (never stored), and
  // files stored though they lack a field that says which roll they are.
  const refusedFiles: Array<{ asked: string; file: string }> = [];
  let uncheckedFiles = 0;
  const congressesRead: CongressRead[] = [];
  // FIX-1448 — every roll whose votes landed, for its vote_rolls row.
  const rollRowsLanded: Array<{ rollCallId: string; rollRow: DetailUpsert | null }> = [];
  // FIX-1467 — rolls not stored because too few of their recorded votes resolve.
  const shortRolls: string[] = [];
  let houseUnmatched = 0;
  let senateUnmatched = 0;
  // FIX-1261 — every bill the vote path minted this run (both chambers).
  const mintedArgs: BillProposalArgs[] = [];

  const billDetailsDeps: BillDetailsGuardDeps = {
    presentIds: (ids) => presentBillDetailIds(db, ids),
    land: (id, args) => landBillDetails(db, id, args),
    log: (line) => console.info(line),
  };

  try {

  // -------------------------------------------------------------------------
  // Step 0: Build official lookup maps (needed for XML vote feeds). FIX-1467:
  // first, so a map under its floor throws before this run writes anything.
  // -------------------------------------------------------------------------

  const { officialMap, senatorByNameState, bioguideCollisions } = await buildOfficialMaps(db, senateGovBodyId);
  assertMemberMapFloor({ house: officialMap.size, senate: senatorByNameState.size });
  // FIX-948 (cc-367): the Senate key — two GETs under one 60 s bound, started
  // now so they run beside the bills and the House, awaited before the Senate
  // write. It never throws: a failed GET or a key under its floor is a run on
  // the name map, and the sync row says so.
  const senateKeyRun = io.loadSenateKey({ map: officialMap, collisions: bioguideCollisions ?? 0 });
  let runTally: SenateKeyTally | null = null;

  // FIX-1552: Steps 1 to 4 once a Congress, the new one first (senate.gov
  // serves a few dozen GETs a night). Its number is in every URL, key, id and
  // record below. The maps and the Senate key above are the run's. The body is
  // not indented, like the try's around it.
  for (const { congress, sessions, refuseShort } of toRead) {
  // FIX-1467: refuse a roll too few of whose recorded votes resolve.
  const short = refuseShort ? isShortRoll : undefined;
  console.info(`\n=== Congress ${congress} ===`);
  let billsListed = 0;
  let billListsFailed = 0;
  const houseProbes: RollProbeSummary[] = [];
  let houseUnread = false;
  let senateUnread = false;

  // -------------------------------------------------------------------------
  // Step 1: Sync bills from Congress.gov API
  //
  // Must run BEFORE XML vote feeds so bill_details rows with proper titles
  // exist when votes are inserted (votes.bill_proposal_id FKs to
  // bill_details.proposal_id).
  // -------------------------------------------------------------------------

  console.info("\n--- Step 1: Syncing bills from Congress.gov API ---");

  const billTypes = [
    { type: "hr",    label: "House bills" },
    { type: "s",     label: "Senate bills" },
    { type: "hjres", label: "House joint resolutions" },
    { type: "sjres", label: "Senate joint resolutions" },
  ] as const;

  for (const { type, label } of billTypes) {
    console.info(`\n  Fetching recent ${label}...`);

    let bills: BillSummary[] = [];

    try {
      const listData = await io.fetchCongressApi<BillListResponse>(
        `bill/${congress}/${type}?sort=updateDate+desc&limit=50`,
        apiKey
      );
      bills = listData.bills ?? [];
      billsListed += bills.length;
      console.info(`  Got ${bills.length} ${label}`);
    } catch (err) {
      billListsFailed++;
      console.error(`  Error fetching ${label}:`, err);
      continue;
    }

    const batchArgs = bills.map((bill) => {
      const billKey = `${bill.congress}-${bill.type}-${bill.number}`;
      const billNumber = `${bill.type} ${bill.number}`;
      const title = (bill.title ?? billNumber).slice(0, 500);
      return {
        billKey,
        title,
        billNumber,
        billType: bill.type,
        chamber: chamberForBillType(bill.type),
        type: mapLegislationType(bill.type) as ProposalType,
        // FIX-1257: null for a stage-less action — Step 3 then leaves the
        // stored status alone, and only ever advances it. FIX-1262: with the
        // origin chamber, "Received in the Senate" / "Held at the desk" prove
        // the origin chamber passed it.
        status: mapBillStatus(bill.latestAction?.text, chamberForBillType(bill.type)),
        jurisdictionId: federalId,
        governingBodyId: chamberGovBodyId(bill.type, senateGovBodyId, houseGovBodyId),
        congressGovUrl: congressGovBillUrl(bill.congress, bill.type, bill.number),
        introducedAt: bill.introducedDate
          ? new Date(bill.introducedDate).toISOString()
          : null,
        lastActionAt: bill.latestAction?.actionDate
          ? new Date(bill.latestAction.actionDate).toISOString()
          : null,
        latestActionText: bill.latestAction?.text,
        congressNumber: congress,
        session: String(congress),
      };
    });

    try {
      const batchResult = await upsertBillProposalsBatch(db, batchArgs);
      proposalsUpserted += batchResult.upserted;
      billKeyConflicts.push(...batchResult.keyConflicts);
      mergeAdvance(statusResult, batchResult.status);
      if (batchResult.failed > 0) {
        console.warn(`  ${batchResult.failed} ${label} failed in batch`);
      }
    } catch (err) {
      console.error(`  Unexpected error processing ${label} batch:`, err);
    }

    console.info(`  Proposals upserted so far: ${proposalsUpserted}`);
  }

  // -------------------------------------------------------------------------
  // Step 3: House Clerk XML vote feeds — two-pass to batch bill resolution.
  // The Clerk's files are addressed by the session's year, the Senate's by
  // {congress}{session}; `sessions` holds the ones that have begun.
  // -------------------------------------------------------------------------

  console.info("\n--- Step 3: Fetching House Clerk XML votes ---");

  interface HouseRollItem {
    rollCallId:    string;
    url:           string;
    session:       number;
    billKey:       string | null;
    votedAt:       string | null;
    voteQuestion:  string;
    resultStr:     string;
    legisNum:      string;
    recordedVotes: unknown[];
    /** FIX-1448: the roll's vote_rolls row, or null when it could not be built. */
    rollRow:       DetailUpsert | null;
  }
  const houseRollBuffer: HouseRollItem[] = [];
  const houseBillArgs = new Map<string, BillProposalArgs>();

  // Bulk-load every distinct House roll_call_id we already have for this
  // Congress so the skip-check is a Set lookup instead of one round trip per
  // roll. FIX-463: a single `SELECT DISTINCT roll_call_id … LIKE $1` over a
  // direct pg.Client (selectDirect) — votes has one row per (roll × official),
  // so the old per-pattern OFFSET pagination over the full ~150k-row match set
  // (1000-row pages) re-scanned from the start each page (O(n²)) and tripped
  // the prod ~8s role statement_timeout. DISTINCT returns ~1-2k rows in one
  // ~200ms pass with no 1000-row cap and no OFFSET re-scan.
  const houseExistingIds = new Set<string>();
  {
    const houseYears = sessions.map((s) => `${s.year}-house-%`);
    for (const pattern of houseYears) {
      try {
        const rows = await io.selectDirect<{ roll_call_id: string | null }>(
          "SELECT DISTINCT roll_call_id FROM votes WHERE roll_call_id LIKE $1",
          [pattern],
        );
        for (const row of rows) {
          if (row.roll_call_id) houseExistingIds.add(row.roll_call_id);
        }
      } catch (err) {
        houseUnread = true;
        console.warn(`  House skip-check load error (${pattern}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.info(`  Pre-loaded ${houseExistingIds.size} existing House roll IDs`);
  }

  // Pass 1: fetch + parse XML for all novel rolls; buffer bill args + vote data.
  // FIX-1324: probeSessionRolls() walks the session and stops 3 misses past its
  // last roll — the clerk answers a missing roll 200, never 404.
  for (const { session, year } of sessions) {
    console.info(`\n  House session ${session} (${year}) — collecting rolls...`);

    const summary = await probeSessionRolls({
      label: `House session ${session} (${year})`,
      rootTag: HOUSE_ROLL_ROOT,
      rollCallIdFor: (rollNum) => `${year}-house-${String(rollNum).padStart(3, "0")}`,
      urlFor: (rollNum) => `https://clerk.house.gov/evs/${year}/roll${String(rollNum).padStart(3, "0")}.xml`,
      stored: houseExistingIds,
      fetchText: io.fetchText,
      parse: parseHouseRoll,
      check: ({ meta }, rollCallId) => checkRollFile(rollCallId, meta),
      log: (line) => console.info(line),
    }, ({ rollNum, rollCallId, url, parsed: { meta, voteData } }) => {
      try {
        const legisNum     = String(meta["legis-num"] ?? "");
        const billRef      = parseHouseLegisNum(legisNum);
        const actionDateStr = meta["action-date"] ?? "";
        const votedAt      = parseHouseDate(String(actionDateStr));
        const resultStr    = String(meta["vote-result"] ?? "");
        const voteQuestion = String(meta["vote-question"] ?? "");

        const recordedVotes: unknown[] = Array.isArray(voteData["recorded-vote"])
          ? voteData["recorded-vote"]
          : voteData["recorded-vote"]
            ? [voteData["recorded-vote"]]
            : [];

        let billKey: string | null = null;
        if (billRef) {
          billKey = `${congress}-${billRef.type}-${billRef.number}`;
          if (!houseBillArgs.has(billKey)) {
            const govBodyId      = chamberGovBodyId(billRef.type, senateGovBodyId, houseGovBodyId);
            const congressGovUrl = congressGovBillUrl(congress, billRef.type, billRef.number);
            const introducedIso  = votedAt ? new Date(votedAt).toISOString() : null;
            houseBillArgs.set(billKey, {
              billKey,
              title:           `${billRef.type} ${billRef.number}`,
              billNumber:      `${billRef.type} ${billRef.number}`,
              billType:        billRef.type,
              chamber:         chamberForBillType(billRef.type),
              type:            mapLegislationType(billRef.type) as ProposalType,
              // FIX-1261: a placeholder — stampMintStatuses() decides it at
              // flush, over every roll this run buffered for the bill.
              status:          MINT_FLOOR,
              jurisdictionId:  federalId,
              governingBodyId: govBodyId,
              congressGovUrl,
              introducedAt:    introducedIso,
              lastActionAt:    introducedIso,
              congressNumber:  congress,
              session:         String(congress),
            });
          }
        }

        const rollRow = buildRollRow(rollCallId, url, "clerk_xml", () => houseRollFields(meta));
        houseRollBuffer.push({ rollCallId, url, session, billKey, votedAt, voteQuestion, resultStr, legisNum, recordedVotes, rollRow });
      } catch (err) {
        console.error(`    House roll ${rollNum} (session ${session}): unexpected error —`, err);
      }
    });
    houseProbes.push(summary);
    refusedFiles.push(...summary.refused);
    uncheckedFiles += summary.unchecked;
  }

  stampMintStatuses(houseBillArgs, houseRollBuffer);

  // Batch resolve: one bulk lookup + one bulk insert for novel bills
  console.info(`\n  Resolving ${houseBillArgs.size} unique House bills in batch...`);
  const houseBillKeyToId = await resolveBillsBatch(db, houseBillArgs, billKeyConflicts, mintedArgs);
  proposalsUpserted += [...houseBillKeyToId.values()].filter((v) => v !== null).length;

  // FIX-1238: every roll about to be written must reference a proposal that
  // HAS a bill_details row (the FK target). One batched read; one targeted
  // landing per absent bill; whatever is still absent is skipped below.
  const houseAbsent = await guardBillDetails(
    houseRollBuffer.filter((r) => r.votedAt).map((r) => r.billKey),
    houseBillKeyToId,
    houseBillArgs,
    billDetailsDeps,
  );

  // Pass 2: write vote records using the resolved proposalId map
  console.info("  Writing House vote records...");
  const houseWrite = await writeRollVotes<HouseRollItem, VoteInsert>(houseRollBuffer, {
    proposalIdFor: (billKey) => (billKey ? (houseBillKeyToId.get(billKey) ?? null) : null),
    absent: houseAbsent,
    build: (roll, proposalId, votedAtIso) => {
      const voteRecords: VoteInsert[] = [];
      for (const rv of roll.recordedVotes) {
        const rvObj      = rv as Record<string, unknown>;
        const legislator = rvObj["legislator"] as Record<string, unknown> | null;
        const voteText   = String(rvObj["vote"] ?? "");
        if (!legislator) continue;
        const bioguide   = String(legislator["@_name-id"] ?? "");
        if (!bioguide) continue;
        const officialId = officialMap.get(bioguide);
        if (!officialId) { houseUnmatched++; continue; }
        voteRecords.push({
          official_id:      officialId,
          bill_proposal_id: proposalId,
          vote:             mapVote(voteText),
          chamber:          "House",
          roll_call_id:     roll.rollCallId,
          session:          String(roll.session),
          voted_at:         votedAtIso,
          vote_question:    roll.voteQuestion,
          source_url:       roll.url,
          metadata:         { vote_result: roll.resultStr, legis_num: roll.legisNum },
        });
      }
      return voteRecords;
    },
    insert: async (records) => await db.from("votes").insert(records),
    log: (line) => console.info(line),
    recorded: (roll) => roll.recordedVotes.length,
    short,
  });
  votesInserted += houseWrite.inserted;
  skippedRolls.push(...houseWrite.skipped);
  insertFailures.push(...houseWrite.insertFailures);

  // FIX-1257: a passage roll that passed is primary evidence the bill passed
  // this chamber — advance the bill (holder or novel) to passed_chamber. The
  // mint (FIX-1261) already read the question for a novel bill; this pass is
  // what moves an EXISTING one. A FAILED roll writes nothing onto an existing
  // bill: a failed procedural vote is not a failed bill.
  {
    const landed = new Set(houseWrite.landed);
    mergeAdvance(statusResult, await advanceProposalStatuses(db, rollPassageAdvances(
      houseRollBuffer.filter((r) => landed.has(r.rollCallId)),
      (billKey) => (billKey ? (houseBillKeyToId.get(billKey) ?? null) : null),
    )));
  }

  // -------------------------------------------------------------------------
  // Step 4: Senate LIS XML vote feeds — two-pass to batch bill resolution
  // -------------------------------------------------------------------------

  console.info("\n--- Step 4: Fetching Senate LIS XML votes ---");

  interface SenateRollItem {
    rollCallId:   string;
    url:          string;
    session:      number;
    billKey:      string | null;
    votedAt:      string | null;
    voteQuestion: string;
    resultStr:    string;
    resultText:   string;
    /** FIX-1408: "S.Amdt. 454", or null. */
    amendmentNumber: string | null;
    memberList:   unknown[];
    /** FIX-1448: the roll's vote_rolls row, or null when it could not be built. */
    rollRow:      DetailUpsert | null;
  }
  const senateRollBuffer: SenateRollItem[] = [];
  const senateBillArgs = new Map<string, BillProposalArgs>();

  // Bulk-load every distinct Senate roll_call_id we already have for this
  // Congress. FIX-463: single-pass `SELECT DISTINCT … LIKE $1` over a direct
  // pg.Client — same fix as the House loader above (was OFFSET-paginating the
  // full ~45k-row match set into a Set, tripping the prod 8s role timeout).
  const senateExistingIds = new Set<string>();
  {
    const senatePattern = `senate-${congress}-%`;
    try {
      const rows = await io.selectDirect<{ roll_call_id: string | null }>(
        "SELECT DISTINCT roll_call_id FROM votes WHERE roll_call_id LIKE $1",
        [senatePattern],
      );
      for (const row of rows) {
        if (row.roll_call_id) senateExistingIds.add(row.roll_call_id);
      }
    } catch (err) {
      senateUnread = true;
      console.warn(`  Senate skip-check load error: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.info(`  Pre-loaded ${senateExistingIds.size} existing Senate roll IDs`);
  }

  // FIX-1407: the rolls earlier runs fetched as rolls and could not store, and
  // which past sessions' ends are already known. One read; a failed one is a
  // loud line and an empty record (tonight fetches them all again).
  const senateToday = startedAt.toISOString().slice(0, 10);
  const senateRecord = await readSenateUnstored(db, congress);
  const senateSkip = senateSkipSets(senateRecord, senateToday);
  const senateProbes: Array<{ session: number; year: number; summary: RollProbeSummary }> = [];

  // Pass 1: fetch + parse XML for all novel rolls; buffer bill args + vote data.
  // FIX-1324: the same walk as the House — senate.gov answered past the last
  // roll with a 200 HTML page, and since 10-23 answers everything 403.
  // FIX-1407: the polite walk — the current session first and each session's
  // new rolls before its gaps, known-unstored rolls skipped, 403/429 retried as
  // blocked, GETs paced. senate.gov serves a few dozen GETs and then 403s, so
  // the new rolls go out first.
  for (const { session, year } of [...sessions].sort((a, b) => b.year - a.year)) {
    console.info(`\n  Senate session ${session} — collecting rolls...`);

    const folderKey = `vote${congress}${session}`;
    const padded = (rollNum: number) => String(rollNum).padStart(5, "0");

    const summary = await probeSessionRolls({
      label: `Senate session ${session}`,
      rootTag: SENATE_ROLL_ROOT,
      rollCallIdFor: (rollNum) => `senate-${congress}-${session}-${padded(rollNum)}`,
      urlFor: (rollNum) =>
        `https://www.senate.gov/legislative/LIS/roll_call_votes/${folderKey}/` +
        `vote_${congress}_${session}_${padded(rollNum)}.xml`,
      stored: senateExistingIds,
      fetchText: io.fetchText,
      parse: parseSenateRoll,
      check: (root, rollCallId) => checkRollFile(rollCallId, root),
      log: (line) => console.info(line),
      seen: senateSkip.seen,
      recheck: senateSkip.recheck,
      order: "tail-first",
      skipTail: senateRecord.sessions[String(session)]?.tail_closed === true,
      blocked: { retryDelaysMs: BLOCKED_RETRY_DELAYS_MS, limit: BLOCKED_LIMIT },
      paceMs: SENATE_PACE_MS,
      sleep: io.sleep,
    }, ({ rollNum, rollCallId, url, parsed: root }) => {
      try {
        const voteDateStr  = String(root["vote_date"] ?? "");
        const votedAt      = parseSenateDate(voteDateStr);
        const voteQuestion = String(root["question"] ?? "");
        const { resultStr, resultText } = senateRollResult(root);

        const memberList = senateMemberList(root);

        // FIX-1408: <document> first, then the amendment's target bill.
        const { billKey, args, amendmentNumber, warnings } = senateBillRef(root, rollCallId, {
          congress,
          votedAt,
          federalId,
          senateGovBodyId,
          houseGovBodyId,
        });
        for (const line of warnings) console.warn(line);
        if (billKey && args && !senateBillArgs.has(billKey)) senateBillArgs.set(billKey, args);

        const rollRow = buildRollRow(rollCallId, url, "lis_roll_xml", () => senateRollFields(root));
        senateRollBuffer.push({ rollCallId, url, session, billKey, votedAt, voteQuestion, resultStr, resultText, amendmentNumber, memberList, rollRow });
      } catch (err) {
        console.error(`    Senate roll ${rollNum} (session ${session}): unexpected error —`, err);
      }
    });
    senateProbes.push({ session, year, summary });
    refusedFiles.push(...summary.refused);
    uncheckedFiles += summary.unchecked;
  }

  stampMintStatuses(senateBillArgs, senateRollBuffer);

  // Batch resolve: one bulk lookup + one bulk insert for novel bills
  console.info(`\n  Resolving ${senateBillArgs.size} unique Senate bills in batch...`);
  const senateBillKeyToId = await resolveBillsBatch(db, senateBillArgs, billKeyConflicts, mintedArgs);
  proposalsUpserted += [...senateBillKeyToId.values()].filter((v) => v !== null).length;

  // FIX-1238 — the same guard as the House side.
  const senateAbsent = await guardBillDetails(
    senateRollBuffer.filter((r) => r.votedAt).map((r) => r.billKey),
    senateBillKeyToId,
    senateBillArgs,
    billDetailsDeps,
  );

  // FIX-948 (cc-367 D1–D3): each member by its LIS id; the name map only for a
  // member with no id, or for the whole run when the key could not be built.
  const senateKey = await senateKeyRun;
  if (runTally === null) console.info(senateKeyLine(senateKey));
  const senateTally: SenateKeyTally = (runTally ??= newSenateTally(senateKey));

  // Pass 2: write vote records using the resolved proposalId map
  console.info("  Writing Senate vote records...");
  const senateWrite = await writeRollVotes<SenateRollItem, VoteInsert>(senateRollBuffer, {
    proposalIdFor: (billKey) => (billKey ? (senateBillKeyToId.get(billKey) ?? null) : null),
    absent: senateAbsent,
    build: (roll, proposalId, votedAtIso) => {
      const voteRecords: VoteInsert[] = [];
      for (const m of roll.memberList) {
        // FIX-1430: by text — a live pair's <vote_cast> carries attributes.
        const fields = senateMemberFields(m);
        const { lastName, state, cast: voteText, livePairWith } = fields;
        const resolved = resolveSenateMember(fields, senateKey.key, senatorByNameState);
        // A name path with no name, as before FIX-948: skipped, not counted.
        if (resolved.path !== "lis" && (!lastName || !state)) continue;
        tallyMember(senateTally, fields, resolved);
        const officialId = resolved.officialId;
        if (!officialId) {
          senateUnmatched++;
          continue;
        }
        voteRecords.push({
          official_id:      officialId,
          bill_proposal_id: proposalId,
          vote:             mapVote(voteText),
          chamber:          "Senate",
          roll_call_id:     roll.rollCallId,
          session:          String(roll.session),
          voted_at:         votedAtIso,
          vote_question:    roll.voteQuestion,
          source_url:       roll.url,
          metadata:         senateVoteMetadata(roll, livePairWith),
        });
      }
      return voteRecords;
    },
    insert: async (records) => await db.from("votes").insert(records),
    log: (line) => console.info(line),
    recorded: (roll) => roll.memberList.length,
    short,
  });
  votesInserted += senateWrite.inserted;
  skippedRolls.push(...senateWrite.skipped);
  insertFailures.push(...senateWrite.insertFailures);

  // FIX-1407: fold tonight into the record — every roll skipped before its
  // insert, with why (never an insert failure); drop what is stored now; close
  // the tail of a session that is over and ended cleanly past its end. One write.
  {
    const merged = mergeSenateUnstored(senateRecord, {
      unstored: senateWrite.unstored,
      stored: new Set([...senateExistingIds, ...senateWrite.landed]),
      tailClosed: senateProbes.filter((p) => closesTail(sessionEnded(p.year, startedAt), p.summary.tail)).map((p) => p.session),
    }, senateToday);
    console.info(senateUnstoredLine(merged.record, merged.added, senateSkip.recheck.size, merged.pruned));
    await writeSenateUnstored(db, congress, merged.record);
  }

  // FIX-1257: the House pass, for the Senate. Live since FIX-1260 —
  // senateRollResult() reads <vote_result>; before it, `root["result"]` read an
  // element the LIS XML does not have, so every Senate roll stored '' (prod
  // 2026-10-03: 1,893 of 1,893) and no Senate passage roll ever counted.
  {
    const landed = new Set(senateWrite.landed);
    mergeAdvance(statusResult, await advanceProposalStatuses(db, rollPassageAdvances(
      senateRollBuffer.filter((r) => landed.has(r.rollCallId)),
      (billKey) => (billKey ? (senateBillKeyToId.get(billKey) ?? null) : null),
    )));
  }

  const landedRolls = new Set([...houseWrite.landed, ...senateWrite.landed]);
  rollRowsLanded.push(...[...houseRollBuffer, ...senateRollBuffer].filter((r) => landedRolls.has(r.rollCallId)));
  shortRolls.push(...[...houseWrite.unstored, ...senateWrite.unstored]
    .filter((u) => u.reason === "short_roll")
    .map((u) => u.roll));

  // FIX-1552: which Congress a night read, and how far. Without it a night that
  // asked for nothing of a new Congress looks like a recess.
  const chamberRead = (probes: RollProbeSummary[], existing: Iterable<string>, landed: string[], unread: boolean): ChamberRead => ({
    newest_stored: newestRoll([...existing, ...landed]),
    stored_unread: unread,
    newest_asked: newestRoll(probes.flatMap((p) => p.newestAsked ?? [])),
    refused: probes.reduce((n, p) => n + p.refused.length, 0),
  });
  congressesRead.push({
    congress,
    bills_listed: billsListed,
    bill_lists_failed: billListsFailed,
    house: chamberRead(houseProbes, houseExistingIds, houseWrite.landed, houseUnread),
    senate: chamberRead(senateProbes.map((p) => p.summary), senateExistingIds, senateWrite.landed, senateUnread),
  });
  } // each Congress

  const senateTally: SenateKeyTally = runTally ?? newSenateTally(await senateKeyRun);

  // FIX-1448 (cc-331 D3): each roll whose vote rows were written gets its
  // vote_rolls row — the source's own totals, result and title. A failed write
  // is logged and counted, never fatal: the votes are already written, and the
  // walker (vote-rolls.ts) is the net.
  const rollRows = rollRowsLanded.map((r) => r.rollRow).filter((r): r is DetailUpsert => r !== null);
  const rollRowsUnbuilt = rollRowsLanded.length - rollRows.length;
  const rollRowWrite = await writeVoteRollRows(
    rollRows,
    (chunk) => db.from("vote_rolls").upsert(chunk, { onConflict: "roll_call_id" }),
    (line) => console.warn(line),
  );
  console.info(
    `\n  FIX-1448: vote_rolls ${rollRowWrite.written} row(s) written for ${rollRowsLanded.length} landed roll(s)` +
      `, ${rollRowWrite.failed} not written, ${rollRowsUnbuilt} not built`,
  );

  if (houseUnmatched > 0) {
    console.info(`\n  House unmatched bioguide IDs (no official in DB): ${houseUnmatched}`);
  }
  if (senateUnmatched > 0) {
    // FIX-940 / FIX-948: an unresolved senator is the DESIGNED failure mode —
    // an LIS id with no row is never retried by name, and the name map refuses
    // ambiguous slots — so it is visible, never a quiet tail line. Each is a
    // member whose casts were dropped, not misfiled.
    console.warn(
      `\n  ⚠ FIX-948: ${senateUnmatched} Senate vote record(s) resolved to no official ` +
        `across ${senateTally.unresolved.size} member(s) (LIS id first; Senate key ${senateTally.run.mode}). ` +
        `These votes were NOT written.`,
    );
    for (const line of senateUnresolvedLines(senateTally)) console.warn(line);
  }

  if (shortRolls.length > 0) {
    console.warn(
      `\n  ⚠ FIX-1467: ${shortRolls.length} roll(s) not stored — too few of their recorded votes resolve ` +
        `(a short member map?); each is fetched again next run: ${shortRolls.join(", ")}`,
    );
  }

  console.info(
    `\n  FIX-1552: ${refusedFiles.length} roll request(s) answered with another roll's file, not stored` +
      (refusedFiles.length > 0 ? ` (${refusedFiles.slice(0, 5).map((r) => `${r.asked}: ${r.file}`).join("; ")})` : "") +
      `; ${uncheckedFiles} file(s) read that do not say which roll they are`,
  );

  if (skippedRolls.length > 0) {
    console.warn(
      `\n  ⚠ FIX-1238: ${skippedRolls.length} roll(s) skipped — their bill has no bill_details row ` +
        `(votes.bill_proposal_id's FK target): ${skippedRolls.map((s) => `${s.roll} (${s.bill_key})`).join(", ")}`,
    );
  }

  if (billKeyConflicts.length > 0) {
    console.warn(
      `\n  ⚠ FIX-1256: ${billKeyConflicts.length} bill key(s) not bound to one proposal: ` +
        billKeyConflicts
          .map((c) => `${c.bill_key} (${c.reason}; holder ${c.holder_proposal_id ?? "?"})`)
          .join(", "),
    );
  }

  if (statusResult.moved.length > 0 || statusResult.held > 0 || statusResult.failed > 0) {
    console.info(
      `\n  FIX-1257: status advanced on ${statusResult.moved.length} proposal(s), held on ${statusResult.held}` +
        (statusResult.failed > 0 ? `, ${statusResult.failed} pair(s) not sent (RPC error)` : "") +
        (statusResult.moved.length > 0
          ? ": " + statusResult.moved.slice(0, 20).map((m) => `${m.id} ${m.from}→${m.to} (${m.via})`).join(", ")
          : ""),
    );
  }

  console.info(
    `\nVotes pipeline complete: ${proposalsUpserted} proposals upserted, ${votesInserted} votes inserted, ` +
      `${skippedRolls.length} roll(s) skipped, ${insertFailures.length} roll insert(s) failed, ` +
      `${billKeyConflicts.length} bill key conflict(s)`
  );

    const estimatedMb = +(((proposalsUpserted + votesInserted) * 200) / 1024 / 1024).toFixed(2);
    // FIX-1238: rows_failed counts ROLLS not written — skipped for a missing
    // bill_details row, or whose insert failed for any other reason. It used
    // to be a hard-coded 0 while a 433-row roll failed every night.
    // FIX-1256: plus every bill key not bound to exactly one proposal.
    // FIX-1467: plus every roll refused as short.
    await io.completeSync(logId, {
      inserted: votesInserted,
      updated: proposalsUpserted,
      failed: skippedRolls.length + insertFailures.length + billKeyConflicts.length + shortRolls.length,
      estimatedMb,
      metadata: {
        congresses: congressesRead,
        short_rolls: shortRolls,
        // FIX-1552: not in rows_failed. Past a session's end another roll's
        // file is one more way a feed says there is no such roll.
        refused_files: { count: refusedFiles.length, files: refusedFiles.slice(0, REFUSED_FILES_KEPT) },
        unchecked_files: uncheckedFiles,
        skipped_rolls: skippedRolls,
        insert_failures: insertFailures,
        bill_key_conflicts: billKeyConflicts,
        // FIX-1257: status moves are not failures — a held pair is the rule
        // working (evidence older than the stored stage). An RPC error is
        // logged and counted here, not in rows_failed: the votes still landed.
        status_advanced: statusResult.moved.length,
        status_held: statusResult.held,
        status_advance_failed: statusResult.failed,
        status_moves: statusResult.moved.slice(0, 100),
        // FIX-1261: novel bills minted by the vote path, by status. `failed`
        // never appears: the mint reads the question (bill-status.ts).
        minted: countMinted(mintedArgs),
        // FIX-1448: the landed rolls' vote_rolls rows. Not in rows_failed: the
        // votes landed, and the walker fills a row this run did not write.
        vote_rolls_written: rollRowWrite.written,
        vote_rolls_failed: rollRowWrite.failed,
        vote_rolls_unbuilt: rollRowsUnbuilt,
        vote_rolls_failures: rollRowWrite.failures,
        // FIX-948 (cc-367): the Senate key the run resolved with, the sitting
        // senators resolving, and every unresolved member by LIS id.
        ...senateKeyMetadata(senateTally),
      },
    });

    return { proposalsUpserted, votesInserted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await io.failSync(logId, msg);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Standalone entry point
// ---------------------------------------------------------------------------

if (require.main === module) {
  const apiKey = process.env["CONGRESS_API_KEY"];
  if (!apiKey) {
    console.error(
      "Error: CONGRESS_API_KEY environment variable is not set.\n" +
        "Add it to .env.local and re-run."
    );
    process.exit(1);
  }

  const { seedJurisdictions, seedGoverningBodies } = require("../../jurisdictions/us-states");
  const db = createAdminClient();

  (async () => {
    try {
      const { federalId } = await seedJurisdictions(db);
      const { senateId, houseId } = await seedGoverningBodies(db, federalId);

      const result = await runVotesPipeline({
        apiKey,
        federalId,
        senateGovBodyId: senateId,
        houseGovBodyId: houseId,
      });

      console.info("Votes pipeline complete:", result);
      process.exit(0);
    } catch (err) {
      console.error("Fatal error:", err);
      process.exit(1);
    }
  })();
}
