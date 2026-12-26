#!/usr/bin/env node
// scripts/usaspending-undo.mjs — put back what a USASpending load overwrote
// (FIX-1298, cc-499).
//
//   node scripts/usaspending-undo.mjs --local <file.undo.gz> [more files]            dry: counts, writes nothing
//   node scripts/usaspending-undo.mjs --local <file.undo.gz> --apply
//   (from the PRIMARY's packages/data)
//   pnpm run session:wait-for-gate:prod --expected-minutes 120 --census stop --reason "take the USASpending load back" \
//     --then "node ../../scripts/usaspending-undo.mjs --prod --yes-i-mean-prod --apply <file.undo.gz>"
//
// The load prints its undo file at the start, and keeps the path on its
// data_sync_log row (metadata.undo.file): ~/civitics-undo/usaspending/. To take
// back several runs of a category, name all their files: the oldest version of a
// row wins. The two categories are two calls.
//
// A row that something else changed since the load is left; the keys go to
// <first file>.left.txt. Stopped half way, the same command goes on: a row that is
// back already is counted and not written.
//
// --prod refuses without --yes-i-mean-prod, a dry run too. --prod --apply also
// refuses outside a FIX-950 claim, which session:wait-for-gate --then gives it.
// A worktree's .env.local.prod is a stub: run prod from the primary checkout.
//
// AFTER IT: the loader still believes it is up to date (pipeline_state
// usaspending_bulk_state). The next load needs --force. Recipients the load
// created stay; they hold no award.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAll, undoLoad } from "./lib/usaspending-undo.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT_REF = "xsazcoxinpgttgquwvuf";
const LOCAL_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function refuse(message) {
  console.error(`[usaspending-undo] ${message}`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const files = argv.filter((a) => !a.startsWith("--")).map((f) => resolve(f));
for (const f of flags) if (!["--local", "--prod", "--apply", "--yes-i-mean-prod"].includes(f)) refuse(`unknown argument ${f}`);
const prod = flags.has("--prod"), apply = flags.has("--apply");
if (prod === flags.has("--local")) refuse("pass --local or --prod");
if (files.length === 0) refuse("name the undo file or files");
if (prod && !flags.has("--yes-i-mean-prod")) refuse("REFUSING --prod without --yes-i-mean-prod");
const claimant = process.env.CIVITICS_PROD_SESSION_CLAIMANT ?? "";
if (prod && apply && !claimant) refuse("REFUSING --prod --apply outside a claim: run it through session:wait-for-gate:prod --then");

let opened;
try { opened = openAll(files); } catch (err) { refuse(err.message); }
const { host, category } = opened[0].head;
for (const u of opened) {
  console.log(`[usaspending-undo] ${u.file}\n  ${category} on ${host}, the run of ${u.head.run}: ${u.head.archives.join(" + ")}; ${u.batches - 1} batch(es)`);
  u.close();
}
const isProdHost = host.startsWith(`${PROJECT_REF}.`);
const isLocalHost = /^(127\.0\.0\.1|localhost)(:|$)/.test(host);
if (prod ? !isProdHost : !isLocalHost) refuse(`these files are of ${host}, not of ${prod ? "prod" : "this machine's database"}`);

function readEnvVar(file, key) {
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return null;
}
function databaseUrl() {
  if (!prod) return LOCAL_URL;
  const password = readEnvVar(join(ROOT, ".env.local.prod"), "SUPABASE_DB_PASSWORD");
  if (!password) refuse("SUPABASE_DB_PASSWORD is not in .env.local.prod (a worktree's copy is a stub)");
  const pooler = join(ROOT, "supabase", ".temp", "pooler-url");
  const url = new URL(existsSync(pooler) ? readFileSync(pooler, "utf8").trim() : `postgresql://postgres.${PROJECT_REF}@aws-0-us-west-2.pooler.supabase.com:5432/postgres`);
  url.password = encodeURIComponent(password);
  return url.toString();
}

const { Client } = createRequire(join(ROOT, "packages", "data", "package.json"))("pg");
const db = new Client({ connectionString: databaseUrl() });
await db.connect();
try {
  await db.query("SET statement_timeout = '5min'");
  if (prod && apply) await db.query("SELECT set_config('civitics.prod_session_claimant', $1, false)", [claimant]);
  if (!apply) await db.query("SET default_transaction_read_only = on");
  const t0 = Date.now();
  const r = await undoLoad(db, files, {
    apply,
    onBatch: (n, o) => { if (n % 100 === 0) console.log(`  ... ${n} batches: ${o.put_back.toLocaleString()} put back, ${o.deleted.toLocaleString()} deleted`); },
  });
  const would = apply ? "" : "would be ";
  console.log(`[usaspending-undo] ${apply ? "APPLIED" : "DRY, nothing written"} in ${Math.round((Date.now() - t0) / 1000)} s`);
  console.log(`  ${r.put_back.toLocaleString()} rows ${would}put back, ${r.deleted.toLocaleString()} ${would}deleted, ${r.already.toLocaleString()} as before the load already`);
  if (r.raced > 0) console.log(`  ${r.raced} changed while this ran: run it again`);
  if (r.left > 0) {
    const list = `${opened[0].file}.left.txt`;
    writeFileSync(list, `${r.left_keys.join("\n")}\n`);
    console.log(`  ${r.left.toLocaleString()} left: something else changed them since the load. All of them: ${list}`);
    for (const k of r.left_keys.slice(0, 20)) console.log(`    ${k}`);
  }
  if (apply) console.log("  The loader's place did not move back: the next load of this category needs --force.");
} finally {
  await db.end();
}
