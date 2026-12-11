'use client';

import { useEffect, useRef, useState } from 'react';
import { useCanvasStore, type CanvasData } from '@/store/canvasStore';
import { editorPath, resumeWorkbenchJobs, studioRequest, workbenchProjectId } from './workbenchApi';

type Document = {
  projectName: string;
  canvases: CanvasData[];
  removedCanvases: Array<CanvasData & { removedAt: string }>;
  activeCanvasId: string;
};
type Saved = { version: number; document: Document | null; projectName?: string };
type Status = { phase: 'loading' | 'saved' | 'dirty' | 'saving' | 'error' | 'conflict'; message?: string };

function serializeDocument(document: Document): string {
  // Match the editor API's field order so a saved document and its local draft compare equally.
  const persistentCanvas = ({ id, name, nodes, edges, viewport }: CanvasData) => ({
    id,
    name,
    nodes: nodes.map(({ id, type, position, data, selected: _selected, dragging: _dragging, measured: _measured, ...node }) => (
      { id, type, position: { x: position.x, y: position.y }, data, ...node }
    )),
    edges: edges.map(({ id, source, target, selected: _selected, ...edge }) => ({ id, source, target, ...edge })),
    viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
  });
  return JSON.stringify({
    projectName: document.projectName,
    activeCanvasId: document.activeCanvasId,
    canvases: document.canvases.map(persistentCanvas),
    removedCanvases: document.removedCanvases.map(canvas => ({ ...persistentCanvas(canvas), removedAt: canvas.removedAt })),
  });
}

function setDraft(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Server storage can still save the document. */ }
}

function removeDraft(key: string, expected: string) {
  try {
    if (localStorage.getItem(key) === expected) localStorage.removeItem(key);
  } catch { /* Local storage can be unavailable. */ }
}

function readDraft(key: string): (Saved & { storageText: string }) | null {
  try {
    const storageText = localStorage.getItem(key);
    if (!storageText) return null;
    const draft = JSON.parse(storageText) as Saved | null;
    return draft && { ...draft, storageText };
  } catch {
    return null;
  }
}

function newDocument(projectName: string): Document {
  return {
    projectName,
    activeCanvasId: 'canvas-1',
    canvases: [{ id: 'canvas-1', name: '画布 1', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }],
    removedCanvases: [],
  };
}

function normalizeViewport(canvas: CanvasData): CanvasData {
  const vp = canvas.viewport;
  if (!vp || !Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !Number.isFinite(vp.zoom) || vp.zoom < 0.1 || vp.zoom > 3) {
    return { ...canvas, viewport: { x: 0, y: 0, zoom: 1 } };
  }
  if (canvas.nodes.length === 0 && (Math.abs(vp.x) > 1200 || Math.abs(vp.y) > 1200 || Math.abs(vp.zoom - 1) > 0.5)) {
    return { ...canvas, viewport: { x: 0, y: 0, zoom: 1 } };
  }
  return canvas;
}

