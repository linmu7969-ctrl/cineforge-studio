import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createStore } from '../server/store.mjs';
import { importImage } from '../server/assets.mjs';
import { GptBrowserExecutor, composerAttachmentNamesMatch } from '../server/gpt-browser.mjs';
import { createConnection } from '@playwright/mcp';
import { chromium } from 'playwright';
import JSZip from 'jszip';
import { exportShot } from '../server/export.mjs';

test('附件名核对接受网页加的任意括号后缀，原名主体和数量仍要一致', () => {
  assert.equal(composerAttachmentNamesMatch(
    ['gpt-image.png', '抖音S6构图参考.jpg'],
    ['抖音S6构图参考(1).jpg', 'gpt-image(20261109-135057).png'],
  ), true);
  assert.equal(composerAttachmentNamesMatch(['gpt-image.png'], ['gpt-image(2).png']), true);
  assert.equal(composerAttachmentNamesMatch(['file(1).png'], ['file(1)(2).png']), true);
  assert.equal(composerAttachmentNamesMatch(['file(1).png'], ['file(1).png']), true);
  assert.equal(composerAttachmentNamesMatch(['file(1).png'], ['file.png']), false);
  assert.equal(composerAttachmentNamesMatch(['file(1).png'], ['file(2).png']), false);
  assert.equal(composerAttachmentNamesMatch(['gpt-image.png'], ['gpt-image-other(1).png']), false);
  assert.equal(composerAttachmentNamesMatch(
    ['gpt-image.png', '抖音S6构图参考.jpg'],
    ['gpt-image(20261109-135057).png'],
  ), false);
});

// This local fixture checks browser actions and durable task transitions only.
// It does not establish that the live ChatGPT UI or a user's account can generate images.
function chatPage({ chat = null, guest = false, modern = false, fallback = false, roleHeaders = false, composerMode = null, deferredFiles = false, movingSend = false, shownAttachments = null, attachmentStyle = 'testid', photoMenu = false, genericFiles = false, slowUpload = false, renamedChips = false, dropUploads = 0 }) {
  const fileSelector = photoMenu || genericFiles ? '#composer-files' : 'input[type=file][multiple]';
  const fileInputs = genericFiles
    ? '<input type="file" accept="image/*,video/*" multiple aria-label="附加照片或视频"><input id="composer-files" type="file" multiple aria-label="附加文件">'
    : photoMenu
    ? '<input id="menu-photos" type="file" accept="image/*" multiple aria-label="添加照片"><input id="composer-files" type="file" accept="image/*,video/*" multiple aria-label="附加照片或视频">'
    : '<input type="file" accept="image/*" multiple>';
  const initial = JSON.stringify(chat).replaceAll('<', '\\u003c');
  const composer = composerMode && composerMode !== 'textarea'
    ? '<div data-composer class="ProseMirror" contenteditable="true" role="textbox" aria-label="询问 ChatGPT" style="min-height:40px"><p>原有草稿，不能追加</p></div>'
    : modern
    ? '<textarea id="prompt-textarea" hidden></textarea><div data-composer contenteditable="true" role="textbox" aria-label="询问 ChatGPT" style="min-height:40px"></div>'
    : '<textarea data-composer id="prompt-textarea" placeholder="Message ChatGPT" aria-label="Message ChatGPT"></textarea>';
  const submit = modern
    ? '<button type="submit" aria-label="发送消息">发送</button>'
    : '<button type="submit" data-testid="send-button" aria-label="Send prompt">Send prompt</button>';
  return `<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT fixture</title>${movingSend ? '<style>@keyframes send-motion {from{transform:translateX(-20px)}to{transform:translateX(20px)}}#composer button[type=submit]{animation:send-motion 120ms linear infinite alternate}</style>' : ''}</head>
    <body>${guest ? '<button>Log in</button>' : '<button aria-label="Open profile menu">Test account</button>'}
    <main id="conversation"></main>
    <form id="composer">${composer}
      ${deferredFiles ? '<button type="button" aria-label="Add files" disabled>Add files</button><input type="file" accept="image/*">' : ''}
      ${fileInputs}<div id="attachments"></div>
      ${submit}
    </form>
    <script>
    const fallback = ${JSON.stringify(fallback)};
    const nativeDownloadMethods = [URL.createObjectURL, HTMLAnchorElement.prototype.click];
    function message(role) {
      const element = document.createElement('div');
      if (${JSON.stringify(roleHeaders)}) {
        const heading = document.createElement('h4'); heading.dataset.conversationRole = role;
        element.append(heading);
      } else element.dataset.messageAuthorRole = role;
      return element;
    }
    function show(chat) {
      document.querySelector('#conversation').replaceChildren();
      if (chat.oldReply) {
        const old = message('assistant');
        const oldDownload = document.createElement('button'); oldDownload.textContent = 'Download';
        oldDownload.onclick = () => { const link = document.createElement('a'); link.href = '/download.png?chat=old'; link.download='old.png'; link.click(); };
        old.append(oldDownload); document.querySelector('#conversation').append(old);
      }
      const turn = document.createElement('article'); turn.dataset.testid = 'conversation-turn-1';
      if (${JSON.stringify(roleHeaders)}) turn.dataset.talvtTurnState = 'complete';
      const user = message('user'); user.append(chat.prompt);
      if (chat.userDownload) {
        const download = document.createElement('button'); download.textContent = 'Download';
        download.onclick = () => { const link = document.createElement('a'); link.href = '/download.png?chat=user'; link.download='reference.png'; link.click(); };
        user.append(download);
      }
      if (chat.pending) { turn.append(user); document.querySelector('#conversation').append(turn); return; }
      const assistant = message('assistant');
      const image = document.createElement('img'); image.alt = 'Generated image'; image.src = '/image.png'; image.width = 90;
      if (chat.movingImage) image.animate([{transform:'translateX(-20px)'},{transform:'translateX(20px)'}],{duration:120,iterations:Infinity,direction:'alternate'});
      if (fallback) fetch('/image.png').then(response => response.blob()).then(blob => { image.src = URL.createObjectURL(blob); });
      if (chat.switchOnClick) image.onclick = () => history.pushState({}, '', '/c/other');
      const download = document.createElement('button'); download.type = 'button'; download.textContent = 'Download';
      download.setAttribute('aria-label', 'Download');
      download.onclick = async () => {
        if (chat.switchOnDownload) history.pushState({}, '', '/c/other');
        const link = document.createElement('a');
        const href = '/download.png?chat=' + chat.id;
        if (chat.blobDownload) {
          const blob = await fetch(href).then(response => response.blob());
          link.href = URL.createObjectURL(blob);
          link.download = 'fixture-original.png';
          // Model the extension relay not reporting a native download event.
          link.addEventListener('click', event => event.preventDefault());
          link.click();
          URL.revokeObjectURL(link.href);
        } else {
          link.href = href;
          link.download = 'fixture-result.png';
          link.click();
        }
      };
      if (chat.viewerDownload) image.onclick = () => {
        const dialog = document.createElement('dialog');
        download.setAttribute('aria-label', '下载');
        dialog.append(image.cloneNode(), download);
        document.body.append(dialog);
        dialog.showModal();
      };
      if (chat.hiddenGallery) {
        const gallery = document.createElement('div'); gallery.dataset.testid = 'generated-image-gallery';
        gallery.style.cssText = 'height:0;overflow:hidden';
        const preview = document.createElement('button'); preview.dataset.testid = 'generated-image-preview';
        preview.setAttribute('aria-label', '编辑生成的图像 1');
        preview.append(document.createElement('div'));
        if (chat.collapsedWithImage) preview.append(image);
        gallery.append(preview);
        turn.append(user, gallery, assistant);
        document.querySelector('#conversation').append(turn);
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.addEventListener('fixture-tab-activated', () => {
          setTimeout(() => {
            delete document.visibilityState;
            gallery.removeAttribute('style');
            preview.replaceChildren(image);
          }, 2500);
        }, { once: true });
        return;
      }
      if (chat.imagePlacement === 'before-user') {
        const old = message('assistant'); old.append(image);
        document.querySelector('#conversation').append(old);
      } else if (chat.imagePlacement === 'user') user.append(image);
      else if (chat.imagePlacement !== 'outside-role') assistant.append(image);
      if (!fallback) assistant.append(download);
      if (chat.generating) { const stop = document.createElement('button'); stop.dataset.testid='stop-button'; stop.textContent='Stop generating'; assistant.append(stop); }
      turn.append(user);
      if (chat.secondUser) {
        const another = message('user'); another.append('手动添加的另一轮请求');
        turn.append(another);
      }
      turn.append(assistant);
      if (chat.imagePlacement === 'outside-role') turn.append(image);
      document.querySelector('#conversation').append(turn);
    }
    const initial = ${initial}; if (initial) show(initial);
    const composerMode = ${JSON.stringify(composerMode)};
    if (composerMode) {
      const input = document.querySelector('[data-composer]');
      const send = document.querySelector('button[type=submit]');
      send.setAttribute('aria-label', '发送'); send.disabled = true; send.setAttribute('aria-disabled', 'true');
      input.addEventListener('beforeinput', event => {
        if (composerMode === 'reject') event.preventDefault();
      });
      if (input.isContentEditable) input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          if (!send.disabled) document.querySelector('#composer').requestSubmit(send);
        }
      });
      input.addEventListener('input', () => {
        const text = input.isContentEditable ? input.innerText : input.value;
        if (composerMode !== 'disabled') {
          send.disabled = !text.trim(); send.setAttribute('aria-disabled', String(send.disabled));
        }
      });
    }
    let droppedUploads = 0;
    document.querySelector(${JSON.stringify(fileSelector)}).onchange = (event) => {
      const files = [...event.target.files];
      if (!files.length) {
        document.querySelector('#attachments').replaceChildren();
        return;
      }
      fetch('/upload-event', { method: 'POST' }).catch(() => {});
      if (droppedUploads < ${JSON.stringify(dropUploads)}) {
        droppedUploads += 1;
        document.querySelector('#attachments').replaceChildren();
        return;
      }
      document.querySelector('#attachments').replaceChildren();
      const limit = ${JSON.stringify(shownAttachments)};
      const visible = Number.isInteger(limit) ? files.slice(0, limit) : files;
      const renameMode = ${JSON.stringify(renamedChips)};
      for (const file of visible) {
        const shown = renameMode === 'timestamp'
          ? file.name.replace(/(\.[^.]+)$/, '(20261109-135057)$1')
          : renameMode === 'stem'
            ? file.name.replace(/(\.[^.]+)$/, '-other(1)$1')
            : renameMode
              ? file.name.replace(/(\.[^.]+)$/, '(2)$1')
              : file.name;
        const item = document.createElement('div');
        item.textContent = shown;
        if (${JSON.stringify(attachmentStyle)} === 'group') {
          item.setAttribute('role', 'group');
          item.setAttribute('aria-label', shown);
        } else item.dataset.testid = 'attachment';
        if (${JSON.stringify(slowUpload)}) {
          const bar = document.createElement('div');
          bar.setAttribute('role', 'progressbar');
          bar.setAttribute('aria-label', '正在上传 ' + file.name);
          item.append(bar);
          setTimeout(() => bar.remove(), 1600);
        }
        document.querySelector('#attachments').append(item);
      }
    };
    if (${JSON.stringify(deferredFiles)}) {
      const input = document.querySelector('input[type=file][multiple]'); const parent = input.parentElement;
      input.remove(); setTimeout(() => parent.append(input), 500);
    }
    document.querySelector('#composer').onsubmit = async (event) => {
      event.preventDefault();
      const input = document.querySelector('[data-composer]');
      const prompt = input.isContentEditable ? input.innerText : input.value;
      const files = [...document.querySelector(${JSON.stringify(fileSelector)}).files];
      const uploads = await Promise.all(files.map(async file => ({name:file.name,type:file.type,size:file.size,sha256:[...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map(byte => byte.toString(16).padStart(2, '0')).join('')})));
      const response = await fetch('/submit', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt,files:files.map(file => file.name),uploads,stillUploading:Boolean(document.querySelector('[role="progressbar"]'))})});
      const chat = await response.json();
      history.pushState({}, '', '/c/' + (chat.formalDelayMs ? 'local-' + chat.id : chat.id)); show(chat);
      if (chat.formalDelayMs) setTimeout(() => history.replaceState({}, '', '/c/' + chat.id), chat.formalDelayMs);
      if (input.isContentEditable) input.textContent=''; else input.value='';
    };
    </script></body></html>`;
}

