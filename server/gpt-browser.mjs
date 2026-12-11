import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { importImage } from './assets.mjs';
import { buildImageTask } from './prompts.mjs';

async function verifyComposerAttachments(page, attachments) {
  if (!attachments.length) return;
  const form = editor(page).locator('xpath=ancestor::form[1]');
  await assertComposerAttachments(
    (await form.count()) ? form.first() : page.locator('form').first(),
    attachments.map((asset) => asset.name),
  );
}

const loginName = /^(log in|sign in|登录|登入)$/i;
const downloadName = /download|下载|save image|保存图片/i;
const editor = (page) =>
  page.locator('#prompt-textarea, textarea[data-id="root"]').first();
const sendButton = (page) =>
  page
    .locator(
      '[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="发送提示"]',
    )
    .first();

// Runs inside the browser for both executors.
export function matchesRunUserTurn({ chatUrl, marker }) {
  if (location.origin + location.pathname !== chatUrl) return false;
  const userSelector = '[data-message-author-role="user"], [data-turn="user"]';
  const messages = [...document.querySelectorAll('main [data-message-author-role="user"], main [data-turn="user"]')]
    .filter((element) => !element.parentElement.closest(userSelector));
  const headings = [...document.querySelectorAll('main [data-conversation-role]')];
  const users = headings.filter((heading) => heading.getAttribute('data-conversation-role') === 'user');
  if (messages.length > 1 || users.length > 1) return false;

  const includesMarker = (text) => {
    const offset = text.indexOf(marker);
    return offset >= 0 && !/[a-f0-9-]/i.test(text.charAt(offset + marker.length));
  };
  if (messages.length) {
    const message = messages[0];
    const user = users[0];
    if (user && !message.contains(user) && !user.contains(message) &&
      !message.closest('[data-talvt-turn-state]')?.contains(user)) return false;
    return includesMarker(message.textContent);
  }
  if (!users.length) return false;

  const user = users[0];
  const turn = user.closest('[data-talvt-turn-state]') || user.parentElement;
  const nextHeading = headings[headings.indexOf(user) + 1];
  const text = document.createRange();
  text.selectNodeContents(turn);
  text.setStartAfter(user);
  if (nextHeading && turn.contains(nextHeading)) text.setEndBefore(nextHeading);
  return includesMarker(text.toString());
}

export async function composerFileInput(page) {
  const menuOnlyFileLabel = /^(添加照片|add photos?|拍照|take photo|camera)$/i;
  const generalFileLabel = /^(附加文件|添加文件|attach files?|add files?)$/i;
  const primaryFileLabel = /^(附加照片或视频|add photos and files|attach photos and files|attach photos or videos)$/i;
  const describe = async () => {
    const inputs = page.locator('input[type="file"]');
    const count = await inputs.count();
    const described = [];
    for (let index = 0; index < count; index += 1) {
      const input = inputs.nth(index);
      described.push({
        index,
        aria: (await input.getAttribute('aria-label')) || '',
        accept: (await input.getAttribute('accept')) || '',
        multiple: await input.evaluate((element) => element.multiple),
      });
    }
    return { inputs, described };
  };
  const choose = ({ inputs, described }) => {
    const hit = described.find((item) => item.multiple && generalFileLabel.test(item.aria))
      || described.find((item) => item.multiple && primaryFileLabel.test(item.aria))
      || described.find((item) => item.multiple && /image/i.test(item.accept) && !menuOnlyFileLabel.test(item.aria))
      || described.find((item) => item.multiple && !menuOnlyFileLabel.test(item.aria))
      || described.find((item) => item.multiple)
      || described[0];
    return hit ? inputs.nth(hit.index) : null;
  };
  let found = choose(await describe());
  if (!found) {
    await page.getByRole('button', {
      name: /attach files|add photos|add files|添加照片|添加文件|上传文件|附件/i,
    }).first().click();
    found = choose(await describe());
  }
  if (!found) throw new Error('未找到可上传的文件控件');
  return found;
}

