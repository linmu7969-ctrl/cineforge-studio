import test from 'node:test';
import assert from 'node:assert/strict';
import { blenderToWebPosition, webToBlenderPosition, blenderToWebQuaternion, webToBlenderQuaternion, blenderToWebScale, webToBlenderScale, blenderCameraToWebQuaternion, webCameraToBlenderQuaternion } from '../src/scene/coordinates.mjs';

test('Blender 的 Z 向上与网页坐标可相互还原', () => {
  assert.deepEqual(blenderToWebPosition([2, 3, 4]), [2, 4, -3]);
  assert.deepEqual(webToBlenderPosition([2, 4, -3]), [2, 3, 4]);
  assert.deepEqual(blenderToWebScale([0.5, 0.3, 1.8]), [0.5, 1.8, 0.3]);
  assert.deepEqual(webToBlenderScale([0.5, 1.8, 0.3]), [0.5, 0.3, 1.8]);
});

test('绕 Blender 竖直轴转动会成为网页竖直轴转动', () => {
  const s = Math.SQRT1_2;
  assert.deepEqual(blenderToWebQuaternion([0, 0, s, s]), [0, s, -0, s]);
  assert.deepEqual(webToBlenderQuaternion([0, s, 0, s]), [0, -0, s, s]);
});

test('拍摄相机的 Blender 四元数与实际导出的 GLB 相机方向相符', () => {
  const blender = [0.6127107143, 0.0131234974, 0.0169211719, 0.7900170684];
  const exported = [-0.1253745109, 0.0212447885, 0.0026853615, 0.9918783903];
  const actual = blenderCameraToWebQuaternion(blender);
  actual.forEach((value, i) => assert.ok(Math.abs(value - exported[i]) < 1e-6));
  webCameraToBlenderQuaternion(actual).forEach((value, i) => assert.ok(Math.abs(value - blender[i]) < 1e-6));
});
