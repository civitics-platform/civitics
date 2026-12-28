/**
 * FIX-1533, first step (cc-462) — each drop's merged aggregate kept in R2.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/keep-aggregate.test.ts
 *
 * What has to hold: the kept files ARE what the writers read, the manifest
 * describes them, and no failure of the upload reaches the run. The uploader is
 * injected; nothing here talks to R2.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import { INDIV_KEY_LAYOUT, INDIV_RECORD_FORMAT, MIN_AGGREGATE_CENTS, type IndivStreamResult } from "./indiv";
import { streamFixture, type FixtureRow } from "../../__tests__/lib/indiv-fixture";
import {
  aggregateKeptMetadata,
  aggregateStamp,
  keepAggregate,
  type AggregateKept,
  type AggregateUploader,
} from "./keep-aggregate";
import { compareRecipients, decodeRecipients, encodeRecipients } from "./recipients";
import { FEC_WRITER_VERSION } from "./writer";

const FEC_HEAD = {
  lastModified: "Sun, 20 Dec 2026 19:18:23 GMT",
  etag: '"81e3160265a7cbff47568a3de995af2b-329"',
  contentLength: 2_759_390_982,
};
const PREFIX = "fec/2026/aggregate/20261220T191823Z/";
const PROD_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  GITHUB_SHA: "abc123",
  GITHUB_RUN_ID: "50679832665",
} as unknown as NodeJS.ProcessEnv;

const ROWS: FixtureRow[] = [
  { cmte: "C00000001", name: "ADAMS, ANN", amt: 150, dt: "01052026" },
  { cmte: "C00000001", name: "ADAMS, ANN", amt: 100, dt: "02062026" },       // 250 → above the floor
  { cmte: "C00000002", name: "ADAMS, ANN", amt: 5000, dt: "03072026", tx: "10" },
  { cmte: "C00000001", name: "BAKER, BOB", amt: 25, dt: "04082026" },        // sub-floor, still kept
  { cmte: "C00000002", name: "CHEN, CY", amt: 300, dt: "05092026", employer: "TAB\tCO \\ SONS" },
];

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "civitics-keep-agg-"));
}
function removeTmp(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
const lines = (file: string): string[] =>
  zlib.gunzipSync(fs.readFileSync(file)).toString("utf8").split("\n").filter(Boolean);
const sha256 = (bytes: Buffer): string => crypto.createHash("sha256").update(bytes).digest("hex");

/** An uploader that copies into `bucket`, keyed by the last path segment. */
function copyTo(bucket: string) {
  const keys: string[] = [];
  const upload: AggregateUploader = async (key, src) => {
    keys.push(key);
    fs.copyFileSync(src, path.join(bucket, path.basename(key)));
    return true;
  };
  return { upload, keys };
}

/** Everything a writer reads from the stage. */
async function writerInputs(r: IndivStreamResult) {
  return {
    donors:   await collect(r.readDonorInputs()),
    cand:     await collect(r.readAggregations()),
    cmte:     await collect(r.readCommitteeAggregations()),
    brackets: r.readSmallDollarBrackets(),
  };
}

/** Run `fn` with console.info and console.warn captured. */
async function quietly<T>(fn: () => Promise<T>): Promise<{ value: T; warnings: string[]; infos: string[] }> {
  const warnings: string[] = [], infos: string[] = [];
  const { warn, info } = console;
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };
  console.info = (...a: unknown[]) => { infos.push(a.map(String).join(" ")); };
  try { return { value: await fn(), warnings, infos }; }
  finally { console.warn = warn; console.info = info; }
}

test("the stamp is the file's Last-Modified, in one form, or nothing", () => {
  assert.equal(aggregateStamp("Sun, 20 Dec 2026 19:18:23 GMT"), "20261220T191823Z");
  assert.equal(aggregateStamp("Sun, 20 Dec 2026 19:18:23 UTC"), "20261220T191823Z");
  for (const v of [null, undefined, "", "not-a-date"]) assert.equal(aggregateStamp(v), null);
});

