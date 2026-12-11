"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Download,
  Expand,
  Film,
  FolderPlus,
  Link2,
  Loader2,
  Plus,
  RectangleHorizontal,
  Scissors,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvasStore";
import {
  collectCanvasVideoSources,
  createTimelineClipFromSource,
  formatTimelineSeconds,
  getWorkbenchProjectId,
  parseStoredExportResult,
  parseStoredTimelineClips,
  postWorkbenchVideoExport,
  resolveEffectiveClipDuration,
  roundClipSeconds,
  validateClipsForExport,
  VIDEO_CLIP_MODES,
  VideoClipRowEditor,
  VideoClipTimelineModal,
  VideoClipTrackBar,
  VideoDurationProbers,
  type CanvasVideoSourceCandidate,
  type TimelineSharedController,
  type VideoClipExportResult,
  type VideoClipMode,
  type VideoClipTimelineItem,
} from "@/components/VideoClipTimeline";

export type { VideoClipMode };

interface VideoClipEditPanelProps {
  zoom: number;
  mode: VideoClipMode | null;
  nodeId?: string;
  onModeChange?: (mode: VideoClipMode | null) => void;
}

export function addExportedVideoAssetToCanvas(options: {
  clipNodeId: string | null;
  asset: VideoClipExportResult;
  mode: VideoClipMode | null;
  durationSeconds?: number | null;
  posterUrl?: string | null;
  keepClipSelected?: boolean;
}): string | null {
  const {
    clipNodeId,
    asset,
    mode,
    durationSeconds,
    posterUrl,
    keepClipSelected = false,
  } = options;
  const state = useCanvasStore.getState();
  const canvas = state.getActiveCanvas();
  if (!canvas) return null;

  const sourceNode = clipNodeId
    ? canvas.nodes.find((n) => n.id === clipNodeId)
    : undefined;

  let baseX = 320;
  let baseY = 200;
  let sourceW = 350;
  if (sourceNode) {
    const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
    let x = sourceNode.position.x;
    let y = sourceNode.position.y;
    let pid = sourceNode.parentId;
    const seen = new Set<string>([sourceNode.id]);
    while (pid && !seen.has(pid)) {
      seen.add(pid);
      const parent = byId.get(pid);
      if (!parent) break;
      x += parent.position.x;
      y += parent.position.y;
      pid = parent.parentId;
    }
    baseX = x;
    baseY = y;
    sourceW = (sourceNode.width ?? Number(sourceNode.style?.width)) || 350;
  }

  const existingOutCount = clipNodeId
    ? canvas.edges.filter((e) => e.source === clipNodeId).length
    : 0;
  const position = {
    x: baseX + sourceW + 120,
    y: baseY + existingOutCount * 336,
  };

  const nodeData: Record<string, unknown> = {
    filename: asset.name,
    videoUrl: asset.canvasUrl,
    studioAssetId: asset.id,
    status: "ready",
    model: mode ? `智能剪辑 · ${mode}` : "智能剪辑导出",
    resolution: "1280 × 720",
    ...(typeof durationSeconds === "number" &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0
      ? { durationSeconds: Math.max(1, Math.round(durationSeconds * 100) / 100) }
      : {}),
    ...(posterUrl ? { posterUrl } : {}),
  };

  if (sourceNode) {
    state.addNodeAtPosition("video", position, nodeData);
  } else {
    state.addNode("video", nodeData);
  }

  const afterCanvas = useCanvasStore.getState().getActiveCanvas();
  const created = afterCanvas?.nodes.at(-1);
  if (created && sourceNode && clipNodeId) {
    useCanvasStore.getState().addEdge({
      id: `e-${clipNodeId}-${created.id}`,
      source: clipNodeId,
      target: created.id,
      sourceHandle: "source",
      targetHandle: "target",
      type: "default",
    });
    if (keepClipSelected) {
      useCanvasStore.getState().selectNode(clipNodeId);
    }
  }
  return created?.id ?? null;
}

