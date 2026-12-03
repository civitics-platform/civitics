/**
 * cc-359 — a fake `pg` client for the vote-rolls walker's unit tests: every
 * statement is recorded, and each is answered from a table of canned replies
 * keyed on the statement's text. No database.
 *
 * `statementLog()` normalises the instants a run stamps (detail_fetched_at, a
 * list's `at`), so two runs on two days compare equal. It is how the
 * switch-off test holds a run to the statements of the walker before cc-359:
 * `__fixtures__/vote-rolls-switch-off-statements.json` was recorded from the
 * walker at bba7f0a0 (`CIVITICS_RECORD_GOLDEN=1`), before any edit.
 */

import type { Client } from "pg";

export interface Statement {
  text: string;
  values: unknown[];
}

export type Reply = { rows?: unknown[]; rowCount?: number } | Error;

/** One canned reply: the first rule whose `match` the text satisfies answers. */
export interface Rule {
  match: RegExp;
  reply: (values: unknown[], text: string) => Reply;
}

export interface FakeClient {
  client: Client;
  statements: Statement[];
}

export function fakeClient(rules: readonly Rule[]): FakeClient {
  const statements: Statement[] = [];
  const query = async (text: string, values: unknown[] = []) => {
    statements.push({ text, values });
    const rule = rules.find((r) => r.match.test(text));
    const r: Reply = rule ? rule.reply(values, text) : {};
    if (r instanceof Error) throw r;
    const rows = r.rows ?? [];
    return { rows, rowCount: r.rowCount ?? rows.length };
  };
  return { client: { query } as unknown as Client, statements };
}

const INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;

/** The statements as a stable list: whitespace runs collapsed, every ISO instant replaced by `<at>`. */
export function statementLog(statements: readonly Statement[]): Array<[string, string]> {
  return statements.map((s) => [
    s.text.replace(/\s+/g, " ").trim(),
    JSON.stringify(s.values).replace(INSTANT, "<at>"),
  ]);
}
