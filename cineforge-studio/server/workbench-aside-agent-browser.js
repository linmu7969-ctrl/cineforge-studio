// Runs only inside the local Aside REPL. The Studio process injects the job object.
const matches = {
  chatInput: /textbox "(?:询问 ChatGPT|Ask ChatGPT|Message ChatGPT)" \[ref=(e\d+)\]/,
  chatSend: /button "(?:发送提示|Send prompt|发送消息|Send message)" \[ref=(e\d+)\](?! \[disabled\])/,
  geminiInput: /textbox "Enter a prompt for Gemini" \[ref=(e\d+)\]/,
  geminiSend: /button "Send message" \[ref=(e\d+)\](?! \[disabled\])/,
};
let tab;
let result;

async function find(pattern, waitMs = 12000, interactive = true) {
  const deadline = Date.now() + waitMs;
  do {
    const { tree } = await snapshot(tab, { interactive });
    const ref = tree.match(pattern)?.[1];
    if (ref) return tab.locator(ref);
    if (Date.now() < deadline) await sleep(350);
  } while (Date.now() < deadline);
  return null;
}

async function control(pattern, detail, waitMs) {
  const locator = await find(pattern, waitMs);
  if (!locator) throw new Error(detail);
  return locator;
}

async function openOrReuseTab(isGemini) {
  const hostRe = isGemini
    ? /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app(?:\/|$|\?)/
    : /^https:\/\/chatgpt\.com\/(?:$|c\/)/;
  try {
    const existing = (await listBrowserTabs()).find(item => hostRe.test(item.url || ''));
    if (existing?.targetId) {
      const reused = await attachBrowserTab(existing.targetId);
      // Start a fresh chat if a "New chat" button is available so old context doesn't bleed in.
      const clickedNew = await reused.evaluate((gemini) => {
        const sel = gemini
          ? 'a[href*="/app"], button[aria-label*="New chat"], button[aria-label*="发起新对话"], [data-test-id="new-chat-button"]'
          : 'a[href="/"], button[aria-label*="New chat"], button[aria-label*="新聊天"], [data-testid="create-new-chat-button"]';
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) { el.click(); return true; }
        return false;
      }, isGemini).catch(() => false);
      if (clickedNew) await sleep(350);
      return reused;
    }
  } catch { /* Fall back to opening a new tab. */ }
  return openTab(isGemini ? 'https://gemini.google.com/app' : 'https://chatgpt.com/');
}

async function stagedAttachments() {
  if (!Array.isArray(job.attachments) || !job.attachments.length) return [];
  await fs.mkdir('./artifacts', { recursive: true });
  const paths = [];
  for (const [index, asset] of job.attachments.entries()) {
    if (!/^\/media\/[a-zA-Z0-9_-]+\.(png|jpg|webp|gif)$/.test(asset.url)) continue;
    const name = 'agent-attachment-' + (index + 1) + path.extname(asset.url);
    const response = await fetch(job.mediaOrigin + asset.url);
    if (!response.ok) throw new Error('未能读取 Agent 附件图片');
    const file = './artifacts/' + name;
    await fs.writeFile(file, Buffer.from(await response.arrayBuffer()));
    paths.push(file);
  }
  return paths;
}

async function uploadAttachments(provider, files) {
  if (!files.length) return;
  if (provider === 'gemini-web') {
    for (const [index, file] of files.entries()) {
      await (await control(/button "Upload & tools" \[ref=(e\d+)\]/, '找不到 Gemini 上传菜单')).click();
      const upload = await control(/menuitem "Upload files[^"]*" \[ref=(e\d+)\]/, 'Gemini 没有提供文件上传入口');
      const chooser = tab.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
      await upload.click();
      const picker = await chooser;
      if (!picker) throw new Error('Gemini 无法打开第 ' + (index + 1) + ' 张附件上传窗口');
      const uploaded = tab.waitForResponse(async response => {
        const url = new URL(response.url());
        if (url.origin !== 'https://push.clients6.google.com' || url.pathname !== '/upload/') return false;
        return response.status() >= 400 || (await response.headers())['x-goog-upload-status'] === 'final';
      }, { timeout: 25000 }).catch(() => null);
      await picker.setFiles([file]);
      if (!(await uploaded)?.ok()) throw new Error('Gemini 附件上传未确认完成');
    }
    return;
  }
  const input = tab.locator('input[type="file"][accept="image/*"][multiple]');
  if (await input.count() !== 1) throw new Error('ChatGPT 没有提供可用的图片上传入口');
  await input.setInputFiles(files);
  const deadline = Date.now() + 25000;
  do {
    const { tree } = await snapshot(tab);
    const pending = /正在上传|uploading/i.test(tree);
    const attached = files.every(file => tree.includes(path.basename(file)));
    if (!pending && attached) return;
    await sleep(500);
  } while (Date.now() < deadline);
}

