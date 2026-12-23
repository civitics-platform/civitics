/**
 * cc-457 (FIX-1527) — who heads each agency, asked three ways and scored.
 *
 *   tsx src/scripts/agency-heads-evidence.ts --store <file> --out <dir>
 *        [--from <evidence.json>] [--names <file>]
 *
 *   --store  scripts/read-agency-leadership-evidence.sql's row, as printed
 *   --out    where <UTC day>-agency-heads-evidence.md and .json are written
 *   --from   score the bindings an earlier run saved; Wikidata is not asked
 *   --names  the officials rows that match an office holder's name, a jsonb
 *            row {rows: [{norm, id, full_name, role_title, is_active, source}]}
 *
 * It opens no database connection and writes nothing but the two files. It
 * repairs nothing and chooses no rule: Craig rules on the table it prints.
 *
 * Wikidata is asked as the pipeline asks it, by the pipeline's own asker
 * (pipelines/agency-leadership/wikidata.ts), one request at a time.
 *
 * The rules (R0 to R4, O1) are pure functions of the bindings and the store's
 * nomination edges, in pipelines/agency-leadership/rule.ts since cc-459. None
 * reads is_active. R0 is the rule the pipeline ran until cc-459.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  evidenceFrom, normalizeName, o1Holder, parseDate, r0Pick, samePerson, score, titleIsHeads, looksLikeHead, qidOf,
  type Binding, type Office, type Scored, type Statement, type StoreAgency, type StoreNomination, type Verdict,
  type WikidataRequest,
} from "../pipelines/agency-leadership/rule";
import { WikidataAsker, type Skip } from "../pipelines/agency-leadership/wikidata";

export { evidenceFrom, normalizeName, o1Holder, parseDate, r0Pick, samePerson, score, titleIsHeads };
export type { Binding, Scored, StoreNomination, Verdict, WikidataRequest };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StoreEdge {
  agency: string | null; agency_id: string; occurred_at: string | null; ended_at: string | null;
  is_current: boolean | null; strength: number | null; position_property: string | null; derived_at: string | null;
}
export interface StoreHead {
  id: string; full_name: string; role_title: string | null; is_active: boolean; updated_at: string;
  qid: string | null; linked: boolean; person_page: string | null; edges: StoreEdge[];
}
interface EdgeCounts {
  edges: number; open: number; is_current_true: number; is_current_true_and_ended: number;
  ended_days: Array<{ day: string; n: number }>;
}
interface RunRow {
  started_at: string; completed_at: string | null; status: string;
  rows_inserted: number | null; rows_updated: number | null; rows_failed: number | null; error_message: string | null;
}
export interface Store {
  read_at: string; agencies: StoreAgency[]; heads: StoreHead[]; nominations: StoreNomination[];
  edge_counts: Record<string, EdgeCounts>; runs: RunRow[];
}

export interface NameRow { norm: string; id: string; full_name: string; role_title: string | null; is_active: boolean; source: string | null }

// ---------------------------------------------------------------------------
// G: R0 beside prod's rows
// ---------------------------------------------------------------------------

const isHead = (h: StoreHead): boolean => /^Head of /.test(h.role_title ?? "");
const label = (a: StoreAgency): string => a.acronym ?? a.name;

export interface Reproduction {
  activeQids: string[]; pickQids: string[];
  /** Q ids active in the store and not picked, and the other way round */
  onlyStore: string[]; onlyR0: string[];
  skipped: string[];
}

export function reproduction(store: Store, scored: Scored[]): Reproduction {
  const active = [...new Set(store.heads.filter((h) => h.is_active && isHead(h)).map((h) => h.qid ?? h.id))];
  const picks = [...new Set(scored.flatMap((s) => (s.pick === null ? [] : [s.pick.qid])))];
  return {
    activeQids: active, pickQids: picks,
    onlyStore: active.filter((q) => !picks.includes(q)),
    onlyR0: picks.filter((q) => !active.includes(q)),
    skipped: scored.filter((s) => s.evidence.pass === null).map((s) => label(s.evidence.agency)),
  };
}

// ---------------------------------------------------------------------------
// Asking Wikidata (C)
// ---------------------------------------------------------------------------

