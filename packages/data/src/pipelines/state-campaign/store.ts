/**
 * The two tables of state campaign money (cc-517 A, F): what is stored, what a
 * plan changes, and the write. Nothing here names another table but `officials`,
 * which it reads.
 */

import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import type { DonorRow, Plan, TotalsRow } from "./plan";
import type { Official } from "./rules";

export type Db = Pick<Client, "query">;
export interface Rows { totals: TotalsRow[]; donors: DonorRow[] }

/**
 * Our officials of a state: its legislators by their OpenStates id, not their
 * title (one is stored as "Senator"), and its governor.
 */
export async function readOfficials(db: Db, stateName: string): Promise<Official[]> {
  const { rows } = await db.query(
    `SELECT o.id::text, o.source_ids->>'openstates_id' AS openstates_id, o.full_name AS name, coalesce(o.party::text, '') AS party, coalesce(o.district_name, '') AS district,
            CASE WHEN o.role_title = 'Governor' THEN 'Governor'
                 WHEN o.metadata->>'org_classification' = 'upper' THEN 'State Senator'
                 WHEN o.metadata->>'org_classification' = 'lower' THEN 'State Representative' END AS office
       FROM public.officials o JOIN public.jurisdictions j ON j.id = o.jurisdiction_id
      WHERE j.name = $1 AND j.type = 'state' AND o.is_active AND (o.source_ids ? 'openstates_id' OR o.role_title = 'Governor')
      ORDER BY o.id`, [stateName]);
  const none = rows.filter((r) => r.office === null);
  if (none.length) throw new Error(`${none.length} official(s) of ${stateName} have neither chamber nor the governor's title: ${none.map((r) => r.name).join(", ")}`);
  return rows as Official[];
}

const TABLES = {
  totals: { name: "public.state_campaign_totals", key: ["official_id", "state", "cycle"] },
  donors: { name: "public.state_campaign_donors", key: ["official_id", "state", "cycle", "rank"] },
} as const;
type Table = keyof typeof TABLES;
type Row = TotalsRow | DonorRow;

export const TABLE_NAMES = [TABLES.totals.name, TABLES.donors.name];

/** A state's stored rows, in the plan's own shape; null while the tables are not in this database. */
export async function readStored(db: Db, state: string): Promise<Rows | null> {
  const here = await db.query("SELECT count(to_regclass(t))::int AS n FROM unnest($1::text[]) t", [TABLE_NAMES]);
  if (here.rows[0].n !== TABLE_NAMES.length) return null;
  const read = async (t: Table) => (await db.query(`SELECT to_jsonb(t) AS row FROM ${TABLES[t].name} t WHERE state = $1`, [state])).rows.map((r) => r.row);
  return { totals: await read("totals"), donors: await read("donors") };
}

export interface Change<T> { gone: T[]; add: T[]; change: T[] }
export interface Changes { totals: Change<TotalsRow>; donors: Change<DonorRow> }

/** Pure: what turns the stored rows into the plan's. */
export function changesOf(plan: Rows, stored: Rows): Changes {
  const one = <T extends Row>(t: Table, want: readonly T[], have: readonly T[]): Change<T> => {
    const key = (r: T) => TABLES[t].key.map((k) => (r as unknown as Record<string, unknown>)[k]).join("|");
    const before = new Map(have.map((r) => [key(r), r])), after = new Set(want.map(key));
    if (after.size !== want.length) throw new Error(`the plan has two ${t} rows under one key`);
    return {
      gone: have.filter((r) => !after.has(key(r))),
      add: want.filter((r) => !before.has(key(r))),
      change: want.filter((r) => { const b = before.get(key(r)); return b !== undefined && !isDeepStrictEqual(b, r); }),
    };
  };
  return { totals: one("totals", plan.totals, stored.totals), donors: one("donors", plan.donors, stored.donors) };
}

export const countOf = (c: Changes) => ({
  totals: { add: c.totals.add.length, change: c.totals.change.length, gone: c.totals.gone.length },
  donors: { add: c.donors.add.length, change: c.donors.change.length, gone: c.donors.gone.length },
});
export const isNothing = (c: Changes): boolean => Object.values(countOf(c)).every((n) => n.add + n.change + n.gone === 0);

const CHUNK = 5000;

/**
 * Makes a state's stored rows the plan's, inside the caller's transaction, and
 * reads them back: they equal the plan, or it throws. A row that is the same
 * already is not written, so a second run over the same files writes nothing.
 */
export async function writePlan(db: Db, state: string, plan: Rows): Promise<Changes> {
  // One writer at a time; the lock goes with the transaction.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('state_campaign'))");
  const read = async () => { const s = await readStored(db, state); if (!s) throw new Error(`${TABLE_NAMES.join(" and ")} are not in this database`); return s; };
  const changes = changesOf(plan, await read());
  const chunked = async (rows: readonly Row[], sql: string) => { for (let i = 0; i < rows.length; i += CHUNK) await db.query(sql, [JSON.stringify(rows.slice(i, i + CHUNK))]); };
  for (const t of ["totals", "donors"] as const) {
    const { name, key } = TABLES[t], c = changes[t], put: Row[] = [...c.add, ...c.change];
    await chunked(c.gone, `DELETE FROM ${name} t USING jsonb_populate_recordset(NULL::${name}, $1::jsonb) g WHERE ${key.map((k) => `t.${k} = g.${k}`).join(" AND ")}`);
    if (!put.length) continue;
    const cols = Object.keys(put[0]!), rest = cols.filter((k) => !(key as readonly string[]).includes(k));
    await chunked(put, `INSERT INTO ${name} (${cols.join(", ")}) SELECT ${cols.join(", ")} FROM jsonb_populate_recordset(NULL::${name}, $1::jsonb)
      ON CONFLICT (${key.join(", ")}) DO UPDATE SET ${rest.map((k) => `${k} = EXCLUDED.${k}`).join(", ")}`);
  }
  if (!isNothing(changes) && !isNothing(changesOf(plan, await read()))) throw new Error("the tables do not read as the plan after the write: rolled back");
  return changes;
}

export const planRows = (p: Plan): Rows => ({ totals: p.totals, donors: p.donors });
