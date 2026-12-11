import React, { useEffect, useState } from 'react';
import Icon from './Icon.jsx';

export default function CompareModal({
  open,
  title,
  items = [],
  initialLeftId = '',
  initialRightId = '',
  kind = '',
  canApproveScene = false,
  canApproveActor = false,
  busy = false,
  onSetScene,
  onSetActor,
  onApproveScene,
  onApproveActor,
  onClose,
}) {
  const [mode, setMode] = useState(items.length >= 2 ? 'side' : 'single');
  const [leftId, setLeftId] = useState(initialLeftId || items[0]?.assetId || '');
  const [rightId, setRightId] = useState(initialRightId || items[1]?.assetId || items[0]?.assetId || '');
  const [overlayAlpha, setOverlayAlpha] = useState(50);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (!open) return;
    setLeftId(initialLeftId || items[0]?.assetId || '');
    setRightId(initialRightId || items[1]?.assetId || items[0]?.assetId || '');
    setMode(items.length >= 2 && (initialRightId || items.length > 1) ? 'side' : 'single');
    setZoom(1);
  }, [open, initialLeftId, initialRightId, items]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const leftItem = items.find(item => item.assetId === leftId) || items[0] || null;
  const rightItem = items.find(item => item.assetId === rightId) || items[1] || leftItem;

  return (
    <div
      className="compare-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        className="compare-modal"
        role="dialog"
        aria-modal="true"
        aria-label="画面对比与大图预览"
      >
        <header className="compare-modal-head">
          <div>
            <strong>{title || '画面对比与大图预览'}</strong>
            <span>{items.length} 份可选画面</span>
          </div>
          <div className="compare-mode-tabs" role="group" aria-label="对比模式">
            <button
              type="button"
              className={`button ${mode === 'single' ? 'primary' : 'secondary'}`}
              onClick={() => setMode('single')}
            >
              单图精看
            </button>
            <button
              type="button"
              className={`button ${mode === 'side' ? 'primary' : 'secondary'}`}
              disabled={items.length < 2}
              onClick={() => setMode('side')}
            >
              并排对比
            </button>
            <button
              type="button"
              className={`button ${mode === 'overlay' ? 'primary' : 'secondary'}`}
              disabled={items.length < 2}
              onClick={() => setMode('overlay')}
            >
              叠图透视
            </button>
          </div>
          <div className="compare-zoom-controls">
            {[1, 1.5, 2].map(factor => (
              <button
                key={factor}
                type="button"
                className={`button ${zoom === factor ? 'primary' : 'secondary'}`}
                onClick={() => setZoom(factor)}
              >
                {factor === 1 ? '适应' : `${factor * 100}%`}
              </button>
            ))}
            <button
              type="button"
              className="icon-button small"
              aria-label="关闭对比弹窗"
              onClick={onClose}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </header>

        <div className="compare-selectors">
          <label>
            <span>{mode === 'single' ? '查看画面' : '基准 A'}</span>
            <select value={leftItem?.assetId || ''} onChange={e => setLeftId(e.target.value)}>
              {items.map(item => (
                <option key={item.assetId} value={item.assetId}>
                  {item.label ? `${item.label} · ` : ''}{item.name || item.assetId}{item.isCurrent ? ' (当前)' : ''}
                </option>
              ))}
            </select>
          </label>
          {mode !== 'single' && (
            <label>
              <span>对照 B</span>
              <select value={rightItem?.assetId || ''} onChange={e => setRightId(e.target.value)}>
                {items.map(item => (
                  <option key={item.assetId} value={item.assetId}>
                    {item.label ? `${item.label} · ` : ''}{item.name || item.assetId}{item.isCurrent ? ' (当前)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mode === 'overlay' && (
            <label className="compare-alpha-control">
              <span>B 叠图透明度 {overlayAlpha}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={overlayAlpha}
                onChange={e => setOverlayAlpha(Number(e.target.value))}
              />
            </label>
          )}
        </div>

        <div className={`compare-stage compare-stage-${mode}`}>
          {mode === 'single' && leftItem && (
            <figure className="compare-pane">
              <div className="compare-img-scroll">
                <img
                  src={leftItem.image}
                  alt={leftItem.name || '预览'}
                  style={{ transform: `scale(${zoom})` }}
                />
              </div>
              <figcaption>{leftItem.name} · {leftItem.detail || ''}</figcaption>
            </figure>
          )}

          {mode === 'side' && leftItem && rightItem && (
            <>
              <figure className="compare-pane">
                <div className="compare-img-scroll">
                  <img
                    src={leftItem.image}
                    alt={leftItem.name || '基准 A'}
                    style={{ transform: `scale(${zoom})` }}
                  />
                </div>
                <figcaption>A · {leftItem.name} {leftItem.detail ? `(${leftItem.detail})` : ''}</figcaption>
              </figure>
              <figure className="compare-pane">
                <div className="compare-img-scroll">
                  <img
                    src={rightItem.image}
                    alt={rightItem.name || '对照 B'}
                    style={{ transform: `scale(${zoom})` }}
                  />
                </div>
                <figcaption>B · {rightItem.name} {rightItem.detail ? `(${rightItem.detail})` : ''}</figcaption>
              </figure>
            </>
          )}

          {mode === 'overlay' && leftItem && rightItem && (
            <figure className="compare-pane compare-overlay-pane">
              <div className="compare-img-scroll compare-overlay-box">
                <img
                  className="compare-overlay-base"
                  src={leftItem.image}
                  alt={leftItem.name || '基准 A'}
                  style={{ transform: `scale(${zoom})` }}
                />
                <img
                  className="compare-overlay-top"
                  src={rightItem.image}
                  alt={rightItem.name || '对照 B'}
                  style={{ opacity: overlayAlpha / 100, transform: `scale(${zoom})` }}
                />
              </div>
              <figcaption>
                底图 A: {leftItem.name} · 顶图 B ({overlayAlpha}%): {rightItem.name}
              </figcaption>
            </figure>
          )}
        </div>

        <footer className="compare-modal-foot">
          <div className="compare-foot-meta">
            {leftItem?.image && (
              <a className="button secondary" href={leftItem.image} target="_blank" rel="noreferrer">
                打开 A 原图
              </a>
            )}
            {mode !== 'single' && rightItem?.image && rightItem.assetId !== leftItem?.assetId && (
              <a className="button secondary" href={rightItem.image} target="_blank" rel="noreferrer">
                打开 B 原图
              </a>
            )}
          </div>
          <div className="compare-foot-actions">
            {leftItem && !leftItem.isCurrent && kind === 'scene' && onSetScene && (
              <button type="button" className="button secondary" disabled={busy} onClick={() => onSetScene(leftItem.assetId)}>
                选用 A 为空景候选
              </button>
            )}
            {leftItem && !leftItem.isCurrent && kind === 'actor' && onSetActor && (
              <button type="button" className="button secondary" disabled={busy} onClick={() => onSetActor(leftItem.assetId)}>
                选用 A 为人物候选
              </button>
            )}
            {canApproveScene && onApproveScene && (
              <button type="button" className="button primary" disabled={busy} onClick={onApproveScene}>
                ✓ 确认当前空景
              </button>
            )}
            {canApproveActor && onApproveActor && (
              <button type="button" className="button primary" disabled={busy} onClick={onApproveActor}>
                ✓ 确认当前成图
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
