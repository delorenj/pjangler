// `pj rebind` (PJAN-263): move a project to another Plane board, in one command.
//
// `pj link` binds a project that has no board; `pj rename` changes the key of the
// board it has. Nothing changed WHICH board: `pj link` refuses a second one, and
// `pj init --workspace` used to keep the old board and relabel its workspace.
// Operators cleared the binding by hand and hoped every copy of it followed.
//
// Write order is the design, as in rename. The new board comes first: it is the
// step most likely to be refused, and nothing local may name a board that does
// not exist. Then the repo manifest, then the registry index built from it. What
// reads those two follows: the board's schema and members, the PM's membership,
// the fleet registry that routes tickets to the PM, role.yaml, AGENTS.md and
// Candystore. Every step first asks "is this already true?", so re-running after
// a failure finishes the move; `rebound_from` in the manifest is what lets a
// later run recognise the old board's id in the files that still carry it.
//
// The old board is never touched: its tickets, members and key stay as they are.
// The steps px performs read px's own configuration from this process's
// environment, which is why there is no `env` option here.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import YAML from "yaml";
import { assertOperationActive, rethrowOperationStopped } from "../lifecycle/operation";
import { BOARD_MEMBERSHIPS, enrolEmployeeOnBoard, ensureBoardMembership, type BoardMembershipOutcome } from "../parity/board-enrollment";
import { applyStandardBoardSchema } from "../parity/rules";
import { boardUrl, DEFAULT_PLANE_WORKSPACE } from "./boardUrl";
import {
  applyHermesPlaneFields,
  atomicWrite,
  fetchPlaneBoards,
  hermesAgentsRegistryPath,
  liveKeyIndex,
  readHermesAgentBoards,
  type HermesPlaneEdit,
  type PlaneBoardFacts,
} from "./identity";
import {
  buildTicketProviderBlock,
  getOwnRecordValue,
  isRegistryServiceLocation,
  loadProjectRegistry,
  providerBoardName,
  provisionTicketProviderBoard,
  resolveRegistryLocation,
  saveProjectRegistry,
  validateNoDuplicateProject,
  type ProjectRecord,
  type ProjectRegistry,
  type ProjectTicketProvider,
} from "./index";
import { readManifest, writeManifest } from "./manifestIndex";
import { registryRequest } from "./registryClient";
import {
  projectAgentsMd,
  spliceYamlScalars,
  syncCandystoreProjects,
  type ProjectionOutcome,
  type ProjectionStatus,
  type YamlScalarEdit,
} from "./repoProjections";
import { ticketScope } from "./ticketScope";

/** Plane identifiers are alphanumeric and at most 12 characters. */
const KEY_PATTERN = /^[A-Z0-9]{1,12}$/;

export type RebindErrorCode =
  | "bad_usage"
  | "invalid_key"
  | "unknown_project"
  | "provider_not_plane"
  | "identity_collision"
  | "board_archived"
  | "board_not_found"
  | "provider_unreachable"
  | "registry_unavailable"
  | "manifest_missing"
  | "manifest_invalid";

/** A refusal: raised before any write, carries the machine code. */
export class RebindError extends Error {
  constructor(public readonly code: RebindErrorCode, message: string) {
    super(message);
    this.name = "RebindError";
  }
}

export interface RebindStep {
  step: string;
  status: ProjectionStatus;
  detail: string;
}

export interface BoardRef {
  workspace: string;
  boardId: string;
  identifier: string;
}

export interface RebindResult {
  ok: boolean;
  apply: boolean;
  /** True when every copy of the binding already named this board. */
  noop: boolean;
  /** True when the manifest already named this board, so the run only finished or re-checked what follows it. */
  resumed: boolean;
  project: string;
  /** The binding this run replaces; empty fields when the project had none. */
  before: BoardRef;
  /** `boardId` is empty in a dry run that would create the board. */
  after: BoardRef & { name: string };
  created: boolean;
  registryPath: string;
  steps: RebindStep[];
  warnings: string[];
  changedFiles: string[];
  error?: string;
  code?: string;
}

