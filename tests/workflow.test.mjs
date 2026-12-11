import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), '吞声-工作台-'));
  const opened = [];
  const open = () => { const store = createStore({ root }); opened.push(store); return store; };
  const store = open();
  t.after(() => { opened.forEach((item) => item.close()); rmSync(root, { recursive: true, force: true }); });
  return { root, store, open };
}

function addSceneAsset(store, root, id = 'scene-a') {
  const path = join(root, 'assets', `${id}.png`);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL9kAAAAASUVORK5CYII=', 'base64');
  writeFileSync(path, image);
  store.registerAsset({ id, name: `${id}.png`, path, mime: 'image/png', width: 1, height: 1 });
  return id;
}

test('人物任务必须等待用户确认对应版本的空景', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '天台镜头', aspect: '9:16' });
  const scene = store.setScene(shot.id, { assetId: addSceneAsset(store, root), frame: 0 });
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
  store.approveScene(shot.id, scene.sceneVersion);
  assert.equal(store.claimRun(shot.id, 'actor').status, 'running');
});

test('更换机位或场景后，之前的空景确认不能继续使用', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '屋顶', aspect: '9:16', scenePrompt: '屋顶空景' });
  const scene = store.setScene(shot.id, { assetId: addSceneAsset(store, root), frame: 12 });
  store.approveScene(shot.id, scene.sceneVersion);
  const next = store.touchScene(shot.id, scene.sceneVersion);
  assert.equal(next.sceneVersion, scene.sceneVersion + 1);
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
  assert.throws(() => store.approveScene(shot.id, scene.sceneVersion), /版本/);
});

test('切换生图参考帧后必须重新确认对应空景', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '参考帧', aspect: '9:16', scenePrompt: '参考帧空景' });
  const candidate = store.setScene(shot.id, { assetId: addSceneAsset(store, root), frame: 1 });
  store.approveScene(shot.id, candidate.sceneVersion);
  const changed = store.updateShot(shot.id, { sceneFrame: 25 });
  assert.equal(changed.sceneFrame, 25);
  assert.equal(changed.approvedSceneVersion, null);
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
  assert.equal(store.claimRun(shot.id, 'scene').inputs.shot.sceneFrame, 25);
});

test('默认并发上限为 3 份，设为 1 时保持严格单任务锁', (t) => {
  const { store, open } = project(t);
  const another = open();
  assert.equal(store.getMaxConcurrentRuns(), 3);
  const shots = [1, 2, 3, 4].map((n) => store.createShot({ title: `镜头${n}`, aspect: '9:16' }));
  const r1 = store.claimRun(shots[0].id, 'scene');
  const r2 = another.claimRun(shots[1].id, 'scene');
  const r3 = store.claimRun(shots[2].id, 'scene');
  assert.throws(() => another.claimRun(shots[3].id, 'scene'), /并发上限/);
  store.finishRun(r1.id, { status: 'failed', detail: 'test' });
  store.finishRun(r2.id, { status: 'failed', detail: 'test' });
  store.finishRun(r3.id, { status: 'failed', detail: 'test' });
  store.setMaxConcurrentRuns(1);
  assert.equal(open().getMaxConcurrentRuns(), 1);
  const serial = store.claimRun(shots[0].id, 'scene');
  assert.throws(() => another.claimRun(shots[1].id, 'scene'), /任务|运行/);
  store.finishRun(serial.id, { status: 'failed', detail: 'test' });
  assert.equal(another.claimRun(shots[1].id, 'scene').status, 'running');
});

test('中断后的未知结果需要核对，不会自动重发', (t) => {
  const { store } = project(t);
  const shot = store.createShot({ title: '中断测试', aspect: '16:9' });
  const run = store.claimRun(shot.id, 'scene');
  store.recoverInterruptedRuns();
  assert.equal(store.getRun(run.id).status, 'needs_review');
  assert.throws(() => store.claimRun(shot.id, 'scene'), /任务|核对/);
  store.resolveInterruptedRun(run.id, 'not_submitted');
  assert.equal(store.claimRun(shot.id, 'scene').status, 'running');
});

test('取消待完成任务只解除本镜头占用，保留对话、素材和历史，迟到结果不能回填', t => {
  const { store, root, open } = project(t);
  const shot = store.createShot({ title: '取消任务' });
  const other = store.createShot({ title: '其他镜头' });
  const assetId = addSceneAsset(store, root);
  const completed = store.claimRun(shot.id, 'scene');
  store.finishRun(completed.id, { status: 'completed', resultAssetId: assetId });
  const pending = store.claimRun(shot.id, 'scene');
  store.markSubmitted(pending.id, { chatUrl: 'https://chatgpt.com/c/original' });
  store.finishRun(pending.id, { status: 'failed', detail: '下载中断' });
  assert.deepEqual(store.cancelShotRuns(other.id), []);
  assert.equal(store.getRun(pending.id).status, 'needs_review');
  assert.equal(store.cancelShotRuns(shot.id)[0].status, 'cancelled');
  assert.deepEqual(store.cancelShotRuns(shot.id), []);
  assert.equal(store.getRun(completed.id).status, 'completed');
  assert.equal(store.getShot(shot.id).sceneAssetId, assetId);
  assert.equal(store.getRun(pending.id).chatUrl, 'https://chatgpt.com/c/original');
  assert.ok(store.getRun(pending.id).submittedAt);
  assert.equal(open().getRun(pending.id).status, 'cancelled');
  assert.throws(() => store.finishRun(pending.id, { status: 'completed', resultAssetId: assetId }), /不接受/);
  assert.equal(store.updateShot(shot.id, { actorPrompt: '取消后可编辑' }).actorPrompt, '取消后可编辑');
  assert.equal(store.claimRun(other.id, 'scene').status, 'running');
});

