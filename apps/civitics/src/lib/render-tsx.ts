/**
 * Loads a .tsx file of app/ for the unit tests, whose runner does not compile
 * JSX: the file and every .tsx it imports are compiled here, and everything else
 * is the real module. `stand` answers an import by the name it is written with.
 * Imported by tests only.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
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
    return existsSync(`${path}.tsx`) ? load(`${path}.tsx`) : real(path);
  };

  return load(join(APP, rel));
}
