#!/usr/bin/env node
// The pjangler test runner.
//
// It exists because `npm test` used to be one `a && b && c && ...` chain of 55
// suites. A single red suite short-circuited the shell, so the 20 suites listed
// after it never ran at all -- and a run that stops at the first failure cannot
// tell you whether you broke one thing or twenty. Every suite here is attempted
// on every run; the exit code and the closing summary are decided afterwards
// from the collected results.
//
// Typecheck is the one exception and runs first as a hard gate. `npm run build`
// bundles with esbuild --packages=external, which never typechecks, so a file
// that cannot compile still produces a clean dist. Suites exercise that dist,
// so running them against un-typechecked source reports fiction.
//
// Usage:
//   node scripts/run-tests.mjs                 # everything
//   node scripts/run-tests.mjs pjan-67 pjan-86 # only suites matching a filter
//   node scripts/run-tests.mjs --list          # print the suite list and exit
//   node scripts/run-tests.mjs --no-typecheck  # skip the typecheck gate (debugging only)
//   node scripts/run-tests.mjs --no-build      # skip the rebuild (debugging only)

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

/** Wall-clock ceiling for one suite. A hang must not wedge the whole run. */
const SUITE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Suites whose failure is reported loudly but does not fail the run.
 *
 * Keyed by suite name, valued by the reason plus what a real fix requires.
 * This is for a failure that is genuinely environmental -- something this host
 * cannot satisfy -- never for a suite that is merely inconvenient. A quarantined
 * suite still executes on every run and still prints its full output on failure.
 * Empty is the correct steady state; anything in here is a debt with an owner.
 */
const QUARANTINED = new Map([
  // ["some-suite", "why it cannot pass here + what a fix requires"],
]);

/** Repository gates. Cheap, and a failure here invalidates the suites below. */
const GATES = [
  ["check:lock", "scripts/check-package-lock-parity.mjs"],
  ["check:submodules", "scripts/check-submodule-contract.mjs"],
  // W4-2 I-7: the CommonProject-backed suites need the template checked out.
  ["check:submodule-checkout", "scripts/check-submodule-checkout.mjs"],
  ["check:tracked-secrets", "scripts/check-tracked-secrets.mjs"],
  // PJAN-193: no test file hands a child the operator env (see SUITE_ENV below).
  // PJAN-196: and every registered suite starts from the hermetic-suite preamble.
  ["check:hermetic-test-env", "scripts/check-hermetic-test-env.mjs"],
  // PJAN-157: every test bundle goes through tests/helpers/bundle-src.mjs, which
  // writes an inline source map; without one c8 cannot credit the src/ it ran.
  ["check:bundle-sourcemaps", "scripts/check-bundle-sourcemaps.mjs"],
];

/**
 * Every regression suite, in execution order.
 *
 * This list is the single source of truth. package.json's `test` script is a
 * one-line delegation to this file precisely so a new suite is added in one
 * place and can never be silently dropped from the chain.
 */
