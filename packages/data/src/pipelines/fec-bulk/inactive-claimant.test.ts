/**
 * FIX-1472 — the match index resolves a CAND_ID to whoever holds it, active or
 * not; the name pool stays active-only.
 *
 * WHY. `loadOfficials` used to read `is_active = true` only, so a former
 * member's row (cc-344 adopts ~181 FEC stubs as `tier = 'former'`,
 * `is_active = false`) was in neither id pass. `loadOfficialsByFecIds` still
 * counted it as the id's holder, so nothing re-minted it — and the weekly then
 * stopped refreshing its money and let the name fallback bind the id to
 * another active row, which `persistNewFecIds` wrote there as `fec_id`.
 *
 * Pure: an inactive row's stored ids resolve to it (pass 1, and pass 2 under
 * the role gate); it is never a name-match target, in either name pool; FIX-941
 * precedence is unchanged; a retired claim is still refused (FIX-955); the
 * surname pools are identical with and without inactive rows in the input.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): `loadOfficials` through local PostgREST, then
 * every authoritative id of cc-344's adopted rows resolves to its own row.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/inactive-claimant.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { Client } from "pg";
import { createAdminClientWith } from "@civitics/db";
import {
  authoritativeClaims,
  buildMatchIndex,
  countInactiveClaimantsIndexed,
  loadOfficials,
  matchRow,
  newMatchRefusalStats,
  perCycleNameFallback,
  type MatchIndex,
  type OfficialRecord,
  type WeBallRow,
} from "./index";
import { cloneDsn } from "../../__tests__/lib/clone-db";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function official(
  id: string,
  full_name: string,
  role_title: string,
  state: string,
  source_ids: Record<string, unknown>,
  extra: Partial<OfficialRecord> = {},
): OfficialRecord {
  const [first, ...rest] = full_name.split(" ");
  return {
    id, full_name, first_name: first ?? null, last_name: rest[rest.length - 1] ?? null,
    role_title, state, source_ids: source_ids as Record<string, string>, ...extra,
  };
}

function weball(candId: string, candName: string, candOfficeSt: string): WeBallRow {
  return {
    candId, candName, candOfficeSt,
    ttlReceipts: 0, ttlDisb: 0, cohCop: 0, candContrib: 0, candLoans: 0,
    otherLoans: 0, indivContrib: 0, polPtyContrib: 0, cvrdHarReceipts: 0,
  };
}

/** Builds the index with its console lines captured, so a test can read the FIX-941 collisions. */
function build(officials: OfficialRecord[]): { index: MatchIndex; lines: string[] } {
  const lines: string[] = [];
  const warn = console.warn, info = console.info;
  console.warn = (...a: unknown[]) => { lines.push(a.join(" ")); };
  console.info = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try {
    return { index: buildMatchIndex(officials), lines };
  } finally {
    console.warn = warn;
    console.info = info;
  }
}

// Sherrod Brown's stub as cc-344 adopts it: former, inactive, Senator, OH.
const BROWN_FORMER = official(
  "d758a091-fa36-47d4-b2b0-e264d41f1fc2", "Sherrod Brown", "Senator", "OH",
  { fec_candidate_id: "S6OH00163", congress_gov: "B000944" },
  { tier: "former", is_active: false },
);
const SHONTEL = official(
  "f29bbd4e-944f-4840-adbd-16a4706a3c02", "Shontel Brown", "Representative", "OH",
  { fec_candidate_id: "H2OH11169", congress_gov: "B001313" },
  { tier: "elected", is_active: true },
);
// A former House member who moved to the Senate and left: current + prior ids.
const FORMER_TWO_IDS = official(
  "0000a001-0000-4000-8000-000000000001", "Kyrsten Sinema", "Senator", "AZ",
  { fec_candidate_id: "S8AZ00197", prior_fec_candidate_ids: ["H2AZ09019"] },
  { tier: "former", is_active: false },
);
// An inactive row whose only id is the weball-derived fec_id.
const FORMER_FEC_ID = official(
  "0000a001-0000-4000-8000-000000000002", "Zed Testmember", "Representative", "TX",
  { fec_id: "H0TX07999" },
  { tier: "former", is_active: false },
);

