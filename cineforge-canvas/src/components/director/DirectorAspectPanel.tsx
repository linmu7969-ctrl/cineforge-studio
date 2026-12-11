"use client";


//

//   是**五模式互斥容器**，「选择画幅比例」是其中一个模式，**不是** rail 浮层。

//

//     标题条 `aO`，文本 `D("canvas:directorSelectAspectRatioHint")`（「选择画幅比例」）
//     内容容器 `className:"grid grid-cols-2 gap-2 px-2 pb-3"`
//     每一格：
//       `className: clsx("hover:bg-white/8 flex h-[72px] flex-col items-center
//         justify-center gap-2 rounded-xl border text-[12px] text-white/90
//         transition-colors disabled:cursor-not-allowed disabled:opacity-35",
//         t ? "border-white/85" : "border-white/10")`
//       其中 `t` ＝「这一项是不是当前选中」
//         （`null===e.value||null===l ? e.value===l : .001>Math.abs(e.value-l)`）
//       格内：比例字形 `aN` ＋ 文本 `e.label ?? D("canvas:ratioOptionsText07c60b")`
//

//     `[{label:null,value:null},{label:"21:9",value:21/9},{label:"16:9",value:16/9},
//       {label:"4:3",value:4/3},{label:"1:1",value:1},{label:"3:4",value:.75},
//       {label:"9:16",value:9/16}]`

//

//     面板 @(48,52) 232 宽、标题条 @(48,52) 232×48 / 12px、
//     网格 @(48,100) 232×324、`grid-template-columns: 104px 104px`、gap **8px**、
//     padding `0px 8px 12px`
//     七格各 **104×72**：自适应 @(56,100)／21:9 @(168,100)／16:9 @(56,180)／
//     4:3 @(168,180)／1:1 @(56,260)／3:4 @(168,260)／9:16 @(56,340)
//     字号 **12px**、圆角 **12px**、边框 **1px**
//     （选中 `rgba(255,255,255,0.85)`／未选 `rgba(255,255,255,0.1)`）
//     ★ **场景树不在场**（模式互斥被实测确认）
//

//   （`aj` 的 value 是**数值比例**，`d(e.value)` 写进画布状态）⟹ ⟹

//   （`"16:9"|"9:16"|"1:1"`），**与画布宽高比不是一回事** ⟹ ⟹
//   本组件的选择**只改面板里的高亮**，**不改画布** ⟹ ⟹ 登记为 **D11**。

//

//     `hasCameras:a, aspectRatio:l, onAspectRatioChange:d, …`
//     父组件：`hasCameras: rL.cameras.length > 0`
//     aspect 段每一格：`disabled:!a`
//       ＋ 类名含 `disabled:cursor-not-allowed disabled:opacity-35`
// ⇒ ⇒ **没有机位 ⟹ 七档比例全部禁用**（而且取景框也无处可施放）。
//

//   （`kind === "camera"`）⟹ ⟹ `hasCameras` ＝ 至少有一个机位对象。

//




//   （`src/lib/directorDeletePlanner.ts`：`survivingCameras.length === 0`
//   ⟹ ⟹ `DIRECTOR_LAST_CAMERA_REQUIRED`「至少需要保留一个机位」），
//   **而且**主机位另有一条 `DIRECTOR_PRIMARY_CAMERA_REQUIRED`

//   ⟹ ⟹ 下面那行 `disabled` 绑定在运行时**永远不生效**。

//   ＋ `disabled:!a`），**不是**运行时读数 ⟹ ⟹ 登记在 D16。


//   不许假装有运行时读数。


//   （★ 负控按字面量做替换时，会先命中**注释里**那一份 ⟹ ⟹ 改不到代码
//   ⟹ ⟹ 门禁绿是**假绿** ⟹ ⟹ 负控打空）。
//   ⟹ ⟹ 注释里提到这行时，一律写「`disabled` 绑定到 `hasCameras` 的取反」，
//   **不写**完整字面量。
import { useDirectorStore } from "@/store/directorStore";
import { cn } from "@/lib/utils";
import {
  buildDirectorCameraUpdateEvent,
  resolveDirectorTelemetryCameraId,
} from "@/lib/directorTelemetry";


