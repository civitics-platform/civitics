// scripts/lib/usaspending-undo.mjs — a USASpending load, taken back (cc-499).
//
// The loader keeps every row it overwrites, and the key of every row it adds, in
// an undo file on this machine (packages/data/src/pipelines/usaspending-bulk/
// undo.ts says what a line holds). undoLoad() walks the files from the newest
// batch to the oldest:
//   - a row that holds what that batch wrote gets the values it had before it;
//   - a key that batch added, and still holds what it wrote, is deleted;
//   - a row that already holds the values from before is as it should be. That is
//     a batch whose statement never went, or an undo that was stopped and started;
//   - anything else was changed by somebody since: left, and named.
// The write is guarded by the row's updated_at as it was read a moment before.
//
// What it does not take back: recipients the load created (financial_entities and
// their external_source_refs), and the loader's place in pipeline_state.

import { existsSync, openSync, readSync, closeSync, readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";

/** financial_relationships' columns that a load writes, with the type each is cast to. */
export const COLUMN_TYPES = {
  relationship_type: "public.financial_relationship_type",
  from_type: "text", from_id: "uuid", to_type: "text", to_id: "uuid",
  amount_cents: "bigint", occurred_at: "date", started_at: "date", ended_at: "date",
  usaspending_award_id: "text", source_url: "text", metadata: "jsonb",
};
const COLUMNS = Object.keys(COLUMN_TYPES);
const KEY = COLUMNS.indexOf("usaspending_award_id");
const META = COLUMNS.indexOf("metadata");

const sorted = (v) =>
  Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
  : v;
/** One text a row, whatever order its metadata's keys are printed in. */
export const rowText = (values) => JSON.stringify(values.map((v, i) => (i === META && v !== null ? JSON.stringify(sorted(JSON.parse(v))) : v)));

/** The batches of one undo file: where each begins and ends, and the heads. */
export function openUndo(file) {
  const idx = `${file}.idx`;
  if (!existsSync(file) || !existsSync(idx)) throw new Error(`${file}: the undo file and its .idx must both be there`);
  const ends = readFileSync(idx, "utf8").split("\n").slice(0, -1).map(Number);
  if (ends.length === 0 || ends.at(-1) > statSync(file).size) throw new Error(`${file}: shorter than its .idx says`);
  const fd = openSync(file, "r");
  const batch = (i) => {
    const from = i === 0 ? 0 : ends[i - 1];
    const bytes = Buffer.alloc(ends[i] - from);
    let done = 0;
    while (done < bytes.length) {
      const n = readSync(fd, bytes, done, bytes.length - done, from + done);
      if (n === 0) throw new Error(`${file}: ended inside batch ${i + 1}`);
      done += n;
    }
    return gunzipSync(bytes).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const head = batch(0)[0];
  if (head?.undo !== 1) throw new Error(`${file}: not an undo file of the USASpending loader`);
  if (JSON.stringify(head.columns) !== JSON.stringify(COLUMNS)) throw new Error(`${file}: written with other columns than this script knows`);
  return { file, head, batches: ends.length, batch, close: () => closeSync(fd) };
}

/** Newest run first. */
export function openAll(files) {
  const opened = files.map(openUndo);
  for (const key of ["host", "category"]) {
    const seen = [...new Set(opened.map((o) => o.head[key]))];
    if (seen.length > 1) throw new Error(`these files are of more than one ${key}: ${seen.join(", ")}`);
  }
  return opened.sort((a, b) => (a.head.run < b.head.run ? 1 : -1));
}

const short = (key) => createHash("md5").update(key).digest().readBigUInt64LE();

/** Keys that more than one batch names, as 64-bit hashes: the only ones a dry run has to remember. */
function repeated(opened) {
  const seen = new Set(), twice = new Set();
  for (const u of opened) for (let i = 0; i < u.batches; i++) for (const e of u.batch(i)) {
    if (!e.k) continue;
    const h = short(e.k);
    if (seen.has(h)) twice.add(h); else seen.add(h);
  }
  return twice;
}

const readRows = async (db, keys) => {
  const { rows } = await db.query(
    `SELECT ${COLUMNS.map((c) => `${c}::text`).join(", ")}, updated_at::text AS seen
       FROM public.financial_relationships WHERE usaspending_award_id = ANY($1::text[])`, [keys]);
  return new Map(rows.map((r) => [r.usaspending_award_id, { values: COLUMNS.map((c) => r[c]), seen: r.seen }]));
};

const PUT_BACK = `
  UPDATE public.financial_relationships fr
     SET ${COLUMNS.filter((_, i) => i !== KEY).map((c) => `${c} = v.${c}::${COLUMN_TYPES[c]}`).join(", ")}
    FROM unnest(${[...COLUMNS, "seen"].map((_, i) => `$${i + 1}::text[]`).join(", ")}) AS v(${[...COLUMNS, "seen"].join(", ")})
   WHERE fr.usaspending_award_id = v.usaspending_award_id AND fr.updated_at::text = v.seen`;
const TAKE_OUT = `
  DELETE FROM public.financial_relationships fr
   USING unnest($1::text[], $2::text[]) AS v(k, seen)
   WHERE fr.usaspending_award_id = v.k AND fr.updated_at::text = v.seen`;

/**
 * @param db    a pg client (autocommit: a batch is one UPDATE and one DELETE)
 * @param files undo files, in any order
 * @returns counts, and the keys that were left because something else changed them
 */
export async function undoLoad(db, files, { apply = false, onBatch = () => {} } = {}) {
  const opened = openAll(files);
  const out = { batches: 0, put_back: 0, deleted: 0, already: 0, left: 0, left_keys: [] };
  const left = new Set();
  const twice = apply ? new Set() : repeated(opened);
  // Dry: what a row would hold by now, for the keys an older batch names again.
  const would = new Map();
  try {
    for (const u of opened) {
      for (let i = u.batches - 1; i >= 0; i--) {
        const entries = u.batch(i).filter((e) => e.k);
        if (entries.length === 0) continue;
        const rows = await readRows(db, entries.map((e) => e.k));
        const back = [], gone = [];
        for (const e of entries) {
          const held = would.has(e.k) ? would.get(e.k) : rows.get(e.k)?.values ?? null;
          const seen = rows.get(e.k)?.seen;
          const now = held && rowText(held);
          const was = e.was ?? null;
          // Right by an older batch's word clears what a newer one said of it.
          if (was === null ? held === null : now === rowText(was)) { out.already++; left.delete(e.k); continue; }
          if (now !== rowText(e.now)) { left.add(e.k); continue; }
          if (was) back.push([...was, seen]); else gone.push([e.k, seen]);
          if (!apply && twice.has(short(e.k))) would.set(e.k, was);
        }
        let put = back.length, taken = gone.length;
        if (apply && back.length > 0) {
          put = (await db.query(PUT_BACK, back[0].map((_, c) => back.map((r) => r[c])))).rowCount;
        }
        if (apply && gone.length > 0) {
          taken = (await db.query(TAKE_OUT, [gone.map((g) => g[0]), gone.map((g) => g[1])])).rowCount;
        }
        out.put_back += put;
        out.deleted += taken;
        // Changed between the read and the write: named on the next run, which reads it again.
        out.raced = (out.raced ?? 0) + (back.length - put) + (gone.length - taken);
        onBatch(++out.batches, out);
      }
    }
  } finally {
    for (const u of opened) u.close();
  }
  out.left = left.size;
  out.left_keys = [...left].sort();
  return out;
}
