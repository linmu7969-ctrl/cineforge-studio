import { useEffect, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';
import { getDefaultNodeData, useCanvasStore, type CanvasData } from '@/store/canvasStore';

export type WorkbenchAsset = { id: string; name: string; kind: 'image' | 'video' | 'audio'; url: string; size: number };
export const FLOW_VIDEO_MODEL = 'Google Flow 网页版';
export type BrowserImageProvider = 'gpt-web' | 'gemini-web' | 'google-flow';
export type BrowserImageTask = {
  id: string;
  canvasId: string;
  nodeId: string;
  provider: BrowserImageProvider;
  stage: 'waiting' | 'claimed' | 'submitted' | 'succeeded' | 'cancelled' | 'failed';
  auto?: boolean;
  kind?: 'image' | 'video';
  duration?: number;
  error?: string;
  sourceUrl?: string;
  asset?: WorkbenchAsset;
};
type Kind = 'text' | 'image' | 'video';
type ReferenceRole = 'first_frame' | 'last_frame' | 'reference_image';
export type StudioJob = {
  id: string;
  kind: Kind;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  error?: string | null;
  ambiguous?: boolean;
  title?: string;
  createdAt?: string;
  result?: { url?: string; assetId?: string; text?: string };
};
type Submission = {
  nodeId: string;
  idempotencyKey: string;
  kind: Kind;
  title: string;
  prompt: string;
  position: { x: number; y: number };
  model?: string;
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  audio?: boolean;
  references: { assetId: string; role?: ReferenceRole }[];
};
export type StudioStatus = {
  authenticated: boolean;
  services: Record<Kind, { configured: boolean; model: string }>;
  settings?: { imageProvider?: 'openai' | 'bailian'; videoProvider?: 'bailian' | 'ark'; inherited?: { video?: boolean } };
};
type GenerationOptions = {
  prompt: string;
  kind: Kind;
  model?: string;
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  audio?: boolean;
  frames?: 0 | 1 | 2;
  count?: number;
  useSelfAsReference?: boolean;
};

let cachedStatus: StudioStatus | null = null;

export function useWorkbenchStatus() {
  const enabled = Boolean(workbenchProjectId());
  const [status, setStatus] = useState<StudioStatus | null>(() => cachedStatus);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let controller: AbortController | undefined;
    const load = () => {
      controller?.abort();
      controller = new AbortController();
      void fetch('/studio-api/api/status', { cache: 'no-store', signal: controller.signal })
        .then(res => res.ok ? res.json() : Promise.reject())
        .then((value: StudioStatus) => {
          if (!disposed) {
            cachedStatus = value;
            setStatus(value);
          }
        })
        .catch(() => {});
    };
    load();
    window.addEventListener('workbench-status-changed', load);
    return () => {
      disposed = true;
      controller?.abort();
      window.removeEventListener('workbench-status-changed', load);
    };
  }, [enabled]);
  return status;
}

const processing = new Set<string>();
const ratios = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', 'adaptive'];

export function workbenchProjectId() {
  if (typeof window === 'undefined') return null;
  const id = new URLSearchParams(window.location.search).get('workbenchProject');
  return id && /^[a-zA-Z0-9_-]{1,100}$/.test(id) ? id : null;
}

export function workbenchOrigin() {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(location.search).get('workbenchOrigin');
  return value && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(value) ? value : null;
}

export function openWorkbenchView(view: 'agent' | 'settings' | 'projects' | 'new-project') {
  const parentOrigin = workbenchOrigin();
  if (parentOrigin && window.parent !== window) window.parent.postMessage({ type: `cineforge:${view}` }, parentOrigin);
}

export function editorPath(projectId: string, suffix: string) {
  return `/studio-api/api/workbench/projects/${encodeURIComponent(projectId)}/${suffix}`;
}

export async function studioRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || `本地创作服务返回 ${response.status}`), { status: response.status });
  }
  return payload as T;
}