const PAGE_PROPS = ["P488", "P1037", "P457", "P3764", "P6774", "P7628"];
const NAMED_PROPS = ["P488", "P457", "P3764", "P6774", "P7628", "P1037", "P2388", "P39"];
const ASKED_ITEM = "Q109146906";

/** R0's question: what the pipeline asked of one agency until cc-459, every rank and no office. */
const r0Query = (agency: string): string => `
SELECT DISTINCT ?person ?personLabel ?posProperty ?start ?end ?posLabel WHERE {
  ${["P488", "P457", "P3764", "P6774", "P7628"].map((p) => `
  {
    wd:${agency} p:${p} ?stmt .
    ?stmt ps:${p} ?person .
    BIND("${p}" AS ?posProperty)
  }`).join(" UNION ")}
  OPTIONAL { ?stmt pq:P580 ?start }
  OPTIONAL { ?stmt pq:P582 ?end }
  OPTIONAL {
    ?stmt pq:P794 ?pos .
    ?pos rdfs:label ?posLabel FILTER(LANG(?posLabel) = "en")
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
ORDER BY ?posProperty DESC(?start)
LIMIT 50`.trim();

const propertiesQuery = `
SELECT ?property ?propertyLabel ?propertyDescription WHERE {
  VALUES ?property { ${NAMED_PROPS.map((p) => `wd:${p}`).join(" ")} }
  OPTIONAL { ?property rdfs:label ?propertyLabel FILTER(LANG(?propertyLabel) = "en") }
  OPTIONAL { ?property schema:description ?propertyDescription FILTER(LANG(?propertyDescription) = "en") }
}`.trim();

const itemQuery = `
SELECT ?what ?value ?valueLabel WHERE {
  { wd:${ASKED_ITEM} rdfs:label ?value . BIND("label" AS ?what) }
  UNION { wd:${ASKED_ITEM} schema:description ?value FILTER(LANG(?value) = "en") BIND("description" AS ?what) }
  UNION { wd:${ASKED_ITEM} wdt:P31 ?value . BIND("P31" AS ?what)
          OPTIONAL { ?value rdfs:label ?valueLabel FILTER(LANG(?valueLabel) = "en") } }
  UNION { wd:${ASKED_ITEM} owl:sameAs ?value . BIND("redirects to" AS ?what) }
}`.trim();

async function askWikidata(store: Store): Promise<{ requests: WikidataRequest[]; skipped: Skip[] }> {
  const asker = new WikidataAsker();
  const qids = [...new Set(store.agencies.map((a) => a.wikidata_id))];
  const alone = async (kind: "pass" | "properties" | "item", agency: string, query: string): Promise<void> => {
    const why = await asker.ask(kind, agency === "" ? [] : [agency], query);
    if (why !== null) asker.skipped.push({ kind, agency, why });
  };
  for (const q of qids) await alone("pass", q, r0Query(q));
  await asker.askHeads(qids, PAGE_PROPS);
  await alone("properties", "", propertiesQuery);
  await alone("item", "", itemQuery);
  return { requests: asker.requests, skipped: asker.skipped };
}

// ---------------------------------------------------------------------------
// The audit's text
// ---------------------------------------------------------------------------

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "–";
const row = (cells: string[]): string => `| ${cells.map(cell).join(" | ")} |`;
const table = (head: string[], rows: string[][]): string[] =>
  [row(head), `|${head.map(() => "---").join("|")}|`, ...rows.map(row)];

function when(s: { start: string | null; startPrecision: number | null }): string {
  if (s.start === null) return "no start";
  if (s.startPrecision === 9) return `${s.start.slice(0, 4)} (year only)`;
  if (s.startPrecision === 10) return `${s.start.slice(0, 7)} (month only)`;
  return s.start;
}
const officeName = (o: Office): string => `${o.label ?? o.qid}${o.rank === "deprecated" ? " (deprecated by Wikidata)" : ""}`;
const nameOf = (s: Statement): string => s.label ?? (s.mulLabel === null ? s.qid : `${s.mulLabel} (${s.qid}, no English label)`);
const keeps = (v: Verdict | null): string =>
  v === null ? "unread" : v.ifSame === v.ifOther ? (v.ifSame ? "yes" : "no") : "yes if the same person, no if another";

