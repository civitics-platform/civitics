"use client";

/**
 * FIX-1570: a link that says at once that it was clicked.
 *
 * /officials and /proposals have no `loading.tsx` (a skeleton sent first is a
 * 200 sent before the list is read), so a click there shows nothing new until
 * the server answers. PendingLink marks itself `aria-busy` until it does, and
 * globals.css draws the mark. It is a plain <a>: a new tab, a middle click and
 * no script are the browser's.
 *
 * Inside a PendingArea, links and forms share one pending state: WhilePending
 * draws its `show` in place of what is about to be replaced.
 */

import {
  createContext, useContext, useEffect, useRef, useTransition,
  type AnchorHTMLAttributes, type FormHTMLAttributes, type ReactNode, type TransitionStartFunction,
} from "react";
import { useRouter } from "next/navigation";
import { opensHere } from "@/lib/plain-click";

type Pending = readonly [pending: boolean, start: TransitionStartFunction];

const Area = createContext<Pending | null>(null);

/** `value` is for an area that has a transition of its own. */
export function PendingArea({ value, children }: { value?: Pending; children: ReactNode }) {
  const own = useTransition();
  return <Area.Provider value={value ?? own}>{children}</Area.Provider>;
}

export function WhilePending({ show, children }: { show: ReactNode; children: ReactNode }) {
  return <>{useContext(Area)?.[0] ? show : children}</>;
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> & {
  href: string;
  /** Or what to draw, given whether the click is still being answered. */
  children?: ReactNode | ((busy: boolean) => ReactNode);
  /** Called when the click has been answered, by a page or by the error page. */
  onArrived?: () => void;
};

export function PendingLink({ href, onArrived, children, ...rest }: LinkProps) {
  const router = useRouter();
  const area = useContext(Area);
  const [busy, startOwn] = useTransition();
  const start = area ? area[1] : startOwn;

  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) onArrived?.();
    wasBusy.current = busy;
  }, [busy, onArrived]);

  return (
    <a
      {...rest}
      href={href}
      aria-busy={busy || undefined}
      onClick={(e) => {
        if (!opensHere(e)) return;
        e.preventDefault();
        start(() => router.push(href));
      }}
    >
      {typeof children === "function" ? children(busy) : children}
    </a>
  );
}

/** A GET form whose answer is awaited on the page. Fields left empty stay out of the address. */
export function PendingForm({ action, children, ...rest }: FormHTMLAttributes<HTMLFormElement> & { action: string }) {
  const router = useRouter();
  const area = useContext(Area);
  const [, startOwn] = useTransition();
  const start = area ? area[1] : startOwn;
  return (
    <form
      {...rest}
      method="GET"
      action={action}
      onSubmit={(e) => {
        e.preventDefault();
        const asked = new URLSearchParams();
        for (const [name, value] of new FormData(e.currentTarget)) {
          if (typeof value === "string" && value.trim() !== "") asked.set(name, value);
        }
        const query = asked.toString();
        start(() => router.push(query ? `${action}?${query}` : action));
      }}
    >
      {children}
    </form>
  );
}
