"use client";

import { memo, useCallback, useMemo, useState } from "react";
import {
  Check,
  Download,
  Film,
  FolderPlus,
  Scissors,
} from "lucide-react";
import {
  Handle,
  Position,
  useViewport,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/store/canvasStore";
import {
  addExportedVideoAssetToCanvas,
  VideoClipEditPanel,
  type VideoClipMode,
} from "@/components/VideoClipEditPanel";
import {
  collectCanvasVideoSources,
  parseStoredExportResult,
  parseStoredTimelineClips,
  VIDEO_CLIP_MODES,
  type VideoClipExportResult,
  type VideoClipTimelineItem,
} from "@/components/VideoClipTimeline";

export interface VideoClipNodeData extends Record<string, unknown> {
  title?: string;
  status?: "empty" | "ready";
  clipMode?: VideoClipMode | null;
  clips?: VideoClipTimelineItem[];
  exportedAsset?: VideoClipExportResult | null;
  exportFileName?: string;
  studioAssetId?: string;
  videoUrl?: string;
  prompt?: string;
}

export type VideoClipNodeType = Node<VideoClipNodeData, "video-clip">;

function isValidClipMode(value: unknown): value is VideoClipMode {
  return (
    value === "讲解视频" ||
    value === "批量广告" ||
    value === "口播视频" ||
    value === "素材混剪"
  );
}

function VideoClipNodeComponent({
  id,
  data,
  selected,
}: NodeProps<VideoClipNodeType>) {
  const { zoom } = useViewport();
  const selectedNodeCount = useCanvasStore(
    (state) => state.selectedNodeIds.length,
  );
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const activeCanvas = useCanvasStore((state) =>
    state.canvases.find((c) => c.id === state.activeCanvasId),
  );

  const [localMode, setLocalMode] = useState<VideoClipMode | null>(() =>
    isValidClipMode(data.clipMode) ? data.clipMode : null,
  );
  const [addedFeedback, setAddedFeedback] = useState(false);

  const effectiveMode: VideoClipMode | null =
    data.clipMode === null
      ? null
      : isValidClipMode(data.clipMode)
        ? data.clipMode
        : localMode;

  const handleModeChange = useCallback(
    (nextMode: VideoClipMode | null) => {
      setLocalMode(nextMode);
      updateNodeData(id, { clipMode: nextMode });
    },
    [id, updateNodeData],
  );

  const clips = useMemo(() => parseStoredTimelineClips(data.clips), [data.clips]);
  const exportedAsset = useMemo(
    () => parseStoredExportResult(data.exportedAsset),
    [data.exportedAsset],
  );

  const connectedSourcesCount = useMemo(() => {
    const sources = collectCanvasVideoSources(
      activeCanvas?.nodes ?? [],
      activeCanvas?.edges ?? [],
      id,
    );
    return sources.filter((s) => s.connected && s.exportable).length;
  }, [activeCanvas?.nodes, activeCanvas?.edges, id]);

  const showSingleNodeEditor = selected && selectedNodeCount <= 1;
  const hasTimelineContent = clips.length > 0 || Boolean(exportedAsset);

  return (
    <div
      data-video-clip-node
      data-video-clip-status-state={exportedAsset ? "ready" : clips.length > 0 ? "editing" : "empty"}
      className={cn(
        "relative flex h-full w-full flex-col overflow-visible rounded-[10px] border bg-[#242424]",
        hasTimelineContent ? "p-3.5" : "px-8 py-7",
        selected
          ? "border-[#09caf5] shadow-[0_0_0_2px_rgba(9,202,245,0.18)]"
          : "border-white/10",
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        id="target"
        style={{ width: 20, height: 20 }}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="source"
        style={{ width: 20, height: 20 }}
      />
      <div className="pointer-events-none absolute -top-8 left-0 flex w-full items-center gap-2 text-sm text-[#858585]">
        <Scissors size={14} />
        <span className="truncate">{data.title ?? "智能剪辑 1"}</span>
        {clips.length > 0 && (
          <span className="ml-auto rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[#9e9e9e]">
            {clips.length} 段
          </span>
        )}
      </div>

      {!hasTimelineContent ? (
        <div
          data-video-clip-empty
          className="flex min-h-0 flex-1 flex-col items-center"
        >
          <Scissors
            size={46}
            strokeWidth={1.25}
            className="mt-2 text-[#5c5c5c]"
          />
          <p className="mt-4 text-center text-sm text-[#686868]">
            {connectedSourcesCount > 0
              ? `已连接 ${connectedSourcesCount} 个视频素材，请在下方导入时间线`
              : "空空如也，请连接视频节点后操作"}
          </p>
          <div className="mt-5 w-[164px]">
            <p className="mb-1.5 text-xs text-[#666]">尝试：</p>
            <div className="flex flex-col gap-1">
              {VIDEO_CLIP_MODES.map((item) => {
                const Icon = item.icon;
                const active = effectiveMode === item.label;
                return (
                  <button
                    key={item.label}
                    type="button"
                    data-video-clip-mode={item.label}
                    aria-pressed={active}
                    onClick={() =>
                      handleModeChange(active ? null : item.label)
                    }
                    className={cn(
                      "nodrag nopan flex h-8 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
                      active
                        ? "bg-white/[0.08] text-[#d9d9d9]"
                        : "text-[#888] hover:bg-white/[0.05] hover:text-[#d0d0d0]",
                    )}
                  >
                    <Icon size={13} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div
          data-video-clip-summary
          className="flex min-h-0 flex-1 flex-col gap-2.5"
        >
          {exportedAsset ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-black">
                <video
                  key={exportedAsset.canvasUrl}
                  data-video-clip-node-player
                  src={exportedAsset.canvasUrl}
                  controls
                  playsInline
                  preload="metadata"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="nodrag nopan h-full w-full bg-black object-contain"
                />
              </div>
              <div
                className="nodrag nopan flex items-center justify-between gap-1.5 rounded-lg bg-[#1b1b1b] px-2.5 py-1.5 text-xs"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Check size={12} className="shrink-0 text-[#09caf5]" />
                  <span className="truncate text-[#e6e6e6]" title={exportedAsset.name}>
                    {exportedAsset.name}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-video-clip-node-add-to-canvas
                    onClick={() => {
                      const createdId = addExportedVideoAssetToCanvas({
                        clipNodeId: id,
                        asset: exportedAsset,
                        mode: effectiveMode,
                        keepClipSelected: selected,
                      });
                      if (createdId) {
                        setAddedFeedback(true);
                        setTimeout(() => setAddedFeedback(false), 1600);
                      }
                    }}
                    className="flex h-6 items-center gap-1 rounded bg-[#09caf5]/20 px-2 text-[11px] text-[#7ce6ff] hover:bg-[#09caf5]/30"
                  >
                    <FolderPlus size={11} />
                    <span>{addedFeedback ? "已加入" : "加入画布"}</span>
                  </button>
                  <a
                    href={exportedAsset.canvasUrl}
                    download={exportedAsset.name}
                    className="flex size-6 items-center justify-center rounded bg-white/10 text-white hover:bg-white/20"
                    title="下载导出视频"
                  >
                    <Download size={11} />
                  </a>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-white/[0.07] bg-[#1c1c1c] p-2.5">
              <div className="mb-2 flex items-center justify-between text-xs text-[#b5b5b5]">
                <span className="flex items-center gap-1.5 font-medium text-[#e0e0e0]">
                  <Film size={13} className="text-[#09caf5]" />
                  时间线片段 ({clips.length})
                </span>
                <span className="text-[11px] text-[#808080]">
                  选中节点编辑/导出
                </span>
              </div>
              <div className="nodrag nowheel min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                {clips.map((clip, idx) => (
                  <div
                    key={clip.id}
                    className="flex items-center justify-between gap-2 rounded-md bg-[#252525] px-2 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="rounded bg-black/40 px-1 text-[10px] tabular-nums text-[#09caf5]">
                        #{idx + 1}
                      </span>
                      <span className="truncate text-[#dedede]">{clip.label}</span>
                    </div>
                    <span className="shrink-0 text-[10px] tabular-nums text-[#949494]">
                      {clip.start}s~{clip.end === null ? "片尾" : `${clip.end}s`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Keep clip modes interactive in populated/ready state too */}
          <div className="grid shrink-0 grid-cols-4 gap-1">
            {VIDEO_CLIP_MODES.map((item) => {
              const Icon = item.icon;
              const active = effectiveMode === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  data-video-clip-mode={item.label}
                  aria-pressed={active}
                  onClick={() => handleModeChange(active ? null : item.label)}
                  className={cn(
                    "nodrag nopan flex h-7 items-center justify-center gap-1 rounded-md px-1 text-[11px] transition-colors",
                    active
                      ? "bg-[#09caf5]/20 text-[#8fe9ff]"
                      : "bg-white/[0.04] text-[#8c8c8c] hover:bg-white/[0.08] hover:text-[#d8d8d8]",
                  )}
                >
                  <Icon size={11} />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showSingleNodeEditor && (
        <VideoClipEditPanel
          zoom={zoom}
          nodeId={id}
          mode={effectiveMode}
          onModeChange={handleModeChange}
        />
      )}
    </div>
  );
}

export const VideoClipNode = memo(VideoClipNodeComponent);
