"use client";

import { useEffect, useState } from "react";
import type { FollowButton as FollowButtonType } from "../../components/FollowButton";

/**
 * The Follow button in a district page's header (cc-472 C), with the key its
 * /jurisdictions twin used (`jurisdiction` + the district's id), so a follow
 * made there still shows here.
 *
 * Loaded once the page's own content is up, by an import() in an effect, for
 * the reason DistrictCommunity gives: it stays out of the page's First Load
 * JS. The placeholder is the button's own, shown while it reads the follow. A
 * button that could not be loaded is not drawn.
 */
type Loaded = { FollowButton: typeof FollowButtonType };

export function DistrictFollow({ id, name }: { id: string; name: string | null }) {
  const [part, setPart] = useState<Loaded | "loading" | "failed">("loading");

  useEffect(() => {
    let gone = false;
    import("../../components/FollowButton").then(
      (m) => { if (!gone) setPart({ FollowButton: m.FollowButton }); },
      () => { if (!gone) setPart("failed"); },
    );
    return () => { gone = true; };
  }, []);

  if (part === "failed") return null;
  if (part === "loading") return <span className="inline-block h-7 w-20 animate-pulse bg-ink/5" />;
  return <part.FollowButton entityType="jurisdiction" entityId={id} entityLabel={name ?? undefined} />;
}
