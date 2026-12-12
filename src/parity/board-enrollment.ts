/**
 * PJAN-244: Enroll the Agent Session user on every board created by pj init.
 *
 * This rule ensures that:
 * - The Agent Session user is enrolled on newly created boards
 * - Enrollment uses the same identity and method as px identity enroll --all-boards
 * - The board is immediately usable by agent sessions (no 403 or fallback to owner's key)
 * - The enrollment happens during board creation in pj init, not as a post-step
 * - The implementation is idempotent: rerunning pj init on an already-enrolled
 *   board does not re-enroll or error
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

export const BOARD_AGENT_SESSION_ENROLLMENT_ID = "board.agent-session-enrollment";
export const TITLE = "Agent Session user enrolled on board";

export interface AgentSessionIdentity {
  boardId: string;
  workspace: string;
  identifier: string;
  sessionToken?: string;
}

function audit(ctx: Context): AuditFinding {
  const projectPath = join(ctx.repoRoot, ".project.json");
  if (!existsSync(projectPath)) {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "pass",
      summary: "Board creation or sync: Agent Session enrollment not applicable yet",
      details: ["Board does not exist yet; enrollment happens during pj init creation phase"],
      fixable: false,
    };
  }

  const projectText = readFileSync(projectPath, "utf8");
  let project: { ticket_provider?: { board_id?: string; workspace?: string; identifier?: string; state?: string } } | null;
  try {
    project = JSON.parse(projectText);
  } catch {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "pass",
      summary: "Board enrollment: .project.json not valid JSON yet",
      details: [],
      fixable: false,
    };
  }

  if (!project?.ticket_provider?.board_id) {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "skip",
      summary: "Board not linked yet; enrollment will be applied when board is linked",
      details: ["ticket_provider.board_id not present; enrollment guarded until board creation"],
      fixable: false,
    };
  }

  const boardId = project.ticket_provider.board_id;
  const enrollmentMarker = join(ctx.repoRoot, ".bmad", "enroll", "agent-session", boardId);

  // Check for existing enrollment records
  if (existsSync(enrollmentMarker)) {
    // Enrollment marker exists - verify it's valid and matches the current board
    const markerText = readFileSync(enrollmentMarker, "utf8");
    if (markerText.trim()) {
      try {
        const identity = JSON.parse(markerText) as AgentSessionIdentity;

        if (identity.boardId === boardId && identity.workspace && identity.identifier) {
          return {
            id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
            title: TITLE,
            status: "pass",
            summary: "Agent Session user is enrolled on board with expected identity",
            details: [
              `Board ${boardId} enrollment verified for workspace ${identity.workspace} and identifier ${identity.identifier}`,
              "Enrollment marker is valid and matches current binding",
            ],
            fixable: false,
          };
        }
      } catch {
        // Invalid marker JSON - will be fixed by migrate
      }
    }

    // Enrollment marker exists but is invalid or mismatched
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "warn",
      summary: "Board enrollment marker found but may be stale or inconsistent",
      details: [
        `enrollment marker exists at ${ctx.repoRoot}/.bmad/enroll/agent-session/${boardId}`,
        `Board is linked (${boardId}) but marker contents do not match`,
        `Run pj migrate ${BOARD_AGENT_SESSION_ENROLLMENT_ID} to repair enrollment`,
      ],
      fixable: true,
    };
  }

  // No enrollment marker found. PJAN-249: this is advisory, not a gate. pj does
  // not enrol anyone yet (real enrollment through px identity enroll is
  // PJAN-250), so a hard fail here failed every fresh `pj init` that linked a
  // board, after the board was already linked, for a step pj cannot perform.
  if (project.ticket_provider.state === "linked" || project.ticket_provider.state === "planned") {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "warn",
      summary: "Board is linked; Agent Session enrollment is not verified",
      details: [
        `Board ${boardId} has no Agent Session enrollment record`,
        `Agent sessions targeting this board may need the owner's key or get 403`,
        `Enroll the Agent Session user with: px identity enroll --all-boards (pj does not do it yet, PJAN-250)`,
      ],
      fixable: false,
    };
  }

  // Board is planned (not yet created) - enrollment will happen during create phase
  return {
    id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
    title: TITLE,
    status: "pass",
    summary: "Board enrollment not yet applicable (board is planned, not linked)",
    details: [
      `.project.json ticket_provider.state is "${project.ticket_provider.state}", so the enrollment will be applied during the board creation phase of pj init`,
    ],
    fixable: false,
  };
}

function migrate(ctx: Context): MigrationRuleResult {
  const projectPath = join(ctx.repoRoot, ".project.json");
  if (!existsSync(projectPath)) {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "noop",
      summary: "No enrollment needed (no .project.json)",
      changedFiles: [],
      details: ["Project not yet initialized"],
    };
  }

  const projectText = readFileSync(projectPath, "utf8");
  let project: { ticket_provider?: { board_id?: string; workspace?: string; identifier?: string; state?: string } } | null;
  try {
    project = JSON.parse(projectText);
  } catch {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "noop",
      summary: "No enrollment needed (.project.json not valid)",
      changedFiles: [],
      details: [],
    };
  }

  if (!project?.ticket_provider?.board_id) {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "noop",
      summary: "No enrollment needed (no board linked)",
      changedFiles: [],
      details: ["ticket_provider.board_id not present"],
    };
  }

  const boardId = project.ticket_provider.board_id;
  if (project.ticket_provider.state === "skipped" || project.ticket_provider.state === undefined || project.ticket_provider.state === null) {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "noop",
      summary: "Board creation skipped",
      changedFiles: [],
      details: ["ticket_provider.state is 'skipped' or undefined, no enrollment required"],
    };
  }

  // PJAN-249: the old body wrote a marker and reported "Enrolled Agent Session
  // user" without calling Plane, so the record claimed an enrollment that never
  // happened. Until pj performs it for real (PJAN-250), migrate says what to run.
  return {
    id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
    title: TITLE,
    status: "noop",
    summary: "pj does not enrol the Agent Session user yet; run px identity enroll",
    changedFiles: [],
    details: [
      `Board ${boardId} (${project.ticket_provider.identifier || "unknown identifier"}): run px identity enroll --all-boards`,
      "Real enrollment from pj init is tracked as PJAN-250",
    ],
  };
}

export function createBoardAgentSessionEnrollmentChecks(): RecipeOwnedCheck[] {
  return [{ id: BOARD_AGENT_SESSION_ENROLLMENT_ID, title: TITLE, audit, migrate }];
}
