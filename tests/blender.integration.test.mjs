import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { BlenderBridge, resolveBlenderExecutable } from '../server/blender.mjs';
import { createHttpServer } from '../server/http.mjs';
import { buildH3KeyframeConfig } from '../server/keyframes.mjs';

test('独立 Blender 后台渲染三张和五张关键帧，映射 H3 且不改变源工程', {
  skip: process.env.TUNSENG_TEST_KEYFRAMES !== '1', timeout: 240_000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-keyframes-'));
  const store = createStore({ root });
  const bridge = new BlenderBridge({ store });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  // Every operation uses an isolated process; never open or replace the user's live scene.
  bridge.invoke = async payload => {
    const executable = resolveBlenderExecutable();
    const { stdout } = await promisify(execFile)(executable, ['--background', '--factory-startup', '--disable-autoexec',
      '--python-exit-code', '1', '--python', resolve('blender/whitebox.py'), '--', JSON.stringify(payload)],
    { windowsHide: true, timeout: 90_000 });
    return JSON.parse(stdout.match(/TUNSENG_JSON=(\{[^\r\n]*\})/)[1]);
  };
  const shot = store.createShot({ title: 'keyframe isolated test', aspect: '16:9' });
  const initial = await bridge.create(shot.id);
  const camera = initial.snapshot.objects.find(o => o.role === 'camera');
  const box = await bridge.updateTracks(shot.id, { expectedRevision: initial.revision, tracks: {
    [camera.name]: [7, 31, 55].map((frame, i) => ({ frame, interpolation: 'linear',
      transform: { ...camera, position: [camera.position[0] + i, ...camera.position.slice(1)] } })),
  } });
  const source = readFileSync(box.blendPath);
  for (const count of [3, 5]) {
    const bundle = await bridge.captureSequence(shot.id, { expectedRevision: box.revision, keyframeCount: count });
    assert.equal(bundle.frames.length, count);
    assert.deepEqual(bundle.frames.map(f => f.frame), count === 3 ? [7, 31, 55] : [7, 19, 31, 43, 55]);
    assert.deepEqual(bundle.frames.map(f => Number(f.camera.position[0].toFixed(2))), count === 3 ? [0, 1, 2] : [0, 0.5, 1, 1.5, 2]);
    for (const f of bundle.frames) assert.equal((await sharp(store.getAsset(f.cameraAssetId).path).metadata()).format, 'png');
    const graph = JSON.parse(readFileSync(new URL('../workflows/minimax-h3-fl2v-8gb.api.json', import.meta.url)));
    const result = buildH3KeyframeConfig({ workflow: graph, imageNodeId: '17', imageInput: 'image', lastImageNodeId: '18' },
      bundle.frames.map(f => ({ frame: f.frame, image: `${f.slot}.png` })));
    assert.deepEqual(result.keyframes.map(f => f.frameIdx), count === 3 ? [0, 62, 123] : [0, 31, 62, 92, 123]);
    assert.deepEqual(readFileSync(box.blendPath), source);
  }
});

