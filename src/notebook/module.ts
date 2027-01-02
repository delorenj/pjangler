import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { projectRegistryPath, resolvePjanglerRoot, type ProjectRegistry } from "../project/index";
import type { RegistryStore } from "../project/RegistryStore";
import {
  hasNotebookDeclaration,
  loadEffectiveNotebookConfig,
  notebookDisplayName,
  persistProjectNotebookDeclaration,
  persistNotebookDisplayName,
  persistProjectNotebookBinding,
  requireRemoteNotebookConfig,
  resolveEffectiveNotebookConfig,
  resolveNotebookProject,
  resolveNotebookProjectBySlug,
  type ResolvedNotebookProjectV1,
} from "./config";
import { OpenNotebookClient } from "./open-notebook-client";
import {
  canonicalJson,
  noteDetail,
  noteSummary,
  parseNoteEnvelope,
  searchNotesLocally,
  sha256Hex,
  userNoteLogicalId,
  withNoteEnvelope,
} from "./notes";
import { journalNoteOperationId, type JournalPeriod } from "./journal-key";
import { compileOverviewArtifact, compileOverviewDescriptor, overviewDescriptorDrift, renderOverviewContent } from "./overview";
import { adoptedNotebookDescription, projectNotebookMarker, reconcileManagedNote, reconcileProjectNotebook } from "./reconcile";
import {
  commitReconciledRemoteMutation,
  findActiveRemoteMutation,
  listRemoteMutationJournals,
  mutationInputDigest,
  remoteMutationJournalPath,
  type RemoteMutationJournalV1,
} from "./remote-mutation-journal";
import { captureAdmissionSummary, notebookStateRoot, publicCaptureAdmissionSummary } from "./state";
import { authorizeCaptureRetry, listCaptureReceipts, pruneNotebookState, receiptSummary } from "./state";
import { validateCommittedGitRef } from "./git-evidence";
import { prepareNotebookObservation } from "./observation";
import { createNotebookChecks } from "./checks";
import { homedir } from "node:os";
import { assertOperationActive, currentOperation, rethrowOperationStopped } from "../lifecycle/operation";
import { installProjectNotebookIntegration, installProjectNotebookIntegrationAsync, repairProjectNotebookSkillProjection, type ProjectNotebookHostBlockV1, type ProjectNotebookSkillRepairV1 } from "./hooks";
import { reconcileNotebookEntropy, type EntropyReconciliationResultV1 } from "./entropy";
import {
  NOTEBOOK_POLICY_VERSION,
  NOTEBOOK_SCHEMA_VERSION,
  NotebookError,
  type CaptureAdmissionSummaryV1,
  type EffectiveNotebookConfigV1,
  type NoteDetailV1,
  type NoteSummaryV1,
  type NotebookFindingV1,
  type NotebookHealth,
  type OpenNotebookNotebookV1,
  type OpenNotebookNoteV1,
  type OpenNotebookSourceV1,
  type PjanglerNoteEnvelopeV1,
  type ProjectNotebookBindingV1,
} from "./types";

const NOTEBOOK_ID = /^notebook:[A-Za-z0-9_-]{1,128}$/u;
/** The most listNotebooks accepts; one longer description would break it for every project. */
const NOTEBOOK_DESCRIPTION_MAX_CHARS = 16_384;

export interface NotebookModuleOptions {
  registryPath?: string;
  stateRoot?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  clientFactory?: (config: EffectiveNotebookConfigV1) => OpenNotebookClient;
  registryStore?: Pick<RegistryStore, "save">;
}

interface ModuleContext {
  resolved: ResolvedNotebookProjectV1;
  config: EffectiveNotebookConfigV1;
  client?: OpenNotebookClient;
}

interface PageCursorV1 {
  schema_version: 1;
  notebook_id: string;
  updated_at: string;
  id: string;
}

function decodeCursor(cursor: string): PageCursorV1 {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    const item = value as Partial<PageCursorV1>;
    if (item.schema_version !== 1 || !item.notebook_id || typeof item.updated_at !== "string" || typeof item.id !== "string") throw new Error("shape");
    return item as PageCursorV1;
  } catch {
    throw new NotebookError("INVALID_INPUT", "Malformed or incompatible notebook cursor");
  }
}

function encodeCursor(value: PageCursorV1): string {
  return Buffer.from(canonicalJson(value), "utf8").toString("base64url");
}

