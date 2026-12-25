/** FIX-1541 (cc-469 J, K) — which pairs the restore writes, what it writes, and whose claim it is under. */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { EdgeWrite } from "../pipelines/agency-leadership/plan";
import { DEFAULT_PLAN, decideRestore, pairsOf, parseArgs, restore, underClaim, type Claims } from "./agency-leadership-plum-restore";

type Row = Record<string, unknown> & { metadata: Record<string, unknown> };

const plumMeta = { start_date: "2025-07-29", end_date: "2025-08-27", position_title: "DIRECTOR", position_property: "plum_book", appointment_type: "PAS",
  is_current: false, source_date: "2026-10-12", plum_person_id: "person-1", plum_position_id: "post-1" };
const RECORD = { position_title: "DIRECTOR", start_date: "2025-07-29", end_date: "2025-08-27", is_current: false, source_date: "2026-10-12", appointment_type: "PAS",
  plum_person_id: "person-1", plum_position_id: "post-1", ended_at: "2025-08-27" };
const planned = (id: string, before: string | null = "plum_book"): EdgeWrite => ({
  pass: "nominations", agency: "HHS", name: `Name ${id}`, id: `e-${id}`, from_id: id, qid: null, to_id: "hhs", why: "confirmed",
  before: before === null ? null : { evidence_source: before, strength: 0.5, occurred_at: "2025-07-29", ended_at: "2025-08-27", metadata: plumMeta },
  after: { evidence_source: "congress_nominations", strength: 1, occurred_at: "2025-07-29", ended_at: null, metadata: { congress_nomination_id: `119-${id}-00` } },
});
const edge = (id: string, over: Partial<Row> = {}, meta: Record<string, unknown> = {}): Row => ({
  id: `e-${id}`, from_id: id, to_id: "hhs", from_type: "official", to_type: "agency", connection_type: "appointment",
  evidence_source: "congress_nominations", strength: 1, occurred_at: "2025-07-29", ended_at: null, derived_at: "2026-12-24T07:48:00Z", ...over,
  metadata: { start_date: "2025-07-29", is_current: true, congress_nomination_id: `119-${id}-00`, ...meta },
});

/** entity_connections as an array, and the PostgREST calls the restore makes. */
function client(rows: Row[]) {
  const updates: Array<Record<string, unknown>> = [];
  const at = (r: Row, path: string): unknown => { const [c = "", k] = path.split(/->>?/); return k === undefined ? r[c] : r.metadata[k] ?? null; };
  const from = () => {
    const tests: Array<(r: Row) => boolean> = [];
    let values: Record<string, unknown> | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => (tests.push((r) => at(r, c) === v), q),
      is: (c: string, v: unknown) => (tests.push((r) => at(r, c) === v), q),
      in: (c: string, vs: unknown[]) => (tests.push((r) => vs.includes(at(r, c))), q),
      update: (v: Record<string, unknown>) => ((values = v), q),
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(() => {
        const hit = rows.filter((r) => tests.every((f) => f(r)));
        if (values !== null) { updates.push(values); for (const r of hit) Object.assign(r, structuredClone(values)); }
        return { data: structuredClone(hit), error: null };
      }).then(ok, bad),
    };
    return q;
  };
  return { db: { from }, updates };
}

test("J: each reason a pair is skipped, and each is named", () => {
  const plan = { edges: ["gone", "wiki", "plum", "other", "has", "ok"].map((id) => planned(id)) };
  const stored = [edge("wiki", { evidence_source: "wikidata" }), edge("plum", { evidence_source: "plum_book" }), edge("other", {}, { congress_nomination_id: "119-999-00" }), edge("has", {}, { plum_book: RECORD }), edge("ok")];
  const { write, skipped } = decideRestore(pairsOf(plan), new Map(stored.map((e) => [`${String(e["from_id"])}|hhs`, e as never])));
  assert.deepEqual(skipped.map((s) => [s.name, s.why]), [
    ["Name gone", "no_stored_edge"], ["Name wiki", "other_source"], ["Name plum", "other_source"], ["Name other", "other_nomination"], ["Name has", "already_carries"]]);
  assert.deepEqual(write.map((w) => [w.name, w.record]), [["Name ok", RECORD]]);
});

test("J: only the edges that were PLUM's before are pairs, and a file that is no plan is refused", () => {
  assert.deepEqual(pairsOf({ edges: [planned("a"), planned("b", "congress_nominations"), planned("c", null)] }).map((p) => p.from_id), ["a"]);
  assert.throws(() => pairsOf({}), /no edges/);
});

