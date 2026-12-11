import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStore } from './store.mjs';
import { importImage } from './assets.mjs';
import { exportShot } from './export.mjs';
import { BlenderBridge } from './blender.mjs';
import { GptExtensionExecutor } from './gpt-extension.mjs';
import { VideoBridge } from './video.mjs';
import { ShotSequence } from './sequence.mjs';
import { Wan3Bridge } from './wan3.mjs';
import { captureWan3Reference } from './wan3-reference.mjs';
import { listInternalPrompts, saveInternalPrompts } from './internal-prompts.mjs';
import { CineForgeWorkspace } from './cineforge-workspace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const defaultDist = resolve(here, '../dist');
const maxImage = 25 * 1024 * 1024;

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error('文件过大'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, maxBytes = 1024 * 1024) {
  const data = await readBody(req, maxBytes);
  try { return JSON.parse(data.toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('请求内容无效'), { status: 400 }); }
}

function publicAsset(asset) {
  const { path: _path, ...data } = asset;
  return data;
}

function publicWhitebox(box) {
  if (!box) return null;
  const { blendPath: _blendPath, glbPath: _glbPath, ...data } = box;
  return data;
}

function isLocalRequest(req) {
  try {
    const host = new URL(`http://${req.headers.host}`);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)) return false;
    const origin = req.headers.origin;
    return !origin || new URL(origin).origin === host.origin;
  } catch { return false; }
}

const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

