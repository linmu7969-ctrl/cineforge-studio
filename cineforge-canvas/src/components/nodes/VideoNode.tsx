"use client";

import Image from "next/image";
import { memo, useEffect, useRef, useState } from "react";
import {
  acceptCineForgeOperation,
  type CineForgeOperationHandle,
} from "@/lib/cineforgeOperationHandoff";
import { createPortal } from "react-dom";
import { AlertTriangle, Camera, CaptionsOff, LoaderCircle, Play, ScanLine, Upload, Volume2, VolumeX } from "lucide-react";
import {
  Handle,
  Position,
  useInternalNode,
  useReactFlow,
  useViewport,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  FirstFrameIcon,
  FirstLastFrameIcon,
  LongVideoIcon,
} from "@/components/nodes/AttemptChipIcons";
import { cn } from "@/lib/utils";
import {
  useCanvasStore,
  type AudioSplitMetadata,
  type AudioSplitMode,
  type DepthMotionCaptureMetadata,
  type DepthMotionCaptureResolution,
  type DirectorAnimationExportMetadata,
  type LongVideoProcessInput,
  type PictureEditAction,
  type PictureEditMark,
  type PictureEditMetadata,
  type SmartMattingMetadata,
  type SubtitleEraseMetadata,
  type SubtitleEraseMode,
  type SubtitleEraseRegion,
  type VideoFrameCaptureKind,
  type VideoContinuationMetadata,
} from "@/store/canvasStore";
import { SegmentReshootPanel } from "@/components/SegmentReshootPanel";
import { DepthMotionCapturePanel } from "@/components/DepthMotionCapturePanel";
import { SmartMattingPanel } from "@/components/SmartMattingPanel";
import { PictureEditPanel } from "@/components/PictureEditPanel";
import { SubtitleErasePanel } from "@/components/SubtitleErasePanel";
import { VideoContinuationSelector } from "@/components/VideoContinuationSelector";
import { VideoGenerationPanel } from "@/components/VideoGenerationPanel";
import { useUIStore } from "@/store/uiStore";
import { assetData, cancelBrowserImageTask, resumeBrowserImageDownload, resumeWorkbenchJobs, runMediaEdit, updateWorkbenchNode, uploadWorkbenchAsset, useBrowserImageTask, workbenchProjectId } from "@/lib/workbenchApi";
import { VideoProcessingToolbar } from "@/components/VideoProcessingToolbar";

export interface VideoNodeData extends Record<string, unknown> {
  attempt?: string | null;
  filename?: string;
  model?: string;
  status?: "empty" | "failed" | "ready" | "pending";
  durationSeconds?: number;
  resolution?: string;
  posterUrl?: string;
  videoUrl?: string;
  prompt?: string;
  continuation?: VideoContinuationMetadata;
  subtitleErase?: SubtitleEraseMetadata;
  audioSplit?: AudioSplitMetadata;
  depthMotionCapture?: DepthMotionCaptureMetadata;
  pictureEdit?: PictureEditMetadata;
  smartMatting?: SmartMattingMetadata;
  directorAnimationExport?: DirectorAnimationExportMetadata;
}

export type VideoNodeType = Node<VideoNodeData, "video">;

