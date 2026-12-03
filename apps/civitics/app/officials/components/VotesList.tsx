"use client";

// FIX-1482 (cc-355) — the Votes tab's list: an official's whole voting record.
//
// It opens on the page's own 100 newest votes (get_official_page), 25 shown;
// "Show more" reveals the rest 25 at a time with no request. Past the 100th,
// "Load more" asks /api/officials/[id]/votes for 50 from that row's cursor. Any
// filter replaces the list with the route's answer from the top; the route
// examines at most 500 votes a call, so a rare filter says how far it searched
// and offers to keep looking. Controls are buttons and selects that fetch, never
// links, so a crawler does not walk the record; filters are not in the URL.
//
// The span (the oldest and newest vote's date and chamber, for the Congress and
// chamber controls) is asked once, when the tab first opens. That request also
// carries the 100th row's cursor, so its rows are the first "Load more" answer
// and that click needs no request of its own. An official whose votes all fit on
// the page asks nothing: the page's rows are the span.

import { useEffect, useRef, useState } from "react";
import {
  CAST_FILTERS,
  CAST_LABELS,
  CHAMBERS,
  KIND_LABELS,
  NO_FILTERS,
  VOTE_KINDS,
  castKind,
  castWord,
  congressOptions,
  isFiltered,
  showChamberControl,
  tabVote,
  tabVoteCursor,
  voteRowLine,
  votesQueryString,
  votesShownLine,
  type CastFilter,
  type Chamber,
  type RawVote,
  type TabVote,
  type VoteKind,
  type VotesFilters,
  type VotesSpan,
} from "@/lib/official-votes";

const STEP = 25;

type PageAnswer = {
  rows: RawVote[];
  next: string | null;
  examined: number;
  examined_through: string | null;
  span?: VotesSpan;
};

