/**
 * The 56 places a person can live in and be represented: the 50 states, the
 * District of Columbia and the five inhabited territories, as
 * `[postal code, name]`, sorted by name.
 *
 * One list for every picker (cc-411): the Desk's district picker (cc-407) and
 * `/districts`' list of places, which is also that page's no-script path.
 * Each territory and DC has a sitting delegate; each has a baked map under
 * `public/maps/<year>/` (`src/lib/district-maps/layers-2024.ts`).
 */
export const US_PLACES: ReadonlyArray<readonly [string, string]> = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AS", "American Samoa"], ["AZ", "Arizona"],
  ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"],
  ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"],
  ["GU", "Guam"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"],
  ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"],
  ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"],
  ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"],
  ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"],
  ["ND", "North Dakota"], ["MP", "Northern Mariana Islands"], ["OH", "Ohio"], ["OK", "Oklahoma"],
  ["OR", "Oregon"], ["PA", "Pennsylvania"], ["PR", "Puerto Rico"], ["RI", "Rhode Island"],
  ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"],
  ["VI", "U.S. Virgin Islands"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];

/** The six places the national map cannot draw in place: DC and the territories. */
export const SMALL_PLACES: ReadonlyArray<string> = ["DC", "AS", "GU", "MP", "PR", "VI"];

const NAME_BY_CODE = new Map(US_PLACES.map(([code, name]) => [code, name]));

/** A place's name by postal code (either case), or null for a code not in the 56. */
export function placeName(code: string): string | null {
  return NAME_BY_CODE.get(code.toUpperCase()) ?? null;
}
