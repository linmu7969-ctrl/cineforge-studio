'use client';

import { useEffect, useState } from 'react';
import { Film, ImageIcon, Music, Plus } from 'lucide-react';
import { editorPath, mediaUrl, studioRequest, uploadWorkbenchAsset, workbenchProjectId, type WorkbenchAsset } from '@/lib/workbenchApi';
import { useCanvasStore } from '@/store/canvasStore';

export function WorkbenchAssetList({ onAdd, query = '', kind = 'all' }: {
  onAdd: (asset: WorkbenchAsset) => void;
  query?: string;
  kind?: string;
}) {
  const [assets, setAssets] = useState<WorkbenchAsset[]>([]);
  const [originals, setOriginals] = useState<{ id: string; name: string }[]>([]);
  const [source, setSource] = useState<'canvas' | 'workbench'>('canvas');
  const [importing, setImporting] = useState<string | null>(null);
  const [status, setStatus] = useState('正在读取项目素材…');
  const project = workbenchProjectId();
  const sourcePath = project ? `/api/projects/${encodeURIComponent(project)}/cineforge/assets` : '';
  useEffect(() => {
    if (!project) return;
    let request: AbortController | undefined;
    const reload = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      const fail = (error: Error) => { if (!signal.aborted) setStatus(error.message); };
      if (source === 'workbench') {
        void studioRequest<{ assets: { id: string; name: string }[] }>(sourcePath, { signal }).then(result => {
          if (!signal.aborted) { setOriginals(result.assets); setStatus(''); }
        }).catch(fail);
        return;
      }
      void studioRequest<{ assets: WorkbenchAsset[] }>(editorPath(project, 'assets'), { signal }).then(result => {
        if (!signal.aborted) {
          setAssets(result.assets);
          setStatus('');
        }
      }).catch(fail);
    };
    reload();
    if (source === 'canvas') window.addEventListener('workbench-assets-changed', reload);
    return () => { request?.abort(); window.removeEventListener('workbench-assets-changed', reload); };
  }, [project, source, sourcePath]);
  const search = query.trim().toLowerCase();
  const shown = assets.filter(asset => (kind === 'all' || kind === asset.kind) && asset.name.toLowerCase().includes(search));
  const sourceImages = originals.filter(asset => ['all', 'image'].includes(kind) && asset.name.toLowerCase().includes(search));
  const importAsset = async (asset: { id: string; name: string }) => {
    if (!project) return;
    const canvasId = useCanvasStore.getState().activeCanvasId;
    setImporting(asset.id);
    setStatus('');
    try {
      const response = await fetch(`${sourcePath}/${encodeURIComponent(asset.id)}`);
      if (!response.ok) throw new Error('工作台素材暂不可用');
      const imported = await uploadWorkbenchAsset(project, await response.blob(), asset.name);
      if (useCanvasStore.getState().activeCanvasId === canvasId) onAdd(imported);
    } catch (error) { setStatus((error as Error).message); }
    finally { setImporting(null); }
  };
  return <>
    <div className="mb-2 flex gap-2 px-2 text-xs">
      {(['canvas', 'workbench'] as const).map(tab => <button key={tab} type="button" aria-pressed={tab === source}
        onClick={() => {
          if (tab === source) return;
          setStatus('正在读取素材…');
          setSource(tab);
        }}
        className="rounded px-2 py-1 aria-pressed:bg-white/10">{tab === 'canvas' ? '画布素材' : '工作台参考图'}</button>)}
    </div>
    {status && <p role="status" className="px-3 py-2 text-xs text-[#aaa]">{status}</p>}
    {source === 'workbench' ? <ul className="space-y-1">
      {sourceImages.map(asset => <li key={asset.id}>
        <button type="button" disabled={importing !== null} onClick={() => void importAsset(asset)}
          className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-white/10">
          <img src={`${sourcePath}/${encodeURIComponent(asset.id)}`} alt="" width={32} height={32} loading="lazy" className="size-8 rounded object-cover" />
          <span className="min-w-0 flex-1 truncate">{asset.name}</span>{importing === asset.id ? '导入中…' : <Plus size={14} />}
        </button>
      </li>)}
      {!sourceImages.length && !status && <li className="p-2 text-xs text-[#aaa]">当前没有匹配的参考图</li>}
    </ul> : <ul className="space-y-1">
    {shown.map(asset => {
      const Icon = asset.kind === 'image' ? ImageIcon : asset.kind === 'video' ? Film : Music;
      return <li key={asset.id} className="flex items-center gap-1">
        <button type="button" onClick={() => onAdd(asset)} aria-label={`添加 ${asset.name} 到画布`}
          className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-white/10">
          {asset.kind === 'image' ? <img src={mediaUrl(asset.url)} alt="" width={32} height={32} loading="lazy" className="size-8 rounded object-cover" /> : <Icon size={16} />}
          <span className="min-w-0 flex-1 truncate">{asset.name}</span><Plus size={14} />
        </button>
        <a href={mediaUrl(asset.url)} download={asset.name} className="px-2 py-1 text-xs text-[#aaa] hover:text-white">下载</a>
      </li>;
    })}
    {!shown.length && !status && <li className="p-2 text-xs text-[#aaa]">当前没有匹配的素材</li>}
  </ul>}</>;
}
