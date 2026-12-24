/**
 * FIX-903 — weekday "new FEC drop" trigger.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/drop-check.test.ts
 *
 * FEC publishes indiv{yy}.zip on Sundays ~15:20 UTC, hours after the nightly's
 * Sunday heavy run has already finished, so a weekday nightly needs its own
 * reason to invoke fec_bulk. indivDropIsAhead is that reason; nightlyFecCycles
 * decides which cycles both the probe and the run it triggers operate on
 * (FIX-1532).
 *
 * No network and no DB: every HEAD is injected, every `db` is a stub.
 *
 * Timestamps below are the real measured values from the 2026-07-26
 * investigation that surfaced this bug.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentFecCycle,
  cycleFileUrl,
  indivDropIsAhead,
  indivFileUrl,
  nightlyFecCycles,
  readNightlyFecCycles,
  requiredCycleFiles,
  resolveProbeCycles,
  probeIndivDrop,
  probeIndivDrops,
  pickRecordedProbe,
  recordDropProbe,
  FEC_DROP_PROBE_KEY,
  type IndivDropProbe,
  type NightlyFecCycles,
} from "./drop-check";
import { shouldRunFecBulk, type FecBulkTriggerInputs } from "../fec-hold";

// Measured 2026-07-26 against prod + a live HEAD of indiv26.zip.
const WATERMARK_JUL_12 = "Sun, 12 Jul 2026 15:23:58 GMT";
const RUNSTATE_JUL_19  = "Sun, 19 Jul 2026 15:25:22 GMT";
const LIVE_JUL_26      = "Sun, 26 Jul 2026 15:18:36 GMT";

// ---------------------------------------------------------------------------
// indivDropIsAhead
// ---------------------------------------------------------------------------

test("probe ahead of the watermark → a drop is pending", () => {
  assert.equal(indivDropIsAhead(WATERMARK_JUL_12, LIVE_JUL_26), true);
  assert.equal(indivDropIsAhead(WATERMARK_JUL_12, RUNSTATE_JUL_19), true);
});

test("probe equal to the watermark → NOT pending (the FIX-193 gate would skip it anyway)", () => {
  assert.equal(indivDropIsAhead(LIVE_JUL_26, LIVE_JUL_26), false);
});

test("probe equal to the watermark in a different but equivalent HTTP date format → NOT pending", () => {
  // Comparison is by parsed timestamp, not string equality, so a header format
  // change on FEC's side must not read as a new drop.
  assert.equal(indivDropIsAhead("Sun, 26 Jul 2026 15:18:36 GMT", "Sun, 26 Jul 2026 15:18:36 UTC"), false);
});

test("probe behind the watermark → NOT pending", () => {
  assert.equal(indivDropIsAhead(LIVE_JUL_26, WATERMARK_JUL_12), false);
});

test("probe null/unparseable (HEAD failed) → fail closed, never launch a ~2.5h ingest", () => {
  for (const probe of [null, undefined, "", "not-a-date"]) {
    assert.equal(
      indivDropIsAhead(WATERMARK_JUL_12, probe),
      false,
      `probe=${JSON.stringify(probe)} must fail closed`,
    );
  }
});

test("stored null/unparseable (cycle never ingested) with a good probe → pending", () => {
  for (const stored of [null, undefined, "", "not-a-date"]) {
    assert.equal(
      indivDropIsAhead(stored, LIVE_JUL_26),
      true,
      `stored=${JSON.stringify(stored)} with a live probe means there IS work to do`,
    );
  }
});

test("both unparseable → NOT pending (the probe side still fails closed)", () => {
  assert.equal(indivDropIsAhead(null, null), false);
  assert.equal(indivDropIsAhead("garbage", "garbage"), false);
});

// ---------------------------------------------------------------------------
// currentFecCycle
// ---------------------------------------------------------------------------

test("currentFecCycle: an even year IS the cycle", () => {
  assert.equal(currentFecCycle(new Date(2026, 6, 26)), "2026");
  assert.equal(currentFecCycle(new Date(2024, 0, 1)),  "2024");
});

test("currentFecCycle: an odd year files into the following even year", () => {
  assert.equal(currentFecCycle(new Date(2027, 6, 26)), "2028");
  assert.equal(currentFecCycle(new Date(2025, 11, 31)), "2026");
});

// ---------------------------------------------------------------------------
// FIX-1532, FIX-1536 — nightlyFecCycles: the lists follow the files, not the calendar
// ---------------------------------------------------------------------------

type HeadAnswer = number | null | Error;

/** An injected HEAD: one answer for every file, but for those named in `but`. Records what it was asked. */
function headStub(answer: HeadAnswer, but: Record<string, HeadAnswer> = {}) {
  const asked: string[] = [];
  const head = async (url: string): Promise<{ status: number | null }> => {
    asked.push(url);
    const name = url.slice(url.lastIndexOf("/") + 1);
    const said = name in but ? but[name]! : answer;
    if (said instanceof Error) throw said;
    return { status: said };
  };
  return { head, asked };
}

