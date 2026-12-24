/**
 * The view of `/districts` that shows a jurisdiction (cc-465, FIX-1538): a
 * state's, DC's or a territory's by its postal code, a county's with the
 * county selected on the Counties layer. null for any other type and for a
 * place the bake did not draw (the synthetic State of Franklin).
 *
 * Made from columns the jurisdiction page already reads. A county's row names
 * its state only by `parent_id`, so its state is read from its GEOID's first
 * two digits instead: `fips_code` equals `census_geoid` on all 3,235 counties
 * (clone, 2026-12-24).
 */
import { isMapPlace } from "./layers-2024";
import { serializeView } from "./url-state";

/** A state-level FIPS code → its postal code, for the 56 baked places. */
export const PLACE_BY_FIPS: Readonly<Record<string, string>> = {
  "01": "al", "02": "ak", "04": "az", "05": "ar", "06": "ca", "08": "co", "09": "ct", "10": "de",
  "11": "dc", "12": "fl", "13": "ga", "15": "hi", "16": "id", "17": "il", "18": "in", "19": "ia",
  "20": "ks", "21": "ky", "22": "la", "23": "me", "24": "md", "25": "ma", "26": "mi", "27": "mn",
  "28": "ms", "29": "mo", "30": "mt", "31": "ne", "32": "nv", "33": "nh", "34": "nj", "35": "nm",
  "36": "ny", "37": "nc", "38": "nd", "39": "oh", "40": "ok", "41": "or", "42": "pa", "44": "ri",
  "45": "sc", "46": "sd", "47": "tn", "48": "tx", "49": "ut", "50": "vt", "51": "va", "53": "wa",
  "54": "wv", "55": "wi", "56": "wy", "60": "as", "66": "gu", "69": "mp", "72": "pr", "78": "vi",
};

const STATE_LIKE: ReadonlySet<string> = new Set(["state", "federal_district", "unincorporated_territory"]);

export interface MapLinkRow {
  type: string;
  short_name: string | null;
  fips_code: string | null;
}

export function jurisdictionMapHref(j: MapLinkRow): string | null {
  if (STATE_LIKE.has(j.type)) {
    const code = j.short_name ?? "";
    return isMapPlace(code)
      ? `/districts${serializeView({ state: code.toLowerCase(), layer: null, d: null, county: null })}`
      : null;
  }
  if (j.type === "county") {
    const geoid = j.fips_code ?? "";
    const state = /^\d{5}$/.test(geoid) ? PLACE_BY_FIPS[geoid.slice(0, 2)] : undefined;
    return state ? `/districts${serializeView({ state, layer: "counties", d: geoid, county: null })}` : null;
  }
  return null;
}
