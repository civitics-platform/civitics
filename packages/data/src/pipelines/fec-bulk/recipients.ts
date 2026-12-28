/**
 * FIX-1533, the landing's shadow (cc-471) — the two recipient maps of a landing,
 * kept beside its aggregate as `recipients.json.gz`, and compared a landing later.
 *
 * WHY: the kept aggregate names recipients by FEC id and a stored row by ours.
 * When a candidate's id moves to another official, or a committee's to another
 * entity, every row under it has to move while the aggregate stays the same. So
 * a landing that sent only changed donors has to know which ids moved.
 */

import * as zlib from "zlib";

export const RECIPIENTS_FILE_VERSION = 1;

/** The maps as the two donation writers are handed them: FEC id → our id. */
export interface RecipientMaps {
  candidates: ReadonlyMap<string, string>;
  /** Null when this run never built it. */
  committees: ReadonlyMap<string, string> | null;
}

export interface RecipientsFile {
  version: number;
  cycle: string;
  candidates: Record<string, string>;
  committees: Record<string, string> | null;
}

const byKey = (map: ReadonlyMap<string, string>): Record<string, string> =>
  Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));

export function encodeRecipients(cycle: string, maps: RecipientMaps): Buffer {
  const file: RecipientsFile = {
    version: RECIPIENTS_FILE_VERSION,
    cycle,
    candidates: byKey(maps.candidates),
    committees: maps.committees && byKey(maps.committees),
  };
  return zlib.gzipSync(JSON.stringify(file));
}

/** Throws on bytes that are not this version's file. */
export function decodeRecipients(bytes: Buffer): RecipientsFile {
  const file = JSON.parse(zlib.gunzipSync(bytes).toString("utf8")) as RecipientsFile;
  if (file.version !== RECIPIENTS_FILE_VERSION) throw new Error(`recipients file version ${file.version}; this run reads ${RECIPIENTS_FILE_VERSION}`);
  if (typeof file.candidates !== "object" || file.candidates === null) throw new Error("the recipients file has no candidate map");
  return file;
}

export interface RecipientMoves {
  /** FEC ids on both sides whose value differs. */
  moved: number;
  /** FEC ids on this landing's side only. */
  new: number;
  /** FEC ids on the base's side only. */
  left: number;
}

/** One map against the base's. `movedIds` holds OUR ids on either side of a moved or left entry; `fecIds` FEC's, of every entry that moved, is new or left. */
export function compareRecipients(
  base: Readonly<Record<string, string>>,
  now: ReadonlyMap<string, string>,
): { counts: RecipientMoves; movedIds: string[]; fecIds: Set<string> } {
  const counts: RecipientMoves = { moved: 0, new: 0, left: 0 };
  const movedIds: string[] = [];
  const fecIds = new Set<string>();
  const was = new Map(Object.entries(base));
  for (const [fecId, id] of was) {
    const current = now.get(fecId);
    if (current === id) continue;
    movedIds.push(id);
    fecIds.add(fecId);
    if (current === undefined) counts.left++;
    else { counts.moved++; movedIds.push(current); }
  }
  for (const fecId of now.keys()) if (!was.has(fecId)) { counts.new++; fecIds.add(fecId); }
  return { counts, movedIds, fecIds };
}
