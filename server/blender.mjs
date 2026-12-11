import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { importImage } from './assets.mjs';
import { annotateTopView, composeStoryboard } from './blender-reference-images.mjs';
import { validateCameraPath } from '../src/scene/camera-path.mjs';
import { validateKeyframeCount } from './keyframes.mjs';
import { h3ControlTiming } from './camera-control.mjs';
import {
  blenderToWebPosition, webToBlenderPosition, blenderToWebQuaternion, webToBlenderQuaternion,
  blenderToWebScale, webToBlenderScale, blenderCameraToWebQuaternion, webCameraToBlenderQuaternion,
} from '../src/scene/coordinates.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(here, '../blender/whitebox.py');
const script = readFileSync(scriptPath, 'utf8');
function findOnPath(names) {
  const dirs = (process.env.PATH || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveBlenderExecutable() {
  if (process.env.TUNSENG_BLENDER_EXE) return process.env.TUNSENG_BLENDER_EXE;
  const fromPath = findOnPath(process.platform === 'win32' ? ['blender.exe', 'blender'] : ['blender']);
  if (fromPath) return fromPath;
  if (process.platform === 'win32') {
    const base = join(process.env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation');
    if (existsSync(base)) {
      const versions = readdirSync(base).filter((name) => /^Blender/i.test(name)).sort().reverse();
      for (const dir of versions) {
        const exe = join(base, dir, 'blender.exe');
        if (existsSync(exe)) return exe;
      }
    }
  }
  if (process.platform === 'darwin') {
    const macExe = '/Applications/Blender.app/Contents/MacOS/Blender';
    if (existsSync(macExe)) return macExe;
  }
  return process.platform === 'win32' ? 'blender.exe' : 'blender';
}

function resolveBlenderMcpCommand() {
  if (process.env.TUNSENG_BLENDER_MCP) return process.env.TUNSENG_BLENDER_MCP;
  return findOnPath(process.platform === 'win32' ? ['mcp-for-blender.exe', 'mcp-for-blender.cmd', 'mcp-for-blender'] : ['mcp-for-blender']) || 'mcp-for-blender';
}
const runFile = promisify(execFile);
const slotNames = { first: '首帧', middle: '中帧', last: '尾帧' };

function blenderResponse(text, isError = false) {
  const match = text.match(/TUNSENG_JSON=(\{[^\r\n]*\})/);
  if (isError || !match) throw new Error(`Blender 未完成操作：${text.slice(-500) || '没有返回结果'}`);
  return JSON.parse(match[1]);
}

async function blendDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function headingChange(first, last) {
  if (first?.headingDegrees === null || first?.headingDegrees === undefined || last?.headingDegrees === null || last?.headingDegrees === undefined) return null;
  let delta = last.headingDegrees - first.headingDegrees;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return delta;
}

function directionPhrase(frames, motion) {
  const first = frames[0]?.camera;
  const last = frames[frames.length - 1]?.camera;
  if (!first?.position || !last?.position || !first.forward) return '固定机位';
  const inferred = Math.abs(first.position[2]) > 1e-6 ? first.heightMeters / first.position[2] : 1;
  const scale = Number.isFinite(motion.unitScale) && motion.unitScale > 0 ? motion.unitScale : inferred;
  const delta = last.position.map((value, index) => (value - first.position[index]) * scale);
  const forward = first.forward;
  const horizontal = Math.hypot(forward[0], forward[1]);
  const right = horizontal > 1e-6 ? [forward[1] / horizontal, -forward[0] / horizontal] : [1, 0];
  const ahead = horizontal > 1e-6 ? [forward[0] / horizontal, forward[1] / horizontal] : [0, 0];
  const lateral = delta[0] * right[0] + delta[1] * right[1];
  const dolly = delta[0] * ahead[0] + delta[1] * ahead[1];
  const meters = (value) => `${Math.abs(value).toFixed(2)} 米`;
  const parts = [];
  if (Math.abs(lateral) >= 0.01) parts.push(`${lateral > 0 ? '右移' : '左移'} ${meters(lateral)}`);
  if (Math.abs(dolly) >= 0.01) parts.push(`${dolly > 0 ? '推近' : '拉远'} ${meters(dolly)}`);
  if (Math.abs(delta[2]) >= 0.01) parts.push(`${delta[2] > 0 ? '升高' : '降低'} ${meters(delta[2])}`);
  const turn = headingChange(first, last);
  if (turn !== null && Math.abs(turn) >= 0.5) parts.push(`${turn > 0 ? '左转' : '右转'} ${Math.abs(turn).toFixed(1)}°`);
  return parts.length ? parts.join('、') : '固定机位';
}

export function describeMotion(frames, motion) {
  const poses = frames.map(({ slot, frame, camera }) => {
    const position = camera.position.map((value) => value.toFixed(2)).join(', ');
    const heading = camera.headingDegrees === null ? '垂直朝向' : `水平朝向 ${camera.headingDegrees.toFixed(1)}°`;
    return `${slotNames[slot] || '关键帧'} F${frame}，${camera.lensMm} mm，位置 (${position})，机位高 ${camera.heightMeters.toFixed(2)} m，${heading}，俯仰 ${camera.pitchDegrees.toFixed(1)}°`;
  });
  const movement = { static: '固定机位', translation: '相机平移', rotation: '相机转动', 'translation-and-rotation': '相机移动并转动' }[motion.movement];
  const first = frames[0].camera;
  const facing = first.headingDegrees === null ? '垂直俯仰' : `朝向 ${first.headingDegrees.toFixed(1)}°`;
  const summary = `运镜：焦距 ${first.lensMm} mm，机位高 ${first.heightMeters.toFixed(2)} m，${facing}，${directionPhrase(frames, motion)}，时长 ${motion.durationSeconds.toFixed(2)} 秒。`;
  return `Blender 世界坐标，Z 轴向上，水平角从 +X 朝 +Y 计。${poses.join('。')}。${movement}，路径长 ${motion.distanceMeters.toFixed(2)} m，累计转角 ${motion.rotationDegrees.toFixed(1)}°，时长 ${motion.durationSeconds.toFixed(2)} 秒。${summary}`;
}

function validVector(value, length, label) {
  if (!Array.isArray(value) || value.length !== length || value.some((n) => !Number.isFinite(n))) throw new Error(`${label}无效`);
  return value;
}

function toWebTransform(obj, role = obj.role) {
  return { ...obj, position: blenderToWebPosition(obj.position),
    quaternion: role === 'camera' ? blenderCameraToWebQuaternion(obj.quaternion) : blenderToWebQuaternion(obj.quaternion),
    scale: blenderToWebScale(obj.scale) };
}

function toBlenderTransform(transform, role) {
  const position = validVector(transform.position, 3, '位置');
  const quaternion = validVector(transform.quaternion, 4, '旋转');
  const scale = validVector(transform.scale, 3, '缩放');
  const norm = Math.hypot(...quaternion);
  if (norm < 1e-8 || scale.some((value) => value <= 0)) throw new Error('旋转或缩放无效');
  const normalized = quaternion.map((value) => value / norm);
  const converted = { position: webToBlenderPosition(position),
    quaternion: role === 'camera' ? webCameraToBlenderQuaternion(normalized) : webToBlenderQuaternion(normalized),
    scale: webToBlenderScale(scale) };
  if (role === 'camera' && transform.lens !== undefined) {
    if (!Number.isFinite(transform.lens) || transform.lens < 1 || transform.lens > 1000) throw new Error('焦距无效');
    converted.lens = transform.lens;
  }
  return converted;
}

function toWebSnapshot(snapshot) {
  const roleByName = Object.fromEntries(snapshot.objects.map((obj) => [obj.name, obj.role]));
  const tracks = {};
  for (const [name, keys] of Object.entries(snapshot.tracks || {})) {
    tracks[name] = keys.map((key) => ({ ...key, transform: toWebTransform(key.transform, roleByName[name]) }));
  }
  return { ...snapshot, objects: snapshot.objects.map((obj) => toWebTransform(obj)), tracks };
}

function samePose(first, second) {
  if (!first || !second) return false;
  return ['position', 'scale'].every((field) => first[field].every((value, i) => Math.abs(value - second[field][i]) < 1e-6)) &&
    Math.abs(Math.abs(first.quaternion.reduce((sum, value, i) => sum + value * second.quaternion[i], 0)) - 1) < 1e-6;
}

function sameTrack(first = [], second = []) {
  const ordered = (keys) => [...keys].sort((a, b) => a.frame - b.frame);
  const a = ordered(first), b = ordered(second);
  return a.length === b.length && a.every((key, i) => key.frame === b[i].frame && key.interpolation === b[i].interpolation && samePose(key.transform, b[i].transform));
}

export class BlenderBridge {
  constructor({ store, command = resolveBlenderMcpCommand(), port = process.env.TUNSENG_BLENDER_PORT || '9876' }) {
    this.store = store;
    this.command = command;
    this.port = String(port);
    this.client = null;
    this.transport = null;
    this.queue = Promise.resolve();
    this.serviceConnection = null;
  }

  async connectService() {
    if (this.serviceConnection) return this.serviceConnection;
    const work = (async () => {
      const current = await this.status();
      if (current.ready) return current;
      if (await this.isPortOpen()) throw new Error(`Blender 端口 ${this.port} 已被占用，但插件不可用；请检查原 Blender 窗口。`);
      const pid = await this.launchBlender();
      await this.waitForService(pid);
      const connected = await this.status();
      if (!connected.ready) throw new Error(`Blender 启动后仍未就绪：${connected.detail}`);
      return connected;
    })();
    this.serviceConnection = work;
    try { return await work; }
    finally { if (this.serviceConnection === work) this.serviceConnection = null; }
  }

  isPortOpen() {
    return new Promise((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port: Number(this.port) });
      const done = (open) => { socket.destroy(); resolve(open); };
      socket.setTimeout(500);
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
      socket.once('timeout', () => done(false));
    });
  }

  async launchBlender() {
    const executable = resolveBlenderExecutable();
    if (!existsSync(executable)) throw new Error('未找到 Blender，请检查 TUNSENG_BLENDER_EXE 安装路径');
    if (!existsSync(this.command)) throw new Error('Blender MCP 尚未安装或路径不可用');
    if (process.platform !== 'win32') throw new Error('请先手动启动本机 Blender MCP 插件');
    const port = Number(this.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Blender 端口无效');
    mkdirSync(this.store.root, { recursive: true });
    const windowsRoot = process.env.SystemRoot || 'C:\\Windows';
    const shell = join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const startup = resolve(here, '../blender/launch.py');
    const command = `$ErrorActionPreference = 'Stop'
$owned = Start-Process -FilePath $env:TUNSENG_CONNECT_BLENDER_EXE -ArgumentList @('--python', ('"' + $env:TUNSENG_CONNECT_BLENDER_SCRIPT + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $env:TUNSENG_CONNECT_DATA 'blender-connect.log') -RedirectStandardError (Join-Path $env:TUNSENG_CONNECT_DATA 'blender-connect-error.log')
@{ processId = $owned.Id; startTicks = [string]$owned.StartTime.ToUniversalTime().Ticks } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:TUNSENG_CONNECT_DATA 'blender-owner.json') -Encoding UTF8
Write-Output $owned.Id`;
    const { stdout } = await runFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 15_000,
      env: { ...process.env,
        PSModulePath: [join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsPowerShell', 'Modules')].join(';'),
        ...(process.env.BLENDER_USER_CONFIG ? { BLENDER_USER_CONFIG: process.env.BLENDER_USER_CONFIG } : {}),
        ...(process.env.BLENDER_USER_SCRIPTS ? { BLENDER_USER_SCRIPTS: process.env.BLENDER_USER_SCRIPTS } : {}),
        BLENDERMCP_NO_UPDATE_CHECK: '1', TUNSENG_BLENDER_PORT: String(port),
        TUNSENG_CONNECT_BLENDER_EXE: executable, TUNSENG_CONNECT_BLENDER_SCRIPT: startup,
        TUNSENG_CONNECT_DATA: resolve(this.store.root),
      },
    });
    const pid = Number(stdout.trim());
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('Blender 未返回启动进程，请查看 blender-connect-error.log');
    return pid;
  }

  async waitForService(pid) {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (await this.isPortOpen()) return;
      try { process.kill(pid, 0); }
      catch { throw new Error('Blender 启动失败，请查看 blender-connect-error.log'); }
      await delay(250);
    }
    throw new Error('Blender 启动超时，请查看 blender-connect.log 和 blender-connect-error.log');
  }

  async connect() {
    if (this.client) return this.client;
    if (!existsSync(this.command)) throw new Error('Blender MCP 尚未安装或路径不可用');
    const transport = new StdioClientTransport({ command: this.command, args: [], stderr: 'pipe',
      env: { ...getDefaultEnvironment(), BLENDER_HOST: '127.0.0.1', BLENDER_PORT: this.port } });
    transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'tunseng-whitebox', version: '0.1.0' });
    try { await client.connect(transport); }
    catch (error) { await transport.close().catch(() => {}); throw new Error(`无法连接 Blender MCP：${error.message}`); }
    this.transport = transport;
    this.client = client;
    return client;
  }

  async close() {
    const client = this.client;
    this.client = null; this.transport = null;
    if (client) await client.close();
  }

  async status() {
    return this.exclusive(async () => {
      try {
        const client = await this.connect();
        const result = await client.callTool({ name: 'get_addon_status', arguments: {} }, undefined, { timeout: 10_000 });
        const text = (result.content || []).find((item) => item.type === 'text')?.text || '';
        const info = JSON.parse(text);
        if (result.isError || !info.blender_version || info.source !== 'native') throw new Error('Blender 插件未连接');
        const scene = await client.callTool({ name: 'get_scene_info', arguments: { limit: 1 } }, undefined, { timeout: 10_000 });
        if (scene.isError || !(scene.content || []).some((item) => item.type === 'text' && item.text.includes('Scene '))) throw new Error('Blender 场景不可读取');
        return { ready: true, detail: `Blender ${info.blender_version} 已连接`, version: info.blender_version };
      } catch (error) {
        await this.close().catch(() => {});
        return { ready: false, detail: `Blender 未连接：${error.message}` };
      }
    });
  }

  exclusive(fn) {
    const work = this.queue.then(fn, fn);
    this.queue = work.catch(() => {});
    return work;
  }

  async invoke(payload) {
    const client = await this.connect();
    const encoded = JSON.stringify(JSON.stringify(payload));
    const code = `import json\n_TUNSENG_INPUT = json.loads(${encoded})\n${script}`;
    const result = await client.callTool({ name: 'execute_blender_code', arguments: { code, user_prompt: '在工作台中调整白膜和机位' } }, undefined, { timeout: 120_000 });
    const text = (result.content || []).filter((item) => item.type === 'text').map((item) => item.text).join('\n');
    return blenderResponse(text, result.isError);
  }

  paths(shotId, revision) {
    const folder = join(this.store.root, 'whiteboxes', shotId);
    mkdirSync(folder, { recursive: true });
    const base = `v${String(revision).padStart(4, '0')}-${randomUUID().slice(0, 8)}`;
    return { blendPath: join(folder, `${base}.blend`), glbPath: join(folder, `${base}.glb`) };
  }

  verifyFiles(paths) {
    if (!existsSync(paths.blendPath) || readFileSync(paths.blendPath).subarray(0, 7).toString() !== 'BLENDER') throw new Error('Blender 工程未正确保存');
    if (!existsSync(paths.glbPath) || readFileSync(paths.glbPath).subarray(0, 4).toString() !== 'glTF') throw new Error('白膜预览未正确导出');
  }

  ensureIdle(shotId) {
    if (this.store.listRuns().some((run) => run.shotId === shotId && ['running', 'needs_review'].includes(run.status))) throw new Error('该镜头有进行中或待核对的任务');
  }

  async create(shotId) {
    return this.exclusive(async () => {
      const shot = this.store.getShot(shotId); this.ensureIdle(shotId);
      if (this.store.getWhitebox(shotId)) throw new Error('当前镜头已有白膜');
      const paths = this.paths(shotId, 1);
      const value = await this.invoke({ action: 'create', shotId, aspect: shot.aspect, outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      return this.store.saveWhitebox(shotId, { expectedRevision: 0, ...paths, signature: value.signature, snapshot: toWebSnapshot(value.snapshot) });
    });
  }

  async readActual(shotId) {
    return this.exclusive(async () => {
      const old = this.store.getWhitebox(shotId);
      if (!old) throw new Error('当前镜头还没有白膜');
      const result = await this.invoke({ action: 'snapshot', shotId, blendPath: old.blendPath });
      return { signature: result.signature, snapshot: toWebSnapshot(result.snapshot) };
    });
  }

  async readFrame(shotId, frame) {
    return this.exclusive(async () => {
      const old = this.store.getWhitebox(shotId);
      if (!old) throw new Error('当前镜头还没有白膜');
      if (!Number.isInteger(frame) || frame < 1 || frame > 100000) throw new Error('时间帧无效');
      const result = await this.invoke({ action: 'frame', shotId, blendPath: old.blendPath, frame });
      return { ...result, objects: result.objects.map((obj) => toWebTransform(obj)) };
    });
  }

  async capture(shotId, { expectedRevision, frame, showActors = false }) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      if (!Number.isInteger(frame) || frame < 1 || frame > 100000 || typeof showActors !== 'boolean') throw new Error('参考图参数无效');
      const folder = join(this.store.root, 'whiteboxes', shotId, 'captures');
      mkdirSync(folder, { recursive: true });
      const outputImage = join(folder, `whitebox-${randomUUID()}.png`);
      await this.invoke({ action: 'capture', shotId, blendPath: old.blendPath, expectedSignature: old.signature, outputImage, frame, showActors });
      if (!existsSync(outputImage)) throw new Error('Blender 未生成白膜参考图');
      return importImage(this.store, { name: showActors ? '白膜站位参考.png' : '白膜空景参考.png',
        bytes: readFileSync(outputImage), role: showActors ? 'composition' : 'scene',
        provenance: { source: 'blender-whitebox', shotId, whiteboxRevision: old.revision, frame, showActors } });
    });
  }

  async captureSequence(shotId, { expectedRevision, allowNoMotion = false, keyframeCount = 3 }) {
    validateKeyframeCount(keyframeCount);
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      const executable = resolveBlenderExecutable();
      if (!existsSync(executable)) throw new Error('未找到 Blender，请检查 TUNSENG_BLENDER_EXE 安装路径');
      const blendHash = await blendDigest(old.blendPath);
      const folder = resolve(this.store.root, 'whiteboxes', shotId, 'captures');
      mkdirSync(folder, { recursive: true });
      const output = mkdtempSync(join(folder, 'sequence-'));
      try {
        const payload = { action: 'captureSequence', shotId, blendPath: old.blendPath, expectedSignature: old.signature,
          cameraPath: old.cameraPath, output, allowNoMotion, keyframeCount };
        const { stdout } = await runFile(executable, [
          '--background', '--factory-startup', '--disable-autoexec', old.blendPath,
          '--python-exit-code', '1', '--python', scriptPath, '--', JSON.stringify(payload),
        ], { windowsHide: true, timeout: 40_000 * keyframeCount }).catch((error) => {
          const detail = [error.stdout, error.stderr].filter(Boolean).join('\n').slice(-1000);
          throw new Error(`Blender 未完成关键帧参考导出：${detail || (error.killed ? '渲染超时' : error.code)}`);
        });
        const { frames, motion, topBounds, noMotion } = blenderResponse(stdout);
        if (noMotion && allowNoMotion) return null;
        const path = frames.map((frame) => frame.camera.position);
        const rawTops = frames.map((frame) => readFileSync(join(output, `${frame.slot}-top.png`)));
        const panels = await Promise.all(frames.map(async (frame, index) => ({ ...frame,
          still: readFileSync(join(output, `${frame.slot}-camera.png`)),
          top: await annotateTopView(rawTops[index], { ...frame, path }, topBounds),
        })));
        const storyboard = await composeStoryboard(panels);
        const orientationBytes = await annotateTopView(rawTops[0], { ...frames[0], path, overview: true }, topBounds);
        const motionText = describeMotion(frames, motion);
        const currentHash = await blendDigest(old.blendPath);
        const current = this.store.getWhitebox(shotId);
        if (current?.revision !== old.revision || current.signature !== old.signature || currentHash !== blendHash) {
          throw new Error('白膜版本或文件已变化，请刷新');
        }
        this.ensureIdle(shotId);
        const provenance = { source: 'blender-whitebox', shotId, whiteboxRevision: old.revision, blendHash };
        const references = [];
        for (const { still, top, ...frame } of panels) {
          const { slot, frame: frameNumber } = frame;
          const origin = { ...provenance, slot, frame: frameNumber, showActors: true };
          const camera = await importImage(this.store, { name: `白膜${slotNames[slot] || '关键帧 F' + frameNumber}机位.png`, bytes: still,
            role: 'composition', provenance: { ...origin, view: 'camera' } });
          const overhead = await importImage(this.store, { name: `白膜${slotNames[slot] || '关键帧 F' + frameNumber}俯视.png`, bytes: top,
            role: 'composition', provenance: { ...origin, view: 'top' } });
          references.push({ ...frame, cameraAssetId: camera.id, topAssetId: overhead.id });
        }
        const storyboardAsset = await importImage(this.store, { name: frames.length === 3 ? '白膜三格分镜.png' : `白膜${frames.length}格分镜.png`, bytes: storyboard, role: 'composition',
          provenance: { ...provenance, view: 'storyboard', frames: frames.map(({ frame }) => frame) } });
        const orientationAsset = await importImage(this.store, { name: '白膜顶视方位.png', bytes: orientationBytes, role: 'composition',
          provenance: { ...provenance, view: 'orientation' } });
        return { whiteboxRevision: old.revision, frames: references, storyboardAssetId: storyboardAsset.id,
          orientationAssetId: orientationAsset.id, motionText, motion, keyframeCount };
      } finally {
        if (dirname(resolve(output)) === folder) rmSync(output, { recursive: true, force: true });
      }
    });
  }

  async captureControlVideo(shotId, { expectedRevision, output, width, height }) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新后导出运镜');
      const allowed = resolve(this.store.root, 'video', 'control');
      if (dirname(resolve(output)) !== allowed) throw new Error('运镜控制输出目录无效');
      mkdirSync(output, { recursive: true });
      const blendHash = await blendDigest(old.blendPath);
      const executable = resolveBlenderExecutable();
      const payload = { action: 'captureControl', shotId, blendPath: old.blendPath, expectedSignature: old.signature,
        cameraPath: old.cameraPath, output, width, height };
      const { stdout } = await runFile(executable, ['--background', '--factory-startup', '--disable-autoexec', '--threads', '2',
        old.blendPath, '--python-exit-code', '1', '--python', scriptPath, '--', JSON.stringify(payload)],
      { windowsHide: true, timeout: 900_000, maxBuffer: 16 * 1024 * 1024 }).catch(error => {
        throw new Error(`Blender 深度运镜导出失败：${[error.stdout, error.stderr].filter(Boolean).join('\n').slice(-1000) || error.message}`);
      });
      const captured = blenderResponse(stdout), timing = h3ControlTiming(captured.motion);
      if (captured.frameCount !== timing.frameCount || captured.activeFrames !== timing.activeFrames || captured.poses.length !== timing.frameCount)
        throw new Error('Blender 深度视频与相机帧数不匹配');
      const current = this.store.getWhitebox(shotId);
      if (current?.revision !== old.revision || current.signature !== old.signature || await blendDigest(old.blendPath) !== blendHash)
        throw new Error('导出期间白膜文件已变化，请重新确认镜头');
      this.ensureIdle(shotId);
      const path = join(output, 'blender-depth.mp4');
      await runFile('ffmpeg', ['-v', 'error', '-y', '-framerate', '24', '-i', join(output, 'depth-%05d.png'),
        '-frames:v', String(timing.frameCount), '-c:v', 'libx264', '-crf', '0', '-preset', 'fast', '-pix_fmt', 'yuv444p', '-movflags', '+faststart', path],
      { windowsHide: true, timeout: 120_000 }).catch(error => { throw new Error(`深度视频编码失败，请检查 ffmpeg：${error.stderr || error.message}`); });
      const { stdout: probe } = await runFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_frames,r_frame_rate', '-of', 'json', path], { windowsHide: true });
      const stream = JSON.parse(probe).streams?.[0];
      if (stream?.width !== width || stream.height !== height || Number(stream.nb_frames) !== timing.frameCount || stream.r_frame_rate !== '24/1')
        throw new Error('实际深度视频的尺寸、帧数或帧率不匹配');
      const manifestPath = join(output, 'camera-poses.json');
      return { path, sha256: await blendDigest(path), manifestPath, manifestSha256: await blendDigest(manifestPath),
        width, height, timing, whiteboxRevision: old.revision, blendHash };
    });
  }

  async updateTransform(shotId, { expectedRevision, objectName, transform }) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old) throw new Error('当前镜头还没有白膜');
      if (old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      const obj = old.snapshot.objects.find((item) => item.name === objectName);
      if (!obj) throw new Error('对象不在当前白膜中');
      const paths = this.paths(shotId, old.revision + 1);
      const value = await this.invoke({ action: 'transform', shotId, blendPath: old.blendPath,
        expectedSignature: old.signature, objectName, transform: toBlenderTransform(transform, obj.role),
        outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      const snapshot = toWebSnapshot(value.snapshot);
      const cameraPath = obj.role === 'camera' && !samePose(obj, snapshot.objects.find((item) => item.name === obj.name)) ? null : undefined;
      return this.store.saveWhitebox(shotId, { expectedRevision, ...paths, signature: value.signature, snapshot, cameraPath });
    });
  }

  async adoptExternal(shotId, expectedRevision) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      const paths = this.paths(shotId, old.revision + 1);
      const value = await this.invoke({ action: 'adopt', shotId, blendPath: old.blendPath,
        outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      return this.store.saveWhitebox(shotId, { expectedRevision, ...paths, signature: value.signature, snapshot: toWebSnapshot(value.snapshot), cameraPath: null });
    });
  }

  async addObject(shotId, { expectedRevision, role }) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      if (!['actor', 'prop'].includes(role)) throw new Error('请选择人物或道具');
      const paths = this.paths(shotId, old.revision + 1);
      const value = await this.invoke({ action: 'add', shotId, blendPath: old.blendPath,
        expectedSignature: old.signature, role, objectToken: randomUUID().slice(0, 8),
        outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      return this.store.saveWhitebox(shotId, { expectedRevision, ...paths, signature: value.signature, snapshot: toWebSnapshot(value.snapshot) });
    });
  }

  async updateAspect(shotId, aspect) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      if (!/^(?:9:16|16:9|1:1|4:3)$/.test(aspect)) throw new Error('不支持这个白膜画幅');
      const old = this.store.getWhitebox(shotId);
      if (!old) throw new Error('当前镜头还没有白膜');
      const paths = this.paths(shotId, old.revision + 1);
      const value = await this.invoke({ action: 'aspect', shotId, blendPath: old.blendPath,
        expectedSignature: old.signature, aspect, outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      return this.store.saveWhitebox(shotId, { expectedRevision: old.revision, ...paths, signature: value.signature, snapshot: toWebSnapshot(value.snapshot) });
    });
  }

  async updateTracks(shotId, { expectedRevision, tracks, cameraPath }) {
    return this.exclusive(async () => {
      this.ensureIdle(shotId);
      const old = this.store.getWhitebox(shotId);
      if (!old || old.revision !== expectedRevision) throw new Error('白膜版本已变化，请刷新');
      if (!tracks || typeof tracks !== 'object' || Array.isArray(tracks)) throw new Error('运镜轨迹无效');
      let path = cameraPath === undefined ? undefined : cameraPath === null ? null : validateCameraPath(cameraPath);
      const converted = {};
      for (const [name, keys] of Object.entries(tracks)) {
        const obj = old.snapshot.objects.find((item) => item.name === name);
        if (!obj || !Array.isArray(keys) || keys.length > 1000) throw new Error('运镜对象或关键帧无效');
        const seen = new Set();
        converted[name] = keys.map((key) => {
          if (!Number.isInteger(key.frame) || key.frame < 1 || key.frame > 100000 || seen.has(key.frame) || !['linear', 'smooth', 'hold'].includes(key.interpolation)) throw new Error('关键帧或插值无效');
          seen.add(key.frame);
          const transform = toBlenderTransform(key.transform, obj.role);
          return { frame: key.frame, interpolation: key.interpolation, transform };
        }).sort((a, b) => a.frame - b.frame);
      }
      const camera = old.snapshot.camera;
      if (cameraPath === undefined && !sameTrack(old.snapshot.tracks?.[camera], tracks[camera])) path = null;
      if (path) {
        const end = path.startFrame + Math.round(path.durationSeconds * old.snapshot.fps);
        const frames = tracks[camera] || [];
        if (!frames.some((key) => key.frame === path.startFrame) || !frames.some((key) => key.frame === end)) throw new Error('轨道与相机关键帧的起止时间不一致');
      }
      const paths = this.paths(shotId, old.revision + 1);
      const value = await this.invoke({ action: 'tracks', shotId, blendPath: old.blendPath,
        expectedSignature: old.signature, tracks: converted, outputBlend: paths.blendPath, outputGlb: paths.glbPath });
      this.verifyFiles(paths);
      return this.store.saveWhitebox(shotId, { expectedRevision, ...paths, signature: value.signature, snapshot: toWebSnapshot(value.snapshot), cameraPath: path });
    });
  }
}
