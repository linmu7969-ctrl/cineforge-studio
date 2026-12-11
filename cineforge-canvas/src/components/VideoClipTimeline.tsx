"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Edge, Node } from "@xyflow/react";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Clapperboard,
  Clock,
  Copy,
  Download,
  Film,
  FolderPlus,
  Link2,
  Loader2,
  Megaphone,
  Mic2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Shuffle,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type VideoClipMode =
  | "讲解视频"
  | "批量广告"
  | "口播视频"
  | "素材混剪";

export const VIDEO_CLIP_MODES: ReadonlyArray<{
  label: VideoClipMode;
  icon: typeof Clapperboard;
}> = [
  { label: "讲解视频", icon: Clapperboard },
  { label: "批量广告", icon: Megaphone },
  { label: "口播视频", icon: Mic2 },
  { label: "素材混剪", icon: Shuffle },
];

/* */
export interface VideoClipTimelineItem {
  id: string;
  sourceNodeId: string;
  assetId: string;
  label: string;
  videoUrl: string | null;
  posterUrl: string | null;
  start: number;
  end: number | null;
  knownDuration: number | null;
}

/**
 * JSON-safe exported video result stored inside `VideoClipNode.data.exportedAsset`.
 */
export interface VideoClipExportResult {
  id: string;
  url: string;
  canvasUrl: string;
  name: string;
  exportedAt: string;
  clipCount: number;
}

export interface CanvasVideoSourceCandidate {
  nodeId: string;
  label: string;
  assetId: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  status: string;
  durationSeconds: number | null;
  connected: boolean;
  exportable: boolean;
}

export function toCanvasStudioMediaUrl(rawUrl: string | null | undefined): string {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/studio-api/")) return trimmed;
  if (trimmed.startsWith("/media/")) return `/studio-api${trimmed}`;
  if (trimmed.startsWith("media/")) return `/studio-api/${trimmed}`;
  return trimmed;
}

export function getWorkbenchProjectId(search?: string): string | null {
  const rawSearch =
    search ?? (typeof window !== "undefined" ? window.location.search : "");
  const value = new URLSearchParams(rawSearch).get("workbenchProject")?.trim();
  return value && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? value : null;
}

export function roundClipSeconds(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 1000) / 1000;
}

