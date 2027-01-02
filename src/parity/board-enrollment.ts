import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { rethrowOperationStopped, runChild } from "../lifecycle/operation";
import type { Context, RecipeOwnedCheck } from "./rules";

/**
 * board.agent-session-enrollment (PJAN-250): the Agent Session Plane user is a
 * member of the board a repo links, so agent sessions write as it instead of
 * getting a 403 and falling back to the owner's key.
 *
 * pjangler only orchestrates. px owns the identity and the method:
 * `px identity enroll --agent-session` fills in the user, display name and key
 * reference from px's own constants, says when a workspace is not applicable,
 * is idempotent, and verifies membership with the user's own key.
 *
 * Membership is a Plane fact, not a repo fact, so the record pj keeps lives
 * outside the repo (a repo file would dirty the tree after the link commit):
 * `$XDG_STATE_HOME/pjangler/agent-session-enrollment/<board_id>.json`. It is
 * written only after px confirms and verifies membership.
 *
 * Granting membership is a permission change. The owner approved it as the
 * default on 2026-12-14, so `pj init` enrols every board it links (ProjectRecipe),
 * and `pj migrate board.agent-session-enrollment` always asks px to reconcile
 * current membership; it never trusts the record. Only the 33god workspace has an
 * Agent Session identity (owner decision, same day); px reports any other
 * workspace as not applicable and init warns. PJ_SKIP_AGENT_ENROLLMENT=1 turns
 * everything off; the test harness pins it. The child px inherits pj's
 * environment on purpose: px's PX_AGENT_KEY_REF=none turns the Agent Session
 * identity off in px, so px answers not applicable and init warns rather than
 * enrolling a user px will not write as.
 *
 * board.owner-membership (PJAN-267) is the same rule for the operator's own
 * account: Plane adds only the creator to a new board, so a board an agent
 * created answered every unattended Krebs run, which reads as the operator, 403
 * (GLOW, 33GOD-212). Approved as the default on 2026-12-29. px resolves the
 * account from the owner's key (`px identity ensure-owner`); pj never names it.
 */
export const BOARD_AGENT_SESSION_ENROLLMENT_ID = "board.agent-session-enrollment";
export const BOARD_OWNER_MEMBERSHIP_ID = "board.owner-membership";
export const AGENT_ENROLLMENT_SKIP_ENV = "PJ_SKIP_AGENT_ENROLLMENT";

const PX_TIMEOUT_MS = 180_000;
const MEMBER_ROLES: unknown[] = [15, 20, "member", "admin"];
const CONFIRMED_ACTIONS = ["created", "updated", "reactivated", "unchanged"];

/** One account every linked board must have, and the px command that puts it there. */
export interface BoardMembership {
  id: string;
  title: string;
  /** The account, as messages name it. */
  who: string;
  /** What messages call the operation: "Agent Session enrollment". */
  what: string;
  px: string[];
  /** Directory under $XDG_STATE_HOME/pjangler, and the init phase suffix. */
  slug: string;
}

const AGENT_SESSION: BoardMembership = {
  id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
  title: "Agent Session user enrolled on board",
  who: "Agent Session",
  what: "Agent Session enrollment",
  px: ["identity", "enroll", "--agent-session"],
  slug: "agent-session-enrollment",
};

const OWNER: BoardMembership = {
  id: BOARD_OWNER_MEMBERSHIP_ID,
  title: "Operator is a member of the board",
  who: "Operator",
  what: "Operator board membership",
  px: ["identity", "ensure-owner"],
  slug: "owner-membership",
};

export const BOARD_MEMBERSHIPS: readonly BoardMembership[] = [AGENT_SESSION, OWNER];
export const BOARD_MEMBERSHIP_IDS: readonly string[] = BOARD_MEMBERSHIPS.map((kind) => kind.id);

type Binding = { board_id: string; workspace: string; identifier: string };

export interface BoardMembershipOutcome {
  status: "applied" | "noop" | "skipped" | "blocked";
  summary: string;
  details: string[];
  changedFiles: string[];
  wroteNothing: boolean;
  /** px said this board's workspace has no such account, so nothing was enrolled. */
  notApplicable?: boolean;
}

const outcome = (status: BoardMembershipOutcome["status"], summary: string, details: string[] = []): BoardMembershipOutcome =>
  ({ status, summary, details, changedFiles: [], wroteNothing: true });

export const agentEnrollmentDisabled = (): boolean => process.env[AGENT_ENROLLMENT_SKIP_ENV]?.trim() === "1";

