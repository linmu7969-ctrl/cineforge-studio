import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { Wan3Bridge } from '../server/wan3.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function until(bridge, id, status) {
  for (let i = 0; i < 150; i++) {
    const job = bridge.listJobs().find(j => j.id === id);
    if (status.includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`job did not reach ${status}: ${JSON.stringify(bridge.listJobs())}`);
}
async function fixture(t, intercept) {
  const root = mkdtempSync(join(tmpdir(), 'wan3-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const assets = {};
  for (const [id, color] of [['first', 'red'], ['last', 'blue']]) {
    const bytes = await sharp({ create: { width: 240, height: 320, channels: 3, background: color } }).png().toBuffer();
    const path = join(root, `${id}.png`); writeFileSync(path, bytes);
    assets[id] = { id, path, mime: 'image/png', sha256: hash(bytes), width: 240, height: 320 };
  }
  const shot = { id: 's1', aspect: '9:16', status: 'completed', sceneVersion: 2, approvedSceneVersion: 2, actorAssetId: 'first' };
  const box = { revision: 3, blendPath: join(root, 'saved.blend'), signature: 'sig', cameraPath: { startFrame: 1, durationSeconds: 5 } };
  writeFileSync(box.blendPath, 'unchanged blend');
  const sequence = { id: 'old-sequence', sceneVersion: 2, whiteboxRevision: 3, actorApproved: true, videoMode: 'endpoints', actor: { first: 'first', last: 'last' } };
  const store = { root, getShot: () => shot, getAsset: id => assets[id], getWhitebox: () => box, getSequence: () => sequence };
  const calls = [], time = { now: 100_000 };
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), ...options });
    const custom = await intercept?.(String(url), options, calls);
    if (custom) return custom;
    if (String(url).includes('/uploads?')) return json({ data: { policy: 'policy', signature: 'sig', upload_dir: 'private/test', upload_host: 'https://test.oss-cn-beijing.aliyuncs.com', expire_in_seconds: 300, max_file_size_mb: 100, capacity_limit_mb: 1000, oss_access_key_id: 'temp-id', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true' } });
    if (String(url).startsWith('https://test.oss-')) return new Response('', { status: 200 });
    if (String(url).includes('/video-synthesis')) return json({ request_id: 'r1', output: { task_id: 'cloud-1', task_status: 'PENDING' } });
    if (String(url).includes('/tasks/')) return json({ request_id: 'r2', output: { task_id: 'cloud-1', task_status: 'SUCCEEDED', video_url: 'https://result.oss-cn-beijing.aliyuncs.com/result.mp4?secret=token' } });
    if (String(url).startsWith('https://result.oss-')) return new Response(mp4, { headers: { 'Content-Length': String(mp4.length) } });
    throw new Error('unexpected endpoint');
  };
  const renderReference = async ({ output }) => {
    mkdirSync(output, { recursive: true });
    const path = join(output, 'reference.mp4'), manifestPath = join(output, 'camera.json');
    writeFileSync(path, mp4); writeFileSync(manifestPath, '{}');
    return { path, manifestPath, sha256: hash(mp4), manifestSha256: hash('{}'), bytes: mp4.length, durationSeconds: 5, width: 360, height: 640, fps: 24, frameCount: 120, whiteboxRevision: 3, blendHash: hash(readFileSync(box.blendPath)) };
  };
  const bridge = new Wan3Bridge({ store, fetchImpl, renderReference, clock: () => time.now });
  t.after(() => bridge.close());
  bridge.configure({ region: 'beijing', workspaceId: 'test-space', apiKey: 'private-key', duration: 5 });
  const input = { mode: 'frames', assetIds: ['first', 'last'], prompt: '镜头缓缓向右', sceneVersion: 2, whiteboxRevision: 3 };
  return { bridge, root, store, assets, shot, box, sequence, calls, time, input, fetchImpl, renderReference };
}

test('Wan config is isolated, secrets are redacted, only fixed official endpoints accept credentials', async t => {
  const { bridge, root, calls } = await fixture(t);
  assert.equal(bridge.getConfig().hasApiKey, true);
  assert.equal(JSON.stringify(bridge.getConfig()).includes('private-key'), false);
  assert.throws(() => bridge.configure({ workspaceId: 'evil.com/path' }), /空间/);
  assert.throws(() => bridge.configure({ model: 'made-up' }), /模型/);
  await bridge.status();
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=wan3.0-video');
  assert.equal(calls[0].headers.Authorization, 'Bearer private-key');
  assert.equal(JSON.parse(readFileSync(join(root, 'wan3/config.json'))).apiKey, 'private-key');
});

test('frame workflow freezes approved first and last images, submits once and archives Range output', async t => {
  const { bridge, calls, input, time, sequence } = await fixture(t);
  const old = JSON.stringify(sequence);
  const job = await bridge.submit('s1', input);
  await assert.rejects(() => bridge.submit('s1', input), /已有/);
  await until(bridge, job.id, ['queued']);
  const request = calls.find(c => c.url.includes('/video-synthesis'));
  const body = JSON.parse(request.body);
  assert.equal(request.url, 'https://test-space.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis');
  assert.deepEqual(body.input.media.map(m => m.type), ['first_frame', 'last_frame']);
  assert.match(body.input.media[0].url, /^data:image\/png;base64,/);
  assert.equal(body.parameters.duration, 5);
  assert.equal(request.headers['X-DashScope-Async'], 'enable');
  bridge.configure({ region: 'singapore', workspaceId: 'another-space', apiKey: 'new-key' });
  const done = await bridge.poll(job.id);
  assert.equal(done.status, 'completed');
  assert.equal(calls.find(c => c.url.includes('/tasks/')).headers.Authorization, 'Bearer private-key');
  assert.equal(calls.find(c => c.url.startsWith('https://result.oss-')).headers?.Authorization, undefined);
  assert.equal(JSON.stringify(done).includes('private-key'), false);
  assert.equal(JSON.stringify(done).includes('secret=token'), false);
  const range = await bridge.output(job.id, 'video', { range: 'bytes=4-11' });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 4-11/${mp4.length}`);
  assert.equal(Buffer.from(await range.arrayBuffer()).toString(), 'ftypisom');
  assert.equal((await bridge.output(job.id, 'video', { range: 'bytes=999-' })).status, 416);
  assert.equal(JSON.stringify(sequence), old);
  time.now += 15_000;
  await bridge.poll(job.id);
  assert.equal(calls.filter(c => c.url.includes('/video-synthesis')).length, 1);
});

test('approved direct sequence images are eligible without using a whitebox', async t => {
  const { bridge, sequence, shot, store } = await fixture(t);
  sequence.useWhitebox = false;
  sequence.whiteboxRevision = null;
  shot.approvedSceneVersion = null;
  store.getWhitebox = () => null;
  assert.deepEqual(bridge.sources(shot.id).assets.map(asset => asset.id), ['first', 'last']);
});

test('reference workflow uploads private RGB video and sends all selected images as ordinary references', async t => {
  const { bridge, calls, input } = await fixture(t);
  const job = await bridge.submit('s1', { ...input, mode: 'reference' });
  await until(bridge, job.id, ['queued']);
  const upload = calls.find(c => c.url.startsWith('https://test.oss-'));
  assert.equal(upload.headers?.Authorization, undefined);
  assert.equal(upload.body.get('x-oss-object-acl'), 'private');
  assert.equal(upload.body.get('OSSAccessKeyId'), 'temp-id');
  assert.equal([...upload.body.keys()].at(-1), 'file');
  const request = calls.find(c => c.url.includes('/video-synthesis'));
  const body = JSON.parse(request.body);
  assert.deepEqual(body.input.media.map(m => m.type), ['reference_image', 'reference_image', 'reference_video']);
  assert.match(body.input.media.at(-1).url, /^oss:\/\/private\/test\//);
  assert.equal(request.headers['X-DashScope-OssResourceResolve'], 'enable');
  assert.match(body.input.prompt, /视频1/);
  assert.equal((await bridge.output(job.id, 'reference')).status, 200);
});

test('unknown submission survives restart and prevents a second paid POST until explicitly resolved', async t => {
  const { bridge, root, store, fetchImpl, renderReference, input, calls } = await fixture(t, (url) => {
    if (url.includes('/video-synthesis')) throw new Error('response lost');
  });
  const job = await bridge.submit('s1', input);
  await until(bridge, job.id, ['needs_review']);
  const restarted = new Wan3Bridge({ store, fetchImpl, renderReference });
  t.after(() => restarted.close());
  assert.equal(restarted.listJobs()[0].status, 'needs_review');
  await assert.rejects(() => restarted.submit('s1', input), /已有/);
  assert.equal(calls.filter(c => c.url.includes('/video-synthesis')).length, 1);
  restarted.resolve(job.id, { taskId: 'recovered-task' });
  assert.equal((await restarted.poll(job.id)).status, 'completed');
  assert.equal(JSON.stringify(restarted.listJobs()).includes('private-key'), false);
  assert.ok(readFileSync(join(root, 'wan3/jobs.json')).length);
});

test('polling is throttled for the same known task', async t => {
  const { bridge, calls, time, input } = await fixture(t, url => url.includes('/tasks/') ? json({ output: { task_status: 'RUNNING' } }) : null);
  const job = await bridge.submit('s1', input); await until(bridge, job.id, ['queued']);
  await Promise.all([bridge.poll(job.id), bridge.poll(job.id)]);
  await bridge.poll(job.id);
  assert.equal(calls.filter(c => c.url.includes('/tasks/')).length, 1);
  time.now += 15_000; await bridge.poll(job.id);
  assert.equal(calls.filter(c => c.url.includes('/tasks/')).length, 2);
});

test('changed approval or bytes during preparation are rejected before any paid POST', async t => {
  const { bridge, assets, input, calls } = await fixture(t);
  writeFileSync(assets.first.path, 'changed source');
  await assert.rejects(() => bridge.submit('s1', input), /变化|校验/);
  assert.equal(calls.length, 0);
});

test('stale sequence images are not eligible and invalid frame counts cannot submit', async t => {
  const { bridge, sequence, input, calls } = await fixture(t);
  sequence.whiteboxRevision = 1;
  assert.deepEqual(bridge.sources('s1').assets.map(a => a.id), ['first']);
  await assert.rejects(() => bridge.submit('s1', input), /确认/);
  await assert.rejects(() => bridge.submit('s1', { ...input, assetIds: ['first', 'first', 'first'] }), /图片|首/);
  assert.equal(calls.length, 0);
});

test('an approved scene can drive reference generation without approving a pending actor', async t => {
  const { bridge, shot, sequence, input, calls } = await fixture(t);
  sequence.stale = true;
  shot.status = 'actor_candidate';
  shot.sceneAssetId = 'last';
  assert.deepEqual(bridge.sources('s1').assets.map(a => a.id), ['last']);
  await assert.rejects(() => bridge.submit('s1', { ...input, assetIds: ['first'] }), /确认/);
  const job = await bridge.submit('s1', { ...input, mode: 'reference', assetIds: ['last'] });
  await until(bridge, job.id, ['queued']);
  const body = JSON.parse(calls.find(c => c.url.includes('/video-synthesis')).body);
  assert.deepEqual(body.input.media.map(m => m.type), ['reference_image', 'reference_video']);
  assert.equal(shot.status, 'actor_candidate');
  shot.approvedSceneVersion = 1;
  assert.deepEqual(bridge.sources('s1').assets, []);
});

test('bound identity reference is sent with the approved scene without approving an actor candidate', async t => {
  const { bridge, shot, sequence, store, input, calls } = await fixture(t);
  sequence.stale = true; shot.status = 'scene_approved'; shot.sceneAssetId = 'first'; shot.actorAssetId = null;
  store.getShotAssets = () => [{ id: 'last', usageRole: 'identity' }];
  assert.deepEqual(bridge.sources('s1').assets.map(a => a.id), ['first', 'last']);
  const job = await bridge.submit('s1', { ...input, mode: 'reference', assetIds: ['last', 'first'] });
  await until(bridge, job.id, ['queued']);
  const body = JSON.parse(calls.find(c => c.url.includes('/video-synthesis')).body);
  assert.deepEqual(body.input.media.map(m => m.type), ['reference_image', 'reference_image', 'reference_video']);
  assert.equal(shot.status, 'scene_approved');
  store.getShotAssets = () => [];
  assert.deepEqual(bridge.sources('s1').assets.map(a => a.id), ['first']);
});

test('unsafe policy host stops before generation', async t => {
  const { bridge, input, calls } = await fixture(t, url => url.includes('/uploads?') ? json({ data: { upload_host: 'https://attacker.example', upload_dir: 'x' } }) : null);
  const job = await bridge.submit('s1', { ...input, mode: 'reference' });
  await until(bridge, job.id, ['failed']);
  assert.equal(calls.some(c => c.url.includes('attacker')), false);
  assert.equal(calls.some(c => c.url.includes('/video-synthesis')), false);
});

test('archive failure retries the same task without regeneration', async t => {
  let failDownload = true;
  const { bridge, input, time, calls } = await fixture(t, url => url.startsWith('https://result.oss-') && failDownload ? new Response('unavailable', { status: 503 }) : null);
  const job = await bridge.submit('s1', input); await until(bridge, job.id, ['queued']);
  assert.equal((await bridge.poll(job.id)).status, 'archive_failed');
  failDownload = false; time.now += 15_000;
  assert.equal((await bridge.poll(job.id)).status, 'completed');
  assert.equal(calls.filter(c => c.url.includes('/video-synthesis')).length, 1);
});

test('backend polling saves a known cloud result even after the panel is closed', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { bridge, input, time, calls } = await fixture(t);
  const job = await bridge.submit('s1', input); await until(bridge, job.id, ['queued']);
  time.now += 15_000; t.mock.timers.tick(15_000);
  await until(bridge, job.id, ['completed']);
  assert.equal(calls.filter(c => c.url.includes('/video-synthesis')).length, 1);
});

test('fully opaque RGBA PNG is accepted as a nontransparent image', async t => {
  const { bridge, input, assets } = await fixture(t);
  const bytes = await sharp({ create: { width: 240, height: 320, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
  writeFileSync(assets.first.path, bytes); assets.first.sha256 = hash(bytes);
  const job = await bridge.submit('s1', input);
  const done = await until(bridge, job.id, ['queued', 'failed']);
  assert.equal(done.status, 'queued', done.detail);
});

test('approval or blend mutation during upload blocks paid submission', async t => {
  let data;
  data = await fixture(t, url => {
    if (url.startsWith('https://test.oss-')) { writeFileSync(data.box.blendPath, 'changed during upload'); return new Response('', { status: 200 }); }
    return null;
  });
  const job = await data.bridge.submit('s1', { ...data.input, mode: 'reference' });
  const done = await until(data.bridge, job.id, ['failed']);
  assert.match(done.detail, /变化/);
  assert.equal(data.calls.some(c => c.url.includes('/video-synthesis')), false);
});

test('explicit generation rejection and cloud task failure remain failed without resubmission', async t => {
  const rejected = await fixture(t, url => url.includes('/video-synthesis') ? json({ code: 'InvalidApiKey', message: 'denied', request_id: 'bad-request' }, 401) : null);
  const job = await rejected.bridge.submit('s1', rejected.input);
  assert.match((await until(rejected.bridge, job.id, ['failed'])).detail, /InvalidApiKey/);
  const failed = await fixture(t, url => url.includes('/tasks/') ? json({ output: { task_status: 'FAILED', code: 'DataInspectionFailed', message: 'blocked' } }) : null);
  const queued = await failed.bridge.submit('s1', failed.input); await until(failed.bridge, queued.id, ['queued']);
  const done = await failed.bridge.poll(queued.id);
  assert.equal(done.status, 'failed'); assert.match(done.detail, /DataInspectionFailed/);
});

test('unsafe output URL is not fetched and remains recoverable with the existing task', async t => {
  const { bridge, input, calls } = await fixture(t, url => url.includes('/tasks/') ? json({ output: { task_status: 'SUCCEEDED', video_url: 'http://127.0.0.1:80/private' } }) : null);
  const job = await bridge.submit('s1', input); await until(bridge, job.id, ['queued']);
  assert.equal((await bridge.poll(job.id)).status, 'archive_failed');
  assert.equal(calls.some(c => c.url.includes('127.0.0.1')), false);
});

test('a persistence error after cloud acceptance keeps the paid task active and recoverable', async t => {
  const { bridge, input, calls } = await fixture(t);
  const save = bridge.saveJobs.bind(bridge);
  let failedOnce = false;
  bridge.saveJobs = () => {
    if (!failedOnce && bridge.jobs.some(j => j.taskId)) { failedOnce = true; throw new Error('temporary disk error'); }
    save();
  };
  const job = await bridge.submit('s1', input);
  await until(bridge, job.id, ['queued', 'failed']);
  await new Promise(resolve => setImmediate(resolve));
  const known = bridge.listJobs()[0];
  assert.equal(known.taskId, 'cloud-1');
  assert.notEqual(known.status, 'failed');
  await assert.rejects(() => bridge.submit('s1', input), /已有/);
  assert.equal((await bridge.poll(job.id)).status, 'completed');
  assert.equal(calls.filter(c => c.url.includes('/video-synthesis')).length, 1);
});
