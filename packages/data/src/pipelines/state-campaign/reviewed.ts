/**
 * Illinois committees a person has said are an official's own, where the rule of
 * committeesOf (plan.ts) stops at the name (cc-523 A, B, C).
 *
 * A row stands in for the name check and for nothing else. The run takes it only
 * while the state's candidate record on that committee names the official's
 * office, district and party, with an election for the seat. Otherwise the row is
 * refused and printed. What each was decided on:
 * docs/audits/2026-12-28-il-campaign-money-not-loaded.md.
 *
 * Keyed by the OpenStates id: officials.id differs from one database to another.
 */
export interface Reviewed {
  openstates_id: string;
  /** Our name, for a reader; nothing is matched by it. */
  official: string;
  committee: number;
  /** The name on the state's candidate record for the seat, for a reader. */
  candidate: string;
  /** Why the rule stopped. */
  why: string;
  reviewed: string;
}

const BY_CRAIG = "reviewed by Craig, 2026-12-28";

export const REVIEWED: readonly Reviewed[] = [
  { openstates_id: "ocd-person/4c05af2c-7756-4002-a45d-cc9f2f5acbfd", official: "Dee Avelar", committee: 35761, candidate: "Dagmara Avelar", why: "first name differs", reviewed: BY_CRAIG },
  { openstates_id: "ocd-person/b79ed17d-30a6-4d03-af90-ad3b34610395", official: "Omar Williams", committee: 35462, candidate: "Jawaharial Williams", why: "first name differs", reviewed: BY_CRAIG },
  // The files do not say Lisa. ilga.gov/House/Members gives District 2 as Elizabeth "Lisa" Hernandez, read 2026-12-30.
  { openstates_id: "ocd-person/b6ebf45f-ac97-423b-b5c3-eba0a5766a8d", official: "Lisa Hernandez", committee: 16776, candidate: "Elizabeth Hernandez", why: "first name differs", reviewed: BY_CRAIG },
  { openstates_id: "ocd-person/384c08f3-49fd-45a7-bb7b-5689bdeae7a7", official: "C.D. Davidsmeyer", committee: 24969, candidate: "Christopher Davidsmeyer", why: "first name differs", reviewed: BY_CRAIG },
  { openstates_id: "ocd-person/d01a10b0-e391-4c65-ba1f-304ee6130f5c", official: "Ram Villivalam", committee: 34224, candidate: "Ram Villivalim", why: "surname spelled another way", reviewed: BY_CRAIG },
  { openstates_id: "ocd-person/16483678-e06e-4551-8cec-266335b56fff", official: "Suzy Glowiak Hilton", committee: 25613, candidate: "Suzanne Glowiak Hilton", why: "the committee is tied to two names", reviewed: BY_CRAIG },
  { openstates_id: "ocd-person/d868bc8f-f51c-4f5b-a9a3-3608b8b44b29", official: "Jason Plummer", committee: 22279, candidate: "Jason Plummer", why: "the committee is tied to two names", reviewed: BY_CRAIG },
];
