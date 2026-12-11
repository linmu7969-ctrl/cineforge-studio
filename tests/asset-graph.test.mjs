import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAssetGraph } from '../src/asset-graph.mjs';

const image = id => ({ id, name: `${id}.png`, width: 1600, height: 900 });
const shot = (extra = {}) => ({ id: 'shot', sceneVersion: 2, sceneAssetId: 'scene', approvedSceneVersion: 2,
  actorAssetId: 'actor', status: 'completed', videoMode: 'first', references: [], runs: [], ...extra });
const assets = ['identity', 'scene-ref', 'scene', 'actor', 'whitebox'].map(image);

test('direct sequence without whitebox does not invent missing empty-scene or model dependencies', () => {
  const value = shot({ videoMode: 'endpoints', sceneAssetId: null, approvedSceneVersion: null });
  const sequence = { id: 'direct', sceneVersion: value.sceneVersion, whiteboxRevision: null, useWhitebox: false, generateScene: false,
    referencesApproved: true, videoMode: 'endpoints', scene: {}, actor: { first: 'actor', last: 'actor-last' }, actorApproved: true,
    bundle: { frames: [{ slot: 'first', frame: 1 }, { slot: 'last', frame: 3 }] } };
  const graph = buildAssetGraph({ assets: [...assets, image('actor-last')], shot: value, sequence });
  assert.ok(!graph.gaps.some(gap => /空景|白模|重新准备/.test(gap.text)));
  assert.equal(graph.nodes.filter(node => node.id.startsWith('scene-missing:')).every(node => node.data.state === 'optional'), true);
});

test('white background skips missing scene and approval gaps while still requiring actor approval', () => {
  const value = shot({ scenePrompt: '', sceneAssetId: null, approvedSceneVersion: null, status: 'actor_candidate' });
  const graph = buildAssetGraph({ assets, shot: value });
  assert.ok(!graph.gaps.some(gap => /空景/.test(gap.text)));
  assert.ok(graph.gaps.some(gap => gap.text === '确认人物成图'));
  const approved = buildAssetGraph({ assets, shot: { ...value, status: 'completed', approvedSceneVersion: value.sceneVersion } });
  assert.ok(!approved.gaps.some(gap => /空景|确认人物成图/.test(gap.text)));
});

test('shows recorded image dependencies without inventing identity references for empty scenes', () => {
  const references = [{ ...image('identity'), usageRole: 'identity' }, { ...image('scene-ref'), usageRole: 'scene' }];
  const graph = buildAssetGraph({ assets, shot: shot({ references, runs: [
    { kind: 'scene', status: 'completed', resultAssetId: 'scene', inputs: { references } },
    { kind: 'actor', status: 'completed', resultAssetId: 'actor', inputs: { references, shot: { sceneAssetId: 'scene' } } },
  ] }) });
  const recorded = graph.edges.filter(edge => edge.data.recorded);
  assert.ok(recorded.some(edge => edge.source === 'asset:scene-ref' && edge.target === 'asset:scene'));
  assert.ok(!recorded.some(edge => edge.source === 'asset:identity' && edge.target === 'asset:scene'));
  assert.ok(recorded.some(edge => edge.source === 'asset:identity' && edge.target === 'asset:actor'));
  assert.ok(recorded.some(edge => edge.source === 'asset:scene' && edge.target === 'asset:actor'));
  assert.equal(graph.nodes.filter(node => node.id === 'asset:identity').length, 1);
  assert.ok(!graph.edges.some(edge => !edge.data.recorded && edge.source === 'asset:scene' && edge.target === 'asset:actor'));
});

test('confirmed images do not imply a completed video, and an optional whitebox is not a missing requirement', () => {
  const graph = buildAssetGraph({ assets, shot: shot() });
  assert.equal(graph.completedVideo, false);
  assert.deepEqual(graph.gaps.map(gap => gap.text), ['生成当前版本视频']);
  assert.equal(graph.nodes.find(node => node.id === 'whitebox-summary').data.state, 'optional');
});

test('a reused reference that is also the selected result keeps its result status on the canvas', () => {
  const graph = buildAssetGraph({ assets, shot: shot({ references: [{ ...image('scene'), usageRole: 'scene' }] }) });
  const result = graph.nodes.filter(node => node.id === 'asset:scene');
  assert.equal(result.length, 1);
  assert.equal(result[0].data.status, '已确认空景');
  assert.equal(result[0].data.title, '空景 v2');
});

