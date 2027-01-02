/**
 * The clone proofs' gate (cc-402). Eleven clone cases each run for 10 s or more
 * on the local clone: 1,456 s of pass 2's 1,673 s in cc-395's two timed runs
 * (docs/audits/2026-12-11-data-suite-census.md). A twelfth since cc-543: a whole
 * rebuild of the search index. Each takes
 *
 *   test("<its name>", { skip: proofGate("<key>") }, async (t) => { … })
 *
 * and CLONE_PROOFS below declares what it proves. Nothing else about a gated
 * case changes: its body, its own CIVITICS_CLONE_TESTS check, its order.
 *
 * Without CIVITICS_CLONE_TESTS=1, proofGate() returns false, so the case skips
 * inside its body as it always has, with the reason it always gave (CI's shape).
 * With it, CIVITICS_CLONE_PROOFS decides:
 *   unset / auto  the case runs when the branch touches what it proves (below);
 *                 otherwise it skips, with a reason that names the variable
 *   all           every gated case runs
 *   none          none runs
 *   a,b,…         the cases whose `objects` or `stateKeys` name one of these run
 *
 * "The branch touches it": the changed set is `git diff --name-only
 * origin/main...HEAD` plus the working tree's uncommitted and untracked files.
 * A case runs when a changed file is one of its `sources`, or when a changed
 * file under supabase/migrations/, supabase/held/ or scripts/ names one of its
 * `objects` or `stateKeys` as a whole word in that file's gateText(): its text
 * with the comments gone and every dollar-quoted body gone but a DO block's
 * (cc-406). So a CREATE OR REPLACE header, an ALTER TABLE, a top-level write or
 * a DO block names it; a function body that only calls a routine or reads a
 * table does not, and neither does a comment. When git cannot answer (no
 * origin/main, a shallow clone), auto runs every gated case and says why.
 *
 * What the rule still misses (cc-406 H6; the weekly full run is their net): a
 * callee two levels down; a body that changes what it passes to an unchanged
 * arm; a `--` or a `$tag$` inside a string literal, which the text reads as a
 * comment or a body.
 *
 * When CIVITICS_PROOF_GATE_LOG names a file (the runner sets it), each decision
 * is appended to it as one JSON line; run-tests.mjs prints them as one block
 * after pass 2, with the age of the last full run's stamp.
 *
 * A new clone case whose own time is 10 s or more takes the gate: an entry
 * here and the `skip` on its test line (docs/cc/PROMPT_TEMPLATE.md
 * §Verification). The timing mode lists any pass-2 case of 10 s or more with
 * no entry as "slow, ungated". proof-gate.test.ts holds every entry to its
 * file, its case and its sources.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const CLONE_VAR = "CIVITICS_CLONE_TESTS";
export const MODE_VAR = "CIVITICS_CLONE_PROOFS";
export const LOG_VAR = "CIVITICS_PROOF_GATE_LOG";

export interface ProofDeclaration {
  /** The test file, from packages/data/src. */
  file: string;
  /** The start of the test's name: unique in its file. */
  case: string;
  /**
   * What the slow part proves, as names a migration would carry: the routines
   * it re-applies or executes, their callees one level down as those bodies
   * name them, and the tables it writes (its own SQL's and the executed
   * bodies'; temp tables left out). Never pipeline_state or data_sync_log,
   * which nearly every pipeline migration names (cc-406): a case names the
   * pipeline_state rows it reads instead, in `stateKeys`.
   */
  objects: readonly string[];
  /**
   * The pipeline_state keys its slow part reads or writes: from the test's own
   * SQL and the bodies it runs, one level of callee down (cc-406). Matched as an
   * object is; [] when it reads none.
   */
  stateKeys: readonly string[];
  /** Repo paths whose change runs it: the files it re-applies or cuts, a script it drives, a list it reads. */
  sources: readonly string[];
  /** cc-395's mean seconds for the case (two timed runs): what a skip saves. */
  seconds: number;
}