function VideoNodeComponent({ id, data, selected }: NodeProps<VideoNodeType>) {
  const workbenchProject = workbenchProjectId();
  const {
    filename = "分镜视频-#9",
    model = "vip专属模型-会员",
    status = "failed",
    posterUrl,
    videoUrl,
    durationSeconds: rawDurationSeconds = 30,
    resolution = "1280 × 720",
    prompt,
    continuation,
    subtitleErase,
    audioSplit,
    depthMotionCapture,
    pictureEdit,
    smartMatting,
    directorAnimationExport,
  } = data;
  const durationSeconds = getRuntimeDuration(rawDurationSeconds);
  const { zoom } = useViewport();
  const internalNode = useInternalNode(id);
  const { setCenter } = useReactFlow();
  const activeCanvasId = useCanvasStore((state) => state.activeCanvasId);
  const flowTaskId = typeof data.studioWebVideoTaskId === "string" ? data.studioWebVideoTaskId : null;
  const flowTask = useBrowserImageTask(workbenchProject, activeCanvasId, id, flowTaskId, "video");
  const [flowAction, setFlowAction] = useState<{ id: string; pending: boolean; error?: string } | null>(null);
  const activeFlowAction = flowAction?.id === flowTaskId ? flowAction : null;
  const flowStage = flowTask?.stage;
  const flowError = typeof data.studioWebVideoError === "string" ? data.studioWebVideoError : null;
  const flowTaskLabel = flowStage === "submitted"
    ? flowTask?.error ? "Flow 回填暂停" : "已提交给 Flow，完成后自动回填"
    : flowStage === "claimed" ? flowTask?.error ? "请核对 Flow 任务" : "Aside 正在提交到 Flow"
      : flowStage === "waiting" ? "等待 Aside 接单" : "正在读取 Flow 任务状态";
  const runFlowAction = async (action: "cancel" | "resume") => {
    if (!workbenchProject || !flowTaskId || activeFlowAction?.pending) return;
    setFlowAction({ id: flowTaskId, pending: true });
    try {
      if (action === "cancel") await cancelBrowserImageTask(workbenchProject, flowTaskId);
      else await resumeBrowserImageDownload(workbenchProject, flowTaskId);
      setFlowAction(null);
    } catch (error) {
      setFlowAction({ id: flowTaskId, pending: false, error: (error as Error).message });
    }
  };
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const videoUploadRef = useRef<HTMLInputElement>(null);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadVideoError, setUploadVideoError] = useState<string | null>(null);

  const handleUploadVideo = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file || !workbenchProject || uploadingVideo) return;
    const canvasId = activeCanvasId;
    setUploadingVideo(true);
    setUploadVideoError(null);
    try {
      const asset = await uploadWorkbenchAsset(workbenchProject, file, file.name);
      updateWorkbenchNode(canvasId, id, assetData(asset));
    } catch (error) {
      setUploadVideoError((error as Error).message || "上传视频失败");
    } finally {
      setUploadingVideo(false);
    }
  };
  const addDerivedNode = useCanvasStore((state) => state.addDerivedNode);
  const addNodeAtPosition = useCanvasStore((state) => state.addNodeAtPosition);
  const addEdge = useCanvasStore((state) => state.addEdge);
  const createVideoContinuation = useCanvasStore((state) => state.createVideoContinuation);
  const createSubtitleErase = useCanvasStore((state) => state.createSubtitleErase);
  const createAudioSplit = useCanvasStore((state) => state.createAudioSplit);
  const createDepthMotionCapture = useCanvasStore(
    (state) => state.createDepthMotionCapture,
  );
  const createVideoFrameCapture = useCanvasStore(
    (state) => state.createVideoFrameCapture,
  );
  const createLongVideoProcess = useCanvasStore(
    (state) => state.createLongVideoProcess,
  );
  const createSmartMatting = useCanvasStore(
    (state) => state.createSmartMatting,
  );
  const createPictureEdit = useCanvasStore(
    (state) => state.createPictureEdit,
  );
  const clearVideoContinuation = useCanvasStore((state) => state.clearVideoContinuation);
  const selectedNodeCount = useCanvasStore((state) => state.selectedNodeIds.length);
  const showSingleNodeEditor = selected && selectedNodeCount <= 1;
  
  // 后建议不复现），attempt 自组件态迁移至节点数据。
  const attempt = (data.attempt as string | null | undefined) ?? null;
  const setAttempt = (label: string | null) => {
    updateNodeData(id, { attempt: label, ...(workbenchProject ? { studioFlowVideoMode: null, studioWebVideoError: null } : {}) });
  };
  
  const [effectApplied, setEffectApplied] = useState(false);
  const [activeTool, setActiveTool] = useState<
    | "generator"
    | "reshoot"
    | "continue"
    | "subtitle-smart"
    | "subtitle-region"
    | "matting"
    | "picture-edit"
    | "depth-motion"
  >("generator");
  const [enhanced, setEnhanced] = useState(false);
  const [audioSplittingMode, setAudioSplittingMode] =
    useState<AudioSplitMode | null>(null);
  const [depthMotionResolution, setDepthMotionResolution] =
    useState<DepthMotionCaptureResolution>("720P");
  const [depthMotionSubmitting, setDepthMotionSubmitting] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [actualDuration, setActualDuration] = useState<number | null>(null);
  const [frameFeedback, setFrameFeedback] = useState<string | null>(null);
  const [pictureEditFeedback, setPictureEditFeedback] = useState<string | null>(
    null,
  );
  const [depthMotionFeedback, setDepthMotionFeedback] = useState<string | null>(
    null,
  );
  const [mattingSubmitting, setMattingSubmitting] = useState(false);
  const [pictureEditMode, setPictureEditMode] =
    useState<PictureEditAction | null>(null);
  const [pictureEditSubmitting, setPictureEditSubmitting] = useState(false);
  const audioSplitOpRef = useRef<CineForgeOperationHandle | null>(null);
  const frameFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pictureEditFeedbackTimerRef =
    useRef<ReturnType<typeof setTimeout> | null>(null);
  const depthMotionFeedbackTimerRef =
    useRef<ReturnType<typeof setTimeout> | null>(null);
  const mattingOpRef = useRef<CineForgeOperationHandle | null>(null);
  const pictureEditOpRef = useRef<CineForgeOperationHandle | null>(null);
  const depthMotionOpRef = useRef<CineForgeOperationHandle | null>(null);
  const subtitleMode: SubtitleEraseMode | null =
    activeTool === "subtitle-smart"
      ? "smart"
      : activeTool === "subtitle-region"
        ? "region"
        : null;

  useEffect(() => {
    return () => {
      
      // a canvas switch (React Flow remount) cancels pending simulated tasks
      // (declared disposition, contract §5.7).
      for (const handle of [
        audioSplitOpRef.current,
        mattingOpRef.current,
        pictureEditOpRef.current,
        depthMotionOpRef.current,
      ]) {
        handle?.cancel();
      }
      if (frameFeedbackTimerRef.current) {
        clearTimeout(frameFeedbackTimerRef.current);
      }
      if (pictureEditFeedbackTimerRef.current) {
        clearTimeout(pictureEditFeedbackTimerRef.current);
      }
      if (depthMotionFeedbackTimerRef.current) {
        clearTimeout(depthMotionFeedbackTimerRef.current);
      }
    };
  }, []);

  const createBreakdown = () => {
    addDerivedNode(id, "shot-breakdown", {
      title: `逐帧拉片 · ${filename}`,
      
      // LOCAL_PREVIEW with a frozen source identity (§9.2).
      status: "local-preview",
      sourceRef: {
        mediaId: posterUrl ?? filename,
        mediaRevision: typeof data.mediaRevision === "number" ? data.mediaRevision : 1,
      },
      sourceName: filename,
      sourceDuration: durationSeconds,
      sourcePosterUrl: posterUrl ?? "/images/scene-coffee-4.png",
      dimensions: ["storyboard", "motion", "music"],
    });
  };

  const confirmContinuation = (startSeconds: number, endSeconds: number) => {
    setActiveTool("generator");
    createVideoContinuation(id, startSeconds, endSeconds);
  };

  const confirmSubtitleErase = (
    mode: SubtitleEraseMode,
    regions: SubtitleEraseRegion[],
  ) => {
    setActiveTool("generator");
    createSubtitleErase(id, mode, regions);
  };

  const selectSubtitleMode = (mode: SubtitleEraseMode) => {
    setActiveTool(mode === "smart" ? "subtitle-smart" : "subtitle-region");
    if (mode !== "region" || !internalNode) return;
    const position = internalNode.internals.positionAbsolute;
    const width = internalNode.measured.width ?? internalNode.width ?? 512;
    const height = internalNode.measured.height ?? internalNode.height ?? 288;
    void setCenter(position.x + width / 2, position.y + height / 2, {
      zoom: Math.max(zoom, 1),
      duration: 220,
    });
  };

  const startAudioSplit = (mode: AudioSplitMode) => {
    if (audioSplittingMode || audioSplitOpRef.current) return;
    if (workbenchProject) {
      if (mode !== "av" || typeof data.studioAssetId !== "string") {
        setFrameFeedback(mode !== "av" ? "人声或背景音分离需要专用模型" : "请先上传源视频");
        return;
      }
      const canvasId = useCanvasStore.getState().activeCanvasId;
      const assetId = data.studioAssetId;
      setAudioSplittingMode(mode);
      void Promise.all([runMediaEdit({ operation: "extract-audio", assetId }),
        runMediaEdit({ operation: "mute-video", assetId })]).then(assets => {
        if (useCanvasStore.getState().activeCanvasId === canvasId) {
          for (const [index, asset] of assets.entries()) addDerivedNode(id, asset.kind, assetData(asset), { offset: { x: 120, y: index * 220 } });
        }
        setFrameFeedback("音频与无声视频已保存");
      }).catch(error => setFrameFeedback(error.message)).finally(() => setAudioSplittingMode(null));
      return;
    }
    setAudioSplittingMode(mode);
    const canvasId = useCanvasStore.getState().activeCanvasId;
    audioSplitOpRef.current = acceptCineForgeOperation({
      kind: "audio-split",
      canvasId,
      nodeId: id,
      delayMs: 600,
      isOwnerCurrent: () =>
        useCanvasStore
          .getState()
          .canvases.some((c) => c.nodes.some((n) => n.id === id)),
      task: () => {
        audioSplitOpRef.current = null;
        createAudioSplit(id, mode);
        setAudioSplittingMode(null);
      },
    });
  };

  const openDepthMotionCapture = () => {
    if (depthMotionSubmitting) return;
    if (durationSeconds > 15) {
      setDepthMotionFeedback("视频时长超过处理上限，暂不支持深度动作捕捉");
      if (depthMotionFeedbackTimerRef.current) {
        clearTimeout(depthMotionFeedbackTimerRef.current);
      }
      depthMotionFeedbackTimerRef.current = setTimeout(() => {
        depthMotionFeedbackTimerRef.current = null;
        setDepthMotionFeedback(null);
      }, 1800);
      return;
    }
    setDepthMotionFeedback(null);
    setDepthMotionResolution("720P");
    setActiveTool("depth-motion");
  };

  const submitDepthMotionCapture = () => {
    if (depthMotionSubmitting || depthMotionOpRef.current) return;
    setDepthMotionSubmitting(true);
    const canvasId = useCanvasStore.getState().activeCanvasId;
    depthMotionOpRef.current = acceptCineForgeOperation({
      kind: "depth-motion",
      canvasId,
      nodeId: id,
      delayMs: 520,
      isOwnerCurrent: () =>
        useCanvasStore
          .getState()
          .canvases.some((c) => c.nodes.some((n) => n.id === id)),
      task: () => {
        depthMotionOpRef.current = null;
        createDepthMotionCapture(id, depthMotionResolution, durationSeconds);
        setDepthMotionSubmitting(false);
        setActiveTool("generator");
      },
    });
  };

  const captureFrame = (kind: VideoFrameCaptureKind) => {
    if (workbenchProject) {
      if (typeof data.studioAssetId !== "string") {
        setFrameFeedback("请先上传源视频");
        return;
      }
      if (kind === "last" && !actualDuration) {
        setFrameFeedback("视频时长仍在读取");
        return;
      }
      const canvasId = useCanvasStore.getState().activeCanvasId;
      const at = kind === "last" ? Math.max(0, actualDuration! - 0.08) : kind === "first" ? 0 : Math.min(currentTime, Math.max(0, (actualDuration ?? currentTime + .08) - .08));
      setFrameFeedback("正在截取画面…");
      void runMediaEdit({ operation: "frame", assetId: data.studioAssetId, at }).then(asset => {
        if (useCanvasStore.getState().activeCanvasId === canvasId) addDerivedNode(id, "image", assetData(asset));
        setFrameFeedback("已截取画面并保存到素材库");
      }).catch(error => setFrameFeedback(error.message));
      return;
    }
    const resultId = createVideoFrameCapture(id, kind, currentTime);
    if (!resultId) {
      if (kind === "last") {
        setFrameFeedback("视频尚未加载完成，暂时无法截取尾帧");
      }
      return;
    }
    const nameByKind: Record<VideoFrameCaptureKind, string> = {
      first: "首帧",
      last: "尾帧",
      current: "截图",
    };
    setFrameFeedback(`${nameByKind[kind]}已截取，并添加到画布`);
    if (frameFeedbackTimerRef.current) {
      clearTimeout(frameFeedbackTimerRef.current);
    }
    frameFeedbackTimerRef.current = setTimeout(() => {
      frameFeedbackTimerRef.current = null;
      setFrameFeedback(null);
    }, 1400);
  };

  const showPictureEditFeedback = (message: string) => {
    setPictureEditFeedback(message);
    if (pictureEditFeedbackTimerRef.current) {
      clearTimeout(pictureEditFeedbackTimerRef.current);
    }
    pictureEditFeedbackTimerRef.current = setTimeout(() => {
      pictureEditFeedbackTimerRef.current = null;
      setPictureEditFeedback(null);
    }, 1800);
  };

  const selectPictureEdit = (action: PictureEditAction) => {
    if (durationSeconds > 15) {
      showPictureEditFeedback("视频大于15秒，暂不支持该功能");
      return;
    }
    if (durationSeconds < 2.5) {
      showPictureEditFeedback(
        `源视频时长需在 3~15 秒之间（当前 ${durationSeconds} 秒）`,
      );
      return;
    }
    setPictureEditMode(action);
    setActiveTool("picture-edit");
  };

  const openSmartMatting = () => {
    if (mattingSubmitting) return;
    setActiveTool("matting");
  };

  const submitSmartMatting = () => {
    if (mattingSubmitting || mattingOpRef.current) return;
    setMattingSubmitting(true);
    const canvasId = useCanvasStore.getState().activeCanvasId;
    mattingOpRef.current = acceptCineForgeOperation({
      kind: "smart-matting",
      canvasId,
      nodeId: id,
      delayMs: 480,
      isOwnerCurrent: () =>
        useCanvasStore
          .getState()
          .canvases.some((c) => c.nodes.some((n) => n.id === id)),
      task: () => {
        mattingOpRef.current = null;
        createSmartMatting(id);
        setMattingSubmitting(false);
        setActiveTool("generator");
      },
    });
  };

  const submitPictureEdit = (marks: PictureEditMark[]) => {
    if (pictureEditSubmitting || pictureEditOpRef.current || !pictureEditMode) {
      return;
    }
    setPictureEditSubmitting(true);
    const canvasId = useCanvasStore.getState().activeCanvasId;
    pictureEditOpRef.current = acceptCineForgeOperation({
      kind: "picture-edit",
      canvasId,
      nodeId: id,
      delayMs: 520,
      isOwnerCurrent: () =>
        useCanvasStore
          .getState()
          .canvases.some((c) => c.nodes.some((n) => n.id === id)),
      task: () => {
        pictureEditOpRef.current = null;
        createPictureEdit(id, pictureEditMode, marks);
        setPictureEditSubmitting(false);
        setPictureEditMode(null);
        setActiveTool("generator");
      },
    });
  };

  return (
    <div
      className={cn(
        "group relative flex h-full w-full flex-col overflow-visible rounded-[3px] border bg-[#242424]",
        selected ? "border-[#09caf5] shadow-[0_0_0_2px_rgba(9,202,245,0.22)]" : "border-white/[0.07]",
      )}
    >
      {workbenchProject && (
        <input
          ref={videoUploadRef}
          type="file"
          accept="video/mp4,video/webm"
          hidden
          onChange={(event) => {
            void handleUploadVideo(event.target.files);
            event.target.value = "";
          }}
        />
      )}
      {showSingleNodeEditor &&
        status === "ready" &&
        (!workbenchProject || Boolean(videoUrl)) &&
        !subtitleMode &&
        activeTool !== "picture-edit" && (
        <VideoProcessingToolbar
          activeTool={
            activeTool === "reshoot" || activeTool === "continue"
              ? activeTool
              : "generator"
          }
          enhanced={enhanced}
          posterUrl={posterUrl}
          onSelectTool={setActiveTool}
          onToggleEnhanced={() => setEnhanced((value) => !value)}
          onCreateBreakdown={createBreakdown}
          onSelectSubtitleMode={selectSubtitleMode}
          onAudioSplit={startAudioSplit}
          onPictureEdit={selectPictureEdit}
          onSmartMatting={openSmartMatting}
          onDepthMotionCapture={openDepthMotionCapture}
          onCaptureFrame={captureFrame}
          audioSplittingMode={audioSplittingMode}
          workbench={Boolean(workbenchProject)}
          videoUrl={videoUrl}
          filename={filename}
          onReplaceVideo={() => videoUploadRef.current?.click()}
          onOpenToolbox={() => useUIStore.getState().setPrimaryPanel("toolbox")}
        />
      )}
      <Handle type="target" position={Position.Left} id="target" style={{ width: 20, height: 20 }} />
      <Handle type="source" position={Position.Right} id="source" style={{ width: 20, height: 20 }} />

      <div className="pointer-events-none absolute -top-8 left-0 flex w-full items-center gap-2 text-xs text-[#858585]">
        <Play size={13} />
        <span className="min-w-0 flex-1 truncate">{filename}</span>
        <span>{resolution}</span>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[2px] bg-[#202020]">
        {flowTaskId && workbenchProject ? (
          <div className="flex w-full max-w-sm flex-col items-center gap-2 px-4 text-center text-sm text-[#ddd]">
            <div role="status" className="flex flex-col items-center gap-2">
              {flowTask?.error ? <AlertTriangle size={18} className="text-[#f2bb82]" aria-hidden="true" />
                : <LoaderCircle size={18} className="animate-spin text-[#95dbe6] motion-reduce:animate-none" aria-hidden="true" />}
              <span>{flowTaskLabel}</span>
              {flowTask?.error && <p className="break-words text-xs text-[#ffa99d]">{flowTask.error}</p>}
              {activeFlowAction?.error && <p className="break-words text-xs text-[#ffa99d]">{activeFlowAction.error}</p>}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {flowTask?.sourceUrl && <a className="nodrag rounded-md bg-white/10 px-2.5 py-1.5 text-xs hover:bg-white/20" href={flowTask.sourceUrl} target="_blank" rel="noopener noreferrer">打开 Flow 原任务</a>}
              {flowStage === "waiting" && <button className="nodrag rounded-md bg-white/10 px-2.5 py-1.5 text-xs hover:bg-white/20 disabled:opacity-50" type="button"
                disabled={activeFlowAction?.pending} onClick={() => void runFlowAction("cancel")}>{activeFlowAction?.pending ? "正在撤回…" : "撤回"}</button>}
              {flowStage === "submitted" && flowTask?.error && <button className="nodrag rounded-md bg-[#a7e7f2] px-2.5 py-1.5 text-xs font-medium text-[#202020] disabled:opacity-50" type="button"
                disabled={activeFlowAction?.pending} onClick={() => void runFlowAction("resume")}>{activeFlowAction?.pending ? "正在恢复…" : "重试回填"}</button>}
            </div>
          </div>
        ) : data.studioSubmission && workbenchProject ? (
          <div role="status" className="flex flex-col items-center gap-2 px-3 text-center text-sm text-[#ccc]">
            <span>{data.studioState === "queued" ? "等待模型接收" : data.studioState === "reconnect" ? "本地服务连接中断" : "模型正在生成"}</span>
            {typeof data.studioError === "string" && <span className="text-xs text-[#ffa99d]">{data.studioError}</span>}
            {data.studioState === "reconnect" && <button type="button" className="nodrag rounded bg-[#333] px-3 py-1"
              onClick={() => resumeWorkbenchJobs(workbenchProject)}>核对视频任务</button>}
          </div>
        ) : status === "failed" ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <AlertTriangle size={27} strokeWidth={1.4} className="text-[#e65d67]" />
            <span className="text-xs text-[#e65d67]">生成失败</span>
            <span className="px-2 text-xs text-[#bbb]">{typeof data.studioError === "string" ? data.studioError : model}</span>
          </div>
        ) : status === "ready" ? (
          videoUrl ? (
            <div
              data-director-animation-export-node={directorAnimationExport ? true : undefined}
              data-director-animation-export-id={
                directorAnimationExport?.exportId
              }
              data-director-animation-export-source-id={
                directorAnimationExport?.sourceNodeId
              }
              data-director-animation-export-edge-id={
                directorAnimationExport?.edgeId
              }
              data-director-animation-export-mime={
                directorAnimationExport?.mimeType
              }
              data-director-animation-export-bytes={
                directorAnimationExport?.sizeBytes
              }
              data-director-animation-export-duration={
                directorAnimationExport?.durationSeconds
              }
              className="h-full w-full bg-black"
            >
              <video
                data-director-animation-export={directorAnimationExport ? true : undefined}
                src={videoUrl}
                poster={posterUrl}
                controls
                preload="metadata"
                onLoadedMetadata={event => setActualDuration(event.currentTarget.duration)}
                onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)}
                playsInline
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                className="nodrag nopan h-full w-full bg-black object-contain"
              />
            </div>
          ) : workbenchProject ? (
            <div data-video-continuation-empty className="flex flex-col items-center gap-2.5 px-4 text-center">
              <button
                type="button"
                aria-label="上传视频"
                disabled={uploadingVideo}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  videoUploadRef.current?.click();
                }}
                className="nodrag nopan flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-[#262626] px-4 text-xs text-[#ededed] transition-colors hover:bg-white/[0.12] disabled:opacity-60"
              >
                <Upload size={14} />
                <span>{uploadingVideo ? "上传中…" : "上传本地视频"}</span>
              </button>
              <span className="text-xs text-[#8b8b8b]">添加提示词和参考素材，或上传 MP4 / WebM</span>
              {uploadVideoError && <span className="text-[11px] text-[#ff9c8e]">{uploadVideoError}</span>}
            </div>
          ) : (
            <>
              <Image src={posterUrl ?? "/images/scene-coffee-4.png"} alt={filename} fill sizes="700px" className={cn("object-cover", enhanced && "contrast-110 saturate-110")} unoptimized />
              <span className="absolute inset-0 bg-black/10" />
              
              <button type="button" aria-label="播放视频" data-inert="true" title="播放功能暂不可用，请使用分镜板预览" className="relative flex size-14 cursor-default items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm"><Play size={22} fill="currentColor" className="ml-1" /></button>
              {frameFeedback && (
                <span
                  data-video-frame-feedback
                  className="absolute left-1/2 top-3 z-20 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-[11px] text-white shadow-lg backdrop-blur-md"
                >
                  {frameFeedback}
                </span>
              )}
              {pictureEditFeedback && (
                <span
                  data-video-picture-edit-feedback
                  className="absolute left-1/2 top-3 z-20 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-[11px] text-white shadow-lg backdrop-blur-md"
                >
                  {pictureEditFeedback}
                </span>
              )}
              {depthMotionFeedback && (
                <span
                  data-video-depth-motion-feedback
                  className="absolute left-1/2 top-3 z-20 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-[11px] text-white shadow-lg backdrop-blur-md"
                >
                  {depthMotionFeedback}
                </span>
              )}
              <div
                className="absolute bottom-0 left-0 right-0 z-10 flex items-center gap-2 bg-gradient-to-b from-transparent via-black/25 to-black/55 px-3 pb-2.5 pt-8 text-[11px] text-white"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
              >
                <Play size={12} fill="currentColor" />
                <span>{formatVideoTime(currentTime)}</span>
                <input
                  data-video-playhead
                  aria-label="视频播放进度"
                  type="range"
                  min={0}
                  max={durationSeconds}
                  step={0.05}
                  value={currentTime}
                  onChange={(event) => setCurrentTime(Number(event.target.value))}
                  className="h-1 min-w-0 flex-1 cursor-pointer accent-white"
                />
                <span>00:{String(durationSeconds).padStart(2, "0")}</span>
                <Volume2 size={13} />
                <PlayerFrameCaptureMenu onCapture={captureFrame} />
              </div>
            </>
          )
        ) : status === "empty" ? (
          workbenchProject && !continuation ? (
            <div data-video-continuation-empty className="flex flex-col items-center gap-2.5 px-4 text-center">
              <button
                type="button"
                aria-label="上传视频"
                disabled={uploadingVideo}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  videoUploadRef.current?.click();
                }}
                className="nodrag nopan flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-[#262626] px-4 text-xs text-[#ededed] transition-colors hover:bg-white/[0.12] disabled:opacity-60"
              >
                <Upload size={14} />
                <span>{uploadingVideo ? "上传中…" : "上传本地视频"}</span>
              </button>
              <span className="text-xs text-[#999]">添加提示词和参考素材</span>
              {uploadVideoError && <span className="text-[11px] text-[#ff9c8e]">{uploadVideoError}</span>}
            </div>
          ) : (
            <div data-video-continuation-empty className="flex flex-col items-center gap-2 text-center">
              <span className="flex size-14 items-center justify-center rounded-full bg-white/[0.05] text-[#777]">
                <Play size={22} fill="currentColor" className="ml-1" />
              </span>
              <span className="text-xs text-[#999]">{workbenchProject && !continuation ? "添加提示词和参考素材" : "等待续写内容"}</span>
            </div>
          )
        ) : depthMotionCapture ? (
          <div
            data-depth-motion-output
            data-depth-motion-source-id={depthMotionCapture.sourceNodeId}
            data-depth-motion-edge-id={depthMotionCapture.edgeId}
            data-depth-motion-resolution-value={depthMotionCapture.resolution}
            data-depth-motion-duration={depthMotionCapture.durationSeconds}
            data-depth-motion-model={depthMotionCapture.model}
            data-depth-motion-request-mode={depthMotionCapture.requestMode}
            className="flex flex-col items-center gap-2 px-6 text-center"
          >
            <span className="flex size-12 items-center justify-center rounded-full bg-white/[0.05] text-[#858585]">
              <ScanLine size={23} strokeWidth={1.5} />
            </span>
            <span className="text-xs text-[#a0a0a0]">深度动作捕捉参考</span>
            <span className="text-[10px] text-[#626262]">
              {depthMotionCapture.resolution} · 等待媒体资源
            </span>
          </div>
        ) : pictureEdit ? (
          <div
            data-picture-edit-output
            data-picture-edit-mode={pictureEdit.mode}
            data-picture-edit-source-id={pictureEdit.sourceNodeId}
            data-picture-edit-edge-id={pictureEdit.edgeId}
            data-picture-edit-model={pictureEdit.model}
            data-picture-edit-request-mode={pictureEdit.requestMode}
            data-picture-edit-mark-count={pictureEdit.marks.length}
            className="flex flex-col items-center gap-2 px-6 text-center"
          >
            <span className="flex size-12 items-center justify-center rounded-full bg-white/[0.05] text-[#858585]">
              <ScanLine size={23} strokeWidth={1.5} />
            </span>
            <span className="text-xs text-[#a0a0a0]">
              {pictureEdit.mode === "subjectRemove"
                ? "主体消除结果"
                : pictureEdit.mode === "subjectModify"
                  ? "主体修改结果"
                  : "主体替换结果"}
            </span>
            <span className="text-[10px] text-[#626262]">
              主体编辑 · 等待媒体资源
            </span>
          </div>
        ) : smartMatting ? (
          <div
            data-smart-matting-output
            data-smart-matting-source-id={smartMatting.sourceNodeId}
            data-smart-matting-edge-id={smartMatting.edgeId}
            data-smart-matting-provider={smartMatting.provider}
            data-smart-matting-model={smartMatting.model}
            data-smart-matting-format={smartMatting.format}
            data-smart-matting-width={smartMatting.width}
            data-smart-matting-height={smartMatting.height}
            data-smart-matting-duration={smartMatting.duration}
            className="flex flex-col items-center gap-2 px-6 text-center"
          >
            <span className="flex size-12 items-center justify-center rounded-full bg-white/[0.05] text-[#858585]">
              <ScanLine size={23} strokeWidth={1.5} />
            </span>
            <span className="text-xs text-[#a0a0a0]">智能抠像结果</span>
            <span className="text-[10px] text-[#626262]">
              智能抠像 · 等待媒体资源
            </span>
          </div>
        ) : audioSplit ? (
          <div
            data-audio-split-output
            data-audio-split-mode={audioSplit.mode}
            data-audio-split-output-kind={audioSplit.outputKind}
            data-audio-split-source-id={audioSplit.sourceNodeId}
            data-audio-split-edge-id={audioSplit.edgeId}
            className="flex flex-col items-center gap-2 px-6 text-center"
          >
            <span className="flex size-12 items-center justify-center rounded-full bg-white/[0.05] text-[#858585]">
              <VolumeX size={23} strokeWidth={1.5} />
            </span>
            <span className="text-xs text-[#a0a0a0]">无声视频结果</span>
            <span className="text-[10px] text-[#626262]">
              音视频分离 · 等待媒体资源
            </span>
          </div>
        ) : (
          <div
            data-subtitle-erase-target
            data-subtitle-erase-target-mode={subtitleErase?.mode}
            data-subtitle-erase-request-mode={subtitleErase?.requestMode}
            data-subtitle-erase-model={subtitleErase?.model}
            className="flex flex-col items-center gap-2 px-6 text-center"
          >
            <CaptionsOff size={28} strokeWidth={1.4} className="text-[#777]" />
            <span
              data-subtitle-erase-pending-copy
              className="text-xs leading-5 text-[#777]"
            >
              {subtitleErase?.mode === "region"
                ? "框选区域生成去字幕视频"
                : "点击生成自动去除字幕"}
            </span>
          </div>
        )}
      </div>

      
      {showSingleNodeEditor && activeTool === "generator" && status !== "pending" && !flowTaskId && (
        <div data-video-attempts className="flex shrink-0 flex-col gap-1 border-t border-white/[0.07] p-2">
          <span className="text-xs text-[#8a8a8a]">尝试：</span>
          
          {[
            { label: "5分钟超长视频", Icon: LongVideoIcon },
            { label: "首尾帧生成视频", Icon: FirstLastFrameIcon },
            { label: "首帧生成视频", Icon: FirstFrameIcon },
          ].filter(item => !workbenchProject || item.label !== "5分钟超长视频").map(({ label, Icon }) => (
            <button
              key={label}
              type="button"
              data-video-attempt={label}
              aria-pressed={attempt === label}
              /* */
              onClick={() => {
                if (workbenchProject) {
                  setAttempt(attempt === label ? null : label);
                  return;
                }
                
                // attempt（单条历史记录）；其余芯片走节点数据更新。
                if (label === "首帧生成视频") {
                  useCanvasStore.getState().createFirstFrameReference(id);
                } else if (label === "首尾帧生成视频") {
                  useCanvasStore.getState().createFirstLastFrameReference(id);
                } else {
                  setAttempt(label);
                }
              }}
              className={cn(
                /* */
                "flex h-9 w-fit items-center gap-2 rounded-lg bg-white/[0.05] px-3 text-[13px] transition-colors hover:bg-[var(--canvas-controls-hover)]",
                attempt === label
                  ? "bg-white/[0.1] text-[#f7f7f7]"
                  : "text-[#f7f7f7]",
              )}
            >
              <Icon className="shrink-0 opacity-80" />
              {label}
            </button>
          ))}
        </div>
      )}

      {workbenchProject && flowError && !flowTaskId && !showSingleNodeEditor && (
        <p role="status" className="border-t border-white/10 px-2 py-1.5 text-xs text-[#ff9c8e]">{flowError}</p>
      )}
      {showSingleNodeEditor && activeTool === "generator" && status !== "pending" && !flowTaskId && (
        <VideoGenerationPanel
          ownerNodeId={id}
          zoom={zoom}
          attempt={attempt}
          onAttemptChange={setAttempt}
          effectApplied={effectApplied}
          onEffectApplied={() => setEffectApplied(true)}
          onSelectEffect={(name) => {
            /* */
            const state = useCanvasStore.getState();
            const source = state.getActiveCanvas()?.nodes.find((n) => n.id === id);
            if (!source) return;
            addNodeAtPosition(
              "image",
              { x: source.position.x - 240, y: source.position.y + 300 },
              { filename: `素材 - 特效 - ${name}` },
            );
            const materialId = useCanvasStore.getState().getActiveCanvas()?.nodes.at(-1)?.id;
            if (!materialId) return;
            addEdge({ id: `e-${materialId}-${id}`, source: materialId, target: id, sourceHandle: "source", targetHandle: "target", type: "default" });
          }}
          onDestroyFirstFrame={workbenchProject ? undefined : () => {
            /* */
            useCanvasStore.getState().destroyFirstFrameReference(id);
          }}
          initialPrompt={prompt}
          initialDuration={durationSeconds}
          continuation={continuation}
          onCreateLongVideoProcess={(input: LongVideoProcessInput) =>
            createLongVideoProcess(id, input)
          }
          onClearContinuation={
            continuation ? () => clearVideoContinuation(id) : undefined
          }
        />
      )}
      {workbenchProject && frameFeedback && <div role="status" className="absolute left-2 top-2 z-30 rounded bg-black/80 px-2 py-1 text-xs">{frameFeedback}</div>}
      {showSingleNodeEditor && activeTool === "reshoot" && (
        <SegmentReshootPanel zoom={zoom} />
      )}
      {showSingleNodeEditor && status === "ready" && activeTool === "continue" && (
        <VideoContinuationSelector
          zoom={zoom}
          durationSeconds={durationSeconds}
          onCancel={() => setActiveTool("generator")}
          onConfirm={confirmContinuation}
        />
      )}
      {showSingleNodeEditor && status === "ready" && subtitleMode && (
        <SubtitleErasePanel
          zoom={zoom}
          mode={subtitleMode}
          onCancel={() => setActiveTool("generator")}
          onConfirm={confirmSubtitleErase}
        />
      )}
      {showSingleNodeEditor && status === "ready" && activeTool === "matting" && (
        <SmartMattingPanel
          nodeWidth={
            internalNode?.measured.width ?? internalNode?.width ?? 512
          }
          submitting={mattingSubmitting}
          onCancel={() => setActiveTool("generator")}
          onGenerate={submitSmartMatting}
        />
      )}
      {showSingleNodeEditor &&
        status === "ready" &&
        activeTool === "picture-edit" &&
        pictureEditMode && (
          <PictureEditPanel
            zoom={zoom}
            mode={pictureEditMode}
            currentTime={currentTime}
            submitting={pictureEditSubmitting}
            onCancel={() => {
              if (pictureEditSubmitting) return;
              setPictureEditMode(null);
              setActiveTool("generator");
            }}
            onConfirm={submitPictureEdit}
          />
        )}
      {showSingleNodeEditor &&
        status === "ready" &&
        activeTool === "depth-motion" && (
          <DepthMotionCapturePanel
            nodeWidth={
              internalNode?.measured.width ?? internalNode?.width ?? 512
            }
            sourceLabel={filename}
            durationSeconds={durationSeconds}
            sourceResolution={resolution}
            resolution={depthMotionResolution}
            submitting={depthMotionSubmitting}
            onResolutionChange={setDepthMotionResolution}
            onCancel={() => {
              if (depthMotionSubmitting) return;
              setActiveTool("generator");
            }}
            onConfirm={submitDepthMotionCapture}
          />
        )}
    </div>
  );
}

