#!/usr/bin/env node
// cf-security-level.mjs — read, probe or set Cloudflare's `security_level` on
// civitics.com from this box (FIX-1413, cc-368).
//
//   node scripts/cf-security-level.mjs --get                  # value, modified_on, editable
//   node scripts/cf-security-level.mjs --probe                # can this token WRITE? nothing changes
//   node scripts/cf-security-level.mjs --set medium --yes     # write, then read back
//
// WHY IT EXISTS. Until cc-368 the level was only ever changed by hand in the
// dashboard, or by the FIX-1045 loop from a Vercel function. Neither is a
// command a session can quote, so "turn Under Attack off, watch an hour, turn it
// back on if it blows up" needed a human at the dashboard for both directions.
// This is the same two calls packages/db/src/cloudflare-analytics.ts makes
// (`getZoneSecurityLevel`, `setZoneSecurityLevel`), as a CLI.
//
// --probe is the loop's own FIX-1047 probe, by hand: a PATCH of the value the
// zone ALREADY has. Cloudflare answers 200 to a token with Zone Settings:Edit
// and 403 / 9109 to a Read-only one, and nothing changes at the edge
// (`modified_on` does not move). The script reads the level first and writes
// THAT back; it never probes with a constant.
//
// --set refuses without --yes, refuses a level outside Cloudflare's six, and
// writes nothing when the zone is already at the level asked for (a no-op PATCH
// would still land an audit-log entry). After a write it GETs the level again
// and exits non-zero unless the read-back is the level asked for.
//
// Every request goes to https://api.cloudflare.com and nowhere else: the one
// fetch wrapper refuses any other host before a byte leaves. This script never
// touches the site itself, the vercel.app alias, or any other zone setting.
//
// The token is CLOUDFLARE_API_TOKEN from the PRIMARY checkout's .env.local.prod,
// read directly (as cf-analytics.mjs does): no `source`, no $(…), and a
// session:worktree tree carries no real .env.local.prod. The zone id is
// resolved by name, as cf-analytics.mjs does.
//
// Exit codes: 0 ok · 1 refused or failed · 2 the token is Read-only (9109) ·
// 3 a probe moved modified_on, or a write did not read back.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const API = "https://api.cloudflare.com/client/v4";
export const API_HOST = "api.cloudflare.com";
export const ZONE_NAME = "civitics.com";

/** Cloudflare's `security_level` values, lowest first (cloudflare-analytics.ts SECURITY_LEVEL_RANK). */
export const LEVELS = Object.freeze([
  "off",
  "essentially_off",
  "low",
  "medium",
  "high",
  "under_attack",
]);

const USAGE =
  "usage: node scripts/cf-security-level.mjs --get | --probe | --set <level> --yes\n" +
  `  levels: ${LEVELS.join(", ")}`;

// ── Arguments ────────────────────────────────────────────────────────────────

/** Pure. Returns `{ mode, level? }` or `{ error }`; nothing is sent on an error. */
export function parseArgs(argv) {
  const known = new Set(["--get", "--probe", "--set", "--yes"]);
  const modes = argv.filter((a) => a === "--get" || a === "--probe" || a === "--set");
  if (modes.length === 0) return { error: `no mode given\n${USAGE}` };
  if (modes.length > 1) return { error: `one mode at a time, got ${modes.join(" ")}\n${USAGE}` };

  const setAt = argv.indexOf("--set");
  const level = setAt === -1 ? null : argv[setAt + 1];
  for (let i = 0; i < argv.length; i++) {
    if (i === setAt + 1 && setAt !== -1) continue; // the level itself
    if (!known.has(argv[i])) return { error: `unknown argument ${JSON.stringify(argv[i])}\n${USAGE}` };
  }

  if (modes[0] === "--get") return { mode: "get" };
  if (modes[0] === "--probe") return { mode: "probe" };

  if (!level || level.startsWith("--")) return { error: `--set needs a level\n${USAGE}` };
  if (!LEVELS.includes(level)) {
    return { error: `refused: ${JSON.stringify(level)} is not a Cloudflare security_level (${LEVELS.join(", ")})` };
  }
  if (!argv.includes("--yes")) {
    return {
      error:
        `refused: --set ${level} changes the production edge. ` +
        `Re-run with --yes once the change is agreed.`,
    };
  }
  return { mode: "set", level };
}

