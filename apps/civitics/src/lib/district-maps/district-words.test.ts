// cc-458 L2–L4 — the district page's header number, its card line and its
// empty list. The values are the clone's (2026-12-23).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cardDistrictLine, headerNumber, nobodyLine } from "./district-words";

describe("the header's number", () => {
  it("congressional: no leading zero, At-large for 00, Delegate for 98", () => {
    assert.equal(headerNumber("congressional", "06"), "District 6");
    assert.equal(headerNumber("congressional", "12"), "District 12");
    assert.equal(headerNumber("congressional", "10"), "District 10");
    assert.equal(headerNumber("congressional", "00"), "At-large");
    assert.equal(headerNumber("congressional", "98"), "Delegate");
  });

  it("legislative: as stored", () => {
    assert.equal(headerNumber("upper", "026"), "District 026");
    assert.equal(headerNumber("lower", "098"), "District 098");
    assert.equal(headerNumber("lower", "000"), "District 000");
    assert.equal(headerNumber(null, "06"), "District 06");
  });

  it("no number, no line", () => {
    assert.equal(headerNumber("congressional", null), null);
    assert.equal(headerNumber("upper", ""), null);
  });
});

describe("the card's district line", () => {
  it("says District once, whatever the stored name says", () => {
    assert.equal(cardDistrictLine("upper", "26"), "District 26");
    assert.equal(cardDistrictLine("lower", "District 6"), "District 6");
    assert.equal(cardDistrictLine("lower", "district 6"), "district 6");
    assert.equal(cardDistrictLine("upper", "Worcester and Middlesex"), "District Worcester and Middlesex");
  });

  it("is absent on a congressional page, and with no stored name", () => {
    assert.equal(cardDistrictLine("congressional", "District 6"), null);
    assert.equal(cardDistrictLine("upper", null), null);
    assert.equal(cardDistrictLine("upper", " "), null);
  });
});

describe("a list with nobody in it", () => {
  it("names the seat, or the link that may have missed", () => {
    assert.equal(nobodyLine("congressional"), "No sitting member is on record for this seat.");
    for (const chamber of ["upper", "lower"]) {
      assert.match(nobodyLine(chamber), /^No active officials are currently linked to this district\./);
      assert.doesNotMatch(nobodyLine(chamber), /Massachusetts|Vermont|New Hampshire/);
    }
  });
});
