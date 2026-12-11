import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as keyframes from '../server/keyframes.mjs';

const config = () => ({
  workflow: JSON.parse(readFileSync(new URL('../workflows/minimax-h3-fl2v-8gb.api.json', import.meta.url))),
  imageNodeId: '17', imageInput: 'image', lastImageNodeId: '18', lastImageInput: 'image',
  promptNodeId: '8', promptInput: 'prompt',
});
const frames = [1, 63, 124].map((frame, index) => ({ frame, image: `frame-${index}.png` }));

test('H3 keyframes map Blender time to 124 frames and chain only positive, keeping the shared latent', () => {
  assert.equal(typeof keyframes.buildH3KeyframeConfig, 'function');
  const original = config(), before = structuredClone(original);
  const result = keyframes.buildH3KeyframeConfig(original, frames);
  assert.deepEqual(original, before);
  assert.deepEqual(result.keyframes.map(f => f.frameIdx), [0, 62, 123]);
  assert.deepEqual(result.workflow['8'].inputs.first_frame, ['17', 0]);
  assert.equal(result.workflow['8'].inputs.last_frame, undefined);
  assert.equal(result.workflow['18'], undefined);
  const guides = Object.entries(result.workflow).filter(([, n]) => n.class_type === 'MiniMaxH3AddGuide');
  assert.equal(guides.length, 2);
  for (const [index, [, guide]] of guides.entries()) {
    assert.deepEqual(guide.inputs.positive, index ? [guides[0][0], 0] : ['8', 0]);
    assert.deepEqual(guide.inputs.latent, ['8', 1]);
    assert.deepEqual(guide.inputs.vae, ['4', 0]);
    assert.equal(guide.inputs.frame_idx, [62, 123][index]);
    assert.equal(result.workflow[guide.inputs.image[0]].inputs.image, frames[index + 1].image);
  }
  assert.deepEqual(result.workflow['9'].inputs.conditioning, [guides[1][0], 0]);
  assert.deepEqual(result.workflow['13'].inputs.latent_image, ['8', 1]);
  assert.equal(result.workflow['15'].inputs.fps, 24);
});

test('H3 mapping uses actual start/end, handles five frames and rejects ambiguous timing/workflows', () => {
  assert.equal(typeof keyframes.buildH3KeyframeConfig, 'function');
  const values = [7, 19, 31, 43, 55].map(frame => ({ frame, image: `${frame}.png` }));
  assert.deepEqual(keyframes.buildH3KeyframeConfig(config(), values).keyframes.map(f => f.frameIdx), [0, 31, 62, 92, 123]);
  for (const invalid of [[], values.slice(0, 2), [values[0], values[0], values[2]], [...values].reverse()]) {
    assert.throws(() => keyframes.buildH3KeyframeConfig(config(), invalid), /关键帧/);
  }
  const wrong = config(); wrong.workflow['8'].class_type = 'OtherVideo';
  assert.throws(() => keyframes.buildH3KeyframeConfig(wrong, frames), /MiniMaxH3ImageToVideo/);
});

test('Blender uniform sampling preserves endpoints, rounds midpoint and rejects impossible counts', () => {
  const source = readFileSync(new URL('../blender/whitebox.py', import.meta.url), 'utf8');
  assert.match(source, /def keyframe_slots\(/);
  const code = `import ast, json, math, sys
tree = ast.parse(sys.stdin.read())
function = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'keyframe_slots')
exec(compile(ast.Module(body=[function], type_ignores=[]), '<test>', 'exec'))
assert keyframe_slots(1, 124, 3) == {1: 'first', 63: 'middle', 124: 'last'}
assert list(keyframe_slots(7, 55, 5)) == [7, 19, 31, 43, 55]
assert list(keyframe_slots(7, 55, 5).values()) == ['first', 'key1', 'key2', 'key3', 'last']
for count in [2, 10, 3.5, True]:
    try: keyframe_slots(1, 124, count)
    except ValueError: pass
    else: raise AssertionError(count)
try: keyframe_slots(1, 3, 5)
except ValueError: pass
else: raise AssertionError('duplicate frames')
print('OK')`;
  assert.equal(execFileSync('python', ['-c', code], { input: source, encoding: 'utf8' }).trim(), 'OK');
});
