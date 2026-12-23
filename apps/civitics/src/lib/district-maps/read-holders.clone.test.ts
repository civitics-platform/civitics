/**
 * cc-458 L1 on the clone (CIVITICS_CLONE_TESTS=1, else skipped): who holds
 * every district, by `readHolders` and by the key the district page used to
 * read (`officials.metadata.district_jurisdiction_id`).
 *
 *   - every congressional district: the count with nobody each way, printed
 *     with the districts still empty (a vacant seat is a real answer);
 *     `readHolders` loses no district the key finds;
 *   - every state-legislative district: the same holders both ways.
 *
 * It reads only, through PostgREST as the page does, and refuses a database
 * that is not this machine's.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient } from "@civitics/db";
import { mapWithConcurrency } from "../concurrency";
import { fetchAllRows } from "../paginate";
import { readHolders, type HolderSourceRow } from "./read-holders";

const CLONE = process.env["CIVITICS_CLONE_TESTS"] === "1";
const CONCURRENCY = 8;

/** The local stack's URL and publishable key, from the app's .env.local when the shell has none. */
function useLocalStack() {
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]) {
    if (process.env[name]) continue;
    const text = readFileSync(join(__dirname, "..", "..", "..", ".env.local"), "utf8");
    const value = new RegExp(`^${name}=(.*)$`, "m").exec(text)?.[1]?.trim().replace(/^"(.*)"$/, "$1");
    if (value) process.env[name] = value;
  }
  const host = new URL(process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "http://unset").hostname;
  assert.ok(host === "127.0.0.1" || host === "localhost", `the clone test reads this machine's database only, not ${host}`);
}

type DistrictRow = HolderSourceRow & { name: string | null };

describe("who holds a district, on the clone", { skip: CLONE ? false : "CIVITICS_CLONE_TESTS is not 1" }, () => {
  it("names a member at every congressional district the key does, and the same legislators", async (t) => {
    useLocalStack();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db: any = createPublicClient();

    const districts = await fetchAllRows<DistrictRow>((from, to) =>
      db
        .from("jurisdictions")
        .select("id, type, name, short_name, census_geoid, parent_id, metadata")
        .eq("type", "district")
        .order("id")
        .range(from, to),
    );
    assert.equal(districts.error, null);
    const keyed = await fetchAllRows<{ id: string; key: string }>((from, to) =>
      db
        .from("officials")
        .select("id, key:metadata->>district_jurisdiction_id")
        .eq("is_active", true)
        .not("metadata->>district_jurisdiction_id", "is", null)
        .order("id")
        .range(from, to),
    );
    assert.equal(keyed.error, null);
    const byKey = new Map<string, string[]>();
    for (const o of keyed.rows) byKey.set(o.key, [...(byKey.get(o.key) ?? []), o.id]);

    const read = await mapWithConcurrency(districts.rows, CONCURRENCY, async (row) => {
      const r = await readHolders(db, row);
      assert.equal(r.failed, null, `${row.name}: ${r.failed}`);
      return { row, chamber: row.metadata?.["chamber"], key: byKey.get(row.id) ?? [], held: r.failed === null ? r.holders.map((h) => h.id) : [] };
    });

    const cd = read.filter((d) => d.chamber === "congressional");
    const legislative = read.filter((d) => d.chamber === "upper" || d.chamber === "lower");
    const noneByKey = cd.filter((d) => d.key.length === 0);
    const noneByReader = cd.filter((d) => d.held.length === 0);
    t.diagnostic(`congressional districts: ${cd.length}`);
    t.diagnostic(`  nobody by the key: ${noneByKey.length}`);
    t.diagnostic(`  nobody by readHolders: ${noneByReader.length}: ${noneByReader.map((d) => d.row.short_name).sort().join(", ")}`);
    t.diagnostic(`  two or more by readHolders: ${cd.filter((d) => d.held.length > 1).map((d) => d.row.short_name).join(", ") || "none"}`);
    const another = cd.filter((d) => d.key.length > 0 && d.held.length > 0 && !d.key.every((id) => d.held.includes(id)));
    t.diagnostic(`  another member than the key's: ${another.map((d) => d.row.short_name).join(", ") || "none"}`);
    t.diagnostic(`legislative districts: ${legislative.length}`);

    assert.ok(cd.length > 0 && legislative.length > 0);
    assert.deepEqual(
      cd.filter((d) => d.key.length > 0 && d.held.length === 0).map((d) => d.row.short_name),
      [],
      "a district the key finds a member for and readHolders does not",
    );
    assert.ok(noneByReader.length <= noneByKey.length);
    assert.deepEqual(
      legislative
        .filter((d) => JSON.stringify([...d.key].sort()) !== JSON.stringify([...d.held].sort()))
        .map((d) => d.row.name),
      [],
      "a legislative district whose holders differ",
    );
  });
});
