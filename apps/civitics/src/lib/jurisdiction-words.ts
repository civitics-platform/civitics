/**
 * The plural of a jurisdiction type's label (cc-472 D): a state's page headed
 * its counties "Countys", because the page put an "s" on the label.
 *
 * Every `type` the jurisdictions table holds has its word here (seven on the
 * clone, 2026-12-25). A type with no entry keeps the appended "s".
 */
const TYPE_PLURALS: Record<string, string> = {
  country: "Countries",
  state: "States",
  federal_district: "Federal Districts",
  unincorporated_territory: "Territories",
  county: "Counties",
  city: "Cities",
  district: "Districts",
};

export function jurisdictionTypePlural(type: string, label: string): string {
  return TYPE_PLURALS[type] ?? `${label}s`;
}
