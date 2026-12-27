"use client";
// Next.js App Router requires error boundaries to be client components.
// No NavBar or data-fetching imports — this page renders when the rest of the
// app may be broken.

import { useEffect, useRef, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isListNotLoaded } from "@/lib/list-not-loaded";
import { StampMark } from "./components/brand/StampMark";

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function Error({ error, reset }: ErrorPageProps) {
  const router = useRouter();
  const [trying, startTrying] = useTransition();

  useEffect(() => {
    // Log to console for debugging (not to an external service in dev)
    console.error("[Civitics] Unhandled error:", error);
  }, [error]);

  // reset() alone draws again what the browser already holds, and asks the
  // server for nothing (cc-509): the refresh is what asks.
  const asking = useRef(false);
  const tryAgain = () => startTrying(() => {
    asking.current = true;
    router.refresh();
    reset();
  });

  // Next clears an error when the path changes, not when only the query does:
  // Back from a filter that failed would otherwise keep this page up.
  const asked = useSearchParams()?.toString() ?? "";
  const failedAt = useRef(asked);
  useEffect(() => {
    if (asked !== failedAt.current) reset();
  }, [asked, reset]);

  // FIX-1570: a list page whose own list ran out of time.
  const late = isListNotLoaded(error);

  // The browser keeps a page's answer for 30 s, this one too: the same click made
  // again would show it without asking. A refresh on the way out forgets it.
  useEffect(() => () => {
    if (late && !asking.current) router.refresh();
  }, [late, router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-paper px-4">
      <div className="w-full max-w-lg border border-rule bg-card p-10 text-center">
        <div className="mb-6 flex justify-center text-accent">
          <StampMark size={56} />
        </div>

        {late ? (
          <>
            <h1 className="font-serif text-3xl font-black tracking-[0.02em] text-accent">
              This page didn&rsquo;t load
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-ink-soft">
              Our database took too long to answer. Nothing was lost. Try again in a moment.
            </p>
          </>
        ) : (
          <>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-ink-soft">
              Unexpected fault — nothing was lost
            </p>
            <h1 className="mt-3 font-serif text-3xl font-black uppercase tracking-[0.06em] text-accent">
              Filing Error
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-ink-soft">
              Something went wrong while preparing this page. Try again, or head
              back to the ledger.
            </p>
          </>
        )}

        {/* Error digest — safe to show in prod, does not expose stack traces */}
        {error.digest && !late && (
          <p className="mx-auto mt-6 inline-block border border-rule bg-paper-2 px-3 py-2 font-mono text-xs text-ink-soft">
            Error code: {error.digest}
          </p>
        )}

        <div className="mt-8 flex items-center justify-center gap-3 border-t border-rule pt-6">
          <button
            onClick={tryAgain}
            disabled={trying}
            className="whitespace-nowrap bg-ink px-4 py-2 text-sm font-medium text-paper transition-colors hover:bg-ink/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
          >
            {trying ? "Trying…" : "Try again"}
          </button>
          <a
            href="/"
            className="border border-rule bg-card px-4 py-2 text-sm font-medium text-ink transition-colors hover:border-accent hover:text-accent"
          >
            Return to the ledger →
          </a>
        </div>
      </div>
    </div>
  );
}
