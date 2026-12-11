import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createStore } from './store.mjs';
import { importImage } from './assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const roles = ['identity', 'costume', 'scene', 'composition', 'lighting'];
const result = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const fail = (error) => ({ isError: true, content: [{ type: 'text', text: error.message || '工作台操作失败' }] });
const wrap = (fn) => async (args) => { try { return result(await fn(args)); } catch (error) { return fail(error); } };

function incomingFile(store, filePath) {
  const incoming = join(store.root, 'incoming');
  mkdirSync(incoming, { recursive: true });
  const root = realpathSync(incoming), file = realpathSync(resolve(filePath));
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !statSync(file).isFile()) throw new Error(`结果文件须先复制到工作台 incoming 目录：${incoming}`);
  return file;
}

export function createWorkbenchMcp(store) {
  const server = new McpServer({ name: 'tunseng-workbench', version: '0.1.0' }, {
    instructions: '按工作台任务串行执行。首尾帧须先由用户确认参考与选项；默认直接成图，白膜与单独空景按需使用。普通人物入景有场景时使用用户已确认的空景；未填写场景且未选用场景图片时使用纯白背景。先领取任务再使用普通 GPT 网页；提交后立刻记录，状态不明时核对原对话，禁止重复发送。成图须由用户在工作台确认。',
  });
  server.registerTool('list_shots', { description: '列出工作台中的镜头与空景确认状态。', inputSchema: {} }, wrap(() => store.listShots()));
  server.registerTool('create_shot', {
    description: '建立一个镜头草稿；不生成图片。',
    inputSchema: { title: z.string().min(1), aspect: z.string().default('9:16'), scenePrompt: z.string().default(''), actorPrompt: z.string().default('') },
  }, wrap((args) => store.createShot(args)));
  server.registerTool('duplicate_shot', {
    description: '复制镜头的提示词、设置和仍可用的参考绑定，建立新的镜头草稿。',
    inputSchema: { shotId: z.string(), title: z.string().min(1).optional() },
  }, wrap(({ shotId, title }) => store.duplicateShot(shotId, { title })));
  server.registerTool('get_shot', {
    description: '读取镜头、提示词、参考用途及已导入参考图的本地路径。', inputSchema: { shotId: z.string() },
  }, wrap(({ shotId }) => ({ ...store.getShot(shotId), references: store.getShotAssets(shotId), runs: store.listRuns().filter((run) => run.shotId === shotId) })));
  server.registerTool('get_asset', {
    description: '读取已导入参考图的本地路径、尺寸与摘要，可用于授权的网页上传。', inputSchema: { assetId: z.string() },
  }, wrap(({ assetId }) => store.getAsset(assetId)));
  server.registerTool('link_reference', {
    description: '将已导入图片按人物、服装、场景、构图或布光用途绑定到镜头。',
    inputSchema: { shotId: z.string(), assetId: z.string(), role: z.enum(roles) },
  }, wrap(({ shotId, assetId, role }) => store.linkAsset(shotId, assetId, role)));
  server.registerTool('batch_link_reference', {
    description: '按指定用途，将一张参考图绑定到同一项目中的多个镜头。',
    inputSchema: { projectId: z.string(), assetId: z.string(), shotIds: z.array(z.string()).min(1), role: z.enum(roles) },
  }, wrap(({ projectId, ...input }) => store.batchLinkAsset(projectId, input)));
  server.registerTool('claim_task', {
    description: '领取一个空景或人物任务。有场景时人物任务要求用户已确认当前空景；无场景时直接生成白底人物。同一时间只允许一个任务。',
    inputSchema: { shotId: z.string(), kind: z.enum(['scene', 'actor']) },
  }, wrap(({ shotId, kind }) => store.claimRun(shotId, kind)));
  server.registerTool('report_submission', {
    description: '普通 GPT 网页接收请求后记录对话地址，避免断线重复发送。',
    inputSchema: { runId: z.string(), chatUrl: z.string().url().optional() },
  }, wrap(({ runId, chatUrl }) => store.markSubmitted(runId, { chatUrl })));
  server.registerTool('report_result', {
    description: '将下载的真实图片登记为任务结果；待核对任务须先检查原对话，补登记同一个请求的已有图片，禁止重复发送。先将文件复制到工作台 data/incoming 目录，不代表用户已确认。',
    inputSchema: { runId: z.string(), filePath: z.string() },
  }, wrap(async ({ runId, filePath }) => {
    const run = store.getRun(runId);
    if (!['running', 'needs_review'].includes(run.status)) throw new Error('任务不接受结果');
    const file = incomingFile(store, filePath);
    const asset = await importImage(store, { name: file.split(/[\\/]/).pop(), bytes: readFileSync(file), role: run.kind === 'scene' ? 'scene_result' : 'actor_result',
      provenance: { source: 'chatgpt-browser', runId: run.id, chatUrl: run.chatUrl, frame: run.inputs.shot.sceneFrame } });
    return { run: store.finishRun(runId, { status: 'completed', resultAssetId: asset.id }), asset };
  }));
  server.registerTool('report_failure', {
    description: '记录失败；已经提交过的任务转为待核对，不能自动重复提交。',
    inputSchema: { runId: z.string(), detail: z.string().max(2000).optional() },
  }, wrap(({ runId, detail }) => store.finishRun(runId, { status: 'failed', detail })));
  server.registerTool('list_runs', { description: '查看执行任务和待核对状态。', inputSchema: {} }, wrap(() => store.listRuns()));
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const store = createStore({ root: resolve(process.env.TUNSENG_DATA_DIR || join(here, '../data')) });
  const server = createWorkbenchMcp(store);
  await server.connect(new StdioServerTransport());
  process.on('SIGTERM', () => { store.close(); process.exit(0); });
  process.on('SIGINT', () => { store.close(); process.exit(0); });
}
