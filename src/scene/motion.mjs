import { Euler, MathUtils } from 'three';

export function applyCameraGesture(camera, { dx, dy, gesture }) {
  if (gesture === 'pan') {
    camera.translateX(-dx * 0.01);
    camera.translateY(dy * 0.01);
  } else if (gesture === 'dolly') {
    camera.translateZ(dy * 0.02);
  } else {
    const euler = new Euler().setFromQuaternion(camera.quaternion, 'YXZ');
    euler.y -= dx * 0.004;
    euler.x = MathUtils.clamp(euler.x - dy * 0.004, -1.54, 1.54);
    camera.quaternion.setFromEuler(euler);
  }
  camera.updateMatrixWorld();
}

export function createMotionRecording({ fps, startFrame, durationSeconds }) {
  const keys = [];
  const endFrame = startFrame + Math.round(durationSeconds * fps);
  return {
    keys,
    endFrame,
    sample(elapsedMs, transform) {
      const frame = Math.min(endFrame, startFrame + Math.floor(Math.max(0, elapsedMs) * fps / 1000));
      const value = structuredClone(transform);
      const previous = keys.at(-1);
      if (previous && value.quaternion.reduce((sum, part, i) => sum + part * previous.transform.quaternion[i], 0) < 0)
        value.quaternion = value.quaternion.map((part) => -part);
      const key = { frame, interpolation: 'linear', transform: value };
      if (previous?.frame === frame && frame !== startFrame) keys[keys.length - 1] = key;
      else if (!previous || frame > previous.frame) keys.push(key);
      return frame;
    },
  };
}

export function mergeRecording(tracks, objectName, keys) {
  if (!keys.length) return tracks;
  const first = keys[0].frame, last = keys.at(-1).frame;
  return {
    ...tracks,
    [objectName]: [
      ...(tracks[objectName] || []).filter((key) => key.frame < first || key.frame > last),
      ...keys,
    ].sort((a, b) => a.frame - b.frame),
  };
}
