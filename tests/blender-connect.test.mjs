import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { BlenderBridge } from '../server/blender.mjs';

function bridgeWithStatus(ready = false) {
  const bridge = new BlenderBridge({ store: { root: '.' } });
  bridge.status = async () => ({ ready, detail: ready ? '已连接' : '未连接' });
  bridge.isPortOpen = async () => false;
  bridge.launchBlender = async () => { throw new Error('不应启动'); };
  return bridge;
}

test('单击 Blender 连接复用已有插件，不启动第二个实例', async () => {
  const bridge = bridgeWithStatus(true);
  assert.deepEqual(await bridge.connectService(), { ready: true, detail: '已连接' });
});

test('并发连接只启动一次，启动后必须验证插件与场景可用', async () => {
  const bridge = bridgeWithStatus();
  let starts = 0, checks = 0, waitedFor;
  bridge.status = async () => ({ ready: ++checks > 1, detail: checks > 1 ? '已连接' : '未连接' });
  bridge.launchBlender = async () => { starts++; return 1234; };
  bridge.waitForService = async (pid) => { waitedFor = pid; };
  const [first, second] = await Promise.all([bridge.connectService(), bridge.connectService()]);
  assert.equal(starts, 1);
  assert.equal(waitedFor, 1234);
  assert.equal(first.ready, true);
  assert.deepEqual(first, second);
});

test('Blender 端口被不可用服务占用时保留现有进程并明确报错', async () => {
  const bridge = bridgeWithStatus();
  bridge.isPortOpen = async () => true;
  await assert.rejects(bridge.connectService(), /9876.*占用/);
});

test('启动未成功要报告失败，下次点击可以再次连接', async () => {
  const bridge = bridgeWithStatus();
  let starts = 0;
  bridge.launchBlender = async () => ++starts;
  bridge.waitForService = async () => { throw new Error('Blender 启动超时'); };
  await assert.rejects(bridge.connectService(), /启动超时/);
  await assert.rejects(bridge.connectService(), /启动超时/);
  assert.equal(starts, 2);
});

test('端口就绪但插件校验失败时不能报告连接成功', async () => {
  const bridge = bridgeWithStatus();
  bridge.launchBlender = async () => 1234;
  bridge.waitForService = async () => {};
  await assert.rejects(bridge.connectService(), /启动后仍未就绪.*未连接/);
});

test('启动检测区分实际已监听和空闲的本机端口', async () => {
  const server = createServer((socket) => socket.end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bridge = new BlenderBridge({ store: { root: '.' }, port: server.address().port });
  try { assert.equal(await bridge.isPortOpen(), true); }
  finally { await new Promise((resolve) => server.close(resolve)); }
  assert.equal(await bridge.isPortOpen(), false);
});
