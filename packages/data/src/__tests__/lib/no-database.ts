/**
 * FIX-1505 — for a test of code that opens its own connection.
 *
 * `refreshPrimarySourceDirect()` and the other direct-pg writers compose a DSN
 * from the environment (`buildDbUrl()`), whatever client a test injected beside
 * them. Four files with a fake client reached it: in a shell that had sourced
 * `.env.local.prod` they dialled prod's pooler. With these three gone
 * `buildDbUrl()` throws, which is what those files have always met in CI.
 *
 * Call it at the top of the file. It is not in clone-db.ts because importing
 * that puts a file in the serial pass, and these files are pure.
 */
export function noDatabase(): void {
  delete process.env["SUPABASE_DB_URL"];
  delete process.env["SUPABASE_DB_PASSWORD"];
  delete process.env["NEXT_PUBLIC_SUPABASE_URL"];
}
