import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveBlenderExecutable } from '../server/blender.mjs';

test('Blender exports a version after file loading leaves the timer without a window', {
  skip: process.env.TUNSENG_TEST_BLENDER_EXPORT !== '1', timeout: 60_000,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'whitebox-export-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const blend = join(root, 'scene.blend'), glb = join(root, 'scene.glb');
  const script = join(root, 'check.py');
  writeFileSync(script, `import bpy
from pathlib import Path
helpers = Path(${JSON.stringify(resolve('blender/whitebox.py'))}).read_text(encoding='utf-8').split("action = payload['action']")[0]
namespace = {'_TUNSENG_INPUT': {}}
exec(helpers, namespace)
scene = bpy.context.scene
with bpy.context.temp_override(window=None):
    assert bpy.context.window is None
    namespace['save_and_export'](scene, ${JSON.stringify(blend)}, ${JSON.stringify(glb)})
print('CONTEXT_EXPORT_OK')
`);
  const executable = resolveBlenderExecutable();
  const { stdout } = await promisify(execFile)(executable,
    ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--python', script],
    { windowsHide: true, timeout: 55_000 });
  assert.match(stdout, /CONTEXT_EXPORT_OK/);
  assert.equal(readFileSync(blend).subarray(0, 7).toString(), 'BLENDER');
  assert.equal(readFileSync(glb).subarray(0, 4).toString(), 'glTF');
});
