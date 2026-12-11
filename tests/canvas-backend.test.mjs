import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHttpServer } from '../server/http.mjs';
import { createWorkbenchMcp } from '../server/mcp.mjs';
import { createStore } from '../server/store.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'canvas-backend-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}

function reference(store, projectId) {
  const path = join(store.assetDirectory, `${randomUUID()}.png`);
  writeFileSync(path, 'reference-image');
  return store.registerAsset({ name: 'reference.png', path, mime: 'image/png', width: 2, height: 2, projectId });
}

async function running(t, store) {
  const server = createHttpServer({ store });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

const json = (value, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

test('free canvas links are saved per project and can be removed independently', async t => {
  const store = fixture(t);
  const [project] = store.listProjects();
  const other = store.createProject({ name: '另一个项目' });
  store.saveProjectCanvasPrefs(project.id, { showMiniMap: false });
  const base = await running(t, store);
  const endpoint = `${base}/api/projects/${project.id}/canvas-links`;
  const link = { source: 'shot:a:video-missing', target: 'shot:b:prompt' };
  const reversed = { source: link.target, target: link.source };
  const save = body => fetch(endpoint, json(body, 'PUT'));
  const added = await save({ ...link, linked: true });
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), [link]);
  assert.equal((await save({ ...link, linked: true })).status, 200);
  assert.equal((await save({ ...reversed, linked: true })).status, 200);
  assert.equal((await save({ ...link, target: link.source, linked: true })).status, 400);
  assert.equal((await save({ ...link, linked: false })).status, 200);
  assert.deepEqual(store.getProject(project.id).canvasPrefs, { showMiniMap: false, manualLinks: [reversed] });
  assert.deepEqual(store.getProject(other.id).canvasPrefs, {});
});

