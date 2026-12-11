import React, { useEffect, useState } from 'react';
import FlowCanvas from './FlowCanvas.jsx';
import Icon from './Icon.jsx';
import Inspector from './Inspector.jsx';
import SequencePanel from './SequencePanel.jsx';
import VideoPanel from './VideoPanel.jsx';
import Wan3Panel from './Wan3Panel.jsx';
import WhiteboxViewport from '../scene/WhiteboxViewport.jsx';

const TABS = [
  { id: 'inspector', label: '设置与生图', icon: 'panel', wide: false },
  { id: 'flow', label: '单镜流程', icon: 'grid', wide: true },
  { id: 'whitebox', label: '白膜机位', icon: 'cube', wide: true },
  { id: 'sequence', label: '首尾帧', icon: 'film', wide: true },
  { id: 'video', label: '视频接口', icon: 'play', wide: false },
  { id: 'wan3', label: 'Wan3.0', icon: 'sparkle', wide: false },
];

export default function ShotDrawer({
  open,
  tab,
  onTabChange,
  onClose,
  shot,
  shots,
  box,
  stage,
  editorAssets,
  selectedAsset,
  busy,
  savingWhitebox,
  capabilities,
  onSwitchShot,
  onSaveShot,
  onLink,
  onUnlink,
  onSetScene,
  onSetActor,
  onApproveScene,
  onApproveActor,
  onOpenWhitebox,
  onRun,
  onCopyTask,
  onResolveRun,
  onConnectBrowser,
  onDisconnectBrowser,
  onSaveConcurrency,
  onRecoverRun,
  onCancelShotTasks,
  onDuplicateShot,
  onDeleteShot,
  onSelectStage,
  onSaveFlowLayout,
  onDropAssetInFlow,
  onCreateWhitebox,
  onTransformWhitebox,
  onTracksWhitebox,
  onCaptureWhitebox,
  onAddWhiteboxObject,
  onAdoptExternalWhitebox,
  onSequenceShotUpdate,
  onError,
  onNotice,
}) {
  const [wide, setWide] = useState(false);

  useEffect(() => {
    const def = TABS.find(t => t.id === tab);
    if (def?.wide) setWide(true);
  }, [tab]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const shotIdx = shot ? shots.findIndex(s => s.id === shot.id) : -1;
  const shotCode = shotIdx >= 0 ? `S${String(shotIdx + 1).padStart(2, '0')}` : '';

  return (
    <section
      className={`shot-drawer ${wide ? 'shot-drawer-wide' : ''}`}
      aria-label="镜头详情抽屉"
    >
      <header className="shot-drawer-head">
        <div className="shot-drawer-title">
          {shotCode && <span className="shot-drawer-code">{shotCode}</span>}
          {shots.length > 0 ? (
            <label className="shot-drawer-select-wrap">
              <span className="sr-only">选择镜头</span>
              <select
                aria-label="选择镜头"
                value={shot?.id || ''}
                onChange={e => onSwitchShot(e.target.value)}
                disabled={busy}
              >
                {shots.map((item, idx) => (
                  <option key={item.id} value={item.id}>
                    {`S${String(idx + 1).padStart(2, '0')} · ${item.title}`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <strong>{shot?.title || '镜头详情'}</strong>
          )}
          {shot?.aspect && <span className="shot-drawer-aspect">{shot.aspect}</span>}
        </div>

        <div className="shot-drawer-tools">
          <button
            type="button"
            className="tap-icon-btn"
            title={wide ? '切换标准宽度' : '展开宽屏视图'}
            aria-label={wide ? '切换标准宽度' : '展开宽屏视图'}
            onClick={() => setWide(v => !v)}
          >
            <Icon name={wide ? 'minimize' : 'maximize'} size={14} />
          </button>
          {shot && (
            <button
              type="button"
              className="tap-icon-btn"
              title="复制镜头草稿"
              aria-label={`复制镜头 ${shot.title}`}
              disabled={busy}
              onClick={() => onDuplicateShot(shot.id)}
            >
              <Icon name="copy" size={14} />
            </button>
          )}
          {shot && (shot.sceneAssetId || shot.actorAssetId || box) && (
            <a
              className="tap-icon-btn"
              href={`/api/shots/${shot.id}/export`}
              title="导出镜头包"
              aria-label="导出镜头包"
            >
              <Icon name="download" size={14} />
            </a>
          )}
          {shot && (
            <button
              type="button"
              className="tap-icon-btn danger"
              title="删除镜头到回收站"
              aria-label={`删除镜头 ${shot.title}`}
              disabled={busy}
              onClick={() => onDeleteShot(shot.id)}
            >
              <Icon name="trash" size={14} />
            </button>
          )}
          <button
            type="button"
            className="tap-icon-btn"
            title="收起抽屉 (Esc)"
            aria-label="关闭镜头抽屉"
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      <div className="shot-drawer-tabs" role="tablist" aria-label="镜头工序切页">
        {TABS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`shot-drawer-tab ${tab === item.id ? 'active' : ''}`}
            disabled={!shot && item.id !== 'inspector'}
            onClick={() => onTabChange(item.id)}
          >
            <Icon name={item.icon} size={13} />
            <span>{item.label}</span>
            {item.id === 'whitebox' && box && <span className="tab-dot" />}
          </button>
        ))}
      </div>

      {shot && (
        <div className="shot-drawer-subbar">
          <span className="shot-drawer-meta">
            {box ? `白膜 v${box.revision}` : '未建白膜'} · 场景 v{shot.sceneVersion ?? 1}
          </span>
          <button
            type="button"
            className="tap-text-btn"
            disabled={busy}
            onClick={onCancelShotTasks}
            title="取消本镜头的待完成生图任务并停止首尾帧自动制作"
          >
            取消待完成任务
          </button>
        </div>
      )}

      <div className="shot-drawer-body">
        {!shot ? (
          <div className="shot-drawer-empty">
            <Icon name="panel" size={24} />
            <p>选择镜头或素材，查看并编辑详情。</p>
          </div>
        ) : tab === 'inspector' ? (
          <Inspector
            stage={stage}
            shot={shot}
            box={box}
            assets={editorAssets}
            selectedAsset={selectedAsset}
            busy={busy}
            capabilities={capabilities}
            onSave={onSaveShot}
            onLink={onLink}
            onUnlink={onUnlink}
            onSetScene={onSetScene}
            onSetActor={onSetActor}
            onApproveScene={onApproveScene}
            onApproveActor={onApproveActor}
            onOpenWhitebox={onOpenWhitebox}
            onRun={onRun}
            onCopyTask={onCopyTask}
            onResolveRun={onResolveRun}
            onConnectBrowser={onConnectBrowser}
            onDisconnectBrowser={onDisconnectBrowser}
            onSaveConcurrency={onSaveConcurrency}
            onSelectShot={onSwitchShot}
            onRecoverRun={onRecoverRun}
          />
        ) : tab === 'flow' ? (
          <FlowCanvas
            shot={shot}
            references={shot.references || []}
            assets={editorAssets}
            box={box}
            stage={stage}
            busy={busy}
            onSelectStage={onSelectStage}
            onSaveLayout={onSaveFlowLayout}
            onSaveShot={onSaveShot}
            onUnlink={onUnlink}
            onOpenWhitebox={onOpenWhitebox}
            onSetScene={onSetScene}
            onSetActor={onSetActor}
            onApproveScene={onApproveScene}
            onApproveActor={onApproveActor}
            onRun={onRun}
            onSwitchView={next => onTabChange(next === 'assets' ? 'inspector' : next)}
            onDropAsset={onDropAssetInFlow}
          />
        ) : tab === 'whitebox' ? (
          <WhiteboxViewport
            shot={shot}
            box={box}
            busy={busy}
            saving={savingWhitebox}
            onCreate={onCreateWhitebox}
            onTransform={onTransformWhitebox}
            onTracks={onTracksWhitebox}
            onCapture={onCaptureWhitebox}
            onAdd={onAddWhiteboxObject}
            onAdopt={onAdoptExternalWhitebox}
            onError={onError}
          />
        ) : tab === 'sequence' ? (
          <SequencePanel
            key={shot.id}
            shot={shot}
            onError={onError}
            onOpenWhitebox={() => onTabChange('whitebox')}
            onShot={onSequenceShotUpdate}
          />
        ) : tab === 'video' ? (
          <VideoPanel
            key={shot.id}
            shot={shot}
            box={box}
            onError={onError}
            onNotice={onNotice}
          />
        ) : (
          <Wan3Panel
            key={shot.id}
            shot={shot}
            box={box}
            onError={onError}
            onNotice={onNotice}
          />
        )}
      </div>
    </section>
  );
}
