import Link from "next/link";
import { longDay, takesOfficeLine, type Governor } from "@/lib/governor";
import { OfficialRosterCard } from "../../../components/cards/OfficialRosterCard";
import { Section } from "./Sections";

/**
 * Who governs the place (cc-491, FIX-1554): the roster's own card, since when,
 * the office's page, and who takes office next while that day is to come. The
 * heading is the office's title, Governor, or Mayor for the District.
 */
export function GovernorSection({ governor, timeZone }: { governor: Governor; timeZone: string | null }) {
  const { office, term_start: since } = governor;
  const next = takesOfficeLine(office, timeZone);
  return (
    <Section title={governor.role_title}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <OfficialRosterCard official={governor} />
      </div>
      <p className="mt-2 text-sm text-ink-soft">
        {since && <>Since {longDay(since)}</>}
        {since && office && " · "}
        {office && (
          <Link href={`/institutions/${office.id}`} className="font-medium text-accent hover:underline">
            {office.name}
          </Link>
        )}
      </p>
      {next && <p className="mt-1 text-sm text-ink-soft">{next}</p>}
    </Section>
  );
}
