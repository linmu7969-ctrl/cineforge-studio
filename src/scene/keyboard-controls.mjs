import { Quaternion, Vector3 } from 'three';

const movementKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
const up = new Vector3(0, 1, 0);

export function keyboardMovement(camera, keys, deltaSeconds, speed = 2) {
  const offset = new Vector3();
  if (!camera || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0 || !Number.isFinite(speed) || speed <= 0) return offset;
  const forwardAmount = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
  const rightAmount = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
  if (!forwardAmount && !rightAmount) return offset;
  const forward = camera.getWorldDirection(new Vector3());
  forward.y = 0;
  if (forward.lengthSq() < 1e-10) {
    const right = new Vector3(1, 0, 0).applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
    right.y = 0;
    if (right.lengthSq() < 1e-10) right.set(1, 0, 0);
    forward.crossVectors(up, right.normalize());
  }
  forward.normalize();
  const right = new Vector3().crossVectors(forward, up);
  offset.addScaledVector(forward, forwardAmount).addScaledVector(right, rightAmount);
  offset.normalize().multiplyScalar(speed * Math.min(deltaSeconds, 0.05));
  if (camera.parent) {
    const destination = camera.getWorldPosition(new Vector3()).add(offset);
    camera.parent.worldToLocal(destination);
    return destination.sub(camera.position);
  }
  return offset;
}

export function createKeyboardControls({ canvas, getCamera, isEnabled = () => true, onChange, onStop, speed = 2 }) {
  const document = canvas.ownerDocument;
  const window = document.defaultView;
  const keys = new Set();
  let movedCamera = null;
  let disposed = false;
  const enabled = () => !disposed && !document.hidden && document.activeElement === canvas && isEnabled();
  const stop = () => {
    keys.clear();
    const camera = movedCamera;
    movedCamera = null;
    if (camera) onStop?.(camera);
  };
  const down = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
      if (keys.size) stop();
      return;
    }
    if (!enabled() || !movementKeys.has(event.code)) return;
    event.preventDefault();
    keys.add(event.code);
  };
  const release = (event) => {
    if (!keys.delete(event.code)) return;
    event.preventDefault();
    if (!keys.size) stop();
  };
  const visibility = () => { if (document.hidden) stop(); };
  canvas.addEventListener('keydown', down);
  window.addEventListener('keyup', release);
  canvas.addEventListener('blur', stop);
  window.addEventListener('blur', stop);
  document.addEventListener('visibilitychange', visibility);
  return {
    update(deltaSeconds) {
      if (!keys.size) return;
      const camera = getCamera();
      if (!enabled() || !camera || (movedCamera && movedCamera !== camera)) {
        stop();
        return;
      }
      const offset = keyboardMovement(camera, keys, deltaSeconds, speed);
      if (!offset.lengthSq()) return;
      camera.position.add(offset);
      camera.updateMatrixWorld(true);
      movedCamera = camera;
      onChange?.(camera);
    },
    stop,
    dispose() {
      disposed = true;
      keys.clear();
      movedCamera = null;
      canvas.removeEventListener('keydown', down);
      window.removeEventListener('keyup', release);
      canvas.removeEventListener('blur', stop);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}
