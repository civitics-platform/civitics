"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Your status, the questions and the comments on a district's page (cc-465,
 * FIX-1538): the three sections its /jurisdictions twin showed, with the same
 * components and the same keys (`jurisdiction` + the district's id), so every
 * stored row still shows.
 *
 * Loaded once the page's own content is up. The import() is in an effect for
 * the reason DeferredDistrictMap gives: next/dynamic would count the three
 * against the page's First Load JS, and they are most of the 314 kB the
 * jurisdiction page loads. None of them holds anything in the server's HTML
 * but a placeholder; each reads its rows from the browser.
 */

async function loadParts() {
  const [status, questions, comments] = await Promise.all([
    import("../../jurisdictions/[id]/components/VerifyConstituentSection"),
    import("../../components/QASection"),
    import("../../components/EntityComments"),
  ]);
  return {
    VerifyConstituentSection: status.VerifyConstituentSection,
    QASection: questions.QASection,
    EntityComments: comments.EntityComments,
  };
}
type Parts = Awaited<ReturnType<typeof loadParts>>;

export function DistrictCommunity({ id, name }: { id: string; name: string }) {
  const [parts, setParts] = useState<Parts | "loading" | "failed">("loading");

  useEffect(() => {
    let gone = false;
    loadParts().then(
      (p) => { if (!gone) setParts(p); },
      () => { if (!gone) setParts("failed"); },
    );
    return () => { gone = true; };
  }, []);

  if (parts === "failed") {
    return (
      <StatusSection>
        <p role="status" className="text-sm text-ink-soft">
          Your status, the questions and the comments could not be loaded just now. Reload the page to try again.
        </p>
      </StatusSection>
    );
  }
  if (parts === "loading") {
    return (
      <>
        <StatusSection>
          <div className="h-20 animate-pulse border border-rule bg-card" />
        </StatusSection>
        <div className="mt-8 h-40 animate-pulse border border-rule bg-card" />
      </>
    );
  }

  const { VerifyConstituentSection, QASection, EntityComments } = parts;
  return (
    <>
      <StatusSection>
        <VerifyConstituentSection jurisdictionId={id} />
      </StatusSection>
      <div className="mt-8">
        <QASection
          entityId={id}
          entityType="jurisdiction"
          entityName={name}
          lensEnabled
          constituentJurisdictionId={id}
        />
      </div>
      <EntityComments
        entityType="jurisdiction"
        entityId={id}
        lensEnabled
        constituentJurisdictionId={id}
        startCollapsed
        heading="Community comments"
      />
    </>
  );
}

function StatusSection({ children }: { children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold text-ink">Your status</h2>
      {children}
    </section>
  );
}
