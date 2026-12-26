/**
 * What work-mem-allowances.test.ts and work-mem-allowances.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
// Found by suffix so a version bump at landing time does not orphan the anchors.
export const M1_SUFFIX = "_work_mem_m1.sql";

export const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

export function m1(): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(M1_SUFFIX));
  assert.equal(hits.length, 1, `expected exactly one *${M1_SUFFIX}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}

/** A routine's body, between its opening and closing dollar-quote (`$function$`, `$procedure$` or `$$`). */
export function body(src: string, signature: string): string {
  const i = src.indexOf(signature);
  assert.notEqual(i, -1, `routine not found: ${signature}`);
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, `no dollar-quoted body after ${signature}`);
  return m[2] as string;
}

/** `--` comments removed, so an anchor never matches prose. */
export const stripComments = (s: string) => s.replace(/--[^\n]*/g, "");
export const count = (s: string, needle: string) => s.split(needle).length - 1;
export const LOCAL_64 = "SET LOCAL work_mem = '64MB';";
export const LOCAL_256 = "SET LOCAL work_mem = '256MB';";
export const LOCAL_PAR_0 = "SET LOCAL max_parallel_workers_per_gather = 0;";

export type Body = {
  name: string;
  sig: string;
  regproc: string;
  /** the file M1 copied the body from (rule 34's reference) */
  prior: string;
  /** `true` = COMMITs, so proconfig must stay NULL (FIX-1128) */
  commits: boolean;
};

export const BODIES: Body[] = [
  {
    name: "run_entity_connections_rebuild",
    sig: "CREATE OR REPLACE PROCEDURE public.run_entity_connections_rebuild(",
    regproc: "public.run_entity_connections_rebuild(text, integer)",
    prior: "20261004100000_fix1269_1132_1270_search_index_stamp_stats_read_arm_park.sql",
    commits: true,
  },
  {
    name: "donor_rollup_rebuild_bulk",
    sig: "CREATE OR REPLACE PROCEDURE public.donor_rollup_rebuild_bulk(",
    regproc: "public.donor_rollup_rebuild_bulk()",
    prior: "20261004190000_fix1145_homepage_stats_mv_reads_rollups.sql",
    commits: true,
  },
  {
    name: "rebuild_entity_search_index",
    sig: "CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index(",
    regproc: "public.rebuild_entity_search_index()",
    prior: "20261004100000_fix1269_1132_1270_search_index_stamp_stats_read_arm_park.sql",
    commits: false,
  },
  {
    name: "run_rule_taggers",
    sig: "CREATE OR REPLACE PROCEDURE public.run_rule_taggers(",
    regproc: "public.run_rule_taggers(text)",
    prior: "20261007010000_fix1284_weekly_merge_work_mem_box_gate.sql",
    commits: true,
  },
  {
    name: "rebuild_official_vote_stats",
    sig: "CREATE OR REPLACE PROCEDURE public.rebuild_official_vote_stats(",
    regproc: "public.rebuild_official_vote_stats()",
    prior: "20260911000200_fix950_guards_rebuild_family.sql",
    commits: false,
  },
];

export function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ===========================================================================
// cc-211 — M2 (B4 treemap, B5 donor-party + its slice), M3 (B3 contract-flow,
// B7 the five monthly sweeps, B8 group-donor), and FIX-1293 (get_ec_crawl_health
// bounds its dirty-set count). Census: §7 of the M1 census; verdicts: cc-211 R5.
// ===========================================================================

export const bySuffix = (suffix: string) => () => {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
};
export const m2 = bySuffix("_work_mem_m2.sql");
export const m3 = bySuffix("_work_mem_m3.sql");
export const fix1293 = bySuffix("_ec_crawl_health_bounded_dirty_set.sql");
export const fix1296 = bySuffix("_group_donor_work_mem_64mb.sql");
export const FILES = { m2, m3, fix1293, fix1296 };

export type Kind = "plain" | "parallelAlready" | "slice" | "crawlHealth" | "local";
export type Body2 = Body & { file: keyof typeof FILES; kind: Kind };

export const F950_ROLLUP = "20260911000100_fix950_guards_rollup_family.sql";
export const F950_REBUILD = "20260911000200_fix950_guards_rebuild_family.sql";
export const sweep = (name: string): Body2 => ({
  name, sig: `CREATE OR REPLACE PROCEDURE public.${name}(`, regproc: `public.${name}()`,
  prior: F950_REBUILD, commits: true, file: "m3", kind: "plain",
});