test("both files and a manifest are kept under the drop's key, the manifest last", async () => {
  const dir = tmp(), bucket = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    const { upload, keys } = copyTo(bucket);
    const { value: kept, warnings, infos } = await quietly(() =>
      keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV }).kept!,
    );

    assert.deepEqual(kept, {
      ok: true, key: PREFIX,
      agg_bytes: result.mergedFiles.agg.bytes, meta_bytes: result.mergedFiles.meta.bytes,
    });
    assert.deepEqual([...keys].sort(), ["agg.sorted.gz", "manifest.json", "meta.sorted.gz"].map((n) => PREFIX + n));
    assert.equal(keys[2], `${PREFIX}manifest.json`);
    assert.deepEqual(warnings, []);
    assert.equal(infos.length, 1);
    assert.ok(infos[0]!.includes(`aggregate kept at ${PREFIX}`), infos[0]);

    const m = JSON.parse(fs.readFileSync(path.join(bucket, "manifest.json"), "utf8"));
    assert.equal(m.manifest_version, 2);
    assert.equal(m.writer_version, FEC_WRITER_VERSION);
    assert.equal(m.cycle, "2026");
    assert.deepEqual(m.source, {
      file: "indiv26.zip", last_modified: FEC_HEAD.lastModified, etag: FEC_HEAD.etag, content_length: 2_759_390_982,
    });
    // Three donors; one candidate pair and two committee pairs clear $200; BAKER's $25 does not.
    assert.deepEqual(m.counts, {
      uniqueDonors: 3, candPairs: 1, cmtePairs: 2, donorRows: 2, residualGroups: 1, residualCents: 2_500,
    });
    assert.equal(m.floor_cents, MIN_AGGREGATE_CENTS);
    assert.deepEqual(m.key_layout, JSON.parse(JSON.stringify(INDIV_KEY_LAYOUT)));
    assert.deepEqual(m.record_format, JSON.parse(JSON.stringify(INDIV_RECORD_FORMAT)));
    assert.equal(m.latest_date_rule, "text");
    assert.equal(m.github_sha, "abc123");
    assert.equal(m.github_run_id, "50679832665");
    for (const [which, name] of [["agg", "agg.sorted.gz"], ["meta", "meta.sorted.gz"]] as const) {
      const bytes = fs.readFileSync(path.join(bucket, name));
      assert.deepEqual(m.files[which], { name, bytes: bytes.length, sha256: sha256(bytes) });
    }
    await result.dispose();
  } finally { removeTmp(dir); removeTmp(bucket); }
});

test("the kept files are the writers' input record for record, sub-floor groups included", async () => {
  const dir = tmp(), bucket = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    const { upload } = copyTo(bucket);
    await quietly(() =>
      keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV }).kept!,
    );

    const agg = lines(path.join(bucket, "agg.sorted.gz")).map((l) => {
      const [key, cents, count, maxDt] = l.split("\t");
      const [donorFingerprint, route, recipient] = key!.split("\x1f");
      return { donorFingerprint, route, recipient, cents: Number(cents), count: Number(count), maxDt };
    });
    const over = (route: string, id: "candId" | "cmteId") =>
      agg.filter((r) => r.route === route && r.cents >= MIN_AGGREGATE_CENTS).map((r) => ({
        donorFingerprint: r.donorFingerprint, [id]: r.recipient, totalCents: r.cents, txCount: r.count, latestDate: r.maxDt,
      }));
    assert.deepEqual(over("C", "candId"), await collect(result.readAggregations()));
    assert.deepEqual(over("M", "cmteId"), await collect(result.readCommitteeAggregations()));
    assert.deepEqual(agg.filter((r) => r.cents < MIN_AGGREGATE_CENTS).map((r) => r.donorFingerprint), ["BAKER BOB|45402"]);

    const donors = (await collect(result.readDonorInputs())).map((d) => d.fingerprint);
    const meta = lines(path.join(bucket, "meta.sorted.gz")).map((l) => l.split("\t")[0]!);
    assert.deepEqual(meta, ["ADAMS ANN|45402", "BAKER BOB|45402", "CHEN CY|45402"]);
    assert.deepEqual(meta.filter((fp) => donors.includes(fp)), donors);
    await result.dispose();
  } finally { removeTmp(dir); removeTmp(bucket); }
});

