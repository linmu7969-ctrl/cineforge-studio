"use client";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  MiniMap,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type EdgeChange,
  type ReactFlowInstance,
  type OnConnectEnd,
  type OnConnectStart,
  type OnMoveEnd,
  BackgroundVariant,
  SelectionMode,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import {
  getDefaultNodeData,
  useCanvasStore,
  type GraphSnapshot,
} from "@/store/canvasStore";
import {
  CINEFORGE_COMMAND_FEEDBACK_CATALOG,
  projectCineForgeCommandFeedback,
} from "@/lib/cineforgeCommandFeedback";
import { runCineForgeCommandFeedbackFixtureScenes } from "@/lib/cineforgeCommandFeedbackFixture";
import {
  parseCineForgeGraphDocument,
  runCineForgeGraphDocumentPureCorpus,
} from "@/lib/cineforgeGraphDocument";
import { planCineForgeReactFlowChanges } from "@/lib/cineforgeReactFlowChangeRouting";
import {
  CINEFORGE_MEDIA_INGRESS_PROFILES,
  reduceCineForgeShotSourceLifecycle,
  validateCineForgeMediaIngressIntent,
  type CineForgeShotSourceRecord,
  type CineForgeShotSourceEvent,
} from "@/lib/cineforgeMediaIngress";
import {
  estimateCineForgeDataUrlBytes,
  CineForgeFakeMaterializer,
  CineForgeMediaLeaseLedger,
  type CineForgeFakeLocator,
} from "@/lib/cineforgeMediaLease";
import {
  CINEFORGE_EDITOR_PROFILES,
  getCineForgeProfileInvariantViolations,
  normalizeCineForgeEditorValue,
  pushCineForgeLocalHistory,
  reduceCineForgeEditorSession,
  type CineForgeEditorProfile,
  type CineForgeEditorSessionSnapshot,
  type CineForgeEditorSessionEvent,
  type CineForgeEditorSessionResult,
  type CineForgeLocalHistoryBudget,
  type CineForgeLocalHistoryEntry,
} from "@/lib/cineforgeEditorSession";
import {
  classifyCineForgeDimensionField,
  detectCineForgeDimensionAuthorityConflicts,
  makeCineForgeEditorBaseline,
  parseCineForgeDisplayDimensions,
  planCineForgeFitTransform,
  type CineForgeDimensionConflict,
  type CineForgeDimensionFieldClassification,
} from "@/lib/cineforgeMediaDimensionAuthority";
import {
  getDirectorProjectRegistrySnapshot,
  useDirectorStore,
} from "@/store/directorStore";
import { useUIStore } from "@/store/uiStore";
import { TopNavBar } from "@/components/TopNavBar";
import { LeftSidebar } from "@/components/LeftSidebar";
import { BottomToolbar } from "@/components/BottomToolbar";
import { KeyboardShortcutsDialog } from "@/components/KeyboardShortcutsDialog";
import { ImagePreviewOverlay } from "@/components/ImagePreviewOverlay";
import { AssetManagerPanel } from "@/components/AssetManagerPanel";
import { useWorkbenchEditor } from "@/lib/useWorkbenchEditor";
import { assetData, syncAgentCanvas, uploadWorkbenchAsset, workbenchOrigin, workbenchProjectId } from "@/lib/workbenchApi";
import {
  CanvasContextMenu,
  type CanvasContextMenuTarget,
} from "@/components/CanvasContextMenu";
import { AgentDrawer } from "@/components/AgentDrawer";
import { StoryboardBoard } from "@/components/StoryboardBoard";
import { CanvasEmptyState } from "@/components/CanvasEmptyState";
import { FollowBanner } from "@/components/FollowBanner";
import { StoryboardScriptEditor } from "@/components/StoryboardScriptEditor";
import { ScriptNode } from "@/components/nodes/ScriptNode";
import { ScriptGeneratorNode } from "@/components/nodes/ScriptGeneratorNode";
import { ScriptV2Node } from "@/components/nodes/ScriptV2Node";
import { ImageNode } from "@/components/nodes/ImageNode";
import { TextNode } from "@/components/nodes/TextNode";
import { VideoNode } from "@/components/nodes/VideoNode";
import { ScriptExecutionNode } from "@/components/nodes/ScriptExecutionNode";
import { StoryboardGroupNode } from "@/components/nodes/StoryboardGroupNode";
import { ShotBreakdownNode } from "@/components/nodes/ShotBreakdownNode";
import { ShotBreakdownResultNode } from "@/components/nodes/ShotBreakdownResultNode";
import { VideoClipNode } from "@/components/nodes/VideoClipNode";
import { AudioNode } from "@/components/nodes/AudioNode";
import { LongVideoProcessNode } from "@/components/nodes/LongVideoProcessNode";
import { DeletableEdge } from "@/components/nodes/DeletableEdge";
import { getCineForgeOrganizeViewport, organizeCineForgeNodes } from "@/lib/cineforgeOrganize";
import {
  proposedCineForgeConnectionFromEdge,
  validateCineForgeGraphConnection,
} from "@/lib/cineforgeGraphConnection";
import {
  reconcileCineForgeUiOwners,
  type CineForgeUiOwnerSnapshot,
} from "@/lib/cineforgeUiOwnerReconciliation";
import {
  collectLiveDirectorProjectOwners,
  createDirectorOwnerReachabilitySignature,
  planDirectorOwnerReachability,
} from "@/lib/directorOwnerReconciliation";
import {
  isCineForgeCanvasCommandKey,
  isCineForgeEditableCommandTarget,
  resolveCineForgeBlockingForegroundSurface,
} from "@/lib/cineforgeSelectionCommandContext";
import {
  getCineForgeHostCenterClientPoint,
  getCineForgeViewportForFlowAtHostCenter,
  isValidCineForgeViewport,
  planCineForgeResponsiveViewportProjection,
  type CineForgeViewport,
  type CineForgeViewportOwnership,
} from "@/lib/cineforgeViewportPlacement";

const DirectorDesk = lazy(() => import("@/components/director/DirectorDesk"));

const nodeTypes = {
  script: ScriptNode,
  image: ImageNode,
  text: TextNode,
  video: VideoNode,
  "script-execution": ScriptExecutionNode,
  "script-generator": ScriptGeneratorNode,
  "script-v2": ScriptV2Node,
  "storyboard-group": StoryboardGroupNode,
  "shot-breakdown": ShotBreakdownNode,
  "shot-breakdown-result": ShotBreakdownResultNode,
  "video-clip": VideoClipNode,
  audio: AudioNode,
  "long-video-process": LongVideoProcessNode,
};

const edgeTypes = { default: DeletableEdge };
const emptyNodes: Node[] = [];
const emptyEdges: Edge[] = [];
const desktopViewport = { x: -583.8, y: 260.8, zoom: 0.526 };
const compactViewport = { x: 17, y: 128, zoom: 0.28 };

const ARROW_NUDGE: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

interface CineForgeAssetLayoutLogEntry {
  operationId: number;
  canvasId: string;
  status: "committed" | "skipped";
  reason:
    | "committed"
    | "capture-unavailable"
    | "canvas-changed"
    | "instance-changed"
    | "operation-superseded"
    | "viewport-changed"
    | "host-unavailable"
    | "invalid-target"
    | "host-unchanged";
}

interface CineForgeViewportOwnerLogEntry {
  canvasId: string;
  status: "committed" | "skipped";
  reason:
    | "bootstrap-applied"
    | "stable-restored"
    | "viewport-accepted"
    | "projection-echo"
    | "canvas-changed"
    | "invalid-viewport"
    | "canvas-unavailable"
    | "resize-anchor"
    | "resize-anchor-not-applicable"
    | "breakpoint-flip-delegated"
    | "live-frame";
  ownership: CineForgeViewportOwnership | null;
  viewport: CineForgeViewport | null;
}

interface CineForgeViewportEventResult {
  status: "committed" | "skipped";
  reason: CineForgeViewportOwnerLogEntry["reason"];
}