export interface RebindOptions {
  project: string;
  /** An existing board's UUID. Exactly one of `boardId` and `create`. */
  boardId?: string;
  /** Create the board, or take the one an earlier run created under this name and key. */
  create?: { name: string; identifier: string };
  /** Default: the workspace the project is bound to now. */
  workspace?: string;
  apply?: boolean;
  registryPath?: string;
  now?: Date;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** One `agents/hermes/<role>/role.yaml`, and which board it says it works on. */
interface RoleFile {
  name: string;
  path: string;
  /** `.scripts/.plane-project-id`, and the board id it holds (or ""). */
  idFile: string;
  recordedId: string;
  original: string;
  role: Json;
  boardId: string;
}

const block = (role: Json, key: string): Json => (isRecord(role[key]) ? (role[key] as Json) : {});

function readRoleFiles(repoPath: string): RoleFile[] {
  const dir = join(repoPath, "agents", "hermes");
  if (!existsSync(dir)) return [];
  const roles: RoleFile[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name, "role.yaml");
    if (!entry.isDirectory() || !existsSync(path)) continue;
    const original = readFileSync(path, "utf8");
    let role: unknown;
    try { role = YAML.parse(original); } catch { throw new Error(`${path}: YAML is invalid`); }
    if (!isRecord(role)) continue;
    const idFile = join(dir, entry.name, ".scripts", ".plane-project-id");
    const recordedId = existsSync(idFile) ? readFileSync(idFile, "utf8").trim() : "";
    roles.push({
      name: text(role.agent_id) || entry.name,
      path,
      idFile,
      recordedId,
      original,
      role,
      // Many role files give the board's key alone and leave its id to the
      // scaffold's own file beside them.
      boardId: text(block(role, "plane").project_id) || text(block(role, "ticket_provider").board_id) || recordedId,
    });
  }
  return roles;
}

/** Membership results in step terms: px not confirming is a failure the re-run fixes. */
function membershipStep(outcomes: readonly BoardMembershipOutcome[], warnings: string[]): ProjectionOutcome {
  for (const one of outcomes) if (one.notApplicable) warnings.push(one.summary);
  const has = (status: BoardMembershipOutcome["status"]) => outcomes.some((one) => one.status === status);
  return {
    status: has("blocked") ? "failed" : has("applied") ? "done" : has("noop") ? "already" : "skipped",
    detail: [...new Set(outcomes.map((one) => one.summary))].join("; "),
  };
}

/**
 * Bind a project to another Plane board and bring every copy of the binding
 * along. Dry run unless `apply`.
 *
 * Refusals (`RebindError`) are raised before anything is written. Once writes
 * start, failures are reported per step in the result instead of thrown, and
 * `ok` is false.
 */
