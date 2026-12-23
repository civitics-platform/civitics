/**
 * cc-457 — the six rules over one planted agency of each shape. No network, no
 * database: the evidence is built from planted bindings, the way the script
 * builds it from Wikidata's.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  auditText, evidenceFrom, normalizeName, o1Holder, parseDate, reproduction, samePerson, score, titleIsHeads,
  type Binding, type Scored, type Store, type StoreNomination, type Verdict, type WikidataRequest,
} from "./agency-heads-evidence";

const TODAY = "2026-12-23";
const ENTITY = "http://www.wikidata.org/entity/";
const AGENCY = "Q1";

interface Person { q: string; name?: string; start?: string; end?: string }
interface Plant {
  heads: Person[];
  office?: string;
  /** P39 statements for the office; absent = the agency names no office */
  holders?: Person[];
  confirmed?: Array<{ name: string; title: string; on: string }>;
  notHuman?: boolean;
}

const term = (value: string) => ({ value });
const stamp = (d: string | undefined) => (d === undefined ? undefined : term(`${d}T00:00:00Z`));
const person = (p: Person): Binding => ({
  person: term(ENTITY + p.q), personLabel: p.name === undefined ? undefined : term(p.name),
  start: stamp(p.start), end: stamp(p.end),
});

function plant(p: Plant): { store: Store; requests: WikidataRequest[]; scored: Scored } {
  const agency = term(ENTITY + AGENCY);
  const req = (kind: WikidataRequest["kind"], bindings: Binding[]): WikidataRequest =>
    ({ kind, agencies: [AGENCY], at: "2026-12-23T00:00:00Z", ms: 1, bindings });
  const requests = [
    // The label service prints the Q id where there is no English label.
    req("pass", p.heads.map((h) => ({ ...person({ ...h, name: h.name ?? h.q }), posProperty: term("P488") }))),
    req("page", p.heads.map((h) => ({ ...person(h), agency, prop: term("P488"), human: term(String(p.notHuman !== true)),
      rank: term("http://wikiba.se/ontology#NormalRank") }))),
    req("office", p.office === undefined ? [] : [{ agency, office: term(`${ENTITY}Q2`), officeLabel: term(p.office) }]),
    ...(p.office === undefined ? [] : [req("holders", (p.holders ?? []).map((h) => ({ ...person(h), agency })))]),
  ];
  const nominations: StoreNomination[] = (p.confirmed ?? []).map((c) => ({
    agency: "AAA", agency_id: "a", official_id: "o", name: c.name, position_title: c.title, occurred_at: c.on,
    ended_at: null, is_current: true, strength: 1, derived_at: null,
  }));
  const store: Store = {
    read_at: TODAY, agencies: [{ id: "a", acronym: "AAA", name: "Agency A", wikidata_id: AGENCY }],
    heads: [], nominations, edge_counts: {}, runs: [],
  };
  const ev = evidenceFrom(store, requests)[0];
  assert.ok(ev);
  return { store, requests, scored: score(ev, nominations, TODAY) };
}

const verdicts = (s: Scored): Record<string, boolean | Verdict | null> =>
  Object.fromEntries(Object.entries(s.rules).map(([k, v]) => [k, v !== null && v.ifSame === v.ifOther ? v.ifSame : v]));

test("a lone statement with no start: R0 current, R1 and every rule on it not", () => {
  const { scored } = plant({ heads: [{ q: "Q10", name: "Penny Pritzker" }] });
  assert.equal(scored.pick?.qid, "Q10");
  assert.deepEqual(verdicts(scored), { R0: true, R1: false, R2a: false, R2b: false, R3: false, R4: false });
});

test("a 2021 start with no end, the person's own page ended: R2a and R2b not", () => {
  const { scored } = plant({
    heads: [{ q: "Q10", name: "Deb Haaland", start: "2021-03-16" }], office: "United States Secretary of the Interior",
    holders: [{ q: "Q10", name: "Deb Haaland", start: "2021-03-16", end: "2025-01-20" }, { q: "Q11", name: "Doug Burgum", start: "2025-02-01" }],
  });
  assert.deepEqual(verdicts(scored), { R0: true, R1: true, R2a: false, R2b: false, R3: true, R4: false });
  assert.equal(scored.o1?.qid, "Q11");
});