async function fixture(
  t,
  { guest = false, extension = false, initialPageUrl, modern = false, fallback = false, oldReply = false, roleHeaders = false, composerMode = null, deferredFiles = false, movingSend = false, shownAttachments = null, attachmentStyle = 'testid', photoMenu = false, genericFiles = false, slowUpload = false, renamedChips = false, dropUploads = 0 } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'GPT网页联调-'));
  const store = createStore({ root });
  const png = await sharp({
    create: { width: fallback ? 512 : 9, height: fallback ? 512 : 16, channels: 3, background: '#7e8c83' },
  })
    .png()
    .toBuffer();
  const state = {
    submitted: [],
    chats: new Map(),
    badDownload: false,
    pending: false,
    generating: false,
    switchOnClick: false,
    switchOnDownload: false,
    downloadedChats: [],
    galleryActivations: 0,
    uploadEvents: 0,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/upload-event') {
      state.uploadEvents += 1;
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'POST' && url.pathname === '/submit') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const chat = {
        id: `fixture-${state.submitted.length + 1}`,
        formalDelayMs: state.formalDelayMs,
        pending: state.pending,
        generating: state.generating,
        switchOnClick: state.switchOnClick,
        switchOnDownload: state.switchOnDownload,
        hiddenGallery: state.hiddenGallery,
        collapsedWithImage: state.collapsedWithImage,
        viewerDownload: state.viewerDownload,
        blobDownload: state.blobDownload,
        movingImage: state.movingImage,
        secondUser: state.secondUser,
        oldReply,
        ...body,
      };
      state.submitted.push(chat);
      state.chats.set(chat.id, chat);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(chat));
    }
    if (url.pathname === '/image.png' || url.pathname === '/download.png') {
      if (url.pathname === '/download.png') state.downloadedChats.push(url.searchParams.get('chat'));
      res.writeHead(200, {
        'Content-Type': 'image/png',
        ...(url.pathname === '/download.png'
          ? {
              'Content-Disposition':
                'attachment; filename="fixture-result.png"',
            }
          : {}),
      });
      return res.end(
        url.pathname === '/download.png' && state.badDownload
          ? Buffer.from('invalid image bytes')
          : url.pathname === '/download.png' && state.downloadBytes
            ? state.downloadBytes
            : png,
      );
    }
    if (url.pathname === '/' || url.pathname.startsWith('/c/')) {
      const chat = state.chats.get(url.pathname.slice(3)) || null;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(chatPage({ chat, guest, modern, fallback, roleHeaders, composerMode, deferredFiles, movingSend, shownAttachments, attachmentStyle, photoMenu, genericFiles, slowUpload, renamedChips, dropUploads }));
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;
  let browser;
  let executor;
  t.after(async () => {
    await executor?.close();
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
    store.close();
    assert.ok(root.startsWith(join(tmpdir(), 'GPT网页联调-')));
    rmSync(root, { recursive: true, force: true });
  });
  let ExtensionExecutor;
  if (extension) {
    ({ GptExtensionExecutor: ExtensionExecutor } = await import(
      '../server/gpt-extension.mjs'
    ).catch(() => ({})));
    assert.equal(typeof ExtensionExecutor, 'function', '需要扩展连接执行器');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }
  executor = extension
    ? new ExtensionExecutor({
        store,
        baseUrl,
        createMcpServer: async (config) => {
          state.mcpServers = (state.mcpServers || 0) + 1;
          const context = await browser.newContext({ acceptDownloads: true });
          if (deferredFiles) context.setDefaultTimeout(1000);
          const page = await context.newPage();
          if (state.hiddenGallery) {
            // Headless Chrome reports all tabs visible. Simulate the fixture's
            // delayed visibility lifecycle after a real Playwright activation.
            const bringToFront = page.bringToFront.bind(page);
            page.bringToFront = async () => {
              await bringToFront();
              if (await page.evaluate(() => {
                if (document.visibilityState !== 'hidden') return false;
                document.dispatchEvent(new Event('fixture-tab-activated'));
                return true;
              })) state.galleryActivations++;
            };
          }
          await page.goto(initialPageUrl || baseUrl);
          return createConnection(config, async () => context);
        },
      })
    : new GptBrowserExecutor({
        store,
        baseUrl,
        launchOptions: {
          headless: true,
          channel: 'chrome',
          chromiumSandbox: true,
        },
      });
  return { root, store, state, executor, png };
}