const FILES_28 = ["indiv28.zip", "weball28.zip", "cm28.zip", "pas228.zip"];

/** Run `fn` with console.info captured, and return its lines beside its result. */
async function withInfoLines<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const real = console.info;
  console.info = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    return { value: await fn(), lines };
  } finally {
    console.info = real;
  }
}

const CLOSED_2026: NightlyFecCycles = { indiv: ["2026"], pac: ["2024", "2026"] };
const BOTH_2027: NightlyFecCycles = { indiv: ["2026", "2028"], pac: ["2026", "2028"] };

test("FIX-1532 2026-12-27: today's lists byte for byte, and no HEAD is made", async () => {
  const { head, asked } = headStub(new Error("an even year must not ask"));
  const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2026, 11, 27), head));
  assert.deepEqual(value, CLOSED_2026);
  assert.equal(value.pac.join(","), "2024,2026");
  assert.equal(value.indiv.join(","), "2026");
  assert.deepEqual(asked, []);
  assert.deepEqual(lines, []);
});

test("FIX-1532 2027-01-02, nothing of 2028 there: 2026 stays loaded, four HEADs, one line", async () => {
  const { head, asked } = headStub(404);
  const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 0, 2), head));
  assert.deepEqual(value, CLOSED_2026);
  assert.deepEqual(requiredCycleFiles("2028"), FILES_28);
  assert.deepEqual(asked, FILES_28.map((name) => cycleFileUrl("2028", name)));
  assert.equal(asked[0], indivFileUrl("2028"));
  assert.deepEqual(lines, [
    "  [fec-cycles] next cycle 2028: indiv28.zip, weball28.zip, cm28.zip, pas228.zip not published (HEAD 404) " +
      "→ cycles=2024,2026 indiv=2026 (FIX-1532, FIX-1536)",
  ]);
});

test("FIX-1532 2027-01-02, every HEAD unreadable: the same lists, and the word in the line", async () => {
  for (const [answer, said] of [
    [null, "got no answer"],
    [new Error("socket hang up"), "got no answer"],
    [503, "503"],
    [403, "403"],
  ] as const) {
    const { head, asked } = headStub(answer);
    const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 0, 2), head));
    assert.deepEqual(value, CLOSED_2026, `answer=${String(answer)}`);
    assert.equal(asked.length, 4);
    assert.equal(lines.length, 1);
    assert.ok(lines[0]!.includes(`${FILES_28.join(", ")} unreadable (HEAD ${said})`), lines[0]);
  }
});

test("FIX-1536 indiv28.zip is out and one of the other three is a 404: not listed, and the line names it", async () => {
  for (const name of FILES_28.slice(1)) {
    const { head } = headStub(200, { [name]: 404 });
    const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 2, 7), head));
    assert.deepEqual(value, CLOSED_2026, name);
    assert.deepEqual(lines, [
      `  [fec-cycles] next cycle 2028: ${name} not published (HEAD 404) → cycles=2024,2026 indiv=2026 (FIX-1532, FIX-1536)`,
    ]);
  }
});

test("FIX-1536 one file unreadable: not listed; beside a 404, the 404 is the answer", async () => {
  for (const answer of [503, null, new Error("socket hang up")]) {
    const { head } = headStub(200, { "cm28.zip": answer });
    const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 2, 7), head));
    assert.deepEqual(value, CLOSED_2026);
    assert.ok(lines[0]!.includes(`: cm28.zip unreadable (HEAD ${answer === 503 ? 503 : "got no answer"})`), lines[0]);
  }
  const { head } = headStub(200, { "cm28.zip": 503, "pas228.zip": 404 });
  const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 2, 7), head));
  assert.deepEqual(value, CLOSED_2026);
  assert.ok(lines[0]!.includes(": pas228.zip not published (HEAD 404)"), lines[0]);
});