const CRAWL_CALLEES = [
  "ec_arm_source_fingerprint", "ec_crawl_gate", "ec_crawl_record_unit", "fec_bulk_interlock_state",
  "fr_watermark_horizon", "prod_session_state", "rebuild_ec_donations_full_prepare",
  "rebuild_ec_donations_full_window", "rebuild_ec_donations_incr_close", "rebuild_ec_donations_incr_prepare",
  "rebuild_ec_donations_incr_window", "rebuild_entity_connection_stats_window",
  "rebuild_entity_connections_appointments", "rebuild_entity_connections_contracts",
  "rebuild_entity_connections_cosponsors", "rebuild_entity_connections_external",
  "rebuild_entity_connections_gifts", "rebuild_entity_connections_holds",
  "rebuild_entity_connections_investigation", "rebuild_entity_connections_lobbying",
  "rebuild_entity_connections_oversight", "rebuild_entity_connections_votes",
  "rebuild_entity_connections_votes_full",
] as const;
const FIX1443_SOURCES = [
  "supabase/migrations/20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql",
  "scripts/fix1443-revert-conn-windows-upper-bound.sql",
] as const;
const FIX1409_SOURCES = [
  "supabase/migrations/20261117000000_fix1409_vote_edge_question_rule.sql",
  "packages/data/src/pipelines/congress/passage-questions.json",
  "packages/data/src/pipelines/congress/bill-status.ts",
] as const;
const FIX1493_SOURCES = [
  "supabase/migrations/20261208002000_fix1493_1_crawl_unit_box_probe_after_vacuum.sql",
  "supabase/migrations/20261203003000_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql",
] as const;
const VOTES_FULL = ["rebuild_entity_connections_votes_full", "vote_roll_class", "watermark_horizon"] as const;
/**
 * The crawl's pipeline_state rows (cc-406): run_entity_connections_rebuild's
 * own (20261208002000), its callees' one level down (ec_arm_source_fingerprint,
 * fec_bulk_interlock_state, prod_session_state, the donations steps, the votes
 * arms; ec_crawl_gate passes ec_crawl and the cursor to crawl_gate), and the
 * test's own setup (quiet(), cursor(), forget(), the planted request; fe_crawl
 * is cleared there only).
 */
const CRAWL_KEYS = [
  "ec_crawl", "fe_crawl", "entity_connections_rebuild_cursor", "entity_connections_rebuild_budget",
  "entity_connections_rebuild_written", "entity_connection_stats_progress", "entity_connections_window_inflight",
  "ec_arm_parked", "ec_arm_source_fingerprints", "vacuum_request:ec-vacuum-analyze", "entity_connections_donations",
  "entity_connections_votes", "fec_bulk_run_state", "prod_session",
] as const;

