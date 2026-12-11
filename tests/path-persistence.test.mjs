import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { createStore } from '../server/store.mjs';
import { BlenderBridge } from '../server/blender.mjs';
import { exportShot } from '../server/export.mjs';

const path = () => ({ version: 1, points: [[0, 7], [2, 5]], height: 2, durationSeconds: 10,
  startFrame: 1, orientation: 'fixed', quaternion: [0, 0, 0, 1] });
const transform = (position) => ({ position, quaternion: [0, 0, 0, 1], scale: [1, 1, 1] });
const cameraTrack = () => [
  { frame: 1, interpolation: 'linear', transform: transform([0, 2, 7]) },
  { frame: 241, interpolation: 'linear', transform: transform([2, 2, 5]) },
];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'camera-path-store-'));
  const stores = [], open = () => { const store = createStore({ root }); stores.push(store); return store; };
  const store = open();
  t.after(() => { stores.forEach((value) => value.close()); rmSync(root, { recursive: true, force: true }); });
  const shot = store.createShot({ title: '手绘轨道', aspect: '16:9' });
  const directory = join(root, 'whiteboxes', shot.id); mkdirSync(directory, { recursive: true });
  let files = 0;
  const save = (values = {}) => {
    const number = ++files, blendPath = join(directory, `v${number}.blend`), glbPath = join(directory, `v${number}.glb`);
    writeFileSync(blendPath, 'BLENDER-fixture'); writeFileSync(glbPath, 'glTF-fixture');
    return store.saveWhitebox(shot.id, { expectedRevision: store.getWhitebox(shot.id)?.revision || 0,
      blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { camera: 'camera', fps: 24,
        frameStart: 1, frameEnd: 241, aspect: [1600, 900], tracks: { camera: cameraTrack() }, objects: [
          { name: 'camera', role: 'camera', ...transform([0, 2, 7]), lens: 35 },
          { name: 'actor', role: 'actor', ...transform([1, 0, 0]) },
        ] }, ...values });
  };
  return { root, store, shot, save, open };
}

test('轨道控制点与设置随白膜版本持久保存，可保留、清空且版本冲突不覆盖', (t) => {
  const { store, shot, save, open } = fixture(t);
  assert.equal(save().cameraPath, null);
  const metadata = path();
  const saved = save({ cameraPath: metadata });
  metadata.points[1][0] = 99;
  assert.equal(saved.cameraPath.points[1][0], 2);
  assert.deepEqual(open().getWhitebox(shot.id).cameraPath, path());
  assert.deepEqual(save().cameraPath, path());
  const existing = store.getWhitebox(shot.id);
  assert.throws(() => store.saveWhitebox(shot.id, { ...existing, expectedRevision: 1, cameraPath: null }), /版本/);
  assert.deepEqual(store.getWhitebox(shot.id).cameraPath, path());
  assert.equal(save({ cameraPath: null }).cameraPath, null);
});

test('旧白膜数据库增加可空轨道字段，保留原版本与签名', (t) => {
  const { root, store, shot, save, open } = fixture(t);
  const original = save(); store.close();
  const db = new DatabaseSync(join(root, 'workbench.sqlite'));
  if (db.prepare('PRAGMA table_info(whiteboxes)').all().some((column) => column.name === 'camera_path')) db.exec('ALTER TABLE whiteboxes DROP COLUMN camera_path');
  db.close();
  const migrated = open().getWhitebox(shot.id);
  assert.equal(migrated.cameraPath, null);
  assert.equal(migrated.signature, original.signature);
  assert.equal(migrated.revision, 1);
});

