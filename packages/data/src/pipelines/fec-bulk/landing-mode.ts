/**
 * FIX-1533 (cc-488) — may this landing send only the donors that changed, and
 * which records those are.
 *
 * WHOLE IS THE DEFAULT AND THE FALLBACK. Every question here is asked so that
 * "cannot tell" answers whole: a whole landing repairs whatever the last one
 * lost, and a changed-only one never would.
 *
 * THE UNIT IS THE DONOR. Two of a donor's records can be one stored row (an
 * official with two FEC candidate ids), and the writer sums them. So a donor's
 * records on a route go together or not at all.
 */

import type { LandingDiff, BaseManifest } from "./landing-merge";
import { LANDED_RECORD_VERSION, type LandedRecord } from "./landing-record";
import { compareRecipients, type RecipientsFile } from "./recipients";
import { TRACKED_STAGES } from "./run-state";
import { parseLastModified } from "./util";
import { FEC_WRITER_VERSION } from "./writer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

/** `pipeline_state` key: `{"on": true}` lets a landing be changed-only. scripts/fix1533-switch-on.sql. */
export const CHANGED_ONLY_SWITCH_KEY = "fec_landing_changed_only";

/** Null when the switch is on, else why it is not. Absent, false, malformed and unreadable are all off. */
export async function switchRefusal(db: Db): Promise<string | null> {
  try {
    const { data, error } = await db.from("pipeline_state").select("value").eq("key", CHANGED_ONLY_SWITCH_KEY).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return "the switch is off";
    const value = data.value as { on?: unknown } | null;
    if (value !== null && typeof value === "object" && value.on === true) return null;
    return `the switch is off (${CHANGED_ONLY_SWITCH_KEY} reads ${JSON.stringify(value)})`;
  } catch (err) {
    return `the switch is off (${CHANGED_ONLY_SWITCH_KEY} cannot be read: ${err instanceof Error ? err.message : String(err)})`;
  }
}

/** `FEC_LANDING_WHOLE=1` makes the landing whole whatever the switch says. Unset and 0 leave it to the switch; any other word is 1, with a warning. */
export function readLandingWhole(raw: string | undefined = process.env.FEC_LANDING_WHOLE): boolean {
  const word = (raw ?? "").trim();
  if (word === "" || word === "0") return false;
  if (word !== "1") console.warn(`  FEC_LANDING_WHOLE="${raw}" is neither 0 nor 1 — the landing is whole (FIX-1533)`);
  return true;
}

// ---------------------------------------------------------------------------
// A drop that wrote rows and never finished
// ---------------------------------------------------------------------------

/**
 * `pipeline_state` key: the last drop of a cycle that may have landed in part,
 * `{"2026": "<its Last-Modified>"}`.
 *
 * WHY: a donor that changed in that drop and changed back in the next compares as
 * unchanged against the base, and is stored as the drop between left it. The run
 * state says that a landing is unfinished, but it is thrown away when a newer drop
 * replaces it, and some landings may not save one. This outlives both.
 *
 * It needs no clearing. It counts only while it is newer than the base, and the
 * next landing that finishes becomes the base.
 */
export const PART_LANDED_KEY = "fec_landing_part_landed";

