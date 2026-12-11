import { useEffect, useState } from 'react';
import { api } from '../api.mjs';

function stageLabel(stage, single, multi) {
  if (multi) {
    const text = { scene: '正在制作关键帧空景', actor: '正在制作真人关键帧',
      await_scene: '待确认全部关键帧空景', await_actor: '待确认全部真人关键帧', video: '正在用多关键帧引导制作 H3 视频' };
    if (text[stage]) return text[stage];
  }
  const text = {
    preparing: '正在准备本地参考，等待确认',
    await_references: '先检查本次参考，确认后才上传生成',
    scene: single ? '正在制作首帧空景' : '正在制作首尾空景',
    actor: single ? '正在制作真人首帧' : '正在制作真人首尾帧',
    running: '正在等待 GPT',
    needs_review: 'GPT 原任务待核对',
    await_scene: single ? '待确认首帧空景' : '待确认首尾空景',
    await_actor: single ? '待确认首帧成图' : '待确认真人首尾帧',
    video: '成图已确认，可选择制作视频',
    await_video: '待确认视频',
    completed: '视频已确认',
    stale: '白模或镜头版本已变化',
  };
  return text[stage] || '制作中';
}

function FramePreview({ id, label }) {
  return <figure className="sequence-frame">
    {id ? <a href={'/api/assets/' + id + '/content'} target="_blank" rel="noreferrer">
      <img src={'/api/assets/' + id + '/content'} alt={label} />
    </a> : <div className="preview-empty">等待图片</div>}
    <figcaption>{label}</figcaption>
  </figure>;
}

