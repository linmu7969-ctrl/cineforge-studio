"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  Check,
  Download,
  ImageIcon,
  Info,
  PanelLeftOpen,
  Upload,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DirectorExportPanel,
  type DirectorExportStatus,
} from "@/components/director/DirectorExportPanel";
import { DirectorInspector } from "@/components/director/DirectorInspector";
import { DirectorObjectTree } from "@/components/director/DirectorObjectTree";
import { DirectorTimeline } from "@/components/director/DirectorTimeline";
import {
  getDirectorFocusableElements,
  useDirectorFocusContainment,
} from "@/components/director/useDirectorFocusContainment";
import { DirectorViewport } from "@/components/director/DirectorViewport";
import { DirectorScenePromptBar } from "@/components/director/DirectorScenePromptBar";
import { resolveDirectorGroupShortcutAction } from "@/components/director/directorShortcutRules";
import { DirectorIconRail } from "@/components/director/DirectorIconRail";
import { DirectorCameraPresetPanel } from "@/components/director/DirectorCameraPresetPanel";

//   「添加角色」是其中一个视图（不再是浮层）。
import { DirectorCharacterPanel } from "@/components/director/DirectorCharacterPanel";
import { DirectorPanoramaPanel } from "@/components/director/DirectorPanoramaPanel";
import { DirectorAspectPanel } from "@/components/director/DirectorAspectPanel";
import { DirectorShortcutsDialog } from "@/components/director/DirectorShortcutsDialog";
import {
  collectDirectorCanvasMediaInputs,
  directorLocalPanoramaSourceNodeId,
  mergeDirectorLocalPanoramaInput,
  type DirectorCanvasMediaInputV1,
  type DirectorPanoramaRuntimeState,
} from "@/lib/directorCanvasMediaIngress";
import type {
  DirectorVideoExportRequest,
  DirectorVideoExportResult,
} from "@/components/director/directorVideoExport";
import {
  createDirectorAsyncIdentity,
  directorAsyncAuthority,
  type DirectorAsyncIngressContextV1,
  type DirectorAsyncOwnerSnapshotV1,
  type DirectorAsyncResultEnvelopeV1,
} from "@/lib/directorAsyncAuthority";
import { directorDocumentFingerprint } from "@/lib/directorCommandKernel";
import { getDirectorCommandFeedback } from "@/lib/directorCommandFeedback";
import { useCanvasStore } from "@/store/canvasStore";
import {
  getDirectorProjectRegistrySnapshot,
  useDirectorStore,
  type DirectorAspectRatio,
  type DirectorCapture,
  type DirectorViewMode,
} from "@/store/directorStore";

type MobilePanel = "tree" | "inspector" | null;
type DirectorProjectTransferStatus = "idle" | "success" | "error";

function formatDirectorShotRange(startTime: number, endTime: number): string {
  return `${startTime.toFixed(1)}-${endTime.toFixed(1)}s`;
}