test("J: a write holds the one key and changes nothing else; a dry run writes nothing; a second --apply writes nothing", async () => {
  const rows = [edge("a"), edge("b", {}, { congress_nomination_id: "119-999-00" })];
  const before = structuredClone(rows);
  const c = client(rows), plan = { edges: [planned("a"), planned("b")] };
  const dry = await restore(c.db, plan, false);
  assert.deepEqual([dry.pairs, dry.matched, dry.written, c.updates.length], [2, 1, 0, 0]);
  assert.deepEqual(rows, before);
  const wet = await restore(c.db, plan, true);
  assert.deepEqual([wet.written, wet.failed, wet.skipped], [1, 0, { no_stored_edge: 0, other_source: 0, other_nomination: 1, already_carries: 0 }]);
  assert.deepEqual(c.updates.map((u) => Object.keys(u)), [["metadata"]]);
  assert.deepEqual(rows, [{ ...before[0], metadata: { ...before[0]!.metadata, plum_book: RECORD } }, before[1]], "no end, no derived_at, no other pair");
  const again = await restore(c.db, plan, true);
  assert.deepEqual([again.matched, again.written, again.skipped.already_carries, c.updates.length], [0, 0, 1, 1]);
});

test("J: an edge that changed after it was read is not written, and is counted", async () => {
  const rows = [edge("a")];
  const c = client(rows);
  const racing = { from: () => { const q = c.db.from(); const update = q.update; q.update = (v: unknown) => { rows[0]!["evidence_source"] = "plum_book"; return update(v); }; return q; } };
  const out = await restore(racing, { edges: [planned("a")] }, true);
  assert.deepEqual([out.matched, out.written, out.failed, "plum_book" in rows[0]!.metadata], [1, 0, 1, false]);
});

test("J: the default plan is the committed one, and holds 203 pairs", () => {
  assert.ok(existsSync(DEFAULT_PLAN), DEFAULT_PLAN);
  const pairs = pairsOf(JSON.parse(readFileSync(DEFAULT_PLAN, "utf8")));
  assert.equal(pairs.length, 203);
  assert.ok(pairs.every((p) => /^119-/.test(p.nomination)));
});

test("K: the arguments: dry unless --apply, and an unknown flag is an error", () => {
  assert.deepEqual(parseArgs([]), { apply: false, planFile: DEFAULT_PLAN, prod: false });
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--plan", "p.json", "--apply"]), { apply: true, planFile: "p.json", prod: true });
  assert.deepEqual(parseArgs(["--plan", "--apply"]), { error: "--plan needs a file" });
  for (const bad of ["--aply", "--dry-run", "--yes", "p.json"]) assert.deepEqual(parseArgs([bad]), { error: `unknown argument ${bad}` });
});

test("K: a write on prod is under the gate's claim or its own, and does not run when its own is refused; a dry run asks for none", async () => {
  const seen: string[] = [];
  const run = async () => { seen.push("ran"); };
  const claims = (claimant: string | undefined, held: boolean, reason: string | null, refused = false): Claims => ({
    claimant, state: async () => ({ held, reason }), own: async (r) => { seen.push("own"); if (refused) throw new Error("refused"); await r(); } });
  const go = async (args: { apply: boolean; prod: boolean }, c: Claims) => { seen.length = 0; await underClaim(args, run, c).catch(() => seen.push("refused")); return [...seen]; };
  const write = { apply: true, prod: true };
  assert.deepEqual(await go(write, claims("cc-470", true, "cc-470")), ["ran"], "the gate's");
  assert.deepEqual(await go(write, claims(undefined, false, null)), ["own", "ran"]);
  assert.deepEqual(await go(write, claims("cc-470", true, "someone else", true)), ["own", "refused"], "held by another: nothing runs");
  assert.deepEqual(await go(write, claims(undefined, true, "someone else", true)), ["own", "refused"]);
  assert.deepEqual(await go({ apply: false, prod: true }, claims(undefined, true, "someone else", true)), ["ran"], "dry");
  assert.deepEqual(await go({ apply: true, prod: false }, claims(undefined, true, "someone else", true)), ["ran"], "local");
});

test("K: the two keys run this script, and only the prod one names prod and carries --allow-prod", () => {
  const { scripts } = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(scripts["data:agency-leadership:plum-restore"], "tsx --env-file=../../.env.local src/scripts/agency-leadership-plum-restore.ts");
  assert.equal(scripts["data:agency-leadership:plum-restore:prod"], "tsx --env-file=../../.env.local.prod src/scripts/agency-leadership-plum-restore.ts --allow-prod");
});
