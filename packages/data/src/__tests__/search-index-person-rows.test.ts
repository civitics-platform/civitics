/**
 * FIX-1488 (cc-386, pushed by cc-391) — one search result a person.
 *
 * Two migrations, each its own transaction. File 1
 * (20261210001000_fix1488_1_person_search_columns.sql) adds
 * entity_search_index.alt_names and .also_records under lock_timeout 5s. File 2
 * (20261210002000_fix1488_2_person_search_rows.sql, cc-386's held file moved)
 * creates the alt_names trigram index under lock_timeout 5s, then
 * public.person_search_rows() and a switch
 * (pipeline_state 'search_index_person_rows' = {"enabled": true}) under which
 * rebuild_entity_search_index writes one row a person; get_browse_page and
 * get_browse_facets also match alt_names, and get_sitemap_official_ids lists a
 * person's page row in place of its other records.
 *
 * person_search_rows() is the SQL mirror of apps/civitics/src/lib/person-records.ts:
 * G3 orderRecords, recordName, G8 personHeader / headerRecord, G1 personFromRow's
 * "the page row is among the person's own records". The clone case below plants
 * person-records.test.ts's G3 and G8 cases (Hageman, Vance, the term_start and
 * cycle ties, the Former header) as rows and reads the function. A change to
 * either rule changes both files.
 *
 * Text (always):
 *   - file 2's rebuild body is 20261201001000's plus FIX-1488's lines, as a
 *     line multiset: nothing removed, the added lines listed here;
 *   - file 2's page / facets / sitemap bodies are the revert file's plus D7 /
 *     D8's lines only; the revert's rebuild body is 20261201001000's verbatim;
 *   - each body's md5 is the pin its file names (old in the revert, new in
 *     file 2);
 *   - file 1 holds the lock_timeout pair, the ALTER, the two comments and its
 *     read-back, and nothing else; in file 2 the index is created inside a
 *     lock_timeout pair, after its column guard and before any function;
 *   - no file writes a row or carries BEGIN / COMMIT; the read files are one
 *     read-only statement each.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK: file 1 and file 2
 * applied, the planted people read through person_search_rows(). Since cc-400
 * the live rebuild body is FIX-1496's (fd45f82f…), which file 2's guard
 * refuses, so each clone case first runs scripts/fix1496-revert-search-index-state.sql
 * (its guard admits either body) to put file 2's body back inside the same
 * rolled-back transaction.
 * Heavy (and CIVITICS_DB_HEAVY_TESTS=1), the same rolled-back transaction: the
 * switch off, a full rebuild, and nothing in the officials block's output names
 * a person — every planted record is its own row, as today, and no row carries
 * alt_names or also_records. (A full rebuild is ~50–190 s on the clone, so it
 * sits behind the heavy gate with donor-party-full-rebuild.test.ts's.)
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/search-index-person-rows.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { body, read } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const FILE1 = path.join(REPO, "supabase", "migrations", "20261210001000_fix1488_1_person_search_columns.sql");
const FILE2 = path.join(REPO, "supabase", "migrations", "20261210002000_fix1488_2_person_search_rows.sql");
const REVERT = path.join(REPO, "scripts", "fix1488-revert-person-search-rows.sql");
const READ = path.join(REPO, "scripts", "fix1488-read-person-search-rows.sql");
const READ_PREMISES = path.join(REPO, "scripts", "fix1488-read-push-premises.sql");
const MIGRATION_1478 = path.join(REPO, "supabase", "migrations", "20261201001000_fix1478_search_index_keeps_former_members.sql");
/** cc-504: FIX-1558's revert puts FIX-1496's rebuild body back, so FIX-1496's revert admits the clone. */
const REVERT_1558 = path.join(REPO, "scripts", "fix1558-revert-search-level.sql");
/** cc-400: FIX-1496's revert puts file 2's rebuild body back, so file 2's guard admits the clone. */
const REVERT_1496 = path.join(REPO, "scripts", "fix1496-revert-search-index-state.sql");
const LOCAL_DSN = cloneDsn();