test("a 2025 start, then another person confirmed to the office's title: R3 and R4 not", () => {
  const { scored } = plant({
    heads: [{ q: "Q10", name: "Kristi Noem", start: "2025-01-25" }], office: "United States Secretary of Homeland Security",
    holders: [{ q: "Q10", name: "Kristi Noem", start: "2025-01-25" }],
    confirmed: [{ name: "Markwayne Mullin", title: "Secretary of Homeland Security.", on: "2026-03-23" }],
  });
  assert.deepEqual(verdicts(scored), { R0: true, R1: true, R2a: true, R2b: true, R3: false, R4: false });
});

test("the confirmed nominee is the same person, or was confirmed on or before the start, or to another title: R3 current", () => {
  const base = { heads: [{ q: "Q10", name: "Kevin Warsh", start: "2026-05-22" }], office: "Chair of the Federal Reserve",
    holders: [{ q: "Q10", name: "Kevin Warsh", start: "2026-05-22" }] };
  for (const c of [
    { name: "KEVIN WARSH", title: "Chair of the Federal Reserve", on: "2026-06-01" },
    { name: "Another Person", title: "Chair of the Federal Reserve", on: "2026-05-22" },
    { name: "Another Person", title: "Vice Chair of the Federal Reserve", on: "2026-06-01" },
  ]) {
    assert.deepEqual(verdicts(plant({ ...base, confirmed: [c] }).scored),
      { R0: true, R1: true, R2a: true, R2b: true, R3: true, R4: true }, JSON.stringify(c));
  }
});

test("an agency with no office: R2a stands on R1, R2b not", () => {
  const { scored } = plant({ heads: [{ q: "Q10", name: "Brooke Rollins", start: "2025-02-13" }] });
  assert.deepEqual(verdicts(scored), { R0: true, R1: true, R2a: true, R2b: false, R3: true, R4: true });
  assert.equal(scored.o1, null);
});

test("an office the person holds no statement for: R2a stands on R1, R2b not", () => {
  const { scored } = plant({ heads: [{ q: "Q10", name: "A B", start: "2025-02-13" }], office: "Administrator of X",
    holders: [{ q: "Q11", name: "C D", start: "2020-01-01", end: "2021-01-01" }] });
  assert.equal(scored.rules.R2a?.ifSame, true);
  assert.equal(scored.rules.R2b?.ifSame, false);
});

test("a same_last_name pair is printed both ways, in R3 and R4", () => {
  const { scored } = plant({
    heads: [{ q: "Q10", name: "Lee Zeldin", start: "2025-01-29" }], office: "Administrator of the Environmental Protection Agency",
    holders: [{ q: "Q10", name: "Lee Zeldin", start: "2025-01-29" }],
    confirmed: [{ name: "Lee M. Zeldin", title: "Administrator of the Environmental Protection Agency", on: "2025-02-01" }],
  });
  assert.equal(scored.confirmed[0]?.person, "same_last_name");
  assert.deepEqual(scored.rules.R3, { ifSame: true, ifOther: false });
  assert.deepEqual(scored.rules.R4, { ifSame: true, ifOther: false });
});

test("a holder with no English label, or who is not a human: R1 not", () => {
  const unnamed = plant({ heads: [{ q: "Q109146906", start: "2021-01-20" }] }).scored;
  assert.equal(unnamed.pick?.label, null);
  assert.deepEqual(verdicts(unnamed), { R0: true, R1: false, R2a: false, R2b: false, R3: false, R4: false });
  assert.equal(plant({ heads: [{ q: "Q10", name: "A Statute", start: "2021-01-20" }], notHuman: true }).scored.rules.R1?.ifSame, false);
});

test("O1 takes the serving holder, never the ended one or one with no start", () => {
  const { scored, requests, store } = plant({ heads: [], office: "Secretary of X",
    holders: [{ q: "Q12", name: "No Start" }, { q: "Q11", name: "Ended", start: "2025-05-01", end: "2026-01-01" }, { q: "Q10", name: "Serving", start: "2025-02-01" }] });
  assert.equal(scored.o1?.qid, "Q10");
  const ev = evidenceFrom(store, requests)[0];
  assert.ok(ev);
  // The day before the end, the ended one still serves, and starts later.
  assert.equal(o1Holder(ev, "2025-12-31")?.qid, "Q11");
});

