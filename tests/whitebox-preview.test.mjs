import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pose = (position) => ({ position, quaternion: [0, 0, 0, 1], scale: [1, 1, 1] });

// A self-contained whitebox: camera, triangle, and optional exported motion.
function model(snapshot, externalWall) {
  const chunks = [], views = [], accessors = [];
  let length = 0;
  const floats = (values, type) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
    const view = views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length }) - 1;
    chunks.push(bytes); length += bytes.length;
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
    return accessors.push({ bufferView: view, componentType: 5126, count: values.length / width, type,
      ...(type === 'SCALAR' ? { min: [Math.min(...values)], max: [Math.max(...values)] } : {}) }) - 1;
  };
  const vertices = floats([-2, 0, 0, 2, 0, 0, 0, 3, 0], 'VEC3');
  accessors[vertices].min = [-2, 0, 0]; accessors[vertices].max = [2, 3, 0];
  const nodes = snapshot.objects.map((object) => ({ name: object.name, translation: object.position,
    rotation: object.quaternion, scale: object.scale, ...(object.role === 'camera' ? { camera: 0 } : { mesh: 0 }) }));
  if (externalWall) nodes.push({ name: 'external-wall', mesh: 0, translation: [2, 0, -2] });
  const animations = [];
  for (const [name, keys] of Object.entries(snapshot.tracks)) {
    if (!keys.length) continue;
    const input = floats(keys.map((key) => key.frame / snapshot.fps), 'SCALAR');
    const samplers = [], channels = [];
    for (const [field, path, type] of [['position', 'translation', 'VEC3'], ['quaternion', 'rotation', 'VEC4'], ['scale', 'scale', 'VEC3']]) {
      samplers.push({ input, output: floats(keys.flatMap((key) => key.transform[field]), type), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: nodes.findIndex((node) => node.name === name), path } });
    }
    animations.push({ name, samplers, channels });
  }
  const document = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes,
    cameras: [{ type: 'perspective', perspective: { yfov: 0.7, znear: 0.01, zfar: 500, aspectRatio: 16 / 9 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: vertices } }] }],
    buffers: [{ byteLength: length }], bufferViews: views, accessors, animations };
  const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
  json.copy(padded);
  const header = Buffer.alloc(20), binaryHeader = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + padded.length + length, 8);
  header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  binaryHeader.writeUInt32LE(length); binaryHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, padded, binaryHeader, ...chunks]);
}

