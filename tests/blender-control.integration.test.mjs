import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Quaternion, Vector3 } from 'three';
import { createStore } from '../server/store.mjs';
import { BlenderBridge, resolveBlenderExecutable } from '../server/blender.mjs';

test('真实独立Blender导出转弯、停顿、变焦深度视频，保留源文件和逐帧时间', { skip: process.env.TUNSENG_TEST_BLENDER_CONTROL !== '1', timeout: 180_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'blender-depth-test-'));
  const store = createStore({ root }), bridge = new BlenderBridge({ store });
  t.after(async () => {
    await bridge.close(); store.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    rmSync(root, { recursive: true, force: true });
  });
  const executable = resolveBlenderExecutable();
  bridge.invoke = async payload => {
    const { stdout } = await promisify(execFile)(executable, ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
      '--python', resolve('blender/whitebox.py'), '--', JSON.stringify(payload)], { windowsHide: true, timeout: 60_000 });
    return JSON.parse(stdout.match(/TUNSENG_JSON=(\{[^\r\n]*\})/)[1]);
  };
  const shot = store.createShot({ title: 'isolated camera control', aspect: '16:9' });
  const initial = await bridge.create(shot.id);
  const camera = initial.snapshot.objects.find(o => o.role === 'camera');
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.15).multiply(new Quaternion().fromArray(camera.quaternion)).toArray();
  const keys = [
    [7, camera.position, camera.quaternion, 35],
    [13, [camera.position[0] + 0.5, ...camera.position.slice(1)], camera.quaternion, 50],
    [19, [camera.position[0] + 0.5, ...camera.position.slice(1)], camera.quaternion, 50],
    [31, [camera.position[0] + 0.5, camera.position[1], camera.position[2] - 0.5], turn, 35],
  ].map(([frame, position, quaternion, lens]) => ({ frame, interpolation: 'linear', transform: { position, quaternion, lens, scale: camera.scale } }));
  const saved = await bridge.updateTracks(shot.id, { expectedRevision: initial.revision, tracks: { [camera.name]: keys } });
  const original = readFileSync(saved.blendPath);
  const result = await bridge.captureControlVideo(shot.id, { expectedRevision: saved.revision, output: join(root, 'video/control/probe'), width: 320, height: 192 });
  const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
  assert.equal(manifest.frameCount, 39); assert.equal(manifest.activeFrames, 25); assert.equal(manifest.paddingFrames, 14);
  assert.equal(manifest.outputFps, 24);
  assert.deepEqual([manifest.poses[0].sourceFrame, manifest.poses[6].sourceFrame, manifest.poses[12].sourceFrame, manifest.poses[24].sourceFrame], [7, 13, 19, 31]);
  assert.deepEqual(manifest.poses[6].worldMatrix, manifest.poses[12].worldMatrix);
  assert.notDeepEqual(manifest.poses[0].worldMatrix, manifest.poses[24].worldMatrix);
  assert.deepEqual([manifest.poses[0].lensMm, manifest.poses[6].lensMm, manifest.poses[12].lensMm, manifest.poses[24].lensMm], [35, 50, 50, 35]);
  for (const pose of manifest.poses.slice(25)) assert.deepEqual(pose.worldMatrix, manifest.poses[24].worldMatrix);
  assert.deepEqual(readFileSync(saved.blendPath), original);
  if (process.env.TUNSENG_CONTROL_TEST_OUTPUT) {
    const output = resolve(process.env.TUNSENG_CONTROL_TEST_OUTPUT);
    mkdirSync(output, { recursive: true });
    for (const file of [result.path, result.manifestPath, saved.blendPath]) copyFileSync(file, join(output, file === saved.blendPath ? 'probe.blend' : file.slice(dirname(file).length + 1)));
  }
});