async function extensionReady(executor) {
  await executor.connect();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const status = await executor.status();
    if (status.state !== 'connecting') return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail('扩展 MCP 测试页未就绪');
}

for (const phase of ['prepare', 'poll']) {
  test(`取消待完成任务：${phase === 'prepare' ? '上传准备完成后不再发送' : '已提交的迟到图片不再回填'}`, { timeout: 30000 }, async t => {
    const { executor, store, state } = await fixture(t, { extension: true });
    assert.equal((await extensionReady(executor)).ready, true);
    const shot = store.createShot({ title: '取消中的网页任务', scenePrompt: '空景' });
    let entered, release;
    const ready = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const action = executor.action.bind(executor);
    executor.action = async (kind, ...args) => {
      const result = await action(kind, ...args);
      if (kind === phase) { entered(); await gate; }
      return result;
    };
    const run = await executor.startRun(shot.id, 'scene');
    try {
      await ready;
      assert.equal(store.cancelShotRuns(shot.id)[0].status, 'cancelled');
    } finally { release(); }
    const deadline = Date.now() + 5000;
    while (executor.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(executor.active, null);
    assert.equal(store.getRun(run.id).status, 'cancelled');
    assert.equal(store.getRun(run.id).resultAssetId, null);
    assert.equal(store.listAssets().length, 0);
    assert.equal(state.submitted.length, phase === 'poll' ? 1 : 0);
    assert.equal(store.claimRun(shot.id, 'scene').status, 'running');
    store.cancelShotRuns(shot.id);
  });
}

test('慢网络：临时对话地址超时后继续定位正式地址，只发送一次并回填图片', { timeout: 30000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true });
  state.formalDelayMs = 6500;
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '慢网络', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id, 25000);
  assert.equal(result.status, 'completed', result.detail);
  assert.match(result.chatUrl, /\/c\/fixture-1$/);
  assert.equal(state.submitted.length, 1);
  assert.ok(state.submitted[0].prompt.includes(run.inputs.requestMarker));
});

test('上传超时标为失败后，原网页已发送的同编号图片仍可恢复；错误任务不得回填', { timeout: 30000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const action = executor.action.bind(executor);
  executor.action = async (name, data, timeout) => {
    const result = await action(name, data, timeout);
    if (name === 'prepare') {
      await action('submit', { pageUrl: result.pageUrl, prompt: data.prompt, attachmentNames: data.attachments.map(a => a.name) });
      throw new Error('参考图仍在上传，未发送');
    }
    return result;
  };
  const shot = store.createShot({ title: '失败后网页有结果', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const failed = await runSettled(store, run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.submittedAt, null);
  executor.action = action;
  const other = store.claimRun(shot.id, 'scene');
  store.finishRun(other.id, { status: 'failed' });
  await assert.rejects(() => executor.recoverRun(other.id), /不属于这个任务/);
  assert.equal(store.getRun(other.id).status, 'failed');
  await executor.recoverRun(run.id);
  const deadline = Date.now() + 15000;
  while (executor.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(store.getRun(run.id).status, 'completed', store.getRun(run.id).detail);
  assert.equal(store.getShot(shot.id).sceneAssetId, store.getRun(run.id).resultAssetId);
  assert.equal(state.submitted.length, 1);
});

test('慢网络：提交确认丢失且未记录地址时，按制作编号恢复原请求，不再发送', { timeout: 30000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const action = executor.action.bind(executor);
  executor.action = async (name, ...args) => {
    const result = await action(name, ...args);
    if (name === 'submit') throw new Error('模拟网络断开：确认响应丢失');
    if (name === 'locate') throw new Error('模拟临时断网');
    return result;
  };
  const shot = store.createShot({ title: '恢复未记录地址', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const failed = await runSettled(store, run.id);
  assert.equal(failed.status, 'needs_review');
  assert.equal(failed.chatUrl, null);
  assert.equal(state.submitted.length, 1);
  executor.action = action;
  state.chats.set('unrelated', { ...state.submitted[0], id: 'unrelated', prompt: '另一个无关请求' });
  const origin = new URL(executor.baseUrl).origin;
  await executor.openChat(origin + '/c/unrelated');
  await executor.recoverRun(run.id);
  const wrongDeadline = Date.now() + 5000;
  while (executor.active && Date.now() < wrongDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(store.getRun(run.id).status, 'needs_review');
  assert.match(store.getRun(run.id).detail, /不属于这个任务/);
  assert.equal(store.getRun(run.id).resultAssetId, null);
  await executor.openChat(origin + '/c/fixture-1');
  await executor.recoverRun(run.id);
  const deadline = Date.now() + 15000;
  while (executor.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  const result = store.getRun(run.id);
  assert.equal(result.status, 'completed', result.detail);
  assert.match(result.chatUrl, /\/c\/fixture-1$/);
  assert.equal(state.submitted.length, 1);
});

test('人物大图：超过 4 MB 的附件按原字节上传，MCP 请求保持小于上限且只提交一次', { timeout: 30_000 }, async t => {
  const { executor, store, state, root } = await fixture(t, { extension: true, deferredFiles: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const buffers = await Promise.all(['#7e8c83', '#b8ac96'].map(background => sharp({
    create: { width: 1100, height: 1100, channels: 3, background },
  }).png({ compressionLevel: 0 }).toBuffer()));
  const names = ['已确认 空景.png', '人物 林晓.png'];
  const assets = await Promise.all(buffers.map((bytes, index) => importImage(store, {
    name: names[index], bytes, role: index ? 'identity' : 'scene_result',
  })));
  const shot = store.createShot({ title: '大附件人物入景', actorPrompt: '林晓站在小院门边' });
  const candidate = store.setScene(shot.id, { assetId: assets[0].id });
  store.approveScene(shot.id, candidate.sceneVersion);
  store.linkAsset(shot.id, assets[1].id, 'identity');
  let largestRequest = 0;
  const callTool = executor.client.callTool.bind(executor.client);
  executor.client.callTool = (...args) => {
    largestRequest = Math.max(largestRequest, Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:args[0]})));
    return callTool(...args);
  };
  assert.ok(buffers.reduce((sum, bytes) => sum + bytes.length, 0) > 4 * 1024 * 1024);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.ok(largestRequest < 4 * 1024 * 1024, `MCP 请求仍有 ${largestRequest} 字节`);
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.submitted[0].uploads, buffers.map((bytes, index) => ({
    name: names[index], type: 'image/png', size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })));
  assert.equal(store.getShot(shot.id).status, 'actor_candidate');
  assert.deepEqual(readdirSync(join(root, 'gpt-extension')).filter(name => /\.m?js$/.test(name)), []);
});

test('人物附件：准备失败后删除本地任务文件，不能误发到已有对话', { timeout: 30_000 }, async t => {
  const { executor, state, png, root } = await fixture(t, { extension: true });
  assert.equal((await extensionReady(executor)).ready, true);
  state.chats.set('existing', { id: 'existing', prompt: '原有对话' });
  await executor.openChat(new URL('/c/existing', executor.baseUrl).href);
  await assert.rejects(() => executor.action('prepare', {
    prompt: '不能提交到这里', attachments: [{ name: '人物.png', mime: 'image/png', base64: png.toString('base64') }],
  }), /已有消息/);
  assert.equal(state.submitted.length, 0);
  assert.deepEqual(readdirSync(join(root, 'gpt-extension')).filter(name => /\.m?js$/.test(name)), []);
});

test('人物附件：等待延迟出现的上传控件，不困在禁用的添加文件按钮', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, deferredFiles: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '已确认空景.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '附件控件晚加载', actorPrompt: '人物站在门边' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.submitted[0].files, ['已确认空景.png']);
});

for (const extension of [false, true]) {
  test(`上传前核对附件：${extension ? '扩展' : '网页'}输入框少挂参考图时不发送`, { timeout: 70_000 }, async t => {
    const { executor, store, state, png } = await fixture(t, { extension, shownAttachments: 2 });
    if (extension) assert.equal((await extensionReady(executor)).ready, true);
    else assert.equal((await executor.connect()).ready, true);
    const scene = await importImage(store, { name: '空景底图.png', bytes: png, role: 'scene_result' });
    const identity = await importImage(store, { name: '人物参考.png', bytes: png, role: 'identity' });
    const costume = await importImage(store, { name: '服装参考.png', bytes: png, role: 'costume' });
    const shot = store.createShot({ title: '附件必须齐全', actorPrompt: '林晓端茶走进茶室' });
    const candidate = store.setScene(shot.id, { assetId: scene.id });
    store.approveScene(shot.id, candidate.sceneVersion);
    store.linkAsset(shot.id, identity.id, 'identity');
    store.linkAsset(shot.id, costume.id, 'costume');
    const run = await executor.startRun(shot.id, 'actor');
    const result = await runSettled(store, run.id, 25_000);
    assert.equal(result.status, 'failed', result.detail || '');
    assert.match(result.detail, /附件数量或文件名不一致，未发送/);
    assert.match(result.detail, /应上传 3 个/);
    assert.match(result.detail, /输入框实际 2 个/);
    assert.match(result.detail, /服装参考\.png/);
    assert.equal(result.submittedAt, null);
    assert.equal(state.submitted.length, 0);
  });
}

test('人物上传避开“添加照片”菜单，并把重名文件改成不同文件名', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, photoMenu: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const costumePng = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#445566' } }).png().toBuffer();
  const scene = await importImage(store, { name: 'gpt-image.png', bytes: png, role: 'scene_result' });
  const costume = await importImage(store, { name: 'gpt-image.png', bytes: costumePng, role: 'costume' });
  const shot = store.createShot({ title: '重名附件走主上传控件', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  store.linkAsset(shot.id, costume.id, 'costume');
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.deepEqual(state.submitted[0].files, ['gpt-image.png', 'gpt-image-服装.png']);
  assert.equal(store.getAsset(costume.id).name, 'gpt-image.png');
});

test('新版网页同时有媒体和文件控件时，使用附加文件上传参考图再发送', { timeout: 40_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, genericFiles: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const reference = await importImage(store, { name: 'gpt-image.png', bytes: png, role: 'identity' });
  const shot = store.createShot({ title: '新版附件入口', actorPrompt: '同一人的三视图' });
  store.linkAsset(shot.id, reference.id, 'identity');
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.submitted[0].files, ['gpt-image.png']);
});

test('人物上传要等进度结束后才发送', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, slowUpload: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '空景底图.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '等上传结束', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.equal(state.submitted[0].stillUploading, false);
  assert.deepEqual(state.submitted[0].files, ['空景底图.png']);
});

test('上传前核对附件：网页把已用文件名显示成带序号时仍按原文件发送', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, renamedChips: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: 'gpt-image.png', bytes: png, role: 'scene_result' });
  const identity = await importImage(store, { name: 'douyin_hanfu_ref.png', bytes: png, role: 'identity' });
  const shot = store.createShot({ title: '序号文件名仍发送', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  store.linkAsset(shot.id, identity.id, 'identity');
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.deepEqual(state.submitted[0].files, ['gpt-image.png', 'douyin_hanfu_ref.png']);
  assert.equal(state.uploadEvents, 1);
});

test('上传前核对附件：网页把文件名加上时间戳或(1)后缀时仍按原文件发送', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, renamedChips: 'timestamp' });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: 'gpt-image.png', bytes: png, role: 'scene_result' });
  const composition = await importImage(store, { name: '抖音S6构图参考.jpg', bytes: png, role: 'identity' });
  const shot = store.createShot({ title: '时间戳文件名仍发送', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  store.linkAsset(shot.id, composition.id, 'identity');
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.deepEqual(state.submitted[0].files, ['gpt-image.png', '抖音S6构图参考.jpg']);
  assert.equal(state.uploadEvents, 1);
});