function DirectorShotBar() {
  const shots = useDirectorStore((state) => state.shots);
  const activeShotId = useDirectorStore((state) => state.activeShotId);
  const selectShot = useDirectorStore((state) => state.selectShot);

  return (
    <nav
      data-director-shot-bar
      data-director-active-shot-id={activeShotId ?? ""}
      aria-label="导演台镜头"
      
      // 页签行 —— 2026-10-01 全 DOM 搜索只命中三枚 nav：画布 navbar
      // `[0,8,1920,32]`、资源栏 `[0,52,48,1098]`、视口底部浮动药丸
      // `[780,968,128,48]`），按既定原则保留。
      //
      
      // 52..1150（左列 0..281 整条），却只把镜头条右移了 48px（`ml-12`），
      // 结果镜头条的内容（`镜头` 标签 + `机位N` chip，自 x=48 起）**整条落在
      // 场景树底下** —— 树 z-30、镜头条 z-auto，chip 点不动。613 的验收只断言
      // 了标签的 x ≥ 48，没断言它在上层，漏了过去（见 probe617 的命中普查：
      // 导演台 120 枚可交互控件里 chip 是唯一被自家树盖住的一枚）。
      //
      // 正确让位量是**整条左列 281px**（48 资源栏 + 233 场景树）：镜头条自
      
      // 部分同样是左列。窄屏 rail 隐藏、场景树是抽屉，故不加边距。
      className="flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b border-white/[0.07] bg-[#171717] px-3 min-[899px]:ml-[281px]"
    >
      <span className="shrink-0 text-[10px] uppercase tracking-[0.08em] text-[#666]">
        镜头
      </span>
      <div className="flex min-w-0 items-center gap-1">
        {shots.map((shot) => {
          const active = shot.id === activeShotId;
          return (
            <button
              key={shot.id}
              type="button"
              data-director-shot-option={shot.id}
              aria-pressed={active}
              onClick={() => selectShot(shot.id)}
              className={cn(
                "flex h-7 shrink-0 items-center gap-2 rounded border px-2 text-left text-[10px] text-[#858585] hover:text-white",
                active
                  ? "border-[#09caf5]/40 bg-[#09caf5]/10 text-[#dffaff]"
                  : "border-white/[0.07] bg-[#222]",
              )}
            >
              <span className="max-w-[150px] truncate">{shot.name}</span>
              <span className="tabular-nums text-[#626262]">
                {formatDirectorShotRange(shot.startTime, shot.endTime)}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function getCurrentDirectorAsyncContext(): DirectorAsyncIngressContextV1 | null {
  const state = useDirectorStore.getState();
  if (
    !state.projectOwner ||
    !state.projectId ||
    !state.sessionId ||
    state.generation === null
  ) {
    return null;
  }
  const registry = getDirectorProjectRegistrySnapshot();
  const activeSession = registry.activeSession;
  if (
    !activeSession ||
    activeSession.projectId !== state.projectId ||
    activeSession.sessionId !== state.sessionId ||
    activeSession.generation !== state.generation ||
    activeSession.owner.canvasId !== state.projectOwner.canvasId ||
    activeSession.owner.sourceNodeId !== state.projectOwner.sourceNodeId
  ) {
    return null;
  }
  const record = registry.records.find(
    (candidate) => candidate.identity.projectId === state.projectId,
  );
  if (!record) return null;
  const owner: DirectorAsyncOwnerSnapshotV1 = {
    owner: { ...state.projectOwner },
    projectId: state.projectId,
    sessionId: state.sessionId,
    generation: state.generation,
  };
  return {
    owner,
    sourceFingerprint: directorDocumentFingerprint(record.document),
  };
}

function releaseUnacceptedVideoResource(
  result: DirectorVideoExportResult,
): void {
  const claim = directorAsyncAuthority.claimResource(
    result.videoUrl,
    result.authority.operationId,
  );
  if (
    claim.resource?.status === "transferred" ||
    claim.resource?.status === "released"
  ) {
    return;
  }
  const release = directorAsyncAuthority.releaseResource(
    result.videoUrl,
    result.authority.operationId,
  );
  if (release.disposition === "released") {
    URL.revokeObjectURL(result.videoUrl);
  }
}

export default function DirectorDesk({
  canvasId,
  sourceNodeId,
  onClose,
}: {
  canvasId: string;
  sourceNodeId: string;
  onClose: () => void;
}) {
  const scene = useDirectorStore((state) => state.scene);
  
  const localPanoramaAsset = useDirectorStore(
    (state) => state.localPanoramaAsset,
  );
  const setLocalPanoramaAsset = useDirectorStore(
    (state) => state.setLocalPanoramaAsset,
  );
  const viewMode = useDirectorStore((state) => state.viewMode);
  const captures = useDirectorStore((state) => state.captures);
  const activeCaptureId = useDirectorStore((state) => state.activeCaptureId);
  const isCapturing = useDirectorStore((state) => state.isCapturing);
  const phoneVcamStatus = useDirectorStore(
    (state) => state.phoneVcam.status,
  );
  const aspectRatio = useDirectorStore((state) => state.aspectRatio);
  const timelineDuration = useDirectorStore(
    (state) => state.timeline.duration,
  );
  const viewportPanelsCollapsed = useDirectorStore(
    (state) => state.viewportPanelsCollapsed,
  );
  const openSession = useDirectorStore((state) => state.openSession);
  const exportDirectorProject = useDirectorStore(
    (state) => state.exportDirectorProject,
  );
  const importDirectorProject = useDirectorStore(
    (state) => state.importDirectorProject,
  );
  const closeSession = useDirectorStore((state) => state.closeSession);
  const projectId = useDirectorStore((state) => state.projectId);
  const sessionId = useDirectorStore((state) => state.sessionId);
  const generation = useDirectorStore((state) => state.generation);
  const projectLifecycle = useDirectorStore(
    (state) => state.projectLifecycle,
  );
  const sessionOutcome = useDirectorStore((state) => state.sessionOutcome);
  const history = useDirectorStore((state) => state.history);
  const lastCommandResult = useDirectorStore(
    (state) => state.lastCommandResult,
  );
  const undoDirector = useDirectorStore((state) => state.undoDirector);
  const redoDirector = useDirectorStore((state) => state.redoDirector);
  /* */
  const groupSelectedCharacters = useDirectorStore(
    (state) => state.groupSelectedCharacters,
  );
  const ungroupSelectedCharacters = useDirectorStore(
    (state) => state.ungroupSelectedCharacters,
  );
  const copyDirectorSelection = useDirectorStore(
    (state) => state.copyDirectorSelection,
  );
  const pasteDirectorClipboard = useDirectorStore(
    (state) => state.pasteDirectorClipboard,
  );
  const cancelDirectorGesture = useDirectorStore(
    (state) => state.cancelDirectorGesture,
  );
  const deleteDirectorEntity = useDirectorStore(
    (state) => state.deleteDirectorEntity,
  );
  const setViewMode = useDirectorStore((state) => state.setViewMode);
  
  // 判据取活动机位的 `camera.followTargetId` 非空——与 DirectorInspector 的
  // 「跟随目标」选择器、DirectorTimeline/PhoneVcam 的「请先关闭机位跟随」
  // 前置条件用的是同一个字段（store:6308 `camera.camera?.followTargetId`）。
  const activeCameraId = useDirectorStore((state) => state.activeCameraId);
  
  
  // 状态文案与项目导入导出，没有对象名。
  const headerObjectName = useDirectorStore((state) => {
    const id =
      state.selectedObjectIds.length > 0
        ? state.selectedObjectIds[0]
        : state.selectedObjectId;
    if (!id) return null;
    return state.objects.find((object) => object.id === id)?.name ?? null;
  });
  const followTargetId = useDirectorStore((state) => {
    const camera = state.objects.find((object) => object.id === state.activeCameraId);
    return camera?.camera?.followTargetId ?? null;
  });
  const updateCamera = useDirectorStore((state) => state.updateCamera);
  const setAspectRatio = useDirectorStore((state) => state.setAspectRatio);
  const setViewportPanelsCollapsed = useDirectorStore(
    (state) => state.setViewportPanelsCollapsed,
  );
  const markCaptureSent = useDirectorStore((state) => state.markCaptureSent);
  const createDirectorCapture = useCanvasStore(
    (state) => state.createDirectorCapture,
  );
  const createDirectorAnimationExport = useCanvasStore(
    (state) => state.createDirectorAnimationExport,
  );
  const canvases = useCanvasStore((state) => state.canvases);
  const selectNode = useCanvasStore((state) => state.selectNode);
  const activeCanvas = useMemo(
    () => canvases.find((canvas) => canvas.id === canvasId),
    [canvasId, canvases],
  );
  const canvasMediaInputs = useMemo(
    () =>
      
      //   ⟹ ⟹ 3D 层、检查器、选择器一条通路照常工作。
      mergeDirectorLocalPanoramaInput(
        collectDirectorCanvasMediaInputs(activeCanvas, sourceNodeId),
        localPanoramaAsset,
      ),
    [activeCanvas, sourceNodeId, localPanoramaAsset],
  );
  const [panoramaSourceId, setPanoramaSourceId] = useState<
    string | null | undefined
  >(undefined);
  const [panoramaRuntimeState, setPanoramaRuntimeState] =
    useState<DirectorPanoramaRuntimeState>("empty");
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>(null);
  const [exportPanelOpen, setExportPanelOpen] = useState(false);
  
  // 桌面的绝对偏移 left-[297px] top-[60px] 上 ⟹ 这里也用同样的绝对偏移）。
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  
  // ——点 rail 的「添加机位」会把它切成「机位预设」视图（标题条「添加机位」
  // ＋ 2 列 × 15 枚 104×72 的预设），点「场景」切回场景树。
  
  
  //
  
  //   `e?null:(0,i.jsxs)("div",{className:"flex w-[232px] min-w-0 flex-col
  //      bg-[#171717]",children:["scene"===z?n:null,"character"===z?(…),
  //      "camera"===z?(…),"panorama"===z?(…),"aspect"===z?(…)]})`
  
  //   ⟹ ⟹ ★ 场景树与「添加角色」**互斥**：切到 character 时场景树**不渲染**。
  const [leftPanelView, setLeftPanelView] = useState<
    "scene" | "character" | "camera" | "panorama" | "aspect"
  >("scene");
  
  // 一台机位，且位置/旋转/注视/FOV 是该枚预设的**固定值**
  
  const addDirectorCameraWithPreset = useDirectorStore(
    (state) => state.addDirectorCameraWithPreset,
  );
  const [exportDuration, setExportDuration] = useState(timelineDuration);
  const [exportAspectRatio, setExportAspectRatio] =
    useState<DirectorAspectRatio>(aspectRatio);
  const [exportStatus, setExportStatus] =
    useState<DirectorExportStatus>("idle");
  const [exportProgress, setExportProgress] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [videoExportRequest, setVideoExportRequest] =
    useState<DirectorVideoExportRequest | null>(null);
  const [exportedNodeId, setExportedNodeId] = useState<string | null>(null);
  const [projectTransferStatus, setProjectTransferStatus] =
    useState<DirectorProjectTransferStatus>("idle");
  const [projectTransferMessage, setProjectTransferMessage] = useState<
    string | null
  >(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const treePanelRef = useRef<HTMLElement>(null);
  const inspectorPanelRef = useRef<HTMLElement>(null);
  const mobilePanelReturnRef = useRef<HTMLElement | null>(null);
  const projectImportInputRef = useRef<HTMLInputElement>(null);
  const exportRequestId = useRef(0);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const exporting = exportStatus === "exporting";
  const phoneVcamRecording = phoneVcamStatus === "recording";
  const workspaceBusy = exporting || phoneVcamRecording;
  const activeMobilePanel = viewportPanelsCollapsed ? null : mobilePanel;
  const activeCapture = useMemo(
    () => captures.find((capture) => capture.id === activeCaptureId) ?? null,
    [activeCaptureId, captures],
  );
  const resolvedPanoramaSourceId = useMemo(
    () =>
      panoramaSourceId === undefined
        ? canvasMediaInputs[0]?.sourceNodeId ?? null
        : canvasMediaInputs.some(
              (input) => input.sourceNodeId === panoramaSourceId,
            )
          ? panoramaSourceId
          : null,
    [canvasMediaInputs, panoramaSourceId],
  );
  const selectedPanoramaInput = useMemo<DirectorCanvasMediaInputV1 | null>(
    () =>
      canvasMediaInputs.find(
        (input) => input.sourceNodeId === resolvedPanoramaSourceId,
      ) ?? null,
    [canvasMediaInputs, resolvedPanoramaSourceId],
  );
  const projectOwner = useMemo(
    () => ({ route: "cineforge" as const, canvasId, sourceNodeId }),
    [canvasId, sourceNodeId],
  );
  const commandFeedback = useMemo(
    () => getDirectorCommandFeedback(lastCommandResult),
    [lastCommandResult],
  );
  const activeMobileFocusScope =
    isMobileViewport && activeMobilePanel ? activeMobilePanel : null;
  const {
    restoreFocus,
    returnDisposition,
  } = useDirectorFocusContainment({
    rootRef: workspaceRef,
    initialFocus: "root",
    returnFocus: true,
  });
  useDirectorFocusContainment({
    rootRef: treePanelRef,
    enabled: activeMobileFocusScope === "tree",
    initialFocus: "first",
    stopPropagation: true,
  });
  useDirectorFocusContainment({
    rootRef: inspectorPanelRef,
    enabled: activeMobileFocusScope === "inspector",
    initialFocus: "first",
    stopPropagation: true,
  });

  useEffect(() => {
    openSession(projectOwner);
  }, [openSession, projectOwner]);

  useEffect(() => {
    
    // Tailwind v4 把 `max-[899px]` 编译成 `@media (width < 899px)`，即
    // 「宽度 ≤ 898」才走窄屏（见 621 README 的逐像素读数）。而这里原来写的是
    // `matchMedia("(max-width: 899px)")`，语义是「≤ 899」—— 两边**差一个
    // 像素**，于是 vw=899 这一档 JS 判移动端、CSS 判桌面：
    // 场景树与属性列被按桌面布局**可见地**渲染在 [0,88] 与 [618,52]，
    // 却又被 `treeMobileInactive` / `inspectorMobileInactive` 整棵加上
    // `inert` → 两列全部控件**可见但点不动**（普查在 899 报出 22 枚
    // covered，正是它们）。≤898 时 JS/CSS 一致（抽屉收在屏外、inert 正确），
    // ≥900 时也一致（桌面、正常）。对齐到 898 即抹平这唯一一档错位。
    // 选「改 JS 对齐 CSS」而不是反过来改 CSS：全代码库每一条 `max-[899px]`
    // 的落点都在 898/899（621 已记录为不改的既有约定），改 CSS 会一次性
    // 移动所有同类规则。
    const media = window.matchMedia("(max-width: 898px)");
    const update = () => setIsMobileViewport(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      workspaceRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const openMobilePanel = useCallback(
    (panel: Exclude<MobilePanel, null>) => {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        mobilePanelReturnRef.current = activeElement;
      }
      setViewportPanelsCollapsed(false);
      setMobilePanel(panel);
    },
    [setViewportPanelsCollapsed],
  );

  const closeMobilePanel = useCallback(() => {
    setMobilePanel(null);
    const target = mobilePanelReturnRef.current;
    window.requestAnimationFrame(() => {
      if (target?.isConnected && !target.hasAttribute("disabled")) {
        target.focus({ preventScroll: true });
      } else {
        workspaceRef.current?.focus({ preventScroll: true });
      }
    });
  }, []);

  useEffect(() => {
    if (!activeMobileFocusScope) return;
    const panel =
      activeMobileFocusScope === "tree"
        ? treePanelRef.current
        : inspectorPanelRef.current;
    if (!panel) return;
    const frame = window.requestAnimationFrame(() => {
      const first = getDirectorFocusableElements(panel)[0];
      first?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeMobileFocusScope]);

  const treeMobileInactive =
    isMobileViewport &&
    (activeMobilePanel !== "tree" || viewportPanelsCollapsed);
  const inspectorMobileInactive =
    isMobileViewport &&
    (activeMobilePanel !== "inspector" || viewportPanelsCollapsed);

  const closeWorkspace = useCallback(() => {
    if (workspaceBusy) return;
    if (useDirectorStore.getState().history.activeGesture) {
      cancelDirectorGesture();
    }
    closeSession(projectOwner);
    selectNode(exportedNodeId ?? sourceNodeId);
    restoreFocus();
    onClose();
  }, [
    closeSession,
    cancelDirectorGesture,
    exportedNodeId,
    onClose,
    projectOwner,
    restoreFocus,
    selectNode,
    sourceNodeId,
    workspaceBusy,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditable =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      if (event.isComposing) return;
      if (event.key === "Escape" && shortcutsOpen) {
        event.preventDefault();
        setShortcutsOpen(false);
        return;
      }
      if (event.key === "Escape" && activeMobilePanel) {
        event.preventDefault();
        closeMobilePanel();
        return;
      }
      if (isEditable) return;

      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copyDirectorSelection();
        return;
      }
      if (modifier && event.key.toLowerCase() === "v") {
        if (
          workspaceBusy ||
          document.querySelector("[data-director-capture-viewer]")
        ) {
          return;
        }
        event.preventDefault();
        pasteDirectorClipboard();
        return;
      }
      if (modifier && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redoDirector();
        else undoDirector();
        return;
      }
      if (modifier && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redoDirector();
        return;
      }
      /* */
      const groupShortcut = resolveDirectorGroupShortcutAction({
        key: event.key.toLowerCase(),
        modifier,
        shift: event.shiftKey,
      });
      if (groupShortcut) {
        event.preventDefault();
        if (groupShortcut === "group") groupSelectedCharacters();
        else ungroupSelectedCharacters();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (
          workspaceBusy ||
          document.querySelector("[data-director-capture-viewer]")
        ) {
          return;
        }
        const directorState = useDirectorStore.getState();
        if (directorState.selectedGroupId) {
          event.preventDefault();
          deleteDirectorEntity({
            kind: "DELETE_GROUP",
            groupId: directorState.selectedGroupId,
            memberPolicy: "UNGROUP",
          });
          return;
        }
        const objectIds =
          directorState.selectedObjectIds.length > 0
            ? directorState.selectedObjectIds
            : directorState.selectedObjectId
              ? [directorState.selectedObjectId]
              : [];
        if (objectIds.length > 0) {
          event.preventDefault();
          deleteDirectorEntity({
            kind: "DELETE_OBJECTS",
            objectIds,
          });
        }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (document.querySelector("[data-director-capture-viewer]")) return;
      if (workspaceBusy) return;
      if (useDirectorStore.getState().history.activeGesture) {
        cancelDirectorGesture();
        return;
      }
      if (exportPanelOpen) {
        setExportPanelOpen(false);
        return;
      }
      
      // ESC 在机位跟随时**先退出跟随**，而不是直接关掉整个导演台。这一档
      // 必须排在 closeWorkspace() 之前。
      if (followTargetId) {
        if (activeCameraId) updateCamera(activeCameraId, { followTargetId: null });
        return;
      }
      closeWorkspace();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeCameraId,
    activeMobilePanel,
    cancelDirectorGesture,
    closeMobilePanel,
    closeWorkspace,
    copyDirectorSelection,
    
    groupSelectedCharacters,
    shortcutsOpen,
    ungroupSelectedCharacters,
    deleteDirectorEntity,
    exportPanelOpen,
    followTargetId,
    pasteDirectorClipboard,
    redoDirector,
    undoDirector,
    updateCamera,
    workspaceBusy,
  ]);

  const sendCapture = (capture: DirectorCapture) => {
    if (capture.sentNodeId) return;
    const nodeId = createDirectorCapture(sourceNodeId, {
      captureId: capture.id,
      cameraId: capture.cameraId,
      cameraName: capture.cameraName,
      aspectRatio: capture.aspectRatio,
      width: capture.width,
      height: capture.height,
      createdAt: capture.createdAt,
      dataUrl: capture.dataUrl,
    });
    if (nodeId) markCaptureSent(capture.id, nodeId);
  };

  const sendAllCaptures = () => {
    captures
      .filter((capture) => !capture.sentNodeId)
      .forEach((capture) => {
        const nodeId = createDirectorCapture(sourceNodeId, {
          captureId: capture.id,
          cameraId: capture.cameraId,
          cameraName: capture.cameraName,
          aspectRatio: capture.aspectRatio,
          width: capture.width,
          height: capture.height,
          createdAt: capture.createdAt,
          dataUrl: capture.dataUrl,
        });
        if (nodeId) markCaptureSent(capture.id, nodeId);
      });
  };

  const toggleExportPanel = () => {
    if (workspaceBusy) return;
    setExportPanelOpen((open) => {
      const nextOpen = !open;
      if (nextOpen) {
        setExportDuration((duration) =>
          Math.min(Math.max(duration, 1), timelineDuration),
        );
        setExportAspectRatio(aspectRatio);
      }
      return nextOpen;
    });
  };

  const changeExportDuration = (duration: number) => {
    const nextDuration = Number.isFinite(duration)
      ? Math.min(Math.max(duration, 1), timelineDuration)
      : 1;
    setExportDuration(nextDuration);
  };

  const changeExportAspectRatio = (ratio: DirectorAspectRatio) => {
    setExportAspectRatio(ratio);
    setAspectRatio(ratio);
  };

  const beginVideoExport = () => {
    if (workspaceBusy) return;
    const durationSeconds = Math.min(
      Math.max(exportDuration, 1),
      timelineDuration,
    );
    exportRequestId.current += 1;
    setExportDuration(durationSeconds);
    setExportError(null);
    setExportProgress(0);
    setExportStatus("exporting");
    setExportedNodeId(null);
    const context = getCurrentDirectorAsyncContext();
    if (!context || context.owner.owner.sourceNodeId !== sourceNodeId) {
      setExportError("导演台会话已失效，请重新打开后导出");
      setExportStatus("error");
      return;
    }
    const operationId = createDirectorAsyncIdentity("director-video-export");
    const descriptor = {
      operationId,
      kind: "video-export" as const,
      owner: context.owner,
      attemptId: createDirectorAsyncIdentity("director-video-export-attempt"),
      sourceFingerprint: context.sourceFingerprint,
      requestFingerprint: JSON.stringify({
        durationSeconds,
        aspectRatio: exportAspectRatio,
      }),
      acceptedAt: new Date().toISOString(),
      selectionPolicy: "select-result" as const,
    };
    const begin = directorAsyncAuthority.begin(descriptor);
    if (begin.disposition !== "accepted") {
      setExportError("导出请求未被接受，请重试");
      setExportStatus("error");
      return;
    }
    setVideoExportRequest({
      id: exportRequestId.current,
      durationSeconds,
      aspectRatio: exportAspectRatio,
      authority: descriptor,
    });
  };

  const completeVideoExport = useCallback(
    (result: DirectorVideoExportResult) => {
      const context = getCurrentDirectorAsyncContext();
      const envelope: DirectorAsyncResultEnvelopeV1<DirectorVideoExportResult> =
        {
          operationId: result.authority.operationId,
          kind: result.authority.kind,
          owner: result.authority.owner,
          attemptId: result.authority.attemptId,
          sourceFingerprint: result.authority.sourceFingerprint,
          resultId: result.exportId,
          resultVersionId: result.exportId,
          phase: "succeeded",
          payload: result,
        };
      const ingress = context
        ? directorAsyncAuthority.reconcile(envelope, context)
        : {
            disposition: "reject-stale" as const,
            reason: "DIRECTOR_ASYNC_OWNER_STALE" as const,
          };
      if (ingress.disposition !== "apply-current") {
        releaseUnacceptedVideoResource(result);
        setExportError("导出结果已失效，请重新导出");
        setExportStatus("error");
        return;
      }
      const claim = directorAsyncAuthority.claimResource(
        result.videoUrl,
        result.authority.operationId,
      );
      if (
        claim.disposition === "reject-invalid" ||
        !claim.resource ||
        claim.resource.status === "transferred" ||
        claim.resource.status === "released"
      ) {
        releaseUnacceptedVideoResource(result);
        setExportError("导出资源状态无效，请重新导出");
        setExportStatus("error");
        return;
      }
      const directorState = useDirectorStore.getState();
      const activeCamera = directorState.objects.find(
        (object) => object.id === directorState.activeCameraId,
      );
      const nodeId = createDirectorAnimationExport(sourceNodeId, {
        exportId: result.exportId,
        sceneName: directorState.scene.name,
        cameraId: activeCamera?.id ?? null,
        cameraName: activeCamera?.name ?? "导演视角",
        aspectRatio: result.aspectRatio,
        width: result.width,
        height: result.height,
        durationSeconds: result.durationSeconds,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        createdAt: result.createdAt,
        videoUrl: result.videoUrl,
        posterDataUrl: result.posterDataUrl,
      });
      if (!nodeId) {
        const release = directorAsyncAuthority.releaseResource(
          result.videoUrl,
          result.authority.operationId,
        );
        if (release.disposition === "released") {
          URL.revokeObjectURL(result.videoUrl);
        }
        setExportError("视频已生成，但画布节点创建失败");
        setExportStatus("error");
        return;
      }
      directorAsyncAuthority.transferResource(
        result.videoUrl,
        result.authority.operationId,
        result.exportId,
      );
      setExportProgress(1);
      setExportError(null);
      setExportedNodeId(nodeId);
      setExportStatus("success");
    },
    [createDirectorAnimationExport, sourceNodeId],
  );

  const failVideoExport = useCallback(
    (message: string) => {
      const request = videoExportRequest;
      const context = getCurrentDirectorAsyncContext();
      if (request && context) {
        const envelope: DirectorAsyncResultEnvelopeV1<{ message: string }> = {
          operationId: request.authority.operationId,
          kind: request.authority.kind,
          owner: request.authority.owner,
          attemptId: request.authority.attemptId,
          sourceFingerprint: request.authority.sourceFingerprint,
          resultId: `${request.authority.operationId}-failure`,
          resultVersionId: `${request.authority.operationId}-failure`,
          phase: "failed",
          payload: { message },
        };
        directorAsyncAuthority.reconcile(envelope, context);
      }
      setExportError(message);
      setExportStatus("error");
    },
    [videoExportRequest],
  );

  const exportProjectFile = useCallback(() => {
    const payload = exportDirectorProject();
    if (!payload) {
      setProjectTransferStatus("error");
      setProjectTransferMessage("当前导演台会话不可导出");
      return;
    }
    const sceneName = scene.name
      .trim()
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    const fileName = `director-project-${sceneName || "project"}.json`;
    const url = URL.createObjectURL(
      new Blob([payload], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setProjectTransferStatus("success");
    setProjectTransferMessage("项目已导出");
  }, [exportDirectorProject, scene.name]);

  const importProjectFile = useCallback(
    async (file: File) => {
      try {
        const result = importDirectorProject(await file.text());
        if (result.disposition === "COMMITTED") {
          setProjectTransferStatus("success");
          setProjectTransferMessage("项目已导入");
          return;
        }
        if (result.disposition === "NOOP") {
          setProjectTransferStatus("success");
          setProjectTransferMessage("项目内容未变化");
          return;
        }
        setProjectTransferStatus("error");
        setProjectTransferMessage(
          result.reason === "DIRECTOR_IMPORT_BUSY"
            ? "当前操作进行中，请稍后重试"
            : result.reason === "DIRECTOR_PROJECT_MISSING"
              ? "导演台会话已失效，请重新打开"
              : "项目文件无效，未修改当前项目",
        );
      } catch {
        setProjectTransferStatus("error");
        setProjectTransferMessage("项目文件读取失败，未修改当前项目");
      }
    },
    [importDirectorProject],
  );

  const handleProjectImportChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0] ?? null;
      event.currentTarget.value = "";
      if (!file || workspaceBusy) return;
      void importProjectFile(file);
    },
    [importProjectFile, workspaceBusy],
  );

  return (
    <div
      ref={workspaceRef}
      data-director-workspace
      data-director-workspace-focus-owner
      data-director-canvas-id={canvasId}
      data-director-source-node-id={sourceNodeId}
      data-director-project-id={projectId ?? ""}
      data-director-session-id={sessionId ?? ""}
      data-director-generation={generation ?? ""}
      data-director-project-lifecycle={projectLifecycle ?? ""}
      data-director-session-disposition={sessionOutcome?.disposition ?? ""}
      data-director-session-reason={sessionOutcome?.reason ?? ""}
      data-director-session-previous-owner={
        sessionOutcome?.previousOwnerKey ?? ""
      }
      data-director-history-past={history.past.length}
      data-director-history-future={history.future.length}
      data-director-active-gesture={history.activeGesture?.gestureId ?? ""}
      data-director-last-command={lastCommandResult?.commandKind ?? ""}
      data-director-last-disposition={lastCommandResult?.disposition ?? ""}
      data-director-last-reason={lastCommandResult?.reason ?? ""}
      data-director-project-io-status={projectTransferStatus}
      data-director-project-io-message={projectTransferMessage ?? ""}
      data-director-panels-collapsed={viewportPanelsCollapsed}
      data-director-focus-scope="workspace"
      data-director-focus-return={returnDisposition}
      data-director-focus-state={
        activeMobileFocusScope ? `mobile-${activeMobileFocusScope}` : "workspace"
      }
      role="dialog"
      aria-modal="true"
      aria-label="3D导演台工作区"
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex h-dvh w-screen flex-col overflow-hidden bg-[#151515] text-[#ededed]"
    >
      <header
        data-director-header
        
        
        // .border-b` 与 `div.flex.shrink-0.items-center.justify-between.h-12
        
        // 横跨全宽的三列 grid + h-12，这里把两侧改成 ≥900px 时的 280px 定宽列，
        
        className="relative z-40 grid h-[52px] shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center border-b border-white/[0.08] bg-[#181818]"
      >
        
        <div className="flex h-full min-w-0 max-w-[calc(50vw-85px)] items-center max-[899px]:px-2 min-[899px]:max-w-none min-[899px]:w-[280px] min-[899px]:shrink-0">
          <button
            type="button"
            data-close-director
            aria-label="关闭"
            title="关闭"
            disabled={workspaceBusy}
            onClick={closeWorkspace}
            className="flex size-10 shrink-0 items-center justify-center text-white/72 transition-colors hover:text-white disabled:opacity-35"
          >
            <X size={16} aria-hidden="true" />
          </button>
          
          <div className="min-w-0 flex-1 truncate px-2 text-[14px] leading-[22px] text-white/90">
            <h1 className="truncate">
              3D导演台
            </h1>
            <p className="truncate text-[10px] text-[#666] max-[520px]:hidden">
              {scene.name}
            </p>
          </div>
          
          {!viewportPanelsCollapsed ? (
            <button
              type="button"
              data-director-panels-toggle
              aria-label="收起"
              title="收起"
              aria-pressed={false}
              onClick={() => setViewportPanelsCollapsed(true)}
              className="flex size-10 shrink-0 items-center justify-center text-white/72 transition-colors hover:text-white"
            >
              <PanelLeftOpen size={16} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        
        <div className="flex min-w-0 items-center justify-center px-2">
          <div
            data-director-command-feedback
            data-director-command-feedback-disposition={
              commandFeedback?.disposition ?? "hidden"
            }
            data-director-command-feedback-reason={
              commandFeedback?.reason ?? ""
            }
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={cn(
              "flex min-w-0 max-w-[220px] items-center gap-1 truncate border-l border-white/10 pl-3 text-[10px]",
              commandFeedback?.tone === "error"
                ? "text-[#ef9292]"
                : commandFeedback?.tone === "warning"
                  ? "text-[#e5c58b]"
                  : "text-[#a7b9c5]",
              !commandFeedback && "invisible",
            )}
          >
            {commandFeedback?.tone === "error" ? (
              <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
            ) : (
              <Info size={12} className="shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {commandFeedback?.message ?? "无命令反馈"}
            </span>
          </div>
        </div>

        
        <div
          role="group"
          aria-label="导演台视角"
          className="pointer-events-auto absolute left-1/2 top-2 z-10 -translate-x-1/2"
        >
          <div className="flex h-9 w-[170px] items-center justify-center gap-0.5 overflow-hidden rounded-xl border border-white/[0.08] bg-[#212121] p-0.5">
            {(
              [
                ["director", "导演视角"],
                ["camera", "机位视角"],
              ] as Array<[DirectorViewMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                data-director-view-mode={mode}
                aria-pressed={viewMode === mode}
                onClick={() => setViewMode(mode)}
                className={cn(
                  "flex h-8 min-w-0 flex-1 items-center justify-center rounded-[10px] px-2 text-[13px] leading-5 text-neutral-50 transition-colors hover:bg-white/10 max-[430px]:px-1",
                  viewMode === mode && "bg-white/10",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        
        <div className="flex h-full min-w-0 items-center justify-end gap-2 max-[899px]:px-2 min-[899px]:w-[280px] min-[899px]:shrink-0 min-[899px]:justify-between min-[899px]:px-3 min-[899px]:justify-self-end">
          <span
            data-director-header-object-name
            className="min-w-0 truncate text-[15px] font-medium text-neutral-50"
          >
            {headerObjectName ?? "—"}
          </span>
          <div
            data-director-capture-status={
              exporting
                ? "exporting"
                : phoneVcamRecording
                  ? "phone-recording"
                : isCapturing
                  ? "capturing"
                  : activeCapture
                    ? "ready"
                    : "empty"
            }
            className="mr-1 flex min-w-0 items-center gap-1.5 px-2 text-[10px] text-[#777] max-[620px]:hidden"
          >
            {exporting ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#09caf5]" />
                导出中 {Math.round(exportProgress * 100)}%
              </>
            ) : phoneVcamRecording ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#e25c60]" />
                手机运镜录制中
              </>
            ) : isCapturing ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-[#09caf5]" />
                正在截图
              </>
            ) : activeCapture ? (
              <>
                {activeCapture.sentNodeId ? <Check size={12} /> : <ImageIcon size={12} />}
                {activeCapture.sentNodeId ? "已回到画布" : `${captures.length} 张构图`}
              </>
            ) : (
              "尚无构图"
            )}
          </div>
          <div className="relative">
            <input
              ref={projectImportInputRef}
              type="file"
              accept=".json,application/json"
              data-director-project-import-input
              className="hidden"
              onChange={handleProjectImportChange}
            />
            <button
              type="button"
              data-director-project-export
              aria-label="导出导演台项目"
              title="导出项目 JSON"
              disabled={workspaceBusy}
              onClick={exportProjectFile}
              className="flex h-8 w-8 items-center justify-center rounded text-[#9d9d9d] hover:bg-white/[0.06] hover:text-white disabled:text-[#555]"
            >
              <Download size={14} />
            </button>
          </div>
          <button
            type="button"
            data-director-project-import
            aria-label="导入导演台项目"
            title="导入项目 JSON"
            disabled={workspaceBusy}
            onClick={() => projectImportInputRef.current?.click()}
            className="flex h-8 w-8 items-center justify-center rounded text-[#9d9d9d] hover:bg-white/[0.06] hover:text-white disabled:text-[#555]"
          >
            <Upload size={14} />
          </button>
          <div
            data-director-project-io-feedback
            aria-live="polite"
            className={cn(
              "max-w-[120px] truncate px-1 text-[10px]",
              projectTransferStatus === "error"
                ? "text-[#ef9292]"
                : projectTransferStatus === "success"
                  ? "text-[#9ddbb9]"
                  : "text-transparent",
            )}
          >
            {projectTransferMessage ?? ""}
          </div>
          
        </div>
      </header>

      <DirectorShotBar />

      
      <aside
        ref={treePanelRef}
        
        //   当前模式走（场景树时仍是「场景对象」，老门禁 35/36/50/536 照旧）。
        aria-label={
          leftPanelView === "character"
            ? "添加角色"
            : leftPanelView === "panorama"
              ? "全景图"
              : leftPanelView === "aspect"
                ? "选择画幅比例"
                : "场景对象"
        }
        // ★ 稳定选择器：模式感知（老门禁用的 aria-label 会随模式变）。
        data-director-left-panel-view={leftPanelView}
        aria-hidden={
          viewportPanelsCollapsed || treeMobileInactive ? "true" : undefined
        }
        inert={treeMobileInactive || viewportPanelsCollapsed}
        data-director-focus-scope={
          activeMobileFocusScope === "tree" ? "tree" : undefined
        }
        data-director-mobile-panel-state={activeMobilePanel === "tree" ? "open" : "closed"}
        className={cn(
          
          
          "absolute bottom-0 left-0 top-[88px] z-30 w-[220px] border-r border-white/10 transition-transform duration-200 min-[899px]:left-12 min-[899px]:top-[52px] min-[899px]:w-[233px]",
          viewportPanelsCollapsed && "min-[899px]:hidden",
          activeMobilePanel === "tree"
            ? "max-[899px]:translate-x-0"
            : "max-[899px]:-translate-x-full",
        )}
      >
        {leftPanelView === "camera" ? (
          <DirectorCameraPresetPanel
            onPick={(preset) => {
              
              
              addDirectorCameraWithPreset({
                position: preset.position,
                rotation: preset.rotation,
                target: preset.target,
                fov: preset.fov,
              });
            }}
          />
        ) : null}
        {leftPanelView === "scene" ? <DirectorObjectTree /> : null}
        
        <DirectorPanoramaPanel
          active={leftPanelView === "panorama"}
          panoramaInputs={canvasMediaInputs}
          currentPanoramaSourceId={resolvedPanoramaSourceId}
          onSelectPanorama={(sourceNodeId) => setPanoramaSourceId(sourceNodeId)}
          onLocalAsset={(asset) => {
            
            const id = `local-${Date.now()}`;
            setLocalPanoramaAsset({ id, ...asset });
            setPanoramaSourceId(directorLocalPanoramaSourceNodeId(id));
          }}
        />
        <DirectorAspectPanel active={leftPanelView === "aspect"} />
        
        <DirectorCharacterPanel
          key={leftPanelView}
          active={leftPanelView === "character"}
        />
      </aside>

      <DirectorIconRail
        onPanoramaSourceChange={setPanoramaSourceId}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        
        //   `F(r.id)` ⟹ ⟹ **一个**动作把左侧面板切成那个模式（互斥）。
        
        //   顺序一错就会两个面板同时在 ⟹ ⟹ 现在合并成**一次**切换。
        onSelectLeftPanelView={(view) => setLeftPanelView(view)}
        
        //   由左侧面板模式派生 ⟹ ⟹ 这里把模式传下去，rail 不再自带第二份真相。
        panelView={leftPanelView}
        onOpenTutorial={() => {
          
          
          // ⟹ 引导气泡住在时间轴面板里（面板关闭时组件直接 return null）⟹
          
          //   （localStorage）⟹ 还要先清掉那个标记，否则点了「使用教程」
          //   什么也不会发生（那又是一枚「点了没反应」的死按钮）。
          try {
            window.localStorage.removeItem("director-timeline-coach-dismissed");
          } catch {
            /* storage 不可用时仅会话内生效 */
          }
          useDirectorStore.getState().setTimelinePanelOpen(true);
          window.dispatchEvent(new CustomEvent("director:open-tutorial"));
        }}
      />

      
      {shortcutsOpen ? (
        <DirectorShortcutsDialog onClose={() => setShortcutsOpen(false)} />
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          {activeMobilePanel ? (
            <button
              type="button"
              aria-label="关闭移动端面板"
              onClick={closeMobilePanel}
              className="absolute inset-0 z-20 hidden bg-black/45 max-[899px]:block"
            />
          ) : null}

          <main
            className={cn(
              "absolute inset-y-0 min-w-0 max-[899px]:inset-x-0",
              /* */
              viewportPanelsCollapsed
                ? "left-[48px] right-[281px]"
                : "left-[281px] right-[281px]",
            )}
          >
            <DirectorViewport
              onOpenTree={() => openMobilePanel("tree")}
              onOpenInspector={() => openMobilePanel("inspector")}
              panoramaInput={selectedPanoramaInput}
              onPanoramaStatusChange={setPanoramaRuntimeState}
              videoExportRequest={videoExportRequest}
              onVideoExportProgress={setExportProgress}
              onVideoExportCompleted={completeVideoExport}
              onVideoExportFailed={failVideoExport}
              
              // 同一行（`flex items-center gap-2` 居中）。此前两者各自绝对
              // 定位（工具条 z-10 @(651,904) / prompt 条 z-20 @(266,908)），
              // 几乎完全重叠且后者吞掉前者点击；现由 DirectorViewport 的
              // `data-director-bottom-bar` 统一承载。
              bottomBarExtra={<DirectorScenePromptBar />}
            />
          </main>

          
          <aside
            ref={inspectorPanelRef}
            aria-label="属性"
            aria-hidden={inspectorMobileInactive ? "true" : undefined}
            inert={inspectorMobileInactive}
            data-director-focus-scope={
              activeMobileFocusScope === "inspector" ? "inspector" : undefined
            }
            data-director-mobile-panel-state={
              activeMobilePanel === "inspector" ? "open" : "closed"
            }
            className={cn(
              /* */
              "absolute -top-9 bottom-0 right-0 z-30 w-[281px] overflow-hidden transition-transform duration-200",
              /* */
              "max-[899px]:top-0",
              activeMobilePanel === "inspector"
                ? "max-[899px]:translate-x-0"
                : "max-[899px]:translate-x-full",
            )}
          >
            <DirectorInspector
              activeCapture={activeCapture}
              onSendCapture={sendCapture}
              onSendAllCaptures={sendAllCaptures}
              panoramaInputs={canvasMediaInputs}
              selectedPanoramaSourceId={resolvedPanoramaSourceId}
              panoramaRuntimeState={panoramaRuntimeState}
              onPanoramaSourceChange={setPanoramaSourceId}
            />
          </aside>

        </div>

        <DirectorTimeline
          trailing={
            
            // 右端的**浅色主按钮** `(1804,1025) 108x28`，`bg-[#f7f7f7]` /
            // `text-[#141414]` / 12px medium / `rounded-lg`，**纯文字没有图标**。
            
            <div className="relative">
              <button
                type="button"
                data-director-export-trigger
                
                
                //   "export-to-canvas"`，且它**自带**一枚 1px 的图标锚点
                //   `data-director-timeline-guide-icon="true"`）⟹ 这里挂上同款标记。
                data-director-timeline-guide-target="export-to-canvas"
                aria-expanded={exportPanelOpen}
                disabled={workspaceBusy}
                onClick={toggleExportPanel}
                className={cn(
                  "relative flex h-7 shrink-0 items-center gap-2 rounded-lg bg-[#f7f7f7] px-3 text-[12px] font-medium leading-none text-[#141414] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60",
                  exportPanelOpen && "bg-white",
                )}
              >
                <span>导出视频到画布</span>
                
                <span
                  aria-hidden
                  data-director-timeline-guide-icon="true"
                  style={{
                    position: "absolute",
                    left: 32,
                    top: "50%",
                    width: 1,
                    height: 1,
                    pointerEvents: "none",
                  }}
                />
              </button>
              <DirectorExportPanel
                open={exportPanelOpen}
                status={exportStatus}
                durationSeconds={exportDuration}
                maxDurationSeconds={timelineDuration}
                aspectRatio={exportAspectRatio}
                progress={exportProgress}
                error={exportError}
                onDurationChange={changeExportDuration}
                onAspectRatioChange={changeExportAspectRatio}
                onSubmit={beginVideoExport}
              />
            </div>
          }
        />

        
        {followTargetId ? (
          <div
            data-director-follow-banner
            className="pointer-events-none fixed left-1/2 top-0 z-[305] -translate-x-1/2 motion-safe:transition-opacity motion-safe:duration-200"
          >
            
            <div className="pointer-events-auto flex items-center gap-2 rounded-b-xl border border-[#e46525] bg-[#e46525] px-3 py-1.5 text-white shadow-md">
              <span className="inline-block size-2 shrink-0 rounded-full bg-white" />
              <span className="text-sm">正在跟随</span>
              <span className="relative ml-1 inline-flex">
                <button
                  type="button"
                  data-director-follow-cancel
                  aria-label="退出跟随"
                  aria-keyshortcuts="Escape"
                  onClick={() => {
                    if (activeCameraId) {
                      updateCamera(activeCameraId, { followTargetId: null });
                    }
                  }}
                  
                  
                  // ★★ **那是错的**，错在两处：
                  
                  //    它的**内层面板**在 `active` 时是 `pointer-events-auto`
                  
                  
                  //    「取消」是点得动的**；按钮自己**没写** pointer-events，
                  //    是从面板继承的 auto。
                  
                  //    量的是**未激活**的那块横幅（opacity 0 / aria-hidden /
                  //    inert / pe:none）⟹ 命中穿透是**设计如此**，不是缺陷。
                  
                  
                  
                  //
                  // ★★ **但真正的差异在别处**（这一条更要紧）：
                  
                  //    它的唯一调用点传的是 `prefix = 正在定位/正在跟随`、
                  //    `nickname = 对方昵称`、`colorHex = 对方颜色`。
                  
                  //    它的机位跟随状态在**检查器**里（跟随目标／不跟随／
                  //    跟随视角／跟随偏移）＋ 时间轴上的「跟随：」前缀。
                  
                  
                  
                  
                  //    ★ 不在代码里替用户发明。
                  className="peer rounded-full bg-white px-2 py-0.5 text-xs font-medium leading-none text-gray-900 transition-colors hover:bg-white/90"
                >
                  
                  取消ESC
                </button>
                <span
                  role="tooltip"
                  data-director-follow-hint
                  className="pointer-events-none absolute left-1/2 top-full z-10 mt-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/90 px-2 py-1 text-xs font-normal text-white opacity-0 shadow-md transition-opacity peer-hover:opacity-100 peer-focus-visible:opacity-100"
                >
                  按 ESC 退出
                </span>
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
