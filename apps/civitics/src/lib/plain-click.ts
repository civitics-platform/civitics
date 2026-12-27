/** What a click event says of how the link was asked for: a mouse event's own fields. */
export type ClickAsk = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
};

/** True for a plain left click. A new tab, a new window or a download is the browser's to do. */
export function opensHere(e: ClickAsk): boolean {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