test('上传前核对附件：括号后缀不能把另一个文件名认成原文件', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, renamedChips: 'stem' });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: 'gpt-image.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '主体不同不发送', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'failed', result.detail || '');
  assert.match(result.detail, /附件数量或文件名不一致，未发送/);
  assert.match(result.detail, /gpt-image-other\(1\)\.png/);
  assert.equal(result.submittedAt, null);
  assert.equal(state.submitted.length, 0);
  assert.equal(state.uploadEvents, 1);
});

test('新对话第一次没挂上附件时，同一对话里再挂一次后才发送', { timeout: 40_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, dropUploads: 1 });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '已确认空景.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '第一次上传被清掉', actorPrompt: '人物站在门边' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 30_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.submitted[0].files, ['已确认空景.png']);
  assert.equal(state.uploadEvents, 2);
});

test('同一对话重挂一次仍然没有附件时不发送', { timeout: 40_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, dropUploads: 2 });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '已确认空景.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '两次都没挂上', actorPrompt: '人物站在门边' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 30_000);
  assert.equal(result.status, 'failed', result.detail || '');
  assert.match(result.detail, /输入框实际 0 个/);
  assert.equal(result.submittedAt, null);
  assert.equal(state.submitted.length, 0);
  assert.equal(state.uploadEvents, 2);
});

test('上传前核对附件：输入框按文件名挂上人物参考后才发送', { timeout: 45_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, attachmentStyle: 'group' });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '空景底图.png', bytes: png, role: 'scene_result' });
  const identity = await importImage(store, { name: '人物参考.png', bytes: png, role: 'identity' });
  const shot = store.createShot({ title: '人物参考已挂上', actorPrompt: '林晓端茶走进茶室' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  store.linkAsset(shot.id, identity.id, 'identity');
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25_000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.deepEqual(state.submitted[0].files, ['空景底图.png', '人物参考.png']);
});

test('人物发送：按钮持续动画时核对输入并只点击一次', { timeout: 40_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, movingSend: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const scene = await importImage(store, { name: '已确认空景.png', bytes: png, role: 'scene_result' });
  const shot = store.createShot({ title: '不等待动画帧', actorPrompt: '人物站在门边' });
  const candidate = store.setScene(shot.id, { assetId: scene.id });
  store.approveScene(shot.id, candidate.sceneVersion);
  const run = await executor.startRun(shot.id, 'actor');
  const result = await runSettled(store, run.id, 25000);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.submitted[0].files, ['已确认空景.png']);
});

test('扩展取图：停止生成前不收预览图，备用取图保留来源并导出', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, fallback: true });
  assert.equal((await extensionReady(executor)).ready, true);
  state.generating = true;
  const shot = store.createShot({ title: '等待完整生成', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const deadline = Date.now() + 5000;
  while (!store.getRun(run.id).chatUrl && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 30));
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(store.getRun(run.id).status, 'running', '可见停止生成按钮时不得提前登记图片');
  await executor.call('browser_run_code_unsafe', { code: 'async page => { await page.locator("[data-testid=stop-button]").evaluate(element => element.remove()); return true; }' });
  const completed = await runSettled(store, run.id);
  assert.equal(completed.status, 'completed', completed.detail || '');
  const image = store.getAsset(completed.resultAssetId);
  assert.equal(image.width, 512);
  assert.equal(image.provenance.retrieval, 'displayed-image');
  assert.equal(image.provenance.originalVerified, false);
  const zip = await JSZip.loadAsync(await exportShot(store, shot.id));
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
  assert.equal(manifest.scene.provenance.retrieval, 'displayed-image');
  assert.equal(manifest.scene.provenance.originalVerified, false);
});

