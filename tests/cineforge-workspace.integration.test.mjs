import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { importImage } from '../server/assets.mjs';
import { createHttpServer } from '../server/http.mjs';
import { CineForgeWorkspace } from '../server/cineforge-workspace.mjs';
import { createStore } from '../server/store.mjs';

const builds = ['../dist/index.html', '../cineforge-canvas/dist/index.html', '../cineforge-studio/dist/index.html']
  .every(file => existsSync(new URL(file, import.meta.url)));
const json = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function ports() {
  const listeners = [createServer(), createServer()];
  const values = await Promise.all(listeners.map(listen));
  await Promise.all(listeners.map(listener => new Promise(resolve => listener.close(resolve))));
  return values;
}

async function request(url, options, expected = 200) {
  const response = await fetch(url, options);
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

test('CineForge workbench opens the project, saves nodes, runs a local mock, and exports video', { skip: !builds, timeout: 150000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-cineforge-'));
  const image = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#29a0b4' } }).png().toBuffer();
  const audio = join(root, 'mock.wav');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
    '-c:a', 'pcm_s16le', audio], { windowsHide: true });
  const video = join(root, 'mock.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=96x64:d=1.2:r=25',
    '-f', 'lavfi', '-i', 'sine=frequency=420:duration=1.2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video], { windowsHide: true });
  const calls = [];
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, method: req.method, bytes: Buffer.concat(chunks) });
    if (req.url === '/result.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(readFileSync(video));
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/images/generations' || req.url === '/v1/images/edits') res.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }));
    else if (req.url === '/v1/contents/generations/tasks') res.end(JSON.stringify({ id: 'fake-video-1' }));
    else if (req.url === '/v1/contents/generations/tasks/fake-video-1') res.end(JSON.stringify({ status: 'succeeded', content: { video_url: `http://127.0.0.1:${mock.address().port}/result.mp4` } }));
    else res.writeHead(404).end(JSON.stringify({ error: 'mock endpoint not found' }));
  });
  const mockPort = await listen(mock);
  const [studioPort, canvasPort] = await ports();
  const cineforge = new CineForgeWorkspace({ dataRoot: root, studioPort, canvasPort });
  const store = createStore({ root });
  const host = createHttpServer({ store, cineforge });
  const hostPort = await listen(host);
  const browser = await chromium.launch({ ...(existsSync(chromium.executablePath()) ? {} : { channel: 'msedge' }) });
  t.after(async () => {
    await browser.close();
    await cineforge.close();
    await Promise.all([host, mock].map(server => new Promise(resolve => server.close(resolve))));
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const origin = `http://127.0.0.1:${hostPort}`;
  const project = store.createProject({ name: '集成测试项目' });
  const shotAsset = await importImage(store, { name: '分镜参考图.png', role: 'scene', projectId: project.id, bytes: image });
  const shot = store.createShot({ title: '镜头一', aspect: '16:9', scenePrompt: '茶室全景', actorPrompt: '角色推门进入', projectId: project.id });
  store.setScene(shot.id, { assetId: shotAsset.id });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1360 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(`${origin}/?project=${project.id}`, { waitUntil: 'domcontentloaded' });
  { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
  const frame = page.frameLocator('iframe[title="CineForge 创作画布"]');
  await frame.getByRole('button', { name: '添加节点', exact: true }).waitFor({ timeout: 35000 });
  const shotsRes = await request(`http://127.0.0.1:${canvasPort}/api/projects/${project.id}/cineforge/shots`);
  assert.equal(shotsRes.shots.length, 1);
  assert.equal(shotsRes.shots[0].title, '镜头一');
  assert.equal(shotsRes.shots[0].image.id, shotAsset.id);
  const api = `http://127.0.0.1:${canvasPort}/studio-api/api/workbench/projects/${project.id}`;
  const settings = {
    imageBaseUrl: `http://127.0.0.1:${mockPort}/v1`, imageKey: 'local-test-key', imageModel: 'local-test-image',
    videoBaseUrl: `http://127.0.0.1:${mockPort}/v1`, videoKey: 'local-test-key', videoModel: 'local-test-video',
  };
  await request(`http://127.0.0.1:${studioPort}/api/settings`, json('PUT', settings));
  await page.getByRole('button', { name: '模型 API', exact: true }).click();
  const settingsFrame = page.frameLocator('iframe[title="模型 API"]');
  await settingsFrame.getByRole('dialog').waitFor();
  assert.equal(await settingsFrame.locator('.sidebar').count(), 0);
  assert.equal(await settingsFrame.getByRole('button', { name: '新建项目' }).count(), 0);
  await settingsFrame.getByRole('button', { name: '关闭设置' }).click();
  const canvasTab = page.getByRole('navigation', { name: 'CineForge 工作区视图' }).getByRole('button', { name: 'CineForge 创作画布', pressed: true });
  await canvasTab.waitFor();

  await page.getByRole('button', { name: '创作 Agent', exact: true }).click();
  const agentFrame = page.frameLocator('iframe[title="创作 Agent"]');
  await agentFrame.getByRole('button', { name: '打开画布' }).waitFor();
  assert.equal(await agentFrame.locator('.sidebar').count(), 0);
  assert.equal(await agentFrame.getByRole('button', { name: '新建会话' }).count(), 0);
  await agentFrame.getByRole('button', { name: '打开画布' }).click();
  await canvasTab.waitFor();

  const addNode = async type => {
    await frame.getByRole('button', { name: '添加节点', exact: true }).click();
    await frame.locator(`[data-add-node-entry="${type}"]`).click();
  };
  await addNode('image');
  await frame.getByRole('textbox', { name: '图片生成提示词' }).fill('A local test image');
  await frame.getByRole('button', { name: '生成图片', exact: true }).click();
  await frame.locator('img[src*="/studio-api/media/"]').first().waitFor({ timeout: 18000 });
  assert.equal(calls.filter(call => call.path === '/v1/images/generations').length, 1);
  await frame.getByRole('button', { name: '保存画布' }).click();
  await frame.getByRole('button', { name: '保存画布' }).getByText('已保存').waitFor();
  const editor = await request(`${api}/editor`);
  assert.equal(editor.document.canvases[0].nodes[0].data.studioState, 'succeeded');
  const imageAsset = editor.document.canvases[0].nodes[0].data.studioAssetId;
  assert.ok(imageAsset);
  await page.reload({ waitUntil: 'domcontentloaded' });
  { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
  await frame.locator('img[src*="/studio-api/media/"]').first().waitFor();
  assert.equal(calls.filter(call => call.path === '/v1/images/generations').length, 1);

  const current = await request(`${api}/editor`);
  const nativeCanvas = current.document.canvases[0];
  const imageNode = nativeCanvas.nodes.find(node => node.type === 'image');
  // Place a separate source node before exercising actual React Flow pointer linking.
  nativeCanvas.nodes.push({
    id: 'text-reference', type: 'text',
    position: { x: imageNode.position.x - 460, y: imageNode.position.y },
    data: { content: 'Reference text for the image.' },
  });
  await request(`${api}/editor`, json('PUT', { version: current.version, document: current.document }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
  const from = frame.locator('[data-id="text-reference"] [data-handleid="source"]');
  const to = frame.locator(`[data-id="${imageNode.id}"] [data-handleid="target"]`);
  await from.waitFor();
  const [sourceHandle, targetHandle] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  assert.ok(sourceHandle && targetHandle);
  const center = box => [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...center(sourceHandle));
  await page.mouse.down();
  await page.mouse.move(...center(targetHandle), { steps: 18 });
  await page.mouse.up();
  await frame.locator('.react-flow__edge').first().waitFor();
  await frame.getByRole('button', { name: '保存画布' }).click();
  await frame.getByRole('button', { name: '保存画布' }).filter({ hasText: '已保存' }).waitFor();
  const linked = await request(`${api}/editor`);
  assert.ok(linked.document.canvases[0].edges.some(edge => edge.source === 'text-reference' && edge.target === imageNode.id));

  const payload = {
    nodeId: 'wb-test-video', idempotencyKey: 'mock-request-1', title: '测试视频', kind: 'video',
    position: { x: 0, y: 0 }, prompt: 'Use the first and last frame.', duration: 5, resolution: '720p',
    references: [{ assetId: imageAsset, role: 'first_frame' }, { assetId: imageAsset, role: 'last_frame' }],
  };
  const sent = await request(`${api}/generate`, json('POST', payload), 202);
  const replay = await request(`${api}/generate`, json('POST', payload), 202);
  assert.equal(replay.job.id, sent.job.id);
  let job;
  for (let attempt = 0; attempt < 40; attempt++) {
    ({ job } = await request(`${api}/jobs/${sent.job.id}`));
    if (job.status === 'succeeded' || job.status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  const providerSubmits = calls.filter(call => call.path === '/v1/contents/generations/tasks');
  assert.equal(providerSubmits.length, 1);
  const providerRequest = JSON.parse(providerSubmits[0].bytes);
  assert.deepEqual(providerRequest.content.slice(1).map(item => item.role), ['first_frame', 'last_frame']);
  const output = await request(`${api}/export-video`, json('POST', {
    clips: [{ assetId: job.result.assetId, start: 0.1, end: 0.6 }, { assetId: job.result.assetId, start: 0.6, end: 1.1 }],
  }), 201);
  const bytes = await fetch(`http://127.0.0.1:${canvasPort}/studio-api${output.asset.url}`, { headers: { Range: 'bytes=0-31' } });
  assert.equal(bytes.status, 206);
  assert.equal(Buffer.from(await bytes.arrayBuffer()).subarray(4, 8).toString(), 'ftyp');
  const snap = await request(`${api}/edit-media`, json('POST', { assetId: job.result.assetId, operation: 'frame', at: 0.5 }), 201);
  assert.equal(snap.asset.kind, 'image');

  await frame.locator('input[aria-label="上传画布素材"]').setInputFiles(video);
  await frame.locator('.react-flow__node-video video').waitFor();
  await addNode('video-clip');
  await frame.locator('[data-video-clip-add-source]').first().click();
  await frame.locator('[data-video-clip-export]').click();
  await frame.locator('[data-video-clip-export-video]').waitFor({ timeout: 23000 });
  await frame.getByRole('button', { name: '保存画布' }).click();
  await frame.getByRole('button', { name: '保存画布' }).filter({ hasText: '已保存' }).waitFor();
  const savedTimeline = await request(`${api}/editor`);
  const clipNode = savedTimeline.document.canvases[0].nodes.find(node => node.type === 'video-clip');
  assert.equal(clipNode.data.clips.length, 1);
  assert.ok(clipNode.data.exportedAsset);

  await t.test('keeps unsaved model settings when switching views', async () => {
    const tab = page.getByRole('button', { name: '模型 API', exact: true });
    const address = page.frameLocator('iframe[title="模型 API"]').getByLabel('服务 URL');
    await tab.click();
    await address.fill('http://127.0.0.1/unsaved-test');
    await page.getByRole('button', { name: 'CineForge 创作画布', exact: true }).click();
    await tab.click();
    assert.equal(await address.inputValue(), 'http://127.0.0.1/unsaved-test');
  });
  await page.getByRole('button', { name: 'CineForge 创作画布', exact: true }).click();

  await t.test('places new cards separately and batches canvas serialization while typing', async () => {
    await addNode('text');
    await addNode('text');
    const textNodes = frame.locator('.react-flow__node-text');
    const cards = await textNodes.evaluateAll(nodes => nodes.slice(-2).map(node => {
      const { x, y, width, height } = node.querySelector('.node-shell').getBoundingClientRect();
      return { x, y, width, height };
    }));
    const [a, b] = cards;
    assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
      `new cards overlap: ${JSON.stringify(cards)}`);

    const field = textNodes.last().getByRole('textbox', { name: '文本内容' });
    await field.scrollIntoViewIfNeeded();
    const serializations = await field.evaluate(input => {
      let count = 0;
      const stringify = JSON.stringify;
      JSON.stringify = function (value, ...options) {
        if (Array.isArray(value?.canvases)) count++;
        return stringify.call(this, value, ...options);
      };
      try {
        input.focus();
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        for (const char of 'draft') {
          setValue.call(input, input.value + char);
          input.dispatchEvent(new InputEvent('input', { bubbles: true, data: char, inputType: 'insertText' }));
        }
        return count;
      } finally {
        JSON.stringify = stringify;
      }
    });
    assert.equal(serializations, 0);
    const save = page.waitForResponse(response => response.url() === `${api}/editor` && response.request().method() === 'PUT');
    await field.press('Control+s');
    assert.equal((await save).ok(), true);
    const written = await request(`${api}/editor`);
    assert.equal(written.document.canvases[0].nodes.at(-1).data.content, 'draft');

    await field.evaluate(input => input.blur());
    await page.keyboard.press('Control+z');
    assert.equal(await field.inputValue(), '');
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await field.inputValue(), 'draft');
  });

  await t.test('opens the real project library and generated results from the canvas toolbar', async () => {
    await frame.getByRole('button', { name: '素材库', exact: true }).click();
    const library = frame.getByRole('region', { name: '项目素材库' });
    await library.getByRole('searchbox').fill('mock.mp4', { timeout: 2500 });
    const canvasSource = library.getByRole('button', { name: '画布素材', exact: true });
    await library.getByRole('button', { name: '添加 mock.mp4 到画布', exact: true }).waitFor();
    await canvasSource.click();
    assert.equal(await library.getByText('正在读取素材…').isVisible(), false);
    const mediaCount = await frame.locator('.react-flow__node-video').count();
    await library.getByRole('button', { name: '添加 mock.mp4 到画布', exact: true }).click();
    await frame.locator('.react-flow__node-video').nth(mediaCount).waitFor();
    await library.getByRole('button', { name: '关闭素材库' }).click();

    await frame.getByRole('button', { name: '添加节点', exact: true }).click();
    await frame.getByRole('button', { name: '从生成历史选择', exact: true }).click();
    const history = frame.getByRole('region', { name: '生成历史' });
    await history.getByRole('button', { name: '添加结果到画布' }).first().click({ timeout: 2500 });
    await history.waitFor({ state: 'hidden' });
  });

  await t.test('writes the latest edit when an earlier save is still pending', async () => {
    const saveButton = frame.getByRole('button', { name: '保存画布' });
    await saveButton.click();
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    const before = await request(`${api}/editor`);
    const release = Promise.withResolvers();
    let blocked = false;
    const holdFirstWrite = async route => {
      if (!blocked && route.request().method() === 'PUT') {
        blocked = true;
        await release.promise;
      }
      await route.continue();
    };
    await page.route(`${api}/editor`, holdFirstWrite);
    try {
      const field = frame.locator('[data-id="text-reference"]').getByLabel('文本内容');
      const firstWrite = page.waitForRequest(req => req.url() === `${api}/editor` && req.method() === 'PUT', { timeout: 5000 });
      await field.fill('first edit');
      await field.press('Control+s');
      await firstWrite;
      await field.fill('edited while saving');
      release.resolve();
      await saveButton.filter({ hasText: '已保存' }).waitFor();
      const after = await request(`${api}/editor`);
      assert.equal(after.version, before.version + 2);
      assert.equal(after.document.canvases[0].nodes.find(node => node.id === 'text-reference').data.content, 'edited while saving');
    } finally {
      release.resolve();
      await page.unroute(`${api}/editor`, holdFirstWrite);
    }
  });

  await t.test('exposes real image/video/audio controls and hides clone mocks in workbench mode', async () => {
    assert.equal(await frame.getByRole('button', { name: '角色造型室', exact: true }).count(), 0);
    assert.equal(await frame.getByRole('button', { name: '教程', exact: true }).count(), 0);

    await frame.getByRole('button', { name: '添加节点', exact: true }).click();
    await frame.locator('[data-add-node-entry="image"]').waitFor();
    for (const hidden of ['script-execution', 'shot-breakdown', 'script']) {
      assert.equal(await frame.locator(`[data-add-node-entry="${hidden}"]`).count(), 0);
    }
    await frame.getByRole('button', { name: '添加节点', exact: true }).click();

    await frame.locator('.react-flow__node-image [data-image-node-media]').first().click();
    const imageToolbar = frame.locator('[data-image-toolbar]');
    await imageToolbar.waitFor();
    assert.equal(await imageToolbar.getByRole('button', { name: '生成视频', exact: true }).count(), 1);
    assert.equal(await imageToolbar.getByRole('button', { name: '媒体工具', exact: true }).count(), 1);
    assert.equal(await imageToolbar.getByRole('button', { name: '替换图片', exact: true }).count(), 1);
    assert.equal(await imageToolbar.locator('[data-testid="image-toolbar-preview"]').count(), 1);
    assert.equal(await imageToolbar.locator('[data-testid="image-toolbar-portrait-texture"]').count(), 0);
    assert.equal(await frame.locator('[data-image-editor-model]').isDisabled(), false);

    await addNode('video');
    const videoModel = frame.locator('[data-video-model-trigger]');
    await videoModel.waitFor();
    assert.equal(await videoModel.isDisabled(), false);
    assert.match(await videoModel.textContent(), /local-test-video/);
    await frame.locator('[data-video-mode-trigger]').click();
    for (const modeId of ['text', 'image', 'first-last', 'image-reference']) {
      const option = frame.locator(`[data-video-mode-option="${modeId}"]`);
      await option.waitFor();
      assert.equal(await option.isDisabled(), false);
    }
    await frame.locator('[data-video-params-trigger]').click();
    const durationSlider = frame.locator('[data-video-duration]');
    await durationSlider.waitFor();
    assert.equal(await durationSlider.getAttribute('min'), '2');

    await addNode('audio');
    const audioNode = frame.locator('.react-flow__node-audio').last();
    await audioNode.waitFor();
    assert.equal(await audioNode.locator('[data-inert="true"]').count(), 0);
    await audioNode.locator('input[type="file"]').setInputFiles(audio);
    await audioNode.locator('audio[controls]').waitFor();
  });

  await t.test('keeps newly placed nodes in view on a crowded small canvas', async () => {
    await page.setViewportSize({ width: 900, height: 700 });
    for (let count = 0; count < 4; count++) {
      await addNode('text');
      const inView = await frame.locator('.react-flow__node-text').last().evaluate(async node => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const card = node.querySelector('.node-shell').getBoundingClientRect();
        const area = document.querySelector('[data-cineforge-react-flow-host]').getBoundingClientRect();
        const x = card.x + card.width / 2;
        const y = card.y + card.height / 2;
        return x > area.left && x < area.right && y > area.top && y < area.bottom;
      });
      assert.ok(inView, 'new node center is outside the viewport');
    }
  });

  await t.test('shows real empty-canvas starters, normalizes runaway viewports, and imports workbench shots', async () => {
    await page.setViewportSize({ width: 1600, height: 1360 });
    const saveButton = frame.getByRole('button', { name: '保存画布' });
    await saveButton.click();
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    const saved = await request(`${api}/editor`);
    saved.document.canvases.push({
      id: 'canvas-empty',
      name: '空画布测试',
      nodes: [],
      edges: [],
      viewport: { x: -8628, y: 0, zoom: 8 },
    });
    saved.document.activeCanvasId = 'canvas-empty';
    await request(`${api}/editor`, json('PUT', { version: saved.version, document: saved.document }));

    await page.reload({ waitUntil: 'domcontentloaded' });
    { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
    const emptyState = frame.locator('[data-canvas-empty-state]');
    await emptyState.waitFor({ timeout: 25000 });
    assert.equal(await emptyState.getByText('本地原型').count(), 0);
    const importChip = emptyState.locator('[data-canvas-empty-chip="import-shots"]');
    await importChip.getByText('1 镜').waitFor();
    await importChip.click();

    await frame.locator(`[data-id="wb-shot-text-${shot.id}"]`).waitFor({ timeout: 15000 });
    await frame.locator(`[data-id="wb-shot-image-${shot.id}"] img[src*="/studio-api/media/"]`).waitFor({ timeout: 15000 });
    await frame.locator(`[data-id="wb-shot-video-${shot.id}"]`).waitFor({ timeout: 15000 });
  });

  await t.test('opens both web image providers without an image API and imports the result into the same node', async () => {
    await request(`http://127.0.0.1:${studioPort}/api/settings`, json('PUT', { imageModel: '' }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
    await addNode('image');
    const node = frame.locator('.react-flow__node-image').last();
    const nodeId = await node.getAttribute('data-id');
    const panel = node.locator('[data-image-edit-panel]');
    const model = panel.locator('[data-image-editor-model]');
    const prompt = panel.getByRole('textbox', { name: '图片生成提示词' });
    const providerRequests = calls.length;

    await model.click();
    await panel.getByRole('button', { name: 'GPT 网页版', exact: true }).click({ timeout: 2500 });
    assert.equal(await panel.getByRole('link', { name: '打开 GPT 网页版' }).getAttribute('href'), 'https://chatgpt.com/');

    await model.click();
    await panel.getByRole('button', { name: 'Gemini 网页版', exact: true }).click();
    const gemini = panel.getByRole('link', { name: '打开 Gemini 网页版' });
    assert.equal(await gemini.getAttribute('href'), 'https://gemini.google.com/app');
    const fakeGemini = route => route.fulfill({ contentType: 'text/html', body: '<title>Offline Gemini fixture</title>' });
    await page.context().route('https://gemini.google.com/app', fakeGemini);
    try {
      const opened = page.waitForEvent('popup');
      await gemini.click();
      const providerPage = await opened;
      await providerPage.waitForURL('https://gemini.google.com/app');
      await providerPage.close();
    } finally {
      await page.context().unroute('https://gemini.google.com/app', fakeGemini);
    }

    await prompt.fill('A teal prop on a table');
    await panel.getByRole('combobox', { name: '图片比例' }).selectOption('1:1');
    await prompt.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.testCopiedImagePrompt = text; },
    } }));
    await panel.getByRole('button', { name: '复制提示词' }).click();
    assert.match(await prompt.evaluate(() => window.testCopiedImagePrompt), /A teal prop on a table.*1:1/s);
    assert.equal(await panel.getByRole('button', { name: '生成图片', exact: true }).count(), 1);

    const picker = page.waitForEvent('filechooser');
    await panel.getByRole('button', { name: '导入生成图' }).click();
    await (await picker).setFiles({ name: 'gemini-result.png', mimeType: 'image/png', buffer: image });
    await node.locator('[data-image-node-media] img[src*="/studio-api/media/"]').waitFor();
    await panel.getByText('下载参考图（1）').click();
    assert.match(await panel.getByRole('link', { name: /当前图/ }).getAttribute('href'), /^\/studio-api\/media\//);
    const saveButton = frame.getByRole('button', { name: '保存画布' });
    await saveButton.click();
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    const snapshot = await request(`${api}/editor`);
    const savedNode = snapshot.document.canvases.find(canvas => canvas.id === snapshot.document.activeCanvasId).nodes.find(item => item.id === nodeId);
    assert.equal(savedNode.data.studioImageSource, 'gemini-web');
    assert.equal(savedNode.data.filename, 'gemini-result.png');
    assert.ok(savedNode.data.studioAssetId);
    assert.equal(calls.length, providerRequests);
  });
  await t.test('hands a Google Flow task to the browser operator and returns its image to the original node', async () => {
    const node = frame.locator('.react-flow__node-image').last();
    const nodeId = await node.getAttribute('data-id');
    const panel = node.locator('[data-image-edit-panel]');
    await panel.locator('[data-image-editor-model]').click();
    await panel.getByRole('button', { name: 'Google Flow', exact: true }).click({ timeout: 3000 });
    assert.equal(await panel.getByRole('link', { name: '打开 Google Flow' }).getAttribute('href'), 'https://flow.google.com/');
    await panel.getByRole('textbox', { name: '图片生成提示词' }).fill('A specific Flow image request');

    const providerRequests = calls.length;
    const endpoint = `${api}/web-images`;
    await page.route(endpoint, async route => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      const { auto, ...manualFixture } = request.postDataJSON();
      assert.equal(auto, true);
      await route.continue({ postData: JSON.stringify(manualFixture) });
    });
    await panel.getByRole('button', { name: '生成图片', exact: true }).click();
    await panel.getByText('等待 Aside 领取').waitFor();
    const saveButton = frame.getByRole('button', { name: '保存画布' });
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    const { tasks: [task] } = await request(endpoint);
    assert.equal(task.nodeId, nodeId);
    assert.equal(task.provider, 'google-flow');
    assert.equal(task.prompt, 'A specific Flow image request');
    assert.equal(task.ratio, '1:1');
    assert.equal(task.references.length, 1);
    assert.match(task.references[0].url, /^\/media\//);
    assert.equal(task.stage, 'waiting');

    const taskUrl = `${endpoint}/${task.id}`;
    const result = new FormData();
    result.append('file', new Blob([image], { type: 'image/png' }), 'flow-original.png');
    await request(`${taskUrl}/result`, { method: 'POST', body: result }, 409);
    await request(`${taskUrl}/claim`, { method: 'POST' });
    await request(`${taskUrl}/claim`, { method: 'POST' }, 409);
    await request(`${taskUrl}/submitted`, json('POST', { sourceUrl: 'https://gemini.google.com/app' }), 400);
    const sourceUrl = 'https://flow.google.com/project/web-image-fixture';
    await request(`${taskUrl}/submitted`, json('POST', { sourceUrl }));
    const returned = await request(`${taskUrl}/result`, { method: 'POST', body: result }, 201);
    const replay = await request(`${taskUrl}/result`, { method: 'POST', body: result });
    assert.equal(returned.task.asset.id, replay.task.asset.id);
    await node.locator(`img[src="/studio-api${returned.task.asset.url}"]`).first().waitFor();

    await saveButton.click();
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    const saved = await request(`${api}/editor`);
    const filled = saved.document.canvases.flatMap(canvas => canvas.nodes).find(item => item.id === nodeId);
    assert.equal(filled.data.studioAssetId, returned.task.asset.id);
    assert.equal(filled.data.studioWebImageResult.sourceUrl, sourceUrl);
    assert.equal(calls.length, providerRequests);
  });
  await t.test('keeps Flow frame choices and returns the finished video to the same node', async () => {
    const upload = async name => {
      const body = new FormData();
      body.append('file', new Blob([image], { type: 'image/png' }), name);
      return (await request(`${api}/assets`, { method: 'POST', body }, 201)).asset;
    };
    const first = await upload('first.png');
    const last = await upload('last.png');
    const saved = await request(`${api}/editor`);
    saved.document.canvases.push({
      id: 'canvas-flow-video', name: 'Flow 视频测试', viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        ...[first, last].map((asset, index) => ({
          id: `flow-frame-${index}`, type: 'image', position: { x: 100, y: 140 + 250 * index }, width: 180, height: 160,
          data: { filename: asset.name, imageUrl: `/studio-api${asset.url}`, studioAssetId: asset.id, status: 'ready' },
        })),
        { id: 'flow-video', type: 'video', position: { x: 520, y: 220 }, width: 480, height: 300,
          data: { filename: 'Flow 视频', status: 'empty', studioModel: 'Google Flow 网页版', studioRatio: '9:16', durationSeconds: 7 } },
      ],
      edges: [0, 1].map(index => ({ id: `flow-edge-${index}`, source: `flow-frame-${index}`, target: 'flow-video', sourceHandle: 'source', targetHandle: 'target' })),
    });
    saved.document.activeCanvasId = 'canvas-flow-video';
    await request(`${api}/editor`, json('PUT', { version: saved.version, document: saved.document }));
    const openVideoPanel = async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      { const btn = page.getByRole('button', { name: 'CineForge 画布', exact: true }); await btn.waitFor(); if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click(); }
      const node = frame.locator('[data-id="flow-video"]');
      await node.click({ position: { x: 20, y: 20 } });
      return node;
    };
    let node = await openVideoPanel();
    await node.getByRole('button', { name: '首帧生成视频', exact: true }).click();
    const panel = frame.locator('[data-video-generation-panel]');
    assert.equal(await panel.getByRole('button', { name: '生成视频', exact: true }).isDisabled(), true, 'requires only one linked image in first-frame mode');
    assert.match(await panel.locator('[data-video-params-trigger]').innerText(), /9:16.*7s/);
    await node.getByRole('button', { name: '首尾帧生成视频', exact: true }).click();
    await panel.getByRole('button', { name: '互换首尾帧' }).click();
    await panel.getByRole('textbox', { name: '视频生成提示词' }).fill('Move smoothly between the frames.');
    const saveButton = frame.getByRole('button', { name: '保存画布' });
    await saveButton.click();
    await saveButton.filter({ hasText: '已保存' }).waitFor();
    node = await openVideoPanel();
    assert.match(await panel.locator('[data-flow-frame="first"]').innerText(), /last\.png/);
    assert.match(await panel.locator('[data-flow-frame="last"]').innerText(), /first\.png/);

    const endpoint = `${api}/web-images`;
    const taskUrl = `${endpoint}/flow-video-fixture`;
    let task;
    let result;
    let resumeRequests = 0;
    const sourceUrl = 'https://flow.google.com/project/video-fixture';
    await page.route(endpoint, async route => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const { referenceIds, ...input } = req.postDataJSON();
      task = { ...input, id: 'flow-video-fixture', stage: 'waiting', references: referenceIds };
      await route.fulfill({ status: 201, json: { task } });
    });
    await page.route(taskUrl, route => route.fulfill({ json: { task } }));
    await page.route(`${taskUrl}/resume`, async route => {
      resumeRequests++;
      task = { ...task, stage: 'succeeded', error: undefined, asset: result };
      await route.fulfill({ json: { task } });
    });
    try {
      await panel.getByRole('button', { name: '生成视频', exact: true }).click();
      await node.getByText('等待 Aside 接单').waitFor();
      assert.equal(task.auto, true);
      assert.equal(task.nodeId, 'flow-video');
      assert.equal(task.kind, 'video');
      assert.equal(task.ratio, '9:16');
      assert.equal(task.duration, 7);
      assert.deepEqual(task.references, [last.id, first.id]);

      task = { ...task, stage: 'submitted', sourceUrl, error: '下载中断' };
      const source = node.getByRole('link', { name: '打开 Flow 原任务' });
      await source.waitFor();
      assert.equal(await source.getAttribute('href'), sourceUrl);
      const body = new FormData();
      body.append('file', new Blob([readFileSync(video)], { type: 'video/mp4' }), 'flow-result.mp4');
      ({ asset: result } = await request(`${api}/assets`, { method: 'POST', body }, 201));
      await node.getByRole('button', { name: '重试回填' }).click();
      await node.locator(`video[src="/studio-api${result.url}"]`).waitFor();
      assert.equal(resumeRequests, 1);
    } finally {
      await Promise.all([page.unroute(endpoint), page.unroute(taskUrl), page.unroute(`${taskUrl}/resume`)]);
    }
  });
  assert.deepEqual(errors, []);
});
