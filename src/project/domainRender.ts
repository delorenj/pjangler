import { bold, cyan, dim, green, yellow, glyph } from "../utils/style";
import type { ProjectRegistry } from "./index";
import { normalizeDomainBlock } from "./domain";
import type { DomainEdgeResult, DomainInitResult, DomainShow } from "./domainOps";
import { listDomains } from "./domainOps";

const none = dim("(none)");

/** `pj list --kind domain` and `pj domain list`: one row per registered domain. */
export function formatDomainList(registry: ProjectRegistry): string {
  const domains = listDomains(registry);
  if (!domains.length) return `\n  ${dim("No domains registered.")}\n`;
  const idWidth = domains.reduce((width, domain) => Math.max(width, domain.slug.length), 0);
  const specialistWidth = domains.reduce((width, domain) => Math.max(width, (normalizeDomainBlock(domain.domain).specialist ?? "none").length), 0);
  const lines = ["", `  ${bold("Domains")} ${dim(`(${domains.length})`)}`, ""];
  const statuses = registry.__registry_status as Record<string, { status?: string; error?: string }> | undefined;
  for (const domain of domains) {
    const block = normalizeDomainBlock(domain.domain);
    const specialist = (block.specialist ?? "none").padEnd(specialistWidth);
    const edges = block.projects.length ? block.projects.join(", ") : "no projects";
    const indexed = statuses?.[domain.slug];
    const condition = indexed && indexed.status !== "ok" ? `  ${yellow(indexed.status ?? "unavailable")}: ${indexed.error ?? "manifest unavailable"}` : "";
    lines.push(`  ${bold(domain.slug.padEnd(idWidth))}  ${block.specialist ? cyan(specialist) : dim(specialist)}  ${dim(edges)}${condition}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function formatDomainShow(view: DomainShow): string {
  const lines = ["", `  ${bold(view.name)} ${dim(`(${view.domain_id})`)} ${dim("domain")}`, `  ${dim(view.repo_path)}`];
  if (view.about) lines.push(`  ${view.about}`);
  lines.push("");
  const specialist = view.specialist.id
    ? `${cyan(view.specialist.id)}${view.specialist.exists === false ? `  ${yellow(`${glyph.warn} ${view.specialist.path} does not exist`)}` : ""}`
    : dim("none hired yet");
  lines.push(`  ${dim("specialist".padEnd(10))} ${specialist}`);
  lines.push(`  ${dim("aliases".padEnd(10))} ${view.aliases.length ? view.aliases.join(", ") : none}`);
  lines.push(`  ${dim("projects".padEnd(10))} ${view.edges.declared.length ? view.edges.declared.map((id) => view.edges.dangling.includes(id) ? yellow(`${id} (dangling)`) : cyan(id)).join(", ") : none}`);
  lines.push(`  ${dim("reverse".padEnd(10))} ${view.reverse.length ? view.reverse.join(", ") : none}  ${dim("(projects whose derived domains list names it)")}`);
  if (view.index.status !== "ok") lines.push(`  ${dim("index".padEnd(10))} ${yellow(view.index.status)}${view.index.error ? `: ${view.index.error}` : ""}`);
  lines.push("");
  return lines.join("\n");
}

export function formatDomainEdgeResult(result: DomainEdgeResult): string {
  const verb = result.action === "link" ? (result.apply ? "Linked" : "Would link") : (result.apply ? "Unlinked" : "Would unlink");
  const mark = result.apply || !result.changed ? green(glyph.pass) : yellow(glyph.warn);
  const lines = ["", `  ${mark} ${bold(result.changed ? verb : "Nothing to do")}  ${dim(glyph.dot)}  ${cyan(result.domain_id)}`];
  if (result.changes.length) lines.push(`  ${dim((result.action === "link" ? "adds" : "removes").padEnd(10))} ${result.changes.join(", ")}`);
  if (result.unchanged.length) lines.push(`  ${dim((result.action === "link" ? "already" : "not linked").padEnd(10))} ${dim(result.unchanged.join(", "))}`);
  lines.push(`  ${dim("projects".padEnd(10))} ${result.projects.length ? result.projects.join(", ") : none}`);
  lines.push(`  ${dim("manifest".padEnd(10))} ${dim(result.manifest_path)}${result.apply || !result.changed ? "" : dim(" (would be updated)")}`);
  for (const warning of result.warnings) lines.push(`  ${yellow(glyph.warn)} ${dim(warning)}`);
  if (!result.apply && result.changed) lines.push(`  ${dim("dry run — re-run with --apply to write")}`);
  lines.push("");
  return lines.join("\n");
}

export function formatDomainInit(result: DomainInitResult): string {
  const verb = result.action === "noop" ? "Already a domain" : result.action === "create" ? (result.apply ? "Created domain" : "Would create domain") : (result.apply ? "Updated domain" : "Would update domain");
  const mark = result.apply || result.action === "noop" ? green(glyph.pass) : yellow(glyph.warn);
  const block = normalizeDomainBlock(result.manifest.domain);
  const lines = ["", `  ${mark} ${bold(verb)}  ${dim(glyph.dot)}  ${cyan(result.domain_id)} ${dim(`(${result.manifest.project_name})`)}`];
  lines.push(`  ${dim("manifest".padEnd(10))} ${dim(result.manifest_path)}`);
  lines.push(`  ${dim("specialist".padEnd(10))} ${block.specialist ? cyan(block.specialist) : dim("none hired yet")}`);
  lines.push(`  ${dim("aliases".padEnd(10))} ${block.aliases.length ? block.aliases.join(", ") : none}`);
  lines.push(`  ${dim("projects".padEnd(10))} ${block.projects.length ? block.projects.join(", ") : none}`);
  if (result.apply && result.action !== "noop") lines.push(`  ${dim("registry".padEnd(10))} ${result.indexed ? "indexed" : "not indexed"} ${dim(result.registryPath)}`);
  for (const warning of result.warnings) lines.push(`  ${yellow(glyph.warn)} ${dim(warning)}`);
  if (!result.apply && result.action !== "noop") lines.push(`  ${dim("dry run — re-run with --apply to write")}`);
  lines.push("");
  return lines.join("\n");
}
