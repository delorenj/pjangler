import './helpers/hermetic-suite.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { bundleSrc } from './helpers/bundle-src.mjs';
import { join, resolve } from 'node:path';
import { test, after } from 'node:test';
import { hermeticEnv, hermeticScratch } from './helpers/hermetic-env.mjs';

const root = resolve(import.meta.dirname, '..');
const work = hermeticScratch('pjan-251-handoff');
after(() => rmSync(work, { recursive: true, force: true }));
const original = '{"project_id":"race","status":"active","custom":{"id":9007199254740993,"notation":1.2300e+45,"concurrent":"old"}}\n';
const replacement = original.replace('"old"', '"new"');
for (const writer of ['inplace', 'replace', 'after-publish', 'move-replace', 'failure']) test(`handoff preserves ${writer} interleaving`, () => {
  const dir = join(work, writer), home = join(work, `home-${writer}`); mkdirSync(dir); mkdirSync(home);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json');
  writeFileSync(path, original);
  const result = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], {
    cwd: work, encoding: 'utf8',
    env: hermeticEnv({ HOME: home, NODE_OPTIONS: `--require=${join(root, 'tests/helpers/pjan-251-refusal-interleave.cjs')}`, PJAN251_MANIFEST: path, PJAN251_WRITER: writer, GIT_CEILING_DIRECTORIES: work }),
  });
  const body = JSON.parse(result.stdout);
  const item = body.results.find(item => item.id === 'project.no-lifecycle-status');
  assert.equal(item.status, writer === 'failure' ? 'blocked' : 'partial', result.stdout + result.stderr);
  assert.deepEqual(item.changedFiles, writer === 'failure' ? [] : [path]);
  assert.deepEqual(body.changedFiles, item.changedFiles);
  assert.match(item.details[1], writer === 'failure' ? /moved=true; published=false; changed=false/ : /moved=true; published=(?:true|false); changed=true/);
  const recovery = item.details.find(line => line.startsWith('Recovery receipt and original: ')).slice('Recovery receipt and original: '.length);
  assert.equal(JSON.parse(readFileSync(join(recovery, 'receipt.json'), 'utf8')).manifest, path);
  assert.equal(readFileSync(join(recovery, 'original'), 'utf8'), ['inplace', 'after-publish', 'move-replace'].includes(writer) ? replacement : original);
  assert.ok(existsSync(path));
  if (writer === 'replace' || writer === 'move-replace') assert.equal(readFileSync(path, 'utf8'), replacement);
  if (writer === 'failure') assert.equal(readFileSync(path, 'utf8'), original);
  if (writer === 'inplace' || writer === 'after-publish') assert.equal(readFileSync(path, 'utf8'), original.replace(',"status":"active"', ''));
});

test('uncontended lossless numeric tokens and idempotence', () => {
  const dir = join(work, 'normal'), home = join(work, 'home-normal'); mkdirSync(dir); mkdirSync(home);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json'); writeFileSync(path, original);
  const run = (...flags) => JSON.parse(spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json', ...flags], { encoding: 'utf8', cwd: work, env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work }) }).stdout).results[0];
  assert.equal(run('--dry-run').status, 'applied'); assert.equal(readFileSync(path, 'utf8'), original);
  const applied = run(); assert.equal(applied.status, 'applied');
  const recovery = applied.details[0].slice('Recovery receipt and original: '.length);
  assert.equal(JSON.parse(readFileSync(join(recovery, 'receipt.json'), 'utf8')).reconciliationRequired, true);
  assert.match(applied.summary, /RECONCILIATION REQUIRED.*late writes/);
  assert.equal(readFileSync(join(recovery, 'original'), 'utf8'), original);
  assert.equal(readFileSync(path, 'utf8'), original.replace(',"status":"active"', ''));
  assert.equal(run().status, 'noop');
});

test('post-exit held descriptor edit remains recoverable with actionable warning', () => {
  const dir = join(work, 'late'), home = join(work, 'home-late'); mkdirSync(dir); mkdirSync(home);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json'); writeFileSync(path, original);
  const held = openSync(path, 'r+');
  const result = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work }) });
  assert.equal(result.status, 0, result.stderr);
  const item = JSON.parse(result.stdout).results[0];
  assert.match(item.summary, /RECONCILIATION REQUIRED.*late writes/);
  const recovery = item.details[0].slice('Recovery receipt and original: '.length);
  assert.equal(JSON.parse(readFileSync(join(recovery, 'receipt.json'), 'utf8')).reconciliationRequired, true);
  writeFileSync(held, replacement); ftruncateSync(held, Buffer.byteLength(replacement)); closeSync(held);
  assert.equal(readFileSync(join(recovery, 'original'), 'utf8'), replacement);
  assert.equal(readFileSync(path, 'utf8'), original.replace(',"status":"active"', ''));
  const humanDir = join(work, 'human'); mkdirSync(humanDir); writeFileSync(join(humanDir, '.project.json'), original);
  assert.equal(spawnSync('git', ['init', '-q', humanDir], { env: hermeticEnv() }).status, 0);
  const human = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', humanDir], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work, NO_COLOR: '1' }) });
  assert.equal(human.status, 0, human.stderr); assert.match(human.stdout, /RECONCILIATION REQUIRED.*late writes/);
});

