"use client";



//

//   probes/mk832raw.py 程序化整理）：
//   面板本体   232×1028 @(48,52)   `flex w-[232px] min-w-0 flex-col bg-[#171717]`
//   标题条     232×48  @(48,52)    文案「添加机位」12px/leading-5/white/90
//   网格       232×980  @(48,100)   `grid … auto-rows-[72px] grid-cols-2
//                                        content-start gap-2 overflow-y-auto px-2 pb-3`
//              gridTemplateColumns = **104px 104px**（2 列）
//   15 枚预设   每枚 104×72 @(56,100)/(168,100) …，列步长 112、行步长 80

//                    + 文字 span（12px，`max-w-full truncate px-1`）

//   ★ 第 0 枚「当前视角」的边框**更亮**：`border-white/85`（其余 `border-white/10`）
//

//   "camera"===z?(0,i.jsxs)(i.Fragment,{children:[
//     (0,i.jsx)(aO,{children:D("canvas:directorAddCamera")}),
//     (0,i.jsxs)("div",{className:"grid min-h-0 flex-1 auto-rows-[72px] grid-cols-2
//        content-start gap-2 overflow-y-auto px-2 pb-3",children:[
//        (0,i.jsxs)("button",{type:"button",className:"hover:bg-white/8 flex h-[72px]
//           flex-col items-center justify-center gap-1 rounded-xl border border-white/85
//           text-[12px] text-white/90 transition-colors",onClick:A,children:[
//           (0,i.jsx)(aL,{}),(0,i.jsx)("span",{children:D("canvas:directorCurrentViewAngle")})]}),
//        eo.map(e=>(0,i.jsxs)("button",{type:"button",className:"hover:bg-white/8 flex h-[72px]
//           flex-col items-center justify-center gap-1 rounded-xl border border-white/10
//           text-[12px] text-white/90 transition-colors",onClick:()=>w(tA(e)),children:[
//           (0,i.jsx)(aL,{}),(0,i.jsx)("span",{className:"max-w-full truncate px-1", …})]}))]})}):null
//
// ★ ★ 为什么尺寸走 inline style（不是 Tailwind 任意值类）：

//   不生成、在 prod 上照常生成 ⟹ 同一个组件在 dev 上「没样式」⟹ 必须走 inline style。
//   （`grid-cols-2` / `gap-2` / `px-2` / `pb-3` / `h-[72px]` 等**仓库里已存在**的类
//   可以直接用；`auto-rows-[72px]` 与 `w-[232px]` 同理已存在 ⟹ 见文件末尾的实测说明。）

import { useEffect, useRef } from "react";

/* */
const SOURCE_CAMERA_PATH =
  "M8.52 1.23q.2.02.34.18l1.3 1.56h1.5a1.7 1.7 0 0 1 1.7 1.7v6.41a1.7 1.7 0 0 1-1.7 1.7H2.34a1.7 1.7 0 0 1-1.69-1.7V4.67a1.7 1.7 0 0 1 1.7-1.7h1.5l1.3-1.56.04-.04q.16-.15.36-.15h2.98M4.5 3.82a.5.5 0 0 1-.4.2H2.32a.64.64 0 0 0-.64.64v6.41a.64.64 0 0 0 .64.64h9.34a.64.64 0 0 0 .64-.64v-6.4a.64.64 0 0 0-.64-.64H9.92a.5.5 0 0 1-.4-.2l-1.3-1.55H5.78zM7 5.32a2.28 2.28 0 1 1 0 4.55A2.28 2.28 0 0 1 7 5.3m0 1.05A1.22 1.22 0 1 0 7 8.8a1.22 1.22 0 0 0 0-2.45";

/* */
export type DirectorCameraPreset = {
  label: string;
  position: [number, number, number];
  rotation: [number, number, number];
  target: [number, number, number];
  fov: number;
};

