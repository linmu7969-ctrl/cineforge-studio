import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureWan3Reference, referenceTiming } from '../server/wan3-reference.mjs';
import sharp from 'sharp';

test('reference timing preserves five seconds at 24fps without H3 padding', () => {
  assert.deepEqual(referenceTiming({ startFrame: 10, endFrame: 135, fps: 25 }, '9:16'), {
    width: 360, height: 640, fps: 24, frameCount: 120, durationSeconds: 5,
  });
  assert.equal(referenceTiming({ startFrame: 1, endFrame: 125, fps: 24 }, '16:9').frameCount, 124);
  assert.throws(() => referenceTiming({ startFrame: 1, endFrame: 400, fps: 24 }, '9:16'), /15/);
  assert.throws(() => referenceTiming({ startFrame: 1, endFrame: 10, fps: 24 }, '9:16'), /1/);
});

test('reference export rejects missing or changed whitebox before launching Blender', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-render-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let launched = false;
  const store = { root, getWhitebox: () => null };
  await assert.rejects(() => captureWan3Reference({ store, shotId: 's', whiteboxRevision: 2, output: join(root, 'wan3/reference/test'), runFile: async () => { launched = true; } }), /白膜/);
  assert.equal(launched, false);
});

test('short output requests an equal-length reference clip without changing its original frame rate', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-short-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blendPath = join(root, 'saved.blend'); writeFileSync(blendPath, 'unchanged');
  const store = { root, getWhitebox: () => ({ revision: 2, blendPath, signature: 'sig' }), getShot: () => ({ aspect: '16:9' }) };
  let requested;
  const runFile = async (_executable, args) => {
    requested = JSON.parse(args.at(-1));
    throw Error('captured render request');
  };
  await assert.rejects(() => captureWan3Reference({ store, shotId: 's', whiteboxRevision: 2, durationSeconds: 2, output: join(root, 'wan3/reference/test'), runFile }), /captured render request/);
  assert.equal(requested.durationSeconds, 2);
  assert.equal(readFileSync(blendPath, 'utf8'), 'unchanged');
});

test('reference export rejects source-file mutation during background rendering', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-render-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blendPath = join(root, 'saved.blend'); writeFileSync(blendPath, 'before');
  const store = { root, getWhitebox: () => ({ revision: 2, blendPath, signature: 'sig' }), getShot: () => ({ aspect: '9:16' }) };
  const runFile = async () => {
    writeFileSync(blendPath, 'after');
    return { stdout: 'TUNSENG_WAN3_JSON=' + JSON.stringify({ motion: { startFrame: 1, endFrame: 121, fps: 24 }, width: 360, height: 640, fps: 24, frameCount: 120, durationSeconds: 5, poses: Array.from({ length: 120 }, () => ({})) }) };
  };
  await assert.rejects(() => captureWan3Reference({ store, shotId: 's', whiteboxRevision: 2, output: join(root, 'wan3/reference/test'), runFile }), /变化/);
  assert.equal(readFileSync(blendPath, 'utf8'), 'after');
});

test('unlit black RGB frames are rejected before encoding or cloud upload', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wan3-black-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const blendPath = join(root, 'saved.blend'); writeFileSync(blendPath, 'unchanged');
  const store = { root, getWhitebox: () => ({ revision: 2, blendPath, signature: 'sig' }), getShot: () => ({ aspect: '16:9' }) };
  const output = join(root, 'wan3/reference/test');
  const runFile = async executable => {
    assert.notEqual(executable, 'ffmpeg', 'black frames must stop before encoding');
    for (const index of [0, 12, 23]) await sharp({ create: { width: 640, height: 360, channels: 3, background: '#000000' } }).png().toFile(join(output, `rgb-${String(index).padStart(5, '0')}.png`));
    return { stdout: 'TUNSENG_WAN3_JSON=' + JSON.stringify({ motion: { startFrame: 1, endFrame: 25, fps: 24 }, width: 640, height: 360, fps: 24, frameCount: 24, durationSeconds: 1, poses: Array.from({ length: 24 }, () => ({})) }) };
  };
  await assert.rejects(() => captureWan3Reference({ store, shotId: 's', whiteboxRevision: 2, output, runFile }), /参考片.*全黑/);
  assert.equal(readFileSync(blendPath, 'utf8'), 'unchanged');
});
