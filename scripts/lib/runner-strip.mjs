// scripts/lib/runner-strip.mjs — the board's strip for the CC runner (cc-533, plan
// step s4). It is built from runner/status.json, which the runner writes every tick,
// and the files in the prompts folder, and from nothing else: no clock, no process,
// no git. So the same files and the same `--now` give the same bytes.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { verifyText } from "./cc-landing.mjs";
import { elapsed, reviewText } from "./cc-queue.mjs";

/** A watch looks once a minute. One that has not for this long is not running. */
const WATCHING_MS = 5 * 60_000;
const FLYING = new Set(["starting", "running", "landing", "needs input", "stopped · not working"]);
const LANDED = new Set(["awaiting review", "landed · verify FAILs"]);
/** The groups, in the order they are drawn. */
const GROUPS = [
  ["in_flight", "in flight", "running"],
  ["ready", "ready", "owed"],
  ["held", "held", "gated"],
  ["landed", "landed, awaiting review", "verified"],
  ["stopped", "stopped", "landed"],
  ["yours", "yours to start", "drafted"],
];

function readObject(file) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** { status, files: { <n>: { running, launch, landed } } }; null when the runner has never written its status. */
export function loadRunner(promptsDir) {
  const statusFile = join(promptsDir, "runner", "status.json");
  if (!existsSync(statusFile)) return null;
  const files = {};
  for (const name of readdirSync(promptsDir)) {
    const m = /^cc-(\d+)\.(running|launch|landed)$/.exec(name);
    if (m) (files[Number(m[1])] ??= {})[m[2]] = readObject(join(promptsDir, name)) ?? {};
  }
  return { status: readObject(statusFile), files };
}

const utc = (iso) => `${String(iso).slice(0, 16).replace("T", " ")}Z`;

/** What a .landed file says, in the order a review reads it. */
function landedText(rec) {
  if (!rec) return "no landing record";
  const stops = rec.stopped_items;
  return `cc:verify ${verifyText(rec.verify)} · CI ${rec.ci ?? "not read"} · ${Number.isInteger(stops) ? `${stops} stopped item${stops === 1 ? "" : "s"}` : "stopped items not read"}`;
}

/** The strip's model. `titleOf(n)` is the prompt's title, or "". Pure. */
export function runnerStrip({ status, files }, { nowMs, titleOf }) {
  const empty = Object.fromEntries(GROUPS.map(([key]) => [key, []]));
  if (!status) return { watching: false, line: "runner/status.json could not be read", review: [], ...empty };

  const since = (iso) => nowMs - Date.parse(String(iso ?? ""));
  const watched = since(status.watched_at);
  const watching = watched <= WATCHING_MS; // false for a time that cannot be read
  const line = [
    status.mode === "live" ? "live" : `dry (${status.why ?? "no reason given"})`,
    status.paused ? "paused" : "not paused",
    `at most ${status.maxParallel ?? "?"} at once`,
    status.minCc === undefined ? "no minCc is set" : `from cc-${status.minCc} up`,
    Number.isNaN(watched) ? "no watch has run" : watching ? `looked ${elapsed(watched)} ago` : `not watching since ${utc(status.watched_at)}`,
    ...(status.at === status.watched_at ? [] : [`\`status\` looked ${elapsed(since(status.at))} ago`]),
  ].join(" · ");

  const groups = structuredClone(empty);
  for (const { n, state, why = "", ready } of Array.isArray(status.items) ? status.items : []) {
    const f = files[n] ?? {};
    const row = (over) => ({ cc: n, state, text: why, title: titleOf(n), ...over });
    const byHand = state === "yours" && f.running; // a supervised run that Craig started
    if (FLYING.has(state) || byHand) {
      const bare = state === "running" || state === "starting";
      groups.in_flight.push(row({
        state: byHand ? "running" : state,
        elapsed: elapsed(since((f.running ?? f.launch)?.[f.running ? "started_at" : "launched_at"])),
        text: byHand ? "supervised" : bare ? why.replace(/^(?:\d+:\d\d|\?)(?: · )?/, "") : why,
      }));
    } else if (LANDED.has(state)) {
      groups.landed.push(row({ text: [why, landedText(f.landed)].filter(Boolean).join(" · ") }));
    } else if (state === "yours") {
      if (ready) groups.yours.push(row());
    } else if (groups[state]) {
      groups[state].push(row());
    }
  }
  const due = Array.isArray(status.review?.due) ? status.review.due : []; // a status.json from before cc-534 has none
  return { watching, line, review: due.map(reviewText), ...groups };
}

/** The strip as HTML. `esc` escapes text, `trim(s, n)` cuts it. */
export function renderRunnerStrip(r, { esc, trim }) {
  const row = (x) =>
    `<div class="bli"><span class="fid">cc-${x.cc}</span> · ${[x.elapsed ? `${x.state} ${x.elapsed}` : "", x.state.startsWith("landed") ? x.state : "", x.text, trim(x.title, 90)]
      .filter(Boolean)
      .map(esc)
      .join(" · ")}</div>`;
  const groups = GROUPS.filter(([key]) => r[key].length).map(
    ([key, label, pill]) => `<div class="rgroup"><span class="pill ${pill}">${esc(label)} ${r[key].length}</span>\n${r[key].map(row).join("\n")}\n</div>`,
  );
  return `
<div class="runner${r.watching ? "" : " idle"}">
<div class="top"><span class="id">CC runner</span><span class="meta">${esc(r.line)}</span></div>
${r.review.map((text) => `<div class="vfy">${esc(text)}</div>\n`).join("")}${groups.length ? `<div class="rgroups">\n${groups.join("\n")}\n</div>` : `<div class="blmore">nothing in flight, ready, held, landed or stopped</div>`}
</div>`;
}
