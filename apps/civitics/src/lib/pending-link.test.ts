/**
 * FIX-1570 (cc-509): the link that says it was clicked, the form that waits on
 * its page, and the error page's two kinds. The real components, compiled and
 * rendered (render-tsx.ts); their handlers are read off the elements they make.
 * How soon the mark is seen is the browser's to show: the run's report has it.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import { ListNotLoadedError } from "./list-not-loaded";
import { opensHere } from "./plain-click";
import { loadTsx } from "./render-tsx";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Props = Record<string, any>;

const realError = console.error, realFormData = globalThis.FormData;
afterEach(() => { console.error = realError; globalThis.FormData = realFormData; });

/** A component, drawn with a transition that is `busy` or runs at once; what it asked the router for, and the elements it made. */
function draw(rel: string, name: string, props: Props, busy = false) {
  const asked: string[] = [], made: { type: unknown; props: Props }[] = [];
  const jsx = (type: never, p: Props, key?: string) => { made.push({ type, props: p }); return jsxRuntime.jsx(type, p, key); };
  const loaded = loadTsx(rel, {
    react: { ...React, useTransition: () => [busy, (f: () => void) => f()] },
    "react/jsx-runtime": { ...jsxRuntime, jsx, jsxs: jsx },
    "next/navigation": {
      useRouter: () => ({ push: (href: string) => asked.push(`push ${href}`), refresh: () => asked.push("refresh") }),
      useSearchParams: () => new URLSearchParams(),
    },
  });
  const html = renderToStaticMarkup(React.createElement(loaded[name], { ...props, ...(props["reset"] ? { reset: () => asked.push("reset") } : {}) }));
  return { html, asked, loaded, the: (type: string) => made.find((m) => m.type === type)!.props };
}

const click = (over: Props = {}) => {
  const e = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...over, preventDefault() { e.defaultPrevented = true; } };
  return e;
};

test("C: a plain click opens the page here; any other is left to the browser", () => {
  const link = draw("components/PendingLink.tsx", "PendingLink", { href: "/officials", children: "Officials" });
  assert.equal(link.html, `<a href="/officials">Officials</a>`, "a plain link, before and without a script");
  const plain = click();
  link.the("a")["onClick"](plain);
  assert.deepEqual([link.asked, plain.defaultPrevented], [["push /officials"], true]);

  for (const over of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const e = click(over);
    link.the("a")["onClick"](e);
    assert.deepEqual([link.asked.length, e.defaultPrevented], [1, false], JSON.stringify(over));
  }
  assert.equal(opensHere(click({ defaultPrevented: true })), false);
});

test("C: while it is answered the link is marked, and unmarked before", () => {
  const drawn = (busy: boolean, children: unknown) => draw("components/PendingLink.tsx", "PendingLink", { href: "/x", children }, busy).html;
  assert.equal(drawn(true, "X"), `<a href="/x" aria-busy="true">X</a>`);
  const says = (busy: boolean) => (busy ? "opening…" : "every seat");
  assert.deepEqual([drawn(true, says), drawn(false, says)], [`<a href="/x" aria-busy="true">opening…</a>`, `<a href="/x">every seat</a>`]);
});

test("B: what is about to be replaced is drawn as its skeleton while the area waits, and as itself otherwise", () => {
  for (const busy of [true, false]) {
    const { loaded } = draw("components/PendingLink.tsx", "PendingLink", { href: "/x" });
    const { PendingArea, WhilePending } = loaded as Record<string, React.FC<Props>>;
    const page = React.createElement(PendingArea!, { value: [busy, () => {}] }, React.createElement(WhilePending!, { show: "skeleton" }, "results"));
    assert.equal(renderToStaticMarkup(page), busy ? "skeleton" : "results");
  }
});

test("B: the filter form asks for the address of its fields, the empty ones left out", () => {
  const form = draw("components/PendingLink.tsx", "PendingForm", { action: "/proposals", children: "f" });
  assert.equal(form.html, `<form method="GET" action="/proposals">f</form>`, "a plain form, before and without a script");
  globalThis.FormData = class { *[Symbol.iterator]() { yield* [["status", "all"], ["type", ""], ["q", "clean air"]]; } } as never;
  form.the("form")["onSubmit"]({ preventDefault() {}, currentTarget: {} });
  assert.deepEqual(form.asked, ["push /proposals?status=all&q=clean+air"]);
});

test("F: the error page's words for a list that ran out of time, and today's for any other", () => {
  console.error = () => {};
  const words = (error: Error) => draw("error.tsx", "default", { error, reset: true }).html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
  assert.equal(words(new ListNotLoadedError("officials:directory")),
    "This page didn’t load Our database took too long to answer. Nothing was lost. Try again in a moment. Try again Return to the ledger →");
  assert.equal(words(Object.assign(new Error("x"), { digest: "123" })),
    "Unexpected fault — nothing was lost Filing Error Something went wrong while preparing this page. Try again, or head back to the ledger. Error code: 123 Try again Return to the ledger →");
});

test("F: \"Try again\" asks the server, then draws again", () => {
  console.error = () => {};
  const page = draw("error.tsx", "default", { error: new ListNotLoadedError("x"), reset: true });
  page.the("button")["onClick"]();
  assert.deepEqual(page.asked, ["refresh", "reset"]);
});
