/**
 * FIX-1541 (cc-469) — puts the PLUM Book records that agency-leadership's first
 * prod run wrote over back beside the confirmations that replaced them.
 *
 * From cc-469 the pass keeps PLUM's record of a pair under `metadata.plum_book`
 * when it writes a confirmation over PLUM's edge. The first prod run (cc-466)
 * came before that, and its plan file holds every value it replaced. This reads
 * that file and writes the one key, and no end: the pass's next run decides
 * those from the key.
 *
 *   pnpm run data:agency-leadership:plum-restore [-- --plan <file>] [--apply]
 *   pnpm run data:agency-leadership:plum-restore:prod [-- --plan <file>] [--apply]
 *
 * Dry without --apply, and then it takes no claim. On prod --apply runs under the
 * claim of the gate that started it, else takes its own or is refused (exit 2).
 * A pair is written only while its stored edge is the confirmation the plan wrote
 * and carries no record, so a second --apply writes nothing.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAdminClient } from "@civitics/db";
import { edgesHeldBy } from "../pipelines/agency-leadership";
import { edgeKey, plumRecord, type EdgeWrite, type PlumRecord, type StoredEdge } from "../pipelines/agency-leadership/plan";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient, type ProdSessionState } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const DEFAULT_PLAN = join(__dirname, "../../../..", "docs/audits/2026-12-24-agency-heads-prod-plan-dry.json");

export interface Args { apply: boolean; planFile: string; prod: boolean }

/** An unknown flag is an error, as in agency-leadership-prod. */
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  const out: Args = { apply: false, planFile: DEFAULT_PLAN, prod: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue; // pnpm's own
    if (a === "--allow-prod") out.prod = true; // the :prod key's; createAdminClient refuses a remote database without it
    else if (a === "--apply") out.apply = true;
    else if (a === "--plan") {
      const file = argv[++i];
      if (!file || file.startsWith("--")) return { error: "--plan needs a file" };
      out.planFile = file;
    } else return { error: `unknown argument ${a}` };
  }
  return out;
}

// ---------------------------------------------------------------------------
// What to write
// ---------------------------------------------------------------------------

export const SKIPS = ["no_stored_edge", "other_source", "other_nomination", "already_carries"] as const;
export type Skip = (typeof SKIPS)[number];
export interface Pair { agency: string; name: string; from_id: string; to_id: string; nomination: string; record: PlumRecord }
export interface Restore { write: Array<Pair & { edge: StoredEdge }>; skipped: Array<Pair & { why: Skip }> }

/** The pairs whose edge was the PLUM Book's before the plan's run, with PLUM's record of each. */
export function pairsOf(plan: { edges?: EdgeWrite[] }): Pair[] {
  if (!Array.isArray(plan.edges)) throw new Error("not an agency-leadership plan file: it has no edges");
  return plan.edges.flatMap((e) => (e.before?.evidence_source !== "plum_book" || e.from_id === null ? [] : [{
    agency: e.agency, name: e.name, from_id: e.from_id, to_id: e.to_id,
    nomination: String(e.after.metadata["congress_nomination_id"] ?? ""), record: plumRecord(e.before),
  }]));
}

export function decideRestore(pairs: Pair[], stored: Map<string, StoredEdge>): Restore {
  const out: Restore = { write: [], skipped: [] };
  for (const p of pairs) {
    const edge = stored.get(edgeKey(p.from_id, p.to_id));
    const why: Skip | null = edge === undefined ? "no_stored_edge"
      : edge.evidence_source !== "congress_nominations" ? "other_source"
      : p.nomination === "" || edge.metadata["congress_nomination_id"] !== p.nomination ? "other_nomination"
      : "plum_book" in edge.metadata ? "already_carries" : null;
    if (edge === undefined || why !== null) out.skipped.push({ ...p, why: why ?? "no_stored_edge" });
    else out.write.push({ ...p, edge });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export interface Outcome { pairs: number; matched: number; written: number; failed: number; skipped: Record<Skip, number> }

export async function restore(db: Db, plan: { edges?: EdgeWrite[] }, apply: boolean): Promise<Outcome> {
  const pairs = pairsOf(plan);
  const { write, skipped } = decideRestore(pairs, await edgesHeldBy(db, pairs.map((p) => p.from_id)));
  const out: Outcome = {
    pairs: pairs.length, matched: write.length, written: 0, failed: 0,
    skipped: Object.fromEntries(SKIPS.map((why) => [why, skipped.filter((s) => s.why === why).length])) as Record<Skip, number>,
  };
  for (const s of skipped) console.info(`  skipped, ${s.why}: ${s.agency} ${s.name} (${s.nomination})`);
  for (const w of apply ? write : []) {
    // The conditions are asked again in the write: an edge that changed since the read is left alone.
    const { data, error } = await db.from("entity_connections")
      .update({ metadata: { ...w.edge.metadata, plum_book: w.record } })
      .eq("id", w.edge.id).eq("evidence_source", "congress_nominations")
      .eq("metadata->>congress_nomination_id", w.nomination).is("metadata->plum_book", null)
      .select("id");
    if (error || data?.length !== 1) { console.warn(`  ${w.agency} ${w.name}: not written: ${error?.message ?? "the edge changed since it was read"}`); out.failed++; }
    else out.written++;
  }
  console.info(`  ${apply ? "APPLIED" : "DRY RUN, nothing written"}: ${JSON.stringify(out)}`);
  return out;
}

/** The two claims, so a test can answer for them. */
export interface Claims {
  claimant: string | undefined;
  state: () => Promise<Pick<ProdSessionState, "held" | "reason"> | null>;
  own: (run: () => Promise<void>) => Promise<void>;
}
const liveClaims = (): Claims => ({
  claimant: process.env["CIVITICS_PROD_SESSION_CLAIMANT"],
  state: () => withClient(buildDbUrl(), readProdSessionState),
  own: (run) => runUnderProdSession({ script: "agency-leadership-plum-restore", expectedMinutes: 5 }, run),
});

/** A write on prod runs under the gate's claim when the gate started it, else under its own; a dry run and a local one under none. */
export async function underClaim(args: Pick<Args, "apply" | "prod">, run: () => Promise<void>, claims: Claims = liveClaims()): Promise<void> {
  if (!args.apply || !args.prod) return run();
  const state = claims.claimant ? await claims.state() : null;
  if (!underGatesClaim(state, claims.claimant)) return claims.own(run);
  console.info(`  under the held session: ${claims.claimant}`);
  return run();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const plan = JSON.parse(readFileSync(args.planFile, "utf8")) as { edges?: EdgeWrite[] };
  console.info(`\n=== PLUM Book records beside their confirmations, from ${args.planFile} ===`);
  await underClaim(args, async () => {
    const { failed } = await restore(createAdminClient() as Db, plan, args.apply);
    if (failed > 0) throw new Error(`${failed} not written`);
  });
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed.
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
