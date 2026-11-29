import type { CommandContext } from "../commands/Command";
import { createBmadChecks } from "../parity/rules";
import { companionDetails, createG33CompanionCheck, runG33Companion, type CompanionResult } from "../bmad/companion";
import { Recipe } from "./Recipe";
import { SUPPORTED_CLIS } from "./supported-clis";
import type { LifecycleContext, RecipeInitResult, RecipeMetadata } from "./types";

/** Owns BMAD installation, version currency, and supported CLI projections. */
export class BmadRecipe extends Recipe {
  // Every BMAD rule, for audit and migrate. init installs through requiredChecks, which leaves out the two
  // retirement-era rules: bmad.g33-retire would delete the opt-in the companion phase below still honours
  // (it goes with the companion code), and bmad.integrity repairs a drifted install, which init never
  // does. Both are `pj migrate` rules.
  private readonly allChecks = createBmadChecks();
  private readonly requiredChecks = this.allChecks.filter((check) => check.id !== "bmad.g33-retire" && check.id !== "bmad.integrity");
  // g33 enrollment runs BEFORE bmad.version: the version rule's update is withheld
  // while a linked project has no companion adapter, and enrolling is what lifts
  // that, so one `migrate --all` converges instead of needing a second pass.
  readonly checks = (() => {
    const g33 = createG33CompanionCheck();
    const at = this.allChecks.findIndex((check) => check.id === "bmad.version");
    return at < 0 ? [...this.allChecks, g33] : [...this.allChecks.slice(0, at), g33, ...this.allChecks.slice(at)];
  })();
  readonly metadata: RecipeMetadata = {
    id: "bmad",
    name: "bmad",
    description: "BMAD methodology, supported CLI projections, and the optional owner-provided g33 companion",
    dependencies: ["agent-hooks"],
    commands: [],
    publicRuleIds: this.checks.map((check) => check.id),
  };

  constructor(context?: CommandContext) {
    super(context);
  }

  override async init(ctx: LifecycleContext, _input: unknown): Promise<RecipeInitResult> {
    // Retain the install hook's outcome (including partial writes) without
    // retrying a failed optional installer within the same recipe invocation.
    const companions: CompanionResult[] = [];
    const checks = this.requiredChecks.map((check) => ({
      ...check,
      migrate: async (...args: Parameters<typeof check.migrate>) => {
        const result = await check.migrate(...args);
        if (result.bmadCompanion) companions.push(result.bmadCompanion);
        return result;
      },
    }));
    const required = await this.initializeOwnedChecks(ctx, checks);
    if (!required.ok) return { ...required, ...(companions.length ? { bmadCompanion: companions.at(-1) } : {}) };
    const companion = companions.at(-1) ?? await runG33Companion(ctx.repoRoot, ctx.dryRun);
    const companionLogs = companionDetails(companion);
    if (ctx.mcpCapture) for (const message of companionLogs) ctx.mcpCapture.logs.append(message);
    const phaseMessage = `Optional g33 (${companion.status}): ${companion.summary}`;
    return {
      ...required,
      bmadCompanion: companion,
      changedFiles: [...new Set([...required.changedFiles, ...companion.changedFiles])].sort(),
      logs: ctx.mcpCapture ? [] : [...required.logs, ...companionLogs],
      phases: [...required.phases, {
        id: "bmad.g33-companion",
        status: companion.status === "planned" ? "planned" : companion.status === "changed" ? "changed"
          : companion.status === "unchanged" ? "unchanged" : "skipped",
        message: ctx.mcpCapture ? ctx.mcpCapture.logs.append(phaseMessage) : phaseMessage,
        changedFiles: companion.changedFiles,
      }],
    };
  }

  protected printNextSteps(): void {
    console.log(`BMAD lifecycle initialized for the ${SUPPORTED_CLIS.length} supported CLIs.`);
  }
}
