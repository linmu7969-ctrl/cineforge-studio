import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { importImage } from '../server/assets.mjs';
import { buildImageTask } from '../server/prompts.mjs';

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), '网页版提示词-'));
  const store = createStore({ root });
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const bytes = await sharp({
    create: { width: 3, height: 2, channels: 3, background: '#777777' },
  })
    .png()
    .toBuffer();
  const add = (name, role = 'reference', provenance = {}) =>
    importImage(store, { name, role, provenance, bytes });
  return { store, add };
}

test('无场景可直接生成白底人物，冻结白底策略并可审核成图', async t => {
  const { store, add } = await fixture(t);
  const identity = await add('人物.png', 'identity');
  const environment = await add('环境.png', 'scene');
  const shot = store.createShot({ title: '白底', scenePrompt: '  ', actorPrompt: '她抬起右手。' });
  store.linkAsset(shot.id, identity.id, 'identity');
  store.linkAsset(shot.id, environment.id, 'scene');
  const run = store.claimRun(shot.id, 'actor');
  const task = buildImageTask(run, store);
  assert.equal(run.inputs.backgroundMode, 'white');
  assert.match(task.prompt, /纯白色无缝背景/);
  assert.match(task.prompt, /她抬起右手/);
  assert.doesNotMatch(task.prompt, /附件1的空景底图|以附件1底图为准/);
  assert.deepEqual(task.attachments.map(item => item.id), [identity.id]);
  const result = await add('白底人物.png');
  store.finishRun(run.id, { status: 'completed', resultAssetId: result.id });
  const approved = store.approveActor(shot.id, result.id, shot.sceneVersion);
  assert.equal(approved.status, 'completed');
  assert.equal(approved.approvedSceneVersion, approved.sceneVersion);
  assert.equal(approved.sceneAssetId, null);
  store.updateShot(shot.id, { scenePrompt: '办公室' });
  assert.match(buildImageTask(run, store).prompt, /纯白色无缝背景/);
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
});

test('未填场景的空景任务也使用白底，有场景要求仍须确认空景', async t => {
  const { store } = await fixture(t);
  const shot = store.createShot({ title: '白底' });
  const run = store.claimRun(shot.id, 'scene');
  assert.match(buildImageTask(run, store).prompt, /纯白色无缝背景/);
  store.finishRun(run.id, { status: 'failed' });
  store.updateShot(shot.id, { scenePrompt: '办公室', actorPrompt: '她站着。' });
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
});

test('空景任务使用领取时的提示词和画幅，不夹带人物服装参考', async (t) => {
  const { store, add } = await fixture(t);
  const composition = await add('白膜.png', 'composition', {
    source: 'blender-whitebox',
    frame: 25,
  });
  const identity = await add('人物.png', 'identity');
  const shot = store.createShot({
    title: '天台',
    aspect: '9:16',
    scenePrompt: '原始天台描述',
  });
  store.updateShot(shot.id, { sceneFrame: 25 });
  store.linkAsset(shot.id, composition.id, 'composition');
  store.linkAsset(shot.id, identity.id, 'identity');
  const run = store.claimRun(shot.id, 'scene');
  store.finishRun(run.id, { status: 'failed' });
  store.updateShot(shot.id, { scenePrompt: '后来的草稿', aspect: '16:9' });
  const task = buildImageTask(run, store);
  assert.ok(task.prompt.includes('原始天台描述'));
  assert.equal(task.prompt.includes('后来的草稿'), false);
  assert.ok(task.prompt.includes('9:16'));
  assert.ok(task.prompt.includes('25'));
  assert.ok(task.prompt.includes('无人'));
  assert.ok(task.prompt.includes('白膜'));
  assert.equal(Object.hasOwn(run.inputs, 'performancePolicy'), false);
  assert.doesNotMatch(task.prompt, /默认采用日常克制的表演/);
  assert.deepEqual(
    task.attachments.map((asset) => asset.id),
    [composition.id],
  );
});

test('新人物图冻结沿用情绪策略，旧v1任务保留原词', async t => {
  const { store, add } = await fixture(t);
  const scene = await add('确认空景.png', 'scene_result');
  const actorPrompt = '她安静接听电话，仍然难过，嘴唇微张。';
  const shot = store.createShot({ title: '参考情绪', actorPrompt });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = store.claimRun(shot.id, 'actor');
  assert.equal(run.inputs.performancePolicy, 'understated-v2');
  const current = buildImageTask(run, store).prompt;
  assert.ok(current.includes(actorPrompt));
  assert.match(current, /未指定情绪变化时沿用已有的人物状态/);
  assert.doesNotMatch(current, /微笑时默认|嘴唇自然相合/);
  const old = structuredClone(run);
  old.inputs.performancePolicy = 'understated-v1';
  const legacy = buildImageTask(old, store).prompt;
  assert.match(legacy, /微笑时默认轻微抬起嘴角，嘴唇自然相合/);
  assert.doesNotMatch(legacy, /未指定情绪变化时沿用已有的人物状态/);
});

