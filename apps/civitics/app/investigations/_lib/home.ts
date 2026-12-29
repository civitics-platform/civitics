// The home page's case files (FIX-711). Apart from load.ts, whose reads are the
// caller's: the edge holds the home page for everyone, so these are read as nobody
// (FIX-1583) and a creator's own archived file is not among them.
//
// Same rows and order as the index, a few of them. Synthetic case files are
// INCLUDED and labeled by the caller: the homepage surfaces Franklin's seeded
// files with the SYNTHETIC mark (SF-P2), never excluded.

import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "@/lib/supabase-check";
import type { Investigation } from "./presentation";

export type HomeInvestigation = {
  id: string;
  title: string;
  /** the investigative question — the one-line summary shown on the card */
  summary: string | null;
  status: Investigation["status"];
  isSynthetic: boolean;
  evidenceCount: number;
  citationCount: number;
};

/**
 * null when they were not read (FIX-1584). Each file's evidence and its citations
 * come with it, by their foreign keys, so a count is never a zero that was not read.
 */
export async function listInvestigationsForHome(limit = 4): Promise<HomeInvestigation[] | null> {
  const { data, error } = await withDbTimeout(
    createPublicClient()
      .from("investigations")
      .select("id, title, question, status, is_synthetic, evidence_cards(citations(id))")
      .order("is_featured", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit),
    3000,
    "investigations:home",
  );
  if (error || !data) return null;
  type Row = Pick<Investigation, "id" | "title" | "question" | "status"> & {
    is_synthetic: boolean | null;
    evidence_cards: { citations: { id: string }[] }[];
  };
  return (data as unknown as Row[]).map((inv) => ({
    id: inv.id,
    title: inv.title,
    summary: inv.question,
    status: inv.status,
    isSynthetic: inv.is_synthetic ?? false,
    evidenceCount: inv.evidence_cards.length,
    citationCount: inv.evidence_cards.reduce((n, card) => n + card.citations.length, 0),
  }));
}
