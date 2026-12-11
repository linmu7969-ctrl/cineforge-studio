"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  Camera,
  ChartSpline,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  DiamondPlus,
  Minus,
  Move3D,
  Pause,
  Plus,
  PenTool,
  Pencil,
  Play,
  RectangleHorizontal,
  Repeat2,
  Route,
  Timer,
  Trash2,
  Waypoints,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DIRECTOR_TIMELINE_DEFAULT_HEIGHT,
  resolveGroupMemberRefs,
  useDirectorStore,
} from "@/store/directorStore";
import type { DirectorTimelineTrack } from "@/store/directorStore";
import { DirectorCurveEditor } from "@/components/director/DirectorCurveEditor";
import {
  DIRECTOR_KEYFRAME_EPSILON,
  directorKeyframeEarlier,
  directorKeyframeHit,
  directorKeyframeLater,
} from "@/components/director/directorKeyframeWindow";

import {
  DIRECTOR_TIMELINE_GUIDE_STEPS,
  DirectorTimelineGuide,
} from "@/components/director/DirectorTimelineGuide";
import {
  DIRECTOR_CAMERA_MOTION_PRESETS,
  type DirectorCameraMotionPresetMode,
} from "@/components/director/directorCameraPresets";

function formatTimelineTime(seconds: number): string {
  const safeSeconds = Math.max(0, seconds);
  const minutes = Math.floor(safeSeconds / 60);
  const remaining = safeSeconds - minutes * 60;
  return `${minutes.toString().padStart(2, "0")}:${remaining
    .toFixed(2)
    .padStart(5, "0")}`;
}

type DirectorTimeUnit = "s" | "ms";


// 轨道行第 3 列是三个 24×24 按钮，可及名与禁用规则逐字如下——
//   ‹ `上一关键帧`  本轨道在播放头之前没有关键帧时 disabled
//   ◆ `当前帧有关键帧`（aria-pressed=true）/ `当前帧无关键帧`（false）
//   › `下一关键帧`  本轨道在播放头之后没有关键帧时 disabled
// 关键帧在播放头 0 时：‹› 双禁用、◆ pressed；播放头移到 977ms 时 ‹ 可用、

// 而非全局时间轴。


//   ★   的 `cZ`（★ 逐字 ＝ ±0.05s）⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 详见
//   ★   `directorKeyframeWindow.ts`（★ 那里写清了两个容差**为什么**必须
//   ★   分开：★ 命中窗口 ±0.05s ⟹ ⟹ vs ⟹ ⟹ 同时刻 upsert 0.001）。


const DIRECTOR_RULER_TICK_SECONDS = 0.1;
const DIRECTOR_RULER_MAJOR_EVERY = 10;
const DIRECTOR_RULER_MAJOR_PX = "8.5px";
const DIRECTOR_RULER_MINOR_PX = "3.5px";
const DIRECTOR_RULER_MAJOR_COLOR = "#878787";
const DIRECTOR_RULER_MINOR_COLOR = "#686868";


// （主刻度 y 22.5–31.0、次刻度 y 27.5–31.0，窗口底 36）——标尺区因此是

const DIRECTOR_RULER_HEIGHT_PX = 36;
const DIRECTOR_RULER_TICK_BOTTOM_PX = 5;


// 车道区是**一块自绘 canvas**（2124×115，父容器
// `relative shrink-0 overflow-hidden rounded-r-md bg-black/15`），里面同时画


//   车道格节奏  32px = 31px 色带 + 1px #212121 底边（色带 [37,67)、[68,99)，
//               间隙 [67,68) 是 #212121）
//   对象行车道  #28464c = #212121 叠 rgba(60,181,204,0.25)；顶边多一条 1px
//               #355359 亮线；四角 4px 圆角（左右两端 3.5px 的渐变实测）
//   轨道车道    #243032 = #212121 叠 rgba(60,181,204,0.1)
//   播放头      2px 宽、#05a3c5，**只覆盖对象行车道**（不画进标尺、不画进轨道
//               车道），无三角头、无辉光
//   关键帧菱形  外接 11×11 的空心菱形 = 7.8px 见方旋转 45°、1px #13879f 描边、
//               #2f2f2f 填充，垂直居中于所属车道
// 与左列同一套 alpha 阶梯：对象行 0.25 / white-10，轨道行 0.1 / 透明。

const DIRECTOR_LANE_BASE_COLOR = "#212121";
const DIRECTOR_LANE_EDGE_COLOR = "#212121";
const DIRECTOR_OBJECT_LANE_TOP_EDGE = "#355359";
const DIRECTOR_PLAYHEAD_COLOR = "#05a3c5";


// 提为常量是因为它现在同时是「钳制前的首选位置」和「不越界时保持不变的值」。
const PATH_MENU_TOP = 40;
const DIRECTOR_KEYFRAME_EDGE_COLOR = "#13879f";
const DIRECTOR_KEYFRAME_FILL_COLOR = "#2f2f2f";
// 11px 外接方 ÷ √2 = 7.78px，取 7.8px 让实测外接回到 11px。
const DIRECTOR_KEYFRAME_BOX_PX = "7.8px";


// 导演台时时间单位是 **ms**——单位钮文字 `ms`、aria `切换时间单位为 s`，
// 播放头位置读数 `0`、总时长读数 `10000`（该项目时长 10s × 1000）。

// ms 态），本批按实测翻转。
const DIRECTOR_DEFAULT_TIME_UNIT: DirectorTimeUnit = "ms";

function directorTrackKeyframeState(
  track: DirectorTimelineTrack,
  currentTime: number,
) {
  const times = track.keyframes
    .map((keyframe) => keyframe.time)
    .sort((a, b) => a - b);
  
  
  //   ★ ／ `n.time < t - .05` ／ `e.time > h + .05`）⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 之前这里
  //   ★ 用的是 1e-3（★ 1 毫秒）⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ **差 50 倍** ⟹ ⟹ ⟹ ⟹ ⇒ ★
  //   ★ ⟹ ⟹ 后果（★ 逐字）：★ 播头在 `0.04s`、关键帧在 `0s` 时 ⟹ ⟹ ⟹ ⟹ ⇒ ★
  
  
  //   ★ ⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ **再加一枚** ⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 两边**决策相反**
  
  
  //   ★ ⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 给它点亮了 ⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 那是**另一个真差异**。
  const exact = times.find((time) => directorKeyframeHit(time, currentTime));
  return {
    exact,
    earlier: [...times]
      .reverse()
      .find((time) => directorKeyframeEarlier(time, currentTime)),
    later: times.find((time) => directorKeyframeLater(time, currentTime)),
  };
}



// 所以按「四舍五入到 3 位后交给默认数字转字符串」处理。


// 无法一一对应，故第 2 列按 kind 取两字短名，完整 label 留在 title 上。

function directorTrackShortName(track: DirectorTimelineTrack): string {
  if (track.kind === "camera") return "机位";
  if (track.kind === "pose") return "姿势";
  if (track.kind === "group") return "分组";
  return "变换";
}

function directorTrackValueText(
  track: DirectorTimelineTrack,
  currentTime: number,
): string {
  const activeTime = track.keyframes
    .map((keyframe) => keyframe.time)
    .filter((time) => time <= currentTime + DIRECTOR_KEYFRAME_EPSILON)
    .sort((a, b) => b - a)[0];
  if (activeTime === undefined) return "";
  const atPlayhead = (time: number) =>
    Math.abs(time - activeTime) <= DIRECTOR_KEYFRAME_EPSILON;
  const position =
    track.kind === "transform"
      ? track.keyframes.find((keyframe) => atPlayhead(keyframe.time))?.value
          .position
      : track.kind === "camera"
        ? track.keyframes.find((keyframe) => atPlayhead(keyframe.time))?.value
            .transform.position
        : null;
  if (!position) return "";
  return position
    .map((value: number) => String(Number(value.toFixed(3))))
    .join(",");
}


// 46×24、12px 居中、无描边（border-width 0），值随单位切换格式——
//   s  模式：两位小数（0.00 / 10.00）
//   ms 模式：整数毫秒（0 / 10000）
// 两框连体：左框 radius 8px 0 0 8px、右框全 0。回车或失焦提交，无法解析

