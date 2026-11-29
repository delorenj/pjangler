/**
 * Scope declarations on a shared board.
 *
 * Several projects may bind one Plane board (the TOLT monorepo's game, forge and
 * root projects do). Each then declares, in its `.project.json`
 * `ticket_provider`, the label it takes (`scope_label`, e.g. "repo:game") and at
 * most one declares itself the board's default (`scope_default`: true) for
 * tickets whose labels match none. pjangler stores and serves them untouched;
 * the Bloodbank Plane ingress reads them to route a ticket to its project.
 */
export interface TicketScope {
  scope_label?: string;
  scope_default?: boolean;
}

/** The scope fields of a raw `ticket_provider` block; absent when not declared. */
export function ticketScope(ticket: unknown): TicketScope {
  const block = ticket !== null && typeof ticket === "object" ? (ticket as Record<string, unknown>) : {};
  const label = typeof block.scope_label === "string" ? block.scope_label.trim() : "";
  return {
    ...(label ? { scope_label: label } : {}),
    ...(block.scope_default === true ? { scope_default: true } : {}),
  };
}

export interface SharedBoardClaim extends TicketScope {
  type?: string;
  workspace?: string;
  board_id?: string;
}

export function sharedBoardConflict(claims: readonly SharedBoardClaim[]): string | undefined {
  if (claims.length < 2) return undefined;
  const first = claims[0]!;
  const type = first.type?.trim().toLowerCase();
  const workspace = first.workspace?.trim().toLowerCase();
  const boardId = first.board_id?.trim();
  if (!type || !workspace || !boardId || claims.some((claim) =>
    claim.type?.trim().toLowerCase() !== type ||
    claim.workspace?.trim().toLowerCase() !== workspace ||
    claim.board_id?.trim() !== boardId
  )) return "different provider, workspace or board";
  const labels = new Set<string>();
  let defaults = 0;
  for (const claim of claims) {
    if (typeof claim.scope_label !== "string" || !claim.scope_label.trim()) return "each participant needs a nonempty scope_label";
    if (claim.scope_default !== undefined && typeof claim.scope_default !== "boolean") return "scope_default must be boolean";
    const label = claim.scope_label.trim().toLowerCase();
    if (labels.has(label)) return `duplicate scope_label: ${claim.scope_label}`;
    labels.add(label);
    if (claim.scope_default === true) defaults += 1;
  }
  if (defaults > 1) return "multiple scope_default participants";
  return undefined;
}
