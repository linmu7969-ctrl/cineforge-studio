import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Asset } from '../shared/types';
import { HttpError } from './errors';
import { persistMedia } from './media';
import { idSchema, nodeDataSchema } from './schema';
import type { Store } from './store';
import { AsideSubmissionError, type WebImageRunner } from './workbench-aside';

const webImageRequest = z.object({
  canvasId: idSchema, nodeId: idSchema,
  provider: z.enum(['gpt-web', 'gemini-web', 'google-flow']),
  prompt: z.string().trim().min(1).max(30000),
  ratio: nodeDataSchema.shape.aspectRatio.unwrap(),
  referenceIds: z.array(idSchema).max(8), auto: z.boolean().optional(),
  kind: z.enum(['image', 'video']).optional(), duration: z.number().int().min(3).max(15).optional(),
  frames: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
}).strict();

export type WebImageTask = Omit<z.infer<typeof webImageRequest>, 'referenceIds'> & {
  id: string;
  stage: 'waiting' | 'claimed' | 'submitted' | 'succeeded' | 'cancelled' | 'failed';
  error?: string;
  references: Array<Pick<Asset, 'id' | 'name' | 'url'>>;
  sourceUrl?: string;
  asset?: Asset;
};

type Task = WebImageTask;

const providerSites: Record<Task['provider'], string[]> = {
  'gpt-web': ['chatgpt.com'],
  'gemini-web': ['gemini.google.com'],
  'google-flow': ['flow.google.com', 'labs.google'],
};