const SIG = {
  rebuild: "CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index(",
  page: "CREATE OR REPLACE FUNCTION public.get_browse_page(",
  facets: "CREATE OR REPLACE FUNCTION public.get_browse_facets(",
  sitemap: "CREATE OR REPLACE FUNCTION public.get_sitemap_official_ids(",
  person: "CREATE OR REPLACE FUNCTION public.person_search_rows(",
} as const;
const OLD_MD5 = {
  rebuild: "7fde9dce2b72ab79e8027f567068a020",
  page: "f89fd21a3486735eadf54fd788058e5e",
  facets: "51e558e167bada044bcf3f6e94557ae1",
  sitemap: "fc12d03ca91f5660c3ec4ea65a5b6107",
};
const NEW_MD5 = {
  rebuild: "57b6eef51b93ae08f4d5d71e83797d27",
  page: "6320e49367ba2974002972a40f5c3eb4",
  facets: "1030417516c32da9fd6b603bf670cce9",
  sitemap: "e82d829396e65e25afc3ed514010cf7e",
  person: "ff84f2122b4b6d7a6b55b62e61eb0430",
};

const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

/** Lines of `b` not in `a` and of `a` not in `b`, as multisets. */
function lineDiff(a: string, b: string): { removed: string[]; added: string[] } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const ca = count(a), cb = count(b);
  const removed: string[] = [], added: string[] = [];
  for (const [l, n] of ca) for (let i = 0; i < n - (cb.get(l) ?? 0); i++) removed.push(l);
  for (const [l, n] of cb) for (let i = 0; i < n - (ca.get(l) ?? 0); i++) added.push(l);
  return { removed, added };
}
const code = (ls: string[]) => ls.filter((l) => l.trim() !== "" && !l.trimStart().startsWith("--"));

// ─── text ───────────────────────────────────────────────────────────────────

test("file 2's rebuild body is 20261201001000's plus FIX-1488's lines only", () => {
  const { removed, added } = lineDiff(body(read(MIGRATION_1478), SIG.rebuild), body(read(FILE2), SIG.rebuild));
  assert.deepEqual(removed, [], "no line of the live body moves (D1: off is today, byte for byte)");
  assert.deepEqual(code(added), [
    "  v_person_rows boolean;",
    "  END IF;",
    "  END IF;",
    "  v_person_rows := COALESCE((SELECT ps.value = '{\"enabled\": true}'::jsonb",
    "                               FROM public.pipeline_state ps",
    "                              WHERE ps.key = 'search_index_person_rows'), false);",
    "  CREATE TEMP TABLE _person_rec (official_id uuid PRIMARY KEY) ON COMMIT DROP;",
    "  IF v_person_rows THEN",
    "  IF v_person_rows THEN",
    "    CREATE TEMP TABLE _person ON COMMIT DROP AS",
    "      SELECT * FROM public.person_search_rows();",
    "    INSERT INTO _person_rec (official_id)",
    "      SELECT unnest(ps.record_ids) FROM _person ps;",
    "    ANALYZE _person_rec;",
    "    AND NOT EXISTS (SELECT 1 FROM _person_rec pr WHERE pr.official_id = o.id)",
    "    INSERT INTO public.entity_search_index (",
    "      kind, entity_id, display_name, secondary_label, photo_url, search_tsv, is_synthetic,",
    "      jurisdiction_level, state, party, chamber, status, committee_ids,",
    "      amount_cents, amount_label, connection_count, activity_at, primary_source, refreshed_at,",
    "      alt_names, also_records)",
    "    SELECT",
    "      'official', o.id, o.full_name,",
    "      ps.secondary_label,",
    "      o.photo_url,",
    "      to_tsvector('english', coalesce(o.full_name,'') || ' ' || coalesce(o.role_title,'')",
    "                             || ' ' || coalesce(ps.alt_names,'')),",
    "      coalesce(o.is_synthetic, false),",
    "      CASE lower(coalesce(j.type::text, oj.type::text))",
    "        WHEN 'country' THEN 'federal'",
    "        WHEN 'state'   THEN 'state'",
    "        WHEN 'county'  THEN 'local' WHEN 'city' THEN 'local'",
    "        WHEN 'district' THEN 'local' WHEN 'precinct' THEN 'local' WHEN 'other' THEN 'local'",
    "        ELSE NULL",
    "      END,",
    "      h.metadata->>'state',",
    "      o.party::text,",
    "      CASE WHEN ps.former THEN NULL",
    "           WHEN NOT h.is_active THEN NULL",
    "           WHEN h.role_title = 'Senator' THEN 'senate'",
    "           WHEN h.role_title ILIKE 'Representative%' THEN 'house' ELSE NULL END,",
    "      ps.status,",
    "      oc.committee_ids,",
    "      COALESCE(odt.total_cents, 0),",
    "      CASE WHEN odt.total_cents IS NOT NULL THEN 'received' ELSE NULL END,",
    "      coalesce(cn.c, 0),",
    "      CASE WHEN ps.status = 'active' THEN o.updated_at ELSE NULL END,",
    "      CASE WHEN o.source_ids ? 'congress_gov' OR o.source_ids ? 'bioguide_id' THEN 'congress.gov'",
    "           WHEN o.source_ids ? 'openstates' THEN 'openstates' ELSE NULL END,",
    "      now(),",
    "      ps.alt_names,",
    "      ps.also_records",
    "    FROM _person ps",
    "    JOIN public.officials o              ON o.id = ps.page_official_id",
    "    JOIN public.officials h              ON h.id = ps.header_official_id",
    "    LEFT JOIN public.governing_bodies gb ON gb.id = h.governing_body_id",
    "    LEFT JOIN public.jurisdictions j     ON j.id = gb.jurisdiction_id",
    "    LEFT JOIN public.jurisdictions oj    ON oj.id = h.jurisdiction_id",
    "    LEFT JOIN _conn cn                   ON cn.entity_id = o.id",
    "    LEFT JOIN _off_committees oc         ON oc.official_id = o.id",
    "    LEFT JOIN public.official_donor_totals odt ON odt.official_id = o.id",
    "    WHERE ps.qualifies;",
  ]);
});

