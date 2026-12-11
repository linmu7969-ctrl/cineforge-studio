import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { buildImageTask } from '../server/prompts.mjs';

function fixture(t, { videoMode = 'endpoints', slots = ['first', 'middle', 'last'], motionPrompt = '缓慢向右平移' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-sequence-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let shot = store.createShot({ title: '茶室', aspect: '16:9' });
  shot = store.updateShot(shot.id, { videoMode });
  const folder = join(root, 'whiteboxes', shot.id);
  mkdirSync(folder, { recursive: true });
  const blendPath = join(folder, 'room.blend'), glbPath = join(folder, 'room.glb');
  writeFileSync(blendPath, 'blend'); writeFileSync(glbPath, 'glb');
  const saveBox = (expectedRevision) => store.saveWhitebox(shot.id, {
    expectedRevision, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { objects: [] },
  });
  const box = saveBox(0);
  const addAsset = (id, provenance = {}) => {
    const path = join(root, 'assets', id + '.png');
    writeFileSync(path, id);
    return store.registerAsset({ id, name: id + '.png', path, mime: 'image/png', width: 608, height: 352, provenance });
  };
  const frames = slots.map((slot, index) => ({
    slot, frame: index * 60 + 1, cameraAssetId: addAsset(slot + '-camera').id, topAssetId: addAsset(slot + '-top').id,
  }));
  store.linkAsset(shot.id, addAsset('hero').id, 'identity');
  let sequence = store.createSequence(shot.id, {
    expectedVersion: store.getShot(shot.id).sceneVersion,
    description: '茶室横移，女主端茶', useWhitebox: true, generateScene: true,
    plan: { scenePrompt: '木格窗茶室', actorPrompt: '女主端茶', motionPrompt },
    bundle: { whiteboxRevision: box.revision, frames, storyboardAssetId: addAsset('board').id, orientationAssetId: addAsset('orientation').id, motionText: '焦距 35 mm，右移 1 米' },
  });
  sequence = store.approveSequenceReferences(shot.id, sequence.id, { useWhitebox: true, generateScene: true,
    whiteboxRevision: box.revision, referenceIds: sequence.references.map(ref => ref.id) });
  function complete(kind, slot, id, { review = true } = {}) {
    const run = store.claimRun(shot.id, kind, { sequenceId: sequence.id, slot });
    store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/' + run.id });
    addAsset(id, { runId: run.id, originalVerified: true, retrieval: 'download' });
    store.finishRun(run.id, { status: 'completed', resultAssetId: id });
    if (review) store.reviewSequenceFrame(shot.id, sequence.id, { kind, slot, assetId: id, retry: false, reason: '构图一致' });
    return run;
  }
  const approve = (kind, firstAssetId, lastAssetId) => {
    const result = store.approveSequence(shot.id, sequence.id, { kind, firstAssetId, lastAssetId });
    if (kind === 'actor') store.updateSequenceProgress(shot.id, sequence.id, { videoRequested: true });
    return result;
  };
  return { store, shot, sequence, addAsset, complete, approve, saveBox };
}

test('取消首尾帧任务后，迟到的审核和重启恢复不会触发下一张图', async t => {
  const { store, shot, sequence, complete } = fixture(t);
  complete('scene', 'first', 'scene-first', { review: false });
  const { ShotSequence } = await import('../server/sequence.mjs');
  let entered, release;
  const reviewing = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let starts = 0;
  const runner = new ShotSequence({ store, videoBridge: { listJobs: () => [] },
    executor: { startRun: async () => { starts++; assert.fail('取消后不能自动生成下一张'); } },
    codex: { review: async () => { entered(); await gate; return { retry: false, reason: '迟到审核' }; } },
  });
  const task = runner.advance(shot.id);
  try {
    await reviewing;
    assert.equal(runner.cancel(shot.id), true);
    assert.equal(runner.active.has(shot.id), false);
  } finally { release(); }
  await task;
  runner.restore();
  await runner.advance(shot.id);
  assert.match(store.getSequence(shot.id).error, /已取消/);
  assert.equal(store.getSequence(shot.id).review['scene:first'], undefined);
  assert.equal(store.getSequence(shot.id).scene.first, 'scene-first');
  assert.equal(starts, 0);
  assert.equal(store.getSequence(shot.id).id, sequence.id);
  assert.ok(store.getSequence(shot.id).cancelledAt);
  assert.equal(store.updateShot(shot.id, { videoMode: 'first' }).videoMode, 'first');
});

test('取消本地参考导出，迟到的参考不会写入序列', async t => {
  const { store, shot, sequence } = fixture(t);
  store.touchScene(shot.id, store.getShot(shot.id).sceneVersion);
  const { ShotSequence } = await import('../server/sequence.mjs');
  let release;
  const runner = new ShotSequence({ store,
    sceneBridge: { create: () => assert.fail('不能自动创建白膜'), captureSequence: () => new Promise(resolve => { release = resolve; }) },
  });
  const preparing = runner.begin(shot.id, { description: '取消准备', useWhitebox: true });
  const rejected = assert.rejects(preparing, /已取消/);
  assert.equal(runner.cancel(shot.id), true);
  assert.equal(runner.preparing.has(shot.id), false);
  release(sequence.bundle);
  await rejected;
  assert.equal(store.getSequence(shot.id).stale, true);
});

test('默认直接制作首尾成图：先预览确认，不触碰建模，不额外生成空景或自动提交视频', async t => {
  const { store, shot, addAsset } = fixture(t);
  store.cancelSequence(shot.id);
  store.updateShot(shot.id, { scenePrompt: '真实茶室与柔和窗光' });
  const unfinished = addAsset('unfinished-model', { source: 'blender-whitebox' });
  store.linkAsset(shot.id, unfinished.id, 'composition');
  const { ShotSequence } = await import('../server/sequence.mjs');
  const started = [];
  const runner = new ShotSequence({ store,
    sceneBridge: { captureSequence: () => assert.fail('默认流程不能导出建模'), create: () => assert.fail('不能自动建模'), updateTracks: () => assert.fail('不能自动修改机位') },
    codex: { plan: () => assert.fail('保留用户描述'), review: () => assert.fail('直接成图等待用户审核') },
    videoBridge: { listJobs: () => [], status: () => assert.fail('不能自动请求视频') },
    executor: { async startRun(id, kind, options) {
      const run = store.claimRun(id, kind, options);
      started.push({ kind, slot: options.slot, task: buildImageTask(run, store) });
      store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/' + run.id });
      const asset = addAsset('direct-' + options.slot, { runId: run.id, retrieval: 'download', originalVerified: true });
      store.finishRun(run.id, { status: 'completed', resultAssetId: asset.id });
      return run;
    } },
  });
  const preview = await runner.begin(shot.id, { description: '首帧端着茶杯，尾帧轻轻放下茶杯' });
  assert.equal(preview.stage, 'await_references');
  assert.equal(preview.useWhitebox, false);
  assert.equal(preview.generateScene, false);
  assert.equal(preview.whiteboxRevision, null);
  assert.ok(!preview.references.some(ref => ref.id === unfinished.id));
  runner.restore(); await runner.advance(shot.id);
  assert.equal(started.length, 0);
  assert.throws(() => store.claimRun(shot.id, 'actor', { sequenceId: preview.id, slot: 'first' }), /先预览并确认/);
  await assert.rejects(() => runner.resume(shot.id, { sequenceId: preview.id }), /先预览并确认/);
  const approval = { sequenceId: preview.id, kind: 'references', useWhitebox: false, generateScene: false,
    whiteboxRevision: null, referenceIds: preview.references.map(ref => ref.id) };
  assert.throws(() => runner.approve(shot.id, { ...approval, useWhitebox: true }), /先预览当前白膜/);
  runner.approve(shot.id, approval);
  await runner.advance(shot.id);
  assert.deepEqual(started.map(item => item.kind + ':' + item.slot), ['actor:first', 'actor:last']);
  assert.match(started[0].task.prompt, /真实茶室/);
  assert.match(started[0].task.prompt, /直接生成本镜头的一张最终画面/);
  assert.doesNotMatch(started[0].task.prompt, /空景底图|轨道起点白模|白膜材质转换/);
  assert.deepEqual(started[0].task.attachments.map(asset => asset.id), ['hero']);
  assert.deepEqual(started[1].task.attachments.map(asset => asset.id), ['hero', 'direct-first']);
  assert.equal(runner.view(shot.id).stage, 'await_actor');
  assert.throws(() => store.claimRun(shot.id, 'scene', { sequenceId: preview.id, slot: 'first' }), /未启用单独空景/);
  runner.approve(shot.id, { sequenceId: preview.id, kind: 'actor', firstAssetId: 'direct-first', lastAssetId: 'direct-last' });
  await runner.advance(shot.id);
  assert.equal(runner.view(shot.id).actorApproved, true);
  assert.equal(runner.view(shot.id).videoRequested, false);
  assert.equal(runner.view(shot.id).stage, 'video');
});

test('白膜仅显式选用时在本地导出预览，未确认或修改版本后不能上传', async t => {
  const { store, shot, sequence, saveBox } = fixture(t);
  store.cancelSequence(shot.id);
  const { ShotSequence } = await import('../server/sequence.mjs');
  let captures = 0;
  const runner = new ShotSequence({ store, videoBridge: { listJobs: () => [] },
    executor: { startRun: () => assert.fail('确认前不能上传') },
    sceneBridge: { captureSequence: async () => { captures++; return sequence.bundle; },
      create: () => assert.fail('不能自动建模'), updateTracks: () => assert.fail('不能改机位') },
  });
  const preview = await runner.begin(shot.id, { description: '使用我已保存的机位', useWhitebox: true });
  assert.equal(captures, 1);
  assert.equal(preview.stage, 'await_references');
  await runner.advance(shot.id);
  saveBox(preview.whiteboxRevision);
  assert.throws(() => runner.approve(shot.id, { sequenceId: preview.id, kind: 'references', useWhitebox: true,
    generateScene: false, whiteboxRevision: preview.whiteboxRevision, referenceIds: preview.references.map(ref => ref.id) }), /已变化/);
});

test('首尾帧各用对应机位，确认两张空景后才准生人物，确认成图后才可登记视频', t => {
  const { store, shot, sequence, complete, approve } = fixture(t);
  assert.throws(() => store.claimRun(shot.id, 'actor', { sequenceId: sequence.id, slot: 'first' }), /先确认.*空景/);
  assert.throws(() => store.updateSequenceProgress(shot.id, sequence.id, { videoJobId: 'job' }), /确认.*成图/);
  complete('scene', 'first', 'scene-first');
  assert.throws(() => approve('scene', 'scene-first', null), /首尾/);
  complete('scene', 'last', 'scene-last');
  assert.throws(() => approve('scene', 'scene-last', 'scene-first'), /已变化/);
  approve('scene', 'scene-first', 'scene-last');
  complete('actor', 'first', 'actor-first');
  const tail = complete('actor', 'last', 'actor-last');
  const task = buildImageTask(tail, store);
  assert.equal(task.attachments[0].id, 'scene-last');
  assert.ok(task.attachments.some(a => a.id === 'actor-first'));
  assert.ok(task.attachments.some(a => a.id === 'last-camera'));
  assert.ok(task.attachments.some(a => a.id === 'last-top'));
  assert.ok(task.attachments.some(a => a.id === 'board'));
  assert.ok(task.attachments.some(a => a.id === 'orientation'));
  assert.ok(task.attachments.some(a => a.id === 'hero'));
  assert.ok(!task.attachments.some(a => a.id === 'first-camera'));
  assert.match(task.prompt, /第121帧/);
  assert.match(task.prompt, /焦距 35 mm/);
  assert.match(task.prompt, /同一个场景/);
  approve('actor', 'actor-first', 'actor-last');
  store.updateSequenceProgress(shot.id, sequence.id, { videoJobId: 'job' });
  const state = store.getSequence(shot.id);
  assert.equal(state.actorApproved, true);
  assert.equal(state.videoJobId, 'job');
  assert.equal(store.getShot(shot.id).actorAssetId, null);
});

test('多关键帧必须逐张检查并确认完整列表，中间帧沿用首帧身份与当前机位', t => {
  const { store, shot, sequence, complete } = fixture(t, { videoMode: 'keyframes', slots: ['first', 'key1', 'key2', 'last'] });
  assert.equal(store.getShot(shot.id).videoMode, 'keyframes');
  assert.throws(() => store.claimRun(shot.id, 'scene', { sequenceId: sequence.id, slot: 'key1' }), /顺序/);
  const ids = {};
  for (const slot of ['first', 'key1', 'key2', 'last']) {
    const run = complete('scene', slot, 'scene-' + slot);
    ids[slot] = 'scene-' + slot;
    if (slot === 'key1') {
      const task = buildImageTask(run, store);
      assert.ok(task.attachments.some(a => a.id === 'key1-camera'));
      assert.ok(task.attachments.some(a => a.id === 'scene-first'));
      assert.match(task.prompt, /中间关键帧/);
      assert.doesNotMatch(task.prompt, /机位改到轨道终点/);
    }
  }
  assert.throws(() => store.approveSequence(shot.id, sequence.id, { kind: 'scene', frameAssetIds: { first: ids.first, last: ids.last } }), /候选图|关键帧/);
  assert.throws(() => store.approveSequence(shot.id, sequence.id, { kind: 'scene', frameAssetIds: { ...ids, key1: ids.key2 } }), /候选图/);
  store.approveSequence(shot.id, sequence.id, { kind: 'scene', frameAssetIds: ids });
  complete('actor', 'first', 'actor-first');
  const middle = complete('actor', 'key1', 'actor-key1');
  assert.ok(buildImageTask(middle, store).attachments.some(a => a.id === 'actor-first'));
  assert.equal(store.getSequence(shot.id).sceneApproved, true);
});

test('人物首中尾图获得冻结的完整表演轨迹和各自状态，空景保持无人', t => {
  const performance = '固定机位。开场担忧地听消息；中途看向门口，眉心渐渐舒展；结束时释然地轻轻放松嘴角。';
  const { store, shot, sequence, complete } = fixture(t, { videoMode: 'keyframes', motionPrompt: performance });
  for (const slot of ['first', 'middle', 'last']) {
    const run = complete('scene', slot, 'scene-' + slot);
    assert.equal(Object.hasOwn(run.inputs.sequence, 'performanceText'), false);
    assert.equal(Object.hasOwn(run.inputs, 'performancePolicy'), false);
    assert.equal(buildImageTask(run, store).prompt.includes(performance), false);
    assert.doesNotMatch(buildImageTask(run, store).prompt, /默认采用日常克制的表演/);
  }
  store.approveSequence(shot.id, sequence.id, { kind: 'scene', frameAssetIds: store.getSequence(shot.id).scene });
  const stages = { first: /表演开场状态/, middle: /表演中间过渡状态/, last: /表演结束状态/ };
  const runs = [];
  for (const slot of ['first', 'middle', 'last']) {
    const run = complete('actor', slot, 'actor-' + slot);
    runs.push(run);
    assert.equal(run.inputs.sequence.performanceText, performance);
    assert.equal(run.inputs.performancePolicy, 'understated-v2');
    const prompt = buildImageTask(run, store).prompt;
    assert.ok(prompt.includes(performance));
    assert.match(prompt, stages[slot]);
    assert.match(prompt, /眼神.*眉.*(?:嘴|唇)/);
    assert.match(prompt, /身份.*表情.*当前/);
    assert.match(prompt, /默认采用日常克制的表演/);
  }
  const frozen = structuredClone(runs.at(-1).inputs);
  store.updateShot(shot.id, { actorPrompt: '后来的另一种表演' });
  assert.deepEqual(store.getRun(runs.at(-1).id).inputs, frozen);
  assert.equal(buildImageTask(store.getRun(runs.at(-1).id), store).prompt.includes('后来的另一种表演'), false);

  const legacy = structuredClone(runs.at(-1));
  delete legacy.inputs.sequence.performanceText;
  delete legacy.inputs.performancePolicy;
  const legacyPrompt = buildImageTask(legacy, store).prompt;
  assert.equal(legacyPrompt.includes(performance), false);
  assert.doesNotMatch(legacyPrompt, /整段表演轨迹|表演结束状态|默认采用日常克制的表演/);
});

test('严格首尾任务可以保留预览，下载同一对话原图后才填充端点', t => {
  const { store, shot, sequence, addAsset } = fixture(t);
  const run = store.claimRun(shot.id, 'scene', { sequenceId: sequence.id, slot: 'first' });
  const chatUrl = 'https://chatgpt.com/c/' + run.id;
  store.markSubmitted(run.id, { chatUrl });
  const preview = addAsset('preview', { runId: run.id, retrieval: 'displayed-image', originalVerified: false });
  store.setRunPreview(run.id, preview.id);
  assert.throws(() => store.finishRun(run.id, { status: 'completed', resultAssetId: preview.id }), /原图/);
  store.finishRun(run.id, { status: 'failed', detail: '原图待取回' });
  assert.equal(store.getRun(run.id).status, 'needs_review');
  assert.equal(store.getRun(run.id).previewAssetId, preview.id);
  assert.equal(store.getSequence(shot.id).scene.first, null);
  assert.throws(() => store.claimRun(shot.id, 'scene', { sequenceId: sequence.id, slot: 'last' }), /等待核对/);
  const original = addAsset('original', { runId: run.id, retrieval: 'download', originalVerified: true });
  store.finishRun(run.id, { status: 'completed', resultAssetId: original.id });
  assert.equal(store.getRun(run.id).chatUrl, chatUrl);
  assert.equal(store.getSequence(shot.id).scene.first, original.id);
});

test('只补跑不合格的端点，补跑上限两次，改白模后拒绝使用旧确认', t => {
  const { store, shot, sequence, complete, approve, saveBox } = fixture(t);
  complete('scene', 'first', 'scene-first');
  for (let i = 0; i < 3; i++) {
    const id = 'tail-' + i;
    complete('scene', 'last', id, { review: false });
    store.reviewSequenceFrame(shot.id, sequence.id, { kind: 'scene', slot: 'last', assetId: id, retry: true, reason: '窗户方向不符' });
    assert.equal(store.getSequence(shot.id).scene.first, 'scene-first');
  }
  assert.equal(store.getSequence(shot.id).retries, 2);
  assert.equal(store.getSequence(shot.id).scene.last, 'tail-2');
  approve('scene', 'scene-first', 'tail-2');
  saveBox(1);
  assert.equal(store.getSequence(shot.id).stale, true);
  assert.throws(() => store.claimRun(shot.id, 'actor', { sequenceId: sequence.id, slot: 'first' }), /版本/);
});


test('首尾制作按顺序停在三个用户确认点，确认前不调用下一阶段', async t => {
  const { store, shot, sequence, addAsset, approve } = fixture(t);
  const { ShotSequence } = await import('../server/sequence.mjs');
  const started = [], jobs = [];
  const executor = {
    async startRun(shotId, kind, options) {
      started.push(kind + ':' + options.slot);
      const run = store.claimRun(shotId, kind, options);
      store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/' + run.id });
      const asset = addAsset(kind + '-' + options.slot, { runId: run.id, retrieval: 'download', originalVerified: true });
      store.finishRun(run.id, { status: 'completed', resultAssetId: asset.id });
      return run;
    },
  };
  const videoBridge = {
    listJobs: () => jobs,
    status: async () => ({ ready: true }),
    async submitPair(shotId, inputs) {
      assert.equal(inputs.firstAssetId, 'actor-first');
      assert.equal(inputs.lastAssetId, 'actor-last');
      assert.match(inputs.prompt, /<Picture 1>.*<Picture 2>/);
      const job = { id: 'video-1', sequenceId: sequence.id, status: 'completed', outputs: [{ mime: 'video/mp4' }] };
      jobs.push(job);
      return job;
    },
  };
  const runner = new ShotSequence({ store, executor, videoBridge, codex: { review: async () => ({ retry: false, reason: '符合' }) } });
  await runner.advance(shot.id);
  assert.equal(runner.view(shot.id).stage, 'await_scene');
  assert.deepEqual(started, ['scene:first', 'scene:last']);
  assert.equal(jobs.length, 0);
  approve('scene', 'scene-first', 'scene-last');
  await runner.advance(shot.id);
  assert.equal(runner.view(shot.id).stage, 'await_actor');
  assert.deepEqual(started, ['scene:first', 'scene:last', 'actor:first', 'actor:last']);
  assert.equal(jobs.length, 0);
  approve('actor', 'actor-first', 'actor-last');
  await runner.advance(shot.id);
  await runner.advance(shot.id);
  assert.equal(jobs.length, 1);
  assert.equal(runner.view(shot.id).stage, 'await_video');
  runner.approve(shot.id, { sequenceId: sequence.id, kind: 'video', videoJobId: 'video-1' });
  assert.equal(runner.view(shot.id).stage, 'completed');
});


test('已有 Blender 原生关键帧时直接使用实际导出，保留原有相机运动', async t => {
  const { store, shot, sequence } = fixture(t);
  const { ShotSequence } = await import('../server/sequence.mjs');
  const runner = new ShotSequence({
    store,
    codex: { plan: async () => ({ ...sequence.plan, cameraMove: [0.5, 0, 0.2] }) },
    sceneBridge: {
      async captureSequence(id, options) {
        assert.equal(id, shot.id);
        assert.equal(options.expectedRevision, sequence.whiteboxRevision);
        return sequence.bundle;
      },
      async updateTracks() { assert.fail('保存的 Blender 原生动画不能被覆盖'); },
    },
  });
  const prepared = await runner.prepare(shot.id, sequence.description, { useWhitebox: true });
  assert.equal(prepared.id, sequence.id);
  assert.equal(store.getWhitebox(shot.id).revision, sequence.whiteboxRevision);
});

test('单图模式只要求首帧，确认后走首帧视频', async t => {
  const { store, shot, sequence, addAsset, approve } = fixture(t, { videoMode: 'first' });
  assert.equal(shot.videoMode, 'first');
  assert.equal(sequence.videoMode, 'first');
  assert.throws(() => store.updateShot(shot.id, { videoMode: 'both' }), /视频模式/);
  const { ShotSequence } = await import('../server/sequence.mjs');
  const started = [], jobs = [];
  const executor = {
    async startRun(shotId, kind, options) {
      started.push(kind + ':' + options.slot);
      const run = store.claimRun(shotId, kind, options);
      store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/' + run.id });
      const asset = addAsset(kind + '-' + options.slot, { runId: run.id, retrieval: 'download', originalVerified: true });
      store.finishRun(run.id, { status: 'completed', resultAssetId: asset.id });
      return run;
    },
  };
  const videoBridge = {
    listJobs: () => jobs,
    status: async () => ({ ready: true }),
    async submitPair() { throw new Error('单图模式不能提交尾帧'); },
    async submitStill(_shotId, inputs) {
      assert.equal(inputs.assetId, 'actor-first');
      assert.match(inputs.prompt, /右移 1 米/);
      assert.match(inputs.prompt, /<Picture 1>/);
      assert.doesNotMatch(inputs.prompt, /<Picture 2>/);
      const job = { id: 'video-still', sequenceId: sequence.id, status: 'completed', outputs: [{ mime: 'video/mp4' }] };
      jobs.push(job);
      return job;
    },
  };
  const runner = new ShotSequence({ store, executor, videoBridge, codex: { review: async () => ({ retry: false, reason: '符合' }) } });
  await runner.advance(shot.id);
  assert.deepEqual(started, ['scene:first']);
  assert.throws(() => store.claimRun(shot.id, 'scene', { sequenceId: sequence.id, slot: 'last' }), /尾帧/);
  approve('scene', 'scene-first', null);
  await runner.advance(shot.id);
  assert.deepEqual(started, ['scene:first', 'actor:first']);
  approve('actor', 'actor-first', null);
  await runner.advance(shot.id);
  assert.equal(jobs.length, 1);
  assert.equal(runner.view(shot.id).stage, 'await_video');
  assert.equal(runner.view(shot.id).videoMode, 'first');
});

test('进行中的制作不能改视频模式，白模变化后可以改', t => {
  const { store, shot, saveBox } = fixture(t, { videoMode: 'endpoints' });
  assert.throws(() => store.updateShot(shot.id, { videoMode: 'first' }), /重新准备/);
  assert.equal(store.getShot(shot.id).videoMode, 'endpoints');
  assert.equal(store.updateShot(shot.id, { title: '茶室改名' }).title, '茶室改名');
  assert.equal(store.getShot(shot.id).videoMode, 'endpoints');
  saveBox(1);
  assert.equal(store.getSequence(shot.id).stale, true);
  assert.equal(store.updateShot(shot.id, { videoMode: 'first' }).videoMode, 'first');
});

test('多关键帧制作逐张走空景和人物审核，全部确认后只调用 keyframes 提交', async t => {
  const { store, shot, sequence, addAsset } = fixture(t, { videoMode: 'keyframes' });
  const { ShotSequence } = await import('../server/sequence.mjs');
  const started = [], jobs = [];
  const runner = new ShotSequence({ store,
    executor: { async startRun(shotId, kind, options) {
      started.push(kind + ':' + options.slot);
      const run = store.claimRun(shotId, kind, options);
      store.markSubmitted(run.id);
      const asset = addAsset(kind + '-' + options.slot, { runId: run.id, retrieval: 'download', originalVerified: true });
      store.finishRun(run.id, { status: 'completed', resultAssetId: asset.id });
      return run;
    } },
    codex: { review: async () => ({ retry: false, reason: '符合' }) },
    videoBridge: { listJobs: () => jobs, status: async () => ({ ready: true }),
      async submitKeyframes(_id, inputs) {
        assert.deepEqual(inputs.frames, [1, 61, 121].map((frame, i) => ({ frame, assetId: 'actor-' + ['first', 'middle', 'last'][i] })));
        assert.match(inputs.prompt, /^At 0\.00 seconds <Picture 1>[^\n]*\n\nintegrated_multimodal_description: \[Shot 1\]\n缓慢向右平移\n焦距 35 mm，右移 1 米\n/);
        assert.match(inputs.prompt, /supplied temporal keyframe anchors/);
        assert.doesNotMatch(inputs.prompt, /<Picture [2-9]>/);
        const job = { id: 'multi-video', sequenceId: sequence.id, status: 'completed' };
        jobs.push(job); return job;
      },
      async submitPair() { assert.fail('不能退回首尾帧'); },
      async submitStill() { assert.fail('不能退回首帧'); },
    },
  });
  t.after(() => runner.close());
  for (const kind of ['scene', 'actor']) {
    await runner.advance(shot.id);
    assert.equal(runner.view(shot.id).stage, 'await_' + kind);
    assert.equal(jobs.length, 0);
    runner.approve(shot.id, { sequenceId: sequence.id, kind, frameAssetIds: store.getSequence(shot.id)[kind] });
    if (kind === 'actor') await runner.resume(shot.id, { sequenceId: sequence.id });
  }
  await runner.advance(shot.id);
  assert.deepEqual(started, ['scene:first', 'scene:middle', 'scene:last', 'actor:first', 'actor:middle', 'actor:last']);
  assert.equal(jobs.length, 1);
  assert.equal(runner.view(shot.id).stage, 'await_video');
  assert.equal(runner.view(shot.id).videoMode, 'keyframes');
});

test('白膜选用时采样数量传到 Blender，非法数量在导出前拒绝', async t => {
  const { store, shot, sequence } = fixture(t, { videoMode: 'keyframes' });
  const { ShotSequence } = await import('../server/sequence.mjs');
  let captured = 0;
  const runner = new ShotSequence({ store,
    codex: { plan: async () => assert.fail('不自动重写镜头与机位') },
    sceneBridge: { async captureSequence(_id, options) {
      captured++;
      assert.equal(options.keyframeCount, 5);
      return sequence.bundle;
    } },
  });
  await assert.rejects(() => runner.prepare(shot.id, sequence.description, { keyframeCount: 2, useWhitebox: true }), /关键帧数量/);
  assert.equal(captured, 0);
  await runner.prepare(shot.id, sequence.description, { keyframeCount: 5, useWhitebox: true });
  assert.equal(captured, 1);
});

for (const prompt of ['缓慢向右平移\n焦距 35 mm，右移 1 米', '']) {
  test(`升级后继续旧上传失败任务，保留${prompt ? '旧版动作' : '空'}提示词和原任务编号`, async t => {
    const { store, shot, sequence, complete, approve } = fixture(t);
    const { ShotSequence } = await import('../server/sequence.mjs');
    const { VideoBridge } = await import('../server/video.mjs');
    for (const kind of ['scene', 'actor']) {
      complete(kind, 'first', kind + '-first');
      complete(kind, 'last', kind + '-last');
      approve(kind, kind + '-first', kind + '-last');
    }
    let uploadFails = true;
    const submitted = [];
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      if (path === '/system_stats') return Response.json({ system: {}, devices: [] });
      if (path === '/upload/image') {
        if (uploadFails) throw new Error('old upload failed');
        return Response.json({ name: 'restored-frame.png' });
      }
      if (path === '/prompt') {
        submitted.push(JSON.parse(options.body));
        return Response.json({ prompt_id: 'restored-prompt' });
      }
      if (path === '/history/restored-prompt') return Response.json({ 'restored-prompt': {
        status: { completed: true }, outputs: { '4': { videos: [{ filename: 'restored.mp4' }] } },
      } });
      if (path === '/view') return new Response(Buffer.from('000000186674797069736f6d0000020069736f6d69736f32000000086d6f6f760000000c6d64617401020304', 'hex'));
      throw new Error('Unexpected ComfyUI request: ' + path);
    };
    const oldBridge = new VideoBridge({ store, fetchImpl });
    oldBridge.configure({ workflow: {
      '1': { class_type: 'LoadImage', inputs: { image: 'first.png' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
      '3': { class_type: 'LoadImage', inputs: { image: 'last.png' } },
    }, imageNodeId: '1', lastImageNodeId: '3', promptNodeId: '2' });
    await assert.rejects(oldBridge.submitPair(shot.id, { firstAssetId: 'actor-first', lastAssetId: 'actor-last', prompt,
      sceneVersion: sequence.sceneVersion, whiteboxRevision: sequence.whiteboxRevision, sequenceId: sequence.id }), /old upload failed/);
    const oldJob = oldBridge.listJobs(shot.id)[0];
    assert.equal(oldJob.retryable, true);
    store.updateSequenceProgress(shot.id, sequence.id, { error: 'old upload failed' });

    uploadFails = false;
    const videoBridge = new VideoBridge({ store, fetchImpl });
    const runner = new ShotSequence({ store, videoBridge });
    t.after(() => runner.close());
    await runner.resume(shot.id, { sequenceId: sequence.id });
    await runner.advance(shot.id);
    assert.equal(runner.view(shot.id).error, null);
    assert.equal(runner.view(shot.id).stage, 'await_video');
    assert.equal(videoBridge.listJobs(shot.id).length, 1);
    assert.equal(videoBridge.listJobs(shot.id)[0].id, oldJob.id);
    assert.deepEqual(videoBridge.listJobs(shot.id)[0].inputs, oldJob.inputs);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].client_id, oldJob.id);
    assert.equal(submitted[0].prompt['2'].inputs.text, prompt);
  });
}

