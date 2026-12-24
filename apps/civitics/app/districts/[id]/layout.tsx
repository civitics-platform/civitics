import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { assertRenderNotDegraded } from "@/lib/degraded-render";
import { jurisdictionHref } from "@/lib/jurisdiction-href";
import { loadDistrict, loadOtherJurisdiction } from "./load";

/**
 * What /districts/<id> answers when the id is no district (cc-465, FIX-1538):
 * a state's, a county's or a city's id goes to its own page, and an id nothing
 * has is a 404. The second read is made only then.
 *
 * In the layout, not the page: loading.tsx puts the page inside a Suspense
 * boundary, where a redirect or a notFound() is answered 200. Here they are a
 * 307 and a 404.
 *
 * A read that did not complete decides nothing. The district read is the
 * page's too, and the page's assertRenderNotDegraded() ends that render. The
 * second read is this layout's alone, and Next renders the page beside its
 * layout rather than after it, so the check on it has to be made here.
 */
export default async function DistrictLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if ((await loadDistrict(id)) === null) {
    const other = await loadOtherJurisdiction(id);
    assertRenderNotDegraded();
    if (other === null) notFound();
    if (other !== "unread") redirect(jurisdictionHref(other));
  }
  return children;
}
