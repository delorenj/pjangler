import './helpers/hermetic-suite.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, after } from 'node:test';
import { hermeticEnv, hermeticScratch } from './helpers/hermetic-env.mjs';

const root = resolve(import.meta.dirname, '..');
const work = hermeticScratch('pjan-251-refusal');
after(() => rmSync(work, { recursive: true, force: true }));
for (const writer of ['inplace', 'replace']) test(`real CLI refuses stale rewrite with ${writer} writer`, () => {
  const dir = join(work, writer); mkdirSync(dir);
  assert.equal(spawnSync('git', ['init', '-q', dir], { env: hermeticEnv() }).status, 0);
  const path = join(dir, '.project.json');
  writeFileSync(path, '{"project_id":"race","status":"active","custom":{"id":9007199254740993,"notation":1.2300e+45,"concurrent":"old"}}\n');
  const result = spawnSync(process.execPath, [join(root, 'dist/index.js'), 'migrate', 'project.no-lifecycle-status', dir, '--json'], {
    cwd: work,
    encoding: 'utf8',
    env: hermeticEnv({ NODE_OPTIONS: `--require=${join(root, 'tests/helpers/pjan-251-refusal-interleave.cjs')}`, PJAN251_MANIFEST: path, PJAN251_WRITER: writer, GIT_CEILING_DIRECTORIES: work }),
  });
  const body = JSON.parse(result.stdout);
  assert.equal(body.results.find(item => item.id === 'project.no-lifecycle-status').status, 'blocked');
  assert.equal(readFileSync(path, 'utf8'), '{"project_id":"race","status":"active","custom":{"id":9007199254740993,"notation":1.2300e+45,"concurrent":"new"}}\n');
});
