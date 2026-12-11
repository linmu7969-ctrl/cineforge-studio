import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { GptExtensionExecutor } from '../server/gpt-extension.mjs';

function fixture(t) {
  const prefix = join(tmpdir(), 'GPT 代理边界-');
  const root = mkdtempSync(prefix);
  const store = createStore({ root });
  const executors = [];
  t.after(async () => {
    for (const executor of executors.reverse())
      await executor.close().catch(() => {});
    store.close();
    assert.ok(root.startsWith(prefix));
    rmSync(root, { recursive: true, force: true });
  });
  return () => {
    const executor = new GptExtensionExecutor({ store });
    executors.push(executor);
    return executor;
  };
}

async function ordinaryHttpChild(t) {
  const source = `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      res.writeHead(req.method === 'GET' ? 200 : 404, { 'Content-Type': 'text/plain' });
      res.end('ordinary HTTP service');
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  const child = spawn(process.execPath, ['-e', source], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  t.after(async () => {
    if (child.exitCode === null && !child.killed) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  });
  const port = await new Promise((resolve, reject) => {
    let output = '';
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(new Error(`HTTP 测试进程提前退出：${code}`)),
    );
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) resolve(Number(output.trim()));
    });
  });
  assert.ok(Number.isInteger(port) && port > 0);
  return { child, port };
}

test(
  'GPT 代理：普通 HTTP 服务不能被复用或在断开时终止',
  { timeout: 30_000 },
  async (t) => {
    const createExecutor = fixture(t);
    const { child, port } = await ordinaryHttpChild(t);
    const executor = createExecutor();
    mkdirSync(dirname(executor.proxyFile), { recursive: true });
    writeFileSync(executor.proxyFile, JSON.stringify({ pid: child.pid, port }));

    await assert.doesNotReject(() => executor.initialize());
    assert.notEqual(executor.proxyPid, child.pid);
    assert.ok((await executor.client.listTools()).tools.length > 0);
    await executor.close();
    assert.doesNotThrow(() => process.kill(child.pid, 0));
    assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`)).status, 200);
  },
);

test(
  'GPT 代理：旧实例再次关闭时不能终止新实例已接管的代理',
  { timeout: 30_000 },
  async (t) => {
    const createExecutor = fixture(t);
    const first = createExecutor();
    const second = createExecutor();
    await first.initialize();
    const originalPid = first.proxyPid;
    await first.close({ keepProxy: true });
    await second.initialize();
    assert.equal(second.proxyPid, originalPid);

    await first.close();
    assert.doesNotThrow(() => process.kill(second.proxyPid, 0));
    assert.ok((await second.client.listTools()).tools.length > 0);
  },
);

test(
  'GPT 代理：启动时间不符时新建代理，旧实例不能删除新代理标记',
  { timeout: 30_000 },
  async (t) => {
    const createExecutor = fixture(t);
    const first = createExecutor();
    const second = createExecutor();
    await first.initialize();
    const originalPid = first.proxyPid;
    const marker = JSON.parse(readFileSync(first.proxyFile, 'utf8'));
    marker.startTicks = '0';
    writeFileSync(first.proxyFile, JSON.stringify(marker));

    await second.initialize();
    const replacementPid = second.proxyPid;
    assert.notEqual(replacementPid, originalPid);
    assert.doesNotThrow(() => process.kill(originalPid, 0));
    await first.close();
    assert.doesNotThrow(() => process.kill(replacementPid, 0));
    assert.equal(existsSync(second.proxyFile), true);
    assert.equal(
      JSON.parse(readFileSync(second.proxyFile, 'utf8')).pid,
      replacementPid,
    );
    assert.ok((await second.client.listTools()).tools.length > 0);
  },
);

test(
  'GPT 代理：旧格式标记验证身份后复用现有代理',
  { timeout: 30_000 },
  async (t) => {
    const createExecutor = fixture(t);
    const first = createExecutor();
    const second = createExecutor();
    await first.initialize();
    const originalPid = first.proxyPid;
    await first.close({ keepProxy: true });
    const marker = JSON.parse(readFileSync(first.proxyFile, 'utf8'));
    delete marker.startTicks;
    delete marker.executable;
    writeFileSync(first.proxyFile, JSON.stringify(marker));

    await second.initialize();
    assert.equal(second.proxyPid, originalPid);
    assert.ok((await second.client.listTools()).tools.length > 0);
    await second.close();
    assert.throws(() => process.kill(originalPid, 0), /ESRCH/);
  },
);

test('GPT 代理：已过期的 MCP 会话只重建会话，不重建代理进程', { timeout: 30_000 }, async t => {
  const createExecutor = fixture(t);
  const first = createExecutor();
  const second = createExecutor();
  await first.initialize();
  const original = JSON.parse(readFileSync(first.proxyFile, 'utf8'));
  await first.client.transport.terminateSession();
  await first.close({ keepProxy: true });
  await second.initialize();
  const restored = JSON.parse(readFileSync(second.proxyFile, 'utf8'));
  assert.equal(restored.pid, original.pid);
  assert.ok(restored.sessionId && restored.sessionId !== original.sessionId);
  assert.ok((await second.client.listTools()).tools.length > 0);
});