test('关闭并重开后仍记得空景确认及镜头信息', (t) => {
  const { root, store, open } = project(t);
  const shot = store.createShot({ title: '林晓—天台', aspect: '9:16' });
  const scene = store.setScene(shot.id, { assetId: addSceneAsset(store, root), frame: 4 });
  store.approveScene(shot.id, scene.sceneVersion);
  const reopened = open();
  assert.equal(reopened.getShot(shot.id).title, '林晓—天台');
  assert.equal(reopened.claimRun(shot.id, 'actor').status, 'running');
});

test('提交到聊天后失败时保持待核对，避免重复发送', (t) => {
  const { store } = project(t);
  const shot = store.createShot({ title: '提交后断网', aspect: '9:16' });
  const run = store.claimRun(shot.id, 'scene');
  store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/test' });
  assert.throws(() => store.markSubmitted(run.id), /重复/);
  assert.equal(store.finishRun(run.id, { status: 'failed' }).status, 'needs_review');
  assert.throws(() => store.claimRun(shot.id, 'scene'), /核对/);
});

test('重启后可补登记原请求的图片，保留提交记录并解除串行锁', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '补登记', aspect: '9:16', scenePrompt: '原始提示词' });
  const run = store.claimRun(shot.id, 'scene');
  store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/existing' });
  store.recoverInterruptedRuns();
  const assetId = addSceneAsset(store, root);
  const completed = store.finishRun(run.id, { status: 'completed', resultAssetId: assetId });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.chatUrl, 'https://chatgpt.com/c/existing');
  assert.equal(completed.inputs.shot.scenePrompt, '原始提示词');
  assert.equal(store.getShot(shot.id).status, 'scene_candidate');
  assert.equal(store.claimRun(shot.id, 'scene').status, 'running');
});

test('已核对网页明确失败的请求可结束，但不能静默重试', (t) => {
  const { store } = project(t);
  const shot = store.createShot({ title: '网页失败', aspect: '9:16' });
  const run = store.claimRun(shot.id, 'scene');
  store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/failed' });
  store.recoverInterruptedRuns();
  assert.throws(() => store.claimRun(shot.id, 'scene'), /核对/);
  assert.equal(store.resolveInterruptedRun(run.id, 'failed_confirmed').status, 'failed');
  assert.equal(store.claimRun(shot.id, 'scene').status, 'running');
});

test('已确认空景文件发生变化时不得继续人物生成', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '素材被更改', aspect: '9:16' });
  const id = addSceneAsset(store, root);
  const scene = store.setScene(shot.id, { assetId: id, frame: 0 });
  store.approveScene(shot.id, scene.sceneVersion);
  writeFileSync(join(root, 'assets', `${id}.png`), 'changed');
  assert.throws(() => store.claimRun(shot.id, 'actor'), /变化|损坏/);
});

test('人物候选必须由用户确认对应图片才算完成', (t) => {
  const { root, store } = project(t);
  const shot = store.createShot({ title: '人物审核', aspect: '9:16' });
  const scene = store.setScene(shot.id, { assetId: addSceneAsset(store, root), frame: 0 });
  store.approveScene(shot.id, scene.sceneVersion);
  const run = store.claimRun(shot.id, 'actor');
  const actorId = addSceneAsset(store, root, 'actor-a');
  store.finishRun(run.id, { status: 'completed', resultAssetId: actorId });
  assert.equal(store.getShot(shot.id).status, 'actor_candidate');
  assert.throws(() => store.approveActor(shot.id, 'wrong-image', scene.sceneVersion), /图片|版本/);
  assert.equal(store.approveActor(shot.id, actorId, scene.sceneVersion).status, 'completed');
});

test('画布上的节点位置保存后可以重新打开', (t) => {
  const { store, open } = project(t);
  const shot = store.createShot({ title: '可保存的画布', aspect: '9:16' });
  store.saveLayout(shot.id, { scene: { x: 321.5, y: 90 }, actor: { x: 710, y: 340 } });
  assert.deepEqual(open().getShot(shot.id).nodeLayout.scene, { x: 321.5, y: 90 });
  assert.throws(() => store.saveLayout(shot.id, { scene: { x: Infinity, y: 1 } }), /位置/);
});
