// Runs only inside the local Aside REPL. The Studio process injects the job object.
const matches = {
  chatInput: /textbox "(?:询问 ChatGPT|Ask ChatGPT|Message ChatGPT)" \[ref=(e\d+)\]/,
  geminiInput: /textbox "Enter a prompt for Gemini" \[ref=(e\d+)\]/,
  flowInput: /textbox "您希望创作什么？" \[ref=(e\d+)\]/,
};
let tab;
let sending = false;
let result;

async function find(pattern, waitMs = 14000, interactive = true) {
  const deadline = Date.now() + waitMs;
  do {
    const { tree } = await snapshot(tab, { interactive });
    const ref = tree.match(pattern)?.[1];
    if (ref) return tab.locator(ref);
    if (Date.now() < deadline) await sleep(750);
  } while (Date.now() < deadline);
  return null;
}

async function control(pattern, detail, waitMs) {
  const locator = await find(pattern, waitMs);
  if (!locator) throw new Error(detail);
  return locator;
}

async function stagedReferences() {
  await fs.mkdir('./artifacts', { recursive: true });
  const paths = [];
  for (const [index, asset] of job.references.entries()) {
    if (!/^\/media\/[a-zA-Z0-9_-]+\.(png|jpg|webp|gif)$/.test(asset.url)) throw new Error('画布参考图地址无效');
    const name = 'workbench-reference-' + (index + 1) + path.extname(asset.url);
    const response = await fetch(job.mediaOrigin + asset.url);
    if (!response.ok) throw new Error('未能读取画布参考图，请检查工作台素材库');
    const file = './artifacts/' + name;
    await fs.writeFile(file, Buffer.from(await response.arrayBuffer()));
    paths.push(file);
  }
  return paths;
}

async function selectReferenceFiles(button, files) {
  const chooser = tab.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
  await button.click();
  const picker = await chooser;
  if (picker) {
    await picker.setFiles(files);
    return;
  }
  const multiple = tab.locator('input[type="file"][multiple]');
  if (await multiple.count() === 1) {
    await multiple.setInputFiles(files);
    return;
  }
  const input = tab.locator('input[type="file"]');
  if (await input.count() === 1) {
    await input.setInputFiles(files);
    return;
  }
  throw new Error('网页未提供可用的参考图上传控件，生成尚未提交');
}

async function uploadGeminiReferences(files) {
  for (const [index, file] of files.entries()) {
    await (await control(/button "Upload & tools" \[ref=(e\d+)\]/, '找不到 Gemini 上传菜单')).click();
    const upload = await control(/menuitem "Upload files[^"]*" \[ref=(e\d+)\]/, 'Gemini 没有提供参考图上传入口');
    const chooser = tab.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
    await upload.click();
    const picker = await chooser;
    const unconfirmed = 'Gemini 无法确认第 ' + (index + 1) + ' 张参考图上传完成，生成尚未提交';
    if (!picker) throw new Error(unconfirmed);

    // Gemini can hide the attachment filenames. Verify each resumable upload's
    // final response before choosing the next file, so receipts cannot be mixed.
    const uploaded = tab.waitForResponse(async response => {
      const url = new URL(response.url());
      if (url.origin !== 'https://push.clients6.google.com' || url.pathname !== '/upload/') return false;
      return response.status() >= 400 || (await response.headers())['x-goog-upload-status'] === 'final';
    }, { timeout: 25000 }).catch(() => null);
    await picker.setFiles([file]);
    if (!(await uploaded)?.ok()) throw new Error(unconfirmed);
  }
  await control(/button "Send message" \[ref=(e\d+)\](?! \[disabled\])/, 'Gemini 尚未准备好随提示词发送参考图');
}

