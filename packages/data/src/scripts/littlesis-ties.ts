/**
 * FIX-1469 (cc-548) — what LittleSis's stored ties become under the id rule, and
 * how far a donor's own gifts bear out a tie made by the name.
 *
 * It only reads, and only this machine's clone: any other host is refused, and
 * every session is read-only. It prints counts, and never a person.
 *
 *   pnpm --filter @civitics/data exec tsx --env-file=../../.env.local \
 *     src/scripts/littlesis-ties.ts <folder with entities.json.gz and relationships.json.gz>
 *
 * The folder holds LittleSis's two public files (util.ts has the URLs). What the
 * tables mean, and what they cannot tell: docs/audits/2027-01-02-littlesis-ties.md.
 * That audit's first tables are of the clone before cc-549 released the officials'
 * ties on it: run again after that, the ones on officials say what stands now.
 */

import { join } from "node:path";
import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { canonicalizeEntityName } from "../pipelines/fec-bulk/writer";
import { indexOfficialsByIds, indexOfficialsByLastName, matchPerson, type MatchIndex, type StoredOfficialName } from "../pipelines/littlesis/matcher";
import { CATEGORY_TO_CONNECTION_TYPE, littleSisOrgEntityType, parseStateHint, shouldSkipCategory, streamGzipJson, type LittleSisEntity, type LittleSisRelationship } from "../pipelines/littlesis/util";

// ── The clone ───────────────────────────────────────────────────────────────

