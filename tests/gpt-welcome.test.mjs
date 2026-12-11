import test from 'node:test';
import assert from 'node:assert/strict';
import { GptExtensionExecutor } from '../server/gpt-extension.mjs';

// A Chrome extension -> website navigation replaces the Playwright target.
// Model that detach window without automating the user's extension approval.
test('Welcome 跳转短暂关闭目标时重绑同一页，不创建空白页', async () => {
  const executor = new GptExtensionExecutor({ store: { root: process.cwd() } });
  const calls = [];
  let navigations = 0;
  let selections = 0;
  executor.call = async (name, args) => {
    calls.push({ name, args });
    if (name === 'browser_navigate') {
      if (++navigations === 1)
        throw new Error('browserBackend.callTool: Target page, context or browser has been closed');
      return 'Navigated to https://chatgpt.com/';
    }
    if (name === 'browser_tabs' && args.action === 'select' && args.index === 0) {
      if (++selections < 3) throw new Error('Tab 0 not found');
      return '0: (current) ChatGPT (https://chatgpt.com/)';
    }
    throw new Error('不得调用会创建标签页的工具');
  };
  await executor.openChat('https://chatgpt.com/');
  assert.equal(navigations, 2);
  assert.equal(selections, 3);
  assert.ok(calls.every(({ name, args }) => name === 'browser_navigate' ||
    (name === 'browser_tabs' && args.action === 'select')));
});

test('普通导航网络失败时不当成目标重绑重试', async () => {
  const executor = new GptExtensionExecutor({ store: { root: process.cwd() } });
  let calls = 0;
  executor.call = async () => {
    calls++;
    throw new Error('net::ERR_CONNECTION_RESET');
  };
  await assert.rejects(() => executor.openChat('https://chatgpt.com/'), /ERR_CONNECTION_RESET/);
  assert.equal(calls, 1);
});
