/**
 * cc-521: what each clerk's word for a bill says of it, every word of the three
 * feeds with its answer: the 41 their 69,094 matters carry, and the 24 more of
 * the clerks' own lists (<client>/MatterStatuses), read 2026-12-29;
 * docs/audits/2026-12-29-legistar-bill-states.md has the counts. And the
 * re-read of every bill we hold, over a planted feed and an in-memory store. Its
 * SQL is proved on the clone, in bill-states.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { noDatabase } from "../../__tests__/lib/no-database";
import { STATES_BUDGET, type CityStates, type NewState, type StoredState } from "./bill-states";
import { runLegistarBillsPipeline, type BillsOptions } from "./bills";
import { LegistarClient } from "./client";
import { matterStatusToProposalStatus, matterToProposalRow } from "./mappers";
import type { LegistarMatter } from "./types";

noDatabase();

const CENSUS: Readonly<Record<string, readonly string[]>> = {
  enacted: ["Passed", "Approved", "Confirmed", "Adopted"],
  failed: ["Rejected", "Did Not Pass", "Failed", "Disapproved"],
  withdrawn: ["Withdrawn"],
  vetoed: ["Vetoed"],
  in_committee: ["Heard in Committee", "In Committee", "Not heard in Committee"],
  // The word does not say what became of the bill, or says it is on its way.
  introduced: [
    "Agenda Ready", "Filed", "Filed with City Clerk", "Discussed and Filed", "Killed", "Retired", "Rescinded", "Granted", "Heard", "Proposed",
    "Committee Agenda Ready", "Full Council Agenda Ready", "Pending Committee Action", "Scheduled for Committee Hearing", "To be Scheduled for Public Hearing",
    "Mayors Office", "Litigation-Attorney", "New Business", "Unfinished Business", "Unfinished Business-Final Passage", "Special Order", "Consent Agenda",
    "First Reading", "First Reading, Consent", "Final Passage, Consent", "For Immediate Adoption", "30 Day Rule", "30 Day Rule Pending Approval As To Form",
  ],
};

/** On a clerk's list, and on no matter. */
const UNUSED: typeof CENSUS = {
  enacted: ["Passed at Full Council"],
  tabled: ["Tabled"],
  in_committee: ["Held", "Referred"],
  introduced: [
    // The mayor struck a line of a bill that stands.
    "Vetoed - Line Item",
    "Introduction & Referral Ready", "Submitted for Mayor's Signature", "Voted out of Commitee", "Returned to Clerk", "Attested by City Clerk", "Reported to Council",
    "Public Hearing", "Second Reading", "Items Associated with Public Hearings", "Introduced", "Called From Committee", "Received", "Imperative Agenda", "Recorded",
    "Unfinished Business-First Reading", "Litigation-Labor", "Litigation - Plaintiff", "Litigation - Defendant", "Litigation - Existing",
  ],
};

test("every word the three clerks use has the answer the census gave it", () => {
  assert.deepEqual([CENSUS, UNUSED].map((c) => Object.values(c).flat().length), [41, 24]);
  for (const census of [CENSUS, UNUSED]) for (const [status, words] of Object.entries(census)) for (const word of words) assert.equal(matterStatusToProposalStatus(word), status, word);
});

test("a no that holds a yes is a no; only a veto is a veto; a bill put off with no day is tabled", () => {
  const says = (...words: string[]) => words.map(matterStatusToProposalStatus);
  assert.deepEqual(says("Not Adopted", "Not Confirmed", "NOT APPROVED", "Not Passed", "Denied", "Failed to Pass"), Array(6).fill("failed"));
  assert.deepEqual(says("Passed as Amended", "Adopted as Amended", "ENACTED"), Array(3).fill("enacted"));
  assert.deepEqual(says("Tabled", "Postponed Indefinitely", "Indefinitely Postponed"), Array(3).fill("tabled"));
  assert.deepEqual(says("Vetoed by Mayor", "Withdrawn by Sponsor"), ["vetoed", "withdrawn"]);
  assert.deepEqual(says("Postponed", "Referred", "Held in Committee", "Signed", "", "A word nobody has written"), ["introduced", "in_committee", "in_committee", "signed", "introduced", "introduced"]);
  assert.equal(matterStatusToProposalStatus(null), "introduced");
});

