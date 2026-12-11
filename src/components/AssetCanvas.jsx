import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Handle,
  MiniMap,
  NodeToolbar,
  Panel,
  Position,
  ReactFlow,
  SelectionMode,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  useUpdateNodeInternals,
  useViewport,
} from '@xyflow/react';
import { api } from '../api.mjs';
import { computeAutoLayout } from '../canvas-layout.mjs';
import { buildProjectGraph } from '../project-graph.mjs';
import { mergeCanvasSnapshot } from '../project-state.mjs';
import CompareModal from './CompareModal.jsx';
import Icon from './Icon.jsx';

const PORT_DEFS = [
  { id: 'target:identity', role: 'identity', label: '人物', cls: 'handle-identity' },
  { id: 'target:costume', role: 'costume', label: '服装', cls: 'handle-costume' },
  { id: 'target:scene', role: 'scene', label: '场景', cls: 'handle-scene' },
  { id: 'target:composition', role: 'composition', label: '构图', cls: 'handle-composition' },
  { id: 'target:set-scene', role: 'set-scene', label: '设空景', cls: 'handle-set-scene' },
];

const REFERENCE_ROLES = [
  ...PORT_DEFS.filter(port => port.role !== 'set-scene'),
  { role: 'lighting', label: '布光' },
];

const FREE_SOURCE = 'source:free';
const FREE_TARGET = 'target:free';

function FreeLinkHandles() {
  return (
    <>
      <Handle id={FREE_TARGET} type="target" position={Position.Bottom} isConnectableStart={false}
        className="tap-free-handle tap-free-target" title="自由连线接入点" />
      <Handle id={FREE_SOURCE} type="source" position={Position.Right} isConnectableEnd={false}
        className="tap-free-handle tap-free-source" title="拖到任意卡片，自由连线" />
    </>
  );
}

function sanitizeLayoutPositions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const keys = Object.keys(raw);
  // Discard legacy v1 shotGroup relative layouts (`shot:{id}` without stage suffix)
  if (keys.some(k => /^shot:[^:]+$/.test(k))) return {};
  return raw;
}

const VisualAssetNode = memo(function VisualAssetNode({ id, data, selected }) {
  const [previewError, setPreviewError] = useState(false);
  const [candIdx, setCandIdx] = useState(0);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchRole, setBatchRole] = useState(data.role && ['identity', 'costume', 'scene', 'composition', 'lighting'].includes(data.role) ? data.role : 'identity');
  const [batchTargetIds, setBatchTargetIds] = useState([]);

  const candidates = data.candidates || [];
  useEffect(() => { setCandIdx(0); }, [data.assetId, candidates.length]);

  const activeCand = candidates.length > 0 ? (candidates[candIdx] || candidates[0]) : null;
  const displayImage = activeCand?.image || data.image;
  const displayName = activeCand?.name || data.name;
  const displayDetail = activeCand?.detail || data.detail;
  const referenceAssetId = activeCand?.assetId || data.assetId;
  const sourceHandle = referenceAssetId === data.assetId ? 'source:asset' : `source:asset:${referenceAssetId}`;
  const canLinkReference = data.referenceAssetIds.has(referenceAssetId);
  const updateNodeInternals = useUpdateNodeInternals();
  const previousSourceHandle = useRef(sourceHandle);

  useEffect(() => setPreviewError(false), [displayImage]);
  useEffect(() => { if (!selected) setBatchOpen(false); }, [selected]);
  useEffect(() => {
    if (previousSourceHandle.current === sourceHandle) return;
    previousSourceHandle.current = sourceHandle;
    updateNodeInternals(id);
  }, [id, sourceHandle, updateNodeInternals]);

  const canApproveScene = data.stage === 'approval' || (data.candidateKind === 'scene' && data.state === 'waiting');
  const canApproveActor = (data.stage === 'review' && data.state === 'waiting') || (data.candidateKind === 'actor' && data.state === 'waiting');

  const openCompare = (event) => {
    event?.stopPropagation();
    data.onOpenCompare?.({
      shotId: data.shotId,
      title: `${data.shotCode ? `${data.shotCode} · ` : ''}${data.title} · 对比`,
      kind: data.candidateKind || '',
      items: candidates.length
        ? candidates
        : [{ assetId: activeCand?.assetId || data.assetId, name: displayName, image: displayImage, detail: displayDetail, isCurrent: true }],
      initialLeftId: activeCand?.assetId || data.assetId,
    });
  };

  return (
    <article
      className={`tap-node tap-visual-card tap-state-${data.state} ${data.shared ? 'tap-shared-card' : ''} ${data.archived ? 'tap-archived' : ''} ${selected ? 'selected' : ''} ${data.dimmed ? 'canvas-node-dimmed' : ''}`}
      data-role={data.role || 'reference'}
    >
      <NodeToolbar isVisible={selected} position={Position.Top} offset={10} className="tap-node-toolbar nodrag nopan">
        {canLinkReference && data.availableShots.length > 0 && (
          <button type="button" disabled={data.busy} onClick={e => {
            e.stopPropagation();
            data.onOpenLink(referenceAssetId, displayName);
          }}>
            连到镜头
          </button>
        )}
        {data.archived && (
          <button type="button" disabled={data.busy} onClick={e => {
            e.stopPropagation();
            data.onOpenTrash();
          }}>
            查看回收站
          </button>
        )}
        {displayImage && (candidates.length > 0 || data.assetId) && data.onOpenCompare && (
          <button type="button" onClick={openCompare}>对比</button>
        )}
        {displayImage && (
          <a href={displayImage} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>原图</a>
        )}
        {data.chatUrl && (
          <a href={data.chatUrl} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>原对话</a>
        )}
        {activeCand && !activeCand.isCurrent && data.shotId && data.candidateKind === 'scene' && data.onSetSceneForShot && (
          <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onSetSceneForShot(data.shotId, activeCand.assetId); }}>
            选用此版
          </button>
        )}
        {activeCand && !activeCand.isCurrent && data.shotId && data.candidateKind === 'actor' && data.onSetActorForShot && (
          <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onSetActorForShot(data.shotId, activeCand.assetId); }}>
            选用此版
          </button>
        )}
        {canApproveScene && data.shotId && data.onApproveSceneForShot && (
          <button type="button" className="tap-toolbar-approve" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onApproveSceneForShot(data.shotId); }}>
            ✓ 确认空景
          </button>
        )}
        {canApproveActor && data.shotId && data.onApproveActorForShot && (
          <button type="button" className="tap-toolbar-approve" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onApproveActorForShot(data.shotId); }}>
            ✓ 确认成图
          </button>
        )}
        {data.shared && data.availableShots?.length > 0 && data.onBatchLink && (
          <button
            type="button"
            disabled={data.busy}
            onClick={e => {
              e.stopPropagation();
              setBatchTargetIds(data.availableShots.map(s => s.id));
              setBatchOpen(v => !v);
            }}
          >
            批量绑定
          </button>
        )}
        {data.shotId && data.candidateKind === 'actor' && (
          <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ ...data, view: 'wan3' }); }}>
            生视频
          </button>
        )}
        {data.shotId && (
          <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate(data); }}>
            详情
          </button>
        )}
      </NodeToolbar>

      {!data.shared && <Handle type="target" position={Position.Left} className="tap-handle" isConnectable={false} />}

      {displayImage && !previewError ? (
        <div className="tap-card-media" onDoubleClick={openCompare} title="双击大图对比">
          <img
            src={displayImage}
            alt={data.title}
            loading="lazy"
            draggable={false}
            onError={() => setPreviewError(true)}
          />
          <div className="tap-card-top-badges">
            <span className={`tap-chip tap-role-${data.role || 'default'}`}>
              {data.shared ? (data.roleLabel || '素材') : data.title}
            </span>
            {data.shared && data.usageCount > 0 && (
              <span className="tap-chip tap-usage-chip">×{data.usageCount}</span>
            )}
            {candidates.length > 1 && (
              <span className="candidate-pill nodrag nopan" onClick={e => e.stopPropagation()}>
                <button type="button" aria-label="上一个候选" onClick={() => setCandIdx(i => (i - 1 + candidates.length) % candidates.length)}>‹</button>
                <span>{candIdx + 1}/{candidates.length}</span>
                <button type="button" aria-label="下一个候选" onClick={() => setCandIdx(i => (i + 1) % candidates.length)}>›</button>
              </span>
            )}
          </div>
          <span className={`tap-status-dot tap-dot-${data.state}`} title={data.status} />
        </div>
      ) : (
        <div className="tap-card-placeholder">
          <div className="tap-card-placeholder-head">
            <Icon name={data.icon || 'image'} size={15} />
            <strong>{data.title}</strong>
            <span className={`tap-status-dot tap-dot-${data.state}`} />
          </div>
          <p className="tap-card-placeholder-desc">
            {previewError ? '预览加载失败' : (data.detail || data.status || '等待生成')}
          </p>
        </div>
      )}

      <footer className="tap-card-foot">
        <span className="tap-card-name" title={displayName || data.status}>
          {displayName || data.status}
        </span>
        <span className="tap-card-meta">
          {data.note || data.status}
        </span>
      </footer>

      {batchOpen && data.shared && (
        <div className="asset-batch-popover tap-popover nodrag nopan" onClick={e => e.stopPropagation()}>
          <div className="asset-batch-row">
            <label>绑定用途</label>
            <select value={batchRole} onChange={e => setBatchRole(e.target.value)}>
              <option value="identity">人物</option>
              <option value="costume">服装</option>
              <option value="scene">场景</option>
              <option value="composition">构图</option>
              <option value="lighting">布光</option>
            </select>
          </div>
          <div className="asset-batch-shots">
            {(data.availableShots || []).map(s => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={batchTargetIds.includes(s.id)}
                  onChange={e => setBatchTargetIds(prev => (e.target.checked ? [...prev, s.id] : prev.filter(id => id !== s.id)))}
                />
                <span>{s.title}</span>
              </label>
            ))}
          </div>
          <div className="asset-batch-foot">
            <button type="button" onClick={() => setBatchOpen(false)}>取消</button>
            <button
              type="button"
              className="tap-toolbar-approve"
              disabled={data.busy || !batchTargetIds.length}
              onClick={async () => {
                await data.onBatchLink(data.assetId, batchTargetIds, batchRole);
                setBatchOpen(false);
              }}
            >
              绑定 ({batchTargetIds.length})
            </button>
          </div>
        </div>
      )}

      <Handle
        id={sourceHandle}
        type="source"
        position={Position.Right}
        className={canLinkReference ? `tap-reference-source${data.shared ? ' handle-shared-source' : ''}` : 'tap-handle tap-reference-unavailable'}
        isConnectable={canLinkReference && !data.busy}
        isConnectableEnd={false}
        title={canLinkReference ? '拖线连接到镜头卡片绑定参考' : undefined}
      />
      <FreeLinkHandles />
    </article>
  );
});

