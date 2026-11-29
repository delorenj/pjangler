import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import pg from "pg";

const root = resolve(import.meta.dirname, "..");
const buildDir = mkdtempSync(join(root, ".registry-pool-recovery-build-"));
process.on("exit", () => rmSync(buildDir, { recursive: true, force: true }));
for (const [name, path] of [
  ["service", "registryService.ts"],
  ["store", "RegistryStore.ts"],
]) {
  buildSync({
    entryPoints: [join(root, "src", "project", path)],
    outfile: join(buildDir, `${name}.mjs`),
    bundle: true, platform: "node", format: "esm", packages: "external",
  });
}
const { createRegistryService } = await import(pathToFileURL(join(buildDir, "service.mjs")).href);
const { PgRegistryStore } = await import(pathToFileURL(join(buildDir, "store.mjs")).href);
const config = { host: "127.0.0.1", port: 1, database: "unused", user: "unused", password: "unused" };
const idleError = () => new Error("terminating connection due to administrator command");

class FakePool extends EventEmitter {
  constructor(failures = []) { super(); this.failures = [...failures]; this.calls = 0; this.emitDuringConnect = false; }
  async connect() {
    this.calls++;
    if (this.emitDuringConnect) this.emit("error", idleError());
    if (this.failures.length) throw this.failures.shift();
    return { async query() { return { rows: [] }; }, release() {} };
  }
  async query() { return { rows: [{ "?column?": 1 }] }; }
  async end() { throw new Error("injected pool must remain caller-owned"); }
}
const quietError = async (fn) => {
  const original = console.error;
  const errors = [];
  console.error = (...args) => { errors.push(args); };
  try { await fn(errors); } finally { console.error = original; }
};
const quietWarning = async (fn) => {
  const original = console.warn;
  console.warn = () => {};
  try { await fn(); } finally { console.warn = original; }
};

const pool = new FakePool();
pool.emitDuringConnect = true;
await quietError(async (logs) => {
  const service = await createRegistryService({ pool, host: "127.0.0.1", port: 0 });
  try {
    assert.ok(pool.listenerCount("error") > 0, "listener attached before initialize");
    assert.match(logs[0][0], /idle client error/, "synchronous startup emission is handled");
    assert.doesNotThrow(() => pool.emit("error", idleError()));
    assert.match(logs[1][0], /idle client error/);
    assert.match(logs[1][1].message, /terminating connection/);
    pool.query = async () => { throw Object.assign(new Error("database offline"), { code: "57P01" }); };
    let response = await fetch(`${service.url}/health`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "registry_unavailable");
    pool.query = async () => ({ rows: [{ "?column?": 1 }] });
    response = await fetch(`${service.url}/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  } finally { await service.close(); }
});
console.log("PASS registry service idle error and health 503-to-200 recovery");

await quietError(async (logs) => {
  const store = new PgRegistryStore(config);
  try {
    assert.ok(store.pool.listenerCount("error") > 0, "legacy pool listens immediately after construction");
    assert.doesNotThrow(() => store.pool.emit("error", idleError()));
    assert.match(logs[0][0], /idle client error/);
  } finally { await store.close(); }
});
console.log("PASS legacy PgRegistryStore idle error");

const transient = (code) => Object.assign(new Error(code), { code });
const retryPool = new FakePool([transient("ECONNREFUSED"), transient("57P03")]);
await quietWarning(async () => {
  const service = await createRegistryService({ pool: retryPool, host: "127.0.0.1", port: 0 });
  try { assert.equal(retryPool.calls, 3); } finally { await service.close(); }
});
const permanentPool = new FakePool([transient("42501")]);
await assert.rejects(createRegistryService({ pool: permanentPool, host: "127.0.0.1", port: 0 }), { code: "42501" });
assert.equal(permanentPool.calls, 1, "permission errors fail immediately");
const exhausted = new FakePool(Array.from({ length: 5 }, () => transient("ECONNREFUSED")));
await quietWarning(() => assert.rejects(createRegistryService({ pool: exhausted, host: "127.0.0.1", port: 0 }), { code: "ECONNREFUSED" }));
assert.equal(exhausted.calls, 4, "transient startup errors have a finite attempt budget");
console.log("PASS bounded transient startup retry, exhausted budget, and permanent failure fast path");

// This real pool targets an unused loopback port, not a shared DB. Observe
// pool.end() on failed startup so an owned pool cannot leak after retry exhaustion.
const originalEnd = pg.Pool.prototype.end;
let ownedPoolEnds = 0;
pg.Pool.prototype.end = function (...args) {
  ownedPoolEnds++;
  return originalEnd.apply(this, args);
};
const oldHost = process.env.PGHOST;
const oldPort = process.env.PGPORT;
process.env.PGHOST = "127.0.0.1";
process.env.PGPORT = "1";
try {
  await quietWarning(() => assert.rejects(createRegistryService({ host: "127.0.0.1", port: 0 }), { code: "ECONNREFUSED" }));
  assert.equal(ownedPoolEnds, 1, "failed startup closes the owned pool exactly once");
} finally {
  pg.Pool.prototype.end = originalEnd;
  if (oldHost === undefined) delete process.env.PGHOST; else process.env.PGHOST = oldHost;
  if (oldPort === undefined) delete process.env.PGPORT; else process.env.PGPORT = oldPort;
}
console.log("PASS owned pool closes after failed startup without connecting to a shared database");