export const VideoNode = memo(VideoNodeComponent);

function PlayerFrameCaptureMenu({
  onCapture,
}: {
  onCapture: (kind: VideoFrameCaptureKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ right: number; bottom: number } | null>(null);
  const items: Array<{ kind: VideoFrameCaptureKind; label: string }> = [
    { kind: "first", label: "截取首帧" },
    { kind: "last", label: "截取尾帧" },
    { kind: "current", label: "截取当前帧" },
  ];

  
  // react-flow pane 层——菜单项被 pane 遮挡无法点击（真实产品缺陷）。
  // 改为 Portal + fixed 定位对齐相机按钮，逃出节点 stacking context。
  const syncMenuPos = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setMenuPos({ right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.top });
  };

  return (
    <div
      ref={triggerRef}
      className="relative shrink-0"
      onMouseEnter={() => {
        syncMenuPos();
        setOpen(true);
      }}
      onMouseLeave={(event) => {
        // 菜单经 Portal 挂在 body 下，指针移入菜单时 wrapper 的
        // mouseleave relatedTarget 落在菜单内——保持开启。
        const next = event.relatedTarget as Element | null;
        if (next && menuRef.current?.contains(next)) return;
        setOpen(false);
      }}
    >
      <button
        data-video-player-camera
        type="button"
        aria-label="截取当前帧"
        onClick={() => onCapture("current")}
        className="flex size-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-black/50"
      >
        <Camera size={16} />
      </button>
      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          data-video-player-frame-menu
          data-state="open"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          style={{ position: "fixed", right: menuPos.right, bottom: menuPos.bottom, zIndex: 80 }}
        >
          <div className="flex flex-col gap-1 overflow-hidden rounded-xl border border-white/10 bg-[rgba(26,26,26,0.95)] p-1 shadow-[0_4px_10px_rgba(0,0,0,0.25),0_2px_4px_rgba(0,0,0,0.1)] backdrop-blur-lg">
            {items.map((item) => (
              <button
                key={item.kind}
                data-video-player-frame-kind={item.kind}
                type="button"
                onClick={() => onCapture(item.kind)}
                className="flex h-8 w-full items-center whitespace-nowrap rounded-lg px-2 text-left text-[13px] text-white/90 transition-colors hover:bg-white/10"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function formatVideoTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function getRuntimeDuration(value: number) {
  if (
    typeof window === "undefined" ||
    process.env.NODE_ENV === "production"
  ) {
    return value;
  }
  const override = Number(
    new URLSearchParams(window.location.search).get("duration"),
  );
  return Number.isFinite(override) && override > 0 ? override : value;
}
