// cc-412 — the graph's local session read. The cookie name is pinned against
// the installed @supabase/ssr (the library that writes it), so an upgrade that
// renames it fails here instead of reading every signed-in visitor as signed out.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServerClient } from "@supabase/ssr";
import { hasSessionCookie, sessionCookieName } from "./session-cookie";

const LOCAL = "http://127.0.0.1:54321";
const PROD = "https://xsazcoxinpgttgquwvuf.supabase.co";

function libraryStorageKey(url: string): string {
  const client = createServerClient(url, "publishable-key", {
    cookies: { getAll: () => [], setAll: () => {} },
  });
  // GoTrueClient keeps the key it reads and writes the session under.
  return (client.auth as unknown as { storageKey: string }).storageKey;
}

describe("sessionCookieName", () => {
  it("is the key @supabase/ssr stores the session under, local and prod", () => {
    assert.equal(sessionCookieName(LOCAL), "sb-127-auth-token");
    assert.equal(sessionCookieName(LOCAL), libraryStorageKey(LOCAL));
    assert.equal(sessionCookieName(PROD), "sb-xsazcoxinpgttgquwvuf-auth-token");
    assert.equal(sessionCookieName(PROD), libraryStorageKey(PROD));
  });
});

describe("hasSessionCookie", () => {
  it("reads the whole cookie", () => {
    assert.equal(hasSessionCookie("sb-127-auth-token=base64-eyJhY2Nlc3M", LOCAL), true);
    assert.equal(hasSessionCookie("theme=dark; sb-127-auth-token=base64-x; other=1", LOCAL), true);
  });

  it("reads a chunk", () => {
    assert.equal(hasSessionCookie("sb-xsazcoxinpgttgquwvuf-auth-token.0=base64-a; sb-xsazcoxinpgttgquwvuf-auth-token.1=b", PROD), true);
    assert.equal(hasSessionCookie("sb-127-auth-token.12=x", LOCAL), true);
  });

  it("is false with no cookie, an empty one, or only the sign-in verifier", () => {
    assert.equal(hasSessionCookie("", LOCAL), false);
    assert.equal(hasSessionCookie("theme=dark", LOCAL), false);
    assert.equal(hasSessionCookie("sb-127-auth-token=", LOCAL), false);
    assert.equal(hasSessionCookie("sb-127-auth-token-code-verifier=abc", LOCAL), false);
    assert.equal(hasSessionCookie("sb-127-auth-token.01=x", LOCAL), false);
  });

  it("is false for another project's session", () => {
    assert.equal(hasSessionCookie("sb-127-auth-token=x", PROD), false);
    assert.equal(hasSessionCookie("sb-xsazcoxinpgttgquwvuf-auth-token=x", LOCAL), false);
  });
});
