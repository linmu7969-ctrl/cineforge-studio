import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5cAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const flowUrl = 'https://flow.google.com/project/flow-video-test';
const emptyCanvas = (nodes: unknown[]) => ({
  projectName: 'Test', activeCanvasId: 'canvas-1', removedCanvases: [],
  canvases: [{ id: 'canvas-1', name: 'Test', nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } }],
});
const imageNode = { id: 'image-1', type: 'image', data: {}, position: { x: 0, y: 0 } };

test('automatic web image and Flow video jobs wait for their saved nodes and return original bytes', { timeout: 12000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'workbench-auto-image-'));
  const sent: string[] = [];
  let rejectDownloadOnce = false;
  const sourceUrl = 'https://chatgpt.com/c/test-automatic';
  const runtime = createApp({
    dataDir: root, env: { WORKBENCH_ORIGIN: 'http://127.0.0.1:7869' }, startJobs: false,
    webImageRunner: {
      submit: async task => { sent.push(task.id); return task.kind === 'video' ? flowUrl : sourceUrl; },
      download: async task => {
        if (task.kind === 'video') {
          assert.equal(task.sourceUrl, flowUrl);
          assert.equal(task.duration, 5);
          assert.equal(task.frames, 1);
          assert.equal(task.references.length, 1);
          return { name: 'flow.mp4', bytes: mp4 };
        }
        assert.equal(task.sourceUrl, sourceUrl);
        if (rejectDownloadOnce) { rejectDownloadOnce = false; throw new Error('Download interrupted'); }
        return { name: 'original.png', bytes: png };
      },
    },
  });
  const server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const project = runtime.store.createProject('Test');
  const api = origin + '/api/workbench/projects/' + project.id;
  const call = async (suffix: string, method = 'GET', body?: unknown, status = 200) => {
    const response = await fetch(api + suffix, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  await call('/editor', 'PUT', { version: 0, document: emptyCanvas([imageNode]) });
  const input = { canvasId: 'canvas-1', nodeId: 'image-1', provider: 'gpt-web', prompt: 'One test image', ratio: '1:1', referenceIds: [], auto: true };
  const { task } = await call('/web-images', 'POST', input, 201);
  const repeat = await call('/web-images', 'POST', input);
  assert.equal(repeat.task.id, task.id);
  assert.deepEqual(sent, []);
  await call('/editor', 'PUT', {
    version: 1, document: emptyCanvas([{ ...imageNode, data: { studioWebImageTaskId: task.id } }]),
  });
  let latest = task;
  for (let index = 0; index < 40 && latest.stage !== 'succeeded'; index++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    latest = (await call('/web-images/' + task.id)).task;
  }
  assert.equal(latest.stage, 'succeeded');
  assert.deepEqual(sent, [task.id]);
  const { document } = await call('/editor');
  const node = document.canvases[0].nodes[0];
  assert.equal(node.data.studioWebImageTaskId, null);
  assert.equal(node.data.studioAssetId, latest.asset.id);
  assert.deepEqual(node.data.studioWebImageResult, { id: task.id, provider: 'gpt-web', sourceUrl });
  assert.deepEqual(Buffer.from(await (await fetch(origin + latest.asset.url)).arrayBuffer()), png);

  rejectDownloadOnce = true;
  const { task: second } = await call('/web-images', 'POST', { ...input, nodeId: 'image-2' }, 201);
  await call('/editor', 'PUT', {
    version: 2,
    document: emptyCanvas([node, { ...imageNode, id: 'image-2', data: { studioWebImageTaskId: second.id } }]),
  });
  const retryUrl = '/web-images/' + second.id;
  let retry = second;
  for (let index = 0; index < 40 && !retry.error; index++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    retry = (await call(retryUrl)).task;
  }
  assert.equal(retry.stage, 'submitted');
  assert.equal(retry.error, 'Download interrupted');
  await call(retryUrl + '/resume', 'POST');
  for (let index = 0; index < 40 && retry.stage !== 'succeeded'; index++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    retry = (await call(retryUrl)).task;
  }
  assert.equal(retry.stage, 'succeeded');
  assert.deepEqual(sent, [task.id, second.id]);
  assert.equal((await call('/editor')).document.canvases[0].nodes[1].data.studioAssetId, retry.asset.id);

  const videoInput = { ...input, nodeId: 'video-1', kind: 'video', provider: 'google-flow', ratio: '16:9', duration: 5, frames: 1, referenceIds: [latest.asset.id] };
  await call('/web-images', 'POST', { ...videoInput, provider: 'gpt-web' }, 400);
  await call('/web-images', 'POST', { ...videoInput, referenceIds: [] }, 400);
  const { task: video } = await call('/web-images', 'POST', videoInput, 201);
  const savedBeforeVideo = await call('/editor');
  await call('/editor', 'PUT', {
    version: savedBeforeVideo.version,
    document: emptyCanvas([...savedBeforeVideo.document.canvases[0].nodes, {
      ...imageNode, id: 'video-1', type: 'video', data: { studioWebVideoTaskId: video.id },
    }]),
  });
  let rendered = video;
  for (let index = 0; index < 40 && rendered.stage !== 'succeeded'; index++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    rendered = (await call('/web-images/' + video.id)).task;
  }
  assert.equal(rendered.stage, 'succeeded');
  assert.deepEqual(sent, [task.id, second.id, video.id]);
  const videoNode = (await call('/editor')).document.canvases[0].nodes[2];
  assert.equal(videoNode.data.studioWebVideoTaskId, null);
  assert.equal(videoNode.data.videoUrl, '/studio-api' + rendered.asset.url);
  assert.equal(videoNode.data.status, 'ready');
  assert.deepEqual(videoNode.data.studioWebVideoResult, { id: video.id, provider: 'google-flow', sourceUrl: flowUrl });
  const download = await fetch(origin + rendered.asset.url);
  assert.equal(download.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), mp4);
});
