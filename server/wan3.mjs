import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';

const defaults = { region: 'beijing', workspaceId: '', apiKey: '', model: 'wan3.0-video', duration: 5, resolution: '720P', audio: true };
const regions = { beijing: { workspace: 'cn-beijing', upload: 'dashscope.aliyuncs.com' }, singapore: { workspace: 'ap-southeast-1', upload: 'dashscope-intl.aliyuncs.com' } };
const activeStates = ['preparing', 'submitting', 'queued', 'running', 'needs_review', 'archive_failed'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
function atomic(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}
function ossUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !/^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname))
    throw new Error('百炼返回的 OSS 地址不安全');
  return url.href;
}
function apiBase(connection) {
  return `https://${connection.workspaceId}.${regions[connection.region].workspace}.maas.aliyuncs.com/api/v1`;
}
function publicJob(job) {
  const { connection: _connection, reference, assets, ...value } = job;
  delete value.remoteUrl;
  delete value.localPath;
  value.assets = assets.map(({ id, sha256 }) => ({ id, sha256 }));
  if (reference) {
    const { path: _path, manifestPath: _manifestPath, ...metadata } = reference;
    value.reference = metadata;
    value.referenceUrl = `/api/wan3/jobs/${job.id}/reference`;
    value.cameraUrl = `/api/wan3/jobs/${job.id}/camera`;
  }
  if (job.status === 'completed') value.videoUrl = `/api/wan3/jobs/${job.id}/video`;
  return structuredClone(value);
}

