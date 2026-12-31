/**
 * What Illinois's files say of our officials there (cc-517 A, C, D, E): one row
 * of totals an official and cycle, and the first 100 donors. Reads the files, and
 * no database.
 */

import { linesOf, own, readReports, readSmallFiles, type Committee, type Report } from "./files";
import { REVIEWED, type Reviewed } from "./reviewed";
import { cycleOf, donorName, isOwn, kindOf, matchOfficial, officialGeneration, parseReceipt, peopleOf, seatHeld, topDonors, type Candidate, type Donor, type Kind, type Match, type Official } from "./rules";

export const STATE = "IL";
export const TOP_DONORS = 100;

export interface TotalsRow {
  official_id: string; state: string; cycle: number;
  committees: Array<{ id: number; name: string; status: string }>;
  state_total_cents: number;
  contributions_cents: number; transfers_in_cents: number; loans_cents: number; other_receipts_cents: number; not_itemized_cents: number;
  in_kind_cents: number; in_kind_not_itemized_cents: number;
  own_gifts_cents: number; own_loans_cents: number; named_donors: number;
  reports_through: string | null;
  notices: number; notices_cents: number; notices_in_kind_cents: number;
  itemized_agrees: boolean; file_date: string;
}
export interface DonorRow { official_id: string; state: string; cycle: number; rank: number; donor: string; kind: Kind; amount_cents: number; gifts: number }

/** An official none of whose figures are stored, and why: for a person to look at, once. */
export interface Unmatched { id: string; name: string; office: string; district: string; party: string; why: string; on_record: string[] }

/** A row of reviewed.ts the run did not take, and why. */
export interface NotTaken { official: string; openstates_id: string; committee: number; why: string }

export interface Plan {
  totals: TotalsRow[]; donors: DonorRow[]; unmatched: Unmatched[]; reviewed_not_taken: NotTaken[];
  counts: {
    file_date: string; day: string; officials: number; won: number; ballot: number; with_a_committee: number; reviewed: number;
    receipts: number; malformed: number; superseded: number; counted: number; newest_receipt: string;
    /** A notice still counted beside the report that covers its day would be money told twice. None on 2026-12-26. */
    notices_inside_a_report: number;
    pairs: number; donor_rows: number; agree: number; pairs_since_2012: number; agree_since_2012: number;
  };
}

// ── Whose committee ─────────────────────────────────────────────────────────

const person = (c: Pick<Candidate, "first" | "last">) => `${c.first} ${c.last}`.trim();

interface Owned {
  owner: Map<number, Official>;
  /** By official: officialGeneration. */
  generation: Map<string, string>;
  unmatched: Unmatched[]; reviewed: number; notTaken: NotTaken[]; won: number; ballot: number;
}

/**
 * Each official's own committees, by the state's candidate record for the seat.
 * Left out: a committee that supports the official and is not theirs, one whose
 * candidate records name two people, and one that two of our officials match.
 *
 * An official with a row in `reviewed` has that committee and no other, while the
 * state's record still fits their seat. A row that does not fit is not taken, and
 * the official goes by the rule like everyone else.
 */
