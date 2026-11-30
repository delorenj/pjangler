import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hermeticScratch } from "./helpers/hermetic-env.mjs";
import { ESBUILD_BIN, bundleDir, bundleSrc, bundleSrcAsync, bundleSrcCli, esbuildArgs } from "./helpers/bundle-src.mjs";
import { HELPER, checkTree, helperProblems, scanScriptSource, scanTestSource } from "../scripts/check-bundle-sourcemaps.mjs";
import { readRunnerRegistry } from "../scripts/check-hermetic-test-env.mjs";

// PJAN-157: a suite that bundles src/ without a source map is invisible to c8.
// ~50 suites did, and hid ~300 functions. Two things hold the line, both proven
// here:
//
// 1. The helper (tests/helpers/bundle-src.mjs) really writes an inline map that
//    points back at the original files, on the JS API, the async API and the CLI,
//    and refuses a caller asking for no map.
// 1b. (PJAN-241) It also refuses a bundle written under node_modules, where Node
//    keeps no source map and c8 credits nothing, and bundleDir() is the sound way
//    to place one.
// 2. The gate scripts/check-bundle-sourcemaps.mjs fails any test file that
//    drives esbuild itself, naming the file and line, and any helper that stops
//    forcing the map. Each rule is exercised on a synthetic source; the real tree
//    must be clean; and run-tests.mjs must keep registering gate and suite.
//
// The synthetic sources below are assembled from pieces so this file does not
// itself contain the strings the gate looks for.

const root = resolve(import.meta.dirname, "..");
let checks = 0;
function checkpoint(label) { checks++; console.log(`PASS ${label}`); }
const put = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };

const q = '"';
const ESB = `${q}esb${"uild"}${q}`;          // the bare esbuild argument
const IMPORT_ESB = `import { buildSync } from ${ESB};`;
const BUNDLE_FLAG = `${q}--bun${"dle"}${q}`;
const RULE_IMPORT = `imports ${ESB}`;
const BIN = ["node_modules", ".bin", "esb" + "uild"].join("/");