/** The linked Plane board this repo binds, or why there is nothing to enrol. */
function binding(kind: BoardMembership, repoRoot: string): Binding | string {
  if (agentEnrollmentDisabled()) return `${kind.what} disabled by ${AGENT_ENROLLMENT_SKIP_ENV}`;
  try {
    const project = JSON.parse(readFileSync(join(repoRoot, ".project.json"), "utf8"));
    const provider = project?.ticket_provider;
    if (provider?.type !== "plane" || provider?.state !== "linked") return "No linked Plane board";
    if (![provider.board_id, provider.workspace, provider.identifier].every((value) => typeof value === "string" && value.trim())) return "Linked board binding is incomplete";
    if (!/^[a-zA-Z0-9_-]+$/.test(provider.board_id)) return "Invalid board id";
    return { board_id: provider.board_id, workspace: provider.workspace, identifier: provider.identifier };
  } catch {
    return "No readable project manifest";
  }
}

function recordPath(kind: BoardMembership, board: Binding): string {
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "pjangler", kind.slug, `${board.board_id}.json`);
}

/** The confirmation record for this exact binding, or null. */
function readRecord(kind: BoardMembership, board: Binding): { enrolled_at: string; role: unknown } | null {
  try {
    const record = JSON.parse(readFileSync(recordPath(kind, board), "utf8"));
    const matches = record.board_id === board.board_id && record.workspace === board.workspace && record.identifier === board.identifier;
    if (!matches || !MEMBER_ROLES.includes(record.role) || typeof record.enrolled_at !== "string" || !record.enrolled_at) return null;
    return record;
  } catch {
    return null;
  }
}

/** px confirmed and verified membership of exactly this board. */
function confirmed(result: any, board: Binding): { role: unknown; action: string } | null {
  if (result?.ok !== true || result.applied !== true) return null;
  // Matched by board UUID: px reports the board's current identifier, which may
  // differ from the manifest's after a rename.
  const entry = Array.isArray(result.boards) ? result.boards.find((item: any) => item?.project_id === board.board_id) : undefined;
  if (!entry || !MEMBER_ROLES.includes(entry.role) || !CONFIRMED_ACTIONS.includes(entry.action)) return null;
  const verified = Array.isArray(result.verified?.boards)
    && result.verified.boards.some((item: any) => item?.project_id === board.board_id);
  return verified ? { role: entry.role, action: entry.action } : null;
}

