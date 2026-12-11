import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.mjs';
import './cineforge-workspace.css';

export default function CineForgeWorkspace({ project, onShowProjects, onCreateProject }) {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState('canvas');
  const [agentOpened, setAgentOpened] = useState(false);
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [state, setState] = useState({ loading: true });
  const canvasRef = useRef(null);
  const agentRef = useRef(null);
  const settingsRef = useRef(null);
  const viewRef = useRef('canvas');

  const notifyCanvas = useCallback(type => {
    if (!state.urls) return;
    const targetOrigin = new URL(state.urls.canvasUrl).origin;
    canvasRef.current?.contentWindow?.postMessage({ type }, targetOrigin);
  }, [state.urls]);

  const notifyAgent = useCallback(type => {
    if (!state.urls) return;
    const targetOrigin = new URL(state.urls.agentUrl).origin;
    agentRef.current?.contentWindow?.postMessage({ type }, targetOrigin);
  }, [state.urls]);

  const showView = useCallback((id, options = {}) => {
    const previous = viewRef.current;
    viewRef.current = id;
    if (id === 'agent') setAgentOpened(true);
    if (id === 'settings') setSettingsOpened(true);
    setView(id);
    if (id === 'canvas') {
      if (options.syncAgent || previous === 'agent') notifyCanvas('cineforge:sync-agent');
      if (previous === 'settings') notifyCanvas('cineforge:refresh-status');
    }
  }, [notifyCanvas]);

  useEffect(() => {
    let current = true;
    api.openCineForge(project.id)
      .then(urls => { if (current) setState({ urls }); })
      .catch(error => { if (current) setState({ error: error.message }); });
    return () => { current = false; };
  }, [project.id, attempt]);

  useEffect(() => {
    if (!state.urls) return;
    const canvasOrigin = new URL(state.urls.canvasUrl).origin;
    const studioOrigin = new URL(state.urls.agentUrl).origin;
    const receive = event => {
      const fromCanvas = event.origin === canvasOrigin && event.source === canvasRef.current?.contentWindow;
      const fromAgent = event.origin === studioOrigin && event.source === agentRef.current?.contentWindow;
      const fromSettings = event.origin === studioOrigin && event.source === settingsRef.current?.contentWindow;
      if (!fromCanvas && !fromAgent && !fromSettings) return;
      if (event.data?.type === 'cineforge:canvas') showView('canvas', { syncAgent: Boolean(event.data?.syncAgent) });
      if (event.data?.type === 'cineforge:agent') showView('agent');
      if (event.data?.type === 'cineforge:settings') showView('settings');
      if (event.data?.type === 'cineforge:agent-updated') notifyCanvas('cineforge:sync-agent');
      if (event.data?.type === 'cineforge:settings-updated') {
        notifyCanvas('cineforge:refresh-status');
        notifyAgent('cineforge:refresh-status');
      }
      if (fromCanvas && event.data?.type === 'cineforge:projects') onShowProjects();
      if (fromCanvas && event.data?.type === 'cineforge:new-project') onCreateProject();
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [state.urls, showView, notifyCanvas, notifyAgent, onShowProjects, onCreateProject]);

  const views = [
    ['canvas', 'CineForge 创作画布'],
    ['agent', '创作 Agent'],
    ['settings', '模型 API'],
  ];

  return (
    <section className="cineforge-workspace" aria-label="CineForge 工作区">
      <header className="cineforge-workspace-bar">
        <strong>{project.name}</strong>
        <nav aria-label="CineForge 工作区视图">
          {views.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} disabled={!state.urls} onClick={() => showView(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      {state.loading && <p role="status">正在启动本地画布…</p>}
      {state.error && (
        <div className="cineforge-workspace-error">
          <p role="alert">{state.error}</p>
          <button type="button" onClick={() => { setState({ loading: true }); setAttempt(value => value + 1); }}>重试</button>
        </div>
      )}
      {state.urls && views.map(([id, label]) => (
        (id === 'canvas' || view === id || (id === 'settings' && settingsOpened) || (id === 'agent' && agentOpened)) && (
          <iframe
            key={id}
            ref={id === 'canvas' ? canvasRef : id === 'agent' ? agentRef : settingsRef}
            title={label}
            src={state.urls[`${id}Url`]}
            hidden={view !== id}
            allow="clipboard-read; clipboard-write; fullscreen"
          />
        )
      ))}
    </section>
  );
}
