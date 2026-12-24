/**
 * FIX-1540 (cc-468) — the box-health ring banks itself.
 *
 * WHY: the off-box ring (`civitics:box_health:mem`) is the only copy of the box's
 * 2-minute series and holds 30 h. Until now it was saved by hand, before a
 * deadline each time, and 12-19's 04:44Z → 13:22Z was lost.
 *
 * So the nightly's receipts job and the canary's run each send the whole ring to
 * R2 as `ring/ring-<read_at>Z.json`, byte for byte what
 * `data:box-health:series --hours 30 --json` prints. `data:ring:pull` brings the
 * files into the ring folder. Nothing on the box or in the app reads them.
 *
 * BEST EFFORT, AND LAST. Both scripts call this after their own work is done and
 * their exit code is known. It never throws, it answers inside
 * `RING_BANK_TIMEOUT_MS` (the read and the upload together), and any failure is
 * one warning. An upload that never answers leaves its socket open, so the
 * caller must end with `process.exit(code)` rather than wait for the loop.
 *
 * ONLY ON THE RUNNER. `.env.local` carries prod's Upstash and R2 keys, so a hand
 * run uploads nothing (keep-aggregate.ts's guard, for the same reason).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBoxHealthRing, upstashCredsFromEnv, type RingRead } from "@civitics/db";
import { uploadCacheObjectFromDisk } from "@civitics/db/server-storage";
import { seriesJson } from "./box-health-series";

export const RING_PREFIX = "ring/";
/** All the ring holds: `--hours 30`. */
export const RING_BANK_HOURS = 30;
/** The read and the upload together. */
export const RING_BANK_TIMEOUT_MS = 60_000;

const R2_NAMES = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_SECRET_ACCESS_KEY"] as const;

/** `2026-12-24T06:28:51.705Z` → `ring-20261224T0628Z.json`, the name the folder's banks already have. */
export function ringFileName(readAt: Date): string {
  return `ring-${readAt.toISOString().slice(0, 16).replace(/[-:]/g, "")}Z.json`;
}

/** The ring as a caller already read it, and when. */
export type HeldRing = { ring: RingRead; readAt: Date };

/** `uploadCacheObjectFromDisk`'s shape: false for any failure. */
export type RingUploader = (key: string, srcPath: string, contentType: string) => Promise<boolean>;

export interface RingBankDeps {
  env?: Record<string, string | undefined>;
  upload?: RingUploader;
  /** One LRANGE. Called only when the caller holds no ring. */
  read?: () => Promise<RingRead>;
  now?: () => Date;
  timeoutMs?: number;
}

export type RingBanked =
  | { ok: true; key: string; bytes: number; samples: number }
  | { ok: false; key: string; reason: string }
  | { ok: false; key: null; reason: string };

async function attempt(
  held: HeldRing | null,
  readAt: Date,
  key: string,
  env: Record<string, string | undefined>,
  deps: RingBankDeps,
): Promise<RingBanked> {
  const missing = R2_NAMES.filter((n) => !env[n]);
  if (missing.length > 0) return { ok: false, key, reason: `${missing.join(", ")} not set` };

  let ring = held?.ring ?? null;
  if (ring === null) {
    const creds = upstashCredsFromEnv(env);
    if (deps.read) ring = await deps.read();
    else if (creds) ring = await readBoxHealthRing(creds, fetch);
    else return { ok: false, key, reason: "UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not set" };
  }
  if (!ring.ok) return { ok: false, key, reason: `ring read failed: ${ring.error}` };
  if (ring.samples.length === 0) return { ok: false, key, reason: "the ring holds no samples" };

  const text = seriesJson(ring, { hours: RING_BANK_HOURS, now: readAt }) + "\n";
  const dir = mkdtempSync(join(tmpdir(), "civitics-ring-"));
  try {
    const file = join(dir, ringFileName(readAt));
    writeFileSync(file, text);
    const upload = deps.upload ?? uploadCacheObjectFromDisk;
    if (!(await upload(key, file, "application/json"))) return { ok: false, key, reason: "R2 refused the upload" };
    return { ok: true, key, bytes: Buffer.byteLength(text), samples: ring.samples.length };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Bank the ring once. `held` is what the caller already read (a failed read
 * included: it is not tried again), or null to read it here. Never rejects.
 */
export async function bankRing(held: HeldRing | null, deps: RingBankDeps = {}): Promise<RingBanked> {
  const env = deps.env ?? process.env;
  if (env["GITHUB_ACTIONS"] !== "true") {
    return { ok: false, key: null, reason: "not a GitHub Actions run: nothing is uploaded" };
  }
  const timeoutMs = deps.timeoutMs ?? RING_BANK_TIMEOUT_MS;
  const readAt = held?.readAt ?? (deps.now ?? (() => new Date()))();
  const key = RING_PREFIX + ringFileName(readAt);

  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<RingBanked>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, key, reason: `no answer in ${timeoutMs / 1000} s` }), timeoutMs);
  });
  const work = attempt(held, readAt, key, env, deps).catch(
    (err: unknown): RingBanked => ({ ok: false, key, reason: err instanceof Error ? err.message : String(err) }),
  );
  const banked = await Promise.race([work, gaveUp]);
  clearTimeout(timer);

  if (banked.ok) console.info(`[ring] banked ${banked.samples} samples at ${banked.key} (${banked.bytes} bytes)`);
  else console.warn(`[ring] NOT banked at ${banked.key}: ${banked.reason} — nothing else changes (FIX-1540)`);
  return banked;
}

/**
 * Run a script's `main`, then bank the ring, then answer with main's own exit
 * code. The code is fixed before the bank starts, so nothing the bank does can
 * move it; a main that threw is reported by `onError` and is code 1.
 */
export async function runThenBank(
  main: () => Promise<number>,
  onError: (err: unknown) => void,
  held: () => HeldRing | null,
  deps: RingBankDeps = {},
): Promise<number> {
  let code: number;
  try {
    code = await main();
  } catch (err) {
    onError(err);
    code = 1;
  }
  await bankRing(held(), deps).catch(() => undefined);
  return code;
}
