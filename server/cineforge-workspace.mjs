import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const workbenchDirectory = fileURLToPath(new URL('../', import.meta.url));
const origin = port => `http://127.0.0.1:${port}`;

async function requireFreePort(port) {
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`CineForge 端口 ${port} 已被占用`));
    });
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
    socket.setTimeout(1000, () => socket.destroy(new Error(`无法检查端口 ${port}`)));
  });
}

export class CineForgeWorkspace {
  constructor({ dataRoot, studioPort = 7871, canvasPort = 7872 }) {
    if (![studioPort, canvasPort].every(port => Number.isInteger(port) && port > 0 && port <= 65535) || studioPort === canvasPort) {
      throw new Error('CineForge 服务端口无效');
    }
    this.dataRoot = resolve(dataRoot, 'cineforge-studio');
    this.studioPort = studioPort;
    this.canvasPort = canvasPort;
    this.children = new Set();
    this.token = randomBytes(32).toString('base64url');
  }

  async startProcess({ directory, args, env, healthUrl, readyOutput }) {
    const child = spawn(process.execPath, args, {
      cwd: directory,
      env: { ...process.env, NODE_ENV: 'production', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.children.add(child);
    let output = '';
    let failure;
    child.on('error', error => { failure = error; });
    child.on('close', code => {
      this.children.delete(child);
      failure = new Error(`CineForge 服务退出（${code ?? '信号终止'}）`);
      if (!this.starting) this.stopChildren();
    });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => { output = (output + chunk).slice(-4000); });
    }
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (failure) throw new Error(`${failure.message}\n${output.trim()}`.trim());
      if (readyOutput.test(output)) {
        const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) }).catch(() => null);
        if (response?.ok) {
          await response.body?.cancel();
          return;
        }
      }
      await delay(150);
    }
    throw new Error(`等待 CineForge 服务启动超时\n${output.trim()}`.trim());
  }

  async start(workbenchOrigin) {
    const studioDirectory = join(workbenchDirectory, 'cineforge-studio');
    const canvasDirectory = join(workbenchDirectory, 'cineforge-canvas');
    const studioUrl = origin(this.studioPort);
    const canvasUrl = origin(this.canvasPort);
    if (!existsSync(join(studioDirectory, 'dist', 'index.html')) || !existsSync(join(canvasDirectory, 'dist', 'index.html'))) {
      throw new Error('CineForge 尚未构建，请在工作台目录运行 npm run build:cineforge');
    }
    await Promise.all([requireFreePort(this.studioPort), requireFreePort(this.canvasPort)]);
    await this.startProcess({
      directory: studioDirectory,
      args: ['--env-file-if-exists=.env', '--import', 'tsx', 'server/index.ts'],
      env: {
        PORT: String(this.studioPort), HOST: '127.0.0.1', DATA_DIR: this.dataRoot,
        WORKBENCH_ORIGIN: workbenchOrigin, WORKBENCH_BRIDGE_TOKEN: this.token,
        WORKBENCH_WAN3_CONFIG: join(resolve(this.dataRoot, '..'), 'wan3', 'config.json'),
      },
      healthUrl: `${studioUrl}/api/health`, readyOutput: /CineForge Studio running at/,
    });
    if (this.closing) return;
    await this.startProcess({
      directory: workbenchDirectory,
      args: ['server/cineforge-canvas-server.mjs'],
      env: { PORT: String(this.canvasPort), CINEFORGE_STUDIO_ORIGIN: studioUrl, CINEFORGE_WORKBENCH_ORIGIN: workbenchOrigin },
      healthUrl: `${canvasUrl}/studio-api/api/health`, readyOutput: /CineForge Canvas ready/,
    });
  }

  async open(project, workbenchOrigin) {
    if (this.closing) throw new Error('工作台正在关闭');
    if (!this.starting && this.children.size !== 2) {
      this.starting = this.start(workbenchOrigin).catch(error => {
        this.stopChildren();
        throw Object.assign(error, { status: 503 });
      }).finally(() => { this.starting = null; });
    }
    await this.starting;
    if (this.closing) throw new Error('工作台正在关闭');
    const studioUrl = origin(this.studioPort);
    const response = await fetch(`${studioUrl}/api/workbench/projects/${encodeURIComponent(project.id)}/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ name: project.name.slice(0, 100) }),
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法打开 CineForge 项目');
    const id = encodeURIComponent(result.project.id);
    return {
      canvasUrl: `${origin(this.canvasPort)}/?workbenchProject=${id}&workbenchOrigin=${encodeURIComponent(workbenchOrigin)}`,
      settingsUrl: `${studioUrl}/settings?embed=1&workbenchOrigin=${encodeURIComponent(workbenchOrigin)}`,
      agentUrl: `${studioUrl}/agent?project=${id}&embed=1&workbenchOrigin=${encodeURIComponent(workbenchOrigin)}`,
    };
  }

  stopChildren() {
    for (const child of this.children) child.kill();
  }

  async close() {
    this.closing = true;
    const closed = [...this.children].map(child => once(child, 'close').catch(() => {}));
    this.stopChildren();
    await Promise.all(closed);
  }
}
