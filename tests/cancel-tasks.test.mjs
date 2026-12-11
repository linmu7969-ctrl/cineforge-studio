import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createStore } from '../server/store.mjs';
import { createHttpServer } from '../server/http.mjs';

test('工作台取消按钮尊重确认、只取消当前镜头并实际解除编辑限制', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'tunseng-cancel-'));
  const store = createStore({ root });
  const shot = store.createShot({ title: '有待完成任务的镜头' });
  const run = store.claimRun(shot.id, 'scene');
  store.markSubmitted(run.id, { chatUrl: 'https://chatgpt.com/c/keep-original' });
  store.finishRun(run.id, { status: 'failed', detail: '原图下载中断' });
  const other = store.createShot({ title: '另一个镜头' });
  const server = createHttpServer({ store });
  let dev, browser;
  t.after(async () => {
    await browser?.close(); await dev?.close();
    await new Promise(resolve => server.close(resolve));
    store.close(); await rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  dev = await createServer({ root: dirname(dirname(fileURLToPath(import.meta.url))), configFile: false,
    cacheDir: join(root, 'vite-cache'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: `http://127.0.0.1:${server.address().port}` } } },
  });
  await dev.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(dev.resolvedUrls.local[0]);
  await page.getByRole('region', { name: `镜头 ${shot.title}`, exact: true }).click();
  const select = page.getByRole('combobox', { name: '选择镜头', exact: true });
  await select.selectOption(other.id);
  const cancel = page.getByRole('button', { name: '取消待完成任务', exact: true });
  page.once('dialog', dialog => dialog.accept());
  await cancel.click();
  await page.getByText('本镜头没有待完成的生图任务', { exact: true }).waitFor();
  assert.equal(store.getRun(run.id).status, 'needs_review');
  await select.selectOption(shot.id);
  page.once('dialog', dialog => dialog.dismiss());
  await cancel.click();
  assert.equal(store.getRun(run.id).status, 'needs_review');
  page.once('dialog', dialog => { assert.match(dialog.message(), /已有素材会保留/); return dialog.accept(); });
  await cancel.click();
  await page.getByText('待完成任务已取消，可以重新编辑或开始新任务', { exact: true }).waitFor();
  assert.equal(store.getRun(run.id).status, 'cancelled');
  assert.equal(store.getRun(run.id).chatUrl, 'https://chatgpt.com/c/keep-original');
  assert.equal(store.listRuns().length, 1);
  assert.equal(store.updateShot(shot.id, { actorPrompt: '取消后编辑成功' }).actorPrompt, '取消后编辑成功');
  assert.equal(store.claimRun(other.id, 'scene').status, 'running');
  assert.deepEqual(errors, []);
});
