import React, { useEffect, useState } from 'react';
import { api } from '../api.mjs';
import Icon from './Icon.jsx';

export default function ProjectTrash({ project, busy, onClose, onRestore }) {
  const [trash, setTrash] = useState(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    api.projectTrash(project.id).then(value => {
      if (alive) { setTrash(value); setError(''); }
    }).catch(reason => { if (alive) setError(reason.message); });
    return () => { alive = false; };
  }, [project.id, revision]);
  const restore = async (kind, id) => {
    try {
      await onRestore(kind, id);
      setRevision(value => value + 1);
    } catch (reason) { setError(reason.message); }
  };
  return <div className="project-trash-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="project-trash-dialog" role="dialog" aria-modal="true" aria-labelledby="project-trash-title">
      <div className="project-trash-heading"><h2 id="project-trash-title">{project.name} · 回收站</h2>
        <button className="icon-button" type="button" onClick={onClose} disabled={busy} aria-label="关闭回收站"><Icon name="close" size={18} /></button></div>
      <p>恢复后回到当前项目，镜头 ID、已有引用和原文件保持保留。</p>
      {error && <p role="alert" className="asset-canvas-read-error">{error}<button className="button secondary" onClick={() => setRevision(value => value + 1)}>重试</button></p>}
      {!trash ? <p>正在读取回收站…</p> : <div className="project-trash-list">
        {!trash.shots.length && !trash.assets.length && <div className="asset-empty">回收站为空</div>}
        {[['shot', '镜头', trash.shots], ['asset', '图片', trash.assets]].map(([kind, label, items]) => items.map(item =>
          <div className="project-trash-item" key={`${kind}:${item.id}`}>
            <span className="project-trash-kind">{label}</span><strong>{item.title || item.name}</strong>
            <button className="button secondary" type="button" disabled={busy} onClick={() => restore(kind, item.id)} aria-label={`恢复${label} ${item.title || item.name}`}>恢复</button>
          </div>))}
      </div>}
      <div className="project-trash-footer"><button className="button secondary" type="button" disabled={busy} onClick={onClose}>关闭</button></div>
    </section>
  </div>;
}
