/**
 * cc-459 decisions A and C: `headOf` over the audit's own answers (prod and
 * Wikidata of 2026-12-23), and over one planted agency of each shape.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  evidenceFrom, headOf, officeTitle, personName, score,
  type Confirmation, type Evidence, type NotHead, type Statement, type StoreAgency, type StoreNomination, type WikidataRequest,
} from "./rule";

const TODAY = "2026-12-23";

// ── the audit, replayed ─────────────────────────────────────────────────────

interface AuditFile {
  today: string;
  store: { agencies: StoreAgency[]; heads: Array<{ qid: string | null; role_title: string | null; is_active: boolean }>; nominations: StoreNomination[] };
  requests: WikidataRequest[];
}
const audit = JSON.parse(readFileSync(
  join(__dirname, "../../../../../docs/audits/2026-12-23-agency-heads-evidence.json"), "utf8")) as AuditFile;
const replayed = evidenceFrom(audit.store, audit.requests)
  .map((ev) => ({ ev, at: ev.agency.acronym ?? ev.agency.name, v: headOf(ev, audit.store.nominations, audit.today) }));
const verdictAt = (at: string) => {
  const hit = replayed.find((r) => r.at === at);
  assert.ok(hit, at);
  return hit;
};

test("A: the audit's answers give the six", () => {
  assert.deepEqual(replayed.filter((r) => r.v.current).map((r) => [r.at, r.v.top?.label]).sort(), [
    ["DOD", "Pete Hegseth"], ["DOE", "Chris Wright"], ["DOS", "Marco Rubio"],
    ["EPA", "Lee Zeldin"], ["FRS", "Kevin Warsh"], ["USDA", "Brooke Rollins"],
  ]);
});

test("A: each of the other 13 fails for the reason the audit prints", () => {
  const noStart: NotHead[] = ["no start", "no office statement in force"];
  const expected: Record<string, NotHead[]> = {
    DHS: ["no office statement in force", "another person confirmed since"],
    DOI: ["no office statement in force"],
    DOJ: ["no office statement in force", "another person confirmed since"],
    DOL: ["no office statement in force", "another person confirmed since"],
    DOT: noStart, ED: noStart, FDIC: noStart, HUD: noStart, SBA: noStart,
    EEOC: ["no office statement in force"],
    NRC: ["no office named"],
    VA: ["no office statement in force"],
  };
  for (const [at, fails] of Object.entries(expected)) assert.deepEqual(verdictAt(at).v.fails, fails, at);
  // DOC's one statement is Pritzker's, and Wikidata has withdrawn it.
  assert.equal(verdictAt("DOC").v.top, null);
  assert.equal(verdictAt("DOC").v.current, false);

  const heads = audit.store.heads.filter((h) => h.is_active && /^Head of /.test(h.role_title ?? "")).map((h) => (h.role_title ?? "").slice(8));
  assert.equal(heads.length, 19);
  assert.deepEqual(heads.filter((at) => !verdictAt(at).v.current).sort(), [...Object.keys(expected), "DOC"].sort());
});

test("A: is the audit's R2b and R3 together, at every agency", () => {
  for (const { ev, at, v } of replayed) {
    const s = score(ev, audit.store.nominations, audit.today);
    assert.equal(v.current, s.rules.R2b?.ifSame === true && s.rules.R3?.ifSame === true, at);
  }
});

test("C: Burrows' name is the one kept for every language", () => {
  const top = verdictAt("EEOC").v.top;
  assert.equal(top?.qid, "Q109146906");
  assert.equal(top.label, null);
  assert.equal(personName(top), "Charlotte Burrows");
});

// ── one planted agency of each shape ────────────────────────────────────────

const said = (qid: string, over: Partial<Statement> = {}): Statement => ({
  prop: "P488", qid, office: null, label: `Name ${qid}`, mulLabel: null, human: true,
  start: "2025-02-01", startPrecision: 11, end: null, rank: "normal", ...over,
});
const held = (qid: string, over: Partial<Statement> = {}): Statement => said(qid, { prop: "P39", office: "O1", human: null, ...over });
const agency: StoreAgency = { id: "a", acronym: "AAA", name: "Agency A", wikidata_id: "Q1" };
const planted = (over: Partial<Evidence>): Evidence => ({
  agency, pass: null, page: [said("Q10")], offices: [{ qid: "O1", label: "United States Secretary of X", rank: "normal" }],
  holders: [held("Q10")], ...over,
});
const confirmed = (name: string, on: string, title = "Secretary of X"): Confirmation =>
  ({ agency_id: "a", name, position_title: title, occurred_at: on });
const fails = (over: Partial<Evidence>, noms: Confirmation[] = []) => headOf(planted(over), noms, TODAY).fails;

test("A: every condition holding is current", () => {
  assert.deepEqual(headOf(planted({}), [], TODAY), { top: said("Q10"), current: true, fails: [], overruledBy: null });
});

test("A: a deprecated newest statement is skipped and the next is judged", () => {
  const v = headOf(planted({ page: [said("Q11", { start: "2026-01-01", rank: "deprecated" }), said("Q10")] }), [], TODAY);
  assert.equal(v.top?.qid, "Q10");
  assert.equal(v.current, true);
});

test("A: only the newest-starting statement is judged; nobody older takes its place", () => {
  const v = headOf(planted({ page: [said("Q10"), said("Q11", { start: "2026-01-01", end: "2026-06-01" })] }), [], TODAY);
  assert.equal(v.top?.qid, "Q11");
  assert.equal(v.current, false);
});

test("A: an agency with no office has no current head, nor one whose only office is deprecated", () => {
  assert.deepEqual(fails({ offices: [], holders: [] }), ["no office named"]);
  assert.deepEqual(fails({ offices: [{ qid: "O1", label: "X", rank: "deprecated" }] }), ["no office named"]);
});

test("A: the office statement must be standing, in force, and for an office the agency still names", () => {
  const no: NotHead[] = ["no office statement in force"];
  assert.deepEqual(fails({ holders: [held("Q10", { rank: "deprecated" })] }), no);
  assert.deepEqual(fails({ holders: [held("Q10", { end: "2026-01-01" })] }), no);
  assert.deepEqual(fails({ holders: [held("Q11")] }), no);
  assert.deepEqual(fails({ holders: [held("Q10", { office: "O2" })] }), no);
  assert.deepEqual(fails({ holders: [held("Q10", { end: "2026-01-01", start: "2020-01-01" }), held("Q10")] }), []);
});

test("A: an end after today still serves; an end today, or before, does not", () => {
  assert.deepEqual(fails({ page: [said("Q10", { end: "2026-12-24" })], holders: [held("Q10", { end: "2026-12-24" })] }), []);
  assert.deepEqual(fails({ page: [said("Q10", { end: TODAY })] }), ["ended"]);
  assert.deepEqual(fails({ holders: [held("Q10", { end: TODAY })] }), ["no office statement in force"]);
});

test("A: no start, no human, no name", () => {
  assert.deepEqual(fails({ page: [said("Q10", { start: null })] }), ["no start"]);
  assert.deepEqual(fails({ page: [said("Q10", { human: false })] }), ["not a human"]);
  assert.deepEqual(fails({ page: [said("Q10", { label: null })] }), ["no name"]);
  assert.deepEqual(fails({ page: [said("Q10", { label: null, mulLabel: "Name Q10" })] }), []);
});

test("A: a confirmation of another person to the head's title after the start overrules, and nothing else does", () => {
  const v = headOf(planted({}), [confirmed("Another Person", "2026-03-01")], TODAY);
  assert.deepEqual(v.fails, ["another person confirmed since"]);
  assert.equal(v.overruledBy?.name, "Another Person");
  for (const [why, n] of [
    ["the same person", confirmed("NAME Q10", "2026-03-01")],
    ["the same last name is not decided", confirmed("Another Q10", "2026-03-01")],
    ["on the start's day", confirmed("Another Person", "2025-02-01")],
    ["before the start", confirmed("Another Person", "2025-01-01")],
    ["to another title", confirmed("Another Person", "2026-03-01", "Deputy Secretary of X")],
    ["at another agency", { ...confirmed("Another Person", "2026-03-01"), agency_id: "b" }],
  ] as Array<[string, Confirmation]>) assert.deepEqual(fails({}, [n]), [], why);
});

test("the office's name drops a leading United States, and nothing else", () => {
  const name = (label: string | null) => officeTitle({ qid: "O1", label, rank: null });
  assert.equal(name("United States Secretary of the Interior"), "Secretary of the Interior");
  assert.equal(name("United States Attorney General"), "Attorney General");
  assert.equal(name("Administrator of the Environmental Protection Agency"), "Administrator of the Environmental Protection Agency");
  assert.equal(name(null), null);
});
