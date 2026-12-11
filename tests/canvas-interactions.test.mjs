import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';

test('TapNow v2 canvas supports minimap, collapseHistory, NodeToolbar compare/prompt/duplicate/batch-link, ShotDrawer, and auto-layout', { timeout: 60_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-e2e-'));
  const cache = mkdtempSync(join(tmpdir(), 'canvas-vite-'));
  const store = createStore({ root });
  const httpServer = createHttpServer({
    store,
    sequence: { view: () => null },
    videoBridge: { listJobs: () => [] },
    wan3Bridge: { listJobs: () => [] },
  });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const apiUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const dev = await createServer({
    root: dirname(dirname(fileURLToPath(import.meta.url))),
    configFile: false,
    cacheDir: cache,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  await dev.listen();

  let browser;
  t.after(async () => {
    await browser?.close();
    await dev.close();
    await new Promise(resolve => httpServer.close(resolve));
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  });

  const project = store.listProjects()[0];
  const largeProject = store.createProject({ name: '十九镜测试项目' });
  const makeImg = async (id, bg, projectId = project.id) => {
    const filePath = join(root, 'assets', `${id}.png`);
    const bytes = await sharp({ create: { width: 320, height: 180, channels: 3, background: bg } }).png().toBuffer();
    writeFileSync(filePath, bytes);
    return store.registerAsset({ id, name: `${id}.png`, path: filePath, mime: 'image/png', width: 320, height: 180, projectId });
  };
  await makeImg('shared-hero', '#8a6b48');
  await makeImg('scene-v1', '#48604f');
  await makeImg('scene-v2', '#52705a');

  const shotA = store.createShot({ title: '镜头A', aspect: '16:9', scenePrompt: '老茶馆清晨', projectId: project.id });
  const run1 = store.claimRun(shotA.id, 'scene');
  store.finishRun(run1.id, { status: 'completed', resultAssetId: 'scene-v1' });
  const run2 = store.claimRun(shotA.id, 'scene');
  store.finishRun(run2.id, { status: 'completed', resultAssetId: 'scene-v2' });
  await makeImg('large-reference', '#647c8a', largeProject.id);
  for (let index = 0; index < 19; index++) {
    store.createShot({ title: `多镜测试 ${index + 1}`, aspect: '16:9', projectId: largeProject.id });
  }
  const largeShots = store.listShots(largeProject.id);

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  const unexpectedWrites = [];

  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (/\/(?:runs|sequence|video|wan3)(?:\/|$)/.test(url.pathname) && !['GET', 'HEAD'].includes(req.method())) {
      unexpectedWrites.push(`${req.method()} ${url.pathname}`);
      return route.abort();
    }
    const headers = {};
    const ct = req.headers()['content-type'];
    if (ct) headers['content-type'] = ct;
    const upstream = await fetch(`${apiUrl}${url.pathname}${url.search}`, {
      method: req.method(),
      headers,
      body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer(),
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    await route.fulfill({
      status: upstream.status,
      contentType: upstream.headers.get('content-type') || 'application/json',
      body,
    });
  });

  const canvas = page.getByRole('region', { name: '项目总画布' });
  await Promise.race([
    page.goto(dev.resolvedUrls.local[0]).then(() => canvas.waitFor()),
    page.waitForEvent('pageerror').then(error => { throw error; }),
  ]);
  const promptNode = page.locator(`.react-flow__node[data-id="shot:${shotA.id}:prompt"]`);
  await promptNode.waitFor();

  // 1. MiniMap, semantic ports, shared source handle, and live zoom readout are rendered
  assert.equal(await page.locator('.tap-minimap').count(), 1);
  assert.equal(await page.locator('.shot-target-handle').count(), 5);
  assert.equal(await page.locator('.handle-shared-source').count(), 1);
  assert.match(await page.locator('.tap-zoom-readout').innerText(), /\d+%/);

  // 2. Toggle 精简候选栈 -> folds scene-v1 into candidate switcher & persists canvasPrefs
  const prefsSaved = page.waitForResponse(res => res.url().endsWith(`/api/projects/${project.id}/canvas-prefs`) && res.request().method() === 'PUT');
  await page.getByRole('button', { name: '精简候选栈', exact: true }).click();
  await prefsSaved;
  await page.waitForFunction(() => Boolean(document.querySelector('.candidate-pill')));
  assert.equal(await page.locator(`.react-flow__node[data-id="shot:${shotA.id}:asset:scene-v1"]`).count(), 0);
  const sceneCard = page.locator(`.react-flow__node[data-id="shot:${shotA.id}:asset:scene-v2"]`);
  assert.match(await sceneCard.locator('.candidate-pill').innerText(), /1\/2/);
  assert.equal(store.getProject(project.id).canvasPrefs.collapseHistory, true);

  // 3. Select sceneCard -> NodeToolbar reveals 对比 & candidate switcher works
  await sceneCard.click();
  await page.locator('.shot-drawer').getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  await sceneCard.getByRole('button', { name: '下一个候选', exact: true }).click();
  assert.match(await sceneCard.locator('.candidate-pill').innerText(), /2\/2/);
  await page.locator('.tap-node-toolbar').getByRole('button', { name: '对比', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '画面对比与大图预览' });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: '叠图透视', exact: true }).click();
  assert.equal(await dialog.locator('.compare-overlay-box').count(), 1);
  await dialog.getByRole('button', { name: '关闭对比弹窗', exact: true }).click();
  assert.equal(await dialog.count(), 0);

  // 4. Select ShotPromptNode -> NodeToolbar 改词 inline editor updates prompt
  await promptNode.click();
  await page.locator('.shot-drawer').getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  await page.locator('.tap-node-toolbar').getByRole('button', { name: '改词', exact: true }).click();
  const inlineDrawer = promptNode.locator('.shot-inline-drawer');
  await inlineDrawer.waitFor();
  await inlineDrawer.locator('textarea').first().fill('老茶馆雨夜');
  await inlineDrawer.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.waitForFunction((id) => !document.querySelector(`[data-shot-id="${id}"] .shot-inline-drawer`), shotA.id);
  assert.equal(store.getShot(shotA.id).scenePrompt, '老茶馆雨夜');

  // 5. Duplicate shot from NodeToolbar
  await page.locator('.tap-node-toolbar').getByRole('button', { name: '复制', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node-shotPrompt').length === 2);

  // 6. Select shared master asset -> NodeToolbar 批量绑定 links to both shots & emits 2 cross-shot wires
  const sharedCard = page.locator('.react-flow__node[data-id="shared:asset:shared-hero"]');
  await sharedCard.click();
  const openDrawer = page.locator('.shot-drawer');
  if (await openDrawer.count()) {
    await openDrawer.getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  }
  await page.locator('.tap-node-toolbar').getByRole('button', { name: '批量绑定', exact: true }).click();
  const popover = sharedCard.locator('.asset-batch-popover');
  await popover.waitFor();
  await popover.getByRole('button', { name: /绑定 \(2\)/ }).click();
  await page.waitForFunction(() => !document.querySelector('.asset-batch-popover'));
  assert.equal(store.listShots(project.id).every(s => store.getShotAssets(s.id).some(a => a.id === 'shared-hero')), true);
  await page.waitForFunction(() => document.querySelectorAll('.asset-edge-ref').length >= 2);
  assert.ok(await page.locator('.asset-edge-ref').count() >= 2);

  // Bind an asset and role with two clicks, using the same update path as drag-to-wire.
  await promptNode.click();
  await page.getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  await page.getByRole('button', { name: '参考连线', exact: true }).click();
  const shotAssetWrite = response => response.request().method() === 'POST' && response.url().endsWith(`/shots/${shotA.id}/assets`);
  const quickBindingSaved = page.waitForResponse(shotAssetWrite);
  await page.getByRole('group', { name: 'shared-hero.png', exact: true })
    .getByRole('button', { name: '布光', exact: true }).click();
  assert.equal((await quickBindingSaved).ok(), true);
  await page.waitForFunction(() => !document.querySelector('.tap-bind-popover'));
  assert.ok(store.getShotAssets(shotA.id).some(asset => asset.id === 'shared-hero' && asset.usageRole === 'lighting'));
  await page.waitForFunction(() => !document.querySelector('.tap-pill-btn.primary')?.disabled);

  const source = await sharedCard.locator('.handle-shared-source').boundingBox();
  const target = await promptNode.locator('.handle-composition').boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + source.width / 2 + 15, source.y + source.height / 2);
  await page.locator('.tap-canvas-root.connecting').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.tap-port-tip')].every(port => getComputedStyle(port).opacity === '1'));
  const labels = await page.locator('.tap-port-tip').allTextContents();
  assert.equal(labels.length, 10);
  assert.deepEqual(labels.slice(0, 5), ['人物', '服装', '场景', '构图', '设空景']);
  assert.equal(await promptNode.locator('.handle-composition').evaluate(port => getComputedStyle(port).width), '14px');
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  const bindingSaved = page.waitForResponse(shotAssetWrite);
  await page.mouse.up();
  assert.equal((await bindingSaved).ok(), true);
  await page.locator('.tap-canvas-root.connecting').waitFor({ state: 'detached' });
  assert.ok(store.getShotAssets(shotA.id).some(asset => asset.id === 'shared-hero' && asset.usageRole === 'composition'));

  // Reuse the displayed older candidate and keep its wire visible in collapsed history.
  const otherShot = store.listShots(project.id).find(shot => shot.id !== shotA.id);
  const generatedSource = sceneCard.locator('.tap-reference-source.connectable');
  assert.match(await sceneCard.locator('.tap-card-media img').getAttribute('src'), /\/scene-v1\/content$/);
  const costumeLabel = page.locator(`[data-shot-id="${otherShot.id}"] .tap-port-slot`)
    .filter({ hasText: '服装' }).locator('.tap-port-tip');
  const imagePort = await generatedSource.boundingBox();
  const point = { x: imagePort.x + imagePort.width / 2, y: imagePort.y + imagePort.height / 2 };
  const hit = await generatedSource.evaluate((port, point) => ({
    source: port.className,
    handleId: port.dataset.handleid,
    hit: document.elementFromPoint(point.x, point.y)?.getAttribute('class'),
  }), point);
  assert.equal(hit.hit, hit.source, JSON.stringify({ point, ...hit }));
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x - 15, point.y);
  await page.locator('.tap-canvas-root.connecting').waitFor({ timeout: 3000 });
  const label = await costumeLabel.boundingBox();
  await page.mouse.move(label.x + 2, label.y + label.height / 2, { steps: 10 });
  const reuse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith(`/shots/${otherShot.id}/assets`),
    { timeout: 5000 });
  await page.mouse.up();
  assert.equal((await reuse).ok(), true);
  assert.ok(store.getShotAssets(otherShot.id).some(asset => asset.id === 'scene-v1' && asset.usageRole === 'costume'));
  await page.locator(`.react-flow__edge[data-id="shot:${shotA.id}:asset:scene-v1>shot:${otherShot.id}:prompt:costume"]`).waitFor({ timeout: 5000 });

  // The same ports support click-to-connect when a long drag is inconvenient.
  await sharedCard.locator('.handle-shared-source.connectable').click();
  await page.locator('.tap-canvas-root.connecting').waitFor({ timeout: 3000 });
  const scenePort = page.locator(`[data-shot-id="${otherShot.id}"] .handle-scene`);
  const pointBinding = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith(`/shots/${otherShot.id}/assets`),
    { timeout: 5000 });
  await scenePort.click();
  assert.equal((await pointBinding).ok(), true);
  assert.ok(store.getShotAssets(otherShot.id).some(asset => asset.id === 'shared-hero' && asset.usageRole === 'scene'));

  // Link from the image toolbar when the target shot is far from the source card.
  await sceneCard.click();
  await page.getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  await page.getByRole('button', { name: '连到镜头', exact: true }).click({ timeout: 3000 });
  const linkForm = page.getByRole('form', { name: '连到镜头', exact: true });
  await linkForm.getByLabel('目标镜头').selectOption(otherShot.id);
  await linkForm.getByLabel('参考用途').selectOption('lighting');
  const toolbarBinding = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith(`/shots/${otherShot.id}/assets`));
  await linkForm.getByRole('button', { name: '连接', exact: true }).click();
  assert.equal((await toolbarBinding).ok(), true);
  await linkForm.waitFor({ state: 'detached' });
  assert.ok(store.getShotAssets(otherShot.id).some(asset => asset.id === 'scene-v1' && asset.usageRole === 'lighting'));

  // Remove one use of an asset from the shot menu without clicking overlapping wires.
  await promptNode.click();
  await page.getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  await page.getByRole('button', { name: '参考连线', exact: true }).click();
  const bindings = page.getByRole('group', { name: '当前绑定', exact: true });
  const removeLighting = bindings.getByRole('button', { name: '解除 shared-hero.png 的布光绑定', exact: true });
  const removed = page.waitForResponse(response => response.request().method() === 'DELETE' && response.url().includes(`/shots/${shotA.id}/assets/`));
  await removeLighting.click();
  assert.equal((await removed).ok(), true);
  await removeLighting.waitFor({ state: 'detached' });
  const shotRoles = () => store.getShotAssets(shotA.id)
    .filter(asset => asset.id === 'shared-hero').map(asset => asset.usageRole).sort();
  assert.deepEqual(shotRoles(), ['composition', 'identity']);
  const lightingEdgeId = `shared:asset:shared-hero>shot:${shotA.id}:prompt:lighting`;
  const identityEdgeId = `shared:asset:shared-hero>shot:${shotA.id}:prompt:identity`;
  await page.reload();
  await page.locator(`.react-flow__edge[data-id="${identityEdgeId}"]`).waitFor();
  assert.equal(await page.locator(`.react-flow__edge[data-id="${lightingEdgeId}"]`).count(), 0);

  // Free connections accept a drop on another card, including a video placeholder.
  const videoNodeId = `shot:${otherShot.id}:video-missing`;
  const videoNode = page.locator(`.react-flow__node[data-id="${videoNodeId}"]`);
  const freeSource = promptNode.locator('.tap-free-source');
  await freeSource.waitFor({ timeout: 4000 });
  const linkWrite = () => page.waitForResponse(response =>
    response.request().method() === 'PUT' && response.url().endsWith(`/projects/${project.id}/canvas-links`));
  const freeSaved = linkWrite();
  await freeSource.dragTo(videoNode.locator('.tap-video-empty'));
  assert.equal((await freeSaved).ok(), true);
  const freeEdge = page.locator('.asset-edge-manual');
  await freeEdge.waitFor({ state: 'attached' });
  assert.deepEqual(store.getProject(project.id).canvasPrefs.manualLinks, [{ source: `shot:${shotA.id}:prompt`, target: videoNodeId }]);
  await page.reload();
  await freeEdge.waitFor({ state: 'attached' });
  await freeEdge.dispatchEvent('click');
  const freeRemoved = linkWrite();
  await page.getByRole('button', { name: '删除自由连线', exact: true }).click();
  assert.equal((await freeRemoved).ok(), true);
  await page.reload();
  await page.locator(`.react-flow__edge[data-id="${identityEdgeId}"]`).waitFor();
  assert.equal(await freeEdge.count(), 0);

  const clickedLink = linkWrite();
  await videoNode.locator('.tap-free-source').click();
  await promptNode.locator('.tap-free-target').click();
  assert.equal((await clickedLink).ok(), true);
  assert.deepEqual(store.getProject(project.id).canvasPrefs.manualLinks, [{ source: videoNodeId, target: `shot:${shotA.id}:prompt` }]);

  // Auto layout persists positions, then the top pill switches to a larger project.
  await page.getByRole('button', { name: '自动排版', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.canvas-caption-pill')?.textContent?.includes('布局已保存'));
  const savedLayout = store.getProject(project.id).layout;
  assert.ok(savedLayout[`shot:${shotA.id}:prompt`]);

  await canvas.getByRole('combobox', { name: '切换项目' }).selectOption(largeProject.id);
  await page.locator('.react-flow__node-shotPrompt').nth(18).waitFor();
  const zoomReadout = page.locator('.tap-zoom-readout');
  await zoomReadout.filter({ hasText: /^55%$/ }).waitFor();
  const inViewport = async locator => {
    const { x, y, width, height } = await locator.boundingBox();
    return x >= 44 && y >= 0 && x + width <= 1600 && y + height <= 1050;
  };
  assert.ok(await inViewport(page.locator(`.react-flow__node[data-id="shot:${largeShots[0].id}:prompt"]`)));
  assert.ok(await inViewport(page.locator('.react-flow__node[data-id="shared:asset:large-reference"]')));
  const lastPrompt = page.locator(`.react-flow__node[data-id="shot:${largeShots.at(-1).id}:prompt"]`);
  assert.equal(await inViewport(lastPrompt), false);
  await page.getByRole('button', { name: '适应画布', exact: true }).click();
  await page.waitForFunction(id => {
    const node = document.querySelector(`.react-flow__node[data-id="shot:${id}:prompt"]`);
    const bounds = node?.getBoundingClientRect();
    return bounds?.left >= 44 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
  }, largeShots.at(-1).id);
  assert.ok(Number.parseInt(await zoomReadout.innerText(), 10) < 55);
  assert.deepEqual(unexpectedWrites, []);
  assert.deepEqual(pageErrors, []);
});
