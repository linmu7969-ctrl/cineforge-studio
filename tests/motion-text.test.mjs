import test from 'node:test';
import assert from 'node:assert/strict';
import { describeMotion } from '../server/blender.mjs';

function camera(position, forward, heading) {
  return { position, forward, lensMm: 35, heightMeters: position[2], headingDegrees: heading, pitchDegrees: 0 };
}

test('运镜文字写出焦距、机位、方向、距离和时长', () => {
  const frames = [
    { slot: 'first', frame: 1, camera: camera([0, 0, 2], [0, 1, 0], 90) },
    { slot: 'middle', frame: 62, camera: camera([0.25, 0.1, 2], [0, 1, 0], 90) },
    { slot: 'last', frame: 124, camera: camera([0.5, 0.2, 2.1], [0, 1, 0], 90) },
  ];
  const text = describeMotion(frames, {
    movement: 'translation', distanceMeters: 0.55, rotationDegrees: 0, durationSeconds: 5.17, unitScale: 1,
  });
  assert.match(text, /焦距 35 mm/);
  assert.match(text, /机位高 2\.00 m/);
  assert.match(text, /朝向 90\.0°/);
  assert.match(text, /右移 0\.50 米/);
  assert.match(text, /推近 0\.20 米/);
  assert.match(text, /升高 0\.10 米/);
  assert.match(text, /时长 5\.17 秒/);
});

test('固定机位和左转写进中文运镜', () => {
  const still = describeMotion([
    { slot: 'first', frame: 1, camera: camera([1, 2, 1.6], [1, 0, 0], 0) },
    { slot: 'last', frame: 10, camera: camera([1, 2, 1.6], [1, 0, 0], 0) },
  ], { movement: 'static', distanceMeters: 0, rotationDegrees: 0, durationSeconds: 2, unitScale: 1 });
  assert.match(still, /固定机位/);
  const turned = describeMotion([
    { slot: 'first', frame: 1, camera: camera([0, 0, 1], [1, 0, 0], 0) },
    { slot: 'last', frame: 10, camera: camera([0, 0, 1], [0, 1, 0], 90) },
  ], { movement: 'rotation', distanceMeters: 0, rotationDegrees: 90, durationSeconds: 2, unitScale: 1 });
  assert.match(turned, /左转 90\.0°/);
});
