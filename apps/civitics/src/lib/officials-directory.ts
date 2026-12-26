/**
 * The officials directory's rules that need no read (cc-501): its links, what
 * a row's tag and empty vote list say, and one card a person.
 *
 * Pure, and imported by the directory's client components: keep the reads, and
 * anything that pulls in @civitics/db, in officials-directory-read.ts.
 */

import { directoryPersonCards, type DirectoryLink } from "./person-records";

// ── The links ───────────────────────────────────────────────────────────────

/** The directory with a state picked, with former members, both, or neither. */
export function directoryHref({ state, former }: { state?: string | null; former?: boolean }): string {
  const q = new URLSearchParams();
  if (state) q.set("state", state);
  if (former) q.set("status", "all");
  const s = q.toString();
  return s ? `/officials?${s}` : "/officials";
}

/** The search over every official record, candidates and appointees included. */
export function searchEveryoneHref(name: string): string {
  const q = name.trim();
  return `/search?scope=officials${q ? `&q=${encodeURIComponent(q)}` : ""}`;
}

export const NOT_LISTED_LINE = "Candidates and agency appointees aren't listed here.";

// ── What a row says ─────────────────────────────────────────────────────────

/** The tag at the end of a row, from its `chamber`: only a legislature's row has one. */
export function chamberTag(chamber: string | null): string | null {
  return chamber === "Senate" ? "SEN" : chamber === "House" ? "REP" : chamber;
}

/** The chamber filter's choices: the two of Congress, then the state chambers the list holds. */
export function chamberChoices(rows: ReadonlyArray<{ chamber: string | null }>): string[] {
  const held = new Set(rows.map((r) => r.chamber).filter((c): c is string => c !== null));
  return ["Senate", "House", ...[...held].filter((c) => c !== "Senate" && c !== "House").sort()];
}

/**
 * Under "Recent Votes" when none are stored. A governor casts none, so nothing
 * is said; no state's votes are loaded, so a legislator's say that.
 */
export function noVotesLine(row: { governor: boolean; state_office: boolean }): string | null {
  if (row.governor) return null;
  if (row.state_office) return "State votes aren't loaded yet.";
  return "Voting record loading — check back as we sync congressional data.";
}

// ── One card a person ───────────────────────────────────────────────────────

type Card = { id: string; person_page_id?: string; more_records?: number };

/**
 * The list's cards: `listed`, then the `added` rows (engaged officials, former
 * members) and the selected one, a person once (FIX-1488's R5), and the card
 * the selected id opens.
 *
 * A row is added only when its person has none in `listed`. R5 keeps a
 * person's page row, which for the vice president is the Senate seat they left:
 * adding it would replace the office held now with "Former". The selected id
 * then opens the card the person has.
 *
 * `links` is null when their read failed, and every row is then its own card.
 */
export function directoryCards<R extends Card>({ listed, added, selected, links }: {
  listed: readonly R[];
  added: readonly R[];
  selected: R | null;
  links: readonly DirectoryLink[] | null;
}): { cards: R[]; selectedId: string | null } {
  const personOf = new Map((links ?? []).map((l) => [l.officialId, l.personId]));
  const persons = new Set(listed.map((r) => personOf.get(r.id)).filter(Boolean));
  const byId = new Map(listed.map((r) => [r.id, r]));
  for (const r of selected ? [...added, selected] : added) {
    if (!byId.has(r.id) && !persons.has(personOf.get(r.id))) byId.set(r.id, r);
  }

  const cards = links === null ? [...byId.values()] : directoryPersonCards([...byId.keys()], links).map((c) => {
    const r = byId.get(c.id)!;
    return c.personPageId ? { ...r, person_page_id: c.personPageId, more_records: c.moreRecords } : r;
  });

  if (!selected) return { cards, selectedId: null };
  const person = personOf.get(selected.id);
  const card = cards.find((c) => c.id === selected.id) ?? cards.find((c) => person && personOf.get(c.id) === person);
  return { cards, selectedId: card?.id ?? null };
}
