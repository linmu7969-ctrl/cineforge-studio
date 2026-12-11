"use client";

import { useRef, useState } from "react";
import { ImagePlus, MoveUp } from "lucide-react";
import { cn } from "@/lib/utils";


// 胶囊**，不是一条扁条：
//
//   div.z-(--z-sticky) pointer-events-none absolute inset-x-0 bottom-0
//        flex flex-col items-center gap-1            1920x182 @(0,968) z=200
//     └ div.pointer-events-auto flex items-center gap-2   360x48 @(780,968)
//        └ div.nodrag nopan nowheel relative flex items-end gap-2
//           ├ nav.w-32 h-12 rounded-full …             128x48  ← DirectorViewport 那枚
//           └ div.shrink-0.transition-[width]           224x48  ← 本组件（prompt 胶囊）
//              └ div.grid grid-cols-[32px_142px_32px] p-2 min-h-12
//                 bg rgba(33,33,33,0.94) / border-white/10 / 三段 shadow
//
// 本组件逐字对齐外层网格胶囊：
//   `relative z-10 grid min-h-12 w-full border border-white/10
//    bg-[rgba(33,33,33,0.94)] p-2 text-white
//    shadow-[0_16px_24px_rgba(0,0,0,0.18),0_4px_8px_rgba(0,0,0,0.16),0_1px_1px_rgba(0,0,0,0.12)]`

//   不是写死的定值——所以这里用 1fr 而非 142px）。
//
// 三格：col-1「上传图片」/ col-2 输入 / col-3「发送」，两个按钮都是
// **rounded-full**（与 DirectorViewport 那枚胶囊的 rounded-lg 按钮不同，

//


//

// 都未取证（点它可能触发付费生成）。本组件的提交只在本地回显草稿。
export function DirectorScenePromptBar() {
  const [value, setValue] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [attachment, setAttachment] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const submit = () => {
    if (!value.trim()) return;
    setSubmitted(true);
    window.setTimeout(() => setSubmitted(false), 2000);
  };

  return (
    <div
      data-director-scene-prompt-bar
      
      // 算术是 8(p-2) + 32(按钮) + 8 + 1 + 1(border) = 50——`min-h-12` 只设
      
      // +9 处、底部留 7px，即确实被压过）。按「以实测为准」这里用 `h-12`
      
      className="pointer-events-auto relative z-10 grid h-12 w-full grid-cols-[32px_1fr_32px] items-center rounded-full border border-white/10 bg-[rgba(33,33,33,0.94)] p-2 text-white shadow-[0_16px_24px_rgba(0,0,0,0.18),0_4px_8px_rgba(0,0,0,0.16),0_1px_1px_rgba(0,0,0,0.12)]"
    >
      
      <button
        type="button"
        data-director-scene-prompt-upload
        aria-label="上传图片"
        title="上传图片"
        onClick={() => fileInputRef.current?.click()}
        className="hover:bg-white/8 col-start-1 row-start-1 flex size-8 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:text-white"
      >
        <ImagePlus size={16} aria-hidden="true" />
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        tabIndex={-1}
        aria-hidden="true"
        data-director-scene-prompt-file
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          setAttachment(file.name);
          setSubmitted(false);
        }}
        className="absolute h-px w-px min-w-0 overflow-hidden border-0 p-0 opacity-0"
      />

      <input
        data-director-scene-prompt-input
        value={value}
        onChange={(event) => { setValue(event.target.value); setSubmitted(false); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") submit();
        }}
        
        
        
        
        
        placeholder="描述想搭建的场景"
        aria-label="描述想搭建的场景"
        className={cn(
          "col-start-2 row-start-1 min-w-0 bg-transparent text-center text-xs text-[#e0e0e0] outline-none placeholder:text-[#777] transition-opacity",
          // 状态回显与输入同格叠放（grid 同 cell），胶囊高度因此恒为 48px。
          submitted && "opacity-0",
        )}
      />

      
      <button
        type="button"
        data-director-scene-prompt-submit
        aria-label="发送"
        title="发送"
        onClick={submit}
        disabled={!value.trim()}
        className="col-start-3 row-start-1 ml-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-[#171717] transition-colors hover:bg-white/90 disabled:bg-white/8 disabled:text-white/28"
      >
        <MoveUp size={16} aria-hidden="true" />
      </button>

      <span
        data-director-scene-prompt-status
        aria-live="polite"
        className={cn(
          
          // 一个浮在视口工具条之上的独立气泡——旧形态的 pointer-events-auto
          // 气泡在基线实测里正好盖住工具条按钮整条，吞掉点击。
          "pointer-events-none col-start-2 row-start-1 self-center truncate text-center text-[11px] text-[#9ddbb9] transition-opacity",
          submitted ? "opacity-100" : "opacity-0",
        )}
      >
        {attachment ? `已附上本地图片：${attachment}` : "场景描述已记录（本地草稿）"}
      </span>
    </div>
  );
}
