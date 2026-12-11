import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { h3ControlTiming, findDepthControl, applyDepthTiming } from '../server/camera-control.mjs';
import { buildH3KeyframeConfig } from '../server/keyframes.mjs';

const config = () => ({ workflow: JSON.parse(readFileSync(new URL('../workflows/minimax-h3-blender-depth-8gb.api.json', import.meta.url))),
  imageNodeId: '17', imageInput: 'image', lastImageNodeId: '18', lastImageInput: 'image' });

test('Blender 10秒保持24fps与原运动节奏，只在结尾补H3网格帧', () => {
  const timing = h3ControlTiming({ startFrame: 7, endFrame: 247, fps: 24 });
  assert.deepEqual(timing, { startFrame: 7, endFrame: 247, sourceFps: 24, fps: 24, activeFrames: 241, frameCount: 243, paddingFrames: 2, durationSeconds: 10 });
  assert.equal(h3ControlTiming({ startFrame: 10, endFrame: 310, fps: 30 }).frameCount, 243);
  for (const bad of [{ startFrame: 1, endFrame: 1, fps: 24 }, { startFrame: 1, endFrame: 121, fps: 0 }, { startFrame: 1, endFrame: 500, fps: 24 }]) {
    assert.throws(() => h3ControlTiming(bad), /时间|15秒/);
  }
});

test('深度控制必须真实接进采样模型，拒绝空、关闭和断开的控制图', () => {
  const graph = config().workflow;
  assert.equal(findDepthControl(graph).videoNodeId, '20');
  assert.equal(findDepthControl({}), null);
  const ordinary = structuredClone(graph);
  delete ordinary['23']._meta;
  assert.equal(findDepthControl(ordinary), null, '普通姿态控制工作流不能被当成 Blender 深度工作流覆盖');
  for (const mutate of [g => { g['23'].inputs.strength = 0; }, g => { g['23'].inputs.control_video = ['17', 0]; }, g => { g['9'].inputs.model = ['6', 0]; }]) {
    const changed = structuredClone(graph); mutate(changed);
    assert.throws(() => findDepthControl(changed), /深度|控制/);
  }
});

test('关键帧按Blender秒数注入，不把2秒轨道拉长成5秒', () => {
  const c = config();
  const frames = [7, 31, 55].map(frame => ({ frame, image: `${frame}.png` }));
  const built = buildH3KeyframeConfig(c, frames);
  const timing = h3ControlTiming({ startFrame: 7, endFrame: 55, fps: 24 });
  applyDepthTiming(built, timing);
  assert.equal(built.workflow['8'].inputs.length, 56);
  assert.deepEqual(built.keyframes.map(f => f.frameIdx), [0, 24, 48]);
  assert.deepEqual(Object.values(built.workflow).filter(n => n.class_type === 'MiniMaxH3AddGuide').map(n => n.inputs.frame_idx), [24, 48]);
  assert.equal(built.workflow['15'].inputs.fps, 24);
  assert.equal(c.workflow['8'].inputs.length, 124);
});