export function createHttpServer({ store, capabilities = async () => ({
  codex: { ready: false, detail: '尚未连接执行器' },
  browser: { ready: false, detail: '尚未验证浏览器控制' },
  blender: { ready: false, detail: '尚未验证 Blender 连接' },
}), executor = null, sceneBridge = null, videoBridge = null, sequence = null, wan3Bridge = null, distDirectory = defaultDist, cineforge = null }) {
  if (!store) throw new Error('缺少工作台存储');
  const assertActiveShot = (shotId) => {
    const shot = store.getShot(shotId);
    if (shot.deletedAt) throw Object.assign(new Error('镜头已移入回收站，请先恢复'), { status: 409 });
    return shot;
  };
  const unresolvedStates = new Set(['preparing', 'submitting', 'queued', 'running', 'needs_review', 'archive_failed']);
  const guardShotArchive = (shotId) => {
    if (sequence?.preparing?.has(shotId) || sequence?.active?.has(shotId)) {
      throw Object.assign(new Error('该镜头有准备中或进行中的任务，暂不能删除'), { status: 409 });
    }
    for (const [bridge, folder] of [[videoBridge, 'video'], [wan3Bridge, 'wan3']]) {
      let jobs;
      try {
        const file = join(store.root, folder, 'jobs.json');
        jobs = bridge?.listJobs ? bridge.listJobs(shotId)
          : existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).filter(job => job.shotId === shotId) : [];
        if (!Array.isArray(jobs)) throw new Error('任务记录无效');
      } catch {
        throw Object.assign(new Error('无法核对视频任务状态，暂不能删除镜头'), { status: 409 });
      }
      if (jobs.some(job => unresolvedStates.has(job.status))) {
        throw Object.assign(new Error('该镜头有进行中、待核对或归档失败的视频任务，暂不能删除'), { status: 409 });
      }
    }
  };
  const projectCanvas = async (projectId) => {
    const project = store.getProject(projectId);
    const assets = store.listAssets(projectId, { includeDeleted: true }).map(publicAsset);
    const shots = await Promise.all(store.listShots(projectId).map(async shot => {
      const errors = {};
      const read = async (key, load) => {
        try { return await load(); }
        catch (error) { errors[key] = error.message || '读取失败'; return null; }
      };
      const [references, runs, box, state, jobs, wan3Jobs] = await Promise.all([
        read('references', () => store.getShotAssets(shot.id).map(publicAsset)),
        read('runs', () => store.listRuns(shot.id)),
        read('box', () => publicWhitebox(store.getWhitebox(shot.id))),
        read('sequence', () => sequence?.view ? sequence.view(shot.id) : store.getSequence(shot.id)),
        read('jobs', () => {
          if (!videoBridge?.listJobs) throw new Error('ComfyUI 视频记录读取器未加载');
          return videoBridge.listJobs(shot.id);
        }),
        read('wan3Jobs', () => {
          if (!wan3Bridge?.listJobs) throw new Error('Wan3.0 记录读取器未加载');
          return wan3Bridge.listJobs(shot.id);
        }),
      ]);
      return { ...shot, references, runs, box, sequence: state, jobs, wan3Jobs, errors };
    }));
    return { project, assets, shots };
  };
  return createServer(async (req, res) => {
    try {
      if (!isLocalRequest(req)) return sendJson(res, 403, { error: '请求来源不允许' });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const path = url.pathname;
      let match;
      if (req.method === 'POST' && (match = path.match(/^\/api\/projects\/([\w-]+)\/cineforge\/open$/))) {
        if (!cineforge) return sendJson(res, 503, { error: 'CineForge 服务未启用' });
        if (req.headers['sec-fetch-site'] === 'cross-site') return sendJson(res, 403, { error: '请求来源不允许' });
        const project = store.getProject(match[1]);
        return sendJson(res, 200, await cineforge.open(project, url.origin));
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (match = path.match(/^\/api\/projects\/([\w-]+)\/cineforge\/assets(?:\/([\w-]+))?$/))) {
        const [, projectId, assetId] = match;
        if (!assetId) return sendJson(res, 200, { assets: store.listAssets(projectId).map(({ id, name, width, height }) => ({ id, name, width, height })) });
        const asset = store.getAsset(assetId);
        if (asset.projectId !== projectId) return sendJson(res, 404, { error: '素材不存在于当前项目' });
        res.writeHead(200, { 'Content-Type': asset.mime, 'Content-Length': statSync(asset.path).size, 'Cache-Control': 'no-store' });
        if (req.method === 'HEAD') return res.end();
        const stream = createReadStream(asset.path);
        stream.on('error', error => res.destroy(error));
        return stream.pipe(res);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (match = path.match(/^\/api\/projects\/([\w-]+)\/cineforge\/shots$/))) {
        const [, projectId] = match;
        store.getProject(projectId);
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end();
        }
        const shots = store.listShots(projectId).reverse().map(shot => {
          let image = null;
          for (const candidateId of [shot.actorAssetId, shot.sceneAssetId]) {
            if (!candidateId) continue;
            try {
              const asset = store.getAsset(candidateId);
              if (!asset.deletedAt && asset.projectId === projectId) {
                image = { id: asset.id, name: asset.name, width: asset.width, height: asset.height };
                break;
              }
            } catch { /* Ignore missing or deleted assets on individual shots. */ }
          }
          const scenePrompt = shot.scenePrompt || '';
          const actorPrompt = shot.actorPrompt || '';
          const prompt = [scenePrompt, actorPrompt].filter(Boolean).join('\n').trim();
          return {
            id: shot.id,
            title: shot.title,
            aspect: shot.aspect,
            prompt,
            scenePrompt,
            actorPrompt,
            image,
          };
        });
        return sendJson(res, 200, { shots });
      }
      if (path === '/api/internal-prompts') {
        if (req.method === 'GET') return sendJson(res, 200, listInternalPrompts(store.root));
        if (req.method === 'PUT') return sendJson(res, 200, saveInternalPrompts(store.root, await readJson(req)));
      }
      if (req.method === 'GET' && path === '/api/projects') return sendJson(res, 200, store.listProjects());
      if (req.method === 'POST' && path === '/api/projects') return sendJson(res, 201, store.createProject(await readJson(req)));
      if (req.method === 'GET' && (match = path.match(/^\/api\/projects\/([\w-]+)\/canvas$/))) {
        return sendJson(res, 200, await projectCanvas(match[1]));
      }
      if (req.method === 'PUT' && (match = path.match(/^\/api\/projects\/([\w-]+)\/layout$/))) {
        return sendJson(res, 200, store.saveProjectLayout(match[1], (await readJson(req)).positions));
      }
      if (req.method === 'PUT' && (match = path.match(/^\/api\/projects\/([\w-]+)\/canvas-prefs$/))) {
        return sendJson(res, 200, store.saveProjectCanvasPrefs(match[1], (await readJson(req))?.prefs));
      }
      if (req.method === 'PUT' && (match = path.match(/^\/api\/projects\/([\w-]+)\/canvas-links$/))) {
        return sendJson(res, 200, store.setProjectCanvasLink(match[1], await readJson(req)));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/projects\/([\w-]+)\/batch-link$/))) {
        return sendJson(res, 200, store.batchLinkAsset(match[1], await readJson(req)));
      }
      if (req.method === 'GET' && (match = path.match(/^\/api\/projects\/([\w-]+)\/trash$/))) {
        const trash = store.getProjectTrash(match[1]);
        return sendJson(res, 200, { ...trash, assets: trash.assets.map(publicAsset) });
      }
      if (req.method === 'GET' && path === '/api/status') return sendJson(res, 200, await capabilities());
      if (path.startsWith('/api/wan3/')) {
        if (!wan3Bridge) return sendJson(res, 503, { error: 'Wan3.0 流程未加载' });
        if (path === '/api/wan3/config') {
          if (req.method === 'GET') return sendJson(res, 200, wan3Bridge.getConfig());
          if (req.method === 'PUT') return sendJson(res, 200, wan3Bridge.configure(await readJson(req)));
        }
        if (req.method === 'GET' && path === '/api/wan3/status') return sendJson(res, 200, await wan3Bridge.status());
        if ((match = path.match(/^\/api\/wan3\/shots\/([\w-]+)\/(sources|jobs)$/))) {
          store.getShot(match[1]);
          if (req.method === 'GET') return sendJson(res, 200, match[2] === 'sources' ? wan3Bridge.sources(match[1]) : wan3Bridge.listJobs(match[1]));
          if (req.method === 'POST' && match[2] === 'jobs') {
            const body = await readJson(req); assertActiveShot(match[1]);
            return sendJson(res, 202, await wan3Bridge.submit(match[1], body));
          }
        }
        if (req.method === 'POST' && (match = path.match(/^\/api\/wan3\/jobs\/([\w-]+)\/(poll|resolve)$/))) {
          return sendJson(res, 200, match[2] === 'poll' ? await wan3Bridge.poll(match[1]) : wan3Bridge.resolve(match[1], (await readJson(req)).resolution));
        }
        if (req.method === 'GET' && (match = path.match(/^\/api\/wan3\/jobs\/([\w-]+)\/(video|reference|camera)$/))) {
          const media = await wan3Bridge.output(match[1], match[2], { range: req.headers.range });
          res.writeHead(media.status, Object.fromEntries(media.headers.entries()));
          if (!media.body) return res.end();
          const stream = Readable.fromWeb(media.body);
          stream.on('error', error => res.destroy(error));
          res.on('close', () => stream.destroy());
          return stream.pipe(res);
        }
        return sendJson(res, 404, { error: 'Wan3.0 接口不存在' });
      }
      if (req.method === 'POST' && path === '/api/blender/connect') {
        if (!sceneBridge?.connectService) return sendJson(res, 503, { error: 'Blender 连接服务未加载' });
        return sendJson(res, 200, await sceneBridge.connectService());
      }
      if (path.startsWith('/api/video/') || /^\/api\/shots\/[\w-]+\/video$/.test(path)) {
        if (!videoBridge) return sendJson(res, 503, { error: '视频接口未加载' });
        if (path === '/api/video/config') {
          if (req.method === 'GET') return sendJson(res, 200, videoBridge.getConfig());
          if (req.method === 'PUT') return sendJson(res, 200, videoBridge.configure(await readJson(req, 4 * 1024 * 1024)));
        }
        if (req.method === 'GET' && path === '/api/video/status') return sendJson(res, 200, await videoBridge.status());
        if (req.method === 'GET' && path === '/api/video/presets/blender-depth')
          return sendJson(res, 200, JSON.parse(readFileSync(resolve(here, '../workflows/minimax-h3-blender-depth-8gb.api.json'), 'utf8')));
        if ((match = path.match(/^\/api\/shots\/([\w-]+)\/video$/))) {
          store.getShot(match[1]);
          if (req.method === 'GET') return sendJson(res, 200, videoBridge.listJobs(match[1]));
          if (req.method === 'POST') {
            const body = await readJson(req); assertActiveShot(match[1]);
            return sendJson(res, 202, await videoBridge.submit(match[1], body));
          }
        }
        if (req.method === 'POST' && (match = path.match(/^\/api\/video\/jobs\/([\w-]+)$/))) return sendJson(res, 200, await videoBridge.poll(match[1]));
        if (req.method === 'POST' && (match = path.match(/^\/api\/video\/jobs\/([\w-]+)\/resolve$/))) return sendJson(res, 200, videoBridge.resolve(match[1], (await readJson(req)).resolution));
        if (req.method === 'GET' && (match = path.match(/^\/api\/video\/jobs\/([\w-]+)\/motion$/))) {
          const motion = Buffer.from(JSON.stringify(videoBridge.motion(match[1]), null, 2));
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="motion.json"', 'Content-Length': motion.length, 'Cache-Control': 'no-store' });
          return res.end(motion);
        }
        if (req.method === 'GET' && (match = path.match(/^\/api\/video\/jobs\/([\w-]+)\/(control|camera)$/))) {
          const source = await videoBridge.control(match[1], match[2], { range: req.headers.range });
          res.writeHead(source.status, Object.fromEntries(source.headers.entries()));
          if (!source.body) return res.end();
          const stream = Readable.fromWeb(source.body);
          stream.on('error', error => res.destroy(error));
          res.on('close', () => stream.destroy());
          return stream.pipe(res);
        }
        if (req.method === 'GET' && (match = path.match(/^\/api\/video\/jobs\/([\w-]+)\/outputs\/(\d+)$/))) {
          const upstream = await videoBridge.output(match[1], Number(match[2]), { range: req.headers.range });
          const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
          for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (upstream.headers.has(header)) headers[header] = upstream.headers.get(header);
          res.writeHead(upstream.status, headers);
          if (!upstream.body) return res.end();
          const stream = Readable.fromWeb(upstream.body);
          stream.on('error', (error) => res.destroy(error));
          res.on('close', () => stream.destroy());
          return stream.pipe(res);
        }
      }
      if (path === '/api/browser/config') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { maxConcurrent: store.getMaxConcurrentRuns(), min: 1, max: 8, maxBatch: 8 });
        }
        if (req.method === 'PUT') {
          const body = await readJson(req);
          const maxConcurrent = store.setMaxConcurrentRuns(Number(body.maxConcurrent));
          return sendJson(res, 200, { maxConcurrent, min: 1, max: 8, maxBatch: 8 });
        }
      }
      if (req.method === 'GET' && path === '/api/browser/status') return sendJson(res, 200,
        executor?.status ? await executor.status() : {
          ready: false, state: 'disconnected', detail: 'GPT 网页执行器未加载',
          activeRunId: null, activeRunIds: [], activeCount: 0,
          unresolvedCount: store.countUnresolvedRuns(),
          maxConcurrent: store.getMaxConcurrentRuns(),
          canStartMore: false, activeRuns: store.listActiveRuns().map((run) => ({
            id: run.id, shotId: run.shotId, shotTitle: run.shotTitle, kind: run.kind,
            status: run.status, detail: run.detail, chatUrl: run.chatUrl, batch: run.inputs?.batch || null,
          })),
        });
      if (req.method === 'POST' && path === '/api/browser/connect') {
        if (!executor?.connect) return sendJson(res, 503, { error: 'GPT 网页执行器未加载' });
        return sendJson(res, 200, await executor.connect());
      }
      if (req.method === 'POST' && path === '/api/browser/disconnect') {
        if (!executor?.close) return sendJson(res, 503, { error: 'GPT 网页执行器未加载' });
        await executor.close(); return sendJson(res, 200, { ready: false, state: 'disconnected' });
      }
      if (req.method === 'GET' && path === '/api/shots') return sendJson(res, 200, store.listShots(url.searchParams.get('projectId') ?? undefined));
      if (req.method === 'POST' && path === '/api/shots') return sendJson(res, 201, store.createShot(await readJson(req)));
      if (req.method === 'GET' && path === '/api/assets') return sendJson(res, 200, store.listAssets(url.searchParams.get('projectId') ?? undefined).map(publicAsset));
      if (req.method === 'POST' && path === '/api/assets') {
        const bytes = await readBody(req, maxImage);
        const asset = await importImage(store, { name: url.searchParams.get('name') || 'image', role: url.searchParams.get('role') || 'reference',
          projectId: url.searchParams.get('projectId') ?? undefined, bytes });
        return sendJson(res, 201, publicAsset(asset));
      }
      if (req.method === 'GET' && (match = path.match(/^\/api\/assets\/([\w-]+)\/content$/))) {
        const asset = store.getAsset(match[1]);
        res.writeHead(200, { 'Content-Type': asset.mime, 'Content-Length': statSync(asset.path).size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return createReadStream(asset.path).pipe(res);
      }
      if (req.method === 'DELETE' && (match = path.match(/^\/api\/assets\/([\w-]+)$/))) {
        return sendJson(res, 200, publicAsset(store.archiveAsset(match[1])));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/assets\/([\w-]+)\/restore$/))) {
        return sendJson(res, 200, publicAsset(store.restoreAsset(match[1])));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/restore$/))) {
        return sendJson(res, 200, store.restoreShot(match[1]));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/duplicate$/))) {
        return sendJson(res, 201, store.duplicateShot(match[1], await readJson(req)));
      }
      if ((match = path.match(/^\/api\/shots\/([\w-]+)\/sequence(?:\/(approve|resume))?$/))) {
        if (!sequence) return sendJson(res, 503, { error: '首尾帧执行器未加载' });
        const [, shotId, operation] = match;
        if (req.method === 'GET' && !operation) return sendJson(res, 200, sequence.view(shotId));
        if (req.method === 'POST') {
          const body = await readJson(req); assertActiveShot(shotId);
          const value = operation === 'approve' ? sequence.approve(shotId, body)
            : operation === 'resume' ? await sequence.resume(shotId, body) : await sequence.begin(shotId, body);
          return sendJson(res, 202, value);
        }
      }
      if ((match = path.match(/^\/api\/shots\/([\w-]+)$/))) {
        if (req.method === 'GET') return sendJson(res, 200, { ...store.getShot(match[1]), references: store.getShotAssets(match[1]).map(publicAsset), runs: store.listRuns().filter((run) => run.shotId === match[1]) });
        if (req.method === 'DELETE') {
          await readJson(req); assertActiveShot(match[1]);
          guardShotArchive(match[1]);
          return sendJson(res, 200, store.archiveShot(match[1]));
        }
        if (req.method === 'PATCH') {
          const body = await readJson(req), old = assertActiveShot(match[1]);
          if (body.title !== undefined && (typeof body.title !== 'string' || !body.title.trim())) throw new Error('请输入镜头名称');
          if (body.aspect !== undefined && body.aspect !== old.aspect && store.getWhitebox(match[1])) {
            if (!sceneBridge) return sendJson(res, 503, { error: '需要连接 Blender 才能同步白膜画幅' });
            await sceneBridge.updateAspect(match[1], body.aspect);
          }
          return sendJson(res, 200, store.updateShot(match[1], body));
        }
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/assets$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.linkAsset(match[1], body.assetId, body.role).map(publicAsset));
      }
      if (req.method === 'PUT' && (match = path.match(/^\/api\/shots\/([\w-]+)\/layout$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.saveLayout(match[1], body.positions));
      }
      if (req.method === 'DELETE' && (match = path.match(/^\/api\/shots\/([\w-]+)\/assets\/([\w-]+)$/))) {
        await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.unlinkAsset(match[1], match[2], url.searchParams.get('role')).map(publicAsset));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/scene$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.setScene(match[1], body));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/actor$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.setActor(match[1], body));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/scene-changed$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.touchScene(match[1], body.version));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/approve-scene$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.approveScene(match[1], body.version));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/approve-actor$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        return sendJson(res, 200, store.approveActor(match[1], body.assetId, body.version));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/run$/))) {
        const body = await readJson(req); assertActiveShot(match[1]);
        if (!executor) return sendJson(res, 503, { error: 'Codex 执行器未连接，请在当前对话中接管' });
        const count = body.count === undefined ? 1 : Number(body.count);
        if (!Number.isInteger(count) || count < 1 || count > 8) throw new Error('单次生图份数须为 1–8 的整数');
        if (count === 1) return sendJson(res, 202, await executor.startRun(match[1], body.kind));
        if (!executor.startRuns) throw new Error('当前执行器不支持一次生图多份');
        const runs = await executor.startRuns(match[1], body.kind, { count });
        return sendJson(res, 202, { runs, run: runs[0], count: runs.length });
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/shots\/([\w-]+)\/cancel-tasks$/))) {
        await readJson(req); assertActiveShot(match[1]);
        const stoppedSequence = sequence?.cancel ? sequence.cancel(match[1]) : store.cancelSequence(match[1]);
        const cancelled = store.cancelShotRuns(match[1]);
        executor?.wakeScheduler?.();
        return sendJson(res, 200, {
          cancelled: cancelled.length, stoppedSequence,
          finishing: cancelled.some(run => executor?.hasActiveRun?.(run.id) || run.id === executor?.active?.runId),
        });
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/runs\/([\w-]+)\/resolve$/))) {
        const body = await readJson(req); return sendJson(res, 200, store.resolveInterruptedRun(match[1], body.resolution));
      }
      if (req.method === 'POST' && (match = path.match(/^\/api\/runs\/([\w-]+)\/recover$/))) {
        if (!executor?.recoverRun) return sendJson(res, 503, { error: 'GPT 网页执行器未加载' });
        return sendJson(res, 202, await executor.recoverRun(match[1]));
      }
      if (req.method === 'GET' && (match = path.match(/^\/api\/shots\/([\w-]+)\/export$/))) {
        const body = await exportShot(store, match[1]);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="tunseng-reference.zip"', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      if ((match = path.match(/^\/api\/shots\/([\w-]+)\/whitebox$/))) {
        if (req.method === 'GET') {
          const box = store.getWhitebox(match[1]);
          return sendJson(res, 200, publicWhitebox(box));
        }
        if (req.method === 'POST') {
          await readJson(req); assertActiveShot(match[1]);
          if (!sceneBridge) return sendJson(res, 503, { error: 'Blender 未连接' });
          return sendJson(res, 201, publicWhitebox(await sceneBridge.create(match[1])));
        }
      }
      if (req.method === 'GET' && (match = path.match(/^\/api\/shots\/([\w-]+)\/whitebox\/model$/))) {
        const box = store.getWhitebox(match[1]);
        if (!box || !existsSync(box.glbPath)) return sendJson(res, 404, { error: '白膜预览文件不存在' });
        res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Length': statSync(box.glbPath).size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return createReadStream(box.glbPath).pipe(res);
      }
      if ((match = path.match(/^\/api\/shots\/([\w-]+)\/whitebox\/(transform|tracks|capture|frame|actual|adopt|add)$/))) {
        if (!sceneBridge) return sendJson(res, 503, { error: 'Blender 未连接' });
        const [, shotId, action] = match;
        if (req.method === 'GET' && action === 'actual') return sendJson(res, 200, await sceneBridge.readActual(shotId));
        if (req.method === 'GET' && action === 'frame') return sendJson(res, 200, await sceneBridge.readFrame(shotId, Number(url.searchParams.get('at'))));
        if (req.method === 'POST') {
          const body = await readJson(req); assertActiveShot(shotId);
          if (action === 'transform') return sendJson(res, 200, publicWhitebox(await sceneBridge.updateTransform(shotId, body)));
          if (action === 'tracks') return sendJson(res, 200, publicWhitebox(await sceneBridge.updateTracks(shotId, body)));
          if (action === 'capture') return sendJson(res, 200, publicAsset(await sceneBridge.capture(shotId, body)));
          if (action === 'adopt') return sendJson(res, 200, publicWhitebox(await sceneBridge.adoptExternal(shotId, body.expectedRevision)));
          if (action === 'add') return sendJson(res, 200, publicWhitebox(await sceneBridge.addObject(shotId, body)));
        }
      }
      if (path.startsWith('/api/')) return sendJson(res, 404, { error: '接口不存在' });
      if (req.method !== 'GET') return sendJson(res, 405, { error: '不支持此操作' });
      const file = resolve(distDirectory, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)));
      const rel = relative(resolve(distDirectory), file);
      if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(file) || !statSync(file).isFile()) return sendJson(res, 404, { error: '页面不存在，请先构建工作台' });
      const bytes = readFileSync(file);
      res.writeHead(200, { 'Content-Type': mimeTypes[extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': bytes.length, 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    } catch (error) {
      if (res.headersSent) return res.destroy(error);
      const status = error.status || (/未找到|不存在/.test(error.message) ? 404 : /已有任务|版本已变化|待核对/.test(error.message) ? 409 : 400);
      return sendJson(res, status, { error: error.message || '操作失败' });
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const root = resolve(process.env.TUNSENG_DATA_DIR || join(here, '../data'));
  const store = createStore({ root });
  const recovered = store.recoverInterruptedRuns();
  const sceneBridge = new BlenderBridge({ store });
  const executor = new GptExtensionExecutor({ store });
  const videoBridge = new VideoBridge({ store, sceneBridge });
  const sequence = new ShotSequence({ store, sceneBridge, executor, videoBridge });
  const wan3Bridge = new Wan3Bridge({ store, renderReference: captureWan3Reference });
  const cineforge = new CineForgeWorkspace({ dataRoot: root });
  const server = createHttpServer({ store, sceneBridge, executor, videoBridge, sequence, wan3Bridge, cineforge, capabilities: async () => ({
    codex: { ready: true, detail: '本地网页执行器已加载；Codex 可通过 MCP 接管' },
    browser: await executor.status(),
    blender: await sceneBridge.status(),
  }) });
  const port = Number(process.env.TUNSENG_PORT || 7869);
  server.listen(port, '127.0.0.1', () => console.log(`工作台：http://127.0.0.1:${port}/；待核对任务：${recovered}`));
  executor.reconnect().catch(() => {}).finally(() => sequence.restore());
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(async () => {
    await cineforge.close();
    wan3Bridge.close();
    sequence.close();
    for (const runId of (executor.activeRunIds?.() || (executor.active ? [executor.active.runId] : []))) {
      executor.failRun(runId, new Error('本地服务退出，需要核对原对话'));
    }
    await executor.close({ keepProxy: true }).catch(() => {}); await sceneBridge.close(); store.close(); process.exit(0);
  }));
}
