import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit, type RateLimitBucket } from "@/lib/ratelimit";
import { getClientIp } from "@/lib/client-ip";
import { LIMITER_HEALTH_PATH, answerLimiterHealth } from "@/lib/limiter-health";
import { createRedirectResolver } from "@/lib/official-redirects";
import { createInstitutionSlugResolver } from "@/lib/institution-slug-redirects";
import { createPersonRedirectResolver, decideOfficialRedirect } from "@/lib/person-redirects";
import {
  ORIGIN_AUTH_HEADER,
  ORIGIN_CHECK_HEADER,
  ORIGIN_MISS_SAMPLE_RATE,
  aliasRedirectTarget,
  createSampler,
  decideAliasRedirect,
  decideOriginAuth,
  formatOriginLogLine,
  parseOriginAuthMode,
  provedCloudflare,
  withoutOriginAuthHeader,
  type OriginAuthDecision,
} from "@/lib/origin-auth";

// ---------------------------------------------------------------------------
// Bot pattern filtering
// ---------------------------------------------------------------------------

const BOT_PATTERNS = [
  /\.php$/i,
  /wp-content/i,
  /wp-admin/i,
  /wp-login/i,
  /xmlrpc/i,
  /\.env$/i,
  /\.git\//i,
  /actuator/i,
  /solr/i,
  /\.asp(x?)$/i,
  /\.cgi$/i,
  /phpmyadmin/i,
  /\.sql$/i,
  /admin\/config/i,
  /shell\.php/i,
];

// ---------------------------------------------------------------------------
// Durable edge rate limiter (FIX-570)
//
// The per-IP counters live in Upstash Redis (src/lib/ratelimit.ts) so they span
// edge instances/regions and survive cold starts — the distributed upgrade this
// file's previous in-memory `Map` comment always named. checkRateLimit FAILS
// OVER, never open (FIX-1038): if the Upstash env is absent or Upstash errors,
// it degrades to a per-instance in-memory limiter with the same bucket caps —
// never to allow-all — and it never throws, so middleware builds and serves
// with UPSTASH_* unset. The per-user DB caps in FIX-569 remain the integrity
// control behind it.
//
// NB on auth: the browser's signInWithOtp call goes straight to Supabase GoTrue,
// not through this app, so the OTP-send throttle can't live here — it's enforced
// by the auth/actions.ts preflight (FIX-568) + Supabase `[auth.rate_limit]`.
// /auth/* requests that DO reach middleware are magic-link callbacks, which must
// never be throttled, so this limiter intentionally skips them.
// ---------------------------------------------------------------------------

// Participation write surfaces the edge backstops: /api/comments, /api/positions,
// /api/statements and their nested /[id]/rate, /[id]/flag, /[id]/vote children,
// and /api/data-flags (FIX-401; its per-user cap is the table's trigger).
// Reads of these same paths (GET comment/statement lists) are NOT bucketed — only
// the mutating verbs are, so normal browsing isn't throttled by the write limit.
const WRITE_PATH_RE = /^\/api\/(comments|positions|statements|data-flags)(\/|$)/;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// FIX-1482: the officials page's paged votes read. A public, edge-cached JSON
// GET the Votes tab fetches on "Load more" and on each filter — the class of
// read the graph bucket already limits (60/min per client), not a page render.
// cc-414: the Bills tab's /api/officials/[id]/bills is the same class of read.
const OFFICIAL_VOTES_RE = /^\/api\/officials\/[^/]+\/(votes|bills)\/?$/;

// SSR entity DETAIL pages (FIX-637). Each of these renders the full per-entity
// fan-out, and the 2026-06-21 crawl walked hundreds of distinct IDs across them.
// Matches a collection prefix followed by at least one more path segment, so the
// per-entity detail page (and its sub-routes) is bucketed but the cheap, few
// param-free list pages (/officials, /jurisdictions, …) are NOT. agencies uses a
// [slug] segment; the rest are [id]. donors/initiatives/investigations are the
// same render-fan-out class as the enumerated routes, so they're bucketed too.
const ENTITY_PAGE_RE =
  /^\/(jurisdictions|officials|proposals|institutions|agencies|districts|meetings|donors|initiatives|investigations)\/[^/]+/;

// FIX-683: the high-cardinality LEAF families — /jurisdictions/*, /districts/*,
// /officials/* — carry the ~10k empty district/county/official shells a
// non-compliant crawler walks id-by-id, each cold-reading the heavy
// get_jurisdiction_page/get_official_page RPC. They get the STRICTER entity_leaf
// bucket instead of (not in addition to) entity_pages, so a leaf GET costs one
// Upstash check, not two.
const LEAF_PAGE_RE = /^\/(jurisdictions|districts|officials)\/[^/]+/;