const SUITES = [
  "tests/pjan-264-binding-regressions.mjs",
  "tests/daily-update.mjs",
  "tests/crank-cli-surface.mjs",
  "tests/domain-views.mjs",
  "tests/pjan-247-graveyard-regressions.mjs",
  "tests/usage-portability.test.mjs",
  "tests/pjan-165-import-regressions.mjs",
  "tests/pjan-165-import-receipt-recovery.mjs",
  "tests/pjan-80-cli-regressions.mjs",
  "tests/pjan-114-add-guard-regressions.mjs",
  "tests/pjan-80-bootstrap-regressions.mjs",
  "tests/pjan-80-registry-consumers.mjs",
  "tests/pjan-80-consumer-concurrency.mjs",
  "tests/pjan-80-migration-regressions.mjs",
  "tests/pjan-80-registry-regressions.mjs",
  "tests/registry-bind-host-regressions.mjs",
  "tests/pjan-243-board-routing-regressions.mjs",
  "tests/pjan-213-registry-pool-recovery.mjs",
  "tests/pjan-213-real-driver-recovery.mjs",
  "tests/project-json-home-repo-path-regressions.mjs",
  "tests/package-lock-parity-regressions.mjs",
  "tests/portable-test-paths-regressions.mjs",
  "tests/release-regressions.mjs",
  "tests/pjan-160-release-version-regressions.mjs",
  "tests/pjan-189-release-push-regressions.mjs",
  "tests/submodule-contract-regressions.mjs",
  "tests/secret-publication-gate-regressions.mjs",
  "tests/bmad-version-surface-regressions.mjs",
  "tests/bmad-authority-regressions.mjs",
  "tests/coverage-ratchet-regressions.mjs",
  "tests/coverage-path-audit-regressions.mjs",
  "tests/parity-migrate-regressions.mjs",
  "tests/pjan-106-role-fallback-regressions.mjs",
  "tests/pjan-146-migrate-guards.mjs",
  "tests/pjan-208-bmad-pin-currency-regressions.mjs",
  "tests/pjan-127-skills-core-regressions.mjs",
  "tests/pjan-128-skills-wiring-regressions.mjs",
  "tests/pjan-135-skill-roots-regressions.mjs",
  "tests/pjan-138-root-link-restore-regressions.mjs",
  "tests/pjan-238-root-link-journal-regressions.mjs",
  "tests/pjan-140-dotted-slug-regressions.mjs",
  "tests/pjan-173-agent-key-regressions.mjs",
  "tests/domain-registry-regressions.mjs",
  "tests/pjan-261-domain-guidance.mjs",
  "tests/pjan-135-skill-roots-safety-regressions.mjs",
  "tests/pjan-135-skill-roots-property.mjs",
  "tests/pjan-135-guidance-commands-regressions.mjs",
  "tests/pjan-135-mise-hooks-regressions.mjs",
  "tests/skillex-never-pinned-regressions.mjs",
  "tests/pjan-135-mise-rewrite-regressions.mjs",
  "tests/pjan-141-142-skills-parity-regressions.mjs",
  "tests/pjan-176-bmad-installer-skills-regressions.mjs",
  "tests/pjan-inherited-bmad-activation-regressions.mjs",
  "tests/pjan-166-bmad-setup-scripts-regressions.mjs",
  "tests/pjan-166-config-authority-regressions.mjs",
  "tests/pjan-144-registry-field-regressions.mjs",
  "tests/pjan-145-waiver-regressions.mjs",
  "tests/pjan-147-env-materialization-opt-out-regressions.mjs",
  "tests/pjan-57-lifecycle-recipes-regressions.mjs",
  "tests/pjan-113-notebook-bulk-regressions.mjs",
  "tests/pjan-188-hermetic-canary-regressions.mjs",
  "tests/pjan-193-env-allowlist-regressions.mjs",
  "tests/pjan-196-suite-env-probe.mjs",
  "tests/pjan-196-suite-env-canary.mjs",
  "tests/pjan-198-operator-home-guard.mjs",
  "tests/pjan-157-bundle-sourcemap-guard.mjs",
  "tests/pjan-159-residual-coverage.mjs",
  "tests/pjan-198-pjan75-cli-src.mjs",
  "tests/pjan-198-installer-env-sentinel.mjs",
  "tests/pjan-g33-retire-regressions.mjs",
  "tests/pjan-181-reserved-manifest-modules.mjs",
  "tests/pjan-184-tree-primitives-regressions.mjs",
  "tests/pjan-236-bmad-module-paths-regressions.mjs",
  "tests/pjan-57-dogfood-regressions.mjs",
  "tests/generated-project-lifecycle-regressions.mjs",
  "tests/pjan-23-regressions.mjs",
  "tests/pjan-103-state-map-regressions.mjs",
  "tests/pjan-107-mutation-contract.mjs",
  "tests/pjan-24-regressions.mjs",
  "tests/pjan-30-regressions.mjs",
  "tests/pjan-31a-regressions.mjs",
  "tests/pjan-169-obsidian-plugin-regressions.mjs",
  "tests/pjan-171-versioning-engine-regressions.mjs",
  "tests/pjan-36-regressions.mjs",
  "tests/pjan-43-regressions.mjs",
  "tests/pjan-49-regressions.mjs",
  "tests/pjan-50-regressions.mjs",
  "tests/pjan-65-regressions.mjs",
  "tests/pjan-67-lifecycle-preflight-regressions.mjs",
  "tests/pjan-67-regressions.mjs",
  "tests/pjan-67-trusted-lifecycle-regressions.mjs",
  "tests/pjan-71-regressions.mjs",
  "tests/pjan-72-regressions.mjs",
  "tests/pjan-234-dashboard-regressions.mjs",
  "tests/pjan-75-regressions.mjs",
  "tests/pjan-76-regressions.mjs",
  "tests/pjan-87-board-read-regressions.mjs",
  "tests/pjan-17-provider-parity-regressions.mjs",
  "tests/pjan-17-canonical-binding-regressions.mjs",
  "tests/board-schema-regressions.mjs",
  "tests/pjan-krebs-scope-regressions.mjs",
  "tests/pjan-250-agent-session-enrollment-regressions.mjs",
  "tests/lifecycle-declaration-regressions.mjs",
  "tests/pjan-251-no-lifecycle-status-regressions.mjs",
  "tests/pjan-251-refusal-interleave.mjs",
  "tests/pjan-126-gitignore-policy-regressions.mjs",
  "tests/skillex-init-regressions.mjs",
  "tests/pjan-84-registry-flag-regressions.mjs",
  "tests/pjan-84-finding-scope-regressions.mjs",
  "tests/pjan-84-orphan-adoption-regressions.mjs",
  "tests/pjan-115-init-registry-audits-regressions.mjs",
  "tests/pjan-130-init-target-regressions.mjs",
  "tests/pjan-209-init-bootstrap-regressions.mjs",
  "tests/pjan-210-hub-versioning-regressions.mjs",
  "tests/pjan-211-init-preflight-regressions.mjs",
  "tests/pjan-233-adopt-no-bmad-regressions.mjs",
  "tests/pjan-226-setup-plane-regressions.mjs",
  "tests/mcp-catalog-regressions.mjs",
  "tests/mcp-server-regressions.mjs",
  "tests/pjan-70-operation.mjs",
  "tests/pjan-70-protocol.mjs",
  "tests/pjan-70-http.mjs",
  "tests/pjan-69-mcp-bounds.mjs",
  "tests/project-registry-regressions.mjs",
  "tests/shared-board-scope-regressions.mjs",
  "tests/init-board-ingress-regressions.mjs",
  "tests/pjan-199-project-rename.mjs",
  "tests/pjan-199-project-rename-unit.mjs",
  "tests/pjan-263-project-rebind.mjs",
  "tests/project-identity-regressions.mjs",
  "tests/project-identity-implicit-regressions.mjs",
  "tests/pg-registry-regressions.mjs",
  "tests/momo-lifecycle-plane-regressions.mjs",
  // PJAN-77 notebook suites. `npm run test:pjan-77` still runs these on their
  // own; they are listed individually here so a failure names one file.
  "tests/pjan-77-notebook-domain-regressions.mjs",
  "tests/pjan-77-notebook-adapter-contract.mjs",
  "tests/pjan-77-notebook-lifecycle-regressions.mjs",
  "tests/pjan-77-notebook-cli-contract.mjs",
  "tests/pjan-77-notebook-hooks-capture.mjs",
  "tests/pjan-79-notebook-bind.mjs",
  "tests/pjan-197-starvation-regressions.mjs",
  "tests/pjan-159-parity-coverage-regressions.mjs",
  "tests/pjan-159-notebook-coverage-regressions.mjs",
  "tests/pjan-70-notebook-async.mjs",
  "tests/pjan-240-legacy-setup-plane-regressions.mjs",
  "tests/pjan-221-retired-pack-ownership-regressions.mjs",
  "tests/pjan-221-restore-refusal-regressions.mjs",
  "tests/pjan-77-notebook-security-isolation.mjs",
  "tests/pjan-77-notebook-release-gates.mjs",
  "tests/pjan-144-journal-notebook-service.mjs",
  "tests/pjan-184-crank-units.mjs",
  "tests/pjan-214-crank-v2.mjs",
  "tests/pjan-215-crank-projection.mjs",
  "tests/crank-arbiter-drift.mjs",
  "tests/prompt-pipeline-regressions.mjs",
  "tests/pjan-187-tui-load.mjs",
  "tests/pjan-191-pty-run-regressions.mjs",
  "tests/pjan-202-crank-panes.mjs",
  "tests/pjan-246-mac-panes.mjs",
];

