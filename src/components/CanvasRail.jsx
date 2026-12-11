import React from 'react';
import AssetLibrary from './AssetLibrary.jsx';
import Icon from './Icon.jsx';

export default function CanvasRail({
  activePanel,
  onTogglePanel,
  projects,
  project,
  onSwitchProject,
  onOpenCreateProject,
  onOpenTrash,
  assets,
  selectedAssetId,
  onSelectAsset,
  onUpload,
  onDeleteAsset,
  shots,
  selectedShotId,
  onFocusShot,
  onOpenShotDrawer,
  onCreateShot,
  capabilities,
  connectingBlender,
  onConnectBlender,
  onConnectBrowser,
  onDisconnectBrowser,
  onSaveConcurrency,
  onOpenPrompts,
  onToggleCineForge,
  cineforgeOpen,
  busy,
  loaded,
}) {
  const browserReady = Boolean(capabilities.browser?.ready);
  const blenderReady = Boolean(capabilities.blender?.ready);
  const anyReady = browserReady || blenderReady;

  
  const railButtons = [
    { id: 'projects', icon: 'folder', label: '项目与回收站' },
    ...(cineforgeOpen ? [] : [
      { id: 'assets', icon: 'image', label: '参考素材库', count: assets.length },
      { id: 'shots', icon: 'film', label: '镜头目录', count: shots.length },
    ]),
    { id: 'settings', icon: 'sliders', label: '引擎与提示词', status: true },
  ];

  return (
    <div className="canvas-rail-wrap">
      <nav className="canvas-rail" aria-label="工作台侧边工具栏">
        <div className="rail-brand" title="吞声 · 无限视觉工作台">
          <span>吞</span>
        </div>

        <div className="rail-nav-group">
          {railButtons.map(btn => (
            <button
              key={btn.id}
              type="button"
              className={`rail-icon-btn ${activePanel === btn.id ? 'active' : ''}`}
              aria-label={btn.label}
              aria-pressed={activePanel === btn.id}
              title={btn.status ? `${btn.label} · GPT 网页：${browserReady ? '已连接' : '未连接'} · Blender：${blenderReady ? '已连接' : '未连接'}` : btn.label}
              onClick={() => onTogglePanel(activePanel === btn.id ? null : btn.id)}
            >
              <Icon name={btn.icon} size={18} />
              {btn.status && <span className={`rail-dot ${anyReady ? 'ok' : ''}`} aria-hidden="true" />}
              {typeof btn.count === 'number' && btn.count > 0 && (
                <span className="rail-badge">{btn.count > 99 ? '99+' : btn.count}</span>
              )}
            </button>
          ))}
          <button
            type="button"
            className={`rail-icon-btn ${cineforgeOpen ? 'active' : ''}`}
            title="CineForge 画布"
            aria-label="CineForge 画布"
            aria-pressed={cineforgeOpen}
            disabled={!project}
            onClick={onToggleCineForge}
          >
            <Icon name="grid" size={18} />
          </button>
        </div>

        <div className="rail-spacer" />

        {!cineforgeOpen && (
          <button
            type="button"
            className="rail-icon-btn"
            aria-label="回收站"
            title="打开项目回收站"
            disabled={!project || busy}
            onClick={onOpenTrash}
          >
            <Icon name="trash" size={17} />
          </button>
        )}
      </nav>

      {activePanel && (
        <aside className="rail-drawer" aria-label={railButtons.find(b => b.id === activePanel)?.label || '侧边抽屉'}>
          {activePanel === 'projects' && (
            <div className="rail-panel-body">
              <div className="rail-panel-head">
                <div>
                  <span className="rail-eyebrow">PROJECTS</span>
                  <h2>项目工作区</h2>
                </div>
                <button
                  type="button"
                  className="rail-close-btn"
                  aria-label="收起侧栏"
                  onClick={() => onTogglePanel(null)}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>

              <div className="rail-project-list">
                {projects.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={`rail-list-item ${project?.id === item.id ? 'active' : ''}`}
                    disabled={busy || !loaded}
                    onClick={() => {
                      onSwitchProject(item.id);
                      onTogglePanel(null);
                    }}
                  >
                    <Icon name="folder" size={15} />
                    <span className="rail-item-title">{item.name}</span>
                    {project?.id === item.id && <span className="rail-current-tag">当前</span>}
                  </button>
                ))}
              </div>

              <div className="rail-panel-actions">
                <button
                  type="button"
                  className="tap-btn tap-btn-primary"
                  disabled={busy || !loaded}
                  onClick={onOpenCreateProject}
                >
                  <Icon name="plus" size={14} />
                  新建项目
                </button>
                <button
                  type="button"
                  className="tap-btn"
                  disabled={!project || busy}
                  onClick={onOpenTrash}
                >
                  <Icon name="trash" size={14} />
                  回收站
                </button>
              </div>
            </div>
          )}

          {activePanel === 'assets' && (
            <div className="rail-asset-wrapper">
              <div className="rail-panel-head compact">
                <div>
                  <span className="rail-eyebrow">LIBRARY</span>
                  <h2>参考素材库</h2>
                </div>
                <button
                  type="button"
                  className="rail-close-btn"
                  aria-label="收起侧栏"
                  onClick={() => onTogglePanel(null)}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>
              <AssetLibrary
                key={project?.id || 'loading'}
                assets={assets}
                selectedAssetId={selectedAssetId}
                onSelectAsset={onSelectAsset}
                onUpload={onUpload}
                onDeleteAsset={onDeleteAsset}
                busy={busy || !loaded || !project}
              />
            </div>
          )}

          {activePanel === 'shots' && (
            <div className="rail-panel-body">
              <div className="rail-panel-head">
                <div>
                  <span className="rail-eyebrow">SHOTS · {shots.length}</span>
                  <h2>镜头目录</h2>
                </div>
                <button
                  type="button"
                  className="rail-close-btn"
                  aria-label="收起侧栏"
                  onClick={() => onTogglePanel(null)}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>

              <button
                type="button"
                className="tap-btn tap-btn-primary full-w"
                disabled={busy || !loaded || !project}
                onClick={onCreateShot}
              >
                <Icon name="plus" size={14} />
                新建镜头
              </button>

              <div className="rail-shot-list">
                {shots.length === 0 ? (
                  <p className="rail-empty">当前项目还没有镜头。</p>
                ) : (
                  shots.map((item, idx) => {
                    const code = `S${String(idx + 1).padStart(2, '0')}`;
                    const active = selectedShotId === item.id;
                    return (
                      <div key={item.id} className={`rail-shot-row ${active ? 'active' : ''}`}>
                        <button
                          type="button"
                          className="rail-shot-main"
                          onClick={() => onFocusShot(item.id)}
                          title="定位到画布中的该镜头"
                        >
                          <span className="rail-shot-code">{code}</span>
                          <span className="rail-shot-title">{item.title}</span>
                          <span className="rail-shot-aspect">{item.aspect || '9:16'}</span>
                        </button>
                        <button
                          type="button"
                          className="rail-shot-open"
                          title="打开右侧详情抽屉"
                          aria-label={`编辑镜头 ${item.title}`}
                          onClick={() => onOpenShotDrawer(item.id, 'inspector')}
                        >
                          <Icon name="chevron" size={14} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {activePanel === 'settings' && (
            <div className="rail-panel-body">
              <div className="rail-panel-head">
                <div>
                  <span className="rail-eyebrow">ENGINES</span>
                  <h2>引擎连接与配置</h2>
                </div>
                <button
                  type="button"
                  className="rail-close-btn"
                  aria-label="收起侧栏"
                  onClick={() => onTogglePanel(null)}
                >
                  <Icon name="close" size={15} />
                </button>
              </div>

              <div className="rail-engine-card">
                <div className="rail-engine-head">
                  <span className={`state-dot ${browserReady ? 'state-ok' : ''}`} />
                  <strong>GPT 网页生图</strong>
                  <span className="rail-engine-state">
                    {capabilities.browser?.state === 'connecting'
                      ? '连接中…'
                      : browserReady
                        ? '已连接'
                        : '未连接'}
                  </span>
                </div>
                <p className="rail-engine-detail">{capabilities.browser?.detail || '等待检测'}</p>
                <div className="rail-engine-actions">
                  <button
                    type="button"
                    className="tap-btn tap-btn-primary"
                    disabled={capabilities.browser?.state === 'connecting'}
                    onClick={onConnectBrowser}
                  >
                    {browserReady ? '重新检测' : '连接 GPT 网页'}
                  </button>
                  {browserReady && (
                    <button type="button" className="tap-btn" onClick={onDisconnectBrowser} disabled={busy}>
                      断开
                    </button>
                  )}
                </div>
                <div className="rail-concurrency">
                  <label>
                    <span>同时生图上限</span>
                    <select
                      aria-label="同时生图上限"
                      value={capabilities.browser?.maxConcurrent ?? 3}
                      disabled={busy}
                      onChange={e => onSaveConcurrency(Number(e.target.value))}
                    >
                      {[1, 2, 3, 4, 5].map(n => (
                        <option key={n} value={n}>{n} 份</option>
                      ))}
                    </select>
                  </label>
                  <span className="rail-concurrency-stat">
                    当前 {capabilities.browser?.unresolvedCount ?? (capabilities.browser?.activeRunId ? 1 : 0)} / {capabilities.browser?.maxConcurrent ?? 3}
                  </span>
                </div>
              </div>

              <div className="rail-engine-card">
                <div className="rail-engine-head">
                  <span className={`state-dot ${blenderReady ? 'state-ok' : ''}`} />
                  <strong>Blender 白膜服务</strong>
                  <span className="rail-engine-state">
                    {connectingBlender ? '连接中…' : blenderReady ? '已连接' : '未连接'}
                  </span>
                </div>
                <p className="rail-engine-detail">{capabilities.blender?.detail || '等待检测'}</p>
                <div className="rail-engine-actions">
                  <button
                    type="button"
                    className="tap-btn"
                    disabled={connectingBlender}
                    onClick={onConnectBlender}
                  >
                    {connectingBlender ? '连接中…' : '连接 Blender'}
                  </button>
                </div>
              </div>

              <div className="rail-engine-card">
                <div className="rail-engine-head">
                  <strong>内部提示词模板</strong>
                </div>
                <p className="rail-engine-detail">查看与微调系统级生图/审核提示词。</p>
                <button type="button" className="tap-btn full-w" onClick={onOpenPrompts}>
                  打开内部提示词
                </button>
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