async function fillPrompt(pattern, text) {
  const composer = await control(pattern, '网页对话输入框未加载');
  await composer.click();
  await composer.fill('');
  await tab.keyboard.insertText(text);
}

async function readPageState(provider) {
  if (provider === 'gemini-web') {
    return tab.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('model-response, message-content'));
      const last = nodes.length ? nodes[nodes.length - 1] : null;
      const md = last ? (last.querySelector('.markdown, .model-response-text') || last) : null;
      const text = md ? (md.innerText || md.textContent || '').trim() : '';
      const stopBtn = document.querySelector(
        'button[aria-label*="Stop"], button[aria-label*="停止"], .send-button.stop, mat-icon[fonticon="stop"]'
      );
      const generating = Boolean(stopBtn && stopBtn.offsetParent !== null);
      return { count: nodes.length, text, generating };
    });
  }
  return tab.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
    const last = nodes.length ? nodes[nodes.length - 1] : null;
    const text = last ? (last.innerText || last.textContent || '').trim() : '';
    const stopBtn = document.querySelector(
      '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]'
    );
    const generating = Boolean(stopBtn && stopBtn.offsetParent !== null);
    return { count: nodes.length, text, generating };
  });
}

function visibleStreamPrefix(text) {
  // Never stream the trailing actions block to the UI while generating.
  const cutPatterns = [/\n\s*```cineforge-actions/i, /\n\s*```json/i, /\n\s*Code snippet\s*\n\s*\[/i, /\n\s*\[\s*\n\s*\{\s*"name"/];
  let end = text.length;
  for (const re of cutPatterns) {
    const match = re.exec(text);
    if (match && match.index < end) end = match.index;
  }
  // Hold back last 20 chars while streaming so partial "Code snippet" or "```" markers don't flicker.
  return text.slice(0, Math.max(0, end));
}

async function pushDelta(delta) {
  if (!delta || !job.streamUrl || !job.streamToken) return;
  await fetch(job.streamUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-agent-stream-token': job.streamToken },
    body: JSON.stringify({ delta }),
  }).catch(() => {});
}

async function runChat() {
  const isGemini = job.provider === 'gemini-web';
  tab = await openOrReuseTab(isGemini);
  const inputPattern = isGemini ? matches.geminiInput : matches.chatInput;
  const sendPattern = isGemini ? matches.geminiSend : matches.chatSend;
  await control(inputPattern, isGemini ? '请先在 Aside 登录 Gemini 网页版' : '请先在 Aside 登录 ChatGPT 网页版', 18000);

  const before = await readPageState(job.provider);
  const files = await stagedAttachments();
  await uploadAttachments(job.provider, files);
  await fillPrompt(inputPattern, job.prompt);

  const sendBtn = await find(sendPattern, 5000);
  if (sendBtn) await sendBtn.click();
  else await tab.keyboard.press('Enter');

  const deadline = Date.now() + 95000;
  let lastText = '';
  let streamedLen = 0;
  let stableCount = 0;
  await sleep(600);
  while (Date.now() < deadline) {
    const state = await readPageState(job.provider);
    const hasNewReply = state.count > before.count || (state.text && state.text !== before.text);
    const current = hasNewReply ? state.text : '';
    if (current) {
      const safe = visibleStreamPrefix(current);
      const safeHold = state.generating ? Math.max(0, safe.length - 18) : safe.length;
      if (safeHold > streamedLen) {
        const delta = safe.slice(streamedLen, safeHold);
        streamedLen = safeHold;
        await pushDelta(delta);
      }
    }
    if (!state.generating && current && current === lastText) {
      stableCount += 1;
      if (stableCount >= 2) {
        return { state: 'ok', text: current, streamedLen };
      }
    } else {
      stableCount = 0;
      lastText = current;
    }
    await sleep(400);
  }
  if (lastText) return { state: 'ok', text: lastText, streamedLen };
  throw new Error('等待网页版 Agent 回复超时，请重试');
}

try {
  result = await runChat();
} catch (error) {
  result = { state: 'error', detail: error instanceof Error ? error.message : String(error) };
}
// Keep tab warm for faster follow-up turns instead of cold-loading every time.
console.log('WORKBENCH_WEB_AGENT ' + JSON.stringify(result));
