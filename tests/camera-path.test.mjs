import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { validateCameraPath, simplifyCameraPath, createCameraPathCurve, evaluateCameraPath, bakeCameraPath } from '../src/scene/camera-path.mjs';

const path = (values = {}) => ({ version: 1, points: [[0, 0], [10, 0]], height: 2,
  durationSeconds: 10, startFrame: 1, orientation: 'fixed', quaternion: [0, 0, 0, 1], ...values });
const close = (actual, expected, tolerance = 1e-5) => actual.forEach((value, index) =>
  assert.ok(Math.abs(value - expected[index]) < tolerance, `${actual} should be ${expected}`));
const forward = (quaternion) => new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(quaternion));

test('手绘轨道去除手抖与连续重复点，保留首尾且控制点不超过64个', () => {
  const points = Array.from({ length: 501 }, (_, i) => [i / 50, Math.sin(i * 2) * 0.01]);
  const simplified = simplifyCameraPath([points[0], ...points, points.at(-1)]);
  assert.deepEqual(simplified, [points[0], points.at(-1)]);
  const jagged = Array.from({ length: 1000 }, (_, i) => [i / 100, i % 2]);
  const limited = simplifyCameraPath(jagged, 0);
  assert.ok(limited.length <= 64);
  assert.deepEqual(limited[0], jagged[0]);
  assert.deepEqual(limited.at(-1), jagged.at(-1));
  const dense = Array.from({ length: 501 }, (_, i) => [i / 1e7, 0]);
  assert.deepEqual(simplifyCameraPath(dense), [dense[0], dense.at(-1)]);
  assert.deepEqual(simplifyCameraPath([[0, 0], [1, 0], [1.0000001, 0]]), [[0, 0], [1.0000001, 0]]);
});

test('轨道元数据归一化四元数并隔离输入，不接受零长度、重复点或非法坐标', () => {
  const original = path({ quaternion: [0, 0, 0, 2], targetName: '人物 1' });
  const normalized = validateCameraPath(original);
  assert.deepEqual(normalized.quaternion, [0, 0, 0, 1]);
  original.points[0][0] = 99;
  assert.deepEqual(normalized.points[0], [0, 0]);
  for (const invalid of [
    path({ points: [[0, 0], [0, 0]] }), path({ points: [[0, 0], [0, 0], [1, 0]] }),
    path({ points: [[NaN, 0], [1, 0]] }), path({ points: [[0, 0], [10001, 0]] }),
    path({ height: Infinity }), path({ durationSeconds: 0 }), path({ startFrame: 0 }),
    path({ quaternion: [0, 0, 0, 0] }), path({ orientation: 'unknown' }), path({ orientation: 'target' }),
  ]) assert.throws(() => validateCameraPath(invalid), /轨道|朝向|目标|四元数/);
  assert.throws(() => simplifyCameraPath([[2, 3], [2, 3]]), /轨道/);
});

test('曲线按实际距离匀速推进，采点疏密不改变速度，保持统一高度', () => {
  const value = path({ points: [[0, 0], [0.1, 0], [10, 0]], height: 3.25 });
  const curve = createCameraPathCurve(value);
  for (const [progress, expected] of [[0, 0], [.25, 2.5], [.5, 5], [.75, 7.5], [1, 10]]) {
    const point = curve.getPointAt(progress);
    close(point.toArray(), [expected, 3.25, 0], 0.002);
    close(evaluateCameraPath(value, progress).position, [expected, 3.25, 0], 0.002);
  }
});

test('十秒轨道烘焙首尾和帧率精确，保持当前朝向、焦距和缩放', () => {
  const quaternion = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .7).toArray();
  const keys = bakeCameraPath(path({ startFrame: 25, quaternion }), { fps: 24, lens: 50, scale: [1, 2, 1] });
  assert.equal(keys.length, 241);
  assert.equal(keys[0].frame, 25); assert.equal(keys.at(-1).frame, 265);
  close(keys[0].transform.position, [0, 2, 0]);
  close(keys.at(-1).transform.position, [10, 2, 0]);
  for (const key of keys) {
    assert.equal(key.interpolation, 'linear');
    close(key.transform.quaternion, quaternion);
    assert.equal(key.transform.lens, 50);
    assert.deepEqual(key.transform.scale, [1, 2, 1]);
  }
  keys[0].transform.scale[0] = 9;
  assert.equal(keys[1].transform.scale[0], 1);
});

test('锁定目标使相机负Z轴指向目标，也支持随帧变化的真实目标位置', () => {
  const value = path({ orientation: 'target', target: [5, 2, -4] });
  const pose = evaluateCameraPath(value, .5);
  close(forward(pose.quaternion).toArray(), [0, 0, -1]);
  const frames = [];
  const keys = bakeCameraPath(value, { fps: 2, targetAtFrame: (frame) => {
    frames.push(frame); return [5, 2, -4 + frame / 100];
  } });
  assert.deepEqual(frames, Array.from({ length: 21 }, (_, i) => i + 1));
  const expected = new Vector3(5, 2, -3.79).sub(new Vector3(10, 2, 0)).normalize();
  close(forward(keys.at(-1).transform.quaternion).toArray(), expected.toArray());
});

test('沿路线前看在终点仍朝前，不会反向或产生非法旋转', () => {
  const value = path({ orientation: 'forward' });
  for (const progress of [0, .25, .75, 1]) {
    close(forward(evaluateCameraPath(value, progress).quaternion).toArray(), [1, 0, 0]);
  }
  const vertical = evaluateCameraPath(path({ orientation: 'target', target: [0, 20, 0] }), 0);
  assert.ok(vertical.quaternion.every(Number.isFinite));
  close(forward(vertical.quaternion).toArray(), [0, 1, 0], 0.001);
  const coincident = evaluateCameraPath(path({ orientation: 'target', target: [0, 2, 0] }), 0);
  close(coincident.quaternion, [0, 0, 0, 1]);
});

test('闭合、交叉和往返轨道保持有限位置与连续四元数符号', () => {
  for (const points of [
    [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]],
    [[0, 0], [2, 2], [0, 2], [2, 0]],
    [[0, 0], [2, 0], [0, 0]],
  ]) {
    const keys = bakeCameraPath(path({ points, orientation: 'forward' }), { fps: 24 });
    for (let i = 0; i < keys.length; i++) {
      const transform = keys[i].transform;
      assert.ok(transform.position.every(Number.isFinite));
      assert.ok(transform.quaternion.every(Number.isFinite));
      assert.ok(Math.abs(Math.hypot(...transform.quaternion) - 1) < 1e-6);
      if (i) assert.ok(transform.quaternion.reduce((sum, part, j) => sum + part * keys[i - 1].transform.quaternion[j], 0) >= -1e-8);
    }
  }
});

test('烘焙拒绝非法帧率、超1000关键帧及超出时间线的轨道', () => {
  assert.throws(() => bakeCameraPath(path(), { fps: 0 }), /帧率/);
  assert.throws(() => bakeCameraPath(path(), { fps: NaN }), /帧率/);
  assert.throws(() => bakeCameraPath(path({ durationSeconds: 30 }), { fps: 60 }), /1000/);
  assert.throws(() => bakeCameraPath(path({ startFrame: 99999 }), { fps: 24 }), /时间|帧/);
  assert.throws(() => bakeCameraPath(path(), { fps: 24, scale: [1, 0, 1] }), /缩放/);
  assert.throws(() => bakeCameraPath(path(), { fps: 24, lens: 0 }), /焦距/);
});
