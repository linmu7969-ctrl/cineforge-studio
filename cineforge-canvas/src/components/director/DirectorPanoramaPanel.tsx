"use client";


//


//     ① 本地上传：`onClick:()=>{I?.(), et.current?.click()}`

//        ⟹ ⟹ 真正的动作是 **`et.current?.click()`**（触发一个隐藏的 file input）
//     ② 历史记录：`onClick:T` ⟹ `oB` ⟹ `eu?.((e,t)=>{… r6({panoramaUrl:e})})`
//     ③ AI生成  ：`onClick:P` ＋ `disabled:E` ⟹ `oX` ⟹ `td(!0)`（打开对话框）
//

//   · 点「本地上传」⟹ ⟹ **弹出了文件选择器**（`filechooser` 事件触发 ＝ True）
//   · 点「历史记录」⟹ ⟹ 打开**资产库选择器**（按钮 86 → 95）
//   · 点「AI生成」  ⟹ ⟹ 打开**同一个**选择器 ＋ 多「上传图片」「生成」「关闭」
//                       （按钮 86 → 98）
//

//   ⟹ ⟹ 本批把它们接上（详见 `DirectorPanoramaPicker.tsx` 的差异说明）。
import { useRef, useState } from "react";
import { History, Sparkles, Upload } from "lucide-react";

import {
  DirectorPanoramaPicker,
  type DirectorPanoramaPickerMode,
} from "@/components/director/DirectorPanoramaPicker";
import type {
  DirectorCanvasMediaInputV1,
  DirectorLocalPanoramaAsset,
} from "@/lib/directorCanvasMediaIngress";


const TITLE_CLASS =
  "flex h-12 shrink-0 items-center px-3 text-[12px] leading-5 text-white/90";


const ROW_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] leading-5 text-white/88 transition-colors hover:bg-white/8 disabled:cursor-not-allowed disabled:opacity-45";


const panoramaItems = [
  { id: "local-upload", label: "本地上传", icon: Upload },
  { id: "history", label: "历史记录", icon: History },
  { id: "ai-generate", label: "AI生成", icon: Sparkles },
] as const;

export function DirectorPanoramaPanel({
  active,
  panoramaInputs,
  currentPanoramaSourceId,
  onSelectPanorama,
  onLocalAsset,
}: {
  active: boolean;
  /** ★ 可作全景图的输入（画布图片输入 ＋ 本地上传的那张）。 */
  panoramaInputs: DirectorCanvasMediaInputV1[];
  /** ★ 当前正在用的全景图来源（`sourceNodeId`）。 */
  currentPanoramaSourceId: string | null;
  /** ★ 选中某个输入当全景图。 */
  onSelectPanorama: (sourceNodeId: string) => void;
  /** ★ 「本地上传」选中文件后回调（**不上传**，只给一份本地 blob URL）。 */
  onLocalAsset: (asset: Omit<DirectorLocalPanoramaAsset, "id">) => void;
}) {
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pickerMode, setPickerMode] = useState<DirectorPanoramaPickerMode | null>(
    null,
  );

  
  
  
  //   这里**不写**一个恒假的 `disabled` 表达式（恒假分支是假牙的温床），
  //   改成**如实注释**：将来真接生成时，在这里接 `panoramaAiGenerating`。

  
  
  //   DOM 子树按模式在/不在。
  if (!active) return null;

  const openFileChooser = () => {
    
    fileInputRef.current?.click();
  };

  const handleLocalFile = (file: File | undefined) => {
    if (!file) return;
    const imageUrl = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      onLocalAsset({
        filename: file.name,
        imageUrl,
        width: probe.naturalWidth || 1,
        height: probe.naturalHeight || 1,
      });
    };
    probe.onerror = () => {
      // ★ 读不出尺寸也要让用户看到点反应（用 1×1 兜底，形态照旧）
      onLocalAsset({ filename: file.name, imageUrl, width: 1, height: 1 });
    };
    probe.src = imageUrl;
    // ★ 允许重复选同一个文件（否则第二次 change 不触发）
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div
      data-director-panorama-panel
      aria-label="全景图"
      className="flex h-full min-h-0 w-full flex-col bg-[#171717]"
    >
      <div data-director-panel-title="panorama" className={TITLE_CLASS}>
        <span className="truncate">全景图</span>
      </div>
      
      <div data-director-panorama-list className="px-2">
        {panoramaItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              data-director-panorama-option={item.id}
              onClick={() => {
                if (item.id === "local-upload") {
                  
                  openFileChooser();
                } else if (item.id === "history") {
                  setPickerMode("history");
                } else if (item.id === "ai-generate") {
                  setPickerMode("ai");
                }
              }}
              className={ROW_CLASS}
            >
              <Icon size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
        
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          data-director-panorama-file-input
          aria-label="选择本地全景图"
          className="hidden"
          onChange={(event) => handleLocalFile(event.target.files?.[0])}
        />
      </div>

      
      <div
        data-director-panorama-current
        data-director-panorama-current-source={currentPanoramaSourceId ?? ""}
        className="mt-2 px-2 text-[11px] leading-5 text-white/55"
      >
        <span className="block truncate">
          {currentPanoramaSourceId
            ? `当前全景图：${
                panoramaInputs.find(
                  (input) => input.sourceNodeId === currentPanoramaSourceId,
                )?.filename ?? "输入已失效"
              }`
            : "当前全景图：未选择"}
        </span>
      </div>

      {pickerMode ? (
        <DirectorPanoramaPicker
          mode={pickerMode}
          inputs={panoramaInputs}
          onClose={() => setPickerMode(null)}
          onConfirm={(sourceNodeId) => {
            onSelectPanorama(sourceNodeId);
            setPickerMode(null);
          }}
          onUploadImage={() => {
            
            setPickerMode(null);
            openFileChooser();
          }}
        />
      ) : null}
    </div>
  );
}