/** The eleven (cc-395's cases of 10 s or more), slowest first, and those added since. */
export const CLONE_PROOFS: Readonly<Record<string, ProofDeclaration>> = {
  "fix1443 D4 (stats)": {
    file: "__tests__/fix1443-conn-windows-upper-bound.test.ts",
    case: "clone D4 (stats)",
    objects: ["rebuild_entity_connection_stats_window", "entity_connection_stats_mv", "entity_connections"],
    stateKeys: [],
    sources: FIX1443_SOURCES,
    seconds: 282.165,
  },
  "fix1439 (f)": {
    file: "__tests__/fix1439-ec-contracts-merge.test.ts",
    case: "clone (f): equal to the old body",
    objects: ["rebuild_entity_connections_contracts", "entity_connections", "financial_relationships"],
    stateKeys: [],
    sources: [
      "supabase/migrations/20261122001000_fix1439_ec_contracts_arm_merge.sql",
      "scripts/fix1439-revert-ec-contracts-arm.sql",
    ],
    seconds: 274.455,
  },
  "contract-flow-stage": {
    file: "__tests__/contract-flow-stage.test.ts",
    case: "clone: the stage-derived SELECTs",
    objects: [
      "refresh_contract_flow_rollups", "treemap_recipients_by_contracts_full", "chord_contract_flows_full",
      "primary_industry_tag", "contract_flow_stage",
    ],
    // It runs three statements cut from the file; the routine's pipeline_state write is not among them.
    stateKeys: [],
    sources: ["supabase/migrations/20261116000000_fix1384_contract_flow_one_pass_stage.sql"],
    seconds: 226.092,
  },
  "fix1441 08-20 landing": {
    file: "__tests__/fix1441-ec-donations-incr-merge.test.ts",
    case: "clone: on the 08-20 landing",
    objects: ["rebuild_ec_donations_incr_window", "entity_connections", "ec_donations_incr_dirty"],
    // windows() resets its windows; the body reads and writes the same row (c_key).
    stateKeys: ["entity_connections_donations"],
    sources: [
      "supabase/migrations/20261122000000_fix1441_ec_donations_incr_window_merge.sql",
      "scripts/fix1441-revert-ec-donations-incr-window.sql",
    ],
    seconds: 225.55,
  },
  "fix1409 _votes_full": {
    file: "__tests__/fix1409-vote-edge-rule.test.ts",
    case: "clone: _votes_full() is a merge",
    objects: [...VOTES_FULL, "entity_connections"],
    // _votes_full() writes its watermark.
    stateKeys: ["entity_connections_votes"],
    sources: FIX1409_SOURCES,
    seconds: 109.952,
  },
  "fix1493 (a) M5": {
    file: "__tests__/fix1493-crawl-unit-box.test.ts",
    case: "clone (a) M5",
    objects: ["run_entity_connections_rebuild", ...CRAWL_CALLEES, "financial_relationships"],
    stateKeys: CRAWL_KEYS,
    sources: FIX1493_SOURCES,
    seconds: 95.1,
  },
  "fix1493 (f) M4": {
    file: "__tests__/fix1493-crawl-unit-box.test.ts",
    case: "clone (f) M4",
    objects: ["run_entity_connections_rebuild", ...CRAWL_CALLEES],
    stateKeys: CRAWL_KEYS,
    sources: FIX1493_SOURCES,
    seconds: 81.961,
  },
  "fix1416 D8": {
    file: "scripts/fix1416-nomination-rolls.test.ts",
    case: "clone (D8)",
    objects: [
      ...VOTES_FULL, "votes", "entity_connections", "bill_details", "proposals",
      "external_source_refs", "entity_tags", "entity_search_index", "enrichment_queue",
    ],
    // Through its merge (MERGE_SQL: _votes_full()); the script and the test name no key.
    stateKeys: ["entity_connections_votes"],
    sources: ["packages/data/src/scripts/fix1416-nomination-rolls.ts"],
    seconds: 52.669,
  },
  "fix1409 incremental": {
    file: "__tests__/fix1409-vote-edge-rule.test.ts",
    case: "clone: the incremental arm",
    objects: [
      "rebuild_entity_connections_votes", ...VOTES_FULL, "entity_connections",
      "vote_edge_stale_pairs", "votes",
    ],
    // The test sets the watermark; the arm reads and advances it.
    stateKeys: ["entity_connections_votes"],
    sources: [...FIX1409_SOURCES, "supabase/migrations/20261126006000_fix1422_vote_edge_stale_pairs.sql"],
    seconds: 52.457,
  },
  "fix1443 D4 (search)": {
    file: "__tests__/fix1443-conn-windows-upper-bound.test.ts",
    case: "clone D4 (search)",
    objects: ["entity_search_conn_window"],
    stateKeys: [],
    sources: FIX1443_SOURCES,
    seconds: 45.307,
  },
  "fix1456 merge": {
    file: "__tests__/fix1456-ec-cosponsors-merge.test.ts",
    case: "clone: equal to the old body",
    objects: ["rebuild_entity_connections_cosponsors", "entity_connections", "proposal_cosponsors"],
    stateKeys: [],
    sources: [
      "supabase/migrations/20261126007000_fix1456_ec_cosponsors_arm_merge.sql",
      "scripts/fix1456-revert-ec-cosponsors-arm.sql",
      "scripts/fix1458-revert-ec-cosponsors-analyze.sql",
    ],
    seconds: 10.4,
  },
  // cc-543. The push that moves the two held files names their new paths here.
  "fix1589 rebuild": {
    file: "__tests__/fix1589-search-source.test.ts",
    case: "clone: a rebuild stores each row's own source",
    objects: [
      "rebuild_entity_search_index", "entity_search_index", "browse_facet_counts", "entity_search_conn_window",
      "ec_stats_table_currency", "primary_industry_tag", "person_search_rows", "rebuild_browse_facet_counts",
    ],
    stateKeys: ["search_index_person_rows"],
    sources: [
      "supabase/held/fix1589_search_source_is_the_rows_own.sql",
      "supabase/held/fix1589_search_source_is_the_rows_own_revert.sql",
    ],
    seconds: 49,
  },
};