const TITLE_CLASS =
  "flex h-12 shrink-0 items-center px-3 text-[12px] leading-5 text-white/90";


const GRID_CLASS = "grid grid-cols-2 gap-2 px-2 pb-3";


const CELL_CLASS =
  "hover:bg-white/8 flex h-[72px] flex-col items-center justify-center gap-2 rounded-xl border text-[12px] text-white/90 transition-colors disabled:cursor-not-allowed disabled:opacity-35";



const aspectRatios = [
  "自适应",
  "21:9",
  "16:9",
  "4:3",
  "1:1",
  "3:4",
  "9:16",
] as const;




const ASPECT_GLYPH: Record<(typeof aspectRatios)[number], string> = {
  自适应: "h-[11px] w-4",
  "21:9": "h-[7px] w-4",
  "16:9": "h-[9px] w-4",
  "4:3": "h-3 w-4",
  "1:1": "h-[14px] w-[14px]",
  "3:4": "h-4 w-2",
  "9:16": "h-4 w-2",
};

export function DirectorAspectPanel({ active }: { active: boolean }) {
  
  
  
  
  const frameAspectRatio = useDirectorStore((state) => state.frameAspectRatio);
  const setFrameAspectRatio = useDirectorStore((state) => state.setFrameAspectRatio);
  
  //   **没有机位 ⟹ 七档比例全部禁用**。
  const objects = useDirectorStore((state) => state.objects);
  const hasCameras = objects.some((object) => object.kind === "camera");
  
  //   ⟹ ⟹ 埋点里的机位 ＝ **选中机位**，否则**第一个机位**。
  const activeCameraId = useDirectorStore((state) => state.activeCameraId);
  const recordTelemetry = useDirectorStore((state) => state.recordTelemetry);
  
  
  //   `src/lib/directorTelemetry.ts` 的说明）。
  const reportAspectRatio = (ratio: (typeof aspectRatios)[number]) => {
    const cameras = objects.filter((object) => object.kind === "camera");
    const cameraId = resolveDirectorTelemetryCameraId(cameras, activeCameraId);
    if (!cameraId) return;
    recordTelemetry(
      buildDirectorCameraUpdateEvent({
        cameraId,
        settingName: "aspect_ratio",
        
        settingValue: ratio === "自适应" ? null : ratio,
      }),
    );
  };
  
  
  // ★ ★ 组件**本身**常驻（`useState` 的选中项因此跨模式保留），
  //   只有 DOM 子树按模式在/不在 ⟹ ⟹ 两者不冲突。
  if (!active) return null;
  const selected =
    frameAspectRatio === null ? "自适应" : frameAspectRatio;
  return (
    <div
      data-director-aspect-panel
      aria-label="选择画幅比例"
      className="flex h-full min-h-0 w-full flex-col bg-[#171717]"
    >
      <div data-director-panel-title="aspect" className={TITLE_CLASS}>
        <span className="truncate">选择画幅比例</span>
      </div>
      <div data-director-aspect-grid className={GRID_CLASS}>
        {aspectRatios.map((ratio) => (
          <button
            key={ratio}
            type="button"
            data-director-aspect-option={ratio}
            
            
            //   唯一差别是按钮描边 0.85 / 0.1、背景两态皆透明）。
            aria-pressed={selected === ratio}
            
            disabled={!hasCameras}
            onClick={() => {
              setFrameAspectRatio(ratio === "自适应" ? null : ratio);
              reportAspectRatio(ratio);
            }}
            className={cn(
              CELL_CLASS,
              selected === ratio ? "border-white/85" : "border-white/10",
            )}
          >
            <span
              aria-hidden="true"
              data-director-aspect-glyph
              className={cn("block rounded-sm border border-white/90", ASPECT_GLYPH[ratio])}
            />
            {ratio}
          </button>
        ))}
      </div>
    </div>
  );
}