test('直接首尾成图经确认后只发送两次成图请求，分别下载保存，不依赖白膜或空景', { timeout: 60000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, fallback: true, roleHeaders: true });
  state.viewerDownload = true; state.blobDownload = true;
  state.downloadBytes = await sharp(png).resize(768).png().toBuffer();
  assert.equal((await extensionReady(executor)).ready, true);
  let shot = store.createShot({ title: '直接首尾帧', scenePrompt: '窗边茶室', actorPrompt: '同一个人端着茶杯' });
  shot = store.updateShot(shot.id, { videoMode: 'endpoints' });
  const identity = await importImage(store, { name: 'identity.png', bytes: png, role: 'identity' });
  store.linkAsset(shot.id, identity.id, 'identity');
  const { ShotSequence } = await import('../server/sequence.mjs');
  const runner = new ShotSequence({ store, executor,
    videoBridge: { listJobs: () => [], status: () => assert.fail('确认成图不应自动提交视频') },
    sceneBridge: { captureSequence: () => assert.fail('不应使用白膜') },
  });
  const prepared = await runner.begin(shot.id, { description: '开始端茶杯，结束放下茶杯' });
  assert.equal(state.submitted.length, 0);
  runner.approve(shot.id, { sequenceId: prepared.id, kind: 'references', useWhitebox: false, generateScene: false,
    whiteboxRevision: null, referenceIds: [identity.id] });
  try { await runner.advance(shot.id); } finally { runner.close(); }
  const result = store.getSequence(shot.id);
  assert.ok(result.actor.first, result.error);
  assert.ok(result.actor.last, result.error);
  assert.equal(result.scene.first, null);
  assert.equal(result.scene.last, null);
  assert.equal(store.getWhitebox(shot.id), null);
  assert.equal(state.submitted.length, 2);
  assert.deepEqual(state.submitted.map(chat => chat.files.length), [1, 2]);
  for (const slot of ['first', 'last']) {
    const asset = store.getAsset(result.actor[slot]);
    assert.equal(asset.provenance.originalVerified, true);
    assert.equal(asset.provenance.retrieval, 'download');
    assert.equal(asset.width, 768);
  }
  assert.equal(runner.view(shot.id).stage, 'await_actor');
});

async function startStrictScene(executor, store, shot, png) {
  const folder = join(store.root, 'whiteboxes', shot.id);
  mkdirSync(folder, { recursive: true });
  const blendPath = join(folder, 'fixture.blend');
  const glbPath = join(folder, 'fixture.glb');
  writeFileSync(blendPath, 'fixture blend');
  writeFileSync(glbPath, 'fixture GLB');
  const whitebox = store.saveWhitebox(shot.id, {
    expectedRevision: 0, blendPath, glbPath, signature: 'a'.repeat(64), snapshot: { objects: [] },
  });
  const reference = await importImage(store, { name: '白模参考.png', bytes: png });
  const frames = ['first', 'middle', 'last'].map((slot, index) => ({
    slot, frame: index * 60 + 1, cameraAssetId: reference.id, topAssetId: reference.id,
  }));
  const sequence = store.createSequence(shot.id, {
    expectedVersion: store.getShot(shot.id).sceneVersion,
    description: '无人茶室，向右横移', useWhitebox: true, generateScene: true,
    plan: { scenePrompt: shot.scenePrompt, actorPrompt: '女主端茶', motionPrompt: '向右横移' },
    bundle: { whiteboxRevision: whitebox.revision, frames, storyboardAssetId: reference.id, motionText: '右移 1 米' },
  });
  store.approveSequenceReferences(shot.id, sequence.id, { useWhitebox: true, generateScene: true,
    whiteboxRevision: whitebox.revision, referenceIds: sequence.references.map(ref => ref.id) });
  return executor.startRun(shot.id, 'scene', { sequenceId: sequence.id, slot: 'first' });
}

test('严格原图：网页显示图只作预览，从同一对话恢复下载', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, fallback: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '等待 GPT 原图', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const waiting = await runSettled(store, run.id);
  assert.equal(waiting.status, 'needs_review', waiting.detail || '');
  assert.match(waiting.chatUrl, /\/c\/fixture-1$/);
  assert.equal(waiting.resultAssetId, null);
  assert.equal(store.getSequence(shot.id).scene.first, null);
  const preview = store.getAsset(waiting.previewAssetId);
  assert.equal(preview.width, 512);
  assert.equal(preview.provenance.retrieval, 'displayed-image');
  assert.equal(preview.provenance.originalVerified, false);
  assert.deepEqual(state.downloadedChats, []);

  state.chats.get('fixture-1').viewerDownload = true;
  state.downloadBytes = await sharp(png).resize(768).png().toBuffer();
  const recoveries = await Promise.allSettled([
    executor.recoverRun(run.id),
    executor.recoverRun(run.id),
  ]);
  assert.deepEqual(recoveries.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const deadline = Date.now() + 15_000;
  while (executor.active && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 50));
  const recovered = store.getRun(run.id);
  assert.equal(recovered.status, 'completed', recovered.detail || '');
  assert.equal(recovered.chatUrl, waiting.chatUrl);
  const original = store.getAsset(recovered.resultAssetId);
  assert.equal(original.width, 768);
  assert.equal(original.provenance.retrieval, 'download');
  assert.equal(original.provenance.originalVerified, true);
  assert.equal(store.getSequence(shot.id).scene.first, original.id);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
  assert.equal(state.submitted.length, 1);
});

test('严格原图：后台标签里已经挂上的图库仍会激活一次再下载原图', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, fallback: true, roleHeaders: true });
  state.hiddenGallery = true;
  state.collapsedWithImage = true;
  state.viewerDownload = true;
  executor.resultTimeoutMs = 10_000;
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '后台图库已有图', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const completed = await runSettled(store, run.id);
  assert.equal(completed.status, 'completed', completed.detail || '');
  assert.equal(store.getAsset(completed.resultAssetId).provenance.originalVerified, true);
  assert.equal(state.galleryActivations, 1);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
  assert.equal(state.submitted.length, 1);
});

test('严格原图：已完成的隐藏图库只激活一次，等待同一对话加载原图', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, fallback: true, roleHeaders: true });
  state.hiddenGallery = true;
  state.viewerDownload = true;
  executor.resultTimeoutMs = 10_000;
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '后台图库晚挂载', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const completed = await runSettled(store, run.id);
  assert.equal(completed.status, 'completed', completed.detail || '');
  assert.equal(store.getAsset(completed.resultAssetId).provenance.originalVerified, true);
  assert.equal(state.galleryActivations, 1);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
  assert.equal(state.submitted.length, 1);
});

for (const movingImage of [false, true]) {
test(`严格原图：官方下载按钮未发出浏览器事件时接收命名 Blob${movingImage ? '，图片动画不阻塞下载' : ''}`, { timeout: 35_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true, fallback: true, roleHeaders: true });
  state.viewerDownload = true;
  state.blobDownload = true;
  state.movingImage = movingImage;
  state.downloadBytes = await sharp(png).resize(768).png().toBuffer();
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '浏览器扩展 Blob 下载', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const completed = await runSettled(store, run.id, 25_000);
  assert.equal(completed.status, 'completed', completed.detail || '');
  const original = store.getAsset(completed.resultAssetId);
  assert.equal(original.name, 'fixture-original.png');
  assert.equal(original.width, 768);
  assert.equal(original.provenance.retrieval, 'download');
  assert.equal(original.provenance.originalVerified, true);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
  assert.equal(state.submitted.length, 1);
  const restored = await executor.call('browser_run_code_unsafe', { code: `async page => page.evaluate(() =>
    URL.createObjectURL === nativeDownloadMethods[0] && HTMLAnchorElement.prototype.click === nativeDownloadMethods[1])` });
  assert.match(restored, /### Result\ntrue(?:\n|$)/);
});
}

