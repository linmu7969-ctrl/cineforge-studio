import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const proxyCli = join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js');

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill();
  const stopped = await Promise.race([
    closed.then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 5000).unref()),
  ]);
  if (!stopped) { child.kill('SIGKILL'); await closed; }
}

async function freePort() {
  const probe = createTcpServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function waitForProxy(child, port) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`测试代理提前退出：${child.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, { signal: AbortSignal.timeout(500) });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('测试代理未开始监听');
}

async function startWorkbench(helper, root, fakeUrl, processes) {
  const child = spawn(process.execPath, [helper], {
    cwd: appRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...getDefaultEnvironment(), TUNSENG_RECONNECT_TEST_ROOT: root, TUNSENG_RECONNECT_TEST_URL: fakeUrl },
  });
  processes.push(child);
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const port = await new Promise((resolve, reject) => {
    let stdout = '';
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`测试工作台提前退出：${code}\n${stderr}`)));
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const line = stdout.split(/\r?\n/).find(value => value.startsWith('TEST_PORT='));
      if (line) resolve(Number(line.slice('TEST_PORT='.length)));
    });
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

async function waitUntilReady(workbench) {
  const deadline = Date.now() + 15_000;
  let status;
  while (Date.now() < deadline) {
    assert.equal(workbench.child.exitCode, null, '测试工作台应保持运行');
    status = await (await fetch(`${workbench.base}/api/browser/status`, { signal: AbortSignal.timeout(3000) })).json();
    if (status.ready) return;
    if (status.state === 'connection_failed') assert.fail(status.detail);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`重启后未恢复 ready：${JSON.stringify(status)}`);
}

async function assertSingleGptTab(workbench, expectedMarker) {
  const { tabs, previousMarker } = await (await fetch(`${workbench.base}/tabs`, { signal: AbortSignal.timeout(5000) })).json();
  assert.equal((tabs.match(/^- \d+:/gm) || []).length, 1, tabs);
  assert.match(tabs, /Reconnect fixture/);
  assert.doesNotMatch(tabs, /about:blank/);
  assert.equal(previousMarker, expectedMarker, '应恢复同一 MCP backend 的 Page 包装对象，而非另建会话');
}

test('GPT 重连：真实浏览器会话在工作台进程被终止后恢复，且始终单标签页', { timeout: 60_000 }, async t => {
  const prefix = 'GPT reconnect test 中文-';
  const root = mkdtempSync(join(tmpdir(), prefix));
  const processes = [];
  let currentWorkbench;
  const pageServer = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Reconnect fixture</title><button aria-label="Open profile menu">Fixture account</button><main><textarea id="prompt-textarea" aria-label="Message ChatGPT"></textarea></main>');
  });
  t.after(async () => {
    if (currentWorkbench && currentWorkbench.child.exitCode === null && currentWorkbench.child.signalCode === null) {
      // The proxy owns a Chrome profile created only for this test. Close it
      // through that proxy before terminating Node, so Windows releases files.
      await fetch(`${currentWorkbench.base}/test-close-browser`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
    for (const child of processes.reverse()) await stopChild(child);
    await new Promise(resolve => pageServer.close(resolve));
    const target = resolve(root);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep));
    assert.ok(basename(target).startsWith(prefix));
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  pageServer.listen(0, '127.0.0.1');
  await once(pageServer, 'listening');
  const fakeUrl = `http://127.0.0.1:${pageServer.address().port}/`;
  const proxyPort = await freePort();
  const proxyDir = join(root, 'gpt-extension');
  mkdirSync(proxyDir, { recursive: true });
  const configFile = join(proxyDir, 'config.json');
  writeFileSync(configFile, JSON.stringify({
    extension: false,
    browser: { userDataDir: join(root, 'chrome-profile'), launchOptions: { channel: 'chrome', headless: true } },
    sharedBrowserContext: true,
    outputDir: proxyDir,
    webmcp: false,
    snapshot: { mode: 'none' },
    server: { host: '127.0.0.1', port: proxyPort },
  }));
  const proxy = spawn(process.execPath, [proxyCli, '--config', configFile], {
    cwd: appRoot, windowsHide: true, stdio: 'ignore',
    env: { ...getDefaultEnvironment(), PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '0' },
  });
  processes.push(proxy);
  await waitForProxy(proxy, proxyPort);
  const markerFile = join(proxyDir, 'proxy.json');
  writeFileSync(markerFile, JSON.stringify({ pid: proxy.pid, port: proxyPort }));

  const helper = join(root, 'workbench-helper.mjs');
  const moduleUrl = file => pathToFileURL(join(appRoot, 'server', file)).href;
  writeFileSync(helper, `
import { createServer } from 'node:http';
import { createStore } from ${JSON.stringify(moduleUrl('store.mjs'))};
import { createHttpServer } from ${JSON.stringify(moduleUrl('http.mjs'))};
import { GptExtensionExecutor } from ${JSON.stringify(moduleUrl('gpt-extension.mjs'))};
const store = createStore({ root: process.env.TUNSENG_RECONNECT_TEST_ROOT });
const executor = new GptExtensionExecutor({ store, baseUrl: process.env.TUNSENG_RECONNECT_TEST_URL });
const app = createHttpServer({ store, executor });
const server = createServer(async (req, res) => {
  if (req.url === '/test-close-browser') {
    await executor.call('browser_run_code_unsafe', { code: 'async page => { await page.context().close(); return true; }' }, 3000).catch(() => {});
    res.writeHead(200); res.end('closed'); return;
  }
  if (req.url === '/tabs') {
    try {
      const tabs = await executor.call('browser_tabs', { action: 'list' });
      const result = await executor.call('browser_run_code_unsafe', { code: 'async page => { const previous = page.__tunsengReconnectMarker ?? null; page.__tunsengReconnectMarker = "kept"; return { previous }; }' });
      const lines = result.split(String.fromCharCode(10));
      const previousMarker = JSON.parse(lines[lines.indexOf('### Result') + 1]).previous;
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ tabs, previousMarker }));
    }
    catch (error) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.message })); }
    return;
  }
  app.emit('request', req, res);
});
server.listen(0, '127.0.0.1', () => console.log('TEST_PORT=' + server.address().port));
executor.reconnect().catch(error => console.error(error.message));
`);

  const first = await startWorkbench(helper, root, fakeUrl, processes);
  currentWorkbench = first;
  await waitUntilReady(first);
  await assertSingleGptTab(first, null);
  const original = JSON.parse(readFileSync(markerFile, 'utf8'));
  assert.equal(original.pid, proxy.pid);
  assert.equal(typeof original.sessionId, 'string', '建立真实浏览器 backend 后应保存 MCP 会话 ID');
  assert.equal(typeof original.protocolVersion, 'string', '应保存协商后的 MCP 协议版本');

  // Terminate only the test-owned workbench, without its graceful close handler.
  await stopChild(first.child);
  const second = await startWorkbench(helper, root, fakeUrl, processes);
  currentWorkbench = second;
  await waitUntilReady(second);
  await assertSingleGptTab(second, 'kept');
  const restored = JSON.parse(readFileSync(markerFile, 'utf8'));
  assert.equal(restored.pid, original.pid);
  assert.equal(restored.sessionId, original.sessionId);
  assert.equal(restored.protocolVersion, original.protocolVersion);
});
