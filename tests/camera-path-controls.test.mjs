import test from 'node:test';
import assert from 'node:assert/strict';
import { OrthographicCamera, Scene } from 'three';

async function implementation() { return import('../src/scene/camera-path-controls.mjs'); }
const path = (points = [[0, 0], [2, 0], [4, 2]]) => ({ version: 1, points, height: 2, durationSeconds: 10,
  startFrame: 1, orientation: 'fixed', quaternion: [0, 0, 0, 1] });

class Canvas extends EventTarget {
  constructor() {
    super();
    this.style = { cursor: 'default' };
    this.ownerDocument = { activeElement: null, defaultView: new EventTarget() };
    this.inert = false;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; }
  focus() { this.ownerDocument.activeElement = this; }
  closest() { return this.inert ? this : null; }
  setPointerCapture() {}
  releasePointerCapture() {}
}
function pointer(canvas, type, x, y, pointerId = 1) {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, { clientX: x, clientY: y, pointerId, button: 0, isPrimary: true });
  canvas.dispatchEvent(event);
  return event;
}
async function fixture() {
  const { createCameraPathControls } = await implementation();
  const canvas = new Canvas(), scene = new Scene(), camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  camera.position.set(0, 10, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  let begins = 0;
  const changes = [];
  const controls = createCameraPathControls({ canvas, scene, camera, onBegin: () => begins++, onChange: (points) => changes.push(points) });
  return { canvas, scene, camera, controls, changes, begins: () => begins };
}

test('轨道绘画：手势只在松开时回调，起点固定且长笔画会简化为可编辑控制点', async () => {
  const { canvas, controls, changes, begins } = await fixture();
  controls.setState({ enabled: true, drawing: true, draft: path([[0, 0]]) });
  pointer(canvas, 'pointerdown', 220, 200);
  for (let i = 1; i <= 150; i++) pointer(canvas, 'pointermove', 220 + i, 200 + Math.sin(i / 10) * 25);
  assert.equal(changes.length, 0);
  pointer(canvas, 'pointerup', 370, 200);
  assert.equal(begins(), 1); assert.equal(changes.length, 1);
  assert.deepEqual(changes[0][0], [0, 0]);
  assert.ok(changes[0].length >= 2 && changes[0].length <= 64);
  assert.ok(Math.abs(changes[0].at(-1)[0] - 4.25) < 1e-8);
  assert.ok(Math.abs(changes[0].at(-1)[1]) < 1e-8);
  controls.dispose();
});

test('轨道编辑：可拖动控制点，首点锁定，拖动过程不触发 React 回调', async () => {
  const { canvas, controls, changes, begins } = await fixture();
  controls.setState({ enabled: true, drawing: false, draft: path() });
  assert.equal(pointer(canvas, 'pointerdown', 200, 200).defaultPrevented, false);
  pointer(canvas, 'pointermove', 240, 200); pointer(canvas, 'pointerup', 240, 200);
  assert.equal(begins(), 0); assert.equal(changes.length, 0);
  pointer(canvas, 'pointerdown', 280, 200); pointer(canvas, 'pointermove', 320, 200);
  assert.equal(changes.length, 0);
  pointer(canvas, 'pointerup', 320, 200);
  assert.equal(begins(), 1); assert.equal(changes.length, 1);
  assert.deepEqual(changes[0][0], [0, 0]);
  assert.ok(Math.abs(changes[0][1][0] - 3) < 1e-8);
  assert.ok(Math.abs(changes[0][1][1]) < 1e-8);
  controls.dispose();
});

test('轨道取消、失焦、禁用或 inert 不写入，也不吞掉其他模式的事件', async () => {
  const { canvas, controls, changes } = await fixture();
  controls.setState({ enabled: true, drawing: false, draft: path() });
  pointer(canvas, 'pointerdown', 280, 200); pointer(canvas, 'pointermove', 320, 200); pointer(canvas, 'pointercancel', 320, 200);
  assert.equal(changes.length, 0);
  pointer(canvas, 'pointerdown', 280, 200); pointer(canvas, 'pointermove', 300, 200);
  canvas.ownerDocument.defaultView.dispatchEvent(new Event('blur'));
  pointer(canvas, 'pointerup', 300, 200);
  assert.equal(changes.length, 0);
  controls.setState({ enabled: false, drawing: false, draft: path() });
  assert.equal(pointer(canvas, 'pointerdown', 280, 200).defaultPrevented, false);
  assert.equal(canvas.style.cursor, 'default');
  controls.setState({ enabled: true, drawing: false, draft: path() });
  canvas.inert = true;
  assert.equal(pointer(canvas, 'pointerdown', 280, 200).defaultPrevented, false);
  assert.equal(changes.length, 0);
  controls.dispose();
});

test('轨道叠层资源在释放时清理，空或单点草稿可安全显示', async () => {
  const { canvas, scene, controls, changes } = await fixture();
  controls.setState({ enabled: true, drawing: true, draft: null });
  assert.equal(pointer(canvas, 'pointerdown', 200, 200).defaultPrevented, false);
  controls.setState({ enabled: true, drawing: true, draft: path([[0, 0]]) });
  pointer(canvas, 'pointerdown', 200, 200); pointer(canvas, 'pointerup', 200, 200);
  assert.equal(changes.length, 0);
  const resources = new Set();
  scene.traverse((object) => { if (object.geometry) resources.add(object.geometry); if (object.material) resources.add(object.material); });
  let disposed = 0;
  for (const resource of resources) resource.addEventListener('dispose', () => disposed++);
  controls.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, resources.size);
  pointer(canvas, 'pointerdown', 200, 200); pointer(canvas, 'pointermove', 300, 300); pointer(canvas, 'pointerup', 300, 300);
  assert.equal(changes.length, 0);
});