test('真实 Blender 按保存的相机轨迹导出三格分镜和实际机位', { skip: process.env.TUNSENG_TEST_BLENDER !== '1', timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), '白膜分镜测试-'));
  const store = createStore({ root });
  const bridge = new BlenderBridge({ store });
  t.after(async () => { await bridge.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const shot = store.createShot({ title: '三格分镜测试', aspect: '16:9' });
  const initial = await bridge.create(shot.id);
  await assert.rejects(async () => bridge.captureSequence(shot.id, { expectedRevision: initial.revision }), /相机.*(?:轨道|关键帧)/);
  const windowName = `North window ${shot.id.slice(0, 8)}`;
  const window = await bridge.client.callTool({ name: 'execute_blender_code', arguments: { code: `
import bpy
scene = bpy.context.scene
origin = bpy.data.objects.new(${JSON.stringify(`World offset ${shot.id.slice(0, 8)}`)}, None)
scene.collection.objects.link(origin)
origin.location = (1.25, -0.5, 0.2)
scene.camera.parent = origin
next(obj for obj in scene.objects if obj.get('tunseng_role') == 'actor').parent = origin
window = bpy.data.objects.new(${JSON.stringify(windowName)}, None)
scene.collection.objects.link(window)
window['tunseng_role'] = 'window'
window.location = (1.5, 3.4, 1.7)
print('TEST_WINDOW')` } });
  assert.match(window.content[0].text, /TEST_WINDOW/);
  const adopted = await bridge.adoptExternal(shot.id, initial.revision);
  const camera = adopted.snapshot.objects.find((item) => item.role === 'camera');
  const actor = adopted.snapshot.objects.find((item) => item.role === 'actor');
  const key = (object, frame, x) => ({ frame, interpolation: 'linear', transform: { ...object, position: [x, ...object.position.slice(1)] } });
  const tracks = {
    [camera.name]: [key(camera, 1, -1), key(camera, 7, 0), key(camera, 55, 2), key(camera, 79, 4)],
    [actor.name]: [key(actor, 7, -0.65), key(actor, 55, 0.35)],
  };
  const cameraPath = {
    version: 1, points: [[0, 7], [2, 7]], height: 2.65, startFrame: 7, durationSeconds: 2,
    orientation: 'fixed', quaternion: camera.quaternion,
  };
  const saved = await bridge.updateTracks(shot.id, { expectedRevision: adopted.revision, tracks, cameraPath });
  const original = readFileSync(saved.blendPath);
  await assert.rejects(async () => bridge.captureSequence(shot.id, { expectedRevision: adopted.revision }), /版本/);
  const sequence = await bridge.captureSequence(shot.id, { expectedRevision: saved.revision });
  assert.equal(sequence.whiteboxRevision, saved.revision);
  assert.deepEqual(sequence.frames.map(({ slot, frame }) => [slot, frame]), [['first', 7], ['middle', 31], ['last', 55]]);
  assert.deepEqual(sequence.frames.map(({ camera }) => camera.position.map((value) => Number(value.toFixed(4)))), [[1.25, -7.5, 2.85], [2.25, -7.5, 2.85], [3.25, -7.5, 2.85]]);
  assert.equal(sequence.frames[0].camera.lensMm, 35);
  assert.ok(Math.abs(sequence.frames[0].camera.heightMeters - 2.85) < 1e-5);
  assert.ok(sequence.frames[0].camera.forward[1] > 0.95);
  assert.ok(Math.abs(sequence.frames[2].actors[0].position[0] - 1.6) < 1e-5);
  assert.equal(sequence.frames[0].windows[0].name, windowName);
  assert.ok(Math.abs(sequence.frames[0].windows[0].position[1] - 3.4) < 1e-5);
  assert.equal(sequence.motion.fps, 24);
  assert.equal(sequence.motion.durationSeconds, 2);
  assert.ok(Math.abs(sequence.motion.distanceMeters - 2) < 1e-5, JSON.stringify(sequence.motion));
  assert.match(sequence.motionText, /35\s*mm/);
  const cameraHashes = new Set(), topHashes = new Set();
  for (const { slot, frame, cameraAssetId, topAssetId } of sequence.frames) {
    const still = store.getAsset(cameraAssetId), top = store.getAsset(topAssetId);
    assert.equal(still.width / still.height, 16 / 9);
    for (const asset of [still, top]) {
      assert.equal(asset.mime, 'image/png');
      assert.equal(asset.provenance.shotId, shot.id);
      assert.equal(asset.provenance.whiteboxRevision, saved.revision);
      assert.equal(asset.provenance.slot, slot);
      assert.equal(asset.provenance.frame, frame);
    }
    if (slot === 'first') {
      // The left edge of the default prop falls inside this strip of the overhead image.
      const propEdge = await sharp(top.path).extract({ left: 392, top: 280, width: 9, height: 24 }).extractChannel(0).raw().toBuffer();
      const contrast = Math.max(...propEdge) - Math.min(...propEdge);
      assert.ok(contrast > 12, `俯视图须区分道具轮廓与地面（实际对比 ${contrast}）`);
    }
    cameraHashes.add(still.sha256);
    topHashes.add(top.sha256);
  }
  assert.equal(cameraHashes.size, 3);
  assert.equal(topHashes.size, 3);
  const storyboard = store.getAsset(sequence.storyboardAssetId);
  assert.equal(storyboard.mime, 'image/png');
  assert.equal(storyboard.provenance.whiteboxRevision, saved.revision);
  assert.ok(storyboard.width > storyboard.height);
  assert.deepEqual(readFileSync(saved.blendPath), original);
  assert.equal((await bridge.readActual(shot.id)).signature, saved.signature);

  const keyed = await bridge.updateTracks(shot.id, { expectedRevision: saved.revision, tracks, cameraPath: null });
  const fallback = await bridge.captureSequence(shot.id, { expectedRevision: keyed.revision });
  assert.deepEqual(fallback.frames.map(({ frame }) => frame), [1, 40, 79]);
  const external = await bridge.client.callTool({ name: 'execute_blender_code', arguments: { code: `
import bpy
changed = bpy.data.objects.new('Changed geometry', None)
bpy.context.scene.collection.objects.link(changed)
bpy.ops.wm.save_mainfile()
print('TEST_EXTERNAL_SAVE')` } });
  assert.match(external.content[0].text, /TEST_EXTERNAL_SAVE/);
  await assert.rejects(bridge.captureSequence(shot.id, { expectedRevision: keyed.revision }), /工作台外更改/);
  assert.equal(store.listAssets().length, 16);
});

