/**
 * FIX-948 (cc-367 Item 1) — the one Senate key: a `<member>` by LIS id, the name
 * map only where the file carries no id or the run has no key. Pure, but for
 * `loadSenateKey` with a fake fetch; no database, no network.
 *
 * The roll is `lis-senate-119-1-00372-whole.xml` (July 1 2025, 100 members:
 * Lindsey Graham S293, Ben Ray Luján S409, Markwayne Mullin S419). The July
 * 2026 roll is the same file with Graham's seat given to Darline Graham (S441,
 * appointed 2026-07-14) and the date moved: the Senate's shape, one member
 * changed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SENATE_KEY_TIMEOUT_MS,
  SITTING_RESOLVED_FLOOR,
  lisKeyFromMap,
  loadSenateKey,
  nameRun,
  newSenateTally,
  resolveSenateMember,
  senateKeyLine,
  senateKeyMetadata,
  type LisKey,
  type SenateKeyFeeds,
} from "./senate-key";
import { senateFileMembers } from "./votes-reread";
import { senateMemberFields, senateMemberList, parseSenateRoll } from "./votes";
import { HELD, PAIRS, REFS, feedMember, feedsFromPairs, fixture, officialOf, officialsFromPairs } from "./senate-casts-testkit";
import { buildBioguideMap } from "./votes-maps";

const WHOLE_119 = fixture("lis-senate-119-1-00372-whole.xml");

const LINDSEY = { id: "dd6e334e-ef46-4f39-b2d9-3df5a85094d2", bioguide: "G000359", lis: "S293" };
const DARLINE = { id: "842f162f-0563-46fd-9701-aa4c39b72f2c", bioguide: "G000608", lis: "S441" };
const LUJAN = { bioguide: "L000570", lis: "S409" };
const MULLIN = { bioguide: HELD.Mullin, lis: "S419" };

/** The feeds of 12-04 in small: the fixture pairs (Lindsey Graham historical), Darline Graham sitting. */
function feeds(): { current: ReturnType<typeof feedsFromPairs>["current"]; historical: ReturnType<typeof feedsFromPairs>["historical"] } {
  const f = feedsFromPairs();
  f.current.push(feedMember(DARLINE.bioguide, DARLINE.lis, "Darline Graham"));
  return f;
}

/** Both Graham rows present, each on its own bioguide; the held six have no row. */
function key(): LisKey {
  const rows = officialsFromPairs().map((r) =>
    r.source_ids?.["congress_gov"] === LINDSEY.bioguide ? { ...r, id: LINDSEY.id } : r,
  );
  rows.push({ id: DARLINE.id, source_ids: { congress_gov: DARLINE.bioguide } });
  const built = buildBioguideMap(rows);
  const f = feeds();
  return lisKeyFromMap(f.current, f.historical, built.map, built.collisions.length, REFS);
}

/** The name map as the nightly built it: today's sitting senators (Darline Graham holds graham:SC). */
const NAME_TODAY = new Map([["graham:SC", DARLINE.id], ["mullin:OK", "official-name-map-mullin"]]);
/** The name map of July 2026, before Lindsey Graham's row went `former` (the clone's 23 rows). */
const NAME_JULY_2026 = new Map([["graham:SC", LINDSEY.id]]);

/** The July 2026 roll: Graham's seat is Darline Graham's (S441). */
function july2026Roll(): string {
  const out = WHOLE_119
    .replace(/<vote_date>[^<]*<\/vote_date>/, "<vote_date>July 15, 2026,  02:30 PM</vote_date>")
    .replace("<first_name>Lindsey</first_name>", "<first_name>Darline</first_name>")
    .replace("<lis_member_id>S293</lis_member_id>", "<lis_member_id>S441</lis_member_id>");
  assert.ok(out.includes("S441") && !out.includes("S293"), "the fixture's Graham member is where this test expects");
  return out;
}

const grahamOf = (members: ReturnType<typeof senateFileMembers>) => {
  const g = members!.filter((m) => m.key.endsWith("graham:SC"));
  assert.equal(g.length, 1, "one Graham member on the roll");
  return g[0]!;
};

