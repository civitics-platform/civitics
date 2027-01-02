// db-query-columns.mjs — `db-query.mjs --local --columns <table>` (cc-551): a table's
// columns by one command, so a query on the clone names one that is there. Pure, so
// scripts/test-db-query.mjs can assert the query and the answer without a database.

import { sqlLiteral } from "./db-query-prelude.mjs";

const bare = (table) => String(table ?? "").replace(/^public\./, "");

/** Why --columns cannot be used as it was, or null. `others` are the flags and the SQL that were given beside it. */
export function columnsProblem({ table, target, others = [] }) {
  if (!bare(table) || bare(table).startsWith("-")) return "--columns needs the name of a table";
  if (target === "prod") return "--columns reads the local clone only. What only prod can say, a prompt asks for";
  return others.length ? `--columns goes with --local alone, not with ${others.join(" or ")}` : null;
}

/** One JSON value: each column of that table, view or materialized view of `public`, in order. An empty list when there is none. */
export const columnsSql = (table) => `SELECT coalesce(jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'not_null', a.attnotnull) ORDER BY a.attnum), '[]')
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ${sqlLiteral(bare(table))} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped;`;

/** What psql printed for that query → { ok, lines }: a line a column, or the one that says there is no such table. */
export function columnsAnswer(out, table) {
  const columns = JSON.parse(out);
  if (!columns.length) return { ok: false, lines: [`no table or view public.${bare(table)} on the local clone`] };
  const wide = (key) => Math.max(...columns.map((c) => c[key].length));
  const [name, type] = [wide("name"), wide("type")];
  return { ok: true, lines: columns.map((c) => `${c.name.padEnd(name)}  ${c.type.padEnd(type)}  ${c.not_null ? "not null" : "null"}`) };
}
