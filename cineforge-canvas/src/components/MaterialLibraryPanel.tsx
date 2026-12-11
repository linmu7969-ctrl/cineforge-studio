"use client";

import { useState } from "react";
import { Aperture, Box, GitFork, Search, X } from "lucide-react";
import type { WorkbenchAsset } from "@/lib/workbenchApi";
import type { PrimaryPanel } from "@/store/uiStore";
import { WorkbenchAssetList } from "./WorkbenchAssetList";

interface MaterialLibraryPanelProps {
  onOpenLibrary: (
    panel: Extract<PrimaryPanel, "style-library" | "effects-library" | "toolbox">,
  ) => void;
  onClose: () => void;
  onAddAsset?: (asset: WorkbenchAsset) => void;
}



//


//   ① 风格库（副标「新增风格节点」，右侧 NEW 徽章）
//   ② 特效库（副标「新增特效节点」，右侧 NEW 徽章）
//   ③ **打开工具箱**（**无**副标、**无** NEW 徽章）

// 逐枚枚举：add-node / tool-mode / open-asset / character-library /
// history / keyboard / contact —— 共 7 枚）。



// ⟹ 这里用 lucide 的 `GitFork`（同族图形）。
const entries = [
  { label: "风格库", description: "新增风格节点", icon: Box, target: "style-library" },
  { label: "特效库", description: "新增特效节点", icon: Aperture, target: "effects-library" },
  { label: "打开工具箱", description: "", icon: GitFork, target: "toolbox" },
] as const;

export function MaterialLibraryPanel({ onOpenLibrary, onClose, onAddAsset }: MaterialLibraryPanelProps) {
  const [query, setQuery] = useState("");
  if (onAddAsset) return (
    <section aria-label="项目素材库" data-cineforge-overlay="primary:material"
      className="fixed bottom-[73px] left-1/2 z-[62] flex max-h-[62vh] w-[420px] max-w-[94vw] -translate-x-1/2 flex-col rounded-xl border border-[#414141] bg-[#262626] shadow-xl max-sm:bottom-[109px]">
      <header className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <h2 className="text-sm">项目素材库</h2>
        <button aria-label="关闭素材库" type="button" onClick={onClose}><X size={17} /></button>
      </header>
      <label className="mx-3 mt-2 flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#1c1c1c] px-2 text-[#aaa]">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="搜索素材" placeholder="搜索素材" value={query} onChange={event => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-xs text-white outline-none placeholder:text-[#aaa]" />
      </label>
      <div className="min-h-0 overflow-y-auto p-2">
        <WorkbenchAssetList query={query} onAdd={onAddAsset} />
      </div>
      <footer className="flex flex-wrap gap-1 border-t border-white/10 px-2 py-1.5">
        {entries.filter(({ target }) => target === "toolbox").map(({ label, icon: Icon, target }) => (
          <button key={target} type="button" onClick={() => onOpenLibrary(target)}
            className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-[#d4d4d4] hover:bg-white/10">
            <Icon size={14} aria-hidden="true" />{label}
          </button>
        ))}
      </footer>
    </section>
  );
  return (
    <section
      aria-label="素材库"
      data-cineforge-overlay="primary:material"
      
      
      
      // ★★ 高度走 **inline style**（不是 `h-[220px]`）⟹ ★ 对 4317 上那个
      // **冻结的 Tailwind 扫描器**免疫：新增的任意值类在 dev 上会被整个丢掉
      
      style={{ height: 220 }}
      className="fixed bottom-[73px] left-[calc(50%-24px)] z-[62] w-[240px] -translate-x-1/2 rounded-xl border border-[#363636] bg-[#262626] p-2 shadow-[0_18px_48px_rgba(0,0,0,0.5)] max-sm:bottom-[109px] max-sm:left-1/2"
    >
      <h2 className="px-2 py-1 text-sm font-medium text-[#929292]">素材库</h2>
      <div className="mt-[9px] space-y-1">
        {entries.map((entry) => {
          const Icon = entry.icon;
          return (
            <button
              key={entry.label}
              type="button"
              data-material-entry={entry.label}
              onClick={() => onOpenLibrary(entry.target)}
              className="flex h-[52px] w-full items-center gap-2 rounded-xl px-2 text-left hover:bg-white/[0.06]"
            >
              <span className="flex size-8 shrink-0 items-center justify-center text-[#ededed]">
                <Icon size={20} strokeWidth={1.6} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-[#eeeeee]">{entry.label}</span>
                {entry.description && (
                  <span className="block text-[11px] text-[#777]">{entry.description}</span>
                )}
              </span>
              
              {entry.description && (
                <span className="rounded-full bg-white/[0.06] px-2 py-1 text-[10px] text-[#777]">NEW</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