test("FIX-1532 2027-03-07, all four published: both cycles in both lists", async () => {
  const { head, asked } = headStub(200);
  const { value, lines } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 2, 7), head));
  assert.deepEqual(value, BOTH_2027);
  assert.equal(asked.length, 4);
  assert.ok(lines[0]!.includes(`${FILES_28.join(", ")} published (HEAD 200) → cycles=2026,2028 indiv=2026,2028`), lines[0]);
});

test("FIX-1532 2027-12-31, published: still both", async () => {
  const { head } = headStub(200);
  const { value } = await withInfoLines(() => readNightlyFecCycles(new Date(2027, 11, 31), head));
  assert.deepEqual(value, BOTH_2027);
});

test("FIX-1532 2028-01-01: the new cycle alone, 2026 back in the pac pair only, no HEAD", async () => {
  const { head, asked } = headStub(new Error("an even year must not ask"));
  const { value } = await withInfoLines(() => readNightlyFecCycles(new Date(2028, 0, 1), head));
  assert.deepEqual(value, { indiv: ["2028"], pac: ["2026", "2028"] });
  assert.deepEqual(asked, []);
});

test("FIX-1532 an even year ignores what is said about the next file", () => {
  for (const published of [true, false, "unreadable"] as const) {
    assert.deepEqual(nightlyFecCycles(new Date(2026, 6, 26), published), CLOSED_2026);
  }
});

// ---------------------------------------------------------------------------
// resolveProbeCycles
// ---------------------------------------------------------------------------

/** The lists on a date with the next file unpublished; `asked` counts the reads. */
function listsOn(now: Date, published: boolean = false) {
  const calls = { n: 0 };
  return { calls, lists: async () => { calls.n++; return nightlyFecCycles(now, published); } };
}

test('resolveProbeCycles: no override, July 2026 → ["2026"] (the calendar rule said "2026")', async () => {
  assert.deepEqual(await resolveProbeCycles(undefined, listsOn(new Date(2026, 6, 26)).lists), ["2026"]);
});

test('resolveProbeCycles: no override, July 2027 → ["2026"] until the next file exists, then both (the calendar rule said "2028")', async () => {
  assert.deepEqual(await resolveProbeCycles("", listsOn(new Date(2027, 6, 26)).lists), ["2026"]);
  assert.deepEqual(await resolveProbeCycles("", listsOn(new Date(2027, 6, 26), true).lists), ["2026", "2028"]);
});

test("resolveProbeCycles: an explicit FEC_INDIV_CYCLES override wins, and the lists are never read", async () => {
  const { lists, calls } = listsOn(new Date(2027, 6, 26));
  assert.deepEqual(await resolveProbeCycles("2024", lists), ["2024"]);
  assert.equal(calls.n, 0);
});

test("resolveProbeCycles: a multi-cycle override probes the highest listed cycle", async () => {
  const { lists } = listsOn(new Date(2026, 6, 26));
  assert.deepEqual(await resolveProbeCycles("2020,2022,2024", lists), ["2024"]);
  assert.deepEqual(await resolveProbeCycles(" 2024 , 2020 ", lists), ["2024"]);
});

test("resolveProbeCycles: a malformed override falls back to the nightly's list", async () => {
  for (const v of [",", "abc", "24", "2024x"]) {
    assert.deepEqual(
      await resolveProbeCycles(v, listsOn(new Date(2026, 6, 26)).lists),
      ["2026"],
      `override=${JSON.stringify(v)} should fall back`,
    );
  }
});

// ---------------------------------------------------------------------------
// FIX-1532 — the drop trigger over two cycles, and which probe is recorded
// ---------------------------------------------------------------------------

const LIVE_28 = "Sun, 07 Mar 2027 16:02:11 GMT";

/** Probe 2026 and 2028 with each file's Last-Modified injected (null = the HEAD failed). */
async function probeTwo(remote: { "2026": string | null; "2028": string | null }): Promise<IndivDropProbe[]> {
  const { db } = stubDb({
    "2026": { last_modified: LIVE_JUL_26 },
    "2028": { last_modified: LIVE_JUL_26 },
  });
  const { value, lines } = await withInfoLines(() =>
    probeIndivDrops(db, ["2026", "2028"], async (url) => {
      const lm = remote[url === indivFileUrl("2026") ? "2026" : "2028"];
      return lm === null ? null : { lastModified: lm, etag: null, contentLength: null };
    }),
  );
  // Each cycle has its own line, in list order, whatever the verdict.
  assert.equal(lines.length, 2);
  assert.ok(lines[0]!.includes("[fec-drop-check] cycle=2026"), lines[0]);
  assert.ok(lines[1]!.includes("[fec-drop-check] cycle=2028"), lines[1]);
  return value;
}

