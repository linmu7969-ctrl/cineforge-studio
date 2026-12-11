"use client";

import { useEffect, useState } from "react";
import {
  CircleHelp,
  Hand,
  History,
  Keyboard,
  MousePointer2,
  Plus,
  Shapes,
  SlidersHorizontal,
  Smile,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { type PrimaryPanel, useUIStore } from "@/store/uiStore";
import { AddNodePanel } from "./AddNodePanel";
import { MaterialLibraryPanel } from "./MaterialLibraryPanel";
import { LibraryShowcasePanel } from "./LibraryShowcasePanel";
import { ToolboxPanel } from "./ToolboxPanel";
import { CharacterLibraryPanel } from "./CharacterLibraryPanel";
import { HistoryPanel } from "./HistoryPanel";
import { WorkbenchHistory } from "./WorkbenchHistory";
import { WorkbenchMediaTools } from "./WorkbenchMediaTools";
import { assetData, openWorkbenchView, workbenchProjectId } from "@/lib/workbenchApi";

interface ToolButtonProps {
  label: string;
  active?: boolean;
  className?: string;
  onClick: () => void;
  children: React.ReactNode;
}

interface LeftSidebarProps {
  onAddNode: (type: string, data?: Record<string, unknown>) => void;
}



//   add-node「添加节点」/ tool-mode「移动」/ open-asset「素材库」/
//   character-library「**角色造型室**」/ history「生成历史」/
//   keyboard「快捷键」/ contact「教程」，**外加**一枚药丸外的 agent-entry。
// ★ 「打开工具箱」**不在这一簇里** ⟹ 它在**素材库面板内**（第 3 枚），

const STUDIO_NEW_DOT_KEY = "cineforge:character-library-new-dot-dismissed";


// 32×32 的幽灵按钮** `relative flex items-center justify-center rounded-lg
// transition-colors h-8 w-8 hover:bg-canvas-controls-hover cursor-pointer`，


// 8px，又把整簇往左顶开 19.5px。
function ToolButton({ label, active, className, onClick, children }: ToolButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#d4d4d4] transition-colors hover:bg-white/10",
        active && "bg-white/10 text-white",
        className,
      )}
    >
      {children}
    </button>
  );
}

function MoveMenu({ onSelect }: { onSelect: (tool: "select" | "pan") => void }) {
  const canvasTool = useUIStore((state) => state.canvasTool);

  return (
    <div data-cineforge-overlay="primary:move" className="fixed bottom-[68px] left-1/2 z-[61] w-40 -translate-x-[126px] rounded-xl border border-white/10 bg-[#262626] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.45)] max-sm:bottom-[108px]">
      <button onClick={() => onSelect("select")} className="flex h-9 w-full items-center gap-3 rounded-lg px-3 text-sm text-[#ededed] hover:bg-white/[0.07]">
        <MousePointer2 size={16} />
        <span className="flex-1 text-left">移动</span>
        <span className="text-xs text-[#777]">V</span>
        {canvasTool === "select" && <span className="h-1.5 w-1.5 rounded-full bg-[#09caf5]" />}
      </button>
      <button onClick={() => onSelect("pan")} className="flex h-9 w-full items-center gap-3 rounded-lg px-3 text-sm text-[#ededed] hover:bg-white/[0.07]">
        <Hand size={16} />
        <span className="flex-1 text-left">抓手工具</span>
        <span className="text-xs text-[#777]">H</span>
        {canvasTool === "pan" && <span className="h-1.5 w-1.5 rounded-full bg-[#09caf5]" />}
      </button>
    </div>
  );
}