test("file 2's page / facets / sitemap bodies are the revert's plus D7 / D8's lines; the revert's rebuild is 20261201001000's", () => {
  const held = read(FILE2), revert = read(REVERT);
  assert.equal(body(revert, SIG.rebuild), body(read(MIGRATION_1478), SIG.rebuild));
  assert.deepEqual(lineDiff(body(revert, SIG.page), body(held, SIG.page)), {
    removed: [
      "        AND ($5 IS NULL OR $5 = '' OR e.display_name ILIKE '%%' || $5 || '%%')",
      "    ) AS row_json",
    ],
    added: [
      "        AND ($5 IS NULL OR $5 = '' OR e.display_name ILIKE '%%' || $5 || '%%'",
      "             OR e.alt_names ILIKE '%%' || $5 || '%%')  -- FIX-1488: a person's other records' names",
      "    ) || CASE WHEN p.also_records IS NULL THEN '{}'::jsonb  -- FIX-1488: absent, not null, when unset",
      "              ELSE jsonb_build_object('also_records', p.also_records) END AS row_json",
    ],
  });
  assert.deepEqual(lineDiff(body(revert, SIG.facets), body(held, SIG.facets)), {
    removed: ["      AND (p_q IS NULL OR p_q = '' OR e.display_name ILIKE '%' || p_q || '%')"],
    added: [
      "      AND (p_q IS NULL OR p_q = '' OR e.display_name ILIKE '%' || p_q || '%'",
      "           OR e.alt_names ILIKE '%' || p_q || '%')  -- FIX-1488: a person's other records' names",
    ],
  });
  const s = lineDiff(body(revert, SIG.sitemap), body(held, SIG.sitemap));
  assert.deepEqual(s.removed, [
    "    SELECT official_id",
    "    FROM public.official_content_ids",
    "    ORDER BY official_id",
  ]);
  assert.deepEqual(code(s.added), [
    "    SELECT DISTINCT COALESCE(p.primary_official_id, c.official_id) AS official_id",
    "    FROM public.official_content_ids c",
    "    LEFT JOIN public.official_person_links l ON l.official_id = c.official_id",
    "    LEFT JOIN public.people p ON p.id = l.person_id",
    "    ORDER BY 1",
  ]);
});