test("FIX-1532 the drop trigger: pending when either cycle is ahead of its own watermark", async () => {
  const first = await probeTwo({ "2026": LIVE_28, "2028": LIVE_JUL_26 });
  assert.deepEqual(first.map((p) => p.pending), [true, false]);
  assert.equal(pickRecordedProbe(first).cycle, "2026");

  const second = await probeTwo({ "2026": LIVE_JUL_26, "2028": LIVE_28 });
  assert.deepEqual(second.map((p) => p.pending), [false, true]);
  assert.equal(pickRecordedProbe(second).cycle, "2028");

  const both = await probeTwo({ "2026": LIVE_28, "2028": LIVE_28 });
  assert.deepEqual(both.map((p) => p.pending), [true, true]);
  assert.equal(pickRecordedProbe(both).cycle, "2026");
});

test("FIX-1532 the drop trigger: neither ahead → not pending, and the last listed cycle is recorded", async () => {
  const probes = await probeTwo({ "2026": LIVE_JUL_26, "2028": LIVE_JUL_26 });
  assert.equal(probes.some((p) => p.pending), false);
  assert.equal(pickRecordedProbe(probes).cycle, "2028");
});

test("FIX-1532 the drop trigger: an unreadable HEAD fails closed for its own cycle only", async () => {
  const none = await probeTwo({ "2026": null, "2028": null });
  assert.equal(none.some((p) => p.pending), false);
  assert.equal(pickRecordedProbe(none).remote_last_modified, null);

  const one = await probeTwo({ "2026": null, "2028": LIVE_28 });
  assert.deepEqual(one.map((p) => p.pending), [false, true]);
  assert.equal(pickRecordedProbe(one).cycle, "2028");
});

test("FIX-1532 a cycle with no watermark yet is pending as soon as its file is readable", async () => {
  const { db } = stubDb({ "2026": { last_modified: LIVE_JUL_26 } });
  const { value } = await withInfoLines(() =>
    probeIndivDrops(db, ["2026", "2028"], async () => ({ lastModified: LIVE_JUL_26, etag: null, contentLength: null })),
  );
  assert.deepEqual(value.map((p) => p.pending), [false, true]);
});

// ---------------------------------------------------------------------------
// FIX-1163 — probeIndivDrop / recordDropProbe
//
// These DO touch the module's DB wrapper, but only through a stub `db` and an
// injected HEAD. (Until cc-462 the first test below made a real HEAD of
// indiv26.zip on every run, under a comment saying it did not.) What is
// asserted is the two properties FIX-1163 actually depends on: the probe
// records, and it cannot start an ingest.
// ---------------------------------------------------------------------------

/** Minimal pipeline_state stub: one row, recorded upserts. */
function stubDb(watermarkValue: unknown) {
  const upserts: Array<{ key: string; value: Record<string, unknown> }> = [];
  const db = {
    from(table: string) {
      assert.equal(table, "pipeline_state");
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { value: watermarkValue }, error: null }) }),
        }),
        upsert: async (row: { key: string; value: Record<string, unknown> }) => {
          upserts.push(row);
          return { error: null };
        },
      };
    },
  };
  return { db, upserts };
}

test("probeIndivDrop fails closed and still reports both timestamps", async () => {
  const { db } = stubDb({ "2026": { last_modified: WATERMARK_JUL_12 } });
  const { value: probe } = await withInfoLines(() => probeIndivDrop(db, "2026", async () => null));

  assert.equal(probe.cycle, "2026");
  assert.equal(probe.pending, false);
  assert.equal(probe.remote_last_modified, null);
  assert.equal(probe.watermark_last_modified, WATERMARK_JUL_12);
  assert.equal(typeof probe.probed_at, "string");
  // The shape is always complete, whatever the HEAD did.
  assert.ok("remote_last_modified" in probe);
  assert.ok("watermark_last_modified" in probe);
});

test("recordDropProbe writes exactly one fec_drop_probe row, tagged with its phase", async () => {
  const { db, upserts } = stubDb(null);
  const probe = {
    cycle: "2026",
    pending: true,
    remote_last_modified: LIVE_JUL_26,
    watermark_last_modified: WATERMARK_JUL_12,
    probed_at: "2026-09-08T02:17:00.000Z",
  };

  assert.equal(await recordDropProbe(db, probe, "enrichment-light"), true);
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0]!.key, FEC_DROP_PROBE_KEY);
  assert.equal(upserts[0]!.value["phase"], "enrichment-light");
  assert.equal(upserts[0]!.value["pending"], true);
  assert.equal(upserts[0]!.value["remote_last_modified"], LIVE_JUL_26);
  assert.equal(upserts[0]!.value["watermark_last_modified"], WATERMARK_JUL_12);
  // FIX-1166 — the ring starts at one entry when there is no prior row.
  assert.deepEqual(upserts[0]!.value["recent"], [
    { probed_at: "2026-09-08T02:17:00.000Z", remote_last_modified: LIVE_JUL_26 },
  ]);
});

