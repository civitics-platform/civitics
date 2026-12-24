#!/usr/bin/env node
// scripts/fec-aggregate-diff.mjs — how much of one FEC drop differs from the last
// (FIX-1533, first step; cc-462).
//
//   node scripts/fec-aggregate-diff.mjs <older dir> <newer dir> [--json]
//
// Each dir holds one kept aggregate as R2 has it under
// fec/<cycle>/aggregate/<stamp>/: agg.sorted.gz, meta.sorted.gz, manifest.json
// (packages/data/src/pipelines/fec-bulk/keep-aggregate.ts). Fetch them by hand.
// No database, no network, no dependency; reads the files as streams.
//
// Both files are sorted by key, so the two drops are merged once:
//
//   agg   one record a (donor, route, recipient) group. Route C is a candidate,
//         M a committee. new · gone · changed · unchanged, and the changed ones
//         split by which of cents, count and date moved.
//   meta  one record a donor. The same four, and a fifth: `ordinal only`. A
//         record carries the line it was first seen on in FEC's file, which
//         moves whenever a row is inserted above it and which no writer sends.
//         `changed` is the six fields a writer does send.
//
// "at floor" counts the records at or over the $200 floor on EITHER side: an agg
// group by its own cents, a donor by having any such group. Below it on both
// sides, a record reaches no writer.
//
// The first line names each side's `latest_date_rule` and, under `date`, the last
// day it accepted, `latest_date_bound` (FIX-1535). Two rules or two bounds still
// compare: a date that moved between them may be the rule and not the drop.
//
// A missing or empty dir prints no rows and exits 0: there is nothing to compare
// with yet. A manifest in a format this script does not know exits 1.

