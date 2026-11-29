import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { createServer, connect } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import pg from "pg";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const buildDir = mkdtempSync(join(root, ".registry-driver-recovery-build-"));
const scratch = mkdtempSync(join(process.env.TMPDIR, "pj213-pg-"));
const socketDir = join(scratch, "socket");
const lateDir = join(scratch, "late");
const dataDir = join(scratch, "data");
mkdirSync(socketDir);
mkdirSync(lateDir);
const entry = join(buildDir, "registry-service.mjs");
buildSync({ entryPoints: [join(root, "src/project/registryService.ts")], outfile: entry,
  bundle: true, platform: "node", format: "esm", packages: "external" });
const { createRegistryService } = await import(pathToFileURL(entry).href);
const { Pool } = pg;
const bin = spawnSync("pg_config", ["--bindir"], { env: hermeticEnv(), encoding: "utf8", timeout: 5000 }).stdout?.trim();
const hasPg = !!bin && ["initdb", "pg_ctl"].every(name => existsSync(join(bin, name)));
if (!hasPg) throw new Error("PJAN-213 real-driver tests require local disposable PostgreSQL tools (pg_config, initdb, pg_ctl)");
const port = 54000 + Math.floor(Math.random() * 10000);
const oldEnv = Object.fromEntries(["PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGPASSWORD", "PGSSLMODE"].map(key => [key, process.env[key]]));
const dbEnv = hermeticEnv({ PGHOST: socketDir, PGPORT: String(port), PGUSER: process.env.USER, PGDATABASE: "postgres", PGSSLMODE: "disable" });
const command = (name, args) => {
  const result = spawnSync(join(bin, name), args, { env: dbEnv, encoding: "utf8", timeout: 20000 });
  assert.equal(result.status, 0, `${name}: ${result.error?.message ?? result.stderr}`);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const health = async service => (await fetch(`${service.url}/health`, { signal: AbortSignal.timeout(3000) })).status;
const quietWarnings = async fn => { const warn = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = warn; } };
const openProxy = async (onConnect) => {
  const peers = new Set();
  const proxy = createServer(socket => {
    peers.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => peers.delete(socket));
    onConnect(socket, peers);
  });
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  return { port: proxy.address().port, close: async () => {
    for (const socket of peers) socket.destroy();
    await new Promise(resolve => proxy.close(resolve));
  } };
};
const forward = (socket, peers) => {
  const upstream = connect(join(socketDir, `.s.PGSQL.${port}`));
  peers.add(upstream);
  upstream.on("close", () => peers.delete(upstream));
  upstream.on("error", () => socket.destroy());
  socket.pipe(upstream).pipe(socket);
};

let started = false;
try {
  command("initdb", ["-D", dataDir, "-A", "trust", "--no-instructions"]);
  command("pg_ctl", ["-D", dataDir, "-w", "-l", join(scratch, "postgres.log"), "-o", `-k ${socketDir} -p ${port} -h "" -c shared_buffers=32MB`, "start"]);
  started = true;
  Object.assign(process.env, dbEnv);

  // Real pg driver first sees ENOENT; the configured socket appears after 100ms.
  process.env.PGHOST = lateDir;
  const socket = `.s.PGSQL.${port}`;
  const reveal = setTimeout(() => symlinkSync(join(socketDir, socket), join(lateDir, socket)), 100);
  try {
    const service = await quietWarnings(() => createRegistryService({ host: "127.0.0.1", port: 0 }));
    try { assert.equal(await health(service), 200); }
    finally { await service.close(); }
  } finally { clearTimeout(reveal); }
  console.log("PASS real pg driver: temporarily absent Unix socket retries and recovers");

  process.env.PGHOST = "127.0.0.1";
  for (const mode of ["eof", "stall"]) {
    let accepted = 0;
    const proxy = await openProxy((client, peers) => {
      accepted++;
      if (accepted === 1) {
        if (mode === "eof") client.end();
        return; // stall the first handshake until pg's 5000ms connection timeout
      }
      forward(client, peers);
    });
    process.env.PGPORT = String(proxy.port);
    try {
      const service = await quietWarnings(() => createRegistryService({ host: "127.0.0.1", port: 0 }));
      try {
        assert.ok(accepted >= 2, `${mode}: pg must retry its initial handshake`);
        assert.equal(await health(service), 200);
      } finally { await service.close(); }
    } finally { await proxy.close(); }
    console.log(`PASS real pg driver: ${mode} first handshake retries against private proxy`);
  }

  for (const envPort of [undefined, "5432"]) {
    // The caller pool's explicit port wins over absent or conflicting PGPORT.
    if (envPort === undefined) delete process.env.PGPORT;
    else process.env.PGPORT = envPort;
    process.env.PGHOST = join(scratch, "wrong-host");
    const delayed = join(scratch, `caller-${envPort ?? "unset"}`);
    mkdirSync(delayed);
    const explicitPool = new Pool({ host: delayed, port, user: dbEnv.PGUSER, database: "postgres", connectionTimeoutMillis: 1000 });
    const callerListener = () => {};
    explicitPool.on("error", callerListener);
    const socketName = `.s.PGSQL.${port}`;
    const reveal = setTimeout(() => symlinkSync(join(socketDir, socketName), join(delayed, socketName)), 100);
    try {
      const service = await quietWarnings(() => createRegistryService({ pool: explicitPool, host: "127.0.0.1", port: 0 }));
      try { assert.equal(await health(service), 200); }
      finally { await service.close(); }
      assert.deepEqual(explicitPool.listeners("error"), [callerListener]);
    } finally {
      clearTimeout(reveal);
      await explicitPool.end();
    }
    console.log(`PASS real pg driver: explicit caller pool socket port retries with PGPORT ${envPort ?? "unset"}`);
  }

  process.env.PGHOST = socketDir;
  process.env.PGPORT = String(port);
  const pool = new Pool({ host: socketDir, port, user: dbEnv.PGUSER, database: "postgres" });
  const callerListener = () => {};
  pool.on("error", callerListener);
  try {
    for (let i = 0; i < 12; i++) {
      const service = await createRegistryService({ pool, host: "127.0.0.1", port: 0 });
      assert.equal(pool.listenerCount("error"), 2);
      await service.close();
      assert.deepEqual(pool.listeners("error"), [callerListener]);
    }
    assert.equal((await pool.query("SELECT 1 AS n")).rows[0].n, 1);
  } finally { await pool.end(); }
  console.log("PASS real pg driver: twelve caller-pool reuse cycles retain only caller's listener");
} finally {
  for (const [name, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  if (started) command("pg_ctl", ["-D", dataDir, "-w", "-m", "immediate", "stop"]);
  rmSync(buildDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}