// A new conversation often remounts the composer in the first minute. setInputFiles then lands on a
// node React immediately replaces, so the composer stays empty. Wait until the chips exist; if they
// do not, attach once more on the current input before send. This is still the same unsent draft.
export async function commitComposerFiles(page, editor, files, names, assertComposerAttachments, composerFileInput, expectedUrl = '') {
  const scope = async () => {
    const form = editor.locator('xpath=ancestor::form[1]');
    return (await form.count()) ? form.first() : page.locator('form').first();
  };
  const place = async (clearFirst) => {
    if (expectedUrl && page.url() !== expectedUrl) throw new Error('上传期间页面已改变');
    let input = await composerFileInput(page);
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (!await input.evaluate((element) => element.isConnected).catch(() => false)) input = await composerFileInput(page);
    if (clearFirst) await input.setInputFiles([], { timeout: 15_000 }).catch(() => {});
    if (expectedUrl && page.url() !== expectedUrl) throw new Error('上传期间页面已改变');
    if (clearFirst) input = await composerFileInput(page);
    // Large images can take longer than a page's short default action timeout.
    await input.setInputFiles(files, { timeout: 30_000 });
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await place(attempt > 0);
    } catch (error) {
      if (attempt === 1 || !/detached|not attached|not a file input/i.test(error.message)) throw error;
      continue;
    }
    try {
      await assertComposerAttachments(await scope(), names);
      return;
    } catch (error) {
      if (attempt === 1 || !/输入框实际 0 个/.test(error.message)) throw error;
    }
  }
}

// ChatGPT inserts one or more "(...)" groups before the extension, such as "(1)" or "(20261109-135057)".
// Only the displayed name may carry that suffix. The expected stem, extension and count stay exact.
export function composerAttachmentNamesMatch(expected, actual) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const withPageSuffix = (name, candidate) => {
    if (candidate === name) return true;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    return new RegExp(`^${escapeRegExp(stem)}(?:\\([^)]*\\))+${escapeRegExp(ext)}$`).test(candidate);
  };
  const used = new Array(actual.length).fill(false);
  const assigned = new Array(expected.length).fill(false);
  const claim = (exact) => {
    for (let index = 0; index < expected.length; index += 1) {
      if (assigned[index]) continue;
      const found = actual.findIndex((name, item) => !used[item] && (exact ? name === expected[index] : withPageSuffix(expected[index], name)));
      if (found < 0) continue;
      used[found] = true;
      assigned[index] = true;
    }
  };
  claim(true);
  claim(false);
  return assigned.every(Boolean);
}

