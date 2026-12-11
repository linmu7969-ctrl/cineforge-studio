import {
  BufferAttribute, BufferGeometry, ConeGeometry, Group, Line, LineBasicMaterial,
  Mesh, MeshBasicMaterial, Plane, Raycaster, SphereGeometry, Vector2, Vector3,
} from 'three';
import { createCameraPathCurve, simplifyCameraPath } from './camera-path.mjs';

const different = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 > 1e-10;
const copyPoints = (points) => points.map((point) => [...point]);
const maxLinePoints = 1024;

export function createCameraPathControls({ canvas, scene, camera, onBegin, onChange }) {
  const overlay = new Group();
  overlay.name = 'camera-path-overlay';
  overlay.visible = false;
  const geometry = new BufferGeometry();
  const positions = new BufferAttribute(new Float32Array(maxLinePoints * 3), 3);
  geometry.setAttribute('position', positions);
  geometry.setDrawRange(0, 0);
  const lineMaterial = new LineBasicMaterial({ color: 0xe7b96b, depthTest: false, depthWrite: false });
  const line = new Line(geometry, lineMaterial);
  line.frustumCulled = false;
  line.renderOrder = 1000;
  overlay.add(line);
  const sphere = new SphereGeometry(1, 10, 6);
  const cone = new ConeGeometry(1, 2, 6);
  const pointMaterial = new MeshBasicMaterial({ color: 0xf6d79f, depthTest: false, depthWrite: false });
  const startMaterial = new MeshBasicMaterial({ color: 0x9ed7bc, depthTest: false, depthWrite: false });
  const targetMaterial = new MeshBasicMaterial({ color: 0xe68b78, depthTest: false, depthWrite: false });
  const points = [];
  const arrows = Array.from({ length: 3 }, () => {
    const arrow = new Mesh(cone, pointMaterial);
    arrow.renderOrder = 1002;
    overlay.add(arrow);
    return arrow;
  });
  const target = new Mesh(sphere, targetMaterial);
  target.renderOrder = 1002;
  target.visible = false;
  overlay.add(target);
  scene.add(overlay);

  const raycaster = new Raycaster(), plane = new Plane(new Vector3(0, 1, 0), 0);
  const pointer = new Vector2(), hit = new Vector3(), yAxis = new Vector3(0, 1, 0);
  const previousCursor = canvas.style.cursor;
  let state = { enabled: false, draft: null, drawing: false };
  let gesture = null, disposed = false;
  const allowed = () => !disposed && state.enabled && state.draft?.points?.length && !canvas.closest('[inert]');
  const unitsPerPixel = () => Math.abs(camera.top - camera.bottom) / Math.max(1, camera.zoom * canvas.getBoundingClientRect().height);
  const cursor = () => { canvas.style.cursor = state.enabled ? state.drawing ? 'crosshair' : gesture ? 'grabbing' : 'grab' : previousCursor; };
  const groundPoint = (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    camera.updateMatrixWorld(true);
    raycaster.setFromCamera(pointer, camera);
    const value = raycaster.ray.intersectPlane(plane, hit);
    return value && Number.isFinite(value.x) && Number.isFinite(value.z) && Math.abs(value.x) <= 10000 && Math.abs(value.z) <= 10000 ? [value.x, value.z] : null;
  };
  const display = (values = state.draft?.points || [], raw = false) => {
    overlay.visible = Boolean(state.enabled && values.length);
    const height = Number.isFinite(state.draft?.height) ? state.draft.height : 0;
    let curve;
    if (!raw && values.length >= 2 && values.length <= 64) {
      try { curve = createCameraPathCurve({ ...state.draft, points: values }); }
      catch { /* A partial or temporarily overlapping draft is shown as a polyline. */ }
    }
    let path = curve ? curve.getSpacedPoints(Math.max(40, Math.min(250, values.length * 12))) : values.map(([x, z]) => new Vector3(x, height, z));
    if (path.length > maxLinePoints) path = Array.from({ length: maxLinePoints }, (_, index) => path[Math.round(index * (path.length - 1) / (maxLinePoints - 1))]);
    for (let i = 0; i < path.length; i++) positions.setXYZ(i, path[i].x, path[i].y, path[i].z);
    positions.needsUpdate = true;
    geometry.setDrawRange(0, path.length);
    line.visible = path.length > 1;
    const radius = Math.max(0.005, unitsPerPixel() * 5);
    const shown = raw && values.length > 64 ? [values[0], values.at(-1)] : values;
    while (points.length < shown.length) {
      const point = new Mesh(sphere, points.length ? pointMaterial : startMaterial);
      point.renderOrder = 1003;
      overlay.add(point);
      points.push(point);
    }
    for (let i = 0; i < points.length; i++) {
      points[i].visible = i < shown.length;
      if (i < shown.length) {
        points[i].position.set(shown[i][0], height, shown[i][1]);
        points[i].scale.setScalar(radius * (i === 0 ? 1.2 : 1));
      }
    }
    for (let i = 0; i < arrows.length; i++) {
      const arrow = arrows[i];
      arrow.visible = Boolean(curve);
      if (curve) {
        const progress = (i + 1) / (arrows.length + 1), direction = curve.getTangentAt(progress);
        arrow.position.copy(curve.getPointAt(progress));
        arrow.quaternion.setFromUnitVectors(yAxis, direction.normalize());
        arrow.scale.set(radius * 0.7, radius * 1.2, radius * 0.7);
      }
    }
    target.visible = Array.isArray(state.draft?.target) && state.draft.target.length === 3;
    if (target.visible) { target.position.fromArray(state.draft.target); target.scale.setScalar(radius); }
  };
  const releaseCapture = (id) => {
    try { canvas.releasePointerCapture(id); } catch { /* Capture can already be released by the browser. */ }
  };
  const cancel = () => {
    const active = gesture;
    gesture = null;
    if (active) releaseCapture(active.id);
    display(); cursor();
  };
  const down = (event) => {
    if (!allowed() || gesture || event.button !== 0 || event.isPrimary === false) return;
    const point = groundPoint(event);
    if (!point) return;
    let index = -1;
    if (!state.drawing) {
      const rect = canvas.getBoundingClientRect();
      let closest = 8 ** 2;
      for (let i = 1; i < state.draft.points.length; i++) {
        const [x, z] = state.draft.points[i];
        const projected = new Vector3(x, state.draft.height, z).project(camera);
        const px = rect.left + (projected.x + 1) * rect.width / 2, py = rect.top + (1 - projected.y) * rect.height / 2;
        const distance = (event.clientX - px) ** 2 + (event.clientY - py) ** 2;
        if (distance <= closest) { closest = distance; index = i; }
      }
      if (index < 0) return;
    }
    event.preventDefault(); event.stopPropagation();
    canvas.focus();
    const values = state.drawing ? [state.draft.points[0].slice()] : copyPoints(state.draft.points);
    gesture = { id: event.pointerId, values, index, drawing: state.drawing, changed: false };
    if (state.drawing && different(values[0], point)) { values.push(point); gesture.changed = true; }
    try { canvas.setPointerCapture(event.pointerId); } catch { /* Synthetic or canceled pointers may have no active capture. */ }
    onBegin?.(); display(values, state.drawing); cursor();
  };
  const move = (event) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    if (!allowed()) { cancel(); return; }
    const point = groundPoint(event);
    if (!point) return;
    event.preventDefault(); event.stopPropagation();
    if (gesture.drawing) {
      const previous = gesture.values.at(-1);
      if ((previous[0] - point[0]) ** 2 + (previous[1] - point[1]) ** 2 < (unitsPerPixel() * 2) ** 2) return;
      gesture.values.push(point);
    } else {
      if (!different(gesture.values[gesture.index], point)) return;
      gesture.values[gesture.index] = point;
    }
    gesture.changed = true;
    display(gesture.values, gesture.drawing);
  };
  const up = (event) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    if (!allowed()) { cancel(); return; }
    const point = groundPoint(event), active = gesture;
    if (point) {
      if (active.drawing && different(active.values.at(-1), point)) { active.values.push(point); active.changed = true; }
      else if (!active.drawing && different(active.values[active.index], point)) { active.values[active.index] = point; active.changed = true; }
    }
    gesture = null;
    releaseCapture(active.id);
    event.preventDefault(); event.stopPropagation();
    if (active.changed) {
      let values;
      try {
        values = active.drawing ? simplifyCameraPath(active.values) : active.values.filter((point, i, all) => !i || different(point, all[i - 1]));
      } catch { /* A click without a usable stroke leaves the original draft in place. */ }
      if (values?.length >= 2) {
        state = { ...state, draft: { ...state.draft, points: copyPoints(values) } };
        display(); cursor();
        onChange?.(copyPoints(values));
        return;
      }
    }
    display(); cursor();
  };
  const pointerCancel = (event) => { if (gesture?.id === event.pointerId) cancel(); };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', pointerCancel);
  canvas.addEventListener('lostpointercapture', pointerCancel);
  canvas.ownerDocument.defaultView.addEventListener('blur', cancel);
  return {
    setState(value) {
      if (disposed) return;
      if (gesture && (!value.enabled || value.drawing !== state.drawing || JSON.stringify(value.draft?.points) !== JSON.stringify(state.draft?.points))) cancel();
      state = { enabled: Boolean(value.enabled), draft: value.draft, drawing: Boolean(value.drawing) };
      display(gesture?.values, Boolean(gesture?.drawing)); cursor();
    },
    dispose() {
      if (disposed) return;
      cancel(); disposed = true;
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', pointerCancel);
      canvas.removeEventListener('lostpointercapture', pointerCancel);
      canvas.ownerDocument.defaultView.removeEventListener('blur', cancel);
      canvas.style.cursor = previousCursor;
      scene.remove(overlay);
      for (const resource of [geometry, sphere, cone, lineMaterial, pointMaterial, startMaterial, targetMaterial]) resource.dispose();
    },
  };
}
