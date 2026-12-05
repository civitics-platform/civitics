/**
 * FIX-1475 ruling Z2 (cc-365) — the weekly receipts' person-links read: the
 * linker's dry run, in-process, so a drifted or dissolved person is seen within
 * a week. Craig's Z2 (2026-12-02): the linker gets no scheduled write; it runs
 * by hand after each manifest change, and the weekly receipts file prints what
 * a dry run would write today.
 *
 * This file is the pure half: what the plan would write (drift), the holds
 * against the newest committed manifest, and the newest manifest's path. The
 * planner, the feeds, their floors and the SQL are the linker's own
 * (`./link-official-persons.ts`, `../pipelines/congress/person-links.ts`),
 * imported, never copied.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WRITTEN_CLASSES, type LinkClass, type PersonPlan, type PlanEntry } from "../pipelines/congress/person-links";
import type { ManifestRow } from "./remediation-manifest";

/** Drift rows, new holds and gone holds are each listed up to this many; the rest are counted. */
export const PERSON_LINKS_LIST_MAX = 20;

/** `docs/audits/*-person-links-manifest*.tsv` — the linker's committed manifests (cc-354, cc-361). */
export const PERSON_LINKS_MANIFEST_RE = /^.+-person-links-manifest.*\.tsv$/;

/** A row the linker would write today: `primary`, `link` or `dissolve`. */
export interface DriftRow {
  /** The bioguide (or, for a dissolve whose primary carries none, its row id). */
  person_key: string;
  cls: LinkClass;
  official_id: string;
  tier: string | null;
  role_title: string | null;
  evidence_kind: string | null;
  reason: string;
}

/** One hold, as the plan or a manifest lists it. A hold is the same hold when all three keys match. */
export interface HoldRow {
  person_key: string;
  cls: string;
  official_id: string;
  reason: string;
}

/** Every row the plan would write, in the plan's order: the count, and the first PERSON_LINKS_LIST_MAX. */
export function driftRows(plan: Pick<PersonPlan, "entries">, max = PERSON_LINKS_LIST_MAX): { total: number; rows: DriftRow[] } {
  const written = plan.entries.filter((e) => WRITTEN_CLASSES.has(e.cls));
  return {
    total: written.length,
    rows: written.slice(0, max).map((e: PlanEntry) => ({
      person_key: e.person_key,
      cls: e.cls,
      official_id: e.official_id,
      tier: e.tier,
      role_title: e.role_title,
      evidence_kind: e.evidence_kind,
      reason: e.reason,
    })),
  };
}

/** The plan's holds, in the plan's order. */
export function planHolds(plan: Pick<PersonPlan, "entries">): HoldRow[] {
  return plan.entries
    .filter((e) => e.cls.startsWith("hold_"))
    .map((e) => ({ person_key: e.person_key, cls: e.cls, official_id: e.official_id, reason: e.reason }));
}

/** A manifest's holds, in its order. */
export function manifestHolds(rows: readonly ManifestRow[]): HoldRow[] {
  return rows
    .filter((r) => (r["class"] ?? "").startsWith("hold_"))
    .map((r) => ({ person_key: r["person_key"] ?? "", cls: r["class"] ?? "", official_id: r["official_id"] ?? "", reason: r["reason"] ?? "" }));
}

const holdKey = (h: HoldRow): string => `${h.person_key}\t${h.cls}\t${h.official_id}`;

/**
 * The plan's holds that the manifest does not list (`new`), and the manifest's
 * that the plan no longer has (`gone`), each counted and listed up to `max`. A
 * hold whose class or person moved is one of each.
 */
export function holdDiff(
  plan: readonly HoldRow[],
  manifest: readonly HoldRow[],
  max = PERSON_LINKS_LIST_MAX,
): { new_total: number; gone_total: number; new: HoldRow[]; gone: HoldRow[] } {
  const inManifest = new Set(manifest.map(holdKey));
  const inPlan = new Set(plan.map(holdKey));
  const fresh = plan.filter((h) => !inManifest.has(holdKey(h)));
  const gone = manifest.filter((h) => !inPlan.has(holdKey(h)));
  return { new_total: fresh.length, gone_total: gone.length, new: fresh.slice(0, max), gone: gone.slice(0, max) };
}

/** The newest `*-person-links-manifest*.tsv` in `dir` BY NAME (the names lead with the date), or null. */
export function newestManifest(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir).filter((f) => PERSON_LINKS_MANIFEST_RE.test(f)).sort();
  const last = names.at(-1);
  return last === undefined ? null : join(dir, last);
}

/** `user@host:port/db` (the manifest's `# db:` line) → `host:port`, the receipts' own `target_host` shape. */
export function manifestDbHost(db: string | null): string | null {
  if (!db) return null;
  const m = /@([^/]+)/.exec(db);
  return m ? m[1]! : null;
}
