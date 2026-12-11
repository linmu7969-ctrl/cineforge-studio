import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';
import { importImage } from '../server/assets.mjs';
import { GptExtensionExecutor } from '../server/gpt-extension.mjs';

function makeStore(t) {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-multi-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store };
}

async function tinyPng(color = '#445566') {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).png().toBuffer();
}

test('同镜头一次领取多份候选，全部完成后可自由切换选中并确认', async (t) => {
  const { store } = makeStore(t);
  const shot = store.createShot({ title: '多份抽卡', aspect: '9:16', actorPrompt: '白底小人' });
  const runs = store.claimRuns(shot.id, 'actor', { count: 3 });
  assert.equal(runs.length, 3);
  assert.deepEqual(runs.map((r) => r.inputs.batch.index), [1, 2, 3]);
  assert.equal(new Set(runs.map((r) => r.inputs.batch.id)).size, 1);

  const colors = ['#aa3333', '#33aa33', '#3333aa'];
  const assets = [];
  for (let i = 0; i < runs.length; i += 1) {
    const asset = await importImage(store, {
      name: `cand-${i + 1}.png`,
      bytes: await tinyPng(colors[i]),
      role: 'actor_result',
      provenance: { source: 'chatgpt-browser', runId: runs[i].id, batch: runs[i].inputs.batch },
    });
    assets.push(asset);
    store.finishRun(runs[i].id, { status: 'completed', resultAssetId: asset.id });
  }
  // 默认指向最后完成的候选，随后切换回第 1 份并确认
  assert.equal(store.getShot(shot.id).actorAssetId, assets[2].id);
  const switched = store.setActor(shot.id, { assetId: assets[0].id, expectedVersion: shot.sceneVersion });
  assert.equal(switched.actorAssetId, assets[0].id);
  assert.equal(switched.status, 'actor_candidate');
  const approved = store.approveActor(shot.id, assets[0].id, shot.sceneVersion);
  assert.equal(approved.status, 'completed');
  assert.equal(approved.actorAssetId, assets[0].id);
});

test('同镜头待核对时不许重复发起，但不同镜头可继续并发', (t) => {
  const { store } = makeStore(t);
  const a = store.createShot({ title: '镜头A', aspect: '9:16' });
  const b = store.createShot({ title: '镜头B', aspect: '9:16' });
  const rA = store.claimRun(a.id, 'scene');
  store.markSubmitted(rA.id, { chatUrl: 'https://chatgpt.com/c/a1' });
  store.finishRun(rA.id, { status: 'failed', detail: '网络中断' });
  assert.equal(store.getRun(rA.id).status, 'needs_review');
  assert.throws(() => store.claimRun(a.id, 'scene'), /待核对/);
  const rB = store.claimRun(b.id, 'scene');
  assert.equal(rB.status, 'running');
});

