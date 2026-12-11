import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { importImage } from '../server/assets.mjs';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), '素材-'));
  const store = createStore({ root });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}

test('导入图像保留原始文件和实际尺寸', async (t) => {
  const store = project(t);
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#834321' } }).png().toBuffer();
  const asset = await importImage(store, { name: '林晓.png', bytes, role: 'identity', provenance: { source: 'user-import' } });
  assert.equal(asset.width, 3);
  assert.equal(asset.height, 2);
  assert.equal(asset.mime, 'image/png');
  assert.deepEqual(readFileSync(asset.path), bytes);
  assert.equal(store.getAsset(asset.id).sha256, asset.sha256);
  assert.equal(store.getAsset(asset.id).provenance.source, 'user-import');
});

test('伪装成图片的文本不会被登记', async (t) => {
  const store = project(t);
  await assert.rejects(importImage(store, { name: 'fake.png', bytes: Buffer.from('not an image') }), /图片|图像/);
  assert.equal(store.listAssets().length, 0);
});

test('文件名不能让素材写入工作台之外', async (t) => {
  const store = project(t);
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
  const asset = await importImage(store, { name: '../../outside.png', bytes });
  assert.ok(asset.path.startsWith(store.assetDirectory));
  assert.equal(asset.name, 'outside.png');
});
