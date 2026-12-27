/**
 * FIX-1570: the error a list page throws when its own list did not load in time.
 *
 * In production Next replaces a server error's message before it reaches the
 * browser, and keeps a `digest` that is already set, so the kind travels as the
 * digest and app/error.tsx reads it there. Pure: that file is a client component.
 */

export const LIST_NOT_LOADED = "LIST_NOT_LOADED";

export class ListNotLoadedError extends Error {
  readonly digest = LIST_NOT_LOADED;
  constructor(what: string) {
    super(`the page's own list did not load in time: ${what}`);
    this.name = "ListNotLoadedError";
  }
}

export function isListNotLoaded(error: { digest?: string }): boolean {
  return error.digest === LIST_NOT_LOADED;
}