export function jsonRequest(method: 'PUT' | 'POST', value: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

export function mediaUrl(url: string) {
  return url.startsWith('/media/') ? `/studio-api${url}` : url;
}

export function assetData(asset: WorkbenchAsset) {
  const url = mediaUrl(asset.url);
  return {
    filename: asset.name,
    studioAssetId: asset.id,
    ...(asset.kind === 'image' ? { imageUrl: url, watermarkUrl: null, placeholderKind: null }
      : asset.kind === 'video' ? { videoUrl: url, status: 'ready', posterUrl: undefined }
      : { audioUrl: url }),
  };
}

export async function uploadWorkbenchAsset(project: string, file: Blob, name: string) {
  const body = new FormData();
  body.append('file', file, name);
  body.append('name', name);
  const { asset } = await studioRequest<{ asset: WorkbenchAsset }>(editorPath(project, 'assets'), { method: 'POST', body });
  window.dispatchEvent(new Event('workbench-assets-changed'));
  return asset;
}

export async function runMediaEdit(operation: Record<string, unknown>) {
  const project = workbenchProjectId();
  if (!project) throw new Error('请从工作台打开项目');
  const { asset } = await studioRequest<{ asset: WorkbenchAsset }>(editorPath(project, 'edit-media'), jsonRequest('POST', operation));
  window.dispatchEvent(new Event('workbench-assets-changed'));
  return asset;
}

export async function syncAgentCanvas() {
  const project = workbenchProjectId();
  const original = useCanvasStore.getState().getActiveCanvas();
  if (!project || !original) return 0;
  type AgentNode = {
    id: string;
    position: { x: number; y: number };
    data: { kind: Kind; title: string; prompt: string; text?: string; url?: string; assetId?: string };
  };
  const response = await studioRequest<{ nodes: AgentNode[]; edges: Edge[] }>(editorPath(project, 'agent-canvas'));
  const state = useCanvasStore.getState();
  const canvas = state.getActiveCanvas();
  if (!canvas || canvas.id !== original.id) throw new Error('画布已切换，请在当前画布重新同步');
  if (!response.nodes.length) return 0;
  const defaultSize: Record<Kind, { width: number; height: number }> = {
    text: { width: 320, height: 220 },
    image: { width: 320, height: 220 },
    video: { width: 420, height: 245 },
  };
  const imported = new Map(response.nodes.map(({ id, position, data }): [string, Node] => {
    const key = `agent-${id}`;
    const existing = canvas.nodes.find(node => node.id === key);
    const size = defaultSize[data.kind] ?? { width: 320, height: 220 };
    const media = data.url && data.assetId && data.kind !== 'text'
      ? assetData({ id: data.assetId, name: data.title, kind: data.kind, url: data.url, size: 0 }) : {};
    return [key, {
      id: key,
      type: data.kind,
      position: existing?.position ?? position,
      width: existing?.width ?? size.width,
      height: existing?.height ?? size.height,
      ...(existing?.style ? { style: existing.style } : {}),
      data: { ...getDefaultNodeData(data.kind), ...existing?.data, ...media,
        filename: data.title, prompt: data.prompt,
        ...(data.kind === 'text' ? { content: data.text ?? data.prompt } : {}),
      },
    }];
  }));
  const nodes = [...canvas.nodes.filter(node => !imported.has(node.id)), ...imported.values()];
  const edges: Edge[] = response.edges.map(edge => ({
    id: `agent-${edge.id}`, source: `agent-${edge.source}`, target: `agent-${edge.target}`,
    sourceHandle: 'source', targetHandle: 'target', type: 'default',
  }));
  const existingEdges = new Set(canvas.edges.map(edge => edge.id));
  state.setNodes(nodes, { recordHistory: true });
  state.setEdges([...canvas.edges, ...edges.filter(edge => !existingEdges.has(edge.id))]);
  return imported.size;
}

export function updateWorkbenchNode(canvasId: string, nodeId: string, patch: Record<string, unknown>) {
  useCanvasStore.setState(state => {
    const canvas = state.canvases.find(item => item.id === canvasId);
    const existing = canvas?.nodes.find(node => node.id === nodeId);
    if (!canvas || !existing || Object.entries(patch).every(([key, value]) => Object.is(existing.data[key], value))) return state;
    return {
      canvases: state.canvases.map(item => item !== canvas ? item : {
        ...item, nodes: item.nodes.map(node => node === existing ? { ...node, data: { ...node.data, ...patch } } : node),
      }),
    };
  });
}

async function referenceAsset(project: string, canvasId: string, node: Node) {
  if (typeof node.data.studioAssetId === 'string') return node.data.studioAssetId;
  const source = node.data.imageUrl;
  if (typeof source !== 'string' || !source) throw new Error(`参考图「${node.data.filename || '图片'}」没有可用的图片`);
  if ((!source.startsWith('/') || source.startsWith('//')) && !source.startsWith('data:image/') && !source.startsWith('blob:')) {
    throw new Error('请先把外部参考图上传到当前项目');
  }
  const response = await fetch(source);
  if (!response.ok) throw new Error('参考图读取失败，请重新导入');
  const blob = await response.blob();
  const asset = await uploadWorkbenchAsset(project, blob, String(node.data.filename || '参考图.png'));
  updateWorkbenchNode(canvasId, node.id, assetData(asset));
  return asset.id;
}

function journalKey(project: string) {
  return `workbench.cineforge.pending.${project}`;
}

type Pending = { canvasId: string; nodeId: string; payload: Submission; jobId?: string };

function readJournal(project: string): Pending[] {
  try {
    return JSON.parse(localStorage.getItem(journalKey(project)) ?? '[]') as Pending[];
  } catch {
    return [];
  }
}

function recordPending(project: string, item: Pending, remove = false) {
  try {
    const pending = readJournal(project).filter(entry => entry.nodeId !== item.nodeId || entry.canvasId !== item.canvasId);
    if (!remove) pending.push(item);
    localStorage.setItem(journalKey(project), JSON.stringify(pending));
  } catch {
    // The editor document also stores the recovery pointer.
  }
}

function delay(milliseconds: number) {
  return new Promise(resolve => window.setTimeout(resolve, milliseconds));
}

async function pollSubmission(project: string, pending: Pending) {
  const { canvasId, nodeId, payload } = pending;
  const key = `${project}/${canvasId}/${nodeId}`;
  if (processing.has(key)) return;
  processing.add(key);
  const patch = (data: Record<string, unknown>) => updateWorkbenchNode(canvasId, nodeId, data);
  try {
    let job: StudioJob | undefined;
    let failures = 0;
    for (;;) {
      try {
        if (!pending.jobId) {
          const result = await studioRequest<{ job: StudioJob }>(editorPath(project, 'generate'), jsonRequest('POST', payload));
          job = result.job;
          pending.jobId = job.id;
          recordPending(project, pending);
          patch({ studioSubmission: { ...pending }, studioJobId: job.id });
        } else {
          const result = await studioRequest<{ job: StudioJob }>(editorPath(project, `jobs/${pending.jobId}`));
          job = result.job;
        }
        failures = 0;
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status && status < 500) {
          recordPending(project, pending, true);
          patch({ studioSubmission: null, studioState: 'failed', studioError: (error as Error).message,
            status: payload.kind === 'video' ? 'failed' : undefined });
          return;
        }
        if (++failures === 4) {
          patch({ studioState: 'reconnect', studioError: '任务连接中断，点击核对可查询原任务' });
          return;
        }
        await delay(1500 * failures);
        continue;
      }
      if (job.status === 'failed') {
        recordPending(project, pending, true);
        patch({ studioSubmission: null, studioState: 'failed', studioError: job.error || '生成失败',
          status: payload.kind === 'video' ? 'failed' : undefined });
        return;
      }
      if (job.status === 'succeeded') {
        const result = job.result;
        const output = result?.url && result.assetId ? assetData({ id: result.assetId, kind: payload.kind === 'video' ? 'video' : 'image',
          name: payload.title, url: result.url, size: 0 }) : {};
        const completed = Boolean(result?.text || result?.url && result.assetId);
        recordPending(project, pending, true);
        patch({ ...output, ...(payload.kind === 'image' && completed ? { studioWebImageResult: null } : {}), ...(result?.text ? { content: result.text } : {}),
          ...(payload.kind === 'video' ? { status: completed ? 'ready' : 'failed' } : {}),
          studioSubmission: null, studioState: completed ? 'succeeded' : 'failed',
          studioError: completed ? null : '任务已结束，结果可在生成历史核对', aiGenerated: completed });
        if (completed) window.dispatchEvent(new Event('workbench-assets-changed'));
        return;
      }
      patch({ studioState: job.status, studioError: job.error || null });
      await delay(job.kind === 'video' ? 2600 : 1300);
    }
  } finally {
    processing.delete(key);
  }
}

