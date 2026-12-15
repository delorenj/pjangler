import './helpers/hermetic-suite.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const item = JSON.parse(result.stdout).results.find(item => item.id === 'project.no-lifecycle-status');
  assert.equal(item.status, 'blocked', result.stdout + result.stderr);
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
  assert.equal(readFileSync(join(recovery, 'original'), 'utf8'), original);
  assert.equal(readFileSync(path, 'utf8'), original.replace(',"status":"active"', ''));
  assert.equal(run().status, 'noop');
});