test("FIX-1166 recordDropProbe prepends to the ring and trims it to three", async () => {
  // A prior row two entries deep, newest first.
  const prior = {
    recent: [
      { probed_at: "2026-09-07T02:17:00.000Z", remote_last_modified: null },
      { probed_at: "2026-09-06T02:17:00.000Z", remote_last_modified: LIVE_JUL_26 },
    ],
  };
  const { db, upserts } = stubDb(prior);
  await recordDropProbe(
    db,
    {
      cycle: "2026",
      pending: false,
      remote_last_modified: null,
      watermark_last_modified: WATERMARK_JUL_12,
      probed_at: "2026-09-08T02:17:00.000Z",
    },
    "enrichment-light",
  );
  assert.deepEqual(upserts[0]!.value["recent"], [
    { probed_at: "2026-09-08T02:17:00.000Z", remote_last_modified: null },
    { probed_at: "2026-09-07T02:17:00.000Z", remote_last_modified: null },
    { probed_at: "2026-09-06T02:17:00.000Z", remote_last_modified: LIVE_JUL_26 },
  ]);

  // A fourth probe drops the oldest rather than growing the row.
  const { db: db2, upserts: u2 } = stubDb({ recent: upserts[0]!.value["recent"] });
  await recordDropProbe(
    db2,
    {
      cycle: "2026",
      pending: false,
      remote_last_modified: null,
      watermark_last_modified: WATERMARK_JUL_12,
      probed_at: "2026-09-09T02:17:00.000Z",
    },
    "enrichment-light",
  );
  const ring = u2[0]!.value["recent"] as Array<{ probed_at: string }>;
  assert.equal(ring.length, 3);
  assert.equal(ring[0]!.probed_at, "2026-09-09T02:17:00.000Z");
  assert.equal(ring[2]!.probed_at, "2026-09-07T02:17:00.000Z");
});

test("FIX-1166 a failed ring read still writes the probe, with a fresh ring", async () => {
  // select() throws — the probe row is the thing that must survive.
  const upserts: Array<{ key: string; value: Record<string, unknown> }> = [];
  const db = {
    from: () => ({
      select: () => {
        throw new Error("connection reset");
      },
      upsert: async (row: { key: string; value: Record<string, unknown> }) => {
        upserts.push(row);
        return { error: null };
      },
    }),
  };
  assert.equal(
    await recordDropProbe(
      db,
      {
        cycle: "2026",
        pending: true,
        remote_last_modified: LIVE_JUL_26,
        watermark_last_modified: WATERMARK_JUL_12,
        probed_at: "2026-09-08T02:17:00.000Z",
      },
      "enrichment-light",
    ),
    true,
  );
  assert.equal(upserts.length, 1);
  assert.deepEqual(upserts[0]!.value["recent"], [
    { probed_at: "2026-09-08T02:17:00.000Z", remote_last_modified: LIVE_JUL_26 },
  ]);
});

test("recordDropProbe never throws when the write fails", async () => {
  const db = {
    from: () => ({ upsert: async () => ({ error: { message: "permission denied" } }) }),
  };
  const probe = {
    cycle: "2026",
    pending: false,
    remote_last_modified: null,
    watermark_last_modified: null,
    probed_at: "2026-09-08T02:17:00.000Z",
  };
  assert.equal(await recordDropProbe(db, probe, "enrichment-light"), false);
});

test("the recording path cannot widen the fec_bulk trigger (FIX-1163)", () => {
  // shouldRunFecBulk's inputs are runFec / isWeekly / held plus the two
  // booleans the fec phase computes. The light phase has runFec === false, so
  // no matter what the probe records, the trigger stays false. This is the
  // property that makes a second, record-only call site safe.
  const light: FecBulkTriggerInputs = { runFec: false, isWeekly: false, held: false };
  for (const resume of [true, false])
    for (const drop of [true, false])
      assert.equal(
        shouldRunFecBulk(light, resume, drop),
        false,
        `light phase must never invoke fec_bulk (resume=${resume} drop=${drop})`,
      );
});