function TutorialMenu() {
  
  // 却带着 `hover:bg-white/[0.07]` 的悬停反馈 —— 看着能点，点了什么也不发生。
  
  //
  
  
  // 已采样的形态。所以取「保留外观与可点性, 但不再用悬停反馈骗人」:
  // 去掉 hover 底色、cursor 改默认、加 title 说明为什么没反应。
  // 文案与几何一律不动。
  const inert =
    "h-9 w-full cursor-default rounded-lg px-3 text-left text-sm text-[#6f6f6f]";
  return (
    <div data-cineforge-overlay="primary:tutorial" className="fixed bottom-[73px] left-[calc(50%+92px)] z-[61] w-[104px] rounded-xl border border-[#363636] bg-[#262626] p-1 shadow-[0_16px_40px_rgba(0,0,0,0.45)] max-sm:bottom-[109px] max-sm:left-auto max-sm:right-3">
      {[
        ["使用教程", "使用教程本地离线版暂未启用"],
        ["联系客服", "联系客服本地离线版暂未启用"],
        ["联系销售", "联系销售本地离线版暂未启用"],
        ["关注公众号", "关注公众号本地离线版暂未启用"],
      ].map(([label, why]) => (
        <button
          key={label}
          type="button"
          title={why}
          data-inert="true"
          className={inert}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function LeftSidebar({ onAddNode }: LeftSidebarProps) {
  const inWorkbench = Boolean(workbenchProjectId());
  const {
    toggleShortcutsPanel,
    toggleAddNodePanel,
    isAddNodePanelOpen,
    isShortcutsPanelOpen,
    isAssetPanelOpen,
    toggleAgent,
    isAgentOpen,
    canvasTool,
    setCanvasTool,
    activePrimaryPanel,
    togglePrimaryPanel,
    setPrimaryPanel,
  } = useUIStore();

  const togglePanel = (panel: PrimaryPanel) => togglePrimaryPanel(panel);

  const toggleAddPanel = () => {
    toggleAddNodePanel();
  };

  const toggleShortcuts = () => {
    toggleShortcutsPanel();
  };

  const selectTool = (tool: "select" | "pan") => {
    setCanvasTool(tool);
    setPrimaryPanel(null);
  };

  
  
  // 点击入口后记录已读并隐藏红点提示。
  const [studioNewDotDismissed, setStudioNewDotDismissed] = useState(false);
  useEffect(() => {
    try {
      setStudioNewDotDismissed(
        window.localStorage.getItem(STUDIO_NEW_DOT_KEY) === "1",
      );
    } catch {
      setStudioNewDotDismissed(false);
    }
  }, []);
  const dismissStudioNewDot = () => {
    setStudioNewDotDismissed(true);
    try {
      window.localStorage.setItem(STUDIO_NEW_DOT_KEY, "1");
    } catch {
      /* */
    }
  };

  return (
    <>
      <div
        className={cn(
          "fixed bottom-3 left-1/2 z-[60] flex h-[49px] -translate-x-1/2 items-center gap-2 rounded-xl border border-[#363636] bg-[#262626] p-2 shadow-[0_8px_30px_rgba(0,0,0,0.4)] max-sm:bottom-[52px]",
          isAssetPanelOpen &&
            "sm:left-[max(calc(50%+120px),704px)]",
        )}
      >
        <ToolButton label="添加节点" active={isAddNodePanelOpen} onClick={toggleAddPanel}>
          <Plus size={20} />
        </ToolButton>
        <ToolButton label={canvasTool === "pan" ? "抓手工具" : "移动"} active={activePrimaryPanel === "move"} onClick={() => togglePanel("move")}>
          {canvasTool === "pan" ? <Hand size={20} /> : <MousePointer2 size={20} />}
        </ToolButton>
        <ToolButton label="素材库" active={activePrimaryPanel === "material"} onClick={() => togglePanel("material")}>
          <Shapes size={20} />
        </ToolButton>
        {inWorkbench && <ToolButton label="全部功能" active={activePrimaryPanel === "toolbox"} onClick={() => togglePanel("toolbox")}>
          <SlidersHorizontal size={20} />
        </ToolButton>}
        {!inWorkbench && (
          <ToolButton
            label="角色造型室"
            active={activePrimaryPanel === "character"}
            onClick={() => {
              dismissStudioNewDot();
              togglePanel("character");
            }}
          >
            <Smile size={20} />
            {!studioNewDotDismissed && (
              <span
                aria-hidden="true"
                data-studio-new-dot
                className="pointer-events-none absolute rounded-full"
                style={{ width: 8, height: 8, right: -1, top: -1, backgroundColor: "#09caf5" }}
              />
            )}
          </ToolButton>
        )}
        
        <ToolButton label="生成历史" active={activePrimaryPanel === "history"} onClick={() => togglePanel("history")}>
          <History size={20} />
        </ToolButton>
        
        <ToolButton
          label="快捷键"
          className="ml-[9px]"
          active={isShortcutsPanelOpen}
          onClick={toggleShortcuts}
        >
          <Keyboard size={20} />
        </ToolButton>
        
        {!inWorkbench && (
          <ToolButton label="教程" active={activePrimaryPanel === "tutorial"} onClick={() => togglePanel("tutorial")}>
            <CircleHelp size={20} />
          </ToolButton>
        )}

        
        {!isAgentOpen ? (
          <button
            type="button"
            aria-label="TV Director"
            data-guide-target="agent-entry"
            data-tv-director-trigger
            onClick={() => inWorkbench ? openWorkbenchView("agent") : toggleAgent()}
            className="absolute left-full ml-[6px] top-1/2 flex h-12 w-12 min-w-12 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-[#363636] bg-[#262626] px-[9px] transition-colors hover:bg-[#383838]"
          >
            <span
              aria-hidden="true"
              data-testid="canvas-agent-orb-entry"
              className="relative z-[2] size-7 shrink-0"
            >
              {/* ★★ 渐变与光晕走 **inline style**，不用 Tailwind 任意值。
                  理由（2026-10-21 实测，4317 上）：
                  ★★ **dev server 的 Tailwind 扫描是冻结的** —— 4317 那个
                  `next dev` 进程从 **2026-10-07** 起就没重扫过（磁盘上的
                  CSS chunk 还是 10/07 的）⟹ ★★ **任何新加的 Tailwind 类
                  在 4317 上都不生效**，而 prod 构建照常生成 ⟹ 同一个组件
                  在 dev 上「没颜色」、在 prod 上「有颜色」。
                  ★ 实测：`bg-[radial-gradient(circle_at_36%_28%,#d8fffb_0%,…)]`
                  与 `bg-radial from-[#d8fffb] …` **dev CSS 里一条都没有**
                  （连标准类 `bg-radial` 都没有）⟹ 球在 dev 上 computed
                  backgroundColor = rgba(0,0,0,0)，截图里那颗球是**空的**。
                  ★ 同族：`top-[23.5px]` 这种**带小数**的任意值在 dev 也被丢。
                  ⟹ ★★ 结论：★ **inline style 对这个扫描器免疫**，
                  ★ 且仓库里已有先例（frameos 画布的渐变就是 inline 的）。
                  ★ 所以本批**一个新增 Tailwind 类都不引入** ⟹
                  ★ dev 与 prod 渲染**完全一致**。 */}
              <span
                className="block size-7 rounded-full"
                style={{
                  backgroundImage:
                    "radial-gradient(circle at 36% 28%, #d8fffb 0%, "
                    + "#a4fff3 12%, #00e5ff 38%, #0a7ef0 72%, #0646c9 100%)",
                  boxShadow: "0 0 10px rgba(0, 229, 255, 0.55)",
                }}
              />
            </span>
            
            <span className="block w-0 overflow-hidden whitespace-nowrap text-sm font-medium opacity-0">
              TV Director
            </span>          </button>
        ) : null}
      </div>

      {isAddNodePanelOpen && <AddNodePanel onAddNode={onAddNode} />}
      {activePrimaryPanel === "move" && <MoveMenu onSelect={selectTool} />}
      {activePrimaryPanel === "toolbox" && (inWorkbench
        ? <WorkbenchMediaTools onClose={() => setPrimaryPanel(null)} onAddNode={onAddNode} />
        : <ToolboxPanel onClose={() => setPrimaryPanel(null)} />)}
      {activePrimaryPanel === "material" && (
        <MaterialLibraryPanel onOpenLibrary={setPrimaryPanel} onClose={() => setPrimaryPanel(null)}
          onAddAsset={inWorkbench ? asset => onAddNode(asset.kind, assetData(asset)) : undefined} />
      )}
      {activePrimaryPanel === "style-library" && (
        <LibraryShowcasePanel variant="style" onClose={() => setPrimaryPanel(null)} />
      )}
      {activePrimaryPanel === "effects-library" && (
        <LibraryShowcasePanel variant="effects" onClose={() => setPrimaryPanel(null)} />
      )}
      {!inWorkbench && activePrimaryPanel === "character" && (
        <CharacterLibraryPanel
          onAddNode={onAddNode}
          onClose={() => setPrimaryPanel(null)}
        />
      )}
      {activePrimaryPanel === "history" && (inWorkbench
        ? <WorkbenchHistory onClose={() => setPrimaryPanel(null)} onAddNode={onAddNode} />
        : <HistoryPanel onClose={() => setPrimaryPanel(null)} />)}
      {!inWorkbench && activePrimaryPanel === "tutorial" && <TutorialMenu />}
    </>
  );
}