async function fixture(t) {
  const cache = await mkdtemp(join(tmpdir(), 'whitebox-preview-'));
  const dev = await createServer({ root, configFile: false, cacheDir: cache, logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 } });
  let browser;
  const state = { modelRequests: 0, transforms: [], trackWrites: 0, trackBodies: [], externalWall: false, unexpected: [] };
  t.after(async () => { state.releaseModel?.(); await browser?.close(); await dev.close(); await rm(cache, { recursive: true, force: true }); });
  await dev.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const project = { id: 'preview-project', name: 'Preview project', layout: {} };
  const shot = { id: 'preview-shot', projectId: project.id, title: 'Preview fixture', aspect: '16:9', status: 'draft', sceneVersion: 1,
    scenePrompt: '', actorPrompt: '', references: [], runs: [], nodeLayout: {}, updatedAt: '2026-01-01T00:00:00.000Z' };
  let box = { shotId: shot.id, revision: 1, cameraPath: null, snapshot: { shotId: shot.id, camera: 'camera', frameStart: 1, frameEnd: 121,
    fps: 24, aspect: [1600, 900], geometryHash: 'initial', actionHash: 'none', tracks: {}, objects: [
      { name: 'camera', role: 'camera', ...pose([0, 1, 6]), lens: 35 },
      { name: 'actor', role: 'actor', ...pose([0, 0, 0]) },
    ] } };
  const revise = () => { box.revision++; shot.sceneVersion++; shot.updatedAt = new Date().toISOString(); };
  const errors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.addInitScript(() => {
    window.previewQA = { opacities: [], matrix: null, projections: [] };
    const names = new WeakMap(), prototype = WebGL2RenderingContext.prototype;
    const locate = prototype.getUniformLocation, matrix = prototype.uniformMatrix4fv;
    prototype.getUniformLocation = function (program, name) { const result = locate.call(this, program, name); if (result) names.set(result, name); return result; };
    prototype.uniformMatrix4fv = function (location, transpose, value, ...rest) {
      if (names.get(location) === 'modelViewMatrix') window.previewQA.matrix = [...value];
      if (names.get(location) === 'projectionMatrix') window.previewQA.projections.push([...value]);
      return matrix.call(this, location, transpose, value, ...rest);
    };
    const tick = () => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent === '开始录制运镜');
      if (button) window.previewQA.opacities.push(Number(getComputedStyle(button).opacity)); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
    if (path === '/api/projects') return route.fulfill({ json: [project] });
    if (path === `/api/projects/${project.id}/canvas`) return route.fulfill({ json: {
      project, assets: [], shots: [{ ...shot, box, sequence: null, jobs: [], wan3Jobs: [], errors: {} }],
    } });
    if (path === '/api/status') return route.fulfill({ json: { blender: { ready: true }, browser: { ready: true }, codex: { ready: true } } });
    if (path === '/api/browser/status') return route.fulfill({ json: { ready: true } });
    if (path === '/api/video/status') return route.fulfill({ json: { ready: true } });
    if (path === `/api/shots/${shot.id}/sequence`) return route.fulfill({ json: null });
    if (path === `/api/shots/${shot.id}/video`) return route.fulfill({ json: [] });
    if (path === '/api/assets') return route.fulfill({ json: [] });
    if (path === '/api/shots') return route.fulfill({ json: [shot] });
    if (path === `/api/shots/${shot.id}`) return route.fulfill({ json: shot });
    if (path.endsWith('/whitebox/model')) {
      state.modelRequests++;
      if (state.holdModel) { state.modelStarted?.(); await state.holdModel; state.holdModel = null; }
      return route.fulfill({ body: model(box.snapshot, state.externalWall), contentType: 'model/gltf-binary' });
    }
    if (path.endsWith('/whitebox') && method === 'GET') return route.fulfill({ json: box });
    if (path.endsWith('/whitebox/transform')) {
      const body = request.postDataJSON(); state.transforms.push(body);
      await new Promise((resolve) => setTimeout(resolve, 180));
      box.snapshot.objects = box.snapshot.objects.map((object) => object.name === body.objectName ? { ...object, ...body.transform } : object);
      revise(); box.snapshot.geometryHash = `transform-${box.revision}`;
      return route.fulfill({ json: box });
    }
    if (path.endsWith('/whitebox/tracks')) {
      const body = request.postDataJSON();
      state.trackWrites++; state.trackBodies.push(body); box.snapshot.tracks = body.tracks;
      if (body.cameraPath !== undefined) box.cameraPath = body.cameraPath;
      box.snapshot.frameEnd = Math.max(box.snapshot.frameEnd, ...Object.values(body.tracks).flatMap((keys) => keys.map((key) => key.frame)));
      revise(); box.snapshot.actionHash = `tracks-${box.revision}`;
      return route.fulfill({ json: box });
    }
    if (path.endsWith('/whitebox/adopt')) {
      state.externalWall = true; revise(); box.snapshot.geometryHash = 'external-mesh-edit';
      return route.fulfill({ json: box });
    }
    state.unexpected.push(`${method} ${path}`);
    return route.fulfill({ status: 404, json: { error: 'Unexpected fixture request' } });
  });
  const openWhitebox = async () => {
    await page.getByRole('region', { name: `镜头 ${shot.title}`, exact: true }).click();
    await page.getByRole('tab', { name: '白膜机位', exact: true }).click();
  };
  await page.goto(`http://127.0.0.1:${dev.httpServer.address().port}`);
  await openWhitebox();
  const record = page.getByRole('button', { name: '开始录制运镜', exact: true });
  await page.waitForFunction(() => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent === '开始录制运镜'); return button && !button.disabled && !button.closest('[inert]'); });
  const canvas = page.getByLabel('白膜三维视图');
  await canvas.evaluate((element) => { window.previewQA.canvas = element; window.previewQA.context = element.getContext('webgl2'); });
  const drag = async (button = 'left') => {
    const rect = await canvas.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y); await page.mouse.down({ button });
    await page.mouse.move(x + 40, y - 12, { steps: 8 }); await page.mouse.up({ button });
    await page.waitForTimeout(60);
  };
  const holdNextModel = () => {
    const started = new Promise((resolve) => { state.modelStarted = resolve; });
    state.holdModel = new Promise((resolve) => { state.releaseModel = resolve; });
    return started;
  };
  const check = () => { assert.deepEqual(errors, []); assert.deepEqual(consoleErrors, []); assert.deepEqual(state.unexpected, []); };
  return { page, canvas, record, state, drag, holdNextModel, check, openWhitebox };
}

