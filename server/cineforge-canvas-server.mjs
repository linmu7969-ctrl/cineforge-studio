import { createServer, request } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream';

const distDirectory = fileURLToPath(new URL('../cineforge-canvas/dist/', import.meta.url));
const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;
const id = '[a-zA-Z0-9_-]{1,100}';
const studioRoutes = [
  /^\/api\/(health|status)$/,
  new RegExp(`^/api/workbench/projects/${id}/(editor|assets|generate|export-video|edit-media|jobs|agent-canvas)$`),
  new RegExp(`^/api/workbench/projects/${id}/jobs/${id}(/resolve)?$`),
  new RegExp(`^/api/workbench/projects/${id}/web-images(?:/${id}(?:/(?:claim|cancel|release|submitted|result|resume))?)?$`),
  /^\/media\/[a-zA-Z0-9_-]+\.(png|jpg|webp|gif|mp4|webm|mp3|wav)$/,
];
const workbenchAssets = new RegExp(`^/api/projects/${id}/cineforge/(?:assets(?:/${id})?|shots)$`);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.woff2': 'font/woff2',
};

function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !loopback.test(url.host) || url.origin !== value) throw new Error('画布服务只接受回环地址');
  return url;
}

function reply(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
}

function proxy(req, res, target, timeout) {
  const headers = {};
  for (const key of ['content-type', 'content-length', 'cookie', 'range', 'if-modified-since', 'if-none-match']) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  const upstream = request(target, { method: req.method, headers }, incoming => {
    const responseHeaders = {};
    for (const key of ['content-type', 'content-length', 'cache-control', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      if (incoming.headers[key]) responseHeaders[key] = incoming.headers[key];
    }
    res.writeHead(incoming.statusCode || 502, responseHeaders);
    pipeline(incoming, res, () => {});
  });
  upstream.setTimeout(timeout, () => upstream.destroy(new Error('request timed out')));
  upstream.on('error', () => {
    if (!res.headersSent) reply(res, 502, '本地创作服务暂不可用，请重试');
    else res.destroy();
  });
  res.once('close', () => upstream.destroy());
  req.pipe(upstream);
}

export function createCanvasServer({ studioOrigin, workbenchOrigin }) {
  const studio = localOrigin(studioOrigin);
  const workbench = localOrigin(workbenchOrigin);
  return createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${workbench.origin}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (!req.headers.host || !loopback.test(req.headers.host)) return reply(res, 403, '请通过本机工作台访问画布');
    const readOnly = req.method === 'GET' || req.method === 'HEAD';
    if (!readOnly && ((req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']))) {
      return reply(res, 403, '请求来源不允许');
    }
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith('/studio-api/')) {
        const subpath = pathname.slice('/studio-api'.length);
        if (!studioRoutes.some(route => route.test(subpath))) return reply(res, 404, '接口不存在');
        if (!readOnly && !['POST', 'PUT'].includes(req.method)) return reply(res, 405, '不支持此操作');
        const timeout = /\/(export-video|edit-media)$/.test(subpath) ? 310000 : 45000;
        return proxy(req, res, new URL(subpath, studio), timeout);
      }
      if (workbenchAssets.test(pathname)) {
        if (!readOnly) return reply(res, 405, '不支持此操作');
        return proxy(req, res, new URL(pathname, workbench), 30000);
      }
      if (!readOnly) return reply(res, 405, '不支持此操作');
      const file = resolve(distDirectory, '.' + (pathname === '/' || pathname === '/project' ? '/index.html' : pathname));
      const location = relative(distDirectory, file);
      if (location.startsWith('..') || isAbsolute(location)) return reply(res, 404, '页面不存在');
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) return reply(res, 404, '页面不存在');
      res.writeHead(200, {
        'Content-Type': mime[extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      pipeline(createReadStream(file), res, () => {});
    } catch {
      if (!res.headersSent) reply(res, 400, '画布请求无效');
      else res.destroy();
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = createCanvasServer({
    studioOrigin: process.env.CINEFORGE_STUDIO_ORIGIN,
    workbenchOrigin: process.env.CINEFORGE_WORKBENCH_ORIGIN,
  });
  server.listen(Number(process.env.PORT || 7872), '127.0.0.1', () => console.log('CineForge Canvas ready'));
}
