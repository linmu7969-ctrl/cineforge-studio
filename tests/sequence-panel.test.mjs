import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

test('面板保留首帧/首尾按钮，多关键帧传递数量并确认完整图片列表', async t => {
  const cache = await mkdtemp(join(tmpdir(), 'sequence-panel-'));
  const dev = await createServer({ root: dirname(dirname(fileURLToPath(import.meta.url))), configFile: false,
    cacheDir: cache, logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
  let browser;
  t.after(async () => { await browser?.close(); await dev.close(); await rm(cache, { recursive: true, force: true }); });
  await dev.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  let shot = { id: 'ui-test', videoMode: 'first', scenePrompt: 'camera move' }, sequence = null;
  await page.route('**/keyframe-fixture', async route => route.fulfill({ contentType: 'text/html', body: await dev.transformIndexHtml('/keyframe-fixture', `<div id="root"></div><script type="module">
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import SequencePanel from '/src/components/SequencePanel.jsx';
function Fixture() { const [shot,setShot] = useState(${JSON.stringify(shot)}); return React.createElement(SequencePanel, {shot,onShot:setShot,onError:e=>{throw e}}); }
createRoot(document.getElementById('root')).render(React.createElement(Fixture));</script>`) }));
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH') { shot = { ...shot, ...request.postDataJSON() }; return route.fulfill({ json: shot }); }
    if (request.method() === 'GET' && path.endsWith('/sequence')) return route.fulfill({ json: sequence });
    if (request.method() === 'POST') {
      requests.push(request.postDataJSON());
      if (path.endsWith('/approve')) {
        sequence = { ...sequence, ...(request.postDataJSON().kind === 'references' ? { stage: 'await_scene', referencesApproved: true } : { stage: 'actor', sceneApproved: true }) };
        return route.fulfill({ json: sequence });
      }
      const slots = ['first', 'key1', 'key2', 'key3', 'last'];
      sequence = { id: 'sequence-ui', videoMode: 'keyframes', stage: 'await_references', whiteboxRevision: 1, useWhitebox: true, generateScene: true, references: [],
        bundle: { whiteboxRevision: 1, storyboardAssetId: 'board', frames: slots.map((slot, i) => ({ slot, frame: 7 + i * 12, cameraAssetId: 'camera-' + i, topAssetId: 'top-' + i })) },
        scene: Object.fromEntries(slots.map(slot => [slot, 'scene-' + slot])), actor: {}, review: {} };
      return route.fulfill({ json: sequence });
    }
    if (path.includes('/assets/')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' });
    errors.push(path); await route.abort();
  });
  await page.goto(dev.resolvedUrls.local[0] + 'keyframe-fixture');
  await page.getByRole('button', { name: '预览本次参考（不生图）', exact: true }).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: '使用已保存的白膜参考', exact: true }).isChecked(), false);
  assert.equal(await page.getByRole('checkbox', { name: '先单独生成空景（可选）', exact: true }).isChecked(), false);
  await page.getByRole('button', { name: '首尾帧', exact: true }).click();
  await page.getByRole('button', { name: '多关键帧', exact: true }).click();
  const count = page.getByRole('spinbutton');
  assert.equal(await count.inputValue(), '3');
  await count.fill('2');
  assert.equal(await page.getByRole('button', { name: '预览本次参考（不生图）' }).isDisabled(), true);
  await count.fill('5');
  await page.getByRole('checkbox', { name: '使用已保存的白膜参考', exact: true }).check();
  await page.getByRole('checkbox', { name: '先单独生成空景（可选）', exact: true }).check();
  await page.getByRole('button', { name: '预览本次参考（不生图）' }).click();
  await page.getByRole('button', { name: '确认建模、机位和参考，开始生成', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '确认全部关键帧空景' }).count(), 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].useWhitebox, true);
  assert.equal(requests[0].generateScene, true);
  await page.getByRole('button', { name: '确认建模、机位和参考，开始生成', exact: true }).click();
  await page.getByRole('button', { name: '确认全部关键帧空景' }).waitFor();
  assert.equal(requests[0].keyframeCount, 5);
  assert.equal(await page.getByRole('button', { name: '单图首帧', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('img', { name: /F\d+ 空景/ }).count(), 5);
  await page.getByRole('button', { name: '确认全部关键帧空景' }).click();
  await page.getByRole('heading', { name: '关键帧成图' }).waitFor();
  assert.equal(requests[1].kind, 'references');
  assert.equal(requests[1].whiteboxRevision, 1);
  assert.deepEqual(requests[2].frameAssetIds, sequence.scene);
  assert.deepEqual(errors, []);
});