export async function rebindProject(options: RebindOptions): Promise<RebindResult> {
  const env = process.env;
  const home = homedir();
  const apply = options.apply ?? false;
  const now = (options.now ?? new Date()).toISOString();
  const wantedId = text(options.boardId);
  const create = options.create;
  if (Boolean(wantedId) === Boolean(create)) {
    throw new RebindError("bad_usage", "name the new board: either an existing board's UUID, or --create <name> <KEY>");
  }
  const createName = create ? providerBoardName("plane", text(create.name)) : "";
  const createKey = create ? text(create.identifier).toUpperCase() : "";
  if (create && !createName) throw new RebindError("bad_usage", "--create needs a board name");
  if (create && !KEY_PATTERN.test(createKey)) {
    throw new RebindError("invalid_key", `invalid key ${JSON.stringify(create.identifier)}: a Plane key is 1-12 letters and digits`);
  }

  // ---- the project ---------------------------------------------------------
  const registryPath = resolveRegistryLocation(options.registryPath, env);
  const service = isRegistryServiceLocation(registryPath);
  let registry: ProjectRegistry;
  try {
    registry = loadProjectRegistry(registryPath);
  } catch (error) {
    throw new RebindError("registry_unavailable", message(error));
  }
  const slug = text(options.project).toLowerCase();
  const found = slug ? getOwnRecordValue(registry.projects, slug) : undefined;
  if (!found) throw new RebindError("unknown_project", `Project not found in registry: ${options.project}`);
  const record: ProjectRecord = found;
  const repoPath = record.repo_path;
  const manifestPath = join(repoPath, ".project.json");
  if (!existsSync(manifestPath)) {
    throw new RebindError("manifest_missing", `${manifestPath} is missing; the board binding lives there, so there is nothing to rebind`);
  }
  let manifest: Json;
  try {
    const read = await readManifest(manifestPath);
    if (read.id !== slug) throw new Error(`${manifestPath} belongs to ${read.id}, not ${slug}`);
    manifest = read.manifest;
  } catch (error) {
    throw new RebindError("manifest_invalid", message(error));
  }
  const bound: Json = isRecord(manifest.ticket_provider) ? manifest.ticket_provider : {};
  const type = text(bound.type).toLowerCase();
  // No provider at all is fine: naming a board is the explicit choice pj asks for.
  if (type && type !== "none" && type !== "plane") {
    throw new RebindError("provider_not_plane", `${slug} uses ${type}; pj rebind moves a project between Plane boards only`);
  }
  const workspace = text(options.workspace) || text(bound.workspace) || DEFAULT_PLANE_WORKSPACE;

  // ---- the board: live reads before any write ------------------------------
  const listBoards = () => fetchPlaneBoards(workspace, env, home);
  let boards: Map<string, PlaneBoardFacts>;
  try {
    boards = await listBoards();
  } catch (error) {
    rethrowOperationStopped(error);
    throw new RebindError("provider_unreachable", message(error));
  }
  const live = [...boards.values()];
  const archived = (board: PlaneBoardFacts) =>
    new RebindError("board_archived", `Plane board ${board.id} ("${board.name}", ${board.identifier}) is archived; an archived board answers but is not usable`);
  let target: PlaneBoardFacts | undefined;
  if (create) {
    // The adapter links a board by its name before it creates one, archived
    // boards included, so what it would pick is settled here instead.
    const named = live.filter((board) => same(board.name.trim(), createName));
    target = named.find((board) => !board.archived && same(board.identifier, createKey));
    if (!target) {
      const taken = named[0];
      if (taken?.archived) throw archived(taken);
      if (taken) {
        throw new RebindError("identity_collision", `workspace "${workspace}" already has a board named "${taken.name}", with key ${taken.identifier}; to use it: pj rebind ${slug} ${taken.id} --workspace ${workspace}`);
      }
      const owner = live.find((board) => same(board.identifier, createKey));
      if (owner) {
        throw new RebindError("identity_collision", `board key ${createKey} already belongs to Plane board ${owner.id} ("${owner.name}"${owner.archived ? ", archived" : ""}) in workspace "${workspace}"`);
      }
    }
  } else {
    target = live.find((board) => same(board.id, wantedId));
    if (!target) throw new RebindError("board_not_found", `Plane workspace "${workspace}" has no board ${wantedId}; pass --workspace if it lives in another one`);
    if (target.archived) throw archived(target);
  }

  const KEY = target?.identifier ?? createKey;
  const boardName = target?.name ?? createName;
  let boardId = target?.id ?? "";

  const resumed = Boolean(boardId) && text(bound.board_id) === boardId && same(text(bound.workspace), workspace);
  const reboundFrom: Json = isRecord(manifest.rebound_from) ? manifest.rebound_from : {};
  const source: Json = resumed ? reboundFrom : bound;
  const before: BoardRef = { workspace: text(source.workspace), boardId: text(source.board_id), identifier: text(source.identifier) };
  const indexed = record.ticket_provider;

  /** Every id, and every key, the old binding may still be quoted by. */
  const oldIds = () => [...new Set([before.boardId, text(indexed.board_id), text(reboundFrom.board_id)])].filter((id) => id && id !== boardId);
  const oldKeys = [...new Set([before.identifier, text(indexed.identifier), text(reboundFrom.identifier)])].filter((key) => key && !same(key, KEY));
  const ours = (id: string) => id === boardId || oldIds().includes(id);

  // Several projects may share a board when each declares the label it takes
  // (ticketScope.ts). Those labels describe THIS project's share of the old
  // board: they stay only when the new one is shared too.
  const sharedWith = Object.values(registry.projects).filter((other) =>
    other.slug !== slug && boardId !== "" && text(other.ticket_provider?.board_id) === boardId);
  const scope = ticketScope(bound);
  const dropScope = !resumed && !sharedWith.length && Object.keys(scope).length > 0;

  function nextProvider(current: Json): Json {
    const settled = text(current.type).toLowerCase() === "plane"
      && text(current.board_id) === boardId
      && text(current.workspace) === workspace
      && text(current.identifier) === KEY
      && current.identifier_source === "provider"
      && current.state === "linked";
    if (settled) return current;
    const { scope_label: _label, scope_default: _default, board_url: _url, ...kept } = current;
    return {
      ...kept,
      ...buildTicketProviderBlock({
        type: "plane",
        identifier: KEY,
        identifierSource: "provider",
        identifierFetchedAt: now,
        boardId,
        boardConfirmedAt: now,
        workspace,
      }),
      ...(dropScope ? {} : ticketScope(current)),
    };
  }

  try {
    validateNoDuplicateProject(registry, { ...record, ticket_provider: nextProvider(bound) as unknown as ProjectTicketProvider }, true);
  } catch (error) {
    throw new RebindError("identity_collision",
      `${message(error)}. ` + (sharedWith.length
        ? `${sharedWith.map((other) => other.slug).join(", ")} already use${sharedWith.length === 1 ? "s" : ""} that board; to share it, every project on it needs its own ticket_provider.scope_label in .project.json`
        : "Repair that project's binding first (`pj identity`)"));
  }
  assertOperationActive();

  const warnings: string[] = [];
  let created = false;

  // ---- steps ---------------------------------------------------------------
  const boardStep = async (): Promise<ProjectionOutcome> => {
    if (target) return { status: "already", detail: `Plane board ${target.id} reads ${KEY} ("${boardName}") in ${workspace}` };
    const detail = `create Plane board "${createName}" (${KEY}) in ${workspace}`;
    if (!apply) return { status: "planned", detail };
    const made = await provisionTicketProviderBoard({
      kind: "ticket-provider.create-or-link", enabled: true, live: true, provider: "plane",
      workspace, identifier: KEY, repoPath, boardName: createName, description: record.description ?? "", boardId: "", state: "planned",
    }, env);
    if (!made.ok || !made.boardId) return { status: "failed", detail: made.error ?? (made.logs.join("; ") || "Plane returned no board") };
    // The adapter's answer is a claim. Nothing local names the board until Plane
    // itself lists it under the key that was asked for.
    const back = (await listBoards()).get(made.boardId);
    if (!back || back.archived || !same(back.identifier, KEY)) {
      return { status: "failed", detail: `Plane answered with board ${made.boardId}, which reads ${back ? `${back.identifier}${back.archived ? " (archived)" : ""}` : "(missing)"}, not ${KEY}` };
    }
    boardId = back.id;
    created = made.created ?? true;
    return { status: "done", detail: `created Plane board ${boardId} "${back.name}" (${KEY}) in ${workspace}` };
  };

  const manifestStep = async (): Promise<ProjectionOutcome> => {
    const read = await readManifest(manifestPath);
    const current: Json = isRecord(read.manifest.ticket_provider) ? read.manifest.ticket_provider : {};
    const provider = nextProvider(current);
    if (provider === current) return { status: "already", detail: `bound to ${KEY} (${boardId})` };
    const next: Json = { ...read.manifest, ticket_provider: provider };
    if (!resumed && before.boardId) {
      next.rebound_from = { board_id: before.boardId, workspace: before.workspace, identifier: before.identifier, at: now };
    }
    const detail = `board ${before.identifier || "(none)"} -> ${KEY}, workspace ${before.workspace || "(none)"} -> ${workspace}`;
    if (apply) await writeManifest(read, next);
    return { status: apply ? "done" : "planned", detail, files: [manifestPath] };
  };

  const registryStep = async (): Promise<ProjectionOutcome> => {
    const settled = (row: ProjectRecord | undefined) => Boolean(row && boardId)
      && text(row!.ticket_provider.board_id) === boardId
      && text(row!.ticket_provider.workspace) === workspace
      && text(row!.ticket_provider.identifier) === KEY;
    if (settled(record)) return { status: "already", detail: `registry already binds ${slug} to ${KEY}` };
    const detail = `${slug}: ${text(indexed.identifier) || "(none)"} -> ${KEY}${service ? " (service re-index)" : ""}`;
    if (!apply) return { status: "planned", detail };
    if (service) {
      registryRequest(registryPath, "POST", "/v1/index", { manifest_path: manifestPath });
    } else {
      const fresh = loadProjectRegistry(registryPath);
      const row = getOwnRecordValue(fresh.projects, slug);
      if (!row) throw new Error(`${slug} vanished from ${registryPath} mid-rebind`);
      fresh.projects[slug] = {
        ...row,
        ticket_provider: nextProvider(row.ticket_provider as unknown as Json) as unknown as ProjectTicketProvider,
        updated_at: now,
      };
      saveProjectRegistry(fresh, registryPath);
    }
    if (!settled(getOwnRecordValue(loadProjectRegistry(registryPath).projects, slug))) {
      throw new Error(`the registry does not show ${slug} on ${KEY} after the write`);
    }
    return { status: "done", detail, files: service ? [] : [registryPath] };
  };

  const schemaStep = async (): Promise<ProjectionOutcome> => {
    if (!apply) return { status: "planned", detail: "px applies the standard states, labels and modules; a board that has them is left alone" };
    const result = await applyStandardBoardSchema(repoPath, { boardId, workspace }, created);
    const status = result.status === "applied" ? "done" : result.status === "noop" ? "already" : "failed";
    return { status, detail: [result.summary, ...result.details].join("; ") };
  };

  const membersStep = async (): Promise<ProjectionOutcome> => {
    if (!apply) return { status: "planned", detail: `px puts ${BOARD_MEMBERSHIPS.map((kind) => kind.who).join(" and ")} on the board` };
    const outcomes: BoardMembershipOutcome[] = [];
    for (const kind of BOARD_MEMBERSHIPS) outcomes.push(await ensureBoardMembership(kind, { repoRoot: repoPath, dryRun: false }));
    return membershipStep(outcomes, warnings);
  };

  /** Roles working on this project's board; one bound elsewhere is somebody's decision. */
  const ownRoles = () => readRoleFiles(repoPath).filter((role) => role.boardId && ours(role.boardId));

  const employeesStep = async (): Promise<ProjectionOutcome> => {
    const roles = ownRoles();
    if (!roles.length) return { status: "skipped", detail: "no employee of this repo works on its board" };
    const outcomes: BoardMembershipOutcome[] = [];
    const notes: string[] = [];
    for (const role of roles) {
      const identity = block(role.role, "company_identity");
      const plane = block(block(identity, "bindings"), "plane");
      const email = text(identity.email);
      const credentialRef = text(plane.credential_ref);
      if (!email || !credentialRef) {
        notes.push(`${role.name} has no Plane account of its own (\`flume identity provision ${role.name} --only plane\`)`);
        continue;
      }
      const instance = text(plane.instance);
      if (instance && !same(instance.split("/").filter(Boolean).pop() ?? "", workspace)) {
        warnings.push(`${role.path}: company_identity.bindings.plane.instance still reads ${instance}; Flume owns that line, so move ${role.name}'s Plane binding to ${workspace} there`);
      }
      if (!apply) { notes.push(`px puts ${email} on the board as an admin`); continue; }
      outcomes.push(await enrolEmployeeOnBoard({ email, credentialRef }, { boardId, workspace, identifier: KEY }, repoPath));
    }
    if (!outcomes.length) return { status: apply || !notes.some((note) => note.startsWith("px ")) ? "skipped" : "planned", detail: notes.join("; ") };
    const step = membershipStep(outcomes, warnings);
    return { ...step, detail: [step.detail, ...notes].join("; ") };
  };

  const fleetStep = async (): Promise<ProjectionOutcome> => {
    const path = hermesAgentsRegistryPath(env, home);
    if (!existsSync(path)) return { status: "skipped", detail: `no fleet registry at ${path}` };
    const rows = readHermesAgentBoards(path).filter((agent) =>
      agent.boardId && agent.projectPath && resolve(agent.projectPath) === resolve(repoPath));
    for (const agent of rows.filter((row) => !ours(row.boardId))) {
      warnings.push(`${agent.agentId} works on another board (${agent.identifier || agent.boardId}) in the fleet registry; left alone`);
    }
    const mine = rows.filter((agent) => ours(agent.boardId));
    if (!mine.length) return { status: "skipped", detail: "no fleet agent of this repo works on its board" };
    const stale = mine.filter((agent) => agent.boardId !== boardId || agent.workspace !== workspace || agent.identifier !== KEY);
    if (!stale.length) return { status: "already", detail: `${mine.length} fleet agent(s) already on ${KEY}` };
    // A row's scope labels split a board between agents. They outlive the move
    // only where that split does: the new board is shared, or the repo has
    // several agents of its own.
    const keepsScope = sharedWith.length > 0 || mine.length > 1;
    const edits = new Map(stale.map((agent): [string, HermesPlaneEdit] => [agent.agentId, {
      set: { workspace, project_id: boardId, identifier: KEY },
      unset: agent.boardId === boardId || keepsScope ? [] : ["scope_label", "scope_default"],
    }]));
    if (apply) applyHermesPlaneFields(path, edits);
    return { status: apply ? "done" : "planned", detail: `${stale.map((agent) => agent.agentId).join(", ")} -> ${KEY} (${path})`, files: [path] };
  };

  const roleStep = async (): Promise<ProjectionOutcome> => {
    const roles = readRoleFiles(repoPath).filter((role) => role.boardId);
    if (!roles.length) return { status: "skipped", detail: "no role.yaml names a board" };
    const files: string[] = [];
    let settled = 0;
    for (const role of roles) {
      if (!ours(role.boardId)) {
        warnings.push(`${role.path} names another board (${role.boardId}); left alone`);
        continue;
      }
      const provider = block(role.role, "ticket_provider");
      const url = boardUrl({ type: "plane", workspace, board_id: boardId }, { env, home }) ?? "";
      const wanted: Array<[string, string, string]> = [
        ["plane", "workspace", workspace],
        ["plane", "identifier", KEY],
        ["plane", "project_id", boardId],
        ["ticket_provider", "workspace", workspace],
        ["ticket_provider", "identifier", KEY],
        ["ticket_provider", "board_id", boardId],
        ["ticket_provider", "board_url", url],
        // `project` is the board's id in one generation of these files and a
        // free-text name in others; only the first is this board's business.
        ...(oldIds().includes(text(provider.project)) ? [["ticket_provider", "project", boardId] as [string, string, string]] : []),
      ];
      const edits: YamlScalarEdit[] = wanted
        // Only what the file already records; the new id is unknown while `--create` is a plan.
        .filter(([group, key, value]) => { const has = text(block(role.role, group)[key]); return has !== "" && has !== value && (value !== "" || !apply); })
        .map(([group, key, value]) => ({ path: [group, key], value }));
      const staleIdFile = oldIds().includes(role.recordedId);
      if (!edits.length && !staleIdFile) { settled += 1; continue; }
      if (edits.length) {
        files.push(role.path);
        if (apply) atomicWrite(role.path, spliceYamlScalars(role.original, edits));
      }
      if (staleIdFile) {
        files.push(role.idFile);
        if (apply) atomicWrite(role.idFile, `${boardId}\n`);
      }
      if (!resumed && role.role.board_scope && !sharedWith.length) {
        warnings.push(`${role.path}: board_scope still limits ${role.name} to labels of the old board; clear it if the new board is this project's alone`);
      }
    }
    if (files.length) return { status: apply ? "done" : "planned", detail: `${roles.filter((role) => files.some((file) => file.startsWith(join(role.path, "..")))).map((role) => role.name).join(", ")} -> ${KEY}`, files };
    return settled
      ? { status: "already", detail: `${settled} role.yaml already on ${KEY}` }
      : { status: "skipped", detail: "no role.yaml names this project's board" };
  };

  const agentsMdStep = async (): Promise<ProjectionOutcome> => {
    const result = projectAgentsMd(repoPath, { identifier: KEY, oldIdentifiers: oldKeys, board: { name: boardName, id: boardId, workspace, oldIds: oldIds() } }, apply);
    if (result.status !== "skipped" && result.status !== "failed") {
      const left = readFileSync(join(repoPath, "AGENTS.md"), "utf8").split("\n")
        .filter((line) => !/^\s*(Board|Plane):/.test(line) && oldIds().some((id) => line.includes(id))).length;
      if (left) warnings.push(`AGENTS.md mentions the old board's id on ${left} other line(s); those are prose, so they were left for you`);
    }
    return result;
  };

  // ---- run -----------------------------------------------------------------
  const steps: RebindStep[] = [];
  const changedFiles: string[] = [];
  const attempt = async (step: string, run: () => Promise<ProjectionOutcome>): Promise<boolean> => {
    assertOperationActive();
    let outcome: ProjectionOutcome;
    try {
      outcome = await run();
    } catch (error) {
      rethrowOperationStopped(error);
      outcome = { status: "failed", detail: message(error) };
    }
    steps.push({ step, status: outcome.status, detail: outcome.detail });
    if (outcome.status === "done" || outcome.status === "planned") changedFiles.push(...(outcome.files ?? []));
    return outcome.status !== "failed";
  };
  
  // Each of the first three builds on the one before it. Past them a step waits
  // only for what it needs: tickets are not routed to a PM that cannot read the
  // board, and everything else can be finished independently.
  const plan: Array<[step: string, run: () => Promise<ProjectionOutcome>, needs: string[]]> = [
    ["board", boardStep, []],
    ["manifest", manifestStep, ["board"]],
    ["registry", registryStep, ["board", "manifest"]],
    ["board.schema", schemaStep, ["board", "manifest", "registry"]],
    ["board-members", membersStep, ["board", "manifest", "registry"]],
    ["employees", employeesStep, ["board", "manifest", "registry"]],
    ["fleet-registry", fleetStep, ["board", "manifest", "registry", "employees"]],
    ["role.yaml", roleStep, ["board", "manifest", "registry"]],
    ["AGENTS.md", agentsMdStep, ["board", "manifest", "registry"]],
    ["candystore", () => syncCandystoreProjects(home, env, apply), ["board", "manifest", "registry"]],
  ];
  const failed = new Set<string>();
  for (const [step, run, needs] of plan) {
    const by = needs.find((need) => failed.has(need));
    if (by) { steps.push({ step, status: "blocked", detail: `not attempted: ${by} failed` }); continue; }
    if (!await attempt(step, run)) failed.add(step);
  }

  if (before.boardId && !resumed && !failed.has("board") && !failed.has("manifest")) {
    warnings.push(`tickets on the old board (${before.identifier || before.boardId} in ${before.workspace || "its workspace"}) stay there, and ${before.identifier || "OLD"}-n keeps meaning them`);
  }
  if (dropScope) warnings.push("the old board was shared, so this project had its own scope_label there; the new one is not, and the label was dropped");
  if (changedFiles.some((file) => { const rel = relative(repoPath, file); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel); })) {
    warnings.push(`files changed inside ${repoPath} must be committed and pushed`);
  }

  // Candystore is asked to read again on every applied run, so it says nothing
  // about whether the binding itself had to change.
  const noop = steps.every((step) => step.step === "candystore" || step.status === "already" || step.status === "skipped");
  const result: RebindResult = {
    ok: !failed.size, apply, noop, resumed, project: slug, before,
    after: { workspace, boardId, identifier: KEY, name: boardName },
    created, registryPath, steps, warnings, changedFiles: [...new Set(changedFiles)],
  };
  if (failed.size) {
    const why = steps.filter((step) => step.status === "failed").map((step) => `${step.step}: ${step.detail}`).join("; ");
    result.error = apply ? `not finished (${why}); re-run the same command to resume` : `would fail (${why}); fix this before running with --apply`;
    result.code = "step_failed";
  }
  return result;
}