test('白膜预览：左右拖动保存保持相机、控件亮度及现有 GLB', { timeout: 60_000 }, async (t) => {
  const { page, state, drag, check } = await fixture(t);
  const views = [];
  await page.evaluate(() => { window.previewQA.opacities = []; });
  for (const [index, button] of ['left', 'right'].entries()) {
    await drag(button);
    const before = await page.evaluate(() => window.previewQA.matrix);
    await page.waitForFunction((version) => document.querySelector('.sync-label')?.textContent.includes(`v${version}`), index + 2);
    await page.waitForTimeout(200);
    views.push({ before, after: await page.evaluate(() => window.previewQA.matrix) });
  }
  assert.equal(state.transforms.length, 2);
  assert.ok(Math.abs(state.transforms[0].transform.position[0]) > 0.1);
  assert.ok(Math.abs(state.transforms[1].transform.quaternion[1]) > 0.01);
  for (const { before, after } of views) {
    assert.ok(before && after, '相机必须实际渲染');
    before.forEach((value, i) => assert.ok(Math.abs(value - after[i]) < 1e-5, '保存后相机位置与角度不应跳变'));
  }
  assert.equal(state.modelRequests, 1, '静态 transform 保存确认不应重新请求 GLB');
  assert.ok((await page.evaluate(() => window.previewQA.opacities)).every((value) => value === 1), '保存期间控件不应闪暗');
  check();
});

