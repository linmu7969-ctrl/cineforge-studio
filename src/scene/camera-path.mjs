import { CatmullRomCurve3, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';

const up = new Vector3(0, 1, 0);
const distanceSquared = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
const finiteVector = (value, size) => Array.isArray(value) && value.length === size && value.every((part) => typeof part === 'number' && Number.isFinite(part));
const validPoint = (value) => finiteVector(value, 2) && value.every((part) => Math.abs(part) <= 10000);

export function validateCameraPath(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.points) || value.points.length < 2 || value.points.length > 64 ||
      value.points.some((point, i) => !validPoint(point) || (i > 0 && distanceSquared(point, value.points[i - 1]) < 1e-12)))
    throw new Error('轨道需要 2 至 64 个有效且相邻不重合的控制点');
  if (!Number.isFinite(value.height) || value.height < -100 || value.height > 1000 ||
      !Number.isFinite(value.durationSeconds) || value.durationSeconds < 0.5 || value.durationSeconds > 30 ||
      !Number.isInteger(value.startFrame) || value.startFrame < 1 || value.startFrame > 100000)
    throw new Error('轨道高度、时长或起始帧无效');
  if (!['fixed', 'target', 'forward'].includes(value.orientation)) throw new Error('轨道朝向模式无效');
  const length = finiteVector(value.quaternion, 4) ? Math.hypot(...value.quaternion) : 0;
  if (!Number.isFinite(length) || length < 1e-8) throw new Error('轨道初始四元数无效');
  if (value.target !== undefined && (!finiteVector(value.target, 3) || value.target.some((part) => Math.abs(part) > 10000)))
    throw new Error('轨道目标位置无效');
  if (value.orientation === 'target' && value.target === undefined) throw new Error('请指定轨道拍摄目标');
  if (value.targetName !== undefined && (typeof value.targetName !== 'string' || value.targetName.length > 200)) throw new Error('轨道目标名称无效');
  return { version: 1, points: value.points.map((point) => [...point]), height: value.height,
    durationSeconds: value.durationSeconds, startFrame: value.startFrame, orientation: value.orientation,
    quaternion: value.quaternion.map((part) => part / length),
    ...(value.target === undefined ? {} : { target: [...value.target] }),
    ...(value.targetName ? { targetName: value.targetName } : {}) };
}

function segmentError(points, first, last) {
  const a = points[first], b = points[last], length = distanceSquared(a, b);
  let farthest = -1, error = -1;
  for (let i = first + 1; i < last; i++) {
    const point = points[i];
    const t = length ? MathUtils.clamp(((point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1])) / length, 0, 1) : 0;
    const distance = distanceSquared(point, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    if (distance > error) { error = distance; farthest = i; }
  }
  return { first, last, farthest, error };
}

export function simplifyCameraPath(points, tolerance = 0.08) {
  if (!Array.isArray(points) || !Number.isFinite(tolerance) || tolerance < 0 || points.some((point) => !validPoint(point))) throw new Error('手绘轨道坐标无效');
  const clean = [];
  for (const point of points) if (!clean.length || distanceSquared(point, clean.at(-1)) >= 1e-12) clean.push([...point]);
  if (clean.length > 1) {
    clean[clean.length - 1] = [...points.at(-1)];
    while (clean.length > 2 && distanceSquared(clean.at(-1), clean.at(-2)) < 1e-12) clean.splice(clean.length - 2, 1);
  }
  if (clean.length < 2) throw new Error('请画出一条有长度的轨道');
  const selected = new Set([0, clean.length - 1]);
  const segments = [segmentError(clean, 0, clean.length - 1)];
  const closed = distanceSquared(clean[0], clean.at(-1)) < 1e-12;
  while (selected.size < 64) {
    let best = -1;
    for (let i = 0; i < segments.length; i++) if (segments[i].farthest >= 0 && (best < 0 || segments[i].error > segments[best].error)) best = i;
    if (best < 0 || (segments[best].error <= tolerance ** 2 && !(closed && selected.size === 2))) break;
    const segment = segments.splice(best, 1)[0], middle = segment.farthest;
    selected.add(middle);
    segments.push(segmentError(clean, segment.first, middle), segmentError(clean, middle, segment.last));
  }
  return [...selected].sort((a, b) => a - b).map((index) => clean[index]);
}

function curveFor(path) {
  const curve = new CatmullRomCurve3(path.points.map(([x, z]) => new Vector3(x, path.height, z)), false, 'centripetal');
  curve.arcLengthDivisions = Math.max(200, path.points.length * 64);
  return curve;
}

export function createCameraPathCurve(path) { return curveFor(validateCameraPath(path)); }

function poseAt(path, curve, progress, target, fallback = path.quaternion) {
  const t = MathUtils.clamp(progress, 0, 1), position = curve.getPointAt(t);
  let quaternion = new Quaternion().fromArray(path.quaternion);
  let lookingAt;
  if (path.orientation === 'target') {
    const point = target === undefined ? path.target : target;
    if (!finiteVector(point, 3)) throw new Error('轨道目标位置无效');
    lookingAt = new Vector3().fromArray(point);
  } else if (path.orientation === 'forward') {
    let direction = curve.getTangentAt(t);
    if (direction.lengthSq() < 1e-12) {
      direction = t < 1 ? curve.getPointAt(Math.min(1, t + 0.0001)).sub(position) : position.clone().sub(curve.getPointAt(Math.max(0, t - 0.0001)));
    }
    lookingAt = position.clone().add(direction);
  }
  if (lookingAt) {
    quaternion = lookingAt.distanceToSquared(position) < 1e-12
      ? new Quaternion().fromArray(fallback)
      : new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(position, lookingAt, up)).normalize();
  }
  return { position: position.toArray(), quaternion: quaternion.toArray() };
}

export function evaluateCameraPath(path, progress, { target } = {}) {
  if (!Number.isFinite(progress)) throw new Error('轨道预览进度无效');
  const value = validateCameraPath(path);
  return poseAt(value, curveFor(value), progress, target);
}

export function bakeCameraPath(path, { fps = 24, scale = [1, 1, 1], lens = 35, targetAtFrame } = {}) {
  const value = validateCameraPath(path);
  if (!Number.isInteger(fps) || fps < 1 || fps > 240) throw new Error('轨道帧率无效');
  if (!finiteVector(scale, 3) || scale.some((part) => part <= 0)) throw new Error('相机缩放无效');
  if (!Number.isFinite(lens) || lens < 1 || lens > 1000) throw new Error('相机焦距无效');
  if (targetAtFrame !== undefined && typeof targetAtFrame !== 'function') throw new Error('轨道目标采样器无效');
  const intervals = Math.round(value.durationSeconds * fps);
  if (intervals + 1 > 1000) throw new Error('轨道超过 1000 个关键帧，请缩短时长');
  if (value.startFrame + intervals > 100000) throw new Error('轨道超出时间线帧范围');
  const curve = curveFor(value), keys = [];
  for (let i = 0; i <= intervals; i++) {
    const frame = value.startFrame + i, previous = keys.at(-1)?.transform.quaternion;
    const target = value.orientation === 'target' && targetAtFrame ? targetAtFrame(frame) : undefined;
    const pose = poseAt(value, curve, i / intervals, target, previous);
    if (previous && pose.quaternion.reduce((sum, part, index) => sum + part * previous[index], 0) < 0)
      pose.quaternion = pose.quaternion.map((part) => -part);
    keys.push({ frame, interpolation: 'linear', transform: { ...pose, scale: [...scale], lens } });
  }
  return keys;
}