// ── the decision: pure ───────────────────────────────────────────────────────

export type ProofMode =
  | { kind: "auto" }
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "list"; names: readonly string[] };

export function parseMode(raw: string | undefined): ProofMode {
  const v = (raw ?? "").trim();
  const low = v.toLowerCase();
  if (low === "" || low === "auto") return { kind: "auto" };
  if (low === "all") return { kind: "all" };
  if (low === "none") return { kind: "none" };
  return { kind: "list", names: v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) };
}

/** A changed path, from the repo root, and its text when it is under a dir whose text is read. */
export interface ChangedFile {
  path: string;
  text: string | null;
}
export type ChangedSet = { ok: true; files: readonly ChangedFile[] } | { ok: false; why: string };

export interface ProofDecision {
  run: boolean;
  /** What node:test prints for a skip, and what the runner's block prints for either. */
  reason: string;
  /** The source or object that decided a run; null otherwise. */
  on: string | null;
}

/** The dirs whose changed files are read for a declared object's name. */
export const NAMING_DIRS = ["supabase/migrations/", "supabase/held/", "scripts/"] as const;

/** `--` to the end of the line and `/* … *\/` (nested, as Postgres reads them), in one pass. */
function dropComments(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s.startsWith("--", i)) {
      const nl = s.indexOf("\n", i);
      i = nl === -1 ? s.length : nl;
    } else if (s.startsWith("/*", i)) {
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (s.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      out += " ";
    } else {
      out += s[i];
      i++;
    }
  }
  return out;
}

/** An opening dollar quote: `$$` or `$tag$`, not inside an identifier and not a `$1` parameter. */
const DOLLAR_TAG = /(?<![A-Za-z0-9_$])\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/g;
/** The text before a DO block's opening tag: DO last, with or without LANGUAGE <name> between. */
const DO_HEAD = /(?<![A-Za-z0-9_$])DO(?:\s+LANGUAGE\s+(?:[A-Za-z_][A-Za-z0-9_]*|'[^']*'|"[^"]*"))?\s*$/i;

/**
 * H1 (cc-406): the text a changed file is matched on. Comments are removed
 * first, then every dollar-quoted body (any tag, the empty one included) but a
 * DO block's, which is kept whole. String literals stay. An opening tag with no
 * closing one leaves the rest of the text as it is.
 */
export function gateText(sql: string): string {
  const s = dropComments(sql);
  let out = "";
  let at = 0;
  for (;;) {
    DOLLAR_TAG.lastIndex = at;
    const m = DOLLAR_TAG.exec(s);
    if (!m) break;
    const tag = m[0];
    const close = s.indexOf(tag, m.index + tag.length);
    if (close === -1) break;
    const end = close + tag.length;
    out += DO_HEAD.test(s.slice(Math.max(0, m.index - 200), m.index)) ? s.slice(at, end) : `${s.slice(at, m.index)} `;
    at = end;
  }
  return out + s.slice(at);
}

const wordRe = (name: string) => new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "i");
const SKIP_HINT = `${MODE_VAR}=all, or =<one of its objects or keys>, runs it`;

