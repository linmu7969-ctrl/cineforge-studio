import type { Express } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Store, JobRecord } from './store';
import type { JobEngine } from './jobs';
import type { CanvasNode } from '../shared/types';
import { HttpError } from './errors';
import { persistMedia } from './media';
import { idSchema, nodeDataSchema, positionSchema } from './schema';
import { editMedia, exportVideo } from './workbench-media';
import { attachWorkbenchWebImages } from './workbench-web-images';
import type { WebImageRunner } from './workbench-aside';

const viewport = positionSchema.extend({ zoom: z.number().min(0.02).max(10) });
const editorNode = z.object({
  id: idSchema,
  type: z.string().max(100).optional(),
  position: positionSchema,
  data: z.record(z.string(), z.unknown()),
}).passthrough();
const editorEdge = z.object({
  id: z.string().min(1).max(400), source: idSchema, target: idSchema,
}).passthrough();
const editorCanvas = z.object({
  id: idSchema, name: z.string().max(200),
  nodes: z.array(editorNode).max(1500), edges: z.array(editorEdge).max(6000), viewport,
});
const editorDocument = z.object({
  projectName: z.string().max(200),
  activeCanvasId: idSchema,
  canvases: z.array(editorCanvas).min(1).max(100),
  removedCanvases: z.array(editorCanvas.extend({ removedAt: z.string().max(50) })).max(100),
});
const editorWrite = z.object({ version: z.number().int().nonnegative(), document: editorDocument });
const editorSubmission = z.object({
  nodeId: idSchema,
  idempotencyKey: idSchema,
  kind: nodeDataSchema.shape.kind,
  title: nodeDataSchema.shape.title,
  prompt: nodeDataSchema.shape.prompt.trim().min(1),
  position: positionSchema,
  model: nodeDataSchema.shape.model,
  aspectRatio: nodeDataSchema.shape.aspectRatio,
  duration: nodeDataSchema.shape.duration,
  resolution: nodeDataSchema.shape.resolution,
  audio: z.boolean().optional(),
  references: z.array(z.object({
    assetId: idSchema,
    role: z.enum(['first_frame', 'last_frame', 'reference_image']).optional(),
  })).max(8),
}).strict();

function readEditor(store: Store, projectId: string) {
  const project = store.project(projectId);
  const row = store.db.prepare('SELECT version, document FROM workbench_editors WHERE project_id=?').get(projectId);
  return row ? { version: Number(row.version), document: JSON.parse(String(row.document)) } : { version: 0, document: null, projectName: project.name };
}

function writeEditor(store: Store, projectId: string, value: z.infer<typeof editorWrite>) {
  const { document } = value;
  const tabs = new Set(document.canvases.map(canvas => canvas.id));
  if (tabs.size !== document.canvases.length || !tabs.has(document.activeCanvasId)) {
    throw new HttpError(400, '画布标签无效');
  }
  for (const canvas of [...document.canvases, ...document.removedCanvases]) {
    const nodes = new Set(canvas.nodes.map(node => node.id));
    const edges = new Set(canvas.edges.map(edge => edge.id));
    if (nodes.size !== canvas.nodes.length || edges.size !== canvas.edges.length ||
        canvas.edges.some(edge => !nodes.has(edge.source) || !nodes.has(edge.target))) {
      throw new HttpError(400, '画布节点或连线无效');
    }
  }
  return store.transaction(() => {
    const current = readEditor(store, projectId);
    if (current.version !== value.version) throw new HttpError(409, '画布已在其他窗口修改，请重新加载');
    const version = current.version + 1;
    store.db.prepare('INSERT INTO workbench_editors VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET document=excluded.document, version=excluded.version')
      .run(projectId, JSON.stringify(document), version);
    return { version };
  });
}

function publicJob(store: Store, job: JobRecord) {
  const data = store.canvas(job.projectId).nodes.find(node => node.id === job.nodeId)?.data;
  const archived = job.status === 'succeeded' && job.resultJson
    ? JSON.parse(job.resultJson) as { text?: string; url?: string; assetId?: string } : undefined;
  const result = archived?.assetId || archived?.text ? archived : data?.jobId === job.id
    ? { text: data.text, url: data.url, assetId: data.assetId } : undefined;
  return {
    id: job.id, status: job.status, kind: job.kind, error: job.error,
    createdAt: job.createdAt, title: data?.title, ambiguous: Boolean(job.ambiguous),
    result: job.status === 'succeeded' ? result : undefined,
  };
}

