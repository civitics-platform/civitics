"use client";

// FIX-1512 (cc-414, record-pages s5b) — the officials page's Bills tab: the measures a
// member sponsored, then the ones they cosponsored, as they are on record HERE,
// with a link to the member's whole record on Congress.gov. No "N of M"
// (Craig's ruling B1): Congress.gov counts a whole career, ours begin at the
// 117th Congress.
//
// Mounted the first time the tab opens and kept mounted (ProfileTabs), so it
// asks /api/officials/[id]/bills once: the summary (counts by Congress, for
// the headings and the Congress control), the sponsored list and the first 50
// cosponsored rows, together. A Congress picked asks for the two lists again;
// "Load more" asks for the next 50 cosponsored rows from the cursor. Controls
// are buttons and a select that fetch, never links, so a crawler does not walk
// the record.
//
// A failed read prints "Could not load" with a retry — never the empty
// sentence, which needs a summary that was read and holds no row.

import { useEffect, useRef, useState } from "react";
import { ordinal } from "@/lib/official-votes";
import {
  EMPTY_SENTENCE,
  ON_RECORD_SENTENCE,
  billsQueryString,
  congressFilterOptions,
  congressGovMemberUrl,
  sectionCounts,
  shortDate,
  shownLine,
  statusWord,
  withdrawnNote,
  withdrewLabel,
  type BillRow,
  type BillsSummary,
  type BillsView,
  type CosponsoredRow,
} from "@/lib/official-bills";

type SponsoredAnswer = { rows: BillRow[]; capped: boolean };
type CosponsoredAnswer = { rows: CosponsoredRow[]; next: string | null };
type Lists = { sponsored: SponsoredAnswer; cosponsored: CosponsoredAnswer };

