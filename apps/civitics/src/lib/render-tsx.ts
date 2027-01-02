/**
 * Loads a .tsx file of app/ for the unit tests, whose runner does not compile
 * JSX: the file and every module of app/ it imports are compiled here, and
 * everything else is the real module. `stand` answers an import by the name it is
 * written with. Imported by tests only.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { createElement, isValidElement, Suspense, type ReactNode } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const APP = resolve(__dirname, "..", "..", "app");
const SRC = resolve(__dirname, "..");
const real = createRequire(__filename);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loaded = Record<string, any>;

export function loadTsx(rel: string, stand: Record<string, unknown> = {}): Loaded {
  const loaded = new Map<string, Loaded>();

  const load = (file: string): Loaded => {
    const before = loaded.get(file);
    if (before) return before;
    const exports: Loaded = {};
    loaded.set(file, exports);
    const js = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    new Function("require", "exports", js)((name: string) => find(name, dirname(file)), exports);
    return exports;
  };

  const find = (name: string, from: string): unknown => {
    if (name in stand) return stand[name];
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (!name.startsWith("@/") && !name.startsWith(".")) return real(name);
    const path = name.startsWith("@/") ? join(SRC, name.slice(2)) : join(from, name);
    if (existsSync(`${path}.tsx`)) return load(`${path}.tsx`);
    return path.startsWith(APP) && existsSync(`${path}.ts`) ? load(`${path}.ts`) : real(path);
  };

  return load(join(APP, rel));
}

const nothing = () => null;
/** A module whose every export draws nothing. */
export const BLANK: Record<string, unknown> = new Proxy({}, { get: (_, k) => (k === "__esModule" ? true : nothing) });

/** For a test of a page's own markup: every module of app/ it imports stands aside but the ones given, and so does what needs a request. */
export function alone(given: Record<string, unknown> = {}): Record<string, unknown> {
  const stand: Record<string, unknown> = {
    "next/navigation": { notFound: () => { throw new Error("not found"); }, permanentRedirect: () => { throw new Error("redirected"); } },
    "next/dynamic": { __esModule: true, default: () => nothing },
    "next/link": BLANK,
    "@civitics/graph": BLANK,
    "@/lib/slow-mode": { getSlowMode: async () => null },
    ...given,
  };
  return new Proxy(stand, {
    has: (t, name) => name in t || (typeof name === "string" && name.startsWith(".")),
    get: (t, name) => t[name as string] ?? BLANK,
  });
}

/**
 * A page's element with its async components answered, which the server's React
 * does and the one the tests draw with does not (cc-513). `arrived: false` is the
 * page as it is first sent: what stands in a boundary is its fallback.
 */
export async function settle(node: unknown, arrived: boolean): Promise<ReactNode> {
  return (await settled(node, arrived)) as ReactNode;
}

async function settled(node: unknown, arrived: boolean): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => settled(n, arrived)));
  if (isValidElement<Loaded>(node)) {
    const { type, props, key } = node;
    if (type === Suspense && !arrived) return settled(props["fallback"], arrived);
    if (typeof type === "function" && (type.constructor.name === "AsyncFunction" || type.name === "Late")) {
      return settled(await (type as (p: Loaded) => unknown)(props), arrived);
    }
    return createElement(type, { ...((await settled(props, arrived)) as Loaded), key });
  }
  if (node === null || typeof node !== "object" || Object.getPrototypeOf(node) !== Object.prototype) return node;
  const entries = await Promise.all(Object.entries(node).map(async ([k, v]) => [k, await settled(v, arrived)] as const));
  return Object.fromEntries(entries);
}
