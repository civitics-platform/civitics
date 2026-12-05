#!/usr/bin/env node
// test-cf-security-level.mjs — FIX-1413 (cc-368)
//
// Fixture suite for scripts/cf-security-level.mjs, against a stubbed fetch: the
// refusals (none of which may send a request), the exact requests each mode
// sends, and a 9109 read as Read-only. Dependency-free, no network, same shape
// as the other scripts/test-*.mjs suites.

import { LEVELS, assertApiUrl, isReadOnlyError, parseArgs, run } from "./cf-security-level.mjs";

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`); }
}

const ZONE_ID = "0123456789abcdef0123456789abcdef";
const API = "https://api.cloudflare.com/client/v4";
const LEVEL_URL = `${API}/zones/${ZONE_ID}/settings/security_level`;
const SINCE = "2026-08-15T22:03:19.000000Z";

/**
 * A stub Cloudflare. `state.level` is the zone's level; `patch` decides what a
 * PATCH does: "edit" (200, applies), "readonly" (403 / 9109), "noop" (200 but
 * the level does not change: the read-back mismatch case).
 */
function stub({ level = "under_attack", modified_on = SINCE, patch = "edit" } = {}) {
  const state = { level, modified_on };
  const calls = [];
  const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ?? null, auth: init.headers?.Authorization });
    if (url === `${API}/zones?name=civitics.com`) {
      return json(200, { success: true, result: [{ id: ZONE_ID, name: "civitics.com" }] });
    }
    if (url === LEVEL_URL && (init.method ?? "GET") === "GET") {
      return json(200, { success: true, result: { id: "security_level", value: state.level, modified_on: state.modified_on, editable: true } });
    }
    if (url === LEVEL_URL && init.method === "PATCH") {
      if (patch === "readonly") {
        return json(403, { success: false, errors: [{ code: 9109, message: "Unauthorized to access requested resource" }], result: null });
      }
      const { value } = JSON.parse(init.body);
      if (patch === "edit" && value !== state.level) {
        state.level = value;
        state.modified_on = "2026-12-05T23:40:00.000000Z";
      }
      return json(200, { success: true, result: { id: "security_level", value: patch === "noop" ? state.level : value, modified_on: state.modified_on } });
    }
    return json(404, { success: false, errors: [{ code: 7003, message: `no route for ${url}` }] });
  };
  return { state, calls, fetchImpl };
}

async function go(argv, s, extra = {}) {
  const out = [];
  const errs = [];
  const code = await run(argv, {
    token: "tok-test",
    fetchImpl: s.fetchImpl,
    log: (l) => out.push(l),
    err: (l) => errs.push(l),
    now: () => new Date("2026-12-05T23:40:00Z"),
    ...extra,
  });
  return { code, out: out.join("\n"), err: errs.join("\n") };
}

console.log("cf-security-level — the refusals (parseArgs)");
{
  check("no mode → refused", !!parseArgs([]).error);
  check("two modes → refused", !!parseArgs(["--get", "--probe"]).error);
  check("--set with no level → refused", /needs a level/.test(parseArgs(["--set"]).error ?? ""));
  check("--set --yes with no level → refused", /needs a level/.test(parseArgs(["--set", "--yes"]).error ?? ""));
  const bogus = parseArgs(["--set", "under-attack", "--yes"]);
  check("a level outside Cloudflare's six → refused", /not a Cloudflare security_level/.test(bogus.error ?? ""), JSON.stringify(bogus));
  const noYes = parseArgs(["--set", "medium"]);
  check("--set without --yes → refused", /--yes/.test(noYes.error ?? ""), JSON.stringify(noYes));
  check("an unknown flag → refused", !!parseArgs(["--get", "--force"]).error);
  check("--set medium --yes → set medium", JSON.stringify(parseArgs(["--set", "medium", "--yes"])) === '{"mode":"set","level":"medium"}');
  check("--yes before --set is accepted", parseArgs(["--yes", "--set", "under_attack"]).level === "under_attack");
  check("the six levels, lowest first", LEVELS.join(",") === "off,essentially_off,low,medium,high,under_attack");
}

console.log("cf-security-level — the host guard");
{
  let threw = null;
  try { assertApiUrl("https://www.civitics.com/client/v4/zones"); } catch (e) { threw = e.message; }
  check("www.civitics.com → refused", /not https:\/\/api\.cloudflare\.com/.test(threw ?? ""), threw);
  threw = null;
  try { assertApiUrl("http://api.cloudflare.com/client/v4/zones"); } catch (e) { threw = e.message; }
  check("plain http to the right host → refused", !!threw);
  threw = null;
  try { assertApiUrl("https://api.cloudflare.com.evil.example/client/v4"); } catch (e) { threw = e.message; }
  check("a lookalike host → refused", !!threw);
  check("https://api.cloudflare.com → allowed", assertApiUrl(`${API}/zones`).hostname === "api.cloudflare.com");
}

console.log("cf-security-level — a refusal sends nothing");
{
  for (const argv of [["--set", "medium"], ["--set", "bogus", "--yes"], []]) {
    const s = stub();
    const r = await go(argv, s);
    check(`${JSON.stringify(argv)} → exit 1, 0 requests`, r.code === 1 && s.calls.length === 0, `code ${r.code}, calls ${s.calls.length}`);
  }
  const s = stub();
  const r = await go(["--get"], s, { apiBase: "https://civitics-civitics.vercel.app/client/v4" });
  check("a base off api.cloudflare.com → exit 1, 0 requests", r.code === 1 && s.calls.length === 0, `code ${r.code}, calls ${s.calls.length}`);
}

console.log("cf-security-level — --get");
{
  const s = stub();
  const r = await go(["--get"], s);
  check("exit 0", r.code === 0, r.err);
  check("two GETs: the zone by name, then the level", JSON.stringify(s.calls.map((c) => `${c.method} ${c.url}`)) === JSON.stringify([`GET ${API}/zones?name=civitics.com`, `GET ${LEVEL_URL}`]));
  check("bearer token on every request", s.calls.every((c) => c.auth === "Bearer tok-test"));
  check("prints value and modified_on", /value\s+under_attack/.test(r.out) && r.out.includes(`modified_on  ${SINCE}`), r.out);
}

console.log("cf-security-level — --probe");
{
  const s = stub({ level: "high" });
  const r = await go(["--probe"], s);
  const patch = s.calls.find((c) => c.method === "PATCH");
  check("exit 0 on 200 with modified_on unmoved", r.code === 0, `${r.code}\n${r.out}\n${r.err}`);
  check("PATCHes the level it just READ (high), not a constant", patch?.body === '{"value":"high"}', patch?.body);
  check("one PATCH, to the level URL", s.calls.filter((c) => c.method === "PATCH").length === 1 && patch.url === LEVEL_URL);
  check("reads EDIT and unmoved", /EDIT/.test(r.out) && /modified_on\s+unmoved/.test(r.out), r.out);
  check("the zone is unchanged", s.state.level === "high" && s.state.modified_on === SINCE);
}
{
  const s = stub({ patch: "readonly" });
  const r = await go(["--probe"], s);
  check("9109 → exit 2, READ-ONLY", r.code === 2 && /READ-ONLY/.test(r.out), `${r.code}\n${r.out}`);
  check("isReadOnlyError on code 9109", isReadOnlyError([{ code: 9109, message: "x" }]));
  check("isReadOnlyError on the wording alone", isReadOnlyError([{ code: 10000, message: "Unauthorized to access requested resource" }]));
  check("isReadOnlyError false on another error", !isReadOnlyError([{ code: 1003, message: "Invalid or missing zone id." }]));
}

console.log("cf-security-level — --set");
{
  const s = stub({ level: "under_attack" });
  const r = await go(["--set", "medium", "--yes"], s);
  check("exit 0 when it reads back medium", r.code === 0, `${r.code}\n${r.out}\n${r.err}`);
  check(
    "zone, GET, PATCH {value: medium}, GET read-back",
    JSON.stringify(s.calls.map((c) => `${c.method} ${c.url.replace(API, "")}${c.body ? ` ${c.body}` : ""}`)) ===
      JSON.stringify([
        "GET /zones?name=civitics.com",
        `GET /zones/${ZONE_ID}/settings/security_level`,
        `PATCH /zones/${ZONE_ID}/settings/security_level {"value":"medium"}`,
        `GET /zones/${ZONE_ID}/settings/security_level`,
      ]),
    JSON.stringify(s.calls.map((c) => c.method + " " + c.url)),
  );
  check("prints before and read back", /before\s+under_attack/.test(r.out) && /read back\s+medium/.test(r.out), r.out);
}
{
  const s = stub({ level: "medium" });
  const r = await go(["--set", "under_attack", "--yes"], s);
  check("the way back: medium → under_attack, exit 0", r.code === 0 && s.state.level === "under_attack", r.out);
}
{
  const s = stub({ level: "medium" });
  const r = await go(["--set", "medium", "--yes"], s);
  check("already at the level → no PATCH, exit 0", r.code === 0 && !s.calls.some((c) => c.method === "PATCH"), r.out);
}
{
  const s = stub({ patch: "readonly" });
  const r = await go(["--set", "medium", "--yes"], s);
  check("9109 on a write → exit 2, nothing changed", r.code === 2 && s.state.level === "under_attack" && /READ-ONLY/.test(r.out), r.out);
}
{
  const s = stub({ patch: "noop" });
  const r = await go(["--set", "medium", "--yes"], s);
  check("a write that does not read back → exit 3", r.code === 3, `${r.code}\n${r.out}\n${r.err}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
