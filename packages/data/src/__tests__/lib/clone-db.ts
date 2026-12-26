/**
 * FIX-1505 — the one way a test opens a database.
 *
 * WHY. 34 test files opened a client with no CIVITICS_CLONE_TESTS gate. A plain
 * `pnpm --filter @civitics/data test` was then concurrent work on a database
 * (FIX-1388's class), and 24 of the 34 took the address from SUPABASE_DB_URL
 * with nothing to say it was this machine's.
 *
 * THE RULE. A test opens a database only when CIVITICS_CLONE_TESTS=1 and the
 * address is loopback:
 *   const c = await openClone(t);   // a connected client, or null after t.skip()
 *   if (!c) return;
 * With the variable unset nothing connects and the case skips. With it set, any
 * other host THROWS, whatever the environment names: a skip would let a run
 * aimed at prod end green.
 *
 * A case with a gate of its own takes `cloneDsn()` for its address, which has the
 * same check. run-tests.mjs puts a file that imports this one in the serial
 * pass. clone-gate.test.ts fails a test file that opens a database any other way.
 * A test that must never reach a database through library code calls
 * noDatabase() (./no-database.ts).
 */
import { Client } from "pg";
import { CLONE_VAR } from "./proof-gate";

const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

export const cloneOn = (): boolean => process.env[CLONE_VAR] === "1";

/**
 * The DSN, if pg would dial this machine with it; else a throw. The host is read
 * off a Client that is never connected, because pg's own reading is the one that
 * counts: `…@127.0.0.1/postgres?host=db.example.com` dials db.example.com.
 */
export function localOnly(dsn: string): string {
  const { host } = new Client({ connectionString: dsn });
  if (!LOOPBACK.has(host)) {
    throw new Error(`a test may open only this machine's database, not ${host}: unset SUPABASE_DB_URL (FIX-1505)`);
  }
  return dsn;
}

/**
 * The clone's address: SUPABASE_DB_URL when it names this machine (another local
 * port), else the Docker default. With the gate off nothing connects, so the
 * environment is not read and a file's pure cases still run.
 */
export function cloneDsn(): string {
  const named = process.env["SUPABASE_DB_URL"];
  return cloneOn() && named ? localOnly(named) : LOCAL_DSN;
}

/** A connected client on the clone, or null once the case is skipped. The caller ends it. */
export async function openClone(
  t: { skip: (message: string) => void },
  opts: { timeoutMs?: number } = {},
): Promise<Client | null> {
  if (!cloneOn()) {
    t.skip(`set ${CLONE_VAR}=1 to run against the migrated clone`);
    return null;
  }
  const c = new Client({ connectionString: cloneDsn(), connectionTimeoutMillis: opts.timeoutMs ?? 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    await c.end().catch(() => {});
    t.skip("local Docker DB unreachable");
    return null;
  }
}
