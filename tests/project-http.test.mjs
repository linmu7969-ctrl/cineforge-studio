import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';

async function running(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'project-http-')), store = createStore({ root });
  const server = createHttpServer({ store, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, server, base: `http://127.0.0.1:${server.address().port}` };
}
const json = (value, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

test('project HTTP creates isolated content, saves layouts, archives and restores without losing content routes', async t => {
  const { store, base } = await running(t);
  const created = await fetch(base + '/api/projects', json({ name: 'HTTP 项目' }));
  assert.equal(created.status, 201);
  const project = await created.json();
  assert.equal((await (await fetch(base + '/api/projects')).json()).length, 2);
  const shot = await (await fetch(base + '/api/shots', json({ title: 'HTTP 镜头', projectId: project.id }))).json();
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#345' } }).png().toBuffer();
  const uploaded = await fetch(base + '/api/assets?projectId=' + project.id, { method: 'POST', body: bytes });
  assert.equal(uploaded.status, 201);
  const asset = await uploaded.json();
  assert.equal(asset.projectId, project.id);
  assert.equal(asset.path, undefined);
  assert.equal((await (await fetch(base + '/api/shots?projectId=' + project.id)).json()).length, 1);
  assert.equal((await (await fetch(base + '/api/assets?projectId=' + store.listProjects()[0].id)).json()).length, 0);
  await fetch(`${base}/api/shots/${shot.id}/assets`, json({ assetId: asset.id, role: 'identity' }));
  const positions = { ['shot:' + shot.id]: { x: 80, y: 90 } };
  assert.deepEqual((await (await fetch(`${base}/api/projects/${project.id}/layout`, json({ positions }, 'PUT'))).json()).layout, positions);
  assert.equal((await fetch(`${base}/api/assets/${asset.id}`, { method: 'DELETE' })).status, 200);
  const canvas = await (await fetch(`${base}/api/projects/${project.id}/canvas`)).json();
  assert.ok(canvas.assets[0].deletedAt);
  assert.ok(canvas.shots[0].references[0].deletedAt);
  assert.equal(canvas.assets[0].path, undefined);
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/api/assets/${asset.id}/content`)).arrayBuffer()), bytes);
  assert.equal((await fetch(`${base}/api/shots/${shot.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await (await fetch(`${base}/api/projects/${project.id}/canvas`)).json()).shots.length, 0);
  const trash = await (await fetch(`${base}/api/projects/${project.id}/trash`)).json();
  assert.equal(trash.shots[0].id, shot.id);
  assert.equal(trash.assets[0].id, asset.id);
  assert.equal(trash.assets[0].path, undefined);
  assert.equal((await fetch(`${base}/api/shots/${shot.id}/restore`, json({}))).status, 200);
  assert.equal((await fetch(`${base}/api/assets/${asset.id}/restore`, json({}))).status, 200);
  assert.equal((await (await fetch(`${base}/api/projects/${project.id}/canvas`)).json()).shots.length, 1);
});

test('project canvas reads all local sources and reports source failures without triggering generation', async t => {
  let submissions = 0;
  const { store, base } = await running(t, {
    sequence: { view: id => ({ shotId: id, stage: 'await_scene' }) },
    videoBridge: { listJobs: id => [{ id: 'comfy', shotId: id, status: 'completed' }], submit: () => { submissions++; } },
    wan3Bridge: { listJobs: () => { throw new Error('Wan3 记录损坏'); }, submit: () => { submissions++; } },
  });
  const shot = store.createShot({ title: '汇总' });
  const canvas = await (await fetch(`${base}/api/projects/${shot.projectId}/canvas`)).json();
  assert.equal(canvas.shots.length, 1);
  assert.equal(canvas.shots[0].sequence.stage, 'await_scene');
  assert.equal(canvas.shots[0].jobs[0].id, 'comfy');
  assert.equal(canvas.shots[0].box, null);
  assert.equal(canvas.shots[0].wan3Jobs, null);
  assert.match(canvas.shots[0].errors.wan3Jobs, /Wan3/);
  assert.equal(submissions, 0);
});

