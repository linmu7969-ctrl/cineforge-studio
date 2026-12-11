import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

test('fullscreen TapNow canvas displays cross-shot relationships, keeps layout through polling, opens ShotDrawer, and never submits work', { timeout: 60_000 }, async t => {
  const cache = await mkdtemp(join(tmpdir(), 'asset-canvas-'));
  const dev = await createServer({
    root: dirname(dirname(fileURLToPath(import.meta.url))),
    configFile: false,
    cacheDir: cache,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  let browser, releaseLayout;
  t.after(async () => {
    releaseLayout?.();
    await browser?.close();
    await dev.close();
    await rm(cache, { recursive: true, force: true });
  });
  await dev.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
  await page.clock.install();
  const errors = [], mutations = [], unexpected = [], archives = [];
  page.on('pageerror', error => errors.push(error.message));

  const project = { id: 'project', name: '画布测试项目', layout: {} };
  const identity = { id: 'identity', projectId: project.id, role: 'identity', name: '人物.png', mime: 'image/png', width: 1600, height: 900 };
  const assets = [identity, { ...identity, id: 'scene', name: '空景.png' }, { ...identity, id: 'actor', name: '成图.png' }];
  const shot = {
    id: 'shot',
    projectId: project.id,
    title: '画布测试镜头',
    aspect: '16:9',
    sceneVersion: 2,
    scenePrompt: '清晨茶室',
    actorPrompt: '自然微笑',
    sceneAssetId: 'scene',
    actorAssetId: 'actor',
    approvedSceneVersion: 2,
    status: 'completed',
    nodeLayout: {},
    updatedAt: '2026-11-14',
    references: [{ ...identity, usageRole: 'identity' }],
    runs: [{
      id: 'run',
      kind: 'actor',
      status: 'completed',
      resultAssetId: 'actor',
      inputs: { references: [{ ...identity, usageRole: 'identity' }], shot: { sceneAssetId: 'scene' } },
    }],
  };
  const second = { ...shot, id: 'second', title: '待制作镜头', sceneAssetId: null, actorAssetId: null, status: 'draft', references: [], runs: [] };
  let offline = false, jobs = [], layoutWrites = 0, holdNextLayout = false, layoutStarted;
  const archivedAssets = new Set(), archivedShots = new Set();

  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const archive = path.match(/^\/api\/(assets|shots)\/([^/]+)(\/restore)?$/);
    if (archive && (request.method() === 'DELETE' || (archive[3] && request.method() === 'POST'))) {
      const removed = archive[1] === 'assets' ? archivedAssets : archivedShots;
      const target = (archive[1] === 'assets' ? assets : [shot, second]).find(item => item.id === archive[2]);
      if (archive[3]) removed.delete(target.id);
      else removed.add(target.id);
      archives.push(`${request.method()} ${path}`);
      return route.fulfill({ json: { ...target, deletedAt: archive[3] ? null : 'archived' } });
    }
    if (path === '/api/projects/project/layout' && request.method() === 'PUT') {
      project.layout = request.postDataJSON().positions;
      layoutWrites++;
      if (holdNextLayout) {
        holdNextLayout = false;
        layoutStarted();
        const saved = { ...project };
        return new Promise(resolve => { releaseLayout = resolve; }).then(() => route.fulfill({ json: saved }));
      }
      return route.fulfill({ json: project });
    }
    if (request.method() !== 'GET') {
      mutations.push(path);
      return route.fulfill({ status: 400, json: { error: 'not allowed' } });
    }
    if (path === '/api/projects/project/trash') {
      return route.fulfill({
        json: {
          assets: assets.filter(item => archivedAssets.has(item.id)),
          shots: [shot, second].filter(item => archivedShots.has(item.id)),
        },
      });
    }
    if (path === '/api/projects/project/canvas') {
      return route.fulfill({
        json: {
          project,
          assets: assets.map(item => ({ ...item, deletedAt: archivedAssets.has(item.id) ? 'archived' : null })),
          shots: [
            { ...shot, box: null, sequence: null, jobs: offline ? [] : jobs, wan3Jobs: [], errors: offline ? { jobs: '测试断连' } : {} },
            { ...second, box: null, sequence: null, jobs: [], wan3Jobs: [], errors: {} },
          ].filter(item => !archivedShots.has(item.id)),
        },
      });
    }
    const values = {
      '/api/projects': [project],
      '/api/status': { blender: { ready: true }, browser: { ready: false }, codex: { ready: true } },
      '/api/browser/status': { ready: false },
      '/api/assets': assets.filter(item => !archivedAssets.has(item.id)),
      '/api/shots': [shot, second].filter(item => !archivedShots.has(item.id)),
      '/api/shots/shot': shot,
      '/api/shots/second': second,
      '/api/shots/second/whitebox': null,
      '/api/shots/second/sequence': null,
      '/api/shots/second/video': [],
      '/api/shots/shot/whitebox': null,
      '/api/shots/shot/sequence': null,
      '/api/video/status': { ready: true, detail: 'ComfyUI 已连接' },
      '/api/video/config': { provider: 'comfyui', baseUrl: 'http://127.0.0.1:8188', workflow: null, imageNodeId: '', imageInput: 'image', promptNodeId: '', promptInput: 'text' },
    };
    if (path === '/api/shots/shot/video') return route.fulfill(offline ? { status: 503, json: { error: '测试断连' } } : { json: jobs });
    if (/^\/api\/assets\/[^/]+\/content$/.test(path)) {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#6d8270"/></svg>' });
    }
    if (Object.hasOwn(values, path)) return route.fulfill({ json: values[path] });
    unexpected.push(path);
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto(`${dev.resolvedUrls.local[0]}?workspace=classic`);
  const canvas = page.getByRole('region', { name: '项目总画布' });
  await canvas.waitFor();
  await page.locator('.react-flow__node[data-id="shot:shot:asset:actor"]').waitFor();

  // Verify fullscreen canvas with zero shotGroup walls and crisp non-blurred top pill / bottom bar
  assert.equal(await page.locator('.react-flow__node-shotGroup').count(), 0);
  assert.equal(await page.locator('.react-flow__node-shotPrompt').count(), 2);
  assert.ok(await canvas.getByText('2 镜 · 3 图', { exact: true }).isVisible());
  await page.locator('.asset-edge-ref').first().waitFor({ state: 'attached' });
  await page.locator('.asset-edge-video').first().waitFor({ state: 'attached' });

  const blurCheck = await page.evaluate(() => {
    const top = document.querySelector('.tap-top-pill');
    const bar = document.querySelector('.tap-bottom-bar');
    return {
      topFilter: top ? getComputedStyle(top).backdropFilter : '',
      barFilter: bar ? getComputedStyle(bar).backdropFilter : '',
    };
  });
  assert.equal(blurCheck.topFilter, 'none');
  assert.equal(blurCheck.barFilter, 'none');

  // Clicking shared asset node highlights lineage and opens ShotDrawer on 参考素材 without leaving canvas
  await page.locator('.react-flow__node[data-id="shared:asset:identity"]').click();
  const drawer = page.getByRole('region', { name: '镜头详情抽屉' });
  await drawer.waitFor();
  assert.ok(await drawer.locator('.inspector-panel h2').filter({ hasText: '参考素材' }).isVisible());
  assert.ok(await canvas.isVisible());

  // Close drawer cleanly to return to 100% fullscreen canvas
  await drawer.getByRole('button', { name: '关闭镜头抽屉', exact: true }).click();
  assert.equal(await drawer.count(), 0);

  // Dragging a flat node persists coordinates and survives polling + offline error + reload
  const point = element => { const matrix = new DOMMatrix(getComputedStyle(element).transform); return { x: matrix.m41, y: matrix.m42 }; };
  const scene = page.locator('.react-flow__node[data-id="shot:shot:asset:scene"]');
  const before = await scene.evaluate(point);
  const bounds = await scene.locator('.tap-card-foot').boundingBox();
  await page.mouse.move(bounds.x + 30, bounds.y + 10);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 95, bounds.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForResponse(response => response.url().endsWith('/api/projects/project/layout') && response.request().method() === 'PUT');
  const afterDrag = await scene.evaluate(point);
  assert.ok(Math.abs(afterDrag.x - before.x) > 5);
  assert.ok(project.layout['shot:shot:asset:scene']);

  // Offline error appears without moving nodes, then clears when video arrives
  offline = true;
  await page.clock.fastForward(8100);
  await canvas.getByRole('alert').waitFor();
  assert.deepEqual(await scene.evaluate(point), afterDrag);

  offline = false;
  jobs = [{ id: 'video', status: 'completed', inputs: { sceneVersion: 2, assetId: 'actor' }, detail: '测试完成', outputs: [{ mime: 'video/mp4', filename: 'test.mp4' }] }];
  await page.clock.fastForward(8100);
  await page.locator('.react-flow__node[data-id="shot:shot:video:video"]').waitFor();
  assert.equal(await canvas.getByRole('alert').count(), 0);
  await page.locator('.edge-video-glow').first().waitFor({ state: 'attached' });

  // Reload preserves saved node coordinates
  await page.reload();
  await page.locator('.react-flow__node[data-id="shot:shot:asset:scene"]').waitFor();
  const restored = await scene.evaluate(point);
  const expectedPos = project.layout['shot:shot:asset:scene'];
  assert.ok(Math.abs(restored.x - expectedPos.x) < 0.01 && Math.abs(restored.y - expectedPos.y) < 0.01);

  // Open AssetLibrary from left rail, delete & restore asset cleanly
  await page.getByRole('button', { name: '参考素材库', exact: true }).click();
  const library = page.locator('.asset-panel');
  await library.waitFor();
  await library.getByLabel('图片菜单 人物.png', { exact: true }).click();
  page.once('dialog', async dialog => { assert.match(dialog.message(), /人物\.png/); await dialog.accept(); });
  await library.getByRole('button', { name: '删除图片', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.asset-panel .asset-card').length === 2);
  await canvas.getByText('已移入回收站', { exact: true }).waitFor();
  await page.getByRole('button', { name: '回收站', exact: true }).click();
  await page.getByRole('button', { name: '恢复图片 人物.png', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.asset-panel .asset-card').length === 3);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();

  // Delayed layout write queue race: newer drag C must win and pending edit B must survive
  const shared = page.locator('.react-flow__node[data-id="shared:asset:identity"]');
  const drag = async (node, dx) => {
    const rect = await node.locator('.tap-card-foot').boundingBox();
    await page.mouse.move(rect.x + 25, rect.y + 10);
    await page.mouse.down();
    await page.mouse.move(rect.x + 25 + dx, rect.y + 10, { steps: 8 });
    await page.mouse.up();
  };
  const writesBefore = layoutWrites;
  holdNextLayout = true;
  const started = new Promise(resolve => { layoutStarted = resolve; });
  await drag(shared, 25);
  await started;
  await drag(scene, 30);
  const b = await scene.evaluate(point);
  await drag(shared, 60);
  const c = await shared.evaluate(point);
  const finished = page.waitForResponse(response => response.url().endsWith('/api/projects/project/layout') && layoutWrites === writesBefore + 3);
  releaseLayout();
  await finished;

  const samePoint = (actual, expected, message) => assert.ok(
    Math.abs(actual.x - expected.x) < 0.01 && Math.abs(actual.y - expected.y) < 0.01,
    `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
  samePoint(project.layout['shared:asset:identity'], c, 'newest drag C must win');
  samePoint(project.layout['shot:shot:asset:scene'], b, 'pending edit B must survive');

  assert.deepEqual(errors, []);
  assert.deepEqual(mutations, []);
  assert.deepEqual(unexpected, []);
});