const args = process.argv.slice(2);
const filters = args.filter((arg) => !arg.startsWith("-"));
const listOnly = args.includes("--list");
const skipTypecheck = args.includes("--no-typecheck");
const skipBuild = args.includes("--no-build");

/** A step is selected when it has no filters to satisfy or matches one. */
const selects = (name) => filters.length === 0 || filters.some((f) => name.includes(f));

const steps = [
  ...GATES.filter(([name]) => selects(name)).map(([name, script]) => ({ name, script, kind: "gate" })),
  ...SUITES.filter((script) => selects(script)).map((script) => ({
    name: script.replace(/^tests\//, "").replace(/\.mjs$/, ""),
    script,
    kind: "suite",
  })),
];

if (listOnly) {
  for (const step of steps) console.log(`${step.kind === "gate" ? "gate " : "suite"}  ${step.name}`);
  console.log(`\n${steps.length} step(s)`);
  process.exit(0);
}

const duration = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

if (!skipTypecheck) {
  process.stdout.write("gate  typecheck ... ");
  const started = Date.now();
  const typecheck = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], {
    cwd: root,
    encoding: "utf8",
  });
  if (typecheck.status !== 0) {
    console.log(`FAIL (${duration(Date.now() - started)})`);
    process.stdout.write(typecheck.stdout ?? "");
    process.stderr.write(typecheck.stderr ?? "");
    console.error(
      "\ntypecheck failed. It is a hard gate: esbuild bundles without typechecking, so\n" +
        "every suite below would run against a dist that does not match this source.\n" +
        "No suite was attempted.",
    );
    process.exit(1);
  }
  console.log(`ok (${duration(Date.now() - started)})`);
}