function TimelineTimeField({
  testId,
  ariaLabel,
  className,
  value,
  unit,
  onCommit,
}: {
  testId: "time" | "duration";
  ariaLabel: string;
  className: string;
  value: number;
  unit: DirectorTimeUnit;
  onCommit: (seconds: number) => void;
}) {
  const format = (seconds: number) =>
    unit === "s" ? seconds.toFixed(2) : String(Math.round(seconds * 1000));
  const parse = (raw: string) =>
    unit === "s" ? Number(raw) : Number(raw) / 1000;
  const [draft, setDraft] = useState(() => format(value));
  useEffect(() => {
    setDraft(format(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, unit]);
  const commit = (raw: string) => {
    const parsed = parse(raw.trim());
    if (Number.isFinite(parsed)) {
      onCommit(parsed);
    } else {
      setDraft(format(value));
    }
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      data-director-timeline-time={testId === "time" ? value.toFixed(3) : undefined}
      data-director-timeline-duration={testId === "duration" ? value.toFixed(3) : undefined}
      data-director-time-field={testId}
      data-director-time-field-unit={unit}
      aria-label={ariaLabel}
      value={draft}
      spellCheck={false}
      onChange={(event) => {
        setDraft(event.target.value);
        commit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      }}
      onBlur={() => setDraft(format(value))}
      className={cn(
        
        // `h-6 border-0 bg-white/10 px-0 text-center text-[12px] tabular-nums
        //  leading-none text-[#F7F7F7] outline-none transition-colors
        //  placeholder:text-white/30 hover:bg-white/[0.16]
        //  focus:bg-white/[0.18] focus:ring-1 focus:ring-[#5DDCFF]/70 w-[46px]`
        "h-6 w-[46px] shrink-0 border-0 bg-white/10 px-0 text-center text-[12px] tabular-nums leading-none",
        "text-[#F7F7F7] outline-none transition-colors placeholder:text-white/30",
        "hover:bg-white/[0.16] focus:bg-white/[0.18] focus:ring-1 focus:ring-[#5DDCFF]/70",
        className,
      )}
    />
  );
}

export function DirectorTimeline({
  trailing,
}: {
  /* */
  trailing?: ReactNode;
}) {
  const timeline = useDirectorStore((state) => state.timeline);
  const objects = useDirectorStore((state) => state.objects);
  const groups = useDirectorStore((state) => state.groups);
  const selectedObjectId = useDirectorStore((state) => state.selectedObjectId);
  const selectedGroupId = useDirectorStore((state) => state.selectedGroupId);
  const setTimelineTime = useDirectorStore((state) => state.setTimelineTime);
  
  const setTimelineDuration = useDirectorStore(
    (state) => state.setTimelineDuration,
  );
  const [timeUnit, setTimeUnit] = useState<DirectorTimeUnit>(
    DIRECTOR_DEFAULT_TIME_UNIT,
  );
  
  // ——工具栏整条保留，只有轨道区收起，按钮同时变成「展开时间线」。
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  
  // 拖拽把手 `absolute inset-x-0 top-0 z-40 h-2 cursor-ns-resize`，实测
  // elementFromPoint 落在把手中心命中的就是把手本身（z-40 在头行 z-30 之上，
  // 所以它盖住整条 36px 头行的上沿 8px）。拖它调时间轴总高。
  //
  
  // 字段，zoom 走同一条路）它不进持久化 schema，因此就放在组件本地，
  
  
  
  // schema），好让「动画时间轴」开关与拖拽把手操作同一份状态。
  const timelinePanelOpen = useDirectorStore((state) => state.timelinePanelOpen);
  const timelineHeight = useDirectorStore((state) => state.timelineHeight);
  const setTimelineHeight = useDirectorStore((state) => state.setTimelineHeight);
  const resizeDragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(
    null,
  );
  const beginHeightResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (timelineCollapsed) return;
    event.preventDefault();
    event.stopPropagation();
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    resizeDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: timelineHeight,
    };
  };
  const moveHeightResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // 往上拖（clientY 变小）面板变高，所以取负号
    const next = drag.startHeight - (event.clientY - drag.startY);
    setTimelineHeight(next);
  };
  const endHeightResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (resizeDragRef.current?.pointerId !== event.pointerId) return;
    resizeDragRef.current = null;
    (event.target as HTMLElement).releasePointerCapture?.(event.pointerId);
  };
  
  // 行**，对象行本身保留，时间轴总高不变（实测收起前后面板都是 130px）。
  // 与右列的「时间线最小化」（整条收起）是两个独立控件。
  const [collapsedObjects, setCollapsedObjects] = useState<
    Record<string, boolean>
  >({});
  
  // 角色或者摄像机后，可新建轨道 + 跳过/下一步）。
  
  
  
  
  const [coachDismissed, setCoachDismissed] = useState(() => {
    try {
      return window.localStorage.getItem("director-timeline-coach-dismissed") === "1";
    } catch {
      return false;
    }
  });
  
  const [guideStep, setGuideStep] = useState<number | null>(null);
  const dismissCoach = () => {
    setGuideStep(null);
    setCoachDismissed(true);
    try {
      window.localStorage.setItem("director-timeline-coach-dismissed", "1");
    } catch {
      /* storage 不可用时仅会话内收起 */
    }
  };
  
  //   `null!==eg || "1"===localStorage.getItem(标记) || !eF || 守卫() || ex(0)`
  
  //   ⟹ 因为门禁 36／575 依赖这个气泡在开台后**就在**。
  useEffect(() => {
    if (coachDismissed) return;
    setGuideStep((step) => (step === null ? 0 : step));
  }, [coachDismissed]);
  
  
  
  // ⟹ 所以要同时清掉 localStorage 标记，否则点了「使用教程」什么也不会发生
  //（那又是一枚「点了没反应」的死按钮）。
  
  useEffect(() => {
    const onOpenTutorial = () => {
      setCoachDismissed(false);
      setGuideStep(0);
      try {
        window.localStorage.removeItem("director-timeline-coach-dismissed");
      } catch {
        /* storage 不可用时仅会话内生效 */
      }
    };
    window.addEventListener("director:open-tutorial", onOpenTutorial);
    return () =>
      window.removeEventListener("director:open-tutorial", onOpenTutorial);
  }, []);
  const setTimelinePlaying = useDirectorStore(
    (state) => state.setTimelinePlaying,
  );
  
  //   末步（第 5 步）的那枚按钮是**「完成」** ⟹ 点它＝收起；
  
  const guideNext = () => {
    setGuideStep((step) => {
      if (step === null) return null;
      if (step >= DIRECTOR_TIMELINE_GUIDE_STEPS.length - 1) {
        dismissCoach();
        return null;
      }
      if (step === 3) setTimelinePlaying(true);
      return step + 1;
    });
  };
  
  //   ⟹ 用户自己点了播放 ⟹ 引导自动跳到第 5 步。
  useEffect(() => {
    if (guideStep === 3 && timeline.isPlaying) setGuideStep(4);
  }, [guideStep, timeline.isPlaying]);
  
  
  const selectedObjectKind = useDirectorStore((state) =>
    state.selectedObjectId
      ? state.objects.find((o) => o.id === state.selectedObjectId)?.kind
      : undefined,
  );
  const createTrackForSelectedObject = useDirectorStore(
    (state) => state.createTrackForSelectedObject,
  );
  const trackCreatable =
    selectedObjectKind === "character" || selectedObjectKind === "camera";
  const advanceTimeline = useDirectorStore((state) => state.advanceTimeline);
  const toggleTimelineLoop = useDirectorStore(
    (state) => state.toggleTimelineLoop,
  );
  const toggleAutoKeyframe = useDirectorStore(
    (state) => state.toggleAutoKeyframe,
  );
  const setTimelineZoom = useDirectorStore((state) => state.setTimelineZoom);
  const selectTimelineTrack = useDirectorStore(
    (state) => state.selectTimelineTrack,
  );
  const selectTimelineKeyframe = useDirectorStore(
    (state) => state.selectTimelineKeyframe,
  );
  const addTimelineTrack = useDirectorStore(
    (state) => state.addTimelineTrack,
  );
  const removeTimelineTrack = useDirectorStore(
    (state) => state.removeTimelineTrack,
  );
  const addTimelineKeyframe = useDirectorStore(
    (state) => state.addTimelineKeyframe,
  );
  const deleteTimelineKeyframe = useDirectorStore(
    (state) => state.deleteTimelineKeyframe,
  );
  const setTimelineEditorMode = useDirectorStore(
    (state) => state.setTimelineEditorMode,
  );
  const createMotionPath = useDirectorStore(
    (state) => state.createMotionPath,
  );
  const applyCameraMotionPreset = useDirectorStore(
    (state) => state.applyCameraMotionPreset,
  );
  const startMotionPathDrawing = useDirectorStore(
    (state) => state.startMotionPathDrawing,
  );
  const beginDirectorGesture = useDirectorStore(
    (state) => state.beginDirectorGesture,
  );
  const toggleMotionPathEnabled = useDirectorStore(
    (state) => state.toggleMotionPathEnabled,
  );
  const toggleMotionPathOrient = useDirectorStore(
    (state) => state.toggleMotionPathOrient,
  );
  const deleteMotionPath = useDirectorStore(
    (state) => state.deleteMotionPath,
  );
  const timelineRootRef = useRef<HTMLElement>(null);
  const timelineCanvasRef = useRef<HTMLDivElement>(null);
  const scrubCleanupRef = useRef<(() => void) | null>(null);
  const pathTriggerRef = useRef<HTMLButtonElement>(null);
  const pathMenuRef = useRef<HTMLDivElement>(null);
  const presetTriggerRef = useRef<HTMLButtonElement>(null);
  const presetPanelRef = useRef<HTMLDivElement>(null);
  const [pathMenuLeft, setPathMenuLeft] = useState<number | null>(null);
  const [presetPanelLeft, setPresetPanelLeft] = useState<number | null>(null);
  const [presetMode, setPresetMode] =
    useState<DirectorCameraMotionPresetMode>("replace");

  useEffect(() => {
    return () => {
      scrubCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!timeline.isPlaying) return;
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const deltaSeconds = Math.min((now - previous) / 1000, 0.1);
      previous = now;
      advanceTimeline(deltaSeconds);
      if (useDirectorStore.getState().timeline.isPlaying) {
        frame = window.requestAnimationFrame(tick);
      }
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [advanceTimeline, timeline.isPlaying]);

  
  // 细分**恒为 0.1s**，不随缩放改变——zoom 42 与 zoom 100 下都是 100 条刻度
  // （总时长 10s），只是间距随 zoom 线性放大（实测主刻度间距 211px @42、
  // 500px @100）。每第 10 条是主刻度（1s），带 `{n}s` 标签。
  // 竖直方向（canvas 顶为 0，2x DPR 折算回 CSS）：
  //   标签带  y 5.0 – 13.5，字色 #9d9d9d，字号约 12px（该带高 8.5px）
  //   主刻度  y 22.5 – 31.0（高 8.5px），色 #878787
  //   次刻度  y 27.5 – 31.0（高 3.5px），色 #686868
  //   标尺底 #212121，刻度带下方是轨道道底 #2a2a2a
  const ticks = useMemo(() => {
    const step = DIRECTOR_RULER_TICK_SECONDS;
    const count = Math.round(timeline.duration / step);
    return Array.from({ length: count + 1 }, (_, index) => index * step);
  }, [timeline.duration]);
  const selectedTrack =
    timeline.tracks.find((track) => track.id === timeline.selectedTrackId) ??
    null;
  const selectedPath = selectedTrack?.motionPathId
    ? timeline.motionPaths.find(
        (path) => path.id === selectedTrack.motionPathId,
      ) ?? null
    : null;
  const selectedTrackObject =
    selectedTrack?.kind === "group"
      ? undefined
      : objects.find((object) => object.id === selectedTrack?.objectId);
  
  //   854 之前只查 `characterIds` ⟹ ⟹ 混合组里「机位被锁」看不出来。
  const selectedTrackGroup =
    selectedTrack?.kind === "group"
      ? groups.find((group) => group.id === selectedTrack.groupId) ?? null
      : null;
  const selectedTrackLocked =
    selectedTrack?.kind === "group"
      ? Boolean(
          selectedTrackGroup &&
            resolveGroupMemberRefs(selectedTrackGroup).some((member) =>
              objects.some(
                (object) => object.id === member.id && object.locked,
              ),
            ),
        )
      : Boolean(selectedTrackObject?.locked);
  const cameraFollowActive = Boolean(
    selectedTrackObject?.camera?.followTargetId,
  );
  const selectedPresetApplication =
    timeline.cameraMotionPreset.application?.trackId === selectedTrack?.id
      ? timeline.cameraMotionPreset.application
      : null;
  const presetError = timeline.cameraMotionPreset.error;
  const selectedPresetError =
    presetError &&
    presetError.trackId === selectedTrack?.id &&
    presetError.mode === presetMode
      ? presetError
      : null;
  const hasSelectedObjectTrack = timeline.tracks.some(
    (track) =>
      selectedGroupId
        ? track.kind === "group" && track.groupId === selectedGroupId
        : track.objectId === selectedObjectId && track.kind !== "pose",
  );
  
  //   zoom   0  16  31   49   64   82  100
  //   标尺宽 1598 1598 1598 2473 3220 4116 5012
  // 49/64/82/100 四点严格共线，斜率 49.78 px/zoom、截距 ≈33.6px；zoom ≤ 31 时
  
  
  // 10s 这一个采样点，改总时长要写用户项目，没测）。
  
  const timelineWidth = Math.max(
    640,
    timeline.duration * (3.36 + 4.978 * timeline.zoom),
  );
  const playheadPosition =
    timeline.duration > 0
      ? (timeline.currentTime / timeline.duration) * 100
      : 0;

  
  
  // 轨道（位置），所以「按对象分组」这一步是从 DOM 结构 + 栅格列宽推断的
  // （对象行 16px/1fr/220px，轨道行 40px/36px/78px/1fr，两者不可能同层）。
  const timelineTrackGroups = useMemo(() => {
    const grouped = new Map<
      string,
      {
        key: string;
        objectId: string;
        tracks: DirectorTimelineTrack[];
        objectName: string;
      }
    >();
    for (const track of timeline.tracks) {
      const key =
        track.kind === "group"
          ? `group:${track.groupId}`
          : `object:${track.objectId}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.tracks.push(track);
        continue;
      }
      const object = objects.find((item) => item.id === track.objectId);
      const group =
        track.kind === "group"
          ? groups.find((item) => item.id === track.groupId)
          : undefined;
      grouped.set(key, {
        key,
        objectId: track.objectId,
        tracks: [track],
        objectName: object?.name ?? group?.label ?? "对象",
      });
    }
    return [...grouped.values()];
  }, [timeline.tracks, objects, groups]);

  
  
  
  const playheadGroupKey = useMemo(() => {
    const owning = timelineTrackGroups.find((group) =>
      group.tracks.some((track) => track.id === timeline.selectedTrackId),
    );
    return (owning ?? timelineTrackGroups[0])?.key ?? null;
  }, [timelineTrackGroups, timeline.selectedTrackId]);

  useEffect(() => {
    if (pathMenuLeft === null) return;
    const close = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (pathMenuRef.current?.contains(target) ||
          pathTriggerRef.current?.contains(target))
      ) {
        return;
      }
      setPathMenuLeft(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPathMenuLeft(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [pathMenuLeft]);

  useEffect(() => {
    if (presetPanelLeft === null) return;
    const close = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (presetPanelRef.current?.contains(target) ||
          presetTriggerRef.current?.contains(target))
      ) {
        return;
      }
      setPresetPanelLeft(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPresetPanelLeft(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [presetPanelLeft]);

  const togglePathMenu = () => {
    if (cameraFollowActive) return;
    setPresetPanelLeft(null);
    if (pathMenuLeft !== null) {
      setPathMenuLeft(null);
      return;
    }
    const root = timelineRootRef.current?.getBoundingClientRect();
    const trigger = pathTriggerRef.current?.getBoundingClientRect();
    if (!root || !trigger) return;
    setPathMenuLeft(
      Math.max(8, Math.min(trigger.left - root.left, root.width - 176)),
    );
  };

  
  //
  // 事实（探针 C，1440 宽 × 900/844/800/720/700/640/600/540 八档）：
  // 菜单盒顶恒为 `视口高 − 141`、高 204，底边恒为 `视口高 + 63` —— 也就是
  // 「圆环路径」「矩形路径」这两枚在**任何视口高度下都在屏幕外**，
  
  // 而它挂在一条贴底、高约 181 的时间轴之下 40px 处，纵向根本没有落脚点。
  //
  // 修法与既有的水平钳制同一口径：8px 安全边，越界多少上移多少，**不越界就
  // 一个像素都不动**（所以宽视口下的几何与 590 之前的读数完全一致）。
  // 这里量的是实际渲染高度而不是写死 204 —— 菜单是内容驱动的，写死会在改
  
  //
  // 直接写 `style.top` 而不用 state：`useLayoutEffect` 里同步 setState 会触发
  // 级联渲染（`react-hooks/set-state-in-effect` 也会拦），而这本来就是一个
  // 「量出的布局值写回 DOM」的场景。className 里的 `top-10` 保留为测量前的
  // 默认值，越界时才由 effect 改写；不越界就把 inline style 撤掉，让默认值
  // 始终只有一个来源。
  useLayoutEffect(() => {
    const menu = pathMenuRef.current;
    const root = timelineRootRef.current;
    if (pathMenuLeft === null || !menu || !root) return;
    const clamp = () => {
      // 绝对定位的包含块是**padding box 而不是 border box**，而时间轴根有
      // `border-t border-white/10` 的 1px 上边框 —— 这个 `absolute` 下拉的
      // 原点在根的 top 之下 1px。直接拿 getBoundingClientRect().top 当原点
      // 会整整差一个边框宽：实测 `root.top 718 + top(-30) = 688`，而渲染出来
      // 是 689，于是底边落在 `视口高 − 7` 够不到 8px 安全边，被本批自己的
      // `fit-in-viewport` 以 `overflow b1` 抓住。探针 /tmp/dbg626d.py。
      const borderTop = parseFloat(getComputedStyle(root).borderTopWidth) || 0;
      const overflow =
        root.getBoundingClientRect().top +
        borderTop +
        PATH_MENU_TOP +
        // 用 getBoundingClientRect 而不是 offsetHeight：与任何按 rect 量的
        // 几何断言保持同一测量基准。
        menu.getBoundingClientRect().height -
        (window.innerHeight - 8);
      menu.style.top = overflow > 0 ? `${PATH_MENU_TOP - overflow}px` : "";
    };
    clamp();
    // 时间轴高度可调、视口可缩放，两个都会改这条下拉该落在哪
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [pathMenuLeft, timelineHeight, timelineCollapsed]);

  
  // （`directorStore.ts:99-100`、`5506-5512`），从来没有拿它和可用纵向空间
  // 比过。实测（`/tmp/dbg630b.py`、`/tmp/dbg630c.py`）：1440x360 的窗口配
  // 420 的时间轴，面板底边落在 y=508 —— 窗口只有 360，**超出 148px**。面板
  // 是 `flexShrink=0` + `overflow-visible`（为了不裁掉那些绝对定位的下拉），
  // 工作区是 `fixed inset-0` 不滚动，于是超出的部分直接在屏幕外；同时顶边
  // 被顶到 y=88，**3D 视口塌成 0 高**。
  //
  // 修法沿用 626 立的「不许超出窗口」惯例（路径菜单在上面那段、rail 子菜单
  // 都是 `window.innerHeight − 8`），但**安全边取 0 而不是 8**：8px 那条是给
  // **浮层**留抓取余量的，贴底面板本来就该贴住窗口下沿，套上 8 会把 613 在
  
  // 像素不动**（不越界时根本不调 `setTimelineHeight`）—— 默认 182 逐像素不变。
  //
  // 不发明最小视口高：视口能不能被拖到 0 高是**产品决定**，不是能从几何推出
  // 的（与 628 对第一族的处置同一条纪律）。本批只保证面板不越界。
  // 已知边界：窗口矮于 88 + MIN(88) = 176 时，store 自己的 MIN 会把值顶回
  // 88，面板仍会越界 —— 那种窗口下时间轴与视口无法共存，不是钳制能解决的。
  useLayoutEffect(() => {
    if (timelineCollapsed) return;
    const fit = () => {
      const root = timelineRootRef.current;
      if (!root) return;
      const overflow = root.getBoundingClientRect().bottom - window.innerHeight;
      if (overflow > 0) setTimelineHeight(timelineHeight - overflow);
    };
    fit();
    // 窗口变矮也要重新钳：魔数上限 420 在一个 360 高的窗口里根本放不下，
    // 而只钳 store 值不会处理「窗口后来被拖矮」这一路。
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [timelineHeight, timelineCollapsed]);

  const togglePresetPanel = () => {
    if (selectedTrack?.kind !== "camera" || cameraFollowActive) return;
    if (presetPanelLeft !== null) {
      setPresetPanelLeft(null);
      return;
    }
    const root = timelineRootRef.current?.getBoundingClientRect();
    const trigger = presetTriggerRef.current?.getBoundingClientRect();
    if (!root || !trigger) return;
    setPathMenuLeft(null);
    setPresetPanelLeft(
      Math.max(8, Math.min(trigger.left - root.left, root.width - 312)),
    );
  };

  const seekFromClientX = (clientX: number) => {
    const element = timelineCanvasRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const progress = Math.min(
      Math.max((clientX - rect.left) / rect.width, 0),
      1,
    );
    setTimelineTime(progress * timeline.duration);
  };

  const beginScrub = (event: ReactPointerEvent<HTMLElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-director-keyframe-id]")
    ) {
      return;
    }
    event.preventDefault();
    setTimelinePlaying(false);
    seekFromClientX(event.clientX);

    const target = event.currentTarget;
    const pointerId = event.pointerId;
    let active = true;
    const handleMove = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      seekFromClientX(pointerEvent.clientX);
    };
    const cleanup = () => {
      if (!active) return;
      active = false;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      target.removeEventListener("lostpointercapture", handleLostPointerCapture);
      if (target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
      if (scrubCleanupRef.current === cleanup) {
        scrubCleanupRef.current = null;
      }
    };
    const handleUp = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId === pointerId) cleanup();
    };
    const handleCancel = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId === pointerId) cleanup();
    };
    const handleBlur = () => cleanup();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") cleanup();
    };
    const handleLostPointerCapture = () => cleanup();

    scrubCleanupRef.current?.();
    scrubCleanupRef.current = cleanup;
    target.setPointerCapture(pointerId);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    target.addEventListener("lostpointercapture", handleLostPointerCapture);
  };

  
  
  // 语义取「开关整条时间轴面板的可见性」——这是按钮名 + aria-pressed 开态 +
  
  // （点它可能改用户真实工程），所以不声称其确切结果。这里落成一个真实可用
  // 的开关，而不是一个不工作的按钮。
  //
  // 与「时间线最小化」（182 -> 88，面板仍在）是两个独立语义，互不影响。
  if (!timelinePanelOpen) return null;

  return (
    <section
      ref={timelineRootRef}
      data-director-timeline
      data-director-timeline-mode={timeline.editorMode}
      data-director-timeline-collapsed={timelineCollapsed ? "true" : "false"}
      data-director-timeline-height={timelineCollapsed ? 88 : timelineHeight}
      className={cn(
        
        //   pointer-events-auto.relative.flex.w-full.min-w-0.flex-col
        //   .overflow-hidden.rounded-tl-none.rounded-tr-none
        //   .border-t.border-white/10.bg-[#1f1f1f].text-white
        //   .shadow-[0_-18px_48px_rgba(0,0,0,0.24)].backdrop-blur-xl
        
        // ——时间轴上有若干绝对定位的下拉/浮层（轨道右键菜单、曲线编辑器等）
        // 依赖不被裁切；改 hidden 要连带把这些浮层 portal 出去，超出本批范围。
        // 记录在案，不假装一致。
        //
        
        // 带 `backdrop-blur-xl` —— **backdrop-filter 会创建层叠上下文**，于是
        // 导出面板的 `z-50` 被关在这个上下文里、再也够不到外面的列；而本
        // section 自身 `z-index: auto`，输给了列的 z-30。症状是导出面板向上
        // 弹出后，其「比例」三枚按钮被属性面板的字段行盖住点不动
        
        // 布局上时间轴与属性面板列并不重叠（各自占一格），所以抬到 z-40
        // 不改变版面，只让面板/菜单类浮层能盖住右列。
        "z-40 pointer-events-auto relative flex w-full min-w-0 shrink-0 flex-col overflow-visible rounded-tl-none rounded-tr-none border-t border-white/10 bg-[#1f1f1f] text-white shadow-[0_-18px_48px_rgba(0,0,0,0.24)] backdrop-blur-xl max-[899px]:h-[176px]",
        /* */
        "max-[899px]:z-[210]",
        
        //
        
        // strip 注释），所以收起态要留出第二行的 36px —— 否则 88 − 36 − 36
        // 只剩 16px 轨道区。124 = 36（第一行）+ 36（第二行）+ 52（轨道条，
        
        
        timelineCollapsed
          ? cn("h-[88px]", "max-[899px]:h-[124px]")
          : cn(
              "h-[182px]",
              timelineHeight !== DIRECTOR_TIMELINE_DEFAULT_HEIGHT && "h-auto",
            ),
      )}
      style={
        timelineCollapsed || timelineHeight === DIRECTOR_TIMELINE_DEFAULT_HEIGHT
          ? undefined
          : { height: timelineHeight }
      }
    >
      
      <div
        data-director-timeline-resize-handle
        aria-label="拖动调整时间轴高度"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={beginHeightResize}
        onPointerMove={moveHeightResize}
        onPointerUp={endHeightResize}
        onPointerCancel={endHeightResize}
        className="absolute inset-x-0 top-0 z-40 h-2 cursor-ns-resize"
      />
      
      
      <DirectorTimelineGuide
        step={guideStep}
        onNext={guideNext}
        onSkip={dismissCoach}
      />
      
      <header
        data-director-timeline-controls
        className="flex h-9 shrink-0 items-center gap-0 border-b border-white/[0.07] px-2 py-1 pr-[260px] max-[899px]:pr-2"
      >
        
        <div
          data-director-timeline-controls-scroll
          className="flex min-w-0 flex-1 items-center gap-0 overflow-x-auto"
          >
          <button
            type="button"
            data-director-playback
            
            
            data-director-timeline-guide-target="play"
            aria-label={timeline.isPlaying ? "暂停" : "播放"}
            title={timeline.isPlaying ? "暂停" : "播放"}
            aria-pressed={timeline.isPlaying}
            onClick={() => setTimelinePlaying(!timeline.isPlaying)}
            className="flex h-6 w-[26px] shrink-0 items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          >
            
            <span
              data-director-timeline-guide-icon="true"
              className="flex items-center justify-center"
            >
              {timeline.isPlaying ? <Pause size={14} /> : <Play size={14} />}
            </span>
          </button>
          
          
          <button
            type="button"
            data-director-auto-keyframe
            aria-label="自动帧"
            title="自动帧"
            aria-pressed={timeline.autoKeyframe}
            onClick={toggleAutoKeyframe}
            className={cn(
              "flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-white/80 transition-colors hover:bg-white/10 hover:text-white",
              timeline.autoKeyframe && "bg-white/10 text-white",
            )}
          >
            
            <Timer size={14} />
          </button>
          <button
            type="button"
            data-director-loop
            aria-label="循环播放"
            title="循环播放"
            aria-pressed={timeline.loop}
            onClick={toggleTimelineLoop}
            className={cn(
              "flex h-6 w-[26px] shrink-0 items-center justify-center rounded-md text-[12px] leading-none transition-colors",
              timeline.loop
                ? "bg-white/10 text-neutral-50"
                : "text-white/80 hover:bg-white/10 hover:text-white",
            )}
          >
            <Repeat2 size={14} />
          </button>
          
          <div className="ml-1 flex shrink-0 items-center gap-px">
          <TimelineTimeField
            testId="time"
            ariaLabel="播放头位置"
            className="rounded-l-lg"
            value={timeline.currentTime}
            unit={timeUnit}
            onCommit={(seconds) =>
              setTimelineTime(Math.min(Math.max(seconds, 0), timeline.duration))
            }
          />
          <TimelineTimeField
            testId="duration"
            ariaLabel="总时长"
            className=""
            value={timeline.duration}
            unit={timeUnit}
            onCommit={setTimelineDuration}
          />
          <button
            type="button"
            data-director-time-unit
            aria-label={timeUnit === "s" ? "切换时间单位为 ms" : "切换时间单位为 s"}
            title={timeUnit === "s" ? "切换时间单位为 ms" : "切换时间单位为 s"}
            onClick={() => setTimeUnit((unit) => (unit === "s" ? "ms" : "s"))}
            className="flex h-6 w-[33px] shrink-0 items-center justify-center rounded-r-lg bg-white/10 px-2 text-[12px] tabular-nums leading-none text-[#F7F7F7] transition-colors hover:bg-white/[0.16] hover:text-white"
          >
            {timeUnit}
          </button>
          </div>
          <button
            type="button"
            data-director-add-track
            
            
            // 禁用提示（含 coachmark 指引），二者并存。
            
            // 13px），可及名才是那句前置条件提示——两者并存，不是二选一。
            aria-label="选中角色、道具或分组后建立轨道"
            title={
              trackCreatable
                ? "新建轨道"
                : "请选择一个角色或者摄像机后，可新建轨道"
            }
            disabled={!trackCreatable}
            onClick={() => createTrackForSelectedObject()}
            className={cn(
              /* */
              "ml-[15px] flex h-6 w-[82px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-[13px] leading-none transition-colors",
              trackCreatable
                ? "text-[#bcbcbc] hover:bg-white/[0.06] hover:text-white"
                : "text-[#525252]",
            )}
          >
            
            <span
              data-director-timeline-guide-target="add-track"
              data-director-timeline-guide-icon="true"
              className="flex items-center justify-center"
            >
              <Plus size={13} />
            </span>
            新建轨道
          </button>
          
          <button
            ref={presetTriggerRef}
            type="button"
            data-director-camera-preset-trigger
            disabled={selectedTrack?.kind !== "camera" || cameraFollowActive}
            title={
              cameraFollowActive
                ? "跟随目标时不可使用预设运镜"
                : undefined
            }
            aria-expanded={presetPanelLeft !== null}
            onClick={togglePresetPanel}
            className="flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#a7a7a7] hover:bg-white/[0.06] hover:text-white disabled:text-[#4f4f4f]"
          >
            <Camera size={13} />
            预设运镜
          </button>
          {cameraFollowActive && selectedTrack?.kind === "camera" ? (
            <span
              data-director-camera-preset-error
              className="shrink-0 text-[10px] text-[#c9a36c]"
            >
              跟随目标时不可使用预设运镜
            </span>
          ) : null}
          <button
            ref={pathTriggerRef}
            type="button"
            data-director-create-motion-path
            disabled={
              !selectedTrack ||
              selectedTrack.kind === "pose" ||
              selectedTrack.kind === "group" ||
              cameraFollowActive ||
              selectedTrackLocked
            }
            title={
              cameraFollowActive
                ? "请先关闭机位跟随，再绘制轨迹"
                : undefined
            }
            aria-expanded={pathMenuLeft !== null}
            onClick={togglePathMenu}
            className="flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#a7a7a7] hover:bg-white/[0.06] hover:text-white disabled:text-[#4f4f4f]"
          >
            <Route size={13} />
            创建运动轨迹
          </button>
          {cameraFollowActive ? (
            <span
              data-director-camera-follow-conflict
              className="shrink-0 text-[10px] text-[#c9a36c]"
            >
              请先关闭机位跟随，再绘制轨迹
            </span>
          ) : null}
          <button
            type="button"
            data-director-open-curve-editor
            disabled={!selectedTrack || selectedTrackLocked}
            aria-pressed={timeline.editorMode === "curve"}
            onClick={() => setTimelineEditorMode("curve")}
            className={cn(
              "flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#a7a7a7] hover:bg-white/[0.06] hover:text-white disabled:text-[#4f4f4f]",
              timeline.editorMode === "curve" &&
                "bg-white/[0.07] text-[#5ddcff]",
            )}
          >
            <ChartSpline size={13} />
            曲线编辑器
          </button>
          {selectedPath ? (
            <>
              <button
                type="button"
                data-director-motion-path-enabled={selectedPath.id}
                aria-label="启用曲线"
                title="启用曲线"
                aria-pressed={selectedPath.enabled}
                disabled={selectedTrackLocked}
                onClick={() => toggleMotionPathEnabled(selectedPath.id)}
                className={cn(
                  "flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#777] hover:bg-white/[0.06] hover:text-white",
                  selectedPath.enabled && "bg-white/[0.07] text-[#5ddcff]",
                )}
              >
                <Route size={13} />
                启用曲线
              </button>
              {selectedTrack?.kind === "transform" ? (
                <button
                  type="button"
                  data-director-motion-path-orient={selectedPath.id}
                  aria-label="绑定对象沿路径朝向"
                  title="绑定对象沿路径朝向"
                  aria-pressed={selectedPath.orientToPath}
                  disabled={selectedTrackLocked}
                  onClick={() => toggleMotionPathOrient(selectedPath.id)}
                  className={cn(
                    "flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#777] hover:bg-white/[0.06] hover:text-white",
                    selectedPath.orientToPath &&
                      "bg-white/[0.07] text-[#5ddcff]",
                  )}
                >
                  <Waypoints size={13} />
                  沿路径朝向
                </button>
              ) : null}
              <button
                type="button"
                data-director-delete-motion-path={selectedPath.id}
                aria-label="删除曲线"
                title="删除曲线"
                disabled={selectedTrackLocked}
                onClick={() => deleteMotionPath(selectedPath.id)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#777] hover:bg-white/[0.06] hover:text-[#f08d8d]"
              >
                <Trash2 size={13} />
              </button>
            </>
          ) : null}
          
          <button
            type="button"
            data-director-add-track-manual
            disabled={
              (!selectedObjectId && !selectedGroupId) ||
              hasSelectedObjectTrack ||
              selectedTrackLocked
            }
            onClick={() => addTimelineTrack()}
            className="flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#a7a7a7] hover:bg-white/[0.06] hover:text-white disabled:text-[#4f4f4f]"
          >
            <Plus size={13} />
            轨道
          </button>
          
          <button
            type="button"
            data-director-remove-track
            aria-label={`移除${selectedTrack?.label ?? ""}轨道`}
            title="移除轨道"
            disabled={!selectedTrack || selectedTrackLocked}
            onClick={() => removeTimelineTrack()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#777] hover:bg-white/[0.06] hover:text-[#f08d8d] disabled:text-[#3f3f3f]"
          >
            <Trash2 size={13} />
          </button>
          
          <button
            type="button"
            data-director-add-keyframe
            disabled={!selectedTrack || selectedTrackLocked}
            onClick={() => addTimelineKeyframe()}
            className="flex h-7 shrink-0 items-center gap-1 rounded px-2 text-[11px] text-[#a7a7a7] hover:bg-white/[0.06] hover:text-white disabled:text-[#4f4f4f]"
          >
            <DiamondPlus size={13} />
            添加关键帧
          </button>
          <button
            type="button"
            data-director-delete-keyframe
            aria-label="删除关键帧"
            title="删除关键帧"
            disabled={!timeline.selectedKeyframeId || selectedTrackLocked}
            onClick={() => deleteTimelineKeyframe()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#777] hover:bg-white/[0.06] hover:text-[#f08d8d] disabled:text-[#3f3f3f]"
          >
            <Trash2 size={13} />
          </button>
          <span className="mx-1 h-5 w-px shrink-0 bg-white/10" />
        </div>
      </header>

      
      <div
        data-director-timeline-strip-right
        className={cn(
          "absolute right-0 top-0 z-30 flex h-9 items-center gap-2 bg-[#212121] pr-2",
          /* */
          "max-[899px]:static max-[899px]:z-[45] max-[899px]:w-full max-[899px]:justify-between max-[899px]:pl-2",
        )}
      >
        
        <div
          data-director-timeline-zoom-cluster
          className="flex h-9 w-[120px] shrink-0 items-center gap-2 border-l border-white/[0.08] bg-[#212121] px-2"
        >
          <div className="relative h-4 min-w-0 flex-1">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/40"
            >
              <div
                className="h-full rounded-full bg-[#F7F7F7]"
                style={{ width: `${timeline.zoom}%` }}
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 h-3 w-3 rounded-full border border-[#F7F7F7] bg-[#F7F7F7]"
              style={{
                left: `${timeline.zoom}%`,
                transform: `translate(${timeline.zoom === 0 ? "0%" : "-50%"}, -50%)`,
              }}
            />
            <input
              type="range"
              aria-label="时间轴缩放"
              title="时间轴缩放"
              data-director-timeline-zoom
              min="0"
              max="100"
              value={timeline.zoom}
              onChange={(event) =>
                setTimelineZoom(Number(event.currentTarget.value))
              }
              className="absolute inset-x-0 top-1/2 m-0 h-6 w-full -translate-y-1/2 cursor-pointer appearance-none bg-transparent opacity-0"
            />
          </div>
          
          <button
            type="button"
            data-director-timeline-collapse
            aria-label={timelineCollapsed ? "展开时间线" : "时间线最小化"}
            title={timelineCollapsed ? "展开时间线" : "时间线最小化"}
            aria-pressed={timelineCollapsed}
            onClick={() => setTimelineCollapsed((collapsed) => !collapsed)}
            className="group relative flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-white/65 transition-colors hover:bg-white/10 hover:text-white"
          >
            {timelineCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span className="hidden" aria-hidden="true" />
          </button>
        </div>
        {trailing}
      </div>

      {presetPanelLeft !== null ? (
        <div
          ref={presetPanelRef}
          data-director-camera-preset-panel
          data-director-camera-preset-panel-mode={presetMode}
          className="absolute bottom-full z-50 max-h-[calc(100vh-88px)] w-[304px] max-w-[calc(100%-16px)] overflow-hidden rounded border border-white/[0.1] bg-[#202020] shadow-[0_16px_38px_rgba(0,0,0,0.48)]"
          style={{ left: presetPanelLeft }}
        >
          <header className="flex h-10 items-center border-b border-white/[0.07] px-3">
            <Camera size={14} className="text-[#66d9f4]" />
            <h3 className="ml-2 text-[11px] font-medium text-[#dedede]">
              预设运镜
            </h3>
            <span className="ml-auto text-[9px] text-[#5f5f5f]">预设</span>
            <button
              type="button"
              aria-label="关闭预设运镜"
              title="关闭"
              onClick={() => setPresetPanelLeft(null)}
              className="ml-1 flex h-7 w-7 items-center justify-center rounded text-[#727272] hover:bg-white/[0.06] hover:text-white"
            >
              <X size={13} />
            </button>
          </header>

          <div className="max-h-[calc(100vh-136px)] overflow-y-auto p-3">
            <div
              data-director-camera-preset-mode={presetMode}
              className="grid h-8 grid-cols-2 gap-1 rounded border border-white/[0.08] bg-[#181818] p-0.5"
            >
              {(
                [
                  ["replace", "替换运镜"],
                  ["append", "追加运镜"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  data-director-camera-preset-mode-option={mode}
                  aria-pressed={presetMode === mode}
                  onClick={() => setPresetMode(mode)}
                  className={cn(
                    "rounded text-[10px] text-[#818181] hover:text-white",
                    presetMode === mode &&
                      "bg-[#303030] text-[#6eddf6]",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {DIRECTOR_CAMERA_MOTION_PRESETS.map((preset) => {
                const active =
                  selectedPresetApplication?.preset === preset.id &&
                  selectedPresetApplication.mode === presetMode;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-director-camera-preset-option={preset.id}
                    aria-pressed={active}
                    onClick={() =>
                      applyCameraMotionPreset(
                        preset.id,
                        presetMode,
                        selectedTrack?.id,
                      )
                    }
                    className={cn(
                      "flex h-8 min-w-0 items-center justify-center gap-1.5 rounded border border-white/[0.07] bg-[#252525] px-2 text-[10px] text-[#9b9b9b] hover:border-white/[0.14] hover:text-white",
                      active &&
                        "border-[#65d9f4]/35 bg-[#0c6579]/20 text-[#78e0f7]",
                    )}
                  >
                    {preset.id === "orbit" ? (
                      <Circle size={12} />
                    ) : preset.id === "half-arc" ? (
                      <Waypoints size={12} />
                    ) : preset.id === "spiral-up" ? (
                      <Route size={12} />
                    ) : (
                      <Move3D size={12} />
                    )}
                    <span className="truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-2 min-h-8 border-t border-white/[0.07] pt-2">
              {selectedPresetError ? (
                <p
                  data-director-camera-preset-error
                  className="text-[9px] leading-4 text-[#d5a86d]"
                >
                  {selectedPresetError.message}
                </p>
              ) : selectedPresetApplication ? (
                <p
                  data-director-camera-preset-status
                  data-preset={selectedPresetApplication.preset}
                  data-mode={selectedPresetApplication.mode}
                  data-start-time={selectedPresetApplication.startTime}
                  data-end-time={selectedPresetApplication.endTime}
                  data-keyframe-count={
                    selectedPresetApplication.generatedKeyframeIds.length
                  }
                  className="text-[9px] leading-4 text-[#72d995]"
                >
                  {selectedPresetApplication.mode === "replace"
                    ? "替换运镜"
                    : "追加运镜"}
                  {" · "}
                  {
                    DIRECTOR_CAMERA_MOTION_PRESETS.find(
                      (item) =>
                        item.id === selectedPresetApplication.preset,
                    )?.label
                  }
                </p>
              ) : (
                <p className="text-[9px] leading-4 text-[#5f5f5f]">预设</p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {pathMenuLeft !== null ? (
        <div
          ref={pathMenuRef}
          data-director-motion-path-menu
          className="absolute top-10 z-50 w-44 border border-white/[0.1] bg-[#232323] p-1 shadow-[0_12px_30px_rgba(0,0,0,0.42)]"
          style={{ left: pathMenuLeft }}
        >
          <div
            data-director-motion-path-free-draw
            className="px-2 pb-1 pt-1.5 text-[10px] text-[#626262]"
          >
            自由绘制
          </div>
          {[
            {
              tool: "pencil" as const,
              label: "铅笔路径",
              Icon: Pencil,
            },
            {
              tool: "pen" as const,
              label: "钢笔路径",
              Icon: PenTool,
            },
          ].map(({ tool, label, Icon }) => (
            <button
              key={tool}
              type="button"
              data-director-motion-path-draw-tool={tool}
              disabled={selectedTrackLocked}
              onClick={() => {
                startMotionPathDrawing(tool);
                const draft =
                  useDirectorStore.getState().timeline.motionPathDraft;
                if (draft) {
                  beginDirectorGesture({
                    commandKind: "path-draw",
                    targetId: draft.trackId,
                    fieldScope: draft.tool,
                  });
                }
                setPathMenuLeft(null);
              }}
              className="flex h-8 w-full items-center gap-2 px-2 text-left text-[11px] text-[#bcbcbc] hover:bg-white/[0.06] hover:text-white"
            >
              <Icon size={13} className="text-[#777]" />
              {label}
            </button>
          ))}
          <div className="mx-2 my-1 h-px bg-white/[0.07]" />
          {[
            {
              preset: "line" as const,
              label: "直线路径",
              Icon: Minus,
            },
            {
              preset: "ring" as const,
              label: "圆环路径",
              Icon: Circle,
            },
            {
              preset: "rectangle" as const,
              label: "矩形路径",
              Icon: RectangleHorizontal,
            },
          ].map(({ preset, label, Icon }) => (
            <button
              key={preset}
              type="button"
              data-director-motion-path-preset={preset}
              
              
              data-director-timeline-guide-target={
                preset === "ring" ? "motion-preset-ring" : undefined
              }
              disabled={selectedTrackLocked}
              onClick={() => {
                createMotionPath(preset);
                setPathMenuLeft(null);
              }}
              className="flex h-8 w-full items-center gap-2 px-2 text-left text-[11px] text-[#bcbcbc] hover:bg-white/[0.06] hover:text-white"
            >
              <Icon size={13} className="text-[#777]" />
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {timeline.editorMode === "curve" ? (
        <DirectorCurveEditor />
      ) : (
      <div className="flex min-h-0 min-w-0 flex-1 gap-[2px]">
        
        
        <div
          data-director-timeline-track-list
          className="w-[320px] shrink-0 overflow-y-auto bg-[#1f1f1f] max-[899px]:w-[220px]"
        >
          
          <div className="h-9 shrink-0 bg-[#1f1f1f]" aria-hidden="true" />
          {timeline.tracks.length === 0 ? (
            <div className="px-3 py-6 text-center text-[11px] text-[#555]">
              选择对象后新建轨道
            </div>
          ) : (
            timelineTrackGroups.map((group) => {
              const collapsed = collapsedObjects[group.key] === true;
              const cameraTrack = group.tracks.find(
                (track) => track.kind === "camera",
              );
              const groupSelected = group.tracks.some(
                (track) => track.id === timeline.selectedTrackId,
              );
              return (
                <div key={group.key} data-director-object-group={group.key}>
                  
                  <div
                    data-director-timeline-object-row={group.objectId}
                    data-director-timeline-object-selected={groupSelected ? "true" : "false"}
                    className="group relative grid h-8 items-center gap-1 px-2 text-[12px] text-[#F7F7F7] transition-colors"
                    style={{
                      gridTemplateColumns: "16px minmax(0,1fr) 220px",
                    }}
                  >
                    
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute inset-x-0 inset-y-0",
                        groupSelected ? "bg-[rgba(60,181,204,0.25)]" : "bg-white/10",
                      )}
                    />
                    <button
                      type="button"
                      aria-label={collapsed ? "展开属性" : "收起属性"}
                      aria-expanded={!collapsed}
                      onClick={() =>
                        setCollapsedObjects((current) => ({
                          ...current,
                          [group.key]: !collapsed,
                        }))
                      }
                      className="group relative z-[1] flex h-5 w-5 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <ChevronRight
                        className={cn(
                          "h-[5px] w-[5px] transition-transform",
                          !collapsed && "rotate-90",
                        )}
                      />
                      <span className="hidden" aria-hidden="true" />
                    </button>
                    <div
                      role="button"
                      tabIndex={0}
                      title={group.objectName}
                      data-director-timeline-object-name={group.objectId}
                      onClick={() => selectTimelineTrack(group.tracks[0].id)}
                      className="relative z-[1] min-w-0 cursor-pointer truncate text-left font-medium text-[#F7F7F7] transition-colors hover:text-white"
                    >
                      <span className="truncate">{group.objectName}</span>
                    </div>
                    <div className="relative z-[1] flex min-w-0 items-center justify-end gap-1">
                      {cameraTrack ? (
                        <button
                          type="button"
                          data-director-track-draw-trail={cameraTrack.id}
                          
                          
                          data-director-timeline-guide-target="draw-trajectory"
                          aria-label="绘制轨迹"
                          aria-pressed={Boolean(cameraTrack.motionPathId)}
                          onClick={() => {
                            selectTimelineTrack(cameraTrack.id);
                            togglePathMenu();
                          }}
                          className={cn(
                            "flex h-6 w-fit min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[13px] leading-none transition-colors",
                            cameraTrack.motionPathId
                              ? "bg-[#23393D] text-[#5ddcff]"
                              : "text-[#5ddcff] hover:bg-[#23393D]",
                          )}
                        >
                          <Route size={14} className="shrink-0" />
                          <span className="min-w-0 truncate">绘制轨迹</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {collapsed
                    ? null
                    : group.tracks.map((track) => {
                        const selected =
                          track.id === timeline.selectedTrackId;
                        const keyframeState =
                          directorTrackKeyframeState(
                            track,
                            timeline.currentTime,
                          );
                        return (
                          <div
                            key={track.id}
                            data-director-track-label={track.id}
                            data-director-track-row={track.id}
                            data-director-track-row-kind={track.kind}
                            data-director-track-row-selected={selected ? "true" : "false"}
                            
                            // `rgba(60,181,204,0.1)`，未选中是 `bg-transparent`
                            // + `hover:bg-white/[0.04]`；文字色恒为 #A8A8A8，
                            
                            
                            className={cn(
                              "group relative grid h-8 items-center gap-1 px-2 text-[12px] text-[#A8A8A8] transition-colors hover:bg-white/[0.04] max-[899px]:[grid-template-columns:32px_36px_78px_minmax(0,1fr)]",
                              selected ? "bg-[rgba(60,181,204,0.1)]" : "bg-transparent",
                            )}
                            style={{
                              gridTemplateColumns: "40px 36px 78px minmax(0,1fr)",
                            }}
                          >
                            
                            <span
                              aria-hidden="true"
                              className="relative h-full w-10"
                            >
                              <span
                                className="absolute left-5 top-0 w-px"
                                style={{
                                  bottom: "50%",
                                  background: selected
                                    ? "rgba(7,184,221,0.4)"
                                    : "#363636",
                                }}
                              />
                              <span
                                className="absolute left-5 top-1/2 h-px w-4"
                                style={{
                                  background: selected
                                    ? "rgba(7,184,221,0.4)"
                                    : "#363636",
                                }}
                              />
                            </span>
                            <div
                              role="button"
                              tabIndex={0}
                              title={track.label}
                              onClick={() => selectTimelineTrack(track.id)}
                              className="relative z-[1] min-w-0 cursor-pointer truncate text-left font-medium text-[#F7F7F7] transition-colors hover:text-white"
                            >
                              <span className="truncate">
                                {directorTrackShortName(track)}
                              </span>
                            </div>
                            <div className="flex h-6 shrink-0 items-center justify-center gap-0.5">
                              <button
                                type="button"
                                aria-label="上一关键帧"
                                disabled={keyframeState.earlier === undefined}
                                onClick={() => {
                                  selectTimelineTrack(track.id);
                                  if (keyframeState.earlier !== undefined) {
                                    setTimelineTime(keyframeState.earlier);
                                  }
                                }}
                                className="group relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:text-white/25 disabled:hover:bg-transparent"
                              >
                                <ChevronLeft className="h-[5px] w-[5px]" />
                                <span className="hidden" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={
                                  keyframeState.exact === undefined
                                    ? "当前帧无关键帧"
                                    : "当前帧有关键帧"
                                }
                                aria-pressed={keyframeState.exact !== undefined}
                                onClick={() => {
                                  selectTimelineTrack(track.id);
                                  
                                  
                                  //   ★ 之前这里是 1e-3 ⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ ⟹ 差 50 倍。
                                  const keyframe = track.keyframes.find((item) =>
                                    directorKeyframeHit(
                                      item.time,
                                      timeline.currentTime,
                                    ),
                                  );
                                  if (keyframe) {
                                    deleteTimelineKeyframe(keyframe.id);
                                  } else {
                                    addTimelineKeyframe(track.id);
                                  }
                                }}
                                className="group relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:text-white/25 disabled:hover:bg-transparent"
                              >
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "h-[9px] w-[9px] rotate-45 rounded-[2px] border transition-colors",
                                    keyframeState.exact === undefined
                                      ? "border-white/30"
                                      : "border-[#A8A8A8] bg-[#A8A8A8]",
                                  )}
                                />
                                <span className="hidden" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label="下一关键帧"
                                disabled={keyframeState.later === undefined}
                                onClick={() => {
                                  selectTimelineTrack(track.id);
                                  if (keyframeState.later !== undefined) {
                                    setTimelineTime(keyframeState.later);
                                  }
                                }}
                                className="group relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:text-white/25 disabled:hover:bg-transparent"
                              >
                                <ChevronRight className="h-[5px] w-[5px]" />
                                <span className="hidden" aria-hidden="true" />
                              </button>
                            </div>
                            <span
                              data-director-track-value={track.id}
                              className="relative z-[1] truncate text-right text-[13px] tabular-nums"
                            >
                              {directorTrackValueText(
                                track,
                                timeline.currentTime,
                              )}
                            </span>
                          </div>
                        );
                      })}
                </div>
              );
            })
          )}
        </div>

        {!timelineCollapsed ? (
        /* */
        <div className="relative min-w-0 flex-1 bg-[#1f1f1f]">
          <div className="tiny-scrollbar h-full min-w-0 overflow-x-auto overflow-y-hidden">
          <div
            ref={timelineCanvasRef}
            data-director-timeline-canvas
            className="relative min-w-full shrink-0 overflow-hidden rounded-r-md"
            
            // 2124×115，canvas 逐像素不透明地铺满（底色就是实测的 #212121）。
            // 所以这里保留可观测的 #212121，不去追一个永远被盖住的底色。
            style={{
              width: timelineWidth,
              background: DIRECTOR_LANE_BASE_COLOR,
            }}
          >
            <div
              data-director-timeline-ruler
              data-director-timeline-tick-count={ticks.length}
              onPointerDown={beginScrub}
              style={{ height: DIRECTOR_RULER_HEIGHT_PX }}
              className="relative shrink-0 cursor-ew-resize bg-[#212121]"
            >
              {ticks.map((tick, index) => {
                const major = index % DIRECTOR_RULER_MAJOR_EVERY === 0;
                return (
                  <span key={tick}>
                    <span
                      data-director-ruler-tick={major ? "major" : "minor"}
                      className="absolute w-px"
                      style={{
                        left: `${(tick / timeline.duration) * 100}%`,
                        bottom: `${DIRECTOR_RULER_TICK_BOTTOM_PX}px`,
                        height: major
                          ? DIRECTOR_RULER_MAJOR_PX
                          : DIRECTOR_RULER_MINOR_PX,
                        background: major
                          ? DIRECTOR_RULER_MAJOR_COLOR
                          : DIRECTOR_RULER_MINOR_COLOR,
                      }}
                    />
                    {major ? (
                      <span
                        className="absolute top-[5px] -translate-x-1/2 text-[12px] tabular-nums text-[#9d9d9d]"
                        style={{ left: `${(tick / timeline.duration) * 100}%` }}
                      >
                        {tick}s
                      </span>
                    ) : null}
                  </span>
                );
              })}
            </div>

            
            {timelineTrackGroups.map((group) => {
              const groupCollapsed = collapsedObjects[group.key] === true;
              const groupSelected = group.tracks.some(
                (track) => track.id === timeline.selectedTrackId,
              );
              return (
                <div key={`lane:${group.key}`} data-director-lane-group={group.key}>
                  <div
                    data-director-timeline-object-lane={group.objectId}
                    data-director-timeline-object-lane-selected={
                      groupSelected ? "true" : "false"
                    }
                    onPointerDown={beginScrub}
                    // 实测：#212121 叠 rgba(60,181,204,0.25) = #28464c（选中），
                    // 顶边一条 1px #355359 亮线，四角 4px 圆角；每格 32px =
                    // 31px 色带 + 1px #212121 底边。
                    className={cn(
                      "relative h-8 cursor-ew-resize rounded-[4px] border-y",
                      groupSelected
                        ? "bg-[rgba(60,181,204,0.25)]"
                        : "bg-white/10",
                    )}
                    style={{
                      borderTopColor: DIRECTOR_OBJECT_LANE_TOP_EDGE,
                      borderBottomColor: DIRECTOR_LANE_EDGE_COLOR,
                    }}
                  >
                    
                    {playheadGroupKey === group.key ? (
                      <div
                        data-director-playhead
                        data-director-playhead-time={timeline.currentTime.toFixed(3)}
                        className="pointer-events-none absolute bottom-0 top-0 z-20 w-[2px]"
                        style={{
                          left: `${playheadPosition}%`,
                          background: DIRECTOR_PLAYHEAD_COLOR,
                        }}
                      />
                    ) : null}
                  </div>
                  {groupCollapsed
                    ? null
                    : group.tracks.map((track) => (
                        <div
                          key={track.id}
                          data-director-track-id={track.id}
                          data-director-track-kind={track.kind}
                          data-director-track-object-id={track.objectId}
                          data-director-track-group-id={
                            track.kind === "group" ? track.groupId : undefined
                          }
                          data-director-track-selected={
                            track.id === timeline.selectedTrackId
                          }
                          onPointerDown={beginScrub}
                          
                          // 没有竖向网格线也没有行内分隔线；底色 = #212121 叠
                          // rgba(60,181,204,0.1) = #243032（选中），未选中透明
                          // 落回 #212121。每格同样是 31px 色带 + 1px #212121 底边。
                          className={cn(
                            "relative h-8 cursor-ew-resize border-b",
                            track.id === timeline.selectedTrackId &&
                              "bg-[rgba(60,181,204,0.1)]",
                          )}
                          style={{ borderBottomColor: DIRECTOR_LANE_EDGE_COLOR }}
                        >
                          {track.keyframes.map((keyframe) => {
                            const selected =
                              keyframe.id === timeline.selectedKeyframeId;
                            return (
                              <button
                                key={keyframe.id}
                                type="button"
                                data-director-keyframe-id={keyframe.id}
                                data-director-keyframe-time={keyframe.time}
                                aria-label={`${track.label} ${formatTimelineTime(keyframe.time)} 关键帧`}
                                title={`${formatTimelineTime(keyframe.time)} 关键帧`}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={() => {
                                  
                                  // 同时选中并把播头 seek 到关键帧时间。
                                  selectTimelineKeyframe(track.id, keyframe.id);
                                  setTimelineTime(keyframe.time);
                                }}
                                // 实测：外接 11×11 的**空心**菱形（7.8px 见方
                                // 旋转 45°）、1px #13879f 描边、#2f2f2f 填充。
                                
                                // 未选中态，再点一次可能删关键帧，没敢试）。
                                className={cn(
                                  "absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rotate-45 border",
                                  selected
                                    ? "border-[#05a3c5] bg-[#05a3c5]"
                                    : "border-[#13879f] bg-[#2f2f2f] hover:bg-[#3a3a3a]",
                                )}
                                style={{
                                  width: DIRECTOR_KEYFRAME_BOX_PX,
                                  height: DIRECTOR_KEYFRAME_BOX_PX,
                                  borderColor: selected
                                    ? DIRECTOR_PLAYHEAD_COLOR
                                    : DIRECTOR_KEYFRAME_EDGE_COLOR,
                                  background: selected
                                    ? DIRECTOR_PLAYHEAD_COLOR
                                    : DIRECTOR_KEYFRAME_FILL_COLOR,
                                  left: `clamp(9px, ${
                                    (keyframe.time / timeline.duration) * 100
                                  }%, calc(100% - 9px))`,
                                }}
                              />
                            );
                          })}
                        </div>
                      ))}
                </div>
              );
            })}
          </div>
          </div>
        </div>
        ) : null}
      </div>
      )}
    </section>
  );
}