export function committeesOf(officials: readonly Official[], files: { candidates: ReadonlyMap<number, Candidate>; committees: ReadonlyMap<number, Committee>; links: ReadonlyArray<readonly [number, number]> }, day: string, reviewed: readonly Reviewed[] = REVIEWED): Owned {
  const group = <T>(key: 0 | 1, value: (l: readonly [number, number]) => T) => {
    const m = new Map<number, T[]>();
    for (const l of files.links) (m.get(l[key]) ?? m.set(l[key], []).get(l[key])!).push(value(l));
    return m;
  };
  const byCandidate = group(1, (l) => l[0]), byCommittee = group(0, (l) => l[1]);
  const seat = new Map<string, Candidate[]>();
  const seatKey = (office: string, district: string) => (office === "Governor" ? office : `${office}|${district.replace(/^0+/, "")}`);
  for (const c of files.candidates.values()) { const k = seatKey(c.office, c.district); (seat.get(k) ?? seat.set(k, []).get(k)!).push(c); }

  const claims = new Map<number, Official[]>();
  const claim = (id: number, o: Official) => (claims.get(id) ?? claims.set(id, []).get(id)!).push(o);

  const byHand = new Map<Official, { row: Reviewed; m: Match }>(), notTaken: NotTaken[] = [];
  for (const row of reviewed) {
    const no = (why: string) => notTaken.push({ official: row.official, openstates_id: row.openstates_id, committee: row.committee, why });
    const o = officials.find((x) => x.openstates_id === row.openstates_id);
    if (!o) { no("no serving official of ours has this id"); continue; }
    if (files.committees.get(row.committee)?.type !== "Candidate") { no("the state has no candidate committee of this number"); continue; }
    const tied = (byCommittee.get(row.committee) ?? []).flatMap((c) => files.candidates.get(c) ?? []);
    const m = seatHeld(o, tied.filter((c) => seatKey(c.office, c.district) === seatKey(o.office, o.district)), day);
    if (m) byHand.set(o, { row, m });
    else no(`the state's records on the committee do not hold ${o.office}${o.district ? ` ${o.district}` : ""} under the official's party: ${tied.map((c) => `${person(c)}, ${c.office} ${c.district}, ${c.party}`.replace(/\s+,/g, ",")).join("; ") || "none"}`);
  }

  const looked = officials.map((o) => {
    const hand = byHand.get(o);
    if (hand) { claim(hand.row.committee, o); return { o, m: hand.m, mine: [hand.row.committee], shared: [] as string[] }; }
    const m: Match = matchOfficial(o, seat.get(seatKey(o.office, o.district)) ?? [], day);
    const mine: number[] = [], shared: string[] = [];
    for (const id of m.how ? new Set(m.candidates.flatMap((c) => byCandidate.get(c.id) ?? [])) : []) {
      const cm = files.committees.get(id);
      if (!cm || cm.type !== "Candidate") continue;
      claim(id, o);
      const tied = peopleOf(byCommittee.get(id)!.flatMap((c) => files.candidates.get(c) ?? []));
      if (tied.length > 1) { shared.push(`${cm.name} (${id}): ${tied.map(person).join(", ")}`); continue; }
      mine.push(id);
    }
    return { o, m, mine, shared };
  });

  const out: Owned = { owner: new Map(), generation: new Map(), unmatched: [], reviewed: 0, notTaken, won: 0, ballot: 0 };
  for (const { o, m, mine, shared } of looked) {
    if (m.how) { out[m.how]++; out.generation.set(o.id, officialGeneration(o.name, m.candidates)); }
    const theirs = mine.filter((id) => claims.get(id)!.length === 1);
    for (const id of theirs) out.owner.set(id, o);
    const row = byHand.get(o)?.row;
    if (row && theirs.length) out.reviewed++;
    if (row && !theirs.length) notTaken.push({ official: row.official, openstates_id: row.openstates_id, committee: row.committee, why: "another of our officials matches the committee too" });
    if (theirs.length) continue;
    const why = m.how === null ? m.why : mine.length ? "their committee is matched to another of our officials too" : shared.length ? "a committee tied to two names" : "matched, with no committee of their own on record";
    const on_record = mine.length ? mine.map((id) => `${files.committees.get(id)!.name} (${id}): ${claims.get(id)!.map((x) => x.name).join(", ")}`) : shared.length ? shared : m.candidates.map(person);
    out.unmatched.push({ id: o.id, name: o.name, office: o.office, district: o.district, party: o.party, why, on_record });
  }
  return out;
}

// ── The receipts ────────────────────────────────────────────────────────────