test("a 2025 roll naming S293 resolves to Lindsey Graham's row with both Graham rows present", () => {
  const k = key();
  assert.equal(k.bioguideToOfficial.get(LINDSEY.bioguide), LINDSEY.id);
  assert.equal(k.bioguideToOfficial.get(DARLINE.bioguide), DARLINE.id);
  const g = grahamOf(senateFileMembers(WHOLE_119, NAME_TODAY, k));
  assert.equal(g.officialId, LINDSEY.id);
  assert.equal(g.key, "S293/graham:SC");
});

test("today's behaviour, pinned as the case FIX-1486 is: the name map alone gives the 2025 roll's Graham to Darline Graham", () => {
  const g = grahamOf(senateFileMembers(WHOLE_119, NAME_TODAY));
  assert.equal(g.officialId, DARLINE.id, "the 32 rows of 2026-11-14");
  assert.equal(g.key, "graham:SC");
});

test("a July 2026 roll naming S441 resolves to Darline Graham's row; the July name map gave it to Lindsey Graham's", () => {
  const body = july2026Roll();
  assert.equal(grahamOf(senateFileMembers(body, NAME_JULY_2026, key())).officialId, DARLINE.id);
  assert.equal(grahamOf(senateFileMembers(body, NAME_JULY_2026)).officialId, LINDSEY.id, "the clone's 23 rows");
});

test("a member whose id has no row is unresolved and never tried by name", () => {
  const members = senateFileMembers(WHOLE_119, NAME_TODAY, key())!;
  const mullin = members.find((m) => m.key.startsWith(`${MULLIN.lis}/`))!;
  assert.equal(mullin.officialId, null, "mullin:OK is in the name map, and is not read");
  assert.equal(mullin.key, "S419/mullin:OK");
  const r = resolveSenateMember({ lisMemberId: MULLIN.lis, lastName: "Mullin", state: "OK" }, key(), NAME_TODAY);
  assert.deepEqual(r, { officialId: null, path: "lis", why: "no_row", bioguide: MULLIN.bioguide, nameKey: null });
  const ghost = resolveSenateMember({ lisMemberId: "S999", lastName: "Graham", state: "SC" }, key(), NAME_TODAY);
  assert.deepEqual([ghost.officialId, ghost.why], [null, "lis_not_in_feeds"]);
});

test("a member with no lis_member_id takes the name map", () => {
  const body = WHOLE_119.replace("<lis_member_id>S293</lis_member_id>", "");
  const g = grahamOf(senateFileMembers(body, NAME_TODAY, key()));
  assert.equal(g.officialId, DARLINE.id, "the name map's holder, as before");
  assert.equal(g.key, "graham:SC");
  const r = resolveSenateMember({ lisMemberId: null, lastName: "Graham", state: "SC" }, key(), NAME_TODAY);
  assert.deepEqual([r.path, r.officialId], ["name_no_lis", DARLINE.id]);
  const miss = resolveSenateMember({ lisMemberId: null, lastName: "Nobody", state: "SC" }, key(), NAME_TODAY);
  assert.deepEqual([miss.path, miss.officialId, miss.why], ["name_no_lis", null, "name_miss"]);
});

const fakeFeeds = (): SenateKeyFeeds => {
  const f = feeds();
  return {
    current: { listings: f.current, ref: { ...REFS.current, etag: null } },
    historical: { listings: f.historical, ref: { ...REFS.historical, etag: null } },
  };
};
const bioguide = () => {
  const k = key();
  return { map: k.bioguideToOfficial, collisions: 0 };
};

test("a run whose key cannot be built takes the name map whole and says so: a failed GET", async () => {
  const run = await loadSenateKey(bioguide(), { loadFeeds: async () => { throw new Error("Failed to fetch legislators-historical.json: 503 Service Unavailable"); } });
  assert.equal(run.mode, "name");
  assert.equal(run.key, null);
  assert.match(run.reason!, /^feeds: Failed to fetch .* 503/);
  const g = grahamOf(senateFileMembers(WHOLE_119, NAME_TODAY, run.key));
  assert.equal(g.officialId, DARLINE.id);
  assert.equal(resolveSenateMember({ lisMemberId: "S293", lastName: "Graham", state: "SC" }, run.key, NAME_TODAY).path, "name_run");
  const meta = senateKeyMetadata(newSenateTally(run));
  assert.equal(meta["senate_key"], "name");
  assert.match(String(meta["senate_key_reason"]), /503/);
  assert.match(senateKeyLine(run), /Senate key name — the run resolves every Senate member by lastname:STATE: feeds: /);
});

