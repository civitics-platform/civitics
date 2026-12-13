import type { Metadata } from "next";
import { US_PLACES } from "@/lib/us-places-list";
import { canonicalFor } from "@/lib/canonical";
import { DistrictExplorer } from "./components/DistrictExplorer";

/**
 * /districts — find a district on a map (cc-411, FIX-1514).
 *
 * STATIC (design P1): no cookie, no database read, no searchParams. The
 * shapes are the baked files under public/maps/2024/ (cc-410), drawn in the
 * browser; who holds a seat is GET /api/districts/holders, asked on a click.
 * `districts` is in next.config's publicPages, so this document is held at
 * Vercel's edge for everyone: nothing here may depend on the viewer.
 *
 * The 56 places below are links (`/districts?state=wa`), which is the page
 * with script off; with script on the explorer opens them in place and keeps
 * the view in the URL itself.
 */

export const metadata: Metadata = {
  title: "Find a district",
  description:
    "A map of every state's congressional, state senate and state house districts and its counties, " +
    "with who holds each seat. Pick a state, then a district, or search a county.",
  ...canonicalFor("/districts"),
};

export default function DistrictsPage() {
  return (
    <div className="min-h-screen bg-paper-2">
      <main id="main-content" className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <header className="mb-5">
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">Find a district</h1>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-ink-soft">
            Pick a state, then a congressional, state senate or state house district, or a county, to see
            who holds the seat. Searching a county lights the districts it overlaps; a county can hold
            several, so the search picks none.
          </p>
        </header>

        <DistrictExplorer>
          <section className="border border-rule bg-card">
            <h2 className="border-b border-rule px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
              States, DC and territories
            </h2>
            <ul className="max-h-[22rem] divide-y divide-rule/60 overflow-y-auto lg:max-h-[34rem]">
              {US_PLACES.map(([code, name]) => (
                <li key={code}>
                  <a
                    href={`/districts?state=${code.toLowerCase()}`}
                    data-place={code}
                    className="flex min-h-[40px] items-center justify-between px-3 py-2 text-sm text-ink hover:bg-paper-2"
                  >
                    <span>{name}</span>
                    <span className="font-mono text-xs text-ink-soft">{code}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        </DistrictExplorer>
      </main>
    </div>
  );
}
