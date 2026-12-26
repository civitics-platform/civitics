/**
 * FIX-1505 — reads a test file's source for a database it opens outside the
 * gate (./clone-db.ts). clone-gate.test.ts runs it over every file.
 *
 * It reads each case with everything at the file's top level that the case uses,
 * because a gate in one case says nothing about the next: prod-session-signals
 * named the variable in two cases and took the real session lock in a third.
 *
 * THE WAYS IT KNOWS: `new Client(` / `new Pool(` from pg, however pg was
 * imported; the library calls in OPENERS, which connect by themselves; and a
 * spawned psql, docker or connection string. It cannot see a function that takes
 * a fake client and opens a second connection of its own (./no-database.ts has
 * the four that did): run-tests.mjs preloads test-net-guard.cjs for those, which
 * refuses the connect itself.
 */
import ts from "typescript";

/** Library functions that open a connection whatever they are handed. */
export const OPENERS: ReadonlySet<string> = new Set([
  "withClient",
  "claimProdSession",
  "withProdSession",
  "runUnderProdSession",
  "acquireFecPipelineLock",
  "createAdminClient",
]);
const SPAWNS: ReadonlySet<string> = new Set(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync"]);
const DATABASE_ARG = /\bpsql\b|\bdocker\b|postgres(?:ql)?:\/\/|\bcloneDsn\(/;

/** What makes a case gated: the helper's own functions, or a check of the variable. */
const GATE = /\bopenClone\(|\bcloneOn\(|CIVITICS_CLONE_TESTS/;
/** An address that can only be this machine's. */
const LOCAL = /\bcloneDsn\(|\blocalOnly\(|@(?:127\.0\.0\.1|localhost)[:/]/;

export interface Finding {
  /** The case's title, or the statement's first line. */
  where: string;
  how: string;
  problem: "no gate" | "address";
}

const lastName = (e: ts.Expression): string =>
  ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : "";

/** Every open in a node, with the text of the address it was given, if any. */
function opens(node: ts.Node, sf: ts.SourceFile, resolve: (text: string) => string): Array<{ how: string; address: string | null }> {
  const out: Array<{ how: string; address: string | null }> = [];
  (function walk(n: ts.Node): void {
    if (ts.isNewExpression(n) && /^(Client|Pool)$/.test(lastName(n.expression))) {
      out.push({ how: `new ${lastName(n.expression)}()`, address: resolve((n.arguments ?? []).map((a) => a.getText(sf)).join(", ")) });
    } else if (ts.isCallExpression(n)) {
      const name = lastName(n.expression);
      if (OPENERS.has(name)) out.push({ how: `${name}()`, address: null });
      const args = SPAWNS.has(name) ? resolve(n.arguments.map((a) => a.getText(sf)).join(", ")) : "";
      if (DATABASE_ARG.test(args)) out.push({ how: `${name}() with a database`, address: args });
    }
    ts.forEachChild(n, walk);
  })(node);
  return out;
}

export function scanTestFile(name: string, source: string): Finding[] {
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const declared = new Map<string, ts.Statement>();
  const running: ts.Statement[] = [];
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s)) continue;
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) declared.set(d.name.text, s);
        else d.name.elements.forEach((e) => ts.isBindingElement(e) && ts.isIdentifier(e.name) && declared.set(e.name.text, s));
      }
    } else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) declared.set(s.name.text, s);
    else if (!ts.isInterfaceDeclaration(s) && !ts.isTypeAliasDeclaration(s)) running.push(s);
  }
  // In a helper module (no cases of its own) each exported function stands as one.
  const cases = running.length > 0 ? running : [...new Set(declared.values())].filter((s) => /^export\b/.test(s.getText(sf)));

  const findings: Finding[] = [];
  for (const c of cases) {
    const reached = new Set<ts.Statement>([c]);
    for (const s of reached) {
      (function walk(n: ts.Node): void {
        const to = ts.isIdentifier(n) ? declared.get(n.text) : undefined;
        if (to && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) reached.add(to);
        ts.forEachChild(n, walk);
      })(s);
    }
    const resolve = (text: string): string =>
      [text, ...[...declared].filter(([id]) => new RegExp(`\\b${id}\\b`).test(text)).map(([, s]) => s.getText(sf))].join("\n");
    const found = [...reached].flatMap((s) => opens(s, sf, resolve));
    if (found.length === 0) continue;
    const text = [...reached].map((s) => s.getText(sf).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")).join("\n");
    const title = /^\w+(?:\.\w+)?\(\s*(["'`])([\s\S]*?)\1/.exec(c.getText(sf))?.[2] ?? c.getText(sf).split("\n")[0]!;
    for (const o of found) {
      if (!GATE.test(text)) findings.push({ where: title, how: o.how, problem: "no gate" });
      else if (o.address !== null && (!LOCAL.test(o.address) || /SUPABASE_DB_URL/.test(o.address))) {
        findings.push({ where: title, how: o.how, problem: "address" });
      }
    }
  }
  return findings;
}