test('metadata mode, ownership, ACL and xattr survive restrictive umask', () => {
  const dir = join(work, 'metadata'), home = join(work, 'home-metadata'); mkdirSync(dir); mkdirSync(home);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json'); writeFileSync(path, original); chmodSync(path, 0o666);
  for (const [cmd, args] of [['setfacl', ['-m', 'u:65534:r--', path]], ['setfattr', ['-n', 'user.pjan251', '-v', 'preserve-me', path]]]) {
    const r = spawnSync(cmd, args, { encoding: 'utf8', env: hermeticEnv() }); assert.equal(r.status, 0, r.stderr);
  }
  const get = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', env: hermeticEnv() }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const before = statSync(path), acl = get('getfacl', ['-cp', path]), attrs = get('getfattr', ['--only-values', '-n', 'user.pjan251', path]);
  const r = spawnSync('sh', ['-c', 'umask 077; exec "$@"', 'sh', process.execPath, join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work }) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const afterStat = statSync(path);
  assert.equal(afterStat.mode & 0o7777, before.mode & 0o7777); assert.equal(afterStat.uid, before.uid); assert.equal(afterStat.gid, before.gid);
  assert.equal(get('getfacl', ['-cp', path]), acl); assert.equal(get('getfattr', ['--only-values', '-n', 'user.pjan251', path]), attrs);
});

test('all metadata tools missing also refuses before moving manifest', () => {
  const dir = join(work, 'no-tools'), home = join(work, 'home-no-tools'); mkdirSync(dir); mkdirSync(home);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json'); writeFileSync(path, original); const before = statSync(path);
  const r = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: home, PATH: '/nonexistent', GIT_CEILING_DIRECTORIES: work }) });
  const item = JSON.parse(r.stdout).results[0];
  assert.equal(item.status, 'blocked'); assert.deepEqual(item.changedFiles, []); assert.equal(readFileSync(path, 'utf8'), original); assert.equal(statSync(path).ino, before.ino);
});

test('missing attr refuses before moving manifest with other tools available', () => {
  const dir = join(work, 'no-attr'), home = join(work, 'home-no-attr'), bin = join(work, 'bin-no-attr'); mkdirSync(dir); mkdirSync(home); mkdirSync(bin);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  for (const command of ['git', 'cp']) {
    const located = spawnSync('which', [command], { env: hermeticEnv(), encoding: 'utf8' });
    assert.equal(located.status, 0, `missing test prerequisite ${command}`);
    symlinkSync(located.stdout.trim(), join(bin, command));
  }
  assert.equal(spawnSync('cp', ['--version'], { env: hermeticEnv({ PATH: bin }), encoding: 'utf8' }).status, 0);
  const path = join(dir, '.project.json'); writeFileSync(path, original); const before = statSync(path);
  const r = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: home, PATH: bin, GIT_CEILING_DIRECTORIES: work }) });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  const item = JSON.parse(r.stdout).results[0];
  assert.equal(item.status, 'blocked'); assert.deepEqual(item.changedFiles, []);
  assert.match(item.summary + item.details.join(' '), /cannot verify extended attributes: spawnSync getfattr ENOENT/);
  assert.equal(readFileSync(path, 'utf8'), original); assert.equal(statSync(path).ino, before.ino);
  assert.equal(existsSync(join(home, '.local', 'state', 'pjangler', 'status-recovery')), false);
});

