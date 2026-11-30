import { operatorHome } from "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import Ajv from "ajv";
import {
  BMAD_INSTALLER_FIXTURE_VERSION,
  createBmadInstallerFixture,
  createSkillPackFixture,
  createSkillexMiseFixture,
} from "./helpers/pack-fixture.mjs";
import {
  materializeCommittedSubmodule,
  readGitCommitFile,
} from "./helpers/committed-submodule.mjs";

const root = resolve(import.meta.dirname, "..");
// Resolve the canonical UV-tool Copier the MCP preflight trusts, anchored to
// the OS account exactly as src/lifecycle/preflight.ts anchors it -- not
// `which copier`. The first `copier` on an operator's PATH is frequently a
// mise shim (PJAN-150), and an ambient PATH must not decide whether this suite
// can reach the real, metadata-bound Copier.
// operatorHome() is the passwd home, the anchor preflight uses (userInfo()), and
// is allowed only for suites listed in OPERATOR_HOME_READERS (PJAN-196).
const uvCopierLauncher = join(operatorHome(), ".local", "share", "uv", "tools", "copier", "bin", "copier");
// The canonical entry point the server PATH below prefixes. The Copier VENV
// bin directory also carries python/python3/python3.12 and activation scripts,
// so prefixing it would redirect EVERY unrelated server subprocess that asks
// for a Python to the Copier venv's interpreter (PJAN-151 finding 4).
// ~/.local/bin carries the canonical `copier` entry point and no plain
// python/python3, so only Copier selection changes, nothing else.
const uvCopierEntryDir = join(operatorHome(), ".local", "bin");
const uvCopierEntry = join(uvCopierEntryDir, "copier");
if (!existsSync(uvCopierLauncher) || !existsSync(uvCopierEntry)) {
  console.log(`PJAN-67 trusted lifecycle integration: SKIP (need both the UV-tool Copier at ${uvCopierLauncher} and its canonical entry point at ${uvCopierEntry}; install with: uv tool install copier)`);
  process.exit(0);
}
// The account mise shims directory, the same passwd-home anchor the resolver
// recognizes; used by the shim-skip case below.
const accountShimsDir = join(operatorHome(), ".local", "share", "mise", "shims");
// The directory this suite prefixes to the server PATH to select Copier must
// not carry a python/python3 of its own: it would redirect every unrelated
// server subprocess that asks for a Python (PJAN-151 finding 4).
// An operator whose ~/.local/bin carries a python/python3 (uv python install
// --default, pipx) cannot run this fixture without redirecting those
// subprocesses, so the suite skips there with the reason instead of failing.
for (const name of ["python", "python3"]) {
  if (existsSync(join(uvCopierEntryDir, name))) {
    console.log(`PJAN-67 trusted lifecycle integration: SKIP (${join(uvCopierEntryDir, name)} would shadow ${name} for unrelated server subprocesses when ${uvCopierEntryDir} selects Copier)`);
    process.exit(0);
  }
}

const temporary = mkdtempSync(join(root, ".pjan-67-trusted-lifecycle-"));
const skillState = mkdtempSync("/tmp/pjan-67-state-");
process.on("exit", () => rmSync(skillState, { recursive: true, force: true }));
const skillMise = createSkillexMiseFixture(temporary);
const fixturePjanglerRoot = join(temporary, "committed-parent-fixture");
mkdirSync(join(fixturePjanglerRoot, "dist"), { recursive: true });
copyFileSync(join(root, "package.json"), join(fixturePjanglerRoot, "package.json"));
copyFileSync(join(root, "dist", "index.js"), join(fixturePjanglerRoot, "dist", "index.js"));
copyFileSync(join(root, "dist", "mcp-server.js"), join(fixturePjanglerRoot, "dist", "mcp-server.js"));
const fixtureVersioning = join(fixturePjanglerRoot, ".mise", "scripts", "versioning.sh");
mkdirSync(dirname(fixtureVersioning), { recursive: true });
writeFileSync(fixtureVersioning, readGitCommitFile(root, "HEAD", ".mise/scripts/versioning.sh"), "utf8");
chmodSync(fixtureVersioning, 0o755);
materializeCommittedSubmodule(
  root,
  "templates/commonproject",
  join(fixturePjanglerRoot, "templates", "commonproject"),
);

