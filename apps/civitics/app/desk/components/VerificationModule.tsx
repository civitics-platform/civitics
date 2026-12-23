import { VerifyConstituentForm } from "../../profile/VerifyConstituentForm";
import { DeskDistricts } from "./DeskDistricts";
import { DeskDistrictPicker } from "./HomePair";
import { MovedVerify } from "./MovedVerify";

export type VerifiedJurisdiction = { id: string; name: string };
export type OfficialClaim = {
  id: string;
  target_id: string;
  status: string;
  expires_at: string | null;
  name: string;
};
/** One granted jurisdiction, linked to its page; `type` and `chamber` find its shape. */
export type DeskDistrict = {
  id: string;
  name: string;
  href: string;
  type: string | null;
  chamber: string | null;
};
/** One representative, as readUserRepresentatives() gives it. */
export type DeskRepresentative = {
  id: string;
  name: string;
  role: string;
  level: "federal" | "state";
};

/**
 * Verification — the Desk's identity surface (subsumes the old /profile).
 *
 * cc-407 (FIX-1508): a verified constituent's districts are read from their
 * grants (src/lib/user-districts.ts), so a verified user gets no dropdowns:
 * the verified card, "Your districts" (cc-455: their state's map and a
 * picture a row), "Your representatives" (federal, then state) and an "I
 * moved" link that opens the verify form in place. A user who has not
 * verified gets the verify form, then the picker (their state and
 * congressional district, on a map or from two dropdowns), then one line on
 * what verification adds.
 */
export function VerificationModule({
  verifiedJurisdictions,
  earliestExpiry,
  officialClaims,
  initialState,
  initialDistrict,
  districts,
  districtsState,
  representatives,
}: {
  verifiedJurisdictions: VerifiedJurisdiction[];
  earliestExpiry: string | null;
  officialClaims: OfficialClaim[];
  initialState: string | null;
  initialDistrict: number | null;
  /** The granted jurisdictions, for a verified user. */
  districts: DeskDistrict[];
  /** Their state's postal code, or null when the grants give none. */
  districtsState: string | null;
  /** The verified user's representatives; null when the read failed. */
  representatives: DeskRepresentative[] | null;
}) {
  const verified = verifiedJurisdictions.length > 0;
  const federal = (representatives ?? []).filter((r) => r.level === "federal");
  const state = (representatives ?? []).filter((r) => r.level === "state");

  return (
    <section className="border border-rule bg-paper p-5 sm:p-6">
      <h2 className="font-serif text-lg font-semibold text-ink">Verification &amp; identity</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Verified constituents are recognized on the record. Your address is used once to determine
        your jurisdictions and is not stored.
      </p>

      {verified ? (
        <>
          {/* Constituent state — the verified card */}
          <div className="mt-5 border border-accent/40 bg-paper-2 p-5">
            <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">
              Verified constituent
            </p>
            <p className="mt-1.5 text-sm text-ink">
              Verified constituent of {verifiedJurisdictions.map((j) => j.name).join(", ")}.
              {earliestExpiry && (
                <>
                  {" "}
                  Expires{" "}
                  {new Date(earliestExpiry).toLocaleDateString("en-US", {
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  })}
                  .
                </>
              )}
            </p>
          </div>

          {/* Your districts — the state's map, then one line per granted jurisdiction */}
          <div className="mt-6 border border-rule bg-paper p-5">
            <h3 className="font-serif text-base font-semibold text-ink">Your districts</h3>
            <DeskDistricts state={districtsState} districts={districts} />
          </div>

          {/* Your representatives — federal, then state */}
          <div className="mt-6 border border-rule bg-paper p-5">
            <h3 className="font-serif text-base font-semibold text-ink">Your representatives</h3>
            {representatives === null ? (
              <p className="mt-3 text-sm text-ink-soft">Your representatives could not be read just now.</p>
            ) : representatives.length === 0 ? (
              <p className="mt-3 text-sm text-ink-soft">No sitting representative is on record for your districts.</p>
            ) : (
              <>
                {federal.length > 0 && (
                  <RepGroup label="Federal" reps={federal} />
                )}
                {state.length > 0 && (
                  <RepGroup label="State" reps={state} />
                )}
              </>
            )}
            <MovedVerify />
          </div>
        </>
      ) : (
        <>
          <VerifyConstituentForm />
          {/* District picker — sets home_state/home_district for the USER graph node */}
          <DeskDistrictPicker initialState={initialState} initialDistrict={initialDistrict} />
          <p className="mt-3 text-sm text-ink-soft">Verify your address to add your state legislators.</p>
        </>
      )}

      {/* Official profile claims — one row per claimed official, latest claim wins */}
      {officialClaims.length > 0 && (
        <div className="mt-6 border border-rule bg-paper p-5">
          <h3 className="font-serif text-base font-semibold text-ink">Official profile claims</h3>
          <ul className="mt-3 divide-y divide-rule">
            {officialClaims.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-3 py-2.5">
                <a
                  href={`/officials/${g.target_id}`}
                  className="min-w-0 truncate text-sm font-medium text-ink hover:text-accent"
                >
                  {g.name}
                </a>
                {g.status === "active" ? (
                  <span className="shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-accent">
                    Verified
                    {g.expires_at &&
                      ` · expires ${new Date(g.expires_at).toLocaleDateString("en-US", {
                        month: "short",
                        year: "numeric",
                      })}`}
                  </span>
                ) : g.status === "pending" ? (
                  <span className="shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-soft">
                    Under review
                  </span>
                ) : g.status === "expired" ? (
                  <span className="shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-soft/60">
                    Expired
                  </span>
                ) : (
                  <span className="shrink-0 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-red-700">
                    Declined
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function RepGroup({ label, reps }: { label: string; reps: DeskRepresentative[] }) {
  return (
    <div className="mt-3">
      <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-soft">{label}</p>
      <ul className="mt-1.5 space-y-1.5">
        {reps.map((r) => (
          <li key={r.id} className="text-sm">
            <a href={`/officials/${r.id}`} className="font-medium text-ink hover:text-accent">
              {r.name}
            </a>
            <span className="text-ink-soft/70"> &middot; {r.role}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
