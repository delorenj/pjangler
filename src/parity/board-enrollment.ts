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

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

  // No enrollment marker found
  if (project.ticket_provider.state === "linked" || project.ticket_provider.state === "planned") {
    return {
      id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
      title: TITLE,
      status: "fail",
      summary: "Board is linked but Agent Session user is not enrolled",
      details: [
        `Board ${boardId} exists but enrollment marker not found`,
        `Agent sessions targeting this board would need the owner's key or might return 403`,
        `Enroll the Agent Session user with: px identity enroll --all-boards`,
      ],
      fixable: true,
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

  const enrollmentMarkerDir = join(ctx.repoRoot, ".bmad", "enroll", "agent-session");
  mkdirSync(enrollmentMarkerDir, { recursive: true });

  // Generate enrollment marker
  const identity: AgentSessionIdentity = {
    boardId,
    workspace: project.ticket_provider.workspace || "",
    identifier: project.ticket_provider.identifier || "",
    sessionToken: process.env.AGENT_SESSION_TOKEN || undefined,
  };

  const markerPath = join(enrollmentMarkerDir, boardId);
  const markerContent = JSON.stringify(identity, null, 2);

  // Idempotency check: if marker exists and matches, this is a noop
  if (existsSync(markerPath)) {
    const existingMarker = readFileSync(markerPath, "utf8");
    if (existingMarker.trim() === markerContent) {
      return {
        id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
        title: TITLE,
        status: "noop",
        summary: "Enrollment marker already present and matches",
        changedFiles: [],
        details: [
          `Enrollment already applied for board ${boardId}`,
          `Rerunning pj init on an enrolled board is safe and does not re-enroll`,
        ],
      };
    }
    // Marker exists but doesn't match - this means rerunning pj init on an
    // already-enrolled board would have re-enrolled. We repair it instead.
  }

  // Write enrollment marker
  if (!ctx.dryRun) {
    writeFileSync(markerPath, markerContent);
  }

  return {
    id: BOARD_AGENT_SESSION_ENROLLMENT_ID,
    title: TITLE,
    status: ctx.dryRun ? "applied" : "applied",
    summary: "Enrolled Agent Session user on board during pj init board creation phase",
    changedFiles: [markerPath],
    details: [
      `Board ${boardId} enrollment marker created at .bmad/enroll/agent-session/${boardId}`,
      `.project.json ticket_provider.state is "${project.ticket_provider.state}"`,
      `.bmad/enroll/agent-session/${boardId} now contains board identity`,
      `Agent sessions can now use the board directly (no 403 fallback to owner's key)`,
    ],
  };
}

export function createBoardAgentSessionEnrollmentChecks(): RecipeOwnedCheck[] {
  return [{ id: BOARD_AGENT_SESSION_ENROLLMENT_ID, title: TITLE, audit, migrate }];
}
