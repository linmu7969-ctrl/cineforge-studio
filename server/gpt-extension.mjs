import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { GptBrowserExecutor, assertComposerAttachments, commitComposerFiles, composerAttachmentNamesMatch, composerFileInput, matchesRunUserTurn } from './gpt-browser.mjs';
import { importImage } from './assets.mjs';

// Only this application-authored function is sent to the MCP code tool.
// Prompt text, attachment names and URLs are serialized as data, never as code.
async function pageAction(page, action, data, matchesRunUserTurn, assertComposerAttachments, composerFileInput, commitComposerFiles) {
  const url = new URL(page.url());
  if (url.origin !== data.origin) {
    if (action === 'status')
      return {
        ready: false,
        state: 'wrong_tab',
        detail: '请选择已经登录的 chatgpt.com 普通聊天标签页',
      };
    throw new Error('页面已离开 GPT 原站点，停止自动操作');
  }
  if (data.chatUrl && `${url.origin}${url.pathname}` !== data.chatUrl)
    throw new Error('当前页面不是该任务的原对话，停止自动操作');
  const assertConversation = () => {
    const current = new URL(page.url());
    if (current.origin !== data.origin || (data.chatUrl && `${current.origin}${current.pathname}` !== data.chatUrl))
      throw new Error('页面已离开原对话，停止取图');
  };
  const assertRequest = async () => {
    assertConversation();
    if (data.marker && !await page.evaluate(matchesRunUserTurn, { chatUrl: data.chatUrl, marker: data.marker }))
      throw new Error('原对话中的制作编号或用户轮次已变化，请核对原请求');
  };
  if (action === 'locate') {
    if (!data.marker) throw new Error('任务缺少制作编号，请先核对原对话');
    if (!/^\/c\//.test(url.pathname) || /^\/c\/local-/i.test(url.pathname)) return { chatUrl: null };
    if (!await page.locator('main [data-message-author-role="user"], main [data-turn="user"], main [data-conversation-role="user"]').count()) return { chatUrl: null };
    const chatUrl = `${url.origin}${url.pathname}`;
    if (!await page.evaluate(matchesRunUserTurn, { chatUrl, marker: data.marker }))
      throw new Error('当前对话不属于这个任务，停止取图；请打开原对话后再恢复');
    return { chatUrl };
  }
  if (action === 'wait_ready') {
    await page.locator('main [data-message-author-role], main [data-turn], main [data-conversation-role], main img').first()
      .waitFor({ state: 'attached', timeout: 5_000 }).catch(() => {});
    return { ready: true };
  }
  const editor = page
    .locator('#prompt-textarea, textarea[data-id="root"], .ProseMirror[contenteditable="true"], [contenteditable="true"][role="textbox"], form [contenteditable="true"], textarea[placeholder*="ChatGPT"]')
    .filter({ visible: true })
    .first();
  const send = page
    .locator(
      '[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="发送提示"]',
    )
    .or(page.getByRole('button', { name: /^(send|send message|send prompt|发送|发送消息|发送提示|发送提示词)$/i }))
    .filter({ visible: true })
    .first();
  const login = page
    .getByRole('button', { name: /^(log in|sign in|登录|登入)$/i })
    .or(page.getByRole('link', { name: /^(log in|sign in|登录|登入)$/i }));
  const ready =
    !(await login
      .first()
      .isVisible()
      .catch(() => false)) && (await editor.isVisible().catch(() => false));
  if (action === 'status')
    return {
      ready,
      state: ready ? 'ready' : 'page_not_ready',
      detail: ready
        ? '已通过扩展连接 GPT 标签页'
        : '请在你自己的 Chrome 中完成登录或验证，并打开普通聊天',
      ...(!ready ? { diagnostics: {
        title: await page.title(),
        path: url.pathname,
        editors: await page.locator('textarea, [contenteditable="true"]').evaluateAll(elements => elements.slice(0, 8).map(element => ({
          tag: element.tagName, id: element.id, role: element.getAttribute('role'),
          label: element.getAttribute('aria-label'), placeholder: element.getAttribute('placeholder'),
          visible: element.getClientRects().length > 0,
        }))),
      } } : {}),
    };
  if (action === 'prepare') {
    if (!ready) throw new Error('GPT 聊天页未就绪');
    if (await page.locator('[data-message-author-role], [data-conversation-role]').count())
      throw new Error('新对话中已有消息，停止提交');
    if (data.attachments.length) {
      try {
        await page.locator('input[type="file"][multiple]').first().waitFor({ state: 'attached', timeout: 10_000 });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
    }
    if (page.url() !== url.href) throw new Error('上传前页面已改变，停止上传');
    try {
      if (await editor.evaluate((element) => element.isContentEditable))
        await editor.fill('');
      await editor.fill(data.prompt);
      const draft = await editor.inputValue().catch(() => editor.innerText());
      if (draft.replace(/\s+/g, ' ').trim() !== data.prompt.replace(/\s+/g, ' ').trim())
        throw new Error('输入框内容与提示词不一致');
    } catch (error) {
      throw new Error(`填写提示词失败，未发送请求：${error.message}`);
    }
    if (data.attachments.length) {
      if (page.url() !== url.href) throw new Error('上传前页面已改变，停止上传');
      await commitComposerFiles(
        page,
        editor,
        data.attachments.map((file) => ({
          name: file.name,
          mimeType: file.mime,
          buffer: Buffer.from(file.base64, 'base64'),
        })),
        data.attachments,
        assertComposerAttachments,
        composerFileInput,
        url.href,
      );
    }
    if (page.url() !== url.href) throw new Error('上传期间页面已改变');
    try {
      await send.and(page.locator(':enabled:not([aria-disabled="true"])'))
        .waitFor({ state: 'visible', timeout: data.attachments.length ? 45_000 : 10_000 });
    } catch {
      throw new Error('发送按钮未启用，未发送请求；请检查网页状态或附件上传');
    }
    if (
      await page
        .getByText(/upload failed|failed to upload|上传失败|无法上传/i)
        .first()
        .isVisible()
        .catch(() => false)
    )
      throw new Error('参考图上传失败');
    return { prepared: true, pageUrl: page.url() };
  }
  if (action === 'submit') {
    if (!ready) throw new Error('GPT 聊天页未就绪');
    if (page.url() !== data.pageUrl)
      throw new Error('提交前页面已改变，停止发送');
    const draft = await editor.inputValue().catch(() => editor.innerText());
    if (
      draft.replace(/\s+/g, ' ').trim() !==
      data.prompt.replace(/\s+/g, ' ').trim()
    )
      throw new Error('提交前提示词已改变，停止发送');
    if (await page.locator('[data-message-author-role], [data-conversation-role]').count())
      throw new Error('新对话中已有消息，停止发送');
    if (!(await send.isEnabled())) throw new Error('发送按钮未启用，停止发送');
    if (data.attachmentNames?.length) {
      const form = editor.locator('xpath=ancestor::form[1]');
      await assertComposerAttachments(
        (await form.count()) ? form.first() : page.locator('form').first(),
        data.attachmentNames,
        1_000,
      );
    }
    // Activate the verified button without background-tab pointer or frame waits.
    await send.dispatchEvent('click', {}, { timeout: 15_000 });
    await page.waitForURL(
      (value) => value.origin === data.origin && /^\/c\//.test(value.pathname) && !/^\/c\/local-/i.test(value.pathname),
      { timeout: 5_000, waitUntil: 'commit' },
    ).catch(error => { if (error.name !== 'TimeoutError') throw error; });
    const current = new URL(page.url());
    return { chatUrl: current.origin === data.origin && /^\/c\/(?!local-)/i.test(current.pathname) ? `${current.origin}${current.pathname}` : null };
  }
  const reply = page.locator('[data-message-author-role="assistant"]').or(
    page.locator('[data-talvt-turn-state]').filter({ has: page.locator('[data-conversation-role="assistant"]') }),
  ).last();
  const stop = page.locator('[data-testid="stop-button"]').or(page.getByRole('button', {
    name: /stop generating|stop streaming|停止生成|停止回答|停止响应/i,
  })).filter({ visible: true });
  if (await stop.count()) return { state: 'pending' };
  const belongsToRequest = (element) => {
    const classic = document.querySelectorAll('main [data-message-author-role="user"], main [data-turn="user"]');
    if (classic.length) {
      const latestUser = classic[classic.length - 1];
      return Boolean(!element.closest('[data-message-author-role="user"], [data-turn="user"]') &&
        (latestUser.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    }
    const headings = [...document.querySelectorAll('main [data-conversation-role]')];
    const latestUser = headings.filter(heading => heading.getAttribute('data-conversation-role') === 'user').at(-1);
    const speaker = headings.filter(heading => heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    if (!latestUser || !(latestUser.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    if (speaker?.getAttribute('data-conversation-role') === 'assistant') return true;
    // GPT can render the generated gallery before the assistant's text heading.
    const gallery = element.closest('[data-testid="generated-image-gallery"]');
    const turn = latestUser.closest('[data-talvt-turn-state]');
    return Boolean(gallery && turn && gallery.closest('[data-talvt-turn-state]') === turn &&
      turn.querySelector('[data-conversation-role="assistant"]') &&
      (element.tagName !== 'IMG' || element.closest('[data-testid="generated-image-preview"]')));
  };
  const latestForRequest = async (elements) => {
    for (let index = await elements.count() - 1; index >= 0; index--) {
      const candidate = elements.nth(index);
      if (await candidate.evaluate(belongsToRequest).catch(() => false)) return candidate;
    }
    return null;
  };
  if (data.activateHiddenGallery) {
    const gallery = await latestForRequest(page.locator('main [data-testid="generated-image-gallery"]'));
    if (await gallery?.evaluate((element) =>
      document.visibilityState === 'hidden' &&
      element.closest('[data-talvt-turn-state="complete"]') !== null &&
      element.getBoundingClientRect().height === 0,
    ).catch(() => false)) {
      await assertRequest();
      await page.bringToFront();
      await assertRequest();
      return { state: 'activated' };
    }
  }
  let image = await latestForRequest(reply.locator('img').filter({ visible: true }));
  if (!image)
    image = await latestForRequest(page
      .locator('main img[alt*="enerated"], main img[alt*="生成"], main [data-message-author-role="assistant"] img, main [data-talvt-turn-state]:has([data-conversation-role="assistant"]) img')
      .filter({ visible: true }));
  // A collapsed generated gallery can retain its fully loaded image.
  if (!image)
    image = await latestForRequest(page.locator(
      'main [data-testid="generated-image-gallery"] [data-testid="generated-image-preview"] img',
    ));
  let triedOriginal = false;
  if (image && await image.isVisible()) {
    if (data.marker) await assertRequest();
    await image.hover({ timeout: 5000 }).catch(() => {});
    const downloadButton = (scope) => scope
      .locator('button[aria-label*="下载"], button[aria-label*="ownload"], button[title*="下载"], button[title*="ownload"]')
      .or(scope.getByRole('button', { name: /download|下载|save image|保存图片/i }))
      .filter({ visible: true });
    const buttons = downloadButton(reply);
    let button = null;
    for (let index = 0; index < await buttons.count(); index++) {
      const candidate = buttons.nth(index);
      if (await candidate.evaluate(belongsToRequest).catch(() => false)) { button = candidate; break; }
    }
    if (!button) {
      // Background tabs can keep waiting for pointer/animation stability after the image is ready.
      await image.dispatchEvent('click', {}, { timeout: 5000 }).catch(() => {});
      button = downloadButton(page.getByRole('dialog').filter({ has: page.locator('img') }).filter({ visible: true }).last()).first();
      await button.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    }
    if (button && await button.isVisible().catch(() => false)) {
      if (data.marker) {
        triedOriginal = true;
        const observer = await button.evaluateHandle((element, maxBytes) => {
          const objects = new Map();
          const create = URL.createObjectURL;
          const prototype = HTMLAnchorElement.prototype;
          const click = prototype.click;
          const clickDescriptor = Object.getOwnPropertyDescriptor(prototype, 'click');
          let complete;
          let timer;
          const result = new Promise((resolve) => { complete = resolve; });

          function observedCreate(blob) {
            const href = create.call(this, blob);
            if (blob instanceof Blob && blob.size > 0 && blob.size <= maxBytes && /^image\/(png|jpeg|webp)$/i.test(blob.type))
              objects.set(href, blob);
            return href;
          }
          function observedClick() {
            const name = this.getAttribute('download');
            const blob = name?.trim() && objects.get(this.getAttribute('href'));
            const value = click.call(this);
            if (blob) {
              complete({ name, blob });
              stop();
            }
            return value;
          }
          function stop() {
            clearTimeout(timer);
            if (URL.createObjectURL === observedCreate) URL.createObjectURL = create;
            if (prototype.click === observedClick) {
              if (clickDescriptor) Object.defineProperty(prototype, 'click', clickDescriptor);
              else delete prototype.click;
            }
            objects.clear();
            complete(null);
          }
          return {
            result,
            start() {
              if (!element.isConnected) throw new Error('GPT 下载按钮已变化，请在原对话核对');
              timer = setTimeout(stop, 10_000);
              URL.createObjectURL = observedCreate;
              prototype.click = observedClick;
              element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
            },
            stop,
          };
        }, 25 * 1024 * 1024);
        let onDownload;
        try {
          await assertRequest();
          const native = new Promise((resolve) => {
            onDownload = (download) => resolve({ download });
            page.on('download', onDownload);
          });
          await observer.evaluate(({ start }) => start());
          const blob = observer.evaluate(async ({ result }) => {
            const captured = await result;
            if (!captured) return null;
            const bytes = new Uint8Array(await captured.blob.arrayBuffer());
            let encoded = '';
            for (let index = 0; index < bytes.length; index += 0x8000)
              encoded += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
            return { name: captured.name, base64: btoa(encoded) };
          });
          const captured = await Promise.race([native, blob]);
          if (captured?.download) {
            await captured.download.saveAs(data.output);
            await assertRequest();
            return { state: 'downloaded', name: captured.download.suggestedFilename(), retrieval: 'download' };
          }
          if (captured) {
            await assertRequest();
            return { state: 'downloaded', ...captured, retrieval: 'download' };
          }
        } finally {
          if (onDownload) page.off('download', onDownload);
          await observer.evaluate(({ stop }) => stop()).catch(() => {});
          await observer.dispose().catch(() => {});
        }
      } else {
        assertConversation();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 10_000 }),
          button.click({ timeout: 7000 }),
        ]).catch((error) => {
          assertConversation();
          if (error.name !== 'TimeoutError') throw error;
          return [];
        });
        if (download) {
          await download.saveAs(data.output);
          assertConversation();
          return { state: 'downloaded', name: download.suggestedFilename(), retrieval: 'download' };
        }
      }
    }
  }
  if (image) {
    const info = await image
      .evaluate((el) => ({ src: el.currentSrc || el.src, w: el.naturalWidth, h: el.naturalHeight, done: el.complete }))
      .catch(() => null);
    if (info && info.done && info.w >= 256 && info.h >= 256 && /^(https:|blob:)/.test(info.src)) {
      await assertRequest();
      const got = await image.evaluate(async (el, expected) => {
        const matches = () => `${location.origin}${location.pathname}` === expected.chatUrl && (el.currentSrc || el.src) === expected.src;
        if (!matches()) return null;
        const r = await fetch(expected.src, { credentials: 'include' });
        if (!r.ok) return null;
        const blob = await r.blob();
        const buf = new Uint8Array(await blob.arrayBuffer());
        if (!matches()) return null;
        let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { type: blob.type, base64: btoa(s) };
      }, { chatUrl: data.chatUrl, src: info.src }).catch(() => null);
      await assertRequest();
      if (!(await image.evaluate(belongsToRequest).catch(() => false))) throw new Error('页面中的图片已不属于本轮请求，请核对原对话');
      if (got && got.base64) {
        const ext = /webp/.test(got.type) ? 'webp' : /jpe?g/.test(got.type) ? 'jpg' : 'png';
        return { state: 'bytes', name: `gpt-image.${ext}`, base64: got.base64, retrieval: 'displayed-image', originalVerified: false };
      }
    }
  }
  if (triedOriginal) throw new Error('GPT 下载按钮未返回原图，请核对原对话');
  const text = await reply.innerText({ timeout: 1000 }).catch(() => '');
  if (
    /you.ve reached|image generation limit|达到.*(?:限额|上限)|无法生成|生成失败|something went wrong|unable to generate/i.test(
      text,
    )
  )
    throw new Error('GPT 网页提示生成未完成或账户限制');
  return { state: 'pending' };
}

const runFile = promisify(execFile);
const proxyCli = join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js');
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const sameProxy = (a, b) => a && b && a.pid === b.pid && a.port === b.port &&
  a.startTicks === b.startTicks && samePath(a.executable, b.executable);
const proxyReachable = (port) => Number.isInteger(port) && port > 0 && port <= 65535
  ? fetch(`http://127.0.0.1:${port}/mcp`, { signal: AbortSignal.timeout(1500) }).then(response => response.status < 500, () => false)
  : false;

async function proxyProcess(pid, port) {
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  try {
    if (process.platform === 'win32') {
      const script = `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
$taskProc = Get-Process -Id ([int]$env:TUNSENG_CHECK_PROXY_PID) -ErrorAction Stop
$taskCim = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $taskProc.Id) -ErrorAction Stop
@{ executable=$taskProc.Path; startTicks=[string]$taskProc.StartTime.ToUniversalTime().Ticks; commandLine=$taskCim.CommandLine } | ConvertTo-Json -Compress`;
      const [info, sockets] = await Promise.all([
        runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
          windowsHide: true, timeout: 10000, encoding: 'utf8',
          env: { ...getDefaultEnvironment(), TUNSENG_CHECK_PROXY_PID: String(pid) },
        }),
        runFile('netstat.exe', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 5000 }),
      ]);
      const listens = sockets.stdout.split(/\r?\n/).some(line => {
        const columns = line.trim().split(/\s+/);
        return columns[0] === 'TCP' && columns[1] === `127.0.0.1:${port}` && columns[3] === 'LISTENING' && Number(columns[4]) === pid;
      });
      if (!listens) return null;
      const value = JSON.parse(info.stdout);
      return { ...value, args: (value.commandLine.match(/"[^"]*"|[^\s"]+/g) || []).map(arg => arg.replace(/^"|"$/g, '')) };
    }
    if (process.platform === 'linux') {
      const proc = `/proc/${pid}`;
      const stat = readFileSync(`${proc}/stat`, 'utf8');
      const socketInodes = readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1)
        .map(line => line.trim().split(/\s+/))
        .filter(columns => columns[1] === `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}` && columns[3] === '0A')
        .map(columns => `socket:[${columns[9]}]`);
      if (!readdirSync(`${proc}/fd`).some(fd => {
        try { return socketInodes.includes(readlinkSync(`${proc}/fd/${fd}`)); } catch { return false; }
      })) return null;
      return { executable: readlinkSync(`${proc}/exe`), startTicks: stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19],
        args: readFileSync(`${proc}/cmdline`, 'utf8').split('\0').filter(Boolean) };
    }
  } catch { /* A missing process, listener or permission cannot establish ownership. */ }
  return null;
}