test('严格原图：同一对话多出用户轮次时停止取图', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t, { extension: true });
  state.secondUser = true;
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '只处理本轮请求', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const stopped = await runSettled(store, run.id);
  assert.equal(stopped.status, 'needs_review', stopped.detail || '');
  assert.equal(stopped.resultAssetId, null);
  assert.deepEqual(state.downloadedChats, []);
  assert.equal(state.submitted.length, 1);
});

test('严格原图：独立浏览器下载按原文件登记', { timeout: 30_000 }, async t => {
  const { executor, store, state, png } = await fixture(t);
  assert.equal((await executor.connect()).ready, true);
  const shot = store.createShot({ title: '独立浏览器下载', scenePrompt: '无人茶室' });
  const run = await startStrictScene(executor, store, shot, png);
  const completed = await runSettled(store, run.id);
  assert.equal(completed.status, 'completed', completed.detail || '');
  const asset = store.getAsset(completed.resultAssetId);
  assert.equal(asset.provenance.retrieval, 'download');
  assert.equal(asset.provenance.originalVerified, true);
  assert.equal(store.getSequence(shot.id).scene.first, asset.id);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
});

test('扩展取图：备用路径点击图片后切到其他对话时停止收图', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, fallback: true });
  assert.equal((await extensionReady(executor)).ready, true);
  state.switchOnClick = true;
  const shot = store.createShot({ title: '不跨对话收图', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'needs_review', result.detail || '');
  assert.match(result.detail, /原对话|页面/);
  assert.equal(store.getShot(shot.id).sceneAssetId, null);
});

test('扩展取图：多轮回复只下载最新回复的图片', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, oldReply: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '不下载旧回复', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
});

test('扩展取图：下载期间离开原对话时不能登记图片', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true });
  assert.equal((await extensionReady(executor)).ready, true);
  state.switchOnDownload = true;
  const shot = store.createShot({ title: '下载后核对原对话', scenePrompt: '无人天台' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'needs_review', result.detail || '');
  assert.equal(store.getShot(shot.id).sceneAssetId, null);
});

for (const [placement, label] of [['before-user', '旧回复图'], ['user', '用户参考图'], ['outside-role', '消息容器外的新成图']]) {
  test(`扩展取图：主区域备用路径正确区分${label}`, { timeout: 30_000 }, async t => {
    const { executor, state, root } = await fixture(t, { extension: true, fallback: true });
    assert.equal((await extensionReady(executor)).ready, true);
    state.chats.set('source-check', { id: 'source-check', prompt: '本轮空景', imagePlacement: placement });
    const chatUrl = new URL('/c/source-check', executor.baseUrl).href;
    await executor.openChat(chatUrl);
    await executor.call('browser_run_code_unsafe', { code: 'async page => { await page.waitForFunction(() => [...document.querySelectorAll("main img")].some(img => img.complete && img.naturalWidth >= 256)); return true; }' });
    const result = await executor.action('poll', { chatUrl, output: join(root, 'source-check.png') });
    assert.equal(result.state, placement === 'outside-role' ? 'bytes' : 'pending');
  });
}

for (const [placement, label] of [['before-user', '旧回复图'], ['user', '用户参考图'], ['outside-role', '本轮成图']]) {
  test(`新版角色标题：正确区分${label}`, { timeout: 30_000 }, async t => {
    const { executor, state, root } = await fixture(t, { extension: true, fallback: true, roleHeaders: true });
    assert.equal((await extensionReady(executor)).ready, true);
    state.chats.set('role-headers', { id: 'role-headers', prompt: '本轮空景', imagePlacement: placement });
    const chatUrl = new URL('/c/role-headers', executor.baseUrl).href;
    await executor.openChat(chatUrl);
    await executor.call('browser_run_code_unsafe', { code: 'async page => { await page.waitForFunction(() => [...document.querySelectorAll("main img")].some(img => img.complete && img.naturalWidth >= 256)); return true; }' });
    const result = await executor.action('poll', { chatUrl, output: join(root, 'role-headers.png') });
    assert.equal(result.state, placement === 'outside-role' ? 'bytes' : 'pending');
  });
}

for (const fallback of [false, true]) {
  test(`共享整轮容器：不下载用户参考图，${fallback ? '备用取图' : '下载'}只收本轮回复`, { timeout: 30_000 }, async t => {
    const { executor, state, root } = await fixture(t, { extension: true, roleHeaders: true, fallback });
    assert.equal((await extensionReady(executor)).ready, true);
    state.chats.set('shared-turn', { id: 'shared-turn', prompt: '本轮空景', userDownload: true });
    const chatUrl = new URL('/c/shared-turn', executor.baseUrl).href;
    await executor.openChat(chatUrl);
    await executor.call('browser_run_code_unsafe', { code: 'async page => { await page.waitForFunction(() => [...document.querySelectorAll("main img")].some(img => img.complete)); return true; }' });
    const result = await executor.action('poll', { chatUrl, output: join(root, 'shared-turn.png') });
    assert.equal(result.state, fallback ? 'bytes' : 'downloaded');
    assert.deepEqual(state.downloadedChats, fallback ? [] : ['shared-turn']);
    assert.equal(state.submitted.length, 0);
  });
}

test('新版角色标题：下载本轮图片并回填候选，不需要再次提交', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, roleHeaders: true, oldReply: true });
  assert.equal((await extensionReady(executor)).ready, true);
  const shot = store.createShot({ title: '新版角色标题', scenePrompt: '无人小院' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.deepEqual(state.downloadedChats, ['fixture-1']);
  assert.equal(store.getShot(shot.id).approvedSceneVersion, null);
  await assert.rejects(() => executor.action('prepare', { prompt: '不能发进已有对话', attachments: [] }), /已有消息/);
});

test('生成图在回复标题前时取回本轮图片，下载无响应时保留显示图来源', { timeout: 45_000 }, async t => {
  const { executor, state, root, png } = await fixture(t, { extension: true, roleHeaders: true, fallback: true });
  assert.equal((await extensionReady(executor)).ready, true);
  state.chats.set('gallery-before-reply', { id: 'gallery-before-reply', prompt: '本轮茶室空景', userDownload: true });
  const chatUrl = new URL('/c/gallery-before-reply', executor.baseUrl).href;
  await executor.openChat(chatUrl);
  await executor.call('browser_run_code_unsafe', { code: `async page => {
    await page.waitForFunction(() => document.querySelector('main img')?.complete && document.querySelector('main img')?.currentSrc.startsWith('blob:'));
    return page.evaluate(() => {
      const user = document.querySelector('main [data-conversation-role="user"]').parentElement;
      const assistant = document.querySelector('main [data-conversation-role="assistant"]').parentElement;
      const image = assistant.querySelector('img');
      image.alt = '已生成图像 1';
      user.append(image.cloneNode());
      const gallery = document.createElement('div'); gallery.dataset.testid = 'generated-image-gallery';
      const preview = document.createElement('button'); preview.dataset.testid = 'generated-image-preview';
      preview.append(image); gallery.append(preview); assistant.before(gallery);
      const download = document.createElement('button'); download.textContent = 'Download';
      assistant.append(download);
      return true;
    });
  }` });
  const output = join(root, 'gallery-before-reply.png');
  const result = await executor.action('poll', { chatUrl, output });
  assert.equal(result.state, 'bytes');
  assert.equal(result.retrieval, 'displayed-image');
  assert.equal(result.originalVerified, false);
  assert.deepEqual(Buffer.from(result.base64, 'base64'), png);
  assert.deepEqual(state.downloadedChats, []);
  await t.test('生成图已加载但布局为零时仍能取回', async () => {
    await executor.call('browser_run_code_unsafe', { code: `async page => {
      const image = page.locator('[data-testid="generated-image-preview"] img');
      await image.evaluate(element => {
        element.style.width = '0px';
        element.style.height = '0px';
      });
      if (await image.isVisible()) throw new Error('测试图片仍有布局尺寸');
      return true;
    }` });
    const collapsed = await executor.action('poll', { chatUrl, output });
    assert.equal(collapsed.state, 'bytes');
    assert.equal(collapsed.retrieval, 'displayed-image');
    assert.equal(collapsed.originalVerified, false);
    assert.deepEqual(Buffer.from(collapsed.base64, 'base64'), png);
  });
  await executor.call('browser_run_code_unsafe', { code: `async page => page.evaluate(() => {
    document.querySelector('[data-testid="generated-image-gallery"]').remove();
    return true;
  })` });
  assert.equal((await executor.action('poll', { chatUrl, output })).state, 'pending');
  assert.equal(state.submitted.length, 0);
});