const serverPath = join(fixturePjanglerRoot, "dist", "mcp-server.js");
const enclosingProjectManifest = join(temporary, ".project.json");
const enclosingProjectManifestBefore = '{"project_name":"PJAN-67 enclosing sentinel","agents":{}}\n';
writeFileSync(enclosingProjectManifest, enclosingProjectManifestBefore, "utf8");
const enclosingGit = spawnSync("git", ["init", "--quiet"], { cwd: temporary, encoding: "utf8", env: hermeticEnv() });
assert.equal(enclosingGit.status, 0, enclosingGit.stderr);
const isolatedHome = join(temporary, "home");
const fakeBin = join(temporary, "bin");
const registryPath = join(temporary, "projects.yaml");
const providerAdapters = join(temporary, "providers");
const providerLog = join(temporary, "provider.log");
const templateConfig = join(isolatedHome, ".config", "hermes-agent-template", "config.toml");
const fixtureRoot = join(temporary, "fixtures");
const selectedBmadPack = createSkillPackFixture(fixtureRoot);
const selectedBmadInstaller = createBmadInstallerFixture(fixtureRoot);

function executable(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source, "utf8");
  chmodSync(path, 0o755);
}

executable(join(providerAdapters, "plane.sh"), `#!/bin/sh
printf 'provider:%s\n' "$*" >> "$PJAN67_PROVIDER_LOG"
printf '%s\n' '{"board_id":"trusted-positive-board","identifier":"TRUST"}'
`);
copyFileSync(join(providerAdapters, "plane.sh"), join(providerAdapters, "trello.sh"));
chmodSync(join(providerAdapters, "trello.sh"), 0o755);

executable(join(fakeBin, "curl"), `#!/bin/sh
printf 'curl:%s\n' "$*" >> "$PJAN67_PROVIDER_LOG"
# plane.sh calls: curl -sS -o <body> -D <headers> -w '%{http_code}' -X <M> <url>
# and captures stdout as the status. Honour -o/-D/-w, or the JSON body lands on
# stdout where the status belongs and the caller reports "invalid HTTP status".
out=""; hdr=""; wfmt=""; prev=""
for a in "$@"; do
  case "$prev" in
    -o) out="$a" ;;
    -D) hdr="$a" ;;
    -w) wfmt="$a" ;;
  esac
  prev="$a"
done
case "$*" in
  *'-X GET'*projects/trusted-positive-board/*)
    payload='{"id":"trusted-positive-board","identifier":"TRUST"}' ;;
  *'-X GET'*) payload='{"results":[]}' ;;
  *'-X POST'*) payload='{"id":"trusted-positive-board","identifier":"TRUST"}' ;;
  *) payload='{}' ;;
esac
if [ -n "$hdr" ]; then printf 'HTTP/1.1 200\r\n\r\n' > "$hdr"; fi
if [ -n "$out" ]; then printf '%s\n' "$payload" > "$out"; else printf '%s\n' "$payload"; fi
if [ -n "$wfmt" ]; then printf '%s' "$wfmt" | sed 's/%{http_code}/200/'; fi
exit 0
`);

mkdirSync(dirname(templateConfig), { recursive: true });
const bmadCache = join(isolatedHome, ".cache", "pjangler", "bmad-dist-tags.json");
mkdirSync(dirname(bmadCache), { recursive: true });
writeFileSync(bmadCache, JSON.stringify({
  fetchedAt: Date.now(),
  distTags: { next: BMAD_INSTALLER_FIXTURE_VERSION, latest: BMAD_INSTALLER_FIXTURE_VERSION },
}), "utf8");
// `src/project/boardUrl.ts` still resolves the Plane instance and workspace
// through this file. Without a fixture copy the run falls back to the real
// DEFAULT_PLANE_BASE, so an unexpected board URL would name a live host.
writeFileSync(templateConfig, `[plane]
base = "https://plane.example.invalid"
workspace = "test"
`, "utf8");