function sortedNotes(notes: readonly OpenNotebookNoteV1[]): OpenNotebookNoteV1[] {
  const timestamp = (value: string | null): number => {
    const parsed = Date.parse(value ?? "");
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  return [...notes].sort((a, b) =>
    timestamp(b.updated_at) - timestamp(a.updated_at)
    || a.id.localeCompare(b.id, "en"));
}

function bindingNotebook(config: EffectiveNotebookConfigV1): { notebookId: string; overviewId?: string } {
  if (config.binding.state !== "linked" || !config.binding.notebook_id) throw new NotebookError("NOT_CONFIGURED", "Project Notebook binding is not linked");
  return { notebookId: config.binding.notebook_id, overviewId: config.binding.overview_note_id };
}

function ensureText(value: string, label: string, maxBytes: number): string {
  if (!value.trim()) throw new NotebookError("INVALID_INPUT", `${label} must not be empty`);
  if (Buffer.byteLength(value, "utf8") > maxBytes) throw new NotebookError("INVALID_INPUT", `${label} exceeds the configured ceiling`);
  return value;
}

function ensureTitle(value: string, label = "Note title"): string {
  ensureText(value, label, 4_096);
  if (/[\u0000-\u001f\u007f]/u.test(value)) throw new NotebookError("INVALID_INPUT", `${label} must not contain control characters`);
  return value;
}

function ensureFinalNoteContent(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") > maxBytes) throw new NotebookError("INVALID_INPUT", "Final managed note content including its ownership envelope exceeds the configured ceiling");
  return value;
}

function getScoped(notes: readonly OpenNotebookNoteV1[], noteId: string): OpenNotebookNoteV1 {
  const note = notes.find((item) => item.id === noteId);
  if (!note) throw new NotebookError("NOT_FOUND", `Note is not a proven member of this project notebook: ${noteId}`);
  return note;
}

export class NotebookModule {
  readonly registryPath: string;
  readonly stateRoot: string;
  readonly environment: NodeJS.ProcessEnv;
  private readonly fetch?: typeof globalThis.fetch;
  private readonly clientFactory?: (config: EffectiveNotebookConfigV1) => OpenNotebookClient;
  private readonly registryStore?: Pick<RegistryStore, "save">;
  private readonly journalUpserts = new Map<string, Promise<unknown>>();

  constructor(options: NotebookModuleOptions = {}) {
    this.registryPath = options.registryPath ?? projectRegistryPath(options.env);
    this.stateRoot = options.stateRoot ?? notebookStateRoot(options.env);
    this.environment = options.env ?? process.env;
    this.fetch = options.fetch;
    this.clientFactory = options.clientFactory;
    this.registryStore = options.registryStore;
  }

  async installIntegrationAsync(env: NodeJS.ProcessEnv = this.environment): Promise<{ changedFiles: string[]; blocked?: ProjectNotebookHostBlockV1 }> {
    const installed = currentOperation() ? await installProjectNotebookIntegrationAsync({ env }) : installProjectNotebookIntegration({ env });
    const home = env.HOME!;
    return {
      changedFiles: [
        ...(installed.skill.installed ? [installed.skill.path] : []),
        ...(installed.hooksChanged ? [resolve(env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? `${home}/.claude/settings.json`)] : []),
      ],
      ...(installed.blocked ? { blocked: installed.blocked } : {}),
    };
  }

  installIntegration(env: NodeJS.ProcessEnv = this.environment): { changedFiles: string[]; blocked?: ProjectNotebookHostBlockV1 } {
    const installed = installProjectNotebookIntegration({ env });
    const home = env.HOME!;
    return {
      changedFiles: [
        ...(installed.skill.installed ? [installed.skill.path] : []),
        ...(installed.hooksChanged ? [resolve(env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? `${home}/.claude/settings.json`)] : []),
      ],
      ...(installed.blocked ? { blocked: installed.blocked } : {}),
    };
  }

  /** PJAN-82: reconcile a drifted canonical Skillex projection from the pinned export. */
  repairSkillProjection(apply: boolean, env: NodeJS.ProcessEnv = this.environment): ProjectNotebookSkillRepairV1 {
    return repairProjectNotebookSkillProjection({ env, apply });
  }

  repairBindingProjection(repo = process.cwd()): string[] {
    const ctx = this.context(repo, false);
    return persistProjectNotebookBinding(ctx.resolved, ctx.config.binding);
  }

  async declareNotebook(repo = process.cwd()): Promise<string[]> {
    const resolved = resolveNotebookProject(repo, this.registryPath);
    const changed = persistProjectNotebookDeclaration(resolved);
    await this.persistRegistryAdapter(resolved.registry);
    return changed;
  }

  clientForConfig(config: EffectiveNotebookConfigV1, deadlineMonotonicMs?: number): OpenNotebookClient {
    requireRemoteNotebookConfig(config);
    return this.clientFactory?.(config) ?? new OpenNotebookClient(config, { fetch: this.fetch, env: this.environment, deadlineMonotonicMs });
  }

  context(repo = process.cwd(), remote = false): ModuleContext {
    const resolved = resolveNotebookProject(repo, this.registryPath);
    const config = resolveEffectiveNotebookConfig(resolved);
    if (!remote) return { resolved, config };
    requireRemoteNotebookConfig(config);
    const client = this.clientForConfig(config);
    return { resolved, config, client };
  }

  contextBySlug(projectSlug: string, remote = false): ModuleContext {
    const registry = resolveNotebookProjectBySlug(projectSlug, this.registryPath);
    const config = resolveEffectiveNotebookConfig(registry);
    if (!remote) return { resolved: registry, config };
    requireRemoteNotebookConfig(config);
    const client = this.clientForConfig(config);
    return { resolved: registry, config, client };
  }

  async status(repo = process.cwd(), localOnly = false): Promise<{
    config: EffectiveNotebookConfigV1;
    health: NotebookHealth;
    data: {
      policy: EffectiveNotebookConfigV1["policy"];
      configuration_provenance: EffectiveNotebookConfigV1["configuration_provenance"];
      remote_check: "pass" | "fail" | "skip";
      unresolved_receipt_count: number | null;
      unresolved_receipt_bytes: number | null;
      receipt_caps: { max_count: number; max_bytes: number };
      capture_admission: CaptureAdmissionSummaryV1;
      findings: NotebookFindingV1[];
    };
  }> {
    const audited = await this.audit(repo, localOnly);
    const admission = audited.data.capture_admission;
    const findings = audited.data.rules.filter((rule) => rule.status === "fail" || rule.status === "warn");
    return {
      config: audited.config,
      health: audited.health,
      data: {
        policy: audited.config.policy,
        configuration_provenance: audited.config.configuration_provenance,
        remote_check: audited.data.remote_check,
        unresolved_receipt_count: admission.unresolved_count,
        unresolved_receipt_bytes: admission.unresolved_bytes,
        receipt_caps: admission.receipt_caps,
        capture_admission: admission,
        findings,
      },
    };
  }

  async create(repo = process.cwd(), live = false): Promise<{ config: EffectiveNotebookConfigV1; health: NotebookHealth; data: { created: boolean; adopted: boolean; notebook_id: string; overview_note_id: string }; changedFiles: string[] }> {
    if (!live) throw new NotebookError("INVALID_INPUT", "notebook create requires --live");
    const ctx = this.context(repo, true);
    const provisioned = await this.provisionResolved(ctx.resolved, ctx.config);
    assertOperationActive();
    const changedFiles = persistProjectNotebookBinding(ctx.resolved, provisioned.binding);
    await this.persistRegistryAdapter(ctx.resolved.registry);
    assertOperationActive();
    for (const journal of provisioned.journals) commitReconciledRemoteMutation(this.stateRoot, journal);
    await this.reconcileOverview(repo);
    const config = loadEffectiveNotebookConfig(repo, this.registryPath);
    return { config, health: "healthy", data: provisioned.data, changedFiles };
  }

  /**
   * Adopt an Open Notebook that already exists. Every refusal happens before the
   * first remote write, so a refused bind changes nothing anywhere.
   */
  async bind(selected: ResolvedNotebookProjectV1, notebookId: string): Promise<{ config: EffectiveNotebookConfigV1; health: NotebookHealth; data: { changed: boolean; notebook_id: string; overview_note_id: string } }> {
    if (!NOTEBOOK_ID.test(notebookId)) {
      throw new NotebookError("INVALID_INPUT", "A notebook ID looks like notebook:0a1b2c3d4e5f6g7h8i9j. In a notebook's web address the colon is written %3A; type it as a colon");
    }
    const slug = selected.project.slug;
    const declared = hasNotebookDeclaration(selected);
    const stored = resolveEffectiveNotebookConfig(selected);
    if (declared && (stored.binding.state === "disabled" || !stored.policy.enabled)) {
      throw new NotebookError("NOT_CONFIGURED", `Project ${slug} has its notebook turned off in .project.json. Turn it on there before binding`);
    }
    const config: EffectiveNotebookConfigV1 = declared ? stored : { ...stored, policy: { ...stored.policy, enabled: true }, binding: { state: "planned" } };
    requireRemoteNotebookConfig(config);
    const bound = config.binding.notebook_id ?? selected.project.notebook?.notebook_id;
    if (bound && bound !== notebookId) {
      throw new NotebookError("CONFLICT", `Project ${slug} is already bound to ${bound}. Bind does not replace an existing binding`);
    }
    const holder = Object.values(selected.registry.projects).find((project) => project.slug !== slug && project.notebook?.notebook_id === notebookId);
    if (holder) throw new NotebookError("CROSS_PROJECT", `Notebook ${notebookId} is already bound to project ${holder.slug}`);

    const client = this.clientForConfig(config);
    const notebooks = await client.listNotebooks();
    const notebook = notebooks.find((item) => item.id === notebookId);
    if (!notebook) throw new NotebookError("NOT_FOUND", `Open Notebook has no notebook ${notebookId}`);
    if (notebook.archived === true) throw new NotebookError("CONFLICT", `Notebook ${notebookId} is archived. Restore it in Open Notebook before binding`);
    const marker = projectNotebookMarker(slug);
    const firstLine = (item: OpenNotebookNotebookV1): string => item.description?.split(/\r?\n/u)[0] ?? "";
    const markerPrefix = projectNotebookMarker("");
    if (firstLine(notebook).startsWith(markerPrefix) && firstLine(notebook) !== marker) {
      throw new NotebookError("CROSS_PROJECT", `Notebook ${notebookId} belongs to project ${firstLine(notebook).slice(markerPrefix.length)}, named on the first line of its description`);
    }
    const rival = notebooks.find((item) => item.id !== notebookId && firstLine(item) === marker);
    if (rival) throw new NotebookError("CONFLICT", `Project ${slug} already owns notebook ${rival.id}. Remove the ${marker} line from its description to release it, then bind again`);
    const unfinished = listRemoteMutationJournals(this.stateRoot, slug).find((item) => item.kind === "notebook.create" && item.state === "reconciled" && !(item.candidate_ids.length === 1 && item.candidate_ids[0] === notebookId));
    if (unfinished) throw new NotebookError("CONFLICT", `Project ${slug} has an unfinished notebook creation for ${unfinished.candidate_ids.join(", ") || "an unknown notebook"}. Finish it with pjangler notebook create --live first`);
    const description = adoptedNotebookDescription(slug, notebook.description);
    if (description.length > NOTEBOOK_DESCRIPTION_MAX_CHARS) {
      throw new NotebookError("CONFLICT", `Notebook ${notebookId} has a description too long to add the project line to. Shorten it by ${description.length - NOTEBOOK_DESCRIPTION_MAX_CHARS} characters, then bind again`);
    }

    // The notebook keeps its own name unless the manifest already declares one.
    const declaredName = selected.manifest?.notebook?.display_name !== undefined;
    const keepName = !declaredName && notebook.name.trim() !== notebookDisplayName(selected);
    const target: ResolvedNotebookProjectV1 = keepName
      ? { ...selected, manifest: { ...(selected.manifest ?? {}), notebook: { ...selected.manifest?.notebook, display_name: notebook.name } } as ResolvedNotebookProjectV1["manifest"] }
      : selected;
    const name = notebookDisplayName(target);
    const tagged = description !== notebook.description || name !== notebook.name;
    if (tagged) await client.updateNotebook(notebookId, { name, description, archived: false });
    const provisioned = await this.provisionResolved(target, config);
    if (provisioned.data.notebook_id !== notebookId) throw new NotebookError("DRIFT_DETECTED", `Open Notebook answered with ${provisioned.data.notebook_id} instead of ${notebookId}`);
    const changedFiles = persistProjectNotebookBinding(selected, provisioned.binding, declared ? undefined : {
      enabled: true,
      session_start_enabled: false,
      session_capture_enabled: false,
    });
    if (keepName) changedFiles.push(...persistNotebookDisplayName(selected, name));
    await this.persistRegistryAdapter(selected.registry);
    for (const journal of provisioned.journals) commitReconciledRemoteMutation(this.stateRoot, journal);
    // The Overview quotes .project.json, which now holds the binding.
    const overview = await this.reconcileOverview(selected.project.repo_path);
    const status = await this.status(selected.project.repo_path);
    return {
      config: status.config,
      health: status.health,
      data: { changed: tagged || provisioned.data.created || provisioned.overview_updated || overview.data.updated || changedFiles.length > 0, notebook_id: notebookId, overview_note_id: provisioned.data.overview_note_id },
    };
  }

  private async persistRegistryAdapter(registry: ProjectRegistry): Promise<void> {
    // Explicit adapters remain injectable for isolated callers. Production
    // persistence already goes through saveProjectRegistry after the manifest.
    if (!this.registryStore) return;
    try {
      await this.registryStore.save(registry);
    } catch (error) {
      rethrowOperationStopped(error);
      throw new NotebookError("SERVICE_UNAVAILABLE", "Project registry indexing failed after the canonical manifest was durably preserved", true, {}, { cause: error });
    }
  }

  async provisionResolved(resolved: ResolvedNotebookProjectV1, config = resolveEffectiveNotebookConfig(resolved)): Promise<{
    binding: ProjectNotebookBindingV1;
    data: { created: boolean; adopted: boolean; notebook_id: string; overview_note_id: string };
    overview_updated: boolean;
    journals: RemoteMutationJournalV1[];
  }> {
    requireRemoteNotebookConfig(config);
    const client = this.clientForConfig(config);
    const reconciled = await reconcileProjectNotebook({
      stateRoot: this.stateRoot,
      projectSlug: config.project_slug,
      name: notebookDisplayName(resolved),
      description: resolved.project.description,
      client,
    });
    assertOperationActive();
    const compiledOverview = await compileOverviewArtifact({ config, projectName: resolved.project.name, purpose: resolved.project.description });
    assertOperationActive();
    const overviewContent = renderOverviewContent({ config, descriptor: compiledOverview.descriptor, referenceContents: compiledOverview.reference_contents });
    const overview = await reconcileManagedNote({
      stateRoot: this.stateRoot,
      projectSlug: config.project_slug,
      notebookId: reconciled.notebook.id,
      logicalId: `overview:v1:${config.project_slug}`,
      title: "Project Overview",
      content: overviewContent,
      client,
    });
    assertOperationActive();
    const binding: ProjectNotebookBindingV1 = {
      ...config.binding,
      state: "linked",
      notebook_id: reconciled.notebook.id,
      notebook_name: reconciled.notebook.name,
      overview_note_id: overview.note.id,
      blocked_reason: undefined,
    };
    return {
      binding,
      data: {
        created: reconciled.created || overview.created,
        adopted: reconciled.adopted || overview.adopted,
        notebook_id: reconciled.notebook.id,
        overview_note_id: overview.note.id,
      },
      overview_updated: overview.updated,
      journals: [reconciled.journal, overview.journal],
    };
  }

  private async scoped(repo: string, deadlineMonotonicMs?: number): Promise<{ ctx: ModuleContext & { client: OpenNotebookClient }; notes: OpenNotebookNoteV1[]; notebookId: string }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config, deadlineMonotonicMs) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const notes = await ctx.client.listNotes(notebookId);
    return { ctx, notes, notebookId };
  }

  async listNotes(repo = process.cwd(), limit = 50, cursor?: string): Promise<{ config: EffectiveNotebookConfigV1; data: { items: NoteSummaryV1[]; next_cursor: string | null } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > ctx.config.limits.list_max_items) throw new NotebookError("INVALID_INPUT", "Note list limit is outside configured bounds");
    const headers = typeof ctx.client.listNoteHeaders === "function"
      ? await ctx.client.listNoteHeaders(notebookId)
      : await ctx.client.listNotes(notebookId);
    const ordered = sortedNotes(headers as unknown as OpenNotebookNoteV1[]);
    let start = 0;
    if (cursor) {
      const decoded = decodeCursor(cursor);
      if (decoded.notebook_id !== notebookId) throw new NotebookError("INVALID_INPUT", "Notebook cursor belongs to a different binding");
      const index = ordered.findIndex((item) => item.id === decoded.id && (item.updated_at ?? "") === decoded.updated_at);
      if (index < 0) throw new NotebookError("INVALID_INPUT", "Notebook cursor is stale or invalid");
      start = index + 1;
    }
    const pageHeaders = ordered.slice(start, start + limit);
    const pageNotes = typeof ctx.client.hydrateNotes === "function"
      ? await ctx.client.hydrateNotes(pageHeaders as any)
      : pageHeaders as unknown as OpenNotebookNoteV1[];
    const last = pageHeaders.at(-1);
    const nextCursor = start + pageHeaders.length < ordered.length && last
      ? encodeCursor({ schema_version: 1, notebook_id: notebookId, updated_at: last.updated_at ?? "", id: last.id })
      : null;
    return { config: ctx.config, data: { items: pageNotes.map((item) => noteSummary(item, ctx.config.limits.excerpt_max_chars)), next_cursor: nextCursor } };
  }

  async addNote(repo: string, title: string, text: string): Promise<{ config: EffectiveNotebookConfigV1; data: { note: NoteDetailV1 } }> {
    const ctx = this.context(repo, true) as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    ensureTitle(title);
    ensureText(text, "Note text", ctx.config.limits.note_max_bytes);
    const operationDigest = mutationInputDigest({ kind: "user-note", notebook_id: notebookId, title, text });
    const active = findActiveRemoteMutation(this.stateRoot, ctx.config.project_slug, "note.create", operationDigest);
    if (active && active.logical_marker !== userNoteLogicalId(active.operation_id)) {
      throw new NotebookError("CONFLICT", "Active user-note mutation journal has an invalid operation-bound logical identity");
    }
    const operationId = active?.operation_id ?? randomUUID();
    const logicalId = userNoteLogicalId(operationId);
    const envelope: PjanglerNoteEnvelopeV1 = {
      schema_version: NOTEBOOK_SCHEMA_VERSION,
      project_slug: ctx.config.project_slug,
      kind: "user-note",
      logical_id: logicalId,
      policy_version: NOTEBOOK_POLICY_VERSION,
    };
    const content = ensureFinalNoteContent(withNoteEnvelope(envelope, text), ctx.config.limits.note_max_bytes);
    const result = await reconcileManagedNote({ stateRoot: this.stateRoot, projectSlug: ctx.config.project_slug, notebookId, logicalId, title, content, client: ctx.client, inputDigest: operationDigest, operationId });
    commitReconciledRemoteMutation(this.stateRoot, result.journal);
    return { config: ctx.config, data: { note: noteDetail(result.note, ctx.config.limits.note_max_bytes) } };
  }

  /** Stable, scoped note write for the Infra Dev Journal pipeline. */
  async upsertInfraJournalNote(period: JournalPeriod, periodKey: string, title: string, text: string): Promise<{
    note_id: string;
    content_sha256: string;
    created: boolean;
    updated: boolean;
  }> {
    const operationId = journalNoteOperationId(period, periodKey);
    const key = `${period}:${periodKey}`;
    const previous = this.journalUpserts.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(async () => {
      const ctx = this.contextBySlug("infra", true) as ModuleContext & { client: OpenNotebookClient };
      const { notebookId } = bindingNotebook(ctx.config);
      ensureTitle(title);
      ensureText(text, "Note content", ctx.config.limits.note_max_bytes);
      const contentHash = sha256Hex(text);
      const logicalId = userNoteLogicalId(operationId);
      const content = ensureFinalNoteContent(withNoteEnvelope({
        schema_version: NOTEBOOK_SCHEMA_VERSION,
        project_slug: "infra",
        kind: "user-note",
        logical_id: logicalId,
        content_sha256: contentHash,
        policy_version: NOTEBOOK_POLICY_VERSION,
      }, text), ctx.config.limits.note_max_bytes);
      const existing = (await ctx.client.listNotes(notebookId)).find((note) => {
        const envelope = parseNoteEnvelope(note.content)?.envelope;
        return envelope?.project_slug === "infra" && envelope.logical_id === logicalId;
      });
      const result = await reconcileManagedNote({
        stateRoot: this.stateRoot,
        projectSlug: "infra",
        notebookId,
        logicalId,
        title,
        content,
        client: ctx.client,
      });
      commitReconciledRemoteMutation(this.stateRoot, result.journal);
      return {
        note_id: result.note.id,
        content_sha256: contentHash,
        created: result.created,
        updated: Boolean(existing && (existing.title !== title || existing.content !== content)),
      };
    });
    this.journalUpserts.set(key, current);
    try { return await current; }
    finally { if (this.journalUpserts.get(key) === current) this.journalUpserts.delete(key); }
  }

  async getNote(repo: string, noteId: string): Promise<{ config: EffectiveNotebookConfigV1; data: { note: NoteDetailV1 } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const note = typeof ctx.client.getOwnedNote === "function"
      ? await ctx.client.getOwnedNote(notebookId, noteId)
      : getScoped(await ctx.client.listNotes(notebookId), noteId);
    return { config: ctx.config, data: { note: noteDetail(note, ctx.config.limits.note_max_bytes) } };
  }

  async updateNote(repo: string, noteId: string, input: { title?: string; text: string }): Promise<{ config: EffectiveNotebookConfigV1; data: { note: NoteDetailV1 } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const current = typeof ctx.client.getOwnedNote === "function"
      ? await ctx.client.getOwnedNote(notebookId, noteId)
      : getScoped(await ctx.client.listNotes(notebookId), noteId);
    const parsed = parseNoteEnvelope(current.content);
    if (parsed?.envelope.project_slug !== undefined && parsed.envelope.project_slug !== ctx.config.project_slug) throw new NotebookError("CROSS_PROJECT", "Managed note envelope belongs to a different project");
    if (parsed?.envelope.kind === "overview") throw new NotebookError("CONFLICT", "Use pj notebook overview --set-file to update the stable Overview note");
    if (parsed && parsed.envelope.kind !== "user-note") throw new NotebookError("CONFLICT", "Derived document and session-capture notes must be regenerated from their evidence boundary");
    ensureText(input.text, "Note text", ctx.config.limits.note_max_bytes);
    if (input.title !== undefined) ensureTitle(input.title);
    const content = ensureFinalNoteContent(parsed ? withNoteEnvelope(parsed.envelope, input.text) : input.text, ctx.config.limits.note_max_bytes);
    const updated = await ctx.client.updateOwnedNote(notebookId, noteId, { ...(input.title ? { title: input.title } : {}), content });
    return { config: ctx.config, data: { note: noteDetail(updated, ctx.config.limits.note_max_bytes) } };
  }

  async deleteNote(repo: string, noteId: string, confirmed: boolean): Promise<{ config: EffectiveNotebookConfigV1; data: { deleted_id: string } }> {
    if (!confirmed) throw new NotebookError("INVALID_INPUT", "Note deletion requires confirmation or --yes");
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const note = typeof ctx.client.getOwnedNote === "function"
      ? await ctx.client.getOwnedNote(notebookId, noteId)
      : getScoped(await ctx.client.listNotes(notebookId), noteId);
    const parsed = parseNoteEnvelope(note.content);
    if (parsed && parsed.envelope.project_slug !== ctx.config.project_slug) throw new NotebookError("CROSS_PROJECT", "Managed note envelope belongs to a different project");
    if (noteId === ctx.config.binding.overview_note_id || parsed?.envelope.kind === "overview") throw new NotebookError("CONFLICT", "The stable Project Overview note cannot be deleted");
    if (typeof ctx.client.deleteOwnedNote === "function") {
      await ctx.client.deleteOwnedNote(notebookId, noteId);
    } else {
      await (ctx.client as any).deleteNote(noteId);
    }
    return { config: ctx.config, data: { deleted_id: noteId } };
  }

  async searchNotes(repo: string, query: string, limit = 20): Promise<{ config: EffectiveNotebookConfigV1; data: ReturnType<typeof searchNotesLocally> }> {
    const { ctx, notes } = await this.scoped(repo);
    if (limit > ctx.config.limits.list_max_items) throw new NotebookError("INVALID_INPUT", "Search limit exceeds the configured ceiling");
    return { config: ctx.config, data: searchNotesLocally(notes, query, limit, ctx.config.limits.excerpt_max_chars) };
  }

  async overview(repo: string, setText?: string, deadlineMonotonicMs?: number): Promise<{ config: EffectiveNotebookConfigV1; data: { note: NoteDetailV1; updated: boolean; drift: Array<{ path: string; reason: string }> } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config, deadlineMonotonicMs) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId, overviewId } = bindingNotebook(ctx.config);
    if (!overviewId) throw new NotebookError("NOT_CONFIGURED", "Overview note ID is not bound");
    const current = typeof ctx.client.getOwnedNote === "function"
      ? await ctx.client.getOwnedNote(notebookId, overviewId)
      : getScoped(await ctx.client.listNotes(notebookId), overviewId);
    const parsed = parseNoteEnvelope(current.content);
    if (!parsed || parsed.envelope.kind !== "overview") throw new NotebookError("DRIFT_DETECTED", "Bound Overview note has no valid Overview envelope");
    if (parsed.envelope.project_slug !== ctx.config.project_slug) throw new NotebookError("CROSS_PROJECT", "Bound Overview envelope belongs to a different project");
    if (parsed.envelope.logical_id !== `overview:v1:${ctx.config.project_slug}`) throw new NotebookError("DRIFT_DETECTED", "Bound Overview logical identity does not match this project");
    const descriptor = await compileOverviewDescriptor({ config: ctx.config, projectName: ctx.resolved.project.name, purpose: ctx.resolved.project.description });
    const drift = overviewDescriptorDrift(parsed.envelope.overview_descriptor, descriptor);
    if (setText === undefined) return { config: ctx.config, data: { note: noteDetail(current, ctx.config.limits.note_max_bytes), updated: false, drift } };
    ensureText(setText, "Overview text", ctx.config.limits.note_max_bytes);
    const envelope: PjanglerNoteEnvelopeV1 = { ...parsed.envelope, overview_descriptor: descriptor, policy_version: NOTEBOOK_POLICY_VERSION };
    const content = ensureFinalNoteContent(withNoteEnvelope(envelope, setText), ctx.config.limits.note_max_bytes);
    const updated = await ctx.client.updateOwnedNote(notebookId, overviewId, { content });
    return { config: ctx.config, data: { note: noteDetail(updated, ctx.config.limits.note_max_bytes), updated: true, drift: [] } };
  }

  async reconcileOverview(repo = process.cwd()): Promise<{ config: EffectiveNotebookConfigV1; data: { note: NoteDetailV1; updated: boolean } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId, overviewId } = bindingNotebook(ctx.config);
    if (!overviewId) throw new NotebookError("NOT_CONFIGURED", "Overview note ID is not bound");
    const current = typeof ctx.client.getOwnedNote === "function"
      ? await ctx.client.getOwnedNote(notebookId, overviewId)
      : getScoped(await ctx.client.listNotes(notebookId), overviewId);
    const parsed = parseNoteEnvelope(current.content);
    if (!parsed || parsed.envelope.kind !== "overview") throw new NotebookError("DRIFT_DETECTED", "Bound Overview note has no valid Overview envelope");
    if (parsed.envelope.project_slug !== ctx.config.project_slug) throw new NotebookError("CROSS_PROJECT", "Bound Overview envelope belongs to a different project");
    const compiledOverview = await compileOverviewArtifact({ config: ctx.config, projectName: ctx.resolved.project.name, purpose: ctx.resolved.project.description });
    const content = renderOverviewContent({ config: ctx.config, descriptor: compiledOverview.descriptor, referenceContents: compiledOverview.reference_contents });
    if (content === current.content) {
      return { config: ctx.config, data: { note: noteDetail(current, ctx.config.limits.note_max_bytes), updated: false } };
    }
    const updated = await ctx.client.updateOwnedNote(notebookId, overviewId, { content });
    return { config: ctx.config, data: { note: noteDetail(updated, ctx.config.limits.note_max_bytes), updated: true } };
  }

  async sync(repo = process.cwd(), options: { syncSources?: boolean } = {}): Promise<{ config: EffectiveNotebookConfigV1; data: EntropyReconciliationResultV1 }> {
    const local = this.context(repo, true);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const result = await reconcileNotebookEntropy({
      module: this,
      projectSlug: ctx.config.project_slug,
      repoPath: ctx.config.repo_path,
      client: ctx.client,
      notebookId,
      config: ctx.config,
      syncSourcesFlag: options.syncSources ?? true,
    });
    return { config: ctx.config, data: result };
  }

  async listSources(repo = process.cwd()): Promise<{ config: EffectiveNotebookConfigV1; data: { items: OpenNotebookSourceV1[] } }> {
    const local = this.context(repo, false);
    requireRemoteNotebookConfig(local.config);
    const ctx = { ...local, client: this.clientForConfig(local.config) } as ModuleContext & { client: OpenNotebookClient };
    const { notebookId } = bindingNotebook(ctx.config);
    const items = await ctx.client.listSources(notebookId);
    return { config: ctx.config, data: { items } };
  }

  async audit(repo = process.cwd(), localOnly = false): Promise<{ config: EffectiveNotebookConfigV1; health: NotebookHealth; data: { rules: NotebookFindingV1[]; audited_at: string; remote_check: "pass" | "fail" | "skip"; capture_admission: CaptureAdmissionSummaryV1 } }> {
    const local = this.context(repo, false);
    const observed = await prepareNotebookObservation(this, repo, localOnly);
    const checks = createNotebookChecks();
    const lifecycle = {
      targetDir: local.config.repo_path,
      repoRoot: local.config.repo_path,
      pjanglerRoot: resolvePjanglerRoot(),
      homeDir: this.environment.HOME || homedir(),
      notebookStateRoot: this.stateRoot,
      notebookRegistryDeclared: Boolean(local.resolved.project.notebook && typeof local.resolved.project.notebook === "object"),
      notebookFocusedAudit: true,
      dryRun: true,
      force: false,
      notebookObservation: Object.freeze(observed),
      notebookPlan: Object.freeze({
        schema_version: 1 as const,
        project_slug: local.config.project_slug,
        repo_path: local.config.repo_path,
        mode: "sync" as const,
        config: local.config,
        remote_effect: "none" as const,
        reason: "focused notebook audit",
      }),
    };
    const rules = await Promise.all(checks.map((check) => check.audit(lifecycle)));
    const admission = publicCaptureAdmissionSummary(captureAdmissionSummary(this.stateRoot, local.config.project_slug, local.config.limits));
    return {
      config: local.config,
      health: observed.health,
      data: { rules, audited_at: new Date().toISOString(), remote_check: observed.remote_check, capture_admission: admission },
    };
  }

  pruneCaptureState(repo = process.cwd()): string[] {
    const ctx = this.context(repo, false);
    return pruneNotebookState(this.stateRoot, ctx.config.project_slug, ctx.config.limits);
  }

  recoverCaptureJournals(repo = process.cwd()): string[] {
    const ctx = this.context(repo, false);
    const receipts = listCaptureReceipts(this.stateRoot, ctx.config.project_slug, ctx.config.limits, "succeeded");
    const recovered: string[] = [];
    // Loading capture here avoids a module initialization cycle while keeping
    // migration a local, receipt-proofed operation with no remote calls.
    for (const receipt of receipts) {
      const ownership = new Map(receipt.note_logical_ids.map((logicalId, index) => [logicalId, receipt.remote_note_ids[index]]));
      const bindingId = ctx.config.binding.state === "linked" ? ctx.config.binding.notebook_id : undefined;
      if (!bindingId) continue;
      const journals = listRemoteMutationJournals(this.stateRoot, ctx.config.project_slug);
      for (const journal of journals) {
        if (journal.kind !== "note.create" || journal.session_key !== receipt.session_key || journal.state !== "reconciled"
          || journal.binding_id !== bindingId || journal.candidate_ids.length !== 1
          || ownership.get(journal.logical_marker) !== journal.candidate_ids[0]) continue;
        commitReconciledRemoteMutation(this.stateRoot, journal);
        recovered.push(remoteMutationJournalPath(this.stateRoot, ctx.config.project_slug, journal.operation_id));
      }
    }
    return [...new Set(recovered)].sort();
  }

  captureList(repo = process.cwd(), state?: string): { config: EffectiveNotebookConfigV1; data: { items: ReturnType<typeof receiptSummary>[]; next_cursor: null } } {
    const ctx = this.context(repo, false);
    return { config: ctx.config, data: { items: listCaptureReceipts(this.stateRoot, ctx.config.project_slug, ctx.config.limits, state), next_cursor: null } };
  }

  async captureRetry(repo: string, receiptId: string, baseline?: string): Promise<{ config: EffectiveNotebookConfigV1; data: { receipt: ReturnType<typeof receiptSummary> } }> {
    const ctx = this.context(repo, false);
    const queued = authorizeCaptureRetry({
      root: this.stateRoot,
      projectSlug: ctx.config.project_slug,
      receiptId,
      limits: ctx.config.limits,
      baseline,
      validateBaseline: (gitRef) => validateCommittedGitRef(ctx.config.repo_path, gitRef),
    });
    const { runCaptureWorker } = await import("./capture");
    const completed = await runCaptureWorker(this, ctx.config.project_slug, queued.receipt_id);
    return { config: ctx.config, data: { receipt: receiptSummary(completed.receipt) } };
  }
}