export function formatTimelineSeconds(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "片尾";
  }
  const safe = Math.max(0, value);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  if (mins > 0) {
    return `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
  }
  return `${secs.toFixed(1)}s`;
}

export function parseStoredTimelineClips(raw: unknown): VideoClipTimelineItem[] {
  if (!Array.isArray(raw)) return [];
  const result: VideoClipTimelineItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id) continue;
    const start =
      typeof rec.start === "number" && Number.isFinite(rec.start) && rec.start >= 0
        ? rec.start
        : 0;
    const end =
      typeof rec.end === "number" && Number.isFinite(rec.end) && rec.end >= 0
        ? rec.end
        : null;
    const knownDuration =
      typeof rec.knownDuration === "number" &&
      Number.isFinite(rec.knownDuration) &&
      rec.knownDuration > 0
        ? rec.knownDuration
        : null;
    result.push({
      id: rec.id,
      sourceNodeId: typeof rec.sourceNodeId === "string" ? rec.sourceNodeId : "",
      assetId: typeof rec.assetId === "string" ? rec.assetId.trim() : "",
      label:
        typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : "未命名片段",
      videoUrl:
        typeof rec.videoUrl === "string" && rec.videoUrl.trim()
          ? toCanvasStudioMediaUrl(rec.videoUrl)
          : null,
      posterUrl:
        typeof rec.posterUrl === "string" && rec.posterUrl.trim()
          ? toCanvasStudioMediaUrl(rec.posterUrl)
          : null,
      start,
      end,
      knownDuration,
    });
  }
  return result;
}

export function parseStoredExportResult(raw: unknown): VideoClipExportResult | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== "string" || !rec.id.trim()) return null;
  if (typeof rec.url !== "string" || !rec.url.trim()) return null;
  const canvasUrl =
    typeof rec.canvasUrl === "string" && rec.canvasUrl.trim()
      ? toCanvasStudioMediaUrl(rec.canvasUrl)
      : toCanvasStudioMediaUrl(rec.url);
  return {
    id: rec.id.trim(),
    url: rec.url.trim(),
    canvasUrl,
    name:
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : "剪辑导出影片.mp4",
    exportedAt:
      typeof rec.exportedAt === "string" ? rec.exportedAt : "",
    clipCount:
      typeof rec.clipCount === "number" && Number.isFinite(rec.clipCount)
        ? rec.clipCount
        : 0,
  };
}

export function collectCanvasVideoSources(
  nodes: readonly Node[],
  edges: readonly Edge[],
  clipNodeId: string | null,
): CanvasVideoSourceCandidate[] {
  const directSourceIds = new Set<string>();
  if (clipNodeId) {
    for (const edge of edges) {
      if (edge.target === clipNodeId && edge.source !== clipNodeId) {
        directSourceIds.add(edge.source);
      }
    }
  }
  // Also mark child video nodes inside a connected storyboard-group as connected
  const connectedIds = new Set<string>(directSourceIds);
  for (const node of nodes) {
    if (node.parentId && directSourceIds.has(node.parentId)) {
      connectedIds.add(node.id);
    }
  }

  const candidates: CanvasVideoSourceCandidate[] = [];
  for (const node of nodes) {
    if (clipNodeId && node.id === clipNodeId) continue;
    const data = (node.data ?? {}) as Record<string, unknown>;
    const rawAssetId =
      typeof data.studioAssetId === "string" && data.studioAssetId.trim()
        ? data.studioAssetId.trim()
        : typeof data.assetId === "string" && data.assetId.trim()
          ? data.assetId.trim()
          : null;
    const rawVideoUrl =
      typeof data.videoUrl === "string" && data.videoUrl.trim()
        ? toCanvasStudioMediaUrl(data.videoUrl)
        : null;
    const isVideoNode =
      node.type === "video" ||
      (node.type === "video-clip" && Boolean(rawAssetId && rawVideoUrl)) ||
      Boolean(rawAssetId && rawVideoUrl && node.type !== "image" && node.type !== "audio");

    if (!isVideoNode) continue;

    const label =
      typeof data.filename === "string" && data.filename.trim()
        ? data.filename.trim()
        : typeof data.title === "string" && data.title.trim()
          ? data.title.trim()
          : node.id;
    const posterUrl =
      typeof data.posterUrl === "string" && data.posterUrl.trim()
        ? toCanvasStudioMediaUrl(data.posterUrl)
        : null;
    const status = typeof data.status === "string" ? data.status : "ready";
    const durationSeconds =
      typeof data.durationSeconds === "number" &&
      Number.isFinite(data.durationSeconds) &&
      data.durationSeconds > 0
        ? data.durationSeconds
        : null;
    const connected = connectedIds.has(node.id);
    const exportable = Boolean(rawAssetId) && status !== "failed" && status !== "pending";

    candidates.push({
      nodeId: node.id,
      label,
      assetId: rawAssetId,
      videoUrl: rawVideoUrl,
      posterUrl,
      status,
      durationSeconds,
      connected,
      exportable,
    });
  }

  candidates.sort((a, b) => {
    const scoreA = (a.connected ? 2 : 0) + (a.exportable ? 1 : 0);
    const scoreB = (b.connected ? 2 : 0) + (b.exportable ? 1 : 0);
    return scoreB - scoreA;
  });

  return candidates;
}

export function createTimelineClipFromSource(
  source: CanvasVideoSourceCandidate,
  probedDuration?: number | null,
): VideoClipTimelineItem {
  const knownDuration =
    typeof probedDuration === "number" &&
    Number.isFinite(probedDuration) &&
    probedDuration > 0
      ? roundClipSeconds(probedDuration)
      : null;
  return {
    id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceNodeId: source.nodeId,
    assetId: source.assetId ?? "",
    label: source.label,
    videoUrl: source.videoUrl,
    posterUrl: source.posterUrl,
    start: 0,
    end: null,
    knownDuration,
  };
}

export function resolveEffectiveClipDuration(
  clip: VideoClipTimelineItem,
  probedDuration?: number | null,
  fallbackDuration?: number | null,
): number {
  const mediaDuration =
    (typeof probedDuration === "number" && probedDuration > 0
      ? probedDuration
      : null) ??
    clip.knownDuration ??
    (typeof fallbackDuration === "number" && fallbackDuration > 0
      ? fallbackDuration
      : null);

  if (clip.end !== null) {
    return Math.max(0.2, clip.end - clip.start);
  }
  if (mediaDuration !== null && mediaDuration > clip.start) {
    return Math.max(0.2, mediaDuration - clip.start);
  }
  return 5;
}

export function validateClipsForExport(
  clips: readonly VideoClipTimelineItem[],
  sourcesByNodeId: ReadonlyMap<string, CanvasVideoSourceCandidate>,
  probedDurations: Readonly<Record<string, number>>,
): { ok: true; payloadClips: Array<{ assetId: string; start: number; end: number | null }> } | { ok: false; error: string } {
  if (clips.length === 0) {
    return { ok: false, error: "请先从画布选择并添加至少 1 个视频片段" };
  }

  const payloadClips: Array<{
    assetId: string;
    start: number;
    end: number | null;
  }> = [];

  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    const liveSource = sourcesByNodeId.get(clip.sourceNodeId);
    const resolvedAssetId = (clip.assetId || liveSource?.assetId || "").trim();
    if (!resolvedAssetId) {
      return {
        ok: false,
        error: `第 ${i + 1} 段「${clip.label}」缺少 studioAssetId，请使用已上传或生成的画布视频`,
      };
    }
    if (!Number.isFinite(clip.start) || clip.start < 0) {
      return {
        ok: false,
        error: `第 ${i + 1} 段「${clip.label}」开始时间必须大于或等于 0`,
      };
    }
    if (clip.end !== null) {
      if (!Number.isFinite(clip.end) || clip.end <= clip.start) {
        return {
          ok: false,
          error: `第 ${i + 1} 段「${clip.label}」结束时间必须大于开始时间 (${clip.start}s)`,
        };
      }
    }
    const mediaUrl = clip.videoUrl || liveSource?.videoUrl || "";
    const realDuration = mediaUrl ? probedDurations[mediaUrl] : undefined;
    if (
      typeof realDuration === "number" &&
      Number.isFinite(realDuration) &&
      realDuration > 0 &&
      clip.start >= realDuration
    ) {
      return {
        ok: false,
        error: `第 ${i + 1} 段「${clip.label}」开始时间 (${clip.start}s) 超出素材时长 (${roundClipSeconds(realDuration)}s)`,
      };
    }

    payloadClips.push({
      assetId: resolvedAssetId,
      start: roundClipSeconds(clip.start),
      end:
        clip.end === null
          ? null
          : typeof realDuration === "number" &&
              Number.isFinite(realDuration) &&
              realDuration > 0
            ? roundClipSeconds(Math.min(clip.end, realDuration))
            : roundClipSeconds(clip.end),
    });
  }

  return { ok: true, payloadClips };
}

export async function postWorkbenchVideoExport(input: {
  projectId: string;
  clips: Array<{ assetId: string; start: number; end: number | null }>;
  fileName?: string;
  signal?: AbortSignal;
}): Promise<VideoClipExportResult> {
  const trimmedName = input.fileName?.trim() ?? "";
  const response = await fetch(
    `/studio-api/api/workbench/projects/${encodeURIComponent(input.projectId)}/export-video`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        clips: input.clips,
        ...(trimmedName ? { fileName: trimmedName } : {}),
      }),
      signal: input.signal,
    },
  );

  const payload = (await response.json().catch(() => null)) as
    | {
        asset?: { id?: unknown; url?: unknown; name?: unknown };
        error?: unknown;
        message?: unknown;
      }
    | null;

  if (!response.ok) {
    const serverMessage =
      (typeof payload?.error === "string" && payload.error.trim()) ||
      (typeof payload?.message === "string" && payload.message.trim()) ||
      `导出请求失败 (HTTP ${response.status})`;
    throw new Error(serverMessage);
  }

  const asset = payload?.asset;
  if (
    !asset ||
    typeof asset.id !== "string" ||
    !asset.id.trim() ||
    typeof asset.url !== "string" ||
    !asset.url.trim()
  ) {
    throw new Error("导出响应缺少有效的 asset 信息");
  }

  const rawUrl = asset.url.trim();
  const name =
    typeof asset.name === "string" && asset.name.trim()
      ? asset.name.trim()
      : trimmedName || "剪辑导出影片.mp4";

  return {
    id: asset.id.trim(),
    url: rawUrl,
    canvasUrl: toCanvasStudioMediaUrl(rawUrl),
    name,
    exportedAt: new Date().toISOString(),
    clipCount: input.clips.length,
  };
}

/**
 * Hidden lightweight `<video preload="metadata">` probers so real `/studio-api/media/...`
 * clips expose exact media duration for timeline sliders and trim validation.
 */
export function VideoDurationProbers({
  urls,
  onDuration,
}: {
  urls: readonly string[];
  onDuration: (url: string, duration: number) => void;
}) {
  return (
    <div className="hidden" aria-hidden="true">
      {urls.map((url) => (
        <video
          key={url}
          src={url}
          preload="metadata"
          muted
          playsInline
          onLoadedMetadata={(event) => {
            const dur = event.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) {
              onDuration(url, dur);
            }
          }}
        />
      ))}
    </div>
  );
}

interface TrimSliderProps {
  start: number;
  end: number | null;
  maxDuration: number;
  onCommitRange: (start: number, end: number | null) => void;
}

/**
 * Interactive pointer-drag trim bar for a single clip's [start, end] range.
 * Updates smoothly at 60fps in local draft state and commits once on pointerup.
 */
export function VideoClipTrimSlider({
  start,
  end,
  maxDuration,
  onCommitRange,
}: TrimSliderProps) {
  const safeMax = Math.max(1, maxDuration, (end ?? start) + 0.5);
  const effectiveEnd = end === null ? safeMax : Math.min(safeMax, Math.max(start + 0.1, end));
  const [dragRange, setDragRange] = useState<{
    start: number;
    end: number;
    endIsNull: boolean;
  } | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<{
    handle: "start" | "end";
    initialStart: number;
    initialEnd: number;
    initialEndIsNull: boolean;
  } | null>(null);
  const latestDraftRef = useRef<{
    start: number;
    end: number;
    endIsNull: boolean;
  } | null>(null);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const session = sessionRef.current;
      const track = trackRef.current;
      if (!session || !track) return;
      event.preventDefault();
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const pointerSec = roundClipSeconds(ratio * safeMax);

      if (session.handle === "start") {
        const clampedStart = Math.min(
          Math.max(0, pointerSec),
          Math.max(0, session.initialEnd - 0.1),
        );
        const next = {
          start: roundClipSeconds(clampedStart),
          end: session.initialEnd,
          endIsNull: session.initialEndIsNull,
        };
        latestDraftRef.current = next;
        setDragRange(next);
      } else {
        const clampedEnd = Math.max(
          session.initialStart + 0.1,
          Math.min(safeMax, pointerSec),
        );
        const isAtTail = Math.abs(clampedEnd - safeMax) < 0.05 && session.initialEndIsNull;
        const next = {
          start: session.initialStart,
          end: roundClipSeconds(clampedEnd),
          endIsNull: isAtTail,
        };
        latestDraftRef.current = next;
        setDragRange(next);
      }
    };

    const finishDrag = () => {
      if (!sessionRef.current) return;
      sessionRef.current = null;
      const draft = latestDraftRef.current;
      latestDraftRef.current = null;
      setDragRange(null);
      if (draft) {
        onCommitRange(draft.start, draft.endIsNull ? null : draft.end);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
    };
  }, [safeMax, onCommitRange]);

  const shownStart = dragRange ? dragRange.start : start;
  const shownEnd = dragRange ? dragRange.end : effectiveEnd;
  const shownEndIsNull = dragRange ? dragRange.endIsNull : end === null;
  const leftPct = Math.min(100, Math.max(0, (shownStart / safeMax) * 100));
  const rightPct = Math.min(100, Math.max(leftPct + 1, (shownEnd / safeMax) * 100));

  const beginDrag = (handle: "start" | "end", event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const initial = {
      start,
      end: effectiveEnd,
      endIsNull: end === null,
    };
    sessionRef.current = {
      handle,
      initialStart: start,
      initialEnd: effectiveEnd,
      initialEndIsNull: end === null,
    };
    latestDraftRef.current = initial;
    setDragRange(initial);
  };

  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 text-[10px] tabular-nums text-[#8a8a8a]">
        0.0s
      </span>
      <div
        ref={trackRef}
        data-video-clip-trim-slider
        className="relative h-6 min-w-0 flex-1 select-none rounded-md bg-[#171717] ring-1 ring-white/[0.08]"
      >
        <div
          className="absolute inset-y-0.5 rounded bg-[#09caf5]/20 border-y border-[#09caf5]/70"
          style={{
            left: `${leftPct}%`,
            width: `${Math.max(1, rightPct - leftPct)}%`,
          }}
        />
        <button
          type="button"
          aria-label="拖动片段开始时间"
          data-video-clip-trim-handle="start"
          onPointerDown={(e) => beginDrag("start", e)}
          className="absolute inset-y-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize rounded-sm bg-[#09caf5] shadow-[0_0_8px_rgba(9,202,245,0.5)] hover:bg-[#5ce1ff]"
          style={{ left: `${leftPct}%` }}
        />
        <button
          type="button"
          aria-label="拖动片段结束时间"
          data-video-clip-trim-handle="end"
          onPointerDown={(e) => beginDrag("end", e)}
          className="absolute inset-y-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize rounded-sm bg-[#09caf5] shadow-[0_0_8px_rgba(9,202,245,0.5)] hover:bg-[#5ce1ff]"
          style={{ left: `${rightPct}%` }}
        />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] tabular-nums text-white/85">
          {shownStart.toFixed(1)}s — {shownEndIsNull ? `片尾 (${safeMax.toFixed(1)}s)` : `${shownEnd.toFixed(1)}s`}
        </span>
      </div>
      <span className="w-11 shrink-0 text-right text-[10px] tabular-nums text-[#8a8a8a]">
        {safeMax.toFixed(1)}s
      </span>
    </div>
  );
}

export interface TimelineSharedController {
  nodeTitle: string;
  projectId: string | null;
  mode: VideoClipMode | null;
  onModeChange: (mode: VideoClipMode | null) => void;
  clips: VideoClipTimelineItem[];
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  sources: CanvasVideoSourceCandidate[];
  probedDurations: Record<string, number>;
  onAddClipFromSource: (source: CanvasVideoSourceCandidate) => void;
  onImportConnectedSources: () => void;
  onUpdateClip: (
    clipId: string,
    patch: Partial<Pick<VideoClipTimelineItem, "start" | "end" | "knownDuration">>,
  ) => void;
  onMoveClip: (index: number, direction: -1 | 1) => void;
  onDuplicateClip: (index: number) => void;
  onRemoveClip: (index: number) => void;
  onClearClips: () => void;
  fileName: string;
  onFileNameChange: (value: string) => void;
  autoAddToCanvas: boolean;
  onAutoAddToCanvasChange: (value: boolean) => void;
  isExporting: boolean;
  status: { text: string; tone: "neutral" | "positive" | "diagnostic" };
  exportedAsset: VideoClipExportResult | null;
  onExport: () => void;
  onAddExportedToCanvas: () => void;
}

/**
 * Proportional visual multi-clip track bar shared by inline panel and expanded modal.
 */
export function VideoClipTrackBar({
  clips,
  selectedClipId,
  probedDurations,
  sourcesByNodeId,
  onSelectClip,
}: {
  clips: readonly VideoClipTimelineItem[];
  selectedClipId: string | null;
  probedDurations: Readonly<Record<string, number>>;
  sourcesByNodeId: ReadonlyMap<string, CanvasVideoSourceCandidate>;
  onSelectClip: (clipId: string) => void;
}) {
  if (clips.length === 0) return null;

  const durations = clips.map((clip) => {
    const src = sourcesByNodeId.get(clip.sourceNodeId);
    const url = clip.videoUrl || src?.videoUrl || "";
    return resolveEffectiveClipDuration(
      clip,
      url ? probedDurations[url] : null,
      src?.durationSeconds,
    );
  });
  const total = Math.max(0.5, durations.reduce((sum, d) => sum + d, 0));

  return (
    <div
      data-video-clip-track-bar
      className="flex h-9 w-full items-stretch gap-1 overflow-x-auto rounded-lg bg-[#181818] p-1 ring-1 ring-white/[0.07]"
    >
      {clips.map((clip, idx) => {
        const dur = durations[idx];
        const widthPct = Math.max(10, (dur / total) * 100);
        const active = clip.id === selectedClipId;
        const invalidRange = clip.end !== null && clip.end <= clip.start;
        return (
          <button
            key={clip.id}
            type="button"
            data-video-clip-track-segment={idx}
            onClick={() => onSelectClip(clip.id)}
            style={{ flexGrow: widthPct, flexBasis: `${Math.min(widthPct, 45)}%` }}
            className={cn(
              "group relative flex min-w-[84px] flex-col justify-center overflow-hidden rounded-md border px-2 text-left transition-colors",
              invalidRange
                ? "border-[#e65d67] bg-[#e65d67]/15 text-[#ffd4d8]"
                : active
                  ? "border-[#09caf5] bg-[#09caf5]/18 text-white shadow-[0_0_0_1px_rgba(9,202,245,0.28)]"
                  : "border-white/10 bg-[#252525] text-[#cfcfcf] hover:border-white/25 hover:bg-[#2d2d2d]",
            )}
          >
            <div className="flex items-center gap-1 text-[11px] font-medium leading-tight">
              <span className="shrink-0 rounded bg-black/40 px-1 text-[10px] tabular-nums text-[#09caf5]">
                #{idx + 1}
              </span>
              <span className="truncate">{clip.label}</span>
            </div>
            <span className="truncate text-[10px] tabular-nums text-[#969696]">
              {clip.start}s ~ {clip.end === null ? "片尾" : `${clip.end}s`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Individual clip row with start/end inputs, reorder, duplicate, and remove controls.
 */
export function VideoClipRowEditor({
  clip,
  index,
  totalCount,
  selected,
  maxDuration,
  hasValidAsset,
  onSelect,
  onUpdate,
  onMove,
  onDuplicate,
  onRemove,
  showSlider,
}: {
  clip: VideoClipTimelineItem;
  index: number;
  totalCount: number;
  selected: boolean;
  maxDuration: number | null;
  hasValidAsset: boolean;
  onSelect: () => void;
  onUpdate: (
    patch: Partial<Pick<VideoClipTimelineItem, "start" | "end" | "knownDuration">>,
  ) => void;
  onMove: (direction: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  showSlider?: boolean;
}) {
  const [startDraft, setStartDraft] = useState<string | null>(null);
  const [endDraft, setEndDraft] = useState<string | null>(null);

  const invalidEnd = clip.end !== null && clip.end <= clip.start;

  return (
    <div
      data-video-clip-item={index}
      data-clip-asset-id={clip.assetId}
      onClick={onSelect}
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border p-2 text-xs transition-colors",
        selected
          ? "border-[#09caf5]/60 bg-[#1f292d]/60"
          : "border-white/[0.08] bg-[#1e1e1e] hover:border-white/15",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="flex h-5 min-w-5 items-center justify-center rounded bg-white/[0.08] px-1 text-[10px] font-semibold tabular-nums text-[#09caf5]">
          {index + 1}
        </span>
        <span
          className="max-w-[140px] truncate font-medium text-[#ececec]"
          title={`${clip.label}${clip.assetId ? ` (${clip.assetId})` : ""}`}
        >
          {clip.label}
        </span>
        {!hasValidAsset && (
          <span className="rounded bg-[#e65d67]/20 px-1.5 py-0.5 text-[10px] text-[#ff8b94]">
            无资产ID
          </span>
        )}

        <div
          className="ml-auto flex items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <label className="flex items-center gap-1 text-[11px] text-[#a0a0a0]">
            <span>起</span>
            <input
              type="number"
              min={0}
              step={0.1}
              aria-label={`第 ${index + 1} 段开始时间`}
              data-video-clip-start={index}
              value={startDraft ?? String(clip.start)}
              onChange={(event) => {
                const raw = event.target.value;
                setStartDraft(raw);
                if (raw.trim() === "") return;
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  onUpdate({ start: roundClipSeconds(parsed) });
                }
              }}
              onBlur={() => {
                if (startDraft !== null && startDraft.trim() === "") {
                  onUpdate({ start: 0 });
                }
                setStartDraft(null);
              }}
              className="h-6 w-16 rounded border border-white/15 bg-[#141414] px-1.5 text-right text-[11px] tabular-nums text-white outline-none focus:border-[#09caf5]"
            />
          </label>

          <label className="flex items-center gap-1 text-[11px] text-[#a0a0a0]">
            <span>止</span>
            <input
              type="number"
              min={0}
              step={0.1}
              placeholder="片尾"
              aria-label={`第 ${index + 1} 段结束时间`}
              data-video-clip-end={index}
              value={endDraft ?? (clip.end === null ? "" : String(clip.end))}
              onChange={(event) => {
                const raw = event.target.value;
                setEndDraft(raw);
                if (raw.trim() === "") {
                  onUpdate({ end: null });
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= 0) {
                  onUpdate({ end: roundClipSeconds(parsed) });
                }
              }}
              onBlur={() => setEndDraft(null)}
              className={cn(
                "h-6 w-16 rounded border bg-[#141414] px-1.5 text-right text-[11px] tabular-nums text-white placeholder:text-[#666] outline-none",
                invalidEnd
                  ? "border-[#e65d67] text-[#ff9aa2]"
                  : "border-white/15 focus:border-[#09caf5]",
              )}
            />
          </label>

          {clip.end !== null && (
            <button
              type="button"
              title="重置结束时间为片尾 (null)"
              data-video-clip-reset-end={index}
              onClick={() => {
                setEndDraft(null);
                onUpdate({ end: null });
              }}
              className="flex h-6 items-center rounded bg-white/[0.06] px-1.5 text-[10px] text-[#9ec7d1] hover:bg-white/12 hover:text-white"
            >
              片尾
            </button>
          )}

          <div className="ml-0.5 flex items-center gap-0.5 border-l border-white/10 pl-1">
            <button
              type="button"
              aria-label={`上移第 ${index + 1} 段`}
              data-video-clip-move-up={index}
              disabled={index === 0}
              onClick={() => onMove(-1)}
              className="flex size-6 items-center justify-center rounded text-[#9d9d9d] hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
              title="前移片段"
            >
              <ArrowUp size={12} />
            </button>
            <button
              type="button"
              aria-label={`下移第 ${index + 1} 段`}
              data-video-clip-move-down={index}
              disabled={index === totalCount - 1}
              onClick={() => onMove(1)}
              className="flex size-6 items-center justify-center rounded text-[#9d9d9d] hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
              title="后移片段"
            >
              <ArrowDown size={12} />
            </button>
            <button
              type="button"
              aria-label={`复制第 ${index + 1} 段`}
              data-video-clip-duplicate={index}
              onClick={onDuplicate}
              className="flex size-6 items-center justify-center rounded text-[#9d9d9d] hover:bg-white/10 hover:text-white"
              title="复制此片段（可用于截取同一视频的不同时段）"
            >
              <Copy size={11} />
            </button>
            <button
              type="button"
              aria-label={`删除第 ${index + 1} 段`}
              data-video-clip-remove={index}
              onClick={onRemove}
              className="flex size-6 items-center justify-center rounded text-[#a87b7f] hover:bg-[#e65d67]/20 hover:text-[#ff8b94]"
              title="移除片段"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>
      </div>

      {invalidEnd && (
        <p className="text-[10px] text-[#ff8b94]">
          结束时间 ({clip.end}s) 必须大于开始时间 ({clip.start}s)
        </p>
      )}

      {showSlider && selected && (
        <div onClick={(e) => e.stopPropagation()} className="pt-0.5">
          <VideoClipTrimSlider
            start={clip.start}
            end={clip.end}
            maxDuration={maxDuration ?? Math.max(10, (clip.end ?? clip.start) + 5)}
            onCommitRange={(nextStart, nextEnd) =>
              onUpdate({ start: nextStart, end: nextEnd })
            }
          />
        </div>
      )}
    </div>
  );
}

/**
 * Full-screen / large modal Timeline Editor opened via Expand button.
 * Shares exact live state with `VideoClipEditPanel` & `VideoClipNode`.
 */
export function VideoClipTimelineModal({
  controller,
  onClose,
}: {
  controller: TimelineSharedController;
  onClose: () => void;
}) {
  const {
    nodeTitle,
    projectId,
    mode,
    onModeChange,
    clips,
    selectedClipId,
    onSelectClip,
    sources,
    probedDurations,
    onAddClipFromSource,
    onImportConnectedSources,
    onUpdateClip,
    onMoveClip,
    onDuplicateClip,
    onRemoveClip,
    onClearClips,
    fileName,
    onFileNameChange,
    autoAddToCanvas,
    onAutoAddToCanvasChange,
    isExporting,
    status,
    exportedAsset,
    onExport,
    onAddExportedToCanvas,
  } = controller;

  const [monitorTab, setMonitorTab] = useState<"sequence" | "exported">(
    exportedAsset ? "exported" : "sequence",
  );
  const [sequencePlaying, setSequencePlaying] = useState(false);
  const [playIndex, setPlayIndex] = useState(0);
  const [monitorTime, setMonitorTime] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  const sourcesByNodeId = useMemo(
    () => new Map(sources.map((s) => [s.nodeId, s])),
    [sources],
  );

  const activeClipIndex = useMemo(() => {
    if (clips.length === 0) return -1;
    const found = clips.findIndex((c) => c.id === selectedClipId);
    return found >= 0 ? found : 0;
  }, [clips, selectedClipId]);

  const activeClip = activeClipIndex >= 0 ? clips[activeClipIndex] : null;
  const activeClipUrl = useMemo(() => {
    if (!activeClip) return "";
    const liveSource = sourcesByNodeId.get(activeClip.sourceNodeId);
    return activeClip.videoUrl || liveSource?.videoUrl || "";
  }, [activeClip, sourcesByNodeId]);

  // Auto-switch monitor to exported tab when a brand-new export arrives
  const lastExportedIdRef = useRef<string | null>(exportedAsset?.id ?? null);
  useEffect(() => {
    if (exportedAsset?.id && exportedAsset.id !== lastExportedIdRef.current) {
      lastExportedIdRef.current = exportedAsset.id;
      setMonitorTab("exported");
      setSequencePlaying(false);
    }
  }, [exportedAsset]);

  // Close modal on Escape
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose]);

  const advanceSequenceClip = useCallback(
    (currentIndex: number) => {
      const nextIndex = currentIndex + 1;
      if (nextIndex < clips.length) {
        setPlayIndex(nextIndex);
        onSelectClip(clips[nextIndex].id);
      } else {
        setSequencePlaying(false);
      }
    },
    [clips, onSelectClip],
  );

  // Seek video to clip.start when switching clip in sequence playback
  useEffect(() => {
    const video = videoRef.current;
    if (!video || monitorTab !== "sequence" || !activeClip) return;
    const targetStart = Math.max(0, activeClip.start);
    const applySeek = () => {
      try {
        video.currentTime = targetStart;
        setMonitorTime(targetStart);
      } catch {
        // Ignore seek before metadata ready
      }
      if (sequencePlaying) {
        void video.play().catch(() => setSequencePlaying(false));
      }
    };
    if (video.readyState >= 1) {
      applySeek();
    } else {
      video.addEventListener("loadedmetadata", applySeek, { once: true });
      return () => video.removeEventListener("loadedmetadata", applySeek);
    }
  }, [activeClip?.id, activeClipUrl, monitorTab, sequencePlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  const startSequencePreview = () => {
    if (clips.length === 0) return;
    setMonitorTab("sequence");
    const startIdx = activeClipIndex >= 0 ? activeClipIndex : 0;
    setPlayIndex(startIdx);
    onSelectClip(clips[startIdx].id);
    setSequencePlaying(true);
    const video = videoRef.current;
    if (video) {
      try {
        video.currentTime = Math.max(0, clips[startIdx].start);
      } catch {
        // Ignore if metadata still loading
      }
      void video.play().catch(() => setSequencePlaying(false));
    }
  };

  const stopSequencePreview = () => {
    setSequencePlaying(false);
    videoRef.current?.pause();
  };

  const connectedExportableCount = sources.filter(
    (s) => s.connected && s.exportable,
  ).length;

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

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      data-video-clip-timeline-modal
      data-cineforge-editor-root
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="flex h-[min(860px,92vh)] w-[min(1220px,96vw)] flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#1b1b1b] text-[#ededed] shadow-[0_32px_90px_rgba(0,0,0,0.72)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-white/10 bg-[#222] px-5 py-3">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-[#09caf5]/15 text-[#09caf5]">
              <Scissors size={16} />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">{nodeTitle} · 时间线剪辑台</h2>
                <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] text-[#a5a5a5]">
                  {projectId ? `项目 ${projectId}` : "未绑定 workbenchProject"}
                </span>
              </div>
              <p className="text-[11px] text-[#888]">
                从当前画布选取已有视频节点，编排顺序与起止时间并合成导出本地视频
              </p>
            </div>
          </div>

          {/* Mode selector pills */}
          <div className="ml-2 flex items-center gap-1 rounded-lg bg-[#171717] p-1 ring-1 ring-white/[0.06]">
            {VIDEO_CLIP_MODES.map((item) => {
              const Icon = item.icon;
              const active = mode === item.label;
              return (
                <button
                  key={item.label}
                  type="button"
                  data-video-clip-modal-mode={item.label}
                  aria-pressed={active}
                  onClick={() => onModeChange(active ? null : item.label)}
                  className={cn(
                    "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors",
                    active
                      ? "bg-[#09caf5]/20 text-[#7ce6ff]"
                      : "text-[#8e8e8e] hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  <Icon size={12} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <input
              type="text"
              aria-label="导出视频文件名"
              data-video-clip-modal-filename
              value={fileName}
              onChange={(e) => onFileNameChange(e.target.value)}
              placeholder="导出文件名（可选，如 成片.mp4）"
              className="h-8 w-48 rounded-lg border border-white/12 bg-[#151515] px-2.5 text-xs text-white placeholder:text-[#666] outline-none focus:border-[#09caf5]"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#b0b0b0] select-none">
              <input
                type="checkbox"
                checked={autoAddToCanvas}
                onChange={(e) => onAutoAddToCanvasChange(e.target.checked)}
                className="accent-[#09caf5]"
              />
              <span>导出后加入画布</span>
            </label>
            <button
              type="button"
              data-video-clip-modal-export
              disabled={isExporting || clips.length === 0}
              onClick={onExport}
              className="flex h-8 items-center gap-1.5 rounded-lg bg-[#09caf5] px-3.5 text-xs font-semibold text-[#102329] transition-colors hover:bg-[#3ad5f8] disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-[#666]"
            >
              {isExporting ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>正在导出…</span>
                </>
              ) : (
                <>
                  <Film size={13} />
                  <span>导出视频 ({clips.length})</span>
                </>
              )}
            </button>
            <button
              type="button"
              aria-label="关闭时间线剪辑台"
              data-video-clip-modal-close
              onClick={onClose}
              className="flex size-8 items-center justify-center rounded-lg text-[#999] hover:bg-white/10 hover:text-white"
            >
              <X size={17} />
            </button>
          </div>
        </header>

        {/* Middle Area: Media Bin + Preview Monitor */}
        <div className="grid min-h-0 flex-1 grid-cols-12 divide-x divide-white/10">
          {/* Left: Canvas Video Nodes Bin */}
          <aside className="col-span-5 flex min-h-0 flex-col bg-[#191919]">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
              <span className="text-xs font-medium text-[#d5d5d5]">
                画布视频素材 ({sources.length})
              </span>
              {connectedExportableCount > 0 && (
                <button
                  type="button"
                  onClick={onImportConnectedSources}
                  className="flex items-center gap-1 rounded-md bg-[#09caf5]/15 px-2 py-1 text-[11px] text-[#7ce6ff] hover:bg-[#09caf5]/25"
                >
                  <Link2 size={11} />
                  <span>导入全部已连线 ({connectedExportableCount})</span>
                </button>
              )}
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
              {sources.length === 0 ? (
                <div className="flex h-40 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#777]">
                  <Film size={24} className="mb-2 text-[#555]" />
                  <p>当前画布暂无视频节点</p>
                  <p className="mt-1 text-[11px] text-[#5c5c5c]">
                    请先在画布中上传或生成视频节点后再添加片段
                  </p>
                </div>
              ) : (
                sources.map((src) => {
                  const realDur = src.videoUrl
                    ? probedDurations[src.videoUrl]
                    : undefined;
                  const displayDur = realDur ?? src.durationSeconds;
                  return (
                    <div
                      key={src.nodeId}
                      data-video-clip-modal-source={src.nodeId}
                      className={cn(
                        "flex items-center gap-3 rounded-xl border p-2.5 transition-colors",
                        src.exportable
                          ? "border-white/10 bg-[#222] hover:border-white/20"
                          : "border-white/[0.05] bg-[#1c1c1c] opacity-65",
                      )}
                    >
                      <div className="relative flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black">
                        {src.videoUrl ? (
                          <video
                            src={src.videoUrl}
                            poster={src.posterUrl ?? undefined}
                            preload="metadata"
                            muted
                            playsInline
                            className="h-full w-full object-cover"
                          />
                        ) : src.posterUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={src.posterUrl}
                            alt={src.label}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Film size={18} className="text-[#555]" />
                        )}
                        {displayDur !== null && displayDur !== undefined && (
                          <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[10px] tabular-nums text-white">
                            {roundClipSeconds(displayDur)}s
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-white">
                            {src.label}
                          </span>
                          {src.connected && (
                            <span className="shrink-0 rounded bg-[#09caf5]/18 px-1.5 py-0.5 text-[10px] text-[#7ce6ff]">
                              已连线
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#8a8a8a]">
                          {src.assetId ? (
                            <span className="truncate font-mono text-[10px] text-[#8cd9a8]">
                              ID: {src.assetId}
                            </span>
                          ) : (
                            <span className="text-[10px] text-[#df7b84]">
                              缺少 studioAssetId（不可导出）
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!src.exportable}
                        data-video-clip-modal-add-source={src.nodeId}
                        onClick={() => onAddClipFromSource(src)}
                        className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/10 px-2.5 text-xs text-white transition-colors hover:bg-[#09caf5] hover:text-[#102329] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white/10 disabled:hover:text-white"
                      >
                        <Plus size={13} />
                        <span>添加</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right: Video Monitor & Export Result */}
          <section className="col-span-7 flex min-h-0 flex-col bg-[#141414]">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2">
              <div className="flex items-center gap-1 rounded-lg bg-[#1f1f1f] p-0.5">
                <button
                  type="button"
                  onClick={() => setMonitorTab("sequence")}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs transition-colors",
                    monitorTab === "sequence"
                      ? "bg-white/12 text-white"
                      : "text-[#888] hover:text-white",
                  )}
                >
                  时间线监视器
                </button>
                <button
                  type="button"
                  disabled={!exportedAsset}
                  onClick={() => {
                    stopSequencePreview();
                    setMonitorTab("exported");
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs transition-colors disabled:opacity-40",
                    monitorTab === "exported"
                      ? "bg-[#09caf5]/20 text-[#7ce6ff]"
                      : "text-[#888] hover:text-white",
                  )}
                >
                  导出成片 {exportedAsset ? "· 已就绪" : ""}
                </button>
              </div>

              {status.text && (
                <span
                  data-video-clip-modal-status
                  data-status-tone={status.tone}
                  className={cn(
                    "flex items-center gap-1.5 truncate text-xs",
                    status.tone === "diagnostic"
                      ? "text-[#ff8b94]"
                      : status.tone === "positive"
                        ? "text-[#75d7e8]"
                        : "text-[#b8b8b8]",
                  )}
                >
                  {status.tone === "diagnostic" && <AlertCircle size={13} />}
                  {status.tone === "positive" && <Check size={13} />}
                  <span>{status.text}</span>
                </span>
              )}
            </div>

            <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center bg-black p-3">
              {monitorTab === "exported" && exportedAsset ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2">
                  <video
                    key={exportedAsset.canvasUrl}
                    data-video-clip-modal-exported-player
                    src={exportedAsset.canvasUrl}
                    controls
                    playsInline
                    className="max-h-[calc(100%-44px)] w-full rounded-lg bg-black object-contain"
                  />
                  <div className="flex w-full items-center justify-between rounded-lg bg-[#1d1d1d] px-3 py-1.5 text-xs">
                    <div className="min-w-0 truncate">
                      <span className="font-medium text-white">
                        {exportedAsset.name}
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-[#888]">
                        ({exportedAsset.id})
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        data-video-clip-modal-add-to-canvas
                        onClick={onAddExportedToCanvas}
                        className="flex h-7 items-center gap-1 rounded-md bg-[#09caf5]/20 px-2.5 text-xs font-medium text-[#7ce6ff] hover:bg-[#09caf5]/30"
                      >
                        <FolderPlus size={13} />
                        <span>加入画布</span>
                      </button>
                      <a
                        href={exportedAsset.canvasUrl}
                        download={exportedAsset.name}
                        className="flex h-7 items-center gap-1 rounded-md bg-white/10 px-2.5 text-xs text-white hover:bg-white/20"
                      >
                        <Download size={13} />
                        <span>下载影片</span>
                      </a>
                    </div>
                  </div>
                </div>
              ) : activeClip && activeClipUrl ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2">
                  <video
                    ref={videoRef}
                    key={activeClipUrl}
                    src={activeClipUrl}
                    controls
                    playsInline
                    preload="metadata"
                    onTimeUpdate={(e) => {
                      const t = e.currentTarget.currentTime;
                      setMonitorTime(t);
                      if (
                        activeClip.end !== null &&
                        t >= activeClip.end &&
                        !e.currentTarget.paused
                      ) {
                        if (sequencePlaying) {
                          e.currentTarget.pause();
                          advanceSequenceClip(playIndex);
                        } else {
                          e.currentTarget.pause();
                          e.currentTarget.currentTime = activeClip.end;
                        }
                      }
                    }}
                    onEnded={() => {
                      if (sequencePlaying) {
                        advanceSequenceClip(playIndex);
                      }
                    }}
                    className="max-h-[calc(100%-44px)] w-full rounded-lg bg-black object-contain"
                  />
                  <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-[#1d1d1d] px-3 py-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={
                          sequencePlaying
                            ? stopSequencePreview
                            : startSequencePreview
                        }
                        className="flex h-7 items-center gap-1 rounded-md bg-[#09caf5]/20 px-2.5 text-xs text-[#7ce6ff] hover:bg-[#09caf5]/30"
                      >
                        {sequencePlaying ? (
                          <>
                            <Pause size={12} />
                            <span>停止串联预演</span>
                          </>
                        ) : (
                          <>
                            <Play size={12} />
                            <span>串联预演全片</span>
                          </>
                        )}
                      </button>
                      <span className="tabular-nums text-[11px] text-[#9c9c9c]">
                        当前帧 {roundClipSeconds(monitorTime)}s · 片段 #{activeClipIndex + 1}「{activeClip.label}」
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateClip(activeClip.id, {
                            start: roundClipSeconds(monitorTime),
                          })
                        }
                        className="rounded-md bg-white/[0.08] px-2 py-1 text-[11px] text-[#dcdcdc] hover:bg-white/15"
                        title="将当前播放时间设为该片段起点"
                      >
                        [ 设为起点
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const nextEnd = roundClipSeconds(monitorTime);
                          if (nextEnd > activeClip.start) {
                            onUpdateClip(activeClip.id, { end: nextEnd });
                          }
                        }}
                        className="rounded-md bg-white/[0.08] px-2 py-1 text-[11px] text-[#dcdcdc] hover:bg-white/15"
                        title="将当前播放时间设为该片段终点"
                      >
                        设为终点 ]
                      </button>
                      {activeClip.end !== null && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateClip(activeClip.id, { end: null })
                          }
                          className="flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-[11px] text-[#9ec7d1] hover:bg-white/12"
                        >
                          <RotateCcw size={11} />
                          <span>至片尾</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center text-center text-xs text-[#737373]">
                  <Scissors size={32} className="mb-2 text-[#4e4e4e]" />
                  <p>
                    {clips.length === 0
                      ? "从左侧「画布视频素材」点击添加片段，开始编排时间线"
                      : "选中时间线片段以预览视频与精细打点"}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Bottom Area: Multi-Clip Visual Track & Ordered Clip Inspector */}
        <footer className="flex h-[275px] shrink-0 flex-col border-t border-white/10 bg-[#181818] px-4 py-3">
          <div className="mb-2 flex items-center justify-between text-xs">
            <div className="flex items-center gap-3">
              <span className="font-medium text-white">
                时间线轨道 ({clips.length} 段)
              </span>
              <span className="flex items-center gap-1 text-[11px] tabular-nums text-[#969696]">
                <Clock size={12} />
                预计总长 {formatTimelineSeconds(totalEstimatedSeconds)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {activeClipIndex > 0 && (
                <button
                  type="button"
                  onClick={() => onMoveClip(activeClipIndex, -1)}
                  className="flex h-6 items-center gap-1 rounded bg-white/[0.07] px-2 text-[11px] text-[#d0d0d0] hover:bg-white/15"
                >
                  <ArrowLeft size={11} />
                  <span>选中左移</span>
                </button>
              )}
              {activeClipIndex >= 0 && activeClipIndex < clips.length - 1 && (
                <button
                  type="button"
                  onClick={() => onMoveClip(activeClipIndex, 1)}
                  className="flex h-6 items-center gap-1 rounded bg-white/[0.07] px-2 text-[11px] text-[#d0d0d0] hover:bg-white/15"
                >
                  <span>选中右移</span>
                  <ArrowRight size={11} />
                </button>
              )}
              {clips.length > 0 && (
                <button
                  type="button"
                  onClick={onClearClips}
                  className="flex h-6 items-center gap-1 rounded bg-white/[0.05] px-2 text-[11px] text-[#a58588] hover:bg-[#e65d67]/20 hover:text-[#ff9aa2]"
                >
                  <Trash2 size={11} />
                  <span>清空轨道</span>
                </button>
              )}
            </div>
          </div>

          <VideoClipTrackBar
            clips={clips}
            selectedClipId={activeClip?.id ?? null}
            probedDurations={probedDurations}
            sourcesByNodeId={sourcesByNodeId}
            onSelectClip={(id) => onSelectClip(id)}
          />

          <div className="mt-2 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {clips.length === 0 ? (
              <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-white/[0.08] text-xs text-[#6e6e6e]">
                轨道为空 — 请从上方「画布视频素材」添加片段，支持同源多段截取与顺序调整
              </div>
            ) : (
              clips.map((clip, index) => {
                const liveSource = sourcesByNodeId.get(clip.sourceNodeId);
                const mediaUrl = clip.videoUrl || liveSource?.videoUrl || "";
                const maxDur =
                  (mediaUrl ? probedDurations[mediaUrl] : undefined) ??
                  clip.knownDuration ??
                  liveSource?.durationSeconds ??
                  null;
                const resolvedAsset = Boolean(
                  (clip.assetId || liveSource?.assetId || "").trim(),
                );
                return (
                  <VideoClipRowEditor
                    key={clip.id}
                    clip={clip}
                    index={index}
                    totalCount={clips.length}
                    selected={clip.id === (activeClip?.id ?? null)}
                    maxDuration={maxDur}
                    hasValidAsset={resolvedAsset}
                    onSelect={() => onSelectClip(clip.id)}
                    onUpdate={(patch) => onUpdateClip(clip.id, patch)}
                    onMove={(dir) => onMoveClip(index, dir)}
                    onDuplicate={() => onDuplicateClip(index)}
                    onRemove={() => onRemoveClip(index)}
                    showSlider
                  />
                );
              })
            )}
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
