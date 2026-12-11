import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  applyNodeChanges,
} from '@xyflow/react';
import CompareModal from './CompareModal.jsx';
import Icon from './Icon.jsx';

const COL_GAP = 340;
const ROW_GAP = 310;

const definitions = [
  { id: 'brief', title: '镜头任务', caption: '画幅 · 表演 · 提示词', icon: 'target', x: 0, y: 12 },
  { id: 'references', title: '参考素材', caption: '人物 · 场景 · 构图', icon: 'image', x: 0, y: ROW_GAP },
  { id: 'whitebox', title: '白膜与机位', caption: '场景搭建 · 站位 · 运镜', icon: 'cube', x: COL_GAP, y: 12 },
  { id: 'scene', title: '生成空景', caption: '生成或复用已存空景', icon: 'sparkle', x: COL_GAP * 2, y: 12 },
  { id: 'approval', title: '确认空景', caption: '由你审核这一版场景', icon: 'check', x: COL_GAP * 3, y: 12 },
  { id: 'actor', title: '人物入景', caption: '人物身份 · 服装 · 表演', icon: 'person', x: COL_GAP, y: ROW_GAP },
  { id: 'review', title: '审核成图', caption: '检查真人感与一致性', icon: 'target', x: COL_GAP * 2, y: ROW_GAP },
  { id: 'output', title: '输出素材', caption: '图片 · 提示词 · 版本', icon: 'download', x: COL_GAP * 3, y: ROW_GAP },
];

const links = [
  ['brief', 'whitebox'],
  ['references', 'whitebox'],
  ['references', 'scene'],
  ['whitebox', 'scene'],
  ['scene', 'approval'],
  ['approval', 'actor'],
  ['references', 'actor'],
  ['actor', 'review'],
  ['review', 'output'],
];

const ROLE_TEXT = {
  identity: '人物',
  costume: '服装',
  scene: '场景',
  composition: '构图',
  lighting: '布光',
};

