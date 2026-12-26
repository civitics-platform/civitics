/**
 * FIX-1533, the landing's shadow (cc-471 Item 4) — the end-to-end case on a real
 * Postgres: two landings of two known drops on the local clone, the second with
 * the first's kept files as its base. What it adds to landing-shadow.test.ts is
 * what Postgres itself returns under `ON CONFLICT … WHERE … RETURNING`, jsonb
 * equality included.
 *
 * Opt-in, as every clone case is; CI has no database:
 *
 *   CIVITICS_CLONE_TESTS=1 pnpm --filter @civitics/data exec tsx --test \
 *     src/pipelines/fec-bulk/landing-shadow-e2e.test.ts
 *
 * One transaction, rolled back: every connection the writers open is the one
 * this test holds, so the shared clone never sees a row. The two recipients are
 * ids no row has: neither end of a donation is a foreign key.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import { Client } from "pg";

import { BASE_DROP, NEXT_DROP, DROP_1, DROP_2, bucketIn, landDrop } from "../../__tests__/lib/landing-fixture";
import { cloneDsn } from "../../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();
const STAGES = ["donor-entities", "indiv-to-candidate", "indiv-to-committee"] as const;
const NONE = { recipient_moved: 0, unexplained: 0 };

test("clone: the second drop over the first misses nothing, and a third landing of it writes nothing", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") return t.skip("set CIVITICS_CLONE_TESTS=1 to run on the local clone");

  const tag = `Q${Date.now()}`;
  const tagged = (rows: typeof BASE_DROP) => rows.map((r) => ({ ...r, name: r.name.replace(",", ` ${tag},`) }));
  const maps = {
    candidates: ((official) => new Map([["H6OH00001", official], ["S6OH00003", official]]))(randomUUID()),
    committees: new Map([["C00000002", randomUUID()]]),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-shadow-e2e-"));
  const bucket = bucketIn(path.join(dir, "bucket"));
  const { info } = console;
  const proto = Client.prototype as unknown as Record<"connect" | "query" | "end", (...args: unknown[]) => Promise<unknown>>;
  const { connect, query, end } = proto;
  const prevUrl = process.env["SUPABASE_DB_URL"];
  process.env["SUPABASE_DB_URL"] = LOCAL_DSN;
  console.info = () => undefined;
  const client = new Client({ connectionString: LOCAL_DSN });
  await client.connect();
  await client.query("BEGIN");
  proto.connect = proto.end = async () => undefined;
  proto.query = (...args) => query.apply(client, args);
  try {
    await landDrop(path.join(dir, "w1"), tagged(BASE_DROP), bucket, { lastModified: DROP_1, landed: null, maps });
    const second = await landDrop(path.join(dir, "w2"), tagged(NEXT_DROP), bucket, { lastModified: DROP_2, landed: DROP_1, maps });
    for (const s of STAGES) {
      const c = second.report!.stages[s]!;
      assert.deepEqual(c.missed, NONE, s);
      assert.equal(c.written, second.results[s].changed, s);
      assert.equal(c.changed, second.results[s].changed, s);
      assert.equal(second.results[s].failed, 0, s);
    }
    // Written: DIAZ's employer, and CHEN and ZHOU new · BAKER, CHEN, HILL, KING · IVES, JONES, ZHOU.
    // JONES gave to a candidate before and to a committee now, and is no new donor.
    assert.deepEqual(STAGES.map((s) => second.report!.stages[s]!.written), [3, 4, 3]);

    // KING's two candidate ids are one stored row, both amounts in it.
    const king = await client.query(
      `SELECT fr.amount_cents FROM public.financial_relationships fr
         JOIN public.financial_entities fe ON fe.id = fr.from_id
        WHERE fe.donor_fingerprint = $1 AND fr.to_type = 'official'`,
      [`KING ${tag} KAY|45402`],
    );
    assert.deepEqual(king.rows.map((r) => Number(r.amount_cents)), [43_500]);

    const third = await landDrop(path.join(dir, "w3"), tagged(NEXT_DROP), bucket, { lastModified: DROP_2, landed: DROP_2, maps });
    assert.deepEqual(STAGES.map((s) => [third.report!.stages[s]!.written, third.results[s].changed]), [[0, 0], [0, 0], [0, 0]]);
    assert.equal(third.report!.changed_donors, 0);
  } finally {
    console.info = info;
    if (prevUrl === undefined) delete process.env["SUPABASE_DB_URL"]; else process.env["SUPABASE_DB_URL"] = prevUrl;
    Object.assign(proto, { connect, query, end });
    await client.query("ROLLBACK").finally(() => client.end());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
