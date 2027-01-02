// scripts/lib/cc-reviews.mjs — the reviews the CC runner starts (cc-535, plan step
// s8a; the gap between two of a desk, cc-551, s8c): whether one may start, where the one
// in flight stands, what a day may hold, and what each desk's last one gave. Pure: no file is read and no command is run
// here. Which desk has reports due is reviewDue() in cc-queue.mjs; scripts/cc-runner.mjs
// gathers the inputs and carries out what this says; scripts/test-cc-reviews.mjs pins it.
// What a review itself does is docs/cc/REVIEW.md.

import { elapsed, shortUtc } from "./cc-queue.mjs";
import { readSession } from "./cc-runner.mjs";

/**
 * Whether the review session's boundary holds. While this is false the runner says a
 * review is due and starts none, and `review <desk>` refuses. True since cc-535's probe
 * (seven denials of seven) and one whole review in a scratch folder, which wrote nothing
 * outside it (docs/cc/reports/cc-535.md). A hole found later: set it to false on main.
 */
export const REVIEW_BOUNDARY_CLOSED = true;

const MIN = 60_000;
/** `ended`: how long a session may have stopped working before its review counts as ended; `input`: how long it may wait on a prompt. */
export const REVIEW_LIMITS = { ended: 10 * MIN, input: 30 * MIN, long: 120 * MIN };

const ccList = (cc) => cc.map((n) => `cc-${n}`).join(", ");

// ── the log ─────────────────────────────────────────────────────────────────

/** The machine's local day around an instant, in ms: from its midnight to the next. */
export function localDay(now) {
  const d = new Date(now);
  const midnight = (more) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + more).getTime();
  return { from: midnight(0), to: midnight(1) };
}

/**
 * runner.log → what the limits and the reviews need of it: how many runs and reviews
 * were started today, by the runner or by hand; every review that was started, with how
 * it ended; and which limits were already said today. It is read at every tick, so a
 * restart resets nothing. A start that failed is counted too: a session may be there.
 */
export function readHistory(text, now) {
  const day = localDay(now);
  const out = { day, runs: 0, reviews: 0, started: [], limitsSaid: [] };
  for (const line of String(text ?? "").split("\n")) {
    if (!/"event":"(start|review start|review over|review ended|limit)"/.test(line)) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Date.parse(e.at);
    const today = at >= day.from && at < day.to;
    if (e.event === "start" && today) out.runs++;
    if (e.event === "limit" && today) out.limitsSaid.push(e.kind);
    if (e.event === "review start") {
      if (today) out.reviews++;
      out.started.push({ desk: e.desk, cc: e.cc ?? [], launched_at: e.launched_at });
    }
    if (e.event === "review over" || e.event === "review ended") {
      const r = out.started.findLast((x) => x.launched_at === e.launched_at);
      if (r) r.end = { at: e.at, result: e.event === "review over" ? "reviewed" : "ended", ...(e.unmarked ? { unmarked: e.unmarked, why: e.why } : {}) };
    }
  }
  return out;
}

// ── the one in flight ───────────────────────────────────────────────────────

/** The background session of a review: the one review.launch names, else the newest of its name since the launch. */
export function reviewSession(launch, sessions) {
  const mine = (sessions ?? []).filter((s) => s && typeof s === "object" && s.kind !== "interactive");
  const from = Date.parse(launch.launched_at) - MIN;
  const named = mine.filter((s) => s.name === `review-${launch.desk}` && !(s.startedAt < from)).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return (launch.session && mine.find((s) => s.id === launch.session || String(s.sessionId ?? "").startsWith(launch.session))) || named[0] || null;
}

/**
 * Where the review in runner/review.launch stands.
 *
 *   launch    review.launch's body, { desk, cc, session, launched_at }; {} when there is none
 *   history   readHistory()'s answer: a review whose end is in the log is over
 *   reviewed  { <n>: the body of cc-<n>.reviewed } for the ones there are
 *   sessions  claude's list, or null when it could not be read: then no clock changes
 *   seen      what this returned as `seen` at the last tick, { reading, at }
 *
 * Returns { flight, seen, end }. `flight` is the review in flight, or null. `end` is
 * what the runner has to say and log now, once: { result: "reviewed" } when every
 * number is marked, or { result: "ended", unmarked, why, stop? } when its session
 * stopped working with a number unmarked, or waited on a prompt (`stop` is then the
 * session to stop). It stays in flight for the ten minutes before that is said.
 */
