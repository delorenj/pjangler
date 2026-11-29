import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const scratch = mkdtempSync(join(tmpdir(), "pjan-146-"));
const home = join(scratch, "home");
mkdirSync(home);
const env = hermeticEnv({ HOME: home, XDG_STATE_HOME: join(home, "state"), NO_COLOR: "1" });

function run(args, cwd = scratch) {
  return spawnSync(process.execPath, [cli, "migrate", ...args], { cwd, env, encoding: "utf8", timeout: 30000 });
}

// One refusal shape: with --json an {ok:false,error} envelope on stdout (PJAN-114's contract) and nothing
// else; without it, the message on stderr and an empty stdout. Never a migration report.
function refuses(args, expected, cwd = scratch) {
  const result = run(args, cwd);
  assert.equal(result.status, 1, `${args.join(" ")} must fail: ${result.stderr}`);
  if (args.includes("--json")) {
    let payload;
    try { payload = JSON.parse(result.stdout); } catch { assert.fail(`${args.join(" ")} --json printed no JSON envelope: ${result.stdout}`); }
    assert.equal(payload.ok, false);
    assert.equal(payload.results, undefined, "refusal must not print a migration report");
    assert.match(payload.error, expected);
    // Only the refusal is ours to keep off stderr: a runtime warning (FORCE_COLOR vs NO_COLOR in CI) may land there.
    assert.doesNotMatch(result.stderr, expected, "under --json the refusal is on stdout only");
    assert.doesNotMatch(result.stderr, /\u2716/, "under --json no xmark line reaches stderr");
    return payload;
  }
  assert.equal(result.stdout, "", "refusal must not print a migration report");
  assert.match(result.stderr, expected);
  return result;
}

