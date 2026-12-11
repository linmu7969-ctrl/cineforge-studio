import type {
  DirectorAspectRatio,
  DirectorTransformMode,
  DirectorTuple3,
} from "@/store/directorStore";

export interface DirectorFrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DirectorViewportSnapshot {
  fov: number;
  position: DirectorTuple3;
  target: DirectorTuple3;
}

export type DirectorViewportAxisId =
  | "x-positive"
  | "x-negative"
  | "y-positive"
  | "y-negative"
  | "z-positive"
  | "z-negative";

export function getDirectorViewportAxis(
  axis: DirectorViewportAxisId,
): DirectorTuple3 {
  if (axis === "x-positive") return [1, 0, 0];
  if (axis === "x-negative") return [-1, 0, 0];
  if (axis === "y-positive") return [0, 1, 0];
  if (axis === "y-negative") return [0, -1, 0];
  if (axis === "z-positive") return [0, 0, 1];
  return [0, 0, -1];
}

export function getDirectorViewportAxisSnapshot(
  snapshot: DirectorViewportSnapshot,
  axis: DirectorViewportAxisId,
): DirectorViewportSnapshot {
  const direction = getDirectorViewportAxis(axis);
  const dx = snapshot.position[0] - snapshot.target[0];
  const dy = snapshot.position[1] - snapshot.target[1];
  const dz = snapshot.position[2] - snapshot.target[2];
  const radius = Math.max(Math.hypot(dx, dy, dz), 0.001);

  return {
    fov: snapshot.fov,
    target: [...snapshot.target],
    position: [
      snapshot.target[0] + direction[0] * radius,
      snapshot.target[1] + direction[1] * radius,
      snapshot.target[2] + direction[2] * radius,
    ],
  };
}

/* */

/* */
export type DirectorViewPreset = "top" | "front";

/* */
export const DIRECTOR_VIEW_PAN_KEYS = [
  "w",
  "a",
  "s",
  "d",
  "q",
  "e",
] as const;

export type DirectorViewPanKey = (typeof DIRECTOR_VIEW_PAN_KEYS)[number];

/* */
export const DIRECTOR_VIEW_PAN_SPEED = 1.2;
/* */
export const DIRECTOR_VIEW_PAN_MIN_DISTANCE = 0.5;
/* */
export const DIRECTOR_VIEW_PAN_SHIFT_MULTIPLIER = 3;
/* */
export const DIRECTOR_VIEW_PAN_MAX_DELTA_SECONDS = 0.05;
/* */
export const DIRECTOR_VIEW_PAN_MIN_RIGHT_LENGTH_SQUARED = 1e-6;

/* */
const DIRECTOR_VIEW_PRESET_DIRECTIONS: Record<DirectorViewPreset, DirectorTuple3> =
  {
    top: [0, 1, 0.001],
    front: [0, 0, 1],
  };

function normalizeVector(
  vector: DirectorTuple3,
  fallback: DirectorTuple3,
): DirectorTuple3 {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!Number.isFinite(length) || length === 0) return [...fallback];
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function crossVectors(a: DirectorTuple3, b: DirectorTuple3): DirectorTuple3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/* */
export function getDirectorViewPresetPose(
  preset: DirectorViewPreset,
  snapshot: DirectorViewportSnapshot,
): DirectorViewportSnapshot {
  const direction = DIRECTOR_VIEW_PRESET_DIRECTIONS[preset];
  const dx = snapshot.position[0] - snapshot.target[0];
  const dy = snapshot.position[1] - snapshot.target[1];
  const dz = snapshot.position[2] - snapshot.target[2];
  
  const distance = Math.max(Math.hypot(dx, dy, dz), 0.000001);
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  return {
    fov: snapshot.fov,
    target: [...snapshot.target],
    position: [
      snapshot.target[0] + (direction[0] / length) * distance,
      snapshot.target[1] + (direction[1] / length) * distance,
      snapshot.target[2] + (direction[2] / length) * distance,
    ],
  };
}

export type DirectorViewPanDeltaInput = {
  /* */
  keys: Iterable<string>;
  /* */
  forward: DirectorTuple3;
  /* */
  up: DirectorTuple3;
  /** `|camera.position − controls.target|` */
  distance: number;
  /* */
  shift: boolean;
  /** 这一帧的时间步长（秒） */
  deltaSeconds: number;
};

