import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildH3KeyframeConfig } from '../server/keyframes.mjs';

// Local JSON only. This command has no ComfyUI upload or queue client.
const [framesPath, outputPath = 'data/keyframes-dry-run/prompt.json'] = process.argv.slice(2);
if (!framesPath) throw new Error('Usage: node scripts/h3-keyframes-dry-run.mjs <frames.json> [prompt.json]');
const input = JSON.parse(readFileSync(resolve(framesPath), 'utf8'));
const workflow = JSON.parse(readFileSync(new URL('../workflows/minimax-h3-fl2v-8gb.api.json', import.meta.url), 'utf8'));
const config = buildH3KeyframeConfig({ workflow, imageNodeId: '17', imageInput: 'image', lastImageNodeId: '18' }, input.frames);
if (input.prompt !== undefined && typeof input.prompt !== 'string') throw new Error('prompt must be a string');
config.workflow['8'].inputs.prompt = input.prompt || '';
const output = resolve(outputPath), manifest = output + '.frames.json';
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify({ prompt: config.workflow, client_id: 'tunseng-keyframes-dry-run' }, null, 2));
writeFileSync(manifest, JSON.stringify({ dryRun: true, source: resolve(framesPath), keyframes: config.keyframes,
  note: 'No uploads or generation submitted. Image names must already exist in ComfyUI input before actual use.' }, null, 2));
console.log(JSON.stringify({ dryRun: true, output, manifest, frames: config.keyframes.map(f => ({ frame: f.frame, frameIdx: f.frameIdx })) }, null, 2));