/** Throws unless `url` is https://api.cloudflare.com/…. Called before every fetch. */
export function assertApiUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`refused: ${JSON.stringify(url)} is not a URL`);
  }
  if (u.protocol !== "https:" || u.hostname !== API_HOST) {
    throw new Error(`refused: ${u.protocol}//${u.hostname} is not https://${API_HOST}`);
  }
  return u;
}

// ── Cloudflare calls ─────────────────────────────────────────────────────────

/** A 9109 (or Cloudflare's wording of it) is the Read-only token's answer to a PATCH. */
export function isReadOnlyError(errors) {
  return (errors ?? []).some(
    (e) =>
      e?.code === 9109 ||
      /Unauthorized to access requested resource/i.test(String(e?.message ?? "")),
  );
}

function errText(status, json) {
  const errs = json?.errors?.length
    ? json.errors.map((e) => `${e.code} ${e.message}`).join("; ")
    : "no result";
  return `HTTP ${status}: ${errs}`;
}

function client({ token, fetchImpl, apiBase }) {
  // Fail before any request when the base itself is wrong.
  assertApiUrl(apiBase);
  async function call(path, init = {}) {
    const url = `${apiBase}${path}`;
    assertApiUrl(url);
    const res = await fetchImpl(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json };
  }
  return {
    async zone() {
      const r = await call(`/zones?name=${encodeURIComponent(ZONE_NAME)}`);
      const z = r.json?.result?.[0];
      if (!r.ok || !z?.id) return { error: `zone lookup for ${ZONE_NAME} failed: ${errText(r.status, r.json)}` };
      if (z.name !== ZONE_NAME) return { error: `zone lookup returned ${z.name}, not ${ZONE_NAME}` };
      return { id: z.id, name: z.name };
    },
    async get(zoneId) {
      const r = await call(`/zones/${zoneId}/settings/security_level`);
      const v = r.json?.result;
      if (!r.ok || !v) return { error: errText(r.status, r.json) };
      if (!LEVELS.includes(v.value)) return { error: `unrecognised security_level ${JSON.stringify(v.value)}` };
      return { value: v.value, modified_on: v.modified_on ?? null, editable: v.editable !== false };
    },
    async patch(zoneId, value) {
      if (!LEVELS.includes(value)) throw new Error(`refused: ${JSON.stringify(value)} is not a level`);
      const r = await call(`/zones/${zoneId}/settings/security_level`, {
        method: "PATCH",
        body: JSON.stringify({ value }),
      });
      const v = r.json?.result;
      if (!r.ok || r.json?.success === false || !v) {
        return { error: errText(r.status, r.json), readOnly: isReadOnlyError(r.json?.errors), status: r.status };
      }
      return { value: v.value, modified_on: v.modified_on ?? null, status: r.status };
    },
  };
}

// ── The run ──────────────────────────────────────────────────────────────────

/**
 * Run one mode. Returns the exit code; never throws past its caller's catch.
 * `fetchImpl`, `token`, `now` and `apiBase` are injectable so the suite can
 * drive every branch against a stub (scripts/test-cf-security-level.mjs).
 */