// Typecheck proves the SOURCE compiles. It does not put that source into dist/,
// and every suite below runs dist/. Without this, a stale bundle lets all 67
// suites pass while certifying code that is no longer in the tree -- the run
// reports fiction just as loudly as an un-typechecked one does, and says so
// just as confidently. CI already builds before invoking this runner
// (`npm run build && c8 ... run-tests.mjs`), so only local runs were exposed --
// which is exactly where a human forms the belief "tests pass" before pushing.
if (!skipBuild) {
  process.stdout.write("gate  build ... ");
  const started = Date.now();
  const build = spawnSync("npm", ["run", "build"], { cwd: root, encoding: "utf8" });
  if (build.status !== 0) {
    console.log(`FAIL (${duration(Date.now() - started)})`);
    process.stdout.write(build.stdout ?? "");
    process.stderr.write(build.stderr ?? "");
    console.error("\nbuild failed. Every suite below runs dist/, so none was attempted.");
    process.exit(1);
  }
  console.log(`ok (${duration(Date.now() - started)})`);
}

/**
 * What a suite process is STARTED with: the operator env, unchanged. What it
 * RUNS with: the allowlist (PJAN-196).
 *
 * Every registered suite's first import is tests/helpers/hermetic-suite.mjs.
 * Before any pjangler code loads, it rebuilds the suite's own process.env as
 * `hermeticEnv({ HOME: <scratch home> }, { pass: suiteGrants(suite) })` from
 * tests/helpers/hermetic-env.mjs: the PASSTHROUGH allowlist (PATH, locale, TZ,
 * USER, LOGNAME, NODE_V8_COVERAGE), the pins (TMPDIR at the git-free base,
 * PYTHONDONTWRITEBYTECODE), an isolated HOME, and the operator variables the
 * central SUITE_PASSTHROUGH registry grants that suite by name, each with its
 * reason: the Postgres settings (PGHOST/PGPORT/PGUSER/PGPASSWORD,
 * PJANGLER_REQUIRE_DISPOSABLE_POSTGRES) for the Postgres suites,
 * PJ_TICKET_PROVIDER_ADAPTERS (the Krebs adapters CI fetches) for the adapter
 * suites, GITHUB_TOKEN for the network-backed installer contracts, and a few
 * operator knobs. Everything else (every credential, every tool override,
 * XDG_*, CI, GITHUB_*, RUNNER_*, npm_*) is deleted from the live env. So
 * pjangler code a suite calls IN-PROCESS (inspectStatus, syncOptions, the
 * notebook module, Recipe.ts's homedir() default, ...) and anything that code
 * spawns see what a child sees, and os.homedir() is scratch, never the real ~.
 * The one read HOME cannot hide, os.userInfo().homedir (the passwd home that
 * src/lifecycle/preflight.ts anchors the Copier trust root to, on purpose), is
 * guarded instead (PJAN-198): it throws and fails the run for any suite, or
 * bundled child of one, that OPERATOR_HOME_READERS does not list.
 *
 * Why the runner does not build that env itself: the preamble makes
 * `node tests/<suite>.mjs` from the operator shell and this runner
 * EQUIVALENT BY CONSTRUCTION. An env built here would hold only under the
 * runner, which is the masking that hid PJAN-188 (a suite, since deleted with
 * the g33 companion, passed here and failed standalone). Passing the env
 * through unchanged keeps one mechanism, applied the same way in both.
 *
 * Children are isolated as before (PJAN-193): every child a suite starts gets
 * a COMPLETE env from hermeticEnv(), never an overlay.
 *
 * Guards: the `check:hermetic-test-env` gate above fails a test file that
 * builds a child env any other way, a registered suite whose first import is
 * not the preamble, and a run-tests.mjs that drops the gate or the canaries.
 * tests/pjan-193-env-allowlist-regressions.mjs proves the child boundary from
 * inside a real pj child; tests/pjan-196-suite-env-canary.mjs proves the
 * suite-process boundary from inside real src code running in a suite,
 * standalone and under this runner, against planted credentials and a decoy
 * HOME; tests/pjan-198-operator-home-guard.mjs proves the userInfo() guard
 * against real src.
 *
 * c8: NODE_V8_COVERAGE stays in the suite env (PASSTHROUGH) and node reads it
 * at startup anyway, so the suite process and its children keep reporting.
 *
 * CI parity: a hosted runner sets CI, GITHUB_*, RUNNER_* and UV_PYTHON_INSTALL_DIR
 * (publish.yml). The preamble drops all of them: nothing in a suite reads CI
 * since PJAN-194 (the notebook hooks-capture budgets are CPU time and event
 * order, not wall clock), and pjangler never reads UV_PYTHON_INSTALL_DIR
 * (src/lifecycle/preflight.ts trusts the default under the account home).
 */
