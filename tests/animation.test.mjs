import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimationClip, AnimationMixer, NumberKeyframeTrack, Object3D, PerspectiveCamera } from 'three';
import { createPoseSampler } from '../src/scene/animation.mjs';
import { applyCameraGesture, createMotionRecording, mergeRecording } from '../src/scene/motion.mjs';

test('运镜末帧保持终点，并可来回拖动时间线', () => {
  const object = new Object3D();
  const clip = new AnimationClip('camera', 1, [new NumberKeyframeTrack('.position[x]', [0, 1], [0, 10])]);
  const sample = createPoseSampler(new AnimationMixer(object), [clip]);
  for (const [time, expected] of [[0, 0], [.5, 5], [1, 10], [3, 10], [.25, 2.5], [1, 10]]) {
    sample(time);
    assert.ok(Math.abs(object.position.x - expected) < 1e-6, `time ${time} must be ${expected}`);
  }
});

test('Blender GLB 的绝对帧时间按白膜起始帧采样，十秒末帧精确到达终点', () => {
  const object = new Object3D();
  const clip = new AnimationClip('camera', -1, [new NumberKeyframeTrack('.position[x]', [1 / 24, 241 / 24], [0, 10])]);
  const sample = createPoseSampler(new AnimationMixer(object), [clip], 1 / 24);
  for (const [seconds, expected] of [[0, 0], [5, 5], [10, 10], [0, 0], [10, 10]]) {
    sample(seconds);
    assert.ok(Math.abs(object.position.x - expected) < 1e-5, `relative time ${seconds} must reach ${expected}`);
  }
});

test('轨迹晚于白膜起始帧时保持原有时间，不把第一个关键帧提前到零秒', () => {
  const object = new Object3D();
  const clip = new AnimationClip('camera', -1, [new NumberKeyframeTrack('.position[x]', [49 / 24, 241 / 24], [2, 10])]);
  const sample = createPoseSampler(new AnimationMixer(object), [clip], 1 / 24);
  for (const [seconds, expected] of [[0, 2], [1, 2], [2, 2], [4, 4], [10, 10]]) {
    sample(seconds);
    assert.ok(Math.abs(object.position.x - expected) < 1e-5, `relative time ${seconds} must remain at ${expected}`);
  }
});

test('相机左右平移沿自身横轴，不会改变方向或变成缩放', () => {
  const camera = new PerspectiveCamera();
  camera.rotation.y = Math.PI / 2;
  const before = camera.quaternion.clone();
  applyCameraGesture(camera, { dx: 50, dy: 0, gesture: 'pan' });
  assert.ok(camera.position.z > 0.4);
  assert.ok(Math.abs(camera.position.x) < 1e-6);
  assert.ok(camera.quaternion.equals(before));
  const position = camera.position.clone();
  applyCameraGesture(camera, { dx: 30, dy: 10, gesture: 'rotate' });
  assert.ok(camera.position.equals(position));
  assert.ok(!camera.quaternion.equals(before));
});

const pose = (x) => ({ position: [x, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1], lens: 50 });

test('十秒录制按镜头帧率记录，首尾精确、重复采样不生成重复帧', () => {
  const recording = createMotionRecording({ fps: 24, startFrame: 1, durationSeconds: 10 });
  recording.sample(0, pose(0));
  recording.sample(10, pose(0.1));
  recording.sample(5000, pose(5));
  recording.sample(10500, pose(10));
  const keys = recording.keys;
  assert.deepEqual(keys.map((key) => key.frame), [1, 121, 241]);
  assert.equal(keys[0].transform.position[0], 0);
  assert.equal(keys.at(-1).transform.position[0], 10);
  assert.ok(keys.every((key) => key.interpolation === 'linear'));
  assert.equal(recording.endFrame, 241);
});

test('录制相同朝向的四元数符号翻转时保持连续，迟到的采样不倒退时间', () => {
  const recording = createMotionRecording({ fps: 24, startFrame: 1, durationSeconds: 10 });
  recording.sample(0, pose(0));
  recording.sample(1000, { ...pose(1), quaternion: [0, 0, 0, -1] });
  recording.sample(500, pose(2));
  assert.deepEqual(recording.keys.map((key) => key.frame), [1, 25]);
  assert.equal(recording.keys[1].transform.quaternion[3], 1);
});

test('录制快照不随相机继续移动而变化，并保留录制段外及其他对象关键帧', () => {
  const recording = createMotionRecording({ fps: 24, startFrame: 25, durationSeconds: 10 });
  const initial = pose(2);
  recording.sample(0, initial);
  initial.position[0] = 99;
  recording.sample(1000, pose(3));
  assert.equal(recording.keys[0].transform.position[0], 2);
  const actorKeys = [{ frame: 10, transform: pose(10), interpolation: 'hold' }];
  const existing = { camera: [1, 25, 49, 100].map((frame) => ({ frame, transform: pose(frame), interpolation: 'smooth' })), actor: actorKeys };
  const merged = mergeRecording(existing, 'camera', recording.keys);
  assert.deepEqual(merged.camera.map((key) => key.frame), [1, 25, 49, 100]);
  assert.equal(merged.camera[1].transform.position[0], 2);
  assert.equal(merged.camera[2].transform.position[0], 3);
  assert.equal(merged.actor, actorKeys);
  assert.equal(existing.camera[1].transform.position[0], 25);
});

test('静止录制保留首尾，提早停止只替换实际录下的时间段', () => {
  const recording = createMotionRecording({ fps: 24, startFrame: 1, durationSeconds: 10 });
  recording.sample(0, pose(0));
  recording.sample(2000, pose(0));
  assert.deepEqual(recording.keys.map((key) => key.frame), [1, 49]);
  assert.equal(mergeRecording({ camera: [{ frame: 100 }] }, 'camera', recording.keys).camera.at(-1).frame, 100);
});
