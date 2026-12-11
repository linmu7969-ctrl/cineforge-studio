"use client";

import { Fragment, useState } from "react";
import {
  ArrowDownToLine,
  Clapperboard,
  HelpCircle,
  Image as ImageIcon,
  Proportions,
  UserRoundPlus,
  Layers,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/directorStore";
import { DirectorAiImportModal } from "@/components/director/DirectorAiImportModal";


// NOTES §8 + 截图 18）——3D 导演台最左窄图标栏（约 46px）。

// 场景 / 添加角色 / 添加机位 / 全景图 / 选择画幅比例 / AI 识图导入 +

// 添加机位为直接动作（无面板采样），其余面板未采样（SOURCE_UNCERTAIN）



// 自适应（默认激活）/
// 21:9/16:9/4:3/1:1/3:4/9:16 七卡单选（44-director-rail-26）。

const railEntries = [
  { id: "scene", label: "场景", icon: Layers, kind: "panel" },
  { id: "add-character", label: "添加角色", icon: UserRoundPlus, kind: "panel" },
  { id: "add-camera", label: "添加机位", icon: Clapperboard, kind: "panel" },
  
  //   （`"scene"===z?n:null,"character"===z?(…),"camera"===z?(…),
  //   "panorama"===z?(…),"aspect"===z?(…)`）⟹ ⟹ **全景图与画幅比例也是
  //   面板模式** ⟹ ⟹ 这两枚从「浮层」改成「面板」。
  { id: "panorama", label: "全景图", icon: ImageIcon, kind: "panel" },
  { id: "aspect-ratio", label: "选择画幅比例", icon: Proportions, kind: "panel" },
  { id: "ai-import", label: "AI 识图导入", icon: ArrowDownToLine, kind: "modal" },
] as const;




//   是同一个 232px 面板里的两个分支）⟹ ⟹ 数据与样式随之搬到：
//   · `DirectorPanoramaPanel.tsx`（标题条 ＋ `px-2` ＋ 三枚行类 `eu`）
//   · `DirectorAspectPanel.tsx`（标题条 ＋ `grid grid-cols-2 gap-2 px-2 pb-3`
//     ＋ 七枚 104×72 的卡片 ＋ 比例字形表）







//   （`FLYOUT_WIDTH`／`FLYOUT_CARD_CLASS`／`FLYOUT_TITLE_CLASS`／
//   `RAIL_FLYOUT_Z`／`useFlyoutAnchor`／`portalFlyout`）随之**全部删除**。
//
// ★ ★ **留在这里的知识（别再踩）**：
//   ① rail 是 `absolute ... z-30` 且**创建层叠上下文** ⟹ ⟹ 它的后代里
//      写的 z-40／z-50 **从未生效**，有效 z 是 30 ⟹ ⟹ 低于时间线的 40

//   ② `position: fixed` **也会创建层叠上下文** ⟹ ⟹ 包裹层不带 z-index 时
//      会把里面的 z-160 封成 z-auto ⟹ ⟹ 浮层反而掉到工作区 z-100 之下
//      ⟹ ⟹ Playwright 会报「元素被覆盖」（这是同一个陷阱的第 4 次出现）。
//   ③ 现在 rail 里**不再有任何 portal 浮层** ⟹ ⟹ 这两条约束只在
//      「往 rail 里加浮层」时才需要重新想起。

//      那是 `DirectorCharacterPanel` 里的事，不在本文件。

export function DirectorIconRail({
  onPanoramaSourceChange,
  onOpenShortcuts,
  onOpenTutorial,
  onSelectLeftPanelView,
  panelView = "scene",
}: {
  onPanoramaSourceChange?: (sourceNodeId: string | null) => void;
  /* */
  onOpenShortcuts?: () => void;
  /* */
  onOpenTutorial?: () => void;
  /* */
  onSelectLeftPanelView?: (
    view: "scene" | "character" | "camera" | "panorama" | "aspect",
  ) => void;
  /* */
  panelView?: "scene" | "character" | "camera" | "panorama" | "aspect";
} = {}) {
  const [active, setActive] = useState<string>("scene");
  
  //   role=menu、120px 宽、两枚 menuitem（快捷键 / 使用教程）。
  
  //   ⟹ 菜单底边 = 按钮顶边 − 8px（`bottom-full` + `pb-2`）。
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  
  const [aiImportOpen, setAiImportOpen] = useState(false);
  
  // 的旧读数，本批被推翻）⟹ 它把左侧资源栏切成一个**机位预设面板**视图
  // （标题条「添加机位」＋ 2 列 × 15 枚 104×72 的预设）。
  // ⟹ 故此处**不再**直接调 addDirectorCamera（那会跳过「选哪一枚」这一步）；
  //   场景树里的「新增机位」按钮仍走同一条 store 动作（见 DirectorObjectTree）。
  
  // 能把顶栏 + 左侧场景面板叫回来的控件）。
  const setViewportPanelsCollapsed = useDirectorStore(
    (state) => state.setViewportPanelsCollapsed,
  );


  
  //   ⟹ ⟹ 选中态**完全**由左侧面板模式派生 ⟹ ⟹ 不再有第二份真相。
  const isEntryPressed = (id: string) => {
    if (id === "scene") return panelView === "scene";
    if (id === "add-character") return panelView === "character";
    if (id === "add-camera") return panelView === "camera";
    
    //   ⟹ ⟹ 选中态同样由 `panelView` 派生 ⟹ ⟹ 五枚**全部**只有一份真相。
    if (id === "panorama") return panelView === "panorama";
    if (id === "aspect-ratio") return panelView === "aspect";
    
    // 只能由本地状态给。
    return active === id;
  };

  const select = (id: string) => {
    if (id === "ai-import") {
      setAiImportOpen(true);
      setActive(id);
      return;
    }
    
    //   `F(r.id)` ⟹ ⟹ **一个**动作把左侧面板切成那个模式 ⟹ ⟹ 互斥。
    
    //   就会两个面板同时在 ⟹ ⟹ 现在是**一次调用**、没有中间态。
    //
    
    //   O(null), … }` ⟹ ⟹ 顺带把子菜单（`O(null)`）与别的状态清掉。
    if (id === "scene") {
      
      // 消失，浮层内没有第二个恢复按钮——点图标栏的「场景」条目即恢复
      // 顶栏与左侧场景面板。图标栏本身在收起态保留。
      setViewportPanelsCollapsed(false);
      onSelectLeftPanelView?.("scene");
      return;
    }
    if (id === "add-character") {
      
      
      onSelectLeftPanelView?.("character");
      return;
    }
    if (id === "add-camera") {
      
      // 加一个机位 ⟹ 它把**左侧资源栏切成一个视图**：标题条「添加机位」
      // ＋ 2 列 × 15 枚机位预设（每枚 104×72）。
      // ⟹ 实测点「正面中景」**真的新建了一台机位**（机位2 / 位置 (0,1.5,4) /
      //    旋转 (4.29,180,0) / FOV 50 / 注视 (0,1.2,0)）。
      // ⟹ 本批把「选哪一枚预设」的**呈现**建出来；预设的**语义**（每枚的
      //    位置/朝向/FOV）另有一批逐枚实测 ⟹ 在那之前这里只切视图。
      onSelectLeftPanelView?.("camera");
      return;
    }
    if (id === "panorama") {
      
      //   ⟹ ⟹ 不是浮层 ⟹ ⟹ 切过去时场景树让位。
      onSelectLeftPanelView?.("panorama");
      return;
    }
    if (id === "aspect-ratio") {
      
      onSelectLeftPanelView?.("aspect");
      return;
    }
    setActive(id);
  };

  return (
    <div
      data-director-icon-rail
      aria-label="导演台资源栏"
      
      // 从 52（顶栏下沿）**纵贯到视口底**，`p-2` 把首枚推到 60、末枚
      
      // flex 子节点里，被 36px 高的镜头条顶到 88、下沿停在时间线上沿 968。
      // 现由 DirectorDesk 把它提到工作区根（`fixed`，即包含块）并改成
      // `top-[52px] bottom-0`，这里只需给出高度。z-30 保持低于时间线的
      
      //
      
      // （`max-[899px]` + `min-[900px]`）看上去互补，其实是**错开一像素的**：
      // Tailwind v4 把 `max-[899px]` 编译成 `@media (width < 899px)`（≤898）、
      // `min-[900px]` 编译成 `@media (width >= 900px)`（≥900），于是 **899
      // 落在两条都不生效的缝里**。缝里的资源栏塌成 `[0,0,0,0]` —— 7 枚活
      // 控件一起消失，而普查不把「零尺寸」算作遮挡，所以 899 的普查报
      // covered=0，看不出来。改成 `min-[899px]`（≥899）后与 `max-[899px]`
      // 严丝合缝：窄屏 ≤898 / 桌面 ≥899，无缝无叠，也与 622 对齐过的
      // `matchMedia('(max-width: 898px)')` 完全一致。
      className="absolute bottom-0 left-0 top-[52px] z-30 hidden w-12 shrink-0 flex-col items-center gap-2 border-r border-white/8 bg-[#171717] p-2 min-[899px]:flex"
    >
      
      <div className="flex flex-col items-center gap-2">
        {railEntries.map((entry, index) => {
          const Icon = entry.icon;
          const isActive = isEntryPressed(entry.id);
          return (
            <Fragment key={entry.id}>
            <div
              className="relative"
            >
              <button
                type="button"
                data-director-rail-entry={entry.id}
                aria-label={entry.label}
                title={entry.label}
                aria-pressed={isActive}
                onClick={() => select(entry.id)}
                
                // items-center justify-center rounded-lg transition-colors
                // hover:text-white`，选中态叠 `bg-white/10 text-white`。
                className={cn(
                  "flex size-8 items-center justify-center rounded-lg text-white/72 transition-colors",
                  "hover:bg-white/8 hover:text-white",
                  isActive && "bg-white/10 text-white",
                )}
              >
                <Icon size={20} />
              </button>
            </div>
            
            {index === 0 ? (
              <span
                aria-hidden="true"
                data-director-rail-divider
                className="block h-2 w-8 border-b border-white/8"
              />
            ) : null}
            </Fragment>
          );
        })}
      </div>
      
      <div className="relative mt-auto">
        <button
          type="button"
          data-director-rail-entry="help"
          aria-label="帮助"
          title="帮助"
          aria-haspopup="menu"
          aria-expanded={helpMenuOpen}
          
          // rounded-full）+ `text-white/72 hover:bg-white/8 hover:text-white`，
          // 图标同为 20px。
          className="flex size-8 items-center justify-center rounded-lg text-white/72 transition-colors hover:bg-white/8 hover:text-white"
          onClick={() => {
            setHelpMenuOpen((open) => !open);
          }}
        >
          <HelpCircle size={20} />
        </button>
        {helpMenuOpen ? (
          <div className="absolute bottom-full left-0 z-50 pb-2">
            <div
              role="menu"
              data-director-help-menu
              aria-label="帮助菜单"
              className="flex flex-col gap-1 rounded-xl border border-white/10 p-1 backdrop-blur-xl"
              style={{
                width: 120,
                background: "rgba(31,31,31,0.94)",
                boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
              }}
            >
              <button
                type="button"
                role="menuitem"
                data-director-help-menu-item="shortcuts"
                className="flex h-8 w-full items-center rounded-lg px-3 text-left text-[13px] leading-none text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                onClick={() => {
                  setHelpMenuOpen(false);
                  onOpenShortcuts?.();
                }}
              >
                快捷键
              </button>
              <button
                type="button"
                role="menuitem"
                data-director-help-menu-item="tutorial"
                className="flex h-8 w-full items-center rounded-lg px-3 text-left text-[13px] leading-none text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                onClick={() => {
                  setHelpMenuOpen(false);
                  onOpenTutorial?.();
                }}
              >
                使用教程
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {aiImportOpen && (
        <DirectorAiImportModal
          onClose={() => setAiImportOpen(false)}
          onPanoramaSourceChange={onPanoramaSourceChange}
        />
      )}
      
    </div>
  );
}