test("a run whose key cannot be built: a hung GET costs the bound, never the run", async () => {
  const hung = (signal: AbortSignal) => new Promise<SenateKeyFeeds>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });
  const t0 = Date.now();
  // AbortSignal.timeout's timer is unref'd; a real GET's socket holds the loop,
  // the fake does not, so a ref'd timer stands in for it (Node 20 cancels a
  // test whose loop empties while a promise is pending).
  const socket = setInterval(() => undefined, 10);
  const run = await loadSenateKey(bioguide(), { loadFeeds: hung, timeoutMs: 50 }).finally(() => clearInterval(socket));
  assert.ok(Date.now() - t0 < 5_000);
  assert.equal(run.mode, "name");
  assert.match(run.reason!, /^feeds: no answer in 0.05 s/);
  assert.equal(SENATE_KEY_TIMEOUT_MS, 60_000);
});

test(`a run whose key cannot be built: fewer than ${SITTING_RESOLVED_FLOOR} sitting senators resolve`, async () => {
  const thin = { map: new Map([...bioguide().map].slice(0, 20)), collisions: 0 };
  const run = await loadSenateKey(thin, { loadFeeds: async () => fakeFeeds() });
  assert.equal(run.mode, "name");
  assert.equal(run.key, null);
  assert.ok(run.built, "the key as built is kept for its counts");
  assert.match(run.reason!, new RegExp(`sitting senators resolve .* \\(floor ${SITTING_RESOLVED_FLOOR}\\)$`));
});

test("the key builds from the feeds and the bioguide map the caller holds: mode lis", async () => {
  const run = await loadSenateKey(bioguide(), { loadFeeds: async () => fakeFeeds() });
  assert.equal(run.mode, "lis");
  assert.equal(run.reason, null);
  assert.equal(run.key!.sittingResolved, run.key!.sitting);
  assert.equal(nameRun("x").mode, "name");
});

test("a former senator's cast on a sitting-Congress roll resolves to his former row", () => {
  // senate-119-1-00372: the 119th is the sitting Congress; Lindsey Graham is in the historical feed.
  const k = key();
  const f = feeds();
  assert.ok(f.historical.some((m) => m.lis === LINDSEY.lis) && !f.current.some((m) => m.lis === LINDSEY.lis));
  const r = resolveSenateMember({ lisMemberId: LINDSEY.lis, lastName: "Graham", state: "SC" }, k, new Map());
  assert.deepEqual(r, { officialId: LINDSEY.id, path: "lis", why: null, bioguide: LINDSEY.bioguide, nameKey: null });
});

test("Luján resolves with no diacritic rule in the path", () => {
  const root = parseSenateRoll(WHOLE_119)!;
  const m = senateMemberList(root).map(senateMemberFields).find((x) => x.lisMemberId === LUJAN.lis)!;
  assert.equal(m.lastName, "Lujan", "the file prints ASCII");
  const r = resolveSenateMember(m, key(), new Map());
  assert.deepEqual([r.officialId, r.path, r.nameKey], [officialOf(LUJAN.bioguide), "lis", null]);
  assert.equal(PAIRS[LUJAN.lis]!.bioguide, LUJAN.bioguide);
});

test("the whole roll by key: 100 members, every one resolved but the held Mullin; the tally names him by LIS id", () => {
  const run = { key: key(), mode: "lis" as const, reason: null, built: key(), ms: 7 };
  const tally = newSenateTally(run);
  const members = senateFileMembers(WHOLE_119, NAME_TODAY, run.key, tally)!;
  assert.equal(members.length, 100);
  assert.deepEqual(members.filter((m) => !m.officialId).map((m) => m.key), ["S419/mullin:OK"]);
  assert.deepEqual(tally.resolved, { lis: 99, name_no_lis: 0, name_run: 0 });
  const meta = senateKeyMetadata(tally);
  assert.equal(meta["senate_key"], "lis");
  assert.deepEqual(meta["senate_unresolved"], [{ member: "S419/mullin:OK", why: "no_row", rolls: 1 }]);
  assert.deepEqual(meta["senate_sitting"], { sitting: run.key.sitting, resolved: run.key.sittingResolved, missing: [] });
});
