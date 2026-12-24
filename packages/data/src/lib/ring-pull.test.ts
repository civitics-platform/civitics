/**
 * FIX-1540 (cc-468) — the folder's join and the pull that fills it. The store is
 * faked and every folder is this file's own temp dir.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SeriesRow } from "./box-health-series";
import { joinBanks, joinLines, parseBank } from "./ring-join";
import { joinFolder, pullRing, type RingStore } from "./ring-pull";

const T0 = Date.parse("2026-12-20T00:00:22.000Z");
const iso = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const row = (min: number, over: Partial<SeriesRow> = {}): SeriesRow => ({
  at: iso(min), mem_avail_mb: 400, avail_pct: 44, swap_used_mb: 500, load1: 0.2, swapin_per_s: 1, swapout_per_s: 1,
  read_mbps: 0.1, write_mbps: 0.1, io_time_pct: 0.5, all_mbps: 0.2, reads_ps: 3, counters: null, scrape_ms: 100, ...over,
});
/** Every 2 minutes from `from` to `to`, both in. */
const rows = (from: number, to: number): SeriesRow[] =>
  Array.from({ length: (to - from) / 2 + 1 }, (_, i) => row(from + i * 2));
const H = 60;

function inTmp(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "civitics-ring-test-"));
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("overlapping banks join to one series: shared samples once, nothing disagrees, no hole", () => {
  const j = joinBanks([{ name: "b", rows: rows(20 * H, 50 * H) }, { name: "a", rows: rows(0, 30 * H) }]);
  assert.equal(j.rows.length, (50 * H) / 2 + 1);
  assert.equal(j.shared, (10 * H) / 2 + 1);
  assert.deepEqual([j.first_at, j.last_at], [iso(0), iso(50 * H)]);
  assert.equal(j.largest_gap!.seconds, 120);
  assert.deepEqual([j.disagreements, j.holes], [[], []]);
  assert.equal(joinLines(j).at(-1), "holes: none");
});

test("two banks read more than 30 hours apart leave a hole, printed with its two instants", () => {
  // The first is read at 30 h; the second, at 65 h, reaches back to 35 h.
  const j = joinBanks([{ name: "a", rows: rows(0, 30 * H) }, { name: "b", rows: rows(35 * H, 65 * H) }]);
  assert.deepEqual(j.holes, [{ from: iso(30 * H), to: iso(35 * H), seconds: 5 * 3600 }]);
  assert.deepEqual(j.largest_gap, j.holes[0]);
  assert.equal(joinLines(j).at(-1), `HOLE: 5.00 h in no bank, ${iso(30 * H)} → ${iso(35 * H)}`);
});

test("the sampler's own silence is a gap and not a hole; a bank inside another covers nothing new", () => {
  const silent = [...rows(0, 10 * H), ...rows(12 * H, 30 * H)];
  const j = joinBanks([
    { name: "a", rows: silent },
    { name: "b", rows: rows(20 * H, 22 * H) },
    { name: "c", rows: rows(30 * H + 2, 40 * H) }, // starts at the very next sample
  ]);
  assert.equal(j.largest_gap!.seconds, 2 * 3600);
  assert.deepEqual(j.holes, []);
});

test("copies that differ are named; a first sample's null io rate is not a difference, and the rated copy is kept", () => {
  const j = joinBanks([
    { name: "a", rows: [row(0), row(2), row(4, { io_time_pct: null })] },
    { name: "b", rows: [row(2, { swap_used_mb: 501 }), row(4, { io_time_pct: 7 })] },
  ]);
  assert.deepEqual(j.disagreements, [{ at: iso(2), kept: "a", other: "b" }]);
  assert.equal(j.rows[1]!.swap_used_mb, 500, "the earlier bank's copy");
  assert.equal(j.rows[2]!.io_time_pct, 7);
  assert.ok(joinLines(j).includes(`  DISAGREES ${iso(2)}: a (kept) / b`));
});

test("no banks, and files that are not banks", () => {
  assert.deepEqual(joinLines(joinBanks([])), ["0 bank(s), no samples"]);
  assert.equal(parseBank("x", "{\"rows\": 3}"), null);
  assert.equal(parseBank("x", "{\"rows\": [{\"at\": \"soon\"}]}"), null);
  assert.equal(parseBank("x", "{\"rows\": [{"), null);
  assert.equal(parseBank("x", "null"), null);
  assert.deepEqual(parseBank("x", "{\"rows\": []}"), { name: "x", rows: [] });
});

function store(objects: Record<string, string>, refuse: string[] = []) {
  const fetched: string[] = [];
  const s: RingStore = {
    list: async (prefix) =>
      Object.entries(objects).filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, bytes: v.length })),
    download: async (key, dest) => {
      fetched.push(key);
      if (refuse.includes(key)) {
        writeFileSync(dest, "half a fi");
        return false;
      }
      writeFileSync(dest, objects[key]!);
      return true;
    },
  };
  return { s, fetched };
}

test("the pull takes only the names the folder lacks, whole, and leaves the rest as they were", () =>
  inTmp(async (dir) => {
    writeFileSync(join(dir, "ring-20261220T0600Z.json"), "mine");
    const { s, fetched } = store({
      "ring/ring-20261220T0600Z.json": "R2's copy",
      "ring/ring-20261221T0501Z.json": JSON.stringify({ rows: rows(0, 4) }),
      "ring/ring-20261221T2118Z.json": JSON.stringify({ rows: rows(4, 8) }),
      "ring/notes.txt": "not a bank",
      "ring/../escape.json": "not a bank",
      "ring/ring-20261222T0501Z.json": "refused",
    }, ["ring/ring-20261222T0501Z.json"]);
    const p = await pullRing(dir, s);
    assert.ok(p.ok);
    assert.deepEqual(p.taken.map((t) => t.name), ["ring-20261221T0501Z.json", "ring-20261221T2118Z.json"]);
    assert.deepEqual(p.failed, ["ring-20261222T0501Z.json"]);
    assert.deepEqual(fetched, ["ring/ring-20261221T0501Z.json", "ring/ring-20261221T2118Z.json", "ring/ring-20261222T0501Z.json"]);
    assert.equal(readFileSync(join(dir, "ring-20261220T0600Z.json"), "utf8"), "mine");
    assert.deepEqual(readdirSync(dir).sort(), ["ring-20261220T0600Z.json", "ring-20261221T0501Z.json", "ring-20261221T2118Z.json"],
      "a refused download leaves nothing behind");

    const again = await pullRing(dir, s);
    assert.ok(again.ok && again.taken.length === 0, "a second pull takes nothing");

    const f = joinFolder(dir);
    assert.deepEqual(f.unreadable, ["ring-20261220T0600Z.json"]);
    assert.equal(f.join.rows.length, 5);
  }));

test("a folder that does not exist yet is made; a list that fails touches nothing", () =>
  inTmp(async (dir) => {
    const to = join(dir, "ring");
    const none = await pullRing(to, { list: async () => null, download: async () => true });
    assert.equal(none.ok, false);
    assert.deepEqual(readdirSync(dir), []);
    const { s } = store({ "ring/ring-20261221T0501Z.json": "{\"rows\": []}" });
    assert.ok((await pullRing(to, s)).ok);
    assert.deepEqual(readdirSync(to), ["ring-20261221T0501Z.json"]);
  }));
