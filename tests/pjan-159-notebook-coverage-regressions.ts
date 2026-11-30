import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { loadProjectRegistry, saveProjectRegistry, type ProjectInitPlan, type ProjectManifest, type ProjectRecord, type ProjectRegistry } from "../src/project/index";
import { NotebookModule } from "../src/notebook/module";
import { runCaptureWorker } from "../src/notebook/capture";
import { runSessionCloseHook } from "../src/notebook/hooks";
import { parseNoteEnvelope, withNoteEnvelope } from "../src/notebook/notes";
import { compileOverviewArtifact, renderOverviewContent } from "../src/notebook/overview";
import { listRemoteMutationJournals } from "../src/notebook/remote-mutation-journal";
import { notebookStateRoot } from "../src/notebook/state";
import { DEFAULT_NOTEBOOK_LIMITS, NOTEBOOK_POLICY_VERSION, NotebookError, type OpenNotebookNoteV1 } from "../src/notebook/types";
import { NotebookRecipe, planNotebookForProjectInit } from "../src/recipes/NotebookRecipe";
import type { LifecycleContext } from "../src/recipes/types";

// PJAN-159. Behavioural coverage for the functions of src/notebook/module.ts and
// src/recipes/NotebookRecipe.ts that no other suite drove through a real
// caller: the cursor codec behind `notes list`, `create`, `provisionResolved`,
// `reconcileOverview`, `sync`, `listSources`, `captureList`, the baseline
// validator behind `capture retry --baseline`, the two repair entry points, and
// the recipe's external-effect transaction methods (applyExternal,
// commitExternal, refreshPlan, observeExternal, setBinding) plus the
// integration environment applyLocal builds.

const workspace = hermeticScratch("pjan-159-notebook");
const env = hermeticEnv();

function assertCode(code: string): (error: unknown) => boolean {
  return (error) => error instanceof NotebookError && error.code === code;
}

function git(repo: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", env });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
}

// A stateful stand-in for the Open Notebook server, handed to NotebookModule
// through its clientFactory seam. It implements exactly the surface the module
// and the reconcilers drive and keeps real state, so tests assert outcomes on
// the "server", not on call counts.
class FakeServer {
  notebooks: Array<{ id: string; name: string; description: string; archived: boolean }> = [];
  notes = new Map<string, OpenNotebookNoteV1[]>();
  sources: Array<{ id: string; title: string; content?: string }> = [];
  clock = 0;
  private serial = 0;

  stamp(): string { return new Date(Date.UTC(2026, 7, 19, 0, 0, this.clock++)).toISOString(); }
  notesOf(notebookId: string): OpenNotebookNoteV1[] {
    if (!this.notes.has(notebookId)) this.notes.set(notebookId, []);
    return this.notes.get(notebookId)!;
  }

  readonly client = {
    listNotebooks: async () => this.notebooks.map((item) => ({ ...item })),
    createNotebook: async (input: { name: string; description: string }, beforeDispatch?: () => void) => {
      beforeDispatch?.();
      const created = { id: `nb-${++this.serial}`, name: input.name, description: input.description, archived: false };
      this.notebooks.push(created);
      return { ...created };
    },
    updateNotebook: async (id: string, input: { name: string; description: string; archived: boolean }) => {
      const index = this.notebooks.findIndex((item) => item.id === id);
      this.notebooks[index] = { id, name: input.name, description: input.description, archived: input.archived };
      return { ...this.notebooks[index]! };
    },
    listNotes: async (notebookId: string) => this.notesOf(notebookId).map((item) => ({ ...item })),
    createNote: async (notebookId: string, input: { title: string; content: string; note_type?: string }, beforeDispatch?: () => void) => {
      beforeDispatch?.();
      const at = this.stamp();
      const created: OpenNotebookNoteV1 = { id: `note-${++this.serial}`, title: input.title, content: input.content, note_type: input.note_type ?? "human", created_at: at, updated_at: at };
      this.notesOf(notebookId).push(created);
      return { ...created };
    },
    updateOwnedNote: async (notebookId: string, id: string, input: { title?: string; content?: string }) => {
      const list = this.notesOf(notebookId);
      const index = list.findIndex((item) => item.id === id);
      if (index < 0) throw new NotebookError("NOT_FOUND", "missing");
      list[index] = { ...list[index]!, ...input, updated_at: this.stamp() };
      return { ...list[index]! };
    },
    deleteOwnedNote: async (notebookId: string, id: string) => {
      const list = this.notesOf(notebookId);
      const index = list.findIndex((item) => item.id === id);
      if (index >= 0) list.splice(index, 1);
    },
    listSources: async (_notebookId: string) => this.sources.map((item) => ({ ...item })),
    createSource: async (input: { notebookId: string; title: string; content: string }) => {
      const created = { id: `src-${++this.serial}`, title: input.title, content: input.content };
      this.sources.push(created);
      return { ...created };
    },
    deleteSource: async (id: string) => { this.sources = this.sources.filter((item) => item.id !== id); },
  };
}