// ---------------------------------------------------------------------------
// M1 — the id passes see every claimant
// ---------------------------------------------------------------------------

test("FIX-1472 an inactive former row's fec_candidate_id and prior ids resolve to it", () => {
  const { index } = build([BROWN_FORMER, FORMER_TWO_IDS]);
  assert.equal(index.byFecId.get("S6OH00163"), BROWN_FORMER.id);
  assert.equal(index.byFecId.get("S8AZ00197"), FORMER_TWO_IDS.id, "current-office id");
  assert.equal(index.byFecId.get("H2AZ09019"), FORMER_TWO_IDS.id, "prior-office id");
});

test("FIX-1472 an inactive row's role-gated fec_id resolves to it; a mismatched prefix still does not", () => {
  const offPrefix = official(
    "0000a001-0000-4000-8000-000000000003", "Yan Testmember", "Senator", "TX",
    { fec_id: "H0TX08999" },
    { tier: "former", is_active: false },
  );
  const { index } = build([FORMER_FEC_ID, offPrefix]);
  assert.equal(index.byFecId.get("H0TX07999"), FORMER_FEC_ID.id);
  assert.equal(index.byFecId.has("H0TX08999"), false, "pass 2's role gate is unchanged");
});

test("FIX-1472 a weball row carrying an inactive row's id matches it by id", () => {
  const { index } = build([SHONTEL, BROWN_FORMER]);
  const stats = newMatchRefusalStats();
  assert.deepEqual(
    matchRow(weball("S6OH00163", "BROWN, SHERROD", "OH"), index, stats),
    { officialId: BROWN_FORMER.id, fecId: "S6OH00163", byFecId: true },
  );
  assert.deepEqual(stats, newMatchRefusalStats(), "the name fallback is never reached");
});

// ---------------------------------------------------------------------------
// M2 — the name pools stay active-only
// ---------------------------------------------------------------------------

test("FIX-1472 an inactive row is not in byLastName and never name-matches", () => {
  const { index } = build([SHONTEL, BROWN_FORMER]);
  const pool = index.byLastName.get("BROWN") ?? [];
  assert.deepEqual(pool.map((o) => o.id), [SHONTEL.id]);
  // Same surname, first name and state, a CAND_ID nobody holds: no target.
  const stats = newMatchRefusalStats();
  assert.equal(matchRow(weball("S0OH99999", "BROWN, SHERROD", "OH"), index, stats), null);
  assert.equal(stats.noFirstNameAgreement, 1);
});

test("FIX-1472 an inactive id-less row is not a per-cycle name-fallback candidate", () => {
  // The loader never reads one (it needs a claim to be loaded while inactive),
  // but the rule is the pool's, not the loader's.
  const idless = official(
    "0000a001-0000-4000-8000-000000000004", "Gary Peters", "Senator", "MI", {},
    { tier: "former", is_active: false },
  );
  const bound = perCycleNameFallback([idless], [weball("S4MI00355", "PETERS, GARY", "MI")], build([]).index);
  assert.deepEqual(bound, []);
  const active = { ...idless, is_active: true };
  assert.deepEqual(
    perCycleNameFallback([active], [weball("S4MI00355", "PETERS, GARY", "MI")], build([]).index),
    [{ officialId: active.id, fecId: "S4MI00355" }],
    "the control: the same row, active, is a candidate",
  );
});