test("record format version 1: a line that changes here means bumping INDIV_RECORD_FORMAT or INDIV_KEY_LAYOUT", async () => {
  const dir = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    assert.deepEqual([INDIV_KEY_LAYOUT.version, INDIV_RECORD_FORMAT.version], [1, 1]);
    assert.deepEqual(lines(result.mergedFiles.agg.path), [
      "ADAMS ANN|45402\x1fC\x1fH6OH00001\t25000\t2\t02062026",
      "ADAMS ANN|45402\x1fM\x1fC00000002\t500000\t1\t03072026",
      "BAKER BOB|45402\x1fC\x1fH6OH00001\t2500\t1\t04082026",
      "CHEN CY|45402\x1fM\x1fC00000002\t30000\t1\t05092026",
    ]);
    assert.deepEqual(lines(result.mergedFiles.meta.path), [
      "ADAMS ANN|45402\t1\tADAMS, ANN\tDAYTON\tOH\t45402\tACME\tENGINEER",
      "BAKER BOB|45402\t4\tBAKER, BOB\tDAYTON\tOH\t45402\tACME\tENGINEER",
      "CHEN CY|45402\t5\tCHEN, CY\tDAYTON\tOH\t45402\tTAB\\tCO \\\\ SONS\tENGINEER",
    ]);
    await result.dispose();
  } finally { removeTmp(dir); }
});

test("the same input gives the same bytes twice, whatever the sort buffer", async () => {
  const digests: string[] = [];
  for (const buffer of [undefined, undefined, 2]) {
    const dir = tmp();
    try {
      const r = await streamFixture(dir, ROWS, buffer);
      digests.push([r.mergedFiles.agg.path, r.mergedFiles.meta.path].map((p) => sha256(fs.readFileSync(p))).join(" "));
      await r.dispose();
    } finally { removeTmp(dir); }
  }
  assert.equal(digests[1], digests[0]);
  assert.equal(digests[2], digests[0]);
});

// ---------------------------------------------------------------------------
// FIX-1535 — the latest-gift date's rule
// ---------------------------------------------------------------------------

/** A donor in both years of the cycle, and one whose only dates are in one. */
const BOTH_YEARS: FixtureRow[] = [
  { cmte: "C00000001", name: "DUAL, DEE", amt: 200, dt: "12152025" },
  { cmte: "C00000001", name: "DUAL, DEE", amt: 200, dt: "06012026" },
  { cmte: "C00000002", name: "SOLO, SAM", amt: 300, dt: "03012026" },
  { cmte: "C00000002", name: "SOLO, SAM", amt: 300, dt: "04012026" },
];

test("FIX-1535 with no rule given, both files hold the bytes they held before the rule existed", async () => {
  // Taken at 99f0da0a, over the records and not the gzip: a gzip header names
  // the operating system, so the same records hash differently here and in CI.
  const before = {
    agg:  "61f7c733879b44647482c50f8c56bf6998480fa69228a7cdff2c38eb08bcace9",
    meta: "03c4e1ad11fd73f7ac0bd06990f71eb04fad9c320fdbb0799f4616f0d648ae57",
  };
  // The bound here is before every gift in ROWS: `text` must not look at it.
  for (const [rule, bound] of [[undefined, undefined], ["text", undefined], ["text", "2020-01-01"]] as const) {
    const dir = tmp();
    try {
      const r = await streamFixture(dir, ROWS, undefined, rule, bound);
      assert.equal(r.latestDateRule, "text");
      assert.equal(r.latestDateBound, null);
      for (const which of ["agg", "meta"] as const) {
        assert.equal(sha256(zlib.gunzipSync(fs.readFileSync(r.mergedFiles[which].path))), before[which], `${which}, rule ${rule}, bound ${bound}`);
      }
      await r.dispose();
    } finally { removeTmp(dir); }
  }
});

test("FIX-1535 a donor in both years: text keeps the first year's gift, date the second's, and nothing else moves", async () => {
  // Every buffer size and either file order: the fold is associative, so where
  // the runs split must not decide the date.
  const kept = async (rule: "text" | "date", rows: FixtureRow[], buffer?: number) => {
    const dir = tmp();
    try {
      const r = await streamFixture(dir, rows, buffer, rule);
      const out = lines(r.mergedFiles.agg.path);
      await r.dispose();
      return out;
    } finally { removeTmp(dir); }
  };
  const solo = "SOLO SAM|45402\x1fM\x1fC00000002\t60000\t2\t04012026";
  for (const rows of [BOTH_YEARS, [...BOTH_YEARS].reverse()]) {
    for (const buffer of [undefined, 1]) {
      assert.deepEqual(await kept("text", rows, buffer), ["DUAL DEE|45402\x1fC\x1fH6OH00001\t40000\t2\t12152025", solo]);
      assert.deepEqual(await kept("date", rows, buffer), ["DUAL DEE|45402\x1fC\x1fH6OH00001\t40000\t2\t06012026", solo]);
    }
  }
});

