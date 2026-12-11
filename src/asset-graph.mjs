const roles = { identity: '人物', costume: '服装', scene: '场景', composition: '构图', lighting: '布光', reference: '参考图' };
const pending = new Set(['submitting', 'queued', 'running', 'needs_review']);
const jobNames = { submitting: '正在提交', queued: '排队中', running: '生成中', needs_review: '待核对原任务', failed: '失败', cancelled: '已取消', completed: '已回填' };

// Only recorded input IDs create solid edges. Dashed edges describe the remaining workflow.
export function buildAssetGraph({ shot, assets = [], box, sequence, jobs = [], errors = {} }) {
  const catalog = new Map(assets.map(asset => [asset.id, asset]));
  const nodes = [], edges = [], gaps = [], rows = [0, 0, 0, 0, 0];
  const byId = new Map();
  function node(id, column, data) {
    if (byId.has(id)) {
      const existing = byId.get(id);
      if (column > existing.position.x / 295) {
        existing.position = { x: column * 295, y: rows[column]++ * 300 };
        existing.data = data;
      }
      return id;
    }
    const value = { id, type: 'asset', position: { x: column * 295, y: rows[column]++ * 300 }, data };
    nodes.push(value); byId.set(id, value); return id;
  }
  function asset(id, title, column, extra = {}) {
    if (!id) return null;
    const value = catalog.get(id);
    return node(`asset:${id}`, column, {
      title, assetId: id, name: value?.name || '素材记录缺失',
      image: value ? `/api/assets/${id}/content` : null,
      detail: value ? `${value.width} × ${value.height}` : '当前素材库中未找到这张图',
      state: value ? 'ready' : 'missing', status: value ? '已有素材' : '素材缺失',
      ...extra,
      ...(!value ? { state: 'missing', status: '素材缺失' } : {}),
      ...(value?.provenance?.originalVerified === false ? { note: '网页显示图 · 原图清晰度待核验' } : {}),
    });
  }
  function edge(source, target, label, recorded = true) {
    if (!source || !target || source === target || !byId.has(source) || !byId.has(target)) return;
    const id = `${source}>${target}:${label}`;
    if (!edges.some(item => item.id === id)) edges.push({ id, source, target, label,
      type: 'smoothstep', className: recorded ? 'asset-edge-recorded' : 'asset-edge-planned',
      data: { recorded }, labelStyle: { fill: recorded ? '#bbcab4' : '#b6ada0', fontSize: 10 },
      labelBgStyle: { fill: '#191c1d', fillOpacity: 0.95 }, labelBgPadding: [5, 3] });
  }
  function gap(text, stage, view = 'assets') { gaps.push({ text, stage, view }); }
  const brief = node('brief-summary', 0, { title: '镜头要求', icon: 'target', stage: 'brief',
    state: shot.scenePrompt ? 'ready' : 'optional', status: shot.scenePrompt ? '已填写' : '尚未填写',
    detail: [shot.scenePrompt, shot.actorPrompt].filter(Boolean).join('\n') || '可以先填写提示词，也可以复用已有图片。' });
  for (const ref of shot.references || []) asset(ref.id, `${roles[ref.usageRole] || '参考'} · 已绑定`, 0, { stage: 'references' });

  const camera = box?.snapshot?.objects?.find(object => object.name === box.snapshot.camera);
  const keys = box?.snapshot?.tracks?.[box.snapshot.camera] || [];
  const whitebox = node('whitebox-summary', 1, { title: 'Blender 白模与运镜', icon: 'cube', view: 'whitebox', stage: 'whitebox',
    state: box ? 'ready' : 'optional', status: box ? `白模 v${box.revision}` : '未建白模 · 可选',
    detail: box ? `${box.snapshot?.objects?.length || 0} 个物体 · ${camera?.lens || '—'} mm\n相机轨道 ${keys.length} 个关键帧`
      : '普通生图可直接复用素材；需要 Blender 控制运镜时，再搭建或导入白模。' });
  edge(brief, whitebox, '机位规划', false);

  const sequenceStale = Boolean(sequence?.stale || (sequence?.id &&
    (sequence.sceneVersion !== shot.sceneVersion || (sequence.useWhitebox !== false && sequence.whiteboxRevision !== box?.revision) || sequence.videoMode !== (shot.videoMode || 'first'))));
  const usingSequence = Boolean(sequence?.id && !sequenceStale);
  const sequenceExtra = sequenceStale ? { state: 'stale', status: '旧版本 · 需要重新准备' } : {};
  for (const frame of sequence?.bundle?.frames || []) {
    for (const [key, label] of [['cameraAssetId', '相机白模'], ['topAssetId', '顶视方位']]) {
      const id = asset(frame[key], `F${frame.frame} · ${label}`, 1, { view: 'sequence', ...sequenceExtra });
      if (!sequenceStale) edge(whitebox, id, `导出 v${sequence.whiteboxRevision}`);
    }
  }
  for (const [key, title] of [['storyboardAssetId', '运镜分镜图'], ['orientationAssetId', '整段顶视轨道']]) {
    const id = asset(sequence?.bundle?.[key], title, 1, { view: 'sequence', ...sequenceExtra });
    if (id && !sequenceStale) edge(whitebox, id, `导出 v${sequence.whiteboxRevision}`);
  }
  const slots = usingSequence ? (sequence.videoMode === 'keyframes' ? sequence.bundle.frames.map(frame => frame.slot)
    : sequence.videoMode === 'first' ? ['first'] : ['first', 'last']) : ['current'];
  const sceneIds = [], actorIds = [];
  const whiteBackground = !usingSequence && !shot.scenePrompt?.trim() && !shot.sceneAssetId;
  const directFrames = usingSequence && sequence.generateScene === false;
  const sceneOptional = whiteBackground || directFrames;
  let scenesReady = true, actorsReady = true;
  const sceneApproved = sceneOptional || (usingSequence ? sequence.sceneApproved : shot.sceneAssetId && shot.approvedSceneVersion === shot.sceneVersion);
  const actorApproved = usingSequence ? sequence.actorApproved : sceneApproved && shot.status === 'completed';
  for (const slot of slots) {
    const frame = sequence?.bundle?.frames?.find(item => item.slot === slot);
    const prefix = slot === 'current' ? '' : frame ? `F${frame.frame} · ` : `${slot} · `;
    const sceneId = usingSequence ? sequence.scene?.[slot] : shot.sceneAssetId;
    const actorId = usingSequence ? sequence.actor?.[slot] : shot.actorAssetId;
    const scene = asset(sceneId, `${prefix}空景 v${shot.sceneVersion}`, 2, { stage: sceneApproved ? 'scene' : 'approval',
      view: usingSequence ? 'sequence' : 'assets', status: sceneApproved ? '已确认空景' : '待你确认', state: sceneApproved ? 'ready' : 'waiting' })
      || node(`scene-missing:${slot}`, 2, { title: `${prefix}空景`, icon: 'image', stage: 'scene',
        view: usingSequence ? 'sequence' : 'assets', status: directFrames ? '直接成图 · 无需空景' : whiteBackground ? '白底模式 · 无需空景' : '缺少空景', state: sceneOptional ? 'optional' : 'missing', detail: sceneOptional ? '按已确认的参考直接生成成图。' : '生成空景，或复用已保存的场景图片。' });
    const actor = asset(actorId, `${prefix}人物成图`, 3, { stage: 'review', view: usingSequence ? 'sequence' : 'assets',
      status: actorApproved ? '已确认成图' : '待你确认', state: actorApproved ? 'ready' : 'waiting' })
      || node(`actor-missing:${slot}`, 3, { title: `${prefix}人物成图`, icon: 'person', stage: 'actor',
        view: usingSequence ? 'sequence' : 'assets', status: '缺少人物成图', state: 'missing', detail: sceneOptional ? '带已确认的参考直接生成成图。' : '确认空景后，带人物参考执行入景。' });
    scenesReady &&= sceneOptional || Boolean(catalog.has(sceneId)); actorsReady &&= Boolean(catalog.has(actorId));
    if (sceneId) sceneIds.push(sceneId);
    if (actorId) actorIds.push(actorId);
    edge(brief, scene, '镜头要求', false);
    edge(sceneOptional ? brief : scene, actor, directFrames ? '直接成图' : whiteBackground ? '白底人物' : '确认空景后入景', false);
  }

  // Recover the provenance of the displayed results, including references no longer bound to the shot.
  for (const run of shot.runs || []) {
    let target = run.resultAssetId && byId.has(`asset:${run.resultAssetId}`) ? `asset:${run.resultAssetId}` : null;
    const latestFailure = run.status === 'failed' && run.inputs?.shot?.sceneVersion === shot.sceneVersion &&
      !(shot.runs || []).some(other => other.kind === run.kind && other.createdAt > run.createdAt);
    if (latestFailure && !(run.kind === 'scene' ? scenesReady : actorsReady)) {
      target = node(`run:${run.id}`, run.kind === 'actor' ? 3 : 2, { title: run.kind === 'actor' ? '人物任务失败' : '空景任务失败',
        status: '失败', state: 'failed', stage: run.kind, detail: run.detail, chatUrl: run.chatUrl });
      gap(`查看${run.kind === 'actor' ? '人物' : '空景'}任务失败原因`, run.kind);
    }
    if (pending.has(run.status)) {
      target = node(`run:${run.id}`, run.kind === 'actor' ? 3 : 2, { title: run.kind === 'actor' ? '人物任务' : '空景任务',
        status: jobNames[run.status], state: run.status === 'needs_review' ? 'waiting' : 'running',
        stage: run.kind, detail: run.detail || '等待 GPT 结果', chatUrl: run.chatUrl });
      if (run.previewAssetId) edge(asset(run.previewAssetId, '网页预览 · 原图待回收', run.kind === 'actor' ? 3 : 2,
        { stage: run.kind, state: 'waiting', status: '预览图' }), target, '已取得预览');
    }
    if (!target) continue;
    for (const ref of run.inputs?.references || []) {
      if (run.kind === 'scene' && ['identity', 'costume'].includes(ref.usageRole)) continue;
      edge(asset(ref.id, `${roles[ref.usageRole] || '参考'} · 任务记录`, 0, { stage: 'references' }), target, '生成参考');
    }
    for (const ref of run.inputs?.sequence?.frameReferences || []) edge(asset(ref.id, '生成时白模参考', 1,
      { view: 'sequence' }), target, '构图参考');
    if (run.kind === 'actor') edge(asset(run.inputs?.shot?.sceneAssetId, '生成时使用的空景', 2,
      { stage: 'scene' }), target, '使用空景');
  }

  function currentJob(job) {
    const input = job.inputs || {};
    if (input.sceneVersion !== shot.sceneVersion) return false;
    if (usingSequence) return job.sequenceId === sequence.id && input.whiteboxRevision === box?.revision;
    return !job.sequenceId && input.assetId === shot.actorAssetId &&
      (!input.motionJson || (box && JSON.stringify(input.motionJson) === JSON.stringify(box.snapshot)));
  }
  const currentJobs = jobs.filter(currentJob);
  for (const job of jobs) {
    const current = currentJob(job), outputIndex = (job.outputs || []).findIndex(item => item.mime?.startsWith('video/'));
    const id = node(`video:${job.id}`, 4, { title: current ? '当前镜头视频' : '历史视频任务', icon: 'play', view: 'video',
      state: !current ? 'stale' : job.status === 'failed' ? 'failed' : job.status === 'needs_review' ? 'waiting'
        : job.status === 'completed' && outputIndex >= 0 ? 'ready' : pending.has(job.status) ? 'running' : 'missing',
      status: `${!current ? '旧版本 · ' : ''}${jobNames[job.status] || job.status}`,
      detail: job.detail, video: outputIndex >= 0 ? `/api/video/jobs/${job.id}/outputs/${outputIndex}` : null });
    const inputs = job.inputs || {};
    for (const source of [inputs.assetId, inputs.firstAssetId, inputs.lastAssetId, ...(inputs.frames || []).map(frame => frame.assetId)].filter(Boolean)) {
      edge(asset(source, '视频使用的成图', 3, { stage: 'review' }), id, '视频输入');
    }
    if (job.cameraControl) {
      const control = node(`control:${job.id}`, 1, { title: '已归档深度运镜', icon: 'camera', view: 'video',
        state: current ? 'ready' : 'stale', status: current ? '已注入视频任务' : '历史任务参照',
        detail: '提交时保存的逐帧控制；输出是否符合运镜仍需查看。', video: `/api/video/jobs/${job.id}/control` });
      edge(control, id, '逐帧深度控制');
    }
  }
  if (!currentJobs.length) {
    const id = node('video-missing', 4, { title: '视频输出', icon: 'play', view: 'video',
      state: errors.jobs ? 'waiting' : 'missing', status: errors.jobs ? '视频状态读取失败' : '尚无当前版本视频',
      detail: errors.jobs ? '状态未知，请重新读取。' : '确认成图并连接 ComfyUI 后，再提交视频。' });
    for (const source of actorIds) edge(`asset:${source}`, id, '确认成图后生成', false);
  }

  if (sequenceStale) gap('白模或镜头版本已变：重新准备视频帧', null, 'sequence');
  else if (!usingSequence && ['endpoints', 'keyframes'].includes(shot.videoMode) && !errors.sequence) gap('准备首尾帧或多关键帧', null, 'sequence');
  if (!scenesReady) gap('补齐空景图片', 'scene', usingSequence ? 'sequence' : 'assets');
  else if (!sceneApproved) gap('确认空景', 'approval', usingSequence ? 'sequence' : 'assets');
  if (!actorsReady) gap('补齐人物成图', 'actor', usingSequence ? 'sequence' : 'assets');
  else if (!actorApproved) gap('确认人物成图', 'review', usingSequence ? 'sequence' : 'assets');
  if ((shot.runs || []).some(run => run.status === 'needs_review')) gap('核对原 GPT 对话，取回已有结果', (shot.runs || []).find(run => run.status === 'needs_review').kind);
  if (sequence?.error) gap(`视频帧制作：${sequence.error}`, null, 'sequence');
  if (errors.sequence) gap('视频帧状态读取失败，暂不能判断是否齐全', null, 'sequence');
  const completedVideo = currentJobs.some(job => job.status === 'completed' && job.outputs?.some(output => output.mime?.startsWith('video/')));
  if (errors.jobs) gap('视频任务状态读取失败', null, 'video');
  else if (!completedVideo) gap(currentJobs.some(job => pending.has(job.status)) ? '等待或核对当前视频任务' : '生成当前版本视频', null, 'video');
  else if (usingSequence && !sequence.videoApproved) gap('观看并确认视频', null, 'sequence');
  const linkedAssets = nodes.filter(item => item.data.assetId).length;
  return { nodes, edges: edges.filter(item => item.data.recorded || !edges.some(other => other.data.recorded && other.source === item.source && other.target === item.target)), gaps, linkedAssets, completedVideo,
    unlinkedAssets: Math.max(0, assets.length - linkedAssets), sequenceStale };
}
