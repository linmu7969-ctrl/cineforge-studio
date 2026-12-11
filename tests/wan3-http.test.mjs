import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';
import { Wan3Bridge } from '../server/wan3.mjs';

test('Wan HTTP config is independent of legacy routes and cross-origin requests cannot change it', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-http-')), store = createStore({ root });
  const shot = store.createShot({ title: 'Independent workflow', aspect: '9:16' });
  const wan3Bridge = new Wan3Bridge({ store });
  t.after(() => wan3Bridge.close());
  const videoBridge = { getConfig: () => ({ provider: 'comfyui', nodeCount: 21 }), configure: () => assert.fail('legacy config changed') };
  const server = createHttpServer({ store, wan3Bridge, videoBridge });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const options = { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: 'test-space', apiKey: 'local-secret' }) };
  const saved = await fetch(base + '/api/wan3/config', options);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).hasApiKey, true);
  assert.equal((await fetch(base + '/api/wan3/config')).status, 200);
  assert.equal((await fetch(base + '/api/wan3/config', { ...options, headers: { ...options.headers, Origin: 'https://example.com' } })).status, 403);
  assert.equal((await (await fetch(base + '/api/video/config')).json()).nodeCount, 21);
  const sources = await (await fetch(`${base}/api/wan3/shots/${shot.id}/sources`)).json();
  assert.deepEqual(sources.assets, []);
  assert.equal((await fetch(`${base}/api/wan3/shots/nonexistent/sources`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/api/wan3/shots/${shot.id}/jobs`)).json(), []);
  assert.equal(readFileSync(join(root, 'wan3/config.json'), 'utf8').includes('local-secret'), true);
  assert.equal((await fetch(`${base}/api/wan3/jobs/nonexistent/video`)).status, 404);
});

test('Wan job routes retain task IDs, media kind and Range without calling old sequence/video services', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-routes-')), store = createStore({ root });
  const shot = store.createShot({ title: 'New route', aspect: '9:16' });
  const calls = [];
  const wan3Bridge = {
    submit: async (shotId, input) => { calls.push({ shotId, input }); return { id: 'new-job', status: 'preparing' }; },
    poll: async id => ({ id, taskId: 'same-task', status: 'running' }),
    resolve: (id, resolution) => ({ id, resolution }),
    output: async (id, kind, options) => { calls.push({ id, kind, options }); return new Response('ftyp', { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 4-7/20' } }); },
  };
  const server = createHttpServer({ store, wan3Bridge, videoBridge: { submit: () => assert.fail('old video called') }, sequence: { start: () => assert.fail('old sequence called') } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/api/wan3`;
  const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await fetch(`${base}/shots/${shot.id}/jobs`, post({ mode: 'reference' }))).status, 202);
  assert.deepEqual(calls[0], { shotId: shot.id, input: { mode: 'reference' } });
  assert.equal((await (await fetch(base + '/jobs/new-job/poll', post({}))).json()).taskId, 'same-task');
  assert.deepEqual((await (await fetch(base + '/jobs/new-job/resolve', post({ resolution: { taskId: 'recovered' } }))).json()).resolution, { taskId: 'recovered' });
  const media = await fetch(base + '/jobs/new-job/reference', { headers: { Range: 'bytes=4-7' } });
  assert.equal(media.status, 206); assert.equal(await media.text(), 'ftyp');
  assert.equal(media.headers.get('content-range'), 'bytes 4-7/20');
  assert.deepEqual(calls[1], { id: 'new-job', kind: 'reference', options: { range: 'bytes=4-7' } });
});
