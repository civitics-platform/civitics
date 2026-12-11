import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient, createAdminClient } from "@civitics/db";
import {
  pickRepresentatives,
  readSittingMembersOfState,
  type SittingMemberRow,
} from "@/lib/official-state";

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

// GET /api/graph/my-representatives
// Returns the signed-in user's federal representatives (their state's sitting
// Senators + the Representative for home_district, or the state's only one when
// it has one and no district is set), derived from user_preferences.home_state /
// home_district (src/lib/official-state.ts), with alignment scores
// computed via compute_alignment_score() RPC.
//
// Response: { configured: boolean, reps: RepNode[] }
// configured = false when the user has not set home_state yet.
export async function GET() {
  const cookieStore = await cookies();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = createServerClient(cookieStore) as any;
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: prefs } = await supabase
    .from("user_preferences")
    .select("home_state, home_district")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!prefs?.home_state) {
    return NextResponse.json({ configured: false, reps: [] });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = createAdminClient() as any;

  // cc-396 — the state is the member's jurisdiction, not metadata.state_abbr
  // (on 0 of 539 sitting members on prod, so this route returned no one), and a
  // member is a sitting one (sittingMembers), not any title containing
  // "Senator" or "Representative". All of the state's Senators are returned (a
  // seat can hold two active rows for a while); the Representative is picked
  // in code from the state's sitting Representatives by district_name.
  const homeState = String(prefs.home_state).toUpperCase();
  const [senatorsRes, houseRes] = await Promise.all([
    readSittingMembersOfState(admin, homeState, "Senator"),
    readSittingMembersOfState(admin, homeState, "Representative"),
  ]);
  if (senatorsRes.error || houseRes.error) {
    console.error("[graph/my-representatives]", senatorsRes.error ?? houseRes.error);
    return NextResponse.json({ error: "officials read failed" }, { status: 500 });
  }

  const officials: SittingMemberRow[] = [
    ...senatorsRes.rows,
    ...pickRepresentatives(houseRes.rows, prefs.home_district ?? null),
  ];

  if (!officials.length) {
    return NextResponse.json({ configured: true, reps: [] });
  }

  const reps = await Promise.all(
    officials.map(async (official) => {
      const { data: scoreRows } = await admin.rpc("compute_alignment_score", {
        p_user_id: user.id,
        p_official_id: official.id,
      });

      const score: AlignmentScore = scoreRows?.[0] ?? {
        alignment_ratio: null,
        matched_votes: 0,
        total_votes: 0,
        vote_details: [],
      };

      return {
        id: official.id,
        name: official.full_name,
        type: "official" as const,
        role: official.role_title,
        party: (official.party?.toLowerCase() ?? undefined) as
          | "democrat"
          | "republican"
          | "independent"
          | undefined,
        photoUrl: official.photo_url ?? undefined,
        alignment: {
          ratio: score.alignment_ratio,
          matchedVotes: score.matched_votes,
          totalVotes: score.total_votes,
          voteDetails: score.vote_details,
        },
      };
    })
  );

  return NextResponse.json({ configured: true, reps });
}
