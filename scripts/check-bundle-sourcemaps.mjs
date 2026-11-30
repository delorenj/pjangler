#!/usr/bin/env node
// PJAN-157 guard: no test bundles code with esbuild except through
// tests/helpers/bundle-src.mjs, which always writes an inline source map.
//
// Why it is a rule and not a habit: c8 credits a bundled suite's src/ code only
// when the bundle carries a source map. Without one V8 reports the bundle file,
// c8 has nothing to remap, and every src/ function the suite ran is invisible.
// About 50 suites shipped that way and hid ~300 functions (78% reported against
// ~90% real). A convention each new suite has to remember rots; this gate makes
// the gap impossible to reintroduce.
//
// What it flags, in every file under tests/ except the helper itself:
//   - importing esbuild (import ... from "esbuild", import("esbuild"), require("esbuild"));
//   - spawning its CLI (a "esbuild" argument, node_modules/.bin/esbuild, "--bundle").
// The fix is always the same: bundleSrc / bundleSrcAsync / bundleSrcCli from
// tests/helpers/bundle-src.mjs.
//
// PJAN-241: it also flags a tests/ file that names a node_modules path as a bundle
// output (node_modules/.cache/..., or an outfile/outdir under any node_modules).
// Node keeps no source-map cache for modules under node_modules, so c8 cannot remap
// such a bundle to src/ and the suite's coverage is lost even with an inline map.
// The helper refuses the path at run time; this catches it before the suite runs.
// The fix is bundleDir() from the helper (a scratch dir with a node_modules link).
//
// It also flags scripts/*.mjs that import esbuild without sourcemap: "inline"
// (scripts/export-usage.mjs bundles src/ and runs under the coverage run), and
// fails when the helper itself stops forcing an inline map (the JS API option
// and the CLI flag), so the one safe path cannot be quietly weakened.
//
// Usage: node scripts/check-bundle-sourcemaps.mjs        # scan; exit 1 on a finding

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const HELPER = "tests/helpers/bundle-src.mjs";

/** Each rule: a code pattern that means "this file drives esbuild itself". */
const RULES = [
  { name: 'imports "esbuild"', pattern: /\bfrom\s*["']esbuild["']|\bimport\s*\(\s*["']esbuild["']\s*\)|\brequire\s*\(\s*["']esbuild["']\s*\)/ },
  { name: 'passes "esbuild" to a spawn (npm exec / .bin)', pattern: /["'`]esbuild["'`]|node_modules\/\.bin\/esbuild|\bnpx\s+esbuild\b/, spawnOnly: true },
  { name: 'builds an esbuild CLI argument list ("--bundle")', pattern: /["'`]--bundle["'`]/ },
  { name: 'runs esbuild --bundle from a shell string', pattern: /\besbuild\b[^\n]*--bundle|--bundle[^\n]*\besbuild\b/ },
];

/**
 * PJAN-241: a bundle output path under node_modules. Either the .cache dir named
 * through node_modules (a path string, or join(root, "node_modules", ".cache")), or
 * an outfile / outdir whose value (up to the next property or call end) names node_modules.
 * The scan is line-based on purpose: a path built through a variable or across lines is not seen here, and is
 * refused at run time by the helper instead (tests/helpers/bundle-src.mjs), so the gap costs a later failure, not a lost bundle.
 */
const NODE_MODULES_OUTPUT = [
  { name: "names a node_modules/.cache path (Node keeps no source map there, so c8 cannot credit a bundle written to it)", pattern: /node_modules["'`]?\s*(?:,\s*["'`]|\/)\.cache\b/ },
  { name: "writes a bundle outfile/outdir under node_modules (Node keeps no source map there)", pattern: /(?:\bout(?:file|dir)\s*[:=]|--out(?:file|dir)=)[^):}\n]*node_modules/ },
];

/** A line that reads dependency metadata (a package.json assertion) rather than naming a binary to run. */
const DEPENDENCY_LINE = /dependencies|package(-lock)?\.json|\.esbuild\b/i;

/** The text without whole-line comments, so a comment cannot satisfy (or trip) a check. */
const code = (text) => text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");

/** Findings for one test file's text: [{ line, rule }], at most one per line. */
export function scanTestSource(text) {
  const findings = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    const rule = RULES.find((candidate) => candidate.pattern.test(line) && !(candidate.spawnOnly && DEPENDENCY_LINE.test(line)))
      ?? NODE_MODULES_OUTPUT.find((candidate) => candidate.pattern.test(line));
    if (rule) findings.push({ line: index + 1, rule: rule.name });
  }
  return findings;
}

/** A script that imports esbuild must ask for an inline source map. */
export function scanScriptSource(text) {
  const imports = RULES[0].pattern.test(code(text));
  if (!imports) return [];
  return /sourcemap\s*:\s*["']inline["']/.test(code(text)) ? [] : [{ line: 1, rule: 'imports "esbuild" without sourcemap: "inline"' }];
}

/** The helper must force the map on both paths. Returns messages, empty when sound. */
export function helperProblems(text) {
  const problems = [];
  text = code(text);
  if (!/sourcemap:\s*"inline"/.test(text)) problems.push('the JS API path no longer forces sourcemap: "inline"');
  if (!/"--sourcemap=inline"/.test(text)) problems.push('the CLI path no longer passes "--sourcemap=inline"');
  if (!/includes\("node_modules"\)/.test(text)) problems.push("the helper no longer refuses an outfile or outdir under node_modules (PJAN-241)");
  return problems;
}

const SOURCE_FILE = /\.(mjs|cjs|js|ts|mts)$/;

function walk(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else if (SOURCE_FILE.test(entry.name)) files.push(path);
  }
  return files;
}

/** Every finding for a checkout: strings of the form "<file>:<line>: <what>. <fix>". */
export function checkTree(root) {
  const messages = [];
  const fix = "bundle through bundleSrc / bundleSrcAsync / bundleSrcCli in tests/helpers/bundle-src.mjs (it always writes an inline source map, which c8 needs to credit src/), into a directory from bundleDir() there (never under node_modules: Node keeps no source map for it)";
  for (const file of walk(join(root, "tests"))) {
    const name = relative(root, file).split(sep).join("/");
    if (name === HELPER) {
      for (const problem of helperProblems(readFileSync(file, "utf8"))) messages.push(`${name}: ${problem}; every bundle in tests/ would lose its coverage`);
      continue;
    }
    for (const { line, rule } of scanTestSource(readFileSync(file, "utf8"))) messages.push(`${name}:${line}: ${rule}. ${fix}`);
  }
  for (const file of walk(join(root, "scripts"))) {
    const name = relative(root, file).split(sep).join("/");
    for (const { line, rule } of scanScriptSource(readFileSync(file, "utf8"))) messages.push(`${name}:${line}: ${rule}; c8 cannot credit src/ through a bundle without a source map`);
  }
  return messages;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "..");
  const messages = checkTree(root);
  if (messages.length > 0) {
    console.error(`check:bundle-sourcemaps FAILED (${messages.length} finding(s)):`);
    for (const message of messages) console.error(`  ${message}`);
    process.exit(1);
  }
  console.log("check:bundle-sourcemaps ok: every test bundle goes through tests/helpers/bundle-src.mjs (inline source map, never under node_modules)");
}