test('npm package ships the linked recovery guide', () => {
  // Inspect the real archive, not npm's version-dependent JSON shape (npm 11
  // emits an array; npm 12 emits an object keyed by package name).
  const packDir = join(work, 'recovery-pack'); mkdirSync(packDir);
  const packed = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', packDir], { cwd: root, encoding: 'utf8', env: hermeticEnv(), timeout: 120000 });
  assert.equal(packed.status, 0, packed.stderr);
  const archive = join(packDir, packed.stdout.trim().split('\n').at(-1));
  const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8', env: hermeticEnv(), timeout: 120000 });
  assert.equal(listing.status, 0, listing.stderr);
  assert.ok(listing.stdout.split('\n').includes('package/docs/lifecycle-status-recovery.md'));
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /\]\(docs\/lifecycle-status-recovery\.md\)/);
});

test('generic init retains success warning and partial changed paths', async () => {
  const entry = join(work, 'recipe-entry.ts'), bundled = join(work, 'recipe-entry.mjs');
  writeFileSync(entry, `export { Recipe } from ${JSON.stringify(join(root, 'src/recipes/Recipe.ts'))}; export { createNoLifecycleStatusChecks } from ${JSON.stringify(join(root, 'src/parity/no-lifecycle-status.ts'))};\n`);
  bundleSrc({ entryPoints: [entry], outfile: bundled });
  const { Recipe, createNoLifecycleStatusChecks } = await import(bundled);
  class TestRecipe extends Recipe {
    metadata = { id: 'test', name: 'test', description: '', dependencies: [], commands: [], publicRuleIds: [] };
    checks = createNoLifecycleStatusChecks();
    init(ctx) { return this.initializeOwnedChecks(ctx); }
    printNextSteps() {}
  }
  const dir = join(work, 'init'), home = join(work, 'home-init'); mkdirSync(dir); mkdirSync(home);
  const path = join(dir, '.project.json'); writeFileSync(path, original);
  const ctx = { repoRoot: dir, targetDir: dir, homeDir: home, pjanglerRoot: root, dryRun: false, force: false };
  const report = await new TestRecipe().init(ctx);
  assert.equal(report.ok, true); assert.match(report.logs.join('\n'), /RECONCILIATION REQUIRED.*late writes/);
  const partial = new TestRecipe();
  partial.checks = [{ id: 'partial', audit: () => ({ status: 'fail', fixable: true, summary: 'drift', details: [] }), migrate: () => ({ status: 'partial', changedFiles: [path], summary: 'partial', details: [] }) }];
  const failed = await partial.init(ctx); assert.equal(failed.ok, false); assert.deepEqual(failed.changedFiles, [path]); assert.deepEqual(failed.phases[0].changedFiles, [path]);
  const raceDir = join(work, 'init-race'), raceHome = join(work, 'home-init-race'); mkdirSync(raceDir); mkdirSync(raceHome);
  const racePath = join(raceDir, '.project.json'); writeFileSync(racePath, original);
  const runner = join(work, 'init-runner.mjs');
  writeFileSync(runner, `import { Recipe, createNoLifecycleStatusChecks } from ${JSON.stringify(bundled)};\nclass R extends Recipe { metadata={id:'test'}; checks=createNoLifecycleStatusChecks(); init(c){return this.initializeOwnedChecks(c)} printNextSteps(){} }\nconsole.log(JSON.stringify(await new R().init(${JSON.stringify({ ...ctx, repoRoot: raceDir, targetDir: raceDir, homeDir: raceHome })})));\n`);
  const child = spawnSync(process.execPath, [runner], { cwd: work, encoding: 'utf8', env: hermeticEnv({ HOME: raceHome, NODE_OPTIONS: `--require=${join(root, 'tests/helpers/pjan-251-refusal-interleave.cjs')}`, PJAN251_MANIFEST: racePath, PJAN251_WRITER: 'after-publish' }) });
  assert.equal(child.status, 0, child.stderr);
  const realPartial = JSON.parse(child.stdout);
  assert.equal(realPartial.ok, false); assert.deepEqual(realPartial.changedFiles, [racePath]); assert.deepEqual(realPartial.phases[0].changedFiles, [racePath]);
  assert.match(realPartial.errors.join('\n'), /reconciliation required/);
});
