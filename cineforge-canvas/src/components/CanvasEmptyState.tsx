"use client";

import { MousePointerClick } from "lucide-react";
import { useCanvasStore } from "@/store/canvasStore";
import { useUIStore } from "@/store/uiStore";
import { useEffect, useState } from "react";
import {
  importWorkbenchShotsToCanvas,
  listWorkbenchShots,
  openWorkbenchView,
  workbenchProjectId,
} from "@/lib/workbenchApi";
import {
  formatCineForgeCommandStatus,
  projectCineForgeCommandFeedback,
} from "@/lib/cineforgeCommandFeedback";



const quickChips = [
  { id: "story-script", label: "故事脚本生成", badge: "" },
  { id: "character-turnaround", label: "角色三视图", badge: "" },
  { id: "reference-to-video", label: "全能参考生视频", badge: "SD 2.5" },
  { id: "audio-to-video", label: "音频生视频", badge: "SD 2.5" },
];

export function CanvasEmptyState() {
  const project = workbenchProjectId();
  
  // surface joins the catalog — unavailable entries project diagnostic,
  // while the story-script pair is a graph result and stays feedback-free.
  const [status, setStatus] = useState<{ text: string; tone: "neutral" | "positive" | "diagnostic" }>({
    text: "",
    tone: "neutral",
  });
  const [shotCount, setShotCount] = useState<number>(0);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!project) return;
    let disposed = false;
    void listWorkbenchShots(project)
      .then((shots) => {
        if (!disposed) setShotCount(shots.length);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [project]);

  const addCenteredNode = (type: string, data: Record<string, unknown>) => {
    const store = useCanvasStore.getState();
    const vp = store.getActiveCanvas()?.viewport ?? { x: 0, y: 0, zoom: 1 };
    const zoom = vp.zoom || 1;
    const center = {
      x: (window.innerWidth / 2 - vp.x) / zoom,
      y: (window.innerHeight / 2 - vp.y) / zoom,
    };
    store.addNodeAtFlowCenter(type, center, data);
  };

  const handleImportShots = async () => {
    if (!project || importing) return;
    setImporting(true);
    setStatus({ text: "正在导入工作台分镜…", tone: "neutral" });
    try {
      const result = await importWorkbenchShotsToCanvas(project);
      if (result.imported === 0) {
        setStatus({ text: "当前项目暂无可导入分镜", tone: "neutral" });
      } else {
        setStatus({ text: `已导入 ${result.imported}/${result.total} 镜`, tone: "positive" });
      }
    } catch (error) {
      setStatus({ text: (error as Error).message || "导入分镜失败", tone: "diagnostic" });
    } finally {
      setImporting(false);
    }
  };

  if (project) {
    const workbenchChips = [
      {
        id: "import-shots",
        label: importing ? "正在导入分镜…" : "导入工作台分镜",
        badge: shotCount > 0 ? `${shotCount} 镜` : "",
        disabled: importing,
        onClick: () => void handleImportShots(),
      },
      {
        id: "new-image",
        label: "新建图片节点",
        badge: "",
        disabled: false,
        onClick: () => addCenteredNode("image", { imageUrl: null, watermarkUrl: null }),
      },
      {
        id: "new-video",
        label: "新建视频节点",
        badge: "",
        disabled: false,
        onClick: () => addCenteredNode("video", { status: "empty", filename: "新视频", prompt: "", durationSeconds: 5 }),
      },
      {
        id: "open-agent",
        label: "打开创作 Agent",
        badge: "",
        disabled: false,
        onClick: () => openWorkbenchView("agent"),
      },
      {
        id: "open-material",
        label: "从素材库导入",
        badge: "",
        disabled: false,
        onClick: () => useUIStore.getState().setPrimaryPanel("material"),
      },
    ];

    return (
      <div
        data-canvas-empty-state
        className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-9"
      >
        <div className="flex items-center gap-2 rounded-full border border-white/[0.07] bg-[#17181a]/80 px-3.5 py-1.5 text-xs tracking-wide text-[#8b9096] backdrop-blur">
          <MousePointerClick size={16} className="text-[#b1f9f3]/80" />
          <span>双击画布</span>
          <span>自由生成节点</span>
        </div>
        <div className="pointer-events-auto flex max-w-[92vw] flex-wrap items-center justify-center gap-3">
          {workbenchChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              disabled={chip.disabled}
              data-canvas-empty-chip={chip.id}
              onClick={chip.onClick}
              className="flex h-12 items-center gap-2.5 rounded-xl border border-white/[0.08] bg-gradient-to-b from-[#202226]/95 to-[#17181b]/95 px-5 text-[13px] tracking-wide text-[#e6e8ea] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.5),0_8px_20px_rgba(0,0,0,0.35)] backdrop-blur transition-all duration-[140ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 hover:border-white/[0.2] hover:text-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.11),0_1px_2px_rgba(0,0,0,0.5),0_12px_26px_rgba(0,0,0,0.5)] active:translate-y-px active:scale-[0.975] active:bg-[#141517] active:shadow-[inset_0_1px_3px_rgba(0,0,0,0.55)] active:duration-[50ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b1f9f3]/50 disabled:opacity-60 disabled:hover:translate-y-0 disabled:active:translate-y-0 disabled:active:scale-100"
            >
              <span>{chip.label}</span>
              {chip.badge && (
                <span className="rounded-md border border-[#b1f9f3]/20 bg-[#b1f9f3]/[0.08] px-1.5 py-0.5 text-[10px] leading-none text-[#b1f9f3]">
                  {chip.badge}
                </span>
              )}
            </button>
          ))}
        </div>
        {status.text && (
          <p
            data-canvas-empty-status
            data-status-tone={status.tone}
            className={`pointer-events-auto text-xs leading-4 ${
              status.tone === "diagnostic"
                ? "text-[#ff9c8e]"
                : status.tone === "positive"
                  ? "text-[#8fe8b4]"
                  : "text-[#75d7e8]"
            }`}
          >
            {status.text}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      data-canvas-empty-state
      className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-9"
    >
      <div className="flex items-center gap-2 rounded-full border border-white/[0.07] bg-[#17181a]/80 px-3.5 py-1.5 text-xs tracking-wide text-[#8b9096] backdrop-blur">
        <MousePointerClick size={16} className="text-[#b1f9f3]/80" />
        <span>双击画布</span>
        <span>自由生成节点</span>
      </div>
      <div className="pointer-events-auto flex max-w-[92vw] flex-wrap items-center justify-center gap-3">
        {quickChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            data-canvas-empty-chip={chip.id}
            onClick={() => {
              
              // 预填剧本的 text 节点 + script-v2（脚本生成器）节点。
              if (chip.id === "story-script") {
                useCanvasStore.getState().createStoryScriptPair();
                return;
              }
              setStatus(
                formatCineForgeCommandStatus(
                  projectCineForgeCommandFeedback("rejected"),
                  "本地原型：快速生成入口未接入",
                ),
              );
            }}
            className="flex h-12 items-center gap-2.5 rounded-xl border border-white/[0.08] bg-gradient-to-b from-[#202226]/95 to-[#17181b]/95 px-5 text-[13px] tracking-wide text-[#e6e8ea] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.5),0_8px_20px_rgba(0,0,0,0.35)] backdrop-blur transition-all duration-[140ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 hover:border-white/[0.2] hover:text-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.11),0_1px_2px_rgba(0,0,0,0.5),0_12px_26px_rgba(0,0,0,0.5)] active:translate-y-px active:scale-[0.975] active:bg-[#141517] active:shadow-[inset_0_1px_3px_rgba(0,0,0,0.55)] active:duration-[50ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b1f9f3]/50"
          >
            <span>{chip.label}</span>
            {chip.badge && (
              <span className="rounded-md border border-[#b1f9f3]/20 bg-[#b1f9f3]/[0.08] px-1.5 py-0.5 text-[10px] leading-none text-[#b1f9f3]">
                {chip.badge}
              </span>
            )}
          </button>
        ))}
      </div>
      {status && (
        <p
          data-canvas-empty-status
          data-status-tone={status.tone}
          className={`pointer-events-auto text-xs leading-4 ${
            status.tone === "diagnostic"
              ? "text-[#ff9c8e]"
              : status.tone === "positive"
                ? "text-[#8fe8b4]"
                : "text-[#75d7e8]"
          }`}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}