const ShotPromptNode = memo(function ShotPromptNode({ data, selected }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const bindButton = useRef(null);
  const meta = data.shotMeta || {};
  const [draftTitle, setDraftTitle] = useState(meta.title || data.title || '');
  const [draftAspect, setDraftAspect] = useState(meta.aspect || '9:16');
  const [draftScene, setDraftScene] = useState(meta.scenePrompt || '');
  const [draftActor, setDraftActor] = useState(meta.actorPrompt || '');

  useEffect(() => {
    if (!drawerOpen) {
      setDraftTitle(meta.title || data.title || '');
      setDraftAspect(meta.aspect || '9:16');
      setDraftScene(meta.scenePrompt || '');
      setDraftActor(meta.actorPrompt || '');
    }
  }, [drawerOpen, meta.title, meta.aspect, meta.scenePrompt, meta.actorPrompt, data.title]);

  useEffect(() => {
    if (!selected) {
      setDrawerOpen(false);
      setBindOpen(false);
    }
  }, [selected]);

  const whiteBg = !meta.scenePrompt?.trim() && !meta.sceneAssetId;
  const sceneApproved = whiteBg || (meta.sceneAssetId && meta.approvedSceneVersion === meta.sceneVersion);
  const promptPreview = [meta.scenePrompt, meta.actorPrompt].filter(Boolean).join(' · ') || '点击改词或打开右侧抽屉填写镜头描述…';
  const references = data.references;

  return (
    <section
      className={`tap-node tap-prompt-card tap-state-${data.state} ${data.collapsed ? 'tap-prompt-collapsed' : ''} ${selected ? 'selected' : ''} ${data.dimmed ? 'canvas-node-dimmed' : ''}`}
      data-shot-id={data.shotId}
      aria-label={`镜头 ${data.title}`}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('application/x-tunseng-asset')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'link';
        }
      }}
      onDrop={e => {
        const assetId = e.dataTransfer.getData('application/x-tunseng-asset');
        if (assetId) {
          e.preventDefault();
          e.stopPropagation();
          data.onDropAssetToShot?.(data.shotId, assetId);
        }
      }}
    >
      <NodeToolbar isVisible={selected} position={Position.Top} offset={10} className="tap-node-toolbar nodrag nopan">
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); setBindOpen(false); setDrawerOpen(v => !v); }}>
          改词
        </button>
        <button
          ref={bindButton}
          type="button"
          aria-expanded={bindOpen}
          disabled={data.busy || (!references.length && !data.sharedAssets.length)}
          onClick={e => { e.stopPropagation(); setDrawerOpen(false); setBindOpen(v => !v); }}
        >
          参考连线
        </button>
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ shotId: data.shotId, view: 'whitebox', stage: 'whitebox' }); }}>
          白膜
        </button>
        {data.onRunShot && (
          <>
            <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onRunShot(data.shotId, 'scene', 1); }}>
              生空景
            </button>
            <button
              type="button"
              disabled={data.busy || !sceneApproved}
              title={sceneApproved ? '生成人物入景' : '需先确认当前版本空景'}
              onClick={e => { e.stopPropagation(); data.onRunShot(data.shotId, 'actor', 1); }}
            >
              生人物
            </button>
          </>
        )}
        {data.onDuplicateShot && (
          <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onDuplicateShot(data.shotId); }}>
            复制
          </button>
        )}
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.onToggleCollapse?.(data.shotId); }}>
          {data.collapsed ? '展开' : '折叠'}
        </button>
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ shotId: data.shotId, view: 'inspector', stage: 'brief' }); }}>
          详情
        </button>
        <button type="button" className="tap-toolbar-danger" disabled={data.busy} onClick={e => { e.stopPropagation(); data.deleteShot?.(data.shotId); }}>
          删除
        </button>
        {bindOpen && (
          <div
            className="tap-bind-popover nowheel"
            role="group"
            aria-label="管理参考连线"
            onClick={e => e.stopPropagation()}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setBindOpen(false);
                bindButton.current?.focus();
              }
            }}
          >
            <div role="group" aria-label="当前绑定">
              <div className="tap-bind-heading">当前绑定</div>
              {references.length ? references.map(ref => {
                const name = ref.name || ref.id;
                const role = ref.usageRole || 'reference';
                const label = REFERENCE_ROLES.find(item => item.role === role)?.label || '参考图';
                return (
                  <div key={`${ref.id}:${role}`} className="tap-bind-row tap-bound-row">
                    <span title={name}>{name} · {label}</span>
                    <button
                      type="button"
                      aria-label={`解除 ${name} 的${label}绑定`}
                      disabled={data.busy}
                      onClick={() => {
                        data.onUnbindReference(data.shotId, ref.id, role);
                        bindButton.current?.focus();
                      }}
                    >
                      解除
                    </button>
                  </div>
                );
              }) : <div className="tap-bind-row">暂无参考绑定</div>}
            </div>
            {data.sharedAssets.length > 0 && (
              <div role="group" aria-label="添加参考">
                <div className="tap-bind-heading">添加参考</div>
                {data.sharedAssets.map(asset => (
                  <div key={asset.assetId} className="tap-bind-row" role="group" aria-label={asset.name}>
                    <span title={asset.name}>{asset.name}</span>
                    <div className="tap-bind-roles">
                      {REFERENCE_ROLES.map(({ role, label }) => (
                        <button
                          key={role}
                          type="button"
                          disabled={data.busy || references.some(ref => ref.id === asset.assetId && ref.usageRole === role)}
                          onClick={() => {
                            data.onBindReference(data.shotId, asset.assetId, role);
                            setBindOpen(false);
                            bindButton.current?.focus();
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </NodeToolbar>

      <div className="tap-port-rail" aria-label="参考拖线输入端口">
        {PORT_DEFS.map(port => (
          <div key={port.id} className="tap-port-slot">
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              className={`shot-target-handle ${port.cls}`}
              isConnectable={!data.busy}
              isConnectableStart={false}
              title={`拖线绑定为「${port.label}」`}
            />
            <span className="tap-port-tip">{port.label}</span>
          </div>
        ))}
      </div>

      <header className="tap-prompt-head">
        <span className="tap-shot-code">{data.shotCode}</span>
        <strong title={data.title}>{data.title}</strong>
        <span className="tap-aspect-tag">{data.aspect}</span>
        <span className={`tap-status-dot tap-dot-${data.state}`} title={data.status} />
      </header>

      {!data.collapsed && (
        <>
          <p className="tap-prompt-body" title={promptPreview}>{promptPreview}</p>
          <footer className="tap-prompt-foot">
            <span className="tap-meta-pill">{data.status}</span>
            {data.hasWhitebox && <span className="tap-meta-pill accent">白膜 v{data.whiteboxRevision}</span>}
            {data.referenceCount > 0 && <span className="tap-meta-pill">参考 {data.referenceCount}</span>}
          </footer>
        </>
      )}

      {drawerOpen && (
        <div className="shot-inline-drawer tap-popover nodrag nopan" onClick={e => e.stopPropagation()}>
          <div className="shot-inline-row">
            <label>
              <span>镜头名称</span>
              <input value={draftTitle} onChange={e => setDraftTitle(e.target.value)} disabled={data.busy} />
            </label>
            <label className="shot-inline-aspect">
              <span>画幅</span>
              <select value={draftAspect} onChange={e => setDraftAspect(e.target.value)} disabled={data.busy}>
                <option value="9:16">9:16</option>
                <option value="16:9">16:9</option>
                <option value="1:1">1:1</option>
              </select>
            </label>
          </div>
          <label>
            <span>空景提示词</span>
            <textarea rows={2} value={draftScene} onChange={e => setDraftScene(e.target.value)} disabled={data.busy} placeholder="填写环境、机位、光影要求…" />
          </label>
          <label>
            <span>人物提示词</span>
            <textarea rows={2} value={draftActor} onChange={e => setDraftActor(e.target.value)} disabled={data.busy} placeholder="填写人物动作、表情、视线…" />
          </label>
          <div className="shot-inline-foot">
            <button type="button" onClick={() => setDrawerOpen(false)}>取消</button>
            <button
              type="button"
              className="tap-toolbar-approve"
              disabled={data.busy || !draftTitle.trim()}
              onClick={async () => {
                await data.onUpdateShot?.(data.shotId, {
                  title: draftTitle.trim(),
                  aspect: draftAspect,
                  scenePrompt: draftScene,
                  actorPrompt: draftActor,
                });
                setDrawerOpen(false);
              }}
            >
              保存设置
            </button>
          </div>
        </div>
      )}

      <Handle type="source" position={Position.Right} className="tap-handle" isConnectable={false} />
      <FreeLinkHandles />
    </section>
  );
});

const VisualVideoNode = memo(function VisualVideoNode({ data, selected }) {
  const [videoIdx, setVideoIdx] = useState(0);
  const videoCandidates = data.videoCandidates || [];
  useEffect(() => { setVideoIdx(0); }, [data.video, videoCandidates.length]);

  const activeVideo = videoCandidates.length > 0 ? (videoCandidates[videoIdx] || videoCandidates[0]) : null;
  const displayVideo = activeVideo?.video || data.video;
  const displayStatus = activeVideo?.status || data.status;

  return (
    <article
      className={`tap-node tap-video-card tap-state-${data.state} ${selected ? 'selected' : ''} ${data.dimmed ? 'canvas-node-dimmed' : ''}`}
    >
      <NodeToolbar isVisible={selected} position={Position.Top} offset={10} className="tap-node-toolbar nodrag nopan">
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ ...data, view: 'wan3' }); }}>
          打开 Wan3.0
        </button>
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ ...data, view: 'video' }); }}>
          视频接口
        </button>
        <button type="button" disabled={data.busy} onClick={e => { e.stopPropagation(); data.navigate({ ...data, view: 'inspector' }); }}>
          详情
        </button>
      </NodeToolbar>

      <Handle type="target" position={Position.Left} className="tap-handle tap-handle-video" isConnectable={false} />

      <header className="tap-video-head">
        <span className="tap-video-model">{data.modelTag || 'Video'}</span>
        <strong>{data.title}</strong>
        {videoCandidates.length > 1 && (
          <span className="candidate-pill nodrag nopan" onClick={e => e.stopPropagation()}>
            <button type="button" aria-label="上一个视频版本" onClick={() => setVideoIdx(i => (i - 1 + videoCandidates.length) % videoCandidates.length)}>‹</button>
            <span>{videoIdx + 1}/{videoCandidates.length}</span>
            <button type="button" aria-label="下一个视频版本" onClick={() => setVideoIdx(i => (i + 1) % videoCandidates.length)}>›</button>
          </span>
        )}
        <span className={`tap-status-dot tap-dot-${data.state}`} />
      </header>

      {displayVideo ? (
        <div className="tap-video-stage">
          <video className="nodrag nopan" src={displayVideo} controls preload="none" aria-label={data.title} />
        </div>
      ) : (
        <div className="tap-video-empty">
          <span className="tap-video-play-ring">
            <Icon name="play" size={16} />
          </span>
          <span>{displayStatus}</span>
        </div>
      )}

      <footer className="tap-card-foot">
        <span className="tap-card-name">{displayStatus}</span>
        {data.shotCode && <span className="tap-card-meta">{data.shotCode}</span>}
      </footer>

      <Handle type="source" position={Position.Right} className="tap-handle tap-handle-video" isConnectable={false} />
      <FreeLinkHandles />
    </article>
  );
});

