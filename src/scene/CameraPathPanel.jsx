import React, { useEffect, useRef, useState } from 'react';

function PathNumber({ label, value, onChange, min, max }) {
  const [text, setText] = useState(String(value));
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setText(String(value)); }, [value]);
  const finish = () => {
    editing.current = false;
    const number = Number(text);
    if (!text.trim() || !Number.isFinite(number) || number < min || number > max) setText(String(value));
    else if (number !== value) onChange(number);
  };
  return <label className="path-field">{label}<input aria-label={label} type="text" inputMode="decimal" value={text}
    onFocus={() => { editing.current = true; }} onChange={(event) => setText(event.target.value)} onBlur={finish}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>;
}

export default function CameraPathPanel({ draft, targets, onChange, onTarget, drawing, previewing, previewActive, onRedraw, onUndo, canUndo,
  onPreview, onStop, onSave, onExit, valid, error, dirty, locked }) {
  if (!draft) return null;
  return <aside className="scene-controls path-panel">
    <div className="control-heading"><span>手绘拍摄轨道</span><span>{dirty ? '草稿' : '已保存'}</span></div>
    <p className="control-help">{drawing ? '从当前机位标记开始按住左键画线。松手后自动平滑。' : '拖动金色控制点调整路线；起点固定在起始机位。'}</p>
    <div className="path-actions"><button className="button secondary compact" onClick={onRedraw} disabled={locked}>重新画线</button><button className="button ghost compact" onClick={onUndo} disabled={!canUndo || locked}>撤销轨道修改</button></div>
    <span className="quiet">{Math.max(0, draft.points.length - 1)} 段 · {draft.points.length} 个控制点</span>
    <div className="control-divider" />
    <PathNumber label="轨道时长（秒）" value={draft.durationSeconds} min={0.5} max={30} onChange={(durationSeconds) => onChange({ durationSeconds })} />
    <PathNumber label="轨道高度（米）" value={draft.height} min={-100} max={1000} onChange={(height) => onChange({ height })} />
    <label className="path-field">镜头朝向<select aria-label="轨道镜头朝向" value={draft.orientation} onChange={(event) => onChange({ orientation: event.target.value })}>
      <option value="fixed">保持当前朝向</option><option value="target">锁定人物／目标</option><option value="forward">沿路线向前看</option>
    </select></label>
    {draft.orientation === 'target' && <>
      <label className="path-field">拍摄目标<select aria-label="轨道拍摄目标" value={draft.targetName || ''} onChange={(event) => onTarget(event.target.value)}>
        <option value="">指定目标点</option>{targets.map((target, index) => <option value={target.name} key={target.name}>{target.role === 'actor' ? '人物' : '道具'} {index + 1}</option>)}
      </select></label>
      {!draft.targetName && ['X', 'Y', 'Z'].map((axis, index) => <PathNumber key={axis} label={`目标 ${axis}`} value={draft.target?.[index] ?? 0} min={-10000} max={10000} onChange={(number) => onChange({ target: (draft.target || [0, 0, 0]).map((value, i) => i === index ? number : value) })} />)}
    </>}
    <p className="control-help">沿路线匀速走完设定时长。预览可拖动下方时间线，保存后应用到 Blender。</p>
    {error && <p className="path-error" role="alert">{error}</p>}
    <button className="button secondary full" disabled={!valid || locked} onClick={previewing ? onStop : onPreview}>{previewing ? '停止预览' : '预览轨道'}</button>
    {previewActive && !previewing && <button className="button ghost full" disabled={locked} onClick={onStop}>停止预览</button>}
    <button className="button primary full" disabled={!valid || locked} onClick={onSave}>保存轨道</button>
    <button className="button ghost full" disabled={locked} onClick={onExit}>退出轨道编辑</button>
  </aside>;
}
