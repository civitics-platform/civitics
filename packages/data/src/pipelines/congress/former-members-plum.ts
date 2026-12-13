/**
 * FIX-1464 (cc-415 F3) — PLUM's own facts for a stub that carries a `plum_id`,
 * as pure functions: the lines Craig reads before he writes a verdict in
 * `former-members-reviewed.tsv`.
 *
 * THE SOURCE is the file plum-book already reads (`../plum-book/index.ts`):
 * OpenSanctions' `us_plum_book` dataset, `entities.ftm.json` (one FtM entity a
 * line) and `index.json` (its dates). A `plum_id` is a `Person` entity's id
 * (`usplum-…`); an `Occupancy` names the person (`holder`) and a `Position`
 * (`post`) whose `name` is the title with the agency as its last
 * comma-separated segment ("UNITED STATES ATTORNEY, …, DEPARTMENT OF JUSTICE").
 * The split here is that segment, as written; plum-book's own match against
 * `agencies` is not repeated.
 *
 * The file holds the CURRENT dataset: an appointee who has left the book since
 * plum-book linked the stub is not in it, and prints as such.
 */

export const PLUM_FTM_URL = "https://data.opensanctions.org/datasets/latest/us_plum_book/entities.ftm.json";
export const PLUM_INDEX_URL = "https://data.opensanctions.org/datasets/latest/us_plum_book/index.json";

interface FtmEntity {
  id: string;
  schema: string;
  properties: Record<string, string[]>;
}

export interface PlumDataset {
  /** index.json's `version`, `last_change` and `updated_at`, each or null. */
  version: string | null;
  last_change: string | null;
  updated_at: string | null;
  persons: Map<string, FtmEntity>;
  positions: Map<string, FtmEntity>;
  /** Person id → their occupancies, in file order. */
  occupancies: Map<string, FtmEntity[]>;
}

export interface PlumIndex {
  version?: string;
  last_change?: string;
  updated_at?: string;
}

/** The two files' text → the dataset. A malformed line is skipped, as plum-book skips it. */
export function parsePlumDataset(ftmText: string, index: PlumIndex | null): PlumDataset {
  const persons = new Map<string, FtmEntity>();
  const positions = new Map<string, FtmEntity>();
  const occupancies = new Map<string, FtmEntity[]>();
  for (const line of ftmText.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let e: FtmEntity;
    try {
      e = JSON.parse(t) as FtmEntity;
    } catch {
      continue;
    }
    if (!e || typeof e.id !== "string" || !e.properties) continue;
    if (e.schema === "Person") persons.set(e.id, e);
    else if (e.schema === "Position") positions.set(e.id, e);
    else if (e.schema === "Occupancy") {
      for (const h of e.properties["holder"] ?? []) {
        const list = occupancies.get(h) ?? [];
        list.push(e);
        occupancies.set(h, list);
      }
    }
  }
  return {
    version: index?.version ?? null,
    last_change: index?.last_change ?? null,
    updated_at: index?.updated_at ?? null,
    persons,
    positions,
    occupancies,
  };
}

/** A position's name → its title and its agency (the last comma-separated segment), as written. */
export function splitPositionAgency(name: string): { title: string; agency: string | null } {
  const i = name.lastIndexOf(", ");
  if (i <= 0) return { title: name, agency: null };
  return { title: name.slice(0, i), agency: name.slice(i + 2) };
}

export interface PlumPosition {
  title: string;
  agency: string | null;
  status: string | null;
  start: string | null;
  end: string | null;
}

export interface PlumFact {
  plum_id: string;
  /** False: the dataset holds no Person of this id. */
  found: boolean;
  name: string | null;
  positions: PlumPosition[];
}

const first = (e: FtmEntity | undefined, prop: string): string | null => e?.properties[prop]?.[0] ?? null;

/** PLUM's facts for one `plum_id`: the person's name and each position held, from the occupancies (else the person's own `position`). */
export function plumFactFor(plumId: string, ds: PlumDataset): PlumFact {
  const p = ds.persons.get(plumId);
  if (!p) return { plum_id: plumId, found: false, name: null, positions: [] };
  const positions: PlumPosition[] = [];
  for (const o of ds.occupancies.get(plumId) ?? []) {
    const post = ds.positions.get(first(o, "post") ?? "");
    const name = first(post, "name");
    if (!name) continue;
    positions.push({ ...splitPositionAgency(name), status: first(o, "status"), start: first(o, "startDate"), end: first(o, "endDate") });
  }
  if (positions.length === 0) {
    for (const name of p.properties["position"] ?? []) positions.push({ ...splitPositionAgency(name), status: null, start: null, end: null });
  }
  return { plum_id: plumId, found: true, name: first(p, "name"), positions };
}

/** One line: `JAMES BISHOP — UNITED STATES ATTORNEY, … / DEPARTMENT OF JUSTICE (current, from 2026-06-04)`. */
export function renderPlumFact(f: PlumFact, ds: Pick<PlumDataset, "version">): string {
  if (!f.found) return `${f.plum_id}: not in the dataset (${ds.version ?? "version unknown"})`;
  const pos = f.positions.map((x) => {
    const when = [x.status, x.start ? `from ${x.start}` : null, x.end ? `to ${x.end}` : null].filter(Boolean).join(", ");
    return `${x.title}${x.agency ? ` / ${x.agency}` : ""}${when ? ` (${when})` : ""}`;
  });
  return `${f.plum_id}: ${f.name ?? "(no name)"} — ${pos.length ? pos.join("; ") : "(no position)"}`;
}
