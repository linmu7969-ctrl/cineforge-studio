
//


//
//   f = markers.find(e => .05 >= Math.abs(e.time - h)) ?? null   // ← 当前帧命中 ±0.05s
//   m = … if (n && n.time < t - .05) return n …                    // ← 上一关键帧取点
//   x = markers.find(e => e.time > h + .05) ?? null                // ← 下一关键帧取点
//

// ★ 分散在两个文件里 ⟹ ⟹ ⟹ ⟹ ⇒ ★ `DirectorTimeline.tsx`（轨道行的
// ★ 「上一／当前／下一」三键）⟹ ⟹ ⟹ ⟹ ⇒ ★ 与 `DirectorInspector.tsx`
// ★ （每个数值框右端那枚开关）⟹ ⟹ ⟹ ⟹ ⇒ ★ 且**各写各的** ⟹ ⟹ ⟹ ⟹ ⇒ ★
// ★ ⟹ ⟹ ⟹ ⟹ ⇒ ★ 本模块把「命中／取点」这一个语义收成**一个出处**。
//
// ★ ★★ 另一个容差是**同时刻 upsert**（★ **不是**命中）⟹ ⟹ ⟹ ⟹ ⇒ ★ ⟹ 二者
// ★ **必须分开**，否则会出现「以为在命中、其实在 upsert」的混账：

// ★   DIRECTOR_TIMELINE.spec.md`）原文：
// ★     `◆ 添加关键帧` captures the selected track object's complete current value;
// ★     same-time add replaces the existing keyframe value;
// ★   ⟹ ⟹ ⟹ ⟹ ⟹ ⇒ ★ 「添加关键帧」是**取当前值覆盖**⟹ ⟹ ⟹ ⟹ ⟹ ⇒ ★ **不是**切换
// ★   ⟹ ⟹ ⟹ ⟹ ⟹ ⇒ ★ 「同一时刻」用**另一个**容差（★ 0.001 ⟹ ⟹ ⟹ ⟹ ⟹ ⇒ ★ `docs/
// ★   research/beeftv-canvas-2026-09-27/SOURCE_ANALYSIS.md` §23.3 把它记作
// ★   `DIRECTOR_KEYFRAME_EPSILON = 0.001`）⟹ ⟹ ⟹ ⟹ ⟹ ⇒ ★ 源码里 store 的
// ★   `upsertTrackKeyframe` 用的就是这个数。

/* */
export const DIRECTOR_SOURCE_KEYFRAME_HIT_WINDOW = 0.05;

/** ★ 「同一时刻 upsert」的容差（★ 秒）⟹ ⟹ ⟹ ⟹ ⇒ ★ **不是**命中窗口。 */
export const DIRECTOR_KEYFRAME_EPSILON = 1e-3;

/* */
export function directorKeyframeHit(
  time: number,
  currentTime: number,
): boolean {
  return Math.abs(time - currentTime) <= DIRECTOR_SOURCE_KEYFRAME_HIT_WINDOW;
}

/* */
export function directorKeyframeEarlier(
  time: number,
  currentTime: number,
): boolean {
  return time < currentTime - DIRECTOR_SOURCE_KEYFRAME_HIT_WINDOW;
}

/* */
export function directorKeyframeLater(
  time: number,
  currentTime: number,
): boolean {
  return time > currentTime + DIRECTOR_SOURCE_KEYFRAME_HIT_WINDOW;
}