/** Note `lastModified` for `cycle`; a drop FEC gave no date is noted as now. Never throws: a failure is one warning. */
export async function notePartLanded(db: Db, cycle: string, lastModified: string | null): Promise<void> {
  try {
    const { data, error } = await db.from("pipeline_state").select("value").eq("key", PART_LANDED_KEY).maybeSingle();
    if (error) throw new Error(error.message);
    const value = { ...((data?.value ?? {}) as Record<string, string>), [cycle]: lastModified ?? new Date().toUTCString() };
    const saved = await db.from("pipeline_state").upsert({ key: PART_LANDED_KEY, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (saved.error) throw new Error(saved.error.message);
  } catch (err) {
    console.warn(`    ! [landing-mode] cycle ${cycle}'s part-landed drop was not noted: ${err instanceof Error ? err.message : String(err)} (FIX-1533)`);
  }
}

/** Why a part-landed drop makes the base no measure of what is stored, or null. Throws when it cannot be read. */
async function partLandedRefusal(db: Db, cycle: string, landedLastModified: string | null | undefined): Promise<string | null> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", PART_LANDED_KEY).maybeSingle();
  if (error) throw new Error(`${PART_LANDED_KEY}: ${error.message}`);
  const noted = (data?.value as Record<string, unknown> | null | undefined)?.[cycle];
  if (noted === undefined) return null;
  const [part, base] = [parseLastModified(String(noted)), parseLastModified(landedLastModified)];
  if (part && base && part.getTime() <= base.getTime()) return null;
  return `an older drop landed in part, and nothing has finished since (${String(noted)})`;
}

/** Why no landing of this run may be changed-only, whatever its base: the switch, how the run began, what it shares. Null when one may. */
export async function runRefusal(
  db: Db,
  run: { cycle: string; nightly: boolean; saves: boolean; cyclesListed: number; replacesPartLanded: boolean; landedLastModified: string | null | undefined },
): Promise<string | null> {
  const off = await switchRefusal(db);
  if (off) return off;
  if (!run.nightly) return "the run was started by hand";
  // A donor's row has no cycle, and each cycle's landing writes its own name, place
  // and job over it. The base is one cycle's, and cannot tell what another's wrote.
  if (run.cyclesListed > 1) return `the run lists ${run.cyclesListed} cycles' individual files, and their donors share rows`;
  if (run.replacesPartLanded) return "an older drop landed in part before this one replaced it";
  if (!run.saves) return "its run state cannot be saved: another landing's is pending, or FEC gave the file no Last-Modified";
  return partLandedRefusal(db, run.cycle, run.landedLastModified);
}

// ---------------------------------------------------------------------------
// The base
// ---------------------------------------------------------------------------

/** The last landed drop's kept aggregate, merged against this one's. */
export interface LandingBase { stamp: string; diff: LandingDiff; manifest: BaseManifest; recipients: RecipientsFile | null }
/** The same, once it can be measured from. */
export interface UsableBase extends LandingBase { recipients: RecipientsFile & { committees: Record<string, string> } }

const monthOf = (lastModified: string | null | undefined): string | null => parseLastModified(lastModified)?.toISOString().slice(0, 7) ?? null;

/**
 * Why this drop cannot be measured from `base`, or null. The key layout, the
 * record format, the floor and the hashes were checked before the merge
 * (landing-merge.ts), so a base in hand has passed them.
 */
export function baseUnusable(base: LandingBase, dropLastModified: string | null | undefined, landedLastModified: string | null | undefined): string | null {
  const theirs = base.manifest.writer_version;
  if (theirs !== FEC_WRITER_VERSION) return `the base's writer version is ${theirs ?? "not named"}; this run's is ${FEC_WRITER_VERSION}`;
  if (!base.recipients) return "the base's recipient maps are missing or cannot be read";
  if (!base.recipients.committees) return "the base kept no committee map";
  const [drop, landed] = [monthOf(dropLastModified), monthOf(landedLastModified)];
  if (drop === null || drop !== landed) return `the first drop of a month is whole (this one ${drop ?? "has no date"}, the base ${landed ?? "has none"})`;
  return null;
}

/** Why the base's landing left rows we cannot vouch for, by its `landed.json`, or null. */
export function landedRefusal(value: unknown, stamp: string): string | null {
  const r = (value ?? {}) as Partial<LandedRecord>;
  if (r.record_version !== LANDED_RECORD_VERSION) return `the base's landed.json is version ${r.record_version}; this run reads ${LANDED_RECORD_VERSION}`;
  if (r.drop !== stamp) return `the base's landed.json is drop ${r.drop}'s`;
  if (r.counted_from_start !== true) return "a night of the base's landing was not counted";
  for (const stage of TRACKED_STAGES) if (r.finished?.[stage] !== true) return `the base's landing did not finish ${stage}`;
  for (const stage of ["donor-entities", "indiv-to-candidate", "indiv-to-committee"] as const) {
    const refused = r.rows?.[stage]?.refused;
    if (refused !== 0) return `the database refused ${refused ?? "an unknown number of"} row(s) of the base's ${stage}`;
  }
  if (!Array.isArray(r.stage_errors) || r.stage_errors.length > 0) return `the base's landing went on from an error in ${r.stage_errors?.[0]?.stage ?? "a stage it does not name"}`;
  if (r.inputs_moved !== false) return "the base's landing took more than one night, and its records or ids changed between them";
  return null;
}

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

/** FEC ids whose id of ours moved, is new or left since the base's map. */
export function movedRecipients(base: Readonly<Record<string, string>>, now: ReadonlyMap<string, string>): ReadonlySet<string> {
  return compareRecipients(base, now).fecIds;
}

/** `source`'s records of the donors that go, each donor's whole. `source` is in donor order. */
export async function* recordsOfDonors<T extends { donorFingerprint: string }>(
  source: AsyncIterable<T>,
  changed: ReadonlySet<string>,
  recipientOf: (item: T) => string,
  moved: ReadonlySet<string>,
): AsyncGenerator<T> {
  let donor: T[] = [];
  const goes = (): boolean => donor.length > 0 && (changed.has(donor[0]!.donorFingerprint) || donor.some((r) => moved.has(recipientOf(r))));
  for await (const item of source) {
    if (donor.length > 0 && donor[0]!.donorFingerprint !== item.donorFingerprint) {
      if (goes()) yield* donor;
      donor = [];
    }
    donor.push(item);
  }
  if (goes()) yield* donor;
}

export async function* donorsChanged<T extends { fingerprint: string }>(source: AsyncIterable<T>, changed: ReadonlySet<string>): AsyncGenerator<T> {
  for await (const donor of source) if (changed.has(donor.fingerprint)) yield donor;
}

export async function countOf(source: AsyncIterable<unknown>): Promise<number> {
  const items = source[Symbol.asyncIterator]();
  let n = 0;
  while (!(await items.next()).done) n++;
  return n;
}
