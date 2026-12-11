import { buildAssetGraph } from './asset-graph.mjs';
import { computeAutoLayout } from './canvas-layout.mjs';

const roles = {
  identity: '人物',
  costume: '服装',
  scene: '场景',
  composition: '构图',
  lighting: '布光',
  reference: '参考图',
};

const jobNames = {
  preparing: '准备中',
  submitting: '正在提交',
  queued: '排队中',
  running: '生成中',
  needs_review: '待核对原任务',
  archive_failed: '归档失败 · 可恢复',
  failed: '失败',
  cancelled: '已取消',
  completed: '已回填',
};

const runningStates = new Set(['preparing', 'submitting', 'queued', 'running']);
const semanticHandles = new Set(['identity', 'costume', 'scene', 'composition']);

const SHARED_W = 196;
const SHARED_H = 224;
const PROMPT_W = 224;
const PROMPT_H = 184;
const CARD_W = 210;
const CARD_H = 224;
const COMPACT_CARD_H = 148;
const VIDEO_W = 224;
const VIDEO_H = 196;

function wanInputs(job) {
  return job.assets?.length ? job.assets : (job.assetIds || []).map(id => ({ id }));
}

// Match the source eligibility recorded by Wan3Bridge, without reading files or submitting work.
function wanCurrent(job, shot, catalog) {
  const { box, sequence, errors = {} } = shot;
  if (job.sceneVersion !== shot.sceneVersion) return false;
  if (job.whiteboxRevision != null) {
    if (errors.box) return null;
    if (job.whiteboxRevision !== box?.revision) return false;
  }
  const eligible = new Set();
  if (shot.approvedSceneVersion === shot.sceneVersion) {
    if (shot.sceneAssetId) eligible.add(shot.sceneAssetId);
    if (shot.status === 'completed' && shot.actorAssetId) eligible.add(shot.actorAssetId);
  }
  for (const ref of shot.references || []) if (ref.usageRole === 'identity') eligible.add(ref.id);
  if (
    sequence?.actorApproved &&
    !sequence.stale &&
    sequence.sceneVersion === shot.sceneVersion &&
    (sequence.useWhitebox === false || sequence.whiteboxRevision === box?.revision)
  ) {
    for (const id of Object.values(sequence.actor || {})) if (id) eligible.add(id);
  }
  for (const input of wanInputs(job)) {
    if (input.sha256 && catalog.get(input.id)?.sha256 && input.sha256 !== catalog.get(input.id).sha256) return false;
    if (!eligible.has(input.id)) return errors.references || errors.sequence || errors.box ? null : false;
  }
  return true;
}

function imageData(asset, title, extra = {}) {
  return {
    title,
    assetId: asset.id,
    name: asset.name,
    image: `/api/assets/${asset.id}/content`,
    detail: `${asset.width} × ${asset.height}`,
    role: asset.role || 'reference',
    roleLabel: roles[asset.role] || '参考',
    state: 'ready',
    status: '已有素材',
    ...extra,
  };
}

function makeEdge({ id, source, target, sourceHandle, targetHandle, label = '', edgeKind = 'image', recorded = true, extraData = {} }) {
  const clsParts = [`asset-edge-${edgeKind}`];
  if (recorded) clsParts.push('asset-edge-recorded');
  else clsParts.push('asset-edge-planned');
  if (edgeKind === 'video') clsParts.push(recorded ? 'edge-video-glow' : 'edge-video-planned');

  return {
    id,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
    ...(targetHandle ? { targetHandle } : {}),
    type: 'default',
    className: clsParts.join(' '),
    data: {
      recorded,
      edgeKind,
      label,
      ...extraData,
    },
  };
}

