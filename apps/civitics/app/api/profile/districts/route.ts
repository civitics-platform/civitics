import { NextResponse } from "next/server";
import { createAdminClient, noStoreFetch } from "@civitics/db";
import { districtChoices, readSittingMembersOfState } from "@/lib/official-state";

export const dynamic = "force-dynamic";

// GET /api/profile/districts?state=CO
// Returns sorted House district numbers for a given state abbreviation, and
// at_large: true when the state's only seat(s) carry no number.
// Used by the district picker UI to populate the CD dropdown.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const state = searchParams.get("state");

  if (!state || state.length !== 2) {
    return NextResponse.json({ error: "state param required (2-char abbr)" }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createAdminClient({ fetch: noStoreFetch }) as any;

  // cc-396 — the state's sitting Representatives by jurisdiction, and the
  // district from district_name. The old read filtered on metadata.state_abbr
  // (0 of 539 sitting members on prod) and metadata.district (0 of 437 on the
  // clone), so the list was empty for every state.
  const { rows, error } = await readSittingMembersOfState(supabase, state.toUpperCase(), "Representative");
  if (error) {
    console.error("[profile/districts]", error);
    return NextResponse.json({ error: "officials read failed" }, { status: 500 });
  }

  // at_large: the state has Representatives and none carries a number (the
  // single-seat states and the delegates); the picker then saves no district.
  const { districts, at_large } = districtChoices(rows);

  return NextResponse.json({ districts, at_large });
}