// FIX-797: identify router/browser prefetches and RSC fetches. Spoofable by
// design — a spoofed marker only moves the caller into the (still capped)
// entity_prefetch bucket, never past limiting.
//
// IMPORTANT (verified on prod, 2026-07-11, two probe rounds against the live
// deploys): the ENTIRE Next RSC protocol surface is invisible to middleware
// on Vercel — Next-Router-Prefetch, x-middleware-prefetch and the bare `rsc`
// header are stripped at the edge, and the `_rsc` query param is stripped
// from nextUrl by Next's own middleware adapter (internal-param
// normalization). Probes carrying each of them 429'd in the strict bucket
// while Sec-Purpose probes passed. The load-bearing markers are therefore
// the Sec-* fetch-metadata headers, which browsers ALWAYS attach and page
// JS cannot forge or remove (forbidden header names), and which Vercel
// demonstrably forwards:
//   - Sec-Fetch-Dest: empty — every fetch()-issued request, which is what
//     the App Router's prefetches AND soft navigations are. A document
//     navigation (and a crawler walking pages) is `document` or absent →
//     stays in the strict bucket.
//   - Sec-Purpose / Purpose: prefetch — <link rel=prefetch> and speculation
//     -rules loads.
// The Next protocol headers are kept below for self-hosted/local parity,
// where no edge strips them.
function isPrefetchRequest(request: NextRequest): boolean {
  return (
    request.headers.get("sec-fetch-dest") === "empty" ||
    (request.headers.get("sec-purpose") ?? "").includes("prefetch") ||
    (request.headers.get("purpose") ?? "").includes("prefetch") ||
    request.headers.get("next-router-prefetch") === "1" ||
    request.headers.get("x-middleware-prefetch") === "1" ||
    request.headers.get("rsc") === "1"
  );
}

/**
 * Classify a request into a rate-limit bucket, or null to skip. Reads are
 * method-agnostic (preserved from the prior limiter); the `write` bucket applies
 * only to mutating verbs on the participation routes; `entity_pages` applies only
 * to GETs of the per-entity detail pages.
 */
function getRateLimitBucket(
  path: string,
  method: string,
  prefetch: boolean,
): RateLimitBucket | null {
  if (path.startsWith("/api/search")) return "search";
  // AI narrative route is more expensive — stricter limit.
  if (path.startsWith("/api/graph/narrative")) return "graph_ai";
  if (path.startsWith("/api/graph")) return "graph";
  if (OFFICIAL_VOTES_RE.test(path)) return "graph";
  if (WRITE_METHODS.has(method) && WRITE_PATH_RE.test(path)) return "write";
  // Coarse per-IP cap on SSR entity detail-page renders (FIX-637). GET only — a
  // crawl is GETs; never bucket a participation POST behind this read limit.
  // FIX-683: the leaf families get the stricter entity_leaf bucket first; the
  // rest fall through to entity_pages. Order matters — leaf check precedes.
  // FIX-797: prefetch-tagged GETs of EITHER family go to the separate generous
  // entity_prefetch bucket, so a link-dense page's prefetch burst can't drain
  // the navigation caps and 429 the human's own clicks. Real navigations
  // (no prefetch header) keep the strict caps.
  if (method === "GET") {
    if (LEAF_PAGE_RE.test(path) || ENTITY_PAGE_RE.test(path)) {
      if (prefetch) return "entity_prefetch";
      return LEAF_PAGE_RE.test(path) ? "entity_leaf" : "entity_pages";
    }
  }
  return null;
}

function rateLimitResponse(retryAfterSec: number): NextResponse {
  return new NextResponse(
    JSON.stringify({ error: "Too many requests. Please slow down." }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(retryAfterSec),
        "X-RateLimit-Limit": "see bucket",
        "X-RateLimit-Remaining": "0",
        // FIX-797: a 429 must NEVER be shared-cache-eligible. Config headers()
        // rules are status-blind, so before FIX-796 the cdnHot catch-all
        // stamped 429s on cacheable paths; these explicit no-store headers
        // make it unambiguous at the response itself regardless of any
        // path-matched config rule.
        "Cache-Control": "no-store",
        "CDN-Cache-Control": "no-store",
        "Vercel-CDN-Cache-Control": "no-store",
      },
    }
  );
}