export function resumeWorkbenchJobs(project: string) {
  const pending = new Map<string, Pending>();
  const canvases = useCanvasStore.getState().canvases;
  for (const canvas of canvases) {
    for (const node of canvas.nodes) {
      const item = node.data.studioSubmission as Pending | undefined;
      if (item?.payload && item.canvasId === canvas.id && item.nodeId === node.id) pending.set(`${canvas.id}/${node.id}`, item);
    }
  }
  for (const item of readJournal(project)) {
    if (item?.payload && canvases.some(canvas => canvas.id === item.canvasId && canvas.nodes.some(node => node.id === item.nodeId))) {
      pending.set(`${item.canvasId}/${item.nodeId}`, item);
    }
  }
  for (const item of pending.values()) void pollSubmission(project, { ...item });
}

export function workbenchGenerationInput(canvas: CanvasData, nodeId: string, prompt: string) {
  const inputs = canvas.edges.filter(edge => edge.target === nodeId && edge.source !== nodeId)
    .map(edge => canvas.nodes.find(node => node.id === edge.source)).filter((node): node is Node => Boolean(node));
  const texts = inputs.filter(node => node.type === 'text' || node.type === 'script')
    .map(node => node.data.content ?? node.data.prompt).filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  return { inputs, prompt: [prompt.trim(), ...texts].filter(Boolean).join('\n\n').trim() };
}

