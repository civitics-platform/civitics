/**
 * What a federal judges' run writes, decided before anything is written (cc-507
 * decisions C to G). Pure functions over the Center's judges and our rows: each
 * write is there because a value differs, so a second run over the same file
 * plans nothing.
 *
 * A row is a judge's when it carries CourtListener's person id or the Center's
 * `fjc_nid`. No other row is read or written here.
 */

import { isDeepStrictEqual } from "node:util";
import { COURTS, courtIdOf, holdsSeat, nameOf, standingOn, surnameKey, titleOf, type Judge, type Standing } from "./rule";

/** `officials.metadata.source` of a row this pass made. */
export const OWN_SOURCE = "fjc_judges";

export interface RowValues {
  full_name: string; first_name: string | null; last_name: string | null; role_title: string; tier: string; is_active: boolean;
  term_start: string | null; term_end: string | null; governing_body_id: string | null;
  source_ids: Record<string, unknown>; metadata: Record<string, unknown>;
}
export interface StoredJudge extends RowValues { id: string }

export type MatchedBy = "nid" | "service" | "near" | "link";
export interface RowWrite {
  /** null: the row is made. */
  id: string | null;
  name: string;
  nid: string | null;
  /** What the row's judge did, or why it is written: "left 2025-05-08: Death". */
  why: string;
  before: Partial<RowValues> | null;
  /** The changed columns only; every column on a made row. */
  after: Partial<RowValues>;
}

export interface Unmatched {
  id: string; name: string; courtlistener: string | null; court: string | null; start: string | null; was_active: boolean;
  /** What is missing for a match. */
  why: string;
  /** The Center's judges of the same surname and first name: for a reader, not taken. */
  near: string[];
}

export interface CourtCount { court: string; seats: number; stored_active_before: number; active: number; senior: number }

export interface JudgesPlan {
  matched: Record<MatchedBy, number>;
  /** The rows as they read before the run, by what the Center says of the judge. "stored" is `is_active`. */
  standing: Record<"stored serving, in active service" | "stored serving, senior" | "stored serving, left" | "stored not serving, in active service" | "stored not serving, senior" | "stored not serving, left", number>;
  /** Every judge who stops reading active, with the end the Center gives. An unmatched one is in `unmatched`. */
  stops: Array<{ id: string; name: string; nid: string; court: string; end: string | null; reason: string | null }>;
  made: Array<{ name: string; nid: string; court: string; title: string; start: string | null }>;
  unmatched: Unmatched[];
  /** Rows whose `fjc_nid` the file no longer has, and rows beyond the oldest of one `fjc_nid`: left as they are. */
  nid_gone: string[];
  duplicates: string[];
  /** Matched another way, while CourtListener's link names another judge. The match stands. */
  link_differs: string[];
  /** Matched rows that carry a third source's id: both are kept. */
  other_ids: Array<{ id: string; name: string; ids: string[] }>;
  courts: CourtCount[];
  rows: RowWrite[];
}

export interface PlanInput {
  day: string;
  judges: readonly Judge[];
  /** Oldest first, as the read orders them. */
  stored: readonly StoredJudge[];
  /** A court's id → our body for it. */
  bodies: ReadonlyMap<string, string>;
}

/** J: how far apart two sources may date one commission. */
const NEAR_DAYS = 7;

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
/** CourtListener's id of the court it gave the row, as its own record of the position has it. */
const courtOf = (r: StoredJudge): string | null => text((r.metadata["court"] as { id?: unknown } | null | undefined)?.id);

/** `named` is the Center's judges of the row's surname. */
const near = (r: StoredJudge, named: readonly Judge[]): string[] => {
  const first = surnameKey(r.first_name ?? "");
  return named.filter((j) => surnameKey(j.first) === first)
    .map((j) => `${j.nid} ${nameOf(j)}: ${j.services.map((s) => `${s.court} ${s.commission ?? s.recess ?? "not commissioned"}`).join("; ")}`);
};

const diffOf = (stored: StoredJudge, want: Partial<RowValues>): Pick<RowWrite, "before" | "after"> | null => {
  const changed = (Object.keys(want) as Array<keyof RowValues>).filter((k) => !isDeepStrictEqual(stored[k], want[k]));
  const pick = (from: Partial<RowValues>) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<RowValues>;
  return changed.length === 0 ? null : { before: pick(stored), after: pick(want) };
};

const whyOf = (s: Standing): string => (s.serves ? (s.senior ? `senior since ${s.service.senior}` : "in active service") : `left ${s.end ?? "on no day given"}: ${s.reason ?? "no reason given"}`);