const SUITE_ENV = process.env;

const results = [];
for (const [index, step] of steps.entries()) {
  const label = `[${String(index + 1).padStart(2)}/${steps.length}] ${step.name}`;
  process.stdout.write(`${label} ... `);
  const started = Date.now();
  const run = spawnSync(process.execPath, [step.script], {
    cwd: root,
    encoding: "utf8",
    env: SUITE_ENV,
    timeout: SUITE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsed = Date.now() - started;
  const timedOut = run.error && run.error.code === "ETIMEDOUT";
  const ok = !run.error && run.status === 0;
  const quarantined = QUARANTINED.has(step.name);
  const status = ok ? "PASS" : timedOut ? "TIMEOUT" : "FAIL";
  console.log(`${status}${!ok && quarantined ? " (quarantined)" : ""} (${duration(elapsed)})`);
  if (!ok) {
    process.stdout.write(run.stdout ?? "");
    process.stderr.write(run.stderr ?? "");
    if (run.error && !timedOut) console.error(String(run.error.message));
  }
  results.push({ ...step, status, ok, quarantined, elapsed });
}

const failed = results.filter((r) => !r.ok && !r.quarantined);
const quarantineFailures = results.filter((r) => !r.ok && r.quarantined);
const passed = results.filter((r) => r.ok);
const total = results.reduce((sum, r) => sum + r.elapsed, 0);

console.log(`\n${"=".repeat(72)}`);
console.log(
  `SUMMARY  attempted ${results.length}  passed ${passed.length}  failed ${failed.length}` +
    `  quarantined-failing ${quarantineFailures.length}  (${duration(total)})`,
);
console.log("=".repeat(72));

for (const result of quarantineFailures) {
  console.log(`QUARANTINED FAIL  ${result.name}`);
  console.log(`                  ${QUARANTINED.get(result.name)}`);
}
for (const result of failed) console.log(`${result.status.padEnd(8)}  ${result.name}`);

if (failed.length === 0) {
  console.log(
    quarantineFailures.length === 0
      ? "All suites passed."
      : "All non-quarantined suites passed. The quarantined failures above are still real debt.",
  );
}
process.exit(failed.length === 0 ? 0 : 1);