test("FIX-1535 under date a gift dated after the file's day is refused: it loses, and alone it leaves no date", async () => {
  const rows: FixtureRow[] = [
    { cmte: "C00000001", name: "BOTH, BEA", amt: 200, dt: "01013312" },
    { cmte: "C00000001", name: "BOTH, BEA", amt: 200, dt: "03032025" },
    { cmte: "C00000001", name: "EDGE, ED",  amt: 200, dt: "12212026" },   // the day after
    { cmte: "C00000001", name: "EDGE, ED",  amt: 200, dt: "12202026" },   // the file's own day
    { cmte: "C00000002", name: "LONE, LIZ", amt: 300, dt: "01013312" },   // one gift: never folded
    { cmte: "C00000002", name: "PAIR, PAM", amt: 300, dt: "01013312" },
    { cmte: "C00000002", name: "PAIR, PAM", amt: 300, dt: "12212026" },
    { cmte: "C00000002", name: "TYPO, TIM", amt: 300, dt: "01013312" },
    { cmte: "C00000002", name: "TYPO, TIM", amt: 300, dt: "9312026" },
  ];
  const expected = [
    "BOTH BEA|45402\x1fC\x1fH6OH00001\t40000\t2\t03032025",
    "EDGE ED|45402\x1fC\x1fH6OH00001\t40000\t2\t12202026",
    "LONE LIZ|45402\x1fM\x1fC00000002\t30000\t1\t",
    "PAIR PAM|45402\x1fM\x1fC00000002\t60000\t2\t",
    "TYPO TIM|45402\x1fM\x1fC00000002\t60000\t2\t9312026",
  ];
  for (const order of [rows, [...rows].reverse()]) {
    for (const buffer of [undefined, 1]) {
      const dir = tmp();
      try {
        const r = await streamFixture(dir, order, buffer, "date", "2026-12-20");
        assert.deepEqual(lines(r.mergedFiles.agg.path), expected);
        // What a writer is handed for the pairs left without a date: null, or a
        // string its parseDate refuses. Both become the cycle's January 1.
        const handed = (await collect(r.readCommitteeAggregations())).map((a) => a.latestDate);
        assert.deepEqual(handed, [null, null, "9312026"]);
        await r.dispose();
      } finally { removeTmp(dir); }
    }
  }
});

test("FIX-1535 the manifest names the rule and the bound its dates were chosen by, and the format's version does not move", async () => {
  // `text` refuses nothing, so its bound is null even when it was handed one.
  for (const [rule, bound] of [["date", "2026-12-20"], ["text", null]] as const) {
    const dir = tmp(), bucket = tmp();
    try {
      const result = await streamFixture(dir, BOTH_YEARS, undefined, rule, "2026-12-20");
      const { upload } = copyTo(bucket);
      await quietly(() =>
        keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV }).kept!,
      );
      const m = JSON.parse(fs.readFileSync(path.join(bucket, "manifest.json"), "utf8"));
      assert.equal(m.latest_date_rule, rule);
      assert.equal(m.latest_date_bound, bound);
      assert.equal(m.record_format.version, 1);
      assert.match(m.record_format.agg[2], /latest_date_rule/);
      await result.dispose();
    } finally { removeTmp(dir); removeTmp(bucket); }
  }
});

/** Keep with `upload`, read every writer input meanwhile, then dispose. */
async function runBeside(upload: AggregateUploader, timeoutMs?: number) {
  const dir = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    const { value, warnings } = await quietly(async () => {
      const keeping = keepAggregate(
        result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV, timeoutMs },
      );
      const inputs = await writerInputs(result);
      await keeping.dispose();
      return { inputs, kept: await keeping.kept! };
    });
    assert.equal(fs.existsSync(result.mergedFiles.agg.path), false, "dispose must still delete the sort files");
    return { ...value, warnings };
  } finally { removeTmp(dir); }
}

