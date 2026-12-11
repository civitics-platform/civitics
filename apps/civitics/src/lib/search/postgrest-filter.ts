/**
 * FIX-1488 (cc-393) — a user's text as one value inside a PostgREST logical
 * filter (`.or("a.ilike.<v>,b.ilike.<v>")`).
 *
 * Unquoted, a comma ends the condition and a parenthesis or a dot is read as
 * syntax, so `smith, john` or `a(b)` would break the filter or change what it
 * asks. PostgREST reads a double-quoted value literally, and inside the quotes
 * a backslash makes the next character literal; so the value is wrapped in
 * `"` and each `"` and `\` in it gets a `\` in front. `%` and `_` pass through
 * untouched: inside an ilike they stay the wildcards they are in `.ilike()`.
 *
 * Pure (no next/*, no @civitics/db) so the unit tests can pin it.
 */
export function quotedFilterValue(value: string): string {
  return `"${value.replace(/["\\]/g, (c) => `\\${c}`)}"`;
}
