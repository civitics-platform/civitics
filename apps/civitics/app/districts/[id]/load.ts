import { cache } from "react";
import { createPublicClient } from "@civitics/db";
import { recordDegradedRead } from "@/lib/degraded-render";
import { readHoldersForRender, type HolderSourceRow, type SeatHolder } from "@/lib/district-maps/read-holders";
import { withDbTimeout } from "@/lib/supabase-check";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DistrictRow = HolderSourceRow & { name: string | null };
export interface ParentRow { name: string | null }

export interface District {
  district: DistrictRow;
  parent: ParentRow | null;
  holders: SeatHolder[] | null;
}

/** null: no district has the id. "unread": the read that would say so did not complete. */
export type DistrictRead = District | "unread" | null;

// Plain-node unit tests load a react that has no `cache` (degraded-render.ts).
const perRequest: <F extends (...args: never[]) => unknown>(fn: F) => F =
  typeof cache === "function" ? cache : (fn) => fn;

// cc-455: no geometry read. The outline is a baked file the browser fetches,
// and the street map's GeoJSON is GET /api/districts?id=, read on its button.
// cc-458 (FIX-1530): who holds the seat is `readHolders`, the panel's reader on
// /districts. `holders` is null when that read failed, never an empty list.
// cc-465: read once a request; the layout asks first, then the page.
export const loadDistrict = perRequest(async (id: string): Promise<DistrictRead> => {
  if (!UUID_RE.test(id)) return null;
  const supabase = createPublicClient();

  const { data: district, error } = await withDbTimeout(
    supabase
      .from("jurisdictions")
      .select("id, type, name, short_name, parent_id, census_geoid, metadata")
      .eq("id", id)
      .eq("type", "district")
      .maybeSingle<DistrictRow>(),
    3000,
    "district:detail",
  );
  if (error) {
    recordDegradedRead("district:detail", error.message);
    return "unread";
  }
  if (!district) return null;

  const [parentRes, holders] = await Promise.all([
    district.parent_id
      ? withDbTimeout(
          supabase.from("jurisdictions").select("name").eq("id", district.parent_id).single<ParentRow>(),
          3000,
          "district:parent",
        )
      : Promise.resolve({ data: null }),
    readHoldersForRender(supabase, district, "district:holders"),
  ]);

  return {
    district,
    parent: (parentRes.data as ParentRow | null) ?? null,
    holders,
  };
});

/**
 * The jurisdiction of another type that has this id, for an address under
 * /districts that is a state's or a county's. Called only once `loadDistrict`
 * has said no district has it. The type filter means the answer can never
 * point back here.
 */
export async function loadOtherJurisdiction(id: string): Promise<{ id: string; type: string } | "unread" | null> {
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await withDbTimeout(
    createPublicClient()
      .from("jurisdictions")
      .select("id, type")
      .eq("id", id)
      .neq("type", "district")
      .maybeSingle<{ id: string; type: string }>(),
    3000,
    "district:other-jurisdiction",
  );
  if (error) {
    recordDegradedRead("district:other-jurisdiction", error.message);
    return "unread";
  }
  return data ?? null;
}