export function VideoClipEditPanel({
  zoom,
  mode,
  nodeId,
  onModeChange,
}: VideoClipEditPanelProps) {
  const selectedNodeId = useCanvasStore((state) => state.selectedNodeId);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const selectNode = useCanvasStore((state) => state.selectNode);
  const activeCanvas = useCanvasStore((state) =>
    state.canvases.find((c) => c.id === state.activeCanvasId),
  );

  const resolvedNodeId = nodeId ?? selectedNodeId ?? null;
  const targetNode = useMemo(
    () =>
      resolvedNodeId
        ? activeCanvas?.nodes.find((n) => n.id === resolvedNodeId) ?? null
        : null,
    [activeCanvas, resolvedNodeId],
  );

  // Fallback local state when rendered outside a canvas node
  const [fallbackClips, setFallbackClips] = useState<VideoClipTimelineItem[]>([]);
  const [fallbackExported, setFallbackExported] =
    useState<VideoClipExportResult | null>(null);
  const [fallbackMode, setFallbackMode] = useState<VideoClipMode | null>(mode);
  const [prompt, setPrompt] = useState<string>(() =>
    typeof targetNode?.data?.prompt === "string" ? targetNode.data.prompt : "",
  );
  const [fileName, setFileName] = useState<string>(() =>
    typeof targetNode?.data?.exportFileName === "string"
      ? targetNode.data.exportFileName
      : "",
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerDismissed, setPickerDismissed] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [autoAddToCanvas, setAutoAddToCanvas] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [probedDurations, setProbedDurations] = useState<Record<string, number>>(
    {},
  );
  const [isExporting, setIsExporting] = useState(false);
  const [lastAddedNodeId, setLastAddedNodeId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [status, setStatus] = useState<{
    text: string;
    tone: "neutral" | "positive" | "diagnostic";
  }>({
    text: "",
    tone: "neutral",
  });

  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setProjectId(getWorkbenchProjectId());
    return () => {
      exportAbortRef.current?.abort();
    };
  }, []);

  const effectiveMode = onModeChange ? mode : (mode ?? fallbackMode);

  const handleModeChange = useCallback(
    (nextMode: VideoClipMode | null) => {
      if (onModeChange) {
        onModeChange(nextMode);
      } else {
        setFallbackMode(nextMode);
      }
      if (resolvedNodeId && targetNode) {
        updateNodeData(resolvedNodeId, { clipMode: nextMode });
      }
    },
    [onModeChange, resolvedNodeId, targetNode, updateNodeData],
  );

  const clips = useMemo(
    () =>
      targetNode
        ? parseStoredTimelineClips(targetNode.data?.clips)
        : fallbackClips,
    [targetNode, fallbackClips],
  );

  const exportedAsset = useMemo(
    () =>
      targetNode
        ? parseStoredExportResult(targetNode.data?.exportedAsset)
        : fallbackExported,
    [targetNode, fallbackExported],
  );

  const commitClips = useCallback(
    (nextClips: VideoClipTimelineItem[]) => {
      if (resolvedNodeId && targetNode) {
        updateNodeData(resolvedNodeId, { clips: nextClips });
      } else {
        setFallbackClips(nextClips);
      }
    },
    [resolvedNodeId, targetNode, updateNodeData],
  );

  const sources = useMemo(
    () =>
      collectCanvasVideoSources(
        activeCanvas?.nodes ?? [],
        activeCanvas?.edges ?? [],
        resolvedNodeId,
      ),
    [activeCanvas?.nodes, activeCanvas?.edges, resolvedNodeId],
  );

  const sourcesByNodeId = useMemo(
    () => new Map(sources.map((s) => [s.nodeId, s])),
    [sources],
  );

  const mediaUrlsToProbe = useMemo(() => {
    const set = new Set<string>();
    for (const s of sources) {
      if (s.videoUrl) set.add(s.videoUrl);
    }
    for (const c of clips) {
      if (c.videoUrl) set.add(c.videoUrl);
    }
    return Array.from(set);
  }, [sources, clips]);

  const handleDurationProbed = useCallback((url: string, duration: number) => {
    setProbedDurations((prev) => {
      if (prev[url] !== undefined && Math.abs(prev[url] - duration) < 0.01) {
        return prev;
      }
      return { ...prev, [url]: roundClipSeconds(duration) };
    });
  }, []);

  const activeSelectedClipId = useMemo(() => {
    if (clips.length === 0) return null;
    if (selectedClipId && clips.some((c) => c.id === selectedClipId)) {
      return selectedClipId;
    }
    return clips[0].id;
  }, [clips, selectedClipId]);

  const handleAddClipFromSource = useCallback(
    (source: CanvasVideoSourceCandidate) => {
      if (!source.exportable || !source.assetId) {
        setStatus({
          text: `节点「${source.label}」缺少 studioAssetId，无法用于合成导出`,
          tone: "diagnostic",
        });
        return;
      }
      const realDur = source.videoUrl
        ? probedDurations[source.videoUrl]
        : undefined;
      const newClip = createTimelineClipFromSource(source, realDur);
      const nextClips = [...clips, newClip];
      commitClips(nextClips);
      setSelectedClipId(newClip.id);
      setStatus({
        text: `已添加片段「${source.label}」（共 ${nextClips.length} 段）`,
        tone: "positive",
      });
    },
    [clips, commitClips, probedDurations],
  );

  const handleImportConnectedSources = useCallback(() => {
    const connectedExportable = sources.filter(
      (s) => s.connected && s.exportable,
    );
    if (connectedExportable.length === 0) {
      setStatus({
        text: "暂无含 studioAssetId 的已连线视频节点",
        tone: "diagnostic",
      });
      return;
    }
    const created = connectedExportable.map((src) =>
      createTimelineClipFromSource(
        src,
        src.videoUrl ? probedDurations[src.videoUrl] : undefined,
      ),
    );
    const nextClips = [...clips, ...created];
    commitClips(nextClips);
    setSelectedClipId(created[0].id);
    setStatus({
      text: `已导入 ${created.length} 个已连线视频片段`,
      tone: "positive",
    });
  }, [clips, commitClips, probedDurations, sources]);

  const handleUpdateClip = useCallback(
    (
      clipId: string,
      patch: Partial<
        Pick<VideoClipTimelineItem, "start" | "end" | "knownDuration">
      >,
    ) => {
      const nextClips = clips.map((item) =>
        item.id === clipId ? { ...item, ...patch } : item,
      );
      commitClips(nextClips);
    },
    [clips, commitClips],
  );

  const handleMoveClip = useCallback(
    (index: number, direction: -1 | 1) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= clips.length) return;
      const next = [...clips];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      commitClips(next);
    },
    [clips, commitClips],
  );

  const handleDuplicateClip = useCallback(
    (index: number) => {
      const sourceClip = clips[index];
      if (!sourceClip) return;
      const copy: VideoClipTimelineItem = {
        ...sourceClip,
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      };
      const next = [...clips];
      next.splice(index + 1, 0, copy);
      commitClips(next);
      setSelectedClipId(copy.id);
      setStatus({
        text: `已复制第 ${index + 1} 段，可分别设置起止时间`,
        tone: "neutral",
      });
    },
    [clips, commitClips],
  );

  const handleRemoveClip = useCallback(
    (index: number) => {
      const removed = clips[index];
      if (!removed) return;
      const next = clips.filter((_, idx) => idx !== index);
      commitClips(next);
      if (selectedClipId === removed.id) {
        setSelectedClipId(next[0]?.id ?? null);
      }
      setStatus({
        text: next.length === 0 ? "时间线已清空" : `已移除「${removed.label}」`,
        tone: "neutral",
      });
    },
    [clips, commitClips, selectedClipId],
  );

  const handleClearClips = useCallback(() => {
    commitClips([]);
    setSelectedClipId(null);
    setStatus({ text: "已清空所有片段", tone: "neutral" });
  }, [commitClips]);

  const totalEstimatedSeconds = useMemo(() => {
    return clips.reduce((sum, clip) => {
      const src = sourcesByNodeId.get(clip.sourceNodeId);
      const url = clip.videoUrl || src?.videoUrl || "";
      return (
        sum +
        resolveEffectiveClipDuration(
          clip,
          url ? probedDurations[url] : null,
          src?.durationSeconds,
        )
      );
    }, 0);
  }, [clips, probedDurations, sourcesByNodeId]);

  const firstPosterUrl = useMemo(() => {
    for (const clip of clips) {
      if (clip.posterUrl) return clip.posterUrl;
      const src = sourcesByNodeId.get(clip.sourceNodeId);
      if (src?.posterUrl) return src.posterUrl;
    }
    return null;
  }, [clips, sourcesByNodeId]);

  const handleAddExportedToCanvas = useCallback(
    (assetOverride?: VideoClipExportResult) => {
      const asset = assetOverride ?? exportedAsset;
      if (!asset) return;
      const createdId = addExportedVideoAssetToCanvas({
        clipNodeId: resolvedNodeId,
        asset,
        mode: effectiveMode,
        durationSeconds: totalEstimatedSeconds,
        posterUrl: firstPosterUrl,
        keepClipSelected: true,
      });
      if (createdId) {
        setLastAddedNodeId(createdId);
        setStatus({
          text: `已加入画布：${asset.name}`,
          tone: "positive",
        });
      }
    },
    [
      effectiveMode,
      exportedAsset,
      firstPosterUrl,
      resolvedNodeId,
      totalEstimatedSeconds,
    ],
  );

  const handleExport = useCallback(async () => {
    if (isExporting) return;

    const projectId = getWorkbenchProjectId();
    if (!projectId) {
      setStatus({
        text: "缺少 workbenchProject 参数，请从工作台打开画布后导出",
        tone: "diagnostic",
      });
      return;
    }

    const validation = validateClipsForExport(
      clips,
      sourcesByNodeId,
      probedDurations,
    );
    if (!validation.ok) {
      setStatus({
        text: validation.error,
        tone: "diagnostic",
      });
      return;
    }

    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;

    setIsExporting(true);
    setLastAddedNodeId(null);
    setStatus({
      text: `正在合成导出 ${validation.payloadClips.length} 个片段…`,
      tone: "neutral",
    });

    const effectiveFileName = fileName.trim();

    try {
      const result = await postWorkbenchVideoExport({
        projectId,
        clips: validation.payloadClips,
        fileName: effectiveFileName || undefined,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("workbench-assets-changed"));
      }

      if (resolvedNodeId && targetNode) {
        updateNodeData(resolvedNodeId, {
          status: "ready",
          studioAssetId: result.id,
          videoUrl: result.canvasUrl,
          exportedAsset: result,
          ...(effectiveFileName ? { exportFileName: effectiveFileName } : {}),
          ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        });
      } else {
        setFallbackExported(result);
      }

      if (autoAddToCanvas) {
        const createdId = addExportedVideoAssetToCanvas({
          clipNodeId: resolvedNodeId,
          asset: result,
          mode: effectiveMode,
          durationSeconds: totalEstimatedSeconds,
          posterUrl: firstPosterUrl,
          keepClipSelected: true,
        });
        if (createdId) setLastAddedNodeId(createdId);
        setStatus({
          text: `导出成功并已加入画布：${result.name}`,
          tone: "positive",
        });
      } else {
        setStatus({
          text: `导出完成：${result.name}`,
          tone: "positive",
        });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const msg =
        error instanceof Error && error.message
          ? error.message
          : "视频导出失败，请稍后重试";
      setStatus({
        text: msg,
        tone: "diagnostic",
      });
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
        setIsExporting(false);
      }
    }
  }, [
    autoAddToCanvas,
    clips,
    effectiveMode,
    fileName,
    firstPosterUrl,
    isExporting,
    probedDurations,
    prompt,
    resolvedNodeId,
    sourcesByNodeId,
    targetNode,
    totalEstimatedSeconds,
    updateNodeData,
  ]);

  const exportableSources = useMemo(
    () => sources.filter((s) => s.exportable),
    [sources],
  );
  const connectedExportableCount = useMemo(
    () => exportableSources.filter((s) => s.connected).length,
    [exportableSources],
  );

  const nodeTitle =
    typeof targetNode?.data?.title === "string" && targetNode.data.title.trim()
      ? targetNode.data.title.trim()
      : "智能剪辑 1";

  const sharedController: TimelineSharedController = {
    nodeTitle,
    projectId,
    mode: effectiveMode,
    onModeChange: handleModeChange,
    clips,
    selectedClipId: activeSelectedClipId,
    onSelectClip: setSelectedClipId,
    sources,
    probedDurations,
    onAddClipFromSource: handleAddClipFromSource,
    onImportConnectedSources: handleImportConnectedSources,
    onUpdateClip: handleUpdateClip,
    onMoveClip: handleMoveClip,
    onDuplicateClip: handleDuplicateClip,
    onRemoveClip: handleRemoveClip,
    onClearClips: handleClearClips,
    fileName,
    onFileNameChange: (next) => {
      setFileName(next);
      if (resolvedNodeId && targetNode) {
        updateNodeData(resolvedNodeId, { exportFileName: next });
      }
    },
    autoAddToCanvas,
    onAutoAddToCanvasChange: setAutoAddToCanvas,
    isExporting,
    status,
    exportedAsset,
    onExport: () => {
      void handleExport();
    },
    onAddExportedToCanvas: () => handleAddExportedToCanvas(),
  };

  const showSourceDrawer =
    pickerOpen || (!pickerDismissed && exportableSources.length > 0);

  return (
    <>
      <VideoDurationProbers
        urls={mediaUrlsToProbe}
        onDuration={handleDurationProbed}
      />
      <div
        data-video-clip-edit-panel
        data-cineforge-editor-root
        className="nodrag nowheel nopan absolute -bottom-[17px] left-1/2 z-[70] w-[680px] -translate-x-1/2 translate-y-full origin-top"
        // The bordered node shell needs 17 flow units to preserve the source's 16-unit outer gap.
        style={{ transform: `scale(${1 / zoom})` }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <section className="relative flex max-h-[330px] w-full flex-col gap-2 rounded-2xl border border-[#363636] bg-[#262626] p-3 shadow-[0_22px_60px_rgba(0,0,0,0.5)]">
          {/* Header actions */}
          <div className="flex items-center gap-2 pr-8">
            <button
              type="button"
              data-video-clip-reference
              onClick={() => {
                if (showSourceDrawer) {
                  setPickerOpen(false);
                  setPickerDismissed(true);
                } else {
                  setPickerOpen(true);
                  setPickerDismissed(false);
                }
                if (exportableSources.length === 0) {
                  setStatus({
                    text:
                      sources.length === 0
                        ? "当前画布暂无视频节点，请先上传或生成视频"
                        : "画布视频节点缺少 studioAssetId，请使用已上传或生成的视频节点",
                    tone: "neutral",
                  });
                } else {
                  setStatus({ text: "", tone: "neutral" });
                }
              }}
              className={cn(
                "flex h-[26px] w-fit items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                showSourceDrawer
                  ? "bg-[#09caf5]/20 text-[#7ce6ff]"
                  : "bg-white/[0.06] text-[#bdbdbd] hover:bg-white/10 hover:text-white",
              )}
            >
              <Plus size={12} />
              <span>选取画布视频 ({exportableSources.length})</span>
            </button>

            {connectedExportableCount > 0 && (
              <button
                type="button"
                data-video-clip-import-connected
                onClick={handleImportConnectedSources}
                className="flex h-[26px] items-center gap-1 rounded-full bg-[#09caf5]/15 px-2.5 text-xs text-[#7ce6ff] hover:bg-[#09caf5]/25"
              >
                <Link2 size={11} />
                <span>导入已连线 ({connectedExportableCount})</span>
              </button>
            )}

            {clips.length > 0 && (
              <button
                type="button"
                onClick={handleClearClips}
                className="flex h-[26px] items-center gap-1 rounded-full bg-white/[0.05] px-2 text-[11px] text-[#9b8486] hover:bg-[#e65d67]/20 hover:text-[#ff9aa2]"
              >
                <Trash2 size={11} />
                <span>清空</span>
              </button>
            )}

            <span className="ml-auto text-[11px] text-[#808080]">
              {projectId ? `项目: ${projectId}` : "未关联项目"}
            </span>
          </div>

          <button
            type="button"
            aria-label="展开智能剪辑编辑器"
            data-video-clip-expand
            onClick={() => setModalOpen(true)}
            title="展开全屏时间线与视频预演台"
            className="absolute right-3 top-3 flex size-7 items-center justify-center rounded-lg text-[#8b8b8b] hover:bg-white/[0.07] hover:text-white"
          >
            <Expand size={15} />
          </button>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {/* Canvas Video Source Picker */}
          {showSourceDrawer && (
            <div
              data-video-clip-source-picker
              className="rounded-xl border border-white/[0.08] bg-[#1d1d1d] p-2"
            >
              <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] text-[#969696]">
                <span>点击将画布中的视频节点加入时间线（支持同一素材添加多段）</span>
                <button
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    setPickerDismissed(true);
                  }}
                  className="text-[#888] hover:text-white"
                >
                  收起
                </button>
              </div>

              {sources.length === 0 ? (
                <p className="px-1 py-2 text-center text-xs text-[#727272]">
                  当前画布没有视频节点，请先在画布中上传或生成视频
                </p>
              ) : (
                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                  {sources.map((src) => {
                    const dur = src.videoUrl
                      ? probedDurations[src.videoUrl]
                      : src.durationSeconds;
                    return (
                      <button
                        key={src.nodeId}
                        type="button"
                        disabled={!src.exportable}
                        data-video-clip-add-source={src.nodeId}
                        data-source-asset-id={src.assetId ?? ""}
                        onClick={() => handleAddClipFromSource(src)}
                        title={
                          src.exportable
                            ? `添加「${src.label}」(assetId: ${src.assetId})`
                            : `「${src.label}」缺少 studioAssetId 或状态未就绪`
                        }
                        className={cn(
                          "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
                          src.exportable
                            ? "border-white/10 bg-[#272727] text-[#e8e8e8] hover:border-[#09caf5]/60 hover:bg-[#09caf5]/15"
                            : "cursor-not-allowed border-white/[0.05] bg-[#202020] text-[#6d6d6d]",
                        )}
                      >
                        <Film
                          size={12}
                          className={
                            src.exportable ? "text-[#09caf5]" : "text-[#5c5c5c]"
                          }
                        />
                        <span className="max-w-[150px] truncate">{src.label}</span>
                        {src.connected && (
                          <span className="rounded bg-[#09caf5]/20 px-1 text-[10px] text-[#7ce6ff]">
                            已连线
                          </span>
                        )}
                        {typeof dur === "number" && dur > 0 && (
                          <span className="text-[10px] tabular-nums text-[#8d8d8d]">
                            {roundClipSeconds(dur)}s
                          </span>
                        )}
                        {src.exportable ? (
                          <Plus size={12} className="text-[#9ec7d1]" />
                        ) : (
                          <span className="text-[10px] text-[#a76b70]">无ID</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Timeline Track & Ordered Clips */}
          {clips.length > 0 && (
            <div
              data-video-clip-timeline
              className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#1a1a1a] p-2.5"
            >
              <VideoClipTrackBar
                clips={clips}
                selectedClipId={activeSelectedClipId}
                probedDurations={probedDurations}
                sourcesByNodeId={sourcesByNodeId}
                onSelectClip={setSelectedClipId}
              />

              <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                {clips.map((clip, index) => {
                  const liveSource = sourcesByNodeId.get(clip.sourceNodeId);
                  const mediaUrl = clip.videoUrl || liveSource?.videoUrl || "";
                  const maxDur =
                    (mediaUrl ? probedDurations[mediaUrl] : undefined) ??
                    clip.knownDuration ??
                    liveSource?.durationSeconds ??
                    null;
                  const hasValidAsset = Boolean(
                    (clip.assetId || liveSource?.assetId || "").trim(),
                  );
                  return (
                    <VideoClipRowEditor
                      key={clip.id}
                      clip={clip}
                      index={index}
                      totalCount={clips.length}
                      selected={clip.id === activeSelectedClipId}
                      maxDuration={maxDur}
                      hasValidAsset={hasValidAsset}
                      onSelect={() => setSelectedClipId(clip.id)}
                      onUpdate={(patch) => handleUpdateClip(clip.id, patch)}
                      onMove={(dir) => handleMoveClip(index, dir)}
                      onDuplicate={() => handleDuplicateClip(index)}
                      onRemove={() => handleRemoveClip(index)}
                      showSlider
                    />
                  );
                })}
              </div>
            </div>
          )}

          {/* Export FileName & Optional Clip Notes */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label="导出文件名"
              data-video-clip-filename
              value={fileName}
              onChange={(event) => {
                const next = event.target.value;
                setFileName(next);
                if (resolvedNodeId && targetNode) {
                  updateNodeData(resolvedNodeId, { exportFileName: next });
                }
              }}
              placeholder="导出文件名（可选，如 混剪成片.mp4）"
              className="h-8 w-56 shrink-0 rounded-lg border border-white/10 bg-[#1d1d1d] px-2.5 text-xs text-[#ededed] placeholder:text-[#636363] outline-none focus:border-[#09caf5]"
            />
            <textarea
              data-video-clip-prompt
              aria-label="智能剪辑提示词"
              rows={1}
              value={prompt}
              onChange={(event) => {
                setPrompt(event.target.value);
                setStatus({ text: "", tone: "neutral" });
              }}
              placeholder="剪辑备注 / 描述想剪成什么效果（可选）"
              className="h-8 min-h-0 flex-1 resize-none rounded-lg border border-white/[0.06] bg-[#1d1d1d] px-2.5 py-1.5 text-xs leading-5 text-[#ededed] outline-none selection:bg-[#09caf5]/30 placeholder:text-[#5e5e5e] focus:border-white/20"
            />
          </div>

          {/* Exported Result Card */}
          {exportedAsset && (
            <div
              data-video-clip-export-result
              data-export-asset-id={exportedAsset.id}
              data-export-video-url={exportedAsset.canvasUrl}
              className="flex items-center gap-3 rounded-xl border border-[#09caf5]/35 bg-[#162327] p-2.5"
            >
              <video
                key={exportedAsset.canvasUrl}
                data-video-clip-export-video
                src={exportedAsset.canvasUrl}
                controls
                playsInline
                preload="metadata"
                className="h-16 w-28 shrink-0 rounded-lg bg-black object-contain"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <Check size={13} className="shrink-0 text-[#09caf5]" />
                  <span className="truncate text-xs font-medium text-white">
                    {exportedAsset.name}
                  </span>
                </div>
                <p className="mt-0.5 truncate font-mono text-[10px] text-[#8eb8c2]">
                  资产 ID: {exportedAsset.id} · {exportedAsset.canvasUrl}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-video-clip-add-to-canvas
                  onClick={() => handleAddExportedToCanvas()}
                  className="flex h-7 items-center gap-1 rounded-lg bg-[#09caf5] px-2.5 text-xs font-medium text-[#102329] hover:bg-[#42d7f8]"
                >
                  <FolderPlus size={12} />
                  <span>加入画布</span>
                </button>
                {lastAddedNodeId && (
                  <button
                    type="button"
                    data-video-clip-select-added-node
                    onClick={() => selectNode(lastAddedNodeId)}
                    className="flex h-7 items-center rounded-lg bg-white/10 px-2 text-[11px] text-[#d5f6ff] hover:bg-white/20"
                  >
                    定位节点
                  </button>
                )}
                <a
                  data-video-clip-download
                  href={exportedAsset.canvasUrl}
                  download={exportedAsset.name}
                  className="flex h-7 items-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs text-white hover:bg-white/20"
                >
                  <Download size={12} />
                  <span>下载</span>
                </a>
              </div>
            </div>
          )}

          </div>

          {/* Footer */}
          <footer className="flex min-h-[38px] shrink-0 items-center gap-1.5 border-t border-white/[0.07] pt-2 text-xs text-[#dfdfdf]">
            <div className="relative">
              <button
                type="button"
                data-video-clip-mode-setting
                onClick={() => setModeMenuOpen((open) => !open)}
                className="flex h-8 items-center gap-1.5 rounded-md px-2 hover:bg-white/[0.07]"
              >
                <Scissors size={14} className="text-[#aaa]" />
                <span>{effectiveMode ?? "默认模式"}</span>
                <ChevronDown size={12} className="text-[#777]" />
              </button>
              {modeMenuOpen && (
                <div
                  data-video-clip-mode-menu
                  className="absolute bottom-full left-0 z-30 mb-1.5 w-36 rounded-xl border border-white/12 bg-[#1f1f1f] p-1 shadow-xl"
                >
                  <button
                    type="button"
                    onClick={() => {
                      handleModeChange(null);
                      setModeMenuOpen(false);
                    }}
                    className={cn(
                      "flex h-7 w-full items-center justify-between rounded-lg px-2 text-left text-xs hover:bg-white/10",
                      effectiveMode === null ? "text-[#09caf5]" : "text-[#cfcfcf]",
                    )}
                  >
                    <span>默认模式</span>
                    {effectiveMode === null && <Check size={12} />}
                  </button>
                  {VIDEO_CLIP_MODES.map((item) => {
                    const active = effectiveMode === item.label;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          handleModeChange(item.label);
                          setModeMenuOpen(false);
                        }}
                        className={cn(
                          "flex h-7 w-full items-center justify-between rounded-lg px-2 text-left text-xs hover:bg-white/10",
                          active ? "text-[#09caf5]" : "text-[#cfcfcf]",
                        )}
                      >
                        <span>{item.label}</span>
                        {active && <Check size={12} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <span className="h-4 w-px bg-white/10" />

            <div
              data-video-clip-output-setting
              className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-[#b5b5b5]"
            >
              <RectangleHorizontal size={14} className="text-[#aaa]" />
              <span className="tabular-nums">
                {clips.length > 0
                  ? `${clips.length}段 · 约 ${formatTimelineSeconds(totalEstimatedSeconds)}`
                  : "本地时间线 · 原画合成"}
              </span>
            </div>

            <label className="ml-1 flex cursor-pointer items-center gap-1 text-[11px] text-[#9e9e9e] select-none">
              <input
                type="checkbox"
                data-video-clip-auto-add
                checked={autoAddToCanvas}
                onChange={(e) => setAutoAddToCanvas(e.target.checked)}
                className="accent-[#09caf5]"
              />
              <span>自动上画布</span>
            </label>

            <span className="ml-auto" />

            {status.text && (
              <span
                data-video-clip-status
                data-status-tone={status.tone}
                title={status.text}
                className={cn(
                  "max-w-56 truncate text-[11px]",
                  status.tone === "diagnostic"
                    ? "text-[#ff8b94]"
                    : status.tone === "positive"
                      ? "text-[#75d7e8]"
                      : "text-[#b8b8b8]",
                )}
              >
                {status.text}
              </span>
            )}

            <button
              type="button"
              data-video-clip-export
              disabled={isExporting || clips.length === 0}
              onClick={() => void handleExport()}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#09caf5] px-3.5 text-xs font-semibold text-[#102329] transition-colors hover:bg-[#3ad5f8] disabled:cursor-not-allowed disabled:bg-white/[0.08] disabled:text-[#666]"
            >
              {isExporting ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>导出中…</span>
                </>
              ) : (
                <>
                  <Film size={13} />
                  <span>导出视频</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-video-clip-submit
              aria-label="发送"
              disabled={isExporting || (clips.length === 0 && !prompt.trim())}
              onClick={() => {
                if (clips.length > 0) {
                  void handleExport();
                  return;
                }
                if (resolvedNodeId && targetNode && prompt.trim()) {
                  updateNodeData(resolvedNodeId, { prompt: prompt.trim() });
                }
                setStatus({
                  text: "已记录剪辑说明，请先选取画布视频片段再导出",
                  tone: "neutral",
                });
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#d9d9d9] text-[#303030] hover:bg-white disabled:bg-white/[0.08] disabled:text-[#555]"
            >
              <ArrowUp size={17} />
            </button>
          </footer>
        </section>
      </div>

      {modalOpen && (
        <VideoClipTimelineModal
          controller={sharedController}
          onClose={() => setModalOpen(false)}
        />
      )}
    </>
  );
}
