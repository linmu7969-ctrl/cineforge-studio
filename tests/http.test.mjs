import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';

async function running(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), '网页-'));
  const store = createStore({ root });
  const server = createHttpServer({ store, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, base: `http://127.0.0.1:${server.address().port}` };
}
const json = (value) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

test('取消任务接口只处理指定镜头，拒绝跨站和已删除镜头', async t => {
  const paused = [];
  const { store, base } = await running(t, { sequence: { cancel: id => { paused.push(id); return true; } } });
  const shot = store.createShot({ title: '取消入口' });
  const run = store.claimRun(shot.id, 'scene');
  const endpoint = `${base}/api/shots/${shot.id}/cancel-tasks`;
  const blocked = await fetch(endpoint, { ...json({}), headers: { Origin: 'https://example.com' } });
  assert.equal(blocked.status, 403);
  assert.equal(store.getRun(run.id).status, 'running');
  const response = await fetch(endpoint, json({}));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { cancelled: 1, stoppedSequence: true, finishing: false });
  assert.equal(store.getRun(run.id).status, 'cancelled');
  assert.deepEqual(paused, [shot.id]);
  store.archiveShot(shot.id);
  assert.equal((await fetch(endpoint, json({}))).status, 409);
  assert.equal((await fetch(`${base}/api/shots/missing/cancel-tasks`, json({}))).status, 404);
  assert.deepEqual(paused, [shot.id]);
});

