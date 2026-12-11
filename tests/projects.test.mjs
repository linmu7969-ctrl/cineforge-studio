import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { importImage } from '../server/assets.mjs';
import sharp from 'sharp';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'project-store-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}

function asset(store, values = {}) {
  const id = randomUUID(), path = join(store.assetDirectory, id + '.png');
  writeFileSync(path, 'preserved-image');
  return store.registerAsset({ name: 'reference.png', path, mime: 'image/png', width: 2, height: 2, ...values });
}

test('legacy WAL data is backed up before project migration and reopening is idempotent', t => {
  const root = mkdtempSync(join(tmpdir(), 'project-migration-'));
  mkdirSync(join(root, 'assets'));
  const path = join(root, 'assets', 'original.png');
  writeFileSync(path, 'original-image');
  const legacy = new DatabaseSync(join(root, 'workbench.sqlite'));
  legacy.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE assets (id TEXT PRIMARY KEY,name TEXT,path TEXT UNIQUE,mime TEXT,width INTEGER,height INTEGER,sha256 TEXT,role TEXT,provenance TEXT,created_at TEXT);
    CREATE TABLE shots (id TEXT PRIMARY KEY,title TEXT,aspect TEXT,scene_prompt TEXT DEFAULT '',actor_prompt TEXT DEFAULT '',scene_version INTEGER DEFAULT 0,scene_asset_id TEXT,scene_frame INTEGER DEFAULT 0,approved_scene_version INTEGER,actor_asset_id TEXT,status TEXT DEFAULT 'draft',node_layout TEXT DEFAULT '{}',video_mode TEXT DEFAULT 'first',created_at TEXT,updated_at TEXT);
    INSERT INTO shots(id,title,aspect,scene_version,scene_asset_id,approved_scene_version,status,node_layout,created_at,updated_at)
      VALUES ('old-shot','原镜头','9:16',7,'old-asset',7,'scene_approved','{"scene":{"x":14,"y":28}}','2026-01-01','2026-01-02');`);
  legacy.prepare('INSERT INTO assets VALUES (?,?,?,?,?,?,?,?,?,?)').run('old-asset', '原图', path, 'image/png', 2, 2,
    createHash('sha256').update(readFileSync(path)).digest('hex'), 'reference', '{}', '2026-01-01');
  const before = legacy.prepare('SELECT * FROM shots').get();
  let store;
  t.after(() => { store?.close(); legacy.close(); rmSync(root, { recursive: true, force: true }); });
  store = createStore({ root });
  const projects = store.listProjects();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, '吞声');
  assert.equal(store.getShot('old-shot').projectId, projects[0].id);
  assert.equal(store.getAsset('old-asset').projectId, projects[0].id);
  assert.equal(store.getShot('old-shot').sceneVersion, 7);
  assert.equal(store.getShot('old-shot').approvedSceneVersion, 7);
  assert.deepEqual(store.getShot('old-shot').nodeLayout, { scene: { x: 14, y: 28 } });
  const backups = readdirSync(join(root, 'backups')).filter(name => name.endsWith('.sqlite'));
  assert.equal(backups.length, 1);
  const backup = new DatabaseSync(join(root, 'backups', backups[0]), { readOnly: true });
  try {
    assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(backup.prepare('SELECT * FROM shots').get(), before);
    assert.equal(backup.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='projects'").get().n, 0);
    assert.equal(backup.prepare('SELECT id FROM assets').get().id, 'old-asset');
  } finally { backup.close(); }
  store.close();
  store = createStore({ root });
  assert.equal(store.listProjects().length, 1);
  assert.equal(readdirSync(join(root, 'backups')).length, 1);
  assert.equal(readFileSync(path, 'utf8'), 'original-image');
});

test('project lists and layouts isolate shots and imported images while no-project calls stay compatible', async t => {
  const store = fixture(t), original = store.listProjects()[0], other = store.createProject({ name: '新项目' });
  const a = store.createShot({ title: '旧镜头' }), b = store.createShot({ title: '新镜头', projectId: other.id });
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#456' } }).png().toBuffer();
  const image = await importImage(store, { bytes, projectId: other.id });
  assert.equal(a.projectId, original.id);
  assert.equal(image.projectId, other.id);
  assert.deepEqual(store.listShots(other.id).map(s => s.id), [b.id]);
  assert.deepEqual(store.listAssets(original.id), []);
  assert.equal(store.listShots().length, 2);
  assert.equal(store.listAssets().length, 1);
  const positions = { ['shot:' + b.id]: { x: 123, y: -22 }, ['shared:asset:' + image.id]: { x: 44, y: 50 } };
  assert.deepEqual(store.saveProjectLayout(other.id, positions).layout, positions);
  assert.deepEqual(store.getProject(original.id).layout, {});
  assert.throws(() => store.saveProjectLayout(other.id, { node: { x: Infinity, y: 0 } }), /位置/);
  assert.throws(() => store.createShot({ title: '无效', projectId: 'missing' }), /项目/);
  assert.throws(() => store.createProject({ name: ' ' }), /名称/);
});

test('generated asset ownership comes from run or Blender shot provenance and conflicting ownership is rejected', t => {
  const store = fixture(t), p = store.createProject({ name: '生成项目' });
  const shot = store.createShot({ title: '生成镜头', projectId: p.id }), run = store.claimRun(shot.id, 'scene');
  const generated = asset(store, { provenance: { source: 'gpt-web', runId: run.id } });
  assert.equal(generated.projectId, p.id);
  assert.equal(asset(store, { provenance: { source: 'blender-whitebox', shotId: shot.id } }).projectId, p.id);
  assert.throws(() => asset(store, { projectId: store.listProjects()[0].id, provenance: { runId: run.id } }), /项目/);
  assert.equal(asset(store, { provenance: { runId: 'legacy-unresolved', shotId: 'legacy-unknown' } }).projectId, store.listProjects()[0].id);
  const foreign = asset(store);
  assert.throws(() => store.finishRun(run.id, { status: 'completed', resultAssetId: foreign.id }), /项目/);
  store.finishRun(run.id, { status: 'completed', resultAssetId: generated.id });
  assert.throws(() => store.linkAsset(shot.id, foreign.id, 'identity'), /项目/);
  assert.throws(() => store.setScene(shot.id, { assetId: foreign.id }), /项目/);
});

test('archive keeps files, references, versions and old pipelines while rejecting new archived-image bindings', t => {
  const store = fixture(t), shot = store.createShot({ title: '回收镜头' }), image = asset(store);
  store.linkAsset(shot.id, image.id, 'identity');
  const candidate = store.setScene(shot.id, { assetId: image.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const archived = store.archiveAsset(image.id);
  assert.ok(archived.deletedAt);
  assert.equal(store.listAssets().length, 0);
  assert.equal(store.getShotAssets(shot.id)[0].id, image.id);
  assert.ok(store.getShotAssets(shot.id)[0].deletedAt);
  assert.equal(existsSync(store.getAsset(image.id).path), true);
  assert.equal(store.getShot(shot.id).approvedSceneVersion, candidate.sceneVersion);
  const another = store.createShot({ title: '新镜头' });
  assert.throws(() => store.linkAsset(another.id, image.id, 'identity'), /回收站/);
  assert.throws(() => store.setScene(another.id, { assetId: image.id }), /回收站/);
  const run = store.claimRun(shot.id, 'actor');
  assert.equal(run.inputs.references[0].id, image.id);
  assert.throws(() => store.archiveShot(shot.id), /任务/);
  store.markSubmitted(run.id);
  store.finishRun(run.id, { status: 'failed' });
  assert.throws(() => store.archiveShot(shot.id), /任务/);
  store.resolveInterruptedRun(run.id, 'failed_confirmed');
  const removed = store.archiveShot(shot.id);
  assert.ok(removed.deletedAt);
  assert.equal(store.listShots().some(s => s.id === shot.id), false);
  const trash = store.getProjectTrash(shot.projectId);
  assert.equal(trash.shots[0].id, shot.id);
  assert.equal(trash.assets[0].id, image.id);
  assert.equal(store.restoreShot(shot.id).deletedAt, null);
  assert.equal(store.restoreAsset(image.id).deletedAt, null);
  assert.equal(store.getShotAssets(shot.id)[0].id, image.id);
});