/** C and E: what the Center says a row reads. The name is not among it. */
function valuesOf(s: Standing, bodies: PlanInput["bodies"]): Pick<RowValues, "tier" | "is_active" | "term_start" | "term_end" | "governing_body_id"> {
  const court = courtIdOf(s.service.court);
  return {
    // The lockstep of 20260531010000: `former` is every row that is not active, and no other.
    is_active: s.serves, tier: s.serves ? "elected" : "former", term_start: s.start, term_end: s.end,
    governing_body_id: (court === null ? undefined : bodies.get(court)) ?? null,
  };
}

export function decide({ day, judges, stored, bodies }: PlanInput): JudgesPlan {
  const plan: JudgesPlan = {
    matched: { nid: 0, service: 0, near: 0, link: 0 },
    standing: {
      "stored serving, in active service": 0, "stored serving, senior": 0, "stored serving, left": 0,
      "stored not serving, in active service": 0, "stored not serving, senior": 0, "stored not serving, left": 0,
    },
    stops: [], made: [], unmatched: [], nid_gone: [], duplicates: [], link_differs: [], other_ids: [], courts: [], rows: [],
  };
  const standing = new Map(judges.map((j) => [j.nid, standingOn(j, day)]));
  const byNid = new Map(judges.map((j) => [j.nid, j])), byJid = new Map(judges.flatMap((j) => (j.jid === null ? [] : [[j.jid, j] as const])));
  const bySurname = new Map<string, Judge[]>();
  for (const j of judges) { const k = surnameKey(j.last); bySurname.set(k, [...(bySurname.get(k) ?? []), j]); }
  const namesakes = (r: StoredJudge): Judge[] => bySurname.get(surnameKey(r.last_name ?? "")) ?? [];
  const matchOf = new Map<string, Judge>(), taken = new Map<string, string>();
  const match = (r: StoredJudge, j: Judge, by: MatchedBy): void => { matchOf.set(r.id, j); taken.set(j.nid, r.id); plan.matched[by]++; };

  // D, first: the Center's own id on the row.
  let left: StoredJudge[] = [];
  for (const r of stored) {
    const nid = text(r.source_ids["fjc_nid"]), j = nid === null ? undefined : byNid.get(nid);
    if (nid === null) left.push(r);
    else if (j === undefined || !standing.get(nid)) plan.nid_gone.push(r.id);
    else if (taken.has(nid)) plan.duplicates.push(r.id);
    else match(r, j, "nid");
  }

  // D, then: one judge found for one row, by the service, or else by one a few days off (cc-508 J), or else by the link.
  const missing = new Map<string, string>();
  const oneToOne = (by: MatchedBy, find: (r: StoredJudge) => Judge[], none: (r: StoredJudge) => string): void => {
    const found = left.map((r) => ({ r, hits: find(r) }));
    left = [];
    for (const { r, hits } of found) {
      const [j] = hits, others = found.filter((o) => o.r !== r && o.hits.some((h) => h === j)).map((o) => o.r.id);
      if (j && hits.length === 1 && others.length === 0 && !taken.has(j.nid) && standing.get(j.nid)) { match(r, j, by); continue; }
      const why = !j ? none(r)
        : hits.length > 1 ? `${hits.length} judges of the name were commissioned to the court that day: ${hits.map((h) => h.nid).join(", ")}`
        : taken.has(j.nid) ? `${nameOf(j)} (${j.nid}) is row ${taken.get(j.nid)}`
        : others.length > 0 ? `${nameOf(j)} (${j.nid}) fits row ${others.join(" and ")} as well`
        : `${nameOf(j)} (${j.nid}) has no service begun`;
      if (why !== "") missing.set(r.id, j || !missing.has(r.id) ? why : `${missing.get(r.id)}; ${why}`);
      left.push(r);
    }
  };
  const sameService = (r: StoredJudge): Judge[] => {
    const court = courtOf(r);
    if (court === null || r.term_start === null) return [];
    return namesakes(r).filter((j) => j.services.some((s) => courtIdOf(s.court) === court && [s.commission, s.recess].includes(r.term_start)));
  };
  oneToOne("service", sameService, (r) => `no ${r.last_name ?? "judge"} was commissioned to ${courtOf(r) ?? "a court we know"} on ${r.term_start ?? "a day we have"}`);
  // CourtListener dates Cory Wilson's commission a day after the Center does. The first name has to agree as well,
  // and what the exact day found and could not decide stays undecided.
  const nearService = (r: StoredJudge): Judge[] => {
    const court = courtOf(r), { term_start: start } = r;
    if (court === null || start === null || sameService(r).length > 0) return [];
    return namesakes(r).filter((j) => surnameKey(j.first) === surnameKey(r.first_name ?? "")
      && j.services.some((s) => courtIdOf(s.court) === court && s.commission !== null && Math.abs(Date.parse(s.commission) - Date.parse(start)) <= NEAR_DAYS * 86_400_000));
  };
  oneToOne("near", nearService, () => "");
  const linked = (r: StoredJudge): Judge | undefined => byJid.get(text(r.source_ids["fjc_jid"]) ?? "");
  oneToOne("link", (r) => { const j = linked(r); return j ? [j] : []; }, () => "the row holds no link to the Center");

  // E: every matched row.
  for (const r of stored) {
    const j = matchOf.get(r.id), s = j ? standing.get(j.nid) : null;
    if (!j || !s) continue;
    const link = linked(r);
    if (link && link !== j) plan.link_differs.push(`${r.full_name} (${r.id}): matched ${j.nid} ${nameOf(j)}, linked to ${link.nid} ${nameOf(link)}`);
    const ids = Object.keys(r.source_ids).filter((k) => !["courtlistener_person_id", "fjc_nid", "fjc_jid"].includes(k));
    if (ids.length > 0) plan.other_ids.push({ id: r.id, name: r.full_name, ids });
    plan.standing[`stored ${r.is_active ? "" : "not "}serving, ${s.serves ? (s.senior ? "senior" : "in active service") : "left"}`]++;
    if (r.is_active && !s.serves) plan.stops.push({ id: r.id, name: r.full_name, nid: j.nid, court: s.service.court, end: s.end, reason: s.reason });
    const values = valuesOf(s, bodies), { court_name: _, ...metadata } = r.metadata;
    const diff = diffOf(r, {
      ...values, role_title: titleOf(s) ?? r.role_title, source_ids: { ...r.source_ids, fjc_nid: j.nid },
      metadata: values.governing_body_id === null ? { ...metadata, court_name: s.service.court } : metadata,
    });
    if (diff) plan.rows.push({ id: r.id, name: r.full_name, nid: j.nid, why: whyOf(s), ...diff });
  }

  // G: a CourtListener row that matches nobody is never active.
  for (const r of left) {
    plan.unmatched.push({
      id: r.id, name: r.full_name, courtlistener: text(r.source_ids["courtlistener_person_id"]), court: courtOf(r), start: r.term_start, was_active: r.is_active,
      why: missing.get(r.id) ?? "", near: near(r, namesakes(r)),
    });
    const diff = diffOf(r, { is_active: false, tier: "former" });
    if (diff) plan.rows.push({ id: r.id, name: r.full_name, nid: null, why: "matches no judge of the Center's", ...diff });
  }

  // F: who holds a seat and has no row.
  for (const j of judges) {
    const s = standing.get(j.nid) ?? null, title = s && titleOf(s);
    if (s === null || !title || !holdsSeat(s) || taken.has(j.nid)) continue;
    const name = nameOf(j), values = valuesOf(s, bodies);
    plan.made.push({ name, nid: j.nid, court: s.service.court, title, start: s.start });
    plan.rows.push({
      id: null, name, nid: j.nid, why: "in active service, and had no row", before: null,
      after: {
        full_name: name, first_name: j.first, last_name: j.last, role_title: title, ...values, source_ids: { fjc_nid: j.nid },
        metadata: { source: OWN_SOURCE, ...(values.governing_body_id === null ? { court_name: s.service.court } : {}) },
      },
    });
  }

  // Each court as the rows will read, beside its seats. A row no list above decides counts as it stands.
  const seatOf = new Map([...matchOf].map(([id, j]) => [id, standing.get(j.nid) ?? null]));
  const madeAt = plan.made.map((m) => courtIdOf(m.court));
  for (const [id, { name, seats }] of Object.entries(COURTS)) {
    const at = [...seatOf.values()].filter((s) => s?.serves && s.service.court === name);
    plan.courts.push({
      court: name, seats, stored_active_before: stored.filter((r) => r.is_active && r.governing_body_id !== null && r.governing_body_id === bodies.get(id)).length,
      active: at.filter((s) => !s?.senior).length + madeAt.filter((c) => c === id).length, senior: at.filter((s) => s?.senior).length,
    });
  }
  return plan;
}
