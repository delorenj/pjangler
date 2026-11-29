import { SUITE_GRANTS } from "./helpers/hermetic-suite.mjs";
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, renameSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildSync } from 'esbuild';
import pg from 'pg';
import { hermeticEnv } from './helpers/hermetic-env.mjs';

const root = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'pjan-80-registry-'));
const database = `pjan80_${process.pid}_${Date.now()}`;
// The registry service reaches the same Postgres this suite does: this suite's
// SUITE_PASSTHROUGH grants (the PG* connection settings) are forwarded from the
// one registry (PJAN-198); the fixture pins the host and the database.
const env = hermeticEnv({ PGHOST: process.env.PGHOST ?? '/var/run/postgresql', PGDATABASE: database, PJ_REGISTRY_PORT: '0' }, { pass: SUITE_GRANTS });

// PJAN-198 (acceptance 3): the PG settings must reach the service CHILD, not
// just this suite — proven with planted, non-secret sentinels read back from
// inside a spawned child, through an env built exactly the way the service's
// env above is built (same helper, same SUITE_GRANTS). A name the registry
// does not grant must not survive the same construction.
{
  const planted = { PGPORT: '55987', PGUSER: 'pjan198_sentinel_user', PGPASSWORD: 'pjan198-sentinel-not-a-credential', PJAN198_UNGRANTED: 'pjan-198-ungranted-sentinel' };
  const saved = {};
  for (const [name, value] of Object.entries(planted)) { saved[name] = process.env[name]; process.env[name] = value; }
  const probeEnv = hermeticEnv({}, { pass: SUITE_GRANTS });
  for (const name of Object.keys(planted)) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({ PGPORT: process.env.PGPORT ?? null, PGUSER: process.env.PGUSER ?? null, PGPASSWORD: process.env.PGPASSWORD ?? null, PJAN198_UNGRANTED: process.env.PJAN198_UNGRANTED ?? null }))'], { env: probeEnv, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  const received = JSON.parse(probe.stdout);
  for (const name of ['PGPORT', 'PGUSER', 'PGPASSWORD']) assert.equal(received[name], planted[name], `${name} must reach a service child`);
  assert.equal(received.PJAN198_UNGRANTED, null, 'an ungranted name must not reach a service child');
  console.log('ok   PG sentinels reach a spawned service child; ungranted names do not');
}
const admin = new pg.Client({ host: env.PGHOST, database: process.env.PJ_TEST_ADMIN_DATABASE ?? 'postgres' });
let child;
let db;
let output = '';
let url;
const manifest = (name, data) => {
  const dir = join(temp, name); mkdirSync(dir, { recursive: true });
  const path = join(dir, '.project.json'); writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`); return path;
};
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
async function request(path = '/v1/registry', method = 'GET', data) {
  const response = await fetch(`${url}${path}`, { method, ...(data === undefined ? {} : { body: JSON.stringify(data), headers: { 'content-type': 'application/json' } }) });
  return { status: response.status, data: await response.json() };
}
async function launch(entry) {
  output = ''; url = undefined;
  child = spawn(process.execPath, [entry], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  for (let i = 0; i < 100; i++) {
    url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (url) break;
    if (child.exitCode !== null) throw new Error(output);
    await delay(50);
  }
  assert.ok(url, output); assert.equal((await ok('/health')).ok, true);
}
async function ok(path, method, data) {
  const result = await request(path, method, data); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data;
}
try {
  await admin.connect(); await admin.query(`CREATE DATABASE "${database}"`);
  db = new pg.Client({ host: env.PGHOST, database }); await db.connect();
  await db.query("CREATE TABLE public.projects (id text PRIMARY KEY, payload text); INSERT INTO public.projects VALUES ('legacy','preserve')");
  const entry = join(temp, 'service.mjs');
  buildSync({ entryPoints: [join(root, 'src/project-registry-service.ts')], outfile: entry, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  symlinkSync(join(root, 'node_modules'), join(temp, 'node_modules'), 'dir');
  const legacyIndexPath = manifest('legacy-index', { project_id: 'legacy-index' });
  await db.query(`CREATE SCHEMA pjangler_index;
    CREATE TABLE pjangler_index.projects (
      project_id text PRIMARY KEY CHECK (project_id ~ '^[a-z0-9][a-z0-9-]*$'),
      manifest_path text UNIQUE NOT NULL, snapshot jsonb NOT NULL, content_hash text NOT NULL,
      indexed_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'ok', error text)`);
  await db.query('INSERT INTO pjangler_index.projects(project_id,manifest_path,snapshot,content_hash) VALUES($1,$2,$3,$4)', ['legacy-index', legacyIndexPath, { project_id: 'legacy-index' }, 'legacy-hash']);
  await launch(entry);
  assert.equal((await db.query("SELECT atttypid::regtype::text AS type FROM pg_attribute WHERE attrelid='pjangler_index.projects'::regclass AND attname='project_id'")).rows[0].type, 'citext');
  assert.equal((await db.query("SELECT content_hash FROM pjangler_index.projects WHERE project_id='LEGACY-INDEX'")).rows[0].content_hash, 'legacy-hash');
  await ok('/v1/remove', 'POST', { project_id: 'legacy-index' });
  const alpha = manifest('alpha', { project_slug: 'AlPhA', project_name: 'Alpha', custom: { keep: 7 }, ticket_provider: { type: 'plane', board_id: 'uuid-provider' }, notebook: { policy: { capture: true }, binding: { notebook_id: 'notebook:alpha' } } });
  let registry = await ok('/v1/index', 'POST', { manifest_path: alpha });
  assert.equal(read(alpha).project_id, 'alpha'); assert.equal(read(alpha).project_slug, undefined);
  assert.equal(registry.projects.alpha.slug, 'alpha'); assert.equal(registry.projects.alpha.project_id, 'alpha');
  assert.equal((await db.query("SELECT project_id FROM pjangler_index.projects WHERE project_id='ALPHA'")).rows[0].project_id, 'alpha');
  for (const id of ['ALPHA', 'bad-', 'x'.repeat(129)]) {
    await assert.rejects(db.query('INSERT INTO pjangler_index.projects(project_id,manifest_path,snapshot,content_hash) VALUES($1,$2,$3,$4)', [id, `/tmp/direct-${id}/.project.json`, {}, 'invalid']), error => ['23505', '23514'].includes(error.code));
  }
  assert.equal(registry.projects.alpha.custom.keep, 7); assert.equal(registry.projects.alpha.ticket_provider.board_id, 'uuid-provider');
  const duplicate = manifest('duplicate', { project_slug: 'ALPHA', project_name: 'Other' });
  const duplicateBefore = readFileSync(duplicate, 'utf8');
  assert.equal((await request('/v1/index', 'POST', { manifest_path: duplicate })).status, 409);
  assert.equal(readFileSync(duplicate, 'utf8'), duplicateBefore);
  const raceA = manifest('race-a', { project_slug: 'RACE' });
  const raceB = manifest('race-b', { project_slug: 'race' });
  const race = await Promise.all([raceA, raceB].map(manifest_path => request('/v1/index', 'POST', { manifest_path })));
  assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
  assert.equal([read(raceA), read(raceB)].filter(value => value.project_id === 'race').length, 1);
  await ok('/v1/remove', 'POST', { project_id: 'race' });
  const invalid = manifest('invalid', { project_id: 'bad_id' });
  assert.equal((await request('/v1/index', 'POST', { manifest_path: invalid })).status, 422);
  const oldHash = registry.__registry_hashes.alpha;
  write(alpha, { ...read(alpha), project_description: 'direct edit' });
  registry = await ok(); assert.equal(registry.projects.alpha.description, 'direct edit'); assert.notEqual(registry.__registry_hashes.alpha, oldHash);
  const stale = structuredClone(registry);
  write(alpha, { ...read(alpha), project_description: 'newer direct edit', custom: { keep: 7, direct: true } });
  stale.projects.alpha.name = 'Changed name';
  registry = await ok('/v1/registry', 'PUT', stale);
  assert.equal(read(alpha).project_name, 'Changed name'); assert.equal(read(alpha).project_description, 'newer direct edit'); assert.equal(read(alpha).custom.direct, true);
  stale.projects.alpha.description = 'stale conflicting text';
  assert.equal((await request('/v1/registry', 'PUT', stale)).status, 409);
  assert.equal(read(alpha).project_description, 'newer direct edit');
  const concurrentA = await ok(); const concurrentB = structuredClone(concurrentA);
  concurrentA.projects.alpha.description = 'concurrent A'; concurrentB.projects.alpha.description = 'concurrent B';
  const concurrent = await Promise.all([concurrentA, concurrentB].map(snapshot => request('/v1/registry', 'PUT', snapshot)));
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
  registry = await ok(); registry.projects.alpha.description = 'writer already saved';
  write(alpha, { ...read(alpha), project_description: 'writer already saved' });
  await ok('/v1/registry', 'PUT', registry);
  registry = await ok(); registry.projects.alpha.notebook = { notebook_id: 'notebook:replacement' };
  await ok('/v1/registry', 'PUT', registry);
  assert.deepEqual(read(alpha).notebook.policy, { capture: true }); assert.equal(read(alpha).notebook.binding.notebook_id, 'notebook:replacement');
  registry = await ok(); registry.projects.alpha.notebook_policy = { capture: false, user_policy: 'kept' };
  await ok('/v1/registry', 'PUT', registry);
  assert.deepEqual(read(alpha).notebook.policy, { capture: false, user_policy: 'kept' });
  assert.equal(read(alpha).notebook_policy, undefined);
  const valid = readFileSync(alpha, 'utf8');
  write(alpha, { ...read(alpha), source_artifacts: 123 });
  registry = await ok(); assert.equal(registry.__registry_status.alpha.status, 'invalid'); assert.ok(Array.isArray(registry.projects.alpha.source_artifacts));
  writeFileSync(alpha, valid);
  const large = await ok(); large.projects.alpha.description = 'x'.repeat(2 * 1024 * 1024);
  const tooLarge = await request('/v1/registry', 'PUT', large); assert.equal(tooLarge.status, 413); assert.equal(readFileSync(alpha, 'utf8'), valid);
  writeFileSync(alpha, '{bad');
  registry = await ok(); assert.equal(registry.__registry_status.alpha.status, 'invalid'); assert.match(registry.__registry_status.alpha.error, /Malformed/);
  registry.projects.alpha.description = 'cannot overwrite invalid manifest';
  assert.equal((await request('/v1/registry', 'PUT', registry)).status, 422); assert.equal(readFileSync(alpha, 'utf8'), '{bad');
  rmSync(alpha); registry = await ok(); assert.equal(registry.__registry_status.alpha.status, 'missing');
  // A repeated read of an unchanged missing manifest must not rewrite its row (W4-2 I-6: GET is side-effect free).
  const missingXmin = (await db.query("SELECT xmin::text AS x FROM pjangler_index.projects WHERE project_id='alpha'")).rows[0].x;
  registry = await ok(); assert.equal(registry.__registry_status.alpha.status, 'missing');
  assert.equal((await db.query("SELECT xmin::text AS x FROM pjangler_index.projects WHERE project_id='alpha'")).rows[0].x, missingXmin, 'a steady-state GET must not UPDATE a missing row');
  writeFileSync(alpha, valid); registry = await ok('/v1/reindex', 'POST', {}); assert.equal(registry.__registry_status.alpha.status, 'ok');
  const beta = manifest('beta', { project_id: 'beta', project_name: 'Beta' });
  registry = await ok('/v1/index', 'POST', { manifest_path: beta });
  rmSync(beta); registry = await ok(); registry.projects.alpha.name = 'Unaffected by missing beta';
  await ok('/v1/registry', 'PUT', registry); assert.equal(read(alpha).project_name, 'Unaffected by missing beta');
  write(beta, { project_id: 'beta', project_name: 'Beta' });
  registry = await ok(); delete registry.projects.beta;
  await ok('/v1/registry', 'PUT', registry); assert.ok((await ok()).projects.beta, 'absent snapshot rows must not be deleted');
  await ok('/v1/settings', 'POST', { notebook: { provider: 'open-notebook', base_url: 'http://localhost:5055' } });
  assert.equal((await ok()).notebook.provider, 'open-notebook');
  const oldSettings = await ok();
  await ok('/v1/settings', 'POST', { notebook: { provider: 'open-notebook', base_url: 'http://localhost:5056' } });
  oldSettings.projects.alpha.description = 'project change retains newer global settings';
  await ok('/v1/registry', 'PUT', oldSettings);
  assert.equal((await ok()).notebook.base_url, 'http://localhost:5056');
  const beforeRemove = await ok();
  await ok('/v1/remove', 'POST', { project_id: 'BETA' }); assert.equal((await ok()).projects.beta, undefined); assert.equal(read(beta).project_id, 'beta');
  beforeRemove.projects.alpha.name = 'Save after another client removed beta';
  await ok('/v1/registry', 'PUT', beforeRemove); assert.equal((await ok()).projects.beta, undefined);
  beforeRemove.projects.beta.description = 'cannot resurrect';
  assert.equal((await request('/v1/registry', 'PUT', beforeRemove)).status, 409); assert.equal((await ok()).projects.beta, undefined);
  const settingsBefore = await ok();
  assert.equal((await request('/v1/settings', 'POST', { notebook: { base_url: 'https://user:password@example.com' } })).status, 422);
  assert.deepEqual((await ok()).notebook, settingsBefore.notebook);
  const deleteSettings = await ok(); delete deleteSettings.notebook;
  await ok('/v1/registry', 'PUT', deleteSettings); assert.equal((await ok()).notebook, undefined);
  await ok('/v1/settings', 'POST', { notebook: { base_url: 'http://localhost:5055' } });
  const staleDelete = await ok(); delete staleDelete.notebook;
  await ok('/v1/settings', 'POST', { notebook: { base_url: 'http://localhost:5056' } });
  assert.equal((await request('/v1/registry', 'PUT', staleDelete)).status, 409);
  assert.equal((await ok()).notebook.base_url, 'http://localhost:5056');
  const moveOld = manifest('move-old', { project_id: 'move' });
  await ok('/v1/index', 'POST', { manifest_path: moveOld });
  const moveNew = manifest('move-new', { project_id: 'move' });
  assert.equal((await request('/v1/index', 'POST', { manifest_path: moveNew })).status, 409);
  rmSync(moveOld);
  registry = await ok('/v1/index', 'POST', { manifest_path: moveNew }); assert.equal(registry.__registry_status.move.manifest_path, moveNew);
  const broken = manifest('broken-path', { project_id: 'broken-path' });
  await ok('/v1/index', 'POST', { manifest_path: broken });
  const brokenDir = join(temp, 'broken-path'); const movedDir = join(temp, 'broken-parent');
  renameSync(brokenDir, movedDir); writeFileSync(brokenDir, 'not a directory');
  registry = await ok(); assert.equal(registry.__registry_status['broken-path'].status, 'missing'); assert.equal(registry.__registry_status.alpha.status, 'ok');
  rmSync(brokenDir); symlinkSync(brokenDir, brokenDir);
  registry = await ok(); assert.equal(registry.__registry_status['broken-path'].status, 'invalid');
  rmSync(brokenDir); renameSync(movedDir, brokenDir);
  chmodSync(brokenDir, 0);
  try { if (process.getuid?.() !== 0) assert.equal((await ok()).__registry_status['broken-path'].status, 'invalid'); }
  finally { chmodSync(brokenDir, 0o755); }
  assert.equal((await ok()).__registry_status['broken-path'].status, 'ok');
  const gamma = manifest('gamma', { project_id: 'gamma', project_name: 'Manifest wins', unknown: 'retain' });
  registry = await ok(); registry.projects.gamma = { project_id: 'gamma', slug: 'gamma', repo_path: join(temp, 'gamma'), name: 'Legacy name', description: 'Legacy description', agents: {}, status: 'archived', template: { custom: true }, source_artifacts: [{ kind: 'skill', path: '/artifact' }], created_at: '2026-01-01', updated_at: '2026-01-02', extra_legacy: 'keep' };
  await ok('/v1/registry', 'PUT', registry);
  assert.equal(read(gamma).project_name, 'Manifest wins'); assert.equal(read(gamma).project_description, 'Legacy description'); assert.equal(read(gamma).extra_legacy, 'keep'); assert.equal(read(gamma).status, 'archived'); assert.equal(read(gamma).unknown, 'retain');
  // PJAN-26: the explicit registry backfill touches every indexed record, not manifests.
  const planned = manifest('planned-status', { project_id: 'planned-status', status: 'planned', ticket_provider: { type: 'plane', state: 'linked' }, agents: { worker: { provisioning_state: 'provisioned' } } });
  const active = manifest('active-status', { project_id: 'active-status', status: 'active' });
  const absent = manifest('absent-status', { project_id: 'absent-status' });
  const nullable = manifest('null-status', { project_id: 'null-status' });
  for (const path of [planned, active, absent, nullable]) await ok('/v1/index', 'POST', { manifest_path: path });
  await db.query("UPDATE pjangler_index.projects SET snapshot=snapshot-'status' WHERE project_id='absent-status'");
  await db.query("UPDATE pjangler_index.projects SET snapshot=jsonb_set(snapshot,'{status}','null'::jsonb) WHERE project_id='null-status'");
  const beforeStatus = (await db.query('SELECT project_id,manifest_path,snapshot,content_hash,indexed_at,status,error FROM pjangler_index.projects ORDER BY project_id')).rows;
  const originalManifests = new Map([planned, active, absent, nullable, gamma].map(path => [path, readFileSync(path)]));
  const preview = await ok('/v1/project-status-migration', 'POST', { apply: false });
  assert.equal(preview.registry, 'pjangler_index.projects');
  assert.equal(preview.total, beforeStatus.length);
  assert.deepEqual(preview.affected.filter(item => ['planned-status', 'active-status', 'absent-status', 'null-status', 'gamma'].includes(item.project_id)), [
    { project_id: 'absent-status', old_status: null, new_status: 'active' },
    { project_id: 'gamma', old_status: 'archived', new_status: 'active' },
    { project_id: 'null-status', old_status: null, new_status: 'active' },
    { project_id: 'planned-status', old_status: 'planned', new_status: 'active' },
  ]);
  assert.deepEqual((await db.query('SELECT project_id,manifest_path,snapshot,content_hash,indexed_at,status,error FROM pjangler_index.projects ORDER BY project_id')).rows, beforeStatus, 'preview must not write rows');
  assert.equal((await request('/v1/project-status-migration', 'POST', { apply: 'yes' })).status, 400);
  const applied = await ok('/v1/project-status-migration', 'POST', { apply: true });
  assert.deepEqual(applied.affected, preview.affected);
  const migrated = (await db.query('SELECT project_id,manifest_path,snapshot,content_hash,indexed_at,status,error FROM pjangler_index.projects ORDER BY project_id')).rows;
  assert.equal(migrated.length, beforeStatus.length);
  for (let i = 0; i < migrated.length; i++) {
    assert.equal(migrated[i].snapshot.status, 'active');
    const originalStatus = beforeStatus[i].snapshot.status;
    const reconstructed = { ...migrated[i], snapshot: { ...migrated[i].snapshot } };
    if (Object.hasOwn(beforeStatus[i].snapshot, 'status')) reconstructed.snapshot.status = originalStatus;
    else delete reconstructed.snapshot.status;
    assert.deepEqual(reconstructed, beforeStatus[i], 'all non-status columns and snapshot fields survive');
  }
  assert.equal((await ok('/v1/project-status-migration', 'POST', { apply: true })).affected.length, 0);
  assert.deepEqual((await db.query('SELECT project_id,manifest_path,snapshot,content_hash,indexed_at,status,error FROM pjangler_index.projects ORDER BY project_id')).rows, migrated, 'repeat apply must not update rows');
  for (const [path, text] of originalManifests) assert.deepEqual(readFileSync(path), text, 'backfill must not rewrite repo manifests');
  registry = await ok(); assert.equal(registry.projects['planned-status'].ticket_provider.state, 'linked'); assert.equal(registry.projects['planned-status'].agents.worker.provisioning_state, 'provisioned');
  assert.equal(registry.projects.gamma.status, 'active'); assert.equal(read(gamma).status, 'archived');
  registry.projects.gamma.description = 'unrelated post-migration edit';
  await ok('/v1/registry', 'PUT', registry);
  assert.equal(read(gamma).status, 'archived', 'ordinary unrelated save must not rewrite manifest status');
  assert.equal((await ok()).projects.gamma.status, 'active', 'index refresh must preserve migrated status');
  write(gamma, { ...read(gamma), project_description: 'direct post-migration edit' });
  const postEdit = await ok();
  assert.equal(postEdit.projects.gamma.status, 'active', 'direct manifest reindex must preserve migrated status');
  const oldSnapshot = structuredClone(postEdit);
  oldSnapshot.projects.gamma.description = 'old snapshot unrelated change';
  await ok('/v1/registry', 'PUT', oldSnapshot);
  assert.equal((await ok()).projects.gamma.status, 'active', 'unrelated snapshot save cannot undo the backfill');
  const beforeMigration = await ok();
  await ok('/v1/project-status-migration', 'POST', { apply: true });
  write(gamma, { ...read(gamma), status: 'archived' });
  beforeMigration.projects.gamma.description = 'pre-migration snapshot metadata';
  await ok('/v1/registry', 'PUT', beforeMigration);
  assert.equal(read(gamma).status, 'archived', 'metadata-only save cannot overwrite a concurrent direct status edit');
  assert.equal((await ok()).projects.gamma.status, 'active');
  const metadataSnapshot = await ok();
  write(gamma, { ...read(gamma), status: 'paused' });
  metadataSnapshot.projects.gamma.description = 'metadata only with direct status edit';
  await ok('/v1/registry', 'PUT', metadataSnapshot);
  assert.equal((await ok()).projects.gamma.status, 'active', 'metadata-only save must preserve override despite direct status edit');
  const refreshedStatus = await ok(); refreshedStatus.projects.gamma.status = 'archived';
  await ok('/v1/registry', 'PUT', refreshedStatus);
  assert.equal((await ok()).projects.gamma.status, 'archived', 'fresh intentional status edit can replace direct status edit');
  await ok('/v1/project-status-migration', 'POST', { apply: true });
  const staleStatus = structuredClone(await ok());
  write(gamma, { ...read(gamma), status: 'paused' });
  staleStatus.projects.gamma.status = 'archived';
  assert.equal((await request('/v1/registry', 'PUT', staleStatus)).status, 409, 'conflicting direct status edit must fail closed');
  assert.equal(read(gamma).status, 'paused');
  write(gamma, { ...read(gamma), status: 'archived' });
  const statusChoice = await ok(); statusChoice.projects.gamma.status = 'archived';
  await ok('/v1/registry', 'PUT', statusChoice);
  assert.equal((await ok()).projects.gamma.status, 'archived', 'explicit status change releases migration override');
  assert.equal((await db.query("SELECT project_status_override FROM pjangler_index.projects WHERE project_id='gamma'")).rows[0].project_status_override, null);
  const renameMigrated = manifest('rename-migrated', { project_id: 'rename-migrated', status: 'planned' });
  await ok('/v1/index', 'POST', { manifest_path: renameMigrated });
  await ok('/v1/project-status-migration', 'POST', { apply: true });
  write(renameMigrated, { ...read(renameMigrated), project_id: 'renamed-migrated' });
  const afterRename = await ok('/v1/index', 'POST', { manifest_path: renameMigrated });
  assert.equal(afterRename.projects['renamed-migrated'].status, 'active', 'rename preserves registry-only migrated status');
  assert.equal(afterRename.projects['rename-migrated'], undefined);
  console.log('PASS PJAN-26 registry-only migration: preview, all statuses incl archived/missing/null, repeat, manifest/non-status preservation, independent provisioning, refresh, intentional status and rename');
  const symlinkPath = join(temp, 'symlink'); mkdirSync(symlinkPath); symlinkSync(alpha, join(symlinkPath, '.project.json'));
  assert.equal((await request('/v1/index', 'POST', { manifest_path: join(symlinkPath, '.project.json') })).status, 422);
  // Force the index transaction to fail after the manifest rename, then prove retry convergence.
  await db.query(`CREATE FUNCTION pjangler_index.reject_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected index failure'; END $$;
    CREATE TRIGGER reject_update BEFORE UPDATE ON pjangler_index.projects FOR EACH ROW EXECUTE FUNCTION pjangler_index.reject_update()`);
  registry = await ok(); registry.projects.alpha.description = 'saved despite index failure';
  const failed = await request('/v1/registry', 'PUT', registry); assert.equal(failed.status, 503); assert.equal(failed.data.code, 'index_stale');
  assert.match(failed.data.error, /Retry the same save/);
  assert.doesNotMatch(failed.data.error, /same save or reindex/);
  assert.equal(read(alpha).project_description, 'saved despite index failure');
  await db.query('DROP TRIGGER reject_update ON pjangler_index.projects');
  await ok('/v1/registry', 'PUT', registry); assert.equal((await ok()).projects.alpha.description, 'saved despite index failure');
  const registeredPaths = Object.values((await ok()).__registry_status).map(status => status.manifest_path);
  const receipt = join(temp, 'discovery-receipt.json'); write(receipt, { projects: registeredPaths.map(manifest_path => ({ manifest_path })) });
  await db.query('DELETE FROM pjangler_index.projects'); assert.deepEqual((await ok()).projects, {});
  registry = await ok('/v1/rebuild', 'POST', { receipt_path: receipt }); assert.ok(registry.projects.alpha); assert.ok(registry.projects.gamma);
  await db.query('DELETE FROM pjangler_index.projects');
  registry = await ok('/v1/rebuild', 'POST', { manifest_paths: registeredPaths }); assert.equal(Object.keys(registry.projects).length, registeredPaths.length);
  assert.deepEqual((await db.query('SELECT * FROM public.projects')).rows, [{ id: 'legacy', payload: 'preserve' }]);
  const beforeRestart = (await db.query('SELECT project_id,manifest_path,content_hash FROM pjangler_index.projects ORDER BY project_id')).rows;
  child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve));
  await launch(entry);
  assert.deepEqual((await db.query('SELECT project_id,manifest_path,content_hash FROM pjangler_index.projects ORDER BY project_id')).rows, beforeRestart);
  assert.equal((await db.query("SELECT project_id FROM pjangler_index.projects WHERE project_id='ALPHA'")).rows[0].project_id, 'alpha');
  console.log('PASS PJAN-80 real PostgreSQL registry: citext upgrade/restart, direct SQL casing/constraints, registration, aliases, collisions, direct edits, conflicts, notebook policy, malformed/missing, non-deletion, settings validation/deletion, relocation, stale removal, size limits, path failures, rebuild recovery, symlinks and failure recovery');
  for (const projectId of Object.keys((await ok()).projects)) {
    await ok('/v1/remove', 'POST', { project_id: projectId });
  }
  const boardId = 'eb302959-0eac-48da-8fd5-ae1666bd500f';
  const shared = [
    ['tolt', 'repo:root', false],
    ['tower-of-dumb-things', 'repo:game', true],
    ['lost-things-forge', 'repo:forge', false],
  ];
  const paths = new Map();
  for (const [name, label, isDefault] of shared) {
    const path = manifest(name, {
      project_id: name, project_name: name, agents: {},
      ticket_provider: {
        type: 'plane', workspace: '33god', board_id: boardId, identifier: 'STALE',
        identifier_source: 'provider', identifier_fetched_at: '2026-01-01T00:00:00.000Z',
        board_confirmed_at: '2026-01-01T00:00:00.000Z', state: 'linked',
        scope_label: label, ...(isDefault ? { scope_default: true } : {}),
      },
    });
    paths.set(name, path);
    await ok('/v1/index', 'POST', { manifest_path: path });
  }
  const identityEntry = join(temp, 'identity.mjs');
  buildSync({ entryPoints: [join(root, 'src/project/identity.ts')], outfile: identityEntry, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  const { reconcileProjectIdentity } = await import(identityEntry);
  const fleetPath = join(temp, 'agents-registry.yaml');
  writeFileSync(fleetPath, 'schema_version: 1\nagents: {}\n');
  const options = {
    registryPath: url, hermesRegistryPath: fleetPath, all: true,
    now: new Date('2026-11-28T12:00:00.000Z'),
    fetchBoards: async (workspace) => workspace === '33god'
      ? new Map([[boardId, { id: boardId, workspace, identifier: 'TOLT', name: 'TOLT', archived: false }]]) : new Map(),
  };
  const beforeDry = shared.map(([name]) => readFileSync(paths.get(name), 'utf8'));
  const fleetBefore = readFileSync(fleetPath, 'utf8');
  const dryRows = (await db.query("SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id")).rows;

  const dry = await reconcileProjectIdentity(options);
  assert.equal(dry.ok, true, JSON.stringify(dry.errors));
  assert.deepEqual(shared.map(([name]) => readFileSync(paths.get(name), 'utf8')), beforeDry);
  assert.equal(readFileSync(fleetPath, 'utf8'), fleetBefore);
  assert.deepEqual((await db.query("SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id")).rows, dryRows);
  const sharedApplied = await reconcileProjectIdentity({ ...options, apply: true });
  assert.equal(sharedApplied.ok, true, JSON.stringify(sharedApplied.errors));
  for (const [name, label, isDefault] of shared) {
    const stored = read(paths.get(name)).ticket_provider;
    const indexed = (await ok()).projects[name].ticket_provider;
    const row = (await db.query('SELECT snapshot FROM pjangler_index.projects WHERE project_id=$1', [name])).rows[0].snapshot.ticket_provider;
    for (const entry of [stored, indexed, row]) {
      assert.equal(entry.board_id, boardId); assert.equal(entry.workspace, '33god');
      assert.equal(entry.identifier, 'TOLT'); assert.equal(entry.identifier_source, 'provider');
      assert.equal(entry.identifier_fetched_at, options.now.toISOString());
      assert.equal(entry.board_confirmed_at, options.now.toISOString());
      assert.equal(entry.scope_label, label); assert.equal(entry.scope_default === true, isDefault);
    }
  }
  const stable = shared.map(([name]) => readFileSync(paths.get(name), 'utf8'));
  assert.equal((await reconcileProjectIdentity({ ...options, apply: true })).changes.projects.length, 0);
  const steadyRows = (await db.query("SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id")).rows;
  await ok('/v1/reindex', 'POST', {});
  assert.deepEqual(shared.map(([name]) => readFileSync(paths.get(name), 'utf8')), stable);
  assert.equal((await reconcileProjectIdentity(options)).changes.projects.length, 0);
  assert.deepEqual((await db.query("SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id")).rows, steadyRows);
  console.log('PASS PJAN-200 shared identity: disposable production registry, SQL, manifests, dry/apply/repeat/reindex');
  for (const [suffix, changes, diagnostic] of [
    ['missing', { scope_label: undefined }, /scope_label/],
    ['label', { scope_label: 'repo:game' }, /scope_label/],
    ['default', { scope_label: 'repo:other', scope_default: true }, /scope_default/],
    ['board', { scope_label: 'repo:other', board_id: '11111111-1111-4111-8111-111111111111' }, /different board/],
  ]) {
    const name = `shared-intruder-${suffix}`;
    const path = manifest(name, {
      project_id: name, project_name: name, agents: {},
      ticket_provider: {
        type: 'plane', workspace: '33god', identifier: 'TOLT',
        identifier_source: 'provider', identifier_fetched_at: '2026-01-01T00:00:00.000Z',
        board_confirmed_at: '2026-01-01T00:00:00.000Z', state: 'linked',
        board_id: boardId, ...changes,
      },
    });
    await ok('/v1/index', 'POST', { manifest_path: path });
    const beforeInvalid = shared.map(([projectName]) => readFileSync(paths.get(projectName), 'utf8'));
    const intruderBefore = readFileSync(path, 'utf8');
    const report = await reconcileProjectIdentity({ ...options, apply: true });
    assert.equal(report.ok, false);
    assert.match(report.errors.join(' '), diagnostic);
    assert.equal(readFileSync(path, 'utf8'), intruderBefore);
    assert.deepEqual(shared.map(([projectName]) => readFileSync(paths.get(projectName), 'utf8')), beforeInvalid);
    await ok('/v1/remove', 'POST', { project_id: name });
  }
  console.log('PASS PJAN-200 collision diagnostics: missing/duplicate scope, multiple defaults, different board; recorded evidence unchanged');
  for (const projectId of Object.keys((await ok()).projects)) await ok('/v1/remove', 'POST', { project_id: projectId });
  const workspacePaths = new Map();
  for (const [name, workspace] of [['workspace-one', '33god'], ['workspace-two', 'automaticai']]) {
    const path = manifest(name, {
      project_id: name, project_name: name, agents: {},
      ticket_provider: {
        type: 'plane', workspace, board_id: boardId, identifier: 'TOLT', state: 'linked',
        identifier_source: 'provider', identifier_fetched_at: options.now.toISOString(),
        board_confirmed_at: options.now.toISOString(), scope_label: `repo:${name}`,
      },
    });
    workspacePaths.set(name, path);
    await ok('/v1/index', 'POST', { manifest_path: path });
  }
  const workspaceOptions = {
    ...options,
    fetchBoards: async (workspace) => new Map([[boardId, {
      id: boardId, workspace, identifier: 'TOLT', name: 'TOLT', archived: false,
    }]]),
  };
  const beforeWorkspaces = (await db.query('SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id')).rows;
  const separateWorkspaces = await reconcileProjectIdentity({ ...workspaceOptions, apply: true });
  assert.equal(separateWorkspaces.ok, true, JSON.stringify(separateWorkspaces.errors));
  assert.ok(separateWorkspaces.projects.every((project) => project.status === 'linked'));
  assert.equal(separateWorkspaces.changes.projects.length, 0);
  for (const [name, workspace] of [['workspace-one', '33god'], ['workspace-two', 'automaticai']]) {
    for (const provider of [read(workspacePaths.get(name)).ticket_provider, (await ok()).projects[name].ticket_provider,
      (await db.query('SELECT snapshot FROM pjangler_index.projects WHERE project_id=$1', [name])).rows[0].snapshot.ticket_provider]) {
      assert.equal(provider.workspace, workspace);
      assert.equal(provider.board_id, boardId);
      assert.equal(provider.identifier, 'TOLT');
    }
  }
  assert.deepEqual((await db.query('SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id')).rows, beforeWorkspaces);
  console.log('PASS PJAN-200 same board-id text in separate workspaces remains linked through disposable service');
  const projectEntry = join(temp, 'project.mjs');
  buildSync({ entryPoints: [join(root, 'src/project/index.ts')], outfile: projectEntry, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  const { planProjectInit } = await import(projectEntry);
  const planInput = (name, targetDir) => ({
    name, targetDir, registryPath: url, pjanglerRoot: root, projectSlug: name,
    skipPlane: true, provisionTicketBoard: false, scaffold: false,
  });
  for (const projectId of Object.keys((await ok()).projects)) await ok('/v1/remove', 'POST', { project_id: projectId });
  const normalizedClaim = (name, board, label, isDefault = false, identifier = 'TOLT') => ({
    project_id: name, project_name: name, agents: {},
    ticket_provider: {
      type: 'plane', workspace: '33god', board_id: board, identifier,
      identifier_source: 'provider', identifier_fetched_at: '2026-01-01T00:00:00.000Z',
      board_confirmed_at: '2026-01-01T00:00:00.000Z', state: 'linked',
      ...(label ? { scope_label: label } : {}), ...(isDefault ? { scope_default: true } : {}),
    },
  });
  await ok('/v1/index', 'POST', { manifest_path: manifest('existing-solo', normalizedClaim('existing-solo', `${boardId} `, '', false, 'STALE')) });
  const undeclaredTarget = join(temp, 'init-undeclared'); mkdirSync(undeclaredTarget);
  writeFileSync(join(undeclaredTarget, '.project.json'), `${JSON.stringify(normalizedClaim('init-undeclared', boardId, '', false, 'OTHER'))}\n`);
  assert.throws(() => planProjectInit(planInput('init-undeclared', undeclaredTarget)), /Project board_id already registered/);
  await ok('/v1/remove', 'POST', { project_id: 'existing-solo' });
  for (const [name, board, label] of [['existing-one', `${boardId} `, 'repo:one'], ['existing-two', ` ${boardId}`, 'repo:two']]) {
    await ok('/v1/index', 'POST', { manifest_path: manifest(name, normalizedClaim(name, board, label, true)) });
  }
  const intruderTarget = join(temp, 'init-intruder'); mkdirSync(intruderTarget);
  writeFileSync(join(intruderTarget, '.project.json'), `${JSON.stringify(normalizedClaim('init-intruder', boardId, 'repo:three'))}\n`);
  const beforeInit = (await db.query('SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id')).rows;
  assert.throws(() => planProjectInit(planInput('init-intruder', intruderTarget)), /Project board_id already registered/);
  assert.deepEqual((await db.query('SELECT project_id, content_hash, xmin::text AS version FROM pjangler_index.projects ORDER BY project_id')).rows, beforeInit);
  console.log('PASS PJAN-200 init rejects whitespace-normalized undeclared and full-group default conflicts through disposable service');
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); }
  if (db) await db.end();
  if (admin._connected) { await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`); await admin.end(); }
  rmSync(temp, { recursive: true, force: true });
}
