"use client";

/**
 * cc-513: a late read whose value a client component works with (a filter, an
 * order, a count), where Late.tsx only draws one. The page gives the component
 * its boundaries, each drawing one HandOver; the component draws them inside a
 * HandedOver, and useHandedOver() says what has come so far.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

type Give = (name: string, value: unknown) => void;
const Given = createContext<Give>(() => {});

/** `T` names what may come. undefined: not yet. A read that failed hands over what its page says it does. */
export function useHandedOver<T extends object>(): [Partial<T>, Give] {
  const [got, setGot] = useState<Partial<T>>({});
  return [got, useCallback((name, value) => setGot((before) => ({ ...before, [name]: value })), [])];
}

export function HandedOver({ to, children }: { to: Give; children: ReactNode }) {
  return <Given.Provider value={to}>{children}</Given.Provider>;
}

export function HandOver({ name, value }: { name: string; value: unknown }) {
  const give = useContext(Given);
  useEffect(() => give(name, value), [give, name, value]);
  return null;
}