const RULES = ["R1", "R2a", "R2b", "R3", "R4"] as const;

interface Audit {
  today: string; store: Store; names: NameRow[] | null; namesReadAt: string | null;
  requests: WikidataRequest[]; skipped: Skip[]; target: string;
}

export function auditText(a: Audit): string {
  const scored = evidenceFrom(a.store, a.requests).map((ev) => score(ev, a.store.nominations, a.today));
  const g = reproduction(a.store, scored);
  const heads = a.store.heads.filter(isHead);
  const active = heads.filter((h) => h.is_active);
  const titled = new Set(heads.map((h) => h.role_title));
  const hasRow = (s: Scored) => titled.has(`Head of ${label(s.evidence.agency)}`);
  const activeAt = (s: Scored) => active.find((h) => h.role_title === `Head of ${label(s.evidence.agency)}`) ?? null;
  const byQid = (q: string) => a.store.heads.find((h) => h.qid === q) ?? null;
  const nameRows = (s: Statement): NameRow[] | null =>
    a.names === null || s.label === null ? null : a.names.filter((r) => r.norm === normalizeName(s.label ?? ""));
  const scoring = g.onlyStore.length + g.onlyR0.length <= 3;

  const line = (s: Scored): string[] => {
    const h = activeAt(s);
    const edge = h?.edges.find((e) => e.agency_id === s.evidence.agency.id) ?? null;
    const isPick = h !== null && s.pick !== null && s.pick.qid === h.qid;
    // The pass reads every rank; the agency page's rank says which statement Wikidata itself has withdrawn.
    const withdrawn = isPick && s.evidence.page?.some((x) =>
      x.prop === "P488" && x.qid === s.pick?.qid && x.start === s.pick.start && x.rank === "deprecated") === true;
    const row0 = h === null ? "none active"
      : `${h.full_name}, ${isPick && s.pick !== null ? when(s.pick) : edge?.occurred_at ?? "no start"}${withdrawn ? " (a statement deprecated by Wikidata)" : ""}`;
    const o1 = s.evidence.offices === null || s.evidence.holders === null ? "unread"
      : s.evidence.offices.length === 0 ? "no office named"
      : s.o1 === null ? "no holder read as serving" : `${nameOf(s.o1)}, ${when(s.o1)}`;
    const conf = s.confirmed.filter((n) => n.headTitle)
      .map((n) => `${n.name}, ${n.occurred_at}${n.person === "same_last_name" ? " (same_last_name)" : ""}`).join("; ");
    const verdicts = !scoring ? RULES.map(() => "not scored")
      : h !== null && !isPick ? RULES.map(() => "not R0's pick")
      : s.pick === null ? RULES.map(() => "–") : RULES.map((r) => keeps(s.rules[r]));
    return [label(s.evidence.agency), h === null && s.pick !== null ? `none active (R0 picks ${nameOf(s.pick)}, ${when(s.pick)})` : row0,
      o1, conf, ...verdicts];
  };

  const COLS = ["agency", `${a.target}'s active head, statement's start`, "O1: the office page's holder, start",
    "confirmed to the head's title", ...RULES];
  const mine = scored.filter(hasRow);
  const others = scored.filter((s) => !hasRow(s) && s.pick !== null);

  const kept = (r: (typeof RULES)[number], way: keyof Verdict): string[] => active.flatMap((h) => {
    const s = scored.find((x) => x.pick?.qid === h.qid && h.role_title === `Head of ${label(x.evidence.agency)}`);
    return s?.rules[r]?.[way] === true ? [h.full_name] : [];
  });
  const keptText = (r: (typeof RULES)[number]): string[] => {
    const same = kept(r, "ifSame"), other = kept(r, "ifOther");
    return same.length === other.length ? [String(same.length), same.join(", ")]
      : [`${same.length} or ${other.length}`, `${same.join(", ")}; the second count leaves out ${same.filter((n) => !other.includes(n)).join(", ")}`];
  };
  const left = (r: (typeof RULES)[number]): string => {
    const n = (way: keyof Verdict) => mine.filter((s) => s.rules[r]?.[way] !== true).length;
    return n("ifSame") === n("ifOther") ? String(n("ifSame")) : `${n("ifSame")} or ${n("ifOther")}`;
  };

  const withOffice = scored.filter((s) => (s.evidence.offices ?? []).length > 0);
  const o1s = scored.filter((s) => s.o1 !== null);
  const o1NoQid = o1s.filter((s) => s.o1 !== null && byQid(s.o1.qid) === null);
  const o1NoName = o1s.filter((s) => s.o1 !== null && nameRows(s.o1)?.length === 0);
  const headLike = scored.flatMap((s) => s.confirmed.filter((n) => n.headTitle || looksLikeHead(n.position_title))
    .map((n) => ({ s, n })));
  const matchedAgencies = scored.filter((s) => s.confirmed.some((n) => n.headTitle));

  const out: string[] = [];
  const p = (...lines: string[]) => out.push(...lines, "");
  p(`# Agency heads, the evidence side by side (FIX-1527)`);
  p(`The rows were read on ${a.target} at ${a.store.read_at}; Wikidata was read from ${a.requests[0]?.at ?? "–"} to ${a.requests.at(-1)?.at ?? "–"}, ${a.requests.length} requests. "Today" is ${a.today} (UTC). Nothing was repaired, and this file recommends nothing. Every binding as read is in the .json beside it.`);
  if (a.skipped.length > 0) p(`**Skipped:** ${a.skipped.map((s) => `${s.kind} ${s.agency} (${s.why})`).join("; ")}.`);

  p("## The properties, in Wikidata's words");
  const written = (prop: string) => a.store.heads.filter((h) => h.edges.some((e) => e.position_property === prop)).length;
  p(...table(["property", "English label", "description", "rows it has written"],
    NAMED_PROPS.map((prop) => {
      const b = a.requests.find((r) => r.kind === "properties")?.bindings.find((x) => qidOf(x.property) === prop);
      return [prop, b?.propertyLabel?.value ?? "none", b?.propertyDescription?.value ?? "",
        ["P1037", "P2388", "P39"].includes(prop) ? "not mapped" : String(written(prop))];
    })));

  p(`## R0 beside ${a.target}'s rows`);
  p(`R0 picks ${g.pickQids.length} people; ${g.activeQids.length} \`Head of\` rows read active. Active and not picked: ${g.onlyStore.length}. Picked and not active: ${g.onlyR0.length}.${g.skipped.length > 0 ? ` Not asked: ${g.skipped.join(", ")}.` : ""}${scoring ? "" : " **Over 3 apart, so no rule is scored.**"}`);
  const gRows = [...g.onlyStore.map((q) => ["active, not picked", q]), ...g.onlyR0.map((q) => ["picked, not active", q])].map(([side, q]) => {
    const h = byQid(q as string);
    const at = scored.filter((s) => (s.evidence.pass ?? []).some((x) => x.qid === q));
    return [side as string, `${h?.full_name ?? at[0]?.evidence.pass?.find((x) => x.qid === q)?.label ?? q} (${q})`,
      h === null ? "no row" : `${h.role_title}, ${h.is_active ? "active" : "not active"}`,
      at.map((s) => `${label(s.evidence.agency)}: ${(s.evidence.pass ?? []).filter((x) => x.qid === q)
        .map((x) => `${x.prop} ${x.start ?? "no start"} → ${x.end ?? "no end"}`).join(", ")}`).join("; ")];
  });
  if (gRows.length > 0) p(...table(["difference", "person", "row", "the statements"], gRows));

  p("## The agencies with a `Head of` row");
  p("A rule's cell says whether it keeps the row's active head. `not R0's pick` means the row is active and today's statements no longer pick it.");
  p(...table(COLS, mine.map(line)));
  p("## Other agencies where R0 picks someone");
  p(...(others.length === 0 ? ["None."] : table(COLS, others.map(line))));

  p("## The counts");
  if (scoring) p(...table(["rule", `of ${active.length} active heads, kept`, "who", `of ${mine.length} agencies with a row, left with no head`],
    RULES.map((r) => [r, ...keptText(r), left(r)])));
  p(...table(["count", "n", "which"], [
    ["agencies asked", String(scored.length), ""],
    ["name an office (P2388)", String(withOffice.length), withOffice.map((s) => label(s.evidence.agency)).join(", ")],
    ["the office page names a serving holder (O1)", String(o1s.length), o1s.map((s) => label(s.evidence.agency)).join(", ")],
    ["of those, no officials row by Q id", String(o1NoQid.length), o1NoQid.map((s) => `${label(s.evidence.agency)} ${s.o1 === null ? "" : nameOf(s.o1)}`).join(", ")],
    ["of those, no officials row by name", a.names === null ? "unread" : String(o1NoName.length), o1NoName.map((s) => `${label(s.evidence.agency)} ${s.o1 === null ? "" : nameOf(s.o1)}`).join(", ")],
    ["T matched a confirmed title", String(matchedAgencies.length), matchedAgencies.map((s) => label(s.evidence.agency)).join(", ")],
  ]));

  p("### The office page's holders and their rows");
  p(...table(["agency", "office", "holder, start", "row by Q id", "rows by name"], o1s.map((s) => {
    const o = s.o1 as Statement;
    const q = byQid(o.qid), n = nameRows(o);
    return [label(s.evidence.agency), (s.evidence.offices ?? []).map(officeName).join("; "),
      `${nameOf(o)}, ${when(o)}`, q === null ? "none" : `${q.role_title}, ${q.is_active ? "active" : "not active"}`,
      n === null ? "unread" : `${n.length}${n.length === 0 ? "" : `: ${n.map((r) => `${r.role_title ?? "no title"} (${r.source ?? "no source"}, ${r.is_active ? "active" : "not active"})`).join("; ")}`}`];
  })));

  p("### Confirmed titles that begin like a head's");
  p("T compares the title with the English label of the office the agency names.");
  p(...table(["agency", "nominee", "title", "confirmed", "T", "the office's label"], headLike.map(({ s, n }) =>
    [label(s.evidence.agency), n.name ?? "", n.position_title ?? "", n.occurred_at ?? "", n.headTitle ? "match" : "no",
      (s.evidence.offices ?? []).map(officeName).join("; ")])));

  p(`## ${ASKED_ITEM}`);
  const item = a.requests.find((r) => r.kind === "item")?.bindings ?? [];
  p(...(item.length === 0 ? ["Wikidata returned nothing for it: no label, no description, no P31, no redirect."]
    : table(["what", "value"], item.map((b) => [`${b.what?.value ?? ""}${b.value?.["xml:lang"] === undefined ? "" : ` (${b.value["xml:lang"]})`}`,
      b.valueLabel === undefined ? qidOf(b.value) : `${b.valueLabel.value} (${qidOf(b.value)})`]))));
  const itemStatements = scored.flatMap((s) => [...(s.evidence.page ?? []), ...(s.evidence.holders ?? [])]
    .filter((x) => x.qid === ASKED_ITEM).map((x) => `${label(s.evidence.agency)} ${x.prop}: ${when(x)} → ${x.end ?? "no end"}, rank ${x.rank}, ${x.human === null ? "human not asked" : x.human ? "a human" : "not a human"}`));
  p(itemStatements.length === 0 ? "No agency's page names it." : `The statements that name it: ${itemStatements.join("; ")}.`);

  p(`## The appointment edges on ${a.target}`);
  p(...table(["source", "edges", "open", "is_current true", "true and ended", "the five commonest ended_at days"],
    Object.entries(a.store.edge_counts).map(([src, c]) => [src, String(c.edges), String(c.open), String(c.is_current_true),
      String(c.is_current_true_and_ended), c.ended_days.map((d) => `${d.day} (${d.n})`).join(", ")])));
  const ended = active.flatMap((h) => h.edges.filter((e) => h.role_title === `Head of ${e.agency}` && e.ended_at !== null).map((e) => ({ h, e })));
  const lastRun = a.store.runs[0]?.started_at.slice(0, 10) ?? null;
  p(`Of the ${active.length} active heads, ${ended.length} have an edge that reads ended: ${ended.map(({ h, e }) => `${h.full_name} ${e.ended_at}`).join(", ") || "none"}. The last run started ${a.store.runs[0]?.started_at ?? "–"}; ${ended.filter(({ e }) => e.ended_at === lastRun).length} of them end on that day.`);

  p("## The Deputy Head rows (FIX-1491)");
  const deputies = a.store.heads.filter((h) => /^Deputy Head of /.test(h.role_title ?? ""));
  p(`${deputies.length} rows, ${deputies.filter((h) => h.is_active).length} active.`);
  return out.join("\n").trimEnd() + "\n";
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** db-query prints a SET line, or a banner, before the row. */
export function rowOf<T>(text: string): T {
  const at = text.indexOf("{");
  if (at < 0) throw new Error("no jsonb row in the file");
  return JSON.parse(text.slice(at)) as T;
}

/** Pretty at the top, one line a binding: every binding is kept, and the file stays readable in a diff. */
export function evidenceJson(a: Audit): string {
  const requests = a.requests.map(({ bindings, ...r }) =>
    `    ${JSON.stringify(r).slice(0, -1)},"bindings":[${bindings.length === 0 ? "" : `\n${bindings.map((b) => `      ${JSON.stringify(b)}`).join(",\n")}\n    `}]}`);
  const lines = <T>(xs: T[]): string => (xs.length === 0 ? "[]" : `[\n${xs.map((x) => `      ${JSON.stringify(x)}`).join(",\n")}\n    ]`);
  const { agencies, heads, nominations, ...rest } = a.store;
  const store = `{\n    "agencies": ${lines(agencies)},\n    "heads": ${lines(heads)},\n    "nominations": ${lines(nominations)},\n    ${Object.entries(rest).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n    ")}\n  }`;
  return `{\n  "today": ${JSON.stringify(a.today)},\n  "target": ${JSON.stringify(a.target)},\n  "store": ${store},\n  "names_read_at": ${JSON.stringify(a.namesReadAt)},\n  "names": ${a.names === null ? "null" : lines(a.names)},\n  "skipped": ${JSON.stringify(a.skipped)},\n  "requests": [\n${requests.join(",\n")}\n  ]\n}\n`;
}

function argValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i < 0 ? null : argv[i + 1] ?? null;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const storeFile = argValue(argv, "--store"), outDir = argValue(argv, "--out");
  const from = argValue(argv, "--from"), namesFile = argValue(argv, "--names");
  if (storeFile === null || outDir === null) {
    console.error("Usage: tsx src/scripts/agency-heads-evidence.ts --store <file> --out <dir> [--from <evidence.json>] [--names <file>] [--target <name>]");
    process.exit(2);
  }
  const store = rowOf<Store>(readFileSync(storeFile, "utf8"));
  const saved = from === null ? null : rowOf<Audit>(readFileSync(from, "utf8"));
  const names = namesFile === null ? null : rowOf<{ read_at: string; rows: NameRow[] }>(readFileSync(namesFile, "utf8"));
  const { requests, skipped } = saved ?? (await askWikidata(store));
  const today = saved?.today ?? new Date().toISOString().slice(0, 10);
  const audit: Audit = {
    today, store, names: names?.rows ?? null, namesReadAt: names?.read_at ?? null, requests, skipped,
    target: argValue(argv, "--target") ?? "prod",
  };

  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, `${today}-agency-heads-evidence`);
  writeFileSync(`${base}.json`, evidenceJson(audit));
  const missing = new Set(skipped.map((s) => s.agency));
  const text = auditText(audit);
  writeFileSync(`${base}.md`, text);
  console.info(text);
  const scored = evidenceFrom(store, requests).map((ev) => score(ev, store.nominations, today));
  console.info(`O1's holders, for the name read: ${JSON.stringify([...new Set(scored.flatMap((s) => (s.o1?.label ? [normalizeName(s.o1.label)] : [])))])}`);
  console.info(`wrote ${base}.md and .json; ${requests.length} requests, ${missing.size} skipped`);
  if (missing.size > 5) {
    console.error("More than 5 agencies skipped: the Wikidata half is not whole.");
    process.exit(1);
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