interface Cycle {
  /** By part, 1 to 5. In a standing report, and in a notice ahead of one. */
  reported: number[]; noticed: number[]; notices: number;
  ownGifts: number; ownLoans: number;
  committees: Set<number>; donors: Map<string, Donor>;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

export async function planOf(dir: string, officials: readonly Official[], opts: { day: string; fileDate: string; reviewed?: readonly Reviewed[] }): Promise<Plan> {
  const files = await readSmallFiles(dir);
  const { owner, generation, unmatched, reviewed, notTaken, won, ballot } = committeesOf(officials, files, opts.day, opts.reviewed);
  const reports = await readReports(dir, new Set(owner.keys()), files.docs);

  const byOfficial = new Map<string, Map<number, Cycle>>();
  const cycleFor = (official: Official, cycle: number): Cycle => {
    const mine = byOfficial.get(official.id) ?? byOfficial.set(official.id, new Map()).get(official.id)!;
    return mine.get(cycle) ?? mine.set(cycle, { reported: [0, 0, 0, 0, 0, 0], noticed: [0, 0, 0, 0, 0, 0], notices: 0, ownGifts: 0, ownLoans: 0, committees: new Set(), donors: new Map() }).get(cycle)!;
  };

  const covered = new Map<number, Report[]>();
  for (const r of reports) if (r.from) (covered.get(r.committee) ?? covered.set(r.committee, []).get(r.committee)!).push(r);

  const n = { receipts: 0, malformed: 0, superseded: 0, counted: 0, notices_inside_a_report: 0 };
  let newest = "";
  for await (const line of linesOf(dir, "Receipts")) {
    n.receipts++;
    const r = parseReceipt(line);
    if (!r) { n.malformed++; continue; }
    if (r.archived) { n.superseded++; continue; }
    n.counted++;
    if (r.day > newest && r.day <= opts.fileDate) newest = r.day;
    const official = owner.get(r.committee);
    if (!official || r.part < 1 || r.part > 5) continue;
    const amount = r.part === 3 && !r.cents ? r.loanCents : r.cents;
    const c = cycleFor(official, cycleOf(r.day)), notice = files.docs.get(r.doc)?.notice === true;
    c.committees.add(r.committee);
    (notice ? c.noticed : c.reported)[r.part]! += amount;
    if (notice) {
      c.notices++;
      if (covered.get(r.committee)?.some((x) => r.day >= x.from && r.day <= x.to)) n.notices_inside_a_report++;
    }
    if (r.part > 3) continue;
    const theirs = isOwn(official.name, r.last, r.first, generation.get(official.id)!);
    if (theirs) { if (r.part === 3) c.ownLoans += amount; else c.ownGifts += amount; }
    if (r.part === 3) continue;
    const { name, key } = donorName(r.last, r.first);
    let d = c.donors.get(key);
    if (!d) c.donors.set(own(key), d = { name: own(name), newest: own(r.day), cents: 0, gifts: 0, transferCents: 0, person: r.first !== "", own: theirs });
    else if (r.day > d.newest || (r.day === d.newest && name < d.name)) { d.name = own(name); d.newest = own(r.day); }
    d.cents += amount; d.gifts++;
    if (r.part === 2) d.transferCents += amount;
  }

  const reportsOf = new Map<string, Report[]>();
  for (const r of reports) { const id = owner.get(r.committee)!.id; (reportsOf.get(id) ?? reportsOf.set(id, []).get(id)!).push(r); }

  const totals: TotalsRow[] = [], donors: DonorRow[] = [];
  for (const o of officials) {
    const theirs = reportsOf.get(o.id) ?? [];
    for (const r of theirs) if (r.cycle) cycleFor(o, r.cycle).committees.add(r.committee);
    for (const [cycle, c] of [...(byOfficial.get(o.id) ?? [])].sort((a, b) => a[0] - b[0])) {
      const rs = theirs.filter((r) => r.cycle === cycle), key = { official_id: o.id, state: STATE, cycle };
      const stateTotal = sum(rs.map((r) => r.total)), stateItemized = sum(rs.map((r) => sum(r.itemized.slice(0, 4))));
      totals.push({
        ...key,
        committees: [...c.committees].sort((a, b) => a - b).map((id) => { const { name, status } = files.committees.get(id)!; return { id, name, status }; }),
        state_total_cents: stateTotal,
        contributions_cents: c.reported[1]!, transfers_in_cents: c.reported[2]!, loans_cents: c.reported[3]!, other_receipts_cents: c.reported[4]!, not_itemized_cents: stateTotal - stateItemized,
        in_kind_cents: c.reported[5]!, in_kind_not_itemized_cents: sum(rs.map((r) => r.inKind - r.itemized[4])),
        own_gifts_cents: c.ownGifts, own_loans_cents: c.ownLoans, named_donors: c.donors.size,
        reports_through: rs.reduce<string | null>((a, r) => (a === null || r.to > a ? r.to : a), null),
        notices: c.notices, notices_cents: sum(c.noticed.slice(0, 5)), notices_in_kind_cents: c.noticed[5]!,
        itemized_agrees: sum(c.reported.slice(0, 5)) === stateItemized, file_date: opts.fileDate,
      });
      topDonors(c.donors.values(), TOP_DONORS).forEach((d, i) => donors.push({ ...key, rank: i + 1, donor: d.name, kind: kindOf(d), amount_cents: d.cents, gifts: d.gifts }));
    }
  }
  const since = totals.filter((t) => t.cycle >= 2012), agree = (ts: TotalsRow[]) => ts.filter((t) => t.itemized_agrees).length;
  return {
    totals, donors, unmatched, reviewed_not_taken: notTaken,
    counts: {
      file_date: opts.fileDate, day: opts.day, officials: officials.length, won, ballot, with_a_committee: officials.length - unmatched.length, reviewed,
      ...n, newest_receipt: newest, pairs: totals.length, donor_rows: donors.length,
      agree: agree(totals), pairs_since_2012: since.length, agree_since_2012: agree(since),
    },
  };
}
