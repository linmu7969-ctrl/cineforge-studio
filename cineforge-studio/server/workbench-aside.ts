import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebImageTask } from './workbench-web-images';

export type WebImageRunner = {
  submit(task: WebImageTask, signal: AbortSignal): Promise<string>;
  download(task: WebImageTask, signal: AbortSignal): Promise<{ name: string; bytes: Buffer }>;
};

export class AsideSubmissionError extends Error {
  constructor(message: string, readonly mayHaveSubmitted: boolean) { super(message); }
}

type BrowserResult =
  | { state: 'submitted'; sourceUrl: string }
  | { state: 'downloaded'; path: string; name: string }
  | { state: 'pending' }
  | { state: 'error'; detail: string; mayHaveSubmitted: boolean };

const browserCode = readFileSync(new URL('./workbench-aside-browser.js', import.meta.url), 'utf8');
const responseTag = 'WORKBENCH_WEB_IMAGE ';

export function createAsideWebImageRunner(env: NodeJS.ProcessEnv): WebImageRunner {
  const installed = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Aside', 'CLI', 'current', 'aside.exe');
  const executable = env.WORKBENCH_ASIDE_CLI || (installed && existsSync(installed) ? installed : 'aside');

  async function run(operation: 'submit' | 'download', task: WebImageTask, signal: AbortSignal) {
    const script = 'const job = ' + JSON.stringify({
      operation, provider: task.provider, prompt: task.prompt, ratio: task.ratio, sourceUrl: task.sourceUrl,
      kind: task.kind, duration: task.duration, frames: task.frames,
      references: task.references, mediaOrigin: 'http://127.0.0.1:' + (env.PORT || '7871'),
      flowHome: env.WORKBENCH_FLOW_URL,
    }) + ';\n' + browserCode;
    const result = await new Promise<BrowserResult>((resolve, reject) => {
      const child = spawn(executable, [
        'repl', '--json', '--file', '-', '--host', 'local', '--agent', 'chatgpt', '--title', '工作台网页生图',
        ...(env.WORKBENCH_ASIDE_PROFILE ? ['--profile', env.WORKBENCH_ASIDE_PROFILE] : []),
      ], { env, signal, timeout: 124000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let output = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
      child.stdin.on('error', () => {});
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') reject(new AsideSubmissionError('没有找到 Aside。请打开本机 Aside 并确认命令行已安装后重试', false));
        else reject(new AsideSubmissionError('连接 Aside 时中断，请检查本机 Aside 是否在线', operation === 'submit'));
      });
      child.on('close', () => {
        try {
          const parsed = JSON.parse(output.trim()) as { run?: { content?: Array<{ text?: string }>; error?: string } };
          for (const item of parsed.run?.content || []) {
            const line = item.text?.split(/\r?\n/).find(text => text.startsWith(responseTag));
            if (line) return resolve(JSON.parse(line.slice(responseTag.length)) as BrowserResult);
          }
        } catch { /* No reliable status from the browser. */ }
        reject(new AsideSubmissionError(
          operation === 'submit' ? 'Aside 未返回提交状态，请先核对原网页' : 'Aside 未返回下载状态，可重试回填',
          operation === 'submit',
        ));
      });
      child.stdin.end(script, 'utf8');
    });
    if (result.state === 'error') throw new AsideSubmissionError(result.detail, result.mayHaveSubmitted);
    return result;
  }

  return {
    async submit(task, signal) {
      const result = await run('submit', task, signal);
      if (result.state !== 'submitted') throw new AsideSubmissionError('网页未返回可核对的生成页面', true);
      return result.sourceUrl;
    },
    async download(task, signal) {
      const deadline = Date.now() + 8 * 60 * 1000;
      while (Date.now() < deadline) {
        const result = await run('download', task, signal);
        if (result.state === 'downloaded') {
          if (!isAbsolute(result.path)) throw new Error('Aside 没有返回可读取的原图路径');
          const info = await stat(result.path);
          if (!info.isFile() || info.size > 100 * 1024 * 1024) throw new Error('原图文件不可用或超过 100 MB');
          const name = basename(result.name);
          return { name, bytes: await readFile(result.path) };
        }
        await delay(4000, undefined, { signal });
      }
      throw new Error('等待网页生成超时，可重试回填原任务');
    },
  };
}