test("R0 is the pass's rule: newest start first, a past end on the newest means nobody, 15 years drops on the end only", () => {
  const pick = (heads: Person[]) => plant({ heads }).scored.pick?.qid ?? null;
  assert.equal(pick([{ q: "Q10", name: "A", start: "2017-01-01" }, { q: "Q11", name: "B", start: "2021-01-01", end: "2025-01-20" }]), null);
  assert.equal(pick([{ q: "Q10", name: "A" }, { q: "Q11", name: "B", start: "1995-01-01" }]), "Q11");
  assert.equal(pick([{ q: "Q10", name: "A" }, { q: "Q11", name: "B", start: "1995-01-01", end: "1999-01-01" }]), "Q10");
  assert.equal(pick([{ q: "Q10", name: "A" }, { q: "Q11", name: "B" }]), "Q10");
  assert.equal(pick([{ q: "Q10", name: "A", start: "2021-01-01", end: TODAY }]), "Q10");
});

test("a skipped question leaves the rules that read it unread, not false", () => {
  const { store, requests } = plant({ heads: [{ q: "Q10", name: "A B", start: "2025-02-13" }], office: "X", holders: [] });
  const ev = evidenceFrom(store, requests.filter((r) => r.kind !== "holders"))[0];
  assert.ok(ev);
  const s = score(ev, [], TODAY);
  assert.equal(s.rules.R3?.ifSame, true);
  assert.deepEqual([s.rules.R2a, s.rules.R2b, s.rules.R4], [null, null, null]);
});

test("T: outer spaces, a trailing period and a leading 'United States' do not count", () => {
  const office = (label: string) => [{ qid: "Q2", label, rank: null }];
  assert.equal(titleIsHeads(" Secretary of Education. ", office("United States Secretary of Education")), true);
  assert.equal(titleIsHeads("Chairman of the Board", office("Chair of the Board")), false);
  assert.equal(titleIsHeads(null, office("X")), false);
});

test("samePerson decides only equality", () => {
  assert.equal(samePerson("LINDA MCMAHON", "Linda McMahon"), "same");
  assert.equal(samePerson("John King Jr.", "John B. King Jr."), "same_last_name");
  assert.equal(samePerson("Todd Blanche", "Pam Bondi"), "other");
});

test("G names both sides, and more than 3 apart scores no rule", () => {
  const { store, requests, scored } = plant({ heads: [{ q: "Q10", name: "A B", start: "2025-02-13" }] });
  const head = (q: string) => ({ id: q, full_name: `Name ${q}`, role_title: "Head of AAA", is_active: true, updated_at: TODAY,
    qid: q, linked: false, person_page: null, edges: [] });
  store.heads = [head("Q99")];
  const g = reproduction(store, [scored]);
  assert.deepEqual([g.onlyStore, g.onlyR0], [["Q99"], ["Q10"]]);
  const audit = { today: TODAY, store, names: null, namesReadAt: null, requests, skipped: [], target: "prod" };
  assert.doesNotMatch(auditText(audit), /no rule is scored/);
  store.heads = ["Q96", "Q97", "Q98"].map(head);
  assert.match(auditText(audit), /no rule is scored/);
});

test("the two copied helpers are the pipeline's, to the letter", () => {
  const file = (p: string) => readFileSync(join(__dirname, p), "utf8").replace(/\r\n/g, "\n");
  const body = (src: string, name: string) => src.match(new RegExp(`function ${name}\\([^]*?\\n}\\n`))?.[0];
  const pipeline = file("../pipelines/agency-leadership/index.ts"), script = file("agency-heads-evidence.ts");
  for (const name of ["normalizeName", "parseDate"]) {
    assert.ok(body(pipeline, name));
    assert.equal(body(script, name), body(pipeline, name));
  }
  assert.equal(normalizeName("Lee M. Zeldin"), "leemzeldin");
  assert.equal(parseDate("2025-01-29T00:00:00Z"), "2025-01-29");
});
