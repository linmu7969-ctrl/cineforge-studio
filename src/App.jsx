import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './components/Icon.jsx';
import AssetCanvas from './components/AssetCanvas.jsx';
import CanvasRail from './components/CanvasRail.jsx';
import ShotDrawer from './components/ShotDrawer.jsx';
import ProjectTrash from './components/ProjectTrash.jsx';
import InternalPrompts from './components/InternalPrompts.jsx';
import CineForgeWorkspace from './components/CineForgeWorkspace.jsx';
import { api } from './api.mjs';
import { createSelectionScope } from './project-state.mjs';

const emptyCapabilities = {
  codex: { ready: false, detail: '等待检测' },
  browser: { ready: false, detail: '等待检测' },
  blender: { ready: false, detail: '等待检测' },
};

export default function App() {
  const [cineforgeOpen, setCineForgeOpen] = useState(() => new URLSearchParams(location.search).get('workspace') !== 'classic');
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [canvasAssets, setCanvasAssets] = useState([]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [canvasRevision, setCanvasRevision] = useState(0);
  const [projectCreateOpen, setProjectCreateOpen] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectCreateError, setProjectCreateError] = useState('');

  const [shots, setShots] = useState([]);
  const [assets, setAssets] = useState([]);
  const [shot, setShot] = useState(null);
  const [box, setBox] = useState(null);
  const [selectedAssetId, setSelectedAssetId] = useState('');
  const [stage, setStage] = useState('brief');

  // Fullscreen TapNow workspace state: left rail drawer + right slide-over ShotDrawer
  const [railPanel, setRailPanel] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState('inspector');
  const [focusRequest, setFocusRequest] = useState(null);

  const [capabilities, setCapabilities] = useState(emptyCapabilities);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [assetPickerRole] = useState('reference');
  const [connectingBlender, setConnectingBlender] = useState(false);
  const [savingWhitebox, setSavingWhitebox] = useState(false);

  const noticeTimer = useRef(null);
  const shotRef = useRef(null);
  const projectRef = useRef(null);
  const shotIdRef = useRef(null);
  const scope = useRef(createSelectionScope());
  const projectLayouts = useRef(new Map());
  const projectDialog = useRef(null);

  useEffect(() => {
    if (!projectCreateOpen) return;
    const dialog = projectDialog.current;
    dialog.showModal();
    return () => dialog.close();
  }, [projectCreateOpen]);

  if (project && !projectLayouts.current.has(project.id)) {
    projectLayouts.current.set(project.id, { positions: {}, queue: Promise.resolve(), version: 0, status: '布局按项目保存' });
  }

  const busyRef = useRef(false);
  busyRef.current = busy || savingWhitebox;
  shotRef.current = shot;

  const selectedAsset = assets.find(item => item.id === selectedAssetId) || null;
  const editorCatalog = new Map([...canvasAssets, ...(shot?.references || []), ...assets].map(item => [item.id, item]));
  for (const [id, name] of [[shot?.sceneAssetId, '已保存空景'], [shot?.actorAssetId, '已保存人物成图']]) {
    if (id && !editorCatalog.has(id)) editorCatalog.set(id, { id, name });
  }
  const editorAssets = [...editorCatalog.values()];

  const tell = useCallback((text, error = false) => {
    clearTimeout(noticeTimer.current);
    setNotice({ text, error });
    noticeTimer.current = setTimeout(() => setNotice(null), error ? 9000 : 5000);
  }, []);

  const fail = useCallback(error => tell(error?.message || '操作失败，请重试', true), [tell]);

  const refreshStatus = useCallback(async () => {
    try {
      setCapabilities(await api.status());
    } catch {
      setCapabilities(emptyCapabilities);
    }
  }, []);

  const refreshAssets = useCallback(async () => {
    const id = projectRef.current?.id;
    if (!id) return [];
    const token = scope.current.capture('assets');
    const value = await api.assets(id);
    if (scope.current.isCurrent(token)) setAssets(value);
    return value;
  }, []);

  const refreshShots = useCallback(async () => {
    const id = projectRef.current?.id;
    if (!id) return [];
    const token = scope.current.capture('shots');
    const value = await api.shots(id);
    if (scope.current.isCurrent(token)) setShots(value);
    return value;
  }, []);

  const loadShot = useCallback(async (id) => {
    if (shotIdRef.current !== id) return null;
    const token = scope.current.capture('detail', true);
    const detail = await api.shot(id);
    if (!scope.current.isCurrent(token)) return null;
    setShot(detail);
    shotRef.current = detail;
    try {
      const nextBox = await api.whitebox(id);
      if (scope.current.isCurrent(token)) setBox(nextBox);
    } catch (error) {
      if (!scope.current.isCurrent(token)) return null;
      if (error.status === 404) setBox(null);
      else throw error;
    }
    return scope.current.isCurrent(token) ? detail : null;
  }, []);

  const selectShot = useCallback((id) => {
    scope.current.selectShot(id);
    shotIdRef.current = id;
    shotRef.current = null;
    setShot(null);
    setBox(null);
    setSelectedAssetId('');
    return id ? loadShot(id) : Promise.resolve(null);
  }, [loadShot]);

  const loadProject = useCallback(async (next) => {
    scope.current.selectProject(next.id);
    projectRef.current = next;
    shotRef.current = null;
    shotIdRef.current = null;
    const token = scope.current.capture('project');
    setProject(next);
    setShots([]);
    setAssets([]);
    setCanvasAssets([]);
    setShot(null);
    setBox(null);
    setSelectedAssetId('');
    setTrashOpen(false);
    setDrawerOpen(false);
    setStage('brief');
    setDrawerTab('inspector');
    setLoaded(false);
    try {
      const [allShots, allAssets] = await Promise.all([api.shots(next.id), api.assets(next.id)]);
      if (!scope.current.isCurrent(token)) return;
      setShots(allShots);
      setAssets(allAssets);
      if (allShots[0]) await selectShot(allShots[0].id);
    } catch (error) {
      if (scope.current.isCurrent(token)) fail(error);
    } finally {
      if (scope.current.isCurrent(token)) setLoaded(true);
    }
  }, [selectShot, fail]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const allProjects = await api.projects();
        if (cancelled) return;
        setProjects(allProjects);
        let saved;
        const requested = new URLSearchParams(location.search).get('project');
        try { saved = localStorage.getItem('tunseng-project'); } catch { /* Use first project */ }
        if (requested && allProjects.some(item => item.id === requested)) saved = requested;
        const initial = allProjects.find(item => item.id === saved) || allProjects[0];
        if (initial) await loadProject(initial);
      } catch (error) {
        if (!cancelled) fail(error);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    refreshStatus();
    const interval = setInterval(refreshStatus, 30_000);
    const browserInterval = setInterval(async () => {
      try {
        const browser = await api.browserStatus();
        setCapabilities(current => ({ ...current, browser }));
      } catch {
        /* Retry on next poll */
      }
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      clearInterval(browserInterval);
      clearTimeout(noticeTimer.current);
    };
  }, [loadProject, refreshStatus, fail]);

  const perform = useCallback(
    async (task, success) => {
      scope.current.invalidateReads();
      busyRef.current = true;
      setBusy(true);
      try {
        const value = await task();
        if (success) tell(success);
        return value;
      } catch (error) {
        fail(error);
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [fail, tell],
  );

  const quiet = promise => promise.catch(() => {});

  const reload = useCallback(async () => {
    const id = shotIdRef.current;
    await Promise.all([refreshAssets(), refreshShots()]);
    if (id) await loadShot(id);
    setCanvasRevision(value => value + 1);
  }, [refreshAssets, refreshShots, loadShot]);

  useEffect(() => {
    if (!project?.id) return undefined;
    const projectId = project.id;
    let reading = false;
    const interval = setInterval(async () => {
      if (busyRef.current || reading) return;
      reading = true;
      const id = shotIdRef.current;
      const token = scope.current.capture('detail', true);
      try {
        const [detail, allAssets, allShots] = await Promise.all([
          id ? api.shot(id) : null,
          api.assets(projectId),
          api.shots(projectId),
        ]);
        if (!scope.current.isCurrent(token) || busyRef.current) return;
        if (detail && detail.updatedAt < shotRef.current?.updatedAt) return;
        if (detail && detail.sceneVersion !== shotRef.current?.sceneVersion) {
          try {
            const next = await api.whitebox(id);
            if (!scope.current.isCurrent(token) || busyRef.current) return;
            setBox(old => (old?.revision === next?.revision ? old : next));
          } catch (error) {
            if (!scope.current.isCurrent(token)) return;
            if (error.status === 404) setBox(null);
            else throw error;
          }
        }
        if (!scope.current.isCurrent(token) || busyRef.current) return;
        setShot(old => (JSON.stringify(old) === JSON.stringify(detail) ? old : detail));
        setAssets(old => (JSON.stringify(old) === JSON.stringify(allAssets) ? old : allAssets));
        setShots(old => (JSON.stringify(old) === JSON.stringify(allShots) ? old : allShots));
      } catch {
        /* Keep page usable on transient disconnect */
      } finally {
        reading = false;
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [project?.id]);

  const switchProject = (id) => {
    const next = projects.find(item => item.id === id);
    if (!next || next.id === projectRef.current?.id || busyRef.current) return;
    try { localStorage.setItem('tunseng-project', id); } catch { /* Selection still works */ }
    quiet(perform(() => loadProject(next)));
  };

  const createProject = (event) => {
    event.preventDefault();
    const name = projectName.trim();
    if (!name || busyRef.current) return;
    setProjectCreateError('');
    quiet(perform(async () => {
      const created = await api.createProject({ name });
      setProjects(await api.projects());
      try { localStorage.setItem('tunseng-project', created.id); } catch { /* Selection still works */ }
      await loadProject(created);
      setProjectCreateOpen(false);
    }, '项目已建立').catch(error => setProjectCreateError(error.message)));
  };

  const createShot = () =>
    quiet(perform(async () => {
      const created = await api.createShot({
        projectId: projectRef.current.id,
        title: `镜头 ${String(shots.length + 1).padStart(2, '0')}`,
        aspect: '9:16',
      });
      await refreshShots();
      await selectShot(created.id);
      setCanvasRevision(value => value + 1);
      setStage('brief');
      setDrawerTab('inspector');
      setDrawerOpen(true);
    }, '镜头草稿已建立'));

  const switchShot = (id) =>
    quiet(perform(async () => {
      await selectShot(id);
      setStage('brief');
    }));

  const upload = (files) =>
    quiet(perform(async () => {
      let last;
      for (const file of files) last = await api.upload(file, assetPickerRole, projectRef.current.id);
      await refreshAssets();
      if (last) setSelectedAssetId(last.id);
      setStage('references');
      setCanvasRevision(value => value + 1);
    }, `已导入 ${files.length} 张参考图`));

  const deleteShot = (id) => {
    if (busyRef.current) return;
    const target = shots.find(item => item.id === id);
    if (!target || !window.confirm(`将镜头「${target.title}」移入回收站？镜头内容和原文件会保留，可在项目回收站恢复。`)) return;
    quiet(perform(async () => {
      await api.deleteShot(id);
      const remaining = await refreshShots();
      if (shotIdRef.current === id) {
        await selectShot(remaining[0]?.id || null);
        setStage('brief');
      }
      setCanvasRevision(value => value + 1);
      if (!remaining.length) setDrawerOpen(false);
    }, '镜头已移入回收站'));
  };

  const deleteAsset = (id) => {
    if (busyRef.current) return;
    const target = assets.find(item => item.id === id);
    if (!target || !window.confirm(`将图片「${target.name}」移入回收站？已有镜头中的引用和原文件会保留，可在项目回收站恢复。`)) return;
    quiet(perform(async () => {
      await api.deleteAsset(id);
      if (selectedAssetId === id) setSelectedAssetId('');
      await refreshAssets();
      setCanvasRevision(value => value + 1);
    }, '图片已移入回收站'));
  };

  const restore = (kind, id) => perform(async () => {
    await (kind === 'shot' ? api.restoreShot(id) : api.restoreAsset(id));
    const [allShots] = await Promise.all([refreshShots(), refreshAssets()]);
    if (!shotIdRef.current && allShots[0]) await selectShot(allShots[0].id);
    setCanvasRevision(value => value + 1);
  }, '已从回收站恢复');

  const saveShot = (draft) =>
    perform(async () => {
      await api.updateShot(shot.id, draft);
      await Promise.all([loadShot(shot.id), refreshShots()]);
      setCanvasRevision(value => value + 1);
    }, '镜头设置已保存');

  const resolveRun = (runId, resolution) => {
    const message = resolution === 'not_submitted'
      ? '已经检查原对话，确认这个请求从未提交？'
      : '已经检查原对话，确认这个请求明确失败且没有生成可用图片？';
    if (!window.confirm(message)) return;
    quiet(perform(async () => {
      await api.resolveRun(runId, resolution);
      await reload();
    }, '核对状态已记录，可手动开始新任务'));
  };

  const cancelShotTasks = () => {
    if (!shot || busyRef.current) return;
    if (!window.confirm(`取消「${shot.title}」的待完成生图任务，并停止首尾帧自动制作？历史与已有素材会保留。已提交到 GPT 的生成可能继续。`)) return;
    const id = shot.id;
    quiet(perform(async () => {
      const result = await api.cancelShotTasks(id);
      await reload();
      await refreshStatus();
      tell(result.finishing
        ? '任务已取消，当前网页操作收尾后即可开始新任务'
        : result.cancelled || result.stoppedSequence
          ? '待完成任务已取消，可以重新编辑或开始新任务'
          : '本镜头没有待完成的生图任务');
    }));
  };

  const link = (assetId, role) =>
    quiet(perform(async () => {
      await api.linkAsset(shot.id, assetId, role);
      await reload();
    }, '参考用途已绑定'));

  const unlink = (assetId, role) =>
    quiet(perform(async () => {
      await api.unlinkAsset(shot.id, assetId, role);
      await reload();
    }, '已移除这个用途'));

  const saveLayout = useCallback((positions) => {
    if (!shotRef.current) return;
    const id = shotRef.current.id;
    setShot(old => (old?.id === id ? { ...old, nodeLayout: positions } : old));
    api.saveLayout(id, positions).catch(fail);
  }, [fail]);

  const createWhitebox = async () =>
    perform(async () => {
      const created = await api.createWhitebox(shot.id);
      setBox(created);
      await Promise.all([loadShot(shot.id), refreshShots()]);
      setCanvasRevision(value => value + 1);
      setDrawerTab('whitebox');
      setDrawerOpen(true);
      setStage('whitebox');
      return created;
    }, '白膜已创建，可调整机位');

  const openWhitebox = () =>
    box ? (setDrawerTab('whitebox'), setDrawerOpen(true), setStage('whitebox')) : quiet(createWhitebox());

  const changeWhitebox = async (method, body, success, onSaved) => {
    setSavingWhitebox(true);
    try {
      const next = await method(shot.id, body);
      onSaved?.(next);
      setBox(next);
      await Promise.all([loadShot(shot.id), refreshShots()]);
      setCanvasRevision(value => value + 1);
      if (success) tell(success);
      return next;
    } catch (error) {
      fail(error);
      throw error;
    } finally {
      setSavingWhitebox(false);
    }
  };

  const moveObject = (objectName, transform, onSaved) =>
    changeWhitebox(api.transform, { expectedRevision: box.revision, objectName, transform }, null, onSaved);

  const setTracks = (tracks, cameraPath) =>
    changeWhitebox(api.tracks, { expectedRevision: box.revision, tracks, ...(cameraPath === undefined ? {} : { cameraPath }) }, null);

  const addObject = (role) =>
    changeWhitebox(api.addObject, { expectedRevision: box.revision, role }, role === 'actor' ? '已添加人物占位' : '已添加道具');

  const adoptExternal = () => {
    if (!window.confirm('采用 Blender 中的外部修改？这会产生新白膜版本，并要求重新确认空景。')) return;
    quiet(perform(async () => {
      const next = await api.adopt(shot.id, box.revision);
      setBox(next);
      await reload();
    }, '已采用 Blender 中的修改'));
  };

  const capture = (frame, showActors) =>
    quiet(perform(async () => {
      const asset = await api.capture(shot.id, { expectedRevision: box.revision, frame, showActors });
      await api.linkAsset(shot.id, asset.id, 'composition');
      await reload();
      setSelectedAssetId(asset.id);
    }, showActors ? '人物站位参考已加入素材' : '白膜空景参考已加入素材'));

  const setScene = (assetId) =>
    quiet(perform(async () => {
      if (!assetId) throw new Error('请先选择一张图片');
      const asset = assets.find(item => item.id === assetId);
      await api.setScene(shot.id, { assetId, frame: asset?.provenance?.frame ?? 0, expectedVersion: shot.sceneVersion });
      await reload();
      setStage('approval');
    }, '已设置空景候选，请检查后确认'));

  const setActor = (assetId) =>
    quiet(perform(async () => {
      if (!assetId) throw new Error('请先选择一张图片');
      await api.setActor(shot.id, { assetId, expectedVersion: shot.sceneVersion });
      await reload();
    }, '已切换当前人物候选图'));

  const approveScene = () =>
    quiet(perform(async () => {
      await api.approveScene(shot.id, shot.sceneVersion);
      await reload();
      setStage('actor');
    }, '空景已确认，可以进行人物入景'));

  const approveActor = () =>
    quiet(perform(async () => {
      await api.approveActor(shot.id, shot.actorAssetId, shot.sceneVersion);
      await reload();
      setStage('output');
    }, '成图已确认'));

  const run = (kind, count = 1) =>
    quiet(perform(async () => {
      await api.run(shot.id, kind, count);
      await Promise.all([reload(), refreshStatus()]);
    }, count > 1 ? `已同时提交 ${count} 份生图任务` : '任务已提交'));

  const saveBrowserConcurrency = (maxConcurrent) =>
    quiet(perform(async () => {
      await api.saveBrowserConfig({ maxConcurrent });
      const browser = await api.browserStatus();
      setCapabilities(current => ({ ...current, browser }));
    }, `同时生图上限已调整为 ${maxConcurrent} 份`));

  const copyTask = async (kind) => {
    const action = kind === 'scene' ? '空景生成' : '人物入景';
    const instruction = `请使用当前桌面的 Codex、普通 ChatGPT 对话框和 tunseng-workbench MCP，读取并执行镜头 ${shot.id} 的${action}任务。按已绑定参考图用途处理；领取任务后单次提交，结果下载到工作台 data/incoming 并登记。${kind === 'scene' ? '完成空景后等待我在工作台确认。' : (!shot.scenePrompt?.trim() && !shot.sceneAssetId ? '场景未填写，使用纯白背景直接生成人物，完成后等待我审核人物图。' : '使用已确认空景，完成后等待我审核人物图。')}如果浏览器工具不可用，请说明实际阻塞，不要改用其他生图服务。`;
    try {
      await navigator.clipboard.writeText(instruction);
      tell('任务指令已复制，请粘贴到当前 Codex 对话');
    } catch {
      window.prompt('请复制下面的任务指令：', instruction);
    }
  };

  const connectBrowser = async () => {
    if (capabilities.browser?.state === 'connecting') return;
    setCapabilities(current => ({ ...current, browser: { ready: false, state: 'connecting', detail: '正在连接 GPT 网页…' } }));
    try {
      const browser = await api.connectBrowser();
      setCapabilities(current => ({ ...current, browser }));
      tell(browser.ready ? 'GPT 网页已连接' : browser.state === 'connecting' ? '正在连接 GPT 网页，状态将自动更新' : browser.detail);
    } catch (error) {
      setCapabilities(current => ({ ...current, browser: { ready: false, state: 'connection_failed', detail: error.message } }));
      fail(error);
    }
  };

  const connectBlender = async () => {
    if (connectingBlender) return;
    setConnectingBlender(true);
    try {
      const blender = await api.connectBlender();
      setCapabilities(current => ({ ...current, blender }));
      tell(blender.detail, !blender.ready);
    } catch (error) {
      setCapabilities(current => ({ ...current, blender: { ready: false, detail: error.message } }));
      fail(error);
    } finally {
      setConnectingBlender(false);
    }
  };

  const disconnectBrowser = () =>
    quiet(perform(async () => {
      const browser = await api.disconnectBrowser();
      setCapabilities(current => ({ ...current, browser }));
    }, '已断开扩展连接，GPT 标签页保持打开'));

  const recoverRun = (id) =>
    quiet(perform(async () => {
      await api.recoverRun(id);
      await reload();
    }, '正在核对原网页，不会重新提交'));

  const mapViewToTab = (nextView) => {
    if (['whitebox', 'sequence', 'video', 'wan3', 'flow'].includes(nextView)) return nextView;
    return 'inspector';
  };

  const navigateAssets = useCallback(({ shotId, view: nextView, stage: nextStage, assetId }) => {
    if (busyRef.current || !shotId) return;
    perform(async () => {
      if (shotIdRef.current !== shotId && !(await selectShot(shotId))) return;
      setDrawerTab(mapViewToTab(nextView));
      setStage(nextStage || 'brief');
      if (assetId) setSelectedAssetId(assetId);
      setDrawerOpen(true);
    }).catch(() => {});
  }, [perform, selectShot]);

  const updateShotById = (targetShotId, draft) =>
    quiet(perform(async () => {
      await api.updateShot(targetShotId, draft);
      await reload();
    }, '镜头设置已保存'));

  const duplicateShotById = (targetShotId) =>
    quiet(perform(async () => {
      const created = await api.duplicateShot(targetShotId);
      await refreshShots();
      await selectShot(created.id);
      setCanvasRevision(value => value + 1);
      return created;
    }, '已复制镜头草稿'));

  const linkAssetForShot = (targetShotId, assetId, role) =>
    quiet(perform(async () => {
      await api.linkAsset(targetShotId, assetId, role);
      await reload();
      return true;
    }, '参考用途已绑定'));

  const unlinkAssetForShot = (targetShotId, assetId, role) =>
    quiet(perform(async () => {
      await api.unlinkAsset(targetShotId, assetId, role);
      await reload();
    }, '已解除参考绑定'));

  const batchLinkAssetForProject = (projectId, body) =>
    quiet(perform(async () => {
      const res = await api.batchLinkAsset(projectId, body);
      await reload();
      return res;
    }, '已批量绑定参考图'));

  const resolveShotVersion = async (targetShotId) => {
    const cached = shots.find(item => item.id === targetShotId);
    if (cached && targetShotId !== shotRef.current?.id) return cached;
    return targetShotId === shotRef.current?.id && shotRef.current ? shotRef.current : api.shot(targetShotId);
  };

  const setSceneForShot = (targetShotId, assetId) =>
    quiet(perform(async () => {
      if (!assetId) throw new Error('请先选择一张图片');
      const [target, asset] = [await resolveShotVersion(targetShotId), assets.find(item => item.id === assetId)];
      await api.setScene(targetShotId, {
        assetId,
        frame: asset?.provenance?.frame ?? 0,
        expectedVersion: target.sceneVersion,
      });
      await reload();
    }, '已切换空景候选'));

  const setActorForShot = (targetShotId, assetId) =>
    quiet(perform(async () => {
      if (!assetId) throw new Error('请先选择一张图片');
      const target = await resolveShotVersion(targetShotId);
      await api.setActor(targetShotId, { assetId, expectedVersion: target.sceneVersion });
      await reload();
    }, '已切换人物候选'));

  const approveSceneForShot = (targetShotId) =>
    quiet(perform(async () => {
      const target = await resolveShotVersion(targetShotId);
      await api.approveScene(targetShotId, target.sceneVersion);
      await reload();
    }, '空景已确认，可以进行人物入景'));

  const approveActorForShot = (targetShotId) =>
    quiet(perform(async () => {
      const target = await resolveShotVersion(targetShotId);
      await api.approveActor(targetShotId, target.actorAssetId, target.sceneVersion);
      await reload();
    }, '成图已确认'));

  const runShotById = (targetShotId, kind, count = 1) =>
    quiet(perform(async () => {
      await api.run(targetShotId, kind, count);
      await Promise.all([reload(), refreshStatus()]);
    }, count > 1 ? `已同时提交 ${count} 份生图任务` : '任务已提交'));

  const saveCanvasPrefsForProject = useCallback((projectId, prefs) => {
    api.saveProjectCanvasPrefs(projectId, prefs)
      .then(updated => setProject(old => (old?.id === projectId ? { ...old, ...updated } : old)))
      .catch(() => { /* Keep local UI preferences if endpoint unavailable */ });
  }, []);

  const handleSelectAssetOnCanvas = useCallback((id) => {
    setSelectedAssetId(id);
    setStage('references');
    setDrawerTab('inspector');
    if (shotRef.current) setDrawerOpen(true);
  }, []);

  const handleSelectAssetInRail = useCallback((id) => {
    setSelectedAssetId(id);
    setStage('references');
    setFocusRequest({ type: 'asset', id, seq: Date.now() });
    if (shotRef.current) {
      setDrawerTab('inspector');
      setDrawerOpen(true);
    }
  }, []);

  const handleFocusShotFromRail = useCallback((id) => {
    setFocusRequest({ type: 'shot', id, seq: Date.now() });
    if (shotIdRef.current !== id) switchShot(id);
  }, []);

  const handleOpenShotDrawerFromRail = useCallback((id, nextTab = 'inspector') => {
    navigateAssets({ shotId: id, view: nextTab, stage: 'brief' });
    setRailPanel(null);
  }, [navigateAssets]);

  return (
    <div className="tap-shell" inert={savingWhitebox}>
      <CanvasRail
        activePanel={railPanel}
        onTogglePanel={setRailPanel}
        projects={projects}
        project={project}
        onSwitchProject={switchProject}
        onOpenCreateProject={() => { setProjectName(''); setProjectCreateError(''); setProjectCreateOpen(true); }}
        onOpenTrash={() => setTrashOpen(true)}
        assets={assets}
        selectedAssetId={selectedAssetId}
        onSelectAsset={handleSelectAssetInRail}
        onUpload={upload}
        onDeleteAsset={deleteAsset}
        shots={shots}
        selectedShotId={shot?.id}
        onFocusShot={handleFocusShotFromRail}
        onOpenShotDrawer={handleOpenShotDrawerFromRail}
        onCreateShot={createShot}
        capabilities={capabilities}
        connectingBlender={connectingBlender}
        onConnectBlender={connectBlender}
        onConnectBrowser={connectBrowser}
        onDisconnectBrowser={disconnectBrowser}
        onSaveConcurrency={saveBrowserConcurrency}
        onOpenPrompts={() => setPromptsOpen(true)}
        cineforgeOpen={cineforgeOpen}
        onToggleCineForge={() => {
          setDrawerOpen(false);
          setRailPanel(null);
          setCineForgeOpen(open => !open);
        }}
        busy={busy}
        loaded={loaded}
      />

      <main className="tap-viewport">
        {!loaded || !project ? (
          <div className="tap-empty-overlay">
            <span>正在打开视觉工作台…</span>
          </div>
        ) : cineforgeOpen ? (
          <CineForgeWorkspace
            key={project.id}
            project={project}
            onShowProjects={() => setRailPanel('projects')}
            onCreateProject={() => { setProjectName(''); setProjectCreateError(''); setProjectCreateOpen(true); }}
          />
        ) : (
          <AssetCanvas
            key={project.id}
            project={project}
            projects={projects}
            onSwitchProject={switchProject}
            selectedShotId={shot?.id}
            focusRequest={focusRequest}
            revision={canvasRevision}
            layoutState={projectLayouts.current.get(project.id)}
            capabilities={capabilities}
            onNavigate={navigateAssets}
            onDeleteShot={deleteShot}
            onSelectAsset={handleSelectAssetOnCanvas}
            onOpenTrash={() => setTrashOpen(true)}
            onAssets={setCanvasAssets}
            onCreateShot={createShot}
            onUpdateShot={updateShotById}
            onDuplicateShot={duplicateShotById}
            onLinkAssetForShot={linkAssetForShot}
            onUnlinkAssetForShot={unlinkAssetForShot}
            onBatchLinkAsset={batchLinkAssetForProject}
            onSetSceneForShot={setSceneForShot}
            onSetActorForShot={setActorForShot}
            onApproveSceneForShot={approveSceneForShot}
            onApproveActorForShot={approveActorForShot}
            onRunShot={runShotById}
            onSaveCanvasPrefs={saveCanvasPrefsForProject}
            onError={fail}
            onPaneDismiss={() => { if (railPanel) setRailPanel(null); }}
            busy={busy}
          />
        )}

        <ShotDrawer
          open={drawerOpen}
          tab={drawerTab}
          onTabChange={setDrawerTab}
          onClose={() => setDrawerOpen(false)}
          shot={shot}
          shots={shots}
          box={box}
          stage={stage}
          editorAssets={editorAssets}
          selectedAsset={selectedAsset}
          busy={busy}
          savingWhitebox={savingWhitebox}
          capabilities={capabilities}
          onSwitchShot={switchShot}
          onSaveShot={saveShot}
          onLink={link}
          onUnlink={unlink}
          onSetScene={setScene}
          onSetActor={setActor}
          onApproveScene={approveScene}
          onApproveActor={approveActor}
          onOpenWhitebox={openWhitebox}
          onRun={run}
          onCopyTask={copyTask}
          onResolveRun={resolveRun}
          onConnectBrowser={connectBrowser}
          onDisconnectBrowser={disconnectBrowser}
          onSaveConcurrency={saveBrowserConcurrency}
          onRecoverRun={recoverRun}
          onCancelShotTasks={cancelShotTasks}
          onDuplicateShot={duplicateShotById}
          onDeleteShot={deleteShot}
          onSelectStage={id => { setStage(id); setDrawerTab('inspector'); }}
          onSaveFlowLayout={saveLayout}
          onDropAssetInFlow={(id, targetStage) => {
            if (targetStage === 'scene' && busyRef.current) return;
            setSelectedAssetId(id);
            if (targetStage === 'scene') setScene(id);
            else if (targetStage === 'references') link(id, 'identity');
            else setStage('references');
          }}
          onCreateWhitebox={() => quiet(createWhitebox())}
          onTransformWhitebox={moveObject}
          onTracksWhitebox={setTracks}
          onCaptureWhitebox={capture}
          onAddWhiteboxObject={addObject}
          onAdoptExternalWhitebox={adoptExternal}
          onSequenceShotUpdate={next => setShot(old => (old && old.id === next.id ? { ...old, ...next } : old))}
          onError={fail}
          onNotice={tell}
        />
      </main>

      {promptsOpen && <InternalPrompts onClose={() => setPromptsOpen(false)} />}

      {projectCreateOpen && (
        <dialog
          ref={projectDialog}
          className="project-create-dialog"
          role="dialog"
          aria-labelledby="project-create-title"
          onCancel={event => { if (busy) event.preventDefault(); else setProjectCreateOpen(false); }}
        >
          <form onSubmit={createProject}>
            <div className="project-trash-heading"><h2 id="project-create-title">新建项目</h2></div>
            <label htmlFor="project-name">项目名称</label>
            <input id="project-name" value={projectName} onChange={event => setProjectName(event.target.value)} autoFocus required disabled={busy} />
            {projectCreateError && <p role="alert" className="asset-canvas-read-error">{projectCreateError}</p>}
            <div className="project-trash-footer">
              <button className="button secondary" type="button" onClick={() => setProjectCreateOpen(false)} disabled={busy}>取消</button>
              <button className="button" type="submit" disabled={busy || !projectName.trim()}>{busy ? '创建中…' : '创建项目'}</button>
            </div>
          </form>
        </dialog>
      )}

      {trashOpen && project && (
        <ProjectTrash
          key={project.id}
          project={project}
          busy={busy}
          onClose={() => setTrashOpen(false)}
          onRestore={restore}
        />
      )}

      {notice && (
        <div className={`toast ${notice.error ? 'toast-error' : ''}`} role={notice.error ? 'alert' : 'status'}>
          {notice.error ? '!' : '✓'}
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="关闭提示">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