export function flowVideoSources(inputs: Node[], firstFrameId: unknown) {
  const images = [...new Map(inputs.filter(node => node.type === 'image').map(node => [node.id, node])).values()];
  return images.length === 2 && images[1].id === firstFrameId ? [images[1], images[0]] : images;
}

export function flowVideoInputError(prompt: string, sources: Node[], frames: 0 | 1 | 2) {
  if (frames && sources.length !== frames) {
    return sources.length < frames
      ? `请连入 ${frames} 张图片（已连接 ${sources.length} 张）`
      : `此模式需要 ${frames} 张图片，请移除多余的图片连线`;
  }
  if (frames) {
    const unavailable = sources.find(node => {
      if (typeof node.data.studioAssetId === 'string' && node.data.studioAssetId) return false;
      const url = node.data.imageUrl;
      return typeof url !== 'string' || !/^(\/(?!\/)|data:image\/|blob:)/.test(url);
    });
    if (unavailable) return `请在「${unavailable.data.filename || '图片'}」上传可用的参考图`;
    if (frames === 2 && sources[0].data.studioAssetId && sources[0].data.studioAssetId === sources[1].data.studioAssetId) {
      return '首帧和尾帧需要使用两张不同的素材';
    }
  }
  if (!prompt) return '请输入提示词，或连入一个文本节点';
  if (prompt.length > 30000) return '提示词和引用文字合计不能超过 30,000 字符';
  return '';
}

