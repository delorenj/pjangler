import type { CommandContext } from "../commands/Command";
import { createBmadChecks } from "../parity/rules";
import { G33_RETIRE_ID } from "../bmad/g33-retire";
import { BMAD_INTEGRITY_ID } from "../bmad/bmad-integrity";
import { Recipe } from "./Recipe";
import { SUPPORTED_CLIS } from "./supported-clis";
import type { LifecycleContext, RecipeInitResult, RecipeMetadata, RecipePhaseOutcome } from "./types";

/** Owns BMAD installation, version currency, and supported CLI projections. */
export class BmadRecipe extends Recipe {
  // Every BMAD rule, for audit and migrate.
  readonly checks = createBmadChecks();
  // init installs through these. bmad.integrity is left out: it repairs a drifted install, which init
  // never does. bmad.g33-retire runs first, but as an optional phase (see init).
  private readonly requiredChecks = this.checks.filter((check) => check.id !== G33_RETIRE_ID && check.id !== BMAD_INTEGRITY_ID);
  private readonly retireCheck = this.checks.find((check) => check.id === G33_RETIRE_ID);
  readonly metadata: RecipeMetadata = {
    id: "bmad",
    name: "bmad",
    description: "BMAD methodology and supported CLI projections",
    dependencies: ["agent-hooks"],
    commands: [],
    publicRuleIds: this.checks.map((check) => check.id),
  };

  constructor(context?: CommandContext) {
    super(context);
  }

  override async init(ctx: LifecycleContext, _input: unknown): Promise<RecipeInitResult> {
    const retired = await this.retireG33(ctx);
    const required = await this.initializeOwnedChecks(ctx, this.requiredChecks);
    if (!retired) return required;
    return {
      ...required,
      changedFiles: [...new Set([...retired.changedFiles, ...required.changedFiles])].sort(),
      logs: [...retired.logs, ...required.logs],
      phases: [retired.phase, ...required.phases],
    };
  }

  /**
   * Remove a g33 footprint before the installer runs, the way initializeOwnedChecks runs a rule, except
   * that it is optional: what it cannot remove (a hand-edited override) is an advisory and never fails
   * init, since nothing waits on the retirement.
   */
  private async retireG33(ctx: LifecycleContext): Promise<{ phase: RecipePhaseOutcome; changedFiles: string[]; logs: string[] } | undefined> {
    if (!this.retireCheck) return undefined;
    const logs: string[] = [];
    const text = (message: string): string | undefined => ctx.mcpCapture ? ctx.mcpCapture.logs.append(message) : message;
    const finding = await this.retireCheck.audit(ctx);
    if (finding.status === "pass" || finding.status === "skip" || !finding.fixable) {
      const settled = finding.status === "pass" || finding.status === "skip";
      const message = settled ? finding.summary : `advisory (does not block init): ${finding.summary}`;
      return { phase: { id: G33_RETIRE_ID, status: finding.status === "pass" ? "unchanged" : "skipped", changedFiles: [], message: text(message) }, changedFiles: [], logs };
    }
    const migrated = await this.retireCheck.migrate(ctx, finding);
    const status: RecipePhaseOutcome["status"] = migrated.status === "applied" ? (ctx.dryRun ? "planned" : "changed")
      : migrated.status === "noop" ? "unchanged" : "skipped";
    // A partial retirement really wrote its removals: they stay accounted for.
    const changedFiles = !ctx.dryRun && (migrated.status === "applied" || migrated.status === "partial") ? migrated.changedFiles : [];
    const message = status === "skipped" ? `advisory (does not block init): ${migrated.summary}` : migrated.summary;
    const line = `${G33_RETIRE_ID}: ${message}`;
    if (ctx.mcpCapture) ctx.mcpCapture.logs.append(line);
    else logs.push(line);
    return { phase: { id: G33_RETIRE_ID, status, changedFiles, message: text(message) }, changedFiles, logs };
  }

  protected printNextSteps(): void {
    console.log(`BMAD lifecycle initialized for the ${SUPPORTED_CLIS.length} supported CLIs.`);
  }
}
