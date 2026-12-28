/**
 * An in-memory stand-in for the one Postgres behaviour the streamed FEC writers
 * lean on (cc-471): a multi-row `INSERT … ON CONFLICT … DO UPDATE … WHERE (any
 * SET column differs) [RETURNING …]`, and the donor-id read beside it. It is
 * put under `pg.Client`, so `upsertStreamed` runs whole, with its own batching
 * and its own connection, and no database.
 *
 * It models the writers' statements, the emit set's and the run state's checkpoint
 * (cc-488), and nothing else: any other SQL throws. The
 * same cases run on the clone where a real answer matters
 * (landing-shadow-e2e.test.ts).
 */

import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";

type Row = Record<string, unknown>;

export interface FakePg {
  /** Every INSERT's text, in order. */
  inserts: string[];
  /** Set, a statement it answers true to is refused, as a lost connection or a bad batch is. */
  refuse: ((sql: string) => boolean) | null;
  rows(table: string): Row[];
  /** `pipeline_state`, by key: what the checkpoint writes over the writers' connection. */
  state: Map<string, unknown>;
  /** `pipeline_state` through PostgREST: the calls run-state.ts makes. */
  db: unknown;
  /** The emit keys recorded and still held, by run and source. */
  emitted: Map<string, number>;
  /** Digest of the INSERT texts, for pinning them. */
  insertsDigest(): string;
  restore(): void;
}

const INSERT = /^INSERT INTO public\."(\w+)" \(([^)]*)\) VALUES (.*) ON CONFLICT \(([^)]*)\) DO UPDATE SET (.*?)( WHERE \(.*\))?( RETURNING (.*))?$/s;
const idents = (list: string): string[] => [...list.matchAll(/"(\w+)"/g)].map((m) => m[1]!);

/** Replace `pg.Client`'s three methods until `restore()`. */
export function installFakePg(): FakePg {
  const tables = new Map<string, Map<string, Row>>();
  const inserts: string[] = [];
  const table = (name: string): Map<string, Row> => {
    let t = tables.get(name);
    if (!t) tables.set(name, (t = new Map()));
    return t;
  };

  function insert(sql: string, params: unknown[]): { rows: Row[]; rowCount: number } {
    const m = INSERT.exec(sql);
    if (!m) throw new Error(`fake-pg: not a statement it models: ${sql.slice(0, 120)}`);
    const [, name, cols, , conflict, set, where, , returning] = m;
    const columns = idents(cols!), arbiter = idents(conflict!);
    const setColumns = [...set!.matchAll(/"(\w+)" = EXCLUDED/g)].map((x) => x[1]!);
    const t = table(name!);
    const out: Row[] = [];
    for (let p = 0; p < params.length; p += columns.length) {
      const sent: Row = Object.fromEntries(columns.map((c, i) => [c, params[p + i]]));
      const key = JSON.stringify(arbiter.map((c) => sent[c]));
      const held = t.get(key);
      if (held && where && setColumns.every((c) => held[c] === sent[c])) continue;
      const row = held ?? { id: randomUUID(), ...sent };
      if (held) for (const c of setColumns) held[c] = sent[c];
      else t.set(key, row);
      out.push(row);
    }
    const wanted = returning ? idents(returning) : [];
    return { rows: wanted.length ? out.map((r) => Object.fromEntries(wanted.map((c) => [c, r[c]]))) : [], rowCount: out.length };
  }

  const state = new Map<string, unknown>();
  const emitted = new Map<string, number>();
  const db = {
    from: (name: string) => {
      if (name !== "pipeline_state") throw new Error(`fake-pg: no table ${name} through PostgREST`);
      return {
        select: () => ({ eq: (_: string, key: string) => ({
          maybeSingle: async () => ({ data: state.has(key) ? { value: structuredClone(state.get(key)) } : null, error: null }),
        }) }),
        upsert: async (row: { key: string; value: unknown }) => { state.set(row.key, structuredClone(row.value)); return { error: null }; },
        delete: () => ({ eq: async (_: string, key: string) => { state.delete(key); return { error: null }; } }),
      };
    },
  };

  const proto = Client.prototype as unknown as Record<string, unknown>;
  const real = { connect: proto["connect"], query: proto["query"], end: proto["end"] };
  proto["connect"] = async () => undefined;
  proto["end"] = async () => undefined;
  proto["query"] = async (sql: string, params: unknown[] = []) => {
    if (fake.refuse?.(sql)) throw new Error("fake-pg: refused");
    if (sql.startsWith("SET statement_timeout")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO public.pipeline_state")) {
      state.set(params[0] as string, JSON.parse(params[1] as string));
      return { rows: [], rowCount: 1 };
    }
    if (/^\s*(WITH superseded|DELETE FROM public\.fec_emit_keys|INSERT INTO public\.fec_emit_(runs|keys))/.test(sql)) {
      const keysInsert = sql.includes("unnest(");
      const slice = `${params[0]} ${params[2]}`;
      if (sql.startsWith("DELETE")) emitted.delete(slice);
      else emitted.set(slice, (emitted.get(slice) ?? 0) + (keysInsert ? (params[5] as unknown[]).length : 0));
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("SELECT id, donor_fingerprint FROM public.financial_entities")) {
      const wanted = new Set(params[0] as string[]);
      const rows = [...table("financial_entities").values()].filter((r) => wanted.has(r["donor_fingerprint"] as string));
      return { rows: rows.map((r) => ({ id: r["id"], donor_fingerprint: r["donor_fingerprint"] })), rowCount: rows.length };
    }
    inserts.push(sql);
    return insert(sql, params);
  };

  const fake: FakePg = {
    inserts,
    refuse: null,
    rows: (name) => [...table(name).values()],
    state, db, emitted,
    insertsDigest: () => createHash("sha256").update(inserts.join("\n")).digest("hex"),
    restore: () => { Object.assign(proto, real); },
  };
  return fake;
}