export function attachWorkbenchWebImages(app: Express, store: Store, isCurrentTarget: (projectId: string, task: Task) => boolean, runner: WebImageRunner) {
  const path = '/api/workbench/projects/:id/web-images';
  const resultUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 0 } }).single('file');
  store.db.exec(`CREATE TABLE IF NOT EXISTS workbench_web_images (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, task TEXT NOT NULL
  )`);
  const list = store.db.prepare('SELECT task FROM workbench_web_images WHERE project_id=? ORDER BY rowid DESC');
  const read = store.db.prepare('SELECT task FROM workbench_web_images WHERE project_id=? AND id=?');
  const patch = store.db.prepare('UPDATE workbench_web_images SET task=? WHERE project_id=? AND id=?');
  const get = (projectId: string, taskId: string): Task => {
    const row = read.get(projectId, taskId);
    if (!row) throw new HttpError(404, '网页生图任务不存在');
    return JSON.parse(String(row.task)) as Task;
  };
  const save = (projectId: string, task: Task) => { patch.run(JSON.stringify(task), projectId, task.id); };

  function submitted(task: Task, sourceUrl: string) {
    const url = new URL(sourceUrl);
    if (sourceUrl.length > 1400 || url.protocol !== 'https:' || url.username || url.password || url.port || !providerSites[task.provider].includes(url.hostname) ||
      (url.hostname === 'labs.google' && !url.pathname.startsWith('/fx/tools/flow'))) throw new HttpError(400, '提交地址不属于该网页生图服务');
    task.stage = 'submitted';
    task.sourceUrl = sourceUrl;
  }

  function complete(projectId: string, task: Task, name: string, bytes: Buffer) {
    if (task.stage !== 'submitted' || !isCurrentTarget(projectId, task)) throw new HttpError(409, '任务尚未提交或原节点已变更');
    store.transaction(() => {
      task.asset = persistMedia(store, projectId, name, bytes, task.kind ?? 'image');
      task.stage = 'succeeded';
      delete task.error;
      save(projectId, task);
    });
  }

  const runnable = store.db.prepare(`SELECT project_id, task FROM workbench_web_images
    WHERE json_extract(task, '$.auto') = 1 AND json_extract(task, '$.error') IS NULL
    AND json_extract(task, '$.stage') IN ('waiting', 'claimed', 'submitted') ORDER BY rowid`);
  const shutdown = new AbortController();
  let active = false;

  async function run(projectId: string, task: Task) {
    if (task.stage === 'claimed') {
      task.error = '工作台曾在网页提交期间关闭，请先打开网页核对原任务';
      save(projectId, task);
      return;
    }
    if (task.stage === 'waiting') {
      task.stage = 'claimed';
      save(projectId, task);
      try {
        submitted(task, await runner.submit(task, shutdown.signal));
        if (shutdown.signal.aborted) return;
        save(projectId, task);
      } catch (error) {
        if (shutdown.signal.aborted) return;
        if (error instanceof AsideSubmissionError && !error.mayHaveSubmitted) task.stage = 'failed';
        task.error = error instanceof Error ? error.message : '网页提交失败，请检查 Aside 浏览器';
        save(projectId, task);
        return;
      }
    }
    try {
      const original = await runner.download(task, shutdown.signal);
      if (shutdown.signal.aborted) return;
      const current = get(projectId, task.id);
      if (current.stage !== 'succeeded') complete(projectId, current, original.name, original.bytes);
    } catch (error) {
      if (shutdown.signal.aborted) return;
      const current = get(projectId, task.id);
      if (current.stage === 'succeeded') return;
      current.error = error instanceof Error ? error.message : '原图下载失败';
      save(projectId, current);
    }
  }

  function tick() {
    if (active || shutdown.signal.aborted) return;
    const next = runnable.all().map(row => ({
      projectId: String(row.project_id), task: JSON.parse(String(row.task)) as Task,
    })).find(({ projectId, task }) => task.stage === 'claimed' || isCurrentTarget(projectId, task));
    if (!next) return;
    active = true;
    void run(next.projectId, next.task).catch(error => {
      console.error('Aside web image task failed:', error instanceof Error ? error.name : 'UnknownError');
    }).finally(() => { active = false; });
  }

  const timer = setInterval(tick, 750);
  timer.unref();

  app.get(path, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    store.project(projectId);
    res.json({ tasks: list.all(projectId).map(row => JSON.parse(String(row.task))) });
  });
  app.post(path, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    store.project(projectId);
    const { referenceIds, ...input } = webImageRequest.parse(req.body);
    if (input.kind === 'video') {
      if (input.provider !== 'google-flow' || !input.auto || !['16:9', '9:16'].includes(input.ratio) ||
        input.duration === undefined || input.frames === undefined || referenceIds.length !== input.frames) {
        throw new HttpError(400, 'Flow 视频需要自动执行、16:9 或 9:16 比例、时长及与模式相符的首尾帧');
      }
    } else if (input.frames !== undefined || input.duration !== undefined) {
      throw new HttpError(400, '图片任务不接受视频参数');
    }
    const references = [...new Set(referenceIds)].map(id => {
      const asset = store.asset(id, projectId);
      if (asset.kind !== 'image') throw new HttpError(400, '网页生图只能使用图片参考素材');
      return { id, name: asset.name, url: asset.url };
    });
    if (input.kind === 'video' && references.length !== input.frames) throw new HttpError(400, 'Flow 首尾帧需要两张独立图片');
    const existing = list.all(projectId).map(row => JSON.parse(String(row.task)) as Task).find(task =>
      task.canvasId === input.canvasId && task.nodeId === input.nodeId && !['succeeded', 'cancelled', 'failed'].includes(task.stage));
    if (existing) {
      if (input.auto && existing.stage === 'waiting' && !existing.auto &&
          existing.provider === input.provider && existing.prompt === input.prompt && existing.ratio === input.ratio &&
          (existing.kind ?? 'image') === (input.kind ?? 'image') && existing.duration === input.duration && existing.frames === input.frames &&
          JSON.stringify(existing.references.map(item => item.id)) === JSON.stringify(references.map(item => item.id))) {
        existing.auto = true;
        save(projectId, existing);
      }
      return res.json({ task: existing });
    }
    const task: Task = { ...input, id: randomUUID(), stage: 'waiting', references };
    store.db.prepare('INSERT INTO workbench_web_images VALUES(?,?,?)').run(task.id, projectId, JSON.stringify(task));
    return res.status(201).json({ task });
  });
  app.get(`${path}/:taskId`, (req, res) => res.json({ task: get(idSchema.parse(req.params.id), idSchema.parse(req.params.taskId)) }));
  app.post(`${path}/:taskId/claim`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    if (task.auto || task.stage !== 'waiting' || !isCurrentTarget(projectId, task)) throw new HttpError(409, '任务已领取、取消或尚未保存到画布');
    task.stage = 'claimed';
    save(projectId, task);
    res.json({ task });
  });
  app.post(`${path}/:taskId/cancel`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    if (task.stage !== 'waiting') throw new HttpError(409, '任务已领取，先核对原网页');
    task.stage = 'cancelled';
    save(projectId, task);
    res.json({ task });
  });
  app.post(`${path}/:taskId/release`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    z.object({ confirmedNotSubmitted: z.literal(true) }).strict().parse(req.body);
    if (task.auto || task.stage !== 'claimed') throw new HttpError(409, '仅能释放已领取、未提交的手动任务');
    task.stage = 'waiting';
    save(projectId, task);
    res.json({ task });
  });
  app.post(`${path}/:taskId/submitted`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    const { sourceUrl } = z.object({ sourceUrl: z.string().url().max(1400) }).strict().parse(req.body);
    if (task.stage === 'submitted' && task.sourceUrl === sourceUrl) return res.json({ task });
    if (task.auto || task.stage !== 'claimed') throw new HttpError(409, '手动任务尚未领取或已结束');
    submitted(task, sourceUrl);
    save(projectId, task);
    return res.json({ task });
  });
  app.post(`${path}/:taskId/resume`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    if (!task.auto || task.stage !== 'submitted' || !task.error || !isCurrentTarget(projectId, task)) {
      throw new HttpError(409, '没有可恢复下载的原图任务');
    }
    delete task.error;
    save(projectId, task);
    res.json({ task });
  });

  app.post(`${path}/:taskId/result`, resultUpload, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const task = get(projectId, idSchema.parse(req.params.taskId));
    if (task.stage === 'succeeded') return res.json({ task });
    if (!req.file) throw new HttpError(400, '请上传网页生成的原图文件');
    complete(projectId, task, req.file.originalname, req.file.buffer);
    return res.status(201).json({ task });
  });

  return {
    close() { clearInterval(timer); shutdown.abort(); },
    reflect(projectId: string, canvases: Array<{ id: string; nodes: Array<{ id: string; type?: string; data: Record<string, unknown> }> }>) {
      for (const canvas of canvases) {
        for (const node of canvas.nodes) {
          if (node.type !== 'image' && node.type !== 'video') continue;
          const video = node.type === 'video';
          const taskKey = video ? 'studioWebVideoTaskId' : 'studioWebImageTaskId';
          const errorKey = video ? 'studioWebVideoError' : 'studioWebImageError';
          const resultKey = video ? 'studioWebVideoResult' : 'studioWebImageResult';
          const taskId = node.data[taskKey];
          if (typeof taskId !== 'string') continue;
          const row = read.get(projectId, taskId);
          if (!row) continue;
          const task = JSON.parse(String(row.task)) as Task;
          if (!task.auto || task.canvasId !== canvas.id || task.nodeId !== node.id || (task.kind ?? 'image') !== node.type) continue;
          if (task.stage === 'failed' || (video && task.stage === 'cancelled')) {
            Object.assign(node.data, { [taskKey]: null, [errorKey]: task.error ?? null });
          } else if (task.stage === 'succeeded' && task.asset) {
            const url = '/studio-api' + task.asset.url;
            Object.assign(node.data, {
              [taskKey]: null, [errorKey]: null, studioAssetId: task.asset.id, filename: task.asset.name,
              ...(video ? { videoUrl: url, posterUrl: undefined, status: 'ready', durationSeconds: task.duration, resolution: '720P' }
                : { imageUrl: url, watermarkUrl: null, placeholderKind: null }),
              aiGenerated: true, studioState: 'succeeded', studioError: null, studioJobId: null,
              [resultKey]: { id: task.id, provider: task.provider, sourceUrl: task.sourceUrl },
            });
          }
        }
      }
    },
  };
}