// ---------------------------------------------------------------------------
// Origin auth (FIX-1305)
//
// Two doors reach this origin without passing Cloudflare (cc-229 §G1): the
// civitics-civitics.vercel.app alias, and Vercel's anycast IP with
// `Host: www.civitics.com`. Deployment Protection cannot close the alias
// without also gating www (both are public production domains). The decisions
// are in src/lib/origin-auth.ts; this file reads headers and answers.
//
// D0 alias: the alias host is 308'd to www.civitics.com before anything else.
//    The 10-12 crawl was four search engines on that mirror; www is where the edge sees them.
// D2 mode: ORIGIN_AUTH_MODE off | report | enforce, default off. Forced off
//    outside production and when ORIGIN_AUTH_SECRET is unset (passes, warns once).
// D3 placement: the check runs before the BOT_PATTERNS 404 and checkRateLimit,
//    so a refused request costs zero Upstash commands and zero origin work.
// D4 exemption: /api/cron/* only — Vercel's scheduler calls it directly, and
//    each route's CRON_SECRET bearer gate is what makes that safe.
// D5 enforce: 403 {"error":"origin"} with the 429's no-store trio, so a
//    refusal is never shared-cache-eligible.
// D6 report: `x-civitics-origin-check: miss` on whatever is returned, and a
//    warn on the first miss then 1-in-100 per isolate; enforce logs `refused`.
// Landed in report mode (cc-230); cc-231 read 24 h of the log and flipped
// ORIGIN_AUTH_MODE to enforce. forwardRequest() strips the header, so no route
// handler ever sees the secret.
// ---------------------------------------------------------------------------

const originLogSampled = createSampler(ORIGIN_MISS_SAMPLE_RATE);
const originWarnedOnce = new Set<string>();

function warnOriginOnce(key: string, message: string): void {
  if (originWarnedOnce.has(key)) return;
  originWarnedOnce.add(key);
  console.warn(`[origin-auth] ${message}`);
}

/** D2: a misconfiguration turns the check off; say so once per isolate rather than never. */
function warnOnOriginMisconfig(
  setting: ReturnType<typeof parseOriginAuthMode>,
  origin: OriginAuthDecision,
): void {
  if (setting.reason === "unknown") {
    const raw = JSON.stringify(process.env["ORIGIN_AUTH_MODE"]);
    warnOriginOnce("mode", `ORIGIN_AUTH_MODE=${raw} is not off|report|enforce — check is OFF`);
  }
  if (origin.reason === "no-secret") {
    warnOriginOnce("secret", `ORIGIN_AUTH_MODE=${setting.mode} but ORIGIN_AUTH_SECRET is unset — check is OFF`);
  }
}

function noteOrigin(request: NextRequest, path: string, verb: "miss" | "refused"): void {
  if (!originLogSampled()) return;
  console.warn(
    formatOriginLogLine({
      verb,
      host: request.headers.get("host"),
      path,
      method: request.method,
      cfRay: request.headers.has("cf-ray"),
      ua: request.headers.get("user-agent"),
    }),
  );
}

