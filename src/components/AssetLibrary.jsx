import React, { useRef, useState } from 'react';
import Icon from './Icon.jsx';

export const roleLabels = {
  reference: '参考图',
  identity: '人物',
  costume: '服装',
  scene: '场景',
  composition: '构图',
  lighting: '布光',
  scene_result: '空景候选',
  actor_result: '人物候选',
};
const filters = [
  ['all', '全部'],
  ['identity', '人物'],
  ['scene', '场景'],
  ['composition', '构图'],
];

export default function AssetLibrary({
  assets,
  selectedAssetId,
  onSelectAsset,
  onUpload,
  onDeleteAsset,
  busy,
}) {
  const input = useRef(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const shown = assets.filter(
    (asset) =>
      (filter === 'all' ||
        asset.role === filter ||
        (filter === 'scene' && asset.role === 'scene_result')) &&
      asset.name.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <aside className="asset-panel panel-shell">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">ASSET LIBRARY</div>
          <h2>
            参考素材 <span className="count">{assets.length}</span>
          </h2>
        </div>
        <button
          className="icon-button"
          aria-label="导入参考图"
          title="导入参考图"
          onClick={() => input.current?.click()}
          disabled={busy}
        >
          <Icon name="plus" />
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={async (event) => {
          const files = [...event.target.files];
          event.target.value = '';
          if (files.length) await onUpload(files);
        }}
      />
      <button
        className="upload-button"
        onClick={() => input.current?.click()}
        disabled={busy}
      >
        <Icon name="upload" size={16} />
        <span>导入参考图</span>
        <span className="upload-hint">PNG / JPG</span>
      </button>
      <div className="search-field">
        <Icon name="search" size={15} />
        <input
          aria-label="搜索素材"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索素材名称"
        />
      </div>
      <div className="filter-row" aria-label="素材筛选">
        {filters.map(([id, label]) => (
          <button
            key={id}
            className={`filter-chip ${filter === id ? 'active' : ''}`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="library-caption">
        <span>
          {filter === 'all'
            ? '全部素材'
            : filters.find(([id]) => id === filter)?.[1]}
        </span>
        <span>{shown.length}</span>
      </div>
      <div className="asset-scroll">
        {shown.length ? (
          <div className="asset-grid">
            {shown.map((asset) => (
              <div className="asset-card-wrap" key={asset.id}>
              <button
                className={`asset-card ${selectedAssetId === asset.id ? 'selected' : ''}`}
                onClick={() => onSelectAsset(asset.id)}
                draggable
                onDragStart={(event) =>
                  event.dataTransfer.setData(
                    'application/x-tunseng-asset',
                    asset.id,
                  )
                }
              >
                <div className="asset-image">
                  <img
                    src={`/api/assets/${asset.id}/content`}
                    alt={asset.name}
                    loading="lazy"
                  />
                  <span className="asset-badge">
                    {roleLabels[asset.role] || '参考图'}
                  </span>
                </div>
                <span className="asset-name" title={asset.name}>
                  {asset.name}
                </span>
                <span className="asset-meta">
                  {asset.width} × {asset.height}
                </span>
              </button>
              <details className="asset-menu">
                <summary aria-label={`图片菜单 ${asset.name}`} title="图片菜单">···</summary>
                <button type="button" disabled={busy} onClick={event => {
                  event.currentTarget.closest('details').open = false;
                  onDeleteAsset(asset.id);
                }}>删除图片</button>
              </details>
              </div>
            ))}
          </div>
        ) : (
          <div className="asset-empty">
            <div className="empty-icon">
              <Icon name="image" size={22} />
            </div>
            <strong>{assets.length ? '没有找到素材' : '从参考图开始'}</strong>
            <span>
              {assets.length
                ? '换个关键词或筛选条件'
                : '导入人物、场景或构图参考'}
            </span>
          </div>
        )}
      </div>
      <div className="panel-note">
        <span className="note-dot" />
        <span>素材保存在本机项目中</span>
      </div>
    </aside>
  );
}