try {
  const missing = join(scratch, "new-project");
  refuses(["skills.project-manifest", missing, "--json"], /Target repo must be an existing directory/);
  refuses(["--all", missing, "--json"], /Target repo must be an existing directory/);
  refuses(["--rules", "skills.project-manifest,bmad.cli-roots", missing, "--json"], /Target repo must be an existing directory/);
  assert.equal(existsSync(missing), false, "invalid target must never be scaffolded");

  const twoRules = ["skills.project-manifest", "bmad.cli-roots"];
  const suggestion = /unexpected positional: bmad\.cli-roots; did you mean --rules skills\.project-manifest,bmad\.cli-roots\?/;
  refuses([...twoRules, "--json"], suggestion);
  refuses([...twoRules], suggestion);
  refuses([...twoRules, "--dry-run", "--json"], suggestion);
  refuses(["--all", scratch, missing, "--json"], /unexpected positional/);
  refuses(["--rules", twoRules.join(","), "skills.project-manifest", "--json"], /cannot be combined with --all or a positional rule id/);
  refuses(["--rules", "skills.project-manifest,does.not.exist", "--json"], /Unknown parity rule id\(s\): does\.not\.exist/);
  assert.deepEqual(readdirSync(scratch), ["home"], "refused calls must leave the cwd untouched");
  assert.deepEqual(readdirSync(home), [], "refused calls must not create Skillex receipts");

  // A directory called exactly like a rule is ambiguous: never silently use it as a target.
  const ambiguous = join(scratch, "bmad.cli-roots");
  mkdirSync(ambiguous);
  const marker = join(ambiguous, "keep.txt");
  writeFileSync(marker, "untouched\n");
  refuses(twoRules, suggestion);
  assert.deepEqual(readdirSync(ambiguous), ["keep.txt"]);
  assert.equal(readFileSync(marker, "utf8"), "untouched\n");

  // An ordinary existing target still works, even if it is not initialized yet.
  const existing = join(scratch, "existing-project");
  mkdirSync(existing);
  for (const malformed of ["", "   ", ",,,", "skills.project-manifest,", ",skills.project-manifest", "skills.project-manifest,,bmad.cli-roots", "skills.project-manifest,  ,bmad.cli-roots"]) {
    refuses(["--rules", malformed, existing, "--json"], /--rules requires a non-empty comma-separated list of rule ids/, existing);
    assert.deepEqual(readdirSync(existing), [], `malformed --rules ${JSON.stringify(malformed)} must not scaffold the target`);
    assert.deepEqual(readdirSync(home), [], "refusal must not write to HOME");
  }
  refuses(["--rules", "", "--all", "--json"], /--rules requires a non-empty comma-separated list of rule ids/, existing);
  refuses(["--rules", "", "mise.config-root", existing, "--json"], /--rules requires a non-empty comma-separated list of rule ids/, existing);
  refuses(["--rules", "skills.project-manifest", "--all", "--json"], /cannot be combined with --all or a positional rule id/, existing);
  refuses(["--rules", "skills.project-manifest", "bmad.cli-roots", "--json"], /cannot be combined with --all or a positional rule id/, existing);
  assert.deepEqual(readdirSync(existing), [], "refused combinations must not write to the target or cwd");
  assert.deepEqual(readdirSync(home), [], "refused combinations must not write to HOME");
  assert.deepEqual(readdirSync(scratch).sort(), ["bmad.cli-roots", "existing-project", "home"], "refusals must not write sibling paths");
  const single = run(["bmad.cli-roots", existing, "--dry-run", "--json"]);
  const singleReport = JSON.parse(single.stdout);
  assert.equal(single.status, singleReport.ok ? 0 : 1, single.stderr + single.stdout);
  assert.deepEqual(singleReport.selectedRules, ["bmad.cli-roots"]);
  assert.ok(singleReport.results.length, "existing target reaches the requested rule, not the path guard");
  assert.deepEqual(readdirSync(existing), [], "dry-run must not scaffold the target");

  const multiple = run(["--rules", twoRules.join(","), existing, "--dry-run", "--json"]);
  const multipleReport = JSON.parse(multiple.stdout);
  assert.equal(multiple.status, multipleReport.ok ? 0 : 1, multiple.stderr + multiple.stdout);
  assert.deepEqual(multipleReport.selectedRules, twoRules);
  assert.equal(multipleReport.results.length, 2, "both requested rules run against the existing target");
  assert.deepEqual(readdirSync(existing), [], "multi-rule dry-run must not scaffold the target");

  // Review follow-ups: a typo is named as the typo even when the repo is also wrong; --all given a rule id
  // suggests --rules; the "did you mean" hint needs two rule ids; duplicate --rules ids run once; an
  // unknown --rules id lists the valid ids, in both output shapes.
  refuses(["not-a-real-rule", missing], /Unknown parity rule: not-a-real-rule/);
  refuses(["--all", "bmad.cli-roots", "--json"], /Target repo must be an existing directory: .*; did you mean --rules bmad\.cli-roots\?/, existing);
  refuses(["--all", existing, "bmad.cli-roots"], /--all accepts only one optional repo path/);
  const unknown = refuses(["--rules", "nope", existing, "--json"], /Unknown parity rule id\(s\): nope/);
  assert.ok(unknown.validRuleIds.includes("bmad.cli-roots"));
  refuses(["--rules", "nope", existing], /Unknown parity rule id\(s\): nope/);
  const dup = run(["--rules", "bmad.cli-roots,bmad.cli-roots", existing, "--dry-run", "--json"]);
  assert.deepEqual(JSON.parse(dup.stdout).selectedRules, ["bmad.cli-roots"], "a repeated --rules id runs once");
  assert.deepEqual(readdirSync(existing), [], "follow-up refusals and dry runs write nothing");
  assert.deepEqual(readdirSync(home), [], "follow-up refusals write nothing to HOME");

  // PJAN-237: every way migrate stops without a report speaks the same --json envelope. The hint is in the
  // envelope too; the missing-rule and non-TTY refusals list the valid ids; an empty positional is refused
  // rather than resolving to the cwd.
  const ambiguousRules = refuses(["--rules", "skills.project-manifest", "bmad.cli-roots", "--json"], /cannot be combined/, existing);
  assert.match(ambiguousRules.hint, /\.\/<name>/, "the ./<name> hint survives --json");
  assert.match(refuses(["--rules", "skills.project-manifest", "bmad.cli-roots"], /cannot be combined/, existing).stderr, /\.\/<name>/);
  const noRule = refuses(["--json"], /JSON output requires a rule-id, --rules or --all/, existing);
  assert.ok(noRule.validRuleIds.includes("bmad.cli-roots"), "the missing-rule refusal lists what to pass");
  refuses([], /Provide a rule-id, use --rules or --all, or run in an interactive terminal/, existing);
  for (const [args, what] of [[["", existing], "rule id"], [["bmad.cli-roots", ""], "repo path"], [["--all", ""], "repo path"], [["--rules", "bmad.cli-roots", ""], "repo path"]]) {
    const payload = refuses([...args, "--json"], new RegExp(`^empty ${what} argument$`), existing);
    assert.equal(Boolean(payload.validRuleIds), what === "rule id", `${JSON.stringify(args)}: valid ids only for an empty rule id`);
    assert.ok(payload.hint, `${JSON.stringify(args)} says what to give instead`);
    refuses(args, new RegExp(`empty ${what} argument`), existing);
  }
  assert.deepEqual(readdirSync(existing), [], "PJAN-237 refusals write nothing to the target or cwd");
  assert.deepEqual(readdirSync(home), [], "PJAN-237 refusals write nothing to HOME");

  // The `migrate failed:` catch-all speaks the envelope too. A preload makes every read of a mise.toml throw,
  // so a recipe failure escapes the action to the catch-all; that is the only way to reach it from outside.
  const boomRepo = join(scratch, "boom-repo");
  mkdirSync(boomRepo);
  writeFileSync(join(boomRepo, "mise.toml"), "[tools]\n");
  const boom = join(scratch, "boom.cjs");
  writeFileSync(boom, `const fs = require("node:fs");
const real = fs.readFileSync;
fs.readFileSync = function (path, ...rest) {
  if (String(path).endsWith("mise.toml")) throw new Error("pjan-237 boom " + path);
  return real.call(this, path, ...rest);
};
require("node:module").syncBuiltinESMExports();
`);
  const crash = (json) => spawnSync(process.execPath, ["--require", boom, cli, "migrate", "--all", boomRepo, "--dry-run", ...(json ? ["--json"] : [])],
    { cwd: scratch, env, encoding: "utf8", timeout: 30000 });
  const crashed = crash(true);
  assert.equal(crashed.status, 1, crashed.stderr + crashed.stdout);
  const crashEnvelope = JSON.parse(crashed.stdout);
  assert.equal(crashEnvelope.ok, false);
  assert.match(crashEnvelope.error, /^migrate failed: pjan-237 boom /, "the catch-all names the failure in the envelope");
  assert.equal(crashEnvelope.results, undefined);
  assert.doesNotMatch(crashed.stderr, /migrate failed|\u2716/, "under --json the catch-all is on stdout only");
  const crashedPlain = crash(false);
  assert.equal(crashedPlain.status, 1);
  assert.equal(crashedPlain.stdout, "");
  assert.match(crashedPlain.stderr, /migrate failed:.*pjan-237 boom/);
  assert.deepEqual(readdirSync(boomRepo), ["mise.toml"], "a crashed dry run writes nothing");

  console.log("PJAN-146 migrate positional and target guards: passed");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
