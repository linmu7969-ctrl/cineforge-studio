import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildH3KeyframeConfig } from './keyframes.mjs';
import { understatedVideoPerformance } from './prompts.mjs';
import { findDepthControl, applyDepthTiming } from './camera-control.mjs';

const defaults = { provider: 'comfyui', baseUrl: 'http://127.0.0.1:8188', workflow: null,
  imageNodeId: '', imageInput: 'image', lastImageNodeId: '', lastImageInput: 'image', promptNodeId: '', promptInput: 'text', apiKey: '' };
const media = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.gif': 'image/gif',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const webmDocType = Buffer.from('4282847765626d', 'hex');
const activeStates = new Set(['submitting', 'queued', 'running', 'needs_review']);
const now = () => new Date().toISOString();
const load = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
function save(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
function endpoint(baseUrl, path) { return new URL(`${baseUrl.replace(/\/$/, '')}/${path}`); }
function validateConfig(value) {
  if (value.provider !== 'comfyui') throw new Error('目前支持本地或远端 ComfyUI 接口');
  let url;
  try { url = new URL(value.baseUrl); } catch { throw new Error('请输入有效的 ComfyUI 地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('ComfyUI 地址应为 HTTP(S) 地址，凭据请填写在 API Key 中');
  value.baseUrl = url.href.replace(/\/$/, '');
  for (const key of ['imageNodeId', 'imageInput', 'lastImageNodeId', 'lastImageInput', 'promptNodeId', 'promptInput', 'apiKey']) {
    if (typeof value[key] !== 'string' || value[key].length > 4096) throw new Error('视频接口配置无效');
  }
  if (/\r|\n/.test(value.apiKey)) throw new Error('API Key 不能包含换行');
  if (value.workflow !== null) {
    const nodes = value.workflow;
    if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes) || !Object.keys(nodes).length ||
      Object.values(nodes).some((node) => !node || typeof node.class_type !== 'string' || !node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs))) {
      throw new Error('请导入 ComfyUI 的 Export (API) 格式工作流 JSON');
    }
    if (JSON.stringify(nodes).length > 900_000) throw new Error('工作流超过 900 KB');
    if (!value.imageNodeId || !Object.hasOwn(nodes[value.imageNodeId]?.inputs || {}, value.imageInput)) throw new Error('请选择接收参考图的节点 ID 和输入字段');
    if (value.lastImageNodeId) {
      if (value.imageNodeId === value.lastImageNodeId) throw new Error('首尾帧必须使用两个不同的节点');
      if (nodes[value.imageNodeId].class_type !== 'LoadImage' || nodes[value.lastImageNodeId]?.class_type !== 'LoadImage') throw new Error('首尾帧必须映射到 LoadImage 节点');
      if (!Object.hasOwn(nodes[value.lastImageNodeId].inputs, value.lastImageInput)) throw new Error('尾帧输入字段不存在');
      const overwritesFirst = value.promptNodeId === value.imageNodeId && value.promptInput === value.imageInput;
      const overwritesLast = value.promptNodeId === value.lastImageNodeId && value.promptInput === value.lastImageInput;
      if (overwritesFirst || overwritesLast) throw new Error('提示词字段不能与首尾帧输入重叠');
    }
    if (value.promptNodeId && !Object.hasOwn(nodes[value.promptNodeId]?.inputs || {}, value.promptInput)) throw new Error('提示词节点或输入字段不存在');
    findDepthControl(nodes);
  }
  return value;
}
export function singleFrameConfig(config) {
  const next = structuredClone(config);
  const nodeId = next.lastImageNodeId;
  if (!nodeId) return next;
  delete next.workflow[nodeId];
  for (const node of Object.values(next.workflow || {})) {
    if (!node?.inputs) continue;
    for (const [key, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && String(value[0]) === String(nodeId)) delete node.inputs[key];
    }
  }
  next.lastImageNodeId = '';
  return next;
}

function fitH3Aspect(workflow, aspect) {
  const [w, h] = String(aspect || '').split(':').map(Number);
  if (!(w > 0 && h > 0 && Number.isFinite(w / h))) return;
  for (const node of Object.values(workflow)) {
    if (node.class_type !== 'MiniMaxH3ImageToVideo') continue;
    const { width, height } = node.inputs;
    if (!(typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0)) continue;
    const pixels = width * height;
    node.inputs.width = Math.max(32, Math.round(Math.sqrt(pixels * w / h) / 32) * 32);
    node.inputs.height = Math.max(32, Math.round(Math.sqrt(pixels * h / w) / 32) * 32);
  }
}

function isNodeLink(workflow, value) {
  return Array.isArray(value) && value.length === 2 && workflow[value[0]] && Number.isInteger(value[1]) && value[1] >= 0;
}

