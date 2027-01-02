// PJAN-70: inside an MCP request the notebook code runs its child processes through async twins, so
// that cancelling the request can stop them. The CLI and the hooks keep the synchronous originals.
// A twin is only right while it gives the same answer, so each one is run here beside its original
// on the same repository, including what both must say when a child is lost (PJAN-197).
import assert from "node:assert/strict";
import childProcess, { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { createOperation, OperationStopped, withOperation } from "../src/lifecycle/operation";
import { emptyProjectRegistry, saveProjectRegistry, type ProjectRecord } from "../src/project/index";
import { listAllTrackedDocuments, listAllTrackedDocumentsAsync } from "../src/notebook/entropy";
import {
  captureGitSnapshot, captureGitSnapshotAsync, selectEligibleDocuments, selectEligibleDocumentsAsync,
  validateCommittedGitRef, validateCommittedGitRefAsync,
} from "../src/notebook/git-evidence";
import {
  checkProjectNotebookHooks, checkProjectNotebookHooksAsync, inspectProjectNotebookIntegration,
  inspectProjectNotebookIntegrationAsync, installProjectNotebookIntegration, installProjectNotebookIntegrationAsync,
} from "../src/notebook/hooks";
import { NotebookModule } from "../src/notebook/module";
import { summarizeCapture, summarizeCaptureAsync } from "../src/notebook/summarizer";
import { NotebookError, type EffectiveNotebookConfigV1, type SessionBaselineV1 } from "../src/notebook/types";

const workspace = mkdtempSync(join(tmpdir(), "pjan-70-notebook-"));

function git(repo: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: hermeticEnv() });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