test("the clerk's own word is kept with the bill, as the feed has it", () => {
  const row = (MatterStatusName: string | null) => matterToProposalRow({ MatterId: 1, MatterFile: "CB 1", MatterTypeName: "Council Bill (CB)", MatterStatusName } as LegistarMatter, "j", null, "seattle");
  const word = (r: { metadata: object }) => (r.metadata as Record<string, unknown>)["legistar_status"];
  assert.deepEqual([row("Did Not Pass").status, word(row("Did Not Pass"))], ["failed", "Did Not Pass"]);
  assert.equal(word(row(null)), null);
});

// ── the re-read ─────────────────────────────────────────────────────────────

const bill = (matter: number, status: string, word: string | null, client = "seattle"): StoredState => ({ matter, id: `bill-${matter}`, client, status, word });
const OURS = (): Record<string, StoredState[]> => ({
  "legistar:seattle:matter": [bill(1, "introduced", null), bill(2, "vetoed", null), bill(3, "enacted", null), bill(4, "enacted", "Passed"), bill(9, "introduced", null)],
  "legistar:san-francisco:matter": [bill(1, "introduced", null, "sfgov")],
  "legistar:austin:matter": [],
});
const FEED: Readonly<Record<string, ReadonlyArray<readonly [number, string]>>> = {
  seattle: [[9, "Confirmed"], [1, "Adopted"], [2, "Rejected"], [3, "Passed"], [4, "Passed"], [7, "Introduced"]], sfgov: [[1, "Vetoed"]], austintexas: [],
};

interface Log { updated: number; failed: number; metadata: { dry_run: boolean; budget: unknown; failures: Array<{ city: string; why: string; feed: boolean }>; cities: Record<string, CityStates> } }
async function go(ours: Record<string, StoredState[]>, opts: Partial<BillsOptions> = {}, over: { enabled?: boolean; refuse?: RegExp; cut?: number } = {}) {
  const asked: string[] = [], wrote: NewState[] = [], log: unknown[] = [];
  // The one table the run reads of ours besides its store: the switch.
  const db = { from: (table: string) => { assert.equal(table, "pipeline_state"); const q = { select: () => q, eq: (_: string, key: string) => { assert.equal(key, "legistar_bills_apply"); return q; }, maybeSingle: async () => ({ data: { value: { enabled: over.enabled ?? true } }, error: null }) }; return q; } };
  const fetch = async (url: string): Promise<Response> => {
    const u = new URL(url), [, , client, ...rest] = u.pathname.split("/");
    asked.push(`${client}/${rest.join("/")}`);
    assert.equal(u.searchParams.get("$select"), "MatterId,MatterStatusName");
    if (over.refuse?.test(url)) return new Response("Access Denied", { status: 403 });
    return new Response(JSON.stringify(FEED[client!]!.map(([MatterId, MatterStatusName]) => ({ MatterId, MatterStatusName }))));
  };
  await runLegistarBillsPipeline({ states: true, ...opts }, db, {
    feed: (m, budget) => new LegistarClient(m.client, budget, { fetch, sleep: async () => {} }), now: () => new Date("2026-12-29T00:00:00Z"),
    states: {
      read: async (source) => structuredClone(ours[source]!),
      write: async (client, rows) => {
        const now = rows.slice(0, over.cut ?? rows.length);
        for (const r of now) { const b = Object.values(ours).flat().find((x) => x.client === client && x.id === r.id)!; Object.assign(b, { status: r.status, word: r.word }); }
        wrote.push(...now);
        return now.length;
      },
    },
    startSync: async (p: string) => { log.push(p); return "log"; }, completeSync: async (_: string, r: unknown) => { log.push(r); }, failSync: async (_: string, why: string) => { log.push(why); },
  });
  assert.deepEqual([log.length, log[0]], [2, "legistar_bill_states"], "under its own name, so the weekly run's last stays the weekly run's");
  return { asked, wrote, run: log[1] as Log };
}