declare global {
  interface Window {
    __cineforge_asset_layout_log: CineForgeAssetLayoutLogEntry[];
    __cineforge_viewport_owner_log: CineForgeViewportOwnerLogEntry[];
    __cineforge_detect_dimension_conflicts?: (
      canvasId?: string,
    ) => CineForgeDimensionConflict[];
    __cineforge_classify_dimension_field?: (
      field: string,
    ) => CineForgeDimensionFieldClassification;
    __cineforge_parse_display_dimensions?: (
      value: unknown,
    ) => { width: number; height: number } | null;
    __cineforge_editor_profiles?: Record<string, CineForgeEditorProfile>;
    __cineforge_editor_profile_violations?: (profile: CineForgeEditorProfile) => string[];
    __cineforge_editor_normalize?: (
      profile: CineForgeEditorProfile,
      value: string,
    ) => string;
    __cineforge_editor_session_reduce?: (
      snapshot: CineForgeEditorSessionSnapshot,
      event: CineForgeEditorSessionEvent,
    ) => CineForgeEditorSessionResult;
    __cineforge_editor_local_history_push?: (
      history: readonly CineForgeLocalHistoryEntry[],
      entry: CineForgeLocalHistoryEntry,
      budget?: CineForgeLocalHistoryBudget,
    ) => CineForgeLocalHistoryEntry[];
    __cineforge_editor_local_history_entry?: (
      kind: string,
      at: number,
      value: string,
    ) => { kind: string; at: number; value: string };
    __cineforge_command_feedback_fixture_scenes?: () => Record<
      string,
      { ok: boolean; detail?: unknown }
    >;
    __cineforge_graph_document_corpus?: () => Record<
      string,
      { ok: boolean; detail?: unknown }
    >;
    __cineforge_graph_document_parse?: (
      input: string | unknown,
      policies?: import("@/lib/cineforgeGraphDocument").GraphDocumentPolicies,
    ) => { status: string; reason?: string };
    __cineforge_default_node_data?: (type: string) => Record<string, unknown>;
    __cineforge_change_routing_plan?: (
      snapshot: import("@/lib/cineforgeReactFlowChangeRouting").CineForgeReactFlowChangeRoutingSnapshot,
      request: import("@/lib/cineforgeReactFlowChangeRouting").CineForgeReactFlowChangeRoutingRequest,
    ) => unknown;
    __cineforge_media_ingress_profiles?: Record<
      string,
      {
        profileId: string;
        cardinalityMin: number;
        cardinalityMax: number | null;
        target: string;
        projectionPolicy: string;
      }
    >;
    __cineforge_media_ingress_validate?: (input: {
      profileId: string;
      descriptors: readonly {
        kind: "LOCAL_FILE";
        name: string;
        declaredMimeType: string;
        sizeBytes: number;
        lastModified: number;
      }[];
      canvasExists: boolean;
      canvasGeneration: number;
      expectedCanvasGeneration: number;
    }) => {
      status: "accepted" | "rejected";
      reasons: string[];
      family: string | null;
    };
    __cineforge_media_lease_ledger_new?: () => CineForgeMediaLeaseLedger;
    __cineforge_media_materializer_new?: (
      ledger: CineForgeMediaLeaseLedger,
    ) => {
      materialize: (input: {
        canvasId: string;
        nodeId: string;
        contentFingerprint: string;
      }) => (
        plan: {
          outcome: "ok" | "fail" | "stale";
          isOwnerCurrent?: () => boolean;
        },
      ) => {
        status: string;
        reason?: string;
        locator?: CineForgeFakeLocator;
        leaseId?: string;
      };
    };
    __cineforge_shot_source_reduce?: (
      record: CineForgeShotSourceRecord,
      event: CineForgeShotSourceEvent,
    ) => CineForgeShotSourceRecord;
    __cineforge_estimate_data_url_bytes?: (dataUrl: string) => number;
    __cineforge_command_feedback_catalog?: readonly {
      surfaceId: string;
      component: string;
      feedbackKind: string;
      commands: readonly string[];
      profile: string;
    }[];
    __cineforge_project_command_feedback?: (
      status: "accepted" | "no-op" | "rejected" | "stale" | "invalid-target" | "conflict",
    ) => { disposition: "success" | "error" | "pending" | "inert"; announce: boolean };
    __cineforge_annotate_fit_mapping?: () => {
      baseline: {
        mediaId: string;
        width: number;
        height: number;
        mediaRevision: number;
        fit: string;
      };
      transform: {
        fit: string;
        scale: number;
        renderWidth: number;
        renderHeight: number;
        offsetX: number;
        offsetY: number;
        frameWidth: number;
        frameHeight: number;
        intrinsicWidth: number;
        intrinsicHeight: number;
      };
    } | null;
    __cineforge_apply_viewport_event?: (
      expectedCanvasId: string,
      viewport: CineForgeViewport,
    ) => CineForgeViewportEventResult;
    __cineforge_get_viewport_ownership?: () => Record<
      string,
      CineForgeViewportOwnership
    >;
  }
}

function sameViewport(left: CineForgeViewport, right: CineForgeViewport): boolean {
  return (
    Math.abs(left.x - right.x) <= 0.001 &&
    Math.abs(left.y - right.y) <= 0.001 &&
    Math.abs(left.zoom - right.zoom) <= 0.000001
  );
}

if (typeof window !== "undefined") {
  window.__cineforge_asset_layout_log = [];
  window.__cineforge_viewport_owner_log = [];
}