function aliasRedirectResponse(request: NextRequest): NextResponse {
  return NextResponse.redirect(aliasRedirectTarget(request.nextUrl.pathname, request.nextUrl.search), {
    status: 308,
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}

/** Hand the request to the app. The one NextResponse.next(): the secret header stops here (cc-231). */
function forwardRequest(request: NextRequest): NextResponse {
  return NextResponse.next({ request: { headers: withoutOriginAuthHeader(request.headers) } });
}

function originRefusedResponse(): NextResponse {
  return new NextResponse(JSON.stringify({ error: "origin" }), {
    status: 403,
    headers: {
      "Content-Type": "application/json",
      // Same trio as the 429 (FIX-797): a refusal is never shared-cache-eligible.
      "Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      "Vercel-CDN-Cache-Control": "no-store",
    },
  });
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

// Canonical UUID v-any shape, case-insensitive. Shared by the agency redirect
// (FIX-418) and the jurisdiction 404 guard (FIX-433).
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// FIX-418: /agencies/<uuid> → /institutions/<uuid> as a request-level 308.
// Doing this in middleware (rather than in the [slug] page's redirect()) gives
// a true HTTP 308 status — when redirect() runs inside a Suspense boundary, it
// degrades to a meta-refresh + 200, which Google still honors but the prompt
// wanted a real permanent HTTP redirect for SEO.
const AGENCY_UUID_PATH_RE =
  /^\/agencies\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

// FIX-1278: one resolver per edge isolate, so its cached list is shared by
// every request the isolate serves (src/lib/official-redirects.ts).
const officialRedirects = createRedirectResolver({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
});

// FIX-1283: the same shape over governing_bodies.slug → id
// (src/lib/institution-slug-redirects.ts).
const institutionSlugs = createInstitutionSlugResolver({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
});

// FIX-1475 (cc-370): the same shape over a person's other records → the
// person's page (src/lib/person-redirects.ts).
const personRedirects = createPersonRedirectResolver({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
});

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  // ── FIX-1305 D0: the vercel.app alias → www.civitics.com (308) ────────────
  if (decideAliasRedirect({ host: request.headers.get("host"), path }).redirect) {
    return aliasRedirectResponse(request);
  }

  // ── FIX-1305: origin auth — did this come through Cloudflare? ─────────────
  const setting = parseOriginAuthMode(process.env["ORIGIN_AUTH_MODE"]);
  const origin = decideOriginAuth({
    path,
    headerValue: request.headers.get(ORIGIN_AUTH_HEADER),
    secret: process.env["ORIGIN_AUTH_SECRET"],
    mode: setting.mode,
    vercelEnv: process.env["VERCEL_ENV"],
  });
  warnOnOriginMisconfig(setting, origin);
  if (origin.action === "refuse") {
    noteOrigin(request, path, "refused");
    return originRefusedResponse();
  }
  if (origin.action === "report") noteOrigin(request, path, "miss");

  // ── FIX-1401: key the limiter on cf-connecting-ip only with proof ─────────
  // enforce + the origin secret matched (src/lib/client-ip.ts says why).
  const trustCfConnectingIp = provedCloudflare({
    headerValue: request.headers.get(ORIGIN_AUTH_HEADER),
    secret: process.env["ORIGIN_AUTH_SECRET"],
    mode: setting.mode,
    vercelEnv: process.env["VERCEL_ENV"],
  });

  // ── FIX-1402: the limiter's health block, from the limiter's own isolate ──
  // An edge route is a separate bundle with its own ratelimit.ts state, so the
  // middleware answers this path itself (src/lib/limiter-health.ts). It is
  // `cron-exempt` above, so it never reaches here as a report miss.
  if (path === LIMITER_HEALTH_PATH) {
    return answerLimiterHealth(request.headers, process.env["CRON_SECRET"], { trustCfConnectingIp });
  }

  const response = await routeRequest(request, path, trustCfConnectingIp);
  if (origin.action === "report") response.headers.set(ORIGIN_CHECK_HEADER, "miss");
  return response;
}

/** Everything after the origin decisions. Every return is a NextResponse, so D6 can stamp it. */
async function routeRequest(
  request: NextRequest,
  path: string,
  trustCfConnectingIp: boolean,
): Promise<NextResponse> {
  // ── Bot pattern filtering ──────────────────────────────────────────────────
  if (BOT_PATTERNS.some((p) => p.test(path))) {
    return new NextResponse(null, { status: 404 });
  }

  // ── FIX-418: /agencies/<uuid> → /institutions/<uuid> (308) ────────────────
  const agencyMatch = AGENCY_UUID_PATH_RE.exec(path);
  if (agencyMatch) {
    const dest = request.nextUrl.clone();
    dest.pathname = `/institutions/${agencyMatch[1]}`;
    return NextResponse.redirect(dest, 308);
  }

  // ── FIX-433: /jurisdictions/<malformed> → true 404 ──────────────────────────
  // Page-level notFound() degrades to a 200 under loading.tsx Suspense (same
  // root cause as the FIX-418 redirect). Validating UUID format here, before
  // streaming starts, returns a real HTTP 404 for malformed paths. A
  // well-formed UUID with no matching row still falls through to the page and
  // returns 200 + the not-found UI — by design: edge middleware can't do DB
  // lookups, and a format check is all we can do without one.
  const jurisdictionMatch = path.match(/^\/jurisdictions\/([^/]+)\/?$/);
  if (jurisdictionMatch && !UUID_RE.test(jurisdictionMatch[1] ?? "")) {
    return new NextResponse(null, { status: 404 });
  }

  // ── FIX-439: same malformed-UUID → 404 guard for the other [id] routes that
  // pair loading.tsx (Suspense) with a page-level notFound(). Each returns 200
  // on a malformed path without this. /institutions/[id] is deliberately
  // EXCLUDED — a non-UUID there is a governing_bodies.slug, so a format guard
  // would 404 legitimate slug URLs. A known slug is answered with a 308 below
  // (FIX-1283), from a cached list read like FIX-1278's rather than a
  // per-request lookup; anything else still falls through to the page, which
  // keeps ownership of /institutions/[id] not-found handling.
  const idGuardMatch = path.match(/^\/(districts|officials|proposals|meetings)\/([^/]+)\/?$/);
  if (idGuardMatch && !UUID_RE.test(idGuardMatch[2] ?? "")) {
    return new NextResponse(null, { status: 404 });
  }

  // ── Rate limiting on public API + participation-write routes (FIX-570) ─────
  // Durable (Upstash), failing over to per-instance memory on an Upstash
  // outage/quota (FIX-1038) and logging `[ratelimit]`; never allow-all.
  const bucket = getRateLimitBucket(path, request.method, isPrefetchRequest(request));
  if (bucket) {
    const ip = getClientIp(request.headers, { trustCfConnectingIp });
    const result = await checkRateLimit(bucket, ip);
    if (!result.allowed) {
      return rateLimitResponse(result.retryAfterSec);
    }
  }

  // ── FIX-1278: retired /officials/<uuid> → its survivor (308) ──────────────
  // After the rate limit, so a crawler walking old ids is still bucketed. The
  // FIX-433 comment above ("edge middleware can't do DB lookups") is about a
  // per-request lookup; this is ONE list read per isolate per hour, and it
  // fails open (the page renders exactly as before). /officials/<id>/opengraph-
  // image does not match idGuardMatch and is untouched.
  //
  // ── FIX-1475 (cc-370): a person's other record → the person's page (307) ──
  // Asked second, so the retired-official 308 wins. Same terms: one list read
  // per isolate per hour, fail open. `?record=1` skips it, so the record's own
  // page stays reachable (src/lib/person-redirects.ts).
  if (idGuardMatch?.[1] === "officials") {
    const to = await decideOfficialRedirect(idGuardMatch[2]!, request.nextUrl.searchParams, {
      retired: officialRedirects,
      person: personRedirects,
    });
    if (to) {
      const dest = request.nextUrl.clone();
      dest.pathname = to.pathname;
      if (to.status === 307) dest.hash = to.hash;
      return NextResponse.redirect(dest, to.status);
    }
  }

  // ── FIX-1283: /institutions/<slug> → /institutions/<uuid> (308) ───────────
  // The page's own slug branch (permanentRedirect) runs under loading.tsx and
  // degrades to a 200 + meta refresh. Same terms as FIX-1278 above: after the
  // rate limit, one list read per isolate per hour, fail open. A miss or a
  // failed load falls through to the page unchanged, so an unknown slug is
  // still the page's 200-not-found.
  const institutionMatch = path.match(/^\/institutions\/([^/]+)\/?$/);
  if (institutionMatch && !UUID_RE.test(institutionMatch[1] ?? "")) {
    const to = await institutionSlugs.resolve(institutionMatch[1]!);
    if (to) {
      const dest = request.nextUrl.clone();
      dest.pathname = `/institutions/${to}`;
      return NextResponse.redirect(dest, 308);
    }
  }

  // ── Auth routes: pass through untouched ───────────────────────────────────
  // Never refresh the session or modify cookies on /auth/* routes.
  // The PKCE code verifier cookie must reach the callback handler intact —
  // any Supabase client call here can overwrite it and break the exchange.
  if (path.startsWith("/auth/")) {
    return forwardRequest(request);
  }

  // ── PKCE code intercept ────────────────────────────────────────────────────
  // When Supabase's emailRedirectTo URL isn't in its allowed_redirect_urls
  // (common in local dev without a config.toml), it falls back to the site_url
  // and appends ?code= there instead. Intercept it here and forward to the
  // callback route which knows how to exchange it for a session.
  const code = request.nextUrl.searchParams.get("code");
  if (code) {
    const callbackUrl = request.nextUrl.clone();
    callbackUrl.pathname = "/auth/callback";
    // Pass the original path as `next` so the user lands back where they were
    callbackUrl.searchParams.set("code", code);
    callbackUrl.searchParams.set("next", path === "/" ? "/" : path);
    return NextResponse.redirect(callbackUrl);
  }

  const response = forwardRequest(request);

  // Skip the Supabase Auth round-trip for anonymous visitors. No routes are
  // auth-protected today (all civic content is public), so refreshing a
  // non-existent session adds 50–150ms to every TTFB for nothing. When auth
  // gates are added, switch this to also check for a protected-route match.
  const hasSupabaseSession = request.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-"));
  if (!hasSupabaseSession) {
    return response;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  await supabase.auth.getUser();

  return response;
}

// cc-411: `maps/` is the baked district maps (public/maps/<year>/*.json), static
// files /districts fetches one to four at a time. Nothing above applies to them
// (no bucket, no redirect, no auth), and a signed-in visitor's request would
// otherwise pay a Supabase getUser round-trip per file.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|maps/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