export async function registerBrowserImage(nodeId: string, provider: BrowserImageProvider, prompt: string, ratio: string, selfReference: boolean) {
  const project = workbenchProjectId();
  const canvas = useCanvasStore.getState().getActiveCanvas();
  const node = canvas?.nodes.find(item => item.id === nodeId);
  if (!project || !canvas || node?.type !== 'image') throw new Error('图片节点已移除');
  const input = workbenchGenerationInput(canvas, nodeId, prompt);
  if (!input.prompt) throw new Error('请输入提示词，或连入一个文本节点');
  if (input.prompt.length > 30000) throw new Error('提示词和引用文字合计不能超过 30,000 字符');
  const sources = [...new Set([...(selfReference ? [node] : []), ...input.inputs.filter(item => item.type === 'image')])];
  if (sources.length > 8) throw new Error('最多使用 8 张参考图');

  const referenceIds = [];
  for (const source of sources) referenceIds.push(await referenceAsset(project, canvas.id, source));
  const { task } = await studioRequest<{ task: BrowserImageTask }>(editorPath(project, 'web-images'), jsonRequest('POST', {
    canvasId: canvas.id, nodeId, provider, prompt: input.prompt, ratio, referenceIds, auto: true,
  }));
  updateWorkbenchNode(canvas.id, nodeId, { studioImageSource: task.provider, studioWebImageTaskId: task.id, studioWebImageError: null, prompt, studioRatio: ratio });
  window.dispatchEvent(new Event('workbench-editor-save'));
}

export async function registerFlowVideo(nodeId: string, text: string, ratio: string, duration: number, frames: 0 | 1 | 2) {
  const project = workbenchProjectId();
  const canvas = useCanvasStore.getState().getActiveCanvas();
  const node = canvas?.nodes.find(item => item.id === nodeId);
  if (!project || !canvas || node?.type !== 'video') throw new Error('视频节点已移除');
  if (node.data.studioSubmission || node.data.studioWebVideoTaskId) return;
  const { inputs, prompt } = workbenchGenerationInput(canvas, nodeId, text);
  const sources = frames ? flowVideoSources(inputs, node.data.studioFlowFirstFrameId) : [];
  const inputError = flowVideoInputError(prompt, sources, frames);
  if (inputError) throw new Error(inputError);
  if (!['16:9', '9:16'].includes(ratio) || !Number.isInteger(duration) || duration < 3 || duration > 15) {
    throw new Error('Flow 视频支持 16:9 或 9:16，请选择 3–15 秒');
  }
  const details = [`Google Flow 网页生成 1 段 ${duration} 秒视频（${ratio}，720p）`,
    ...sources.map((source, index) => `${index === 0 ? '首帧' : '尾帧'} · ${source.data.filename || '图片'}`),
    'Flow 使用当前 Aside 登录账户的额度。'];
  if (!window.confirm(details.join('\n'))) return;
  const referenceIds = [];
  for (const source of sources) referenceIds.push(await referenceAsset(project, canvas.id, source));
  const { task } = await studioRequest<{ task: BrowserImageTask }>(editorPath(project, 'web-images'), jsonRequest('POST', {
    canvasId: canvas.id, nodeId, kind: 'video', provider: 'google-flow', prompt, ratio, duration, frames, referenceIds, auto: true,
  }));
  updateWorkbenchNode(canvas.id, nodeId, { studioWebVideoTaskId: task.id, studioWebVideoError: null, prompt: text, studioRatio: ratio, studioFlowDuration: duration });
  window.dispatchEvent(new Event('workbench-editor-save'));
}

export async function uploadBrowserImageResult(project: string, taskId: string, file: File) {
  const body = new FormData();
  body.append('file', file, file.name);
  await studioRequest(editorPath(project, `web-images/${encodeURIComponent(taskId)}/result`), { method: 'POST', body });
}

export async function cancelBrowserImageTask(project: string, taskId: string) {
  await studioRequest(editorPath(project, `web-images/${encodeURIComponent(taskId)}/cancel`), { method: 'POST' });
}

export async function resumeBrowserImageDownload(project: string, taskId: string) {
  await studioRequest(editorPath(project, `web-images/${encodeURIComponent(taskId)}/resume`), { method: 'POST' });
}

