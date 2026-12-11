import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.mjs';

export default function InternalPrompts({ onClose }) {
  const dialog = useRef(null);
  const [items, setItems] = useState(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const load = () => {
    setError('');
    api.internalPrompts().then(value => {
      setItems(value);
      setSelected(value[0]?.key || '');
    }).catch(reason => setError(reason.message));
  };
  useEffect(() => {
    dialog.current.showModal();
    load();
  }, []);
  const close = () => {
    if (!saving && (!dirty || window.confirm('有未保存的修改，确定关闭？'))) onClose();
  };
  const current = items?.find(item => item.key === selected);
  const edit = value => {
    setItems(items.map(item => item.key === selected ? { ...item, value } : item));
    setDirty(true);
    setMessage('');
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      setItems(await api.saveInternalPrompts(Object.fromEntries(items.map(item => [item.key, item.value]))));
      setDirty(false);
      setMessage('已保存，后续执行使用新提示词。');
    } catch (reason) { setError(reason.message); }
    finally { setSaving(false); }
  };
  return <dialog ref={dialog} className="internal-prompts-dialog" aria-labelledby="internal-prompts-title" onCancel={event => { event.preventDefault(); close(); }}>
    <div className="project-trash-heading">
      <h2 id="internal-prompts-title">内部提示词</h2>
      <button className="button secondary" onClick={close} disabled={saving}>关闭</button>
    </div>
    <p>全局设置，对所有项目生效。修改后点击保存；已有生成结果和任务记录保留。</p>
    {error && <p role="alert">{error}{!items && <button onClick={load}>重试</button>}</p>}
    {!items ? <p>正在读取…</p> : <>
      <label htmlFor="internal-prompt-select">选择规则</label>
      <select id="internal-prompt-select" value={selected} disabled={saving} onChange={event => setSelected(event.target.value)}>
        {items.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select>
      {current && <>
        <label htmlFor="internal-prompt-text">{current.label}</label>
        <textarea id="internal-prompt-text" value={current.value} maxLength={20000} disabled={saving} onChange={event => edit(event.target.value)} spellCheck={false} />
        {current.key === 'image.actor' && <p>请保留 {'{{sceneVersion}}'}，执行时自动填入已确认空景版本。</p>}
      </>}
      <div className="project-trash-footer">
        <span role="status">{message || (dirty ? '有未保存的修改' : '')}</span>
        <button className="button secondary" disabled={saving || !current} onClick={() => edit(current.defaultValue)}>恢复当前默认</button>
        <button className="button" disabled={saving || !dirty} onClick={save}>{saving ? '保存中…' : '保存全部修改'}</button>
      </div>
    </>}
  </dialog>;
}
