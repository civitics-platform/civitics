/**
 * FIX-1540 (cc-468) — the ring's bank: the bytes are the series script's own, it
 * runs only on the runner, and no failure of it reaches the script it follows.
 * The uploader and the ring read are injected; nothing here talks to R2 or Upstash.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { BoxHealthSample, RingRead } from "@civitics/db";
import { seriesJson, seriesRows, seriesStats, type SeriesJson } from "./box-health-series";
import { bankRing, ringFileName, runThenBank, type RingBankDeps } from "./ring-bank";
import { parseBank } from "./ring-join";

const MB = 1024 * 1024;
const READ_AT = new Date("2026-12-24T06:28:51.705Z");
const KEY = "ring/ring-20261224T0628Z.json";
const CI = {
  GITHUB_ACTIONS: "true",
  CLOUDFLARE_ACCOUNT_ID: "a",
  CLOUDFLARE_R2_ACCESS_KEY_ID: "b",
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: "c",
};

/** Newest first, one every 2 minutes, `n` of them ending at 06:28:22. */
function samples(n: number): BoxHealthSample[] {
  const newest = Date.parse("2026-12-24T06:28:22.414Z");
  return Array.from({ length: n }, (_, i) => ({
    route_at: new Date(newest - i * 120_000).toISOString(),
    scrape_ms: 100,
    mem_available_bytes: 400 * MB,
    mem_total_bytes: 904 * MB,
    swap_total_bytes: 1024 * MB,
    swap_free_bytes: (600 - (i % 7)) * MB,
    load1: 0.2,
    pswpin: 10_000 - i * 10,
    pswpout: 20_000 - i * 10,
  }));
}
const RING: RingRead = { ok: true, samples: samples(900), unparseable: 0 };

function captured(): { deps: RingBankDeps; sent: { key: string; text: string; type: string }[]; reads: () => number } {
  const sent: { key: string; text: string; type: string }[] = [];
  let reads = 0;
  return {
    sent,
    reads: () => reads,
    deps: {
      env: CI,
      now: () => READ_AT,
      read: async () => {
        reads++;
        return RING;
      },
      upload: async (key, src, type) => {
        sent.push({ key, text: readFileSync(src, "utf8"), type });
        return true;
      },
    },
  };
}

async function quietly<T>(fn: () => Promise<T>): Promise<{ value: T; warnings: string[] }> {
  const warnings: string[] = [];
  const { warn, info } = console;
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };
  console.info = () => undefined;
  try {
    return { value: await fn(), warnings };
  } finally {
    console.warn = warn;
    console.info = info;
  }
}

test("the name is the read's own minute, as the folder's banks are named", () => {
  assert.equal(ringFileName(READ_AT), "ring-20261224T0628Z.json");
  assert.equal(ringFileName(new Date("2026-12-24T06:59:59.999Z")), "ring-20261224T0659Z.json");
});

test("the uploaded bytes are the series script's --hours 30 --json, and parse as a bank", async () => {
  const c = captured();
  const { value, warnings } = await quietly(() => bankRing({ ring: RING, readAt: READ_AT }, c.deps));
  assert.deepEqual(warnings, []);
  assert.equal(c.sent.length, 1);
  assert.equal(c.sent[0]!.key, KEY);
  assert.equal(c.sent[0]!.type, "application/json");
  assert.equal(c.reads(), 0, "a held ring is not read again");

  const text = c.sent[0]!.text;
  // What the script prints, plus console.info's newline.
  assert.equal(text, seriesJson(RING as { samples: BoxHealthSample[]; unparseable: number }, { hours: 30, now: READ_AT }) + "\n");
  assert.deepEqual(value, { ok: true, key: KEY, bytes: Buffer.byteLength(text), samples: 900 });

  const body = JSON.parse(text) as SeriesJson;
  assert.deepEqual(Object.keys(body), ["read_at", "hours", "ring_len", "unparseable", "stats", "rows"]);
  const rows = seriesRows(samples(900), { hours: 30, now: READ_AT });
  assert.deepEqual(body.rows, rows);
  assert.deepEqual(body.stats, seriesStats(rows, samples(900)));
  assert.equal(body.ring_len, 900);
  assert.equal(parseBank("x", text)!.rows.length, rows.length);
});

