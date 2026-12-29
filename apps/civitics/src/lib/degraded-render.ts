/**
 * FIX-1227 — a render whose reads degraded must not be the cached one.
 *
 * ── Which page calls which
 *
 * A page is rendered in one of two ways, and each has its own way to refuse.
 *
 *   assertRenderNotDegraded()  a `revalidate` page that is NOT rendered per
 *     request: the [id] pages of officials, proposals, institutions,
 *     jurisdictions, districts, donors and meetings, and /franklin. Its
 *     noStore() ends the ISR render, as measured below.
 *   assertListLoaded()         an index that is rendered per request, because it
 *     reads `searchParams` (/officials, /proposals, /institutions,
 *     /jurisdictions; FIX-1570) or is `force-dynamic` (/agencies, /commons,
 *     /investigations; FIX-1575). There noStore() ends nothing: the answer was a
 *     200, next.config.mjs stamps s-maxage=300 on it by path, and "0 officials"
 *     was held for everyone. A page cannot set its own header, so its status is
 *     the only lever: when the list the page is about did not load, this throws
 *     and the answer is a 500, which Vercel does not hold. A read that is not
 *     the list is left out of the page, which is served and held.
 *
 * The throw is a 500 only while nothing above the page streams: a `loading.tsx`
 * beside one of these pages sends the 200 first. Keep it out
 * (check:render-timeouts fails on one). Below the page's own awaited list a
 * boundary is safe: the first byte leaves when everything outside a boundary is
 * ready, so the list has settled by then (measured on `next start`, cc-513; what
 * is read late goes through extra.ts and components/Late.tsx). An in-app click
 * asks for the page's payload, whose 200 always leaves first, so next.config.mjs
 * keeps that answer out of the edge cache for these seven (and nothing at all of
 * /investigations, which shows its viewer their own; FIX-1583).
 *
 * `withDbTimeout` resolves `{ data: null, error }` when a read runs out of
 * time — it never throws — and every page folds that into `.data ?? []`. On a
 * `revalidate = 300` page that render used to be cached and served for five
 * minutes as empty lists and zero stats, indistinguishable from a real empty
 * record (cc-161 read 5: a locked donor page rendered MISS with Donors=0, then
 * HIT with the same zeros after the lock was gone). So `withDbTimeout` records
 * each read that did not complete into this request's sink, and each
 * `revalidate` page calls `assertRenderNotDegraded()` once, after its reads.
 *
 * ── What the helper's `noStore()` does on these pages (measured, cc-161 read 6)
 *
 * `unstable_noStore()` inside an ISR render throws DynamicServerError, and
 * next@14.2.35 answers that render with "Page changed from static to dynamic
 * at runtime":
 *   - FIRST render of a path (nothing cached yet): HTTP 500, Next's bare
 *     "500: Internal Server Error" page, `Cache-Control: private, no-cache,
 *     no-store, max-age=0, must-revalidate`, not cached. The next request
 *     re-renders.
 *   - BACKGROUND revalidation of a cached path: the visitor gets the last good
 *     page (`x-nextjs-cache: STALE`); the failed revalidation shortens the entry
 *     to `s-maxage=3`, and the next request retries.
 * A `loading.tsx` above the page changes neither: an ISR render is buffered
 * whole before it is cached, so the Suspense boundary never streams a 200.
 * A plain `throw` measured identical (500, private no-store, uncached) with and
 * without one, so the helper does not ALSO throw — one mechanism.
 *
 * next.config.mjs stamps `CDN-Cache-Control: public, s-maxage=300` on these
 * prefixes whatever the status (the 500 above carried it). It is inert on the
 * 500 (FIX-1229): Cloudflare does not hold pages at all (`cf-cache-status:
 * DYNAMIC`), and Vercel's edge caches only 200/404/410/3xx. See the comment
 * above headers() in next.config.mjs.
 *
 * ── Why the sink is request-scoped (and only inside a render)
 *
 * `requestDegradedSink` is React `cache()`. Next's vendored react-server
 * installs its cache dispatcher once per process and runs every render inside
 * `requestStorage.run(request, …)` (AsyncLocalStorage), so within a page render
 * — across awaits and the timers `withDbTimeout` sets — it returns that
 * request's own sink. Outside a render (a Route Handler, a build step, a unit
 * test) there is no request in that storage, `resolveCache()` hands back a new
 * Map, and every call gets a fresh throwaway sink: nothing is shared, and
 * nothing is recorded that anyone reads. So this is page-only by construction;
 * code outside a render passes a sink explicitly. There is no module-level
 * mutable state.
 */

import { cache } from "react";
import { unstable_noStore } from "next/cache";
import { ListNotLoadedError } from "./list-not-loaded";
import { isTransientReadError } from "./person-records";

export interface DegradedRead {
  label: string;
  reason: string;
}

export interface DegradedSink {
  reads: DegradedRead[];
}

