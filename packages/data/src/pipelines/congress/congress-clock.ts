/**
 * FIX-1552 — which Congress a run reads, by the clock.
 *
 * A Congress begins at noon Eastern on 3 January of its odd year, 17:00Z: the
 * 120th on 2027-01-03. Until this file the nightly read a literal 119 and would
 * have gone on reading it, with every night `complete` and no 120th bill or
 * roll ever asked for (docs/audits/2026-12-25-congress-turn.md).
 *
 * Every function takes the real instant. The nightly's own day is the next UTC
 * day (its Saturday 2027-01-02 run is nominally 01-03, and starts 20 hours
 * before the turn), so a day never decides here.
 *
 * agency-leadership's `congressOn` answers the same question by the day; the
 * two agree on every day but the turn's own (congress-clock.test.ts).
 */

const DAY_MS = 86_400_000;

/** The instant a Congress begins, and the one before it ends. */
export function congressStartMs(congress: number): number {
  return Date.UTC(1787 + 2 * congress, 0, 3, 17);
}

/** The Congress sitting at an instant. */
export function sittingCongress(at: Date): number {
  const congress = Math.floor((at.getUTCFullYear() - 1787) / 2);
  return at.getTime() < congressStartMs(congress) ? congress - 1 : congress;
}

/**
 * How long the Congress before is read beside a new one: its last rolls are
 * posted late, and a bill it passed in December is signed in January, which
 * reaches the stored bill only through its own Congress's bills list.
 */
export const BOTH_FOR_DAYS = 60;

/** The Congresses the nightly reads, in order: the sitting one, then for its first 60 days the one before. */
export function listedCongresses(at: Date): number[] {
  const sitting = sittingCongress(at);
  return at.getTime() < congressStartMs(sitting) + BOTH_FOR_DAYS * DAY_MS ? [sitting, sitting - 1] : [sitting];
}

/** Every Congress from `first` to the sitting one: the hand-run backfill's list. */
export function congressesSince(first: number, at: Date): number[] {
  return Array.from({ length: Math.max(0, sittingCongress(at) - first + 1) }, (_, i) => first + i);
}

export interface CongressSession {
  session: 1 | 2;
  /** The session's calendar year: the House Clerk files its rolls under it. */
  year: number;
}

/**
 * A Congress's sessions that have begun: the first with the Congress, the
 * second at 00:00Z on 1 January of the even year. A session still ahead has no
 * roll to ask for.
 */
export function sessionsBegun(congress: number, at: Date): CongressSession[] {
  const first = 1787 + 2 * congress;
  const out: CongressSession[] = [];
  if (at.getTime() >= congressStartMs(congress)) out.push({ session: 1, year: first });
  if (at.getTime() >= Date.UTC(first + 1, 0, 1)) out.push({ session: 2, year: first + 1 });
  return out;
}

/** Whether the session of a year is over: it can sit until 17:00Z on 3 January of the next. */
export function sessionEnded(year: number, at: Date): boolean {
  return at.getTime() >= Date.UTC(year + 1, 0, 3, 17);
}

/** `CONGRESS_OVERRIDE`: the one Congress a hand-run votes run reads, or null when it is not set. */
export function congressOverride(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env["CONGRESS_OVERRIDE"];
  return raw === undefined ? null : Number(raw);
}

/** One Congress of a votes run. */
export interface CongressToRead {
  congress: number;
  sessions: CongressSession[];
  /** FIX-1467: refuse a roll too few of whose recorded votes resolve. */
  refuseShort: boolean;
}

/**
 * What one votes run reads, asked once when it starts. The nightly reads every
 * listed Congress and refuses a short roll in each. Under `CONGRESS_OVERRIDE`
 * it reads that one alone, and refuses only when it is the sitting one: a 117th
 * roll resolves about 60 % until former members have rows (FIX-1464).
 */
export function congressesOfRun(at: Date, override: number | null = congressOverride()): CongressToRead[] {
  if (override !== null) {
    return [{ congress: override, sessions: sessionsBegun(override, at), refuseShort: override === sittingCongress(at) }];
  }
  return listedCongresses(at).map((congress) => ({ congress, sessions: sessionsBegun(congress, at), refuseShort: true }));
}