async function verifiedProxy(marker, configFile) {
  if (!marker) return null;
  const actual = await proxyProcess(marker.pid, marker.port);
  if (!actual || !samePath(actual.executable, process.execPath)) return null;
  const args = actual.args;
  if (args.length !== 4 || !samePath(args[0], process.execPath) || !samePath(args[1], proxyCli) || args[2] !== '--config' || !samePath(args[3], configFile)) return null;
  if (marker.startTicks !== undefined && marker.startTicks !== actual.startTicks) return null;
  if (marker.executable !== undefined && !samePath(marker.executable, actual.executable)) return null;
  return { pid: marker.pid, port: marker.port, executable: actual.executable, startTicks: actual.startTicks,
    ...(typeof marker.sessionId === 'string' ? { sessionId: marker.sessionId, protocolVersion: marker.protocolVersion } : {}) };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

export class GptExtensionExecutor extends GptBrowserExecutor {
  constructor({ createMcpServer = null, ...options }) {
    super(options);
    this.createMcpServer = createMcpServer;
    this.proxyFile = join(this.store.root, 'gpt-extension', 'proxy.json');
    this.proxyConfigFile = join(this.store.root, 'gpt-extension', 'config.json');
    this.client = null;
    this.server = null;
    this.pendingSubmits = [];
    this.pollingRuns = new Map();
    this.currentChatUrl = null;
    this.schedulerPromise = null;
    this.wakeTimer = null;
    this.view = {
      ready: false,
      state: 'disconnected',
      detail: '安装官方 Playwright Extension 后，连接已登录的 GPT 标签页',
    };
  }

  async call(name, args, timeout = 60_000) {
    const result = await this.client.callTool(
      { name, arguments: args },
      undefined,
      { timeout },
    );
    const text =
      result.content
        ?.filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('\n') || '';
    if (result.isError) throw new Error(text.slice(0, 600) || '扩展操作失败');
    return text;
  }

  async action(action, values = {}, timeout) {
    const data = { origin: this.origin, ...values };
    const code = `async page => { const composerAttachmentNamesMatch = ${composerAttachmentNamesMatch.toString()}; return (${pageAction.toString()})(page, ${JSON.stringify(action)}, ${JSON.stringify(data)}, ${matchesRunUserTurn.toString()}, ${assertComposerAttachments.toString()}, ${composerFileInput.toString()}, ${commitComposerFiles.toString()}); }`;
    const filename = data.attachments?.length
      ? join(this.store.root, 'gpt-extension', `prepare-${randomUUID()}.js`)
      : null;
    let text;
    try {
      // The official file entry keeps image bytes out of the 4 MB HTTP request.
      if (filename) writeFileSync(filename, code, { flag: 'wx', mode: 0o600 });
      text = await this.call('browser_run_code_unsafe', filename ? { filename } : { code }, timeout);
    } finally {
      if (filename) rmSync(filename, { force: true });
    }
    const match = text.match(/### Result\s*\n([\s\S]*?)(?=\n### |$)/);
    if (!match) throw new Error('扩展没有返回操作结果');
    return JSON.parse(match[1].trim());
  }

  async connect() {
    if (this.connecting || this.active) return this.status();
    this.view = {
      ready: false,
      state: 'connecting',
      detail: '请在扩展页面允许连接；工作台随后会打开 GPT 网页',
    };
    this.connecting = (async () => {
      this.initializing = this.initialize();
      await this.initializing;
      let view = await this.action('status', {}, 5 * 60_000);
      if (view.state === 'wrong_tab') {
        await this.openChat(this.baseUrl);
        view = await this.action('status');
      }
      this.view = view;
    })()
      .catch((error) => {
        this.view = {
          ready: false,
          state: 'connection_failed',
          detail: error.message,
        };
      })
      .finally(() => {
        this.connecting = null;
      });
    return this.view;
  }

  async initialize() {
    if (!this.client) {
      const outputDir = join(this.store.root, 'gpt-extension');
      mkdirSync(outputDir, { recursive: true });
      const config = {
        extension: true,
        outputDir,
        webmcp: false,
        snapshot: { mode: 'none' },
        console: { level: 'error' },
      };
      let clientTransport;
      if (this.createMcpServer) {
        // Test fixture supplies a real MCP server backed by a local Chrome test page.
        this.server = await this.createMcpServer(config);
        const pair = InMemoryTransport.createLinkedPair();
        [clientTransport] = pair;
        await this.server.connect(pair[1]);
      } else {
        // The proxy outlives restarts of this service, so the extension stays
        // attached to the same tab and "Allow & select" is not needed again.
        // Killing the proxy tears down the extension transport without closing the user's tabs.
        let proxy = null;
        try {
          proxy = await verifiedProxy(JSON.parse(readFileSync(this.proxyFile, 'utf8')), this.proxyConfigFile);
        } catch {}
        if (!proxy || !(await proxyReachable(proxy.port))) {
          const port = await freePort();
          writeFileSync(
            this.proxyConfigFile,
            JSON.stringify({
              ...config,
              sharedBrowserContext: true,
              server: { host: '127.0.0.1', port },
            }),
          );
          const child = spawn(
            process.execPath,
            [proxyCli, '--config', this.proxyConfigFile],
            {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
              // Without heartbeats the session of a restarted service is not closed,
              // which would otherwise drop the shared extension connection.
              env: { ...getDefaultEnvironment(), PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '0' },
            },
          );
          child.unref();
          proxy = { pid: child.pid, port };
          try {
            const deadline = Date.now() + 15_000;
            while (!(await proxyReachable(port))) {
              if (Date.now() > deadline || child.exitCode !== null) throw new Error('扩展代理进程未启动');
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            proxy = await verifiedProxy(proxy, this.proxyConfigFile);
            if (!proxy) throw new Error('无法确认扩展代理进程身份');
          } catch (error) {
            child.kill();
            throw error;
          }
        }
        writeFileSync(this.proxyFile, JSON.stringify(proxy));
        this.proxyIdentity = proxy;
        this.proxyPid = proxy.pid;
        clientTransport = new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${proxy.port}/mcp`),
          { sessionId: proxy.sessionId },
        );
        if (proxy.protocolVersion) clientTransport.setProtocolVersion(proxy.protocolVersion);
      }
      this.client = new Client({ name: '吞声影像工作台', version: '0.1.0' });
      await this.client.connect(clientTransport);
      if (this.proxyIdentity?.sessionId) {
        try { await this.client.listTools(); }
        catch (error) {
          if (error.code !== 404) throw error;
          await this.client.close();
          clientTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${this.proxyIdentity.port}/mcp`));
          this.client = new Client({ name: '吞声影像工作台', version: '0.1.0' });
          await this.client.connect(clientTransport);
        }
      }
      if (this.proxyIdentity) {
        this.proxyIdentity = { ...this.proxyIdentity, sessionId: clientTransport.sessionId, protocolVersion: clientTransport.protocolVersion };
        writeFileSync(this.proxyFile, JSON.stringify(this.proxyIdentity));
      }
    }
  }

  async status() {
    if (
      this.client &&
      !this.connecting &&
      !this.activeRuns.size &&
      this.view.state !== 'connection_failed'
    ) {
      try {
        this.view = await this.action('status', {}, 10_000);
      } catch (error) {
        this.view = {
          ready: false,
          state: 'connection_failed',
          detail: error.message,
        };
      }
    }
    return {
      ...this.statusPayload(this.view),
      queuedCount: this.pendingSubmits.length,
      pollingCount: this.pollingRuns.size,
    };
  }

  async ensureReadyForStart() {
    if (this.activeRuns.size > 0) {
      if (!this.client || !this.view.ready) {
        throw new Error(this.view.detail || '请先连接 GPT 标签页');
      }
      return;
    }
    const status = await this.status();
    if (!status.ready) throw new Error(status.detail);
  }

  wakeScheduler() {
    if (this.wakeTimer) {
      const wake = this.wakeTimer;
      this.wakeTimer = null;
      wake();
    }
  }

  sleepOrWake(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (this.wakeTimer === done) this.wakeTimer = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeTimer = done;
    });
  }

  dispatchRuns(entries) {
    for (const entry of entries) {
      this.activeRuns.set(entry.run.id, { runId: entry.run.id, phase: 'queued', chatUrl: null });
      this.pendingSubmits.push(entry);
    }
    this.ensureScheduler();
    this.wakeScheduler();
  }

  enqueuePoll(run, chatUrl, { isRecover = false } = {}) {
    const incoming = join(this.store.root, 'incoming');
    mkdirSync(incoming, { recursive: true });
    const requireOriginal = run.inputs.sequence?.requireOriginal === true;
    const marker = run.inputs.requestMarker || (requireOriginal ? '本轮制作编号 ' + run.id : null);
    this.pollingRuns.set(run.id, {
      run,
      chatUrl,
      output: join(incoming, `${run.id}-gpt-image`),
      deadline: Date.now() + this.resultTimeoutMs,
      requireOriginal,
      marker,
      activateHiddenGallery: requireOriginal,
      lastPollAt: isRecover ? 0 : Date.now(),
      isRecover,
    });
    this.activeRuns.set(run.id, { runId: run.id, phase: isRecover ? 'recovering' : 'polling', chatUrl });
    this.ensureScheduler();
    this.wakeScheduler();
  }

  ensureScheduler() {
    if (!this.schedulerPromise) {
      this.schedulerPromise = this.runScheduler().finally(() => {
        this.schedulerPromise = null;
        if (this.pendingSubmits.length > 0 || this.pollingRuns.size > 0) {
          this.ensureScheduler();
        }
      });
    }
    return this.schedulerPromise;
  }

  pickNextPoll() {
    let oldest = null;
    for (const item of this.pollingRuns.values()) {
      if (!oldest || item.lastPollAt < oldest.lastPollAt) oldest = item;
    }
    return oldest;
  }

  async runScheduler() {
    while (this.pendingSubmits.length > 0 || this.pollingRuns.size > 0) {
      if (this.pendingSubmits.length > 0) {
        const entry = this.pendingSubmits.shift();
        await this.submitOne(entry);
        continue;
      }
      const next = this.pickNextPoll();
      if (!next) break;
      const minGap = this.pollingRuns.size > 1 ? 1800 : 2000;
      const waitMs = Math.max(0, next.lastPollAt + minGap - Date.now());
      if (waitMs > 0) {
        await this.sleepOrWake(waitMs);
        if (this.pendingSubmits.length > 0) continue;
        if (!this.pollingRuns.has(next.run.id)) continue;
      }
      await this.pollOne(next);
    }
  }

  async reconnect() {
    try {
      const proxy = await verifiedProxy(JSON.parse(readFileSync(this.proxyFile, 'utf8')), this.proxyConfigFile);
      if (proxy && await proxyReachable(proxy.port)) {
        await this.connect();
        if (this.connecting && proxy.sessionId) this.view.detail = '正在恢复已授权的 GPT 连接';
        return this.status();
      }
    } catch {}
    return this.status();
  }

  async openChat(url) {
    try {
      await this.call('browser_navigate', { url });
    } catch (error) {
      if (!/Target (?:page, context or browser has been closed|closed)/i.test(error.message)) throw error;
      // Welcome -> website can briefly detach the target. Selecting waits for
      // its replacement; list/run_code would create about:blank in that gap.
      const deadline = Date.now() + 5000;
      while (true) {
        try {
          await this.call('browser_tabs', { action: 'select', index: 0 }, 1000);
          break;
        } catch (selectionError) {
          if (Date.now() >= deadline || !/Tab 0 not found|Target .*closed/i.test(selectionError.message)) throw selectionError;
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      }
      await this.call('browser_navigate', { url });
    }
  }

  async submitOne({ run, task }) {
    const batchTag = run.inputs.batch ? `（第 ${run.inputs.batch.index}/${run.inputs.batch.total} 份）` : '';
    try {
      if (this.store.getRun(run.id).status !== 'running') {
        this.activeRuns.delete(run.id);
        return;
      }
      this.activeRuns.set(run.id, { runId: run.id, phase: 'submitting', chatUrl: null });
      this.progress(run.id, `正在扩展连接中打开新对话${batchTag}`);
      await this.openChat(this.baseUrl);
      this.currentChatUrl = this.baseUrl;
      if (this.store.getRun(run.id).status !== 'running') {
        this.activeRuns.delete(run.id);
        return;
      }
      const attachments = task.attachments.map((asset) => ({
        name: asset.name,
        mime: asset.mime,
        base64: readFileSync(this.store.getAsset(asset.id).path).toString('base64'),
      }));
      const attachmentNames = attachments.map((file) => file.name);
      const { pageUrl } = await this.action('prepare', {
        prompt: task.prompt,
        attachments,
      }, 120_000);
      this.store.markSubmitted(run.id, { chatUrl: null });
      let chatUrl;
      try {
        ({ chatUrl } = await this.action('submit', { pageUrl, prompt: task.prompt, attachmentNames }, 90_000));
      } catch (error) {
        if (!/timeout|timed out|network|fetch|transport|socket|ECONN|ERR_|连接|网络|断网/i.test(error.message)) throw error;
        this.progress(run.id, `提交确认中断：${error.message}；正在核对原请求，不重复发送`);
      }
      if (this.store.getRun(run.id).status !== 'running') {
        this.activeRuns.delete(run.id);
        return;
      }
      if (!chatUrl) {
        const hasPeers = this.pendingSubmits.length > 0 || this.pollingRuns.size > 0;
        chatUrl = await this.locateSubmittedConversation(run, {
          maxWaitMs: hasPeers ? Math.min(this.resultTimeoutMs, 30_000) : this.resultTimeoutMs,
        });
      }
      this.currentChatUrl = chatUrl;
      const concurrent = this.pendingSubmits.length > 0 || this.pollingRuns.size > 0;
      this.progress(
        run.id,
        concurrent ? `已提交，并发等待 GPT 出图${batchTag}` : `已尝试提交，等待 GPT 图片${batchTag}`,
        chatUrl,
      );
      this.enqueuePoll(run, chatUrl, { isRecover: false });
      if (!concurrent && this.pollingRuns.has(run.id)) {
        this.pollingRuns.get(run.id).lastPollAt = 0;
      }
    } catch (error) {
      this.failRun(run.id, error);
      this.activeRuns.delete(run.id);
    }
  }

  async locateSubmittedConversation(run, { maxWaitMs = this.resultTimeoutMs } = {}) {
    const marker = run.inputs.requestMarker || (run.inputs.sequence ? '本轮制作编号 ' + run.id : null);
    if (!marker) throw new Error('旧任务没有制作编号，请先核对原对话地址');
    this.progress(run.id, '网络较慢，正在等待原请求的正式对话地址；不会重复发送');
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      const current = this.store.getRun(run.id);
      if (!['running', 'needs_review'].includes(current.status)) throw new Error('任务已结束');
      const result = await this.action('locate', { marker });
      if (result.chatUrl) {
        this.progress(run.id, '已找到原请求，继续取回图片', result.chatUrl);
        return result.chatUrl;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new Error('原请求的正式对话地址暂未就绪；网络恢复后点击“检查原对话并取回图片”，不要重新生成');
  }

  async pollOne(item) {
    const { run } = item;
    try {
      const currentRun = this.store.getRun(run.id);
      if (!['running', 'needs_review'].includes(currentRun.status)) {
        this.pollingRuns.delete(run.id);
        this.activeRuns.delete(run.id);
        return;
      }
      if (Date.now() >= item.deadline) {
        throw new Error('等待 GPT 原图超时，请核对原对话');
      }
      if (!item.chatUrl) {
        item.chatUrl = await this.locateSubmittedConversation(run, {
          maxWaitMs: this.pollingRuns.size > 1 ? Math.min(this.resultTimeoutMs, 20_000) : this.resultTimeoutMs,
        });
        this.currentChatUrl = item.chatUrl;
      } else if (this.currentChatUrl !== item.chatUrl) {
        await this.openChat(item.chatUrl);
        this.currentChatUrl = item.chatUrl;
        await this.action('wait_ready', { chatUrl: item.chatUrl }, 15_000).catch(() => {});
      }
      const result = await this.action('poll', {
        chatUrl: item.chatUrl,
        output: item.output,
        activateHiddenGallery: item.activateHiddenGallery,
        marker: item.marker,
      });
      if (!['running', 'needs_review'].includes(this.store.getRun(run.id).status)) {
        this.pollingRuns.delete(run.id);
        this.activeRuns.delete(run.id);
        return;
      }
      if (result.state === 'activated') {
        item.activateHiddenGallery = false;
        item.lastPollAt = 0;
        return;
      }
      const preview = result.state === 'bytes';
      if (result.state === 'downloaded' || preview) {
        const latestRun = this.store.getRun(run.id);
        if (item.requireOriginal && preview && latestRun.previewAssetId) {
          if (item.isRecover && !item.refreshedAfterPreview) {
            // Only reopen after checking the original turn still shows the saved preview.
            item.refreshedAfterPreview = true;
            await this.openChat(item.chatUrl);
            await this.action('wait_ready', { chatUrl: item.chatUrl }, 15_000).catch(() => {});
            item.lastPollAt = 0;
            return;
          }
          throw new Error('原对话仍只有 GPT 网页预览，等待下载原图');
        }
        const bytes = result.base64 ? Buffer.from(result.base64, 'base64') : readFileSync(item.output);
        if (result.base64 && (!preview || !item.requireOriginal)) writeFileSync(item.output, bytes);
        const asset = await importImage(this.store, {
          name: result.name,
          bytes,
          role: run.kind === 'scene' ? 'scene_result' : 'actor_result',
          provenance: {
            source: 'chatgpt-browser',
            runId: run.id,
            chatUrl: item.chatUrl,
            frame: run.inputs.shot.sceneFrame,
            retrieval: result.retrieval,
            ...(run.inputs.batch ? { batch: run.inputs.batch } : {}),
            ...(item.requireOriginal || preview ? { originalVerified: !preview } : {}),
          },
        });
        if (item.requireOriginal && preview) {
          this.store.setRunPreview(run.id, asset.id);
          throw new Error('已保存 GPT 网页预览，等待在原对话下载原图');
        }
        this.store.finishRun(run.id, {
          status: 'completed',
          resultAssetId: asset.id,
        });
        this.pollingRuns.delete(run.id);
        this.activeRuns.delete(run.id);
        return;
      }
      item.lastPollAt = Date.now();
    } catch (error) {
      this.pollingRuns.delete(run.id);
      this.activeRuns.delete(run.id);
      if (item.isRecover) {
        try {
          this.progress(run.id, `${error.message}；没有重新提交`);
        } catch {
          /* An external executor may already have registered the result. */
        }
      } else {
        this.failRun(run.id, error);
      }
    }
  }

  async recoverRun(runId) {
    if (this.activeRuns.has(runId)) throw new Error('该网页任务正在核对中');
    if (this.isFull()) throw new Error('当前网页并发队列已满，请等待已有任务完成');
    let run = this.store.getRun(runId);
    if (
      !['needs_review', 'failed'].includes(run.status) ||
      (run.chatUrl && !this.conversationUrl({ url: () => run.chatUrl }))
    )
      throw new Error('没有可核对的原对话');
    await this.ensureReadyForStart();
    if (this.activeRuns.has(runId) || this.isFull()) throw new Error('当前网页并发队列已满，请等待已有任务完成');
    if (run.status === 'failed') {
      if (this.activeRuns.size > 0) {
        throw new Error('当前有网页任务正在操作标签页，请等待已有任务空闲后再核对未记录链接的失败任务');
      }
      const found = await this.action('locate', { marker: run.inputs.requestMarker });
      if (!found.chatUrl) throw new Error('原请求尚未出现在当前网页，请打开已发送的原对话再检查');
      run = this.store.recoverFailedRun(run.id, found.chatUrl);
    }
    const current = this.store.getRun(runId);
    if (current.status !== 'needs_review' || current.chatUrl !== run.chatUrl)
      throw new Error('待核对的原对话已变化');
    this.enqueuePoll(run, run.chatUrl, { isRecover: true });
    return run;
  }

  async close({ keepProxy = false } = {}) {
    if (this.activeRuns.size) throw new Error('网页任务正在执行，请先等待或核对结果');
    await this.schedulerPromise;
    await this.initializing;
    await this.client?.close();
    await this.server?.close();
    await this.connecting;
    if (!keepProxy && this.proxyIdentity) {
      if (await verifiedProxy(this.proxyIdentity, this.proxyConfigFile)) {
        try {
          process.kill(this.proxyIdentity.pid);
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            process.kill(this.proxyIdentity.pid, 0);
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        } catch {}
      }
      try {
        if (sameProxy(JSON.parse(readFileSync(this.proxyFile, 'utf8')), this.proxyIdentity)) rmSync(this.proxyFile, { force: true });
      } catch {}
    }
    this.proxyPid = null;
    this.proxyIdentity = null;
    this.currentChatUrl = null;
    this.client = null;
    this.server = null;
    this.view = {
      ready: false,
      state: 'disconnected',
      detail: '已断开扩展连接，GPT 标签页保留',
    };
  }
}