export function createDegradedSink(): DegradedSink {
  return { reads: [] };
}

// Stable react@18.3.1 — what the plain-node unit tests load — exports no
// `cache`; only Next's vendored react-server build does. The fallback is the
// same call-through React itself does when there is no request.
const requestScoped: <F extends (...args: never[]) => unknown>(fn: F) => F =
  typeof cache === "function" ? cache : (fn) => fn;

/** This request's sink inside a page render; a fresh one per call outside it. */
export const requestDegradedSink = requestScoped(createDegradedSink);

export function recordDegradedRead(
  label: string | undefined,
  reason: string,
  sink: DegradedSink = requestDegradedSink(),
): void {
  sink.reads.push({ label: label ?? "(unlabelled)", reason });
}

/**
 * Call ONCE per `revalidate` page that is not rendered per request, after its
 * data phase (an index that is calls assertListLoaded). If any read recorded a
 * degradation, log it and opt this render out of Next's cache with
 * `noStore()` — which, on an ISR render, ends it (see the header). Returns the
 * degraded reads (empty on a healthy render).
 */
export function assertRenderNotDegraded(
  options: { sink?: DegradedSink; noStore?: () => void } = {},
): readonly DegradedRead[] {
  const sink = options.sink ?? requestDegradedSink();
  if (sink.reads.length === 0) return [];
  const what = sink.reads.map((r) => `${r.label} (${r.reason})`).join(", ");
  console.error(`[degraded-render] ${sink.reads.length} read(s) did not complete: ${what} — this render is not cached`);
  (options.noStore ?? unstable_noStore)();
  return sink.reads;
}

// ── FIX-1570: a page rendered per request ───────────────────────────────────

/** One of the page's own reads that gave no list. `late`: it ran out of time, or never got an answer. */
export interface LostRead {
  label: string;
  reason: string;
  late: boolean;
}

export interface OwnList<T> {
  rows: T[];
  /** How many the list holds; null when the read gave no list, or did not say. */
  total: number | null;
  /** The page asked for is past the last one: the list loaded, and this part of it is not there. */
  pastEnd: boolean;
  lost: LostRead[];
}

/** PostgREST: the offset is past the last row. Its details carry the total. */
const PAST_THE_END = "PGRST103";
/** Postgres: a filter's value is not one of the enum's, so nothing can match it. */
const NO_SUCH_VALUE = "22P02";

export function lostRead(label: string, error: unknown): LostRead {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const reason = [code, message].filter((v) => typeof v === "string" && v !== "").join(" ") || "no answer";
  return { label, reason, late: isTransientReadError(error) };
}

/**
 * The answer of a page's own list read, which asked for a count. Nothing here
 * turns a failed read into an empty list or a zero: it is `lost`, for
 * assertListLoaded(). A list without the count it was asked for is lost too.
 */
export function ownList<T>(
  label: string,
  res: { data: T[] | null; count?: number | null; error?: unknown },
): OwnList<T> {
  const none: OwnList<T> = { rows: [], total: null, pastEnd: false, lost: [] };
  const error = res.error as { code?: unknown; details?: unknown } | null | undefined;
  if (error?.code === PAST_THE_END) {
    const held = /only (\d+) rows/.exec(String(error.details ?? ""))?.[1];
    return { ...none, total: held === undefined ? null : Number(held), pastEnd: true };
  }
  if (error?.code === NO_SUCH_VALUE) return { ...none, total: 0 };
  if (error || res.data === null) return { ...none, lost: [lostRead(label, error)] };
  if (typeof res.count !== "number" || !Number.isFinite(res.count)) return { ...none, rows: res.data, lost: [{ label: `${label} count`, reason: "no count", late: true }] };
  return { rows: res.data, total: res.count, pastEnd: false, lost: [] };
}

/**
 * Call ONCE per index that is rendered per request, once its own list has
 * settled and before anything late is drawn. `lost` is what the page's own list
 * reads gave none of; every read that did not complete by then is logged by name
 * (a later one logs itself, supabase-check.ts), and a lost list ends the render
 * with a 500.
 */
export function assertListLoaded(lost: readonly LostRead[], options: { sink?: DegradedSink } = {}): void {
  const own = new Set(lost.map((r) => r.label));
  const extras = (options.sink ?? requestDegradedSink()).reads.filter((r) => !own.has(r.label));
  const all = [...lost, ...extras];
  if (all.length === 0) return;
  const what = all.map((r) => `${r.label} (${r.reason})`).join(", ");
  console.error(
    `[degraded-render] ${all.length} read(s) did not complete: ${what} — ` +
      (lost.length > 0 ? "the page's own list is one of them: answering 500" : "the page is served without them"),
  );
  if (lost.length === 0) return;
  const named = lost.map((r) => r.label).join(", ");
  if (lost.some((r) => r.late)) throw new ListNotLoadedError(named);
  throw new Error(`the page's own list could not be read: ${named}`);
}
