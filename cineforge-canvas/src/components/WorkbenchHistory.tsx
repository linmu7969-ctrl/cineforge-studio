'use client';

import { useEffect, useState } from 'react';
import { RotateCw, X } from 'lucide-react';
import { assetData, editorPath, jsonRequest, studioRequest, workbenchProjectId, type StudioJob } from '@/lib/workbenchApi';

export function WorkbenchHistory({ onClose, onAddNode }: {
  onClose: () => void;
  onAddNode: (kind: string, data: Record<string, unknown>) => void;
}) {
  const [jobs, setJobs] = useState<StudioJob[]>([]);
  const [status, setStatus] = useState('正在读取任务…');
  const [revision, refresh] = useState(0);
  const project = workbenchProjectId();
  useEffect(() => {
    if (!project) return;
    let current = true;
    const load = () => {
      void studioRequest<{ jobs: StudioJob[] }>(editorPath(project, 'jobs')).then(response => {
        if (current) { setJobs(response.jobs); setStatus(''); }
      }).catch(error => { if (current) setStatus(error.message); });
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => { current = false; window.clearInterval(timer); };
  }, [project, revision]);

  const recover = async (job: StudioJob) => {
    if (!project || !window.confirm('已在你的模型服务商确认这次任务没有提交？')) return;
    try {
      await studioRequest(editorPath(project, `jobs/${job.id}/resolve`), jsonRequest('POST', { confirmedNotSubmitted: true }));
      refresh(value => value + 1);
    } catch (error) { setStatus((error as Error).message); }
  };
  const names = { image: '图片', video: '视频', text: '文本' };
  const states = { queued: '排队中', running: '生成中', succeeded: '已完成', failed: '失败' };
  return <section aria-label="生成历史" data-cineforge-overlay="primary:history"
    className="fixed bottom-[70px] left-1/2 z-[62] w-[430px] max-w-[94vw] -translate-x-1/2 rounded-xl border border-[#414141] bg-[#262626] shadow-xl">
    <header className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
      <h2 className="flex-1 text-sm">生成历史</h2>
      <button aria-label="刷新生成历史" type="button" onClick={() => refresh(value => value + 1)}><RotateCw size={15} /></button>
      <button aria-label="关闭生成历史" type="button" onClick={onClose}><X size={17} /></button>
    </header>
    <div className="max-h-[48vh] space-y-2 overflow-auto p-3">
      {(status || !jobs.length) && <p role="status" className="text-xs text-[#aaa]">{status || "当前项目暂无生成任务"}</p>}
      {jobs.map(job => <article key={job.id} className="rounded-lg bg-[#1c1c1c] p-2 text-sm">
        <div className="flex justify-between gap-3"><strong>{job.title || names[job.kind]}</strong><span>{states[job.status]}</span></div>
        {job.error && <p className="text-xs text-[#f3a398]">{job.error}</p>}
        {job.ambiguous && <button type="button" className="mt-1 text-xs text-[#73d8e9]" onClick={() => void recover(job)}>确认供应商未收到任务</button>}
        {job.result && <button type="button" className="mt-1 text-xs text-[#73d8e9]" onClick={() => {
          const result = job.result!;
          if (job.kind === 'text') onAddNode('text', { content: result.text });
          else if (result.url && result.assetId) {
            onAddNode(job.kind, assetData({ id: result.assetId, kind: job.kind, url: result.url, name: job.title || names[job.kind], size: 0 }));
          }
          onClose();
        }}>添加结果到画布</button>}
      </article>)}
    </div>
  </section>;
}
