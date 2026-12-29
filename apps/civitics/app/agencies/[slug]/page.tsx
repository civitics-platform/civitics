// FIX-418: Stage 1 institution unification — /agencies/[slug] is now a
// permanent redirect to /institutions/<id>. The "slug" param has always
// been a UUID (the route never had a true slug column), so we pass it
// through after a single existence check. notFound on miss preserves
// the original 404 behavior for invalid UUIDs.
//
// permanentRedirect issues HTTP 308 — semantically equivalent to 301 for
// SEO (Google treats 308 the same as 301) and method-preserving.
import { notFound, permanentRedirect } from "next/navigation";
import { createPublicClient } from "@civitics/db";
import { withDbTimeout } from "../../../src/lib/supabase-check";

export const dynamic = "force-dynamic";
// The edge holds this page for everyone, so it is read as nobody (FIX-1583). Without
// the next line Next would keep these reads for a year: no cookies() call tells it not to.
export const fetchCache = "force-no-store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AgencyRedirect({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  if (!UUID_RE.test(slug)) notFound();

  const supabase = createPublicClient();

  const { data } = await withDbTimeout(
    supabase
      .from("agencies")
      .select("id")
      .eq("id", slug)
      .maybeSingle(),
    3000,
    "agencies:redirect-lookup",
  );

  if (!data?.id) notFound();

  permanentRedirect(`/institutions/${data.id}`);
}