function put(repo: string, path: string, content: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** Runs `work` the way an MCP request does: with a current operation, which is what selects the twins. */
async function inRequest<T>(work: () => Promise<T>): Promise<T> {
  const operation = createOperation(new AbortController().signal);
  try { return await withOperation(operation, work); } finally { operation.close(); }
}

type Said = { value: unknown } | { code: string; message: string; retryable: boolean };
const said = (error: unknown): Said => {
  assert.ok(error instanceof NotebookError, `a notebook error, not ${String(error)}`);
  return { code: error.code, message: error.message, retryable: error.retryable };
};

/** The twin must return the same value, or refuse with the same code and words. */
async function same<T>(label: string, original: () => T, twin: () => Promise<T>): Promise<Said> {
  let expected: Said, actual: Said;
  try { expected = { value: original() }; } catch (error) { expected = said(error); }
  try { actual = { value: await inRequest(twin) }; } catch (error) { actual = said(error); }
  assert.deepEqual(actual, expected, label);
  return actual;
}

/** PJAN-197's lost child, for both ways of starting one: it exits 0 and Node still reports ETIMEDOUT. */
async function withLostChild<T>(lost: (command: string, args: readonly string[]) => boolean, body: () => Promise<T>): Promise<T> {
  const mutable = childProcess as { spawn: unknown; spawnSync: unknown };
  const real = { spawn: childProcess.spawn, spawnSync: childProcess.spawnSync };
  const timeout = () => Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" });
  mutable.spawn = (command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
    const child = (real.spawn as (...input: unknown[]) => ChildProcess)(command, args, { ...options, env: options.env ?? hermeticEnv() });
    if (lost(command, args)) setImmediate(() => child.emit("error", timeout()));
    return child;
  };
  mutable.spawnSync = (command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => lost(command, args)
    ? { pid: 1, output: [null, "", ""], stdout: "", stderr: "", status: 0, signal: null, error: timeout() }
    : (real.spawnSync as (...input: unknown[]) => unknown)(command, args, { ...options, env: options.env ?? hermeticEnv() });
  syncBuiltinESMExports();
  try { return await body(); } finally {
    Object.assign(mutable, real);
    syncBuiltinESMExports();
  }
}
const gitCommand = (name: string) => (command: string, args: readonly string[]) => command === "git" && args[0] === name;

try {
  // ---- a repository with one of everything the selection has to decide about ----
  const repo = join(workspace, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "fixture@example.test");
  git(repo, "config", "user.name", "Fixture");
  put(repo, "README.md", "# Alpha\n");
  put(repo, "docs/dirty.md", "before\n");
  put(repo, "docs/private/plan.md", "before\n");
  put(repo, "src/code.ts", "export {};\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "initial");
  const start = git(repo, "rev-parse", "HEAD");

  const registry = emptyProjectRegistry();
  const binding = { state: "linked" as const, notebook_id: "nb-alpha", notebook_name: "Alpha", overview_note_id: "overview-alpha" };
  const policy = { enabled: true, session_start_enabled: false, session_capture_enabled: true, documentation_globs: ["**/*.md"], excluded_globs: ["docs/private/plan.md"] };
  registry.notebook = { base_url: "http://127.0.0.1:8502", auth: { mode: "none" }, defaults: {}, limits: {} };
  const record: ProjectRecord = {
    name: "Alpha", slug: "alpha", repo_path: repo, description: "fixture", status: "active", source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "typescript" } },
    ticket_provider: { type: "plane", workspace: "33god", identifier: "ALPHA", board_id: "", state: "planned" },
    agents: {}, created_at: "2026-08-19T00:00:00.000Z", updated_at: "2026-08-19T00:00:00.000Z", notebook: binding,
  };
  registry.projects.alpha = record;
  const registryPath = join(workspace, "registry.yaml");
  saveProjectRegistry(registry, registryPath);
  put(repo, ".project.json", `${JSON.stringify({ name: "Alpha", slug: "alpha", repo_path: repo, notebook: { binding, policy } })}\n`);
  const hostHome = join(workspace, "host-home");
  mkdirSync(hostHome);
  const module = new NotebookModule({ registryPath, stateRoot: join(workspace, "state"), env: { HOME: hostHome } });
  const config = module.context(repo, false).config;

  put(repo, "README.md", "# Alpha\n\nChanged.\n");
  put(repo, "docs/new.md", "new\n");
  put(repo, "docs/private/plan.md", "after\n");
  put(repo, "dist/out.md", "generated\n");
  put(repo, "docs/zero.md", "a\0b");
  put(repo, "src/code.ts", "export const a = 1;\n");
  symlinkSync("../README.md", join(repo, "docs", "link.md"));
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "second");
  put(repo, "docs/dirty.md", "uncommitted\n");
  put(repo, "docs/staged.md", "staged\n");
  git(repo, "add", "docs/staged.md");
  put(repo, "docs/untracked.md", "untracked\n");

  // ---- the Git snapshot, the reference check and the document selection ----
  const notARepo = join(workspace, "not-a-repo");
  mkdirSync(notARepo);
  const small: EffectiveNotebookConfigV1 = { ...config, limits: { ...config.limits, list_max_items: 1 } };
  const snapshot = (await same("snapshot", () => captureGitSnapshot(repo, config), () => captureGitSnapshotAsync(repo, config)) as { value: ReturnType<typeof captureGitSnapshot> }).value;
  assert.equal(snapshot.complete, true);
  assert.deepEqual(Object.keys(snapshot.tracked_path_digests), ["docs/dirty.md", "docs/new.md", "docs/staged.md", "README.md"], "private, generated, binary and linked files have no digest");
  await same("snapshot without a config", () => captureGitSnapshot(repo), () => captureGitSnapshotAsync(repo));
  await same("snapshot over the document limit", () => captureGitSnapshot(repo, small), () => captureGitSnapshotAsync(repo, small));
  await same("snapshot with its deadline spent", () => captureGitSnapshot(repo, config, 0), () => captureGitSnapshotAsync(repo, config, 0));
  await same("snapshot outside a repository", () => captureGitSnapshot(notARepo, config), () => captureGitSnapshotAsync(notARepo, config));

  for (const ref of ["HEAD", start, "no-such-ref", "", "--all", "x".repeat(257)]) {
    await same(`reference ${JSON.stringify(ref.slice(0, 20))}`, () => validateCommittedGitRef(repo, ref), () => validateCommittedGitRefAsync(repo, ref));
  }

  const baseline = { git_head: start, pre_dirty_paths: ["docs/dirty.md", "docs/staged.md"], tracked_path_digests: { "docs/dirty.md": snapshot.tracked_path_digests["docs/dirty.md"] } } as unknown as SessionBaselineV1;
  const chosen = (await same("selection", () => selectEligibleDocuments(config, baseline), () => selectEligibleDocumentsAsync(config, baseline)) as { value: ReturnType<typeof selectEligibleDocuments> }).value;
  assert.deepEqual(chosen.documents.map((item) => item.path), ["README.md", "docs/new.md"]);
  assert.deepEqual(chosen.exclusions, { binary: 1, excluded: 1, generated: 1, policy: 2, "pre-existing-dirty-unchanged": 1, "pre-existing-dirty-unknown": 1, "unsafe-path": 1 });
  await same("selection from a reference the operator gave", () => selectEligibleDocuments(config, baseline, start), () => selectEligibleDocumentsAsync(config, baseline, start));
  await same("selection over the path limit", () => selectEligibleDocuments(small, baseline), () => selectEligibleDocumentsAsync(small, baseline));
  const refused = await same("selection without a usable baseline", () => selectEligibleDocuments(config, baseline, "no-such-ref"), () => selectEligibleDocumentsAsync(config, baseline, "no-such-ref"));
  assert.equal((refused as { code: string }).code, "INVALID_INPUT");

  assert.ok((await same("tracked documents", () => listAllTrackedDocuments(config), () => listAllTrackedDocumentsAsync(config)) as { value: unknown[] }).value.length > 0);
  const elsewhere = { ...config, repo_path: notARepo };
  await same("tracked documents outside a repository", () => listAllTrackedDocuments(elsewhere), () => listAllTrackedDocumentsAsync(elsewhere));

  for (const name of ["rev-parse", "status", "ls-files"]) await withLostChild(gitCommand(name), async () => {
    const lost = (await same(`snapshot, git ${name} lost`, () => captureGitSnapshot(repo, config), () => captureGitSnapshotAsync(repo, config)) as { value: { complete: boolean } }).value;
    assert.equal(lost.complete, false, `git ${name} lost: the snapshot is not complete`);
  });
  for (const name of ["rev-parse", "diff", "ls-files"]) await withLostChild(gitCommand(name), async () => {
    const lost = await same(`selection, git ${name} lost`, () => selectEligibleDocuments(config, baseline), () => selectEligibleDocumentsAsync(config, baseline));
    assert.equal((lost as { code: string }).code, "TIMEOUT", `git ${name} lost: could not tell, try again`);
  });

  // ---- the capture summary ----
  const evidence = { documents: chosen.documents, changedPaths: chosen.changed_paths, exclusions: chosen.exclusions, endRevision: chosen.end_revision, endStatusDigest: chosen.end_status_digest, baselineRef: start };
  const answers = (script: string): EffectiveNotebookConfigV1 => ({ ...config, summarizer: { executable: "/bin/sh", args: ["-c", script] } });
  const claim = (text: string, id: string): string => answersWith({ schema_version: 1, claims: [{ text, evidence_ids: [id] }] });
  const answersWith = (value: unknown): string => `cat >/dev/null; printf '%s' '${JSON.stringify(value)}'`;
  const summaries: Array<[string, EffectiveNotebookConfigV1, string]> = [
    ["no summarizer", config, "deterministic-fallback"],
    ["a claim with its evidence", answers(claim("README changed", "doc-001")), "configured"],
    ["a claim about production", answers(claim("production deployed", "doc-001")), "deterministic-fallback"],
    ["evidence that does not exist", answers(claim("README changed", "doc-999")), "deterministic-fallback"],
    ["an answer that is not JSON", answers("cat >/dev/null; echo no"), "deterministic-fallback"],
    ["a summarizer that fails", answers("exit 3"), "deterministic-fallback"],
    ["a request over its limit", { ...answers("exit 0"), limits: { ...config.limits, request_max_bytes: 10 } }, "deterministic-fallback"],
  ];
  for (const [label, chosenConfig, mode] of summaries) {
    const summary = (await same(label, () => summarizeCapture(chosenConfig, evidence), () => summarizeCaptureAsync(chosenConfig, evidence)) as { value: { mode: string } }).value;
    assert.equal(summary.mode, mode, label);
  }

  // ---- installing, checking and inspecting the skill and its hooks ----
  const home = (name: string): NodeJS.ProcessEnv => {
    const dir = join(workspace, name);
    mkdirSync(dir);
    return { HOME: dir, XDG_DATA_HOME: join(dir, ".local", "share"), XDG_STATE_HOME: join(dir, ".local", "state") };
  };
  const skillLink = (env: NodeJS.ProcessEnv): string => join(env.HOME!, ".agents", "skills", "project-notebook");
  const env = home("installed-in-a-request");
  await same("inspecting before anything is installed", () => inspectProjectNotebookIntegration(env), () => inspectProjectNotebookIntegrationAsync(env));
  await same("inspecting without a home", () => inspectProjectNotebookIntegration({}), () => inspectProjectNotebookIntegrationAsync({}));
  const inRequestModule = await inRequest(() => module.installIntegrationAsync(env));
  const original = home("installed-by-the-cli");
  const byCli = module.installIntegration(original);
  assert.deepEqual(inRequestModule.changedFiles.map((path) => path.slice(env.HOME!.length)), byCli.changedFiles.map((path) => path.slice(original.HOME!.length)), "both installs report the same files");
  assert.equal(inRequestModule.changedFiles.length, 2, "the skill link and the settings file");
  await same("inspecting after the install", () => inspectProjectNotebookIntegration(env), () => inspectProjectNotebookIntegrationAsync(env));
  assert.equal(((await same("checking after the install", () => checkProjectNotebookHooks({ env }), () => checkProjectNotebookHooksAsync({ env }))) as { value: { ok: boolean } }).value.ok, true);
  await same("checking without a home", () => checkProjectNotebookHooks({ env: {} }), () => checkProjectNotebookHooksAsync({ env: {} }));
  assert.deepEqual(await inRequest(() => module.installIntegrationAsync(env)), { changedFiles: [] }, "a second install changes nothing");

  const projector = (verb: string) => (command: string, args: readonly string[]) => command === "/usr/bin/python3" && args.includes(verb);
  await withLostChild(projector("check"), async () => {
    const check = await same("the check is lost", () => checkProjectNotebookHooks({ env }), () => checkProjectNotebookHooksAsync({ env }));
    assert.equal((check as { code: string }).code, "TIMEOUT", "a lost check is unverified, not a conflict");
    const seen = (await same("inspecting while the check is lost", () => inspectProjectNotebookIntegration(env), () => inspectProjectNotebookIntegrationAsync(env)) as { value: { hooks_projected: boolean } }).value;
    assert.equal(seen.hooks_projected, false);
  });
  await withLostChild(projector("install"), async () => {
    const fresh = home("install-lost");
    const install = await same("the install is lost", () => installProjectNotebookIntegration({ env: fresh }), () => installProjectNotebookIntegrationAsync({ env: fresh }));
    assert.equal((install as { code: string }).code, "TIMEOUT", "a lost install is unknown, not rejected");
    assert.equal(existsSync(skillLink(fresh)), false, "its skill link is rolled back");
  });
  const broken = home("settings-that-are-not-json");
  put(broken.HOME!, ".claude/settings.json", "{ not json");
  await same("installing over settings that cannot be read", () => installProjectNotebookIntegration({ env: broken }), () => installProjectNotebookIntegrationAsync({ env: broken }));
  assert.equal(existsSync(skillLink(broken)), false, "a refused install leaves no skill link");

  // ---- what the twins are for: a request that stops, stops them ----
  const request = new AbortController();
  const operation = createOperation(request.signal);
  const began = performance.now();
  const stopped = withOperation(operation, () => summarizeCaptureAsync(answers("sleep 30"), evidence));
  setTimeout(() => request.abort(), 100);
  await assert.rejects(stopped, (error: unknown) => error instanceof OperationStopped && error.reason === "cancelled");
  assert.ok(performance.now() - began < 10_000, "the summarizer was stopped, not waited for");
  operation.close();
  console.log("pjan-70-notebook-async passed");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