test("no ring held: it is read once, for the upload alone", async () => {
  const c = captured();
  const { value } = await quietly(() => bankRing(null, c.deps));
  assert.equal(value.ok, true);
  assert.equal(c.reads(), 1);
  assert.equal(c.sent[0]!.key, KEY);
});

test("outside GitHub Actions nothing is read or uploaded, whatever keys the environment holds", async () => {
  for (const GITHUB_ACTIONS of [undefined, "", "false", "1"]) {
    const c = captured();
    const { value, warnings } = await quietly(() => bankRing(null, { ...c.deps, env: { ...CI, GITHUB_ACTIONS } }));
    assert.equal(value.ok, false);
    assert.equal(c.reads(), 0);
    assert.deepEqual(c.sent, []);
    assert.deepEqual(warnings, [], "a hand run says nothing about it");
  }
});

test("every failure is one warning that names the key", async () => {
  const c = captured();
  const cases: [string, Parameters<typeof bankRing>[0], RingBankDeps, RegExp][] = [
    ["no R2 name", null, { env: { ...CI, CLOUDFLARE_R2_ACCESS_KEY_ID: "" } }, /CLOUDFLARE_R2_ACCESS_KEY_ID not set/],
    ["no Upstash name", null, { read: undefined }, /UPSTASH_REDIS_REST_URL \/ UPSTASH_REDIS_REST_TOKEN not set/],
    ["the held read failed", { ring: { ok: false, error: "HTTP 500" }, readAt: READ_AT }, {}, /ring read failed: HTTP 500/],
    ["an empty ring", { ring: { ok: true, samples: [], unparseable: 0 }, readAt: READ_AT }, {}, /holds no samples/],
    ["the upload says no", null, { upload: async () => false }, /R2 refused the upload/],
    ["the upload throws", null, { upload: () => { throw new Error("socket hang up"); } }, /socket hang up/],
    ["the read throws", null, { read: async () => { throw new Error("ENOTFOUND"); } }, /ENOTFOUND/],
    ["the upload never answers", null, { upload: () => new Promise(() => undefined), timeoutMs: 20 }, /no answer in 0\.02 s/],
    ["the read never answers", null, { read: () => new Promise(() => undefined), timeoutMs: 20 }, /no answer in 0\.02 s/],
  ];
  for (const [name, held, over, says] of cases) {
    const { value, warnings } = await quietly(() => bankRing(held, { ...c.deps, ...over }));
    assert.equal(value.ok, false, name);
    assert.equal(warnings.length, 1, name);
    assert.ok(warnings[0]!.includes(KEY), `${name}: ${warnings[0]}`);
    assert.match(warnings[0]!, says, name);
  }
});

test("the script's exit code is main's own, whatever the bank does, and the bank starts after main ends", async () => {
  const uploads: [string, RingBankDeps["upload"]][] = [
    ["works", async () => true],
    ["fails", async () => false],
    ["throws", () => { throw new Error("boom"); }],
    ["never answers", () => new Promise(() => undefined)],
  ];
  for (const [name, upload] of uploads) {
    for (const code of [0, 1]) {
      const order: string[] = [];
      const errors: unknown[] = [];
      const c = captured();
      const { value } = await quietly(() =>
        runThenBank(
          async () => {
            await new Promise((r) => setTimeout(r, 5));
            order.push("main done");
            return code;
          },
          (e) => errors.push(e),
          () => null,
          { ...c.deps, timeoutMs: 20, upload: (k, s, t) => { order.push("upload"); return upload!(k, s, t); } },
        ),
      );
      assert.equal(value, code, `${name}, main ${code}`);
      assert.deepEqual(order, ["main done", "upload"], name);
      assert.deepEqual(errors, [], `${name}: a bank failure is not main's error`);
    }
  }
});

test("a main that throws is reported, is code 1, and the ring is still banked", async () => {
  const c = captured();
  const errors: unknown[] = [];
  const { value } = await quietly(() =>
    runThenBank(async () => { throw new Error("connect ETIMEDOUT"); }, (e) => errors.push(e), () => null, c.deps),
  );
  assert.equal(value, 1);
  assert.equal(errors.length, 1);
  assert.equal(c.sent.length, 1);
});