export function useBrowserImageTask(project: string | null, canvasId: string, nodeId: string, taskId: string | null, kind: 'image' | 'video' = 'image') {
  const video = kind === 'video';
  const taskKey = video ? 'studioWebVideoTaskId' : 'studioWebImageTaskId';
  const errorKey = video ? 'studioWebVideoError' : 'studioWebImageError';
  const resultKey = video ? 'studioWebVideoResult' : 'studioWebImageResult';
  const [current, setCurrent] = useState<BrowserImageTask | null>(null);
  useEffect(() => {
    if (!project || !taskId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const check = async () => {
      try {
        const { task } = await studioRequest<{ task: BrowserImageTask }>(editorPath(project, `web-images/${encodeURIComponent(taskId)}`), { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (task.canvasId !== canvasId || task.nodeId !== nodeId || (task.kind ?? 'image') !== kind) {
          updateWorkbenchNode(canvasId, nodeId, { [taskKey]: null });
          return;
        }
        setCurrent(task);
        if (task.stage === 'cancelled' || task.stage === 'failed' || (task.stage === 'succeeded' && task.asset)) {
          const currentNode = useCanvasStore.getState().canvases.find(canvas => canvas.id === canvasId)?.nodes.find(node => node.id === nodeId);
          if (currentNode?.data[taskKey] === taskId) {
            updateWorkbenchNode(canvasId, nodeId, { [taskKey]: null, [errorKey]: task.stage === 'failed' ? task.error : null, ...(task.asset ? {
              ...assetData(task.asset), aiGenerated: true, studioState: 'succeeded', studioError: null, studioJobId: null,
              ...(video ? { durationSeconds: task.duration, resolution: '720P' } : {}),
              [resultKey]: { id: task.id, provider: task.provider, sourceUrl: task.sourceUrl },
            } : {}) });
            if (task.asset) window.dispatchEvent(new Event('workbench-assets-changed'));
          }
          return;
        }
      } catch { /* Retry while the local service is reconnecting. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void check(), 2000);
    };
    void check();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [project, canvasId, nodeId, taskId, kind, video, taskKey, errorKey, resultKey]);
  return current?.id === taskId ? current : null;
}

export async function generateWorkbenchNode(nodeId: string, options: GenerationOptions) {
  const project = workbenchProjectId();
  if (!project) throw new Error('请从工作台打开项目');
  const canvas = useCanvasStore.getState().getActiveCanvas();
  const target = canvas?.nodes.find(node => node.id === nodeId);
  if (!canvas || !target) throw new Error('生成节点已移除');
  if (target.data.studioSubmission) {
    resumeWorkbenchJobs(project);
    return;
  }
  const { inputs, prompt } = workbenchGenerationInput(canvas, nodeId, options.prompt);
  const linkedImages = inputs.filter(node => node.type === 'image');
  const selfImage = options.kind === 'image' && options.useSelfAsReference && typeof target.data.imageUrl === 'string' && target.data.imageUrl ? [target] : [];
  const sources = options.kind === 'video' && options.frames === 0
    ? []
    : [...new Map([...selfImage, ...linkedImages].map(node => [node.id, node])).values()];
  if (!prompt) throw new Error('请输入提示词，或连入一个文本节点');
  if (prompt.length > 30000) throw new Error('提示词和引用文字合计不能超过 30,000 字符');
  if (options.count && options.count > 1) throw new Error('每次可提交一个生成结果，请将生成数量设为 1');
  if (sources.length > 8) throw new Error('最多使用 8 张参考图');
  if (inputs.some(node => node.type === 'video' || node.type === 'audio')) throw new Error('当前适配器只接受图片和文本引用');
  const status = await studioRequest<StudioStatus>('/studio-api/api/status');
  if (!status.authenticated) throw new Error('请先在「模型 API」登录本地创作服务');
  const service = status.services[options.kind];
  if (!service.configured) throw new Error('请先在「模型 API」配置这个类型的接口和模型');
  const requestedModel = options.model?.trim() || '';
  const activeModel = requestedModel || service.model;
  const bailian = status.settings?.videoProvider === 'bailian';
  const wan3 = bailian && /^wan3\.0-video(?:-prime)?$/.test(activeModel);
  const maxSeconds = wan3 ? 30 : bailian ? 15 : 20;
  if (options.kind === 'video' && options.duration && (options.duration < 2 || options.duration > maxSeconds)) {
    throw new Error(`当前接口支持 2–${maxSeconds} 秒视频，请调整时长`);
  }
  const frames = options.frames === 0 ? 0 : (options.frames ?? (options.kind === 'video' && bailian && !wan3 && sources.length === 1 ? 1 : undefined));
  if (frames && sources.length !== frames) throw new Error(`此模式需要连入 ${frames} 张图片`);
  if (options.kind === 'video' && bailian && !wan3 && sources.length > 1) throw new Error('万相 2.7 适配器接受一张首帧图');
  if (options.kind === 'video' && bailian && requestedModel && sources.length > 0 && /^wan2\.7-t2v(?:-2026-06-12)?$/.test(requestedModel)) {
    throw new Error('wan2.7-t2v 为纯文生视频模型，请切换为文生视频模式或改选 wan3.0-video / wan2.7-i2v-2026-04-25');
  }
  const label = options.kind === 'image' ? '图片' : options.kind === 'video' ? '视频' : '文本';
  const resolvedModel = options.kind === 'video' && bailian && sources.length && !requestedModel && /^wan2\.7-t2v(?:-2026-06-12)?$/.test(service.model)
    ? 'wan2.7-i2v-2026-04-25' : activeModel;
  const details = [`模型：${resolvedModel}`, sources.length ? `参考图：${sources.length} 张` : '',
    options.duration ? `时长：${options.duration} 秒` : '', options.resolution ? `清晰度：${options.resolution.toUpperCase()}` : ''].filter(Boolean);
  if (!window.confirm([`提交${label}生成？`, ...details, '费用由你配置的 API 服务商结算。'].join('\n'))) return;

  const references = [];
  for (const [index, node] of sources.entries()) {
    const role: ReferenceRole | undefined = options.kind === 'video'
      ? (frames && frames > 0 ? (index === 0 ? 'first_frame' : 'last_frame') : (bailian && !wan3 ? 'first_frame' : 'reference_image'))
      : undefined;
    references.push({ assetId: await referenceAsset(project, canvas.id, node), role });
  }
  const aspectRatio = frames && frames > 0 && options.kind === 'video' && !bailian ? 'adaptive'
    : ratios.includes(options.aspectRatio || '') ? options.aspectRatio : undefined;
  const payload: Submission = {
    nodeId: `wb-${canvas.id}-${nodeId}`.slice(0, 92),
    idempotencyKey: crypto.randomUUID(),
    kind: options.kind,
    title: String(target.data.filename ?? target.data.title ?? label).slice(0, 200),
    prompt, position: target.position, references, aspectRatio,
    ...(requestedModel ? { model: requestedModel } : {}),
    duration: options.duration,
    resolution: options.resolution,
    audio: options.audio,
  };
  const pending = { canvasId: canvas.id, nodeId, payload };
  recordPending(project, pending);
  updateWorkbenchNode(canvas.id, nodeId, { prompt: options.prompt, studioSubmission: pending,
    studioState: 'queued', studioError: null, ...(options.kind === 'video' ? { status: 'pending', durationSeconds: options.duration } : {}) });
  void pollSubmission(project, pending);
}

export type WorkbenchShot = {
  id: string;
  title: string;
  aspect: string;
  prompt: string;
  scenePrompt: string;
  actorPrompt: string;
  image: { id: string; name: string; width: number; height: number } | null;
};

export async function listWorkbenchShots(projectId: string): Promise<WorkbenchShot[]> {
  const result = await studioRequest<{ shots: WorkbenchShot[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/cineforge/shots`,
  );
  return result.shots;
}

export async function importWorkbenchShotsToCanvas(
  projectId: string,
  options?: { limit?: number },
): Promise<{ imported: number; total: number }> {
  const originalCanvasId = useCanvasStore.getState().activeCanvasId;
  const shots = await listWorkbenchShots(projectId);
  if (!shots.length) return { imported: 0, total: 0 };
  const limit = options?.limit ?? 12;
  const batch = shots.slice(0, limit);
  const importedNodes: Node[] = [];
  const importedEdges: Edge[] = [];
  for (const [index, shot] of batch.entries()) {
    const y = 80 + index * 440;
    const textId = `wb-shot-text-${shot.id}`;
    const imageId = `wb-shot-image-${shot.id}`;
    const videoId = `wb-shot-video-${shot.id}`;
    importedNodes.push({
      id: textId,
      type: 'text',
      position: { x: 80, y },
      width: 340,
      height: 220,
      style: { width: 340, height: 220 },
      data: {
        ...getDefaultNodeData('text'),
        filename: shot.title,
        content: shot.prompt || shot.title,
      },
    });
    let mediaPatch: Record<string, unknown> = { imageUrl: null, watermarkUrl: null };
    if (shot.image) {
      try {
        const assetResponse = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/cineforge/assets/${encodeURIComponent(shot.image.id)}`,
        );
        if (assetResponse.ok) {
          const uploaded = await uploadWorkbenchAsset(projectId, await assetResponse.blob(), shot.image.name);
          mediaPatch = {
            ...assetData(uploaded),
            ...(shot.image.width ? { width: shot.image.width } : {}),
            ...(shot.image.height ? { height: shot.image.height } : {}),
          };
        }
      } catch {
        // Keep the shot row import intact even if a referenced asset cannot be fetched.
      }
    }
    importedNodes.push({
      id: imageId,
      type: 'image',
      position: { x: 480, y },
      width: 340,
      height: 260,
      style: { width: 340, height: 260 },
      data: {
        ...getDefaultNodeData('image'),
        ...mediaPatch,
        filename: shot.title,
        prompt: shot.scenePrompt || shot.prompt,
      },
    });
    importedNodes.push({
      id: videoId,
      type: 'video',
      position: { x: 900, y },
      width: 420,
      height: 260,
      style: { width: 420, height: 260 },
      data: {
        ...getDefaultNodeData('video'),
        status: 'empty',
        filename: `${shot.title} · 视频`,
        prompt: shot.actorPrompt || shot.prompt,
        durationSeconds: 5,
      },
    });
    importedEdges.push(
      {
        id: `wb-shot-edge-text-${shot.id}`,
        source: textId,
        target: imageId,
        sourceHandle: 'source',
        targetHandle: 'target',
        type: 'default',
      },
      {
        id: `wb-shot-edge-image-${shot.id}`,
        source: imageId,
        target: videoId,
        sourceHandle: 'source',
        targetHandle: 'target',
        type: 'default',
      },
    );
  }
  const state = useCanvasStore.getState();
  const canvas = state.getActiveCanvas();
  if (!canvas || canvas.id !== originalCanvasId) {
    throw new Error('画布已切换，请重试导入');
  }
  const existingNodeIds = new Set(canvas.nodes.map(node => node.id));
  const existingEdgeIds = new Set(canvas.edges.map(edge => edge.id));
  const newNodes = importedNodes.filter(node => !existingNodeIds.has(node.id));
  const newEdges = importedEdges.filter(edge => !existingEdgeIds.has(edge.id));
  state.setNodes([...canvas.nodes, ...newNodes], { recordHistory: true });
  state.setEdges([...canvas.edges, ...newEdges]);
  const viewport = { x: 40, y: 40, zoom: 0.85 };
  const applyViewport = (window as { __cineforge_apply_viewport_event?: (id: string, vp: { x: number; y: number; zoom: number }) => unknown }).__cineforge_apply_viewport_event;
  if (applyViewport) applyViewport(canvas.id, viewport);
  else state.setViewport(viewport);
  return { imported: batch.length, total: shots.length };
}