test('轨道绘制：本地画线预览，明确保存后刷新仍可编辑', { timeout: 60_000 }, async (t) => {
  const { page, canvas, state, check, openWhitebox } = await fixture(t);
  const rail = page.getByRole('button', { name: '画轨道', exact: true });
  await rail.waitFor({ timeout: 3000 });
  await rail.click();
  await page.getByRole('button', { name: '重新画线', exact: true }).waitFor();
  const rect = await canvas.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(rect.x + rect.width / 2 + i * 6, rect.y + rect.height / 2 - i * 3);
  await page.mouse.up();
  await page.getByRole('button', { name: '预览轨道', exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(state.trackWrites, 0, '绘制和预览不应写入 Blender');
  await page.getByRole('button', { name: '停止预览', exact: true }).click();
  await page.getByLabel('轨道时长（秒）').fill('2');
  await page.getByRole('button', { name: '保存轨道', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert && !document.querySelector('.whitebox-layout')?.inert);
  assert.equal(state.trackWrites, 1);
  const body = state.trackBodies[0];
  assert.equal(body.cameraPath.durationSeconds, 2);
  assert.equal(body.cameraPath.orientation, 'fixed');
  assert.equal(body.tracks.camera[0].frame, 1);
  assert.equal(body.tracks.camera.at(-1).frame, 49);
  await page.reload();
  await openWhitebox();
  await page.getByRole('button', { name: '画轨道', exact: true }).click();
  assert.equal(await page.getByLabel('轨道时长（秒）').inputValue(), '2');
  assert.equal(await page.getByRole('button', { name: '预览轨道', exact: true }).isEnabled(), true);
  await page.getByLabel('轨道时长（秒）').fill('1');
  page.once('dialog', (dialog) => dialog.accept());
  const response = page.waitForResponse((response) => response.url().endsWith('/whitebox/tracks') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存轨道', exact: true }).click();
  await response;
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert && !document.querySelector('.whitebox-layout')?.inert);
  assert.equal(state.trackWrites, 2);
  assert.equal(state.trackBodies[1].tracks.camera.at(-1).frame, 25, '缩短已保存轨道后应移除原轨道的尾部');
  assert.ok(state.trackBodies[1].tracks.camera.every((key) => key.frame <= 25));
  check();
});

test('WASD：画布按住平移，松开只保存一次，输入框不触发机位变化', { timeout: 60_000 }, async (t) => {
  const { page, canvas, state, check } = await fixture(t);
  const initialHeight = Number(await page.getByLabel('位置 Y', { exact: true }).inputValue());
  await canvas.click();
  await page.keyboard.down('w'); await page.waitForTimeout(300); await page.keyboard.up('w');
  await page.waitForFunction(() => document.querySelector('.sync-label')?.textContent.includes('v2'));
  assert.equal(state.transforms.length, 1);
  assert.ok(state.transforms[0].transform.position[2] < 5.8);
  assert.equal(state.transforms[0].transform.position[1], initialHeight);
  const input = page.getByLabel('位置 X', { exact: true });
  await input.focus(); await page.keyboard.press('a'); await page.waitForTimeout(800);
  assert.equal(state.transforms.length, 1, '填写参数时不应抢走 WASD 按键');
  check();
});

test('轨道编辑：控制点、撤销、朝向和时间线预览均可恢复且只在保存时写入', { timeout: 60_000 }, async (t) => {
  const { page, canvas, state, check } = await fixture(t);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '画轨道', exact: true }).click();
  const rect = await canvas.boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 6, y - i * 3);
  await page.mouse.up();
  await page.getByLabel('轨道时长（秒）').fill('2');
  const save = async () => {
    const response = page.waitForResponse((response) => response.url().endsWith('/whitebox/tracks') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '保存轨道', exact: true }).click();
    const value = await (await response).json();
    await page.waitForFunction((revision) => document.querySelector('.sync-label')?.textContent.includes(`v${revision}`) &&
      !document.querySelector('.app-shell')?.inert && !document.querySelector('.whitebox-layout')?.inert, value.revision);
    return state.trackBodies.at(-1);
  };
  const original = (await save()).cameraPath;
  await page.mouse.move(x + 72, y - 36); await page.mouse.down();
  await page.mouse.move(x + 112, y - 16, { steps: 10 }); await page.mouse.up();
  const edited = (await save()).cameraPath;
  assert.notDeepEqual(edited.points.at(-1), original.points.at(-1), '拖动末控制点应实际改变轨道');
  await page.getByRole('button', { name: '撤销轨道修改', exact: true }).click();
  assert.deepEqual((await save()).cameraPath.points, original.points, '撤销应恢复拖动前的控制点');
  await page.getByRole('button', { name: '重新画线', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '预览轨道', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '撤销轨道修改', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '预览轨道', exact: true }).isEnabled(), true);
  const writesBeforePreview = state.trackWrites;
  await page.getByLabel('轨道镜头朝向').selectOption('target');
  await page.getByLabel('轨道拍摄目标').selectOption('actor');
  const target = await save();
  assert.equal(target.cameraPath.targetName, 'actor');
  assert.ok(target.tracks.camera.some((key) => Math.abs(key.transform.quaternion[0]) > 0.001 || Math.abs(key.transform.quaternion[1]) > 0.001));
  await page.getByLabel('轨道镜头朝向').selectOption('forward');
  const forward = await save();
  assert.equal(forward.cameraPath.orientation, 'forward');
  assert.ok(forward.tracks.camera.some((key) => Math.abs(key.transform.quaternion[1]) > 0.01));
  assert.equal(state.trackWrites, writesBeforePreview + 2);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const originalPose = await page.evaluate(() => window.previewQA.matrix);
  await page.getByRole('button', { name: '预览轨道', exact: true }).click();
  await page.waitForTimeout(100);
  const startPose = await page.evaluate(() => window.previewQA.matrix);
  await page.getByLabel('时间帧').fill('25');
  await page.waitForTimeout(100);
  const scrubPose = await page.evaluate(() => window.previewQA.matrix);
  assert.ok(startPose.some((value, index) => Math.abs(value - scrubPose[index]) > 0.01), '拖时间线应改变预览机位');
  await page.getByRole('button', { name: '停止预览', exact: true }).click({ timeout: 3000 });
  await page.waitForTimeout(100);
  assert.equal(await page.getByLabel('时间帧').inputValue(), '1');
  const restoredPose = await page.evaluate(() => window.previewQA.matrix);
  originalPose.forEach((value, index) => assert.ok(Math.abs(value - restoredPose[index]) < 1e-5, '停止预览应恢复原始机位与角度'));
  assert.equal(state.trackWrites, writesBeforePreview + 2, '预览、拖时间线与停止不提交轨道');
  check();
});