async function uploadReferenceFiles(provider, files) {
  if (!files.length) return;
  if (provider === 'google-flow') {
    for (const file of files) {
      const add = await control(/button "在提示框中添加素材" \[ref=(e\d+)\]/, '没有找到 Flow 提示框的参考素材入口');
      await add.click();
      const upload = await control(/button "上传媒体" \[ref=(e\d+)\]/, '没有找到 Flow 的上传入口');
      await selectReferenceFiles(upload, [file]);
      const confirm = await find(/button "添加到提示" \[ref=(e\d+)\](?! \[disabled\])/, 12000);
      if (confirm) await confirm.click();
      const name = path.basename(file, path.extname(file));
      const attached = await find(new RegExp('(?:button|image|generic) "[^"]*' + name + '[^"]*" \\[ref=(e\\d+)\\]'), 9000, false);
      if (!attached) throw new Error('Flow 未确认参考图已加入提示框，生成尚未提交');
    }
    return;
  }
  if (provider === 'gemini-web') {
    await uploadGeminiReferences(files);
    return;
  }
  const input = tab.locator('input[type="file"][accept="image/*"][multiple]');
  if (await input.count() !== 1) throw new Error('GPT 没有提供可用的图片上传入口');
  await input.setInputFiles(files);
  const deadline = Date.now() + 35000;
  do {
    const { tree } = await snapshot(tab);
    if (/上传未成功|upload failed|failed to upload/i.test(tree)) throw new Error('网页参考图上传失败，生成尚未提交');
    const pending = /正在上传|uploading/i.test(tree);
    const attached = files.every(file => tree.includes(path.basename(file)));
    if (!pending && attached) return;
    await sleep(800);
  } while (Date.now() < deadline);
  throw new Error('无法确认全部参考图已上传，生成尚未提交');
}

async function selectFlowRadio(label) {
  const option = new RegExp('radio "' + label + '" \\[ref=(e\\d+)\\]');
  const checked = new RegExp(option.source + ' \\[checked\\]');
  if (!(await find(checked, 0))) await (await control(option, 'Flow 未提供 ' + label + ' 选项')).click();
  await control(checked, '未能确认 Flow 的 ' + label + ' 选项');
}

async function setFlowVideoDuration() {
  const readDuration = async () => Number((await snapshot(tab)).tree.match(/时长\s+(\d+)\s*秒/)?.[1]);
  const difference = job.duration - await readDuration();
  if (!Number.isInteger(difference)) throw new Error('Flow 当前模型没有提供视频时长控制');
  const slider = tab.locator('input[type="range"][aria-label="时长"]');
  if (difference && await slider.count() !== 1) throw new Error('没有找到 Flow 视频时长控件');
  for (let step = 0; step < Math.abs(difference); step++) {
    await slider.press(difference < 0 ? 'ArrowLeft' : 'ArrowRight');
  }
  const deadline = Date.now() + 6000;
  do {
    if (await readDuration() === job.duration) return;
    await sleep(350);
  } while (Date.now() < deadline);
  throw new Error('Flow 当前模型不支持所选时长，请调整时长后再试');
}

async function uploadFlowVideoFrames(files) {
  for (const [index, file] of files.entries()) {
    const label = index === 0 ? '开始' : '结束';
    const slot = new RegExp('button "' + label + '" \\[ref=(e\\d+)\\]');
    await (await control(slot, 'Flow 没有可用的' + label + '帧插槽')).click();
    const upload = await control(/button "上传媒体" \[ref=(e\d+)\]/, '没有找到 Flow 帧上传入口');
    await selectReferenceFiles(upload, [file]);
    const stem = path.basename(file, path.extname(file));
    const option = new RegExp('option "[^"]*' + stem + '[^"]*" \\[ref=(e\\d+)\\]');
    const deadline = Date.now() + 20000;
    do {
      const { tree } = await snapshot(tab, { interactive: true });
      if (tree.includes('此图片的使用权')) {
        throw new Error('Flow 要求确认素材使用权。请在 Flow 网页完成确认后重试，本次视频尚未提交');
      }
      if (!slot.test(tree) && !tree.includes('搜索资源')) break;
      const selectable = tree.match(option)?.[1];
      if (selectable) await tab.locator(selectable).click();
      else await sleep(700);
    } while (Date.now() < deadline);
    const applied = await snapshot(tab, { interactive: true });
    if (slot.test(applied.tree) || applied.tree.includes('搜索资源')) {
      throw new Error('无法确认 Flow 已添加' + (index === 0 ? '首帧' : '尾帧') + '，视频尚未提交');
    }
  }
}