for (const composerMode of ['prosemirror', 'textarea']) {
  test(`提示词填写：${composerMode} 真正写入多行中文，启用发送后只提交一次`, { timeout: 30_000 }, async t => {
    const { executor, store, state } = await fixture(t, { extension: true, composerMode });
    assert.equal((await extensionReady(executor)).ready, true);
    const shot = store.createShot({ title: '输入框验证', scenePrompt: '雨后乡村小院\n清晨自然光，画面无人' });
    const run = await executor.startRun(shot.id, 'scene');
    const result = await runSettled(store, run.id);
    assert.equal(result.status, 'completed', result.detail || '');
    assert.equal(state.submitted.length, 1);
    assert.match(state.submitted[0].prompt.replace(/\s+/g, ' '), /雨后乡村小院 清晨自然光，画面无人/);
    assert.doesNotMatch(state.submitted[0].prompt, /原有草稿/);
  });
}

for (const [composerMode, error] of [['reject', /填写提示词失败/], ['disabled', /发送按钮.*未启用/]]) {
  test(`提示词填写：${composerMode} 明确报错且不提交`, { timeout: 30_000 }, async t => {
    const { executor, store, state } = await fixture(t, { extension: true, composerMode });
    assert.equal((await extensionReady(executor)).ready, true);
    const shot = store.createShot({ title: '输入失败停止', scenePrompt: '无人小院' });
    const run = await executor.startRun(shot.id, 'scene');
    const result = await runSettled(store, run.id);
    assert.equal(result.status, 'failed', result.detail || '');
    assert.match(result.detail, error);
    assert.equal(result.submittedAt, null);
    assert.equal(state.submitted.length, 0);
    assert.equal(store.listRuns().length, 1);
  });
}

test('扩展 MCP fixture：识别新版中文聊天输入框并忽略隐藏旧输入框', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, modern: true });
  const status = await extensionReady(executor);
  assert.equal(status.ready, true, status.detail);
  const shot = store.createShot({ title: '新版输入框', scenePrompt: '雨后天台空景，自然光' });
  const run = await executor.startRun(shot.id, 'scene');
  const result = await runSettled(store, run.id);
  assert.equal(result.status, 'completed', result.detail || '');
  assert.equal(state.submitted.length, 1);
  assert.match(state.submitted[0].prompt, /雨后天台空景/);
});

test('扩展 MCP fixture：新版页面仍显示登录按钮时不能领取任务', { timeout: 30_000 }, async t => {
  const { executor, store, state } = await fixture(t, { extension: true, modern: true, guest: true });
  assert.equal((await extensionReady(executor)).ready, false);
  const shot = store.createShot({ title: '新版登录关卡', scenePrompt: '无人天台' });
  await assert.rejects(() => executor.startRun(shot.id, 'scene'), /登录|验证|聊天/);
  assert.equal(store.listRuns().length, 0);
  assert.equal(state.submitted.length, 0);
});

test(
  '扩展 MCP fixture：选到空白页后在同一标签页打开 GPT，不新开标签页',
  { timeout: 30_000 },
  async (t) => {
    const { executor } = await fixture(t, {
      extension: true,
      initialPageUrl: 'about:blank',
    });
    const status = await extensionReady(executor);
    assert.equal(status.ready, true, status.detail);
    const tabs = await executor.call('browser_tabs', { action: 'list' });
    assert.doesNotMatch(tabs, /about:blank/);
    assert.match(tabs, /ChatGPT fixture/);
    assert.equal(tabs.match(/^- \d+:/gm).length, 1);
  },
);

test(
  '扩展 MCP fixture：接入已有页面、上传和下载，并保留用户确认关卡',
  { timeout: 30_000 },
  async (t) => {
    const { executor, store, png, state } = await fixture(t, {
      extension: true,
    });
    assert.equal((await extensionReady(executor)).ready, true);
    const shot = store.createShot({
      title: '扩展连接',
      scenePrompt: '自然光无人天台',
    });
    const image = await importImage(store, {
      name: '参考图.png',
      bytes: png,
      role: 'composition',
    });
    store.linkAsset(shot.id, image.id, 'composition');
    await assert.rejects(() => executor.startRun(shot.id, 'actor'), /空景/);
    const run = await executor.startRun(shot.id, 'scene');
    const result = await runSettled(store, run.id);
    assert.equal(result.status, 'completed', result.detail || '');
    assert.equal(state.submitted.length, 1);
    assert.deepEqual(state.submitted[0].files, ['参考图.png']);
    assert.equal(store.getShot(shot.id).approvedSceneVersion, null);
    assert.equal(store.getAsset(result.resultAssetId).width, 9);
    assert.match(result.chatUrl, /\/c\/fixture-1/);
  },
);

test(
  '扩展 MCP fixture：下载中断后只核对原对话，不重复发送',
  { timeout: 30_000 },
  async (t) => {
    const { executor, store, state } = await fixture(t, { extension: true });
    assert.equal((await extensionReady(executor)).ready, true);
    state.badDownload = true;
    const shot = store.createShot({
      title: '扩展恢复',
      scenePrompt: '无人天台',
    });
    const run = await executor.startRun(shot.id, 'scene');
    const interrupted = await runSettled(store, run.id);
    assert.equal(interrupted.status, 'needs_review', interrupted.detail || '');
    assert.match(interrupted.chatUrl, /\/c\/fixture-1/);
    state.badDownload = false;
    await executor.recoverRun(run.id);
    const deadline = Date.now() + 15_000;
    while (
      store.getRun(run.id).status === 'needs_review' &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      store.getRun(run.id).status,
      'completed',
      store.getRun(run.id).detail || '',
    );
    assert.equal(state.submitted.length, 1);
  },
);

test(
  '扩展 MCP fixture：重复连接请求只创建一条连接',
  { timeout: 30_000 },
  async (t) => {
    const { executor, state } = await fixture(t, { extension: true });
    await Promise.all([executor.connect(), executor.connect()]);
    assert.equal((await extensionReady(executor)).ready, true);
    assert.equal(state.mcpServers, 1);
  },
);

test(
  '扩展 MCP fixture：提交前切到其他同站对话时停止发送',
  { timeout: 30_000 },
  async (t) => {
    const { executor, store, state } = await fixture(t, { extension: true });
    assert.equal((await extensionReady(executor)).ready, true);
    state.chats.set('old', { id: 'old', prompt: '原有对话' });
    const action = executor.action.bind(executor);
    executor.action = async (...args) => {
      const result = await action(...args);
      if (args[0] === 'prepare')
        await executor.openChat(new URL('/c/old', executor.baseUrl).href);
      return result;
    };
    const shot = store.createShot({
      title: '禁止误发',
      scenePrompt: '无人天台',
    });
    const run = await executor.startRun(shot.id, 'scene');
    const result = await runSettled(store, run.id);
    assert.equal(result.status, 'needs_review');
    assert.match(result.detail, /页面已改变|提示词已改变|已有消息/);
    assert.equal(state.submitted.length, 0);
    assert.equal(store.getShot(shot.id).sceneAssetId, null);
  },
);