// The full fixture env for a server child; only the PATH differs between the
// positive-path server and the shim-ahead server below, so both are built here.
function makeServerEnv(path) {
  return hermeticEnv({
    HOME: isolatedHome,
    XDG_CONFIG_HOME: join(isolatedHome, ".config"),
    // Provenance is anchored to the OS account, not ambient HOME. Execute the
    // actual metadata-bound UV tool through its canonical entry point
    // (~/.local/bin/copier). That directory carries no python/python3, so an
    // unrelated server subprocess that resolves a Python is not redirected
    // into the Copier venv; all runtime/host state stays inside the isolated
    // HOME fixture.
    PATH: path,
    XDG_STATE_HOME: skillState,
    SKILLEX_REGISTRY_ROOT: fixtureRoot,
    PJ_SKILLS_REGISTRY_ROOT: fixtureRoot,
    HERMES_TEMPLATE_CONFIG: templateConfig,
    PJ_PROJECT_REGISTRY: registryPath,
    PJ_PACK_ROOT_PJTEST: selectedBmadPack,
    PJ_BMAD_INSTALLER: selectedBmadInstaller,
    PJ_TICKET_PROVIDER_ADAPTERS: providerAdapters,
    PLANE_API_KEY: "trusted-positive-test-key",
    TRELLO_KEY: "trusted-positive-test-key",
    TRELLO_TOKEN: "trusted-positive-test-token",
    PJAN67_PROVIDER_LOG: providerLog,
  });
}
const serverEnv = makeServerEnv(`${skillMise}:${uvCopierEntryDir}:${fakeBin}:${process.env.PATH}`);

function assertEnclosingProjectUntouched(label) {
  assert.equal(
    readFileSync(enclosingProjectManifest, "utf8"),
    enclosingProjectManifestBefore,
    `${label}: provisioning must not climb into an enclosing checkout manifest`,
  );
}

function assertNoUngrantedProvider(label) {
  assert.equal(existsSync(providerLog), false, `${label}: no-board grant must invoke no provider`);
}

function payload(result) {
  const text = result.content?.find((entry) => entry.type === "text")?.text;
  assert.equal(typeof text, "string", JSON.stringify(result));
  return JSON.parse(text);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: fixturePjanglerRoot,
  env: serverEnv,
});
const client = new Client({ name: "pjan-67-trusted-positive", version: "1.0.0" });

// PJAN-151 finding 4: prove the skip branch, not just the trusted path. A
// second server below lists the recognized account shims directory AHEAD of
// the canonical UV entry, with a `copier` shim in it, and the result must
// carry evidence that the skip branch was reached. The shim shape is skipped
// whether or not the shim is active (the resolver never executes or probes
// it), so this fixture never asks mise anything. The fake `mise` writes an
// effect file if it is ever run, so "skipped" cannot quietly mean "executed".
//
// The resolver recognizes only the passwd-home shims directory, on purpose, and
// that directory is live: it sits ahead of ~/.local/bin on the operator's PATH,
// so a fixture `copier` written there would shadow the real one for every other
// process on the machine while this suite runs. The host directory is never
// written. Instead the shim-ahead server runs under bubblewrap with a fixture
// directory bind-mounted over the account shims directory, visible to that one
// process tree only; same uid, same passwd home, same path. Without a usable
// bwrap, or with no account shims directory to mount over, the case SKIPs.
const shimEffect = join(temporary, "shim-effect.log");
const fakeMise = join(temporary, "fake-mise", "bin", "mise");
const fixtureShimsDir = join(temporary, "fixture-mise-shims");
const shimPath = join(accountShimsDir, "copier");
function findOnPath(name) {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
}
const bwrap = findOnPath("bwrap");
const bwrapArgs = (command) => ["--dev-bind", "/", "/", "--bind", fixtureShimsDir, accountShimsDir, "--", ...command];
// Returns undefined when the case can run, or the reason it must be skipped.
function prepareShimFixture() {
  if (!bwrap) return "bwrap (bubblewrap) is not installed; the host shims directory is never written";
  if (!existsSync(accountShimsDir)) return `${accountShimsDir} does not exist, so there is nothing to mount the fixture over (it is never created on the host)`;
  executable(fakeMise, `#!/bin/sh\nprintf mise-ran >> "${shimEffect}"\n`);
  mkdirSync(fixtureShimsDir, { recursive: true });
  symlinkSync(fakeMise, join(fixtureShimsDir, "copier"));
  const probe = spawnSync(bwrap, bwrapArgs(["readlink", shimPath]), { encoding: "utf8", env: hermeticEnv() });
  if (probe.status !== 0 || probe.stdout.trim() !== fakeMise) {
    return `bwrap cannot mount a fixture over ${accountShimsDir} here (status ${probe.status}: ${(probe.stderr ?? "").trim().split("\n")[0]})`;
  }
  assert.equal(existsSync(shimPath), false, `the fixture shim must not be visible on the host at ${shimPath}`);
  return undefined;
}