test('existing projects gain empty canvas preferences without creating a backup', t => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-migration-'));
  const db = new DatabaseSync(join(root, 'workbench.sqlite'));
  let store;
  t.after(() => { store?.close(); rmSync(root, { recursive: true, force: true }); });
  try {
    db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO projects VALUES ('existing', '旧项目', '{"node":{"x":1,"y":2}}', '2026-01-01', '2026-01-02');`);
  } finally { db.close(); }
  store = createStore({ root });
  assert.deepEqual(store.getProject('existing'), {
    id: 'existing', name: '旧项目', layout: { node: { x: 1, y: 2 } }, canvasPrefs: {},
    createdAt: '2026-01-01', updatedAt: '2026-01-02',
  });
  const updated = store.saveProjectCanvasPrefs('existing', { statusFilter: 'all' });
  assert.ok(updated.updatedAt > '2026-01-02');
  store.close();
  store = createStore({ root });
  assert.deepEqual(store.getProject('existing'), updated);
  assert.equal(existsSync(join(root, 'backups')), false);
});

test('canvas preferences merge per project and preserve layout', t => {
  const store = fixture(t);
  const [original] = store.listProjects();
  const project = store.createProject({ name: '画布设置' });
  const layout = { node: { x: 4, y: 9 } };
  store.saveProjectLayout(project.id, layout);
  assert.deepEqual(project.canvasPrefs, {});
  const collapsedShots = Array.from({ length: 500 }, (_, i) => `shot-${i}`);
  store.saveProjectCanvasPrefs(project.id, { collapseHistory: true, showMiniMap: false, collapsedShots });
  store.saveProjectCanvasPrefs(project.id, { statusFilter: 'waiting' });
  const merged = store.saveProjectCanvasPrefs(project.id, { statusFilter: 'running', collapseHistory: false });
  assert.deepEqual(merged.canvasPrefs, { collapseHistory: false, showMiniMap: false, collapsedShots, statusFilter: 'running' });
  assert.deepEqual(merged.layout, layout);
  assert.deepEqual(store.getProject(original.id).canvasPrefs, {});
  assert.deepEqual(store.saveProjectCanvasPrefs(project.id, {}).canvasPrefs, merged.canvasPrefs);
});

test('invalid canvas preferences leave saved preferences intact', t => {
  const store = fixture(t);
  const [project] = store.listProjects();
  const saved = store.saveProjectCanvasPrefs(project.id, { collapseHistory: true, statusFilter: 'failed' });
  const badPrefs = [undefined, null, [], 1, new Date(), { unknown: true }, JSON.parse('{"__proto__":true}'),
    { collapseHistory: 'true' }, { showMiniMap: 1 }, { statusFilter: 'completed' }, { collapsedShots: 'shot' },
    { collapsedShots: [''] }, { collapsedShots: [2] }, { collapsedShots: Array(1) }, { collapsedShots: Array(501).fill('shot') }];
  for (const prefs of badPrefs) assert.throws(() => store.saveProjectCanvasPrefs(project.id, prefs), { message: '画布偏好设置无效' });
  assert.deepEqual(store.getProject(project.id), saved);
  assert.throws(() => store.saveProjectCanvasPrefs('missing', {}), /未找到项目/);
});

test('batch linking deduplicates shot IDs in request order and can be retried', t => {
  const store = fixture(t);
  const first = store.createShot({ title: '镜头一' }), second = store.createShot({ title: '镜头二' });
  const asset = reference(store, first.projectId);
  store.linkAsset(first.id, asset.id, 'lighting');
  const input = { assetId: asset.id, shotIds: [second.id, first.id, second.id], role: 'lighting' };
  const expected = { assetId: asset.id, role: 'lighting', linkedShotIds: [second.id, first.id], count: 2 };
  assert.deepEqual(store.batchLinkAsset(first.projectId, input), expected);
  assert.deepEqual(store.batchLinkAsset(first.projectId, input), expected);
  for (const shot of [first, second]) {
    assert.deepEqual(store.getShotAssets(shot.id).map(ref => [ref.id, ref.usageRole]), [[asset.id, 'lighting']]);
  }
});

test('batch linking rejects invalid, cross-project, archived and busy targets atomically', t => {
  const store = fixture(t);
  const first = store.createShot({ title: '可绑定' });
  const projectId = first.projectId;
  const other = store.createProject({ name: '其他项目' });
  const foreign = store.createShot({ title: '其他项目镜头', projectId: other.id });
  const archived = store.createShot({ title: '归档镜头' });
  const busy = store.createShot({ title: '执行中镜头' });
  const image = reference(store, projectId), archivedImage = reference(store, projectId), foreignImage = reference(store, other.id);
  store.archiveShot(archived.id);
  store.archiveAsset(archivedImage.id);
  const run = store.claimRun(busy.id, 'scene');
  const input = { assetId: image.id, shotIds: [first.id], role: 'identity' };
  assert.throws(() => store.batchLinkAsset('missing', input), /未找到项目/);
  for (const [changes, error] of [
    [{ role: 'reference' }, /用途/], [{ shotIds: [] }, /镜头/], [{ shotIds: 'shot' }, /镜头/],
    [{ shotIds: [first.id, 2] }, /镜头/], [{ assetId: 'missing' }, /未找到参考图/],
    [{ assetId: foreignImage.id }, /项目/], [{ assetId: archivedImage.id }, /回收站/],
    [{ shotIds: [first.id, 'missing'] }, /未找到镜头/], [{ shotIds: [first.id, foreign.id] }, /项目/],
    [{ shotIds: [first.id, archived.id] }, /回收站/], [{ shotIds: [first.id, busy.id] }, /任务/],
  ]) {
    assert.throws(() => store.batchLinkAsset(projectId, { ...input, ...changes }), error);
    assert.deepEqual(store.getShotAssets(first.id), []);
  }
  store.markSubmitted(run.id);
  store.finishRun(run.id, { status: 'failed' });
  assert.equal(store.getRun(run.id).status, 'needs_review');
  assert.throws(() => store.batchLinkAsset(projectId, { ...input, shotIds: [first.id, busy.id] }), /待核对/);
  assert.deepEqual(store.getShotAssets(first.id), []);
});

test('shot duplication copies prompts and active reference roles into a fresh draft', t => {
  const store = fixture(t);
  const project = store.createProject({ name: '副本项目' });
  const source = store.createShot({ title: '母镜头', aspect: '16:9', scenePrompt: '场景', actorPrompt: '人物', projectId: project.id });
  const active = reference(store, project.id), archived = reference(store, project.id);
  store.updateShot(source.id, { videoMode: 'keyframes' });
  store.linkAsset(source.id, active.id, 'identity');
  store.linkAsset(source.id, active.id, 'lighting');
  store.linkAsset(source.id, archived.id, 'costume');
  store.archiveAsset(archived.id);
  store.saveLayout(source.id, { scene: { x: 10, y: 20 } });
  const run = store.claimRun(source.id, 'scene');
  store.finishRun(run.id, { status: 'completed', resultAssetId: active.id });
  const candidate = store.setScene(source.id, { assetId: active.id, frame: 12 });
  store.approveScene(source.id, candidate.sceneVersion);
  store.setActor(source.id, { assetId: active.id });
  const completed = store.approveActor(source.id, active.id, candidate.sceneVersion);

  const copy = store.duplicateShot(source.id);
  assert.notEqual(copy.id, source.id);
  assert.deepEqual(copy, {
    id: copy.id, title: '母镜头 (副本)', aspect: '16:9', projectId: project.id, deletedAt: null,
    scenePrompt: '场景', actorPrompt: '人物', sceneVersion: 0, sceneAssetId: null, sceneFrame: 0,
    approvedSceneVersion: null, actorAssetId: null, status: 'draft', videoMode: 'keyframes', nodeLayout: {},
    createdAt: copy.createdAt, updatedAt: copy.createdAt,
  });
  assert.deepEqual(store.getShotAssets(copy.id).map(ref => [ref.id, ref.usageRole]).sort(), [[active.id, 'identity'], [active.id, 'lighting']]);
  assert.deepEqual(store.listRuns(copy.id), []);
  assert.deepEqual(store.getShot(source.id), completed);
  assert.equal(store.getShotAssets(source.id).length, 3);
  assert.equal(store.duplicateShot(source.id, { title: '  自定义标题  ' }).title, '自定义标题');
  assert.equal(store.duplicateShot(source.id, { title: '  ' }).title, '母镜头 (副本)');
  assert.equal(store.duplicateShot(source.id, { title: 42 }).title, '母镜头 (副本)');
});

test('shot duplication normalizes legacy video mode and rejects missing or archived sources', t => {
  const store = fixture(t);
  const source = store.createShot({ title: '旧镜头' });
  store.updateShot(source.id, { videoMode: 'endpoints' });
  assert.equal(store.duplicateShot(source.id).videoMode, 'endpoints');
  const db = new DatabaseSync(join(store.root, 'workbench.sqlite'));
  try { db.prepare('UPDATE shots SET video_mode=? WHERE id=?').run('legacy', source.id); }
  finally { db.close(); }
  assert.equal(store.duplicateShot(source.id).videoMode, 'first');
  store.archiveShot(source.id);
  assert.throws(() => store.duplicateShot(source.id), { status: 409, message: '镜头已移入回收站，请先恢复' });
  assert.throws(() => store.duplicateShot('missing'), /未找到镜头/);
});

test('canvas preferences HTTP endpoint returns updates and validation errors', async t => {
  const store = fixture(t), base = await running(t, store);
  const [project] = store.listProjects();
  const route = `${base}/api/projects/${project.id}/canvas-prefs`;
  const prefs = { collapseHistory: true, showMiniMap: false, collapsedShots: [], statusFilter: 'failed' };
  const response = await fetch(route, json({ prefs }, 'PUT'));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).canvasPrefs, prefs);
  const canvas = await (await fetch(`${base}/api/projects/${project.id}/canvas`)).json();
  assert.deepEqual(canvas.project.canvasPrefs, prefs);
  const invalid = await fetch(route, json({ prefs: { statusFilter: 'unknown' } }, 'PUT'));
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '画布偏好设置无效' });
  assert.equal((await fetch(`${base}/api/projects/missing/canvas-prefs`, json({ prefs }, 'PUT'))).status, 404);
});

test('batch link HTTP endpoint returns links and rejects a shot with an active run', async t => {
  const store = fixture(t), base = await running(t, store);
  const first = store.createShot({ title: '可绑定' }), busy = store.createShot({ title: '执行中' });
  const asset = reference(store, first.projectId);
  const route = `${base}/api/projects/${first.projectId}/batch-link`;
  const input = { assetId: asset.id, shotIds: [first.id, busy.id], role: 'composition' };
  store.claimRun(busy.id, 'scene');
  const conflict = await fetch(route, json(input));
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /任务/);
  assert.deepEqual(store.getShotAssets(first.id), []);
  const success = await fetch(route, json({ ...input, shotIds: [first.id, first.id] }));
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { assetId: asset.id, role: 'composition', linkedShotIds: [first.id], count: 1 });
  assert.equal((await fetch(route, json({ ...input, shotIds: [] }))).status, 400);
  assert.equal((await fetch(route, json({ ...input, shotIds: ['missing'] }))).status, 404);
});

test('duplicate shot HTTP endpoint accepts an empty body or a title', async t => {
  const store = fixture(t), base = await running(t, store);
  const source = store.createShot({ title: '源镜头' });
  const route = `${base}/api/shots/${source.id}/duplicate`;
  const response = await fetch(route, { method: 'POST' });
  assert.equal(response.status, 201);
  const copy = await response.json();
  assert.equal(copy.title, '源镜头 (副本)');
  assert.equal(copy.status, 'draft');
  assert.deepEqual(store.getShot(copy.id), copy);
  const titled = await fetch(route, json({ title: ' 新名称 ' }));
  assert.equal(titled.status, 201);
  assert.equal((await titled.json()).title, '新名称');
  store.archiveShot(source.id);
  assert.equal((await fetch(route, { method: 'POST' })).status, 409);
  assert.equal((await fetch(`${base}/api/shots/missing/duplicate`, { method: 'POST' })).status, 404);
});

test('MCP batch_link_reference and duplicate_shot share store data and report validation errors', async t => {
  const store = fixture(t);
  const server = createWorkbenchMcp(store);
  const client = new Client({ name: 'canvas-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'batch_link_reference'));
  assert.ok(tools.some(tool => tool.name === 'duplicate_shot'));

  const source = store.createShot({ title: 'MCP 源镜头' });
  const asset = reference(store, source.projectId);
  const input = { projectId: source.projectId, assetId: asset.id, shotIds: [source.id, source.id], role: 'scene' };
  const call = (name, args) => client.callTool({ name, arguments: args });
  for (const invalid of [{ shotIds: [] }, { role: 'invalid' }, { shotIds: ['missing'] }]) {
    assert.equal((await call('batch_link_reference', { ...input, ...invalid })).isError, true);
  }
  assert.deepEqual(store.getShotAssets(source.id), []);
  const linked = await call('batch_link_reference', input);
  assert.equal(linked.isError ?? false, false);
  assert.deepEqual(JSON.parse(linked.content[0].text), { assetId: asset.id, role: 'scene', linkedShotIds: [source.id], count: 1 });
  assert.equal((await call('duplicate_shot', { shotId: source.id, title: '' })).isError, true);
  const copied = await call('duplicate_shot', { shotId: source.id, title: ' MCP 新镜头 ' });
  assert.equal(copied.isError ?? false, false);
  const copy = JSON.parse(copied.content[0].text);
  assert.equal(copy.title, 'MCP 新镜头');
  assert.deepEqual(store.getShot(copy.id), copy);
  assert.deepEqual(store.getShotAssets(copy.id).map(ref => [ref.id, ref.usageRole]), [[asset.id, 'scene']]);
  store.archiveShot(source.id);
  const rejected = await call('duplicate_shot', { shotId: source.id });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /回收站/);
});