function restoreH3Prompt(workflow, frozenWorkflow) {
  const restored = new Set();
  const restore = link => {
    if (!isNodeLink(frozenWorkflow, link) || restored.has(String(link[0]))) return;
    const id = String(link[0]);
    if (workflow[id] && workflow[id].class_type !== frozenWorkflow[id].class_type)
      throw new Error(`视频工作流节点编号 ${id} 冲突，请重新确认流程后再恢复原任务`);
    restored.add(id);
    workflow[id] = structuredClone(frozenWorkflow[id]);
    for (const value of Object.values(workflow[id].inputs)) restore(value);
  };
  for (const [id, node] of Object.entries(workflow)) {
    const frozen = frozenWorkflow[id];
    if (node.class_type !== 'MiniMaxH3ImageToVideo' || frozen?.class_type !== node.class_type) continue;
    node.inputs.width = frozen.inputs.width;
    node.inputs.height = frozen.inputs.height;
    node.inputs.prompt = structuredClone(frozen.inputs.prompt);
    restore(node.inputs.prompt);
  }
}

function applyVideoPrompt(config, prompt, checkH3 = true) {
  const h3 = Object.values(config.workflow).filter(node => node.class_type === 'MiniMaxH3ImageToVideo');
  if (prompt && (!checkH3 || !h3.length || prompt.trim())) config.workflow[config.promptNodeId].inputs[config.promptInput] = prompt;
  if (checkH3 && h3.some(node => {
    const value = node.inputs.prompt;
    if (typeof value === 'string') return !value.trim();
    if (!isNodeLink(config.workflow, value)) return true;
    // Inspect direct native constants only; dynamic string nodes execute in ComfyUI.
    const source = config.workflow[value[0]];
    return ['PrimitiveString', 'PrimitiveStringMultiline'].includes(source.class_type) &&
      typeof source.inputs.value === 'string' && !source.inputs.value.trim();
  })) throw new Error('H3 视频动作提示词不能为空，请填写人物动作与运镜，或在工作流中保留有效提示词');
  if (checkH3) for (const node of h3) {
    const value = node.inputs.prompt;
    if (typeof value !== 'string' || value.includes(understatedVideoPerformance)) continue;
    const soundscape = value.search(/^overall_soundscape:/m);
    node.inputs.prompt = soundscape < 0 ? value + '\n' + understatedVideoPerformance
      : value.slice(0, soundscape) + understatedVideoPerformance + '\n\n' + value.slice(soundscape);
  }
}

function endpointsPreset(config) {
  return {
    provider: config.provider, baseUrl: config.baseUrl, workflow: structuredClone(config.workflow),
    imageNodeId: config.imageNodeId, imageInput: config.imageInput,
    lastImageNodeId: config.lastImageNodeId, lastImageInput: config.lastImageInput,
    promptNodeId: config.promptNodeId, promptInput: config.promptInput,
  };
}

function canRetryPair(job) {
  return !job.promptId && (job.status === 'cancelled' || (job.status === 'failed' && job.uploadRetryable === true));
}
function publicJob(job) {
  const { connection: _connection, workflow: _workflow, uploadRetryable: _uploadRetryable, ...value } = job;
  return structuredClone(job.sequenceId ? { ...value, retryable: canRetryPair(job) } : value);
}

function viewPath(file) {
  return `view?${new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })}`;
}

function byteRange(range, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !Number(match[2]))) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

async function hasVideoSignature(path, mime, size) {
  const header = Buffer.alloc(Math.min(size, 4096));
  const file = await open(path, 'r');
  try { await file.read(header, 0, header.length, 0); }
  finally { await file.close(); }
  if (mime === 'video/mp4') {
    return size >= 16 && header.toString('ascii', 4, 8) === 'ftyp' && header.readUInt32BE(0) >= 16 && header.readUInt32BE(0) < size;
  }
  return size >= 8 && header.readUInt32BE(0) === 0x1a45dfa3 && header.includes(webmDocType);
}

export class VideoBridge {
  #submissions = new Map();
  #polls = new Map();

  constructor({ store, sceneBridge, fetchImpl = fetch }) {
    this.store = store;
    this.sceneBridge = sceneBridge;
    this.fetch = fetchImpl;
    this.directory = join(store.root, 'video');
    mkdirSync(this.directory, { recursive: true });
    this.configPath = join(this.directory, 'config.json');
    this.endpointsPath = join(this.directory, 'endpoints.json');
    this.jobsPath = join(this.directory, 'jobs.json');
    this.archiveDirectory = join(this.directory, 'outputs');
    this.config = { ...defaults, ...load(this.configPath, {}) };
    this.endpoints = load(this.endpointsPath, null);
    if (!this.endpoints?.lastImageNodeId) this.endpoints = null;
    if (this.config.lastImageNodeId) this.#rememberEndpoints(this.config);
    else if (!this.endpoints) this.#seedEndpoints();
    this.jobs = load(this.jobsPath, []);
    for (const job of this.jobs) if (job.status === 'submitting') {
      job.status = 'needs_review'; job.detail = '提交过程中服务退出，请先核对 ComfyUI 队列，避免重复生成';
    }
    if (this.jobs.length) save(this.jobsPath, this.jobs);
  }

