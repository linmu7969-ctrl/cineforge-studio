"use client";

import { memo, useRef, useState } from "react";
import { AudioLines, Play, Upload } from "lucide-react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { cn } from "@/lib/utils";
import {
  useCanvasStore,
  type AudioSplitMetadata,
  type AudioSplitMode,
} from "@/store/canvasStore";
import {
  assetData,
  updateWorkbenchNode,
  uploadWorkbenchAsset,
  workbenchProjectId,
} from "@/lib/workbenchApi";

export interface AudioNodeData extends Record<string, unknown> {
  filename?: string;
  duration?: string;
  audioSplit?: AudioSplitMetadata;
}

export type AudioNodeType = Node<AudioNodeData, "audio">;

function AudioNodeComponent({ id, data, selected }: NodeProps<AudioNodeType>) {
  const project = workbenchProjectId();
  const activeCanvasId = useCanvasStore((state) => state.activeCanvasId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const filename = data.filename ?? "新音频";
  const duration = data.duration ?? "00:00";
  const audioSplit = data.audioSplit;
  const resultLabelByMode: Record<AudioSplitMode, string> = {
    av: "独立音轨",
    vocals: "人声",
    background: "背景音",
  };

  const handleUploadAudio = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file || !project || uploading) return;
    const canvasId = activeCanvasId;
    setUploading(true);
    setUploadError(null);
    try {
      const asset = await uploadWorkbenchAsset(project, file, file.name);
      updateWorkbenchNode(canvasId, id, assetData(asset));
    } catch (error) {
      setUploadError((error as Error).message || "上传音频失败");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      {...(audioSplit
        ? {
            "data-audio-split-output": true,
            "data-audio-split-mode": audioSplit.mode,
            "data-audio-split-output-kind": audioSplit.outputKind,
            "data-audio-split-source-id": audioSplit.sourceNodeId,
            "data-audio-split-edge-id": audioSplit.edgeId,
          }
        : {})}
      className={cn(
        "group relative flex h-full w-full flex-col overflow-visible rounded-xl border bg-[#242424] p-3",
        selected ? "border-[#09caf5] shadow-[0_0_0_2px_rgba(9,202,245,0.22)]" : "border-white/10",
      )}
    >
      <Handle type="target" position={Position.Left} id="target" style={{ width: 20, height: 20 }} />
      <Handle type="source" position={Position.Right} id="source" style={{ width: 20, height: 20 }} />

      {project && (
        <input
          ref={inputRef}
          type="file"
          accept="audio/wav,audio/mpeg,audio/mp4,audio/ogg"
          hidden
          onChange={(event) => {
            void handleUploadAudio(event.target.files);
            event.target.value = "";
          }}
        />
      )}

      <div className="pointer-events-none absolute -top-8 left-0 flex items-center gap-2 text-sm text-[#858585]">
        <AudioLines size={14} />
        <span>{filename}</span>
      </div>

      <div className="flex items-center gap-2 text-sm font-medium text-[#ededed]">
        <AudioLines size={16} />
        {audioSplit ? `${resultLabelByMode[audioSplit.mode]}结果` : "音频"}
      </div>
      {typeof data.audioUrl === "string" ? (
        <audio src={data.audioUrl} controls preload="metadata" className="nodrag nopan mt-3 w-full"
          onClick={event => event.stopPropagation()} />
      ) : project ? (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-[#1d1d1d] px-3 py-2.5">
          <button
            type="button"
            aria-label="上传音频"
            disabled={uploading}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              inputRef.current?.click();
            }}
            className="nodrag nopan flex h-8 items-center gap-2 rounded-lg bg-white/10 px-3 text-xs text-[#ededed] transition-colors hover:bg-white/15 disabled:opacity-60"
          >
            <Upload size={13} />
            <span>{uploading ? "上传中…" : "上传本地音频"}</span>
          </button>
          <span className="text-[10px] text-[#8b8b8b]">MP3 / WAV</span>
        </div>
      ) : <div className="mt-3 flex items-center gap-3 rounded-lg bg-[#1d1d1d] px-3 py-2.5">
        
        <button type="button" aria-label="播放音频" data-inert="true"
          title="音频播放本地离线版暂未启用"
          className="flex size-8 shrink-0 cursor-default items-center justify-center rounded-full bg-white/70 text-[#202020]">
          <Play size={13} fill="currentColor" className="ml-0.5" />
        </button>
        <div className="flex h-7 flex-1 items-center gap-1 overflow-hidden">
          {Array.from({ length: 28 }, (_, index) => (
            <span
              key={index}
              className="w-1 shrink-0 rounded-full bg-[#6e747d]"
              style={{ height: `${8 + ((index * 13) % 18)}px` }}
            />
          ))}
        </div>
        <span className="text-[10px] tabular-nums text-[#8b8b8b]">{duration}</span>
      </div>}
      <p className={cn("mt-2 truncate text-[10px]", uploadError ? "text-[#ff9c8e]" : "text-[#666]")}>
        {uploadError ? uploadError : audioSplit ? `来自 ${audioSplit.sourceLabel}` : project ? "点击上传音频后即可直接试听" : "本地音频节点预览"}
      </p>
    </div>
  );
}

export const AudioNode = memo(AudioNodeComponent);