test("FIX-1472 the surname pools and refusal counts are identical with and without inactive rows", () => {
  const actives = [
    SHONTEL,
    official("0000b001-0000-4000-8000-000000000001", "Marcia Brown", "Candidate for Representative", "OH", {}, { tier: "candidate", is_active: true }),
    official("0000b001-0000-4000-8000-000000000002", "Ted Cruz", "Senator", "TX", { fec_candidate_id: "S2TX00312" }),
    official("0000b001-0000-4000-8000-000000000003", "Joy Hollingsworth", "Council Member", "SEA", {}),
  ];
  const inactives = [BROWN_FORMER, FORMER_TWO_IDS, FORMER_FEC_ID];
  const a = build(actives).index;
  const b = build([...inactives.slice(0, 1), ...actives, ...inactives.slice(1)]).index;
  const pools = (i: MatchIndex) => JSON.stringify([...i.byLastName.entries()].map(([k, v]) => [k, v.map((o) => o.id)]).sort());
  assert.equal(pools(b), pools(a));

  const rows = [
    weball("S0OH99999", "BROWN, SHERROD", "OH"),
    weball("H0OH99998", "BROWN, MARCIA", "OH"),
    weball("H0AZ99997", "SINEMA, KYRSTEN", "AZ"),
    weball("H0TX99996", "TESTMEMBER, ZED", "TX"),
    weball("H0TX99995", "CRUZ, RAFAEL", "TX"),
  ];
  const run = (i: MatchIndex) => {
    const s = newMatchRefusalStats();
    const out = rows.map((r) => matchRow(r, i, s)?.officialId ?? null);
    return { out, s };
  };
  assert.deepEqual(run(b), run(a));
});

// ---------------------------------------------------------------------------
// M3 — FIX-941 precedence is the rule that exists
// ---------------------------------------------------------------------------

test("FIX-1472 an active elected row beats an inactive one on a shared key, either order, and the collision prints", () => {
  const elected = official(
    "0000c001-0000-4000-8000-000000000001", "Sherrod Brown", "Senator", "OH",
    { fec_candidate_id: "S6OH00163" }, { tier: "elected", is_active: true },
  );
  for (const order of [[BROWN_FORMER, elected], [elected, BROWN_FORMER]]) {
    const { index, lines } = build(order);
    assert.equal(index.byFecId.get("S6OH00163"), elected.id);
    assert.ok(
      lines.some((l) => l.includes("S6OH00163") && l.includes(`${BROWN_FORMER.id} (former, inactive)`)),
      "the collision is printed, and names the inactive row as inactive",
    );
  }
});

test("FIX-1472 two non-elected claimants keep the existing rule — the first holds it, the collision prints", () => {
  const stub = official(
    "0000c001-0000-4000-8000-000000000002", "Sherrod Brown", "Candidate for Senator", "OH",
    { fec_candidate_id: "S6OH00163" }, { tier: "candidate", is_active: true },
  );
  {
    const { index, lines } = build([BROWN_FORMER, stub]);
    assert.equal(index.byFecId.get("S6OH00163"), BROWN_FORMER.id);
    assert.ok(lines.some((l) => /S6OH00163: d758a091\S* \(former, inactive\) KEEPS the slot; 0000c001\S* \(candidate\) refused/.test(l)));
  }
  {
    const { index, lines } = build([stub, BROWN_FORMER]);
    assert.equal(index.byFecId.get("S6OH00163"), stub.id);
    assert.ok(lines.some((l) => /S6OH00163: 0000c001\S* \(candidate\) KEEPS the slot; d758a091\S* \(former, inactive\) refused/.test(l)));
  }
});

test("FIX-1472 pass 1 still outranks pass 2: an inactive row's fec_candidate_id beats an active row's fec_id", () => {
  // The clone's shape (cc-346 read 2): Seth Cohen's inactive cn row owns
  // H4IL09090; an active Jeff Cohen row carries it as a name-derived fec_id.
  const owner = official(
    "2fc9edde-3f52-4b3f-8aee-d4517fcccec4", "Seth Cohen", "Candidate for Representative", "IL",
    { fec_candidate_id: "H4IL09090" }, { tier: "candidate", is_active: false },
  );
  const second = official(
    "a23230f0-ddb8-4777-a9c5-5b7330e614eb", "Jeff Cohen", "Candidate for Representative", "IL",
    { fec_candidate_id: "H6IL09376", fec_id: "H4IL09090" }, { tier: "candidate", is_active: true },
  );
  assert.equal(build([second, owner]).index.byFecId.get("H4IL09090"), owner.id);
  assert.equal(build([owner, second]).index.byFecId.get("H4IL09090"), owner.id);
});

// ---------------------------------------------------------------------------
// FIX-955 — a retired claim is still refused
// ---------------------------------------------------------------------------