export function attachWorkbenchEditor(app: Express, store: Store, jobs: JobEngine, runner: WebImageRunner) {
  const base = '/api/workbench/projects/:id';
  const webImages = attachWorkbenchWebImages(app, store, (projectId, task) => {
    const current = editorDocument.safeParse(readEditor(store, projectId).document);
    const node = current.data?.canvases.find(canvas => canvas.id === task.canvasId)?.nodes.find(node => node.id === task.nodeId);
    const kind = task.kind ?? 'image';
    return node?.type === kind && node.data[kind === 'video' ? 'studioWebVideoTaskId' : 'studioWebImageTaskId'] === task.id;
  }, runner);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 2 } });
  app.get(`${base}/editor`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const current = readEditor(store, projectId);
    if (current.document) webImages.reflect(projectId, current.document.canvases);
    res.json(current);
  });
  app.put(`${base}/editor`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const value = editorWrite.parse(req.body);
    webImages.reflect(projectId, value.document.canvases);
    res.json(writeEditor(store, projectId, value));
  });
  app.get(`${base}/assets`, (req, res) => {
    const id = idSchema.parse(req.params.id);
    store.project(id);
    res.json({ assets: store.assets(id) });
  });
  app.post(`${base}/assets`, upload.single('file'), (req, res) => {
    if (!req.file) throw new HttpError(400, '请选择图片、视频或音频文件');
    const id = idSchema.parse(req.params.id);
    const name = typeof req.body.name === 'string' ? req.body.name : req.file.originalname;
    res.status(201).json({ asset: persistMedia(store, id, name, req.file.buffer) });
  });
  app.post(`${base}/generate`, (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    const { nodeId, idempotencyKey, references, position, ...data } = editorSubmission.parse(req.body);
    const existing = store.existingJob(projectId, nodeId, idempotencyKey) ||
      store.activeJobs(projectId).find(job => job.nodeId === nodeId);
    if (existing) return res.status(202).json({ job: publicJob(store, existing) });
    if (store.ambiguousJob(projectId, nodeId)) throw new HttpError(409, '供应商可能已收到上一次提交，请先在任务历史核对');
    const sources = references.map(({ assetId }, index): CanvasNode => {
      const asset = store.asset(assetId, projectId);
      if (asset.kind !== 'image') throw new HttpError(400, '当前生成接口的参考素材必须是图片');
      return {
        id: `${nodeId}-ref-${index}`, type: 'creative',
        position: { x: position.x - 320, y: position.y + index * 180 },
        data: { title: asset.name, kind: 'image', prompt: '', assetId, url: asset.url },
      };
    });
    const sourcePrefix = `${nodeId}-ref-`;
    store.mutateCanvas(projectId, canvas => {
      const retainedNodes = canvas.nodes.filter(node => node.id !== nodeId && !node.id.startsWith(sourcePrefix));
      const previous = canvas.nodes.find(node => node.id === nodeId);
      const generationData = { ...previous?.data, ...data, model: data.model };
      canvas.nodes = [...retainedNodes, ...sources, { id: nodeId, type: 'creative', position, data: generationData }];
      canvas.edges = canvas.edges.filter(edge => !edge.source.startsWith(sourcePrefix));
      for (const [index, source] of sources.entries()) {
        canvas.edges.push({ id: `${nodeId}-input-${index}`, source: source.id, target: nodeId, targetHandle: references[index].role });
      }
    });
    return res.status(202).json({ job: publicJob(store, jobs.create(projectId, nodeId, idempotencyKey)) });
  });
  app.get(`${base}/jobs/:jobId`, (req, res) => {
    const job = store.job(idSchema.parse(req.params.jobId));
    if (job.projectId !== idSchema.parse(req.params.id)) throw new HttpError(404, '任务不存在');
    res.json({ job: publicJob(store, job) });
  });
  app.get(`${base}/jobs`, (req, res) => {
    const id = idSchema.parse(req.params.id);
    store.project(id);
    res.json({ jobs: store.jobs(id).filter(job => job.nodeId.startsWith('wb-')).map(job => publicJob(store, store.job(job.id))) });
  });
  app.post(`${base}/jobs/:jobId/resolve`, (req, res) => {
    z.object({ confirmedNotSubmitted: z.literal(true) }).parse(req.body);
    jobs.resolve(idSchema.parse(req.params.id), idSchema.parse(req.params.jobId));
    res.json({ ok: true });
  });
  app.get(`${base}/agent-canvas`, (req, res) => {
    const { nodes, edges } = store.canvas(idSchema.parse(req.params.id));
    const visible = nodes.filter(node => !node.id.startsWith('wb-'));
    const ids = new Set(visible.map(node => node.id));
    res.json({ nodes: visible, edges: edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) });
  });
  app.post(`${base}/export-video`, async (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    res.status(201).json({ asset: await exportVideo(store, projectId, req.body) });
  });
  app.post(`${base}/edit-media`, async (req, res) => {
    const projectId = idSchema.parse(req.params.id);
    res.status(201).json({ asset: await editMedia(store, projectId, req.body) });
  });
  return webImages.close;
}
