import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

// ── Load root .env.local for monorepo ────────────────────────────────────────
// Next.js only looks for .env.local in the app directory (apps/civitics/).
// In this monorepo the single .env.local lives at the repo root, so we load
// it manually here before Next.js initialises — covering both dev and build.
const __dirname = dirname(fileURLToPath(import.meta.url));
try {
  const content = readFileSync(resolve(__dirname, "../../.env.local"), "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
} catch {
  // Root .env.local not present — fall through to app-level .env.local
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Note: `output: "standalone"` would shrink the Vercel cold-start image but
  // breaks `pnpm build` on Windows (EPERM on symlink without Developer Mode).
  // Re-enable once Windows Dev Mode is on or builds move to Linux/CI only.
  // raised per FIX-581 — insurance so one slow build-time jurisdiction render
  // can't fail the whole deploy (structural fix already landed via FIX-634
  // single RPC + withDbTimeout + the generateStaticParams discipline).
  staticPageGenerationTimeout: 120,
  transpilePackages: [
    "@civitics/ui",
    "@civitics/db",
    "@civitics/auth",
    "@civitics/blockchain",
    "@civitics/maps",
    "@civitics/graph",
    "@civitics/ai",
  ],
  // Tree-shake icon and util packages aggressively. Without this, importing
  // a single icon from lucide-react pulls in the whole barrel.
  experimental: {
    optimizePackageImports: [
      "@civitics/graph",
      "@civitics/maps",
      "@civitics/ui",
      "lucide-react",
      "d3",
    ],
    // Mapbox + Deck.gl are browser-only; keep them out of the server bundle so
    // SSR builds don't try to evaluate WebGL/window references. FIX-549: on
    // Next 14.2 this lives under experimental.serverComponentsExternalPackages
    // — the top-level serverExternalPackages key is Next 15+ and was silently
    // unrecognized here. Rename when upgrading to Next 15.
    serverComponentsExternalPackages: [
      "mapbox-gl",
      "@deck.gl/core",
      "@deck.gl/layers",
      "@deck.gl/mapbox",
    ],
  },
  images: {
    remotePatterns: [
      // Official photos from Congress.gov
      { protocol: "https", hostname: "bioguide.congress.gov" },
      // Cloudflare R2 bucket (no egress fees)
      { protocol: "https", hostname: "*.r2.cloudflarestorage.com" },
    ],
  },
  async redirects() {
    return [
      {
        source: "/:path*.php",
        destination: "/404",
        permanent: false,
      },
      {
        source: "/wp-:path*",
        destination: "/404",
        permanent: false,
      },
      {
        source: "/.env:path*",
        destination: "/404",
        permanent: false,
      },
    ];
  },
  async headers() {
    // Why CDN-Cache-Control + Vercel-CDN-Cache-Control instead of plain
    // Cache-Control:
    //
    // For dynamic routes (anything force-dynamic, anything that calls
    // cookies()/headers()), Next.js sets Cache-Control: private, no-cache,
    // no-store on the response itself, and that header *overrides* whatever
    // we put in the next.config.mjs headers() rule. Result: the Vercel edge
    // never caches the page, every visitor pays the full SSR cost.
    //
    // CDN-Cache-Control and Vercel-CDN-Cache-Control are NOT subject to that
    // override. They tell the edge "cache this" while leaving the framework's
    // browser-side Cache-Control alone. The browser still revalidates on
    // reload (correct for civic data), but the edge serves cached responses
    // to everyone else for the s-maxage window. This was the mechanism FIX-8
    // used in reverse to *bust* the dashboard cache.
    //
    // We set both so it works on Vercel today and any future generic CDN we
    // might layer in. Cloudflare fronts the site but does NOT hold pages
    // (FIX-1229, measured 2026-09-27 from a real browser, since scripted clients
    // get Turnstile — docs/CLOUDFLARE.md §5): `/` and `/officials/<id>` read
    // `cf-cache-status: DYNAMIC` on every fetch while `x-vercel-cache` went
    // MISS → HIT. The zone has 0 Cache Rules (docs/CLOUDFLARE.md §3), and
    // Cloudflare does not cache extension-less HTML by default, whatever
    // CDN-Cache-Control says. So Vercel's edge is the ONLY CDN layer for pages.
    //
    // Vercel caches only 200, 404, 410, 301, 302, 307 and 308
    // (https://vercel.com/docs/caching/cdn-cache, "Cacheable response
    // criteria"). A 500 — a degraded render's noStore() bailout (FIX-1227) —
    // is therefore held at neither layer, even though the rules below stamp it
    // too (they are status-blind).
    //
    // Vercel-CDN-Cache-Control also overrides a page's own Cache-Control at
    // Vercel's edge. `/` answers the browser `private, no-cache, no-store` yet
    // is a Vercel HIT (age 143 s) through the exact-match rule below. That is
    // by design.
    //
    // ──────────────────────────────────────────────────────────────────────
    // CDN CACHE POLICY — ALLOWLIST MODEL (FIX-796)
    //
    // THE RULE: cache headers only on payloads with ZERO viewer-dependence,
    // set as close to the response as possible.
    //
    // History (why this is an allowlist, not a denylist):
    //   FIX-786 — saved-views "reverts on refresh": per-user API responses sat
    //     in the shared edge cache (which does NOT vary by Cookie) under an
    //     earlier cdnHot catch-all → stale read-your-own-writes AND cross-user
    //     leaks. Fix then: denylist + pinned no-store for per-user API routes.
    //   FIX-787 — audit of the ambiguous authed GETs: api/investigations
    //     (RLS varies by viewer) pinned no-store; api/positions split (own
    //     stance no-store, /rollup public).
    //   FIX-788 — api/statements + api/questions split into viewer-independent
    //     cached lists (createPublicClient + stripViewerKeys — pinned by
    //     public-payload.test.ts) + the no-store api/viewer overlay for the
    //     caller's own state.
    //   FIX-795 (2026-07-11) — the same incident class found AGAIN, at PAGE
    //     scope: /desk, /admin, /dashboard/notifications and the /initiatives
    //     family were cross-user cached, and /api/comments caching broke
    //     read-your-own-writes for every commenter. Proof that a denylist
    //     fails unsafe: every new per-user route is a latent leak until
    //     someone remembers to list it. Config rules are also method- and
    //     status-blind — cdnHot was captured on POST responses and a 429.
    //
    // The model is therefore INVERTED (FIX-796):
    //   1. PAGES — cdnHot applies ONLY to the explicit allowlist of
    //      viewer-independent public page prefixes below. Unlisted routes get
    //      NOTHING stamped, so Next's own `private, no-cache, no-store` for
    //      dynamic routes stands. A new route is safe by default; forgetting
    //      to list it costs performance, never correctness.
    //   2. API — config stamps NO cache headers on /api. Public API routes own
    //      their cache headers in the handler (src/lib/cdn-cache.ts →
    //      withPublicCdnCache), where they can be method-aware (GET only) and
    //      status-aware (200 only). The pinned no-store guards below stay as
    //      belt-and-braces for the known per-user surfaces.
    //   3. Anything personalized goes under api/viewer (or another no-store
    //      surface) — never into a cached payload.
    //
    // Route → cache policy (complete map, post-FIX-796):
    //   /_next/static/*             browser immutable (content-hashed)
    //   /favicon.ico                1 day, 7 days stale (FIX-1395)
    //   /maps/*                     edge 1 day / 7 days stale, browser 1 h (cc-411)
    //   PAGE ALLOWLIST (publicPages
    //   + `/` + /dashboard)         edge 300/600 (dashboard: 1800/3600)
    //   …but an in-app click on     no-store (FIX-1570, FIX-1575): the payload's
    //   the six list pages          200 leaves before their list is read
    //   PINNED NO-STORE             /auth, /profile, /desk, /admin,
    //                               /dashboard/notifications, /initiatives*,
    //                               /investigations* (FIX-1583),
    //                               /api/auth, /api/admin, /api/comments*,
    //                               userScopedApi (api/viewer et al.),
    //                               /api/positions (exact)
    //   HANDLER-OWNED (in route
    //   code, GET 200 only)         api/statements, api/questions,
    //                               api/positions/rollup, api/browse/typeahead,
    //                               api/browse/jurisdictions,
    //                               api/officials|proposals [id]/summary,
    //                               api/officials/[id]/responsiveness,
    //                               api/districts/holders (cc-411),
    //                               api/attribution, api/dashboard/stats;
    //                               api/browse keeps its own Cache-Control
    //                               s-maxage=60 (predates this, same idea)
    //   EVERYTHING ELSE             nothing stamped → uncached by default.
    //                               Deliberate: all api/graph/* reads
    //                               (interactive, param-heavy → low hit rate;
    //                               the `graph` rate bucket bounds cost),
    //                               api/initiatives* (read-your-own-writes),
    //                               platform/claude/cron/track/moderation/
    //                               evidence routes, OG images (Next stamps
    //                               its own — see app/_og/cards.ts).
    // ──────────────────────────────────────────────────────────────────────
    const securityHeaders = [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    const cdnNoStore = [
      { key: "CDN-Cache-Control", value: "no-store" },
      { key: "Vercel-CDN-Cache-Control", value: "no-store" },
    ];
    const cdnHot = (sMaxAge, swr) => [
      { key: "CDN-Cache-Control", value: `public, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}` },
      { key: "Vercel-CDN-Cache-Control", value: `public, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}` },
    ];
    // Per-user, auth-dependent API endpoints (FIX-786/787/788) — belt-and-
    // braces no-store pins. The response varies by the signed-in user, so a
    // shared-cache hit is a cross-user leak.
    const userScopedApi = [
      "api/graph/custom-groups",
      "api/graph/me",
      "api/graph/my-representatives",
      "api/notifications",
      "api/follows",
      "api/profile",
      "api/constituent-status",
      "api/officials/claim-status",
      "api/representatives",
      // FIX-787 — RLS varies by viewer (creators see their own archived rows).
      "api/investigations",
      // FIX-788 — the per-viewer overlay prefix for the cached public list
      // routes (statements ballots, Q&A can_answer, and any future overlay).
      "api/viewer",
    ];
    // Per-user PAGES (FIX-795) — same class, page scope:
    //   desk                    — auth-redirect + the signed-in user's inbox
    //   admin                   — admin pages (api/admin alone was not enough)
    //   dashboard/notifications — per-user follows/notifications (the
    //                             /dashboard cdnHot rule is EXACT-match)
    //   initiatives             — whole family: index has the per-user "Mine"
    //                             tab (?mine=1 is its own cache key), /new and
    //                             /problem are auth-redirect pages, /[id] SSRs
    //                             isAuthor + the viewer's own engagement state.
    //   investigations          — FIX-1583: a creator sees their own archived case
    //                             files, an author their uncleared cards about a
    //                             private person, a reader their own ratings.
    const userScopedPages = [
      "desk",
      "admin",
      "dashboard/notifications",
      "initiatives",
      "investigations",
    ];
    // The page allowlist (FIX-796): viewer-independent public page prefixes.
    // No page under one reads cookies() or builds a cookie client in its SSR
    // render path (per-viewer UI is client islands; engagement state hydrates
    // from the no-store api/viewer overlay): `pnpm check:held-pages` fails one
    // that does (FIX-1583), here, at `/` (home) and at /dashboard, which get
    // exact-match rules below. A viewer-dependent page in this list is the
    // FIX-786 incident.
    // NB: prefixes also cover sub-resources (RSC payloads, opengraph-image
    // routes) under them — all viewer-independent by the same audit.
    const publicPages = [
      "officials",
      "proposals",
      "jurisdictions",
      "institutions",
      "agencies",
      "donors",
      "districts",
      "meetings",
      "search",
      "graph",
      "commons",
      "franklin",
      "about",
    ];
    // FIX-1570, FIX-1575: the list pages rendered per request. A document whose list
    // did not load is a 500, which Vercel does not hold. An in-app click asks for
    // the same address with `RSC: 1`, and Next sends that answer's 200 before the
    // page's reads settle, so a failed one looks like any other here and was held
    // for five minutes for everyone who made the same click. Prefetches stay held:
    // they carry no page, only its place in the tree.
    const listPages = [
      "officials", "proposals", "institutions", "jurisdictions",
      "agencies", "commons",
    ];
    return [
      {
        // Security headers on every route. Cache headers are deliberately NOT
        // part of this rule — they come only from the explicit rules below.
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // Static assets — content-hashed, immutable. Cache-Control here is
        // what the browser respects, which is exactly what we want.
        source: "/_next/static/(.*)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        // FIX-1395: public/favicon.ico. Vercel serves public/ with max-age=0,
        // so every browser and crawler ask went to the origin (25,012 404s in
        // 11-02 → 11-08). A day in any cache, a week stale — not `immutable`,
        // because the URL is not content-hashed and the icon may change.
        source: "/favicon.ico",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
        ],
      },
      {
        // cc-411: the baked district maps, public/maps/<year>/*.json (cc-410).
        // Static, viewer-independent pictures; Vercel serves public/ with
        // max-age=0, so without this every /districts view re-asked for each
        // file. A day at the edge (a week stale), an hour in the browser: a
        // re-bake inside a year is seen within a day. The security catch-all
        // above still applies — Next merges every matching rule.
        source: "/maps/:path*",
        headers: [
          ...cdnHot(86400, 604800),
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      // ── Pinned no-store guards ─────────────────────────────────────────────
      // Auth + admin + mutating routes — never cache anywhere. Auth callbacks
      // set session cookies; admin endpoints expose privileged reads.
      {
        source: "/api/auth/:path*",
        headers: cdnNoStore,
      },
      {
        source: "/api/admin/:path*",
        headers: cdnNoStore,
      },
      {
        source: "/auth/:path*",
        headers: cdnNoStore,
      },
      {
        source: "/profile/:path*",
        headers: cdnNoStore,
      },
      // FIX-786 — per-user API endpoints. `:path*` also covers the bare base
      // path (e.g. /api/graph/custom-groups with no sub-segment).
      ...userScopedApi.map((p) => ({
        source: `/${p}/:path*`,
        headers: cdnNoStore,
      })),
      // FIX-795 — per-user pages (see userScopedPages above).
      ...userScopedPages.map((p) => ({
        source: `/${p}/:path*`,
        headers: cdnNoStore,
      })),
      // FIX-795 — /api/comments/*: public payload (FIX-787 audited it), but a
      // 300s edge hold breaks read-your-own-writes for every commenter. No-store
      // is the durable answer, not a shorter TTL — comments are client-island
      // fetches, crawlers don't execute JS, so edge-caching them never reduced
      // crawler load. Page HTML/RSC caching is where the crawler defense lives.
      {
        source: "/api/comments/:path*",
        headers: cdnNoStore,
      },
      // FIX-787 — /api/positions returns the caller's own stance; no-store it.
      // EXACT source (no `/:path*`) so the PUBLIC /api/positions/rollup
      // (handler-owned cache headers since FIX-796) is not caught.
      {
        source: "/api/positions",
        headers: cdnNoStore,
      },
      // ── Page allowlist ─────────────────────────────────────────────────────
      // Read-heavy public pages — Vercel edge holds the response for 5 min and
      // serves stale while revalidating for another 10. Civic data changes
      // slowly; SWR keeps freshness acceptable. This caching is the crawler
      // defense — crawlers fetch page HTML, not client-island APIs.
      {
        // Home. EXACT match — `/` only.
        source: "/",
        headers: cdnHot(300, 600),
      },
      ...publicPages.map((p) => ({
        source: `/${p}/:path*`,
        headers: cdnHot(300, 600),
      })),
      // After the allowlist: the last matching rule sets the header.
      ...listPages.map((p) => ({
        source: `/${p}`,
        has: [{ type: "header", key: "rsc" }],
        missing: [{ type: "header", key: "next-router-prefetch" }],
        headers: cdnNoStore,
      })),
      {
        // Dashboard is a public transparency tool; content is stable. Hold on
        // the edge for 30 min, serve stale up to an hour. EXACT match — its
        // /notifications sub-page is per-user and pinned no-store above.
        source: "/dashboard",
        headers: cdnHot(1800, 3600),
      },
    ];
  },
};

export default nextConfig;