async function flowSetup() {
  const current = job.flowHome || (await listBrowserTabs()).map(item => item.url)
    .find(url => /^https:\/\/flow\.google\.com\/u\/\d+(?:\/|$)/.test(url));
  const prefix = current?.match(/^https:\/\/flow\.google\.com\/u\/\d+(?=\/|$)/)?.[0];
  tab = await openTab(prefix ? prefix + '/' : 'https://flow.google.com/');
  const add = await control(/button "(?:新建项目|New project)" \[ref=(e\d+)\]/, '请先在 Aside 登录 Google Flow');
  await add.click();
  await control(matches.flowInput, 'Flow 创作框未加载');
  const trigger = /button "设置触发器" \[ref=(e\d+)\]/;
  await (await control(trigger, '未找到 Flow 生成设置')).click();
  if (job.kind === 'video') {
    await selectFlowRadio('视频');
    await selectFlowRadio(job.frames ? '帧' : '素材');
    await selectFlowRadio(job.ratio);
    await selectFlowRadio('720p');
    await selectFlowRadio('x1');
    await setFlowVideoDuration();
    await (await control(trigger, '未找到 Flow 设置按钮')).press('Escape');
    return control(matches.flowInput, '没有找到 Flow 视频创作框');
  }
  const photo = /radio "图片" \[ref=(e\d+)\] \[checked\]/;
  if (!(await find(photo, 0))) await (await control(/radio "图片" \[ref=(e\d+)\]/, 'Flow 没有图片模式')).click();
  await control(photo, 'Flow 图片模式未启用');
  if (!(await find(/radio "x1" \[ref=(e\d+)\] \[checked\]/, 0))) {
    await (await control(/radio "x1" \[ref=(e\d+)\]/, '无法设置 Flow 只生成一张')).click();
  }
  await control(/radio "x1" \[ref=(e\d+)\] \[checked\]/, 'Flow 尚未设置成单张输出');
  const options = await snapshot(tab, { interactive: true });
  if (job.ratio && job.ratio !== 'adaptive' && !options.tree.includes('宽高比：' + job.ratio + '"')) {
    await (await control(/button "宽高比：[^"]+" \[ref=(e\d+)\]/, '未找到 Flow 宽高比设置')).click();
    const ratio = new RegExp('(?:radio|menuitemradio|option|button) "' + job.ratio + '(?:[^"]*)?" \\[ref=(e\\d+)\\]');
    await (await control(ratio, 'Flow 当前模型不支持 ' + job.ratio + ' 比例')).click();
    const applied = await snapshot(tab, { interactive: true });
    if (!applied.tree.includes('宽高比：' + job.ratio + '"')) throw new Error('Flow 宽高比设置未生效');
  }
  const openSettings = await find(/radio "x1" \[ref=(e\d+)\]/, 0);
  if (openSettings) await (await control(trigger, '未找到 Flow 设置按钮')).click();
  return control(matches.flowInput, '没有找到 Flow 创作框');
}

async function fillPrompt(pattern, text) {
  const normalize = value => value.replace(/\s+/g, ' ').trim();
  for (let attempt = 0; attempt < 3; attempt++) {
    const composer = await control(pattern, '网页图片输入框未加载');
    try {
      await composer.fill('');
      await tab.keyboard.insertText(text);
      const actual = await composer.innerText();
      if (normalize(actual) === normalize(text)) return;
    } catch (error) {
      if (!/detached|fill did not set/i.test(String(error))) throw error;
    }
  }
  throw new Error('网页没有完整收到提示词，生成尚未提交');
}

function canonicalSource(url) {
  const value = new URL(url);
  const clean = value.origin + value.pathname;
  if (job.provider === 'gpt-web' && /^https:\/\/chatgpt\.com\/c\/[\w-]+\/?$/.test(clean) ||
      job.provider === 'gemini-web' && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[\w-]+\/?$/.test(clean) ||
      job.provider === 'google-flow' && /^https:\/\/flow\.google\.com\/(?:u\/\d+\/)?project\/[\w-]+\/?$/.test(clean)) return clean;
  return null;
}

async function submit() {
  let composerPattern;
  let sendPattern;
  if (job.provider === 'gpt-web') {
    tab = await openTab('https://chatgpt.com/');
    await control(matches.chatInput, '请先在 Aside 登录 ChatGPT 网页版');
    const createImage = /button "(?:创建图像|Create image)[^"]*" \[ref=(e\d+)\]/;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (!(await find(createImage, 0))) {
          await (await control(/button "(?:添加文件等内容|Add files and more)" \[ref=(e\d+)\]/, '找不到 GPT 图片工具入口')).click();
        }
        await (await control(createImage, 'GPT 网页未提供创建图像工具')).click();
        break;
      } catch (error) {
        if (attempt === 2 || !/detached|stale/i.test(String(error))) throw error;
      }
    }
    composerPattern = matches.chatInput;
    sendPattern = /button "(?:发送|Send prompt|Send message)" \[ref=(e\d+)\](?! \[disabled\])/;
  } else if (job.provider === 'gemini-web') {
    tab = await openTab('https://gemini.google.com/image');
    const dismiss = await find(/button "Not now" \[ref=(e\d+)\]/, 0);
    if (dismiss) await dismiss.click();
    await control(matches.geminiInput, '请先在 Aside 登录 Gemini 网页版');
    if (new URL(tab.url()).pathname !== '/image') throw new Error('Gemini 没有进入图片生成页面');
    composerPattern = matches.geminiInput;
    sendPattern = /button "Send message" \[ref=(e\d+)\](?! \[disabled\])/;
  } else {
    await flowSetup();
    composerPattern = matches.flowInput;
    sendPattern = /button "开始生成" \[ref=(e\d+)\](?! \[disabled\])/;
  }

  const files = await stagedReferences();
  if (job.kind === 'video') await uploadFlowVideoFrames(files);
  const ratio = job.ratio && job.ratio !== 'adaptive' ? '，宽高比 ' + job.ratio : '';
  if (job.provider === 'gemini-web') await uploadReferenceFiles(job.provider, files);
  const prompt = job.kind === 'video' ? job.prompt : job.prompt + '\n\n请生成一张图片' + ratio + '。';
  await fillPrompt(composerPattern, prompt);
  if (job.kind !== 'video' && job.provider !== 'gemini-web') await uploadReferenceFiles(job.provider, files);
  const composer = await control(composerPattern, '网页图片输入框未加载');
  const filled = (await composer.innerText()).replace(/\s+/g, ' ').trim();
  if (filled !== prompt.replace(/\s+/g, ' ').trim()) throw new Error('网页提示词在提交前发生变化，生成尚未提交');
  const send = await control(sendPattern, '网页生成按钮未就绪，请检查提示词和参考图');
  const flowProject = job.provider === 'google-flow' ? canonicalSource(tab.url()) : null;
  if (job.provider === 'google-flow' && !flowProject) throw new Error('Flow 尚未进入独立生成项目');
  sending = true;
  await send.click();
  const deadline = Date.now() + 23000;
  do {
    const { tree } = await snapshot(tab);
    if (flowProject) {
      if (/正在生成|Generating|Creating|生成中|progressbar/i.test(tree) || !tree.includes(job.prompt.slice(0, 28))) {
        return { state: 'submitted', sourceUrl: flowProject };
      }
    } else {
      const sourceUrl = canonicalSource(tab.url());
      if (sourceUrl) return { state: 'submitted', sourceUrl };
    }
    await sleep(700);
  } while (Date.now() < deadline);
  throw new Error('未能确认网页是否收到生成请求，请先核对原网页');
}