test("an upload that is refused, throws or never answers changes nothing the writers read", async () => {
  const good = await runBeside(async () => true);
  assert.equal(good.kept.ok, true);
  assert.deepEqual(good.warnings, []);

  const cases: Array<[string, AggregateUploader, RegExp]> = [
    ["refused",       async () => false,                                   /agg\.sorted\.gz was not uploaded/],
    ["manifest only", async (key) => !key.endsWith("manifest.json"),       /manifest\.json was not uploaded/],
    ["throws",        async () => { throw new Error("socket hang up"); },  /socket hang up/],
    ["never answers", () => new Promise<boolean>(() => undefined),         /no answer from R2 in 0\.05 s/],
  ];
  for (const [name, upload, reason] of cases) {
    const bad = await runBeside(upload, name === "never answers" ? 50 : undefined);
    assert.deepEqual(bad.inputs, good.inputs, name);
    assert.ok(!bad.kept.ok, name);
    assert.match(bad.kept.reason, reason, name);
    assert.equal(bad.warnings.length, 1, name);
    assert.ok(bad.warnings[0]!.includes(PREFIX), bad.warnings[0]);
    assert.equal(aggregateKeptMetadata({ "2026": bad.kept }).aggregate_kept!.ok, false, name);
  }
});

test("dispose waits for an upload in flight before it deletes the files under it", async () => {
  const dir = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    let presentAtTheEnd = false;
    const { value: order } = await quietly(async () => {
      const seen: string[] = [];
      const keeping = keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, {
        env: PROD_ENV,
        upload: async (_key, src) => {
          await new Promise((r) => setTimeout(r, 30));
          presentAtTheEnd = fs.existsSync(src);
          seen.push("uploaded");
          return true;
        },
      });
      await keeping.dispose();
      seen.push("disposed");
      return seen;
    });
    assert.deepEqual(order, ["uploaded", "uploaded", "uploaded", "disposed"]);
    assert.equal(presentAtTheEnd, true);
  } finally { removeTmp(dir); }
});

test("a scoped run keeps nothing; a drop with no Last-Modified and a local database are not kept, with the reason", async () => {
  const dir = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    let calls = 0;
    const upload: AggregateUploader = async () => { calls++; return true; };

    const scoped = keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: true }, { upload, env: PROD_ENV });
    assert.equal(scoped.kept, null);
    assert.deepEqual(aggregateKeptMetadata({}), {});

    const nameless = await quietly(() =>
      keepAggregate(result, { cycle: "2026", fecHead: null, isScoped: false }, { upload, env: PROD_ENV }).kept!,
    );
    assert.equal(nameless.value.ok, false);
    assert.match(nameless.warnings[0]!, /no Last-Modified/);

    const local = await quietly(() =>
      keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, {
        upload, env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" } as unknown as NodeJS.ProcessEnv,
      }).kept!,
    );
    assert.equal(local.value.ok, false);
    assert.match(local.warnings[0]!, /the database is local/);
    assert.equal(calls, 0);
    await scoped.dispose();
  } finally { removeTmp(dir); }
});

test("the sync row carries one key, per cycle, ok only when every cycle was kept", () => {
  const ok: AggregateKept = { ok: true, key: "fec/2026/aggregate/x/", agg_bytes: 1, meta_bytes: 2 };
  const no: AggregateKept = { ok: false, key: "fec/2028/aggregate/x/", reason: "refused" };
  assert.deepEqual(aggregateKeptMetadata({ "2026": ok }), { aggregate_kept: { ok: true, cycles: { "2026": ok } } });
  assert.deepEqual(aggregateKeptMetadata({ "2026": ok, "2028": no }), {
    aggregate_kept: { ok: false, cycles: { "2026": ok, "2028": no } },
  });
});

// ---------------------------------------------------------------------------
// cc-471 — the recipient maps
// ---------------------------------------------------------------------------

const CANDIDATES = new Map([["S6OH00003", "official-3"], ["H6OH00001", "official-1"]]);
const COMMITTEES = new Map([["C00000002", "entity-2"]]);

test("the maps go beside the aggregate as they stood when handed over, and dispose waits for them", async () => {
  const dir = tmp(), bucket = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    const { upload, keys } = copyTo(bucket);
    const committees = new Map(COMMITTEES);
    const { warnings, infos } = await quietly(async () => {
      const keeping = keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV });
      void keeping.keepRecipients({ candidates: CANDIDATES, committees });
      committees.set("C99999999", "added by a later stage");
      await keeping.dispose();
    });
    assert.deepEqual(warnings, []);
    assert.ok(infos.some((l) => /recipient maps kept — 2 candidate id\(s\), 1 committee id\(s\)/.test(l)), infos.join("\n"));
    assert.ok(keys.includes(`${PREFIX}recipients.json.gz`));
    assert.deepEqual(decodeRecipients(fs.readFileSync(path.join(bucket, "recipients.json.gz"))), {
      version: 1, cycle: "2026",
      candidates: { H6OH00001: "official-1", S6OH00003: "official-3" },
      committees: { C00000002: "entity-2" },
    });
  } finally { removeTmp(dir); removeTmp(bucket); }
});

