/**
 * Where a jurisdiction's page is (cc-465, FIX-1538).
 *
 * A district is a `jurisdictions` row like a state or a county, but its page
 * is `/districts/<id>`: the outline and who holds the seat. Every other type's
 * page is `/jurisdictions/<id>`. A link that has the row's type in hand goes
 * through here; one that has only an id writes `/jurisdictions/<id>`, and that
 * address sends a district on (`app/jurisdictions/[id]/layout.tsx`).
 *
 * Imports nothing, so a client component can use it.
 */
export function jurisdictionHref(j: { id: string; type: string | null }): string {
  return j.type === "district" ? `/districts/${j.id}` : `/jurisdictions/${j.id}`;
}
