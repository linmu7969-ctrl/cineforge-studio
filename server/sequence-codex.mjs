import { internalPrompt } from './internal-prompts.mjs';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const string = { type: 'string' };
const planSchema = {
  type: 'object',
  properties: {
    scenePrompt: string, actorPrompt: string, motionPrompt: string,
    cameraMove: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
  },
  required: ['scenePrompt', 'actorPrompt', 'motionPrompt', 'cameraMove'],
  additionalProperties: false,
};
const reviewSchema = {
  type: 'object', properties: { retry: { type: 'boolean' }, reason: string },
  required: ['retry', 'reason'], additionalProperties: false,
};

async function structuredCodex(prompt, schema, images = []) {
  const cli = process.env.TUNSENG_CODEX_EXE || (process.env.APPDATA
    ? join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js') : '');
  if (!cli || !existsSync(cli)) throw new Error('没有找到本机 Codex CLI，请先检查 Codex 登录和执行路径');
  const folder = mkdtempSync(join(tmpdir(), 'tunseng-codex-'));
  const schemaFile = join(folder, 'schema.json'), outputFile = join(folder, 'result.json');
  try {
    writeFileSync(schemaFile, JSON.stringify(schema), { flag: 'wx' });
    const args = [
      'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
      '-c', 'model_reasoning_effort="low"',
      '--sandbox', 'read-only', '--color', 'never',
      '--output-schema', schemaFile, '--output-last-message', outputFile,
      ...images.flatMap((path) => ['--image', path]), '--', prompt,
    ];
    const isScript = extname(cli).toLowerCase() === '.js';
    const execution = runFile(isScript ? process.execPath : cli, isScript ? [cli, ...args] : args, {
      cwd: folder, timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    execution.child.stdin.end();
    await execution;
    return JSON.parse(readFileSync(outputFile, 'utf8'));
  } catch (error) {
    throw new Error('本机 Codex 暂未返回有效结果，请检查登录和网络后继续', { cause: error });
  } finally {
    for (const file of [schemaFile, outputFile]) if (existsSync(file)) unlinkSync(file);
    rmdirSync(folder);
  }
}

export const sequenceCodex = {
  async plan(description, shot, root) {
    const result = await structuredCodex([
      internalPrompt('codex.plan', root),
      JSON.stringify({ description, title: shot.title, aspect: shot.aspect,
        existingScene: shot.scenePrompt.slice(0, 1600), existingActor: shot.actorPrompt.slice(0, 1600) }),
    ].join('\n'), planSchema);
    if (!['scenePrompt', 'actorPrompt', 'motionPrompt'].every((key) =>
      typeof result[key] === 'string' && result[key].trim() && result[key].length <= 1600) ||
      !Array.isArray(result.cameraMove) || result.cameraMove.length !== 3 ||
      !result.cameraMove.every((value) => Number.isFinite(value) && Math.abs(value) <= 3)) {
      throw new Error('Codex 返回的镜头参数无效');
    }
    return result;
  },
  async review({ kind, prompt, images }, root) {
    const result = await structuredCodex([
      internalPrompt('codex.review', root),
      kind === 'scene' ? '空景必须无人。' : '人物需要沿用已确认空景的方向和空间。',
      JSON.stringify({ description: prompt }),
    ].join('\n'), reviewSchema, images);
    if (typeof result.retry !== 'boolean' || typeof result.reason !== 'string') throw new Error('Codex 返回的检查结果无效');
    return { retry: result.retry, reason: result.reason.slice(0, 320) };
  },
};