import { createReadStream, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

const KNOWN_KEY_LAYOUT = 1;
const KNOWN_RECORD_FORMAT = 1;
const SEP = "\x1f";
const AGG_FIELDS = ["cents", "count", "date"];
const META_FIELDS = ["ordinal", "name", "city", "state", "zip5", "employer", "occupation"];
const ROUTES = ["C", "M"];

function die(msg) {
  process.stderr.write(`fec-aggregate-diff — ${msg}\n`);
  process.exit(1);
}

/** The manifest of a kept aggregate, or null when the dir holds none. */
function loadKept(dir) {
  const files = ["manifest.json", "agg.sorted.gz", "meta.sorted.gz"].map((f) => join(dir, f));
  if (!files.every((f) => existsSync(f))) return null;
  const manifest = JSON.parse(readFileSync(files[0], "utf8"));
  const layout = manifest.key_layout?.version;
  const format = manifest.record_format?.version;
  if (layout !== KNOWN_KEY_LAYOUT || format !== KNOWN_RECORD_FORMAT) {
    die(`${dir}: key layout ${layout}, record format ${format}; this script reads ${KNOWN_KEY_LAYOUT} and ${KNOWN_RECORD_FORMAT}`);
  }
  return { manifest, agg: files[1], meta: files[2] };
}

/** `{key, payload}` in file order; the first tab is the boundary. */
async function* records(file) {
  const gunzip = createGunzip();
  const raw = createReadStream(file);
  // Without this a read error on the raw stream never reaches the reader below.
  raw.on("error", (err) => gunzip.destroy(err));
  const lines = createInterface({ input: raw.pipe(gunzip), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    const t = line.indexOf("\t");
    yield { key: line.slice(0, t), payload: line.slice(t + 1) };
  }
}

/** Merge two sorted record streams into `{key, older, newer}`, null for a missing side. */
async function* mergeByKey(olderRecords, newerRecords) {
  let a = await olderRecords.next();
  let b = await newerRecords.next();
  while (!a.done || !b.done) {
    if (b.done || (!a.done && a.value.key < b.value.key)) {
      yield { key: a.value.key, older: a.value.payload, newer: null };
      a = await olderRecords.next();
    } else if (a.done || b.value.key < a.value.key) {
      yield { key: b.value.key, older: null, newer: b.value.payload };
      b = await newerRecords.next();
    } else {
      yield { key: a.value.key, older: a.value.payload, newer: b.value.payload };
      a = await olderRecords.next();
      b = await newerRecords.next();
    }
  }
}

/** Names of the fields whose text differs. */
function movedFields(older, newer, names) {
  const x = older.split("\t");
  const y = newer.split("\t");
  return names.filter((_, i) => x[i] !== y[i]);
}

const cell = () => ({ records: 0, at_floor: 0 });
function count(c, atFloor) {
  c.records += 1;
  if (atFloor) c.at_floor += 1;
}

/** Compare two kept aggregates. Resolves to the row list `--json` prints. */
async function diffAggregates(older, newer, floorCents) {
  const agg = {};
  for (const route of ROUTES) agg[route] = { new: cell(), gone: cell(), changed: cell(), unchanged: cell(), fields: {} };
  const meta = { new: cell(), gone: cell(), changed: cell(), "ordinal only": cell(), unchanged: cell(), fields: {} };

  const centsOf = (payload) => (payload === null ? 0 : Number(payload.slice(0, payload.indexOf("\t"))));

  /** Tallies every agg record and yields, in order, each donor with a group at the floor. */
  async function* donorsAtFloor() {
    let last = null;
    for await (const { key, older: x, newer: y } of mergeByKey(records(older.agg), records(newer.agg))) {
      const [donor, route] = key.split(SEP);
      const tally = agg[route];
      if (!tally) die(`an agg key has route ${JSON.stringify(route)}; expected ${ROUTES.join(" or ")}`);
      const atFloor = Math.max(centsOf(x), centsOf(y)) >= floorCents;
      if (x === null) count(tally.new, atFloor);
      else if (y === null) count(tally.gone, atFloor);
      else if (x === y) count(tally.unchanged, atFloor);
      else {
        count(tally.changed, atFloor);
        count((tally.fields[movedFields(x, y, AGG_FIELDS).join(" + ")] ??= cell()), atFloor);
      }
      if (atFloor && donor !== last) {
        last = donor;
        yield donor;
      }
    }
  }

  const donors = donorsAtFloor();
  let next = await donors.next();
  for await (const { key, older: x, newer: y } of mergeByKey(records(older.meta), records(newer.meta))) {
    while (!next.done && next.value < key) next = await donors.next();
    const atFloor = !next.done && next.value === key;
    if (x === null) count(meta.new, atFloor);
    else if (y === null) count(meta.gone, atFloor);
    else if (x === y) count(meta.unchanged, atFloor);
    else {
      const moved = movedFields(x, y, META_FIELDS).filter((f) => f !== "ordinal");
      if (moved.length === 0) count(meta["ordinal only"], atFloor);
      else {
        count(meta.changed, atFloor);
        count((meta.fields[moved.join(" + ")] ??= cell()), atFloor);
      }
    }
  }
  while (!next.done) next = await donors.next(); // the agg tally finishes with its stream

  const rows = [];
  const push = (file, route, tally) => {
    for (const [cls, c] of Object.entries(tally)) {
      if (cls !== "fields") rows.push({ file, route, class: cls, moved: null, ...c });
    }
    for (const [moved, c] of Object.entries(tally.fields).sort((p, q) => q[1].records - p[1].records)) {
      rows.push({ file, route, class: "changed", moved, ...c });
    }
  };
  for (const route of ROUTES) push("agg", route, agg[route]);
  push("meta", null, meta);
  return rows;
}

const args = process.argv.slice(2);
const json = args.includes("--json");
const dirs = args.filter((a) => !a.startsWith("--"));
const unknown = args.filter((a) => a.startsWith("--") && a !== "--json");
if (dirs.length !== 2 || unknown.length > 0) {
  die("usage: node scripts/fec-aggregate-diff.mjs <older dir> <newer dir> [--json]");
}

const [older, newer] = dirs.map(loadKept);
const missing = dirs.filter((_, i) => [older, newer][i] === null);
if (missing.length > 0) {
  if (json) console.log(JSON.stringify({ older: null, newer: null, rows: [] }));
  else console.log(`no kept aggregate in ${missing.join(" or ")}: nothing to compare`);
} else {
  const floor = newer.manifest.floor_cents;
  if (older.manifest.floor_cents !== floor) die(`the floors differ: ${older.manifest.floor_cents} and ${floor} cents`);
  const rows = await diffAggregates(older, newer, floor);
  // A manifest without the field was kept before it existed, under `text`.
  const rule = (k) => k.manifest.latest_date_rule ?? "text";
  const bound = (k) => k.manifest.latest_date_bound ?? null;
  const chosenBy = (k) => (rule(k) === "text" ? "text" : `${rule(k)} (${bound(k) ? `none after ${bound(k)}` : "no bound"})`);
  const name = (k) => `cycle ${k.manifest.cycle}, ${k.manifest.source.last_modified}`;
  if (json) {
    console.log(JSON.stringify({ older: older.manifest.source, newer: newer.manifest.source, latest_date_rule: { older: rule(older), newer: rule(newer) }, latest_date_bound: { older: bound(older), newer: bound(newer) }, rows }, null, 2));
  } else {
    console.log(`latest-date rule: older ${chosenBy(older)}, newer ${chosenBy(newer)}`);
    console.log(`older: ${name(older)}\nnewer: ${name(newer)}\n`);
    const n = (v) => v.toLocaleString("en-US").padStart(12);
    console.log(`${"".padEnd(46)}${"records".padStart(12)}${"at floor".padStart(12)}`);
    for (const r of rows) {
      const label = r.moved === null ? `${r.file} ${r.route ?? ""}`.padEnd(8) + r.class : `${"".padEnd(10)}${r.moved}`;
      console.log(`${label.padEnd(46)}${n(r.records)}${n(r.at_floor)}`);
    }
  }
}
