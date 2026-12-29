/**
 * cc-521: what each clerk's word for a bill says of it, every word of the three
 * feeds with its answer (read 2026-12-29, 69,094 matters;
 * docs/audits/2026-12-29-legistar-bill-states.md has the counts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { matterStatusToProposalStatus, matterToProposalRow } from "./mappers";
import type { LegistarMatter } from "./types";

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

test("every word the three clerks use has the answer the census gave it", () => {
  assert.equal(Object.values(CENSUS).flat().length, 41);
  for (const [status, words] of Object.entries(CENSUS)) for (const word of words) assert.equal(matterStatusToProposalStatus(word), status, word);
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