test('WASD 录制：十秒内多次按键只在录制结束后保存一段轨迹', { timeout: 30_000 }, async (t) => {
  const { page, canvas, state, record, check } = await fixture(t);
  assert.equal(await page.getByLabel('录制时长').inputValue(), '10');
  await record.click();
  await canvas.click(); await page.keyboard.down('w'); await page.waitForTimeout(300); await page.keyboard.up('w');
  await page.waitForTimeout(800);
  await canvas.click(); await page.keyboard.down('d'); await page.waitForTimeout(300); await page.keyboard.up('d');
  await page.waitForTimeout(800);
  assert.equal(state.transforms.length, 0);
  assert.equal(state.trackWrites, 0, '录制期间松键不应重复保存');
  await page.waitForFunction(() => { const button = [...document.querySelectorAll('button')].find((button) => button.textContent === '开始录制运镜');
    return button && !button.disabled && !button.closest('[inert]'); }, null, { timeout: 15000 });
  assert.equal(state.transforms.length, 0);
  assert.equal(state.trackWrites, 1);
  const keys = state.trackBodies[0].tracks.camera;
  assert.equal(keys[0].frame, 1); assert.equal(keys.at(-1).frame, 241);
  assert.ok(keys.at(-1).transform.position[2] < keys[0].transform.position[2] - 0.2);
  assert.ok(keys.at(-1).transform.position[0] > keys[0].transform.position[0] + 0.2);
  check();
});

test('白膜预览：外部同名网格修改和轨迹仍重载，慢加载保留画面并锁定编辑', { timeout: 60_000 }, async (t) => {
  const { page, canvas, record, state, drag, holdNextModel, check } = await fixture(t);
  const started = holdNextModel();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '采用 Blender 中的外部修改', exact: true }).click();
  await started;
  assert.equal(state.modelRequests, 2, '外部修改不能被当作本地 transform 确认');
  assert.ok(await canvas.evaluate((element) => Boolean(element.closest('[inert]'))), '更新模型期间应锁定编辑');
  assert.equal(await page.locator('.viewport-loading').count(), 0, '更新期间保留旧画面');
  const before = await page.getByLabel('位置 X', { exact: true }).inputValue();
  await drag(); await page.waitForTimeout(750);
  assert.equal(state.transforms.length, 0);
  assert.equal(await page.getByLabel('位置 X', { exact: true }).inputValue(), before);
  assert.ok(await canvas.evaluate((element) => element === window.previewQA.canvas && element.getContext('webgl2') === window.previewQA.context));
  state.releaseModel();
  await page.waitForFunction(() => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent === '开始录制运镜'); return button && !button.disabled && !button.closest('[inert]'); });
  const tracksStarted = holdNextModel();
  await page.getByRole('button', { name: '创建运镜', exact: true }).click();
  await tracksStarted;
  assert.equal(state.trackWrites, 1); assert.equal(state.modelRequests, 3, '轨迹变化必须重新加载动画 GLB');
  state.releaseModel();
  await page.waitForFunction(() => { const button = [...document.querySelectorAll('button')].find((item) => item.textContent === '开始录制运镜'); return button && !button.disabled && !button.closest('[inert]'); });
  assert.ok(await record.isVisible());
  check();
});
