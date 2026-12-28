/**
 * cc-513: a read a list page makes beside its own list.
 *
 * The page waits for its list and its count, and its status leaves with them.
 * An extra is begun at once, or as soon as the ids it is read by are known, and
 * components/Late.tsx draws it when it comes; null is an extra that gave
 * nothing, and is left out.
 *
 * It never rejects. When the list is lost the page throws, and nobody is left
 * waiting for its extras: a rejection then would be the process's, not the page's.
 */
export function extra<T>(label: string, read: PromiseLike<T | null>): Promise<T | null> {
  return Promise.resolve(read).catch((e: unknown) => {
    console.error(`[${label}] not read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  });
}