test('HTTP 接口支持调整并发上限、一次提交多份与切换人物候选，并拦截跨站请求', async (t) => {
  const { store } = makeStore(t);
  const started = [];
  const executor = {
    status: async () => ({
      ready: true, state: 'ready', detail: 'ok',
      activeRunId: null, activeRunIds: [], activeCount: 0,
      unresolvedCount: store.countUnresolvedRuns(),
      maxConcurrent: store.getMaxConcurrentRuns(),
      canStartMore: true, activeRuns: [],
    }),
    startRun: async (shotId, kind) => { started.push({ shotId, kind, count: 1 }); return store.claimRun(shotId, kind); },
    startRuns: async (shotId, kind, { count }) => { started.push({ shotId, kind, count }); return store.claimRuns(shotId, kind, { count }); },
  };
  const server = createHttpServer({ store, executor });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise((r) => server.close(r)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (path, method, body, extraHeaders = {}) => fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  // 默认配置 & 修改并发上限
  assert.equal((await (await fetch(`${base}/api/browser/config`)).json()).maxConcurrent, 3);
  assert.equal((await req('/api/browser/config', 'PUT', { maxConcurrent: 5 })).status, 200);
  assert.equal((await (await fetch(`${base}/api/browser/config`)).json()).maxConcurrent, 5);
  assert.equal((await req('/api/browser/config', 'PUT', { maxConcurrent: 9 })).status, 400);
  assert.equal((await req('/api/browser/config', 'PUT', { maxConcurrent: 2 }, { Origin: 'https://evil.example' })).status, 403);

  // 一次提交 3 份
  const shot = store.createShot({ title: '并发接口测试', aspect: '9:16', actorPrompt: '小满' });
  const res = await req(`/api/shots/${shot.id}/run`, 'POST', { kind: 'actor', count: 3 });
  assert.equal(res.status, 202);
  const payload = await res.json();
  assert.equal(payload.count, 3);
  assert.equal(payload.runs.length, 3);
  assert.deepEqual(started, [{ shotId: shot.id, kind: 'actor', count: 3 }]);

  // 完成 2 份后通过 /actor 接口切换回第 1 份
  const a1 = await importImage(store, { name: 'v1.png', bytes: await tinyPng('#112233'), role: 'actor_result', provenance: { runId: payload.runs[0].id } });
  const a2 = await importImage(store, { name: 'v2.png', bytes: await tinyPng('#445566'), role: 'actor_result', provenance: { runId: payload.runs[1].id } });
  store.finishRun(payload.runs[0].id, { status: 'completed', resultAssetId: a1.id });
  store.finishRun(payload.runs[1].id, { status: 'completed', resultAssetId: a2.id });
  store.finishRun(payload.runs[2].id, { status: 'failed', detail: 'stop' });
  const sw = await req(`/api/shots/${shot.id}/actor`, 'POST', { assetId: a1.id, expectedVersion: shot.sceneVersion });
  assert.equal(sw.status, 200);
  assert.equal((await sw.json()).actorAssetId, a1.id);
});

test('GptExtensionExecutor 调度器先连续快速提交全部任务，再轮询各个对话取回所有原图', { timeout: 20_000 }, async (t) => {
  const { store } = makeStore(t);
  store.setMaxConcurrentRuns(4);
  const shotA = store.createShot({ title: '镜A', aspect: '9:16', actorPrompt: 'A提示' });
  const shotB = store.createShot({ title: '镜B', aspect: '9:16', actorPrompt: 'B提示' });

  const executor = new GptExtensionExecutor({ store });
  executor.client = {};
  executor.view = { ready: true, state: 'ready', detail: 'connected' };

  const pngs = [await tinyPng('#dd5544'), await tinyPng('#44aa66'), await tinyPng('#4466dd')];
  const events = [];
  let submitSeq = 0;
  const pollCounts = new Map();
  const chatToPng = new Map();

  executor.openChat = async (url) => { events.push(`open:${url}`); };
  executor.action = async (action, data) => {
    if (action === 'status') return executor.view;
    if (action === 'wait_ready') return { ready: true };
    if (action === 'prepare') {
      events.push('prepare');
      return { prepared: true, pageUrl: 'https://chatgpt.com/' };
    }
    if (action === 'submit') {
      const idx = submitSeq++;
      const chatUrl = `https://chatgpt.com/c/chat-${idx + 1}`;
      chatToPng.set(chatUrl, pngs[idx]);
      events.push(`submit:${chatUrl}`);
      return { chatUrl };
    }
    if (action === 'poll') {
      const count = (pollCounts.get(data.chatUrl) || 0) + 1;
      pollCounts.set(data.chatUrl, count);
      events.push(`poll:${data.chatUrl}#${count}`);
      // 模拟每个对话第一次轮询还在生成中，第二次轮询完成出图
      if (count < 2) return { state: 'pending' };
      return {
        state: 'downloaded',
        name: `${data.chatUrl.split('/').pop()}.png`,
        base64: chatToPng.get(data.chatUrl).toString('base64'),
        retrieval: 'download',
      };
    }
    throw new Error(`unexpected action ${action}`);
  };

  // 同时提交：镜A 2 份 + 镜B 1 份（共 3 份并发）
  const runsA = await executor.startRuns(shotA.id, 'actor', { count: 2 });
  const runB = await executor.startRun(shotB.id, 'actor');
  assert.equal(runsA.length, 2);

  // 等待调度器全部完成
  const deadline = Date.now() + 15_000;
  while (executor.activeRunIds().length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(executor.activeRunIds().length, 0);

  // 关键断言：所有 3 个 submit 一定全部发生在第一次 poll 之前！（真正的并发提交，而非串行死等）
  const firstPollIdx = events.findIndex((e) => e.startsWith('poll:'));
  const submitIndices = events.map((e, i) => (e.startsWith('submit:') ? i : -1)).filter((i) => i >= 0);
  assert.equal(submitIndices.length, 3);
  assert.ok(firstPollIdx > Math.max(...submitIndices), `期望全部提交先完成再轮询，实际顺序：${events.join(', ')}`);

  // 所有 3 份任务都应完成且拿到各自独立图片
  const all = [...runsA, runB].map((r) => store.getRun(r.id));
  assert.ok(all.every((r) => r.status === 'completed' && r.resultAssetId));
  assert.equal(new Set(all.map((r) => r.resultAssetId)).size, 3);
  assert.equal(new Set(all.map((r) => r.chatUrl)).size, 3);
});
