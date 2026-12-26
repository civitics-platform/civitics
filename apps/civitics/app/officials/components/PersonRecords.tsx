/**
 * FIX-1475 (cc-370, G3/G4/G5) — the records section of a linked person's page.
 *
 * One row a record linked to the person, the page's own record included, in
 * G3's order (person-records.ts `orderRecords`): offices held now, offices that
 * ended, then candidacies. Each row prints its role, its place, its dates (the
 * term, or the FEC cycle for a candidacy), its OWN figures when above zero, its
 * source and why it is linked. Every fact stays on its row (P1): a sum appears
 * only as one labelled line under the rows when two or more hold money (P4).
 *
 * Each other record links to its own page with `?record=1`, which the
 * middleware's 307 lets through (person-redirects.ts). Each row carries
 * `id="record-<official id>"`, the fragment that 307 lands on.
 *
 * Server component; no client state. The copy never says "primary" or
 * "sibling".
 */

import { resolveSource } from "@civitics/db";
import {
  holdsNothing,
  linkReasonParts,
  recordAnchor,
  recordStatus,
  sumAcrossRecords,
  type Person,
  type PersonRecord,
  type RecordFigures,
  type RecordStatus,
} from "@/lib/person-records";
import { nothingHeldLine } from "@/lib/state-office-money";
import { termRange } from "@/lib/term-line";

const UNREAD: RecordFigures = { votes: null, donorRecords: null, donationCents: null };

const STATUS_WORD: Record<RecordStatus, string> = {
  held: "Office held now",
  ended: "Office ended",
  candidacy: "Campaign",
};

const STATUS_TONE: Record<RecordStatus, string> = {
  held: "bg-green-ink/10 text-green-ink",
  ended: "bg-ink/5 text-ink-soft",
  candidacy: "bg-amber/25 text-ink",
};

// The page's own money words (officials/[id]/page.tsx formatMoney).
function formatMoney(cents: number): string {
  const dollars = cents / 100;
  if (dollars >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(1)}M`;
  if (dollars >= 1_000) return `$${(dollars / 1_000).toFixed(0)}K`;
  if (dollars > 0) return `$${dollars.toLocaleString()}`;
  return "$0";
}

/** G5 (cc-377 D11): why the record is linked; a reviewed link's evidence as an outbound link when it is http or https. */
function LinkReasonText({ kind, evidenceRef }: { kind: string; evidenceRef: string }) {
  const { text, evidence } = linkReasonParts(kind, evidenceRef);
  if (!evidence) return <>{text}</>;
  return (
    <>
      {text} Evidence:{" "}
      {evidence.href ? (
        <a href={evidence.href} target="_blank" rel="noopener noreferrer" className="hover:text-accent hover:underline">
          {evidence.label}
        </a>
      ) : (
        evidence.label
      )}
      .
    </>
  );
}

function datesLine(r: PersonRecord): string | null {
  if (recordStatus(r) === "candidacy") return r.cycle ? `${r.cycle} election cycle (FEC)` : null;
  // FIX-1487 (T7): the page's one term wording — never "present" of an ended record.
  return termRange(r);
}

function figuresLine(f: RecordFigures, stateOffice: boolean): string | null {
  if (holdsNothing(f)) return nothingHeldLine(stateOffice);
  const parts: string[] = [];
  if ((f.votes ?? 0) > 0) parts.push(`${f.votes!.toLocaleString()} votes on record`);
  if ((f.donationCents ?? 0) > 0) {
    const donors = (f.donorRecords ?? 0) > 0 ? ` from ${f.donorRecords!.toLocaleString()} donor records` : "";
    parts.push(`${formatMoney(f.donationCents!)} in itemized donations${donors}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function PersonRecords({
  person,
  pageOfficialId,
  figures,
}: {
  person: Person;
  /** The row this page renders (the person's page row). */
  pageOfficialId: string;
  /** Each record's own figures; a record missing here prints none. */
  figures: ReadonlyMap<string, RecordFigures>;
}) {
  const rows = person.records.map((r) => ({ r, f: figures.get(r.officialId) ?? UNREAD }));
  const sum = sumAcrossRecords(rows.map((x) => x.f));
  const name = person.displayName || "this person";

  return (
    <section
      aria-labelledby="person-records-heading"
      className="mt-6 border border-rule bg-card print:break-inside-avoid"
    >
      <div className="border-b border-rule px-5 py-4">
        <h2 id="person-records-heading" className="text-sm font-semibold text-ink">
          Records
        </h2>
        <p className="mt-0.5 text-xs text-ink-soft">
          {rows.length} public records belong to {name}. Each keeps its own figures and its own
          source; none is merged into another.
        </p>
      </div>
      <ol className="divide-y divide-rule/60">
        {rows.map(({ r, f }) => {
          const status = recordStatus(r);
          const place = [r.bodyName, r.stateName, r.districtName].filter(Boolean).join(" · ");
          const dates = datesLine(r);
          const figs = figuresLine(f, r.stateOffice);
          const source = r.sourceKey ? resolveSource(r.sourceKey) : null;
          const isThisPage = r.officialId === pageOfficialId;
          return (
            <li
              key={r.officialId}
              id={recordAnchor(r.officialId)}
              className="scroll-mt-20 px-5 py-4 target:bg-amber/10"
            >
              <div className="flex flex-wrap items-baseline gap-2">
                <p className="text-sm font-semibold text-ink">{r.roleTitle}</p>
                <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${STATUS_TONE[status]}`}>
                  {STATUS_WORD[status]}
                </span>
                {isThisPage && (
                  <span className="text-[10px] text-ink-soft/70">
                    the record this page&apos;s tabs show
                  </span>
                )}
              </div>
              {place && <p className="mt-0.5 text-xs text-ink-soft">{place}</p>}
              {dates && <p className="mt-0.5 font-mono text-xs tabular-nums text-ink-soft/80">{dates}</p>}
              {figs && <p className="mt-1.5 text-xs text-ink">{figs}</p>}
              <p className="mt-1.5 text-[11px] leading-relaxed text-ink-soft/80">
                {source && (
                  <>
                    Source:{" "}
                    {r.sourceUrl ? (
                      <a
                        href={r.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-accent hover:underline"
                      >
                        {source.label}
                      </a>
                    ) : (
                      source.label
                    )}
                    .{" "}
                  </>
                )}
                <LinkReasonText kind={r.evidenceKind} evidenceRef={r.evidenceRef} />
              </p>
              {!isThisPage && (
                <p className="mt-1.5 text-xs print:hidden">
                  <a
                    href={`/officials/${r.officialId}?record=1`}
                    className="text-ink-soft hover:text-accent hover:underline"
                  >
                    This record&apos;s own page: its donors and sources &rarr;
                  </a>
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {sum && (
        <p className="border-t border-rule bg-paper-2/50 px-5 py-3 text-xs text-ink">
          Sum across the {sum.records} records above that hold campaign money:{" "}
          <span className="font-mono font-semibold tabular-nums">{formatMoney(sum.cents)}</span> in
          itemized donations from {sum.donorRecords.toLocaleString()} donor records. Each record&apos;s
          money is its own filing; this line adds them up and is not any one campaign&apos;s total.
        </p>
      )}
    </section>
  );
}