interface Fixture {
  root: string;
  repo: string;
  registryPath: string;
  stateRoot: string;
  home: string;
  server: FakeServer;
  module: NotebookModule;
  saved: ProjectRegistry[];
}

const PLANNED = { state: "planned" as const, notebook_name: "Alpha" };

function projectRecord(repo: string, notebook: ProjectRecord["notebook"]): ProjectRecord {
  return {
    name: "Alpha", slug: "alpha", repo_path: repo, description: "PJAN-159 fixture", status: "active", source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "typescript" } },
    ticket_provider: { type: "plane", workspace: "33god", identifier: "ALPHA", identifier_source: "provider", identifier_fetched_at: "2026-08-28T00:00:00.000Z", board_id: "board", board_confirmed_at: "2026-08-28T00:00:00.000Z", state: "linked" },
    agents: {}, ...(notebook ? { notebook } : {}), created_at: "2026-08-19T00:00:00.000Z", updated_at: "2026-08-19T00:00:00.000Z",
  };
}

function manifestFor(repo: string, notebook: ProjectRecord["notebook"] | null): ProjectManifest {
  return {
    project_name: "Alpha", project_description: "PJAN-159 fixture", project_slug: "alpha", repo_path: repo,
    ticket_provider: projectRecord(repo, undefined).ticket_provider, agents: {},
    ...(notebook ? { notebook: { binding: notebook, policy: { enabled: true, session_start_enabled: false, session_capture_enabled: true, documentation_globs: ["**/*.md"] } } } : {}),
  } as unknown as ProjectManifest;
}

function fixture(name: string, options: { binding?: ProjectRecord["notebook"]; baseUrl?: string | null; manifestBinding?: ProjectRecord["notebook"] | null; moduleEnv?: NodeJS.ProcessEnv } = {}): Fixture {
  const root = join(workspace, name);
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "fixture@example.test"]);
  git(repo, ["config", "user.name", "Fixture"]);
  writeFileSync(join(repo, "README.md"), "# Alpha\n\nReadme body.\n");
  writeFileSync(join(repo, "NOTES.md"), "# Notes\n\nNotes body.\n");
  git(repo, ["add", "README.md", "NOTES.md"]);
  git(repo, ["commit", "-qm", "initial"]);
  const binding = options.binding ?? PLANNED;
  const registry: ProjectRegistry = {
    schema_version: 1,
    notebook: {
      ...(options.baseUrl === null ? {} : { base_url: options.baseUrl ?? "http://127.0.0.1:8502" }),
      auth: { mode: "none" },
      defaults: { enabled: true, session_start_enabled: false, session_capture_enabled: true, overview_max_chars: 512, documentation_globs: ["**/*.md"] },
      limits: { ...DEFAULT_NOTEBOOK_LIMITS, note_max_bytes: 4_096, source_file_max_bytes: 2_048, automatic_attempt_limit: 1 },
    },
    projects: { alpha: projectRecord(repo, binding) },
  };
  const registryPath = join(root, "registry.yaml");
  saveProjectRegistry(registry, registryPath);
  const manifestBinding = options.manifestBinding === undefined ? binding : options.manifestBinding;
  writeFileSync(join(repo, ".project.json"), `${JSON.stringify(manifestFor(repo, manifestBinding), null, 2)}\n`);
  const server = new FakeServer();
  const saved: ProjectRegistry[] = [];
  const home = join(root, "home");
  const stateRoot = join(root, "state");
  const module = new NotebookModule({
    registryPath, stateRoot, env: options.moduleEnv ?? { HOME: home },
    clientFactory: () => server.client as never,
    registryStore: { async save(next) { saved.push(structuredClone(next)); } },
  });
  return { root, repo, registryPath, stateRoot, home, server, module, saved };
}

function readManifest(repo: string): any { return JSON.parse(readFileSync(join(repo, ".project.json"), "utf8")); }

function userNote(id: string, title: string, updatedAt: string | null, slug = "alpha"): OpenNotebookNoteV1 {
  const logical = `user-note:v1:${id.padStart(8, "0")}-1111-4111-8111-111111111111`;
  return {
    id, title, content: withNoteEnvelope({ schema_version: 1, project_slug: slug, kind: "user-note", logical_id: logical, policy_version: NOTEBOOK_POLICY_VERSION }, `body of ${id}`),
    note_type: "human", created_at: "2026-08-19T00:00:00.000Z", updated_at: updatedAt,
  };
}