export async function assertComposerAttachments(scope, names, timeout = 45_000) {
  const expected = names.map((file) => (typeof file === 'string' ? file : file.name));
  if (!expected.length) return;
  const same = (actual) => composerAttachmentNamesMatch(expected, actual);
  const read = async () => {
    const chips = scope.locator('[data-testid="attachment"]');
    const chipCount = await chips.count();
    const found = [];
    if (chipCount) {
      for (let index = 0; index < chipCount; index += 1) {
        const chip = chips.nth(index);
        const label = await chip.getAttribute('aria-label');
        const text = (label || (await chip.innerText().catch(() => ''))).replace(/\s+/g, ' ').trim();
        if (text) found.push(text);
      }
      return found;
    }
    const images = scope.locator('img[alt]');
    const imageCount = await images.count();
    if (imageCount) {
      for (let index = 0; index < imageCount; index += 1) {
        const alt = ((await images.nth(index).getAttribute('alt')) || '').replace(/\s+/g, ' ').trim();
        if (alt && alt.length <= 180 && /\.[A-Za-z0-9]{2,5}$/.test(alt)) found.push(alt);
      }
      if (found.length) return found;
    }
    const groups = scope.getByRole('group');
    const count = await groups.count();
    for (let index = 0; index < count; index += 1) {
      const group = groups.nth(index);
      if (await group.locator('[role="group"]').count()) continue;
      const label = await group.getAttribute('aria-label');
      const text = (label || (await group.innerText().catch(() => '')).split('\n')[0] || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text && text.length <= 180 && /\.[A-Za-z0-9]{2,5}$/.test(text)) found.push(text);
    }
    return found;
  };
  const deadline = Date.now() + timeout;
  let actual = [];
  let uploading = 0;
  let stableKey = '';
  let stableSince = Date.now();
  const pendingUploads = () => scope.getByRole('progressbar', { name: /正在上传|uploading/i });
  while (true) {
    actual = await read();
    uploading = await pendingUploads().count();
    if (same(actual) && !uploading) return;
    const key = `${actual.join('\0')}|${uploading}`;
    if (key !== stableKey) {
      stableKey = key;
      stableSince = Date.now();
    } else if (actual.length && !same(actual) && Date.now() - stableSince >= 12_000) break;
    // A fresh chat can replace the file input after setInputFiles. Chips never appear; don't burn the whole timeout before a reattach.
    else if (!actual.length && !uploading && Date.now() - stableSince >= 8_000) break;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (same(actual) && uploading) throw new Error('参考图仍在上传，未发送');
  throw new Error(
    `附件数量或文件名不一致，未发送。应上传 ${expected.length} 个：${expected.join('、')}；输入框实际 ${actual.length} 个：${actual.join('、') || '无'}`,
  );
}

export class GptBrowserExecutor {
  constructor({
    store,
    baseUrl = 'https://chatgpt.com/',
    launchOptions = {},
    resultTimeoutMs = 12 * 60_000,
  }) {
    this.store = store;
    this.baseUrl = baseUrl;
    this.origin = new URL(baseUrl).origin;
    this.launchOptions = launchOptions;
    this.resultTimeoutMs = resultTimeoutMs;
    this.context = null;
    this.page = null;
    this.connecting = null;
    this.activeRuns = new Map();
    this.detail = '点击连接，在独立 Chrome 窗口登录 GPT 网页版';
  }

  get active() {
    const first = this.activeRuns.values().next().value;
    return first || null;
  }

  hasActiveRun(runId) {
    return this.activeRuns.has(runId);
  }

  activeRunIds() {
    return [...this.activeRuns.keys()];
  }

  isFull() {
    return this.activeRuns.size >= this.store.getMaxConcurrentRuns();
  }

  activeRunSummaries() {
    return this.store.listActiveRuns().map((run) => ({
      id: run.id,
      shotId: run.shotId,
      shotTitle: run.shotTitle,
      kind: run.kind,
      status: run.status,
      detail: run.detail,
      chatUrl: run.chatUrl,
      batch: run.inputs?.batch || null,
      inExecutor: this.activeRuns.has(run.id),
      phase: this.activeRuns.get(run.id)?.phase || null,
    }));
  }

  async connect() {
    if (this.connecting) return this.connecting;
    this.connecting = this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async open() {
    if (!this.context) {
      const profile = join(this.store.root, 'gpt-browser');
      mkdirSync(profile, { recursive: true });
      this.context = await chromium.launchPersistentContext(profile, {
        channel: 'chrome',
        headless: false,
        viewport: null,
        acceptDownloads: true,
        ...(process.env.TUNSENG_GPT_PROXY
          ? { proxy: { server: process.env.TUNSENG_GPT_PROXY } }
          : {}),
        chromiumSandbox: true,
        ...this.launchOptions,
      });
      this.context.on('close', () => {
        this.context = null;
        this.page = null;
      });
      this.page = this.context.pages()[0] || (await this.context.newPage());
      try {
        await this.page.goto(this.baseUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 45_000,
        });
      } catch {
        this.detail = 'GPT 网页未打开，请在 Chrome 窗口检查网络后刷新';
      }
    }
    if (!this.page || this.page.isClosed())
      this.page = await this.context.newPage();
    await this.page.bringToFront();
    return this.status();
  }

  async pageStatus(page) {
    if (!page || page.isClosed())
      return {
        ready: false,
        state: 'disconnected',
        detail: '点击连接 GPT 网页版',
      };
    const title = await page.title().catch(() => '');
    const currentUrl = new URL(page.url());
    if (
      currentUrl.hostname === 'accounts.google.com' &&
      (await page
        .getByText(
          /this browser or app may not be secure|此浏览器或应用可能不安全|此浏览器不可用|无法使用此浏览器/i,
        )
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      return {
        ready: false,
        state: 'unsupported_login',
        detail:
          'Google 不支持此自动化窗口登录。请通过官方 Playwright Extension 连接已登录的 GPT 标签页。',
      };
    }
    const challenge = page.locator(
      'iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]',
    );
    if (
      /just a moment|verify you are human|安全验证|请稍候/i.test(title) ||
      (await challenge
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      return {
        ready: false,
        state: 'verification_required',
        detail: '请在 Chrome 窗口完成网页验证',
      };
    }
    if (currentUrl.origin !== this.origin)
      return {
        ready: false,
        state: 'login_required',
        detail: '请在 Chrome 窗口完成 GPT 登录',
      };
    const login = page
      .getByRole('button', { name: loginName })
      .or(page.getByRole('link', { name: loginName }));
    if (
      await login
        .first()
        .isVisible()
        .catch(() => false)
    )
      return {
        ready: false,
        state: 'login_required',
        detail: '请在 Chrome 窗口登录 GPT，登录后会自动检测',
      };
    if (
      await editor(page)
        .isVisible()
        .catch(() => false)
    )
      return {
        ready: true,
        state: 'ready',
        detail: 'GPT 网页已连接；生图可用性以网页账户为准',
      };
    return {
      ready: false,
      state: 'page_not_ready',
      detail: '等待 GPT 聊天页面；请切换到普通聊天并确认输入框可见',
    };
  }

  statusPayload(base) {
    const activeRunIds = this.activeRunIds();
    const maxConcurrent = this.store.getMaxConcurrentRuns();
    const unresolvedCount = this.store.countUnresolvedRuns();
    return {
      ...base,
      activeRunId: activeRunIds[0] || null,
      activeRunIds,
      activeCount: activeRunIds.length,
      unresolvedCount,
      maxConcurrent,
      canStartMore: Boolean(base.ready) && unresolvedCount < maxConcurrent,
      activeRuns: this.activeRunSummaries(),
    };
  }

  async status() {
    if (this.connecting && !this.page)
      return this.statusPayload({ ready: false, state: 'connecting', detail: '正在打开 GPT 网页' });
    try {
      const status = await this.pageStatus(this.page);
      return this.statusPayload(status);
    } catch {
      return this.statusPayload({ ready: false, state: 'disconnected', detail: this.detail });
    }
  }

  async ensureReadyForStart() {
    const status = await this.status();
    if (!status.ready) throw new Error(status.detail);
  }

  dispatchRuns(entries) {
    for (const { run, task } of entries) {
      this.activeRuns.set(run.id, { runId: run.id, phase: 'running', chatUrl: null });
      this.execute(run, task)
        .catch((error) => this.failRun(run.id, error))
        .finally(() => {
          this.activeRuns.delete(run.id);
        });
    }
  }

  async startRuns(shotId, kind, options = {}) {
    const { count = 1, ...claimOptions } = options || {};
    options?.signal?.throwIfAborted();
    const maxConcurrent = this.store.getMaxConcurrentRuns();
    if (this.activeRuns.size + count > maxConcurrent) {
      throw new Error(
        maxConcurrent === 1
          ? '已有网页任务正在执行'
          : `当前网页并发上限为 ${maxConcurrent} 份（已有 ${this.activeRuns.size} 个执行中），无法再提交 ${count} 份`,
      );
    }
    await this.ensureReadyForStart();
    options?.signal?.throwIfAborted();
    if (this.activeRuns.size + count > maxConcurrent) {
      throw new Error(
        maxConcurrent === 1
          ? '已有网页任务正在执行'
          : `当前网页并发上限为 ${maxConcurrent} 份（已有 ${this.activeRuns.size} 个执行中），无法再提交 ${count} 份`,
      );
    }
    const runs = this.store.claimRuns(shotId, kind, { ...claimOptions, count });
    const entries = [];
    try {
      for (const run of runs) {
        entries.push({ run, task: buildImageTask(run, this.store) });
      }
    } catch (error) {
      for (const run of runs) {
        try {
          this.store.finishRun(run.id, { status: 'failed', detail: error.message });
        } catch {}
      }
      throw error;
    }
    this.dispatchRuns(entries);
    return runs;
  }

  async startRun(shotId, kind, options = {}) {
    const [run] = await this.startRuns(shotId, kind, { ...options, count: 1 });
    return run;
  }

  progress(runId, detail, chatUrl) {
    this.store.updateRunProgress(runId, { detail, chatUrl });
  }
  assertOrigin(page) {
    if (new URL(page.url()).origin !== this.origin)
      throw new Error('页面已离开 GPT 原站点，停止自动操作');
  }

  failRun(runId, error) {
    try {
      this.store.finishRun(runId, {
        status: 'failed',
        detail: `${error.message}。请先核对原网页，未自动重发。`,
      });
    } catch {
      /* A recovered task may already have been completed by another executor. */
    }
  }

  async execute(run, task) {
    this.progress(run.id, '正在打开新的 GPT 对话');
    const page = await this.context.newPage();
    this.page = page;
    await page.goto(this.baseUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 45_000,
    });
    if (this.store.getRun(run.id).status !== 'running') return;
    await editor(page).waitFor({ state: 'visible', timeout: 30_000 });
    const ready = await this.pageStatus(page);
    if (!ready.ready) throw new Error(ready.detail);
    await page.bringToFront();
    await editor(page).fill(task.prompt);
    if (task.attachments.length) {
      this.progress(run.id, `正在上传 ${task.attachments.length} 张参考图`);
      this.assertOrigin(page);
      await commitComposerFiles(
        page,
        editor(page),
        task.attachments.map((asset) => ({
          name: asset.name,
          mimeType: asset.mime,
          buffer: readFileSync(this.store.getAsset(asset.id).path),
        })),
        task.attachments,
        assertComposerAttachments,
        composerFileInput,
      );
    }
    const send = sendButton(page);
    await send.click({ trial: true, timeout: 45_000 });
    this.assertOrigin(page);
    if (
      await page
        .getByText(/upload failed|failed to upload|上传失败|无法上传/i)
        .first()
        .isVisible()
        .catch(() => false)
    )
      throw new Error('参考图上传失败，请在 GPT 窗口核对');
    const before = await page
      .locator('[data-message-author-role="assistant"]')
      .count();
    // Record the submission attempt before the click; an uncertain acknowledgement must never trigger another click.
    this.store.markSubmitted(run.id, { chatUrl: null });
    this.progress(run.id, '正在提交 GPT 请求');
    await verifyComposerAttachments(page, task.attachments);
    if (this.store.getRun(run.id).status !== 'running') return;
    await send.click({ timeout: 15_000 });
    await page.waitForURL(
      (url) => url.origin === this.origin && /^\/c\//.test(url.pathname),
      { timeout: 20_000 },
    );
    if (this.store.getRun(run.id).status !== 'running') return;
    this.progress(
      run.id,
      '已尝试提交，等待 GPT 生成图片',
      this.conversationUrl(page),
    );
    await this.waitForImage(run, page, before);
  }

  conversationUrl(page) {
    try {
      const url = new URL(page.url());
      return url.origin === this.origin && /^\/c\//.test(url.pathname)
        ? `${url.origin}${url.pathname}`
        : undefined;
    } catch {
      return undefined;
    }
  }

  async waitForImage(run, page, baseline = 0) {
    const deadline = Date.now() + this.resultTimeoutMs;
    const requireOriginal = run.inputs.sequence?.requireOriginal === true;
    const originalChatUrl = requireOriginal ? this.store.getRun(run.id).chatUrl : null;
    const checkedChatUrl = () => {
      this.assertOrigin(page);
      const chatUrl = this.conversationUrl(page);
      if (requireOriginal && (!chatUrl || chatUrl !== originalChatUrl))
        throw new Error('页面已离开原对话，停止取图');
      return chatUrl;
    };
    const assertOriginalTurn = async () => {
      const chatUrl = checkedChatUrl();
      if (!await page.evaluate(matchesRunUserTurn, { chatUrl, marker: '本轮制作编号 ' + run.id }))
        throw new Error('原对话中的制作编号或用户轮次已变化，请核对原请求');
    };
    let openedImage = false;
    while (Date.now() < deadline) {
      if (!['running', 'needs_review'].includes(this.store.getRun(run.id).status)) return;
      if (page.isClosed()) throw new Error('GPT 窗口已关闭');
      const chatUrl = checkedChatUrl();
      if (chatUrl && this.store.getRun(run.id).chatUrl !== chatUrl)
        this.progress(run.id, '等待 GPT 生成图片', chatUrl);
      const replies = page.locator('[data-message-author-role="assistant"]');
      if ((await replies.count()) > baseline) {
        const reply = replies.last();
        const image = reply.locator('img').last();
        if (await image.isVisible().catch(() => false)) {
          await image.hover();
          let download = reply
            .getByRole('button', { name: downloadName })
            .first();
          if (!(await download.isVisible().catch(() => false))) {
            if (!openedImage) {
              await image.click();
              openedImage = true;
            }
            download = page.getByRole('button', { name: downloadName }).first();
          }
          if (await download.isVisible().catch(() => false)) {
            this.progress(run.id, '正在下载 GPT 原图', chatUrl);
            if (requireOriginal) await assertOriginalTurn();
            else this.assertOrigin(page);
            const [downloaded] = await Promise.all([
              page.waitForEvent('download', { timeout: 30_000 }),
              download.click({ timeout: 10_000 }),
            ]);
            const incoming = join(this.store.root, 'incoming');
            mkdirSync(incoming, { recursive: true });
            const file = join(incoming, `${run.id}-gpt-image`);
            await downloaded.saveAs(file);
            if (!['running', 'needs_review'].includes(this.store.getRun(run.id).status)) return;
            if (requireOriginal) await assertOriginalTurn();
            const asset = await importImage(this.store, {
              name: downloaded.suggestedFilename(),
              bytes: readFileSync(file),
              role: run.kind === 'scene' ? 'scene_result' : 'actor_result',
              provenance: {
                source: 'chatgpt-browser',
                runId: run.id,
                chatUrl,
                frame: run.inputs.shot.sceneFrame,
                ...(requireOriginal ? { retrieval: 'download', originalVerified: true } : {}),
              },
            });
            this.store.finishRun(run.id, {
              status: 'completed',
              resultAssetId: asset.id,
            });
            return;
          }
        }
        const text = await reply.innerText({ timeout: 2000 }).catch(() => '');
        if (
          /you.ve reached|image generation limit|达到.*(?:限额|上限)|无法生成|生成失败|something went wrong|unable to generate/i.test(
            text,
          )
        )
          throw new Error('GPT 网页提示生成未完成或账户限制，请在原对话核对');
      }
      await page.waitForTimeout(2000);
    }
    throw new Error('等待原图超时，结果需要核对');
  }

  async recoverRun(runId) {
    if (this.activeRuns.has(runId)) throw new Error('该网页任务正在核对中');
    if (this.isFull()) throw new Error('当前网页并发队列已满，请等待已有任务完成');
    const run = this.store.getRun(runId);
    if (run.status !== 'needs_review') throw new Error('任务不需要恢复');
    if (!run.chatUrl || !this.conversationUrl({ url: () => run.chatUrl }))
      throw new Error('没有有效的原对话地址，请手动核对');
    await this.ensureReadyForStart();
    if (this.activeRuns.has(runId) || this.isFull()) throw new Error('已有网页任务占用并发名额');
    const current = this.store.getRun(runId);
    if (current.status !== 'needs_review' || current.chatUrl !== run.chatUrl)
      throw new Error('待核对的原对话已变化');
    this.activeRuns.set(runId, { runId, phase: 'recovering', chatUrl: run.chatUrl });
    (async () => {
      const page = await this.context.newPage();
      this.page = page;
      await page.goto(run.chatUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45_000,
      });
      await page.bringToFront();
      this.progress(runId, '正在核对原对话的已有图片，没有重新提交');
      await this.waitForImage(run, page);
    })()
      .catch((error) => {
        try {
          this.progress(runId, `${error.message}；请继续核对原对话`);
        } catch {
          /* An external executor may already have registered the result. */
        }
      })
      .finally(() => {
        this.activeRuns.delete(runId);
      });
    return run;
  }

  async close() {
    if (this.activeRuns.size)
      throw new Error('网页任务正在执行，请保留窗口并等待结果或核对');
    const context = this.context;
    this.context = null;
    this.page = null;
    if (context) await context.close();
  }
}