export async function run(argv, { token, fetchImpl = globalThis.fetch, log = console.log, err = console.error, now = () => new Date(), apiBase = API } = {}) {
  const args = parseArgs(argv);
  if (args.error) {
    err(`[cf-security-level] ${args.error}`);
    return 1;
  }

  let cf;
  try {
    cf = client({ token, fetchImpl, apiBase });
  } catch (e) {
    err(`[cf-security-level] ${e.message}`);
    return 1;
  }

  const zone = await cf.zone();
  if (zone.error) {
    err(`[cf-security-level] ${zone.error}`);
    return 1;
  }
  log(`[cf-security-level] zone=${zone.name} id=${zone.id}`);

  const before = await cf.get(zone.id);
  if (before.error) {
    err(`[cf-security-level] GET security_level failed: ${before.error}`);
    return 1;
  }
  const readAt = now().toISOString();

  if (args.mode === "get") {
    log(`value        ${before.value}`);
    log(`modified_on  ${before.modified_on}`);
    log(`editable     ${before.editable}`);
    log(`read_at      ${readAt}`);
    return 0;
  }

  if (args.mode === "probe") {
    // The loop's FIX-1047 probe: write back exactly what was just read.
    log(`before       ${before.value}  modified_on ${before.modified_on}  (read ${readAt})`);
    const p = await cf.patch(zone.id, before.value);
    if (p.error) {
      if (p.readOnly) {
        log(`probe        ${p.error}`);
        log(`verdict      READ-ONLY — this token cannot write zone settings (9109). The level is the dashboard's.`);
        return 2;
      }
      err(`[cf-security-level] probe PATCH failed: ${p.error}`);
      return 1;
    }
    log(`probe        HTTP ${p.status}  value ${p.value}  modified_on ${p.modified_on}`);
    const moved = p.modified_on !== before.modified_on;
    log(`verdict      EDIT — this token can write zone settings (HTTP ${p.status})`);
    log(`modified_on  ${moved ? `MOVED ${before.modified_on} → ${p.modified_on}` : "unmoved"}`);
    return moved || p.value !== before.value ? 3 : 0;
  }

  // --set <level> --yes
  log(`before       ${before.value}  modified_on ${before.modified_on}  (read ${readAt})`);
  if (before.value === args.level) {
    log(`no write     the zone is already at ${args.level}`);
    return 0;
  }
  const sentAt = now().toISOString();
  const w = await cf.patch(zone.id, args.level);
  if (w.error) {
    if (w.readOnly) {
      log(`write        ${w.error}`);
      log(`verdict      READ-ONLY — nothing changed. Use the dashboard: Security → Settings → Security Level.`);
      return 2;
    }
    err(`[cf-security-level] PATCH failed: ${w.error}`);
    return 1;
  }
  log(`wrote        ${args.level} at ${sentAt}  (HTTP ${w.status}, modified_on ${w.modified_on})`);
  const after = await cf.get(zone.id);
  if (after.error) {
    err(`[cf-security-level] read-back GET failed: ${after.error}`);
    return 1;
  }
  log(`read back    ${after.value}  modified_on ${after.modified_on}`);
  if (after.value !== args.level) {
    err(`[cf-security-level] read-back ${after.value} is not ${args.level}`);
    return 3;
  }
  return 0;
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function loadToken() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  // Imported lazily: the suite never needs git or a checkout.
  return import("./lib/cc-config.mjs").then(({ mainCheckoutRoot }) => {
    const envFile = join(mainCheckoutRoot(root), ".env.local.prod");
    let text;
    try {
      text = readFileSync(envFile, "utf8");
    } catch {
      throw new Error(`cannot read ${envFile}`);
    }
    // CRLF on this machine: strip the \r before matching (cf-analytics.mjs).
    for (const raw of text.split("\n")) {
      const m = /^\s*CLOUDFLARE_API_TOKEN\s*=\s*(.*)$/.exec(raw.replace(/\r$/, ""));
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    }
    throw new Error("CLOUDFLARE_API_TOKEN not found in .env.local.prod");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  // Refuse a bad command line before touching the env file.
  const pre = parseArgs(argv);
  if (pre.error) {
    console.error(`[cf-security-level] ${pre.error}`);
    process.exit(1);
  }
  let token;
  try {
    token = await loadToken();
  } catch (e) {
    console.error(`[cf-security-level] ${e.message}`);
    process.exit(1);
  }
  process.exit(await run(argv, { token }));
}
