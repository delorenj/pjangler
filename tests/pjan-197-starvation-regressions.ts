// PJAN-197: deterministic regressions for the product defects that CPU
// starvation exposed in tests/pjan-77-notebook-hooks-capture.ts. Nothing here
// burns CPU or depends on the scheduler: a child that Node gave up on is a
// stubbed spawnSync result, and an admission lock that "expires" is a Date.now
// that moves between two calls. Each case names the starvation behaviour it
// stands for. Production deadlines are not touched; these tests only pin what
// the product SAYS and STORES when a deadline does expire.
import assert from "node:assert/strict";
import childProcess, { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockedTimePolicy } from "./helpers/blocked-time-policy.mjs";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { emptyProjectRegistry, saveProjectRegistry, type ProjectRecord } from "../src/project/index";
import { captureGitSnapshot, selectEligibleDocuments, validateCommittedGitRef } from "../src/notebook/git-evidence";
import { inspectProjectNotebookIntegration, installProjectNotebookIntegration, runSessionStartHook } from "../src/notebook/hooks";
import { NotebookModule } from "../src/notebook/module";
import { admitCaptureReceipt, ensureNotebookState } from "../src/notebook/state";
import { DEFAULT_NOTEBOOK_LIMITS, NotebookError, type SessionBaselineV1 } from "../src/notebook/types";

function git(repo: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: hermeticEnv() });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
}

/** What spawnSync returns for a child Node killed at its timeout after the child had already exited 0: status 0, the stdout dropped, `error` set. */
function timedOutAfterExitZero(command: string): SpawnSyncReturns<string> {
  const error = Object.assign(new Error(`spawnSync ${command} ETIMEDOUT`), { code: "ETIMEDOUT", errno: -110, syscall: `spawnSync ${command}` });
  return { pid: 4242, output: [null, "", ""], stdout: "", stderr: "", status: 0, signal: null, error };
}

type Stub = (command: string, args: readonly string[]) => SpawnSyncReturns<string> | undefined;

/** Run `body` with childProcess.spawnSync routed through `stub`; a stub that returns undefined lets the real child run. */
async function withSpawnStub<T>(stub: Stub, body: () => T | Promise<T>): Promise<T> {
  const real = childProcess.spawnSync;
  (childProcess as { spawnSync: unknown }).spawnSync = ((command: string, args: readonly string[] = [], options: Record<string, unknown> = {}) => {
    const stubbed = stub(command, args);
    return stubbed ?? (real as (...input: unknown[]) => unknown)(command, args, { ...options, env: options.env ?? hermeticEnv() });
  }) as typeof childProcess.spawnSync;
  syncBuiltinESMExports();
  try { return await body(); }
  finally {
    (childProcess as { spawnSync: unknown }).spawnSync = real;
    syncBuiltinESMExports();
  }
}

const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const gitSubcommand = (command: string, args: readonly string[]): string | null => command === "git" ? args[0] ?? null : null;