export const BODIES2: Body2[] = [
  {
    name: "refresh_treemap_individuals_global", sig: "CREATE OR REPLACE PROCEDURE public.refresh_treemap_individuals_global(",
    regproc: "public.refresh_treemap_individuals_global()", prior: F950_ROLLUP, commits: true, file: "m2", kind: "plain",
  },
  {
    name: "refresh_donor_party_rollup_incremental", sig: "CREATE OR REPLACE PROCEDURE public.refresh_donor_party_rollup_incremental(",
    regproc: "public.refresh_donor_party_rollup_incremental()", prior: "20260927020000_fix918_primary_industry_tag.sql",
    commits: true, file: "m2", kind: "parallelAlready",
  },
  {
    name: "refresh_donor_party_rollup_slice", sig: "CREATE OR REPLACE FUNCTION public.refresh_donor_party_rollup_slice(",
    regproc: "public.refresh_donor_party_rollup_slice()", prior: "20260903010000_fix983_fr_watermark_horizon.sql",
    commits: false, file: "m2", kind: "slice",
  },
  {
    name: "refresh_contract_flow_rollups", sig: "CREATE OR REPLACE PROCEDURE public.refresh_contract_flow_rollups(",
    regproc: "public.refresh_contract_flow_rollups()", prior: "20261003030000_fix1194_p1a_box_backoff_gates.sql",
    commits: true, file: "m3", kind: "plain",
  },
  sweep("reconcile_donation_edge_orphans"),
  sweep("reconcile_donor_party_rollup_orphans"),
  sweep("reconcile_donor_rollup_orphans"),
  sweep("reconcile_entity_connection_stats_orphans"),
  sweep("reconcile_financial_entity_totals"),
  // B8 group-donor: R5 STOPped it in cc-211; FIX-1296 lands it alone (Craig's (a)).
  {
    name: "refresh_group_donor_rollup", sig: "CREATE OR REPLACE FUNCTION public.refresh_group_donor_rollup(",
    regproc: "public.refresh_group_donor_rollup()",
    prior: "20261004070000_fix501_group_donor_topn_fix1204_null_committee_overrides.sql",
    commits: false, file: "fix1296", kind: "local",
  },
  {
    name: "get_ec_crawl_health", sig: "CREATE OR REPLACE FUNCTION public.get_ec_crawl_health(",
    regproc: "public.get_ec_crawl_health()", prior: "20260828000200_fix1114c_crawl_health_symmetric_join.sql",
    commits: false, file: "fix1293", kind: "crawlHealth",
  },
];

export const byName2 = (n: string) => BODIES2.find((b) => b.name === n) as Body2;
export const now2 = (b: Body2) => body(FILES[b.file](), b.sig);

/**
 * B8 group-donor (FIX-1296): a FUNCTION, so SET LOCAL — one SET LOCAL 64MB, the
 * SET LOCAL parallel-0 line right after it, no 256MB, no plain SET.
 */
export function localSetProblems(def: string): string[] {
  const code = stripComments(def);
  const p: string[] = [];
  if (count(code, LOCAL_256) > 0) p.push("still SET LOCAL work_mem 256MB");
  if (count(code, LOCAL_64) !== 1) p.push(`${count(code, LOCAL_64)} SET LOCAL work_mem 64MB (want exactly 1)`);
  if (!new RegExp(`^ {2}${esc(LOCAL_64)}\\n {2}${esc(LOCAL_PAR_0)}$`, "m").test(code)) {
    p.push("no SET LOCAL max_parallel_workers_per_gather = 0 on the line after the 64MB SET LOCAL");
  }
  if (/^\s*SET (work_mem|max_parallel_workers_per_gather)\b/m.test(code)) p.push("a plain SET would outlive the function's transaction");
  return p;
}

/**
 * B8 group-donor — R5 STOPped it in cc-211: its _gdr_agg HashAggregate (2.07M rows, B1 188 MB)
 * became an external-merge Sort + GroupAggregate at 64MB and at 128MB: 2.30 / 2.35 s -> 4.61 s
 * (2.0x), over the 1.5x bar, though the function whole read 42.7 -> 43.3 s. FIX-1296 lands it
 * anyway on Craig's call (a): take the ~2 s on a weekly ~43 s function. Its own file, not cc-211's.
 */
export const GD = byName2("refresh_group_donor_rollup");