const nodeTypes = {
  visualAsset: VisualAssetNode,
  shotPrompt: ShotPromptNode,
  visualVideo: VisualVideoNode,
};

function CanvasInitialViewport({ onReady }) {
  const instance = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const framed = useRef(false);

  useEffect(() => {
    if (framed.current || !instance.viewportInitialized || !nodesInitialized) return;
    framed.current = true;
    onReady(instance, 0);
  }, [instance, nodesInitialized, onReady]);

  return null;
}

function CanvasBottomBar({
  interactionMode,
  onChangeInteractionMode,
  onAutoLayout,
  onFitAll,
  selectedShotId,
  onLocateShot,
  collapsedCount,
  onToggleCollapseAll,
  collapseHistory,
  onToggleCollapseHistory,
  showMiniMap,
  onToggleMiniMap,
}) {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut } = useReactFlow();
  const zoomPct = Math.max(1, Math.round(zoom * 100));

  return (
    <div className="tap-bottom-bar" role="toolbar" aria-label="画布底栏控制">
      <button
        type="button"
        className={`tap-bar-btn ${interactionMode === 'pan' ? 'active' : ''}`}
        title="拖曳画布模式"
        aria-label="拖曳画布"
        onClick={() => onChangeInteractionMode('pan')}
      >
        <Icon name="hand" size={14} />
      </button>
      <button
        type="button"
        className={`tap-bar-btn ${interactionMode === 'select' ? 'active' : ''}`}
        title="框选多节点模式"
        aria-label="框选节点"
        onClick={() => onChangeInteractionMode('select')}
      >
        <Icon name="select" size={14} />
      </button>

      <span className="tap-bar-sep" />

      <button type="button" className="tap-bar-btn" onClick={onAutoLayout} title="按镜头分区自动排布">
        <Icon name="layout" size={14} />
        <span>自动排版</span>
      </button>
      <button type="button" className="tap-bar-btn" onClick={onFitAll} title="适应全图视野">
        <span>适应画布</span>
      </button>
      {selectedShotId && (
        <button type="button" className="tap-bar-btn" onClick={onLocateShot} title="定位当前选中镜头">
          <span>定位当前镜头</span>
        </button>
      )}
      {collapsedCount > 0 && (
        <button type="button" className="tap-bar-btn active" onClick={onToggleCollapseAll} title="展开所有已折叠的镜头列">
          <span>展开全部 ({collapsedCount})</span>
        </button>
      )}

      <span className="tap-bar-sep" />

      <button
        type="button"
        className={`tap-bar-btn ${collapseHistory ? 'active' : ''}`}
        aria-pressed={collapseHistory}
        onClick={onToggleCollapseHistory}
        title="将同镜头的历史候选折叠进卡片翻页器"
      >
        <span>精简候选栈</span>
      </button>
      <button
        type="button"
        className={`tap-bar-btn ${showMiniMap ? 'active' : ''}`}
        aria-pressed={showMiniMap}
        onClick={onToggleMiniMap}
        title="显示或隐藏左下角小地图"
      >
        <span>小地图</span>
      </button>

      <span className="tap-bar-sep" />

      <div className="tap-zoom-group" aria-label="缩放控制">
        <button type="button" className="tap-bar-btn compact" aria-label="缩小画布" onClick={() => zoomOut({ duration: 150 })}>−</button>
        <span className="tap-zoom-readout">{zoomPct}%</span>
        <button type="button" className="tap-bar-btn compact" aria-label="放大画布" onClick={() => zoomIn({ duration: 150 })}>+</button>
      </div>
    </div>
  );
}