test("the re-read asks each city for its matters and nothing else, a city whose feed has stopped among them, and writes the state and the word where either differs, the oldest bill first", async () => {
  const ours = OURS(), { asked, wrote, run } = await go(ours);
  assert.deepEqual(asked, ["seattle/Matters", "sfgov/Matters", "austintexas/Matters"]);
  assert.deepEqual(wrote.map((r) => [r.id, r.status, r.word]), [["bill-1", "enacted", "Adopted"], ["bill-2", "failed", "Rejected"], ["bill-3", "enacted", "Passed"], ["bill-9", "enacted", "Confirmed"], ["bill-1", "vetoed", "Vetoed"]]);
  const { not_held, same, word_only, planned, written, moved } = run.metadata.cities["Seattle"]!;
  assert.deepEqual({ not_held, same, word_only, planned, written }, { not_held: 1, same: 1, word_only: 1, planned: 4, written: 4 });
  assert.deepEqual(moved.map((m) => [m.word, m.from, m.to, m.bills]), [["Adopted", "introduced", "enacted", 1], ["Rejected", "vetoed", "failed", 1], ["Confirmed", "introduced", "enacted", 1]]);
  assert.deepEqual([run.updated, run.failed, run.metadata.dry_run, run.metadata.budget], [5, 0, false, { ...STATES_BUDGET }]);

  const again = await go(ours);
  assert.deepEqual([again.wrote, again.run.updated, again.run.metadata.cities["Seattle"]!.same], [[], 0, 5]);
});

test("dry, by the switch or by --dry-run, it counts the same and writes nothing", async () => {
  const applied = (await go(OURS())).run.metadata.cities["Seattle"]!;
  for (const [opts, over] of [[{ dryRun: true }, {}], [{}, { enabled: false }]] as const) {
    const ours = OURS(), { wrote, run } = await go(ours, opts, over), seattle = run.metadata.cities["Seattle"]!;
    assert.deepEqual([wrote, ours, run.metadata.dry_run, run.updated, seattle.written, seattle.planned, seattle.moved], [[], OURS(), true, 0, 0, applied.planned, applied.moved]);
  }
});

test("a ref of the city's that leads to another's row stops the city with nothing written", async () => {
  const ours = OURS();
  ours["legistar:seattle:matter"]!.push(bill(12, "in_committee", null, "congress"));
  const { wrote, run } = await go(ours, { metro: "seattle" });
  assert.deepEqual([wrote, run.failed], [[], 1]);
  assert.match(run.metadata.failures[0]!.why, /matter 12 is bound to bill-12, which is not a bill of seattle: nothing written/);
});

test("a feed that refuses, or a bound met before the last page, writes nothing of that city and leaves the next one alone", async () => {
  const refused = await go(OURS(), {}, { refuse: /seattle/ });
  assert.deepEqual([refused.wrote.map((r) => r.id), refused.run.metadata.failures.map((f) => [f.city, f.feed])], [["bill-1"], [["Seattle", true]]]);
  const spent = await go(OURS(), { metro: "seattle", minutes: -1 });
  assert.deepEqual([spent.asked, spent.wrote, spent.run.metadata.failures[0]!.why], [[], [], "the run's minutes are spent"]);
});

test("a run cut while it writes says how many are left, and the next one writes those", async () => {
  const ours = OURS(), cut = await go(ours, { metro: "seattle" }, { cut: 2 });
  assert.deepEqual([cut.wrote.length, cut.run.failed, cut.run.metadata.failures[0]!.why], [2, 1, "2 rows were not written: run it again"]);
  assert.deepEqual((await go(ours, { metro: "seattle" })).wrote.map((r) => r.id), ["bill-3", "bill-9"]);
});
