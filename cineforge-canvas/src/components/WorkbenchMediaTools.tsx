'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { useCanvasStore } from '@/store/canvasStore';
import { assetData, mediaUrl, runMediaEdit, type WorkbenchAsset } from '@/lib/workbenchApi';

const tools = {
  image: [['rotate', '旋转'], ['crop', '裁剪'], ['upscale', '本地放大']],
  video: [['frame', '片段截图'], ['video-trim', '片段截取'], ['extract-audio', '提取音频'], ['mute-video', '去掉声音'],
    ['crop', '画面裁切'], ['rotate', '旋转'], ['upscale', '本地放大'], ['video-speed', '变速']],
  audio: [['audio-trim', '截取'], ['audio-speed', '变速']],
} as const;

type Tool = typeof tools[keyof typeof tools][number][0];
const control = 'min-w-0 rounded bg-[#1a1a1a] px-2 py-1.5 text-sm text-[#eee]';

export function WorkbenchMediaTools({ onClose, onAddNode }: {
  onClose: () => void;
  onAddNode: (kind: string, data: Record<string, unknown>) => void;
}) {
  const canvas = useCanvasStore(state => state.getActiveCanvas());
  const selected = useCanvasStore(state => state.selectedNodeId);
  const nodes = (canvas?.nodes ?? []).filter(node => (node.type === 'image' || node.type === 'video' || node.type === 'audio') &&
    typeof node.data.studioAssetId === 'string');
  const [source, setSource] = useState(selected || '');
  const node = nodes.find(node => node.id === source) ?? nodes[0];
  const available = node ? tools[node.type as keyof typeof tools] : [];
  const [operation, setOperation] = useState<Tool>('frame');
  const action = available.some(tool => tool[0] === operation) ? operation : available[0]?.[0];
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WorkbenchAsset | null>(null);
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!node || !action) return;
    const fields = new FormData(event.currentTarget);
    const body: Record<string, unknown> = { assetId: node.data.studioAssetId, operation: action };
    for (const [name, raw] of fields) body[name] = raw === '' ? null : Number(raw);
    setStatus('');
    setResult(null);
    setBusy(true);
    try { setResult(await runMediaEdit(body)); }
    catch (error) { setStatus((error as Error).message); }
    finally { setBusy(false); }
  };
  const numberField = (name: string, label: string, initial: number | '', step = '0.01', min = 0, required = true) =>
    <label className="flex min-w-0 flex-col gap-1 text-xs text-[#bbb]">{label}
      <input className={control} name={name} type="number" min={min} step={step} defaultValue={initial} required={required} />
    </label>;
  return <section aria-label="全部功能" data-cineforge-overlay="primary:toolbox"
    className="fixed bottom-[72px] left-1/2 z-[62] w-[430px] max-w-[94vw] -translate-x-1/2 rounded-xl border border-white/10 bg-[#262626] shadow-2xl">
    <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
      <h2 className="text-sm font-medium">全部功能</h2>
      <button type="button" aria-label="关闭工具箱" onClick={onClose}><X size={18} /></button>
    </header>
    {!node ? <p className="p-4 text-sm text-[#aaa]">先上传或生成一份素材。</p> :
      <div className="space-y-3 p-4">
        <label className="flex flex-col gap-1 text-xs text-[#bbb]">源素材
          <select value={node.id} className={control} onChange={event => { setSource(event.target.value); setResult(null); }}>
            {nodes.map(item => <option key={item.id} value={item.id}>{String(item.data.filename || '未命名素材')}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[#bbb]">编辑操作
          <select value={action} className={control} onChange={event => { setOperation(event.target.value as Tool); setResult(null); }}>
            {available.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <form key={`${node.id}/${action}`} className="space-y-3" onSubmit={event => void submit(event)}>
          <div className="grid grid-cols-2 gap-2">
            {action === 'frame' && numberField('at', '截图时间（秒）', 0)}
            {(action === 'audio-trim' || action === 'video-trim') && <>
              {numberField('start', '开始（秒）', 0)}
              {numberField('end', action === 'video-trim' ? '结束（留空至片尾）' : '结束（秒）', action === 'video-trim' ? '' : 1, '0.01', 0, action !== 'video-trim')}
            </>}
            {(action === 'audio-speed' || action === 'video-speed') && numberField('rate', '倍率（0.5–2）', 1, '0.05', 0.5)}
            {action === 'crop' && <>
              {numberField('x', '左边距（像素）', 0, '1')}
              {numberField('y', '上边距（像素）', 0, '1')}
              {numberField('width', '裁剪宽度', '', '1', 1)}
              {numberField('height', '裁剪高度', '', '1', 1)}
            </>}
            {action === 'rotate' && <label className="flex flex-col gap-1 text-xs text-[#bbb]">旋转角度
              <select className={control} name="angle"><option>90</option><option>180</option><option>270</option></select>
            </label>}
          </div>
          <button type="submit" disabled={busy} className="rounded bg-white px-3 py-1.5 text-sm text-[#222] disabled:opacity-50">{busy ? '正在处理…' : '应用到素材'}</button>
        </form>
        {status && <p role="alert" className="text-xs text-[#ffa697]">{status}</p>}
        {result && <div className="flex items-center gap-3 text-xs">
          <span className="min-w-0 flex-1 truncate" title={result.name}>{result.name}</span>
          <a className="text-[#7fe5f6]" href={mediaUrl(result.url)} download={result.name}>下载</a>
          <button type="button" className="text-[#7fe5f6]" onClick={() => { onAddNode(result.kind, assetData(result)); onClose(); }}>添加到画布</button>
        </div>}
      </div>}
  </section>;
}