  getConfig() {
    const { apiKey, ...value } = this.config;
    return structuredClone({
      ...value, hasApiKey: Boolean(apiKey), configured: Boolean(value.workflow),
      endpointsReady: Boolean(value.lastImageNodeId || this.endpoints?.lastImageNodeId),
      cameraControl: Boolean(findDepthControl(value.workflow)),
    });
  }

  #rememberEndpoints(config) {
    if (!config?.lastImageNodeId) return;
    const preset = endpointsPreset(config);
    save(this.endpointsPath, preset);
    this.endpoints = structuredClone(preset);
  }

  #seedEndpoints() {
    const backup = join(this.store.root, 'douyin_ref_frames', 'video_config_backup.json');
    if (!existsSync(backup)) return;
    try {
      const value = JSON.parse(readFileSync(backup, 'utf8'));
      const candidate = { ...defaults, ...value, apiKey: typeof value.apiKey === 'string' ? value.apiKey : '' };
      if (!candidate.lastImageNodeId) return;
      validateConfig(candidate);
      this.#rememberEndpoints(candidate);
    } catch { /* The backup is optional and must not change the live video config. */ }
  }

  configure(values) {
    const next = { ...this.config };
    for (const key of Object.keys(defaults)) if (Object.hasOwn(values, key)) next[key] = values[key];
    validateConfig(next);
    save(this.configPath, next); this.config = structuredClone(next);
    if (next.lastImageNodeId) this.#rememberEndpoints(next);
    return this.getConfig();
  }

  async request(connection, path, options = {}) {
    const { timeoutMs = 30_000, ...requestOptions } = options;
    const headers = new Headers(options.headers);
    if (connection.apiKey) headers.set('Authorization', `Bearer ${connection.apiKey}`);
    return this.fetch(endpoint(connection.baseUrl, path), { ...requestOptions, headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  }

  async json(connection, path, options) {
    const response = await this.request(connection, path, options);
    let value;
    try { value = await response.json(); } catch { throw new Error(`ComfyUI 返回了非 JSON 响应（HTTP ${response.status}）`); }
    if (!response.ok || value.error) {
      const detail = typeof value.error === 'string' ? value.error : value.error?.message;
      throw Object.assign(new Error(`ComfyUI 请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`), { rejected: true, httpStatus: response.status });
    }
    return value;
  }

  async status() {
    try {
      const stats = await this.json(this.config, 'system_stats', { timeoutMs: 3_000 });
      if (!stats.system || !Array.isArray(stats.devices)) throw new Error('接口没有返回 ComfyUI 系统信息');
      const control = findDepthControl(this.config.workflow);
      if (control) {
        await this.#checkControlModel(this.config, control);
        return { ready: true, state: 'ready', configured: true, cameraControl: true, detail: 'ComfyUI 已连接，Blender 逐帧深度运镜控制已就绪；生成仍须核对轨迹' };
      }
      return { ready: true, state: 'ready', configured: Boolean(this.config.workflow), detail: this.config.workflow ? 'ComfyUI 已连接，可提交已确认成图' : 'ComfyUI 已连接，请导入视频工作流（API 格式）' };
    } catch (error) {
      return { ready: false, state: 'connection_failed', configured: Boolean(this.config.workflow), detail: `ComfyUI 未连接：${error.message}` };
    }
  }

  async #checkControlModel(connection, control) {
    const info = await this.json(connection, 'object_info/ModelPatchLoader');
    const names = info.ModelPatchLoader?.input?.required?.name?.[0];
    const matches = Array.isArray(names) ? names.filter(name => name.replaceAll('\\', '/').split('/').at(-1) === control.modelPatch.replaceAll('\\', '/').split('/').at(-1)) : [];
    if (names?.includes(control.modelPatch)) return control.modelPatch;
    if (matches.length === 1) return matches[0];
    throw new Error(`缺少或存在多个同名 H3 运镜控制权重：${control.modelPatch}`);
  }

  findJob(id) {
    const job = this.jobs.find((value) => value.id === id);
    if (!job) throw new Error('视频任务不存在');
    return job;
  }
  listJobs(shotId) { return this.jobs.filter((job) => !shotId || job.shotId === shotId).map(publicJob).reverse(); }
  persist(job, values) { Object.assign(job, values, { updatedAt: now() }); save(this.jobsPath, this.jobs); return publicJob(job); }

  #submissionConfig(prompt) {
    const config = validateConfig(structuredClone(this.config));
    if (!config.workflow) throw new Error('请先导入 ComfyUI 视频工作流（API 格式）');
    if (typeof prompt !== 'string' || prompt.length > 50_000) throw new Error('视频提示词无效或过长');
    if (prompt && !config.promptNodeId && (prompt.trim() ||
      !Object.values(config.workflow).some(node => node.class_type === 'MiniMaxH3ImageToVideo'))) throw new Error('请先配置工作流的提示词节点');
    if (this.jobs.some((job) => activeStates.has(job.status))) throw new Error('已有视频任务运行中或等待核对，请先查看原任务');
    return config;
  }

  #runtimeConfig(prompt, mode) {
    const live = this.#submissionConfig(prompt);
    if (mode === 'first') return singleFrameConfig(live);
    if (live.lastImageNodeId) return live;
    if (!this.endpoints?.lastImageNodeId) throw new Error('请先配置尾帧 LoadImage 节点');
    return validateConfig({
      ...structuredClone(this.endpoints),
      provider: live.provider, baseUrl: live.baseUrl, apiKey: live.apiKey,
    });
  }

  async submit(shotId, { prompt = '' } = {}) {
    const shot = this.store.getShot(shotId);
    if (shot.videoMode === 'keyframes') throw new Error('这个镜头是多关键帧模式，请在制作面板确认全部关键帧');
    if (shot.videoMode === 'endpoints') throw new Error('这个镜头是首尾帧模式，请在首尾帧面板确认两张成图');
    const config = this.#runtimeConfig(prompt, 'first');
    if (shot.status !== 'completed' || !shot.actorAssetId || shot.approvedSceneVersion !== shot.sceneVersion) throw new Error('请先确认当前版本的成图，再生成视频');
    const asset = this.store.getAsset(shot.actorAssetId), box = this.store.getWhitebox(shotId);
    const inputs = { assetId: asset.id, assetSha256: asset.sha256, sceneVersion: shot.sceneVersion, prompt,
      motionJson: box ? structuredClone(box.snapshot) : null, motionApplied: false };
    return this.#enqueue({ shotId, config, inputs, assets: [asset] });
  }

  #checkPairVersions(shotId, { sceneVersion, whiteboxRevision }) {
    if (this.store.getShot(shotId).sceneVersion !== sceneVersion) throw new Error('空景版本已变化，请重新确认首尾帧');
    const box = this.store.getWhitebox(shotId);
    if (!box || box.revision !== whiteboxRevision) throw new Error('白模版本已变化，请重新确认首尾帧');
    return box;
  }

  async submitPair(shotId, { firstAssetId, lastAssetId, prompt = '', sceneVersion, whiteboxRevision, sequenceId } = {}) {
    if (typeof sequenceId !== 'string' || !sequenceId.trim() || sequenceId.length > 256) throw new Error('首尾帧制作序列 ID 无效');
    if (typeof firstAssetId !== 'string' || typeof lastAssetId !== 'string' || !firstAssetId || !lastAssetId || firstAssetId === lastAssetId) {
      throw new Error('请提供两张不同的首尾帧原图');
    }
    const frozen = { firstAssetId, lastAssetId, prompt, sceneVersion, whiteboxRevision };
    const existing = this.jobs.find((job) => job.sequenceId === sequenceId);
    if (existing) {
      if (existing.shotId !== shotId || Object.entries(frozen).some(([key, value]) => existing.inputs[key] !== value)) {
        throw new Error('该首尾帧序列已有提交记录，请核对原任务');
      }
      const pending = this.#submissions.get(sequenceId);
      if (pending) return pending;
      if (!canRetryPair(existing)) return publicJob(existing);
    }
    const config = this.#runtimeConfig(prompt, 'endpoints');
    const box = this.#checkPairVersions(shotId, frozen);
    const first = this.store.getAsset(firstAssetId), last = this.store.getAsset(lastAssetId);
    if (first?.provenance?.originalVerified !== true || last?.provenance?.originalVerified !== true) throw new Error('首尾帧都需要已验证的下载原图');
    if (existing && (existing.inputs.firstAssetSha256 !== first.sha256 || existing.inputs.lastAssetSha256 !== last.sha256)) {
      throw new Error('首尾帧原图内容已变化，请重新确认');
    }
    const inputs = existing?.inputs ?? { ...frozen, firstAssetSha256: first.sha256, lastAssetSha256: last.sha256,
      motionJson: structuredClone({ ...box.snapshot, ...(box.cameraPath ? { cameraPath: box.cameraPath } : {}) }), motionApplied: false };
    const pending = this.#enqueue({ shotId, config, inputs, assets: [first, last], sequenceId, existing });
    this.#submissions.set(sequenceId, pending);
    try { return await pending; }
    finally { this.#submissions.delete(sequenceId); }
  }

  async submitStill(shotId, { assetId, prompt = '', sceneVersion, whiteboxRevision, sequenceId } = {}) {
    if (typeof sequenceId !== 'string' || !sequenceId.trim() || sequenceId.length > 256) throw new Error('首尾帧制作序列 ID 无效');
    if (typeof assetId !== 'string' || !assetId) throw new Error('请提供已确认的首帧原图');
    const frozen = { assetId, prompt, sceneVersion, whiteboxRevision };
    const existing = this.jobs.find((job) => job.sequenceId === sequenceId);
    if (existing) {
      if (existing.shotId !== shotId || Object.entries(frozen).some(([key, value]) => existing.inputs[key] !== value)) {
        throw new Error('该首尾帧序列已有提交记录，请核对原任务');
      }
      const pending = this.#submissions.get(sequenceId);
      if (pending) return pending;
      if (!canRetryPair(existing)) return publicJob(existing);
    }
    const config = this.#runtimeConfig(prompt, 'first');
    const box = this.#checkPairVersions(shotId, frozen);
    const first = this.store.getAsset(assetId);
    if (first?.provenance?.originalVerified !== true) throw new Error('首帧需要已验证的下载原图');
    if (existing && existing.inputs.assetSha256 !== first.sha256) throw new Error('首帧原图内容已变化，请重新确认');
    const inputs = existing?.inputs ?? { ...frozen, assetSha256: first.sha256,
      motionJson: structuredClone({ ...box.snapshot, ...(box.cameraPath ? { cameraPath: box.cameraPath } : {}) }), motionApplied: false };
    const pending = this.#enqueue({ shotId, config, inputs, assets: [first], sequenceId, existing });
    this.#submissions.set(sequenceId, pending);
    try { return await pending; }
    finally { this.#submissions.delete(sequenceId); }
  }

  async submitKeyframes(shotId, { frames, prompt = '', sceneVersion, whiteboxRevision, sequenceId, dryRun = false } = {}) {
    if (typeof sequenceId !== 'string' || !sequenceId.trim() || sequenceId.length > 256) throw new Error('关键帧制作序列 ID 无效');
    if (typeof dryRun !== 'boolean') throw new Error('dryRun 须为布尔值');
    if (!Array.isArray(frames) || frames.some(f => !f || typeof f.assetId !== 'string' || !f.assetId) ||
      new Set(frames.map(f => f.assetId)).size !== frames.length) throw new Error('请提供不同的关键帧原图');
    const frozen = { frames: frames.map(({ assetId, frame }) => ({ assetId, frame })), prompt, sceneVersion, whiteboxRevision };
    const existing = dryRun ? null : this.jobs.find(job => job.sequenceId === sequenceId);
    if (existing) {
      if (existing.shotId !== shotId || Object.entries(frozen).some(([key, value]) => JSON.stringify(existing.inputs[key]) !== JSON.stringify(value))) {
        throw new Error('该关键帧序列已有提交记录，请核对原任务');
      }
      const pending = this.#submissions.get(sequenceId);
      if (pending) return pending;
      if (!canRetryPair(existing)) return publicJob(existing);
    }
    const box = this.#checkPairVersions(shotId, frozen);
    const assets = frames.map(f => this.store.getAsset(f.assetId));
    if (assets.some(asset => asset?.provenance?.originalVerified !== true)) throw new Error('关键帧都需要已验证的下载原图');
    const hashes = assets.map(asset => asset.sha256);
    if (existing && JSON.stringify(existing.inputs.assetSha256s) !== JSON.stringify(hashes)) throw new Error('关键帧原图内容已变化，请重新确认');
    // Start from the live first-frame workflow; this also works when endpoints were never configured.
    const base = this.#submissionConfig(prompt);
    if (existing) restoreH3Prompt(base.workflow, existing.workflow);
    const config = buildH3KeyframeConfig(base, frames.map((f, i) => ({
      frame: f.frame, image: `tunseng-${assets[i].id}${extname(assets[i].path)}`,
    })));
    if (dryRun) {
      applyVideoPrompt(config, prompt);
      fitH3Aspect(config.workflow, this.store.getShot(shotId).aspect);
      return { dryRun: true, prompt: config.workflow, keyframes: config.keyframes,
        note: '仅拼装 JSON，图片名为待上传名称；没有上传图片或提交 ComfyUI 队列' };
    }
    const inputs = existing?.inputs ?? { ...frozen, assetSha256s: hashes, keyframes: config.keyframes,
      motionJson: structuredClone({ ...box.snapshot, ...(box.cameraPath ? { cameraPath: box.cameraPath } : {}) }), motionApplied: true };
    const pending = this.#enqueue({ shotId, config, inputs, assets, sequenceId, existing });
    this.#submissions.set(sequenceId, pending);
    try { return await pending; }
    finally { this.#submissions.delete(sequenceId); }
  }

  async #enqueue({ shotId, config, inputs, assets, sequenceId, existing }) {
    if (existing?.cameraControl) {
      config.workflow = structuredClone(existing.workflow);
      if (existing.cameraControl.imageNodeIds) config.keyframeImageNodeIds = [...existing.cameraControl.imageNodeIds];
      if (config.keyframes) config.keyframes = structuredClone(existing.inputs.keyframes);
    }
    if (!existing) fitH3Aspect(config.workflow, this.store.getShot(shotId).aspect);
    else restoreH3Prompt(config.workflow, existing.workflow);
    const frozenH3Prompt = existing && Object.values(config.workflow).some(node => node.class_type === 'MiniMaxH3ImageToVideo');
    if (!frozenH3Prompt) applyVideoPrompt(config, inputs.prompt, !existing);
    const start = { status: 'submitting', detail: config.keyframeImageNodeIds ? '正在上传已确认的关键帧原图' : sequenceId ? (assets.length > 1 ? '正在上传已确认的首尾帧原图' : '正在上传已确认的首帧原图') : '正在上传已确认成图',
      connection: { baseUrl: config.baseUrl, apiKey: config.apiKey }, workflow: config.workflow,
      ...(sequenceId ? { uploadRetryable: false } : {}) };
    const job = existing ?? { id: randomUUID(), shotId, ...(sequenceId ? { sequenceId } : {}), promptId: null,
      createdAt: now(), updatedAt: now(), inputs, outputs: [], ...start };
    if (existing) this.persist(job, start);
    else {
      const jobs = [...this.jobs, job];
      save(this.jobsPath, jobs);
      this.jobs = jobs;
    }
    let uploading = false, attempted = false;
    try {
      const control = findDepthControl(job.workflow);
      if (control) {
        uploading = true;
        const modelName = await this.#checkControlModel(job.connection, control);
        const modelNode = Object.values(job.workflow).find(node => node.class_type === 'ModelPatchLoader' && node.inputs.name === control.modelPatch);
        modelNode.inputs.name = modelName;
        if (!job.cameraControl) {
          const box = this.store.getWhitebox(shotId);
          if (!box || !this.sceneBridge?.captureControlVideo) throw new Error('深度运镜需要先保存 Blender 白膜和相机轨道');
          this.persist(job, { detail: '正在按 Blender 原时间导出逐帧深度与相机参数' });
          const captured = await this.sceneBridge.captureControlVideo(shotId, { expectedRevision: box.revision,
            output: join(this.directory, 'control', job.id), width: control.width, height: control.height });
          this.persist(job, { cameraControl: { ...captured, method: 'blender-depth-video',
            ...(config.keyframeImageNodeIds ? { imageNodeIds: [...config.keyframeImageNodeIds] } : {}) } });
        }
        const captured = job.cameraControl;
        if (!existsSync(captured.path) || !existsSync(captured.manifestPath) ||
          await fileDigest(captured.path) !== captured.sha256 || await fileDigest(captured.manifestPath) !== captured.manifestSha256)
          throw new Error('冻结的运镜控制视频或相机参数已变化，请重新确认');
        config.workflow = job.workflow;
        applyDepthTiming(config, captured.timing);
        const form = new FormData();
        form.set('image', new Blob([readFileSync(captured.path)], { type: 'video/mp4' }), `tunseng-${job.id}-depth.mp4`);
        form.set('type', 'input'); form.set('overwrite', 'false');
        const uploaded = await this.json(job.connection, 'upload/image', { method: 'POST', body: form });
        if (!uploaded.name || typeof uploaded.name !== 'string') throw new Error('ComfyUI 没有确认深度视频上传');
        job.workflow[control.videoNodeId].inputs.file = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
        inputs.motionApplied = true;
        inputs.controlTiming = captured.timing;
        if (config.keyframes) inputs.keyframes = structuredClone(config.keyframes);
        this.persist(job, { inputs, workflow: job.workflow });
        uploading = false;
      }
      const forms = assets.map((asset, index) => {
        const form = new FormData();
        const suffix = config.keyframeImageNodeIds ? `-key${index}` : sequenceId ? (index === 0 ? '-first' : '-last') : '';
        form.set('image', new Blob([readFileSync(asset.path)], { type: asset.mime }), `tunseng-${job.id}${suffix}${extname(asset.path)}`);
        form.set('type', 'input'); form.set('overwrite', 'false');
        return form;
      });
      for (const [index, form] of forms.entries()) {
        uploading = true;
        const uploaded = await this.json(job.connection, 'upload/image', { method: 'POST', body: form });
        if (!uploaded.name || typeof uploaded.name !== 'string') throw new Error('ComfyUI 没有确认参考图上传成功');
        uploading = false;
        const nodeId = config.keyframeImageNodeIds?.[index] ?? (index === 0 ? config.imageNodeId : config.lastImageNodeId);
        const input = index === 0 ? config.imageInput : config.keyframeImageNodeIds ? 'image' : config.lastImageInput;
        job.workflow[nodeId].inputs[input] = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
      }
      if (sequenceId) this.#checkPairVersions(shotId, inputs);
      if (job.cameraControl) {
        const box = this.store.getWhitebox(shotId);
        if (!box || box.revision !== job.cameraControl.whiteboxRevision || this.store.getShot(shotId).sceneVersion !== inputs.sceneVersion ||
          (box.blendPath && await fileDigest(box.blendPath) !== job.cameraControl.blendHash))
          throw new Error('上传期间白膜或镜头版本已变化，未提交旧轨迹');
      }
      this.persist(job, { detail: job.cameraControl ? '正在提交 Blender 逐帧深度控制工作流，保持原相机速度' : config.keyframeImageNodeIds ? '正在提交 H3 多关键帧引导工作流' : '正在向 ComfyUI 提交工作流；运镜轨迹仅归档，未注入模型' });
      attempted = true;
      const submitted = await this.json(job.connection, 'prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: job.workflow, client_id: job.id }) });
      if (!submitted.prompt_id || typeof submitted.prompt_id !== 'string') throw new Error('ComfyUI 没有返回 prompt_id，请核对队列');
      return this.persist(job, { promptId: submitted.prompt_id, status: 'queued', detail: job.cameraControl ? '已进入队列；Blender 深度视频已按24fps注入控制节点，成片仍须核对轨迹' : config.keyframeImageNodeIds ? '已进入 ComfyUI 队列；关键帧已按时间注入 H3' : '已进入 ComfyUI 队列；运镜轨迹未注入模型' });
    } catch (error) {
      const responseMayBeLost = sequenceId && (error.httpStatus >= 500 || error.httpStatus === 408);
      const uploadRetryable = uploading && (!error.rejected || responseMayBeLost || error.httpStatus === 429);
      this.persist(job, { status: attempted && (!error.rejected || responseMayBeLost) ? 'needs_review' : 'failed', detail: error.message,
        ...(sequenceId ? { uploadRetryable } : {}) });
      throw error;
    }
  }

  async poll(id) {
    const job = this.findJob(id);
    if (!job.sequenceId) return this.#pollJob(job);
    const existing = this.#polls.get(id);
    if (existing) return existing;
    const pending = this.#pollJob(job);
    this.#polls.set(id, pending);
    try { return await pending; }
    finally { this.#polls.delete(id); }
  }

  async #pollJob(job) {
    const recover = job.sequenceId && job.status === 'needs_review' && !job.promptId;
    if ((!job.promptId && !recover) || ['completed', 'failed'].includes(job.status)) return publicJob(job);
    let history = job.promptId ? (await this.json(job.connection, `history/${encodeURIComponent(job.promptId)}`))[job.promptId] : null;
    if (!history) {
      const queue = await this.json(job.connection, 'queue');
      // ComfyUI queue and history prompt tuples carry extra data in the fourth field.
      const matches = (row) => recover ? typeof row?.[1] === 'string' && row[3]?.client_id === job.id : row[1] === job.promptId;
      const running = queue.queue_running?.find(matches);
      const queued = queue.queue_pending?.find(matches);
      if (running || queued) return this.persist(job, {
        promptId: (running ?? queued)[1], status: running ? 'running' : 'queued', detail: running ? 'ComfyUI 正在生成' : 'ComfyUI 排队中',
      });
      if (!recover) return this.persist(job, { status: 'needs_review', detail: '任务不在队列或历史中，请在 ComfyUI 核对' });
      const recent = await this.json(job.connection, 'history?max_items=100');
      const original = Object.entries(recent).find(([id, entry]) => entry?.prompt?.[1] === id && matches(entry.prompt));
      if (!original) return publicJob(job);
      this.persist(job, { promptId: original[0] });
      history = original[1];
    }
    if (history.status?.status_str === 'error' || history.status?.messages?.some(([kind]) => kind === 'execution_error' || kind === 'execution_interrupted')) {
      return this.persist(job, { status: 'failed', detail: 'ComfyUI 工作流执行失败，请查看 ComfyUI 节点错误' });
    }
    const outputs = [];
    for (const node of Object.values(history.outputs || {})) for (const group of Object.values(node || {})) {
      if (!Array.isArray(group)) continue;
      for (const file of group) {
        if (!file || typeof file.filename !== 'string' || !media[extname(file.filename).toLowerCase()]) continue;
        const output = { filename: file.filename, subfolder: typeof file.subfolder === 'string' ? file.subfolder : '', type: file.type || 'output', mime: media[extname(file.filename).toLowerCase()] };
        if (!['output', 'temp'].includes(output.type)) continue;
        if (job.sequenceId && !output.mime.startsWith('video/')) continue;
        if (!outputs.some((value) => value.filename === output.filename && value.subfolder === output.subfolder && value.type === output.type)) outputs.push(output);
      }
    }
    if (history.status?.completed || history.status?.status_str === 'success') {
      if (job.sequenceId) {
        if (!outputs.length) return this.persist(job, { status: 'failed', detail: '工作流已结束，但没有 MP4 或 WebM 视频输出' });
        try {
          mkdirSync(this.archiveDirectory, { recursive: true });
          for (const [index, file] of outputs.entries()) await this.#archiveOutput(job, file, index);
        } catch (error) {
          return this.persist(job, { status: 'needs_review', detail: `视频已生成，归档待核对：${error.message}` });
        }
      }
      return this.persist(job, { status: outputs.length ? 'completed' : 'failed', outputs, detail: outputs.length ? '生成完成；可预览或下载输出' : '工作流已结束，但没有可读取的视频或图片输出' });
    }
    return this.persist(job, { status: 'running', detail: 'ComfyUI 正在生成' });
  }

  #archivePath(job, file, index) {
    return join(this.archiveDirectory, `${job.id}-${index}${extname(file.filename).toLowerCase()}`);
  }

  async #archiveOutput(job, file, index) {
    const response = await this.request(job.connection, viewPath(file), { headers: { 'Accept-Encoding': 'identity' }, timeoutMs: 300_000 });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error(`读取完整 ComfyUI 视频失败（HTTP ${response.status}）`);
    }
    const path = this.#archivePath(job, file, index), temporary = `${path}.${randomUUID()}.part`;
    try {
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { mode: 0o600, flags: 'wx' }));
      const { size } = await stat(temporary);
      const length = response.headers.get('Content-Length');
      if ((length !== null && Number(length) !== size) || !await hasVideoSignature(temporary, file.mime, size)) {
        throw new Error(`ComfyUI 输出 ${file.filename} 的视频格式或长度无效`);
      }
      await rename(temporary, path);
      Object.assign(file, { archived: true, bytes: size });
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async output(id, index, { range } = {}) {
    const job = this.findJob(id), file = job.outputs[index];
    if (job.status !== 'completed' || !Number.isInteger(index) || index < 0 || !file) throw new Error('视频输出不存在');
    const headers = new Headers({ 'Content-Type': file.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (file.archived) {
      const path = this.#archivePath(job, file, index);
      const { size } = await stat(path);
      if (size !== file.bytes) throw new Error('本地视频归档长度已变化');
      headers.set('Accept-Ranges', 'bytes');
      const bounds = range ? byteRange(range, size) : null;
      if (range && !bounds) {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      if (bounds) headers.set('Content-Range', `bytes ${bounds.start}-${bounds.end}/${size}`);
      headers.set('Content-Length', String(bounds ? bounds.end - bounds.start + 1 : size));
      return new Response(Readable.toWeb(createReadStream(path, bounds ?? {})), { status: bounds ? 206 : 200, headers });
    }
    const response = await this.request(job.connection, viewPath(file), { headers: range ? { Range: range } : {}, timeoutMs: 300_000 });
    if (![200, 206].includes(response.status)) throw new Error(`读取 ComfyUI 输出失败（HTTP ${response.status}）`);
    for (const key of ['Content-Length', 'Content-Range', 'Accept-Ranges']) if (response.headers.has(key)) headers.set(key, response.headers.get(key));
    return new Response(response.body, { status: response.status, headers });
  }

  async control(id, kind, { range } = {}) {
    const job = this.findJob(id), captured = job.cameraControl;
    if (!captured || !['control', 'camera'].includes(kind)) throw new Error('此任务没有 Blender 深度运镜参考');
    const path = kind === 'control' ? captured.path : captured.manifestPath;
    const filename = kind === 'control' ? 'blender-depth.mp4' : 'camera-poses.json';
    if (resolve(path) !== resolve(this.directory, 'control', id, filename)) throw new Error('运镜参考路径无效');
    const { size } = await stat(path), bounds = range ? byteRange(range, size) : null;
    const headers = new Headers({ 'Content-Type': kind === 'control' ? 'video/mp4' : 'application/json',
      'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' });
    if (range && !bounds) { headers.set('Content-Range', `bytes */${size}`); return new Response(null, { status: 416, headers }); }
    headers.set('Content-Length', String(bounds ? bounds.end - bounds.start + 1 : size));
    if (bounds) headers.set('Content-Range', `bytes ${bounds.start}-${bounds.end}/${size}`);
    return new Response(Readable.toWeb(createReadStream(path, bounds ?? {})), { status: bounds ? 206 : 200, headers });
  }

  motion(id) { return structuredClone(this.findJob(id).inputs.motionJson); }

  resolve(id, resolution) {
    const job = this.findJob(id);
    if (this.#polls.has(id)) throw new Error('视频任务正在核对，请稍后再确认');
    if (job.status !== 'needs_review' || !['not_submitted', 'failed_confirmed'].includes(resolution)) throw new Error('请先核对原任务，确认未提交或已明确失败');
    if (job.sequenceId && job.promptId && resolution === 'not_submitted') throw new Error('ComfyUI 已提交该任务，请核对原任务');
    return this.persist(job, { status: resolution === 'not_submitted' ? 'cancelled' : 'failed', detail: resolution === 'not_submitted' ? '用户已核对未提交' : '用户已核对失败' });
  }
}
