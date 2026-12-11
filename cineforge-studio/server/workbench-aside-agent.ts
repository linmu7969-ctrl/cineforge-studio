import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type express from 'express';
import { HttpError } from './errors';

export type WebAgentProvider = 'gemini-web' | 'gpt-web';

export interface WebAgentInput {
  provider: WebAgentProvider;
  prompt: string;
  attachments?: { url: string; name: string }[];
  onText?: (delta: string) => void;
}

export interface WebAgentResult {
  text: string;
  streamedLen: number;
}

export type WebAgentRunner = (input: WebAgentInput, signal: AbortSignal) => Promise<string | WebAgentResult>;

export function parseWebAgentModel(model?: string): WebAgentProvider | null {
  if (model === 'aside:gemini-web') return 'gemini-web';
  if (model === 'aside:gpt-web') return 'gpt-web';
  return null;
}

type BrowserChatResult =
  | { state: 'ok'; text: string; streamedLen?: number }
  | { state: 'error'; detail: string };

const browserCode = readFileSync(new URL('./workbench-aside-agent-browser.js', import.meta.url), 'utf8');
const responseTag = 'WORKBENCH_WEB_AGENT ';

const activeStreams = new Map<string, { token: Buffer; onText: (delta: string) => void }>();

export function attachWebAgentStreamRoute(app: express.Express) {
  app.post('/api/workbench/agent-stream/:id', (req, res) => {
    const entry = activeStreams.get(String(req.params.id));
    if (!entry) { res.status(404).end(); return; }
    const header = Buffer.from(String(req.get('x-agent-stream-token') || ''), 'utf8');
    if (header.length !== entry.token.length || !timingSafeEqual(header, entry.token)) {
      res.status(403).end();
      return;
    }
    const delta = typeof req.body?.delta === 'string' ? req.body.delta : '';
    if (delta) entry.onText(delta);
    res.status(204).end();
  });
}

export function createAsideWebAgentRunner(env: NodeJS.ProcessEnv): WebAgentRunner {
  const installed = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Aside', 'CLI', 'current', 'aside.exe');
  const executable = env.WORKBENCH_ASIDE_CLI || (installed && existsSync(installed) ? installed : 'aside');

  return async (input, signal) => {
    const streamId = randomUUID();
    const streamToken = randomBytes(16).toString('hex');
    const mediaOrigin = 'http://127.0.0.1:' + (env.PORT || '7871');
    if (input.onText) {
      activeStreams.set(streamId, { token: Buffer.from(streamToken, 'utf8'), onText: input.onText });
    }
    const script = 'const job = ' + JSON.stringify({
      provider: input.provider,
      prompt: input.prompt,
      attachments: input.attachments || [],
      mediaOrigin,
      streamUrl: input.onText ? `${mediaOrigin}/api/workbench/agent-stream/${streamId}` : undefined,
      streamToken: input.onText ? streamToken : undefined,
    }) + ';\n' + browserCode;

    try {
      const result = await new Promise<BrowserChatResult>((resolve, reject) => {
        const child = spawn(executable, [
          'repl', '--json', '--file', '-', '--host', 'local', '--agent', 'chatgpt', '--title', '工作台创作 Agent',
          ...(env.WORKBENCH_ASIDE_PROFILE ? ['--profile', env.WORKBENCH_ASIDE_PROFILE] : []),
        ], { env, signal, timeout: 124000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });

        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.stdin.on('error', () => {});
        child.on('error', (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') reject(new HttpError(502, '没有找到 Aside。请打开本机 Aside 并确认命令行已安装后重试'));
          else reject(new HttpError(502, '连接 Aside 时中断，请检查本机 Aside 是否在线'));
        });
        child.on('close', () => {
          try {
            const parsed = JSON.parse(output.trim()) as { run?: { content?: Array<{ text?: string }>; error?: string } };
            for (const item of parsed.run?.content || []) {
              const line = item.text?.split(/\r?\n/).find(text => text.startsWith(responseTag));
              if (line) return resolve(JSON.parse(line.slice(responseTag.length)) as BrowserChatResult);
            }
          } catch { /* No reliable response from Aside. */ }
          reject(new HttpError(502, 'Aside 未返回网页 Agent 回复，请确认本机 Aside 已打开且网页已登录'));
        });
        child.stdin.end(script, 'utf8');
      });

      if (result.state === 'error') throw new HttpError(502, result.detail || '网页版 Agent 回复失败');
      return { text: result.text, streamedLen: result.streamedLen ?? 0 };
    } finally {
      activeStreams.delete(streamId);
    }
  };
}