export function reviewNow({ launch, history, reviewed = {}, sessions, seen, now }) {
  const none = { flight: null, seen: undefined, end: null };
  if (!launch.desk || !Array.isArray(launch.cc) || history.started.some((r) => r.launched_at === launch.launched_at && r.end)) return none;
  const { desk, cc, launched_at } = launch;
  const unmarked = cc.filter((n) => !reviewed[n]);
  if (!unmarked.length) return { ...none, end: { desk, cc, launched_at, result: "reviewed" } };

  const session = reviewSession(launch, sessions);
  // With no list it reads as it did at the last tick; no clock then means it was at work.
  const reading = sessions ? readSession(session) : (seen?.was ?? "working");
  // Anything but work or a prompt is a session that does nothing more by itself, one that is gone included.
  const waits = reading === "needs input" ? "needs input" : "not working";
  const clock = !sessions ? seen : reading === "working" ? undefined : seen?.reading === waits ? { ...seen, was: reading } : { reading: waits, was: reading, at: now };
  const waited = clock ? now - clock.at : 0;
  const flight = { desk, cc, since: launched_at, reading, waited, unmarked, long: now - Date.parse(launched_at) > REVIEW_LIMITS.long };
  const ended = (why, more = {}) => ({ flight: null, seen: undefined, end: { desk, cc, launched_at, result: "ended", unmarked, why, ...more } });
  if (sessions && clock) {
    if (waits === "needs input" && waited >= REVIEW_LIMITS.input) return ended("it waited on a prompt", { stop: session.id ?? session.sessionId });
    if (waits === "not working" && waited >= REVIEW_LIMITS.ended) return ended(session ? "its session stopped working" : "its session is not in claude's list");
  }
  return { flight, seen: clock, end: null };
}

// ── whether one may start ───────────────────────────────────────────────────

/** Why no more of a kind starts today, or null. `kind` is `runs` or `reviews`. */
export function limitProblem(kind, { history, config }) {
  const max = kind === "runs" ? config.maxStartsPerDay : config.maxReviewsPerDay;
  return history[kind] >= max ? `${history[kind]} ${history[kind] === 1 ? kind.slice(0, -1) : kind} started today, and ${kind === "runs" ? "maxStartsPerDay" : "maxReviewsPerDay"} is ${max}: none until ${shortUtc(new Date(history.day.to).toISOString())}` : null;
}

/**
 * Why a desk's review waits for the gap after its last one, or null (cc-551). Only a due
 * whose one reason is a drain waits: a stopped run, a verify FAIL or a report four hours
 * old does not. The last one is the newest the log has for that desk, whoever started it.
 */
export function gapProblem({ desk, reasons }, { history, config, now }) {
  if (reasons.some((r) => r !== "drained")) return null;
  const last = Date.parse(history.started.findLast((r) => r.desk === desk)?.launched_at);
  const until = last + config.minReviewGapMinutes * MIN;
  if (!(now < until)) return null; // no review before this one is NaN, and no wait
  const [began, next] = [last, until].map((ms) => shortUtc(new Date(ms).toISOString()));
  const [day, time] = next.split(" ");
  return `the last review of ${desk} began at ${began}: the next is not before ${began.startsWith(day) ? time : next}, unless a run stops or fails verify`;
}

/**
 * Each desk with a review due, and why the runner starts none there: [{ desk, cc, why, gap? }].
 * At most one has `why: null`. That one starts. `gap` is true where `why` is gapProblem()'s.
 *
 * A batch is the desk and its numbers. One is not started again, and neither is what is
 * left of one: if the runner has started a review of every number in it before, nothing
 * in it is new.
 */