test(
  '扩展 MCP 子进程：断开时退出代理进程，不遗留浏览器控制连接',
  { timeout: 20_000 },
  async (t) => {
    const { GptExtensionExecutor } = await import(
      '../server/gpt-extension.mjs'
    );
    const root = mkdtempSync(join(tmpdir(), '扩展连接生命周期-'));
    const store = createStore({ root });
    const executor = new GptExtensionExecutor({ store });
    t.after(async () => {
      await executor.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    await executor.initialize();
    const pid = executor.proxyPid;
    assert.ok(pid > 0, '生产连接使用独立 MCP 代理进程');
    assert.equal(
      (await executor.client.listTools()).tools.some(
        (tool) => tool.name === 'browser_run_code_unsafe',
      ),
      true,
    );
    await executor.close();
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  },
);

test(
  '扩展 MCP 子进程：服务重启后复用同一代理进程，无需重新允许连接',
  { timeout: 20_000 },
  async (t) => {
    const { GptExtensionExecutor } = await import(
      '../server/gpt-extension.mjs'
    );
    const root = mkdtempSync(join(tmpdir(), '扩展连接重启-'));
    const store = createStore({ root });
    const first = new GptExtensionExecutor({ store });
    const second = new GptExtensionExecutor({ store });
    t.after(async () => {
      await second.close();
      await first.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    });
    await first.initialize();
    const pid = first.proxyPid;
    await first.close({ keepProxy: true });
    process.kill(pid, 0);
    await second.initialize();
    assert.equal(second.proxyPid, pid);
    assert.ok((await second.client.listTools()).tools.length > 0);
    await second.close();
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  },
);

async function runSettled(store, id, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const run = store.getRun(id);
    if (run.status !== 'running') return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Task ${id} did not settle: ${JSON.stringify(store.getRun(id))}`);
}

test(
  '网页执行器 fixture：未登录时不能领取生图任务',
  { timeout: 30000 },
  async (t) => {
    const { store, executor, state } = await fixture(t, { guest: true });
    const shot = store.createShot({
      title: '登录关卡',
      scenePrompt: '自然光天台空景',
    });
    const status = await executor.connect();
    assert.equal(status.ready, false);
    assert.equal(status.state, 'login_required');
    await assert.rejects(
      async () => executor.startRun(shot.id, 'scene'),
      /登录|连接|浏览器|GPT/,
    );
    assert.equal(store.listRuns().length, 0);
    assert.equal(state.submitted.length, 0);
  },
);

test(
  '网页执行器 fixture：上传绑定图、单次提交、下载真实图片并等待用户确认',
  { timeout: 30000 },
  async (t) => {
    const { store, executor, state, png } = await fixture(t);
    const shot = store.createShot({
      title: '空景网页测试',
      scenePrompt: '自然光天台空景',
      actorPrompt: '林晓自然站立',
    });
    const reference = await importImage(store, {
      name: '构图参考.png',
      bytes: png,
      role: 'composition',
    });
    store.linkAsset(shot.id, reference.id, 'composition');
    assert.equal((await executor.connect()).ready, true);
    await assert.rejects(
      async () => executor.startRun(shot.id, 'actor'),
      /空景/,
    );
    store.setMaxConcurrentRuns(1);
    const run = await executor.startRun(shot.id, 'scene');
    const another = store.createShot({
      title: '不能并发发送',
      scenePrompt: '另一个空景',
    });
    await assert.rejects(
      async () => executor.startRun(another.id, 'scene'),
      /任务|运行|执行/,
    );
    const completed = await runSettled(store, run.id);
    assert.equal(completed.status, 'completed', completed.detail || '');
    assert.equal(state.submitted.length, 1);
    assert.deepEqual(state.submitted[0].files, ['构图参考.png']);
    assert.match(state.submitted[0].prompt, /自然光天台空景/);
    assert.match(completed.chatUrl, /\/c\/fixture-1/);
    const actualShot = store.getShot(shot.id);
    assert.equal(actualShot.status, 'scene_candidate');
    assert.equal(actualShot.approvedSceneVersion, null);
    const image = store.getAsset(actualShot.sceneAssetId);
    assert.equal(image.width, 9);
    assert.equal(image.height, 16);
    assert.equal(image.provenance.runId, run.id);
    assert.equal(image.provenance.source, 'chatgpt-browser');
  },
);

test(
  '网页执行器 fixture：提交后下载失败保持待核对，恢复只下载原结果',
  { timeout: 30000 },
  async (t) => {
    const { store, executor, state } = await fixture(t);
    const shot = store.createShot({
      title: '断线恢复网页测试',
      scenePrompt: '真实摄影的无人天台',
    });
    state.badDownload = true;
    assert.equal((await executor.connect()).ready, true);
    const run = await executor.startRun(shot.id, 'scene');
    const interrupted = await runSettled(store, run.id);
    assert.equal(interrupted.status, 'needs_review', interrupted.detail || '');
    assert.ok(interrupted.submittedAt);
    assert.match(interrupted.chatUrl, /\/c\/fixture-1/);
    assert.equal(state.submitted.length, 1);
    await assert.rejects(
      async () => executor.startRun(shot.id, 'scene'),
      /任务|核对|运行/,
    );
    state.badDownload = false;
    await executor.recoverRun(run.id);
    const deadline = Date.now() + 15000;
    while (
      store.getRun(run.id).status === 'needs_review' &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 50));
    const completed = store.getRun(run.id);
    assert.equal(completed.status, 'completed', completed.detail || '');
    assert.equal(state.submitted.length, 1, '恢复已有任务不得再次点击发送');
    assert.equal(store.listRuns().length, 1);
    assert.equal(store.getShot(shot.id).status, 'scene_candidate');
  },
);

test(
  '网页执行器 fixture：跳到其他网站后停止，不能把其他网站的图片登记为 GPT 成图',
  { timeout: 30000 },
  async (t) => {
    const { store, executor, state, png } = await fixture(t);
    let foreignDownloads = 0;
    const foreign = createServer((req, res) => {
      if (req.url.startsWith('/download.png')) {
        foreignDownloads++;
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Disposition': 'attachment; filename="foreign.png"',
        });
        return res.end(png);
      }
      if (req.url === '/image.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(png);
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        chatPage({
          chat: { id: 'foreign', prompt: 'Unrelated website content' },
        }),
      );
    });
    foreign.listen(0, '127.0.0.1');
    await once(foreign, 'listening');
    t.after(async () => {
      await new Promise((resolve) => foreign.close(resolve));
    });
    state.pending = true;
    const shot = store.createShot({
      title: '网页来源隔离',
      scenePrompt: '无人天台',
    });
    assert.equal((await executor.connect()).ready, true);
    const run = await executor.startRun(shot.id, 'scene');
    const deadline = Date.now() + 5000;
    while (!store.getRun(run.id).chatUrl && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.match(store.getRun(run.id).chatUrl, /\/c\/fixture-1/);
    await executor.page.goto(`http://127.0.0.1:${foreign.address().port}/`, {
      waitUntil: 'domcontentloaded',
    });
    const stopped = await runSettled(store, run.id);
    assert.equal(stopped.status, 'needs_review', stopped.detail || '');
    assert.equal(foreignDownloads, 0);
    assert.equal(store.getShot(shot.id).sceneAssetId, null);
    assert.equal(state.submitted.length, 1);
  },
);

test(
  '网页执行器 fixture：Google 拒绝自动化登录时保持不可执行并说明原因',
  { timeout: 30000 },
  async (t) => {
    const { executor, store } = await fixture(t);
    await executor.connect();
    await executor.context.route('https://accounts.google.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<h1>Could not sign you in</h1><p>This browser or app may not be secure</p>',
      }),
    );
    await executor.page.goto('https://accounts.google.com/fixture-login');
    const status = await executor.status();
    assert.equal(status.ready, false);
    assert.equal(status.state, 'unsupported_login');
    assert.match(status.detail, /Google/);
    assert.equal(store.listRuns().length, 0);
  },
);