export default function AssetCanvas({
  project,
  projects,
  onSwitchProject,
  layoutState,
  selectedShotId,
  focusRequest,
  capabilities,
  revision,
  onNavigate,
  onDeleteShot,
  onSelectAsset,
  onOpenTrash,
  onAssets,
  onCreateShot,
  onUpdateShot,
  onDuplicateShot,
  onLinkAssetForShot,
  onUnlinkAssetForShot,
  onBatchLinkAsset,
  onSetSceneForShot,
  onSetActorForShot,
  onApproveSceneForShot,
  onApproveActorForShot,
  onRunShot,
  onSaveCanvasPrefs,
  onPaneDismiss,
  onError,
  busy,
}) {
  const [remote, setRemote] = useState({ project, assets: [], shots: [] });
  const [readError, setReadError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [nodes, setNodes] = useState([]);
  const [layoutStatus, setLayoutStatus] = useState(layoutState.status);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState(project?.canvasPrefs?.statusFilter || 'all');
  const [collapseHistory, setCollapseHistory] = useState(Boolean(project?.canvasPrefs?.collapseHistory));
  const [showMiniMap, setShowMiniMap] = useState(project?.canvasPrefs?.showMiniMap ?? true);
  const [collapsedShots, setCollapsedShots] = useState(() => new Set(project?.canvasPrefs?.collapsedShots || []));
  const [interactionMode, setInteractionMode] = useState('pan');
  const [colorMode, setColorMode] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [freeConnecting, setFreeConnecting] = useState(false);
  const [focusedNodeId, setFocusedNodeId] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [selectedEdge, setSelectedEdge] = useState(null);
  const [linkSource, setLinkSource] = useState(null);
  const [compareState, setCompareState] = useState({ open: false, shotId: '', title: '', kind: '', items: [], initialLeftId: '' });

  const flow = useRef(null);
  const linkQueue = useRef(Promise.resolve());
  const linkRevision = useRef(0);
  const alive = useRef(true);
  const handlersRef = useRef({});

  useEffect(() => {
    setCollapseHistory(Boolean(project?.canvasPrefs?.collapseHistory));
    setShowMiniMap(project?.canvasPrefs?.showMiniMap ?? true);
    setStatusFilter(project?.canvasPrefs?.statusFilter || 'all');
    setCollapsedShots(new Set(project?.canvasPrefs?.collapsedShots || []));
    setFocusedNodeId(null);
    setSelectedEdge(null);
  }, [project?.id]);

  useEffect(() => {
    alive.current = true;
    layoutState.queue.then(() => { if (alive.current) setLayoutStatus(layoutState.status); });
    return () => { alive.current = false; };
  }, [layoutState]);

  useEffect(() => {
    let current = true;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      const revisionAtRead = linkRevision.current;
      try {
        const next = await api.projectCanvas(project.id);
        if (!current) return;
        const cleanRemoteLayout = sanitizeLayoutPositions(next.project.layout);
        const cleanLocalLayout = sanitizeLayoutPositions(layoutState.positions);
        layoutState.positions = { ...cleanRemoteLayout, ...cleanLocalLayout };
        onAssets?.(next.assets);
        setRemote(previous => {
          const merged = mergeCanvasSnapshot(previous, next);
          if (revisionAtRead !== linkRevision.current) {
            merged.project = { ...merged.project, canvasPrefs: {
              ...merged.project.canvasPrefs, manualLinks: previous.project.canvasPrefs?.manualLinks,
            } };
          }
          return JSON.stringify(previous) === JSON.stringify(merged) ? previous : merged;
        });
        setReadError('');
      } catch (error) {
        if (current) setReadError(error.message);
      } finally {
        if (current) setLoaded(true);
        reading = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 8000);
    return () => { current = false; clearInterval(timer); };
  }, [project.id, layoutState, revision, onAssets]);

  const changeFreeLink = useCallback((source, target, linked) => {
    linkQueue.current = linkQueue.current.then(async () => {
      try {
        const manualLinks = await api.setProjectCanvasLink(project.id, { source, target, linked });
        linkRevision.current += 1;
        setRemote(previous => ({ ...previous, project: {
          ...previous.project, canvasPrefs: { ...previous.project.canvasPrefs, manualLinks },
        } }));
      } catch (error) {
        if (alive.current) onError?.(error);
      }
    });
  }, [onError, project.id]);

  const graph = useMemo(
    () => buildProjectGraph(remote, { collapseHistory, collapsedShots: [...collapsedShots] }),
    [remote, collapseHistory, collapsedShots],
  );

  const availableShots = useMemo(
    () => (remote.shots || []).filter(s => !s.deletedAt).map((s, index) => ({
      id: s.id,
      title: s.title || s.name || s.id,
      code: `S${String(index + 1).padStart(2, '0')}`,
    })),
    [remote.shots],
  );
  const sharedAssets = useMemo(
    () => graph.nodes.filter(n => n.data?.shared && !n.data.archived).map(n => n.data),
    [graph.nodes],
  );
  const referenceAssetIds = useMemo(
    () => new Set(remote.assets.filter(asset => !asset.deletedAt && asset.mime?.startsWith('image/')).map(asset => asset.id)),
    [remote.assets],
  );

  const navigate = useCallback(
    data => onNavigate({ shotId: data.shotId, view: data.view, stage: data.stage, assetId: data.assetId }),
    [onNavigate],
  );

  const persistPrefs = useCallback(
    (patch) => { onSaveCanvasPrefs?.(project.id, patch); },
    [onSaveCanvasPrefs, project.id],
  );

  const toggleCollapseHistory = useCallback(() => {
    setCollapseHistory(prev => {
      const next = !prev;
      persistPrefs({ collapseHistory: next });
      return next;
    });
  }, [persistPrefs]);

  const toggleMiniMap = useCallback(() => {
    setShowMiniMap(prev => {
      const next = !prev;
      persistPrefs({ showMiniMap: next });
      return next;
    });
  }, [persistPrefs]);

  const changeStatusFilter = useCallback((nextFilter) => {
    setStatusFilter(nextFilter);
    persistPrefs({ statusFilter: nextFilter });
  }, [persistPrefs]);

  const toggleShotCollapse = useCallback((shotId) => {
    setCollapsedShots(prev => {
      const next = new Set(prev);
      if (next.has(shotId)) next.delete(shotId);
      else next.add(shotId);
      persistPrefs({ collapsedShots: [...next] });
      return next;
    });
  }, [persistPrefs]);

  const persistSnapshot = useCallback((snapshot) => {
    const version = ++layoutState.version;
    layoutState.status = '正在保存布局…';
    setLayoutStatus(layoutState.status);
    const report = status => {
      if (version !== layoutState.version) return;
      layoutState.status = status;
      if (alive.current) setLayoutStatus(status);
    };
    layoutState.queue = layoutState.queue.catch(() => {}).then(() => api.saveProjectLayout(project.id, snapshot))
      .then(() => report('布局已保存'))
      .catch(error => report(`布局保存失败：${error.message}`));
  }, [layoutState, project.id]);

  const savePositions = (_event, node, draggedNodes) => {
    const list = draggedNodes?.length ? draggedNodes : [node];
    for (const item of list) {
      if (item?.id && item?.position) {
        layoutState.positions[item.id] = { x: Math.round(item.position.x), y: Math.round(item.position.y) };
      }
    }
    persistSnapshot({ ...layoutState.positions });
  };

  const fitSmartOverview = useCallback((instance, duration = 220) => {
    if (!instance) return;
    if (graph.shotCount <= 6) {
      instance.fitView({ padding: 0.14, duration, minZoom: 0.15, maxZoom: 0.85 });
      return;
    }

    const topShotIds = new Set(availableShots.slice(0, 2).map(s => s.id));
    const currentNodes = instance.getNodes();
    const topShots = currentNodes.filter(n => topShotIds.has(n.data?.shotId));
    const shotBounds = instance.getNodesBounds(topShots);
    const topShared = currentNodes.filter(n => n.data?.shared && n.position.y < shotBounds.y + shotBounds.height);
    instance.fitView({
      nodes: [...topShots, ...topShared],
      padding: { top: '66px', bottom: '58px', left: '26px', right: '26px' },
      minZoom: 0.4,
      maxZoom: 0.55,
      duration,
    });
  }, [graph.shotCount, availableShots]);

  const runAutoLayout = useCallback(() => {
    const computed = computeAutoLayout(graph.nodes, graph.edges, { collapsedShots });
    layoutState.positions = { ...computed.positions };
    setNodes(current => current.map(n => {
      const pos = computed.positions[n.id];
      return pos ? { ...n, position: pos } : n;
    }));
    persistSnapshot({ ...computed.positions });
    requestAnimationFrame(() => fitSmartOverview(flow.current));
  }, [graph.nodes, graph.edges, collapsedShots, layoutState, persistSnapshot, fitSmartOverview]);

  const resetDefaultLayout = useCallback(() => {
    layoutState.positions = {};
    const defaults = new Map(graph.nodes.map(node => [node.id, node.position]));
    setNodes(current => current.map(node => ({ ...node, position: defaults.get(node.id) ?? node.position })));
    persistSnapshot({});
    requestAnimationFrame(() => fitSmartOverview(flow.current));
  }, [layoutState, persistSnapshot, fitSmartOverview, graph.nodes]);

  const locateShot = useCallback((targetShotId = selectedShotId) => {
    if (!targetShotId || !flow.current) return;
    const shotNodes = nodes.filter(n => n.data?.shotId === targetShotId).map(n => ({ id: n.id }));
    if (shotNodes.length) {
      flow.current.fitView({ nodes: shotNodes, padding: 0.22, duration: 240, minZoom: 0.2, maxZoom: 0.95 });
    }
  }, [nodes, selectedShotId]);

  useEffect(() => {
    if (!focusRequest || !flow.current || !nodes.length) return;
    if (focusRequest.type === 'shot') {
      const promptId = `shot:${focusRequest.id}:prompt`;
      setFocusedNodeId(promptId);
      locateShot(focusRequest.id);
    } else if (focusRequest.type === 'asset') {
      const targetId = `shared:asset:${focusRequest.id}`;
      const found = nodes.find(n => n.id === targetId || n.data?.assetId === focusRequest.id);
      if (found) {
        setFocusedNodeId(found.id);
        flow.current.fitView({ nodes: [{ id: found.id }], padding: 0.5, duration: 240, maxZoom: 0.9 });
      }
    }
  }, [focusRequest?.seq]);

  const handleOpenCompare = useCallback((payload) => {
    const shotObj = remote.shots.find(s => s.id === payload.shotId);
    const allShotImgs = [...(payload.items || [])];
    const seen = new Set(allShotImgs.map(i => i.assetId));
    if (shotObj) {
      const catalogMap = new Map(remote.assets.map(a => [a.id, a]));
      for (const [id, label] of [[shotObj.sceneAssetId, '当前空景'], [shotObj.actorAssetId, '当前人物']]) {
        if (id && !seen.has(id) && catalogMap.has(id)) {
          const a = catalogMap.get(id);
          seen.add(id);
          allShotImgs.push({ assetId: id, name: a.name, image: `/api/assets/${id}/content`, detail: `${a.width} × ${a.height}`, label, isCurrent: true });
        }
      }
      for (const ref of shotObj.references || []) {
        if (!seen.has(ref.id) && catalogMap.has(ref.id)) {
          const a = catalogMap.get(ref.id);
          seen.add(ref.id);
          allShotImgs.push({ assetId: ref.id, name: a.name, image: `/api/assets/${ref.id}/content`, detail: `${a.width} × ${a.height}`, label: `参考(${ref.usageRole})`, isCurrent: false });
        }
      }
    }
    setCompareState({ open: true, ...payload, items: allShotImgs });
  }, [remote.shots, remote.assets]);

  handlersRef.current = {
    navigate,
    deleteShot: onDeleteShot,
    onToggleCollapse: toggleShotCollapse,
    onUpdateShot,
    onDuplicateShot,
    onRunShot,
    onSetSceneForShot,
    onSetActorForShot,
    onApproveSceneForShot,
    onApproveActorForShot,
    onLinkAssetForShot,
    onUnlinkAssetForShot,
    onOpenTrash,
    onOpenCompare: handleOpenCompare,
    onBatchLinkAsset,
  };

  // Determine which nodes are visible (collapsed shots hide non-prompt children)
  const rawVisibleNodeIds = useMemo(() => {
    const ids = new Set();
    for (const item of graph.nodes) {
      const sid = item.data?.shotId;
      if (sid && item.type !== 'shotPrompt' && collapsedShots.has(sid)) continue;
      ids.add(item.id);
    }
    return ids;
  }, [graph.nodes, collapsedShots]);

  const baseVisibleEdges = useMemo(() => {
    const manualEdges = (remote.project.canvasPrefs?.manualLinks || []).map(({ source, target }) => ({
      id: `manual:${JSON.stringify([source, target])}`,
      source, target, sourceHandle: FREE_SOURCE, targetHandle: FREE_TARGET,
      className: 'asset-edge-manual', data: { manual: true }, interactionWidth: 24,
    }));
    return [...graph.edges, ...manualEdges].filter(edge =>
      rawVisibleNodeIds.has(edge.source) && rawVisibleNodeIds.has(edge.target));
  }, [graph.edges, rawVisibleNodeIds, remote.project.canvasPrefs?.manualLinks]);

  // Recursive upstream + downstream lineage BFS from focusedNodeId
  const lineage = useMemo(() => {
    if (!focusedNodeId || !rawVisibleNodeIds.has(focusedNodeId)) return null;
    const nodeIds = new Set([focusedNodeId]);
    const edgeIds = new Set();

    // Upstream traversal
    const upQueue = [focusedNodeId];
    const upVisited = new Set([focusedNodeId]);
    while (upQueue.length) {
      const cur = upQueue.shift();
      for (const e of baseVisibleEdges) {
        if (e.target === cur) {
          edgeIds.add(e.id);
          nodeIds.add(e.source);
          if (!upVisited.has(e.source)) {
            upVisited.add(e.source);
            upQueue.push(e.source);
          }
        }
      }
    }
    // Downstream traversal
    const downQueue = [focusedNodeId];
    const downVisited = new Set([focusedNodeId]);
    while (downQueue.length) {
      const cur = downQueue.shift();
      for (const e of baseVisibleEdges) {
        if (e.source === cur) {
          edgeIds.add(e.id);
          nodeIds.add(e.target);
          if (!downVisited.has(e.target)) {
            downVisited.add(e.target);
            downQueue.push(e.target);
          }
        }
      }
    }
    return { nodeIds, edgeIds };
  }, [focusedNodeId, rawVisibleNodeIds, baseVisibleEdges]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  useEffect(() => {
    const shotStateMap = new Map();
    for (const n of graph.nodes) {
      if (n.type === 'shotPrompt') shotStateMap.set(n.data.shotId, n.data.state);
    }

    const visibleNodes = [];
    for (const item of graph.nodes) {
      if (!rawVisibleNodeIds.has(item.id)) continue;
      const shotId = item.data?.shotId;

      let filterDimmed = false;
      if (shotId) {
        const parentState = shotStateMap.get(shotId);
        const matchesFilter = statusFilter === 'all' || parentState === statusFilter;
        const haystack = `${item.data.shotCode || ''} ${item.data.shotTitle || ''} ${item.data.title || ''} ${item.data.name || ''} ${item.data.scenePrompt || ''} ${item.data.actorPrompt || ''}`.toLowerCase();
        const matchesQuery = !normalizedQuery || haystack.includes(normalizedQuery);
        filterDimmed = !matchesFilter || !matchesQuery;
      } else if (normalizedQuery) {
        const haystack = `${item.data.title || ''} ${item.data.name || ''} ${item.data.roleLabel || ''}`.toLowerCase();
        filterDimmed = !haystack.includes(normalizedQuery);
      }

      const lineageDimmed = Boolean(lineage && !lineage.nodeIds.has(item.id));
      const dimmed = filterDimmed || lineageDimmed;
      const isCollapsedPrompt = item.type === 'shotPrompt' && collapsedShots.has(shotId);

      visibleNodes.push({
        ...item,
        height: isCollapsedPrompt ? 68 : item.height,
        position: layoutState.positions[item.id] || item.position,
        data: {
          ...item.data,
          referenceAssetIds,
          dimmed,
          collapsed: isCollapsedPrompt,
          navigate: (...args) => handlersRef.current.navigate?.(...args),
          deleteShot: (...args) => handlersRef.current.deleteShot?.(...args),
          onToggleCollapse: (...args) => handlersRef.current.onToggleCollapse?.(...args),
          onUpdateShot: (...args) => handlersRef.current.onUpdateShot?.(...args),
          onDuplicateShot: (...args) => handlersRef.current.onDuplicateShot?.(...args),
          onRunShot: (...args) => handlersRef.current.onRunShot?.(...args),
          onSetSceneForShot: (...args) => handlersRef.current.onSetSceneForShot?.(...args),
          onSetActorForShot: (...args) => handlersRef.current.onSetActorForShot?.(...args),
          onApproveSceneForShot: (...args) => handlersRef.current.onApproveSceneForShot?.(...args),
          onApproveActorForShot: (...args) => handlersRef.current.onApproveActorForShot?.(...args),
          onDropAssetToShot: (targetShotId, assetId) => handlersRef.current.onLinkAssetForShot?.(targetShotId, assetId, 'identity'),
          onOpenLink: (assetId, name) => setLinkSource({ assetId, name }),
          onOpenTrash: () => handlersRef.current.onOpenTrash?.(),
          onOpenCompare: (...args) => handlersRef.current.onOpenCompare?.(...args),
          ...(item.type === 'shotPrompt' && {
            sharedAssets,
            onBindReference: (...args) => handlersRef.current.onLinkAssetForShot?.(...args),
            onUnbindReference: (...args) => handlersRef.current.onUnlinkAssetForShot?.(...args),
          }),
          availableShots,
          onBatchLink: handlersRef.current.onBatchLinkAsset
            ? (assetId, shotIds, role) => handlersRef.current.onBatchLinkAsset(project.id, { assetId, shotIds, role })
            : null,
          busy,
        },
      });
    }

    setNodes(previous => visibleNodes.map(item => ({
      ...item,
      selected: previous.find(old => old.id === item.id)?.selected || false,
    })));
  }, [
    graph,
    rawVisibleNodeIds,
    lineage,
    layoutState,
    collapsedShots,
    statusFilter,
    normalizedQuery,
    availableShots,
    sharedAssets,
    referenceAssetIds,
    project.id,
    busy,
  ]);

  const visibleEdges = useMemo(() => {
    return baseVisibleEdges.map(edge => {
      const classes = [edge.className || ''];
      if (lineage) {
        if (lineage.edgeIds.has(edge.id)) classes.push('edge-lineage-active');
        else classes.push('edge-lineage-dimmed');
      }
      if (selectedEdge?.id === edge.id) classes.push('edge-selected');
      return { ...edge, className: classes.filter(Boolean).join(' ') };
    });
  }, [baseVisibleEdges, lineage, selectedEdge]);

  const getReferenceSource = useCallback((nodeId, handleId) => {
    const node = flow.current?.getNode(nodeId);
    if (node?.type !== 'visualAsset') return null;
    const assetId = handleId === 'source:asset'
      ? node.data.assetId
      : node.data.candidates?.find(candidate => handleId === `source:asset:${candidate.assetId}`)?.assetId;
    return referenceAssetIds.has(assetId) ? assetId : null;
  }, [referenceAssetIds]);

  const isValidConnection = useCallback((connection) => {
    if (connection.source === connection.target) return false;
    if (connection.sourceHandle === FREE_SOURCE) return true;
    return Boolean(
      getReferenceSource(connection.source, connection.sourceHandle) &&
      (connection.targetHandle === FREE_TARGET ||
        /^shot:[^:]+:prompt$/.test(connection.target) && PORT_DEFS.some(port => port.id === connection.targetHandle)),
    );
  }, [getReferenceSource]);

  const startConnection = useCallback((_event, { nodeId, handleId }) => {
    setConnecting(Boolean(getReferenceSource(nodeId, handleId)));
    setFreeConnecting(handleId === FREE_SOURCE);
  }, [getReferenceSource]);

  const handleConnect = useCallback((connection) => {
    if (!isValidConnection(connection)) return;
    if (connection.sourceHandle === FREE_SOURCE || connection.targetHandle === FREE_TARGET) {
      changeFreeLink(connection.source, connection.target, true);
      return;
    }
    if (busy) return;
    const assetId = getReferenceSource(connection.source, connection.sourceHandle);
    const shotId = connection.target.split(':')[1];
    const role = PORT_DEFS.find(port => port.id === connection.targetHandle).role;
    if (role === 'set-scene') {
      onSetSceneForShot?.(shotId, assetId);
    } else {
      onLinkAssetForShot?.(shotId, assetId, role);
    }
  }, [isValidConnection, getReferenceSource, changeFreeLink, busy, onSetSceneForShot, onLinkAssetForShot]);

  const resetConnection = () => {
    setConnecting(false);
    setFreeConnecting(false);
  };

  const finishDragConnection = (event, connection) => {
    resetConnection();
    const from = connection.fromHandle;
    if (connection.isValid || !from ||
        (from.id !== FREE_SOURCE && !getReferenceSource(from.nodeId, from.id))) return;
    const pointer = event.changedTouches?.[0] || event;
    const target = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest('.react-flow__node')?.dataset.id;
    if (target && target !== from.nodeId && rawVisibleNodeIds.has(target)) changeFreeLink(from.nodeId, target, true);
  };

  const hasErrors = readError || remote.shots.some(item => Object.keys(item.errors || {}).length);
  const compareShot = remote.shots.find(s => s.id === compareState.shotId);
  const compareSceneReady = Boolean(
    compareShot?.sceneAssetId &&
    compareShot.approvedSceneVersion !== compareShot.sceneVersion &&
    compareState.kind === 'scene',
  );
  const compareActorReady = Boolean(
    compareShot?.actorAssetId &&
    compareShot.status !== 'completed' &&
    compareState.kind === 'actor',
  );

  return (
    <section
      className={`tap-canvas-root ${colorMode ? 'tap-color-on' : 'tap-color-mono'}${connecting ? ' connecting' : ''}${freeConnecting ? ' connecting-free' : ''}`}
      aria-label="项目总画布"
      onClick={() => { if (contextMenu) setContextMenu(null); }}
    >
      {loaded && (
        <ReactFlow
          nodes={nodes}
          edges={visibleEdges}
          nodeTypes={nodeTypes}
          onInit={instance => { flow.current = instance; }}
          onNodesChange={changes => {
            for (const change of changes) {
              if (change.type === 'position' && change.position) {
                layoutState.positions[change.id] = { x: Math.round(change.position.x), y: Math.round(change.position.y) };
              }
            }
            setNodes(current => applyNodeChanges(changes, current));
          }}
          onNodeClick={(event, node) => {
            if (event.target.closest?.('.react-flow__handle')) return;
            setContextMenu(null);
            setSelectedEdge(null);
            setFocusedNodeId(node.id);
            if (node.data?.shared && node.data?.assetId) {
              onSelectAsset?.(node.data.assetId);
            } else if (node.data?.shotId) {
              navigate(node.data);
            }
          }}
          onEdgeClick={(_event, edge) => {
            setContextMenu(null);
            setSelectedEdge(edge.data?.unbindable || edge.data?.manual ? edge : null);
          }}
          onNodeDragStop={savePositions}
          onConnect={handleConnect}
          onConnectStart={startConnection}
          onConnectEnd={finishDragConnection}
          onClickConnectStart={startConnection}
          onClickConnectEnd={resetConnection}
          isValidConnection={isValidConnection}
          connectionRadius={26}
          connectionLineStyle={{ stroke: '#93cbef', strokeWidth: 2 }}
          onPaneClick={() => {
            setContextMenu(null);
            setSelectedEdge(null);
            setFocusedNodeId(null);
            onPaneDismiss?.();
          }}
          onPaneContextMenu={(event) => {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            setContextMenu({ x: event.clientX - rect.left, y: event.clientY - rect.top });
          }}
          panOnDrag={interactionMode === 'pan' ? true : [1, 2]}
          selectionOnDrag={interactionMode === 'select'}
          selectionMode={SelectionMode.Partial}
          snapToGrid
          snapGrid={[1, 1]}
          deleteKeyCode={null}
          defaultViewport={{ x: 36, y: 66, zoom: 0.45 }}
          minZoom={0.04}
          maxZoom={1.8}
          colorMode="dark"
          proOptions={{ hideAttribution: true }}
        >
          <CanvasInitialViewport onReady={fitSmartOverview} />
          <Background gap={26} size={1.2} color="#253041" />

          {linkSource && (
            <Panel position="top-left" className="tap-popover tap-link-panel">
              <form
                key={linkSource.assetId}
                aria-label="连到镜头"
                onSubmit={async event => {
                  event.preventDefault();
                  if (busy) return;
                  const fields = new FormData(event.currentTarget);
                  const saved = await onLinkAssetForShot(fields.get('shotId'), linkSource.assetId, fields.get('role'));
                  if (saved) setLinkSource(null);
                }}
              >
                <strong title={linkSource.name}>{linkSource.name}</strong>
                <label>
                  目标镜头
                  <select name="shotId" defaultValue="" required disabled={busy}>
                    <option value="" disabled>选择镜头</option>
                    {availableShots.map(shot => <option key={shot.id} value={shot.id}>{shot.code} · {shot.title}</option>)}
                  </select>
                </label>
                <label>
                  参考用途
                  <select name="role" disabled={busy}>
                    {REFERENCE_ROLES.map(({ role, label }) => <option key={role} value={role}>{label}</option>)}
                  </select>
                </label>
                <div className="asset-batch-foot">
                  <button type="button" disabled={busy} onClick={() => setLinkSource(null)}>取消</button>
                  <button type="submit" className="tap-toolbar-approve" disabled={busy}>连接</button>
                </div>
              </form>
            </Panel>
          )}

          {showMiniMap && (
            <MiniMap
              position="bottom-left"
              zoomable
              pannable
              className="canvas-minimap tap-minimap"
              style={{ width: 196, height: 120 }}
              nodeColor={n => {
                if (n.type === 'visualVideo') return '#ff7a2f';
                if (n.data?.shared) return '#7aa7e8';
                const st = n.data?.state;
                if (st === 'ready') return '#6cc98a';
                if (st === 'running') return '#5ea6ff';
                if (st === 'waiting') return '#e0ae5c';
                if (st === 'failed') return '#e3645b';
                return '#3d4c68';
              }}
            />
          )}

          <Panel position="top-right" className="tap-top-pill">
            <div className="tap-pill-project" title={`${project.name} · ${graph.shotCount} 个镜头 · ${graph.linkedAssets} 份关联图片`}>
              <span className={`state-dot ${capabilities.browser?.ready || capabilities.blender?.ready ? 'state-ok' : ''}`} />
              <select
                className="tap-project-select"
                aria-label="切换项目"
                value={project.id}
                disabled={busy}
                onChange={e => onSwitchProject(e.target.value)}
              >
                {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <span className="tap-pill-count">{graph.shotCount} 镜 · {graph.linkedAssets} 图</span>
            </div>

            <span className="tap-pill-sep" />

            <input
              className="tap-search-input"
              aria-label="搜索镜头或素材"
              placeholder="筛选镜头/素材…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />

            <div className="tap-filter-group" role="group" aria-label="状态筛选">
              {[
                ['all', '全部'],
                ['waiting', '待确认'],
                ['running', '制作中'],
                ['failed', '有失败'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`tap-pill-btn ${statusFilter === key ? 'active' : ''}`}
                  onClick={() => changeStatusFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`tap-pill-btn tap-color-btn ${colorMode ? 'active' : ''}`}
              aria-pressed={colorMode}
              onClick={() => setColorMode(v => !v)}
              title="切换工序彩色标识与极简线框"
            >
              <span className="tap-color-ring" />
              <span>颜色</span>
            </button>

            {selectedEdge?.data?.unbindable && onUnlinkAssetForShot && (
              <button
                type="button"
                className="tap-pill-btn danger"
                disabled={busy}
                onClick={async () => {
                  const { shotId, assetId, role } = selectedEdge.data.unbindable;
                  setSelectedEdge(null);
                  await onUnlinkAssetForShot(shotId, assetId, role);
                }}
              >
                解除连线
              </button>
            )}

            {selectedEdge?.data?.manual && (
              <button
                type="button"
                className="tap-pill-btn danger"
                onClick={() => {
                  changeFreeLink(selectedEdge.source, selectedEdge.target, false);
                  setSelectedEdge(null);
                }}
              >
                删除自由连线
              </button>
            )}

            {onCreateShot && (
              <button
                type="button"
                className="tap-pill-btn primary"
                disabled={busy}
                onClick={onCreateShot}
              >
                <Icon name="plus" size={13} />
                <span>新建镜头</span>
              </button>
            )}
          </Panel>

          <Panel position="bottom-left" className="tap-bottom-panel">
            <CanvasBottomBar
              interactionMode={interactionMode}
              onChangeInteractionMode={setInteractionMode}
              onAutoLayout={runAutoLayout}
              onFitAll={() => flow.current?.fitView({ padding: 0.12, duration: 220 })}
              selectedShotId={selectedShotId}
              onLocateShot={() => locateShot(selectedShotId)}
              collapsedCount={collapsedShots.size}
              onToggleCollapseAll={() => {
                setCollapsedShots(new Set());
                persistPrefs({ collapsedShots: [] });
                requestAnimationFrame(() => flow.current?.fitView({ padding: 0.12, duration: 260 }));
              }}
              collapseHistory={collapseHistory}
              onToggleCollapseHistory={toggleCollapseHistory}
              showMiniMap={showMiniMap}
              onToggleMiniMap={toggleMiniMap}
            />
          </Panel>

          <Panel position="bottom-right" className="tap-status-panel">
            {hasErrors && (
              <span className="tap-error-pill" role="alert">
                部分状态读取异常，保留上次记录 {readError}
              </span>
            )}
            <span className="canvas-caption-pill">{layoutStatus}</span>
          </Panel>
        </ReactFlow>
      )}

      {!loaded && (
        <div className="tap-empty-overlay">
          <span>正在加载无限视觉画布…</span>
        </div>
      )}

      {loaded && !graph.shotCount && !hasErrors && (
        <div className="tap-empty-overlay">
          <div className="tap-empty-card">
            <strong>{project.name} 还没有镜头</strong>
            <p>点右上角“新建镜头”，或从左侧资产库导入人物、服装与场景参考图。</p>
            {onCreateShot && (
              <button type="button" className="tap-btn tap-btn-primary" disabled={busy} onClick={onCreateShot}>
                <Icon name="plus" size={14} />
                新建第一个镜头
              </button>
            )}
          </div>
        </div>
      )}

      {contextMenu && (
        <div
          className="canvas-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={e => e.stopPropagation()}
        >
          {onCreateShot && (
            <button type="button" role="menuitem" disabled={busy} onClick={() => { setContextMenu(null); onCreateShot(); }}>
              新建镜头
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); runAutoLayout(); }}>
            一键自动排版
          </button>
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); flow.current?.fitView({ padding: 0.12, duration: 220 }); }}>
            适应画布
          </button>
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); resetDefaultLayout(); }}>
            重置默认布局
          </button>
        </div>
      )}

      <CompareModal
        open={compareState.open}
        title={compareState.title}
        items={compareState.items}
        initialLeftId={compareState.initialLeftId}
        kind={compareState.kind}
        canApproveScene={compareSceneReady}
        canApproveActor={compareActorReady}
        busy={busy}
        onSetScene={async (assetId) => {
          await onSetSceneForShot?.(compareState.shotId, assetId);
          setCompareState(prev => ({ ...prev, open: false }));
        }}
        onSetActor={async (assetId) => {
          await onSetActorForShot?.(compareState.shotId, assetId);
          setCompareState(prev => ({ ...prev, open: false }));
        }}
        onApproveScene={async () => {
          await onApproveSceneForShot?.(compareState.shotId);
          setCompareState(prev => ({ ...prev, open: false }));
        }}
        onApproveActor={async () => {
          await onApproveActorForShot?.(compareState.shotId);
          setCompareState(prev => ({ ...prev, open: false }));
        }}
        onClose={() => setCompareState(prev => ({ ...prev, open: false }))}
      />
    </section>
  );
}
