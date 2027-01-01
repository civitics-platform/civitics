// scripts/lib/cc-restart.mjs — how `pnpm cc:runner watch` comes to run new code when
// its own code changes on disk (cc-534). It is two processes: an outer loop, here, and
// the real watch, its child. The child looks at its own files at the start of a tick,
// and ends with RESTART when one has changed; the outer loop then starts the next child.
//
// The outer loop is the one part that stays as old as the `watch` somebody started, so
// nothing else belongs in it.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

/** The child's exit code for "start me again on the code that is on disk now". Nothing else ends with it. */
export const RESTART = 75;
/** The flag that says: this process is the child. */
export const CHILD = "--child";

const IMPORT = /\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/** `entry` and every script it imports, directly or through another, in its folder or below it. */
export function importGraph(entry) {
  const root = dirname(resolve(entry)) + sep;
  const found = new Set();
  const todo = [resolve(entry)];
  while (todo.length) {
    const file = todo.pop();
    if (found.has(file)) continue;
    found.add(file);
    for (const [, to] of (read(file) ?? "").toString().matchAll(IMPORT)) {
      const next = resolve(dirname(file), to);
      if (next.startsWith(root)) todo.push(next);
    }
  }
  return [...found].sort();
}

function read(file) {
  try {
    return readFileSync(file);
  } catch {
    return null; // not there, which is a change like any other
  }
}

const hash = (file) => createHash("sha256").update(read(file) ?? "gone").digest("hex");

/** Hash `files` now. The function it returns names those that differ since, from `root`. */
export function changesSince(files, root) {
  const then = new Map(files.map((f) => [f, hash(f)]));
  return () => files.filter((f) => hash(f) !== then.get(f)).map((f) => relative(root, f).split(sep).join("/"));
}

/** The outer loop: another child for as long as one ends with RESTART. Returns the code of the one that did not. */
export async function keepWatching(startChild) {
  for (;;) {
    const code = await startChild();
    if (code !== RESTART) return code;
  }
}

/**
 * One child, on this process's own console; its exit code when it ends.
 *
 * Ctrl+C and a closed window reach both processes. The child drops its lock and ends,
 * so this one only waits for that. However else this one ends, Windows ends the child
 * with it; the lock then names a process that is gone, and the next watch takes it over.
 */
export function startWatch(script, flags) {
  return new Promise((done, failed) => {
    const wait = () => {};
    const signals = ["SIGINT", "SIGBREAK", "SIGHUP"];
    for (const s of signals) process.on(s, wait);
    const child = spawn(process.execPath, [script, "watch", CHILD, ...flags], { stdio: "inherit" });
    const end = (settle) => (v) => {
      for (const s of signals) process.off(s, wait);
      settle(v);
    };
    child.on("error", end(failed));
    child.on("exit", end((code) => done(code ?? 1)));
  });
}
