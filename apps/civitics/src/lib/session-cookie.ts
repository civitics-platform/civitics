/**
 * apps/civitics/src/lib/session-cookie.ts
 *
 * Whether this browser holds a Supabase session cookie (cc-412, FIX-1511), read from
 * `document.cookie`: no request, and no supabase-js in the page's bundle.
 * `createBrowserClient().auth.getSession()` answers the same question with no
 * request either, but on a page that does not already carry the client it
 * adds the whole of supabase-js to the first load: /graph went from 264 kB to
 * 321 kB in `next build` with it.
 *
 * The name is supabase-js's default storage key, `sb-<first label of the
 * project host>-auth-token` (`sb-127-auth-token` on the local stack), which
 * @supabase/ssr writes whole or in chunks (`<key>.0`, `<key>.1`, …) and never
 * `httpOnly`. Nothing in this app sets a custom `storageKey` or cookie name.
 * session-cookie.test.ts pins the name against the installed @supabase/ssr,
 * so an upgrade that renames it fails the suite rather than reading every
 * signed-in visitor as signed out.
 *
 * A cookie can outlive its session (a revoked refresh token): a caller treats
 * `true` as "ask the server", never as "signed in".
 */

/** The cookie @supabase/ssr stores the session under, for a project URL. */
export function sessionCookieName(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

/** True when `cookieHeader` (a `document.cookie` string) carries a non-empty session cookie or chunk. */
export function hasSessionCookie(cookieHeader: string, supabaseUrl: string): boolean {
  const key = sessionCookieName(supabaseUrl);
  return cookieHeader.split(";").some((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 0) return false;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (value === "") return false;
    if (name === key) return true;
    // @supabase/ssr's own chunk test: `<key>.<n>`, n with no leading zero.
    const chunk = /^(.*)[.](0|[1-9][0-9]*)$/.exec(name);
    return chunk !== null && chunk[1] === key;
  });
}