test("each body's md5 is its file's pin; the guards and read-backs name them", () => {
  const held = read(FILE2), revert = read(REVERT);
  for (const k of ["rebuild", "page", "facets", "sitemap"] as const) {
    assert.equal(md5(body(revert, SIG[k])), OLD_MD5[k], `revert ${k}`);
    assert.equal(md5(body(held, SIG[k])), NEW_MD5[k], `file 2 ${k}`);
    for (const f of [held, revert]) {
      assert.ok(f.includes(OLD_MD5[k]) && f.includes(NEW_MD5[k]), `${k}: both pins named in each file`);
    }
  }
  assert.equal(md5(body(held, SIG.person)), NEW_MD5.person);
  assert.match(revert, /DROP FUNCTION IF EXISTS public\.person_search_rows\(\);/);
});

test("person_search_rows: STABLE, search_path pinned, EXECUTE revoked from PUBLIC, anon and authenticated", () => {
  const held = read(FILE2);
  const i = held.indexOf(SIG.person);
  const head = held.slice(i, held.indexOf("AS $function$", i));
  assert.match(head, /\n LANGUAGE sql\n STABLE\n SET search_path TO 'public', 'extensions'\n/);
  assert.doesNotMatch(head, /SECURITY DEFINER/);
  assert.match(held, /REVOKE ALL ON FUNCTION public\.person_search_rows\(\) FROM PUBLIC, anon, authenticated;/);
});

test("no file writes a row or carries BEGIN / COMMIT; each read file is one read-only statement", () => {
  // Outside the routine bodies (the rebuild's own INSERTs and its stamp are
  // its job), with comments and string literals left out: the guards, the
  // DDL, the grants and the read-backs only. So no file writes the switch key
  // (D1) or any other row.
  const outside = (sql: string) => sql
    .replace(/AS \$function\$[\s\S]*?\$function\$/g, "")
    .replace(/--[^\n]*/g, "")
    .replace(/'[^']*'/g, "''");
  for (const f of [FILE1, FILE2, REVERT]) {
    const rest = outside(read(f));
    assert.doesNotMatch(rest, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i, f);
    assert.doesNotMatch(rest, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, f);
  }
  for (const f of [READ, READ_PREMISES]) {
    const r = read(f).replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "''");
    assert.equal(r.split(";").filter((s) => s.trim() !== "").length, 1, `${f}: one statement`);
    assert.doesNotMatch(r, /\b(INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP)\b/i, f);
    assert.doesNotMatch(r, /\b(person_search_rows|alt_names|also_records)\b/, `${f}: the new names only as strings: through to_jsonb(e) and the catalog, never called or selected`);
  }
});

/**
 * Top-level statements: dollar-quoted blocks collapsed to `$$…$$`, comments out,
 * string literals collapsed to `'…'`, whitespace normalised.
 */
function statements(sql: string): string[] {
  return sql
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "$$$$…$$$$")
    .replace(/--[^\n]*/g, "")
    .replace(/'(?:[^']|'')*'/g, "'…'")
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s !== "");
}