export class Wan3Bridge {
  constructor({ store, fetchImpl = fetch, renderReference, clock = Date.now }) {
    this.store = store; this.fetch = fetchImpl; this.renderReference = renderReference; this.clock = clock;
    this.directory = join(store.root, 'wan3');
    mkdirSync(this.directory, { recursive: true });
    this.config = { ...defaults, ...read(join(this.directory, 'config.json'), {}) };
    this.jobs = read(join(this.directory, 'jobs.json'), []);
    this.polling = new Map();
    let recovered = false;
    for (const job of this.jobs) {
      if (['preparing', 'submitting'].includes(job.status)) {
        job.status = job.status === 'preparing' ? 'failed' : 'needs_review';
        job.detail = job.status === 'failed' ? '本地准备中断，尚未提交百炼' : '提交期间服务退出，请在百炼核对原任务，禁止直接重试';
        recovered = true;
      }
    }
    if (recovered) this.saveJobs();
    this.timer = setInterval(() => {
      for (const job of this.jobs) if (job.taskId && ['queued', 'running', 'archive_failed'].includes(job.status)) this.poll(job.id).catch(() => {});
    }, 15_000);
    this.timer.unref?.();
  }
  close() { clearInterval(this.timer); }
  saveJobs() { atomic(join(this.directory, 'jobs.json'), this.jobs); }
  getConfig() {
    const { apiKey, ...value } = this.config;
    return { ...value, hasApiKey: Boolean(apiKey), configured: Boolean(apiKey && value.workspaceId) };
  }
  configure(values) {
    const next = { ...this.config };
    for (const key of Object.keys(defaults)) if (Object.hasOwn(values, key)) next[key] = values[key];
    if (!regions[next.region]) throw new Error('地域无效');
    if (typeof next.workspaceId !== 'string' || (next.workspaceId && !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(next.workspaceId))) throw new Error('业务空间 ID 无效');
    if (!['wan3.0-video', 'wan3.0-video-prime'].includes(next.model)) throw new Error('模型无效');
    if (!Number.isInteger(next.duration) || next.duration < 2 || next.duration > 30) throw new Error('输出时长须为 2–30 的整数秒');
    if (!['480P', '720P', '1080P'].includes(next.resolution)) throw new Error('清晰度无效');
    if (typeof next.audio !== 'boolean' || typeof next.apiKey !== 'string' || /[\r\n]/.test(next.apiKey) || next.apiKey.length > 4096) throw new Error('声音设置或 API Key 无效');
    this.config = next; atomic(join(this.directory, 'config.json'), next);
    return this.getConfig();
  }
  sources(shotId) {
    const shot = this.store.getShot(shotId), box = this.store.getWhitebox(shotId), sequence = this.store.getSequence?.(shotId);
    const ids = [];
    if (shot.status === 'completed' && shot.actorAssetId && shot.approvedSceneVersion === shot.sceneVersion) ids.push([shot.actorAssetId, '当前已确认成图']);
    if (shot.sceneAssetId && shot.approvedSceneVersion === shot.sceneVersion) ids.push([shot.sceneAssetId, '当前已确认场景图']);
    for (const asset of this.store.getShotAssets?.(shotId) || []) if (asset.usageRole === 'identity') ids.push([asset.id, '已绑定人物身份参考']);
    if (sequence?.actorApproved && !sequence.stale && sequence.sceneVersion === shot.sceneVersion && (sequence.useWhitebox === false || sequence.whiteboxRevision === box?.revision)) {
      const slots = sequence.videoMode === 'keyframes' ? sequence.bundle.frames.map(f => f.slot) : sequence.videoMode === 'first' ? ['first'] : ['first', 'last'];
      for (const slot of slots) if (sequence.actor?.[slot]) ids.push([sequence.actor[slot], `已确认序列 · ${slot}`]);
    }
    return { sceneVersion: shot.sceneVersion, whiteboxRevision: box?.revision ?? null, hasWhitebox: Boolean(box?.blendPath),
      assets: [...new Map(ids.map(([id, label]) => {
        const asset = this.store.getAsset(id);
        return [id, { id, label, width: asset.width, height: asset.height, sha256: asset.sha256 }];
      })).values()] };
  }
  listJobs(shotId) { return this.jobs.filter(j => !shotId || j.shotId === shotId).map(publicJob); }
  job(id) {
    const job = this.jobs.find(j => j.id === id);
    if (!job) throw Object.assign(new Error('Wan3.0 任务不存在'), { status: 404 });
    return job;
  }
  message(error, connection) { return String(error.message || error).split(connection.apiKey || '\0').join('[已隐藏]').slice(0, 1000); }
  async request(url, connection, options = {}) {
    const response = await this.fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${connection.apiKey}`, ...options.headers } });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) throw Object.assign(new Error(`${data.code || response.status}: ${data.message || '百炼请求失败'}${data.request_id ? `（request_id: ${data.request_id}）` : ''}`), { httpStatus: response.status });
    return data;
  }
  async policy(connection) {
    const data = await this.request(`https://${regions[connection.region].upload}/api/v1/uploads?action=getPolicy&model=${connection.model}`, connection);
    if (!data.data) throw new Error('百炼未返回临时上传凭证');
    ossUrl(data.data.upload_host);
    return data.data;
  }
  async status() {
    if (!this.getConfig().configured) return { ready: false, detail: '请填写并保存百炼 API Key 和业务空间 ID' };
    try {
      await this.policy(this.config);
      return { ready: true, detail: '百炼上传鉴权已通过；模型权限和额度由实际生成确认' };
    } catch (error) { return { ready: false, detail: this.message(error, this.config) }; }
  }
  async submit(shotId, input) {
    if (this.jobs.some(j => activeStates.includes(j.status))) throw new Error('已有 Wan3.0 任务进行中或待核对，请先处理原任务');
    if (!this.getConfig().configured) throw new Error('请先保存百炼配置');
    const sources = this.sources(shotId);
    if (input.sceneVersion !== sources.sceneVersion) throw new Error('镜头版本已变化，请刷新');
    if (!['frames', 'reference'].includes(input.mode)) throw new Error('输入模式无效');
    if (!Array.isArray(input.assetIds) || !input.assetIds.length || input.assetIds.length > (input.mode === 'frames' ? 2 : 10) || new Set(input.assetIds).size !== input.assetIds.length) throw new Error('请选择有效且不重复的图片，首尾帧最多两张，参考图最多十张');
    if (input.assetIds.some(id => !sources.assets.some(a => a.id === id))) throw new Error('图片不是当前版本已确认画面或已绑定人物参考');
    if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 19_000) throw new Error('请填写 1–19000 字的生成描述');
    if (input.mode === 'reference' && (!sources.hasWhitebox || input.whiteboxRevision !== sources.whiteboxRevision)) throw new Error('白膜版本已变化或尚未保存');
    const assets = input.assetIds.map(id => {
      const asset = this.store.getAsset(id);
      if (digest(readFileSync(asset.path)) !== asset.sha256) throw new Error('确认图片文件校验失败，内容已变化');
      return { id, path: asset.path, sha256: asset.sha256 };
    });
    const connection = structuredClone(this.config), shot = this.store.getShot(shotId);
    const job = { id: randomUUID(), shotId, status: 'preparing', mode: input.mode, assets, sceneVersion: sources.sceneVersion,
      whiteboxRevision: input.mode === 'reference' ? sources.whiteboxRevision : null, prompt: input.prompt.trim(), model: connection.model,
      parameters: { duration: connection.duration, resolution: connection.resolution, ratio: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(shot.aspect) ? shot.aspect : 'adaptive', audio: connection.audio, prompt_extend: true, watermark: false },
      connection, createdAt: new Date(this.clock()).toISOString(), detail: '正在准备独立 Wan3.0 输入' };
    this.jobs.unshift(job); this.saveJobs();
    Promise.resolve().then(() => this.prepare(job)).catch(error => {
      job.status = job.taskId ? 'queued' : job.status === 'submitting' ? 'needs_review' : 'failed';
      job.detail = `${job.taskId ? '百炼已接单，保留原任务继续查询；本地记录异常：' : ''}${this.message(error, connection)}`;
      // The last durable submitting record still blocks regeneration after a restart.
      try { this.saveJobs(); } catch { /* Keep the active task locked in memory while storage is unavailable. */ }
    });
    return publicJob(job);
  }
  assertCurrent(job) {
    const current = this.sources(job.shotId);
    if (current.sceneVersion !== job.sceneVersion || job.assets.some(a => !current.assets.some(c => c.id === a.id && c.sha256 === a.sha256) || digest(readFileSync(a.path)) !== a.sha256)) throw new Error('准备期间已确认素材或镜头版本发生变化');
    if (job.mode === 'reference') {
      const box = this.store.getWhitebox(job.shotId);
      if (box?.revision !== job.whiteboxRevision || (job.reference && digest(readFileSync(box.blendPath)) !== job.reference.blendHash)) throw new Error('准备期间白膜版本或文件发生变化');
    }
  }
  async prepare(job) {
    const media = [];
    for (const [index, asset] of job.assets.entries()) {
      const bytes = readFileSync(asset.path), metadata = await sharp(bytes).metadata();
      const { width, height, format } = metadata;
      if (!['jpeg', 'png', 'webp', 'bmp'].includes(format) || width < 240 || height < 240 || width > 8000 || height > 8000 || Math.max(width / height, height / width) > 8 || bytes.length > 20 * 1024 * 1024 || (metadata.hasAlpha && !(await sharp(bytes).stats()).isOpaque))
        throw new Error('确认图须为不含透明像素的 JPG/PNG/WEBP/BMP，尺寸 240–8000，比例不超过 8:1，大小不超过 20MB');
      media.push({ type: job.mode === 'reference' ? 'reference_image' : index === 0 ? 'first_frame' : 'last_frame', url: `data:image/${format === 'jpeg' ? 'jpeg' : format};base64,${bytes.toString('base64')}` });
    }
    if (job.mode === 'reference') {
      if (!this.renderReference) throw new Error('白膜参考渲染器未加载');
      job.reference = await this.renderReference({ store: this.store, shotId: job.shotId, whiteboxRevision: job.whiteboxRevision, durationSeconds: job.parameters.duration, output: join(this.directory, 'reference', job.id) });
      const ref = job.reference;
      if (ref.durationSeconds < 1 || ref.durationSeconds > 15 || ref.durationSeconds + job.parameters.duration > 30 || ref.fps < 16 || ref.bytes > 100 * 1024 * 1024) throw new Error('参考片须为 1–15 秒、至少 16fps、最多 100MB；参考片与输出时长合计不得超过 30 秒');
      this.saveJobs();
      const policy = await this.policy(job.connection), bytes = readFileSync(ref.path);
      if (bytes.length > Number(policy.max_file_size_mb) * 1024 * 1024) throw new Error('参考片超过百炼上传限制');
      if (digest(bytes) !== ref.sha256) throw new Error('参考片内容已变化');
      const key = `${policy.upload_dir}/${job.id}.mp4`, form = new FormData();
      for (const [name, value] of Object.entries({ OSSAccessKeyId: policy.oss_access_key_id, Signature: policy.signature, policy: policy.policy,
        'x-oss-object-acl': 'private', 'x-oss-forbid-overwrite': 'true', key, success_action_status: '200' })) form.append(name, value);
      form.append('file', new Blob([bytes], { type: 'video/mp4' }), `${job.id}.mp4`);
      const uploaded = await this.fetch(ossUrl(policy.upload_host), { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(120_000) });
      if (!uploaded.ok) throw new Error(`白膜视频上传失败（${uploaded.status}），尚未提交生成`);
      media.push({ type: 'reference_video', url: `oss://${key}` });
    }
    this.assertCurrent(job);
    const hint = job.mode === 'reference' ? '\n图1及其余图片用于人物、场景和构图参考，按所选顺序理解，不是指定帧号。仅参考视频1的相机位置变化、运镜方向与节奏。将白模替换为参考图中的真实场景和人物，不继承白模材质。' : '';
    job.submittedPrompt = job.prompt + hint;
    job.status = 'submitting'; job.detail = '正在提交百炼，结果不明时请先核对原任务'; this.saveJobs();
    let result;
    try {
      result = await this.request(`${apiBase(job.connection)}/services/aigc/video-generation/video-synthesis`, job.connection, {
        method: 'POST', headers: { 'X-DashScope-Async': 'enable', ...(job.mode === 'reference' ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}) },
        body: JSON.stringify({ model: job.model, input: { prompt: job.submittedPrompt, media }, parameters: job.parameters }) });
    } catch (error) {
      if (error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408) job.status = 'failed';
      throw error;
    }
    if (!result.output?.task_id || !/^[\w-]+$/.test(result.output.task_id)) throw new Error('提交结果缺少有效 task_id，请在百炼核对原任务');
    job.taskId = result.output.task_id; job.requestId = result.request_id; job.status = 'queued'; job.detail = '百炼任务已创建，等待查询'; this.saveJobs();
  }
  poll(id) {
    if (this.polling.has(id)) return this.polling.get(id);
    const pending = this.pollTask(this.job(id)).finally(() => this.polling.delete(id));
    this.polling.set(id, pending); return pending;
  }
  async pollTask(job) {
    if (!job.taskId || ['completed', 'failed', 'cancelled'].includes(job.status) || (job.lastPollAt != null && this.clock() - job.lastPollAt < 15_000)) return publicJob(job);
    job.lastPollAt = this.clock(); this.saveJobs();
    try {
      const result = await this.request(`${apiBase(job.connection)}/tasks/${job.taskId}`, job.connection);
      job.requestId = result.request_id || job.requestId;
      const output = result.output || {};
      if (output.task_status === 'SUCCEEDED') {
        job.status = 'archive_failed'; job.detail = '云端生成成功，正在保存本机成片'; this.saveJobs();
        try { await this.archive(job, output.video_url); job.status = 'completed'; job.detail = '成片已保存到本机'; }
        catch (error) { job.detail = `云端成片尚未存好，可查询同一任务重试下载：${this.message(error, job.connection)}`; }
      } else if (['PENDING', 'RUNNING'].includes(output.task_status)) {
        job.status = output.task_status === 'PENDING' ? 'queued' : 'running'; job.detail = `百炼：${output.task_status}`;
      } else if (['FAILED', 'CANCELED'].includes(output.task_status)) {
        job.status = output.task_status === 'FAILED' ? 'failed' : 'cancelled'; job.detail = `${output.code || output.task_status}: ${this.message({ message: output.message || result.message || '百炼任务结束' }, job.connection)}`;
      } else { job.status = 'needs_review'; job.detail = '百炼任务状态未知或已过期，请核对原 task_id'; }
    } catch (error) { job.detail = `查询原任务失败：${this.message(error, job.connection)}`; }
    this.saveJobs(); return publicJob(job);
  }
  async archive(job, url) {
    const response = await this.fetch(ossUrl(url), { redirect: 'error', signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body) throw new Error(`成片下载失败（${response.status}）`);
    const folder = join(this.directory, 'outputs'); mkdirSync(folder, { recursive: true });
    const path = join(folder, `${job.id}.mp4`), temp = `${path}.${randomUUID()}.part`;
    let bytes = 0;
    try {
      await pipeline(Readable.fromWeb(response.body), new Transform({ transform(chunk, _encoding, callback) {
        bytes += chunk.length; callback(bytes > 512 * 1024 * 1024 ? new Error('成片超过 512MB 下载限制') : null, chunk);
      } }), createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      const body = readFileSync(temp), expected = response.headers.get('content-length');
      if (body.length < 12 || body.toString('ascii', 4, 8) !== 'ftyp' || (expected && bytes !== Number(expected))) throw new Error('成片文件不完整或不是 MP4');
      renameSync(temp, path); job.localPath = path; job.output = { bytes, sha256: digest(body) };
    } finally { if (existsSync(temp)) unlinkSync(temp); }
  }
  resolve(id, resolution) {
    const job = this.job(id);
    if (job.status !== 'needs_review') throw new Error('只有待核对任务可以人工恢复');
    if (resolution?.taskId && /^[\w-]{1,128}$/.test(resolution.taskId)) {
      job.taskId = resolution.taskId; job.status = 'queued'; delete job.lastPollAt; job.detail = '已记录手工核对的 task_id，将继续查询原任务';
    } else if (resolution === 'abandon') { job.status = 'cancelled'; job.detail = '用户已核对百炼，释放本地待核对任务；未取消云端任务'; }
    else throw new Error('请填写原 task_id 或确认已核对后释放');
    this.saveJobs(); return publicJob(job);
  }
  async output(id, kind, { range } = {}) {
    const job = this.job(id), path = kind === 'video' ? job.localPath : kind === 'reference' ? job.reference?.path : kind === 'camera' ? job.reference?.manifestPath : null;
    if (!path || !existsSync(path)) throw Object.assign(new Error('该文件尚未保存'), { status: 404 });
    const size = statSync(path).size, headers = { 'Content-Type': kind === 'camera' ? 'application/json; charset=utf-8' : 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match && (match[1] || match[2])) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
      } else start = size;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    return new Response(Readable.toWeb(createReadStream(path, { start, end })), { status: range ? 206 : 200, headers });
  }
}
