import { FEDERAL_ONLY_LINE, STATE_MONEY_HEADING, STATE_MONEY_LINE } from "@/lib/state-office-money";

/**
 * What the Donations tab says after its donor list, or in place of an empty one
 * (cc-496, FIX-1561). A state office's row never reads "No donor data": the
 * figures are the FEC's, and state campaign money is not loaded.
 */
export function DonorWords({ stateOffice, listed }: { stateOffice: boolean; listed: boolean }) {
  if (listed) {
    return stateOffice ? <p className="px-5 py-3 text-xs text-ink-soft">{FEDERAL_ONLY_LINE}</p> : null;
  }
  return (
    <div className="px-5 py-8 text-center">
      <p className="text-sm font-medium text-ink-soft">
        {stateOffice ? STATE_MONEY_HEADING : "No donor data available"}
      </p>
      {stateOffice && <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-soft">{STATE_MONEY_LINE}</p>}
    </div>
  );
}