const workspace = mkdtempSync(join(tmpdir(), "pjan-197-"));
try {
  // ---- E / D: the schedstat policy (PJAN-197 AC4) ----------------------------
  assert.deepEqual(blockedTimePolicy({ platform: "linux", available: true }), { action: "check" });
  assert.equal(blockedTimePolicy({ platform: "linux", available: false }).action, "fail", "Linux without /proc/self/schedstat fails the blocked-time check: a missing gate is not a pass");
  for (const platform of ["darwin", "win32", "freebsd"]) {
    const policy = blockedTimePolicy({ platform, available: false });
    assert.equal(policy.action, "skip", `${platform} has no schedstat: skip, reported`);
    assert.match((policy as { reason: string }).reason, /NOT run.*reduced coverage, not equivalent/u, "a skip says it is not equivalent coverage");
  }
  assert.equal(blockedTimePolicy({ platform: "darwin", available: true }).action, "check", "readable accounting is always used, whatever the platform");

  // ---- fixture: a linked project the SessionStart hook can run against -------
  const repo = join(workspace, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "fixture@example.test"]);
  git(repo, ["config", "user.name", "Fixture"]);
  writeFileSync(join(repo, "README.md"), "# Alpha\n\nBefore.\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "initial"]);

  const binding = { state: "linked" as const, notebook_id: "nb-alpha", notebook_name: "Alpha", overview_note_id: "overview-alpha" };
  let fixtureCount = 0;
  function fixture(input: { globs?: string[]; startLimitMs?: number } = {}): { module: NotebookModule; stateRoot: string } {
    const dir = join(workspace, `fixture-${fixtureCount++}`);
    mkdirSync(dir);
    const registry = emptyProjectRegistry();
    registry.notebook = { base_url: "http://127.0.0.1:8502", auth: { mode: "none" }, defaults: {}, limits: { ...(input.startLimitMs ? { hook_session_start_timeout_ms: input.startLimitMs } : {}) } };
    const record: ProjectRecord = {
      name: "Alpha", slug: "alpha", repo_path: repo, description: "fixture", status: "active", source_artifacts: [],
      template: { commonproject: { enabled: true, primary_language: "typescript" } },
      ticket_provider: { type: "plane", workspace: "33god", identifier: "ALPHA", board_id: "", state: "planned" },
      agents: {}, created_at: "2026-08-19T00:00:00.000Z", updated_at: "2026-08-19T00:00:00.000Z", notebook: binding,
    };
    registry.projects.alpha = record;
    const registryPath = join(dir, "registry.yaml");
    saveProjectRegistry(registry, registryPath);
    writeFileSync(join(repo, ".project.json"), `${JSON.stringify({ name: "Alpha", slug: "alpha", repo_path: repo, notebook: { binding, policy: { enabled: true, session_start_enabled: false, session_capture_enabled: true, documentation_globs: input.globs ?? ["**/*.md"] } } }, null, 2)}\n`);
    const stateRoot = join(dir, "state");
    return { module: new NotebookModule({ registryPath, stateRoot, env: { HOME: join(dir, "home") } }), stateRoot };
  }
  const baselines = (stateRoot: string): SessionBaselineV1[] => {
    const dir = ensureNotebookState(stateRoot, "alpha").baselines;
    return readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as SessionBaselineV1);
  };

  // ---- A. git(): a child with `error` is a failure, whatever its status -------
  // Starvation: the parent runs its kill timer before it reads a child that has
  // already exited 0; spawnSync reports status 0 + ETIMEDOUT with stdout dropped.
  const control = fixture();
  const controlSnapshot = captureGitSnapshot(repo, control.module.context(repo, false).config);
  assert.equal(controlSnapshot.complete, true, "control: with no stub the snapshot is complete");
  assert.ok(controlSnapshot.head && controlSnapshot.status_digest);
  assert.deepEqual(Object.keys(controlSnapshot.tracked_path_digests), ["README.md"]);

  const reasonFor: Record<string, string> = { "rev-parse": "missing-committed-head", status: "git-status-failed", "ls-files": "git-tracked-files-failed" };
  for (const timedOut of ["rev-parse", "status", "ls-files"]) {
    const snapshot = await withSpawnStub((command, args) => gitSubcommand(command, args) === timedOut ? timedOutAfterExitZero(command) : undefined,
      () => captureGitSnapshot(repo, control.module.context(repo, false).config));
    assert.equal(snapshot.complete, false, `${timedOut} timed out after exit 0: the snapshot must not be complete`);
    assert.ok(snapshot.reasons.includes(reasonFor[timedOut]!), `${timedOut}: reasons ${JSON.stringify(snapshot.reasons)} name ${reasonFor[timedOut]}`);
    if (timedOut === "rev-parse") assert.equal(snapshot.head, null, "no fabricated HEAD from dropped stdout");
    if (timedOut === "status") assert.equal(snapshot.status_digest, null, "no fabricated sha256('') status digest");
    if (timedOut === "ls-files") assert.deepEqual(snapshot.tracked_path_digests, {}, "no digests are claimed for a list that was never read");
  }

  // A lost git child is reported as a retryable TIMEOUT at each call site, not
  // as "not a committed reference" or a non-retryable INTERNAL_ERROR.
  {
    const config = control.module.context(repo, false).config;
    const head = captureGitSnapshot(repo, config).head!;
    const baseline = { ...baselines(control.stateRoot)[0], git_head: head, pre_dirty_paths: [], tracked_path_digests: {} } as unknown as SessionBaselineV1;
    const thrown = (body: () => unknown): unknown => { try { body(); return null; } catch (error) { return error; } };
    const cases: Array<[string, string, () => unknown]> = [
      ["rev-parse", "validateCommittedGitRef", () => validateCommittedGitRef(repo, "HEAD")],
      ["diff", "selectEligibleDocuments (diff)", () => selectEligibleDocuments(config, baseline)],
      ["ls-files", "selectEligibleDocuments (ls-files)", () => selectEligibleDocuments(config, baseline)],
    ];
    for (const [timedOut, label, body] of cases) {
      const error = await withSpawnStub((command, args) => gitSubcommand(command, args) === timedOut ? timedOutAfterExitZero(command) : undefined, () => thrown(body));
      assert.ok(error instanceof NotebookError, `${label}: a lost git child must throw`);
      assert.equal(error.code, "TIMEOUT", `${label}: ${error.message}`);
      assert.equal(error.retryable, true, `${label}: retryable`);
      assert.doesNotMatch(error.message, /not a committed Git reference|selection failed|enumeration failed/u, `${label}: no false claim`);
    }
  }

  // The same through the SessionStart hook, reading the PERSISTED baseline: it
  // is never complete:true with an empty tracked map or fabricated digests.
  for (const timedOut of ["rev-parse", "status", "ls-files"]) {
    const { module, stateRoot } = fixture();
    const result = await withSpawnStub((command, args) => gitSubcommand(command, args) === timedOut ? timedOutAfterExitZero(command) : undefined,
      () => runSessionStartHook(module, { session_id: `a-${timedOut}`, cwd: repo, client_name: "claude-code", hook_event_name: "SessionStart" }, { now: () => new Date("2026-08-19T12:00:00.000Z"), spawnWorker() {} }));
    assert.equal(result.outcome, "primed", `${timedOut}: starting the session is not blocked by an incomplete baseline`);
    const [baseline, ...rest] = baselines(stateRoot);
    assert.ok(baseline && rest.length === 0, "exactly one baseline persisted");
    assert.equal(baseline.complete, false, `${timedOut}: persisted baseline must be incomplete`);
    assert.ok(baseline.incomplete_reasons.includes(reasonFor[timedOut]!), `${timedOut}: persisted reasons ${JSON.stringify(baseline.incomplete_reasons)}`);
    assert.equal(baseline.complete && Object.keys(baseline.tracked_path_digests).length === 0, false, "never complete:true with an empty tracked map");
    if (timedOut === "rev-parse") assert.equal(baseline.git_head, null);
    if (timedOut === "status") assert.equal(baseline.git_status_digest, null);
  }

  // The "budget exhausted" text must agree with baseline.complete (hooks.ts).
  // (a) the deadline passes while a git child is lost: incomplete, and says so.
  {
    const { module, stateRoot } = fixture({ startLimitMs: 1_000 });
    const result = await withSpawnStub((command, args) => {
      if (gitSubcommand(command, args) !== "status") return undefined;
      sleep(1_100); // spend the whole 1000ms hook budget inside this child, then lose it
      return timedOutAfterExitZero(command);
    }, () => runSessionStartHook(module, { session_id: "a-deadline-incomplete", cwd: repo, client_name: "claude-code", hook_event_name: "SessionStart" }, { now: () => new Date("2026-08-19T12:00:00.000Z"), spawnWorker() {} }));
    assert.equal(result.outcome, "failed-open");
    assert.equal(baselines(stateRoot)[0]?.complete, false);
    assert.match(result.stderr, /budget exhausted with an incomplete baseline; failed open/u);
  }
  // (b) the deadline passes after a COMPLETE baseline was recorded: it must not claim the baseline is incomplete.
  {
    const { module, stateRoot } = fixture({ startLimitMs: 1_000, globs: ["**/*.nomatch"] });
    const real = childProcess.spawnSync;
    const result = await withSpawnStub((command, args) => {
      if (gitSubcommand(command, args) !== "ls-files") return undefined;
      sleep(1_100); // the real ls-files answer arrives, but only after the budget is spent
      return (real as (...input: unknown[]) => SpawnSyncReturns<string>)(command, args, { cwd: repo, encoding: "utf8", env: hermeticEnv() });
    }, () => runSessionStartHook(module, { session_id: "a-deadline-complete", cwd: repo, client_name: "claude-code", hook_event_name: "SessionStart" }, { now: () => new Date("2026-08-19T12:00:00.000Z"), spawnWorker() {} }));
    assert.equal(result.outcome, "failed-open");
    assert.equal(baselines(stateRoot)[0]?.complete, true, "every child answered, so the baseline is complete");
    assert.match(result.stderr, /budget exhausted; failed open/u);
    assert.doesNotMatch(result.stderr, /incomplete/u, "a complete baseline is not reported as incomplete");
  }

  // ---- B. the projector child: a timeout is reported as a timeout ------------
  // Starvation: python3 startup stretches past the hard-coded 5000ms and Node
  // kills it. It used to surface as "installation failed" (install) or as a
  // silent skill_installed:false with no reason (inspection).
  const hostHome = join(workspace, "host-home");
  mkdirSync(hostHome);
  const hostEnv = { HOME: hostHome, XDG_DATA_HOME: join(hostHome, ".local", "share"), XDG_STATE_HOME: join(hostHome, ".local", "state") };
  const projectorCall = (command: string, args: readonly string[], verb: "install" | "check"): boolean => command === "/usr/bin/python3" && args.includes(verb);
  const killed = (command: string): SpawnSyncReturns<string> => ({ ...timedOutAfterExitZero(command), status: null, signal: "SIGTERM" });
  const noBuffer = (command: string): SpawnSyncReturns<string> => ({ ...timedOutAfterExitZero(command), error: Object.assign(new Error("spawnSync ENOBUFS"), { code: "ENOBUFS" }) });
  for (const shape of ["killed (status null, SIGTERM)", "exited 0 before the kill timer ran, stdout dropped", "ENOBUFS after exit 0"] as const) {
    const stub: Stub = (command, args) => projectorCall(command, args, "install") ? (shape.startsWith("killed") ? killed(command) : shape.startsWith("ENOBUFS") ? noBuffer(command) : timedOutAfterExitZero(command)) : undefined;
    const outcome = await withSpawnStub(stub, () => { try { installProjectNotebookIntegration({ env: hostEnv }); return null; } catch (error) { return error; } });
    assert.ok(outcome instanceof NotebookError, `install ${shape}: a timed-out projector must not be treated as installed`);
    assert.equal(outcome.code, "TIMEOUT", `install ${shape}`);
    assert.match(outcome.message, shape.startsWith("ENOBUFS") ? /did not complete \(ENOBUFS\)/u : /timed out after 5000 ms/u);
    assert.match(outcome.message, /skill link was rolled back, rerun the install/u);
    assert.doesNotMatch(outcome.message, /installation failed/u, "a timeout is not reported as a rejected install");
    assert.equal(existsSync(join(hostHome, ".agents", "skills", "project-notebook")), false, "the unverified install's skill link is rolled back as for any failed install");
  }

  // Real install (no stub), then make only the post-install CHECK time out.
  const installed = installProjectNotebookIntegration({ env: hostEnv });
  assert.equal(installed.blocked, undefined);
  const healthy = inspectProjectNotebookIntegration(hostEnv);
  assert.equal(healthy.skill_installed, true, "control: the real install is observed as installed");
  assert.equal(healthy.hooks_projected, true);
  for (const shape of ["killed", "exit-0-dropped", "enobufs"] as const) {
    const stub: Stub = (command, args) => projectorCall(command, args, "check") ? (shape === "killed" ? killed(command) : shape === "enobufs" ? noBuffer(command) : timedOutAfterExitZero(command)) : undefined;
    const observed = await withSpawnStub(stub, () => inspectProjectNotebookIntegration(hostEnv));
    // Fail-safe: an unverifiable postcondition is never reported as applied...
    assert.equal(observed.hooks_projected, false, `check ${shape}: unverified hooks are not reported as projected`);
    assert.equal(observed.skill_installed, false, `check ${shape}: fail-safe is kept`);
    // ...but the reason now says why.
    assert.match(observed.details.join(" "), shape === "enobufs" ? /did not complete \(ENOBUFS\).*could not be verified/u : /timed out after 5000 ms.*could not be verified/u, `check ${shape}: ${JSON.stringify(observed.details)}`);
  }

  // ---- C. admission must not flag the caller's own live lock -----------------
  // Starvation: the lock's 5 s wall-clock expiry (hard-coded floor in
  // acquireLock) passes between taking the lock and scanning, so the scan found
  // the holder's own admission.lock "expired" and returned state-integrity with
  // entries=locks/admission.lock. Date.now is moved to model that exactly.
  const sessionKey = "a".repeat(64);
  const limits = { ...DEFAULT_NOTEBOOK_LIMITS };
  const withClockPastOwnLock = <T,>(root: string, body: () => T): T => {
    const lock = join(ensureNotebookState(root, "alpha").locks, "admission.lock");
    const realNow = Date.now;
    // Before the lock file exists the clock is real (so the lock is written
    // with its 5 s expiry); once it exists the clock is 10 s later.
    Date.now = () => existsSync(lock) ? realNow() + 10_000 : realNow();
    try { return body(); } finally { Date.now = realNow; }
  };
  const admit = (root: string) => admitCaptureReceipt({ root, projectSlug: "alpha", repoPath: repo, sessionKey, endRevision: null, endStatusDigest: null, limits, now: new Date("2026-08-19T12:00:00.000Z") });
  {
    const root = join(workspace, "admission-own-lock");
    const result = withClockPastOwnLock(root, () => admit(root));
    assert.notEqual(result.outcome, "state-integrity", `the caller's own lock must not be an integrity finding: ${result.outcome === "state-integrity" ? result.diagnostic : ""}`);
    assert.equal(result.outcome, "admitted");
    assert.equal(existsSync(join(ensureNotebookState(root, "alpha").locks, "admission.lock")), false, "the lock is released");
  }
  // A FOREIGN expired lock still counts (the scan is not blinded): an expired
  // recovery claim left by a crashed contender is an integrity finding.
  {
    const root = join(workspace, "admission-foreign-lock");
    const paths = ensureNotebookState(root, "alpha");
    const staleToken = "b".repeat(32);
    writeFileSync(join(paths.locks, `recovery-${staleToken}.lock`), `${JSON.stringify({ schema_version: 1, stale_token: staleToken, recovery_token: "c".repeat(32), expires_at: "2000-01-01T00:00:00.000Z" })}\n`, { mode: 0o600 });
    const result = admit(root);
    assert.equal(result.outcome, "state-integrity", "an expired foreign lock is still reported");
    assert.match(result.outcome === "state-integrity" ? result.diagnostic : "", /locks\/recovery-/u);
  }
  // An expired foreign admission.lock (a crashed holder) is recovered by acquireLock before the scan, so nothing is left to flag.
  {
    const root = join(workspace, "admission-foreign-token");
    const paths = ensureNotebookState(root, "alpha");
    writeFileSync(join(paths.locks, "admission.lock"), `${JSON.stringify({ schema_version: 1, token: "d".repeat(32), pid: 1, acquired_at: "2000-01-01T00:00:00.000Z", expires_at: "2000-01-01T00:00:05.000Z" })}\n`, { mode: 0o600 });
    // acquireLock recovers (and removes) an expired foreign lock, so nothing is left to flag and admission proceeds.
    assert.equal(admit(root).outcome, "admitted", "an expired foreign admission lock is recovered by the next holder, as before");
  }
  // The holder re-proves it still owns the lock before it writes: if another
  // holder recovered the lease while this one was starved, nothing is written.
  // The getter on a limit read just before the write replaces the lock with a
  // live foreign admission.lock, exactly what recovery by a second holder leaves.
  {
    const root = join(workspace, "admission-lock-lost");
    const paths = ensureNotebookState(root, "alpha");
    const lockPath = join(paths.locks, "admission.lock");
    let stolen = false;
    const losing = { ...limits };
    Object.defineProperty(losing, "unresolved_receipt_max_count", {
      get() {
        if (!stolen && existsSync(lockPath)) {
          stolen = true;
          writeFileSync(lockPath, `${JSON.stringify({ schema_version: 1, token: "e".repeat(32), pid: 1, acquired_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString() })}\n`);
        }
        return limits.unresolved_receipt_max_count;
      },
    });
    let error: unknown = null;
    try { admitCaptureReceipt({ root, projectSlug: "alpha", repoPath: repo, sessionKey, endRevision: null, endStatusDigest: null, limits: losing, now: new Date("2026-08-19T12:00:00.000Z") }); } catch (caught) { error = caught; }
    assert.ok(stolen, "the lock was replaced inside the critical section");
    assert.ok(error instanceof NotebookError, "a holder that lost its lock must not admit");
    assert.equal(error.code, "TIMEOUT");
    assert.equal(error.retryable, true);
    assert.deepEqual(readdirSync(paths.receipts).filter((name) => name.endsWith(".json")), [], "no receipt was written");
    assert.deepEqual(readdirSync(paths.refusals), [], "no refusal marker was written");
    assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).token, "e".repeat(32), "the new holder's lock is untouched by our release");
  }
  console.log("pjan-197 starvation regressions: ok");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