test('新人物图冻结日常克制策略，明确强烈表演原文优先，旧任务不新增策略', async t => {
  const { store, add } = await fixture(t);
  const scene = await add('确认空景.png', 'scene_result');
  for (const actorPrompt of ['她看向门口，微笑。', '她放声大哭，快步转身后跑向门口。', '她仰头大笑，拍了两下手。']) {
    const shot = store.createShot({ title: '表演默认', actorPrompt });
    const candidate = store.setScene(shot.id, { assetId: scene.id });
    store.approveScene(shot.id, candidate.sceneVersion);
    const run = store.claimRun(shot.id, 'actor');
    assert.equal(store.getRun(run.id).inputs.performancePolicy, 'understated-v2');
    const prompt = buildImageTask(run, store).prompt;
    assert.ok(prompt.includes(actorPrompt));
    assert.match(prompt, /默认采用日常克制的表演.*眼神.*脸颊.*嘴/);
    assert.match(prompt, /未指定情绪变化时沿用已有的人物状态/);
    assert.doesNotMatch(prompt, /微笑时默认|嘴唇自然相合/);
    assert.match(prompt, /明确指定.*情绪强度.*完整肢体动作.*优先/);

    const legacy = structuredClone(run);
    delete legacy.inputs.performancePolicy;
    const legacyPrompt = buildImageTask(legacy, store).prompt;
    assert.doesNotMatch(legacyPrompt, /默认采用日常克制的表演|嘴唇自然相合/);
    assert.ok(legacyPrompt.includes(actorPrompt));
    store.finishRun(run.id, { status: 'failed' });
  }
});

test('人物任务第一张附件是冻结的已确认空景，同图的多种用途只上传一次', async (t) => {
  const { store, add } = await fixture(t);
  const identity = await add('林晓.png', 'identity');
  const scene = await add('已确认空景.png', 'scene_result');
  const otherScene = await add('空间参考.png', 'scene');
  const shot = store.createShot({
    title: '人物入景',
    aspect: '16:9',
    actorPrompt: '林晓站在栏杆旁，回望镜头',
  });
  store.linkAsset(shot.id, identity.id, 'identity');
  store.linkAsset(shot.id, identity.id, 'costume');
  store.linkAsset(shot.id, otherScene.id, 'scene');
  store.linkAsset(shot.id, scene.id, 'scene');
  const candidate = store.setScene(shot.id, { assetId: scene.id, frame: 49 });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = store.claimRun(shot.id, 'actor');
  const task = buildImageTask(run, store);
  assert.equal(task.attachments[0].id, scene.id);
  assert.equal(
    task.attachments.filter((asset) => asset.id === identity.id).length,
    1,
  );
  assert.equal(
    task.attachments.filter((asset) => asset.id === scene.id).length,
    1,
  );
  const identityLabel = task.prompt
    .split('\n')
    .find((line) => line.includes(JSON.stringify(identity.name)));
  assert.ok(
    identityLabel.includes('人物身份') && identityLabel.includes('服装'),
  );
  assert.ok(task.prompt.includes(`v${candidate.sceneVersion}`));
  assert.ok(task.prompt.includes('49'));
  assert.ok(task.prompt.includes('林晓站在栏杆旁，回望镜头'));
  assert.ok(task.prompt.includes('候选'));
});

test('同名附件在提示词和上传列表里使用不同文件名', async (t) => {
  const { store, add } = await fixture(t);
  const scene = await add('gpt-image.png', 'scene_result');
  const costume = await add('gpt-image.png', 'costume');
  const shot = store.createShot({ title: '重名', aspect: '16:9', actorPrompt: '人物入镜' });
  store.linkAsset(shot.id, costume.id, 'costume');
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const task = buildImageTask(store.claimRun(shot.id, 'actor'), store);
  assert.deepEqual(task.attachments.map((asset) => asset.name), ['gpt-image.png', 'gpt-image-服装.png']);
  assert.equal(task.attachments[0].id, scene.id);
  assert.equal(task.attachments[1].id, costume.id);
  assert.equal(store.getAsset(costume.id).name, 'gpt-image.png');
  assert.ok(task.prompt.includes('"gpt-image-服装.png"'));
});

test('缺少本轮提示词或冻结空景审批时不能构造提交任务', async (t) => {
  const { store } = await fixture(t);
  const empty = store.createShot({ title: '空提示词', aspect: '9:16' });
  assert.throws(
    () =>
      buildImageTask(
        { kind: 'scene', inputs: { shot: empty, references: [] } },
        store,
      ),
    /空景提示词/,
  );
  assert.throws(
    () =>
      buildImageTask(
        {
          kind: 'actor',
          inputs: { shot: { ...empty, actorPrompt: '站立' }, references: [] },
        },
        store,
      ),
    /确认.*空景|空景.*确认/,
  );
  assert.throws(
    () =>
      buildImageTask(
        { kind: 'video', inputs: { shot: empty, references: [] } },
        store,
      ),
    /任务类型/,
  );
});

test('附件路径由已登记素材解析，冻结摘要不符或文件被改动时拒绝', async (t) => {
  const { store, add } = await fixture(t);
  const scene = await add('场景.png', 'scene');
  const shot = store.createShot({ title: '校验附件', scenePrompt: '天台空景' });
  store.linkAsset(shot.id, scene.id, 'scene');
  const run = store.claimRun(shot.id, 'scene');
  run.inputs.references[0].path = 'C:\\private\\not-an-asset.png';
  assert.equal(buildImageTask(run, store).attachments[0].path, scene.path);
  const changed = structuredClone(run);
  changed.inputs.references[0].sha256 = '0'.repeat(64);
  assert.throws(() => buildImageTask(changed, store), /变化|摘要/);
  writeFileSync(scene.path, 'changed');
  assert.throws(() => buildImageTask(run, store), /变化|损坏/);
});