test('server refuses archive while sequence preparation/advancement or any provider job is unresolved', async t => {
  const preparing = new Map(), active = new Map(), comfy = [], wan = [];
  const { store, base } = await running(t, {
    sequence: { preparing, active }, videoBridge: { listJobs: id => comfy.filter(j => j.shotId === id) },
    wan3Bridge: { listJobs: id => wan.filter(j => j.shotId === id) },
  });
  const shot = store.createShot({ title: '不能删除' }), route = `${base}/api/shots/${shot.id}`;
  for (const map of [preparing, active]) {
    map.set(shot.id, Promise.resolve());
    assert.equal((await fetch(route, { method: 'DELETE' })).status, 409);
    map.clear();
  }
  for (const jobs of [comfy, wan]) {
    for (const status of ['preparing', 'submitting', 'queued', 'running', 'needs_review', 'archive_failed']) {
      jobs.push({ id: status, shotId: shot.id, status });
      assert.equal((await fetch(route, { method: 'DELETE' })).status, 409, status);
      jobs.length = 0;
    }
  }
  assert.equal(store.getShot(shot.id).deletedAt, null);
  assert.equal((await fetch(route, { method: 'DELETE' })).status, 200);
});

test('archive fails closed when provider records cannot be read', async t => {
  const { store, base } = await running(t, { videoBridge: { listJobs: () => { throw new Error('损坏'); } } });
  const shot = store.createShot({ title: '未知状态' });
  assert.equal((await fetch(`${base}/api/shots/${shot.id}`, { method: 'DELETE' })).status, 409);
  assert.equal(store.getShot(shot.id).deletedAt, null);
});

test('every shot mutation rejects archived shots before dispatch while historical reads and restore remain available', async t => {
  const dispatched = [];
  const dispatch = name => () => { dispatched.push(name); return {}; };
  const { store, base } = await running(t, {
    executor: { startRun: dispatch('run') },
    videoBridge: { listJobs: () => [], submit: dispatch('video') },
    wan3Bridge: { listJobs: () => [], submit: dispatch('wan3') },
    sequence: { view: () => null, begin: dispatch('sequence'), approve: dispatch('approve'), resume: dispatch('resume') },
    sceneBridge: {
      create: dispatch('create'), updateAspect: dispatch('aspect'), updateTransform: dispatch('transform'),
      updateTracks: dispatch('tracks'), capture: dispatch('capture'), adoptExternal: dispatch('adopt'), addObject: dispatch('add'),
    },
  });
  const shot = store.createShot({ title: '已删除镜头' });
  const directory = join(store.root, 'whiteboxes', shot.id);
  mkdirSync(directory, { recursive: true });
  const blendPath = join(directory, 'box.blend'), glbPath = join(directory, 'box.glb');
  writeFileSync(blendPath, 'blend'); writeFileSync(glbPath, 'glb');
  store.saveWhitebox(shot.id, { expectedRevision: 0, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { aspect: [9, 16] } });
  const archived = store.archiveShot(shot.id), route = `/api/shots/${shot.id}`;
  const mutations = [
    [route + '/video', {}], [`/api/wan3/shots/${shot.id}/jobs`, {}],
    [route + '/sequence', {}], [route + '/sequence/approve', {}], [route + '/sequence/resume', {}],
    [route + '/whitebox', {}], ...['transform', 'tracks', 'capture', 'adopt', 'add'].map(action => [route + '/whitebox/' + action, {}]),
    [route, { aspect: '16:9' }, 'PATCH'], [route + '/layout', { positions: { scene: { x: 1, y: 2 } } }, 'PUT'],
    [route + '/scene', { assetId: 'missing' }], [route + '/scene-changed', { version: 1 }],
    [route + '/approve-scene', { version: 1 }], [route + '/approve-actor', { assetId: 'missing', version: 1 }],
    [route + '/assets', { assetId: 'missing', role: 'identity' }], [route + '/assets/missing?role=identity', {}, 'DELETE'],
    [route + '/run', { kind: 'scene' }],
  ];
  for (const [path, body, method] of mutations) {
    const response = await fetch(base + path, json(body, method));
    assert.equal(response.status, 409, `${method || 'POST'} ${path}`);
  }
  assert.deepEqual(dispatched, []);
  assert.deepEqual(store.getShot(shot.id), archived);
  for (const suffix of ['', '/whitebox', '/sequence', '/video']) assert.equal((await fetch(base + route + suffix)).status, 200);
  assert.equal((await fetch(base + route + '/restore', json({}))).status, 200);
  assert.equal(store.getShot(shot.id).deletedAt, null);
});

test('a shot archived while a request body arrives cannot start external work', async t => {
  let submissions = 0;
  const { store, server, base } = await running(t, { videoBridge: { listJobs: () => [], submit: () => { submissions++; return {}; } } });
  const shot = store.createShot({ title: '慢请求' });
  const received = once(server, 'request');
  const pending = request(base + `/api/shots/${shot.id}/video`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  const response = new Promise((resolve, reject) => {
    pending.on('error', reject);
    pending.on('response', res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  });
  pending.write('{"prompt":');
  await received;
  store.archiveShot(shot.id);
  pending.end('"after archive"}');
  assert.equal(await response, 409);
  assert.equal(submissions, 0);
});