export default function SequencePanel({ shot, onError, onShot, onOpenWhitebox }) {
  const [value, setValue] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [keyframeCount, setKeyframeCount] = useState(3);
  const [useWhitebox, setUseWhitebox] = useState(false);
  const [generateScene, setGenerateScene] = useState(false);
  useEffect(() => {
    if (value?.id) {
      setUseWhitebox(value.useWhitebox === true);
      setGenerateScene(value.generateScene === true);
    }
  }, [value?.id]);
  useEffect(() => {
    let alive = true;
    const refresh = () => api.sequence(shot.id).then((next) => {
      if (alive) { setValue(next); setLoaded(true); }
    }).catch(() => {});
    void refresh();
    const timer = setInterval(refresh, 2200);
    return () => { alive = false; clearInterval(timer); };
  }, [shot.id]);
  async function perform(action) {
    setBusy(true);
    try { setValue(await action()); }
    catch (error) { onError(error); }
    finally { setBusy(false); }
  }
  function approve(kind) {
    const single = value.videoMode === 'first';
    return perform(() => api.approveSequence(shot.id, {
      sequenceId: value.id, kind,
      firstAssetId: value[kind]?.first, lastAssetId: single ? null : value[kind]?.last,
      ...(value.videoMode === 'keyframes' && kind !== 'video' ? { frameAssetIds: value[kind] } : {}),
      videoJobId: value.job?.id,
    }));
  }
  function approveReferences() {
    return perform(() => api.approveSequence(shot.id, {
      sequenceId: value.id, kind: 'references', useWhitebox, generateScene,
      whiteboxRevision: useWhitebox ? value.bundle.whiteboxRevision : null,
      referenceIds: (value.references || []).map(ref => ref.id),
    }));
  }
  async function chooseMode(videoMode) {
    if (shot.videoMode === videoMode) return;
    setBusy(true);
    try {
      const next = await api.updateShot(shot.id, { videoMode });
      onShot?.(next);
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }
  const needsSetup = !value || value.stale;
  const locked = Boolean(value?.id && !value.stale);
  const mode = locked ? value.videoMode : (shot.videoMode || 'first');
  const single = mode === 'first';
  const multi = mode === 'keyframes';
  const startText = description.trim() || [shot.scenePrompt, shot.actorPrompt].map((item) => (item || '').trim()).filter(Boolean).join('\n').slice(0, 1600);
  const reviewingReferences = value?.stage === 'await_references';
  const showWhitebox = reviewingReferences ? useWhitebox : value?.useWhitebox === true;
  const canResume = value && !reviewingReferences && !value.working && !(value.stage === 'video' && value.useWhitebox !== true) && (
    value.error || ['scene', 'actor', 'video'].includes(value.stage) ||
    (value.stage === 'needs_review' && value.run?.hasConversation)
  );
  const videoIndex = value?.job?.outputs?.findIndex((output) => output.mime?.startsWith('video/')) ?? -1;
  const videoUrl = videoIndex >= 0 ? '/api/video/jobs/' + value.job.id + '/outputs/' + videoIndex : null;
  return <section className="video-panel sequence-panel">
    <div className="eyebrow">SHOT SEQUENCE</div>
    <h2>镜头成图</h2>
    <p className="section-copy">首帧和尾帧分别保存到同一个镜头。默认直接生成成图；白膜参考和单独空景按需选用，预览确认后才上传生成。</p>
    <div className="sequence-mode" role="group" aria-label="视频模式">
      <button type="button" className={mode === 'first' ? 'button primary' : 'button secondary'} disabled={busy || locked} aria-pressed={mode === 'first'} onClick={() => chooseMode('first')}>单图首帧</button>
      <button type="button" className={mode === 'endpoints' ? 'button primary' : 'button secondary'} disabled={busy || locked} aria-pressed={mode === 'endpoints'} onClick={() => chooseMode('endpoints')}>首尾帧</button>
      <button type="button" className={multi ? 'button primary' : 'button secondary'} disabled={busy || locked} aria-pressed={multi} onClick={() => chooseMode('keyframes')}>多关键帧</button>
    </div>
    <p className="section-copy">{multi ? '默认首、中、尾三张成图，逐张保存；使用白膜时按已保存轨道采样。' : single ? '单图模式只生成一张首帧成图。' : '首尾帧模式依次生成起点和终点两张成图，保持人物与场景一致。'}{locked ? ' 调整图片数量前请重新准备。' : ''}</p>
    {(needsSetup || reviewingReferences) && <div className="sequence-options">
      <label><input type="checkbox" checked={useWhitebox} disabled={busy || (reviewingReferences && !value.bundle?.storyboardAssetId)} onChange={event => setUseWhitebox(event.target.checked)} /> 使用已保存的白膜参考</label>
      <label><input type="checkbox" checked={generateScene} disabled={busy} onChange={event => setGenerateScene(event.target.checked)} /> 先单独生成空景（可选）</label>
      {useWhitebox && <p className="section-copy">先完成并保存建模、机位与轨道，再预览本次参考。</p>}
      {onOpenWhitebox && <button className="button secondary" disabled={busy} onClick={onOpenWhitebox}>打开白膜编辑</button>}
    </div>}
    {multi && !locked && <label className="input-label">关键帧数量（3–9 张）
      <input type="number" min={3} max={9} step={1} value={keyframeCount} disabled={busy}
        onChange={event => setKeyframeCount(Number(event.target.value))} />
    </label>}
    {!loaded ? <p className="quiet">正在读取镜头制作状态…</p> : needsSetup ? <>
      {value?.stale && <p className="inline-notice">{value.cancelledAt ? '本次制作已取消，可以重新准备。' : '当前机位版本已变化，请重新准备首尾帧。'}</p>}
      <label className="input-label">一句镜头描述
        <textarea rows={3} maxLength={1600} value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="茶室内，林晓端起茶盏，镜头向右缓慢横移并稍微推近。" />
      </label>
      <button className="button primary" disabled={busy || !startText || (multi && (!Number.isInteger(keyframeCount) || keyframeCount < 3 || keyframeCount > 9))}
        onClick={() => perform(() => api.startSequence(shot.id, startText, { useWhitebox, generateScene, ...(multi ? { keyframeCount } : {}) }))}>预览本次参考（不生图）</button>
    </> : <>
      <div className="inline-notice">
        <strong>{stageLabel(value.stage, single, multi)}</strong>
        {!reviewingReferences && value.description && <span>{value.description.length > 120 ? value.description.slice(0, 120) + '…' : value.description}</span>}
        {value.run?.detail && <span>{value.run.detail}</span>}
        {value.error && <span>{value.error}</span>}
      </div>
      {reviewingReferences && <>
        <h3>本次选用的参考图片</h3>
        <label className="input-label">本次画面要求<textarea readOnly rows={4} value={value.plan?.actorPrompt || value.description || ''} /></label>
        <div className="sequence-grid">{(value.references || []).map(ref => <FramePreview key={ref.id + ref.usageRole} id={ref.id}
          label={({ identity: '人物身份', costume: '服装', scene: '场景', composition: '构图', lighting: '布光' })[ref.usageRole] || '参考'} />)}</div>
        {!value.references?.length && <p className="section-copy">未绑定参考图片，按镜头描述生成。</p>}
        <p className="section-copy">{useWhitebox ? '请检查下方白膜、机位与轨道预览；确认后才使用这些建模参考。' : '本次采用镜头描述和选用的参考图片。'}{generateScene ? ' 将先制作空景，再制作成图。' : ' 将直接制作成图。'}</p>
      </>}
      {showWhitebox && value.bundle && <>
        <h3>白膜与轨道 · v{value.whiteboxRevision}</h3>
        {value.bundle.orientationAssetId && <FramePreview id={value.bundle.orientationAssetId} label="顶视方位：相机、朝向、轨道、人物和物体" />}
        <FramePreview id={value.bundle.storyboardAssetId} label={multi ? `${value.bundle.frames.length} 张运镜关键帧白模` : '起点、中点、终点白模'} />
        <div className="sequence-grid sequence-three">
          {value.bundle.frames.map((frame) => <FramePreview key={frame.slot} id={frame.topAssetId} label={'第 ' + frame.frame + ' 帧 · 顶视'} />)}
        </div>
        <p className="section-copy sequence-motion">{value.bundle.motionText}</p>
      </>}
      {reviewingReferences && <div className="sequence-actions">
        <button className="button primary" disabled={busy} onClick={approveReferences}>{useWhitebox ? '确认建模、机位和参考，开始生成' : '确认参考并生成成图'}</button>
        <button className="button secondary" disabled={busy} onClick={() => perform(async () => { await api.cancelShotTasks(shot.id); return api.sequence(shot.id); })}>重新准备</button>
      </div>}
      {!reviewingReferences && value.generateScene !== false && value.scene && <section>
        <h3>{multi ? '关键帧空景' : single ? '首帧空景' : '首尾空景'} {value.sceneApproved && '· 已确认'}</h3>
        {multi ? <div className="sequence-grid sequence-three">{value.bundle.frames.map(frame =>
          <FramePreview key={frame.slot} id={value.scene[frame.slot]} label={`F${frame.frame} 空景`} />)}</div>
          : single ? <FramePreview id={value.scene.first} label="首帧空景" /> : <div className="sequence-grid">
          <FramePreview id={value.scene.first} label="首帧空景" />
          <FramePreview id={value.scene.last} label="尾帧空景" />
        </div>}
        {value.stage === 'await_scene' && <button className="button primary" disabled={busy} onClick={() => approve('scene')}>{multi ? '确认全部关键帧空景' : single ? '确认首帧空景' : '确认两张空景'}</button>}
      </section>}
      {!reviewingReferences && (value.generateScene === false || value.sceneApproved) && <section>
        <h3>{multi ? '关键帧成图' : single ? '首帧成图' : '首尾成图'} {value.actorApproved && '· 已确认'}</h3>
        {multi ? <div className="sequence-grid sequence-three">{value.bundle.frames.map(frame =>
          <FramePreview key={frame.slot} id={value.actor[frame.slot]} label={`F${frame.frame} 原图`} />)}</div>
          : single ? <FramePreview id={value.actor.first} label="首帧原图" /> : <div className="sequence-grid">
          <FramePreview id={value.actor.first} label="首帧原图" />
          <FramePreview id={value.actor.last} label="尾帧原图" />
        </div>}
        {value.stage === 'await_actor' && <button className="button primary" disabled={busy} onClick={() => approve('actor')}>{multi ? '确认全部关键帧成图' : single ? '确认首帧成图' : '确认首尾成图'}</button>}
      </section>}
      {Object.values(value.review || {}).filter((review) => review.retry).map((review) =>
        <p className="section-copy" key={review.assetId}>自动检查提示 · {review.reason}</p>)}
      {value.run?.previewAssetId && <FramePreview id={value.run.previewAssetId} label="网页显示图 · 原图待取回" />}
      {value.stage === 'needs_review' && !value.run?.hasConversation && <p className="section-copy">请在流程画布核对原 GPT 任务。</p>}
      {canResume &&
        <button className="button secondary" disabled={busy}
          onClick={() => perform(() => api.resumeSequence(shot.id, value.id))}>
          {value.stage === 'needs_review' ? '继续取原图' : value.stage === 'video' ? '使用白膜运镜生成视频' : '继续制作'}
        </button>}
      {videoUrl && <section>
        <h3>H3 视频 {value.videoApproved && '· 已确认'}</h3>
        <video src={videoUrl} controls preload="metadata" className="sequence-video" />
        {value.stage === 'await_video' && <button className="button primary" disabled={busy} onClick={() => approve('video')}>确认视频</button>}
      </section>}
      {value.stage === 'video' && value.useWhitebox !== true && <p className="section-copy">成图已就绪。需要视频时，可到视频接口或 Wan3.0 选择这些图片制作。</p>}
    </>}
  </section>;
}