export function buildProjectGraph({ project, assets = [], shots = [] } = {}, { collapseHistory = false, collapsedShots = [] } = {}) {
  const belongs = value => !project?.id || !value.projectId || value.projectId === project.id;
  assets = assets.filter(belongs);
  shots = shots.filter(shot => belongs(shot) && !shot.deletedAt);
  const catalog = new Map(assets.map(asset => [asset.id, asset]));
  const associated = new Set();
  const outputs = new Set();
  const runOwners = new Map();
  const producerNodeByAsset = new Map();
  const currentReferenceIds = new Set(shots.flatMap(shot => (shot.references || []).map(ref => ref.id)));

  for (const shot of shots) {
    for (const run of shot.runs || []) runOwners.set(run.id, shot.id);
    const bundle = shot.sequence?.bundle;
    const shotOutIds = [
      shot.sceneAssetId,
      shot.actorAssetId,
      bundle?.storyboardAssetId,
      bundle?.orientationAssetId,
      ...(shot.runs || []).flatMap(run => [run.resultAssetId, run.previewAssetId]),
      ...Object.values(shot.sequence?.scene || {}),
      ...Object.values(shot.sequence?.actor || {}),
      ...(bundle?.frames || []).flatMap(frame => [frame.cameraAssetId, frame.topAssetId]),
    ];
    for (const id of shotOutIds) {
      if (!id) continue;
      outputs.add(id);
      if (!producerNodeByAsset.has(id)) producerNodeByAsset.set(id, `shot:${shot.id}:asset:${id}`);
    }
  }
  for (const value of assets) {
    const origin = value.provenance || {};
    if (origin.shotId || origin.runId) {
      outputs.add(value.id);
      const ownerShotId = origin.shotId || runOwners.get(origin.runId);
      if (ownerShotId && !producerNodeByAsset.has(value.id)) {
        producerNodeByAsset.set(value.id, `shot:${ownerShotId}:asset:${value.id}`);
      }
    }
  }

  // Count cross-shot references so shared character/costume sheets reused across >=2 shots
  
  const refShotSets = new Map();
  for (const shot of shots) {
    for (const ref of shot.references || []) {
      if (!refShotSets.has(ref.id)) refShotSets.set(ref.id, new Set());
      refShotSets.get(ref.id).add(shot.id);
    }
    for (const run of shot.runs || []) {
      for (const ref of run.inputs?.references || []) {
        if (!refShotSets.has(ref.id)) refShotSets.set(ref.id, new Set());
        refShotSets.get(ref.id).add(shot.id);
      }
    }
  }
  const activeShotOutputs = new Set();
  for (const shot of shots) {
    if (shot.sceneAssetId) activeShotOutputs.add(shot.sceneAssetId);
    if (shot.actorAssetId) activeShotOutputs.add(shot.actorAssetId);
  }
  const isPromotedShared = (assetId) => {
    if (!outputs.has(assetId)) return true;
    const count = refShotSets.get(assetId)?.size || 0;
    return count >= 2 && !activeShotOutputs.has(assetId);
  };

  // Canonical Col 0 shared master assets:
  // Include all non-deleted shared library assets, multi-shot reused reference sheets,
  // PLUS any archived/deleted non-output asset still referenced by a shot.
  const sharedAssetIds = new Set();
  const sharedAssets = [];
  const registerShared = (asset) => {
    if (!asset || sharedAssetIds.has(asset.id)) return;
    sharedAssetIds.add(asset.id);
    sharedAssets.push(asset);
  };
  for (const asset of assets) {
    if (!asset.deletedAt && isPromotedShared(asset.id)) registerShared(asset);
  }
  for (const shot of shots) {
    for (const ref of shot.references || []) {
      if (isPromotedShared(ref.id)) {
        registerShared(catalog.get(ref.id) || { id: ref.id, name: ref.name || '素材记录缺失', width: ref.width || 0, height: ref.height || 0, role: ref.usageRole || 'reference' });
      }
    }
    for (const run of shot.runs || []) {
      for (const ref of run.inputs?.references || []) {
        if (isPromotedShared(ref.id)) {
          registerShared(catalog.get(ref.id) || { id: ref.id, name: ref.name || '素材记录缺失', width: ref.width || 0, height: ref.height || 0, role: ref.usageRole || 'reference' });
        }
      }
    }
  }

  const sharedUsageShots = new Map();
  const trackSharedUsage = (assetId, shotId) => {
    if (!sharedAssetIds.has(assetId)) return;
    if (!sharedUsageShots.has(assetId)) sharedUsageShots.set(assetId, new Set());
    sharedUsageShots.get(assetId).add(shotId);
    associated.add(assetId);
  };

  const allNodes = [];
  const allEdges = [];
  const edgeIds = new Set();
  const pushEdge = (edge) => {
    if (!edge || !edge.source || !edge.target || edge.source === edge.target) return;
    if (edgeIds.has(edge.id)) return;
    edgeIds.add(edge.id);
    allEdges.push(edge);
  };

  // Build flat 5-column nodes for every shot (no giant shotGroup wall).
  shots.forEach((shot, shotIndex) => {
    const errors = shot.errors || {};
    const shotCode = `S${String(shotIndex + 1).padStart(2, '0')}`;
    const shotTitle = shot.title || shot.name || shot.id;
    const graph = buildAssetGraph({
      shot: { ...shot, references: shot.references || [], runs: shot.runs || [] },
      assets,
      box: shot.box,
      sequence: shot.sequence,
      jobs: shot.jobs || [],
      errors,
    });

    const boundRoles = new Map();
    for (const ref of shot.references || []) {
      if (!boundRoles.has(ref.id)) boundRoles.set(ref.id, []);
      boundRoles.get(ref.id).push(ref.usageRole || 'reference');
      associated.add(ref.id);
      trackSharedUsage(ref.id, shot.id);
    }

    const local = new Map();
    const columns = new Map();
    const localEdges = [];

    function addLocal(id, column, data, nodeType = 'visualAsset') {
      if (!local.has(id)) {
        local.set(id, { id, type: nodeType, data: { ...data, column, shotId: shot.id, shotCode } });
        columns.set(id, column);
      }
      return id;
    }

    function addLocalAsset(id, title, column, extra = {}) {
      if (!id) return null;
      
      if (sharedAssetIds.has(id)) {
        trackSharedUsage(id, shot.id);
        return `shared:asset:${id}`;
      }
      const value = catalog.get(id);
      return addLocal(
        `asset:${id}`,
        column,
        value
          ? imageData(value, title, extra)
          : { title, assetId: id, name: '素材记录缺失', image: null, ...extra, state: 'missing', status: '素材缺失' },
        'visualAsset',
      );
    }

    // Import non-brief, non-shared nodes from buildAssetGraph
    for (const node of graph.nodes) {
      if (node.id === 'brief-summary') continue;
      if (node.id === 'whitebox-summary' && !shot.box && !errors.box) continue;
      if (node.id === 'whitebox-summary' && shot.box) continue; // Whitebox summary lives cleanly on the ShotPromptNode badge
      if (node.id.startsWith('asset:')) {
        const aid = node.id.slice(6);
        if (sharedAssetIds.has(aid)) {
          trackSharedUsage(aid, shot.id);
          continue;
        }
      }
      const rawCol = Math.round((node.position?.x || 0) / 295);
      const col = Math.min(4, Math.max(1, rawCol));
      const isVideoNode = node.id.startsWith('video:') || node.id === 'video-missing' || node.id.startsWith('wan3:');
      addLocal(node.id, col, { ...node.data }, isVideoNode ? 'visualVideo' : 'visualAsset');
    }

    // Historical results remain part of their shot unless collapsed.
    for (const run of shot.runs || []) {
      const versionChanged = run.inputs?.shot?.sceneVersion != null && run.inputs.shot.sceneVersion !== shot.sceneVersion;
      const result = run.resultAssetId && addLocalAsset(
        run.resultAssetId,
        run.kind === 'actor' ? '历史人物成图' : '历史空景',
        run.kind === 'actor' ? 3 : 2,
        { stage: run.kind, state: 'stale', status: versionChanged ? '旧版本生成结果' : '历史生成结果' },
      );
      if (run.previewAssetId) {
        addLocalAsset(run.previewAssetId, '网页预览 · 原图待回收', run.kind === 'actor' ? 3 : 2, {
          stage: run.kind,
          state: 'waiting',
          status: '预览图',
        });
      }
      if (!result || result.startsWith('shared:asset:')) continue;
      for (const ref of run.inputs?.references || []) {
        if (run.kind === 'scene' && ['identity', 'costume'].includes(ref.usageRole)) continue;
        const src = addLocalAsset(ref.id, `${roles[ref.usageRole] || '参考'} · 任务记录`, 1, { stage: 'references' });
        if (src) {
          localEdges.push({
            source: src,
            target: result,
            label: '生成参考',
            edgeKind: 'ref',
            recorded: true,
            extraData: boundRoles.has(ref.id) ? { unbindable: { shotId: shot.id, assetId: ref.id, role: ref.usageRole } } : {},
          });
        }
      }
      for (const ref of run.inputs?.sequence?.frameReferences || []) {
        const src = addLocalAsset(ref.id, '生成时白模参考', 1, { view: 'sequence' });
        if (src) localEdges.push({ source: src, target: result, label: '构图参考', edgeKind: 'image', recorded: true });
      }
      if (run.kind === 'actor' && run.inputs?.shot?.sceneAssetId) {
        const src = addLocalAsset(run.inputs.shot.sceneAssetId, '生成时使用的空景', 2, { stage: 'scene' });
        if (src) localEdges.push({ source: src, target: result, label: '使用空景', edgeKind: 'image', recorded: true });
      }
    }

    for (const [kind, values] of [['scene', shot.sequence?.scene], ['actor', shot.sequence?.actor]]) {
      for (const [slot, id] of Object.entries(values || {})) {
        addLocalAsset(id, `${slot} · 历史${kind === 'scene' ? '空景' : '人物成图'}`, kind === 'scene' ? 2 : 3, {
          view: 'sequence',
          stage: kind,
          state: graph.sequenceStale ? 'stale' : 'waiting',
          status: graph.sequenceStale ? '旧版本序列图片' : '序列图片',
        });
      }
    }

    for (const value of assets) {
      const origin = value.provenance || {};
      if (origin.shotId !== shot.id && runOwners.get(origin.runId) !== shot.id) continue;
      const whitebox = origin.source === 'blender-whitebox';
      const stale = whitebox && origin.whiteboxRevision != null && origin.whiteboxRevision !== shot.box?.revision;
      addLocalAsset(
        value.id,
        whitebox ? 'Blender 截帧' : '镜头生成图片',
        whitebox ? 1 : value.role === 'scene_result' ? 2 : 3,
        {
          view: whitebox ? 'whitebox' : 'assets',
          state: whitebox && errors.box ? 'unknown' : stale ? 'stale' : 'ready',
          status: whitebox && errors.box ? '白模状态读取失败 · 版本未知' : stale ? '旧白模版本截帧' : '已保存图片',
        },
      );
    }

    let completedWan = false;
    for (const job of shot.wan3Jobs || []) {
      const current = wanCurrent(job, shot, catalog);
      const state = current === null ? 'unknown'
        : !current ? 'stale'
          : job.status === 'completed' && job.videoUrl ? 'ready'
            : job.status === 'failed' ? 'failed'
              : runningStates.has(job.status) ? 'running'
                : ['needs_review', 'archive_failed'].includes(job.status) ? 'waiting' : 'missing';
      const id = addLocal(
        `wan3:${job.id}`,
        4,
        {
          title: current === false ? 'Wan3.0 · 历史视频' : 'Wan3.0 · 视频',
          modelTag: 'Wan3.0',
          icon: 'play',
          view: 'wan3',
          state,
          status: `${current === null ? '状态未知 · ' : !current ? '旧版本 · ' : ''}${jobNames[job.status] || job.status}`,
          detail: job.detail,
          video: job.videoUrl || null,
        },
        'visualVideo',
      );
      for (const input of wanInputs(job)) {
        const src = addLocalAsset(input.id, 'Wan3.0 使用的图片', 3, { stage: 'review' });
        if (src) localEdges.push({ source: src, target: id, label: '视频输入', edgeKind: 'video', recorded: true });
      }
      if (job.referenceUrl) {
        const refNode = addLocal(
          `wan3-reference:${job.id}`,
          1,
          {
            title: 'Wan3.0 · 白模运镜',
            icon: 'camera',
            view: 'wan3',
            state: current === null ? 'unknown' : current ? 'ready' : 'stale',
            status: `白模 v${job.whiteboxRevision ?? '—'} · 快照`,
            video: job.referenceUrl,
            detail: job.reference?.frameCount ? `${job.reference.frameCount} 帧参考视频` : '白模参考视频',
          },
          'visualVideo',
        );
        localEdges.push({ source: refNode, target: id, label: '白模运镜', edgeKind: 'video', recorded: true });
      }
      completedWan ||= current === true && job.status === 'completed' && Boolean(job.videoUrl);
    }
    if (completedWan) local.delete('video-missing');

    let currentComfy = false;
    let completedComfy = false;
    for (const job of shot.jobs || []) {
      const input = job.inputs || {};
      const sequence = shot.sequence;
      const sequenceMismatch = job.sequenceId && !errors.sequence && sequence?.id && (
        job.sequenceId !== sequence.id ||
        (input.assetId && input.assetId !== sequence.actor?.first) ||
        (input.firstAssetId && input.firstAssetId !== sequence.actor?.first) ||
        (input.lastAssetId && input.lastAssetId !== sequence.actor?.last) ||
        (input.frames || []).some(frame => {
          const slot = sequence.bundle?.frames?.find(item => item.frame === frame.frame)?.slot;
          return !slot || frame.assetId !== sequence.actor?.[slot];
        })
      );
      const knownStale = input.sceneVersion !== shot.sceneVersion || (!job.sequenceId && input.assetId !== shot.actorAssetId) || sequenceMismatch;
      const unreadable = (errors.box && (input.motionJson || job.sequenceId)) || (errors.sequence && job.sequenceId);
      for (const id of [`video:${job.id}`, `control:${job.id}`]) {
        const node = local.get(id);
        if (node) {
          if (id.startsWith('video:')) node.data.modelTag = 'ComfyUI';
          if (knownStale) {
            node.data.state = 'stale';
            node.data.status = `旧版本 · ${jobNames[job.status] || job.status}`;
          } else if (unreadable) {
            node.data.state = 'unknown';
            node.data.status = '来源状态读取失败 · 版本未知';
          }
        }
      }
      const state = local.get(`video:${job.id}`)?.data.state;
      currentComfy ||= state !== 'stale' && state !== 'unknown';
      completedComfy ||= state === 'ready';
    }
    if (!currentComfy && !completedWan && !local.has('video-missing')) {
      addLocal(
        'video-missing',
        4,
        { title: '视频输出', modelTag: 'Video', icon: 'play', view: 'video', state: 'missing', status: '待生成视频' },
        'visualVideo',
      );
    }

    const sourceNames = { references: '参考图片', runs: 'GPT 任务', box: '白模', sequence: '视频帧', jobs: 'ComfyUI 视频', wan3Jobs: 'Wan3.0 视频' };
    const sourceColumns = { references: 1, runs: 2, box: 1, sequence: 1, jobs: 4, wan3Jobs: 4 };
    for (const [source, detail] of Object.entries(errors)) {
      addLocal(`source-error:${source}`, sourceColumns[source] ?? 1, {
        title: `${sourceNames[source] || source}读取失败`,
        source,
        state: 'unknown',
        status: '状态未知 · 请重试',
        detail,
        view: source === 'box' ? 'whitebox'
          : source === 'sequence' ? 'sequence'
            : source === 'wan3Jobs' ? 'wan3'
              : source === 'jobs' ? 'video' : 'assets',
      });
    }

    for (const node of local.values()) {
      if (
        (node.id === 'whitebox-summary' && errors.box) ||
        (node.id === 'video-missing' && (errors.jobs || errors.wan3Jobs || errors.box || errors.sequence)) ||
        (node.id.startsWith('scene-missing:') && (errors.runs || errors.sequence)) ||
        (node.id.startsWith('actor-missing:') && (errors.runs || errors.sequence)) ||
        (node.data.view === 'sequence' && node.data.state === 'stale' && errors.box && shot.sequence?.sceneVersion === shot.sceneVersion)
      ) {
        node.data.state = 'unknown';
        node.data.status = '状态读取失败 · 未知';
      }
      if (node.data.assetId) {
        associated.add(node.data.assetId);
        const value = catalog.get(node.data.assetId);
        if (value?.deletedAt) {
          node.data.archived = true;
          node.data.note = [node.data.note, '已移入回收站'].filter(Boolean).join(' · ');
        }
      }
    }

    // Collect candidates for scene and actor stages
    const collectCandidates = (kind, currentId) => {
      const seen = new Set();
      const items = [];
      const push = (id, label, stateHint) => {
        if (!id || seen.has(id)) return;
        const val = catalog.get(id);
        if (!val) return;
        seen.add(id);
        items.push({
          assetId: id,
          name: val.name,
          image: `/api/assets/${id}/content`,
          detail: `${val.width} × ${val.height}`,
          label,
          state: stateHint,
          isCurrent: id === currentId,
        });
      };
      if (currentId) push(currentId, kind === 'scene' ? '当前空景' : '当前人物', 'current');
      const sortedRuns = [...(shot.runs || [])]
        .filter(r => r.kind === kind && r.resultAssetId)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      for (const r of sortedRuns) push(r.resultAssetId, '生成候选', r.status);
      for (const val of assets) {
        if (val.deletedAt) continue;
        const origin = val.provenance || {};
        if (
          (origin.shotId === shot.id || runOwners.get(origin.runId) === shot.id) &&
          ((kind === 'scene' && val.role === 'scene_result') || (kind === 'actor' && val.role === 'actor_result'))
        ) {
          push(val.id, '已保存结果', 'saved');
        }
      }
      return items;
    };

    const sceneCandidates = collectCandidates('scene', shot.sceneAssetId);
    const actorCandidates = collectCandidates('actor', shot.actorAssetId);
    const primarySceneId = shot.sceneAssetId && local.has(`asset:${shot.sceneAssetId}`)
      ? `asset:${shot.sceneAssetId}`
      : (local.has('scene-missing:current') ? 'scene-missing:current' : null);
    const primaryActorId = shot.actorAssetId && local.has(`asset:${shot.actorAssetId}`)
      ? `asset:${shot.actorAssetId}`
      : (local.has('actor-missing:current') ? 'actor-missing:current' : null);

    if (primarySceneId && sceneCandidates.length > 0 && local.has(primarySceneId)) {
      local.get(primarySceneId).data.candidates = sceneCandidates;
      local.get(primarySceneId).data.candidateKind = 'scene';
    }
    if (primaryActorId && actorCandidates.length > 0 && local.has(primaryActorId)) {
      local.get(primaryActorId).data.candidates = actorCandidates;
      local.get(primaryActorId).data.candidateKind = 'actor';
    }

    // Rewire graph.edges into localEdges (remapping brief-summary -> prompt, shared assets -> shared:asset:*)
    const remapNodeRef = (rawId) => {
      if (rawId === 'brief-summary' || rawId === 'whitebox-summary') return 'prompt';
      if (rawId.startsWith('asset:')) {
        const aid = rawId.slice(6);
        if (sharedAssetIds.has(aid)) return `shared:asset:${aid}`;
      }
      return rawId;
    };

    for (const edge of graph.edges) {
      const source = remapNodeRef(edge.source);
      const target = remapNodeRef(edge.target);
      if (source === target) continue;
      const isRef = source.startsWith('shared:asset:');
      const targetNode = local.get(target);
      const isVideo = targetNode?.type === 'visualVideo' || target.startsWith('video:') || target.startsWith('wan3:') || target === 'video-missing';
      const edgeKind = isVideo ? 'video' : isRef ? 'ref' : 'image';
      const refAssetId = isRef ? source.slice(13) : null;
      const roleList = refAssetId ? boundRoles.get(refAssetId) : null;
      localEdges.push({
        source,
        target,
        label: edge.label || '',
        edgeKind,
        recorded: Boolean(edge.data?.recorded),
        extraData: roleList?.length ? { unbindable: { shotId: shot.id, assetId: refAssetId, role: roleList[0] } } : {},
      });
    }

    // Collapse history if requested
    if (collapseHistory) {
      const rewireMap = new Map();
      if (primarySceneId && local.has(primarySceneId)) {
        for (const c of sceneCandidates) {
          const nid = `asset:${c.assetId}`;
          if (nid !== primarySceneId && !currentReferenceIds.has(c.assetId) && local.has(nid)) {
            rewireMap.set(nid, primarySceneId);
            local.delete(nid);
          }
        }
      }
      if (primaryActorId && local.has(primaryActorId)) {
        for (const c of actorCandidates) {
          const nid = `asset:${c.assetId}`;
          if (nid !== primaryActorId && !currentReferenceIds.has(c.assetId) && local.has(nid)) {
            rewireMap.set(nid, primaryActorId);
            local.delete(nid);
          }
        }
      }
      const videoNodes = [...local.values()].filter(n => n.id.startsWith('wan3:') || n.id.startsWith('video:'));
      const primaryVideo = videoNodes.find(n => ['ready', 'running', 'waiting'].includes(n.data.state))
        || (local.has('video-missing') ? local.get('video-missing') : videoNodes[0]);
      if (primaryVideo && videoNodes.length > 1) {
        primaryVideo.data.videoCandidates = videoNodes.map(n => ({
          id: n.id,
          title: n.data.title,
          status: n.data.status,
          state: n.data.state,
          video: n.data.video,
          detail: n.data.detail,
          isCurrent: n.id === primaryVideo.id,
        }));
        for (const n of videoNodes) {
          if (n.id !== primaryVideo.id && n.data.state === 'stale') {
            rewireMap.set(n.id, primaryVideo.id);
            local.delete(n.id);
          }
        }
      }
      if (rewireMap.size > 0) {
        for (const e of localEdges) {
          if (rewireMap.has(e.source)) e.source = rewireMap.get(e.source);
          if (rewireMap.has(e.target)) e.target = rewireMap.get(e.target);
        }
      }
    }

    // Compute overall shot state
    const localList = [...local.values()];
    const shotState = Object.keys(errors).length ? 'unknown'
      : localList.some(n => n.data.state === 'running') ? 'running'
        : completedComfy || completedWan ? 'ready'
          : localList.some(n => n.data.state === 'failed') ? 'failed' : 'waiting';
    const shotStatus = shotState === 'unknown' ? '读取异常'
      : shotState === 'running' ? '制作中'
        : shotState === 'ready' ? '视频就绪'
          : shotState === 'failed' ? '有失败' : '待制作';

    // Always emit the Col 1 ShotPromptNode as the shot's anchor
    const promptNodeId = `shot:${shot.id}:prompt`;
    const promptNode = {
      id: promptNodeId,
      type: 'shotPrompt',
      position: { x: 0, y: 0 },
      width: PROMPT_W,
      height: PROMPT_H,
      data: {
        column: 1,
        shotId: shot.id,
        shotIndex,
        shotCode,
        title: shotTitle,
        aspect: shot.aspect || '9:16',
        scenePrompt: shot.scenePrompt || '',
        actorPrompt: shot.actorPrompt || '',
        state: shotState,
        status: shotStatus,
        hasWhitebox: Boolean(shot.box),
        whiteboxRevision: shot.box?.revision ?? null,
        references: shot.references || [],
        referenceCount: (shot.references || []).length,
        view: 'flow',
        stage: 'brief',
        shotMeta: {
          id: shot.id,
          title: shotTitle,
          aspect: shot.aspect || '9:16',
          scenePrompt: shot.scenePrompt || '',
          actorPrompt: shot.actorPrompt || '',
          sceneVersion: shot.sceneVersion,
          approvedSceneVersion: shot.approvedSceneVersion,
          sceneAssetId: shot.sceneAssetId || null,
          actorAssetId: shot.actorAssetId || null,
          status: shot.status,
          referenceCount: (shot.references || []).length,
        },
      },
    };
    allNodes.push(promptNode);

    // Emit local shot nodes with flat global IDs `shot:${shot.id}:${localId}`
    for (const node of localList) {
      const globalId = `shot:${shot.id}:${node.id}`;
      const isVideo = node.type === 'visualVideo';
      const hasMedia = Boolean(node.data.image || node.data.video);
      const width = isVideo ? VIDEO_W : CARD_W;
      const height = isVideo ? VIDEO_H : (hasMedia ? CARD_H : COMPACT_CARD_H);
      allNodes.push({
        id: globalId,
        type: node.type,
        position: { x: 0, y: 0 },
        width,
        height,
        data: {
          view: 'assets',
          ...node.data,
          shotId: shot.id,
          shotTitle,
          shotCode,
          shotState,
        },
      });
    }

    // Wire currently bound references (Col 0 shared master or cross-shot producer -> Col 1 ShotPromptNode)
    for (const ref of shot.references || []) {
      const role = ref.usageRole || 'reference';
      const sourceId = sharedAssetIds.has(ref.id)
        ? `shared:asset:${ref.id}`
        : producerNodeByAsset.get(ref.id);
      if (!sourceId || sourceId === promptNodeId) continue;
      const handleId = semanticHandles.has(role) ? `target:${role}` : 'target:identity';
      pushEdge(makeEdge({
        id: `${sourceId}>${promptNodeId}:${role}`,
        source: sourceId,
        target: promptNodeId,
        sourceHandle: sharedAssetIds.has(ref.id) ? 'source:asset' : undefined,
        targetHandle: handleId,
        label: roles[role] || '参考',
        edgeKind: 'ref',
        recorded: true,
        extraData: { role, unbindable: { shotId: shot.id, assetId: ref.id, role } },
      }));
    }

    // Emit local & cross-shot edges
    const resolveGlobal = (ref) => {
      if (ref === 'prompt') return promptNodeId;
      if (ref.startsWith('shared:asset:')) return ref;
      return `shot:${shot.id}:${ref}`;
    };

    for (const edge of localEdges) {
      const srcExists = edge.source === 'prompt' || edge.source.startsWith('shared:asset:') || local.has(edge.source);
      const tgtExists = edge.target === 'prompt' || edge.target.startsWith('shared:asset:') || local.has(edge.target);
      if (!srcExists || !tgtExists) continue;
      const gSource = resolveGlobal(edge.source);
      const gTarget = resolveGlobal(edge.target);
      if (gSource === gTarget) continue;
      pushEdge(makeEdge({
        id: `${gSource}>${gTarget}:${edge.edgeKind}:${edge.label || 'flow'}`,
        source: gSource,
        target: gTarget,
        sourceHandle: gSource.startsWith('shared:asset:') ? 'source:asset' : undefined,
        label: edge.label,
        edgeKind: edge.edgeKind,
        recorded: edge.recorded,
        extraData: edge.extraData,
      }));
    }
  });

  // Emit unique Col 0 shared master asset nodes
  const sharedNodes = sharedAssets.map(asset => {
    const usedSet = sharedUsageShots.get(asset.id);
    const usageCount = usedSet ? usedSet.size : 0;
    const archived = Boolean(asset.deletedAt);
    return {
      id: `shared:asset:${asset.id}`,
      type: 'visualAsset',
      position: { x: 0, y: 0 },
      width: SHARED_W,
      height: SHARED_H,
      data: imageData(asset, roles[asset.role] || '共享参考', {
        shared: true,
        column: 0,
        stage: 'references',
        view: 'assets',
        usageCount,
        usedByShots: usedSet ? [...usedSet] : [],
        archived,
        note: archived ? '已移入回收站' : '',
        status: usageCount > 0 ? `引用 ×${usageCount}` : '共享素材',
      }),
    };
  });

  const combinedNodes = [...sharedNodes, ...allNodes];
  const nodeIdSet = new Set(combinedNodes.map(n => n.id));
  const validEdges = allEdges.filter(e => nodeIdSet.has(e.source) && nodeIdSet.has(e.target));

  // Compute clean 5-column aligned default positions
  const { positions } = computeAutoLayout(combinedNodes, validEdges, {
    collapsedShots: new Set(collapsedShots),
  });
  for (const node of combinedNodes) {
    if (positions[node.id]) node.position = positions[node.id];
  }

  return {
    nodes: combinedNodes,
    edges: validEdges,
    linkedAssets: associated.size,
    shotCount: shots.length,
    sharedCount: sharedNodes.length,
  };
}