async function downloadOriginal(button, videoMenu = false) {
  const event = tab.waitForEvent('download', { timeout: 20000 }).catch(() => null);
  await button.click();
  if (videoMenu) {
    const quality = await find(/menuitem "(?:[^"]*原始大小[^"]*|[^"]*Original size[^"]*|720p[^"]*)" \[ref=(e\d+)\](?! \[disabled\])/i, 4500);
    if (quality) await quality.click();
  }
  const file = await event;
  if (!file) throw new Error('网页未成功下载文件，可重试回填');
  const filePath = await file.path();
  if (!filePath) throw new Error('Aside 没有返回下载文件');
  return { state: 'downloaded', path: filePath, name: file.suggestedFilename() };
}

async function download() {
  if (!job.sourceUrl || canonicalSource(job.sourceUrl) !== job.sourceUrl) throw new Error('生成会话的来源地址无效');
  tab = await openTab(job.sourceUrl);
  const deadline = Date.now() + 35000;
  do {
    const { tree } = await snapshot(tab);
    if (/已达到(?:图像|图片)|image generation limit|rate limit|生成失败|Couldn.t generate/i.test(tree)) {
      throw new Error('网页报告生成失败或达到生成限额，请查看原网页');
    }
    if (job.provider === 'gpt-web') {
      const image = tree.match(/button "(?:已生成图像|Generated image)[^"]*" \[ref=(e\d+)\]/)?.[1];
      if (image) {
        await tab.locator(image).click();
        const button = await control(/button "(?:下载|Download)" \[ref=(e\d+)\]/, 'GPT 原图查看器没有提供下载按钮');
        return downloadOriginal(button);
      }
    } else if (job.provider === 'gemini-web') {
      const button = tab.locator('button[aria-label="Download full size image"]');
      if (await button.count() === 1) return downloadOriginal(button);
    } else if (job.kind === 'video') {
      const tiles = await tab.evaluate(() => [...document.querySelectorAll('flow-grid-tile-container[role="group"]')].map(card => ({
        title: card.getAttribute('aria-label') ?? '',
        image: !!card.querySelector('img[alt="显示用户图片的图块"]'),
        pending: !!card.querySelector('[role="progressbar"]'),
      })));
      const videos = tiles.filter(card => card.title && !card.title.includes('workbench-reference-') && !card.image && !card.pending);
      if (videos.length === 1 && !/正在生成|生成中|Generating/.test(tree)) {
        await tab.getByRole('group', { name: videos[0].title, exact: true }).click();
        const button = await control(/button "下载媒体内容" \[ref=(e\d+)\]/, 'Flow 视频未提供下载入口');
        return downloadOriginal(button, true);
      }
    } else {
      const images = [...tree.matchAll(/group "([^"]+)"(?: \[ref=e\d+\])?:\s+(?:- generic [^\n]*\n\s+)?\s*- image "显示用户图片的图块"(?: \[ref=(e\d+)\])?/g)]
        .filter(match => !match[1].includes('workbench-reference-'));
      if (images.length === 1 && !/正在生成|生成中|Generating/.test(tree)) {
        const card = tab.getByRole('group', { name: images[0][1], exact: true });
        await card.click();
        await (await control(/button "下载媒体内容" \[ref=(e\d+)\]/, 'Flow 无法打开已生成图片的原图下载')).click();
        const original = await control(/menuitem "(?:[^"]*原始大小[^"]*|[^"]*Original size[^"]*)" \[ref=(e\d+)\](?! \[disabled\])/, 'Flow 未提供原始大小下载选项');
        return downloadOriginal(original);
      }
    }
    await sleep(1300);
  } while (Date.now() < deadline);
  return { state: 'pending' };
}

try {
  result = job.operation === 'submit' ? await submit() : await download();
} catch (error) {
  const detail = error instanceof Error ? error.message : '';
  result = {
    state: 'error',
    detail: /[\u4e00-\u9fa5]/.test(detail) ? detail.slice(0, 220) :
      (sending ? '网页提交状态不明，请先核对原网页' : 'Aside 网页操作未完成，请检查登录和页面提示'),
    mayHaveSubmitted: sending,
  };
} finally {
  if (tab) await closeTab(tab).catch(() => {});
}
console.log('WORKBENCH_WEB_IMAGE ' + JSON.stringify(result));