test("FIX-1472 a retired claim on an inactive row is still refused", () => {
  const retired = official(
    "0000d001-0000-4000-8000-000000000001", "Steny Hoyer", "Representative", "MD",
    { fec_candidate_id: "H2MD05155", merged_fec_candidate_ids: ["H2MD05155"], fec_id: "H2MD05155" },
    { tier: "former", is_active: false },
  );
  const { index } = build([retired]);
  assert.equal(index.byFecId.has("H2MD05155"), false);
  assert.equal(matchRow(weball("H2MD05155", "HOYER, STENY", "MD"), index), null);
});

// ---------------------------------------------------------------------------
// M7 — the run says what it did
// ---------------------------------------------------------------------------

test("FIX-1472 countInactiveClaimantsIndexed counts inactive rows holding a slot, not ones refused one", () => {
  const elected = official(
    "0000e001-0000-4000-8000-000000000001", "Zed Testmember", "Representative", "TX",
    { fec_candidate_id: "H0TX07999" }, { tier: "elected", is_active: true },
  );
  const officials = [BROWN_FORMER, FORMER_TWO_IDS, FORMER_FEC_ID, elected, SHONTEL];
  const { index } = build(officials);
  // FORMER_FEC_ID lost H0TX07999 to the elected row; the other two hold theirs.
  assert.equal(countInactiveClaimantsIndexed(officials, index.byFecId), 2);
  assert.equal(countInactiveClaimantsIndexed([SHONTEL], build([SHONTEL]).index.byFecId), 0);
});

// ---------------------------------------------------------------------------
// Clone — the real loader, the rehearsal's adopted rows
// ---------------------------------------------------------------------------

const LOCAL_DSN = cloneDsn();

/** The worktree root's `.env.local`, refused unless it names local Docker. */
function localRest(): { url: string; key: string } | string {
  const file = path.join(__dirname, "..", "..", "..", "..", "..", ".env.local");
  if (!fs.existsSync(file)) return `no ${file}`;
  const env = new Map<string, string>();
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env.set(m[1]!, m[2]!.replace(/^["']|["']$/g, ""));
  }
  const url = env.get("NEXT_PUBLIC_SUPABASE_URL") ?? "";
  const key = env.get("SUPABASE_SECRET_KEY") ?? "";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):54321\/?$/.test(url)) return `.env.local names ${url || "no URL"}, not local Docker`;
  if (!key) return "no SUPABASE_SECRET_KEY in .env.local";
  return { url, key };
}

test("clone: every authoritative id of cc-344's adopted rows resolves to its own row", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const rest = localRest();
  if (typeof rest === "string") { t.skip(rest); return; }

  const pg = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await pg.connect();
  let adopted: Array<{ id: string; source_ids: Record<string, string> }>;
  try {
    adopted = (await pg.query<{ id: string; source_ids: Record<string, string> }>(
      `SELECT id::text, source_ids FROM public.officials
        WHERE metadata ? 'former_member_promotion' AND tier = 'former' AND NOT is_active
          AND source_ids->>'fec_candidate_id' IS NOT NULL`,
    )).rows;
  } finally {
    await pg.end();
  }
  if (adopted.length === 0) { t.skip("the clone holds no cc-344 adopted rows"); return; }

  const officials = await loadOfficials(createAdminClientWith(rest.url, rest.key));
  const { index } = build(officials);
  const wrong: string[] = [];
  for (const r of adopted) {
    for (const k of authoritativeClaims({ source_ids: r.source_ids })) {
      const h = index.byFecId.get(k);
      if (h !== r.id) wrong.push(`${k}: ${r.id} → ${h ?? "missing"}`);
    }
  }
  assert.deepEqual(wrong, [], `${wrong.length} of the adopted rows' ids do not resolve to their own row`);
  assert.ok(countInactiveClaimantsIndexed(officials, index.byFecId) >= adopted.length);

  // M2 on real data: the pools are the active-only pools, byte for byte.
  const activeOnly = build(officials.filter((o) => o.is_active !== false)).index;
  const pools = (i: MatchIndex) => JSON.stringify([...i.byLastName.entries()].map(([k, v]) => [k, v.map((o) => o.id)]).sort());
  assert.equal(pools(index), pools(activeOnly));
});
