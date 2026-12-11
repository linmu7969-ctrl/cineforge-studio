import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Object3D, PerspectiveCamera, Vector3 } from 'three';
import { chromium } from 'playwright';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
async function implementation() { return import('../src/scene/keyboard-controls.mjs'); }

test('WASD 按相机朝向在地面移动，保持高度且斜向不加速', async () => {
  const { keyboardMovement } = await implementation();
  const camera = new PerspectiveCamera();
  camera.position.set(0, 3, 0);
  camera.rotation.set(-0.4, Math.PI / 2, 0, 'YXZ');
  const forward = keyboardMovement(camera, new Set(['KeyW']), 0.05, 2);
  assert.ok(Math.abs(forward.x + 0.1) < 1e-8);
  assert.ok(Math.abs(forward.y) < 1e-8);
  assert.ok(Math.abs(forward.z) < 1e-8);
  const diagonal = keyboardMovement(camera, new Set(['KeyW', 'KeyD']), 0.05, 2);
  assert.ok(Math.abs(diagonal.length() - 0.1) < 1e-8);
  const opposite = keyboardMovement(camera, new Set(['KeyW', 'KeyS']), 0.05, 2);
  assert.equal(opposite.length(), 0);
});

test('WASD 按时间推进，不依赖重复按键或帧率，并限制后台恢复后的单步位移', async () => {
  const { keyboardMovement } = await implementation();
  const camera = new PerspectiveCamera();
  const at30 = new Vector3(), at60 = new Vector3();
  for (let i = 0; i < 30; i++) at30.add(keyboardMovement(camera, new Set(['KeyW']), 1 / 30, 2));
  for (let i = 0; i < 60; i++) at60.add(keyboardMovement(camera, new Set(['KeyW']), 1 / 60, 2));
  assert.ok(at30.distanceTo(at60) < 1e-8);
  assert.ok(Math.abs(at30.z + 2) < 1e-8);
  assert.ok(keyboardMovement(camera, new Set(['KeyW']), 20, 2).length() <= 0.10000001);
  assert.equal(keyboardMovement(camera, new Set(['KeyW']), -1, 2).length(), 0);
});

test('俯视相机与带变换父级的相机移动都不会产生无效方向或世界高度漂移', async () => {
  const { keyboardMovement } = await implementation();
  const camera = new PerspectiveCamera();
  camera.rotation.x = -Math.PI / 2;
  const overhead = keyboardMovement(camera, new Set(['KeyW']), 0.05, 2);
  assert.ok(overhead.toArray().every(Number.isFinite));
  assert.ok(Math.abs(overhead.length() - 0.1) < 1e-8);
  const parent = new Object3D();
  parent.rotation.set(0.3, 0.8, 0.2);
  parent.scale.set(2, 3, 4);
  parent.add(camera); camera.position.set(1, 3, 5);
  const before = camera.getWorldPosition(new Vector3());
  camera.position.add(keyboardMovement(camera, new Set(['KeyA']), 0.05, 2));
  camera.updateMatrixWorld(true);
  const after = camera.getWorldPosition(new Vector3());
  assert.ok(Math.abs(after.y - before.y) < 1e-8);
  assert.ok(Math.abs(after.distanceTo(before) - 0.1) < 1e-8);
});

test('WASD 仅在画布聚焦时移动，松开、失焦与禁用后停止并仅保存一次', { timeout: 30_000 }, async (t) => {
  await implementation();
  const server = createServer((req, res) => {
    const files = {
      '/keyboard-controls.mjs': resolve(root, 'src/scene/keyboard-controls.mjs'),
      '/three.js': resolve(root, 'node_modules/three/build/three.module.js'),
      '/three.core.js': resolve(root, 'node_modules/three/build/three.core.js'),
    };
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(readFileSync(files[req.url])); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<canvas tabindex="0" width="300" height="150" aria-label="camera"></canvas><input aria-label="prompt"><script type="importmap">{"imports":{"three":"/three.js"}}</script><script type="module">
      import { PerspectiveCamera } from 'three';
      import { createKeyboardControls } from '/keyboard-controls.mjs';
      const camera = new PerspectiveCamera(); camera.position.y = 3;
      window.qa = { camera, enabled: true, changes: 0, stops: 0 };
      qa.controls = createKeyboardControls({ canvas: document.querySelector('canvas'), getCamera: () => camera, isEnabled: () => qa.enabled, onChange: () => qa.changes++, onStop: () => qa.stops++ });
      qa.step = (count=1) => { for(let i=0;i<count;i++) qa.controls.update(1/60); };
    </script>`);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let browser;
  t.after(async () => { await browser?.close(); await new Promise((resolve) => server.close(resolve)); });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.qa?.controls);
  const input = page.getByLabel('prompt'), canvas = page.getByLabel('camera');
  await input.fill('wasd'); await page.keyboard.down('w');
  await page.evaluate(() => qa.step(30)); await page.keyboard.up('w');
  assert.equal(await page.evaluate(() => qa.camera.position.z), 0);
  assert.equal(await input.inputValue(), 'wasdw');
  await canvas.focus(); await page.keyboard.down('w');
  await page.evaluate(() => qa.step(30));
  await page.keyboard.down('w'); await page.evaluate(() => qa.step(30));
  assert.ok(Math.abs(await page.evaluate(() => qa.camera.position.z) + 2) < 1e-8);
  assert.equal(await page.evaluate(() => qa.stops), 0);
  await page.keyboard.up('w'); await page.evaluate(() => qa.step(30));
  assert.equal(await page.evaluate(() => qa.stops), 1);
  await page.keyboard.down('a'); await page.keyboard.down('d'); await page.evaluate(() => qa.step(30));
  await page.keyboard.up('a'); await page.keyboard.up('d');
  assert.equal(await page.evaluate(() => qa.stops), 1, '相反按键无移动，不产生保存');
  await page.keyboard.down('d'); await page.evaluate(() => qa.step(10));
  await input.focus(); await page.keyboard.up('d');
  const afterBlur = await page.evaluate(() => ({ x: qa.camera.position.x, stops: qa.stops }));
  await page.evaluate(() => qa.step(30));
  assert.equal(afterBlur.stops, 2);
  assert.equal(await page.evaluate(() => qa.camera.position.x), afterBlur.x);
  await canvas.focus(); await page.keyboard.down('s'); await page.evaluate(() => qa.step(5));
  await page.evaluate(() => { qa.enabled = false; qa.step(); });
  await page.keyboard.up('s');
  assert.equal(await page.evaluate(() => qa.stops), 3);
  const disabled = await page.evaluate(() => qa.camera.position.toArray());
  await page.keyboard.down('w'); await page.evaluate(() => qa.step(30)); await page.keyboard.up('w');
  assert.deepEqual(await page.evaluate(() => qa.camera.position.toArray()), disabled);
  await page.evaluate(() => { qa.enabled = true; });
  await page.keyboard.down('Control'); await page.keyboard.down('a'); await page.evaluate(() => qa.step(30));
  await page.keyboard.up('a'); await page.keyboard.up('Control');
  assert.deepEqual(await page.evaluate(() => qa.camera.position.toArray()), disabled);
  await page.keyboard.down('w'); await page.evaluate(() => qa.step());
  await page.evaluate(() => qa.controls.dispose()); await page.keyboard.up('w');
  assert.equal(await page.evaluate(() => qa.stops), 3, '清理不保存，避免卸载后写入旧镜头');
});
