"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Globe2, Link2 } from "lucide-react";
import { AgentFaceGlyph, BoltGlyph, MemberShopGlyph, ShareNodesGlyph } from "@/components/ChromeIcons";
import { ChevronDownGlyph } from "@/components/ChromeIcons";
import { LayoutPanelGlyph, WorkflowGlyph } from "@/components/ChromeIcons";
import { CanvasTabDropdown } from "./CanvasTabDropdown";
import { StudioSiteNav } from "./StudioSiteNav";
import { useUIStore } from "@/store/uiStore";
import { useCanvasStore } from "@/store/canvasStore";
import {
  formatCineForgeCommandStatus,
  projectCineForgeCommandFeedback,
} from "@/lib/cineforgeCommandFeedback";
import { cn } from "@/lib/utils";
import { openWorkbenchView, workbenchOrigin, workbenchProjectId } from "@/lib/workbenchApi";

function SharePanel() {
  
  // honest local disclosure, projected as diagnostic; no remote success copy.
  const [status, setStatus] = useState<{ text: string; tone: "neutral" | "positive" | "diagnostic" }>({
    text: "",
    tone: "neutral",
  });
  const origin = workbenchOrigin();
  const project = workbenchProjectId();

  const copyLocalLink = async () => {
    if (!origin || !project) return;
    const url = new URL(origin);
    url.search = new URLSearchParams({ workspace: 'cineforge', project }).toString();
    try {
      await navigator.clipboard.writeText(url.href);
      setStatus({ text: "已复制本机项目链接", tone: "positive" });
    } catch {
      setStatus({ text: url.href, tone: "neutral" });
    }
  };

  return (
    <div data-cineforge-overlay="share" className="pointer-events-auto absolute right-[164px] top-10 min-h-[166px] w-[360px] overflow-hidden rounded-2xl border border-white/10 bg-[#262626] p-2 shadow-[0_18px_50px_rgba(0,0,0,0.48)]">
      <h2 className="px-2 py-1 text-sm font-medium text-[#f2f2f2]">发布与分享</h2>
      {!project && <button
        type="button"
        data-share-action="publish"
        onClick={() =>
          setStatus(
            formatCineForgeCommandStatus(
              projectCineForgeCommandFeedback("rejected"),
              "本地原型：发布服务未连接",
            ),
          )
        }
        className="flex min-h-[62px] w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-white/[0.06]"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#343434] text-[#f7f7f7]">
          <Globe2 size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-[#f7f7f7]">导出与分享</span>
          <span className="mt-0.5 block text-xs text-[#8c8c8c]">发布你的作品和创作过程，让更多创作者看到。</span>
        </span>
        <ChevronRight size={16} className="text-[#737373]" />
      </button>}
      <button
        type="button"
        data-share-action="link"
        onClick={() => origin && project ? void copyLocalLink() : setStatus({ text: "请从工作台打开项目", tone: "diagnostic" })}
        className="flex min-h-[62px] w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-white/[0.06]"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#343434] text-[#f7f7f7]">
          <Link2 size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-[#f7f7f7]">分享链接</span>
          <span className="mt-0.5 block text-xs text-[#8c8c8c]">{project ? "在本机工作台打开同一项目。" : "复制项目链接。"}</span>
        </span>
        <ChevronRight size={16} className="text-[#737373]" />
      </button>
      {status && (
        <p
          data-share-status
          data-status-tone={status.tone}
          className={`px-3 pb-1 text-[10px] leading-4 ${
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

export function TopNavBar() {
  const inWorkbench = Boolean(workbenchProjectId());
  
  const { projectName, setProjectName } = useCanvasStore();
  const {
    editorMode,
    setEditorMode,
    isSharePanelOpen,
    toggleSharePanel,
    isAgentOpen,
    toggleAgent,
    isAssetPanelOpen,
  } = useUIStore();

  return (
    <nav className={cn("pointer-events-none fixed left-4 right-4 top-4 z-[70] flex h-8 items-center justify-between text-[#f7f7f7]", isAgentOpen && "sm:right-[356px]")}>
      <div className="pointer-events-auto flex h-8 items-center gap-1">
        
        {!inWorkbench && <StudioSiteNav />}
        <ProjectMenu />
        <input
          data-workspace-name
          value={projectName}
          onChange={(event) => setProjectName(event.target.value)}
          aria-label="工作区名称"
          className="h-[21px] min-w-[30px] max-w-[100px] cursor-text truncate rounded border border-white/[0.12] bg-transparent px-1 text-[13px] text-[#ededed] outline-none hover:border-white/[0.25] focus:border-white/[0.3]"
        />
        {!isAssetPanelOpen && (
          <div className="rounded-lg bg-[#262626] shadow-[0_4px_16px_rgba(0,0,0,0.25)]">
            <CanvasTabDropdown />
          </div>
        )}
        <div className={cn(
          "hidden h-8 items-center rounded-lg bg-[#262626] p-0.5 shadow-[0_4px_16px_rgba(0,0,0,0.25)] sm:flex",
          isAssetPanelOpen && "ml-[204px]",
        )}>
          <button
            title="工作流"
            aria-label="工作流" /* */
            aria-pressed={editorMode === "workbench"}
            onClick={() => setEditorMode("workbench")}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-md text-[#8c8c8c] transition-colors",
              editorMode === "workbench" && "bg-[#404040] text-white",
            )}
          >
            <WorkflowGlyph className="size-[14px] text-current" />
          </button>
          <button
            title="故事板"
            aria-label="故事板"
            aria-pressed={editorMode === "storyboard"}
            onClick={() => setEditorMode("storyboard")}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-md text-[#8c8c8c] transition-colors",
              editorMode === "storyboard" && "bg-[#404040] text-white",
            )}
          >
            <LayoutPanelGlyph className="size-[14px] text-current" />
          </button>
        </div>
      </div>

      <div data-cineforge-topnav-actions className="pointer-events-auto hidden h-8 items-center gap-2 sm:flex">
        <button
          aria-label="发布与分享"
          aria-expanded={isSharePanelOpen}
          onClick={toggleSharePanel}
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-lg bg-[#262626] hover:bg-[#333]",
            isSharePanelOpen && "bg-[#3b3b3b]",
          )}
        >
          <ShareNodesGlyph className="size-[15px] text-current" />
        </button>
        
        {!inWorkbench && <button
          type="button"
          aria-label="开通会员 限时 45 折"
          
          // 一个会员付费入口的样子, 点下去什么都不发生。**付费动作按纪律绝不接线**,
          // 所以这里不加 onClick, 改成去掉悬停反馈 + cursor 默认 + title 说明。
          
          // 那个已采样的形态与顺序不动。
          title="开通会员为付费操作，本地离线版暂不提供"
          data-inert="true"
          className="flex h-8 cursor-default items-center gap-1.5 rounded-lg bg-[#262626] px-3 text-xs"
        >
          
          <MemberShopGlyph className="size-4 text-[#4de1f4]" />
          <span className="hidden text-[#f5c451] md:inline">开通会员</span>
          <span className="rounded bg-[#f5c451]/15 px-1 py-0.5 text-[10px] text-[#f5c451]">限时 45 折</span>
        </button>}
        {!inWorkbench && <button
          type="button"
          aria-label="积分余额"
          
          // 还带 `hover:bg-[#333]` 的 <button> —— 悬停会亮, 像能点。
          // 保留 <button> 标签(避免动已采样的顶栏结构与门禁选择器), 但去掉悬停
          // 反馈与 pointer 手型, 并在 title 里说明它为什么不会有反应。
          title="积分余额（读数，无可点操作）"
          data-inert="true"
          className="flex h-8 cursor-default items-center gap-1.5 rounded-lg bg-[#262626] px-3 text-xs"
        >
          <BoltGlyph className="size-4 text-current" />
          <span>100</span>
        </button>}
        {!isAgentOpen && (
          <button
            aria-expanded={isAgentOpen}
            onClick={() => inWorkbench ? openWorkbenchView("agent") : toggleAgent()}
            className="flex h-8 items-center gap-2 rounded-lg bg-[#262626] px-3 text-sm hover:bg-[#333]"
          >
            <AgentFaceGlyph className="h-[14px] w-[18px] text-current" />
            <span>Agent</span>
          </button>
        )}
      </div>

      {isSharePanelOpen && <SharePanel />}
    </nav>
  );
}



function ProjectMenu() {
  const inWorkbench = Boolean(workbenchProjectId());
  const [open, setOpen] = useState(false);
  
  // explicit disposition tone; prototype-unavailable items project
  // diagnostic while the navigating item presents no feedback.
  const [status, setStatus] = useState<{ text: string; tone: "neutral" | "positive" | "diagnostic" }>({
    text: "",
    tone: "neutral",
  });
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement>(null);
  const items = inWorkbench ? ["全部项目", "创建新项目"] : ["回到主页", "全部项目", "创建新项目", "删除项目"];

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
        setStatus({ text: "", tone: "neutral" });
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [open]);

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        data-project-menu-trigger
        aria-label="项目菜单"
        aria-expanded={open}
        title="项目菜单"
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 w-5 items-center justify-center rounded-lg text-[#8c8c8c] hover:text-white"
      >
        
        <ChevronDownGlyph />
      </button>
      {open && (
        <div
          data-project-menu
          className="absolute left-0 top-9 w-[200px] rounded-xl border border-white/[0.08] bg-[#262626] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.5)]"
        >
          {items.map((item, index) => (
            <div key={item}>
              {(index === 2) && <div className="my-1 h-px bg-white/[0.08]" />}
              <button
                type="button"
                data-project-menu-item={item}
                onClick={() => {
                  if (inWorkbench) {
                    openWorkbenchView(item === "创建新项目" ? "new-project" : "projects");
                    setOpen(false);
                    return;
                  }
                  
                  if (item === "全部项目") {
                    setOpen(false);
                    router.push("/project");
                    return;
                  }
                  setStatus(
                    formatCineForgeCommandStatus(
                      projectCineForgeCommandFeedback("rejected"),
                      `本地原型：${item}未接入`,
                    ),
                  );
                }}
                className="flex h-11 w-full items-center rounded-lg px-2.5 text-left text-xs text-[#e8e8e8] hover:bg-white/[0.07]"
              >
                {item}
              </button>
            </div>
          ))}
          {status && (
            <p
              data-project-menu-status
              data-status-tone={status.tone}
              className={`px-2.5 pb-1 pt-1 text-[10px] leading-4 ${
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
      )}
    </div>
  );
}