export default function Home() {
  const workbench = useWorkbenchEditor();
  const uploadInput = useRef<HTMLInputElement>(null);
  const [uploadStatus, setUploadStatus] = useState("");
  const {
    getActiveCanvas,
    setNodes: setStoreNodes,
    addNodeAtFlowCenter,
    addEdge: addStoreEdge,
    removeEdge,
    selectNode,
    selectElements,
    selectedNodeIds,
    selectedEdgeIds,
    routeReactFlowChanges,
    groupSelectedNodes,
    ungroupSelectedNodes,
    removeSelectedNodes,
    nudgeSelectedNodes,
    undo,
    redo,
    duplicateSelectedNodes,
    setViewport: setStoreViewport,
    activeCanvasId,
    canvases,
    historyByCanvas,
  } = useCanvasStore();
  const {
    showMinimap,
    showGrid,
    showEdges,
    snapToGrid,
    canvasTool,
    editorMode,
    isAssetPanelOpen,
    isAgentOpen,
    toggleAssetPanel,
    toggleCanvasDropdown,
    toggleAddNodePanel,
    isShortcutsPanelOpen,
    toggleShortcutsPanel,
    setCanvasTool,
    setZoomLevel,
    activeDirectorNodeId,
    activeDirectorCanvasId,
    closeDirectorDesk,
    imagePreview,
    closeImagePreview,
    imageAnnotate,
    closeImageAnnotate,
    imageElementEdit,
    closeImageElementEdit,
  } = useUIStore();

  const activeCanvas = getActiveCanvas();
  const nodes = activeCanvas?.nodes ?? emptyNodes;
  const edges = activeCanvas?.edges ?? emptyEdges;
  const flowRef = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const flowContainerRef = useRef<HTMLElement | null>(null);

  
  
  
  //
  //   为什么必须有这一段：`activeCanvasId` 只活在**当前标签页的内存**里，
  //   `window.open` 开出来的新标签页有**自己的 store 实例**，从
  //   `createInitialState` 的默认值起步（`canvasStore.ts:1175`
  //   `activeCanvasId: "canvas-2"`）⟹ 光在 `/project` 里 `setActiveCanvas`
  //   对新标签页毫无作用。
  //
  //   三条边界：
  //   ① 认不出来的 id **静默忽略并保留默认画布** —— 不能因为一个坏参数
  //      就白屏或崩；② 已经是当前画布就**不重复切**；③ 用 `getState()` 取，
  //      不把 `canvases` 引进依赖数组，否则每张画布变动都重跑这段。
  useEffect(() => {
    if (typeof window === "undefined") return;
    const wanted = new URLSearchParams(window.location.search).get("canvas");
    if (!wanted) return;
    const state = useCanvasStore.getState();
    if (state.activeCanvasId === wanted) return;
    if (!state.canvases.some((canvas) => canvas.id === wanted)) return;
    state.setActiveCanvas(wanted);
  }, []);

  
  //
  
  // 原来注册在**冒泡**阶段，而 React Flow 在 `.react-flow__pane` 处
  // `stopPropagation` 掉了 `dblclick` ⟹ 这个挂在**容器**上等冒泡的监听器
  // **永远收不到**。运行时实测的事件路径：
  //     容器**捕获** 1 → pane 冒泡 1 → 容器冒泡 **0**（断）
  // 捕获阶段是自顶向下的，**先于** pane 上的处理器 ⟹ 改成 `{ capture: true }`
  // 就能收到，同一个 effect 的 add/remove 两侧一起改（漏改 cleanup 会留下
  // 一个再也摘不掉的监听器）。
  //
  // ★ 758 列的第三个方向「改用 React Flow 的 `onPaneDoubleClick` prop」
  //   **不可用**：`@xyflow/react` v12 的类型里没有这个 prop
  //   （`grep -rl onPaneDoubleClick node_modules/@xyflow/react/dist/` 无命中）。
  useEffect(() => {
    const container = flowContainerRef.current;
    if (!container) return;
    const handleDoubleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      // ★ 判据必须是「目标**就是** pane」，不是 `closest('.react-flow__pane')`。
      //   v12 的 DOM 是 `renderer > pane > viewport > nodes > node`：
      //   `.react-flow__pane` 是 viewport 的**最外层**容器，节点在它**里面**
      //   ⟹ `closest()` 对**节点**双击同样为真，那道闸从来没挡住过节点
      //   ⟹ 后果：**双击任意节点都会误开本面板**（pre/post 两次实测都是
      //   面板条目 0 → 9）。
      //   而空白画布上 `elementFromPoint` 命中的正是 pane **自己**
      //   （实测 `isPaneItself=true`）⟹ `classList.contains` 正好对上。
      //   本条的依据是注释里已写明的「**空**画布双击」，不是发明。
      if (!target?.classList.contains("react-flow__pane")) return;
      const state = useUIStore.getState();
      if (!state.isAddNodePanelOpen) state.toggleAddNodePanel();
    };
    container.addEventListener("dblclick", handleDoubleClick, true);
    return () => container.removeEventListener("dblclick", handleDoubleClick, true);
  }, []);
  const assetLayoutOperationRef = useRef(0);
  const assetLayoutFrameRef = useRef<number | null>(null);
  const viewportOwnershipRef = useRef<Map<string, CineForgeViewportOwnership>>(
    new Map([["canvas-2", "bootstrap"]]),
  );
  const [organizeSnapshot, setOrganizeSnapshot] = useState<{ canvasId: string; nodes: Node[]; viewport: { x: number; y: number; zoom: number } } | null>(null);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  
  const [canvasContextMenu, setCanvasContextMenu] = useState<CanvasContextMenuTarget | null>(null);
  const historyStack = historyByCanvas[activeCanvasId];
  const canUndo = (historyStack?.past.length ?? 0) > 0;
  const canRedo = (historyStack?.future.length ?? 0) > 0;
  const dragHistorySnapshot = useRef<{ canvasId: string; snapshot: GraphSnapshot; nodeIds: string[] } | null>(null);
  const connectionGesture = useRef<{
    nodeId: string | null;
    handleId: string | null;
    handleType: "source" | "target" | null;
  } | null>(null);
  const [flowViewport, setFlowViewport] = useState(() => {
    if (activeCanvasId !== "canvas-2") return activeCanvas?.viewport ?? { x: 0, y: 0, zoom: 1 };
    return typeof window !== "undefined" && window.innerWidth <= 768 ? compactViewport : desktopViewport;
  });
  const focusCanvasRoot = useCallback(() => {
    flowContainerRef.current?.focus({ preventScroll: true });
  }, []);

  const flowNodes = useMemo<Node[]>(
    () => {
      const selectedIds = new Set(selectedNodeIds);
      return nodes.map((node) => ({ ...node, selected: selectedIds.has(node.id) }));
    },
    [nodes, selectedNodeIds],
  );
  const flowEdges = useMemo<Edge[]>(() => {
    const selectedIds = new Set(selectedEdgeIds);
    return edges.map((edge) => ({
      ...edge,
      selected: selectedIds.has(edge.id),
    }));
  }, [edges, selectedEdgeIds]);
  const activeNodeIds = useMemo(() => nodes.map((node) => node.id), [nodes]);
  const directorOwnerReachabilitySignature = useMemo(
    () => createDirectorOwnerReachabilitySignature(canvases),
    [canvases],
  );
  const effectivePan = canvasTool === "pan" || isSpacePressed;

  useEffect(() => {
    const liveOwners = collectLiveDirectorProjectOwners(
      useCanvasStore.getState().canvases,
    );
    const registry = getDirectorProjectRegistrySnapshot();
    const plan = planDirectorOwnerReachability({
      liveOwners,
      registry,
    });
    if (plan.activeOwnerInvalidated) closeDirectorDesk();
    useDirectorStore.getState().reconcileProjectOwners(liveOwners);
    const invalidatedOwner = plan.activeOwnerInvalidated
      ? registry.activeSession?.owner ?? null
      : null;
    if (invalidatedOwner) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          useDirectorStore
            .getState()
            .clearTombstonedProjectOwner(invalidatedOwner);
        });
      });
    }
  }, [closeDirectorDesk, directorOwnerReachabilitySignature]);

  useEffect(() => {
    const owners: CineForgeUiOwnerSnapshot = {
      imagePreview: imagePreview
        ? { canvasId: imagePreview.canvasId, nodeId: imagePreview.nodeId }
        : null,
      imageAnnotate: imageAnnotate
        ? { canvasId: imageAnnotate.canvasId, nodeId: imageAnnotate.nodeId }
        : null,
      imageElementEdit: imageElementEdit
        ? { canvasId: imageElementEdit.canvasId, nodeId: imageElementEdit.nodeId }
        : null,
      director: activeDirectorNodeId
        ? {
            canvasId: activeDirectorCanvasId ?? "",
            nodeId: activeDirectorNodeId,
          }
        : null,
    };
    const result = reconcileCineForgeUiOwners({
      activeCanvasId,
      activeNodeIds,
      owners,
    });
    const invalidOwners = new Set(result.invalidOwners);

    if (invalidOwners.has("imagePreview")) closeImagePreview();
    if (invalidOwners.has("imageAnnotate")) closeImageAnnotate();
    if (invalidOwners.has("imageElementEdit")) closeImageElementEdit();
    if (invalidOwners.has("director")) {
      if (owners.director) {
        useDirectorStore.getState().closeSession({
          route: "cineforge",
          canvasId: owners.director.canvasId,
          sourceNodeId: owners.director.nodeId,
        });
      }
      closeDirectorDesk();
    }
  }, [
    activeCanvasId,
    activeDirectorCanvasId,
    activeDirectorNodeId,
    activeNodeIds,
    closeDirectorDesk,
    closeImageAnnotate,
    closeImageElementEdit,
    closeImagePreview,
    imageAnnotate,
    imageElementEdit,
    imagePreview,
  ]);

  useEffect(() => {
    if (activeDirectorNodeId !== null) return;
    useDirectorStore.getState().closeSession();
  }, [activeDirectorNodeId]);

  useEffect(() => {
    const imageOwner = imageAnnotate ?? imageElementEdit;
    if (!imageOwner) return;
    const ownsSelection =
      selectedNodeIds.length === 1 && selectedNodeIds[0] === imageOwner.nodeId;
    if (!ownsSelection) {
      closeImageAnnotate();
      closeImageElementEdit();
    }
  }, [
    closeImageAnnotate,
    closeImageElementEdit,
    imageAnnotate,
    imageElementEdit,
    selectedNodeIds,
  ]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      routeReactFlowChanges({
        expectedActiveCanvasId: activeCanvasId,
        nodeChanges: changes,
      });
    },
    [activeCanvasId, routeReactFlowChanges],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      routeReactFlowChanges({
        expectedActiveCanvasId: activeCanvasId,
        edgeChanges: changes,
      });
    },
    [activeCanvasId, routeReactFlowChanges],
  );

  const validateActiveConnection = useCallback((params: Connection | Edge) => {
    const canvas = useCanvasStore.getState().getActiveCanvas();
    return validateCineForgeGraphConnection(
      proposedCineForgeConnectionFromEdge(params, "react-flow"),
      canvas?.nodes ?? [],
      canvas?.edges ?? [],
    );
  }, []);

  const isValidConnection = useCallback(
    (params: Connection | Edge) =>
      validateActiveConnection(params).status === "allow",
    [validateActiveConnection],
  );

  const onConnect = useCallback(
    (params: Connection) => {
      const validation = validateActiveConnection(params);
      if (validation.status === "reject") return;
      const { connection } = validation;
      addStoreEdge({
        id: `e-${connection.sourceNodeId}-${connection.targetNodeId}-${Date.now()}`,
        source: connection.sourceNodeId,
        sourceHandle: connection.sourceHandleId,
        target: connection.targetNodeId,
        targetHandle: connection.targetHandleId,
        type: "default",
      });
    },
    [addStoreEdge, validateActiveConnection],
  );

  const onConnectStart = useCallback<OnConnectStart>((_, params) => {
    connectionGesture.current = params;
  }, []);

  const onConnectEnd = useCallback<OnConnectEnd<Node>>(() => {
    connectionGesture.current = null;
  }, []);

  const applyViewportEvent = useCallback(
    (
      expectedCanvasId: string,
      viewport: CineForgeViewport,
      options?: { live?: boolean },
    ): CineForgeViewportEventResult => {
      
      // projection only; the stable store commit lands once per gesture on
      // the move end (or immediately for explicit no-animation commands,
      // which keep the default stable path).
      const liveFrame = options?.live === true;
      const log = (
        status: CineForgeViewportOwnerLogEntry["status"],
        reason: CineForgeViewportOwnerLogEntry["reason"],
        ownership: CineForgeViewportOwnership | null,
      ): CineForgeViewportEventResult => {
        window.__cineforge_viewport_owner_log.push({
          canvasId: expectedCanvasId,
          status,
          reason,
          ownership,
          viewport: isValidCineForgeViewport(viewport) ? { ...viewport } : null,
        });
        return { status, reason };
      };

      if (useCanvasStore.getState().activeCanvasId !== expectedCanvasId) {
        return log("skipped", "canvas-changed", null);
      }
      if (!isValidCineForgeViewport(viewport)) {
        return log("skipped", "invalid-viewport", null);
      }

      const ownership =
        viewportOwnershipRef.current.get(expectedCanvasId) ??
        (expectedCanvasId === "canvas-2" ? "bootstrap" : "stable");
      const bootstrapViewport =
        expectedCanvasId === "canvas-2"
          ? window.matchMedia("(max-width: 768px)").matches
            ? compactViewport
            : desktopViewport
          : null;
      if (
        ownership === "bootstrap" &&
        bootstrapViewport &&
        sameViewport(bootstrapViewport, viewport)
      ) {
        return log("committed", "projection-echo", ownership);
      }

      setFlowViewport(viewport);
      setZoomLevel(Math.round(viewport.zoom * 100));
      if (liveFrame) {
        
        // ownership flips to stable immediately even though the stored
        // (stable) viewport value still lands via the move-end commit.
        viewportOwnershipRef.current.set(expectedCanvasId, "stable");
        return log("committed", "live-frame", "stable");
      }

      viewportOwnershipRef.current.set(expectedCanvasId, "stable");
      setStoreViewport(viewport);
      return log("committed", "viewport-accepted", "stable");
    },
    [setStoreViewport, setZoomLevel],
  );

  const onViewportChange = useCallback(
    (viewport: CineForgeViewport) => {
      applyViewportEvent(activeCanvasId, viewport, { live: true });
    },
    [activeCanvasId, applyViewportEvent],
  );

  const onMoveEnd = useCallback<OnMoveEnd>(
    () => {
      
      // when a newer command interrupted it — commit the instance's CURRENT
      // live viewport so the newest command always wins.
      const live = flowRef.current?.getViewport();
      if (!live) return;
      applyViewportEvent(activeCanvasId, live);
    },
    [activeCanvasId, applyViewportEvent],
  );

  useEffect(() => {
    window.__cineforge_apply_viewport_event = applyViewportEvent;
    window.__cineforge_get_viewport_ownership = () =>
      Object.fromEntries(viewportOwnershipRef.current.entries());
    return () => {
      delete window.__cineforge_apply_viewport_event;
      delete window.__cineforge_get_viewport_ownership;
    };
  }, [applyViewportEvent]);

  
  // read-only observation over the canvas graph; no visual or state change.
  useEffect(() => {
    window.__cineforge_detect_dimension_conflicts = (canvasId?: string) => {
      const state = useCanvasStore.getState();
      const canvas = state.canvases.find(
        (item) => item.id === (canvasId ?? state.activeCanvasId),
      );
      if (!canvas) return [];
      const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
      const conflicts: CineForgeDimensionConflict[] = [];
      for (const node of canvas.nodes) {
        const sourceEdge = canvas.edges.find(
          (edge) => edge.target === node.id,
        );
        const source = sourceEdge ? byId.get(sourceEdge.source) : undefined;
        conflicts.push(
          ...detectCineForgeDimensionAuthorityConflicts(node, source),
        );
      }
      return conflicts;
    };
    window.__cineforge_classify_dimension_field = classifyCineForgeDimensionField;
    window.__cineforge_parse_display_dimensions = parseCineForgeDisplayDimensions;
    
    window.__cineforge_editor_profiles = CINEFORGE_EDITOR_PROFILES;
    window.__cineforge_editor_profile_violations = getCineForgeProfileInvariantViolations;
    window.__cineforge_editor_normalize = normalizeCineForgeEditorValue;
    window.__cineforge_editor_session_reduce = reduceCineForgeEditorSession;
    window.__cineforge_editor_local_history_push = pushCineForgeLocalHistory;
    window.__cineforge_editor_local_history_entry = (kind, at, value) => ({ kind, at, value });
    
    // validation diagnostics (pure).
    window.__cineforge_media_ingress_profiles = CINEFORGE_MEDIA_INGRESS_PROFILES;
    window.__cineforge_media_ingress_validate = validateCineForgeMediaIngressIntent;
    
    window.__cineforge_shot_source_reduce = reduceCineForgeShotSourceLifecycle;
    
    window.__cineforge_command_feedback_catalog = CINEFORGE_COMMAND_FEEDBACK_CATALOG;
    window.__cineforge_project_command_feedback = projectCineForgeCommandFeedback;
    
    // deterministic fixture world + §13.2 scene runner (pure).
    window.__cineforge_command_feedback_fixture_scenes =
      runCineForgeCommandFeedbackFixtureScenes;
    
    window.__cineforge_graph_document_corpus = runCineForgeGraphDocumentPureCorpus;
    window.__cineforge_graph_document_parse = parseCineForgeGraphDocument;
    
    window.__cineforge_default_node_data = (type: string) => getDefaultNodeData(type);
    
    window.__cineforge_change_routing_plan = planCineForgeReactFlowChanges;
    
    window.__cineforge_estimate_data_url_bytes = estimateCineForgeDataUrlBytes;

    
    // materializer diagnostics (pure, deterministic, no network).
    window.__cineforge_media_lease_ledger_new = () => new CineForgeMediaLeaseLedger();
    window.__cineforge_media_materializer_new = (ledger) =>
      new CineForgeFakeMaterializer(ledger);
    
    // annotate editor — declared intrinsic plane to visible frame.
    window.__cineforge_annotate_fit_mapping = () => {
      const annotate = useUIStore.getState().imageAnnotate;
      if (!annotate) return null;
      const surface = document.querySelector(
        "[data-image-annotate-canvas]",
      );
      const rect = surface?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      const transform = planCineForgeFitTransform({
        intrinsicWidth: annotate.width,
        intrinsicHeight: annotate.height,
        frameWidth: rect.width,
        frameHeight: rect.height,
        fit: annotate.fit,
      });
      if (!transform) return null;
      return {
        baseline: makeCineForgeEditorBaseline({
          mediaId: annotate.imageUrl,
          width: annotate.width,
          height: annotate.height,
          mediaRevision: annotate.mediaRevision,
          fit: annotate.fit,
        }),
        transform,
      };
    };
    return () => {
      delete window.__cineforge_detect_dimension_conflicts;
      delete window.__cineforge_classify_dimension_field;
      delete window.__cineforge_parse_display_dimensions;
      delete window.__cineforge_annotate_fit_mapping;
      delete window.__cineforge_editor_profiles;
      delete window.__cineforge_editor_profile_violations;
      delete window.__cineforge_editor_normalize;
      delete window.__cineforge_editor_session_reduce;
      delete window.__cineforge_editor_local_history_push;
      delete window.__cineforge_editor_local_history_entry;
      delete window.__cineforge_media_ingress_profiles;
      delete window.__cineforge_media_ingress_validate;
      delete window.__cineforge_shot_source_reduce;
      delete window.__cineforge_command_feedback_catalog;
      delete window.__cineforge_project_command_feedback;
      delete window.__cineforge_command_feedback_fixture_scenes;
      delete window.__cineforge_graph_document_corpus;
      delete window.__cineforge_graph_document_parse;
      delete window.__cineforge_default_node_data;
      delete window.__cineforge_change_routing_plan;
      delete window.__cineforge_estimate_data_url_bytes;

      delete window.__cineforge_media_lease_ledger_new;
      delete window.__cineforge_media_materializer_new;
    };
  }, []);

  const addNodeAtHostCenter = useCallback(
    (type: string, data?: Record<string, unknown>) => {
      const instance = flowRef.current;
      const host =
        flowContainerRef.current?.querySelector<HTMLElement>(
          "[data-cineforge-react-flow-host]",
        ) ?? null;
      if (!instance || !host) return;

      const hostRect = host.getBoundingClientRect();
      const clientCenter = getCineForgeHostCenterClientPoint({
        left: hostRect.left,
        top: hostRect.top,
        width: hostRect.width,
        height: hostRect.height,
      });
      if (!clientCenter) return;

      try {
        const inWorkbench = Boolean(workbenchProjectId());
        const placed = addNodeAtFlowCenter(
          type,
          instance.screenToFlowPosition(clientCenter),
          data,
          inWorkbench,
        );
        if (!inWorkbench || !placed) return;
        const x = placed.x + placed.width / 2;
        const y = placed.y + placed.height / 2;
        const screen = instance.flowToScreenPosition({ x, y });
        const margin = 40;
        if (screen.x < hostRect.left + margin || screen.x > hostRect.right - margin ||
            screen.y < hostRect.top + margin || screen.y > hostRect.bottom - margin) {
          void instance.setCenter(x, y, { zoom: instance.getZoom() });
        }
      } catch {
        // A stale/unmounted React Flow instance must not create a misplaced node.
      }
    },
    [addNodeAtFlowCenter],
  );

  const runAssetHostLayoutAction = useCallback(
    (action: () => void) => {
      const operationId = ++assetLayoutOperationRef.current;
      if (assetLayoutFrameRef.current !== null) {
        window.cancelAnimationFrame(assetLayoutFrameRef.current);
        assetLayoutFrameRef.current = null;
      }

      const instance = flowRef.current;
      const host =
        flowContainerRef.current?.querySelector<HTMLElement>(
          "[data-cineforge-react-flow-host]",
        ) ?? null;
      const capturedViewport = instance?.getViewport() ?? null;
      const oldHostRect = host?.getBoundingClientRect() ?? null;
      const oldClientCenter = oldHostRect
        ? getCineForgeHostCenterClientPoint({
            left: oldHostRect.left,
            top: oldHostRect.top,
            width: oldHostRect.width,
            height: oldHostRect.height,
          })
        : null;
      let flowAnchor: { x: number; y: number } | null = null;

      if (instance && oldClientCenter) {
        try {
          flowAnchor = instance.screenToFlowPosition(oldClientCenter);
        } catch {
          flowAnchor = null;
        }
      }

      action();

      if (!instance || !oldHostRect || !capturedViewport || !flowAnchor) {
        window.__cineforge_asset_layout_log.push({
          operationId,
          canvasId: activeCanvasId,
          status: "skipped",
          reason: "capture-unavailable",
        });
        return;
      }

      const capturedCanvasId = activeCanvasId;
      
      // a double-rAF measurement catches a mid-transition host rect. Stabilize
      // instead: commit once the host rect holds constant for two frames.
      let prevRect: {
        left: number;
        top: number;
        width: number;
        height: number;
      } | null = null;
      let stabilizedFrames = 0;
      const stabilize = () => {
        assetLayoutFrameRef.current = null;
        const log = (reason: CineForgeAssetLayoutLogEntry["reason"]) => {
          window.__cineforge_asset_layout_log.push({
            operationId,
            canvasId: capturedCanvasId,
            status: reason === "committed" ? "committed" : "skipped",
            reason,
          });
        };

        if (assetLayoutOperationRef.current !== operationId) {
          log("operation-superseded");
          return;
        }
        if (useCanvasStore.getState().activeCanvasId !== capturedCanvasId) {
          log("canvas-changed");
          return;
        }
        if (flowRef.current !== instance) {
          log("instance-changed");
          return;
        }
        
        // legitimately drifts the live viewport while the host resizes, and
        // this operation owns the recenter (computed fresh from the final
        // host rect + the pre-drawer flow anchor).

        const nextHost =
          flowContainerRef.current?.querySelector<HTMLElement>(
            "[data-cineforge-react-flow-host]",
          ) ?? null;
        if (!nextHost) {
          log("host-unavailable");
          return;
        }
        const nextHostRect = nextHost.getBoundingClientRect();
        if (
          Math.abs(nextHostRect.left - oldHostRect.left) <= 0.5 &&
          Math.abs(nextHostRect.top - oldHostRect.top) <= 0.5 &&
          Math.abs(nextHostRect.width - oldHostRect.width) <= 0.5 &&
          Math.abs(nextHostRect.height - oldHostRect.height) <= 0.5
        ) {
          log("host-unchanged");
          return;
        }

        if (
          prevRect &&
          Math.abs(nextHostRect.left - prevRect.left) <= 0.5 &&
          Math.abs(nextHostRect.top - prevRect.top) <= 0.5 &&
          Math.abs(nextHostRect.width - prevRect.width) <= 0.5 &&
          Math.abs(nextHostRect.height - prevRect.height) <= 0.5
        ) {
          stabilizedFrames += 1;
        } else {
          stabilizedFrames = 0;
        }
        prevRect = {
          left: nextHostRect.left,
          top: nextHostRect.top,
          width: nextHostRect.width,
          height: nextHostRect.height,
        };
        if (stabilizedFrames < 2) {
          assetLayoutFrameRef.current =
            window.requestAnimationFrame(stabilize);
          return;
        }

        const targetViewport = getCineForgeViewportForFlowAtHostCenter(
          flowAnchor,
          {
            left: nextHostRect.left,
            top: nextHostRect.top,
            width: nextHostRect.width,
            height: nextHostRect.height,
          },
          capturedViewport.zoom,
        );
        if (!targetViewport) {
          log("invalid-target");
          return;
        }

        applyViewportEvent(capturedCanvasId, targetViewport);
        log("committed");
      };
      assetLayoutFrameRef.current = window.requestAnimationFrame(stabilize);
    },
    [activeCanvasId, applyViewportEvent],
  );

  const toggleAssetPanelWithAnchor = useCallback(() => {
    runAssetHostLayoutAction(toggleAssetPanel);
  }, [runAssetHostLayoutAction, toggleAssetPanel]);

  const openCanvasDropdownFromAsset = useCallback(() => {
    runAssetHostLayoutAction(toggleCanvasDropdown);
  }, [runAssetHostLayoutAction, toggleCanvasDropdown]);

  useEffect(
    () => () => {
      assetLayoutOperationRef.current += 1;
      if (assetLayoutFrameRef.current !== null) {
        window.cancelAnimationFrame(assetLayoutFrameRef.current);
      }
    },
    [],
  );

  const fitView = useCallback(() => {
    void flowRef.current?.fitView({ padding: 0.12, duration: 260 });
  }, []);

  const zoomBy = useCallback((delta: number) => {
    const instance = flowRef.current;
    if (!instance) return;
    const viewport = instance.getViewport();
    void instance.setViewport({ ...viewport, zoom: Math.min(8, Math.max(0.1, viewport.zoom + delta)) }, { duration: 160 });
  }, []);

  const zoomTo = useCallback((zoom: number) => {
    void flowRef.current?.zoomTo(zoom, { duration: 180 });
  }, []);

  const organize = useCallback(() => {
    const currentViewport = flowRef.current?.getViewport() ?? flowViewport;
    const organized = organizeCineForgeNodes(nodes);
    const organizedViewport = getCineForgeOrganizeViewport(
      organized,
      flowContainerRef.current?.clientWidth ?? window.innerWidth,
    );

    setOrganizeSnapshot({ canvasId: activeCanvasId, nodes, viewport: currentViewport });
    selectNode(null);
    setStoreNodes(organized, { recordHistory: true });
    applyViewportEvent(activeCanvasId, organizedViewport);
  }, [
    activeCanvasId,
    applyViewportEvent,
    flowViewport,
    nodes,
    selectNode,
    setStoreNodes,
  ]);

  const restoreOrganize = () => {
    if (organizeSnapshot) {
      
      // to the canvas it was armed on — never apply it to a new active canvas.
      const currentCanvasId = useCanvasStore.getState().activeCanvasId;
      if (currentCanvasId === organizeSnapshot.canvasId) {
        setStoreNodes(organizeSnapshot.nodes, { recordHistory: true });
        applyViewportEvent(organizeSnapshot.canvasId, organizeSnapshot.viewport);
      }
    }
    setOrganizeSnapshot(null);
  };

  
  // The organize strip derives its visibility from the arming canvas, so it
  // goes inert the moment another canvas is active; the anonymous holders
  // are cleared outright on switch because nothing downstream reads them.
  const liveOrganizeSnapshot =
    organizeSnapshot?.canvasId === activeCanvasId ? organizeSnapshot : null;
  useEffect(() => {
    dragHistorySnapshot.current = null;
    connectionGesture.current = null;
  }, [activeCanvasId]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 768px)");
    let frame = 0;
    const applyResponsiveViewport = () => {
      window.cancelAnimationFrame(frame);
      const capturedCanvasId = activeCanvasId;
      frame = window.requestAnimationFrame(() => {
        const state = useCanvasStore.getState();
        if (state.activeCanvasId !== capturedCanvasId) {
          window.__cineforge_viewport_owner_log.push({
            canvasId: capturedCanvasId,
            status: "skipped",
            reason: "canvas-changed",
            ownership: null,
            viewport: null,
          });
          return;
        }

        const canvas = state.canvases.find(
          (item) => item.id === capturedCanvasId,
        );
        if (!canvas) {
          window.__cineforge_viewport_owner_log.push({
            canvasId: capturedCanvasId,
            status: "skipped",
            reason: "canvas-unavailable",
            ownership: null,
            viewport: null,
          });
          return;
        }

        const ownership =
          viewportOwnershipRef.current.get(capturedCanvasId) ??
          (capturedCanvasId === "canvas-2" ? "bootstrap" : "stable");
        viewportOwnershipRef.current.set(capturedCanvasId, ownership);
        const bootstrapViewport =
          capturedCanvasId === "canvas-2"
            ? media.matches
              ? compactViewport
              : desktopViewport
            : canvas.viewport;
        const plan = planCineForgeResponsiveViewportProjection(
          canvas.viewport,
          bootstrapViewport,
          ownership,
        );
        if (!plan) {
          window.__cineforge_viewport_owner_log.push({
            canvasId: capturedCanvasId,
            status: "skipped",
            reason: "invalid-viewport",
            ownership,
            viewport: null,
          });
          return;
        }

        setFlowViewport(plan.viewport);
        if (plan.shouldWriteStore) setStoreViewport(plan.viewport);
        setZoomLevel(Math.round(plan.viewport.zoom * 100));
        window.__cineforge_viewport_owner_log.push({
          canvasId: capturedCanvasId,
          status: "committed",
          reason: plan.shouldWriteStore
            ? "bootstrap-applied"
            : "stable-restored",
          ownership: plan.ownership,
          viewport: { ...plan.viewport },
        });
      });
    };
    applyResponsiveViewport();
    media.addEventListener("change", applyResponsiveViewport);
    return () => {
      window.cancelAnimationFrame(frame);
      media.removeEventListener("change", applyResponsiveViewport);
    };
  }, [activeCanvasId, setStoreViewport, setZoomLevel]);

  
  // the flow point under the old host center at the new host center, zoom
  
  // (user-owned) viewports, and breakpoint flips stay delegated to the
  // batch-65 responsive authority above.
  useEffect(() => {
    const host = flowContainerRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const media = window.matchMedia("(max-width: 768px)");
    let lastRect = host.getBoundingClientRect();
    let lastMatches = media.matches;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const nextRect = host.getBoundingClientRect();
        const oldWidth = lastRect.width;
        const oldHeight = lastRect.height;
        lastRect = nextRect;
        const matches = media.matches;
        const breakpointFlipped = matches !== lastMatches;
        lastMatches = matches;
        if (
          nextRect.width === 0 ||
          nextRect.height === 0 ||
          (Math.abs(nextRect.width - oldWidth) < 1 &&
            Math.abs(nextRect.height - oldHeight) < 1)
        ) {
          return;
        }
        const canvasId = useCanvasStore.getState().activeCanvasId;
        const ownership =
          viewportOwnershipRef.current.get(canvasId) ??
          (canvasId === "canvas-2" ? "bootstrap" : "stable");
        const live = flowRef.current?.getViewport();
        if (
          breakpointFlipped ||
          ownership !== "stable" ||
          !live ||
          !Number.isFinite(live.zoom) ||
          live.zoom <= 0
        ) {
          window.__cineforge_viewport_owner_log.push({
            canvasId,
            status: "skipped",
            reason: breakpointFlipped
              ? "breakpoint-flip-delegated"
              : "resize-anchor-not-applicable",
            ownership,
            viewport: null,
          });
          return;
        }
        const oldCenterFlowX = (oldWidth / 2 - live.x) / live.zoom;
        const oldCenterFlowY = (oldHeight / 2 - live.y) / live.zoom;
        const nextViewport = {
          x: nextRect.width / 2 - oldCenterFlowX * live.zoom,
          y: nextRect.height / 2 - oldCenterFlowY * live.zoom,
          zoom: live.zoom,
        };
        flowRef.current?.setViewport(nextViewport);
        setStoreViewport(nextViewport);
        window.__cineforge_viewport_owner_log.push({
          canvasId,
          status: "committed",
          reason: "resize-anchor",
          ownership: "stable",
          viewport: { ...nextViewport },
        });
      });
    });
    observer.observe(host);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [setStoreViewport]);

  useEffect(() => {
    const handleActiveImageSurfaceKeyDown = (event: KeyboardEvent) => {
      const uiState = useUIStore.getState();
      const hasActiveImageSurface =
        Boolean(uiState.imagePreview) ||
        Boolean(uiState.imageAnnotate) ||
        Boolean(uiState.imageElementEdit);
      if (hasActiveImageSurface) {
        const modifier = event.metaKey || event.ctrlKey;
        const blocksBrowserDefault =
          event.key === "Escape" ||
          event.key === "Delete" ||
          event.key === "Backspace" ||
          event.key === "Tab" ||
          event.code === "Space" ||
          (modifier && ["z", "y", "d"].includes(event.key.toLowerCase()));
        if (blocksBrowserDefault) event.preventDefault();
        event.stopImmediatePropagation();

        if (event.key !== "Escape") return;
        if (uiState.imagePreview) uiState.closeImagePreview();
        else if (uiState.imageAnnotate) uiState.closeImageAnnotate();
        else uiState.closeImageElementEdit();
        return;
      }

      if (event.isComposing || isCineForgeEditableCommandTarget(event.target)) return;
      if (!resolveCineForgeBlockingForegroundSurface(uiState)) return;

      if (event.key === "Escape") {
        event.preventDefault();
        uiState.closeTopForegroundSurface();
        focusCanvasRoot();
        event.stopImmediatePropagation();
        return;
      }
      if (isCineForgeCanvasCommandKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || isCineForgeEditableCommandTarget(event.target)) return;
      const uiState = useUIStore.getState();
      if (uiState.activeDirectorNodeId) return;
      if (resolveCineForgeBlockingForegroundSurface(uiState)) return;

      const modifier = event.metaKey || event.ctrlKey;

      if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) setIsSpacePressed(true);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        const selection = useCanvasStore.getState().getSelectionSnapshot();
        if (selection.nodeIds.length > 0) {
          event.preventDefault();
          removeSelectedNodes(selection.nodeIds);
        }
      }
      if (event.key === "Escape") {
        if (uiState.isFollowingSession) {
          event.preventDefault();
          uiState.setFollowingSession(false);
          return;
        }
        const selection = useCanvasStore.getState().getSelectionSnapshot();
        if (selection.kind !== "none") {
          event.preventDefault();
          selectElements({ nodeIds: [], edgeIds: [] });
          focusCanvasRoot();
        }
      }
      if (modifier && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      }
      if (modifier && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      }
      if (modifier && event.key.toLowerCase() === "d") {
        const selection = useCanvasStore.getState().getSelectionSnapshot();
        if (selection.nodeIds.length > 0) {
          event.preventDefault();
          duplicateSelectedNodes(selection.nodeIds);
        }
      }
      if (event.key === "Tab") {
        event.preventDefault();
        toggleAddNodePanel();
      }
      
      //   步长：`Shift` 按住时 10 像素，否则 1 像素 —— 和桌面画布的惯例一致。
      //   ★ 不碰 modifier 组合：`Cmd/Ctrl+方向` 与 `Alt+方向` 留给浏览器/系统，
      //     只认**无修饰键**的裸方向键，避免抢走「切标签页」「前进后退」等。
      if (!modifier && !event.altKey) {
        const nudge = ARROW_NUDGE[event.key];
        if (nudge) {
          const selection = useCanvasStore.getState().getSelectionSnapshot();
          // ★ 没选区就让方向键**原样透传**（不 preventDefault）⟹ 焦点不在画布
          //   节点上时，用户仍能用方向键滚动别的面板。
          if (selection.nodeIds.length > 0) {
            event.preventDefault();
            const step = event.shiftKey ? 10 : 1;
            nudgeSelectedNodes({ x: nudge.x * step, y: nudge.y * step });
          }
        }
      }
      if (!modifier && !event.altKey && event.key.toLowerCase() === "g") {
        event.preventDefault();
        const selection = useCanvasStore.getState().getSelectionSnapshot();
        if (event.shiftKey) ungroupSelectedNodes(selection.nodeIds);
        else groupSelectedNodes(selection.nodeIds);
      }
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        organize();
      }
      if (!modifier && !event.altKey && event.key.toLowerCase() === "v") setCanvasTool("select");
      if (!modifier && !event.altKey && event.key.toLowerCase() === "h") setCanvasTool("pan");
      if (modifier && event.key === "0") {
        event.preventDefault();
        fitView();
      }
      if (modifier && (event.key === "+" || event.key === "=")) {
        event.preventDefault();
        zoomBy(0.1);
      }
      if (modifier && event.key === "-") {
        event.preventDefault();
        zoomBy(-0.1);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      const uiState = useUIStore.getState();
      if (uiState.activeDirectorNodeId || uiState.imageAnnotate || uiState.imageElementEdit) {
        setIsSpacePressed(false);
        return;
      }
      if (event.code === "Space") setIsSpacePressed(false);
    };
    const resetTemporaryPan = () => setIsSpacePressed(false);
    const handleVisibilityChange = () => {
      if (document.hidden) resetTemporaryPan();
    };

    window.addEventListener("keydown", handleActiveImageSurfaceKeyDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", resetTemporaryPan);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("keydown", handleActiveImageSurfaceKeyDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", resetTemporaryPan);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    duplicateSelectedNodes,
    fitView,
    focusCanvasRoot,
    groupSelectedNodes,
    organize,
    removeSelectedNodes,
    nudgeSelectedNodes,
    redo,
    selectElements,
    ungroupSelectedNodes,
    setCanvasTool,
    toggleAddNodePanel,
    undo,
    zoomBy,
  ]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string }>).detail;
      if (detail?.id) removeEdge(detail.id);
    };
    window.addEventListener("delete-edge", handler);
    return () => window.removeEventListener("delete-edge", handler);
  }, [removeEdge]);

  useEffect(() => {
    const parentOrigin = workbenchOrigin();
    if (!parentOrigin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== parentOrigin || event.source !== window.parent) return;
      if (event.data?.type === "cineforge:sync-agent") {
        void syncAgentCanvas()
          .then(count => { if (count > 0) setUploadStatus(`已同步 ${count} 个 Agent 节点`); })
          .catch(error => setUploadStatus((error as Error).message));
      }
      if (event.data?.type === "cineforge:refresh-status") {
        window.dispatchEvent(new Event("workbench-status-changed"));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!workbench.ready) return (
    <div className="flex h-screen items-center justify-center bg-[#141414] text-sm text-[#d4d4d4]">
      {workbench.status.phase === "error" ? (
        <div className="flex flex-col items-center gap-3">
          <p role="alert">{workbench.status.message}</p>
          <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-[#333] px-3 py-2">重新加载</button>
        </div>
      ) : <p role="status">正在读取项目画布…</p>}
    </div>
  );

  const uploadFiles = async (files: FileList | null) => {
    const projectId = workbenchProjectId();
    if (!projectId || !files?.length) return;
    const canvasId = useCanvasStore.getState().activeCanvasId;
    setUploadStatus("正在上传素材…");
    try {
      for (const file of Array.from(files)) {
        const asset = await uploadWorkbenchAsset(projectId, file, file.name);
        if (useCanvasStore.getState().activeCanvasId === canvasId) addNodeAtHostCenter(asset.kind, assetData(asset));
      }
      setUploadStatus("");
    } catch (error) {
      setUploadStatus((error as Error).message);
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#141414]">
      <TopNavBar />
      <input ref={uploadInput} type="file" aria-label="上传画布素材" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,audio/wav,audio/mpeg" multiple hidden
        onChange={event => { void uploadFiles(event.target.files); event.target.value = ""; }} />
      {workbenchProjectId() && (
        <div className="fixed right-4 top-14 z-[72] flex max-w-[420px] flex-wrap items-center justify-end gap-2 text-xs">
          {uploadStatus && <span role="status" className="rounded bg-[#262626] px-2 py-1 text-white">{uploadStatus}</span>}
          {workbench.status.message && <span role="alert" className="rounded bg-[#362523] px-2 py-1 text-[#ffb2a6]">{workbench.status.message}</span>}
          {workbench.status.phase === "conflict"
            ? <button type="button" onClick={workbench.downloadDraft} className="rounded bg-[#333] px-2 py-1">下载草稿</button>
            : <button type="button" onClick={workbench.save} aria-label="保存画布" title="保存画布（Ctrl+S）" className="rounded bg-[#262626] px-2 py-1 text-[#bbb]">
                {workbench.status.phase === "saved" ? "已保存" : workbench.status.phase === "saving" ? "正在保存…" : "保存画布"}
              </button>}
          <button type="button" className="rounded bg-[#262626] px-2 py-1 text-[#bbb]" onClick={() => {
            void syncAgentCanvas().then(count => setUploadStatus(count ? `已同步 ${count} 个 Agent 节点` : "Agent 尚未生成节点"))
              .catch(error => setUploadStatus(error.message));
          }}>同步 Agent 节点</button>
        </div>
      )}
      {isAssetPanelOpen && (
        <AssetManagerPanel
          onClose={toggleAssetPanelWithAnchor}
          onOpenCanvasDropdown={openCanvasDropdownFromAsset}
          onAddAsset={asset => addNodeAtHostCenter(asset.kind, assetData(asset))}
        />
      )}

      <main
        ref={flowContainerRef}
        data-cineforge-canvas-focus-root
        tabIndex={-1}
        onDragOver={event => {
          if (workbenchProjectId() && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={event => {
          if (!workbenchProjectId() || !event.dataTransfer.files.length) return;
          event.preventDefault();
          void uploadFiles(event.dataTransfer.files);
        }}
        className="relative min-w-0 flex-1 overflow-hidden outline-none"
      >
        {editorMode === "storyboard" ? (
          <StoryboardBoard />
        ) : (
          <ReactFlow
            key={activeCanvasId}
            nodes={flowNodes}
            edges={showEdges ? flowEdges : []}
            onInit={(instance) => {
              flowRef.current = instance;
              setZoomLevel(Math.round(flowViewport.zoom * 100));
            }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            isValidConnection={isValidConnection}
            /* */
            proOptions={{ hideAttribution: true }}
            onConnect={onConnect}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            onNodeClick={(event, node) => {
              if (!event.metaKey && !event.ctrlKey) selectNode(node.id);
            }}
            onPaneClick={() => {
              selectElements({ nodeIds: [], edgeIds: [] });
              focusCanvasRoot();
            }}
            onPaneContextMenu={(event) => {
              event.preventDefault();
              setCanvasContextMenu({ x: event.clientX, y: event.clientY, variant: "pane" });
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              selectNode(node.id);
              setCanvasContextMenu({ x: event.clientX, y: event.clientY, variant: "node" });
            }}
            onNodeDragStart={(_, node) => {
              const currentCanvas = useCanvasStore.getState().getActiveCanvas();
              if (!currentCanvas) {
                dragHistorySnapshot.current = null;
                return;
              }
              const { selectedNodeIds: selectedIds } = useCanvasStore.getState();
              dragHistorySnapshot.current = {
                canvasId: currentCanvas.id,
                snapshot: { nodes: currentCanvas.nodes, edges: currentCanvas.edges },
                nodeIds: selectedIds.includes(node.id) ? selectedIds : [node.id],
              };
            }}
            onNodeDragStop={(_, node) => {
              const state = useCanvasStore.getState();
              const currentNodes = state.getActiveCanvas()?.nodes ?? [];
              const transaction = dragHistorySnapshot.current;
              if (transaction && transaction.canvasId !== state.activeCanvasId) {
                
                // another canvas must not record history against this one.
                dragHistorySnapshot.current = null;
                return;
              }
              if (transaction) {
                const moved = transaction.nodeIds.some((id) => {
                  const before = transaction.snapshot.nodes.find((item) => item.id === id);
                  const after = currentNodes.find((item) => item.id === id);
                  return Boolean(
                    before &&
                      after &&
                      (before.position.x !== after.position.x || before.position.y !== after.position.y),
                  );
                });
                if (moved) {
                  setStoreNodes(currentNodes, {
                    recordHistory: true,
                    historySnapshot: transaction.snapshot,
                  });
                }
              } else {
                setStoreNodes(
                  currentNodes.map((item) => (item.id === node.id ? { ...item, position: node.position } : item)),
                  { recordHistory: true },
                );
              }
              dragHistorySnapshot.current = null;
            }}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            viewport={flowViewport}
            className={effectivePan ? "cursor-grab bg-[#141414]" : "bg-[#141414]"}
            data-cineforge-react-flow-host
            data-canvas-tool={canvasTool}
            data-temporary-pan={isSpacePressed}
            defaultEdgeOptions={{ type: "default", animated: false, style: { stroke: "#7a8090", strokeWidth: 1.5 } }}
            snapToGrid={snapToGrid}
            snapGrid={[20, 20]}
            onViewportChange={onViewportChange}
            onMoveEnd={onMoveEnd}
            panOnScroll
            panOnScrollSpeed={1}
            zoomOnScroll
            panOnDrag={effectivePan ? [0, 1] : [1]}
            panActivationKeyCode={null}
            selectionOnDrag={false}
            connectionLineStyle={{ stroke: "#09caf5", strokeWidth: 1.5 }}
            nodesDraggable={canvasTool === "select" && !effectivePan}
            nodesConnectable
            elementsSelectable
            selectNodesOnDrag={false}
            selectionMode={SelectionMode.Partial}
            minZoom={0.1}
            maxZoom={8}
            deleteKeyCode={[]}
          >
            {showGrid && <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#303030" />}
            {showMinimap && (
              <MiniMap
                position="bottom-left"
                className="cineforge-minimap"
                // xyflow reads style width/height to calculate the minimap viewBox.
                style={{ width: 150, height: 110 }}
                ariaLabel="画布缩略图"
                bgColor="#262626"
                maskColor="rgba(20,20,20,0.56)"
                maskStrokeColor="#747474"
                maskStrokeWidth={0.75}
                nodeColor="#626262"
                nodeStrokeColor="#707070"
                nodeStrokeWidth={1}
                nodeBorderRadius={3}
              />
            )}
          </ReactFlow>
        )}
        {editorMode === "workbench" && flowNodes.length === 0 && <CanvasEmptyState />}
        {canvasContextMenu && (
          <CanvasContextMenu
            target={canvasContextMenu}
            canUndo={canUndo}
            canRedo={canRedo}
            onClose={() => setCanvasContextMenu(null)}
            onUpload={() => { uploadInput.current?.click(); setCanvasContextMenu(null); }}
            onSaveSelectionToAssets={() => setCanvasContextMenu(null)}
            onAddNode={() => {
              const uiState = useUIStore.getState();
              if (!uiState.isAddNodePanelOpen) uiState.toggleAddNodePanel();
              setCanvasContextMenu(null);
            }}
            onUndo={() => {
              undo();
              setCanvasContextMenu(null);
            }}
            onRedo={() => {
              redo();
              setCanvasContextMenu(null);
            }}
            onPaste={() => setCanvasContextMenu(null)}
            onCopyNode={() => setCanvasContextMenu(null)}
            onDuplicate={() => {
              duplicateSelectedNodes();
              setCanvasContextMenu(null);
            }}
            onDelete={() => {
              removeSelectedNodes();
              setCanvasContextMenu(null);
            }}
            onCopyToClipboard={() => setCanvasContextMenu(null)}
          />
        )}
      </main>

      {isAgentOpen && <AgentDrawer />}

      <StoryboardScriptEditor />
      <FollowBanner />

      <LeftSidebar onAddNode={addNodeAtHostCenter} />
      <BottomToolbar
        onToggleAssetPanel={toggleAssetPanelWithAnchor}
        onOrganize={organize}
        onFitView={fitView}
        onZoomBy={zoomBy}
        onZoomTo={zoomTo}
      />

      {liveOrganizeSnapshot && (
        <div
          data-organize-confirmation
          className="fixed bottom-[53px] left-[49px] z-[72] flex min-h-[88px] w-[168px] flex-col rounded-[10px] border border-white/[0.08] bg-[#262626] p-3 text-xs text-[#dedede] shadow-[0_14px_40px_rgba(0,0,0,0.5)] max-sm:bottom-[106px] max-sm:left-3"
        >
          <span className="leading-5">是否保留此次整理结果？</span>
          <div className="mt-2 flex items-center justify-end gap-1">
            <button type="button" onClick={restoreOrganize} className="h-8 min-w-12 rounded-lg px-2 text-[#b7b7b7] hover:bg-white/[0.07] hover:text-white">还原</button>
            <button type="button" onClick={() => setOrganizeSnapshot(null)} className="h-8 min-w-12 rounded-lg bg-[#e5e5e7] px-2 text-[#202020] hover:bg-white">保留</button>
          </div>
        </div>
      )}

      <KeyboardShortcutsDialog isOpen={isShortcutsPanelOpen} onClose={toggleShortcutsPanel} />
      {imagePreview && (
        <ImagePreviewOverlay
          preview={imagePreview}
          onClose={closeImagePreview}
        />
      )}
      {activeDirectorNodeId && activeDirectorCanvasId && (
        <DirectorDesk
          canvasId={activeDirectorCanvasId}
          sourceNodeId={activeDirectorNodeId}
          onClose={closeDirectorDesk}
        />
      )}
    </div>
  );
}
