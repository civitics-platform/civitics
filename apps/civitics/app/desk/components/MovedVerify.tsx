"use client";

import { useState } from "react";
import { VerifyConstituentForm } from "../../profile/VerifyConstituentForm";

/**
 * cc-407 D3 — "I moved": opens the verify form in place for a verified
 * constituent. An approved verification ends the user's live constituent
 * grants the new address does not match (verify-constituent, step 8); the
 * form refreshes the page on success, so the Desk re-reads the grants.
 */
export function MovedVerify() {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-4 text-sm font-medium text-accent underline-offset-2 hover:underline"
      >
        I moved
      </button>
    );
  }

  return (
    <div className="mt-4">
      <p className="text-sm text-ink-soft">
        Verify your new address. Jurisdictions it does not match end today; the ones it matches
        are kept.{" "}
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="font-medium text-ink underline-offset-2 hover:text-accent hover:underline"
        >
          Cancel
        </button>
      </p>
      <VerifyConstituentForm />
    </div>
  );
}
