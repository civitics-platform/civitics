/**
 * FIX-1505 — the helper every database test goes through (lib/clone-db.ts): off
 * unless asked, and never another machine, whatever the environment names. No
 * database: nothing here gets as far as a connect.
 *
 * Runs via:  tsx --test src/__tests__/clone-db.test.ts
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { cloneDsn, localOnly, openClone } from "./lib/clone-db";

const saved = { clone: process.env["CIVITICS_CLONE_TESTS"], url: process.env["SUPABASE_DB_URL"] };
const connect = Client.prototype.connect;
let connects = 0;

function world(clone: string | undefined, url: string | undefined) {
  connects = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Client.prototype.connect = (async () => { connects++; }) as any;
  for (const [k, v] of [["CIVITICS_CLONE_TESTS", clone], ["SUPABASE_DB_URL", url]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const skips: string[] = [];
  return { t: { skip: (m: string) => void skips.push(m) }, skips };
}
afterEach(() => {
  world(saved.clone, saved.url);
  Client.prototype.connect = connect;
});

const AWAY = "postgresql://postgres.ref:hunter2@aws-0-us-west-2.pooler.supabase.com:5432/postgres";
const HERE = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

test("with the variable unset the case skips and nothing connects, whatever the address", async () => {
  for (const url of [undefined, HERE, AWAY]) {
    const w = world(undefined, url);
    assert.equal(await openClone(w.t), null);
    assert.deepEqual(w.skips, ["set CIVITICS_CLONE_TESTS=1 to run against the migrated clone"]);
    assert.equal(connects, 0);
    assert.equal(cloneDsn(), HERE, "a file's constant is the local one, so its pure cases still load");
  }
});

test("with it set, another machine throws before a connect and is not a skip", async () => {
  const w = world("1", AWAY);
  await assert.rejects(openClone(w.t), /only this machine's database, not aws-0-us-west-2\.pooler\.supabase\.com/);
  assert.throws(() => cloneDsn(), (e: Error) => !e.message.includes("hunter2"), "the message carries no password");
  assert.deepEqual([w.skips, connects], [[], 0]);
});

test("with it set, this machine connects: the default, or another local port", async () => {
  for (const url of [undefined, "", HERE, "postgresql://postgres@localhost:6543/postgres"]) {
    const w = world("1", url);
    const c = await openClone(w.t);
    assert.ok(c);
    assert.deepEqual([c.host, c.port, connects], url?.includes("6543") ? ["localhost", 6543, 1] : ["127.0.0.1", 54322, 1]);
  }
});

test("the host is the one pg would dial, not the one the string shows first", () => {
  assert.throws(() => localOnly(`${HERE}?host=db.example.com`), /not db\.example\.com/);
  assert.throws(() => localOnly("postgresql://127.0.0.1@db.example.com/postgres"), /not db\.example\.com/);
  assert.throws(() => localOnly("postgresql://postgres@127.0.0.1.example.com/postgres"), /not 127\.0\.0\.1\.example\.com/);
  assert.equal(localOnly(HERE), HERE);
});
