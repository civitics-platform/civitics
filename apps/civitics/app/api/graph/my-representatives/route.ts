import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient, createAdminClient } from "@civitics/db";
import { readUserDistricts, readUserRepresentatives } from "@/lib/user-districts";

export const dynamic = "force-dynamic";

interface AlignmentScore {
  alignment_ratio: number | null;
  matched_votes: number;
  total_votes: number;
  vote_details: Array<{
    proposal_id: string;
    title: string;
    user_pos: string;
    official_vote: string;
    aligned: boolean;
  }>;
}

const NO_ALIGNMENT: AlignmentScore = {
  alignment_ratio: null,
  matched_votes: 0,
  total_votes: 0,
  vote_details: [],
};

type Party = "democrat" | "republican" | "independent" | undefined;

// GET /api/graph/my-representatives
// The signed-in user's representatives, from their districts as
// readUserDistricts() reads them (cc-407): a verified constituent's live
// constituent grants first, else the user_preferences pair the Desk's picker
// saves, else none.
//
// Federal: the state's sitting Senators + the House member for the district
// number (or the state's only one when it has one and no number is known), by
// cc-396's helpers in src/lib/official-state.ts. State, only when the
// districts come from grants: the active officials linked to the user's
// upper and lower legislative districts. Federal come first.
//
// Each federal rep carries an alignment score from compute_alignment_score().
// A state legislator carries the null shape: no state roll is stored, so the
// RPC is not called for one.
//
// Response: { configured: boolean, source: "grants" | "preferences" | "none", reps: RepNode[] }
// configured = false when the districts give no state. Each rep has
// level: "federal" | "state".
export async function GET() {
  const cookieStore = await cookies();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createServerClient(cookieStore) as any;
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = createAdminClient() as any;

  const { districts, error: districtsError } = await readUserDistricts(admin, user.id);
  if (districtsError) {
    console.error("[graph/my-representatives] districts", districtsError);
    return NextResponse.json({ error: "districts read failed" }, { status: 500 });
  }

  if (!districts.state) {
    return NextResponse.json({ configured: false, source: districts.source, reps: [] });
  }

  // cc-396 — the state is the member's jurisdiction, not metadata.state_abbr
  // (on 0 of 539 sitting members on prod), and a member is a sitting one
  // (sittingMembers), not any title containing "Senator" or "Representative".
  const { federal, state, error } = await readUserRepresentatives(admin, districts);
  if (error) {
    console.error("[graph/my-representatives]", error);
    return NextResponse.json({ error: "officials read failed" }, { status: 500 });
  }

  if (!federal.length && !state.length) {
    return NextResponse.json({ configured: true, source: districts.source, reps: [] });
  }

  const federalReps = await Promise.all(
    federal.map(async (official) => {
      const { data: scoreRows } = await admin.rpc("compute_alignment_score", {
        p_user_id: user.id,
        p_official_id: official.id,
      });
      const score: AlignmentScore = scoreRows?.[0] ?? NO_ALIGNMENT;
      return toRep(official, "federal", score);
    })
  );
  const stateReps = state.map((official) => toRep(official, "state", NO_ALIGNMENT));

  return NextResponse.json({
    configured: true,
    source: districts.source,
    reps: [...federalReps, ...stateReps],
  });
}

function toRep(
  official: { id: string; full_name: string; role_title: string; party: string | null; photo_url: string | null },
  level: "federal" | "state",
  score: AlignmentScore,
) {
  return {
    id: official.id,
    name: official.full_name,
    type: "official" as const,
    role: official.role_title,
    level,
    party: (official.party?.toLowerCase() ?? undefined) as Party,
    photoUrl: official.photo_url ?? undefined,
    alignment: {
      ratio: score.alignment_ratio,
      matchedVotes: score.matched_votes,
      totalVotes: score.total_votes,
      voteDetails: score.vote_details,
    },
  };
}