async function fetchVotes(
  officialId: string,
  q: { filters: VotesFilters; after: string | null; span?: boolean },
): Promise<PageAnswer> {
  const qs = votesQueryString({ ...q.filters, after: q.after, span: q.span ?? false });
  const res = await fetch(`/api/officials/${officialId}/votes${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error(`votes: HTTP ${res.status}`);
  const body = (await res.json()) as PageAnswer;
  if (!body || !Array.isArray(body.rows)) throw new Error("votes: no rows in the answer");
  return body;
}

const castTone = (vote: string) => {
  const k = castKind(vote);
  return k === "yea" ? "bg-green-ink/10 text-green-ink" : k === "nay" ? "bg-accent/10 text-accent" : "bg-ink/5 text-ink-soft";
};

const rowDate = (d: string) =>
  new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit", timeZone: "UTC" });

type Filtered = { rows: TabVote[]; next: string | null; through: string | null; lastCount: number };

export function VotesList({
  officialId,
  voteCount,
  pageVotes,
}: {
  officialId: string;
  /** get_official_page's vote_count: every vote stored for this official. */
  voteCount: number;
  /** get_official_page's recent_votes (the newest 100), as tab rows. */
  pageVotes: TabVote[];
}) {
  const [span, setSpan] = useState<VotesSpan | null>(null);

  // The unfiltered record: the page's rows, then whatever "Load more" adds.
  const [rec, setRec] = useState<{ rows: TabVote[]; next: string | null }>(() => {
    const last = pageVotes[pageVotes.length - 1];
    return { rows: pageVotes, next: last && voteCount > pageVotes.length ? tabVoteCursor(last) : null };
  });
  const [shown, setShown] = useState(Math.min(STEP, pageVotes.length));
  const prefetch = useRef<{ after: string; rows: TabVote[]; next: string | null } | null>(null);

  const [filters, setFilters] = useState<VotesFilters>(NO_FILTERS);
  const [filt, setFilt] = useState<Filtered | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  const retry = useRef<(() => void) | null>(null);
  const reqId = useRef(0);

  // The span, once, when the tab first opens.
  useEffect(() => {
    const first = pageVotes[0];
    const last = pageVotes[pageVotes.length - 1];
    if (!first || !last) return;
    const after = rec.next;
    if (after === null) {
      // Every vote is on the page: its first and last rows are the span.
      setSpan({
        newest: first.date ? { voted_at: first.date, chamber: first.chamber ?? "" } : null,
        oldest: last.date ? { voted_at: last.date, chamber: last.chamber ?? "" } : null,
      });
      return;
    }
    let live = true;
    fetchVotes(officialId, { filters: NO_FILTERS, after, span: true })
      .then((p) => {
        if (!live) return;
        if (p.span) setSpan(p.span);
        prefetch.current = { after, rows: p.rows.map(tabVote), next: p.next };
      })
      .catch(() => {
        // No span: the Congress and chamber controls are not drawn; the list
        // and "Load more" still work.
      });
    return () => {
      live = false;
    };
    // Once per mount: the page's rows and the first cursor do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function loadMore() {
    const after = rec.next;
    if (!after) return;
    const pf = prefetch.current;
    if (pf && pf.after === after) {
      prefetch.current = null;
      setRec((r) => ({ rows: [...r.rows, ...pf.rows], next: pf.next }));
      setShown((s) => s + pf.rows.length);
      return;
    }
    const id = ++reqId.current;
    setStatus("loading");
    retry.current = loadMore;
    fetchVotes(officialId, { filters: NO_FILTERS, after })
      .then((p) => {
        if (id !== reqId.current) return;
        const rows = p.rows.map(tabVote);
        setRec((r) => ({ rows: [...r.rows, ...rows], next: p.next }));
        setShown((s) => s + rows.length);
        setStatus("idle");
      })
      .catch(() => {
        if (id === reqId.current) setStatus("failed");
      });
  }

  function search(f: VotesFilters, after: string | null) {
    const id = ++reqId.current;
    setStatus("loading");
    if (after === null) setFilt(null);
    retry.current = () => search(f, after);
    fetchVotes(officialId, { filters: f, after })
      .then((p) => {
        if (id !== reqId.current) return;
        const rows = p.rows.map(tabVote);
        setFilt((prev) => ({
          rows: after === null || !prev ? rows : [...prev.rows, ...rows],
          next: p.next,
          through: p.examined_through ?? prev?.through ?? null,
          lastCount: rows.length,
        }));
        setStatus("idle");
      })
      .catch(() => {
        if (id === reqId.current) setStatus("failed");
      });
  }

  function applyFilters(f: VotesFilters) {
    setFilters(f);
    if (isFiltered(f)) {
      search(f, null);
    } else {
      reqId.current++;
      setFilt(null);
      setStatus("idle");
    }
  }

  const filtered = isFiltered(filters);
  const congresses = congressOptions(span);
  const chamberControl = showChamberControl(span);

  // What the list shows, and the line above it.
  const visible = filtered ? filt?.rows ?? [] : rec.rows.slice(0, shown);
  const atEnd = filtered ? filt !== null && filt.next === null : rec.next === null && shown >= rec.rows.length;
  const through = filtered ? filt?.through ?? null : visible[visible.length - 1]?.date ?? null;
  const searching = filtered && filt === null && status === "loading";
  const line =
    searching || (filtered && filt === null)
      ? null
      : votesShownLine({ shown: visible.length, total: voteCount, filters, atEnd, through });

  const selectCls =
    "border border-rule bg-card px-2 py-1 text-xs text-ink focus:outline-none focus:ring-1 focus:ring-accent";

  return (
    <div>
      <h3 className="text-sm font-semibold text-ink mb-3">Voting Record</h3>

      {pageVotes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-2" role="group" aria-label="Filter votes">
          {congresses.length > 0 && (
            <select
              aria-label="Congress"
              className={selectCls}
              value={filters.congress ?? ""}
              onChange={(e) => applyFilters({ ...filters, congress: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">All Congresses</option>
              {congresses.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="How they voted"
            className={selectCls}
            value={filters.cast ?? ""}
            onChange={(e) => applyFilters({ ...filters, cast: (e.target.value || null) as CastFilter | null })}
          >
            <option value="">Any vote cast</option>
            {CAST_FILTERS.map((c) => (
              <option key={c} value={c}>
                {CAST_LABELS[c]}
              </option>
            ))}
          </select>
          <select
            aria-label="Kind of vote"
            className={selectCls}
            value={filters.kind ?? ""}
            onChange={(e) => applyFilters({ ...filters, kind: (e.target.value || null) as VoteKind | null })}
          >
            <option value="">Any kind of vote</option>
            {VOTE_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
          {chamberControl && (
            <select
              aria-label="Chamber"
              className={selectCls}
              value={filters.chamber ?? ""}
              onChange={(e) => applyFilters({ ...filters, chamber: (e.target.value || null) as Chamber | null })}
            >
              <option value="">Both chambers</option>
              {CHAMBERS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
          {filtered && (
            <button
              type="button"
              onClick={() => applyFilters(NO_FILTERS)}
              className="px-2 py-1 text-xs text-accent hover:underline"
            >
              Clear
            </button>
          )}
        </div>
      )}

      <p className="font-mono text-[10px] tabular-nums text-ink-soft/70 mb-2 min-h-[15px]" aria-live="polite">
        {searching ? "Searching…" : line}
      </p>

      {pageVotes.length === 0 ? (
        <p className="border border-rule px-4 py-6 text-center text-xs text-ink-soft">No votes on record.</p>
      ) : searching ? (
        <p className="border border-rule px-4 py-6 text-center text-xs text-ink-soft">Loading votes…</p>
      ) : filtered && filt === null && status === "failed" ? (
        <FailedState onRetry={() => retry.current?.()} />
      ) : visible.length === 0 && filtered && atEnd ? (
        <p className="border border-rule px-4 py-6 text-center text-xs text-ink-soft">No votes match these filters.</p>
      ) : (
        visible.length > 0 && <VoteRows votes={visible} />
      )}

      {status === "failed" && (!filtered || filt !== null) && (
        <div className="mt-2">
          <FailedState onRetry={() => retry.current?.()} />
        </div>
      )}

      {status !== "failed" && (
        <div className="mt-2 flex justify-center">
          {!filtered && shown < rec.rows.length ? (
            <MoreButton onClick={() => setShown((s) => Math.min(s + STEP, rec.rows.length))}>Show more</MoreButton>
          ) : !filtered && rec.next ? (
            <MoreButton onClick={loadMore} busy={status === "loading"}>
              Load more
            </MoreButton>
          ) : filtered && filt?.next ? (
            <MoreButton onClick={() => search(filters, filt.next)} busy={status === "loading"}>
              {filt.lastCount >= 50 ? "Load more" : "Keep looking"}
            </MoreButton>
          ) : null}
        </div>
      )}
    </div>
  );
}

function MoreButton({ onClick, busy = false, children }: { onClick: () => void; busy?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="border border-rule bg-card px-4 py-1.5 text-xs font-medium text-ink hover:bg-paper-2 disabled:cursor-wait disabled:opacity-60"
    >
      {busy ? "Loading…" : children}
    </button>
  );
}

function FailedState({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center justify-center gap-3 border border-rule px-4 py-4 text-xs text-ink-soft">
      <span>Couldn&apos;t load these votes.</span>
      <button type="button" onClick={onRetry} className="font-medium text-accent hover:underline">
        Retry
      </button>
    </div>
  );
}

function VoteRows({ votes }: { votes: TabVote[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  return (
    <div className="divide-y divide-rule/60 border border-rule overflow-hidden">
      {votes.map((v) => {
        const isExpanded = expandedId === v.id;
        // FIX-1449 (D4): the question and chamber sit on the row, so the
        // expander holds only the proposal link.
        const hasDetail = !!v.proposalId;
        const line = voteRowLine({
          title: v.title,
          vote_question: v.voteQuestion,
          chamber: v.chamber,
          roll_class: v.rollClass,
        });
        return (
          <div key={v.id}>
            <button
              type="button"
              onClick={() => hasDetail && setExpandedId(isExpanded ? null : v.id)}
              className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${hasDetail ? "hover:bg-paper-2" : "cursor-default"} ${isExpanded ? "bg-paper-2" : ""}`}
            >
              {/* FIX-1482 (V10): the badge says what was cast. */}
              <span
                className={`shrink-0 w-[4.75rem] text-center px-1 py-0.5 font-mono text-[10px] font-bold ${castTone(v.vote)}`}
              >
                {castWord(v.vote)}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-xs text-ink truncate">{line.title}</span>
                {(line.detail || line.classWord) && (
                  <span className="block text-[10px] text-ink-soft/70 truncate">
                    {line.detail}
                    {line.detail && line.classWord ? " · " : ""}
                    {line.classWord && <span className="italic">{line.classWord}</span>}
                  </span>
                )}
              </span>
              {v.date && (
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-soft/70">{rowDate(v.date)}</span>
              )}
              {hasDetail && (
                <span className="shrink-0 text-[10px] text-ink-soft/70 ml-1" aria-hidden="true">
                  {isExpanded ? "▲" : "▼"}
                </span>
              )}
            </button>
            {isExpanded && (
              <div className="px-4 pb-3 pt-1 bg-paper-2 border-t border-rule/60 space-y-1.5">
                {v.proposalId && (
                  <a
                    href={`/proposals/${v.proposalId}`}
                    className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline font-medium"
                  >
                    View proposal →
                  </a>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
