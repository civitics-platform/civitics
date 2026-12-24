/**
 * FIX-1540 (cc-468) — `pnpm --filter @civitics/data data:ring:pull [--dir <folder>] [--join-only]`
 *
 * The nightly's receipts job and the canary bank the box-health ring in R2
 * (lib/ring-bank.ts). This fetches every bank the folder lacks, then joins the
 * whole folder and prints what it holds: samples, first and newest instant, the
 * largest gap, shared samples that disagree, and any span no bank holds.
 *
 * The default folder is `ring` inside the prompts folder (docs/cc/cc.config.json,
 * so the same one from any worktree). It reads R2, writes only that folder, and
 * opens no Postgres or Upstash connection. `--join-only` leaves R2 alone.
 *
 * Exit 1 when R2 could not be listed or a file could not be fetched (the join is
 * still printed), 2 for a bad argument. A hole or a disagreement is printed, not
 * an error.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { downloadCacheObjectToDisk, listCacheObjects } from "@civitics/db/server-storage";
import { repoRoot, resolveUnderRepoRoot } from "../lib/repo-root";
import { joinLines } from "../lib/ring-join";
import { joinFolder, pullRing } from "../lib/ring-pull";

const USAGE = "usage: data:ring:pull [--dir <folder, relative to the repo root>] [--join-only]";

function usage(msg: string): never {
  console.error(`[ring] ${msg}\n${USAGE}`);
  process.exit(2);
}

async function defaultDir(): Promise<string> {
  const lib = pathToFileURL(join(repoRoot("ring"), "scripts", "lib", "cc-config.mjs")).href;
  const { loadCcConfig } = (await import(lib)) as { loadCcConfig(): { promptsDir: string } };
  return join(loadCcConfig().promptsDir, "ring");
}

async function main(): Promise<number> {
  let dir: string | null = null;
  let joinOnly = false;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") continue;
    if (a === "--join-only") joinOnly = true;
    else if (a === "--dir") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) usage("--dir takes a folder");
      dir = resolveUnderRepoRoot(v, "ring");
    } else if (a === "--help" || a === "-h") {
      console.info(USAGE);
      return 0;
    } else usage(`unknown argument ${JSON.stringify(a)}`);
  }
  dir ??= await defaultDir();
  console.info(`[ring] folder ${dir}`);

  let code = 0;
  if (joinOnly) console.info("[ring] --join-only: R2 not read");
  else {
    const pull = await pullRing(dir, { list: listCacheObjects, download: downloadCacheObjectToDisk });
    if (!pull.ok) {
      console.error(`[ring] ${pull.reason}`);
      code = 1;
    } else {
      for (const t of pull.taken) console.info(`[ring] took ${t.name}${t.bytes === null ? "" : ` (${t.bytes} bytes)`}`);
      for (const f of pull.failed) console.error(`[ring] FAILED ${f}`);
      console.info(`[ring] R2 lists ${pull.listed}; took ${pull.taken.length}, failed ${pull.failed.length}`);
      if (pull.failed.length > 0) code = 1;
    }
  }

  if (!existsSync(dir)) {
    console.error("[ring] the folder does not exist: nothing to join");
    return 1;
  }
  const { join: joined, unreadable } = joinFolder(dir);
  for (const u of unreadable) console.error(`[ring] UNREADABLE ${u}: not a bank, left out of the join`);
  for (const line of joinLines(joined)) console.info(`[ring] ${line}`);
  return code;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(`[ring] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