test('flags missing source files even when the shot still stores approval flags', () => {
  const graph = buildAssetGraph({ assets: [], shot: shot() });
  assert.equal(graph.nodes.find(node => node.id === 'asset:scene').data.state, 'missing');
  assert.equal(graph.nodes.find(node => node.id === 'asset:actor').data.state, 'missing');
  assert.ok(graph.gaps.some(gap => gap.text === '补齐空景图片'));
  assert.ok(graph.gaps.some(gap => gap.text === '补齐人物成图'));
});

test('historical video cannot complete a changed scene, actor image, or camera track', () => {
  const snapshot = { camera: 'camera', tracks: { camera: [{ frame: 1 }, { frame: 121 }] } };
  const job = { id: 'video', status: 'completed', inputs: { sceneVersion: 2, assetId: 'actor', motionJson: snapshot }, outputs: [{ mime: 'video/mp4' }] };
  const options = { assets, shot: shot(), box: { revision: 3, snapshot }, jobs: [job] };
  assert.equal(buildAssetGraph(options).completedVideo, true);
  for (const changed of [
    { ...options, shot: shot({ sceneVersion: 3 }) },
    { ...options, shot: shot({ actorAssetId: 'new-actor' }) },
    { ...options, box: { revision: 4, snapshot: { ...snapshot, tracks: { camera: [{ frame: 1 }, { frame: 241 }] } } } },
  ]) {
    const graph = buildAssetGraph(changed);
    assert.equal(graph.completedVideo, false);
    assert.equal(graph.nodes.find(node => node.id === 'video:video').data.state, 'stale');
  }
});

test('partial keyframes and stale sequences remain visible as incomplete work', () => {
  const box = { revision: 4, snapshot: {} };
  const sequence = { id: 'sequence', videoMode: 'keyframes', sceneVersion: 2, whiteboxRevision: 4,
    scene: { first: 'scene' }, actor: {}, bundle: { frames: [{ slot: 'first', frame: 1, cameraAssetId: 'whitebox' },
      { slot: 'mid', frame: 61 }, { slot: 'last', frame: 121 }] } };
  const options = { assets, box, sequence, shot: shot({ videoMode: 'keyframes' }) };
  const graph = buildAssetGraph(options);
  assert.ok(graph.nodes.some(node => node.id === 'scene-missing:last'));
  assert.ok(graph.nodes.some(node => node.id === 'actor-missing:mid'));
  assert.ok(graph.gaps.some(gap => gap.text === '补齐空景图片'));
  const stale = buildAssetGraph({ ...options, box: { ...box, revision: 5 } });
  assert.equal(stale.sequenceStale, true);
  assert.equal(stale.nodes.find(node => node.id === 'asset:whitebox').data.state, 'stale');
  assert.ok(!stale.edges.some(edge => edge.source === 'whitebox-summary' && edge.data.recorded));
});

test('read failures are unknown states and pending GPT tasks expose recovery rather than automatic submission', () => {
  const graph = buildAssetGraph({ assets, shot: shot({ runs: [{ id: 'pending', kind: 'actor', status: 'needs_review',
    detail: '原图尚未回收', chatUrl: 'https://chatgpt.com/c/existing', inputs: {} }] }), errors: { jobs: 'offline', sequence: 'offline' } });
  const task = graph.nodes.find(node => node.id === 'run:pending').data;
  assert.equal(task.status, '待核对原任务');
  assert.equal(task.chatUrl, 'https://chatgpt.com/c/existing');
  assert.equal(graph.nodes.find(node => node.id === 'video-missing').data.status, '视频状态读取失败');
  assert.ok(graph.gaps.some(gap => gap.text.includes('状态读取失败')));
});

test('failed current-generation tasks show their actual failure details', () => {
  const graph = buildAssetGraph({ assets, shot: shot({ actorAssetId: null, status: 'scene_approved', runs: [
    { id: 'failed', kind: 'actor', status: 'failed', detail: '输入框填写失败', createdAt: '2026-11-14', inputs: { shot: { sceneVersion: 2 } } },
  ] }) });
  assert.equal(graph.nodes.find(node => node.id === 'run:failed').data.state, 'failed');
  assert.equal(graph.nodes.find(node => node.id === 'run:failed').data.detail, '输入框填写失败');
});
