import React, { useEffect, useState } from 'react';
import { api } from '../api.mjs';

const active = ['preparing', 'submitting', 'queued', 'running', 'needs_review', 'archive_failed'];
const names = { preparing: '准备输入', submitting: '正在提交', queued: '云端排队', running: '生成中', completed: '已保存', failed: '失败', cancelled: '已结束', needs_review: '需要核对', archive_failed: '等待保存成片' };

function Wan3Job({ job, working, perform, refresh }) {
  const [taskId, setTaskId] = useState(''), [checked, setChecked] = useState(false);
  const resolve = resolution => perform(async () => { await api.resolveWan3(job.id, resolution); await refresh(); });
  return <article className="video-job">
    <strong>{names[job.status] || job.status} · {job.parameters.resolution} · {job.parameters.duration} 秒</strong>
    <p>{job.detail}</p>
    <p className="video-note">{job.model} · {job.mode === 'reference' ? '白模运镜参考' : '锁首帧/首尾帧'} · {new Date(job.createdAt).toLocaleString()}</p>
    {job.taskId && <p className="video-note">百炼 task_id：{job.taskId}</p>}
    {job.requestId && <p className="video-note">request_id：{job.requestId}</p>}
    {job.referenceUrl && <details><summary>本次提交的白模运镜参考</summary>
      <video className="video-output" src={job.referenceUrl} controls preload="metadata" />
      <a href={job.referenceUrl} download={`wan3-reference-${job.id}.mp4`}>下载参考片</a>{' · '}
      <a href={job.cameraUrl} download={`wan3-camera-${job.id}.json`}>下载相机清单</a>
    </details>}
    {job.videoUrl && <div><video className="video-output" src={job.videoUrl} controls preload="metadata" />
      <a href={job.videoUrl} download={`wan3-${job.id}.mp4`}>下载本机成片</a></div>}
    {job.taskId && ['archive_failed', 'queued', 'running'].includes(job.status) && <button className="button" disabled={working} onClick={() => perform(async () => { await api.pollWan3(job.id); await refresh(); })}>查询原任务 / 重试保存</button>}
    {job.status === 'needs_review' && <div className="video-config">
      <p className="video-warning video-wide">请先在百炼核对原任务。填入原 task_id 可继续查询；释放本地记录不会取消云端任务。</p>
      <label className="video-wide">原 task_id<input value={taskId} onChange={e => setTaskId(e.target.value)} autoComplete="off" /></label>
      <button className="button" disabled={working || !/^[\w-]{1,128}$/.test(taskId)} onClick={() => resolve({ taskId })}>继续查询原任务</button>
      <label className="video-wide"><span><input className="video-clear-key" type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> 我已在百炼核对，需要释放此本地记录</span></label>
      <button className="button" disabled={working || !checked} onClick={() => resolve('abandon')}>释放待核对记录</button>
    </div>}
  </article>;
}