export function useWorkbenchEditor() {
  const [status, setStatus] = useState<Status>({ phase: 'loading' });
  const [ready, setReady] = useState(false);
  const flushRef = useRef<() => void>(() => {});

  useEffect(() => {
    const projectId = workbenchProjectId();
    if (!projectId) {
      setReady(true);
      setStatus({ phase: 'saved' });
      return;
    }
    const endpoint = editorPath(projectId, 'editor');
    const draftKey = `workbench.cineforge.draft.${projectId}`;
    let disposed = false;
    let initialized = false;
    let conflict = false;
    let inFlight = false;
    let revision = 0;
    let savedRevision = 0;
    let version = 0;
    let fingerprint = '';
    let lastDraft: string | undefined;
    let timeout: number | undefined;
    let phase: Status['phase'] = 'loading';
    const showStatus = (next: Status['phase'], message?: string) => {
      if (phase === next && !message) return;
      phase = next;
      setStatus({ phase: next, message });
    };
    const saved = () => {
      savedRevision = revision;
      if (lastDraft !== undefined) removeDraft(draftKey, lastDraft);
      lastDraft = undefined;
      showStatus('saved');
    };
    const keepDraft = (body: string) => {
      lastDraft = body;
      setDraft(draftKey, body);
    };
    const editorWrite = (signature: string): RequestInit & { body: string } => ({
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: `{"version":${version},"document":${signature}}`,
    });
    const queue = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => void save(), 360);
    };
    const save = async () => {
      window.clearTimeout(timeout);
      if (!initialized || conflict || disposed || inFlight || revision === savedRevision) return;
      const sendingRevision = revision;
      const signature = serializeDocument(useCanvasStore.getState());
      if (signature === fingerprint) {
        saved();
        return;
      }
      const write = editorWrite(signature);
      keepDraft(write.body);
      inFlight = true;
      showStatus('saving');
      try {
        const updated = await studioRequest<{ version: number }>(endpoint, write);
        version = updated.version;
        fingerprint = signature;
        savedRevision = sendingRevision;
        if (disposed) return;
        if (revision === savedRevision) {
          saved();
          return;
        }
        const live = serializeDocument(useCanvasStore.getState());
        if (live === fingerprint) saved();
        else {
          keepDraft(editorWrite(live).body);
          showStatus('dirty');
        }
      } catch (error) {
        if (disposed) return;
        conflict = (error as { status?: number }).status === 409;
        showStatus(conflict ? 'conflict' : 'error', (error as Error).message);
      } finally {
        inFlight = false;
        if (revision !== sendingRevision && revision !== savedRevision && !disposed && !conflict) queue();
      }
    };
    const unload = () => {
      if (!initialized || revision === savedRevision) return;
      const signature = serializeDocument(useCanvasStore.getState());
      if (signature === fingerprint) return;
      const write = editorWrite(signature);
      keepDraft(write.body);
      if (!inFlight && !conflict && new Blob([write.body]).size < 60000) {
        void fetch(endpoint, { ...write, keepalive: true }).catch(() => {});
      }
    };
    const saveShortcut = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void save();
    };
    flushRef.current = () => void save();
    const saveRequested = () => void save();

    void studioRequest<Saved>(endpoint).then(server => {
      if (disposed) return;
      const original = server.document ?? newDocument(server.projectName ?? '未命名项目');
      const draft = readDraft(draftKey);
      version = server.version;
      fingerprint = serializeDocument(original);
      const same = draft?.document ? fingerprint === serializeDocument(draft.document) : true;
      conflict = !same && draft?.version !== version;
      const document = !same && !conflict && draft?.document ? draft.document : original;
      useCanvasStore.setState(state => ({
        ...document,
        canvases: document.canvases.map(normalizeViewport),
        canvasGeneration: state.canvasGeneration + 1,
        selectedNodeId: null,
        selectedNodeIds: [],
        selectedEdgeIds: [],
        historyByCanvas: {},
      }));
      initialized = true;
      lastDraft = draft?.storageText;
      setReady(true);
      if (conflict) showStatus('conflict', '发现其他窗口保存了更新版本，本地草稿仍可下载。');
      else if (!same) {
        revision++;
        showStatus('dirty');
        queue();
      } else saved();
      resumeWorkbenchJobs(projectId);
    }).catch(error => {
      if (!disposed) showStatus('error', (error as Error).message);
    });

    const unsubscribe = useCanvasStore.subscribe((state, previous) => {
      if (!initialized || conflict) return;
      if (state.canvases !== previous.canvases || state.removedCanvases !== previous.removedCanvases ||
          state.projectName !== previous.projectName || state.activeCanvasId !== previous.activeCanvasId) {
        revision++;
        if (!inFlight) showStatus('dirty');
        queue();
      }
    });
    window.addEventListener('pagehide', unload);
    window.addEventListener('keydown', saveShortcut);
    window.addEventListener('workbench-editor-save', saveRequested);
    return () => {
      if (!disposed) unload();
      disposed = true;
      unsubscribe();
      window.clearTimeout(timeout);
      window.removeEventListener('pagehide', unload);
      window.removeEventListener('keydown', saveShortcut);
      window.removeEventListener('workbench-editor-save', saveRequested);
    };
  }, []);

  const downloadDraft = () => {
    const id = workbenchProjectId();
    const saved = id ? readDraft(`workbench.cineforge.draft.${id}`) : null;
    if (!saved?.document) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(saved.document, null, 2)], { type: 'application/json' }));
    const link = window.document.createElement('a');
    link.href = url;
    link.download = '画布草稿.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return { status, ready, save: () => flushRef.current(), downloadDraft };
}