test('真实 Blender 中的相机和人物可独立调整、保存并回读', { skip: process.env.TUNSENG_TEST_BLENDER !== '1', timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), '白膜联调-'));
  const store = createStore({ root });
  const bridge = new BlenderBridge({ store });
  let server;
  t.after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); await bridge.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const status = await bridge.status();
  assert.equal(status.ready, true);
  assert.match(status.detail, /5\.2\.3/);
  const shot = store.createShot({ title: '独立机位测试', aspect: '9:16' });
  const initial = await bridge.create(shot.id);
  assert.equal(initial.revision, 1);
  assert.equal(readFileSync(initial.blendPath).subarray(0, 7).toString(), 'BLENDER');
  assert.equal(readFileSync(initial.glbPath).subarray(0, 4).toString(), 'glTF');
  const camera = initial.snapshot.objects.find((x) => x.role === 'camera');
  const actor = initial.snapshot.objects.find((x) => x.role === 'actor');
  assert.ok(camera && actor);
  const target = { ...camera, position: [camera.position[0] + 0.37, camera.position[1], camera.position[2]] };
  const moved = await bridge.updateTransform(shot.id, { expectedRevision: initial.revision, objectName: camera.name, transform: target });
  const reread = await bridge.readActual(shot.id);
  const actualCamera = reread.snapshot.objects.find((x) => x.name === camera.name);
  const actualActor = reread.snapshot.objects.find((x) => x.name === actor.name);
  assert.ok(Math.abs(actualCamera.position[0] - target.position[0]) < 1e-5);
  actualActor.position.forEach((value, index) => assert.ok(Math.abs(value - actor.position[index]) < 1e-5));
  assert.equal(moved.signature, reread.signature);
  await assert.rejects(bridge.updateTransform(shot.id, { expectedRevision: initial.revision, objectName: camera.name, transform: target }), /版本/);

  const actorTarget = { ...actualActor, position: [actualActor.position[0] + 0.5, actualActor.position[1], actualActor.position[2]] };
  const actorMoved = await bridge.updateTransform(shot.id, { expectedRevision: moved.revision, objectName: actor.name, transform: actorTarget });
  const end = { ...actualCamera, position: [actualCamera.position[0] + 1, actualCamera.position[1], actualCamera.position[2]] };
  const animated = await bridge.updateTracks(shot.id, { expectedRevision: actorMoved.revision, tracks: {
    [camera.name]: [
      { frame: 1, interpolation: 'linear', transform: actualCamera },
      { frame: 241, interpolation: 'linear', transform: { ...end, lens: 70 } },
    ],
  } });
  assert.equal(animated.snapshot.tracks[camera.name].length, 2);
  assert.equal(animated.snapshot.frameEnd, 241);
  const atEnd = await bridge.readFrame(shot.id, 241);
  const endCamera = atEnd.objects.find((x) => x.name === camera.name);
  assert.ok(Math.abs(endCamera.position[0] - end.position[0]) < 1e-4);
  assert.equal(endCamera.lens, 70);
  const atStart = await bridge.readFrame(shot.id, 1);
  assert.equal(atStart.objects.find((x) => x.name === camera.name).lens, actualCamera.lens);

  const external = await bridge.client.callTool({ name: 'execute_blender_code', arguments: {
    code: `import bpy\nbpy.context.scene.objects[${JSON.stringify(actor.name)}].location.x += 0.2\nprint('EXTERNAL_EDIT')`,
  } });
  assert.match(external.content[0].text, /EXTERNAL_EDIT/);
  const changed = await bridge.readActual(shot.id);
  assert.notEqual(changed.signature, animated.signature);
  await assert.rejects(bridge.updateTransform(shot.id, { expectedRevision: animated.revision, objectName: camera.name, transform: end }), /Blender 未完成|更改/);
  const adopted = await bridge.adoptExternal(shot.id, animated.revision);
  assert.equal(adopted.revision, animated.revision + 1);
  assert.equal(adopted.signature, changed.signature);
  const added = await bridge.addObject(shot.id, { expectedRevision: adopted.revision, role: 'actor' });
  assert.equal(added.snapshot.objects.filter((item) => item.role === 'actor').length, 2);
  server = createHttpServer({ store, sceneBridge: bridge });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const whiteboxResponse = await fetch(`${base}/api/shots/${shot.id}/whitebox`);
  assert.equal(whiteboxResponse.status, 200);
  const publicBox = await whiteboxResponse.json();
  assert.equal(publicBox.revision, added.revision);
  assert.equal('blendPath' in publicBox, false);
  const model = await fetch(`${base}/api/shots/${shot.id}/whitebox/model`);
  assert.equal(model.status, 200);
  assert.equal(Buffer.from(await model.arrayBuffer()).subarray(0, 4).toString(), 'glTF');
  const captured = await fetch(`${base}/api/shots/${shot.id}/whitebox/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: added.revision, frame: 1, showActors: false }) });
  assert.equal(captured.status, 200);
  const capture = await captured.json();
  assert.equal(capture.mime, 'image/png');
  assert.equal(capture.width / capture.height, 9 / 16);
  assert.equal(capture.provenance.whiteboxRevision, added.revision);
  assert.equal(capture.provenance.showActors, false);
  const changedAspect = await fetch(`${base}/api/shots/${shot.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ aspect: '16:9' }) });
  assert.equal(changedAspect.status, 200);
  assert.equal((await changedAspect.json()).aspect, '16:9');
  const newBox = store.getWhitebox(shot.id);
  assert.deepEqual(newBox.snapshot.aspect, [1600, 900]);
  const horizontal = await bridge.capture(shot.id, { expectedRevision: newBox.revision, frame: 1, showActors: false });
  assert.equal(horizontal.width / horizontal.height, 16 / 9);
});