try {
  await client.connect(transport);
  const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
  const ajv = new Ajv({ strict: false });
  function assertApplyContract(name, result) {
    const text = result.content?.find((entry) => entry.type === "text")?.text;
    assert.notEqual(result.isError, true, `${name}: ${text}`);
    assert.ok(result.structuredContent, `${name}: missing structuredContent`);
    assert.deepEqual(JSON.parse(text), result.structuredContent, `${name}: text/structured mismatch`);
    const validate = ajv.compile(tools.get(name).outputSchema);
    assert.ok(validate(result.structuredContent), `${name}: ${ajv.errorsText(validate.errors)}`);
    assert.equal(result.structuredContent.ok, true, `${name}: successful apply`);
    assert.equal(result.structuredContent.dryRun, false, `${name}: applied, not previewed`);
    assert.ok(result.structuredContent.phases?.length, `${name}: real lifecycle phases`);
    assert.ok(result.structuredContent.plan?.actions?.length, `${name}: nested plan actions`);
    const badPhase = structuredClone(result.structuredContent);
    badPhase.phases[0] = {};
    assert.equal(validate(badPhase), false, `${name}: empty phase must fail discovery schema`);
    const badPlan = structuredClone(result.structuredContent);
    badPlan.plan = {};
    assert.equal(validate(badPlan), false, `${name}: empty plan must fail discovery schema`);
    for (const field of ["plan", "recipeId", "mode", "changedFiles", "logs", "errors", "phases", "warnings", "selectedOperations", "selectedParityRules"]) {
      const missing = structuredClone(result.structuredContent);
      delete missing[field];
      assert.equal(validate(missing), false, `${name}: missing execution ${field} must fail discovery schema`);
    }
    for (const field of ["id", "status", "changedFiles"]) {
      const missingPhaseField = structuredClone(result.structuredContent);
      delete missingPhaseField.phases[0][field];
      assert.equal(validate(missingPhaseField), false, `${name}: missing phase ${field} must fail discovery schema`);
    }
  }
  const target = join(temporary, "trusted-project");
  const createdResult = await client.callTool({
    name: "pjangler_bootstrap_33god_project",
    arguments: {
      parentDir: temporary,
      targetDir: target,
      projectName: "trusted-project",
      projectSlug: "trusted-project",
      dryRun: false,
      skipPlane: true,
    },
  });
  const created = payload(createdResult);
  assertApplyContract("pjangler_bootstrap_33god_project", createdResult);
  assert.equal(created.audit?.ok, true, JSON.stringify(created.audit?.rules?.filter((rule) => !["pass", "skip"].includes(rule.status))));
  assert.equal(existsSync(join(target, ".project.json")), true);
  assertEnclosingProjectUntouched("trusted project create");

  const copierAnswersBefore = readFileSync(join(target, ".copier-answers.yml"), "utf8");
  rmSync(join(target, ".project.json"));
  const syncedResult = await client.callTool({
    name: "pjangler_project_init",
    arguments: {
      name: "trusted-project",
      targetDir: target,
      slug: "trusted-project",
      apply: true,
      skipPlane: true,
    },
  });
  const synced = payload(syncedResult);
  assertApplyContract("pjangler_project_init", syncedResult);
  assert.equal(synced.mode, "sync");
  assert.equal(readFileSync(join(target, ".copier-answers.yml"), "utf8"), copierAnswersBefore, "existing sync must not rerun Copier");
  assertEnclosingProjectUntouched("trusted project sync");

  rmSync(providerLog, { force: true });
  const projectInitNoBoardTarget = join(temporary, "authority-project-init");
  const projectInitNoBoardResult = await client.callTool({
    name: "pjangler_project_init",
    arguments: {
      name: "Authority Project Init",
      targetDir: projectInitNoBoardTarget,
      slug: "authority-project-init",
      // Both no-board fixtures slugify to the same proposed identifier, so pin
      // them apart rather than have the second collide in the registry.
      identifier: "APIN",
      apply: true,
      live: false,
      skipPlane: true,
    },
  });
  const projectInitNoBoard = payload(projectInitNoBoardResult);
  assert.equal(typeof projectInitNoBoard.ok, "boolean", JSON.stringify(projectInitNoBoard));
  assertNoUngrantedProvider("project-init no-board path");
  assertEnclosingProjectUntouched("project-init no-board path");

  rmSync(providerLog, { force: true });
  const bootstrapNoBoardTarget = join(temporary, "authority-bootstrap");
  const bootstrapNoBoardResult = await client.callTool({
    name: "pjangler_bootstrap_33god_project",
    arguments: {
      parentDir: temporary,
      targetDir: bootstrapNoBoardTarget,
      projectName: "Authority Bootstrap",
      projectSlug: "authority-bootstrap",
      projectIdentifier: "ABOO",
      dryRun: false,
      local: true,
      live: false,
      skipPlane: true,
    },
  });
  const bootstrapNoBoard = payload(bootstrapNoBoardResult);
  assert.equal(typeof bootstrapNoBoard.ok, "boolean", JSON.stringify(bootstrapNoBoard));
  assertNoUngrantedProvider("bootstrap no-board path");
  assertEnclosingProjectUntouched("bootstrap no-board path");

  rmSync(providerLog, { force: true });
  const projectTailTarget = join(temporary, "trusted-project-tail");
  const projectTailResult = await client.callTool({
    name: "pjangler_bootstrap_33god_project",
    arguments: {
      parentDir: temporary,
      targetDir: projectTailTarget,
      projectName: "trusted-project-tail",
      projectSlug: "trusted-project-tail",
      projectIdentifier: "TAIL",
      dryRun: false,
      local: false,
      live: true,
      provisionTicketBoard: true,
      skipPlane: false,
      ticketProvider: "trello",
    },
  });
  const projectTail = payload(projectTailResult);
  assert.notEqual(projectTailResult.isError, true, JSON.stringify(projectTail));
  assert.equal(projectTail.ok, true, JSON.stringify(projectTail.errors));
  const phaseIds = projectTail.phases.map((phase) => phase.id);
  const eligibilityIndex = phaseIds.indexOf("project.audit:eligibility");
  const gitIndex = phaseIds.indexOf("project.git");
  const providerIndex = phaseIds.indexOf("project.external:ticket-provider");
  const postconditionIndex = phaseIds.indexOf("project.audit");
  assert.ok(
    eligibilityIndex >= 0 && eligibilityIndex < gitIndex && gitIndex < providerIndex,
    "project eligibility and ordinary local Git work must complete before the provider tail",
  );
  assert.ok(providerIndex < postconditionIndex, "project external phases must precede only the read-only postcondition audit");
  assert.equal((readFileSync(providerLog, "utf8").match(/create_board/g) ?? []).length, 1, "project-owned board grant must invoke its adapter exactly once");
  assertEnclosingProjectUntouched("trusted project-owned board deploy");

  // PJAN-151 finding 4: the shim-ahead ordering. The positive path above
  // would also pass with the old resolver (the shim was never in front of it);
  // this ordering puts the recognized account shims directory BEFORE the
  // canonical UV entry, so a create only succeeds through the skip branch.
  const shimSkipReason = prepareShimFixture();
  if (shimSkipReason) {
    console.log(`PJAN-67 shim-ahead integration case: SKIP (${shimSkipReason})`);
  } else {
    rmSync(providerLog, { force: true });
    const shimServerEnv = makeServerEnv(`${skillMise}:${accountShimsDir}:${uvCopierEntryDir}:${fakeBin}:${process.env.PATH}`);
    const shimTransport = new StdioClientTransport({
      command: bwrap,
      args: bwrapArgs([process.execPath, serverPath]),
      cwd: fixturePjanglerRoot,
      env: shimServerEnv,
    });
    const shimClient = new Client({ name: "pjan-67-shim-skip", version: "1.0.0" });
    await shimClient.connect(shimTransport);
    try {
      const shimSkipTarget = join(temporary, "shim-skip-project");
      const shimSkipResult = payload(await shimClient.callTool({
        name: "pjangler_bootstrap_33god_project",
        arguments: {
          parentDir: temporary,
          targetDir: shimSkipTarget,
          projectName: "shim-skip-project",
          projectSlug: "shim-skip-project",
          projectIdentifier: "SHSK",
          dryRun: false,
          skipPlane: true,
        },
      }));
      // Evidence the skip branch was reached: the skipped report surfaces as a
      // result warning naming the shim. preflightProjectApply returns it only
      // from its success path, after the next PATH candidate was attested as
      // the UV Copier; without the skip the first PATH match fails closed and
      // the response is a "Lifecycle preflight failed" refusal with no warning.
      const shimWarnings = shimSkipResult.warnings ?? [];
      assert.ok(
        shimWarnings.some((warning) => warning.includes(shimPath)),
        `the skipped shim must surface as a result warning naming ${shimPath}: ${JSON.stringify(shimSkipResult.errors)} ${JSON.stringify(shimWarnings)}`,
      );
      const shimErrors = JSON.stringify(shimSkipResult.errors ?? []);
      assert.doesNotMatch(shimErrors, /preflight failed|copier/i, "the shim-ahead create must get past the Copier preflight");
      // Inside the user namespace every host-root-owned path (/ included) shows
      // as the overflow uid, so Skillex's receipt-ancestor ownership check
      // refuses the later skills step there and the create rolls back. That is
      // the namespace, not the resolver: tolerate exactly that, nothing else.
      if (!shimSkipResult.ok) {
        const failed = (shimSkipResult.phases ?? []).filter((phase) => phase.status === "failed").map((phase) => phase.id);
        assert.match(shimErrors, /E_RECEIPT_UNSAFE_PATH: A receipt ancestor belongs to another filesystem user\. \(\/\)/, `only the namespace's root-ownership artifact may fail the shim-ahead create: ${shimErrors}`);
        assert.ok(
          failed.length > 0 && failed.every((id) => id.startsWith("skills.") || id.startsWith("project.audit")),
          `the shim-ahead create may fail only from the skills step on: ${JSON.stringify(failed)}`,
        );
      }
      assertNoUngrantedProvider("shim-skip project create");
      assertEnclosingProjectUntouched("shim-skip project create");
    } finally {
      await shimClient.close().catch(() => undefined);
    }
    assert.equal(existsSync(shimEffect), false, "a skipped shim must never be executed");
    assert.equal(existsSync(shimPath), false, `the fixture shim must never reach the host at ${shimPath}`);
  }

  console.log("PJAN-67 trusted Copier create/sync/deferred-external regressions: PASS");
} finally {
  await client.close().catch(() => undefined);
  rmSync(temporary, { recursive: true, force: true });
}