/* */
export function computeDirectorViewPanDelta(
  input: DirectorViewPanDeltaInput,
): DirectorTuple3 {
  const pressed = new Set(input.keys);
  if (pressed.size === 0) return [0, 0, 0];

  const forward = normalizeVector(input.forward, [0, 0, -1]);
  const up = normalizeVector(input.up, [0, 1, 0]);

  
  const rawRight = crossVectors(forward, up);
  const rightLengthSquared =
    rawRight[0] * rawRight[0] +
    rawRight[1] * rawRight[1] +
    rawRight[2] * rawRight[2];
  
  const right =
    rightLengthSquared < DIRECTOR_VIEW_PAN_MIN_RIGHT_LENGTH_SQUARED
      ? ([1, 0, 0] as DirectorTuple3)
      : normalizeVector(rawRight, [1, 0, 0]);

  let delta: DirectorTuple3 = [0, 0, 0];
  const add = (vector: DirectorTuple3, sign: 1 | -1): void => {
    delta = [
      delta[0] + vector[0] * sign,
      delta[1] + vector[1] * sign,
      delta[2] + vector[2] * sign,
    ];
  };
  
  if (pressed.has("w")) add(forward, 1);
  if (pressed.has("s")) add(forward, -1);
  if (pressed.has("d")) add(right, 1);
  if (pressed.has("a")) add(right, -1);
  if (pressed.has("e")) add(up, 1);
  if (pressed.has("q")) add(up, -1);

  if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return [0, 0, 0];

  
  const normalized = normalizeVector(delta, [0, 0, 0]);
  const step =
    DIRECTOR_VIEW_PAN_SPEED *
    Math.max(input.distance, DIRECTOR_VIEW_PAN_MIN_DISTANCE) *
    (input.shift ? DIRECTOR_VIEW_PAN_SHIFT_MULTIPLIER : 1);
  
  const deltaSeconds = Math.min(
    Math.max(input.deltaSeconds, 0),
    DIRECTOR_VIEW_PAN_MAX_DELTA_SECONDS,
  );
  const scale = step * deltaSeconds;
  return [normalized[0] * scale, normalized[1] * scale, normalized[2] * scale];
}

export function getDirectorAspectValue(ratio: DirectorAspectRatio): number {
  if (ratio === "9:16") return 9 / 16;
  if (ratio === "1:1") return 1;
  return 16 / 9;
}

/* */
export function getDirectorFrameRect(
  viewportWidth: number,
  viewportHeight: number,
  ratio: number | null,
): DirectorFrameRect | null {
  
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) return null;
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;

  const horizontalPadding = viewportWidth < 600 ? 16 : 40;
  const topPadding = viewportWidth < 600 ? 20 : 32;
  const bottomPadding = viewportWidth < 600 ? 92 : 88;
  const availableWidth = Math.max(1, viewportWidth - horizontalPadding * 2);
  const availableHeight = Math.max(1, viewportHeight - topPadding - bottomPadding);
  const aspect = ratio;

  let width = availableWidth;
  let height = width / aspect;
  if (height > availableHeight) {
    height = availableHeight;
    width = height * aspect;
  }

  return {
    left: (viewportWidth - width) / 2,
    top: topPadding + (availableHeight - height) / 2,
    width,
    height,
  };
}

/* */

/* */
export type DirectorTransformShortcutCategory =
  | "character"
  | "prop"
  | "emptyObject"
  | "group"
  | "camera"
  | null;

/* */
export const DIRECTOR_TRANSFORM_SHORTCUT_MODES = {
  v: "translate",
  r: "rotate",
  f: "scale",
} as const;

export type DirectorTransformShortcutKey =
  keyof typeof DIRECTOR_TRANSFORM_SHORTCUT_MODES;

/* */
export const DIRECTOR_GRID_SNAP_STEP = 1;

/* */
export function resolveDirectorTransformShortcutMode(
  requested: DirectorTransformMode,
  selectedCategory: DirectorTransformShortcutCategory,
): DirectorTransformMode {
  if (selectedCategory === "emptyObject" && requested !== "translate") {
    return "translate";
  }
  return requested;
}
