import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';

test('白膜更新递增版本、废止旧空景确认并拒绝并发覆盖', (t) => {
  const root = mkdtempSync(join(tmpdir(), '白膜-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const shot = store.createShot({ title: '机位', aspect: '9:16', scenePrompt: '午后的茶室' });
  const dir = join(root, 'whiteboxes', shot.id);
  mkdirSync(dir, { recursive: true });
  const blendPath = join(dir, 'v1.blend'), glbPath = join(dir, 'v1.glb');
  writeFileSync(blendPath, 'blend'); writeFileSync(glbPath, 'glb');
  const box = store.saveWhitebox(shot.id, { expectedRevision: 0, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { objects: [] } });
  assert.equal(box.revision, 1);
  const image = join(root, 'assets', 'scene.png'); writeFileSync(image, 'scene');
  store.registerAsset({ id: 'scene', name: 'scene.png', path: image, mime: 'image/png', width: 1, height: 1 });
  const scene = store.setScene(shot.id, { assetId: 'scene' });
  store.approveScene(shot.id, scene.sceneVersion);
  assert.throws(() => store.saveWhitebox(shot.id, { expectedRevision: 0, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { objects: [] } }), /版本/);
  const updated = store.saveWhitebox(shot.id, { expectedRevision: 1, blendPath, glbPath, signature: 'b'.repeat(64), snapshot: { objects: [] } });
  assert.equal(updated.revision, 2);
  assert.equal(store.getShot(shot.id).approvedSceneVersion, null);
  assert.throws(() => store.claimRun(shot.id, 'actor'), /空景/);
});

test('已有白膜时，不能只更改镜头画幅而留下不一致的机位', (t) => {
  const root = mkdtempSync(join(tmpdir(), '白膜画幅-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const shot = store.createShot({ title: '机位', aspect: '9:16' });
  const dir = join(root, 'whiteboxes', shot.id); mkdirSync(dir, { recursive: true });
  const blendPath = join(dir, 'v1.blend'), glbPath = join(dir, 'v1.glb');
  writeFileSync(blendPath, 'blend'); writeFileSync(glbPath, 'glb');
  store.saveWhitebox(shot.id, { expectedRevision: 0, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { objects: [], aspect: [900, 1600] } });
  assert.throws(() => store.updateShot(shot.id, { aspect: '16:9' }), /白膜画幅/);
  assert.equal(store.getShot(shot.id).aspect, '9:16');
});
