// scripts/lib/cc-trunk-reports.mjs — the reports that are on main, each with its
// cc:verify result, for the CC runner (cc-528).
//
// A run is over when its report is on main, so this reads origin/main as this
// clone last had it, and never a working tree: the primary checkout can lag
// behind, and its done.log with it. It does not fetch: `watch` does, while a run
// the runner started is in flight (cc-533).
//
// A result is kept by the report's git blob id, not by its file time. A pull or a
// fresh worktree gives an unchanged report a new time (FIX-1592).

import { spawnSync } from "node:child_process";
import { FAIL, PASS, UNCHECKED, buildVerifyContext, loadReportFrontMatter, verifyReport } from "../cc-verify.mjs";
import { buildUniverse, deriveStatus, parseDoneLog, statusOf } from "./fix-status.mjs";

const TRUNK = "origin/main";
const FIX_DOCS = ["docs/done.log", "docs/FIXES.md", "docs/archive/fixes-archive.md"].map((p) => `${TRUNK}:${p}`);

function git(args, cwd, input) {
  const res = spawnSync("git", args, { cwd, input, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${String(res.stderr ?? res.error?.message ?? "").trim()}`);
  return res.stdout;
}

/** `git cat-file --batch`'s output → { <id as asked>: text }. Sizes are bytes, so this stays in Buffers. */
export function parseBatch(buf, ids) {
  const out = {};
  let at = 0;
  for (const id of ids) {
    const eol = buf.indexOf(10, at);
    const size = Number(/ blob (\d+)$/.exec(buf.toString("utf8", at, eol))?.[1]);
    at = eol + 1;
    if (Number.isNaN(size)) continue; // "<id> missing"
    out[id] = buf.toString("utf8", at, at + size);
    at += size + 1;
  }
  return out;
}

const readBlobs = (ids, cwd) => parseBatch(git(["cat-file", "--batch"], cwd, `${ids.join("\n")}\n`), ids);

/** How many FIXes are open on main: the count `pnpm fixes:status` ends with. */
export function trunkOpenCount({ cfg }) {
  const text = readBlobs(FIX_DOCS, cfg.mainCheckoutRoot);
  if (text[FIX_DOCS[0]] === undefined) throw new Error(`${FIX_DOCS[0]} could not be read`);
  const statusMap = deriveStatus(parseDoneLog(text[FIX_DOCS[0]]));
  const ids = buildUniverse({ statusMap, fixesText: text[FIX_DOCS[1]], archiveText: text[FIX_DOCS[2]] });
  return ids.filter((id) => statusOf(statusMap, id) === "open").length;
}

/**
 * `kept` is what the last call returned as `kept`. Returns
 *   results  { <n>: { key, pass, fail, unchecked, first, finished_ms, head_after, commits, stopped_items } }
 *            for every report on main; `commits` is their shas, in the report's order,
 *            and stopped_items their count
 *   plans    the slugs of the plan files on main
 *   ran      how many reports were verified this time
 */
export function trunkReports({ kept = {}, cfg }) {
  const cwd = cfg.mainCheckoutRoot;
  const blobs = new Map();
  for (const line of git(["ls-tree", "-r", TRUNK, "docs/cc/"], cwd).toString("utf8").split("\n")) {
    const m = /^\S+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) blobs.set(m[2], m[1]);
  }
  const plans = new Set([...blobs.keys()].map((p) => /^docs\/cc\/projects\/(.+)\.md$/.exec(p)?.[1]).filter(Boolean));
  const results = {};
  const todo = [];
  for (const [path, id] of blobs) {
    const n = /^docs\/cc\/reports\/cc-(\d+)\.md$/.exec(path)?.[1];
    if (!n) continue;
    const key = `${id} ${blobs.get(path.replace(/md$/, "json")) ?? "-"}`;
    if (kept[n]?.key === key && kept[n].commits !== undefined) results[n] = kept[n]; // before cc-534 a row had no `commits`
    else todo.push({ n, path, key });
  }
  if (todo.length) {
    const docs = FIX_DOCS;
    const ids = [...docs, ...todo.flatMap((t) => t.key.split(" ")).filter((id) => id !== "-")];
    const text = readBlobs(ids, cwd);
    const ctx = {
      ...buildVerifyContext(cfg, { fetch: false, gh: false, batch: true }),
      statusMap: deriveStatus(parseDoneLog(text[docs[0]] ?? "")),
      fixesText: text[docs[1]] ?? "",
      archiveText: text[docs[2]] ?? "",
      projectExists: (slug) => plans.has(slug),
    };
    const io = { existsSync: (p) => blobs.has(p), readFileSync: (p) => text[blobs.get(p)] };
    for (const { n, path, key } of todo) {
      let fm = null;
      let fails;
      let pass = 0;
      let unchecked = 0;
      try {
        const loaded = loadReportFrontMatter(path, io);
        fm = loaded.fm;
        const checks = verifyReport(fm, { ...ctx, frontMatterSource: loaded.source, frontMatterDrift: loaded.drift });
        fails = checks.filter((r) => r.verdict === FAIL).map((r) => [r.claim, r.detail].filter(Boolean).join(", "));
        pass = checks.filter((r) => r.verdict === PASS).length;
        unchecked = checks.filter((r) => r.verdict === UNCHECKED).length;
      } catch (e) {
        fails = [e.message];
      }
      const at = Date.parse(String(fm?.finished_at ?? ""));
      results[n] = {
        key, pass, fail: fails.length, unchecked, first: fails[0] ?? "", finished_ms: Number.isNaN(at) ? null : at,
        head_after: String(fm?.head_after ?? ""), commits: Array.isArray(fm?.commits) ? fm.commits.map((c) => String(c?.sha ?? "")) : [],
        stopped_items: Array.isArray(fm?.stopped_items) ? fm.stopped_items.length : 0,
      };
    }
  }
  return { results, plans, kept: results, ran: todo.length };
}