function bridgeFixture(t) {
  const fixtureValue = fixture(t);
  const { root, store, shot, save } = fixtureValue;
  save({ cameraPath: path() });
  const bridge = new BlenderBridge({ store });
  const q = Math.SQRT1_2;
  let raw = { shotId: shot.id, camera: 'camera', fps: 24, frameStart: 1, frameEnd: 241, aspect: [1600, 900],
    tracks: { camera: cameraTrack().map((key) => ({ ...key, transform: { ...key.transform,
      position: [key.transform.position[0], -key.transform.position[2], key.transform.position[1]], quaternion: [q, 0, 0, q] } })) },
    objects: [
      { name: 'camera', role: 'camera', position: [0, -7, 2], quaternion: [q, 0, 0, q], scale: [1, 1, 1], lens: 35 },
      { name: 'actor', role: 'actor', position: [1, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
    ] };
  let invocations = 0;
  bridge.invoke = async (payload) => {
    invocations++;
    if (payload.action === 'tracks') raw.tracks = payload.tracks;
    if (payload.action === 'transform') raw.objects = raw.objects.map((object) => object.name === payload.objectName ? { ...object, ...payload.transform } : object);
    writeFileSync(payload.outputBlend, 'BLENDER-fixture'); writeFileSync(payload.outputGlb, 'glTF-fixture');
    return { signature: 'b'.repeat(64), snapshot: structuredClone(raw) };
  };
  return { ...fixtureValue, bridge, invocations: () => invocations };
}

test('保存轨道随关键帧原子提交；普通人物关键帧修改保留轨道，相机改帧后清空', async (t) => {
  const { store, shot, bridge, invocations } = bridgeFixture(t);
  let box = store.getWhitebox(shot.id);
  box = await bridge.updateTracks(shot.id, { expectedRevision: box.revision, tracks: box.snapshot.tracks, cameraPath: path() });
  assert.deepEqual(box.cameraPath, path());
  assert.equal(invocations(), 1);
  const actor = { frame: 1, interpolation: 'hold', transform: transform([2, 0, 0]) };
  box = await bridge.updateTracks(shot.id, { expectedRevision: box.revision, tracks: { ...box.snapshot.tracks, actor: [actor] } });
  assert.deepEqual(box.cameraPath, path());
  const camera = structuredClone(box.snapshot.tracks.camera); camera[1].transform.position[0] += 1;
  box = await bridge.updateTracks(shot.id, { expectedRevision: box.revision, tracks: { ...box.snapshot.tracks, camera } });
  assert.equal(box.cameraPath, null);
});

test('无效轨道不会调用 Blender；人物或焦距修改保留轨道，相机移动及外部采用清空', async (t) => {
  const { store, shot, bridge, invocations, save } = bridgeFixture(t);
  let box = store.getWhitebox(shot.id);
  await assert.rejects(bridge.updateTracks(shot.id, { expectedRevision: box.revision, tracks: box.snapshot.tracks,
    cameraPath: { ...path(), points: [[0, 0], [NaN, 2]] } }), /轨道|坐标|点/);
  assert.equal(invocations(), 0);
  const actor = box.snapshot.objects.find((object) => object.role === 'actor');
  box = await bridge.updateTransform(shot.id, { expectedRevision: box.revision, objectName: actor.name, transform: { ...actor, position: [2, 0, 0] } });
  assert.deepEqual(box.cameraPath, path());
  let camera = box.snapshot.objects.find((object) => object.role === 'camera');
  box = await bridge.updateTransform(shot.id, { expectedRevision: box.revision, objectName: camera.name, transform: { ...camera, lens: 50 } });
  assert.deepEqual(box.cameraPath, path());
  camera = box.snapshot.objects.find((object) => object.role === 'camera');
  box = await bridge.updateTransform(shot.id, { expectedRevision: box.revision, objectName: camera.name, transform: { ...camera, position: [camera.position[0] + 1, ...camera.position.slice(1)] } });
  assert.equal(box.cameraPath, null);
  box = save({ cameraPath: path() });
  box = await bridge.adoptExternal(shot.id, box.revision);
  assert.equal(box.cameraPath, null);
});

test('导出运镜数据包含可重新编辑的轨道，且不泄露本机文件路径', async (t) => {
  const { root, store, shot, save } = fixture(t);
  save({ cameraPath: path() });
  const zip = await JSZip.loadAsync(await exportShot(store, shot.id));
  const data = await zip.file('whitebox/scene.json').async('string');
  const motion = JSON.parse(data);
  assert.deepEqual(motion.cameraPath, path());
  assert.equal(motion.tracks.camera.at(-1).frame, 241);
  assert.equal(data.includes(root), false);
});
