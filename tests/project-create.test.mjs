import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

test('project creation works without native prompts and preserves the name after a failed request', { timeout: 30_000 }, async t => {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const cache = await mkdtemp(join(tmpdir(), 'project-create-'));
  const dev = await createServer({ root, configFile: false, cacheDir: cache, logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
  let browser, releaseCreate;
  t.after(async () => { releaseCreate?.(); await browser?.close(); await dev.close(); await rm(cache, { recursive: true, force: true }); });
  await dev.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => { window.prompt = () => null; });
  const projects = [{ id: 'original', name: '原有项目', layout: {} }];
  const requests = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/projects' && request.method() === 'POST') {
      requests.push(request.postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 503, json: { error: '创建暂时失败，请重试' } });
      await new Promise(resolve => { releaseCreate = resolve; });
      const created = { id: 'created', name: requests.at(-1).name, layout: {} };
      projects.push(created);
      return route.fulfill({ json: created });
    }
    if (path === '/api/projects') return route.fulfill({ json: projects });
    const canvas = path.match(/^\/api\/projects\/([^/]+)\/canvas$/);
    if (canvas) return route.fulfill({ json: { project: projects.find(project => project.id === canvas[1]), shots: [], assets: [] } });
    const values = {
      '/api/status': { blender: { ready: false }, browser: { ready: false }, codex: { ready: true } },
      '/api/browser/status': { ready: false }, '/api/shots': [], '/api/assets': [],
    };
    return route.fulfill(Object.hasOwn(values, path) ? { json: values[path] } : { status: 404, json: { error: path } });
  });
  await page.goto(`${dev.resolvedUrls.local[0]}?workspace=classic`);
  await page.getByRole('button', { name: '项目与回收站', exact: true }).click();
  const open = page.getByRole('button', { name: '新建项目', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
  await dialog.waitFor({ timeout: 3000 });
  const name = dialog.getByRole('textbox', { name: '项目名称', exact: true });
  const submit = dialog.getByRole('button', { name: '创建项目', exact: true });
  assert.equal(await name.evaluate(element => element === document.activeElement), true);
  await name.fill('   ');
  assert.equal(await submit.isEnabled(), false);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(requests, []);
  await open.click();
  await name.fill('取消的草稿');
  await name.press('Escape');
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(requests, []);
  await open.click();
  await name.fill('  新短剧  ');
  await submit.click();
  await dialog.getByRole('alert').filter({ hasText: '创建暂时失败，请重试' }).waitFor();
  assert.equal(await name.inputValue(), '  新短剧  ');
  assert.deepEqual(requests, [{ name: '新短剧' }]);
  await mkdir(join(root, 'output/playwright'), { recursive: true });
  await page.screenshot({ path: join(root, 'output/playwright/project-create-dialog.png') });
  await submit.click();
  await page.waitForFunction(() => document.querySelector('[role="dialog"] button[type="submit"]').disabled);
  assert.equal(await dialog.getByRole('button', { name: '取消', exact: true }).isEnabled(), false);
  await name.press('Escape');
  assert.equal(await dialog.isVisible(), true);
  await name.press('Enter');
  assert.equal(requests.length, 2);
  releaseCreate();
  await dialog.waitFor({ state: 'detached' });
  const switcher = page.getByRole('combobox', { name: '切换项目', exact: true });
  await page.getByText('新短剧 还没有镜头', { exact: true }).waitFor();
  assert.equal(await switcher.inputValue(), 'created');
  await page.reload();
  await page.getByText('新短剧 还没有镜头', { exact: true }).waitFor();
  assert.equal(await switcher.inputValue(), 'created');
  await switcher.selectOption('original');
  await page.getByText('原有项目 还没有镜头', { exact: true }).waitFor();
  assert.equal(projects.length, 2);
  assert.deepEqual(errors, []);
});