export default function Wan3Panel({ shot, box, onError, onNotice }) {
  const [config, setConfig] = useState(null), [apiKey, setApiKey] = useState(''), [clearKey, setClearKey] = useState(false);
  const [dirty, setDirty] = useState(false), [working, setWorking] = useState(false), [status, setStatus] = useState(null);
  const [sources, setSources] = useState(null), [selected, setSelected] = useState([]), [first, setFirst] = useState(''), [last, setLast] = useState('');
  const [mode, setMode] = useState('reference'), [prompt, setPrompt] = useState(''), [jobs, setJobs] = useState([]), [loadError, setLoadError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api.wan3Config().then(value => { if (!cancelled) setConfig(value); }).catch(error => { if (!cancelled) setLoadError(error.message); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.wan3Sources(shot.id), api.wan3Jobs(shot.id)]).then(([value, all]) => {
      if (cancelled) return;
      setSources(value); setSelected(value.assets.slice(0, 10).map(a => a.id)); setFirst(value.assets[0]?.id || ''); setLast(value.assets.at(-1)?.id === value.assets[0]?.id ? '' : value.assets.at(-1)?.id || '');
      setJobs(all); setLoadError('');
      if (!value.hasWhitebox) setMode('frames');
    }).catch(error => { if (!cancelled) setLoadError(error.message); });
    return () => { cancelled = true; };
  }, [shot.id, shot.sceneVersion, box?.revision]);
  useEffect(() => {
    let cancelled = false, checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const all = await api.wan3Jobs(shot.id);
        const updated = await Promise.all(all.map(job => job.taskId && active.includes(job.status) ? api.pollWan3(job.id) : job));
        if (!cancelled) setJobs(updated);
      } catch (error) { if (!cancelled) setStatus({ ready: false, detail: error.message }); }
      finally { checking = false; }
    }, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [shot.id]);
  const perform = async task => {
    if (working) return;
    setWorking(true);
    try { await task(); } catch (error) { onError(error); }
    finally { setWorking(false); }
  };
  const refresh = async () => setJobs(await api.wan3Jobs(shot.id));
  const field = (name, value) => { setConfig(old => ({ ...old, [name]: value })); setDirty(true); setStatus(null); };
  const save = () => perform(async () => {
    const saved = await api.saveWan3Config({ region: config.region, workspaceId: config.workspaceId.trim(), model: config.model, duration: config.duration, resolution: config.resolution, audio: config.audio,
      ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}) });
    setConfig(saved); setApiKey(''); setClearKey(false); setDirty(false); setStatus(null); onNotice('独立 Wan3.0 配置已保存到本机');
  });
  const assetIds = mode === 'frames' ? [first, last].filter(Boolean) : selected;
  const valid = config?.configured && !dirty && prompt.trim() && sources && assetIds.length > 0 && new Set(assetIds).size === assetIds.length && assetIds.length <= (mode === 'frames' ? 2 : 10) && (mode === 'frames' ? Boolean(first) : sources.hasWhitebox);
  const submit = () => perform(async () => {
    const job = await api.submitWan3(shot.id, { mode, assetIds, prompt, sceneVersion: sources.sceneVersion, whiteboxRevision: sources.whiteboxRevision });
    setJobs(all => [job, ...all]); onNotice('已创建独立 Wan3.0 任务，正在准备输入');
  });
  if (loadError) return <section className="video-panel"><h2>Wan3.0 独立流程</h2><p className="video-warning">{loadError}</p></section>;
  if (!config || !sources) return <section className="video-panel">正在读取 Wan3.0 流程…</section>;
  return <section className="video-panel">
    <div className="eyebrow">BAILIAN WAN3.0</div><h2>Wan3.0 独立流程</h2>
    <p className="video-note">选取已确认画面与人物身份参考 → 参考运镜或锁首尾帧 → 百炼生成 → 本机保存。</p>
    <div className="video-config">
      <label>地域<select value={config.region} onChange={e => field('region', e.target.value)}><option value="beijing">中国内地 · 北京</option><option value="singapore">国际 · 新加坡</option></select></label>
      <label>业务空间 ID<input value={config.workspaceId} onChange={e => field('workspaceId', e.target.value)} placeholder="百炼业务空间 ID" autoComplete="off" /></label>
      <label className="video-wide">百炼 API Key<input type="password" value={apiKey} placeholder={config.hasApiKey ? '已保存；留空保留' : '仅保存到本机 Wan3.0 配置'} autoComplete="new-password" onChange={e => { setApiKey(e.target.value); setDirty(true); }} /></label>
      {config.hasApiKey && <label className="video-wide"><span><input className="video-clear-key" type="checkbox" checked={clearKey} onChange={e => { setClearKey(e.target.checked); setDirty(true); }} /> 清除已保存的 Wan3.0 Key</span></label>}
      <label>模型<select value={config.model} onChange={e => field('model', e.target.value)}><option value="wan3.0-video">Wan3.0 标准版</option><option value="wan3.0-video-prime">Wan3.0 高速版</option></select></label>
      <label>输出时长（秒）<input type="number" min="2" max="30" step="1" value={config.duration} onChange={e => field('duration', Number(e.target.value))} /></label>
      <label>清晰度<select value={config.resolution} onChange={e => field('resolution', e.target.value)}>{['480P', '720P', '1080P'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>原生声音<select value={String(config.audio)} onChange={e => field('audio', e.target.value === 'true')}><option value="true">生成声音</option><option value="false">静音</option></select></label>
    </div>
    <div className="video-actions"><button className="button" disabled={working} onClick={save}>保存 Wan3.0 配置</button>
      <button className="button" disabled={working || dirty || !config.configured} onClick={() => perform(async () => setStatus(await api.wan3Status()))}>检查百炼连接</button>
      {dirty && <span className="video-note">请先保存设置</span>}</div>
    {status && <p className={status.ready ? 'video-ready' : 'video-warning'}>{status.detail}</p>}
    <div className="video-config">
      <label className="video-wide">输入模式<select value={mode} onChange={e => setMode(e.target.value)}><option value="reference">参考 Blender 运镜</option><option value="frames">锁首帧 / 首尾帧</option></select></label>
    </div>
    <p className="video-note">{mode === 'reference' ? '人物身份参考用于保持外观，场景图提供环境，白模视频提供运镜方向和节奏。最多 10 张普通参考图，不带关键帧帧号约束；不严格锁首尾画面。参考片保持原速，长于输出时仅取开头同等时长，减少输入费用；须为 1–15 秒，与输出合计不超过 30 秒。跟随效果需要短片实测。' : '只发送首帧及可选尾帧，不发送白模视频。运镜要求可写入描述。'}</p>
    {!sources.assets.length && <p className="video-warning">当前镜头还没有可用的已确认成图，请先完成并确认图片。</p>}
    {mode === 'reference' && !sources.hasWhitebox && <p className="video-warning">请先保存当前镜头的 Blender 白膜及相机轨道。</p>}
    {mode === 'frames' ? <div className="video-config">
      <label>首帧<select value={first} onChange={e => setFirst(e.target.value)}><option value="">请选择</option>{sources.assets.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
      <label>尾帧（可选）<select value={last} onChange={e => setLast(e.target.value)}><option value="">不用尾帧</option>{sources.assets.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
    </div> : null}
    {(mode === 'reference' ? sources.assets : sources.assets.filter(a => assetIds.includes(a.id))).map(a => <div className="video-source" key={a.id}>
      <img src={`/api/assets/${a.id}/content`} alt={a.label} />
      {mode === 'reference' ? <label><input type="checkbox" checked={selected.includes(a.id)} disabled={!selected.includes(a.id) && selected.length >= 10} onChange={e => setSelected(all => e.target.checked ? [...all, a.id] : all.filter(id => id !== a.id))} /> {a.label} · 图{selected.indexOf(a.id) + 1 || '未选'}</label> : <span>{a.id === first ? '首帧' : '尾帧'} · {a.label}</span>}
    </div>)}
    <div className="video-config"><label className="video-wide">生成描述<textarea rows="5" maxLength="19000" value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="描述人物动作、情绪和画面要求；运镜模式会附加白模参考说明。" /></label></div>
    <div className="video-actions"><button className="button primary" disabled={working || !valid || jobs.some(job => active.includes(job.status))} onClick={submit}>提交百炼生成</button></div>
    <div className="video-jobs">{jobs.map(job => <Wan3Job key={job.id} job={job} working={working} perform={perform} refresh={refresh} />)}</div>
  </section>;
}
