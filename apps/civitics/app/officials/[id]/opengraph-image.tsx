import { ImageResponse } from "next/og";
import { createClient } from "@supabase/supabase-js";
import { COUNCIL_MEMBER_COLUMN, shownOfficial } from "@/lib/council-member";
import { imageRoleLine, PERSON_OFFICES_SELECT } from "@/lib/official-header";
import { RECORD_ENDS_COLUMN, recordEndsLine, recordEndsOn } from "@/lib/record-ends";
import { withDbTimeout } from "@/lib/supabase-check";
import {
  BrandCard,
  RecordCard,
  OG_SIZE,
  OG_CONTENT_TYPE,
  clampTitle,
  upperKicker,
} from "../../_og/cards";
import { loadOgFonts } from "../../_og/fonts";

// Dynamic OG card for an official (FIX-714). Edge runtime — the only runtime
// where ImageResponse's `fetch(new URL(font, import.meta.url))` font load
// resolves (nodejs fetch rejects the emitted /_next/static path as relative).
//
// ONE cheap indexed publishable-key read (anon RLS client, never the secret
// key / createAdminClient), and a second by key for a row that has left office
// (cc-542); crawl cost is bounded by Next's default immutable
// client cache (see the caching note in _og/cards.ts); and a try/catch +
// withDbTimeout falls back to the static brand card on any error — the same
// defensive contract as generateStaticParams.
export const runtime = "edge";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = "Civitics — the public ledger";

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export default async function OfficialOgImage({
  params,
}: {
  params: { id: string };
}) {
  const fonts = await loadOgFonts();

  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    );
    const { data } = (await withDbTimeout(
      supabase
        .from("officials")
        .select(`id, full_name, role_title, tier, party, district_name, is_active, jurisdictions!jurisdiction_id(name), ${COUNCIL_MEMBER_COLUMN}, ${RECORD_ENDS_COLUMN}`)
        .eq("id", params.id)
        .single(),
      3000,
      "og:official",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    )) as { data: any };

    if (!shownOfficial(data)?.full_name) {
      return new ImageResponse(BrandCard(), { ...OG_SIZE, fonts });
    }

    const stateName = data.jurisdictions?.name ?? data.district_name ?? null;
    // cc-512: a row whose record ends says so, as its page does.
    const recordEnds = recordEndsOn(data);
    // cc-542: the page's role line. This row does not know whether its person holds
    // another office now, so "Former" waits for their other records to say none is.
    const roleLine = await imageRoleLine(data, () =>
      withDbTimeout(
        supabase.from("official_person_links").select(PERSON_OFFICES_SELECT).eq("official_id", data.id).maybeSingle(),
        3000,
        "og:official-person",
      ));
    const kicker = upperKicker([
      roleLine,
      data.party ? cap(String(data.party)) : null,
      // The sentence under the name says which city.
      recordEnds ? null : stateName,
    ]);

    return new ImageResponse(
      RecordCard({
        kicker: kicker || "PUBLIC OFFICIAL",
        title: clampTitle(String(data.full_name)),
        ...(recordEnds ? { note: recordEndsLine(data.jurisdictions?.name, recordEnds) } : {}),
      }),
      { ...OG_SIZE, fonts },
    );
  } catch {
    // DB unavailable / bad id / any render error → brand card, still cached.
    return new ImageResponse(BrandCard(), { ...OG_SIZE, fonts });
  }
}
