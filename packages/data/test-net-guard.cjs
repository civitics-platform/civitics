// FIX-1505 — what no scan of a test's text can see: a test that reaches a
// database through library code. run-tests.mjs preloads this into every test
// process (NODE_OPTIONS, so a script a test spawns carries it too).
//
// A test may not connect to
//   - any host but this machine, ever;
//   - the local database's ports (54321-54324) without CIVITICS_CLONE_TESTS=1.
// The connect fails before a packet leaves, and the process exits 1 naming the
// address, because the code under test usually catches the error and goes on.
const net = require("node:net");

const LOOPBACK = new Set(["", "127.0.0.1", "localhost", "::1"]);
const clone = process.env.CIVITICS_CLONE_TESTS === "1";
const refused = new Set();
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  const list = Array.isArray(args[0]) ? args[0] : args; // net.connect() passes its normalised arguments as one array
  const o = list[0] !== null && typeof list[0] === "object" ? list[0] : { port: list[0], host: typeof list[1] === "string" ? list[1] : "" };
  if (o.path || Number.isNaN(Number(o.port))) return connect.apply(this, args); // a pipe
  const host = String(o.host ?? "");
  const port = Number(o.port);
  const why = !LOOPBACK.has(host)
    ? "a test may open only this machine"
    : !clone && port >= 54321 && port <= 54324
      ? "a test opens the local database only with CIVITICS_CLONE_TESTS=1"
      : null;
  if (why === null) return connect.apply(this, args);
  const line = `[test-net-guard] refused ${host || "localhost"}:${port}: ${why} (FIX-1505)`;
  if (refused.size === 0) process.on("exit", () => { process.exitCode = 1; });
  if (!refused.has(line)) { refused.add(line); console.error(line); }
  process.nextTick(() => this.destroy(Object.assign(new Error(line), { code: "ECONNREFUSED" })));
  return this;
};