test("file 1 is the lock_timeout pair, the ALTER, the two comments and its read-back; file 2 creates the index in a lock_timeout pair before any function", () => {
  const f1 = read(FILE1), f2 = read(FILE2);
  assert.deepEqual(statements(f1), [
    "SET lock_timeout = '…'",
    "ALTER TABLE public.entity_search_index ADD COLUMN IF NOT EXISTS alt_names text, ADD COLUMN IF NOT EXISTS also_records text[]",
    "COMMENT ON COLUMN public.entity_search_index.alt_names IS '…'",
    "COMMENT ON COLUMN public.entity_search_index.also_records IS '…'",
    "RESET lock_timeout",
    "DO $$…$$",
  ]);
  assert.match(f1, /\nSET lock_timeout = '5s';\n/);
  assert.match(f1, /RAISE EXCEPTION '\[fix1488\] read-back failed/);
  assert.match(f1, /RAISE NOTICE '\[fix1488\] columns 2\/2/);

  const s2 = statements(f2);
  const at = (pred: (s: string) => boolean, what: string) => {
    const i = s2.findIndex(pred);
    assert.ok(i >= 0, `file 2: ${what} not found`);
    return i;
  };
  const index = at((s) => s.startsWith("CREATE INDEX IF NOT EXISTS entity_search_index_alt_names_trgm "), "the CREATE INDEX");
  const firstFn = at((s) => s.startsWith("CREATE OR REPLACE FUNCTION "), "a CREATE FUNCTION");
  assert.ok(index < firstFn, "the index is created before any function");
  assert.equal(s2[index - 1], "SET lock_timeout = '…'", "the index's lock_timeout SET is the statement before it");
  assert.equal(s2[index + 1], "RESET lock_timeout", "the RESET is the statement after it");
  assert.equal(s2[index - 2], "DO $$…$$", "the column guard runs before the SET");
  assert.equal(s2.filter((s) => s.startsWith("SET lock_timeout")).length, 1);
  assert.equal(s2.filter((s) => s === "RESET lock_timeout").length, 1);
  assert.equal(s2.filter((s) => /^ALTER TABLE\b/.test(s)).length, 0, "the columns are file 1's");
  assert.match(f2, /\nSET lock_timeout = '5s';\n\nCREATE INDEX IF NOT EXISTS entity_search_index_alt_names_trgm\n/);
  assert.match(f2, /RAISE EXCEPTION '\[fix1488\] file 1 first/);
});

// ─── clone ──────────────────────────────────────────────────────────────────

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    t.skip("local Docker DB unreachable");
    return null;
  }
}

/** Fixed ids: their text order is the order G3's tie-break reads. */
const id = (n: number) => `f1488000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const HAG = id(0x11), HAG_SEN = id(0x12), HAG_HOUSE = id(0x13);
const VANCE = id(0x21), VANCE_VP = id(0x22);
const A = id(0x3a), B = id(0x3b), C = id(0x3c), D = id(0x3d);
const P = id(0x41), X = id(0x42), Y = id(0x43);
const S = id(0x51), SC = id(0x52);
const Q = id(0x61), QS = id(0x62);
const Z = id(0x71), ZW = id(0x72);

interface Row {
  id: string; name: string; role: string; tier: "elected" | "candidate" | "former"; active: boolean;
  start?: string | null; cycle?: string | null; source?: Record<string, string>;
}
/** person-records.test.ts's shapes, with the SQL-only cases after them. */
const PEOPLE: { page: string; rows: Row[]; linkPage?: boolean }[] = [
  // G3 Hageman: held now, then candidacies newest cycle first. Names: one that
  // differs (alt_names), one that differs only by case and outer spaces (not).
  { page: HAG, rows: [
    { id: HAG_HOUSE, name: " harriet hageman ", role: "Candidate for Representative", tier: "candidate", active: true, cycle: "2024" },
    { id: HAG, name: "Harriet Hageman", role: "Representative", tier: "elected", active: true, start: "2023-01-03" },
    { id: HAG_SEN, name: "Hageman, Harriet", role: "Candidate for Senator", tier: "candidate", active: true, cycle: "2026" },
  ] },
  // G3 / G8 Vance: the vice presidency first; the header is not the page row.
  { page: VANCE, rows: [
    { id: VANCE, name: "J.D. Vance", role: "Senator", tier: "former", active: false, start: "2023-01-03", source: { congress_gov: "Z148821" } },
    { id: VANCE_VP, name: "J.D. Vance", role: "Vice President of the United States", tier: "elected", active: true, start: "2025-01-20" },
  ] },
  // G3: newest term_start first; a missing date last; ties to the id.
  { page: A, rows: [
    { id: C, name: "ZZTEST G3 C", role: "Representative", tier: "elected", active: true, start: null },
    { id: A, name: "ZZTEST G3 A", role: "Representative", tier: "elected", active: true, start: "2019-01-03" },
    { id: D, name: "ZZTEST G3 D", role: "Representative", tier: "elected", active: true, start: "2023-01-03" },
    { id: B, name: "ZZTEST G3 B", role: "Representative", tier: "elected", active: true, start: "2023-01-03" },
  ] },
  // G3: a candidacy with a cycle before one without.
  { page: P, rows: [
    { id: P, name: "ZZTEST G3 P", role: "Senator", tier: "elected", active: true, start: "2021-01-03" },
    { id: X, name: "ZZTEST G3 P", role: "Candidate for Senator", tier: "candidate", active: true, cycle: null },
    { id: Y, name: "ZZTEST G3 P", role: "Candidate for Senator", tier: "candidate", active: true, cycle: "2022" },
  ] },
  // G8: no record held now and an inactive page row → Former; a candidacy is
  // not an office held. The page row passes no WHERE (no bioguide); the live
  // candidacy qualifies the person (D5).
  { page: S, rows: [
    { id: S, name: "ZZTEST G8 S", role: "Senator", tier: "former", active: false, start: "2019-01-03" },
    { id: SC, name: "ZZTEST G8 S", role: "Candidate for Senator", tier: "candidate", active: true, cycle: "2026" },
  ] },
  // D5: a merge shell never qualifies a person.
  { page: Q, rows: [
    { id: Q, name: "ZZTEST D5 Q", role: "Representative", tier: "former", active: false, start: "2015-01-03" },
    { id: QS, name: "ZZTEST D5 Q", role: "Candidate for Representative", tier: "candidate", active: true, cycle: "2016", source: { merged_fec_candidate_id: "H0ZZ00000" } },
  ] },
  // G1: a page row that is not among the person's own links → no row.
  { page: Z, linkPage: false, rows: [
    { id: Z, name: "ZZTEST G1 Z", role: "Senator", tier: "elected", active: true, start: "2021-01-03" },
    { id: ZW, name: "ZZTEST G1 Z", role: "Candidate for Senator", tier: "candidate", active: true, cycle: "2020" },
  ] },
];

/** Plants PEOPLE; returns page id → person id. */
async function plant(c: Client): Promise<Map<string, string>> {
  const fed = (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows[0]!.id;
  const persons = new Map<string, string>();
  for (const p of PEOPLE) {
    for (const r of p.rows) {
      await c.query(
        `INSERT INTO public.officials (id, full_name, role_title, jurisdiction_id, tier, is_active, term_start, metadata, source_ids)
         VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6, $7::date, $8::jsonb, $9::jsonb)`,
        [r.id, r.name, r.role, fed, r.tier, r.active, r.start ?? null,
          JSON.stringify(r.cycle ? { cycle: r.cycle } : {}), JSON.stringify(r.source ?? {})],
      );
    }
    const person = (await c.query<{ id: string }>(
      `INSERT INTO public.people (display_name, primary_official_id) VALUES ($1, $2::uuid) RETURNING id::text`,
      [p.rows.find((r) => r.id === p.page)!.name.trim(), p.page],
    )).rows[0]!.id;
    persons.set(p.page, person);
    for (const r of p.rows) {
      if (r.id === p.page && p.linkPage === false) continue;
      await c.query(
        `INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref) VALUES ($1::uuid, $2::uuid, $3, 'zztest')`,
        [r.id, person, r.id === p.page ? "primary_bioguide" : "feed_fec_id"],
      );
    }
  }
  return persons;
}

interface PsRow {
  person_id: string; page_official_id: string; header_official_id: string; record_ids: string[];
  former: boolean; status: string; secondary_label: string; also_records: string[] | null;
  alt_names: string | null; qualifies: boolean;
}

test("clone D10: person_search_rows() orders, names and heads each planted person as person-records.ts does", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      await c.query(read(REVERT_1558));
      await c.query(read(REVERT_1496));
      await c.query(read(FILE1));
      await c.query(read(FILE2));
      const persons = await plant(c);
      const rows = (await c.query<PsRow>(
        `SELECT person_id::text, page_official_id::text, header_official_id::text, record_ids::text[] AS record_ids,
                former, status, secondary_label, also_records, alt_names, qualifies
           FROM public.person_search_rows() WHERE person_id = ANY($1::uuid[])`,
        [[...persons.values()]],
      )).rows;
      const by = (page: string) => rows.find((r) => r.page_official_id === page);

      // Hageman (G3, recordName, alt_names)
      assert.deepEqual(by(HAG), {
        person_id: persons.get(HAG), page_official_id: HAG, header_official_id: HAG, record_ids: [HAG, HAG_SEN, HAG_HOUSE],
        former: false, status: "active", secondary_label: "Representative",
        also_records: ["Candidate for Senator, 2026", "Candidate for Representative, 2024"],
        alt_names: "Hageman, Harriet", qualifies: true,
      });
      // Vance (G3, G8): the header is the vice presidency, no Former; the
      // label already names it, so also_records names the page row's own record.
      assert.deepEqual(by(VANCE), {
        person_id: persons.get(VANCE), page_official_id: VANCE, header_official_id: VANCE_VP, record_ids: [VANCE_VP, VANCE],
        former: false, status: "active", secondary_label: "Vice President of the United States",
        also_records: ["Senator"], alt_names: null, qualifies: true,
      });
      // G3 dates and ties: b, d (2023, by id), a (2019), c (no date)
      assert.deepEqual(by(A)?.record_ids, [B, D, A, C]);
      assert.equal(by(A)?.header_official_id, B);
      // G3 cycles: the page's held office, then the 2022 candidacy, then the one with none
      assert.deepEqual(by(P)?.record_ids, [P, Y, X]);
      assert.deepEqual(by(P)?.also_records, ["Candidate for Senator, 2022", "Candidate for Senator"]);
      // G8 Former; D5 a live candidacy qualifies the person
      assert.deepEqual(by(S), {
        person_id: persons.get(S), page_official_id: S, header_official_id: S, record_ids: [S, SC],
        former: true, status: "former", secondary_label: "Former Senator",
        also_records: ["Candidate for Senator, 2026"], alt_names: null, qualifies: true,
      });
      // D5: a merge shell never qualifies
      assert.equal(by(Q)?.qualifies, false);
      // G1: the page row not among its links → no row
      assert.equal(by(Z), undefined);
      assert.equal(rows.length, PEOPLE.length - 1);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});

test("clone heavy: with the switch off, a full rebuild's officials block names no person", async (t) => {
  if (process.env["CIVITICS_DB_HEAVY_TESTS"] !== "1") {
    t.skip("set CIVITICS_DB_HEAVY_TESTS=1 (and CIVITICS_CLONE_TESTS=1): one full rebuild, ~50–190 s");
    return;
  }
  const c = await clone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    try {
      await c.query(read(REVERT_1558));
      await c.query(read(REVERT_1496));
      await c.query(read(FILE1));
      await c.query(read(FILE2));
      await plant(c);
      await c.query(`DELETE FROM public.pipeline_state WHERE key = 'search_index_person_rows'`);
      await c.query("SELECT public.rebuild_entity_search_index()");
      const named = Number((await c.query<{ n: string }>(
        `SELECT count(*) AS n FROM public.entity_search_index WHERE alt_names IS NOT NULL OR also_records IS NOT NULL`)).rows[0]!.n);
      assert.equal(named, 0, "a row carries alt_names or also_records with the switch off");
      // every planted record that passes today's WHERE is its own row, as today
      const expected = PEOPLE.flatMap((p) => p.rows)
        .filter((r) => (r.active || r.source?.["congress_gov"]) && !r.source?.["merged_fec_candidate_id"])
        .map((r) => r.id).sort();
      const got = (await c.query<{ id: string }>(
        `SELECT entity_id::text AS id FROM public.entity_search_index
          WHERE kind = 'official' AND entity_id::text LIKE 'f1488000-%' ORDER BY 1`)).rows.map((r) => r.id);
      assert.deepEqual(got, expected);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});