async function fetchBills<T>(
  officialId: string,
  q: { view: BillsView; congress?: number | null; after?: string | null },
  ok: (body: unknown) => boolean,
): Promise<T> {
  const res = await fetch(`/api/officials/${officialId}/bills?${billsQueryString(q)}`);
  if (!res.ok) throw new Error(`bills: HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!ok(body)) throw new Error(`bills: unexpected answer for view=${q.view}`);
  return body as T;
}

const hasRows = (b: unknown) => !!b && Array.isArray((b as { rows?: unknown }).rows);
const isSummary = (b: unknown) => !!b && Array.isArray((b as { congresses?: unknown }).congresses);

export function BillsTab({ officialId, bioguide }: { officialId: string; bioguide: string }) {
  const [summary, setSummary] = useState<BillsSummary | null>(null);
  const [congress, setCongress] = useState<number | null>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "failed">("loading");
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  const reqId = useRef(0);

  function load(c: number | null, withSummary: boolean) {
    const id = ++reqId.current;
    setStatus("loading");
    setMore("idle");
    Promise.all([
      withSummary ? fetchBills<BillsSummary>(officialId, { view: "summary" }, isSummary) : Promise.resolve(null),
      fetchBills<SponsoredAnswer>(officialId, { view: "sponsored", congress: c }, hasRows),
      fetchBills<CosponsoredAnswer>(officialId, { view: "cosponsored", congress: c }, hasRows),
    ])
      .then(([s, sponsored, cosponsored]) => {
        if (id !== reqId.current) return;
        if (s) setSummary(s);
        setLists({ sponsored, cosponsored });
        setStatus("ok");
      })
      .catch(() => {
        if (id === reqId.current) setStatus("failed");
      });
  }

  // Once, when the tab first opens.
  useEffect(() => {
    load(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(c: number | null) {
    setCongress(c);
    load(c, summary === null);
  }

  function loadMore() {
    const after = lists?.cosponsored.next;
    if (!after) return;
    const id = reqId.current;
    setMore("loading");
    fetchBills<CosponsoredAnswer>(officialId, { view: "cosponsored", congress, after }, hasRows)
      .then((p) => {
        if (id !== reqId.current) return;
        setLists((l) => (l ? { ...l, cosponsored: { rows: [...l.cosponsored.rows, ...p.rows], next: p.next } } : l));
        setMore("idle");
      })
      .catch(() => {
        if (id === reqId.current) setMore("failed");
      });
  }

  const memberUrl = congressGovMemberUrl(bioguide);
  const total = summary ? summary.sponsored + summary.cosponsored + summary.withdrawn : 0;
  const options = congressFilterOptions(summary);
  const counts = summary ? sectionCounts(summary, congress) : null;

  return (
    <div className="p-6 space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-ink">Measures on record here</h3>
        <p className="mt-1 text-xs leading-relaxed text-ink-soft">{ON_RECORD_SENTENCE}</p>
        {memberUrl && (
          <a
            href={memberUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
          >
            The full record is on Congress.gov →
          </a>
        )}
      </div>

      {summary && total > 0 && options.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter measures">
          <select
            aria-label="Congress"
            className="border border-rule bg-card px-2 py-1 text-xs text-ink focus:outline-none focus:ring-1 focus:ring-accent"
            value={congress ?? ""}
            disabled={status === "loading"}
            onChange={(e) => pick(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">All Congresses · {total.toLocaleString("en-US")}</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {status === "failed" ? (
        <FailedState onRetry={() => load(congress, summary === null)} />
      ) : status === "loading" || !summary || !lists || !counts ? (
        <p className="border border-rule px-4 py-6 text-center text-xs text-ink-soft">Loading measures…</p>
      ) : total === 0 ? (
        <p className="border border-rule px-4 py-6 text-center text-xs text-ink-soft">{EMPTY_SENTENCE}</p>
      ) : (
        <>
          <section>
            <h3 className="text-sm font-semibold text-ink mb-2">
              Sponsored <span className="font-mono tabular-nums text-ink-soft">({counts.sponsored.toLocaleString("en-US")})</span>
            </h3>
            {lists.sponsored.capped && (
              <p className="font-mono text-[10px] tabular-nums text-ink-soft/70 mb-2">
                Showing the newest {lists.sponsored.rows.length.toLocaleString("en-US")}
              </p>
            )}
            {lists.sponsored.rows.length === 0 ? (
              <p className="border border-rule px-4 py-4 text-center text-xs text-ink-soft">
                No sponsored measures on record here{congress !== null ? " for this Congress" : ""}.
              </p>
            ) : (
              <MeasureRows rows={lists.sponsored.rows} />
            )}
          </section>

          <section>
            <h3 className="text-sm font-semibold text-ink mb-2">
              Cosponsored <span className="font-mono tabular-nums text-ink-soft">({counts.cosponsored.toLocaleString("en-US")})</span>
            </h3>
            {(withdrawnNote(counts.withdrawn) || shownLine(lists.cosponsored.rows.length, counts.cosponsored + counts.withdrawn)) && (
              <p className="font-mono text-[10px] tabular-nums text-ink-soft/70 mb-2">
                {[withdrawnNote(counts.withdrawn), shownLine(lists.cosponsored.rows.length, counts.cosponsored + counts.withdrawn)]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {lists.cosponsored.rows.length === 0 ? (
              <p className="border border-rule px-4 py-4 text-center text-xs text-ink-soft">
                No cosponsored measures on record here{congress !== null ? " for this Congress" : ""}.
              </p>
            ) : (
              <MeasureRows rows={lists.cosponsored.rows} />
            )}
            {more === "failed" ? (
              <div className="mt-2">
                <FailedState onRetry={loadMore} />
              </div>
            ) : (
              lists.cosponsored.next && (
                <div className="mt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={loadMore}
                    disabled={more === "loading"}
                    className="border border-rule bg-card px-4 py-1.5 text-xs font-medium text-ink hover:bg-paper-2 disabled:cursor-wait disabled:opacity-60"
                  >
                    {more === "loading" ? "Loading…" : "Load more"}
                  </button>
                </div>
              )
            )}
          </section>
        </>
      )}
    </div>
  );
}

function FailedState({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center justify-center gap-3 border border-rule px-4 py-4 text-xs text-ink-soft">
      <span>Could not load these measures.</span>
      <button type="button" onClick={onRetry} className="font-medium text-accent hover:underline">
        Retry
      </button>
    </div>
  );
}

function MeasureRows({ rows }: { rows: Array<BillRow | CosponsoredRow> }) {
  return (
    <div className="divide-y divide-rule/60 border border-rule overflow-hidden">
      {rows.map((r) => {
        const co = "is_original_cosponsor" in r ? r : null;
        const withdrawn = !!co?.date_withdrawn;
        const introduced = shortDate(r.introduced_at);
        const meta = [
          r.congress_number !== null ? `${ordinal(r.congress_number)} Congress` : null,
          introduced ? `Introduced ${introduced}` : null,
          statusWord(r.status),
        ].filter(Boolean);
        return (
          <a
            key={r.proposal_id}
            href={`/proposals/${r.proposal_id}`}
            className={`flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-paper-2 ${withdrawn ? "opacity-70" : ""}`}
          >
            <span className="shrink-0 w-[5.5rem] pt-px font-mono text-[10px] font-bold tabular-nums text-ink-soft">
              {r.bill_number ?? "—"}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-xs text-ink line-clamp-2">{r.title}</span>
              <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-ink-soft/70">
                <span>{meta.join(" · ")}</span>
                {co?.is_original_cosponsor && (
                  <span className="bg-civic-blue/10 px-1 py-px font-medium text-civic-blue">Original cosponsor</span>
                )}
                {withdrawn && (
                  <span className="bg-accent/10 px-1 py-px font-medium text-accent">{withdrewLabel(co?.date_withdrawn)}</span>
                )}
              </span>
            </span>
          </a>
        );
      })}
    </div>
  );
}