export const DIRECTOR_CAMERA_PRESETS: ReadonlyArray<DirectorCameraPreset> = [
  // 序 0 当前视角：位置 (0,2.2,10) 旋转 (5.71,180,0) 注视 (0,1.2,0) FOV 50
  { label: "当前视角", position: [0, 2.2, 10], rotation: [5.71, 180, 0], target: [0, 1.2, 0], fov: 50 },
  // 序 1 正面中景：位置 (0,1.5,4) 旋转 (4.29,180,0) 注视 (0,1.2,0) FOV 50
  { label: "正面中景", position: [0, 1.5, 4], rotation: [4.29, 180, 0], target: [0, 1.2, 0], fov: 50 },
  // 序 2 正面特写：位置 (0,1.7,2) 旋转 (2.86,180,0) 注视 (0,1.6,0) FOV 35
  { label: "正面特写", position: [0, 1.7, 2], rotation: [2.86, 180, 0], target: [0, 1.6, 0], fov: 35 },
  // 序 3 正面全景：位置 (0,2.5,8) 旋转 (10.62,180,0) 注视 (0,1,0) FOV 60
  { label: "正面全景", position: [0, 2.5, 8], rotation: [10.62, 180, 0], target: [0, 1, 0], fov: 60 },
  // 序 4 侧面跟拍：位置 (4,1.5,0) 旋转 (4.29,-90,0) 注视 (0,1.2,0) FOV 50
  { label: "侧面跟拍", position: [4, 1.5, 0], rotation: [4.29, -90, 0], target: [0, 1.2, 0], fov: 50 },
  // 序 5 侧面近景：位置 (2.5,1.5,0) 旋转 (0,-90,0) 注视 (0,1.5,0) FOV 40
  { label: "侧面近景", position: [2.5, 1.5, 0], rotation: [0, -90, 0], target: [0, 1.5, 0], fov: 40 },
  // 序 6 背面中景：位置 (0,1.5,-4) 旋转 (4.29,0,0) 注视 (0,1.2,0) FOV 50
  { label: "背面中景", position: [0, 1.5, -4], rotation: [4.29, 0, 0], target: [0, 1.2, 0], fov: 50 },
  // 序 7 俯拍全景：位置 (0,8,3) 旋转 (69.44,180,0) 注视 (0,0,0) FOV 55
  { label: "俯拍全景", position: [0, 8, 3], rotation: [69.44, 180, 0], target: [0, 0, 0], fov: 55 },
  // 序 8 45° 俯拍：位置 (0,5,5) 旋转 (38.66,180,0) 注视 (0,1,0) FOV 50
  { label: "45° 俯拍", position: [0, 5, 5], rotation: [38.66, 180, 0], target: [0, 1, 0], fov: 50 },
  // 序 9 低角度仰拍：位置 (0,0.3,3) 旋转 (-26.57,180,0) 注视 (0,1.8,0) FOV 45
  { label: "低角度仰拍", position: [0, 0.3, 3], rotation: [-26.57, 180, 0], target: [0, 1.8, 0], fov: 45 },
  // 序 10 低角度广角：位置 (0,0.5,5) 旋转 (-5.71,180,0) 注视 (0,1,0) FOV 70
  { label: "低角度广角", position: [0, 0.5, 5], rotation: [-5.71, 180, 0], target: [0, 1, 0], fov: 70 },
  // 序 11 过肩镜头：位置 (-0.5,1.7,2.5) 旋转 (2.13,158.2,0) 注视 (0.5,1.6,0) FOV 50
  { label: "过肩镜头", position: [-0.5, 1.7, 2.5], rotation: [2.13, 158.2, 0], target: [0.5, 1.6, 0], fov: 50 },
  // 序 12 过肩镜头（右）：位置 (0.5,1.7,2.5) 旋转 (2.13,-158.2,0) 注视 (-0.5,1.6,0) FOV 50
  { label: "过肩镜头（右）", position: [0.5, 1.7, 2.5], rotation: [2.13, -158.2, 0], target: [-0.5, 1.6, 0], fov: 50 },
  // 序 13 鸟瞰：位置 (0,12,0.5) 旋转 (87.61,180,0) 注视 (0,0,0) FOV 60
  { label: "鸟瞰", position: [0, 12, 0.5], rotation: [87.61, 180, 0], target: [0, 0, 0], fov: 60 },
  // 序 14 荷兰角：位置 (1,1.5,3.5) 旋转 (4.71,-164.05,0) 注视 (0,1.2,0) FOV 50
  { label: "荷兰角", position: [1, 1.5, 3.5], rotation: [4.71, -164.05, 0], target: [0, 1.2, 0], fov: 50 },
];

export const DIRECTOR_CAMERA_PRESET_LABELS = DIRECTOR_CAMERA_PRESETS.map(
  (preset) => preset.label,
);

function CameraGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="size-5 shrink-0"
      data-director-camera-preset-glyph
    >
      <path
        d={SOURCE_CAMERA_PATH}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </svg>
  );
}

export function DirectorCameraPresetPanel({
  onPick,
}: {
  /** 点了某枚预设（传该枚的完整语义） */
  onPick?: (preset: DirectorCameraPreset) => void;
}) {
  const firstRef = useRef<HTMLButtonElement | null>(null);

  
  useEffect(() => {
    firstRef.current?.focus();
  }, []);

  return (
    <section
      data-director-camera-preset-panel
      aria-label="添加机位"
      
      
      //   左栏 aside 是 1028 高，而面板必须撑满它。
      //   ★ 而 `min-h-0` **不能**要：它会把 flex 子项的高度压成内容高
      //   （实测去掉 `h-full` 时面板只有 692 高 ⟹ 底部空出 336px）。
      className="flex h-full min-w-0 flex-col bg-[#171717]"
      style={{ width: 232 }}
    >
      
      <div className="flex h-12 shrink-0 items-center px-3 text-[12px] leading-5 text-white/90">
        添加机位
      </div>

      
      <div
        className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto px-2 pb-3"
        style={{ gridTemplateColumns: "104px 104px", gridAutoRows: "72px" }}
      >
        {DIRECTOR_CAMERA_PRESETS.map((preset, index) => (
          <button
            key={preset.label}
            ref={index === 0 ? firstRef : undefined}
            type="button"
            data-director-camera-preset={preset.label}
            onClick={() => {
              
              onPick?.(preset);
            }}
            
            // justify-center gap-1 rounded-xl border text-[12px] text-white/90
            // transition-colors`；★ 第 0 枚的边框更亮（border-white/85），
            // 其余是 border-white/10。
            className={
              "flex h-[72px] flex-col items-center justify-center gap-1 rounded-xl " +
              "border text-[12px] text-white/90 transition-colors hover:bg-white/8 " +
              (index === 0 ? "border-white/85" : "border-white/10")
            }
          >
            <CameraGlyph />
            <span className="max-w-full truncate px-1">{preset.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
