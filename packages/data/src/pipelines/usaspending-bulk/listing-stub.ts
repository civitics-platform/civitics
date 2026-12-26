/**
 * Test helper: USASpending's `list_monthly_files` over a fixed set of names.
 * It answers in the API's own shape (read 2026-12-26): the asked fiscal year's
 * files, plus the FY(All) delta whatever the year. Every request is recorded.
 */

import type { HttpAnswer, ListingDeps } from "./listing";

export interface StubbedApi extends ListingDeps {
  /** `[type, fiscal_year]` per request, in order. */
  asked: Array<[string, number]>;
  /** The URLs a HEAD was made on. */
  sized: string[];
}

export function apiListing(names: string[], sizes: Record<string, number> = {}): StubbedApi {
  const asked: Array<[string, number]> = [];
  const sized: string[] = [];
  return {
    asked,
    sized,
    post: async (_url: string, payload: unknown): Promise<HttpAnswer> => {
      const { fiscal_year, type } = payload as { fiscal_year: number; type: string };
      asked.push([type, fiscal_year]);
      const word = type === "contracts" ? "_Contracts_" : "_Assistance_";
      const hits = names.filter((n) => n.includes(word) && (n.startsWith(`FY${fiscal_year}_`) || n.startsWith("FY(All)_")));
      return {
        status: 200,
        body: JSON.stringify({
          monthly_files: hits.map((n) => ({
            fiscal_year: n.startsWith("FY(All)_") ? null : fiscal_year,
            agency_name: "All", agency_acronym: null, type, file_name: n,
            url: `https://files.usaspending.gov/award_data_archive/${n}`,
          })),
        }),
      };
    },
    size: async (url: string): Promise<number | null> => {
      sized.push(url);
      return sizes[decodeURIComponent(url.slice(url.lastIndexOf("/") + 1))] ?? null;
    },
  };
}
