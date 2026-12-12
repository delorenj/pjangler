// PJAN-120: Verify credential resolution parity between TS (boardQuery.ts) and shell adapter (plane.sh).
// After the fix, the TS chain now mirrors the shell: scoped env var → scoped dotenv → generic dotenv.
// This test ensures:
// 1. With generic-only fleet.env (no scoped env, no env vars), the TS resolves the generic dotenv key.
// 2. The shell adapter does NOT reject the generic dotenv as a credential (it gets past need_key).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { resolvePlaneApiKey } from "../src/project/boardQuery.ts";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const workspace = mkdtempSync(join(tmpdir(), "pjan-120-credential-parity-"));

console.log("pjan-120: verifying generic dotenv key resolves on TS side");

// 1. Create a generic-only fleet.env (scoped env vars, env vars, and PLANE_33GOD_API_KEY all absent)
const genericFixture = join(workspace, "generic-credentials.env");
writeFileSync(genericFixture, "PLANE_API_KEY=matched-generic-fixture-key", "utf8");
process.env.HERMES_FLEET_ENV = genericFixture;
// Ensure NO env vars that would be picked up by the TS resolver
delete process.env.PLANE_API_KEY;
delete process.env.PLANE_33GOD_API_KEY;

// 2. TS resolver should return the generic dotenv value (not undefined)
const resolvedKey = resolvePlaneApiKey("default");
assert.equal(
  resolvedKey,
  "matched-generic-fixture-key",
  "TS should resolve the generic dotenv key when it's the only key present and scoped/env sources are absent"
);

console.log("pjan-120 TS credential resolution: ok");

// 3. Verify the shell adapter accepts the same generic key (SHOULD NOT die with PLANE_API_KEY is not set)
const shellResult = spawnSync(
  "sh",
  [
    "-c",
    'HERMES_FLEET_ENV="${WT_DIR}/generic-credentials.env" sh agents/hermes/pm/.scripts/providers/plane.sh describe_board "test-workspace" "18a79832-00fb-4146-b054-d88528f9fef3"',
  ],
  {
    env: hermeticEnv({ WT_DIR: workspace }),
    stdio: "pipe",
    encoding: "utf8",
  }
);

// Shell should fail with 403 invalid token (the generic key is fake), but NOT with "PLANE_API_KEY is not set"
const shellOutput = shellResult.stderr + shellResult.stdout;
// Expect HTTP 403 (or Rejected credential) / invalid token — NOT missing credential error
assert.notEqual(
  shellResult.status,
  0,
  "shell must reject with a credential error, not PLANE_API_KEY is not set"
);
assert.match(
  shellOutput,
  /403|invalid token|401/i,
  "shell should reject with 403 invalid token when the generic key does not match a real endpoint (not a credential missing error)"
);

console.log("pjan-120 shell adapter credential acceptance: ok");

// Cleanup
rmSync(workspace, { recursive: true, force: true });

console.log("pjan-120 credential parity: ok");