function writeRecord(kind: BoardMembership, board: Binding, userId: unknown, role: unknown, action: string): string | null {
  const path = recordPath(kind, board);
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const body = { ...board, user_id: userId ?? null, role, enrolled_at: new Date().toISOString(), px_action: action };
    writeFileSync(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
    return null;
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Put one account on the linked board through px, and record it once px confirms. A dry run runs nothing.
 * Throws only when the MCP request it serves was stopped.
 */
export async function ensureBoardMembership(kind: BoardMembership, ctx: Pick<Context, "repoRoot" | "dryRun">): Promise<BoardMembershipOutcome> {
  try {
    return await enrol(kind, ctx);
  } catch (error) {
    rethrowOperationStopped(error);
    return outcome("blocked", `${kind.what} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type PxAnswer = { membership: { role: unknown; action: string; userId: unknown } } | { outcome: BoardMembershipOutcome };

/** Run one px enrollment for exactly this board and read its answer. */
async function askPx(args: string[], board: Binding, who: string, repoRoot: string): Promise<PxAnswer> {
  const run = await runChild(pxBinary(), args, { cwd: repoRoot, timeoutMs: PX_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
  const tail = [run.error?.message, run.stderr, run.stdout].filter(Boolean).join("\n").slice(-1200);
  if (run.error || run.status !== 0) {
    let refusal: any;
    try { refusal = JSON.parse(run.stdout); } catch { refusal = undefined; }
    // An archived Plane board is nothing to enrol on: the repo's link is stale,
    // which is the link's finding, not a failed permission grant.
    if (refusal?.code === "board_archived") return { outcome: outcome("skipped", `Plane board ${board.identifier} is archived; nothing to enrol`) };
    const reason = typeof refusal?.error === "string" && refusal.error.trim() ? `: ${refusal.error.trim()}` : "";
    return { outcome: outcome("blocked", `px enrollment failed (exit ${run.status ?? "?"})${reason}`, [tail]) };
  }
  let result: any;
  try {
    result = JSON.parse(run.stdout);
  } catch {
    return { outcome: outcome("blocked", "px enrollment returned invalid JSON", [tail]) };
  }
  if (result?.ok === true && result.applicable === false) {
    return { outcome: { ...outcome("skipped", `${who} not enrolled on ${board.identifier}: ${String(result.reason || `px reports no ${who} identity for this workspace`)}`), notApplicable: true } };
  }
  const membership = confirmed(result, board);
  if (!membership) return { outcome: outcome("blocked", `px did not confirm ${who} membership`, [tail]) };
  return { membership: { ...membership, userId: result.user?.id } };
}

const pxBinary = (): string => process.env.PX_BIN?.trim() || "px";

async function enrol(kind: BoardMembership, ctx: Pick<Context, "repoRoot" | "dryRun">): Promise<BoardMembershipOutcome> {
  const board = binding(kind, ctx.repoRoot);
  if (typeof board === "string") return outcome("skipped", board);
  // Address the board by its UUID, never the mutable identifier: a renamed or
  // reassigned identifier would otherwise enrol the user on a different board
  // before pj could notice (review finding on d1e47dc).
  const args = [...kind.px, "--workspace", board.workspace, "--board", board.board_id, "--apply", "--json"];
  if (ctx.dryRun) return outcome("applied", `would run ${pxBinary()} ${args.join(" ")}`, ["dry run: nothing was run"]);

  const answer = await askPx(args, board, kind.who, ctx.repoRoot);
  if ("outcome" in answer) return answer.outcome;
  const { role, action, userId } = answer.membership;
  const failure = writeRecord(kind, board, userId, role, action);
  if (failure) return outcome("blocked", `Could not save enrollment record: ${failure}`);
  return outcome(action === "unchanged" ? "noop" : "applied", `${kind.who} membership ${action} for ${board.identifier}`);
}

/**
 * Put a project's own employee on a board its project moved to (PJAN-263).
 *
 * The employee already exists in Plane and keeps its name and its own key, so px
 * is given only the mailbox, the board and where that key lives. Board admin is
 * what an employee's first enrolment gives a PM. No record is kept: Flume owns
 * the employee.
 */
export async function enrolEmployeeOnBoard(
  employee: { email: string; credentialRef: string },
  board: { boardId: string; workspace: string; identifier: string },
  repoRoot: string,
): Promise<BoardMembershipOutcome> {
  if (agentEnrollmentDisabled()) return outcome("skipped", `employee enrollment disabled by ${AGENT_ENROLLMENT_SKIP_ENV}`);
  const args = [
    "identity", "enroll", "--email", employee.email, "--workspace", board.workspace,
    "--admin-board", board.boardId, "--key-ref", employee.credentialRef, "--apply", "--json",
  ];
  try {
    const answer = await askPx(args, { board_id: board.boardId, workspace: board.workspace, identifier: board.identifier }, employee.email, repoRoot);
    if ("outcome" in answer) return answer.outcome;
    const { action } = answer.membership;
    return outcome(action === "unchanged" ? "noop" : "applied", `${employee.email} membership ${action} for ${board.identifier}`);
  } catch (error) {
    rethrowOperationStopped(error);
    return outcome("blocked", `employee enrollment failed: ${message(error)}`);
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createBoardMembershipChecks(): RecipeOwnedCheck[] {
  return BOARD_MEMBERSHIPS.map(membershipCheck);
}

function membershipCheck(kind: BoardMembership): RecipeOwnedCheck {
  // Project-scoped: it is about this project's board, not $HOME (pjan-84 holds
  // host scope to the $HOME rules). It never fails, so it can never gate a project.
  const base = { id: kind.id, title: kind.title, scope: "project" as const };
  return {
    ...base,
    audit(ctx) {
      const board = binding(kind, ctx.repoRoot);
      if (typeof board === "string") return { ...base, status: "skip", summary: board, details: [], fixable: false };
      // The record is px's confirmation, kept so the audit stays offline and fast.
      // It can go stale (membership removed later); migrate always re-asks px.
      const record = readRecord(kind, board);
      if (record) {
        return {
          ...base,
          status: "pass",
          summary: `${kind.who} membership of ${board.identifier} confirmed by px on ${record.enrolled_at}`,
          details: [`pj migrate ${kind.id} re-checks it against Plane`],
          fixable: false,
        };
      }
      return {
        ...base,
        status: "warn",
        summary: `${kind.who} membership of ${board.identifier} is not confirmed`,
        details: [`run pj migrate ${kind.id}`, `it adds the account through px (${kind.px.join(" ")})`],
        fixable: true,
      };
    },
    async migrate(ctx) {
      const { notApplicable: _notApplicable, ...result } = await ensureBoardMembership(kind, ctx);
      return { ...base, ...result };
    },
  };
}