export function reviewStarts({ due, config, flight = null, history, now, paused = false, boundaryClosed = REVIEW_BOUNDARY_CLOSED }) {
  let taken = flight?.desk;
  return due.map(({ desk, cc, began, reasons }) => {
    const gap = gapProblem({ desk, reasons }, { history, config, now });
    const before = new Set(history.started.filter((r) => r.desk === desk).flatMap((r) => r.cc));
    const why = !boundaryClosed
      ? "the review boundary is marked open in the code (REVIEW_BOUNDARY_CLOSED)"
      : !config.reviewDesks.includes(desk)
        ? `reviewDesks in config.json does not name ${desk}`
        : paused
          ? "paused"
          : cc.every((n) => before.has(n))
            ? "a review of these was started before"
            : began
              ? `a review of some of them began at ${shortUtc(began)}`
              : gap
                ? gap
                : taken
                  ? `the review of ${taken} is not over`
                  : limitProblem("reviews", { history, config });
    if (!why) taken = desk;
    return { desk, cc, why, ...(gap && why === gap ? { gap: true } : {}) };
  });
}

/** `due` with the gap that keeps a desk's review from starting, where `starts` (reviewStarts()'s answer) says it is that. */
export const withGaps = (due, starts) =>
  due.map((d) => {
    const s = starts.find((x) => x.desk === d.desk && x.gap);
    return s ? { ...d, held: s.why } : d;
  });

/** `due` with the numbers that the runner's last review of that desk left unmarked. */
export function withLeftovers(due, history) {
  return due.map((d) => {
    const last = history.started.findLast((r) => r.desk === d.desk);
    const left = last?.end?.result === "ended" ? last.end.unmarked.filter((n) => d.cc.includes(n)) : [];
    return left.length ? { ...d, unmarked: left } : d;
  });
}

// ── what the board shows ────────────────────────────────────────────────────

/**
 * Each desk's last review, whoever made it: { <desk>: { at, cc, result, … } }. One that
 * marked its reports is read from the .reviewed files, with its handoff and how many
 * items wait on Craig; one that ended without marking, from the log.
 */
export function lastReviews(history, reviewed) {
  const last = {};
  const put = (desk, entry) => {
    if (!last[desk] || Date.parse(entry.at) > Date.parse(last[desk].at)) last[desk] = entry;
  };
  const files = Object.entries(reviewed).filter(([, r]) => typeof r.desk === "string" && !Number.isNaN(Date.parse(r.reviewed_at)));
  for (const [, r] of files) {
    const batch = files.filter(([, x]) => x.desk === r.desk && x.handoff === r.handoff && x.by === r.by);
    const count = Math.max(...batch.map(([, x]) => (Number.isInteger(x.for_craig) ? x.for_craig : -1)));
    put(r.desk, { at: r.reviewed_at, cc: batch.map(([n]) => Number(n)), result: "reviewed", handoff: r.handoff ?? null, for_craig: count < 0 ? null : count });
  }
  for (const r of history.started) if (r.end?.result === "ended") put(r.desk, { at: r.end.at, cc: r.cc, result: "ended", unmarked: r.end.unmarked });
  return last;
}

/** The `reviews` key of status.json. */
export function reviewsStatus({ flight, history, reviewed, config }) {
  return {
    now: flight ? { desk: flight.desk, cc: flight.cc, since: flight.since, reading: flight.reading } : null,
    last: lastReviews(history, reviewed),
    today: { runs: history.runs, max_runs: config.maxStartsPerDay, reviews: history.reviews, max_reviews: config.maxReviewsPerDay, ends: new Date(history.day.to).toISOString() },
  };
}

// ── text ────────────────────────────────────────────────────────────────────

/** The one in flight, as watch and `status` say it. */
export function flightText(f, now) {
  const stands =
    f.reading === "working" ? "working" : f.reading === "needs input" ? `needs input for ${elapsed(f.waited)}` : `its session has stopped, and ${ccList(f.unmarked)} is not marked · ${elapsed(f.waited)}`;
  return `review of ${f.desk} in flight · ${ccList(f.cc)} · ${elapsed(now - Date.parse(f.since))}${f.long ? " · long" : ""} · ${stands}`;
}

/** How one ended, as watch says it. `last` is that desk's entry of lastReviews(). */
export function endText(end, last) {
  if (end.result === "reviewed") {
    const more = [last?.for_craig === null || last?.for_craig === undefined ? "" : `${last.for_craig} for Craig`, last?.handoff ?? ""].filter(Boolean);
    return [`review of ${end.desk} is over: ${ccList(end.cc)}`, ...more].join(" · ");
  }
  return `review of ${end.desk} ended without marking ${ccList(end.unmarked)}: ${end.why}. The runner does not start it again; you can: pnpm cc:runner review ${end.desk}`;
}