async function read<T>(sql: string, params: unknown[] = [], settings = ""): Promise<T[]> {
  const client = new Client({ connectionString: buildDbUrl() });
  if (!["127.0.0.1", "localhost", "::1"].includes(client.host)) throw new Error(`this script reads the local clone only, not ${client.host}`);
  await client.connect();
  try {
    await client.query(`SET default_transaction_read_only = on; SET statement_timeout = '90s'; ${settings}`);
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

interface Tie { ls: string; type: "official" | "financial_entity"; id: string; conf: string }
interface Donor {
  id: string; name: string; fp: boolean; money: boolean; ls_source: boolean;
  littlesis_id: string | null; employer: string | null; state: string | null;
}
interface Gift { donor: string; recipient: string; cycle: number; cents: string }
type Entity = LittleSisEntity & { extensions?: { PoliticalFundraising?: { fec_id?: string | null } | null } | null };
interface Given { to: number; usd: number; start: string; end: string }

// ── Printing ────────────────────────────────────────────────────────────────

const t0 = Date.now();
const log = (s: string): void => console.info(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
function table(title: string, rows: [string, number | string][]): void {
  console.info(`\n${title}`);
  for (const [k, v] of rows) console.info(`  ${String(typeof v === "number" ? v.toLocaleString("en-US") : v).padStart(12)}  ${k}`);
}
const tally = <T>(items: Iterable<T>, key: (x: T) => string): [string, number][] => {
  const n = new Map<string, number>();
  for (const x of items) n.set(key(x), (n.get(key(x)) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
};
const letters = (s: string | null | undefined): string => (s ?? "").toUpperCase().replace(/[^A-Z]/g, "");

// ── The gifts: what of LittleSis's list our tables could hold ───────────────

/** The FEC cycles the clone's gifts to both candidates and committees cover. */
const FIRST_DAY = "2021-01-01";
const CYCLES = [2022, 2024, 2026];
/** A donor's total to one recipient in one cycle is stored from $200 up. */
const FLOOR_USD = 200;
const cycleOf = (day: string): number => { const y = Number(day.slice(0, 4)); return y + (y % 2); };

type Verdict = "agrees" | "contradicts" | "no evidence";
/**
 * LittleSis's gifts of one person against the gifts of one donor row. A gift is
 * read only if our tables would hold it: a recipient we hold by id, dates inside
 * the cycles we hold, and a sum that leaves at least one cycle at the floor.
 */
function compareGifts(given: Given[], stored: Gift[] | undefined, recipients: Map<number, string>): { verdict: Verdict; amount: boolean } {
  const byRecipient = new Map<string, Gift[]>();
  for (const g of stored ?? []) byRecipient.set(g.recipient, [...(byRecipient.get(g.recipient) ?? []), g]);
  let readable = 0, same = 0, amount = false;
  for (const g of given) {
    const to = recipients.get(g.to);
    const span = CYCLES.filter((c) => c >= cycleOf(g.start) && c <= cycleOf(g.end));
    if (!to || g.start < FIRST_DAY || span.length === 0 || g.usd < FLOOR_USD * span.length) continue;
    readable++;
    const ours = (byRecipient.get(to) ?? []).filter((x) => span.includes(x.cycle));
    if (ours.length === 0) continue;
    same++;
    const cents = ours.reduce((sum, x) => sum + Number(x.cents), 0);
    if (Math.abs(cents / 100 - g.usd) <= Math.max(1, g.usd * 0.01)) amount = true;
  }
  return { verdict: readable === 0 ? "no evidence" : same > 0 ? "agrees" : "contradicts", amount };
}

// ── The employer ────────────────────────────────────────────────────────────

const NO_EMPLOYER = /^(NONE|N A|NA|NULL|RETIRED.*|SELF.*|NOT EMPLOYED.*|UNEMPLOYED|HOMEMAKER|STUDENT|DISABLED|REQUESTED|INFORMATION REQUESTED.*|REFUSED|ENTREPRENEUR|INVESTOR|ATTORNEY|CONSULTANT|BUSINESS OWNER)$/;
const FILLER = new Set(["THE", "OF", "AND", "FOR", "GROUP", "HOLDINGS", "LP", "LLP", "PC", "PLC", "PLLC", "PA", "USA", "US", "INC", "LLC", "LTD", "CORP", "CORPORATION", "COMPANY", "COMPANIES", "CO", "INTERNATIONAL", "PARTNERS", "ASSOCIATES", "A"]);
const firmWords = (s: string): string[] => canonicalizeEntityName(s).split(" ").filter((w) => w && !FILLER.has(w));
/** One name's words all stand in the other's. */
function sameFirm(a: string, b: string): boolean {
  const [x, y] = [firmWords(a), firmWords(b)].sort((p, q) => p.length - q.length) as [string[], string[]];
  return x.join("").length >= 4 && x.every((w) => y.includes(w));
}

// ── The run ─────────────────────────────────────────────────────────────────

async function main(dir: string): Promise<void> {
  const officialsRead = read<StoredOfficialName & { is_active: boolean }>("SELECT id, full_name, first_name, last_name, metadata, role_title, source_ids, is_active FROM officials");
  const tiesRead = read<Tie>("SELECT external_id AS ls, entity_type AS type, entity_id AS id, metadata->>'confidence' AS conf FROM external_source_refs WHERE source = 'littlesis'");
  const peopleRead = read<Donor>(
    `SELECT f.id, f.canonical_name AS name, f.donor_fingerprint IS NOT NULL AS fp,
            (f.total_donated_cents <> 0 OR f.total_received_cents <> 0 OR f.total_contract_cents <> 0 OR f.total_grant_cents <> 0) AS money,
            coalesce(f.metadata->>'source' = 'littlesis', false) AS ls_source, f.metadata->>'littlesis_id' AS littlesis_id,
            f.metadata->>'employer' AS employer, f.metadata->>'state' AS state
       FROM financial_entities f
      WHERE f.entity_type = 'individual'
        AND (f.metadata->>'source' = 'littlesis' OR f.id IN (SELECT entity_id FROM external_source_refs WHERE source = 'littlesis' AND entity_type = 'financial_entity'))`);
  const committeesRead = read<{ id: string; fec: string }>("SELECT id, upper(fec_committee_id) AS fec FROM financial_entities WHERE fec_committee_id IS NOT NULL");
  const giftsRead = read<Gift>(
    `SELECT fr.from_id AS donor, fr.to_id AS recipient, fr.cycle_year AS cycle, sum(fr.amount_cents)::text AS cents
       FROM (SELECT DISTINCT f.id FROM external_source_refs r JOIN financial_entities f ON f.id = r.entity_id
              WHERE r.source = 'littlesis' AND r.entity_type = 'financial_entity' AND f.entity_type = 'individual'
                AND f.donor_fingerprint IS NOT NULL AND f.total_donated_cents > 0) d
       JOIN financial_relationships fr ON fr.from_id = d.id AND fr.from_type = 'financial_entity' AND fr.relationship_type = 'donation'
      WHERE fr.cycle_year >= 2022
      GROUP BY 1, 2, 3`);
  const edgesRead = read<{ source_id: string }>("SELECT source_id FROM external_relationships WHERE source = 'littlesis' AND (from_type = 'official' OR to_type = 'official')");
  const pairsRead = read<{ edges: number; officials: number; members: number }>(
    `SELECT count(DISTINCT ec.id)::int AS edges, count(DISTINCT o.id)::int AS officials, count(DISTINCT o.id) FILTER (WHERE o.source_ids ? 'congress_gov')::int AS members
       FROM entity_connections ec JOIN officials o ON (ec.from_type = 'official' AND ec.from_id = o.id) OR (ec.to_type = 'official' AND ec.to_id = o.id)
      WHERE ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official')`).catch((e: Error) => { log(`edges read failed: ${e.message}`); return []; });
  // The edges LittleSis gives a person's row, none of them on an official: the ones the site shows.
  const shownRead = read<{ id: string; n: number }>(
    `SELECT e.id, count(*)::int AS n FROM (
        SELECT from_id AS id FROM entity_connections WHERE evidence_source = 'external_relationships' AND from_type = 'financial_entity' AND to_type <> 'official'
        UNION ALL
        SELECT to_id FROM entity_connections WHERE evidence_source = 'external_relationships' AND to_type = 'financial_entity' AND from_type <> 'official') e
       JOIN financial_entities f ON f.id = e.id AND f.entity_type = 'individual' GROUP BY 1`);
  const searchRead = read<{ id: string }>("SELECT s.entity_id AS id FROM entity_search_index s JOIN financial_entities f ON f.id = s.entity_id WHERE f.entity_type = 'individual' AND f.metadata->>'source' = 'littlesis'");
  // A rejection before its await is reported there, not as an unhandled one.
  for (const p of [officialsRead, tiesRead, peopleRead, committeesRead, giftsRead, edgesRead, shownRead, searchRead]) p.catch(() => undefined);

  const [officials, ties] = await Promise.all([officialsRead, tiesRead]);
  log(`officials ${officials.length}, ties ${ties.length}`);
  const entities = new Map<number, Entity>();
  for await (const e of streamGzipJson<Entity>(join(dir, "entities.json.gz"))) {
    entities.set(e.id, { id: e.id, name: e.name, primary_ext: e.primary_ext, aliases: e.aliases, types: e.types, qid: e.qid, extensions: e.extensions });
  }
  log(`entities ${entities.size}`);

  // ── 1. The matcher over the whole file, no stored tie known ───────────────
  const idx: MatchIndex = { officialsByIds: indexOfficialsByIds(officials), officialsByLastName: indexOfficialsByLastName(officials), personsBySortKey: new Map(), orgsByCanonical: new Map() };
  const official = new Map(officials.map((o) => [o.id, o]));
  const tieOf = new Map(ties.map((t) => [Number(t.ls), t]));
  const people = [...entities.values()].filter((e) => e.primary_ext === "Person");
  const matched = new Map(people.map((e) => [e.id, matchPerson(e, idx)]));
  const byId = new Map<number, string>();
  const reasons: string[] = [];
  let sharing = 0, twoRows = 0, twoRowsMember = 0;
  const reached = new Set<string>();
  for (const e of people) {
    const m = matched.get(e.id)!;
    if (m.kind === "high" && m.civitics_type === "official") { byId.set(e.id, m.civitics_id); reasons.push(`tied by ${m.by}`); }
    else reasons.push(m.kind === "queue" ? `queued ${m.reason}` : "no official of the surname");
    const c = e.extensions?.PoliticalCandidate, norm = (v: unknown): string => (typeof v === "string" ? v.trim().toUpperCase() : "");
    const rows = new Set([
      ...(idx.officialsByIds.bioguide.get(norm(e.extensions?.ElectedRepresentative?.bioguide_id)) ?? []),
      ...[c?.house_fec_id, c?.senate_fec_id, c?.pres_fec_id].flatMap((v) => idx.officialsByIds.fec.get(norm(v)) ?? []),
      ...(idx.officialsByIds.wikidata.get(norm(e.qid)) ?? []),
    ].map((r) => r.id));
    if (rows.size > 0) sharing++;
    if (rows.size > 1) { twoRows++; if ([...rows].filter((r) => official.get(r)!.source_ids?.["congress_gov"]).length === 1) twoRowsMember++; }
    for (const r of rows) if (official.get(r)!.source_ids?.["congress_gov"]) reached.add(r);
  }
  table("The matcher over the file", [
    ["people in the file", people.length], ["sharing an id with a row of ours", sharing], ["of them, tied", byId.size],
    ["of them, two rows hold the ids", twoRows], ["of those, exactly one row has a bioguide id", twoRowsMember],
    ["rows of ours with a bioguide id", officials.filter((o) => o.source_ids?.["congress_gov"]).length], ["of them, reached by an id", reached.size],
    ["tied people whose stored tie is a financial_entities row", [...byId.keys()].filter((p) => tieOf.get(p)?.type === "financial_entity").length],
    ["tied people with no stored tie", [...byId.keys()].filter((p) => !tieOf.has(p)).length],
    ["officials two or more tied people share", tally(byId.values(), (o) => o).filter(([, n]) => n > 1).length],
  ]);
  table("What the matcher answers, each person", tally(reasons, (r) => r));

  // ── 2. The stored ties to an official ─────────────────────────────────────
  const federal = (e: Entity): boolean => !!(e.extensions?.ElectedRepresentative?.bioguide_id || e.extensions?.PoliticalCandidate?.house_fec_id || e.extensions?.PoliticalCandidate?.senate_fec_id || e.extensions?.PoliticalCandidate?.pres_fec_id);
  const stored = ties.filter((t) => t.type === "official");
  const wholeName = (e: Entity, o: StoredOfficialName): boolean => {
    const words = canonicalizeEntityName(e.name).split(" "), full = o.full_name.trim().split(/\s+/);
    return letters(words[0]) === letters(o.first_name ?? full[0]) && letters(words[words.length - 1]) === letters(o.last_name ?? full[full.length - 1]);
  };
  const fate = (t: Tie): string => {
    const e = entities.get(Number(t.ls));
    if (!e) return "the person is no longer in the file";
    const now = byId.get(e.id);
    return now === t.id ? "an id proves the tie" : now ? "an id proves another row" : federal(e) ? "a federal id, and no row of ours holds it" : "no federal id: the name alone";
  };
  table(`The ${stored.length.toLocaleString("en-US")} stored ties to an official, on ${new Set(stored.map((t) => t.id)).size.toLocaleString("en-US")} rows`, tally(stored, fate));
  const lost = stored.filter((t) => entities.has(Number(t.ls)) && !byId.has(Number(t.ls)));
  table("The people who lose their official", [
    ["people", lost.length],
    ["of them, the whole first and last name agree", lost.filter((t) => wholeName(entities.get(Number(t.ls))!, official.get(t.id)!)).length],
    ...tally(lost, (t) => { const m = matched.get(Number(t.ls))!; return `the new matcher: ${m.kind === "queue" ? m.reason : "no official of the surname"}`; }),
  ]);

  // ── 3. The relationships: what an import would hold ───────────────────────
  // The next import, once a stored tie to an official no longer wins: what it
  // knows is every tie to a financial_entities row, and the people an id ties.
  const moved = new Set([...byId.keys()].filter((p) => tieOf.get(p)?.type !== "financial_entity"));
  const anchor = (id: number): boolean => tieOf.get(id)?.type === "financial_entity" || moved.has(id);
  const lostIds = new Set(lost.map((t) => Number(t.ls)));
  const touching = new Set<number>(), given = new Map<number, Given[]>(), jobs = new Map<number, number[]>();
  const shown: LittleSisRelationship[] = [], bothEnds = new Map<string, [number, number]>();
  const inFile = new Set<string>();
  const listed = new Map<string, [number, number]>();
  const donorPeople = new Set(ties.filter((t) => t.type === "financial_entity").map((t) => Number(t.ls)));
  for await (const r of streamGzipJson<LittleSisRelationship>(join(dir, "relationships.json.gz"))) {
    if (r.category_id === 5) {
      const end = r.end_date ?? r.start_date;
      if (donorPeople.has(r.entity1_id) && typeof r.amount === "number" && end && end >= FIRST_DAY && (r.currency ?? "usd").toLowerCase() === "usd") {
        given.set(r.entity1_id, [...(given.get(r.entity1_id) ?? []), { to: r.entity2_id, usd: r.amount, start: r.start_date ?? end, end }]);
      }
      continue;
    }
    if (shouldSkipCategory(r.category_id) || !entities.has(r.entity1_id) || !entities.has(r.entity2_id)) continue;
    if (r.category_id === 1 && donorPeople.has(r.entity1_id)) jobs.set(r.entity1_id, [...(jobs.get(r.entity1_id) ?? []), r.entity2_id]);
    const a = r.entity1_id, b = r.entity2_id;
    listed.set(String(r.id), [a, b]);
    if (byId.has(a) || byId.has(b)) shown.push(r);
    if (lostIds.has(a) && anchor(b)) touching.add(a);
    if (lostIds.has(b) && anchor(a)) touching.add(b);
    if (tieOf.get(a)?.type === "official" || tieOf.get(b)?.type === "official") { bothEnds.set(String(r.id), [a, b]); inFile.add(String(r.id)); }
  }
  log("relationships read");

  const wanted = [...new Set([...touching].map((p) => canonicalizeEntityName(entities.get(p)!.name)))];
  const namesRead = read<{ name: string; n: number; money: boolean }>(
    `SELECT canonical_name AS name, count(*)::int AS n, bool_or(total_donated_cents > 0) AS money FROM financial_entities
      WHERE entity_type = 'individual' AND donor_fingerprint IS NOT NULL AND canonical_name = ANY($1::text[]) GROUP BY 1`, [wanted]);
  const [donors, committees, gifts, edgeRows, pairs, names, shownOn, inSearch] = await Promise.all([peopleRead, committeesRead, giftsRead, edgesRead, pairsRead, namesRead, shownRead, searchRead]);
  log(`people rows ${donors.length}, gifts ${gifts.length}`);

  const one = new Map(names.filter((n) => n.n === 1).map((n) => [n.name, n]));
  const becomes = (p: number): string => {
    if (!touching.has(p)) return "nothing: no edge to anything we hold, and the old tie stays stored";
    const d = one.get(canonicalizeEntityName(entities.get(p)!.name));
    return d ? `a donor's row of the name${d.money ? "" : " (a row with no money)"}` : "a new individual row with no money";
  };
  table("What today's import would make of them, were the stored tie let go", [
    ...tally(lostIds, becomes),
    ["new rows, one a name", new Set([...touching].map((p) => canonicalizeEntityName(entities.get(p)!.name)).filter((n) => !one.has(n))).size],
  ]);

  const endOf = (id: number, tied: (p: number) => string | undefined): string => {
    const e = entities.get(id)!;
    return tied(id) ?? (tieOf.get(id)?.type === "financial_entity" ? tieOf.get(id)!.id
      : `new ${canonicalizeEntityName(e.name)}|${e.primary_ext === "Person" ? "individual" : littleSisOrgEntityType(e.types)}`);
  };
  const after = (tied: (p: number) => string | undefined): [string, number][] => {
    const rows = new Set<string>(), held = new Set<string>();
    let rels = 0;
    for (const r of shown) {
      const on = [r.entity1_id, r.entity2_id].map(tied).filter((o): o is string => o !== undefined);
      const from = endOf(r.entity1_id, tied), to = endOf(r.entity2_id, tied);
      if (on.length === 0 || from === to) continue;
      rels++;
      rows.add(`${from} ${to} ${CATEGORY_TO_CONNECTION_TYPE[r.category_id] ?? "affiliated_with"}`);
      for (const o of on) held.add(o);
    }
    const count = (f: (o: StoredOfficialName & { is_active: boolean }) => boolean): number => [...held].filter((o) => f(official.get(o)!)).length;
    return [["relationships", rels], ["edges", rows.size], ["officials", held.size], ["of them, with a bioguide id", count((o) => !!o.source_ids?.["congress_gov"])],
      ["of them, a sitting member", count((o) => !!o.source_ids?.["congress_gov"] && o.is_active)]];
  };
  table("Edges on officials today", [["relationships", edgeRows.length], ["edges", pairs[0]?.edges ?? "?"], ["officials", pairs[0]?.officials ?? "?"], ["of them, with a bioguide id", pairs[0]?.members ?? "?"]]);
  table("Edges on officials after, the people tied to a donor's or a LittleSis row left where they are", after((p) => (moved.has(p) ? byId.get(p) : undefined)));
  table("Edges on officials after, every person an id ties moved", after((p) => byId.get(p)));
  const resolvable = (id: number): boolean => anchor(id) || touching.has(id) || entities.get(id)!.primary_ext === "Org";
  table("Today's relationships on officials, at the next import", tally(edgeRows, (r) => {
    const ends = bothEnds.get(r.source_id);
    return !ends ? "not in the file any more, or no longer read: kept as stored" : ends.every(resolvable) ? "written again on the new ends" : "an end has no row any more: kept as stored";
  }));

  // ── 4. The donors' side: the name-alone ties against the gifts ────────────
  const row = new Map(donors.map((d) => [d.id, d]));
  const nameTies = ties.filter((t) => t.type === "financial_entity" && row.get(t.id)?.fp);
  const committee = new Map(committees.map((c) => [c.fec, c.id]));
  const recipients = new Map<number, string>();
  for (const e of entities.values()) {
    const to = e.primary_ext === "Person" ? byId.get(e.id) : committee.get((e.extensions?.PoliticalFundraising?.fec_id ?? "").trim().toUpperCase());
    if (to) recipients.set(e.id, to);
  }
  const giftsOf = new Map<string, Gift[]>();
  for (const g of gifts) { const l = giftsOf.get(g.donor); if (l) l.push(g); else giftsOf.set(g.donor, [g]); }
  const withMoney = nameTies.filter((t) => row.get(t.id)!.money);
  const verdicts = new Map(nameTies.map((t) => [t.ls, compareGifts(given.get(Number(t.ls)) ?? [], giftsOf.get(t.id), recipients)]));
  const judge = (list: Tie[], title: string): void => table(title, [...tally(list, (t) => verdicts.get(t.ls)!.verdict), ["agrees, and on the amount too", list.filter((t) => verdicts.get(t.ls)!.amount).length]]);
  table("The name-alone ties to an FEC donor's row", [["ties", nameTies.length], ["rows", new Set(nameTies.map((t) => t.id)).size], ["ties whose row has money", withMoney.length], ["LittleSis people with a gift since 2021 in its list", [...given.keys()].length], ["recipients we hold by id", recipients.size]]);
  judge(nameTies, "The gifts, all the ties");
  judge(withMoney, "The gifts, the ties whose row has money");
  // The same people against another tie's row: how often a popular recipient agrees by chance.
  const shifted = withMoney.map((t, i) => compareGifts(given.get(Number(t.ls)) ?? [], giftsOf.get(withMoney[(i + 7919) % withMoney.length]!.id), recipients).verdict);
  table("The same people against a stranger's row (chance)", tally(shifted, (v) => v));

  // Where a contradicted person's gifts are: another row of ours, of the same surname and first name.
  const against = nameTies.filter((t) => verdicts.get(t.ls)!.verdict === "contradicts");
  const prefix = (t: Tie): string => { const w = canonicalizeEntityName(entities.get(Number(t.ls))!.name).replace(/ (JR|SR|II|III|IV)$/, "").split(" "); return `${w[w.length - 1]} ${w[0]}`; };
  // A range of the fingerprint's own index a person; the planner would read the whole table once.
  const namesakes = await read<{ ls: string; id: string }>(
    `SELECT w.ls, f.id FROM unnest($1::text[], $2::text[]) AS w(ls, name)
       JOIN financial_entities f ON f.donor_fingerprint ~>=~ w.name AND f.donor_fingerprint ~<~ (w.name || '~')
      WHERE substr(f.donor_fingerprint, length(w.name) + 1, 1) IN (' ', '|')`, [against.map((t) => t.ls), against.map(prefix)], "SET enable_seqscan = off");
  const theirs = await read<Gift>(
    `SELECT from_id AS donor, to_id AS recipient, cycle_year AS cycle, sum(amount_cents)::text AS cents FROM financial_relationships
      WHERE from_id = ANY($1::uuid[]) AND from_type = 'financial_entity' AND relationship_type = 'donation' AND cycle_year >= 2022 GROUP BY 1, 2, 3`,
    [[...new Set(namesakes.map((n) => n.id))]], "SET enable_seqscan = off");
  const byDonor = new Map<string, Gift[]>();
  for (const g of theirs) byDonor.set(g.donor, [...(byDonor.get(g.donor) ?? []), g]);
  const elsewhereOf = new Map<string, Gift[]>();
  for (const n of namesakes) elsewhereOf.set(n.ls, [...(elsewhereOf.get(n.ls) ?? []), ...(byDonor.get(n.id) ?? [])]);
  log(`${namesakes.length} rows of the contradicted people's names read`);
  table("The contradicted ties: where the gifts are", tally(against, (t) =>
    `${row.get(t.id)!.money ? "the row has money" : "the row has none"}: ${compareGifts(given.get(Number(t.ls)) ?? [], elsewhereOf.get(t.ls), recipients).verdict === "agrees" ? "another row of the surname and first name holds one" : "no row of the surname and first name does"}`));

  const employer = (t: Tie): string | null => { const e = canonicalizeEntityName(row.get(t.id)!.employer ?? ""); return e && !NO_EMPLOYER.test(e) ? e : null; };
  const firms = (t: Tie): string[] => (jobs.get(Number(t.ls)) ?? []).flatMap((o) => [entities.get(o)!.name, ...(entities.get(o)!.aliases ?? [])]);
  const work = (t: Tie, with_: Tie = t): Verdict => { const e = employer(with_), f = firms(t); return !e || f.length === 0 ? "no evidence" : f.some((x) => sameFirm(x, e)) ? "agrees" : "contradicts"; };
  table("The employer, the ties whose row has money", tally(withMoney, (t) => work(t)));
  table("The employer against a stranger's row (chance)", tally(withMoney.map((t, i) => work(t, withMoney[(i + 7919) % withMoney.length]!)), (v) => v));
  table("The gifts by the employer, the ties whose row has money", tally(withMoney, (t) => `gifts ${verdicts.get(t.ls)!.verdict} · employer ${work(t)}`));
  table("The gifts, by how the tie was stored", tally(withMoney, (t) => `${t.conf}: ${verdicts.get(t.ls)!.verdict}`));
  const borne = (t: Tie): boolean => verdicts.get(t.ls)!.verdict === "agrees" || work(t) === "agrees";
  const onRow = new Map(shownOn.map((s) => [s.id, s.n]));
  const split = new Map<string, boolean>();
  for (const t of withMoney) split.set(t.id, (split.get(t.id) ?? true) && borne(t));
  const edgesOf = (ok: boolean): number => [...split].filter(([, v]) => v === ok).reduce((n, [id]) => n + (onRow.get(id) ?? 0), 0);
  table("The shown LittleSis edges on donors with money", [
    ["ties the gifts or the employer bear out", withMoney.filter(borne).length], ["donor rows whose every tie is borne out", [...split.values()].filter(Boolean).length], ["edges on them", edgesOf(true)],
    ["donor rows with a tie that is not", [...split.values()].filter((v) => !v).length], ["edges on them", edgesOf(false)],
    ["ties where both sides have a state", withMoney.filter((t) => row.get(t.id)!.state && parseStateHint(entities.get(Number(t.ls)) ?? { id: 0, name: "", primary_ext: "Person" })).length],
  ]);
  // Were the unproven ties deleted, an import writes a relationship again only when both its ends
  // are tied, or one relationship from something that is. The others stay on the donor as stored.
  const unproven = withMoney.filter((t) => !borne(t)), released = new Set(unproven.map((t) => Number(t.ls)));
  const stands = (p: number): boolean => !released.has(p) && (byId.has(p) || tieOf.has(p));
  const near = new Set<number>();
  for (const [a, b] of listed.values()) { if (stands(a)) near.add(b); if (stands(b)) near.add(a); }
  const onDonors = await read<{ source_id: string }>(
    "SELECT source_id FROM external_relationships WHERE source = 'littlesis' AND ((from_type = 'financial_entity' AND from_id = ANY($1::uuid[])) OR (to_type = 'financial_entity' AND to_id = ANY($1::uuid[])))",
    [[...new Set(unproven.map((t) => t.id))]]);
  table(`Were the ${unproven.length.toLocaleString("en-US")} ties nothing bears out deleted: the relationships on their ${new Set(unproven.map((t) => t.id)).size.toLocaleString("en-US")} donors`, [
    ...tally(onDonors, (r) => {
      const ends = listed.get(r.source_id);
      if (!ends) return "stay on the donor: LittleSis no longer lists them";
      if (!ends.some((p) => released.has(p))) return "another person's on the same row, whose tie stays";
      return ends.every((p) => stands(p) || near.has(p)) ? "written again, on the person's own row" : "stay on the donor: nothing else we hold is near the person";
    }),
    ["people the next import gives a row", unproven.filter((t) => near.has(Number(t.ls))).length], ["people left with no tie", unproven.filter((t) => !near.has(Number(t.ls))).length],
  ]);
  table("LittleSis people on one donor's row", tally(tally(withMoney, (t) => t.id), ([, n]) => (n > 1 ? "rows two or more people share" : "rows one person holds")));

  // ── 5. FIX-1479: the people with no money ─────────────────────────────────
  const tiedRows = new Set(ties.filter((t) => t.type === "financial_entity").map((t) => t.id));
  const fromLs = donors.filter((d) => d.ls_source), poor = fromLs.filter((d) => !d.money);
  const mint = tally(fromLs.filter((d) => d.littlesis_id), (d) => d.littlesis_id!).filter(([, n]) => n > 1);
  table("FIX-1479: individuals LittleSis made", [
    ["rows", fromLs.length], ["with no money", poor.length], ["of them, no LittleSis tie points at the row", poor.filter((d) => !tiedRows.has(d.id)).length],
    ["LittleSis ids on two or more rows", mint.length], ["rows beyond the first of each", mint.reduce((n, [, k]) => n + k - 1, 0)],
    ["of the rows, in the search index", new Set(inSearch.map((s) => s.id)).size], ["with an edge the site shows", fromLs.filter((d) => onRow.has(d.id)).length],
    ["with neither a tie nor an edge", fromLs.filter((d) => !tiedRows.has(d.id) && !onRow.has(d.id)).length],
    ["names on two or more of the rows", tally(fromLs, (d) => d.name).filter(([, n]) => n > 1).length],
  ]);
  log("done");
}

main(process.argv[2] ?? "").then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
