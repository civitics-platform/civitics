/**
 * cc-513: a part of a list page that is read after the page is sent.
 *
 * Nothing is drawn until `read` (src/lib/extra.ts) is answered, and nothing at
 * all when it gave null. The page's own list must be awaited, and
 * assertListLoaded() called, ABOVE this: the first byte carries the status, and
 * leaves when everything outside a boundary is ready (degraded-render.ts).
 *
 * `room` is the height the part takes, for one that stands above or inside the
 * list: it is kept free, so the list does not move when the part comes
 * (globals.css, .late-room). "inherit" is the --room of an element around it,
 * for a part there are many of. A part whose height nobody can know before it is
 * read is awaited by its page instead.
 *
 * Give it a `key` that names the address asked for. Next keeps the page's tree
 * when only the query changes, and React holds a click's answer back until a
 * boundary it has already filled is ready again; a new one it lets wait.
 */

import { Suspense, type CSSProperties, type ReactNode } from "react";

type LateProps<T> = {
  read: Promise<T | null>;
  children: (value: T) => ReactNode;
  /** The height kept for it, if any: a length, or "inherit". */
  room?: string;
  /** The class of what is drawn in the room. */
  arrived?: string;
};

export function Late<T>({ className, ...part }: LateProps<T> & { /** The room's class. */ className?: string }) {
  const { room } = part;
  const drawn = (
    <Suspense fallback={null}>
      <Arrived {...part} />
    </Suspense>
  );
  if (!room) return drawn;
  const style = room === "inherit" ? undefined : ({ "--room": room } as CSSProperties);
  return <div className={className ? `late-room ${className}` : "late-room"} style={style}>{drawn}</div>;
}

async function Arrived<T>({ read, children, room, arrived }: LateProps<T>) {
  const value = await read;
  const drawn = value === null ? null : children(value);
  return room ? <div data-arrived="" className={arrived}>{drawn}</div> : <>{drawn}</>;
}