try {
  // ---------------------------------------------------------------- create / provisionResolved
  {
    const f = fixture("create");
    await assert.rejects(() => f.module.create(f.repo, false), assertCode("INVALID_INPUT"), "create without --live is refused before any remote work");
    assert.equal(f.server.notebooks.length, 0, "a refused create touches nothing remote");

    const created = await f.module.create(f.repo, true);
    assert.equal(created.health, "healthy");
    assert.equal(created.data.created, true);
    assert.equal(created.data.adopted, false);
    assert.equal(f.server.notebooks.length, 1, "one marker-owned Companion Notebook exists remotely");
    assert.equal(f.server.notebooks[0]!.description.split("\n")[0], "pjangler.project.v1:alpha");
    assert.equal(created.data.notebook_id, f.server.notebooks[0]!.id);
    const overview = f.server.notesOf(created.data.notebook_id).find((item) => item.id === created.data.overview_note_id);
    assert.ok(overview, "the stable Overview note was created remotely");
    assert.equal(parseNoteEnvelope(overview.content)?.envelope.kind, "overview");
    assert.equal(parseNoteEnvelope(overview.content)?.envelope.logical_id, "overview:v1:alpha");

    // The binding is durable in both authorities and in the returned config.
    assert.deepEqual({ state: created.config.binding.state, id: created.config.binding.notebook_id, ov: created.config.binding.overview_note_id }, { state: "linked", id: created.data.notebook_id, ov: created.data.overview_note_id });
    assert.ok(created.changedFiles.length > 0, "create reports the files it changed");
    assert.equal(readManifest(f.repo).notebook.binding.notebook_id, created.data.notebook_id);
    assert.equal(loadProjectRegistry(f.registryPath).projects.alpha!.notebook?.state, "linked");
    assert.equal(f.saved.length, 1, "the Registry adapter is mirrored once after the binding is durable");
    assert.equal(f.saved[0]!.projects.alpha!.notebook?.notebook_id, created.data.notebook_id);
    const journals = listRemoteMutationJournals(f.stateRoot, "alpha");
    assert.equal(journals.length, 2, "one journal per remote identity (notebook, overview)");
    assert.ok(journals.every((item) => item.state === "committed"), "journals commit only after the binding is durable");

    // Idempotent: a second create adopts instead of duplicating.
    const again = await f.module.create(f.repo, true);
    assert.equal(again.data.created, false);
    assert.equal(again.data.adopted, true);
    assert.equal(f.server.notebooks.length, 1, "a repeated create never duplicates the notebook");
    assert.equal(f.server.notesOf(created.data.notebook_id).length, 1, "a repeated create never duplicates the Overview");
    assert.equal(again.data.notebook_id, created.data.notebook_id);
  }
  {
    // A Registry-index outage after the manifest write must not commit the
    // remote journals: they stay "reconciled" and recoverable.
    const f = fixture("create-outage");
    const failing = new NotebookModule({
      registryPath: f.registryPath, stateRoot: f.stateRoot, env: { HOME: f.home }, clientFactory: () => f.server.client as never,
      registryStore: { async save() { throw new Error("injected index outage"); } },
    });
    await assert.rejects(() => failing.create(f.repo, true), assertCode("SERVICE_UNAVAILABLE"));
    assert.equal(readManifest(f.repo).notebook.binding.state, "linked", "the canonical manifest stays durable through the outage");
    const journals = listRemoteMutationJournals(f.stateRoot, "alpha");
    assert.equal(journals.length, 2);
    assert.ok(journals.every((item) => item.state === "reconciled"), "an index outage leaves journals reconciled, never committed");
  }

  // ---------------------------------------------------------------- listNotes cursor codec
  {
    const linked = { state: "linked" as const, notebook_id: "nb-page", notebook_name: "Alpha", overview_note_id: "ov-page" };
    const f = fixture("paging", { binding: linked });
    const seeded = [
      userNote("a", "A", "2026-08-19T05:00:00.000Z"),
      userNote("b", "B", "2026-08-19T04:00:00.000Z"),
      userNote("c", "C", "2026-08-19T04:00:00.000Z"),
      userNote("d", "D", "2026-08-19T03:00:00.000Z"),
      userNote("e", "E", "not-a-time"),
    ];
    f.server.notes.set("nb-page", seeded);
    const expectedOrder = ["a", "b", "c", "d", "e"];
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await f.module.listNotes(f.repo, 2, cursor);
      seen.push(...page.data.items.map((item) => item.id));
      cursor = page.data.next_cursor ?? undefined;
      pages += 1;
      if (cursor) {
        const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        assert.equal(decoded.schema_version, 1);
        assert.equal(decoded.notebook_id, "nb-page");
        assert.equal(decoded.id, seen.at(-1), "the cursor names the last item of the page it ends");
      }
    } while (cursor);
    assert.equal(pages, 3, "5 notes at 2 per page take 3 pages");
    assert.deepEqual(seen, expectedOrder, "pages are newest-first with id tie-break, no gaps and no repeats");
    const exact = await f.module.listNotes(f.repo, 5);
    assert.equal(exact.data.next_cursor, null, "a page that ends the list carries no cursor");

    const first = await f.module.listNotes(f.repo, 2);
    const cursorFor = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, "!!not-base64-json"), assertCode("INVALID_INPUT"), "garbage cursor is rejected");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, cursorFor([1, 2])), assertCode("INVALID_INPUT"), "a non-object cursor payload is rejected");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, cursorFor({ schema_version: 2, notebook_id: "nb-page", updated_at: "", id: "a" })), /Malformed or incompatible/u, "an incompatible cursor version is rejected as malformed");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, cursorFor({ schema_version: 1, notebook_id: "nb-page", id: "a" })), /Malformed or incompatible/u, "a cursor missing updated_at is rejected as malformed, not merely as stale");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, cursorFor({ schema_version: 1, notebook_id: "nb-other", updated_at: "2026-08-19T05:00:00.000Z", id: "a" })), /different binding/u, "a cursor minted for another notebook is rejected");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, cursorFor({ schema_version: 1, notebook_id: "nb-page", updated_at: "2026-08-19T05:00:00.000Z", id: "gone" })), /stale or invalid/u, "a cursor whose note vanished is stale");
    f.server.notesOf("nb-page")[1]!.updated_at = "2026-08-19T05:30:00.000Z";
    await assert.rejects(() => f.module.listNotes(f.repo, 2, first.data.next_cursor!), assertCode("INVALID_INPUT"), "a cursor is stale once its anchor note was touched");
  }

  // ---------------------------------------------------------------- reconcileOverview
  {
    const f = fixture("overview");
    const created = await f.module.create(f.repo, true);
    const config = created.config;
    const compiled = compileOverviewArtifact({ config, projectName: "Alpha", purpose: "PJAN-159 fixture" });
    const exact = renderOverviewContent({ config, descriptor: compiled.descriptor, referenceContents: compiled.reference_contents });
    const notes = f.server.notesOf(created.data.notebook_id);
    const overviewIndex = notes.findIndex((item) => item.id === created.data.overview_note_id);
    assert.equal(notes[overviewIndex]!.content, exact, "provisioning renders the exact Overview");

    const clean = await f.module.reconcileOverview(f.repo);
    assert.equal(clean.data.updated, false, "an exact Overview is left alone");
    assert.equal(notes[overviewIndex]!.updated_at, f.server.notesOf(created.data.notebook_id)[overviewIndex]!.updated_at);

    const staleDescriptor = { ...compiled.descriptor, project_name: "Stale Name" };
    notes[overviewIndex] = { ...notes[overviewIndex]!, content: withNoteEnvelope({ schema_version: 1, project_slug: "alpha", kind: "overview", logical_id: "overview:v1:alpha", policy_version: NOTEBOOK_POLICY_VERSION, overview_descriptor: staleDescriptor }, "stale overview body") };
    assert.ok((await f.module.overview(f.repo)).data.drift.length > 0, "the planted Overview really drifted");
    const healed = await f.module.reconcileOverview(f.repo);
    assert.equal(healed.data.updated, true);
    assert.equal(f.server.notesOf(created.data.notebook_id)[overviewIndex]!.content, exact, "the drifted Overview is rewritten to the exact rendering");
    assert.deepEqual((await f.module.overview(f.repo)).data.drift, [], "no drift remains after reconciliation");
    assert.equal((await f.module.reconcileOverview(f.repo)).data.updated, false, "reconciliation converges");

    notes[overviewIndex] = { ...notes[overviewIndex]!, content: "no envelope at all" };
    await assert.rejects(() => f.module.reconcileOverview(f.repo), assertCode("DRIFT_DETECTED"));
    notes[overviewIndex] = { ...notes[overviewIndex]!, content: withNoteEnvelope({ schema_version: 1, project_slug: "beta", kind: "overview", logical_id: "overview:v1:beta", policy_version: NOTEBOOK_POLICY_VERSION, overview_descriptor: { ...compiled.descriptor, project_slug: "beta" } }, "foreign") };
    await assert.rejects(() => f.module.reconcileOverview(f.repo), assertCode("CROSS_PROJECT"), "another project's Overview is never rewritten");
    assert.match(f.server.notesOf(created.data.notebook_id)[overviewIndex]!.content, /foreign/u);

    const unbound = fixture("overview-unbound", { manifestBinding: { state: "linked", notebook_id: "nb-x", notebook_name: "Alpha" } });
    await assert.rejects(() => unbound.module.reconcileOverview(unbound.repo), assertCode("NOT_CONFIGURED"), "no Overview ID bound means nothing to reconcile");
  }

  // ---------------------------------------------------------------- sync + listSources
  {
    const linked = { state: "linked" as const, notebook_id: "nb-sync", notebook_name: "Alpha", overview_note_id: "ov-sync" };
    const f = fixture("sync", { binding: linked });
    const config = f.module.context(f.repo, false).config;
    const compiled = compileOverviewArtifact({ config, projectName: "Alpha", purpose: "PJAN-159 fixture" });
    const exactOverview = renderOverviewContent({ config, descriptor: compiled.descriptor, referenceContents: compiled.reference_contents });
    const documentEnvelope = (path: string) => ({ schema_version: 1 as const, project_slug: "alpha", kind: "document" as const, logical_id: `${path.length}`.padStart(64, "d"), source_path: path, source_revision: "b".repeat(40), content_sha256: "c".repeat(64), session_key: "d".repeat(64), captured_at: "2026-08-19T00:00:00.000Z", policy_version: NOTEBOOK_POLICY_VERSION });
    const seeded: OpenNotebookNoteV1[] = [
      { id: "ov-sync", title: "Project Overview", note_type: "human", created_at: "2026-08-19T00:00:00.000Z", updated_at: "2026-08-19T00:00:00.000Z", content: withNoteEnvelope({ schema_version: 1, project_slug: "alpha", kind: "overview", logical_id: "overview:v1:alpha", policy_version: NOTEBOOK_POLICY_VERSION, overview_descriptor: { ...compiled.descriptor, project_name: "Old Name" } }, "old") },
      { id: "doc-gone", title: "gone.md", note_type: "human", created_at: null, updated_at: "2026-08-19T00:00:01.000Z", content: withNoteEnvelope(documentEnvelope("gone.md"), "orphan") },
      { id: "doc-live", title: "README.md", note_type: "human", created_at: null, updated_at: "2026-08-19T00:00:02.000Z", content: withNoteEnvelope(documentEnvelope("README.md"), "live") },
    ];
    for (let i = 1; i <= 12; i += 1) {
      const n = String(i).padStart(2, "0");
      seeded.push({ id: `cap-${n}`, title: `Session Capture ${n}`, note_type: "human", created_at: null, updated_at: `2026-08-19T01:00:${n}.000Z`, content: `capture body ${n}` });
    }
    f.server.notes.set("nb-sync", seeded);
    f.server.sources = [{ id: "src-readme", title: "README.md" }, { id: "src-stale", title: "stale.md" }, { id: "src-txt", title: "keep.txt" }];

    const listed = await f.module.listSources(f.repo);
    assert.deepEqual(listed.data.items.map((item) => item.id).sort(), ["src-readme", "src-stale", "src-txt"], "listSources returns the notebook's sources");
    await assert.rejects(() => (() => { const u = fixture("sources-unlinked"); return u.module.listSources(u.repo); })(), assertCode("NOT_CONFIGURED"), "an unlinked project has no sources to list");

    const noSources = await f.module.sync(f.repo, { syncSources: false });
    assert.equal(noSources.data.overviewReconciled, true, "a drifted Overview is healed by sync");
    assert.equal(f.server.notesOf("nb-sync").find((item) => item.id === "ov-sync")!.content, exactOverview);
    assert.deepEqual(noSources.data.zombieNotesPruned, ["gone.md"], "a document note whose source vanished is pruned; a live one is kept");
    assert.ok(f.server.notesOf("nb-sync").some((item) => item.id === "doc-live"));
    assert.equal(f.server.notesOf("nb-sync").some((item) => item.id === "doc-gone"), false);
    assert.equal(noSources.data.sessionCapturesCompacted, 2, "session captures beyond the 10 most recent are compacted");
    assert.deepEqual(noSources.data.sourcesCreated, []);
    assert.deepEqual(noSources.data.sourcesPruned, []);
    assert.equal(f.server.sources.length, 3, "syncSources:false never touches sources");
    const remaining = f.server.notesOf("nb-sync").filter((item) => item.title.startsWith("Session Capture ")).map((item) => item.id);
    assert.equal(remaining.length, 10);
    assert.equal(remaining.includes("cap-01") || remaining.includes("cap-02"), false, "the two oldest captures were the ones folded away");
    const archive = f.server.notesOf("nb-sync").find((item) => item.title === "Session Captures Archive (Prior Sessions)");
    assert.ok(archive, "compaction preserves the folded captures in an archive note");
    assert.match(archive.content, /Session Capture 01/u);
    assert.match(archive.content, /capture body 02/u);

    const full = await f.module.sync(f.repo);
    assert.deepEqual(full.data.sourcesCreated, ["NOTES.md"], "tracked docs without a source are created (README already had one)");
    assert.deepEqual(full.data.sourcesPruned, ["stale.md"], "a markdown source no longer tracked is pruned; non-markdown sources survive");
    assert.deepEqual(f.server.sources.map((item) => item.title).sort(), ["NOTES.md", "README.md", "keep.txt"]);
    assert.equal(full.data.overviewReconciled, false);
    assert.deepEqual(full.data.zombieNotesPruned, []);
    assert.equal(full.data.sessionCapturesCompacted, 0, "a converged notebook has nothing left to do");
  }

  // ---------------------------------------------------------------- capture list / retry baseline
  {
    const linked = { state: "linked" as const, notebook_id: "nb-cap", notebook_name: "Alpha", overview_note_id: "ov-cap" };
    const f = fixture("capture", { binding: linked });
    assert.deepEqual(f.module.captureList(f.repo).data.items, [], "no receipts yet");
    const hook = runSessionCloseHook(f.module, { session_id: "no-baseline", cwd: f.repo, client_name: "claude-code", hook_event_name: "SessionEnd" }, { now: () => new Date("2026-08-19T12:00:00.000Z"), spawnWorker() {} });
    assert.equal(hook.outcome, "captured");
    const receiptId = hook.receiptId!;
    const worked = await runCaptureWorker(f.module, "alpha", receiptId);
    assert.equal(worked.receipt.state, "blocked-missing-baseline", "a session that never recorded its start cannot be captured without a baseline");

    const all = f.module.captureList(f.repo);
    assert.equal(all.data.next_cursor, null);
    assert.deepEqual(all.data.items.map((item) => [item.receipt_id, item.state]), [[receiptId, "blocked-missing-baseline"]]);
    assert.deepEqual(f.module.captureList(f.repo, "blocked-missing-baseline").data.items.map((item) => item.receipt_id), [receiptId]);
    assert.deepEqual(f.module.captureList(f.repo, "succeeded").data.items, [], "the state filter excludes other states");
    assert.throws(() => f.module.captureList(f.repo, "bogus"), assertCode("INVALID_INPUT"));

    const stillBlocked = (): string => f.module.captureList(f.repo).data.items[0]!.state;
    await assert.rejects(() => f.module.captureRetry(f.repo, receiptId), /requires --baseline/u, "a blocked receipt needs an explicit baseline");
    for (const bad of ["--exec=evil", "refs/heads/does-not-exist", "x".repeat(300), "HEAD~50"]) {
      await assert.rejects(() => f.module.captureRetry(f.repo, receiptId, bad), /committed Git reference/u, `baseline ${JSON.stringify(bad.slice(0, 24))} is not a committed reference`);
      assert.equal(stillBlocked(), "blocked-missing-baseline", "a rejected baseline never advances the receipt");
    }
    const retried = await f.module.captureRetry(f.repo, receiptId, "HEAD");
    assert.notEqual(retried.data.receipt.state, "blocked-missing-baseline", "a committed baseline unblocks the receipt");
    assert.equal(retried.data.receipt.receipt_id, receiptId);
  }

  // ---------------------------------------------------------------- repairBindingProjection
  {
    const linked = { state: "linked" as const, notebook_id: "nb-repair", notebook_name: "Alpha", overview_note_id: "ov-repair" };
    const f = fixture("repair-binding", { binding: linked, manifestBinding: null });
    assert.equal(readManifest(f.repo).notebook, undefined, "the manifest starts without a binding projection");
    const changed = f.module.repairBindingProjection(f.repo);
    assert.deepEqual(changed, [join(f.repo, ".project.json")], "repair names the manifest it rewrote");
    assert.deepEqual({ state: readManifest(f.repo).notebook.binding.state, id: readManifest(f.repo).notebook.binding.notebook_id }, { state: "linked", id: "nb-repair" });
    assert.deepEqual(f.module.repairBindingProjection(f.repo), [], "a second repair is a no-op");
  }

  // ---------------------------------------------------------------- repairSkillProjection
  {
    const packed = resolve("dist", "assets", "project-notebook-skill");
    assert.ok(existsSync(packed), "package-pinned skill fixture exists");
    const driftHome = join(workspace, "skill-drift-home");
    const registryRoot = join(workspace, "skill-drift-registry");
    const canonical = join(registryRoot, "all-skills", "project-notebook");
    const globalSet = join(registryRoot, "skill-sets", "global");
    mkdirSync(join(registryRoot, "all-skills"), { recursive: true });
    mkdirSync(globalSet, { recursive: true });
    cpSync(packed, canonical, { recursive: true });
    rmSync(join(canonical, "export-manifest.json"), { force: true });
    rmSync(join(canonical, "SHA256SUMS"), { force: true });
    symlinkSync(canonical, join(globalSet, "project-notebook"), "dir");
    mkdirSync(join(driftHome, ".agents"), { recursive: true });
    symlinkSync(globalSet, join(driftHome, ".agents", "skills"), "dir");
    const driftEnv = { HOME: driftHome, XDG_DATA_HOME: join(workspace, "skill-drift-data"), XDG_STATE_HOME: join(workspace, "skill-drift-state") };
    const drifted = join(canonical, "hooks", "session-start.sh");
    writeFileSync(drifted, `${readFileSync(drifted, "utf8")}\n# local edit\n`);

    const f = fixture("repair-skill", { moduleEnv: driftEnv });
    const cleanHome = join(workspace, "skill-clean-home");
    mkdirSync(cleanHome, { recursive: true });
    assert.equal(f.module.repairSkillProjection(false, { HOME: cleanHome }).status, "clean", "an explicit env wins over the module's own");
    assert.match(readFileSync(drifted, "utf8"), /# local edit/u, "repairing another HOME never touches the module's projection");
    const planned = f.module.repairSkillProjection(false);
    assert.equal(planned.status, "planned", planned.summary);
    assert.deepEqual(planned.changed_files, [drifted], "the default env is the module environment");
    assert.match(readFileSync(drifted, "utf8"), /# local edit/u, "a dry run writes nothing");
    const applied = f.module.repairSkillProjection(true);
    assert.equal(applied.status, "repaired", applied.summary);
    assert.doesNotMatch(readFileSync(drifted, "utf8"), /# local edit/u, "apply restores the version-pinned bytes");
    assert.equal(f.module.repairSkillProjection(false).status, "clean");
    assert.throws(() => f.module.repairSkillProjection(false, {}), assertCode("NOT_CONFIGURED"), "a trusted HOME is required");
  }

  // ---------------------------------------------------------------- NotebookRecipe external-effect transaction
  const initPlan = (f: Fixture): ProjectInitPlan => {
    const project = loadProjectRegistry(f.registryPath).projects.alpha!;
    const manifest = readManifest(f.repo) as ProjectManifest;
    return {
      ok: true, apply: true, dryRun: false, live: true, registryPath: f.registryPath, project, manifest,
      actions: [
        { kind: "project.write-manifest", path: join(f.repo, ".project.json"), manifest },
        { kind: "registry.upsert", registryPath: f.registryPath, slug: "alpha", project },
      ],
    } as ProjectInitPlan;
  };
  {
    // No endpoint: the plan is inert and applyExternal must not reach any client.
    const f = fixture("recipe-inert", { baseUrl: null });
    let constructed = 0;
    const module = new NotebookModule({ registryPath: f.registryPath, stateRoot: f.stateRoot, env: { HOME: f.home }, clientFactory: () => { constructed += 1; return f.server.client as never; } });
    const recipe = new NotebookRecipe(module);
    const plan = initPlan(f);
    const np = planNotebookForProjectInit(plan, "create");
    assert.equal(np.remote_effect, "none");
    const external = await recipe.applyExternal(plan, np);
    assert.deepEqual(external, { changedFiles: [], data: { created: false, adopted: false, notebook_id: "", overview_note_id: "", journals: [] } });
    assert.equal(constructed, 0, "an inert plan never constructs the remote adapter");
    assert.equal(plan.project.notebook?.state, "planned", "an inert plan leaves the in-memory binding alone");
  }
  {
    const f = fixture("recipe-live");
    const recipe = new NotebookRecipe(f.module);
    const plan = initPlan(f);
    const np = planNotebookForProjectInit(plan, "create");
    assert.equal(np.remote_effect, "reconcile");
    assert.equal(np.config.binding.state, "planned");

    const external = await recipe.applyExternal(plan, np);
    assert.equal(external.data.created, true);
    assert.equal(external.data.journals.length, 2);
    assert.equal(f.server.notebooks.length, 1);
    // setBinding: the in-memory project, manifest and both actions carry the link.
    assert.equal(plan.project.notebook?.state, "linked");
    assert.equal(plan.project.notebook?.notebook_id, external.data.notebook_id);
    assert.equal(plan.project.notebook?.notebook_name, "Alpha", "setBinding merges over existing project notebook fields");
    const manifestNotebook = (plan.manifest as any).notebook;
    assert.equal(manifestNotebook.binding.state, "linked");
    assert.equal(manifestNotebook.binding.overview_note_id, external.data.overview_note_id);
    assert.equal(manifestNotebook.policy.session_capture_enabled, true, "setBinding keeps the manifest's declared policy");
    const writeManifest = plan.actions.find((item) => item.kind === "project.write-manifest") as any;
    const upsert = plan.actions.find((item) => item.kind === "registry.upsert") as any;
    assert.equal(writeManifest.manifest.notebook.binding.notebook_id, external.data.notebook_id, "the manifest action carries the linked binding");
    assert.equal(upsert.project.notebook.notebook_id, external.data.notebook_id, "the registry action carries the linked binding");
    assert.equal(np.config.binding.state, "planned", "the planning snapshot is immutable");

    // Journals stay recoverable until the caller commits them.
    assert.ok(listRemoteMutationJournals(f.stateRoot, "alpha").every((item) => item.state === "reconciled"));
    // refreshPlan re-resolves from the mutated in-memory project plus the manifest on disk.
    writeFileSync(join(f.repo, ".project.json"), `${JSON.stringify(plan.manifest, null, 2)}\n`);
    const refreshed = recipe.refreshPlan(plan, np);
    assert.equal(refreshed.config.binding.state, "linked", "refreshPlan resolves the linked binding from the projected manifest");
    assert.equal(refreshed.config.binding.notebook_id, external.data.notebook_id);
    assert.equal(refreshed.reason, np.reason);
    assert.equal(refreshed.mode, np.mode);
    assert.equal(refreshed.remote_effect, np.remote_effect);
    assert.ok(Object.isFrozen(refreshed), "the refreshed plan is frozen like the original");
    assert.equal(np.config.binding.state, "planned", "refreshPlan does not mutate the prior plan");

    // observeExternal proves the candidate from the updated state, not the stale snapshot.
    const observed = await recipe.observeExternal(plan, np);
    assert.equal(observed.binding_used.state, "linked");
    assert.equal(observed.binding_used.notebook_id, external.data.notebook_id);
    assert.equal(observed.remote_check, "pass");
    assert.equal(observed.notebook_check.status, "pass");
    assert.equal(observed.overview?.present, true);
    assert.equal(observed.overview?.drift.length, 0);

    // commitExternal flips exactly these journals to committed.
    recipe.commitExternal(external.data.journals);
    const after = listRemoteMutationJournals(f.stateRoot, "alpha");
    assert.equal(after.length, 2);
    assert.ok(after.every((item) => item.state === "committed"));

    // A second round on a fresh plan adopts (no duplicates) and still projects the link.
    const plan2 = initPlan(f);
    const second = await recipe.applyExternal(plan2, planNotebookForProjectInit(plan2, "sync"));
    assert.equal(second.data.created, false);
    assert.equal(second.data.adopted, true);
    assert.equal(f.server.notebooks.length, 1);
  }
  {
    // setBinding must also work on a plan whose project and manifest declared no notebook at all.
    const f = fixture("recipe-bare");
    const recipe = new NotebookRecipe(f.module);
    const plan = initPlan(f);
    const np = planNotebookForProjectInit(plan, "create");
    delete (plan.project as any).notebook;
    delete (plan.manifest as any).notebook;
    const external = await recipe.applyExternal(plan, np);
    assert.deepEqual({ state: plan.project.notebook?.state, id: plan.project.notebook?.notebook_id }, { state: "linked", id: external.data.notebook_id });
    assert.equal((plan.manifest as any).notebook.binding.notebook_id, external.data.notebook_id);
    assert.equal((plan.manifest as any).notebook.binding.overview_note_id, external.data.overview_note_id);
  }

  // ---------------------------------------------------------------- NotebookRecipe.applyLocal integration environment
  {
    const lifecycle = (f: Fixture, homeDir: string): LifecycleContext => ({ targetDir: f.repo, repoRoot: f.repo, pjanglerRoot: process.cwd(), homeDir, dryRun: false, force: false } as LifecycleContext);
    {
      // The init home differs from the module's own HOME: the projection must land in the init home.
      const moduleHome = join(workspace, "module-home");
      const initHome = join(workspace, "init-home");
      mkdirSync(moduleHome, { recursive: true });
      mkdirSync(initHome, { recursive: true });
      const f = fixture("local-other-home", { moduleEnv: { HOME: moduleHome, PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS: join(moduleHome, "elsewhere", "settings.json"), XDG_DATA_HOME: join(moduleHome, "data") } });
      const recipe = new NotebookRecipe(f.module);
      const plan = initPlan(f);
      const np = planNotebookForProjectInit(plan, "create");
      const ctx = lifecycle(f, initHome);
      const result = await recipe.applyLocal(ctx, plan, np);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      const settings = join(initHome, ".claude", "settings.json");
      assert.ok(result.changedFiles.includes(settings), `hooks were projected into the init home: ${result.changedFiles.join(", ")}`);
      assert.ok(existsSync(settings));
      assert.equal(existsSync(join(moduleHome, "elsewhere", "settings.json")), false, "the module's settings override is not honoured for another home");
      assert.equal(existsSync(join(moduleHome, "data")), false, "the module's data dir is untouched");
      const link = join(initHome, ".agents", "skills", "project-notebook");
      assert.ok(realpathSync(link).startsWith(realpathSync(join(initHome, ".local", "share"))), "the skill payload lives under the init home's XDG data dir");
      assert.ok(ctx.notebookStateRoot!.startsWith(join(initHome, ".local", "state")), "the state root is derived from the init home");
      assert.equal(ctx.notebookObservation?.skill_installed, true);
      assert.equal(ctx.notebookObservation?.hooks_projected, true);
    }
    {
      // Same home: the module's explicit XDG/settings overrides are honoured.
      const sameHome = join(workspace, "same-home");
      const data = join(workspace, "explicit-data");
      const settings = join(workspace, "explicit-settings", "settings.json");
      mkdirSync(sameHome, { recursive: true });
      const f = fixture("local-same-home", { moduleEnv: { HOME: sameHome, XDG_DATA_HOME: data, XDG_STATE_HOME: join(workspace, "explicit-state"), PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS: settings } });
      const recipe = new NotebookRecipe(f.module);
      const plan = initPlan(f);
      const np = planNotebookForProjectInit(plan, "create");
      const ctx = lifecycle(f, sameHome);
      const result = await recipe.applyLocal(ctx, plan, np);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.ok(existsSync(settings), "an explicit settings path is honoured for the module's own home");
      assert.equal(existsSync(join(sameHome, ".claude", "settings.json")), false);
      assert.ok(realpathSync(join(sameHome, ".agents", "skills", "project-notebook")).startsWith(realpathSync(data)), "an explicit XDG data dir is honoured");
      assert.equal(ctx.notebookStateRoot, notebookStateRoot({ HOME: sameHome, XDG_STATE_HOME: join(workspace, "explicit-state") }));
    }
  }

  console.log("pjan-159 notebook coverage regressions: ok");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
