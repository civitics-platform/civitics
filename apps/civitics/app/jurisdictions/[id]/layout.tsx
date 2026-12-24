import type { ReactNode } from "react";
import { permanentRedirect } from "next/navigation";
import { assertRenderNotDegraded } from "@/lib/degraded-render";
import { jurisdictionHref } from "@/lib/jurisdiction-href";
import { loadJurisdiction, UUID_RE } from "./load";

/**
 * A district has one page, /districts/<id> (cc-465, FIX-1538), so its address
 * here is a permanent redirect there. Decided from the row the page reads
 * anyway (`loadJurisdiction` runs once a request): no other jurisdiction pays
 * a read for it.
 *
 * In the layout, not the page: loading.tsx puts the page inside a Suspense
 * boundary, and a redirect thrown in there is answered 200 with a refresh tag.
 * Here it is a 308. The degraded check comes first, so a render with a read
 * that did not complete is never kept as a redirect.
 */
export default async function JurisdictionLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (UUID_RE.test(id)) {
    const { jurisdiction } = await loadJurisdiction(id);
    if (jurisdiction?.type === "district") {
      assertRenderNotDegraded();
      permanentRedirect(jurisdictionHref(jurisdiction));
    }
  }
  return children;
}