const WorkflowNode = memo(function WorkflowNode({ data, selected }) {
  const shot = data.shot || {};
  const [scenePrompt, setScenePrompt] = useState(shot.scenePrompt || '');
  const [actorPrompt, setActorPrompt] = useState(shot.actorPrompt || '');
  const [aspect, setAspect] = useState(shot.aspect || '9:16');
  const [candIdx, setCandIdx] = useState(0);

  useEffect(() => {
    setScenePrompt(shot.scenePrompt || '');
    setActorPrompt(shot.actorPrompt || '');
    setAspect(shot.aspect || '9:16');
  }, [shot.id, shot.scenePrompt, shot.actorPrompt, shot.aspect]);

  const candidates = data.candidates || [];
  useEffect(() => { setCandIdx(0); }, [shot.id, candidates.length]);
  const activeCand = candidates[candIdx] || candidates[0] || null;
  const previewUrl = activeCand?.image || data.previewImage || null;

  const whiteBg = !shot.scenePrompt?.trim() && !shot.sceneAssetId;
  const sceneApproved = whiteBg || Boolean(shot.sceneAssetId && shot.approvedSceneVersion === shot.sceneVersion);
  const hasRunning = (shot.runs || []).some(r => r.kind === data.id && ['running', 'submitting', 'queued'].includes(r.status));

  return (
    <div
      data-workflow-stage={data.id}
      className={`flow-node flow-node-workbench ${selected ? 'flow-node-selected' : ''} ${data.tone || ''}`}
    >
      <Handle type="target" position={Position.Left} />
      <div className="node-top">
        <span className={`node-icon node-icon-${data.id}`}>
          <Icon name={data.icon} size={17} />
        </span>
        <div className="node-title-wrap">
          <div className="node-title">{data.title}</div>
          <div className="node-caption">{data.caption}</div>
        </div>
        <span className="node-number">{data.index}</span>
      </div>

      <div className="flow-node-body nodrag nopan" onClick={e => e.stopPropagation()}>
        {data.id === 'brief' && (
          <div className="flow-inline-form">
            <div className="flow-inline-row">
              <select aria-label="画幅" value={aspect} onChange={e => setAspect(e.target.value)} disabled={data.busy}>
                <option value="9:16">9:16 竖屏</option>
                <option value="16:9">16:9 横屏</option>
                <option value="1:1">1:1 方图</option>
              </select>
              <button
                type="button"
                className="button primary"
                disabled={data.busy}
                onClick={() => data.onSaveShot?.({ aspect, scenePrompt, actorPrompt })}
              >
                保存
              </button>
            </div>
            <textarea
              rows={2}
              aria-label="空景提示词"
              placeholder="空景提示词（留空则走白底人物）"
              value={scenePrompt}
              onChange={e => setScenePrompt(e.target.value)}
              disabled={data.busy}
            />
            <textarea
              rows={2}
              aria-label="人物提示词"
              placeholder="人物表演、服装与视线要求"
              value={actorPrompt}
              onChange={e => setActorPrompt(e.target.value)}
              disabled={data.busy}
            />
          </div>
        )}

        {data.id === 'references' && (
          <div className="flow-ref-strip">
            {(data.references || []).length > 0 ? (
              <div className="flow-ref-grid">
                {data.references.slice(0, 6).map(ref => (
                  <div className="flow-ref-thumb" key={`${ref.id}-${ref.usageRole}`}>
                    <img src={`/api/assets/${ref.id}/content`} alt={ref.name} />
                    <span className="flow-ref-role">{ROLE_TEXT[ref.usageRole] || ref.usageRole}</span>
                    {data.onUnlink && (
                      <button
                        type="button"
                        aria-label={`解绑 ${ref.name}`}
                        disabled={data.busy}
                        onClick={() => data.onUnlink(ref.id, ref.usageRole)}
                      >×</button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="flow-empty-hint">从左侧素材库拖入图片到此处，或点击节点去右侧绑定。</p>
            )}
          </div>
        )}

        {data.id === 'whitebox' && (
          <div className="flow-stage-box">
            {previewUrl && <img className="flow-stage-thumb" src={previewUrl} alt="白膜截帧" />}
            <p className="flow-stage-meta">
              {data.box
                ? `白膜 v${data.box.revision} · ${data.box.snapshot?.objects?.length || 0} 物体`
                : '尚未建立 3D 白膜（可选）'}
            </p>
            {data.onOpenWhitebox && (
              <button type="button" className="button secondary" disabled={data.busy} onClick={data.onOpenWhitebox}>
                {data.box ? '打开 3D 白膜调整' : '创建 3D 白膜'}
              </button>
            )}
          </div>
        )}

        {(data.id === 'scene' || data.id === 'actor') && (
          <div className="flow-stage-box">
            {previewUrl ? (
              <div className="flow-thumb-wrap">
                <img
                  className="flow-stage-thumb"
                  src={previewUrl}
                  alt={data.title}
                  onDoubleClick={() => data.onOpenCompare?.(data.id, candidates, activeCand?.assetId)}
                />
                {candidates.length > 1 && (
                  <div className="candidate-pill flow-cand-overlay">
                    <button type="button" onClick={() => setCandIdx(i => (i - 1 + candidates.length) % candidates.length)}>‹</button>
                    <span>{candIdx + 1}/{candidates.length}</span>
                    <button type="button" onClick={() => setCandIdx(i => (i + 1) % candidates.length)}>›</button>
                  </div>
                )}
              </div>
            ) : (
              <div className="flow-stage-placeholder">
                {hasRunning ? '生成任务执行中…' : '暂无候选图'}
              </div>
            )}
            <div className="flow-stage-actions">
              {activeCand && !activeCand.isCurrent && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={data.busy}
                  onClick={() => (data.id === 'scene' ? data.onSetScene?.(activeCand.assetId) : data.onSetActor?.(activeCand.assetId))}
                >
                  选用此版
                </button>
              )}
              {previewUrl && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => data.onOpenCompare?.(data.id, candidates, activeCand?.assetId)}
                >
                  对比
                </button>
              )}
              {data.onRun && (
                <>
                  <button
                    type="button"
                    className="button primary"
                    disabled={data.busy || (data.id === 'actor' && !sceneApproved)}
                    onClick={() => data.onRun(data.id, 1)}
                  >
                    生成 ×1
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={data.busy || (data.id === 'actor' && !sceneApproved)}
                    onClick={() => data.onRun(data.id, 3)}
                  >
                    ×3
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {(data.id === 'approval' || data.id === 'review') && (
          <div className="flow-stage-box">
            {previewUrl ? (
              <img
                className="flow-stage-thumb"
                src={previewUrl}
                alt={data.title}
                onDoubleClick={() => data.onOpenCompare?.(data.id === 'approval' ? 'scene' : 'actor', candidates, activeCand?.assetId)}
              />
            ) : (
              <div className="flow-stage-placeholder">等待上游候选生成</div>
            )}
            <div className="flow-stage-actions">
              {data.id === 'approval' && shot.sceneAssetId && shot.approvedSceneVersion !== shot.sceneVersion && (
                <button type="button" className="button primary" disabled={data.busy} onClick={() => data.onApproveScene?.()}>
                  ✓ 确认这版空景
                </button>
              )}
              {data.id === 'review' && shot.actorAssetId && shot.status !== 'completed' && (
                <button type="button" className="button primary" disabled={data.busy} onClick={() => data.onApproveActor?.()}>
                  ✓ 确认成图
                </button>
              )}
              {previewUrl && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => data.onOpenCompare?.(data.id === 'approval' ? 'scene' : 'actor', candidates, activeCand?.assetId)}
                >
                  放大检查
                </button>
              )}
            </div>
          </div>
        )}

        {data.id === 'output' && (
          <div className="flow-stage-box">
            <div className="flow-stage-actions">
              {(shot.sceneAssetId || shot.actorAssetId || data.box) && (
                <a className="button primary" href={`/api/shots/${shot.id}/export`}>
                  导出素材包
                </a>
              )}
              {data.onSwitchView && (
                <>
                  <button type="button" className="button secondary" onClick={() => data.onSwitchView('sequence')}>首尾帧</button>
                  <button type="button" className="button secondary" onClick={() => data.onSwitchView('wan3')}>Wan3.0</button>
                  <button type="button" className="button secondary" onClick={() => data.onSwitchView('video')}>ComfyUI</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="node-divider" />
      <div className="node-footer">
        <span className={`state-dot ${data.ready ? 'state-ok' : ''}`} />
        <span>{data.status}</span>
        <Icon name="chevron" size={14} />
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
});

const nodeTypes = { workstep: WorkflowNode };

function stageInfo(shot, box, references) {
  const approved = shot?.sceneAssetId && shot?.approvedSceneVersion === shot?.sceneVersion;
  const whiteBackground = shot && !shot.scenePrompt?.trim() && !shot.sceneAssetId;
  return {
    brief: [shot?.scenePrompt || shot?.actorPrompt ? '已填写' : '填写镜头要求', Boolean(shot?.scenePrompt || shot?.actorPrompt)],
    references: [`${references.length} 张已绑定`, references.length > 0],
    whitebox: [box ? `版本 ${box.revision} · 可调整` : '可选 · 创建白膜', Boolean(box)],
    scene: [whiteBackground ? '可跳过 · 白底模式' : shot?.sceneAssetId ? '已有空景候选' : '等待生成空景', Boolean(shot?.sceneAssetId || whiteBackground)],
    approval: [whiteBackground ? '无需确认空景' : approved ? '空景已确认' : '等待你的确认', Boolean(approved || whiteBackground)],
    actor: [shot?.actorAssetId ? '已有入景候选' : approved || whiteBackground ? '可以开始' : '等待空景确认', Boolean(shot?.actorAssetId)],
    review: [shot?.status === 'completed' ? '已确认成图' : '等待审核', shot?.status === 'completed'],
    output: [shot?.sceneAssetId || shot?.actorAssetId ? '可导出素材包' : '等待素材', Boolean(shot?.sceneAssetId || shot?.actorAssetId)],
  };
}

export default function FlowCanvas({
  shot,
  references = [],
  assets = [],
  box,
  stage,
  busy = false,
  onSelectStage,
  onSaveLayout,
  onDropAsset,
  onSaveShot,
  onUnlink,
  onOpenWhitebox,
  onSetScene,
  onSetActor,
  onApproveScene,
  onApproveActor,
  onRun,
  onSwitchView,
}) {
  const [nodes, setNodes] = useState([]);
  const [compareOpen, setCompareOpen] = useState({ open: false, kind: '', items: [], initialLeftId: '' });
  const containerRef = useRef(null), flowRef = useRef(null);

  useEffect(() => {
    let pending;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => flowRef.current?.fitView({ padding: 0.08 }));
    });
    observer.observe(containerRef.current);
    return () => { observer.disconnect(); cancelAnimationFrame(pending); };
  }, []);

  const catalogMap = useMemo(() => new Map(assets.map(a => [a.id, a])), [assets]);

  const buildCandidates = useCallback((kind, currentId) => {
    const seen = new Set();
    const list = [];
    const push = (id, label) => {
      if (!id || seen.has(id)) return;
      const a = catalogMap.get(id);
      if (!a) return;
      seen.add(id);
      list.push({ assetId: id, name: a.name, image: `/api/assets/${id}/content`, detail: `${a.width} × ${a.height}`, label, isCurrent: id === currentId });
    };
    if (currentId) push(currentId, kind === 'scene' ? '当前空景' : '当前人物');
    for (const run of [...(shot.runs || [])].filter(r => r.kind === kind && r.resultAssetId).reverse()) {
      push(run.resultAssetId, '生成候选');
    }
    return list;
  }, [catalogMap, shot.runs]);

  const sceneCandidates = useMemo(() => buildCandidates('scene', shot.sceneAssetId), [buildCandidates, shot.sceneAssetId]);
  const actorCandidates = useMemo(() => buildCandidates('actor', shot.actorAssetId), [buildCandidates, shot.actorAssetId]);

  const openCompare = useCallback((kind, items, initialLeftId) => {
    const list = items?.length ? items : (kind === 'scene' ? sceneCandidates : actorCandidates);
    setCompareOpen({ open: true, kind, items: list, initialLeftId: initialLeftId || list[0]?.assetId || '' });
  }, [sceneCandidates, actorCandidates]);

  useEffect(() => {
    const statuses = stageInfo(shot, box, references);
    const whiteboxThumb = assets.find(a => a.provenance?.source === 'blender-whitebox' && a.provenance?.shotId === shot.id);
    const sceneThumb = shot.sceneAssetId ? `/api/assets/${shot.sceneAssetId}/content` : null;
    const actorThumb = shot.actorAssetId ? `/api/assets/${shot.actorAssetId}/content` : null;

    setNodes(
      definitions.map((item, index) => {
        const previewImage =
          item.id === 'whitebox' && whiteboxThumb ? `/api/assets/${whiteboxThumb.id}/content`
            : (item.id === 'scene' || item.id === 'approval') ? sceneThumb
              : (item.id === 'actor' || item.id === 'review') ? actorThumb
                : null;
        const candidates =
          (item.id === 'scene' || item.id === 'approval') ? sceneCandidates
            : (item.id === 'actor' || item.id === 'review') ? actorCandidates
              : [];

        return {
          id: item.id,
          type: 'workstep',
          position: shot.nodeLayout?.[item.id] || { x: item.x, y: item.y },
          selected: stage === item.id,
          data: {
            ...item,
            index: String(index + 1).padStart(2, '0'),
            status: statuses[item.id][0],
            ready: statuses[item.id][1],
            shot,
            box,
            references,
            busy,
            previewImage,
            candidates,
            onSaveShot,
            onUnlink,
            onOpenWhitebox,
            onSetScene,
            onSetActor,
            onApproveScene,
            onApproveActor,
            onRun,
            onSwitchView,
            onOpenCompare: openCompare,
          },
          draggable: true,
        };
      }),
    );
  }, [
    shot,
    references,
    assets,
    box,
    stage,
    busy,
    sceneCandidates,
    actorCandidates,
    onSaveShot,
    onUnlink,
    onOpenWhitebox,
    onSetScene,
    onSetActor,
    onApproveScene,
    onApproveActor,
    onRun,
    onSwitchView,
    openCompare,
  ]);

  const edges = useMemo(
    () =>
      links.map(([source, target]) => ({
        id: `${source}-${target}`,
        source,
        target,
        type: 'smoothstep',
        animated: false,
        className: 'flow-edge',
      })),
    [],
  );

  const onNodesChange = useCallback(
    (changes) => setNodes((current) => applyNodeChanges(changes, current)),
    [],
  );

  const onNodeDragStop = useCallback(
    (_event, node) => {
      const positions = Object.fromEntries(
        nodes.map((item) => [
          item.id,
          item.id === node.id ? node.position : item.position,
        ]),
      );
      onSaveLayout(positions);
    },
    [nodes, onSaveLayout],
  );

  const alignSkeletonLayout = useCallback(() => {
    const positions = Object.fromEntries(definitions.map(item => [item.id, { x: item.x, y: item.y }]));
    setNodes(current => current.map(n => ({ ...n, position: positions[n.id] || n.position })));
    onSaveLayout(positions);
    requestAnimationFrame(() => flowRef.current?.fitView({ padding: 0.08, duration: 200 }));
  }, [onSaveLayout]);

  const onDrop = useCallback(
    (event) => {
      event.preventDefault();
      const assetId = event.dataTransfer.getData('application/x-tunseng-asset');
      if (assetId) {
        const stageId = event.target.closest('[data-workflow-stage]')?.dataset.workflowStage;
        onDropAsset(assetId, stageId);
      }
    },
    [onDropAsset],
  );

  return (
    <div
      className="flow-canvas"
      ref={containerRef}
      onDrop={onDrop}
      onDragOver={(event) => event.preventDefault()}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_event, node) => onSelectStage(node.id)}
        onNodeDragStop={onNodeDragStop}
        nodesConnectable={false}
        fitView
        fitViewOptions={{ padding: 0.08 }}
        onInit={(instance) => { flowRef.current = instance; }}
        minZoom={0.25}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#3b4148" />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          zoomable
          pannable
          className="canvas-minimap"
          nodeColor={n => (n.data?.ready ? '#a9c896' : '#3f4549')}
        />
        <Panel position="top-right" className="flow-toolbar">
          <button type="button" className="button secondary" onClick={alignSkeletonLayout}>
            自动对齐布局
          </button>
          <button type="button" className="button secondary" onClick={() => flowRef.current?.fitView({ padding: 0.08, duration: 200 })}>
            适应画布
          </button>
        </Panel>
      </ReactFlow>
      <div className="canvas-caption">
        <span className="caption-index">01</span>
        <span>流程画布</span>
        <span className="caption-rule" />
        <span>节点内直接改词 / 跑图 / 审批 · 拖动节点调整布局</span>
      </div>

      <CompareModal
        open={compareOpen.open}
        title={`${shot.title || '镜头'} · 画面对比`}
        items={compareOpen.items}
        initialLeftId={compareOpen.initialLeftId}
        kind={compareOpen.kind}
        canApproveScene={compareOpen.kind === 'scene' && Boolean(shot.sceneAssetId && shot.approvedSceneVersion !== shot.sceneVersion)}
        canApproveActor={compareOpen.kind === 'actor' && Boolean(shot.actorAssetId && shot.status !== 'completed')}
        busy={busy}
        onSetScene={async (assetId) => { await onSetScene?.(assetId); setCompareOpen(p => ({ ...p, open: false })); }}
        onSetActor={async (assetId) => { await onSetActor?.(assetId); setCompareOpen(p => ({ ...p, open: false })); }}
        onApproveScene={async () => { await onApproveScene?.(); setCompareOpen(p => ({ ...p, open: false })); }}
        onApproveActor={async () => { await onApproveActor?.(); setCompareOpen(p => ({ ...p, open: false })); }}
        onClose={() => setCompareOpen(p => ({ ...p, open: false }))}
      />
    </div>
  );
}