test('内部提示词保存后实际用于新图片和视频请求，支持恢复默认并拒绝无效值', async t => {
  const { base, store } = await running(t);
  const { buildImageTask, buildSequenceVideoPrompt } = await import('../server/prompts.mjs');
  const { internalPrompt } = await import('../server/internal-prompts.mjs');
  const endpoint = `${base}/api/internal-prompts`;
  const original = await (await fetch(endpoint)).json();
  const update = values => fetch(endpoint, { ...json(values), method: 'PUT' });
  assert.equal((await update({ 'image.style': '测试摄影风格', 'video.performance': 'Custom performance.', 'codex.plan': '自定义拆解规则' })).status, 200);
  const shot = store.createShot({ title: '测试', scenePrompt: '房间' });
  const run = store.claimRun(shot.id, 'scene');
  assert.match(buildImageTask(run, store).prompt, /测试摄影风格/);
  assert.match(buildSequenceVideoPrompt({ videoMode: 'first', plan: {}, bundle: {} }, store.root), /Custom performance\./);
  assert.equal(internalPrompt('codex.plan', store.root), '自定义拆解规则');
  const saved = await (await fetch(endpoint)).json();
  assert.equal(saved.find(item => item.key === 'image.style').value, '测试摄影风格');
  for (const values of [{ 'image.style': '' }, { unknown: 'test' }, { 'image.actor': '缺少版本变量' }, { 'image.style': 'x'.repeat(20001) }]) {
    assert.equal((await update(values)).status, 400);
  }
  const style = original.find(item => item.key === 'image.style');
  assert.equal((await update({ [style.key]: style.defaultValue })).status, 200);
  assert.ok(buildImageTask(run, store).prompt.includes(style.defaultValue));
  assert.equal((await fetch(endpoint, { ...json({ 'image.style': '跨站改写' }), method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' } })).status, 403);
});

test('网页可以导入中文命名的参考图并读取镜头绑定', async (t) => {
  const { base } = await running(t);
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#526070' } }).png().toBuffer();
  const image = await fetch(`${base}/api/assets?name=${encodeURIComponent('林晓.png')}&role=identity`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: bytes });
  assert.equal(image.status, 201);
  const asset = await image.json();
  assert.equal(asset.name, '林晓.png');
  assert.equal('path' in asset, false);
  const shot = await (await fetch(`${base}/api/shots`, json({ title: '天台', aspect: '9:16' }))).json();
  const noWhitebox = await fetch(`${base}/api/shots/${shot.id}/whitebox`);
  assert.equal(noWhitebox.status, 200);
  assert.equal(await noWhitebox.json(), null);
  assert.equal((await fetch(`${base}/api/shots/${shot.id}/assets`, json({ assetId: asset.id, role: 'identity' }))).status, 200);
  const detail = await (await fetch(`${base}/api/shots/${shot.id}`)).json();
  assert.equal(detail.references[0].name, '林晓.png');
  assert.equal(detail.references[0].usageRole, 'identity');
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/api/assets/${asset.id}/content`)).arrayBuffer()), bytes);
});

test('来自其他网站的请求无法替用户确认空景', async (t) => {
  const { base, store } = await running(t);
  const shot = store.createShot({ title: '待确认', aspect: '9:16' });
  const response = await fetch(`${base}/api/shots/${shot.id}/approve-scene`, {
    ...json({ version: 0 }), headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
  });
  assert.equal(response.status, 403);
  assert.equal(store.getShot(shot.id).approvedSceneVersion, null);
});

test('执行器未连接时不能伪称开始了生图', async (t) => {
  const { base, store } = await running(t);
  const shot = store.createShot({ title: '未连接', aspect: '9:16' });
  const response = await fetch(`${base}/api/shots/${shot.id}/run`, json({ kind: 'scene' }));
  assert.equal(response.status, 503);
  assert.equal(store.listRuns().length, 0);
});

test('顶部连接路由真正调用 Blender 和 GPT 连接器，跨站不能触发连接', async (t) => {
  let blenderConnections = 0, browserConnections = 0;
  const { base } = await running(t, {
    sceneBridge: { connectService: async () => { blenderConnections++; return { ready: true, detail: 'Blender 已连接' }; } },
    executor: { connect: async () => { browserConnections++; return { ready: true, state: 'ready' }; } },
  });
  assert.equal((await (await fetch(`${base}/api/blender/connect`, json({}))).json()).ready, true);
  assert.equal((await (await fetch(`${base}/api/browser/connect`, json({}))).json()).ready, true);
  const blocked = await fetch(`${base}/api/blender/connect`, { ...json({}), headers: { Origin: 'https://example.com' } });
  assert.equal(blocked.status, 403);
  assert.equal(blenderConnections, 1);
  assert.equal(browserConnections, 1);
});

test('视频接口转发配置、单次提交、核对和媒体 Range，保留镜头与来源校验', async (t) => {
  let configured, submitted, resolved, requestedRange;
  const videoBridge = {
    getConfig: () => ({ provider: 'comfyui', hasApiKey: true }),
    configure: (value) => { configured = value; return { configured: true }; },
    status: async () => ({ ready: true }),
    listJobs: (shotId) => [{ id: 'job-1', shotId }],
    submit: async (shotId, body) => { submitted = { shotId, body }; return { id: 'job-1', status: 'queued' }; },
    poll: async (id) => ({ id, status: 'completed' }),
    resolve: (id, resolution) => { resolved = { id, resolution }; return { id, status: 'cancelled' }; },
    motion: () => ({ fps: 24, tracks: {} }),
    output: async (_id, _index, { range }) => { requestedRange = range; return new Response(Buffer.from('vid'), { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-2/8', 'Content-Length': '3', 'Accept-Ranges': 'bytes' } }); },
  };
  const { base, store } = await running(t, { videoBridge });
  const shot = store.createShot({ title: '视频接口测试', aspect: '16:9' });
  assert.equal((await (await fetch(`${base}/api/video/config`)).json()).hasApiKey, true);
  assert.equal((await fetch(`${base}/api/video/config`, { ...json({ baseUrl: 'http://127.0.0.1:8188' }), method: 'PUT' })).status, 200);
  assert.equal(configured.baseUrl, 'http://127.0.0.1:8188');
  assert.equal((await (await fetch(`${base}/api/video/status`)).json()).ready, true);
  assert.equal((await fetch(`${base}/api/shots/${shot.id}/video`, json({ prompt: 'slow pan' }))).status, 202);
  assert.deepEqual(submitted, { shotId: shot.id, body: { prompt: 'slow pan' } });
  assert.equal((await (await fetch(`${base}/api/shots/${shot.id}/video`)).json())[0].shotId, shot.id);
  assert.equal((await fetch(`${base}/api/shots/nonexistent/video`)).status, 404);
  assert.equal((await (await fetch(`${base}/api/video/jobs/job-1`, json({}))).json()).status, 'completed');
  await fetch(`${base}/api/video/jobs/job-1/resolve`, json({ resolution: 'not_submitted' }));
  assert.deepEqual(resolved, { id: 'job-1', resolution: 'not_submitted' });
  const motion = await fetch(`${base}/api/video/jobs/job-1/motion`);
  assert.match(motion.headers.get('content-disposition'), /attachment/);
  assert.equal((await motion.json()).fps, 24);
  const media = await fetch(`${base}/api/video/jobs/job-1/outputs/0`, { headers: { Range: 'bytes=0-2' } });
  assert.equal(media.status, 206);
  assert.equal(media.headers.get('content-type'), 'video/mp4');
  assert.equal(media.headers.get('content-range'), 'bytes 0-2/8');
  assert.equal(await media.text(), 'vid');
  assert.equal(requestedRange, 'bytes=0-2');
  assert.equal((await fetch(`${base}/api/shots/${shot.id}/video`, { ...json({}), headers: { Origin: 'https://example.com' } })).status, 403);
});

test('镜头默认单图，视频模式可单独切换且不改其他镜头字段', async t => {
  const { base, store } = await running(t);
  const shot = await (await fetch(`${base}/api/shots`, json({ title: '模式', aspect: '9:16' }))).json();
  assert.equal(shot.videoMode, 'first');
  const patched = await fetch(`${base}/api/shots/${shot.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoMode: 'endpoints' }),
  });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).videoMode, 'endpoints');
  assert.equal(store.getShot(shot.id).title, '模式');
  const rejected = await fetch(`${base}/api/shots/${shot.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoMode: 'both' }),
  });
  assert.equal(rejected.status, 400);
  assert.equal(store.getShot(shot.id).videoMode, 'endpoints');
});

test('首尾帧面板使用镜头状态和同源审批入口', async t => {
  const calls = [];
  const sequence = {
    view(id) { return { id, stage: 'await_scene' }; },
    async begin(id, value) { calls.push(['begin', id, value]); return { id, stage: 'scene' }; },
    approve(id, value) { calls.push(['approve', id, value]); return { id, stage: 'actor' }; },
    async resume(id, value) { calls.push(['resume', id, value]); return { id, stage: 'actor' }; },
  };
  const { base, store } = await running(t, { sequence });
  const shot = store.createShot({ title: '首尾帧接口' });
  const url = base + `/api/shots/${shot.id}/sequence`;
  assert.deepEqual(await (await fetch(url)).json(), { id: shot.id, stage: 'await_scene' });
  assert.equal((await fetch(url, json({ description: '茶室端茶' }))).status, 202);
  const approval = { sequenceId: 'sequence', kind: 'scene', firstAssetId: 'first', lastAssetId: 'last' };
  const denied = json(approval);
  denied.headers.Origin = 'https://example.com';
  assert.equal((await fetch(url + '/approve', denied)).status, 403);
  assert.equal((await fetch(url + '/approve', json(approval))).status, 202);
  assert.equal((await fetch(url + '/resume', json({ sequenceId: 'sequence' }))).status, 202);
  assert.deepEqual(calls, [
    ['begin', shot.id, { description: '茶室端茶' }],
    ['approve', shot.id, approval],
    ['resume', shot.id, { sequenceId: 'sequence' }],
  ]);
});
