import React, { useEffect, useState } from 'react';
import { api } from '../api.mjs';

const initialConfig = {
  baseUrl: 'http://127.0.0.1:8188', workflow: null,
  imageNodeId: '', imageInput: 'image', lastImageNodeId: '', lastImageInput: 'image', promptNodeId: '', promptInput: 'text',
};
const pendingStates = ['submitting', 'queued', 'running', 'needs_review'];
const statusNames = { submitting: '正在提交', queued: '排队中', running: '生成中', completed: '已完成', failed: '失败', cancelled: '已取消', needs_review: '需要核对原任务' };

export default function VideoPanel({ shot, box, onError, onNotice }) {
  const [config, setConfig] = useState(initialConfig);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [jobs, setJobs] = useState([]);
  const [status, setStatus] = useState(null);
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [dirty, setDirty] = useState(false);
  const setField = (key, value) => {
    setConfig((current) => ({ ...current, [key]: value }));
    setDirty(true);
  };
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.videoConfig(), api.videoJobs(shot.id)]).then(([value, allJobs]) => {
      if (cancelled) return;
      setConfig(value);
      setJobs(allJobs);
      setLoaded(true);
    }).catch((error) => { if (!cancelled) { setLoadError(error.message); onError(error); } });
    return () => { cancelled = true; };
  }, [shot.id, onError]);
  useEffect(() => {
    let cancelled = false, checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const all = await api.videoJobs(shot.id);
        const updated = await Promise.all(all.map((job) =>
          pendingStates.includes(job.status) && (job.promptId || job.sequenceId) ? api.pollVideo(job.id) : job));
        if (!cancelled) setJobs(updated);
      } catch (error) {
        if (!cancelled) setStatus({ ready: false, detail: error.message });
      } finally { checking = false; }
    }, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [shot.id]);
  const perform = async (task) => {
    if (working) return;
    setWorking(true);
    try { await task(); } catch (error) { onError(error); }
    finally { setWorking(false); }
  };
  const save = () => perform(async () => {
    const value = await api.saveVideoConfig({
      baseUrl: config.baseUrl, workflow: config.workflow,
      imageNodeId: config.imageNodeId, imageInput: config.imageInput,
      lastImageNodeId: config.lastImageNodeId, lastImageInput: config.lastImageInput,
      promptNodeId: config.promptNodeId, promptInput: config.promptInput,
      ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
    });
    setConfig(value); setApiKey(''); setClearKey(false); setDirty(false); setStatus(null);
    onNotice('视频接口配置已保存到本机');
  });
  const loadWorkflow = async (file) => {
    if (!file) return;
    try {
      if (file.size > 900_000) throw new Error('工作流 JSON 请控制在 900 KB 以内');
      const workflow = JSON.parse(await file.text());
      if (!workflow || Array.isArray(workflow) || workflow.nodes || !Object.values(workflow).every((node) => node?.class_type && node.inputs))
        throw new Error('请选择 ComfyUI 导出的 API 格式工作流 JSON');
      const images = Object.entries(workflow).filter(([, node]) => node.class_type === 'LoadImage');
      setConfig((current) => ({ ...current, workflow,
        imageNodeId: workflow[current.imageNodeId] ? current.imageNodeId : images.length === 1 ? images[0][0] : '',
        lastImageNodeId: workflow[current.lastImageNodeId] ? current.lastImageNodeId : '',
        promptNodeId: workflow[current.promptNodeId] ? current.promptNodeId : '',
      }));
      setDirty(true);
      onNotice('工作流已读取，请选择输入节点并保存');
    } catch (error) { onError(error); }
  };
  const nodes = Object.entries(config.workflow || {});
  const pending = jobs.some((job) => pendingStates.includes(job.status));
  const approved = shot.status === 'completed' && shot.actorAssetId && shot.approvedSceneVersion === shot.sceneVersion;
  return (
    <section className="video-panel">
      <div className="eyebrow">VIDEO CONNECTION</div>
      <h2>连接 ComfyUI 视频工作流</h2>
      <p className="video-note">将已确认成图送到本地或远端 ComfyUI。模型与分辨率由工作流决定；深度运镜按 Blender 原时间生成，普通流程沿用工作流时长。提交时不会改这里保存的配置。</p>
      {loadError && <div role="alert" className="video-actions"><span className="video-warning">配置加载失败：{loadError}</span><button className="button secondary" disabled={working} onClick={() => perform(async () => {
        const [value, allJobs] = await Promise.all([api.videoConfig(), api.videoJobs(shot.id)]);
        setConfig(value); setJobs(allJobs); setLoaded(true); setLoadError(''); setDirty(false); setClearKey(false); setApiKey('');
      })}>重新读取接口配置</button></div>}
      <div className="video-config">
        <label>ComfyUI 地址<input aria-label="ComfyUI 地址" value={config.baseUrl} onChange={(event) => setField('baseUrl', event.target.value)} placeholder="http://127.0.0.1:8188" /></label>
        <label>访问密钥（可选）<input aria-label="视频接口密钥" type="password" autoComplete="off" value={apiKey} disabled={clearKey} onChange={(event) => { setApiKey(event.target.value); setDirty(true); }} placeholder={config.hasApiKey ? '已保存在本机；留空保留' : '本地服务通常无需填写'} />{config.hasApiKey && <span><input className="video-clear-key" aria-label="清除已存密钥" type="checkbox" checked={clearKey} onChange={(event) => { setClearKey(event.target.checked); setDirty(true); }} /> 清除已存密钥</span>}</label>
        <label className="video-wide">API 格式工作流 JSON<input aria-label="导入视频工作流" type="file" accept=".json,application/json" onChange={(event) => { loadWorkflow(event.target.files?.[0]); event.target.value = ''; }} /><small>{nodes.length ? `已载入 ${nodes.length} 个节点` : '在 ComfyUI 导出 API 格式，然后选择文件'}</small></label>
        <label>成图输入节点<select aria-label="成图输入节点" value={config.imageNodeId} onChange={(event) => setField('imageNodeId', event.target.value)}><option value="">请选择节点</option>{nodes.filter(([, node]) => Object.hasOwn(node.inputs, config.imageInput || 'image')).map(([id, node]) => <option key={id} value={id}>{id} · {node._meta?.title || node.class_type}</option>)}</select></label>
        <label>图像输入字段<input value={config.imageInput} onChange={(event) => setField('imageInput', event.target.value)} /></label>
        <label>尾帧输入节点（可选）<select aria-label="尾帧输入节点" value={config.lastImageNodeId || ''} onChange={(event) => setField('lastImageNodeId', event.target.value)}><option value="">单帧工作流</option>{nodes.filter(([id, node]) => id !== config.imageNodeId && Object.hasOwn(node.inputs, config.lastImageInput || 'image')).map(([id, node]) => <option key={id} value={id}>{id} · {node._meta?.title || node.class_type}</option>)}</select></label>
        <label>尾帧输入字段<input value={config.lastImageInput || 'image'} onChange={(event) => setField('lastImageInput', event.target.value)} /></label>
        <label>提示词节点（可选）<select aria-label="视频提示词节点" value={config.promptNodeId} onChange={(event) => setField('promptNodeId', event.target.value)}><option value="">使用工作流原提示词</option>{nodes.filter(([, node]) => Object.hasOwn(node.inputs, config.promptInput || 'text')).map(([id, node]) => <option key={id} value={id}>{id} · {node._meta?.title || node.class_type}</option>)}</select></label>
        <label>提示词输入字段<input value={config.promptInput} onChange={(event) => setField('promptInput', event.target.value)} /></label>
      </div>
      <div className="video-actions">
        <button className="button secondary" disabled={!loaded || working || dirty || config.cameraControl === undefined} onClick={() => perform(async () => {
          const workflow = await api.blenderDepthPreset();
          const value = await api.saveVideoConfig({ baseUrl: config.baseUrl, workflow,
            imageNodeId: '17', imageInput: 'image', lastImageNodeId: '18', lastImageInput: 'image', promptNodeId: '8', promptInput: 'prompt' });
          setConfig(value); setDirty(false); setStatus(await api.videoStatus());
          onNotice('已启用 Blender 深度运镜；先保存相机轨道，再提交已确认成图');
        })}>使用 Blender 深度运镜</button>
        <button className="button" disabled={!loaded || working || !dirty} onClick={save}>保存接口配置</button>
        <button className="button secondary" disabled={!loaded || working || dirty} onClick={() => perform(async () => setStatus(await api.videoStatus()))}>检测连接</button>
        {status && <span role="status" className={status.ready ? 'video-ready' : 'video-warning'}>{status.detail}</span>}
      </div>
      <div className="video-source">
        {shot.actorAssetId && <img src={`/api/assets/${shot.actorAssetId}/content`} alt="当前成图" />}
        <div><strong>{approved ? '使用已确认成图' : '请先在“审核成图”确认图片'}</strong><p className="video-note">{config.cameraControl ? '已启用 Blender 逐帧深度控制。保存轨道后自动导出并上传，保持原速度、停顿与镜头变化；模型输出仍须对照核验。' : `${box ? '已有白膜运镜轨迹，任务会保存轨迹快照，可单独下载。' : '当前没有白膜运镜轨迹。'}当前流程未注入逐帧控制视频。`}</p></div>
      </div>
      <label className="video-prompt">视频动作提示词（绑定提示词节点后生效）<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="描述人物动作、环境变化与运镜" rows={3} /></label>
      <button className="button primary" disabled={!loaded || working || dirty || !approved || !config.configured || pending || ['endpoints', 'keyframes'].includes(shot.videoMode)} onClick={() => perform(async () => {
        try {
          const job = await api.submitVideo(shot.id, { prompt });
          setJobs((current) => [job, ...current]);
          onNotice('视频任务已提交');
        } finally { setJobs(await api.videoJobs(shot.id)); }
      })}>{working ? '处理中…' : pending ? '当前任务尚未结束，请先核对' : shot.videoMode === 'keyframes' ? '多关键帧镜头在视频帧制作面板出视频' : shot.videoMode === 'endpoints' ? '首尾帧镜头在首尾帧面板出视频' : '提交首帧视频'}</button>
      <div className="video-jobs">{jobs.map((job) => <article className="video-job" key={job.id}>
        <div className="video-actions"><strong>{statusNames[job.status] || job.status}</strong><time>{new Date(job.createdAt).toLocaleString()}</time><button className="button secondary" disabled={working || !(job.promptId || job.sequenceId)} onClick={() => perform(async () => { const value = await api.pollVideo(job.id); setJobs((current) => current.map((item) => item.id === value.id ? value : item)); })}>刷新状态</button><a href={`/api/video/jobs/${job.id}/motion`} download>下载运镜 JSON</a></div>
        <p className="video-note">{job.detail}</p>
        {job.cameraControl && <details><summary>查看 Blender 运镜参照</summary><video controls preload="metadata" src={`/api/video/jobs/${job.id}/control`} /><a href={`/api/video/jobs/${job.id}/camera`} download="camera-poses.json">下载逐帧相机参数</a></details>}
        {job.status === 'needs_review' && <div className="video-actions">{[['not_submitted', '已核对：从未提交'], ['failed_confirmed', '已核对：明确失败']].map(([resolution, label]) => <button key={resolution} className="button secondary" disabled={working} onClick={() => {
          if (!window.confirm('请先在 ComfyUI 原队列和历史中核对，确认没有正在执行或可用的生成结果，再记录这个结论。')) return;
          perform(async () => { const value = await api.resolveVideo(job.id, resolution); setJobs((current) => current.map((item) => item.id === value.id ? value : item)); });
        }}>{label}</button>)}</div>}
        {job.outputs.map((output, index) => <div className="video-output" key={index}>
          {output.mime?.startsWith('video/') ? <video controls preload="metadata" src={`/api/video/jobs/${job.id}/outputs/${index}`} /> : <img alt={output.filename} src={`/api/video/jobs/${job.id}/outputs/${index}`} />}
          <a href={`/api/video/jobs/${job.id}/outputs/${index}`} download={output.filename}>下载 {output.filename}</a>
        </div>)}
      </article>)}</div>
    </section>
  );
}