const scratch = hermeticScratch("pjan-157-guard-");
try {
  // ---- 1. the helper writes a map that c8 can follow ------------------------
  const entry = join(scratch, "src", "answer.ts");
  put(entry, "export function answer(n: number): number {\n  return n === 0 ? 0 : 42;\n}\n");
  const inlineMap = (path) => {
    const text = readFileSync(path, "utf8");
    const match = text.match(/\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/);
    assert.ok(match, `${path} must end with an inline source map`);
    return JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
  };
  const pointsAtEntry = (map) => map.sources.some((source) => source.endsWith("src/answer.ts")) && map.mappings.length > 0;

  const syncOut = join(scratch, "sync.mjs");
  bundleSrc({ entryPoints: [entry], outfile: syncOut });
  assert.ok(pointsAtEntry(inlineMap(syncOut)), "bundleSrc: the map must name src/answer.ts");
  checkpoint("bundleSrc writes an inline map that names the original source");

  const asyncOut = join(scratch, "async.mjs");
  await bundleSrcAsync({ entryPoints: [entry], outfile: asyncOut });
  assert.ok(pointsAtEntry(inlineMap(asyncOut)), "bundleSrcAsync: the map must name src/answer.ts");
  checkpoint("bundleSrcAsync writes an inline map that names the original source");

  const cliOut = join(scratch, "cli.mjs");
  const cli = bundleSrcCli(entry, { outfile: cliOut });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(pointsAtEntry(inlineMap(cliOut)), "bundleSrcCli: the map must name src/answer.ts");
  assert.ok(ESBUILD_BIN.endsWith(BIN), "the CLI helper runs the repo's own esbuild");
  checkpoint("bundleSrcCli writes an inline map that names the original source");

  const outdirRun = bundleSrcCli([entry], { outdir: join(scratch, "outdir") });
  assert.equal(outdirRun.status, 0, outdirRun.stderr);
  assert.ok(pointsAtEntry(inlineMap(join(scratch, "outdir", "answer.js"))));
  checkpoint("bundleSrcCli --outdir keeps the map too");

  for (const bad of [false, true, "external", "linked", "both"]) {
    assert.throws(() => bundleSrc({ entryPoints: [entry], outfile: join(scratch, "bad.mjs"), sourcemap: bad }), /sourcemap must be "inline"/, `sourcemap: ${bad}`);
  }
  assert.doesNotThrow(() => bundleSrc({ entryPoints: [entry], outfile: join(scratch, "ok.mjs"), sourcemap: "inline" }));
  checkpoint("the helper refuses any sourcemap other than inline");

  // The shipped build leaves node_modules external; a suite can opt out, and the
  // opt-out still keeps the map.
  put(join(scratch, "src", "uses-yaml.ts"), 'import YAML from "yaml";\nexport const text = YAML.stringify({ a: 1 });\n');
  const external = join(scratch, "external.mjs");
  const inlined = join(scratch, "inlined.mjs");
  bundleSrc({ entryPoints: [join(scratch, "src", "uses-yaml.ts")], outfile: external, absWorkingDir: root });
  bundleSrc({ entryPoints: [join(scratch, "src", "uses-yaml.ts")], outfile: inlined, packages: "bundle", absWorkingDir: root, nodePaths: [join(root, "node_modules")] });
  assert.match(readFileSync(external, "utf8"), /from "yaml"/, "packages default is external");
  assert.ok(readFileSync(inlined, "utf8").length > readFileSync(external, "utf8").length * 5, 'packages: "bundle" inlines node_modules');
  assert.ok(inlineMap(inlined).sources.length > 1 && inlineMap(external).sources.length >= 1);
  checkpoint('packages defaults to external; "bundle" opts out; both keep the map');

  assert.ok(esbuildArgs("a.ts", { outfile: "o.mjs" }).includes("--sourcemap=inline"));
  assert.ok(esbuildArgs(["a.ts", "b.ts"], { outdir: "d" }).includes("--sourcemap=inline"));
  assert.throws(() => esbuildArgs("a.ts", {}), /exactly one of outfile or outdir/);
  assert.throws(() => esbuildArgs("a.ts", { outfile: "a", outdir: "b" }), /exactly one of outfile or outdir/);
  checkpoint("esbuildArgs always carries --sourcemap=inline and demands one output target");

  // ---- 1b. PJAN-241: no bundle under node_modules -----------------------------
  const NM = "node_" + "modules";
  const REFUSED = /refusing to write a bundle under node_/;
  const underNm = join(root, NM, ".cache", "x.mjs");
  // A mutated helper that stops refusing would write into the real node_modules: never leave that behind.
  const strays = [underNm, join(root, NM, "out"), join(root, NM, ".cache", "rel.mjs"), join(root, NM, ".cache", "x.mjs")];
  const cleanStrays = () => { for (const path of strays) rmSync(path, { recursive: true, force: true }); };
  cleanStrays();
  process.on("exit", cleanStrays);
  assert.throws(() => bundleSrc({ entryPoints: [entry], outfile: underNm }), REFUSED);
  assert.throws(() => bundleSrc({ entryPoints: [entry], outdir: join(root, NM, "out") }), REFUSED);
  assert.throws(() => bundleSrcAsync({ entryPoints: [entry], outfile: underNm }), REFUSED);
  assert.throws(() => bundleSrcAsync({ entryPoints: [entry], outdir: join(root, NM, "out") }), /bundleDir\(\)/);
  assert.throws(() => bundleSrcCli(entry, { outfile: underNm }), REFUSED);
  assert.throws(() => bundleSrcCli([entry], { outdir: join(root, NM, "out") }), REFUSED);
  assert.throws(() => esbuildArgs("a.ts", { outfile: underNm }), REFUSED);
  assert.throws(() => esbuildArgs("a.ts", { outdir: join(root, NM, "out") }), REFUSED);
  assert.throws(() => bundleSrc({ entryPoints: [entry], outfile: join(NM, ".cache", "rel.mjs"), absWorkingDir: root }), REFUSED, "a relative path is judged against absWorkingDir");
  assert.ok(!existsSync(underNm), "a refused bundle writes nothing");
  // Review fixes: an alias to node_modules, an --outfile smuggled through extra, and a spawn cwd that is not the process cwd.
  const alias = join(scratch, "nm-alias");
  symlinkSync(join(root, NM), alias, "dir");
  assert.throws(() => bundleSrc({ entryPoints: [entry], outfile: join(alias, ".cache", "x.mjs") }), REFUSED, "a symlink alias to node_modules is refused");
  assert.throws(() => esbuildArgs("a.ts", { outfile: join(scratch, "ok.mjs"), extra: [`--outfile=${underNm}`] }), /would override/, "extra cannot override the checked output");
  assert.throws(() => esbuildArgs("a.ts", { outdir: join(scratch, "ok"), extra: ["--outdir=elsewhere"] }), /would override/);
  assert.throws(() => esbuildArgs("a.ts", { outfile: join(".cache", "rel.mjs"), cwd: join(root, NM) }), REFUSED, "a relative outfile is judged against the spawn cwd");
  assert.throws(() => bundleSrcCli(entry, { outfile: join(".cache", "rel.mjs") }, { cwd: join(root, NM) }), REFUSED, "bundleSrcCli passes its spawn cwd to the check");
  assert.ok(!existsSync(join(root, NM, ".cache", "rel.mjs")) && !existsSync(join(alias, ".cache", "x.mjs")), "none of those wrote anything");
  assert.doesNotThrow(() => bundleSrc({ entryPoints: [entry], outfile: join(scratch, "node_" + "modules_lookalike.mjs") }), "only a whole node_modules segment is refused");
  checkpoint("every helper refuses a bundle outfile/outdir under node_modules, and writes nothing");

  const made = bundleDir("pjan-241-bundledir-");
  try {
    assert.ok(!made.split("/").includes(NM), "the bundle dir is outside node_modules");
    assert.ok(lstatSync(join(made, NM)).isSymbolicLink(), "it holds a node_modules link");
    assert.equal(realpathSync(join(made, NM)), realpathSync(join(root, NM)), "the link points at the repo's node_modules");
    assert.equal(readlinkSync(join(made, NM)), join(root, NM));
    const dirOut = join(made, "uses-yaml.mjs");
    bundleSrc({ entryPoints: [join(scratch, "src", "uses-yaml.ts")], outfile: dirOut, absWorkingDir: root });
    assert.ok(inlineMap(dirOut).sources.length >= 1);
    const ran = (await import(`file://${dirOut}`)).text;
    assert.match(ran, /a: 1/, "an external import resolves through the link beside the bundle");
    const other = bundleDir("pjan-241-bundledir-");
    try { assert.notEqual(other, made, "each call is a fresh directory"); } finally { rmSync(other, { recursive: true, force: true }); }
  } finally { rmSync(made, { recursive: true, force: true }); }
  checkpoint("bundleDir() gives a scratch dir outside node_modules whose node_modules link resolves externals");

  // ---- 2. the gate: every way a test can bundle without the helper -----------
  const flagged = (text) => scanTestSource(text).map(({ rule }) => rule);
  assert.deepEqual(flagged(IMPORT_ESB), [RULE_IMPORT]);
  assert.deepEqual(flagged(`const { buildSync } = require(${ESB});`), [RULE_IMPORT]);
  assert.deepEqual(flagged(`const esbuild = await import(${ESB});`), [RULE_IMPORT]);
  assert.equal(flagged(`import { build } from 'esb${"uild"}';`).length, 1, "single quotes too");
  checkpoint("the gate flags importing esbuild (static, require, dynamic, either quote)");

  assert.equal(flagged(`spawnSync("npm", ["exec", "--", ${ESB}, entry, ${BUNDLE_FLAG}]);`).length, 1);
  assert.equal(flagged(`spawnSync(join(root, ${q}node_modules${q}, ${q}.bin${q}, ${ESB}), [entry]);`).length, 1);
  assert.equal(flagged(`spawnSync(${q}${BIN}${q}, [entry]);`).length, 1);
  assert.equal(flagged(`const args = [entry, ${BUNDLE_FLAG}, "--packages=external"];`).length, 1);
  assert.equal(flagged(`const esbuild = join(root, "node_modules", ".bin", ${ESB});`).length, 1);
  checkpoint("the gate flags spawning the bundler CLI (npm exec, .bin path, a bundle argument list)");

  // Shell strings: no standalone quoted token, still a bundle without a map.
  assert.equal(flagged(`execSync("npx esb${"uild"} x.ts ${BUNDLE_FLAG.slice(1, -1)} --outfile=y.mjs");`).length, 1, "npx in a shell string");
  assert.equal(flagged(`run("esb${"uild"} entry.ts ${BUNDLE_FLAG.slice(1, -1)}");`).length, 1, "tool name then flag in one string");
  assert.equal(flagged(`run("${BUNDLE_FLAG.slice(1, -1)} entry.ts esb${"uild"}");`).length, 1, "flag then tool name in one string");
  assert.equal(flagged(`assert.ok(pkg.devDependencies[${ESB}]);`).length, 0, "a package.json assertion is not a spawn");
  assert.equal(flagged(`assert.equal(typeof lock.packages["node_modules/esb${"uild"}"], "object");`).length, 0, "a lockfile path is not a spawn");
  checkpoint("the gate flags shell-string esbuild bundles and leaves dependency assertions alone");

  // PJAN-241: a node_modules bundle output path. Pieces are assembled so this file does not contain the strings itself.
  const nm = "node_" + "modules";
  assert.equal(flagged(`const bundle = join(root, ${q}${nm}${q}, ${q}.cache${q}, \`x-\${process.pid}.mjs\`);`).length, 1, "join(root, node_modules, .cache)");
  assert.equal(flagged(`const bundle = join(root, ${q}${nm}/.cache${q}, "x.mjs");`).length, 1, "a cache-dir path string");
  assert.equal(flagged(`const cache = \`\${root}/${nm}/.cache/x.mjs\`;`).length, 1, "a template path");
  assert.equal(flagged(`bundleSrc({ stdin, outfile: join(root, ${q}${nm}${q}, "out", "x.mjs") });`).length, 1, "an outfile under node_modules");
  assert.equal(flagged(`bundleSrcCli(entry, { outdir: join(repo, ${q}${nm}${q}, "o") });`).length, 1, "an outdir under node_modules");
  assert.equal(flagged(`const args = [entry, ${q}--outfile=${nm}/x.mjs${q}];`).length, 1, "a CLI --outfile flag");
  assert.deepEqual(flagged(`symlinkSync(join(root, ${q}${nm}${q}), join(work, ${q}${nm}${q}), "dir");`), [], "linking node_modules is not a bundle output");
  assert.deepEqual(flagged(`const cli = join(root, ${q}${nm}${q}, "@delorenj", "skillex", "dist", "cli.js");`), [], "reading a package from node_modules is not a bundle output");
  assert.deepEqual(flagged(`const cache = join(home, ".cache", "pjangler");`), [], "a home .cache is not a node_modules bundle");
  assert.deepEqual(flagged(`// join(root, ${q}${nm}${q}, ${q}.cache${q}) is what PJAN-241 forbids`), [], "a comment naming it is not code");
  checkpoint("the gate flags a bundle output named under node_modules (.cache, outfile, outdir, --outfile) and nothing broader");

  assert.deepEqual(flagged(`import { bundleSrc, bundleSrcCli } from "./helpers/bundle-src.mjs";\nbundleSrc({ entryPoints: [entry], outfile });`), []);
  assert.deepEqual(flagged(`// bundles with ${ESB} via the helper\n/* ${BUNDLE_FLAG} */\n * ${ESB}\nconst fine = 1;`), [], "comments are not code");
  assert.deepEqual(flagged(`const note = "esbuild.config.mjs is the plugin's own build";`), [], "the word inside a longer string is not an esbuild call");
  checkpoint("the gate leaves helper callers, comments and unrelated mentions alone");

  assert.deepEqual(scanScriptSource(`import { build } from ${ESB};\nawait build({ bundle: true });`).map(({ rule }) => rule), [RULE_IMPORT + ' without sourcemap: "inline"']);
  assert.deepEqual(scanScriptSource(`import { build } from ${ESB};\nawait build({ bundle: true, sourcemap: 'inline' });`), []);
  assert.deepEqual(scanScriptSource(`console.log("no bundling here");`), []);
  checkpoint("a script that imports esbuild must ask for an inline map");

  assert.deepEqual(helperProblems(readFileSync(join(root, HELPER), "utf8")), [], "the real helper is sound");
  const refusal = `.includes(${q}${nm}${q})`;
  assert.equal(helperProblems(`sourcemap: "inline" ${q}--sourcemap=inline${q}${refusal}`).length, 0);
  assert.equal(helperProblems(`${q}--sourcemap=inline${q}${refusal}`).length, 1);
  assert.equal(helperProblems(`sourcemap: "inline"${refusal}`).length, 1);
  assert.equal(helperProblems(`nothing`).length, 3);
  assert.equal(helperProblems(`sourcemap: "inline" ${q}--sourcemap=inline${q}`).length, 1, "a helper without the node_modules refusal is a finding");
  assert.match(helperProblems(`sourcemap: "inline" ${q}--sourcemap=inline${q}`)[0], /refuses an outfile or outdir under node_modules/);
  assert.equal(helperProblems(`sourcemap: "inline" ${q}--sourcemap=inline${q} x.split(sep).includes(${q}${nm}${q})`).length, 0);
  checkpoint("a helper that stops forcing the map on either path is a finding");

  // A whole fake checkout: one clean suite, one that bundles by hand, a weakened helper.
  const fake = join(scratch, "fake-root");
  put(join(fake, "scripts", "plain.mjs"), "console.log('ok');\n");
  put(join(fake, "tests", "good.mjs"), 'import { bundleSrc } from "./helpers/bundle-src.mjs";\nbundleSrc({ entryPoints: ["x"], outfile: "y" });\n');
  put(join(fake, "tests", "sub", "bad.mjs"), `import assert from "node:assert";\n${IMPORT_ESB}\nbuildSync({ entryPoints: ["x"], bundle: true, outfile: "y" });\n`);
  put(join(fake, "tests", "bad-cli.mjs"), `spawnSync("npm", ["exec", "--", ${ESB}, "e", ${BUNDLE_FLAG}]);\n`);
  put(join(fake, "tests", "bad-nm.mjs"), `const bundle = join(root, ${q}${nm}${q}, ${q}.cache${q}, "x.mjs");\n`);
  put(join(fake, "tests", "helpers", "bundle-src.mjs"), `const x = { sourcemap: "inline" };\n`);
  put(join(fake, "scripts", "nomap.mjs"), `${IMPORT_ESB}\nbuildSync({});\n`);
  const found = checkTree(fake);
  const mentions = (needle) => found.filter((message) => message.includes(needle));
  assert.equal(mentions("tests/sub/bad.mjs:2:").length, 1, found.join("\n"));
  assert.equal(mentions("tests/bad-cli.mjs:1:").length, 1, found.join("\n"));
  assert.equal(mentions("tests/good.mjs").length, 0, "a helper caller is clean");
  assert.equal(mentions(`${HELPER}:`).length, 2, "the weakened helper is named for each thing it stopped doing");
  assert.match(mentions(`${HELPER}:`)[0], /CLI path no longer passes/);
  assert.equal(mentions("tests/bad-nm.mjs:1:").length, 1, found.join("\n"));
  assert.match(mentions("tests/bad-nm.mjs:1:")[0], /bundleDir\(\)/, "the message names the fix");
  assert.equal(mentions("scripts/nomap.mjs:1:").length, 1);
  assert.equal(mentions("scripts/plain.mjs").length, 0);
  assert.equal(found.length, 6, found.join("\n"));
  assert.ok(mentions("tests/sub/bad.mjs")[0].includes("bundle-src.mjs"), "the message names the fix");
  checkpoint("checkTree names each offending file and line, the weakened helper, and a map-less script");

  // ---- 3. the real tree and the real runner --------------------------------
  assert.deepEqual(checkTree(root), [], "tests/ and scripts/ bundle only through the helper");
  checkpoint("the real tests/ and scripts/ trees are clean");

  const registry = readRunnerRegistry(root);
  assert.ok(registry.gates.some(([name, script]) => name === "check:bundle-sourcemaps" && script === "scripts/check-bundle-sourcemaps.mjs"), "run-tests.mjs registers the gate");
  assert.ok(registry.suites.includes("tests/pjan-157-bundle-sourcemap-guard.mjs"), "run-tests.mjs registers this suite");
  checkpoint("run-tests.mjs registers the gate and this suite");

  console.log(`\n${checks} checks passed`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