test("maps that cannot be uploaded are one warning, and the aggregate is still kept", async () => {
  const cases: Array<[string, () => Promise<boolean>, RegExp]> = [
    ["refused",       async () => false,                                  /R2 refused it/],
    ["throws",        async () => { throw new Error("socket hang up"); }, /socket hang up/],
    ["never answers", () => new Promise<boolean>(() => undefined),        /no answer from R2 in 0\.05 s/],
  ];
  for (const [name, answer, reason] of cases) {
    const dir = tmp();
    try {
      const result = await streamFixture(dir, ROWS);
      const upload: AggregateUploader = async (key) => (key.endsWith("recipients.json.gz") ? answer() : true);
      const { value, warnings } = await quietly(async () => {
        const keeping = keepAggregate(
          result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV, smallTimeoutMs: 50 },
        );
        const maps = keeping.keepRecipients({ candidates: CANDIDATES, committees: COMMITTEES });
        await keeping.dispose();
        return { kept: await keeping.kept!, maps: await maps };
      });
      assert.equal(value.maps, false, name);
      assert.equal(value.kept.ok, true, name);
      assert.equal(warnings.length, 1, name);
      assert.match(warnings[0]!, reason, name);
      assert.equal(fs.existsSync(result.mergedFiles.agg.path), false, name);
    } finally { removeTmp(dir); }
  }
});

test("no committee map is kept as null and said; a run whose aggregate is not kept keeps no maps", async () => {
  const dir = tmp(), bucket = tmp();
  try {
    const result = await streamFixture(dir, ROWS);
    const { upload, keys } = copyTo(bucket);
    const maps = { candidates: CANDIDATES, committees: null };
    const none = await quietly(async () => {
      const at = (fecHead: typeof FEC_HEAD | null, isScoped: boolean, env = PROD_ENV) =>
        keepAggregate(result, { cycle: "2026", fecHead, isScoped }, { upload, env }).keepRecipients(maps);
      return Promise.all([
        at(FEC_HEAD, true), at(null, false),
        at(FEC_HEAD, false, { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" } as unknown as NodeJS.ProcessEnv),
      ]);
    });
    assert.deepEqual(none.value, [false, false, false]);
    assert.deepEqual(keys, []);

    const { infos } = await quietly(async () => {
      const keeping = keepAggregate(result, { cycle: "2026", fecHead: FEC_HEAD, isScoped: false }, { upload, env: PROD_ENV });
      assert.equal(await keeping.keepRecipients(maps), true);
      await keeping.dispose();
    });
    assert.ok(infos.some((l) => l.includes("no committee map was built this run")), infos.join("\n"));
    assert.equal(decodeRecipients(fs.readFileSync(path.join(bucket, "recipients.json.gz"))).committees, null);
  } finally { removeTmp(dir); removeTmp(bucket); }
});

test("two maps compared: moved, new and left, our ids on either side of a moved or left entry, and FEC's of all three", () => {
  const base = { H1: "a", H2: "b", H3: "c", H4: "d" };
  assert.deepEqual(compareRecipients(base, new Map([["H1", "a"], ["H2", "z"], ["H4", "d"], ["H5", "e"]])), {
    counts: { moved: 1, new: 1, left: 1 }, movedIds: ["b", "z", "c"], fecIds: new Set(["H2", "H3", "H5"]),
  });
  assert.deepEqual(compareRecipients(base, new Map(Object.entries(base))), { counts: { moved: 0, new: 0, left: 0 }, movedIds: [], fecIds: new Set() });
});

test("a recipients file of another version is refused", () => {
  const bytes = encodeRecipients("2026", { candidates: CANDIDATES, committees: null });
  const other = { ...decodeRecipients(bytes), version: 2 };
  assert.throws(() => decodeRecipients(zlib.gzipSync(JSON.stringify(other))), /version 2; this run reads 1/);
});