export function decide(
  mode: ProofMode,
  changed: ChangedSet,
  decl: Pick<ProofDeclaration, "objects" | "stateKeys" | "sources">,
): ProofDecision {
  if (mode.kind === "all") return { run: true, reason: `${MODE_VAR}=all`, on: null };
  if (mode.kind === "none") return { run: false, reason: `gated (cc-402): ${MODE_VAR}=none`, on: null };
  const names = [...decl.objects, ...decl.stateKeys];
  if (mode.kind === "list") {
    const hit = names.find((o) => mode.names.includes(o.toLowerCase()));
    return hit
      ? { run: true, reason: `${MODE_VAR} names ${hit}`, on: hit }
      : { run: false, reason: `gated (cc-402): ${MODE_VAR}=${mode.names.join(",")} names none of its objects or keys; ${SKIP_HINT}`, on: null };
  }
  if (!changed.ok) return { run: true, reason: `${MODE_VAR}=auto, and git cannot read the branch (${changed.why}): every gated case runs`, on: null };
  const files = [...changed.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of files) {
    if (decl.sources.includes(f.path)) return { run: true, reason: `${f.path} changed (a source)`, on: f.path };
  }
  for (const f of files) {
    if (f.text === null || !NAMING_DIRS.some((d) => f.path.startsWith(d))) continue;
    const text = gateText(f.text);
    const hit = names.find((o) => wordRe(o).test(text));
    if (hit) return { run: true, reason: `${f.path} names ${hit}`, on: `${hit} in ${f.path}` };
  }
  return {
    run: false,
    reason: `gated (cc-402): the branch touches none of what it proves (${files.length} changed file(s)); ${SKIP_HINT}`,
    on: null,
  };
}

// ── the changed set: git ─────────────────────────────────────────────────────

const PKG_SRC = path.join(__dirname, "..", "..");
let cached: ChangedSet | null = null;

function git(root: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? String(r.error ?? "")).trim() };
}

/** The branch's changed files against origin/main, plus the working tree's; read once a process. */
export function changedSet(): ChangedSet {
  if (cached) return cached;
  cached = readChanged();
  return cached;
}

function readChanged(): ChangedSet {
  const top = git(PKG_SRC, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { ok: false, why: `not a git tree: ${top.err.split("\n")[0]}` };
  const root = top.out.trim();
  const shallow = git(root, ["rev-parse", "--is-shallow-repository"]);
  if (shallow.ok && shallow.out.trim() === "true") return { ok: false, why: "a shallow clone" };
  if (!git(root, ["rev-parse", "--verify", "--quiet", "origin/main"]).ok) return { ok: false, why: "no origin/main" };
  const lists = [
    git(root, ["diff", "--name-only", "origin/main...HEAD"]),
    git(root, ["diff", "--name-only", "HEAD"]),
    git(root, ["ls-files", "--others", "--exclude-standard"]),
  ];
  const bad = lists.find((l) => !l.ok);
  if (bad) return { ok: false, why: bad.err.split("\n")[0] || "git diff failed" };
  const paths = [...new Set(lists.flatMap((l) => l.out.split("\n").map((s) => s.trim()).filter(Boolean)))];
  return {
    ok: true,
    files: paths.map((p) => {
      const full = path.join(root, p);
      const readable = NAMING_DIRS.some((d) => p.startsWith(d)) && existsSync(full);
      return { path: p, text: readable ? readFileSync(full, "utf8") : null };
    }),
  };
}

// ── the test's skip value ────────────────────────────────────────────────────

/**
 * node:test's `skip` for a gated case: false to run it, a reason to skip it.
 * `env` and `changed` are injectable for proof-gate.test.ts; a test file passes
 * only the key.
 */
export function proofGate(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
  changed: () => ChangedSet = changedSet,
): string | false {
  const decl = CLONE_PROOFS[key];
  if (!decl) throw new Error(`proofGate: no declaration "${key}" in lib/proof-gate.ts`);
  if (env[CLONE_VAR] !== "1") return false;
  const mode = parseMode(env[MODE_VAR]);
  const d = decide(mode, mode.kind === "auto" ? changed() : { ok: true, files: [] }, decl);
  const log = env[LOG_VAR];
  if (log) {
    const entry = {
      key, file: decl.file, case: decl.case, seconds: decl.seconds, objects: decl.objects, stateKeys: decl.stateKeys,
      mode: env[MODE_VAR] ?? "auto", run: d.run, reason: d.reason, on: d.on,
    };
    appendFileSync(log, `${JSON.stringify(entry)}\n`);
  }
  return d.run ? false : d.reason;
}
