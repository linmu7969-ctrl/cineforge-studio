import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { singleFrameConfig, VideoBridge } from '../server/video.mjs';
import { buildSequenceVideoPrompt } from '../server/prompts.mjs';

const understatedVideoPerformance = 'Use an everyday understated performance by default. Begin with the emotional state, lip posture and jaw tension visible in the reference frame. Preserve that emotion unless the described action motivates a change. Let facial responses arise and settle with the described event, with coordinated gaze, cheek, lip and jaw movement at the specified intensity and timing. Explicitly requested stronger emotions and full physical actions take priority at their specified intensity.';

const workflow = () => ({
  '1': { class_type: 'LoadImage', inputs: { image: 'old.png' } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'old prompt' } },
  '3': { class_type: 'SaveVideo', inputs: { images: ['1', 0] } },
});

async function keyframeFixture(t, route) {
  const data = await fixture(t, route);
  data.shot.videoMode = 'keyframes';
  const path = join(data.root, 'middle.png');
  writeFileSync(path, 'middle-original');
  data.assets.middle = { ...data.assets.approved, id: 'middle', path, sha256: 'middle-hash' };
  const graph = JSON.parse(readFileSync(new URL('../workflows/minimax-h3-fl2v-8gb.api.json', import.meta.url)));
  data.bridge.configure({ workflow: graph, imageNodeId: '17', lastImageNodeId: '18', promptNodeId: '8', promptInput: 'prompt' });
  const input = { frames: ['approved', 'middle', 'ending'].map((assetId, i) => ({ assetId, frame: [1, 63, 124][i] })),
    prompt: 'camera move', sceneVersion: 2, whiteboxRevision: 3, sequenceId: 'keyframes-1' };
  return { ...data, input, graph };
}

test('keyframe dry-run builds the final graph without uploads, queueing or job/config mutations', async t => {
  const { bridge, calls, input, graph, box } = await keyframeFixture(t);
  assert.equal(typeof bridge.submitKeyframes, 'function');
  const result = await bridge.submitKeyframes('shot-1', { ...input, dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.prompt['8'].inputs.prompt, 'camera move\n' + understatedVideoPerformance);
  assert.deepEqual(result.keyframes.map(f => f.frameIdx), [0, 62, 123]);
  assert.equal(calls.length, 0);
  assert.equal(bridge.listJobs().length, 0);
  assert.deepEqual(bridge.getConfig().workflow, graph);
  box.revision++;
  await assert.rejects(() => bridge.submitKeyframes('shot-1', { ...input, dryRun: true }), /版本/);
  await assert.rejects(() => bridge.submit('shot-1'), /关键帧/);
});

test('keyframes upload separate images, wire guide chain and deduplicate submissions on a fake ComfyUI', async t => {
  const { bridge, input, calls, graph } = await keyframeFixture(t, async (req, res, _body, calls) => {
    if (req.url !== '/upload/image') return false;
    res.end(JSON.stringify({ name: `key-${calls.length}.png`, subfolder: 'uploads' }));
    return true;
  });
  assert.equal(typeof bridge.submitKeyframes, 'function');
  const [first, duplicate] = await Promise.all([bridge.submitKeyframes('shot-1', input), bridge.submitKeyframes('shot-1', input)]);
  assert.equal(first.id, duplicate.id);
  assert.equal(calls.filter(c => c.url === '/prompt').length, 1);
  const prompt = JSON.parse(calls.find(c => c.url === '/prompt').body).prompt;
  const images = Object.values(prompt).filter(n => n.class_type === 'LoadImage').map(n => n.inputs.image);
  assert.deepEqual(images, ['uploads/key-1.png', 'uploads/key-2.png', 'uploads/key-3.png']);
  assert.equal(first.inputs.motionApplied, true);
  assert.deepEqual(first.inputs.keyframes.map(f => f.frameIdx), [0, 62, 123]);
  assert.deepEqual(bridge.getConfig().workflow, graph);
  await assert.rejects(() => bridge.submitKeyframes('shot-1', { ...input, frames: input.frames.map((f, i) => ({ ...f, frame: i === 1 ? 64 : f.frame })) }), /已有提交/);
});

async function fixture(t, route) {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-video-'));
  const assetPath = join(root, 'approved.png'), original = Buffer.from('original-approved-png-bytes');
  const lastPath = join(root, 'ending.png'), ending = Buffer.from('original-ending-png-bytes');
  writeFileSync(assetPath, original);
  writeFileSync(lastPath, ending);
  const shot = { id: 'shot-1', status: 'completed', actorAssetId: 'approved', sceneVersion: 2, approvedSceneVersion: 2 };
  const snapshot = { fps: 24, tracks: { camera: [{ frame: 1 }, { frame: 240 }] } };
  const box = { revision: 3, snapshot };
  const assets = {
    approved: { id: 'approved', mime: 'image/png', path: assetPath, sha256: 'first-hash', provenance: { originalVerified: true } },
    ending: { id: 'ending', mime: 'image/png', path: lastPath, sha256: 'last-hash', provenance: { originalVerified: true } },
  };
  const store = { root, getShot: () => shot,
    getAsset: (id) => assets[id], getWhitebox: () => box };
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = Buffer.concat(await Array.fromAsync(req));
    calls.push({ url: req.url, headers: req.headers, body });
    if (await route?.(req, res, body, calls)) return;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/system_stats') return res.end(JSON.stringify({ system: {}, devices: [] }));
    if (req.url === '/upload/image') return res.end(JSON.stringify({ name: 'input.png', subfolder: 'uploads' }));
    if (req.url === '/prompt') return res.end(JSON.stringify({ prompt_id: 'prompt-1' }));
    if (req.url === '/history/prompt-1') return res.end('{}');
    if (req.url === '/queue') return res.end(JSON.stringify({ queue_running: [[0, 'prompt-1']], queue_pending: [] }));
    res.writeHead(404); res.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  const bridge = new VideoBridge({ store });
  bridge.configure({ baseUrl: `http://127.0.0.1:${server.address().port}`, workflow: workflow(),
    imageNodeId: '1', promptNodeId: '2', apiKey: 'private-video-key' });
  return { bridge, store, shot, snapshot, box, assets, calls, original, ending, root };
}

async function pairFixture(t, route) {
  const fixtureData = await fixture(t, async (req, res, body, calls) => {
    if (await route?.(req, res, body, calls)) return true;
    if (req.url !== '/upload/image') return false;
    const count = calls.filter((call) => call.url === '/upload/image').length;
    res.end(JSON.stringify({ name: `frame-${count}.png`, subfolder: 'uploads' }));
    return true;
  });
  const graph = { ...workflow(), '4': { class_type: 'LoadImage', inputs: { image: 'old ending.png' } } };
  fixtureData.bridge.configure({ workflow: graph, lastImageNodeId: '4' });
  const pair = { firstAssetId: 'approved', lastAssetId: 'ending', prompt: '镜头缓缓向右移动', sceneVersion: 2, whiteboxRevision: 3, sequenceId: 'sequence-1' };
  return { ...fixtureData, graph, pair };
}

async function qualityH3Fixture(t, profile = '544p', route) {
  const data = await keyframeFixture(t, route);
  const graph = JSON.parse(readFileSync(new URL(`../workflows/minimax-h3-quality20-${profile}-fl2v-8gb.api.json`, import.meta.url)));
  data.bridge.configure({ workflow: graph, imageNodeId: '17', lastImageNodeId: '18', promptNodeId: '8', promptInput: 'prompt' });
  data.shot.videoMode = 'first';
  return { ...data, graph };
}

async function depthFixture(t, { missingModel = false, failDepth = false, afterDepthUpload } = {}) {
  let captureCount = 0;
  const model = 'minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors';
  const data = await qualityH3Fixture(t, '544p', (req, res, body) => {
    if (req.url === '/object_info/ModelPatchLoader') {
      res.end(JSON.stringify({ ModelPatchLoader: { input: { required: { name: [missingModel ? [] : [model]] } } } })); return true;
    }
    if (req.url === '/upload/image' && body.includes(Buffer.from('-depth.mp4'))) {
      if (failDepth) { res.writeHead(503); res.end('{}'); failDepth = false; }
      else res.end(JSON.stringify({ name: 'depth.mp4', subfolder: 'uploads' }));
      afterDepthUpload?.();
      return true;
    }
    return false;
  });
  const graph = JSON.parse(readFileSync(new URL('../workflows/minimax-h3-blender-depth-8gb.api.json', import.meta.url)));
  data.bridge.configure({ workflow: graph });
  data.bridge.sceneBridge = { captureControlVideo: async (_shotId, { output, width, height }) => {
    captureCount++;
    mkdirSync(output, { recursive: true });
    const path = join(output, 'blender-depth.mp4'), manifestPath = join(output, 'camera-poses.json');
    writeFileSync(path, 'native-depth-clip'); writeFileSync(manifestPath, '{"poses":[]}');
    const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex');
    return { path, manifestPath, sha256: hash(path), manifestSha256: hash(manifestPath), width, height, whiteboxRevision: data.box.revision,
      timing: { startFrame: 7, endFrame: 55, sourceFps: 24, fps: 24, frameCount: 56, activeFrames: 49, paddingFrames: 7, durationSeconds: 2 } };
  } };
  return { ...data, getCaptureCount: () => captureCount };
}

test('Blender深度视频实际上传并连到H3，2秒轨道保留时长，不修改全局工作流', async t => {
  const { bridge, shot, input, calls, getCaptureCount, root } = await depthFixture(t);
  const before = readFileSync(join(root, 'video/config.json'), 'utf8');
  const job = await bridge.submitStill(shot.id, { ...input, assetId: 'approved' });
  const graph = JSON.parse(calls.find(c => c.url === '/prompt').body).prompt;
  assert.equal(getCaptureCount(), 1);
  assert.equal(graph['20'].inputs.file, 'uploads/depth.mp4');
  assert.equal(graph['8'].inputs.length, 56);
  assert.equal(graph['15'].inputs.fps, 24);
  assert.equal(job.inputs.motionApplied, true);
  assert.equal(job.cameraControl.method, 'blender-depth-video');
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), before);
  const preview = await bridge.control(job.id, 'control', { range: 'bytes=0-5' });
  assert.equal(preview.status, 206); assert.equal(await preview.text(), 'native');
});

test('缺少运镜权重不渲染、不上传、不提交；检测连接明确未就绪', async t => {
  const { bridge, shot, input, calls, getCaptureCount } = await depthFixture(t, { missingModel: true });
  assert.equal((await bridge.status()).ready, false);
  await assert.rejects(bridge.submitStill(shot.id, { ...input, assetId: 'approved' }), /运镜控制权重/);
  assert.equal(getCaptureCount(), 0);
  assert.equal(calls.filter(c => ['/upload/image', '/prompt'].includes(c.url)).length, 0);
});

test('深度上传失败后重启复用原视频，不重复渲染', async t => {
  const { bridge, store, shot, input, calls, getCaptureCount } = await depthFixture(t, { failDepth: true });
  const values = { ...input, assetId: 'approved' };
  await assert.rejects(bridge.submitStill(shot.id, values), /503/);
  const saved = bridge.listJobs()[0];
  const restored = new VideoBridge({ store });
  const result = await restored.submitStill(shot.id, values);
  assert.equal(result.id, saved.id); assert.equal(getCaptureCount(), 1);
  assert.equal(calls.filter(c => c.url === '/prompt').length, 1);
});

test('冻结的深度参数被改写后阻止提交生成', async t => {
  const { bridge, store, shot, input, calls, getCaptureCount } = await depthFixture(t, { failDepth: true });
  const values = { ...input, assetId: 'approved' };
  await assert.rejects(bridge.submitStill(shot.id, values), /503/);
  writeFileSync(bridge.listJobs()[0].cameraControl.manifestPath, '{"changed":true}');
  const restored = new VideoBridge({ store });
  await assert.rejects(restored.submitStill(shot.id, values), /运镜控制视频或相机参数已变化/);
  assert.equal(getCaptureCount(), 1);
  assert.equal(calls.filter(c => c.url === '/prompt').length, 0);
});

test('深度上传期间修改白膜，拦截旧轨迹生成', async t => {
  let fixture;
  fixture = await depthFixture(t, { afterDepthUpload: () => { fixture.box.revision++; } });
  const { bridge, shot, input, calls } = fixture;
  await assert.rejects(bridge.submit(shot.id, { prompt: input.prompt }), /白膜或镜头版本已变化/);
  assert.equal(calls.filter(c => c.url === '/prompt').length, 0);
});

test('保存断开的Blender控制预设失败，原配置仍可读取和使用', async t => {
  const { bridge, graph } = await depthFixture(t);
  const before = bridge.getConfig(), broken = structuredClone(before.workflow);
  broken['23'].inputs.strength = 0;
  assert.throws(() => bridge.configure({ workflow: broken }), /控制链未接通/);
  assert.deepEqual(bridge.getConfig(), before);
});

test('手动H3沿用原有情绪，不因通用规则追加笑容或强制合唇', async t => {
  const { bridge, shot, calls } = await qualityH3Fixture(t);
  const prompt = '安静接听，保留担忧，嘴唇微张。相机缓慢推近。';
  await bridge.submit(shot.id, { prompt });
  const actual = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt;
  assert.ok(actual.startsWith(prompt));
  assert.doesNotMatch(actual, /When smiling|mouth corners|lips naturally together/i);
  assert.match(actual, /preserve that emotion unless.*action.*change/i);
});

for (const mode of ['manual', 'first', 'endpoints', 'keyframes']) test(`H3 ${mode}新任务在画面正文补一次克制表演，不改变原输入或声景`, async t => {
  const { bridge, shot, input, calls, root } = await qualityH3Fixture(t);
  const prompt = 'At 0.00 seconds <Picture 1> is fully referenced.\n\nintegrated_multimodal_description: [Shot 1] 她轻声说“终于来了”，快步回头。\n\noverall_soundscape: 全程无配乐，保留雨声和原对白。\n\nnon_diegetic_music: N/A';
  const before = readFileSync(join(root, 'video/config.json'), 'utf8');
  const values = { ...input, prompt, ...(mode === 'endpoints' ? { firstAssetId: 'approved', lastAssetId: 'ending' }
    : mode === 'first' ? { assetId: 'approved' } : {}) };
  let dry;
  if (mode === 'keyframes') {
    dry = await bridge.submitKeyframes(shot.id, { ...values, dryRun: true });
    assert.equal(calls.length, 0);
    assert.equal(bridge.listJobs().length, 0);
  }
  const job = mode === 'manual' ? await bridge.submit(shot.id, { prompt })
    : await bridge[mode === 'first' ? 'submitStill' : mode === 'endpoints' ? 'submitPair' : 'submitKeyframes'](shot.id, values);
  const actual = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt;
  const expected = prompt.replace(/^overall_soundscape:/m, understatedVideoPerformance + '\n\noverall_soundscape:');
  assert.equal(actual, expected);
  assert.equal(actual.split(understatedVideoPerformance).length - 1, 1);
  assert.equal(job.inputs.prompt, prompt);
  if (dry) assert.equal(dry.prompt['8'].inputs.prompt, actual);
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), before);
});

test('H3新任务的自动序列词已含克制策略时不重复追加', async t => {
  const { bridge, shot, calls } = await qualityH3Fixture(t);
  const prompt = buildSequenceVideoPrompt({ videoMode: 'first', plan: { motionPrompt: '她克制地回望，不笑。' }, bundle: { motionText: '' } });
  await bridge.submit(shot.id, { prompt });
  const actual = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt;
  assert.equal(actual, prompt);
  assert.equal(actual.split(understatedVideoPerformance).length - 1, 1);
});

test('H3动态提示词连线不为添加克制策略而改写上游共享文字', async t => {
  const { bridge, shot, graph, calls } = await qualityH3Fixture(t);
  graph['8'].inputs.prompt = ['100', 0];
  graph['100'] = { class_type: 'StringConcatenate', inputs: { string_a: '保持原剧情', string_b: '她回头', delimiter: '，' } };
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'string_b' });
  await bridge.submit(shot.id, { prompt: '她快步转身' });
  const actual = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
  assert.deepEqual(actual['8'].inputs.prompt, ['100', 0]);
  assert.deepEqual(actual['100'].inputs, { string_a: '保持原剧情', string_b: '她快步转身', delimiter: '，' });
});

for (const mode of ['first', 'endpoints', 'keyframes']) for (const legacy of [false, true, 'v1']) test(`H3 ${mode}${legacy === 'v1' ? '旧v1策略' : legacy ? '旧无策略' : '新克制策略'}字面量任务重启恢复保留冻结实际词`, async t => {
  let failUpload = true;
  const { bridge, store, shot, input, graph, root, calls } = await qualityH3Fixture(t, '544p', (req, res) => {
    if (req.url !== '/upload/image' || !failUpload) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"upload failed"}'); return true;
  });
  const values = { ...input, ...(mode === 'endpoints' ? { firstAssetId: 'approved', lastAssetId: 'ending' }
    : mode === 'first' ? { assetId: 'approved' } : {}) };
  const method = mode === 'first' ? 'submitStill' : mode === 'endpoints' ? 'submitPair' : 'submitKeyframes';
  await assert.rejects(bridge[method](shot.id, values), /503/);
  const jobsPath = join(root, 'video/jobs.json'), jobs = JSON.parse(readFileSync(jobsPath, 'utf8'));
  if (legacy) {
    jobs[0].workflow['8'].inputs.prompt = values.prompt + (legacy === 'v1' ? '\nUse an everyday understated performance by default, with small responsive changes in gaze, brows and lips. When smiling, gently lift the mouth corners with lips naturally together and softly relax the eyes. Explicitly requested stronger emotions and full physical actions take priority at their specified intensity.' : '');
    writeFileSync(jobsPath, JSON.stringify(jobs));
  } else assert.ok(jobs[0].workflow['8'].inputs.prompt.includes(understatedVideoPerformance));
  const frozen = structuredClone(jobs[0]);
  graph['8'].inputs.prompt = '不应覆盖的全局新词';
  bridge.configure({ workflow: graph });
  failUpload = false;
  const restored = new VideoBridge({ store });
  const result = await restored[method](shot.id, values);
  const actual = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt;
  assert.equal(actual, frozen.workflow['8'].inputs.prompt);
  assert.equal(actual.split(understatedVideoPerformance).length - 1, legacy ? 0 : 1);
  assert.deepEqual(result.inputs, frozen.inputs);
  assert.equal(calls.filter(call => call.url === '/prompt').length, 1);
});

for (const [profile, cases] of [
  ['544p', [['9:16', 544, 960], ['16:9', 960, 544], ['1:1', 736, 736], ['4:3', 832, 640], ['3:4', 640, 832]]],
  ['640p', [['9:16', 640, 1152], ['16:9', 1152, 640], ['1:1', 864, 864], ['4:3', 992, 736]]],
]) for (const [aspect, width, height] of cases) {
  test(`H3 ${profile}单图提交按镜头${aspect}匹配画幅，保存的全局配置不变`, async t => {
    const { bridge, shot, root, calls, graph } = await qualityH3Fixture(t, profile);
    shot.aspect = aspect;
    const before = readFileSync(join(root, 'video/config.json'), 'utf8');
    await bridge.submit(shot.id, { prompt: '女子转头后回望，保持真实表情' });
    const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
    assert.deepEqual([submitted['8'].inputs.width, submitted['8'].inputs.height], [width, height]);
    assert.equal(submitted['8'].inputs.length, graph['8'].inputs.length);
    assert.deepEqual(submitted['11'], graph['11']);
    const stored = JSON.parse(readFileSync(join(root, 'video/jobs.json'), 'utf8'))[0];
    assert.deepEqual([stored.workflow['8'].inputs.width, stored.workflow['8'].inputs.height], [width, height]);
    assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), before);
  });
}

for (const mode of ['first', 'endpoints', 'keyframes']) {
  test(`H3 ${mode}序列提交应用竖屏画幅，关键帧dry-run与实际请求一致`, async t => {
    const { bridge, shot, input, root, calls } = await qualityH3Fixture(t);
    shot.aspect = '9:16'; shot.videoMode = mode;
    const before = readFileSync(join(root, 'video/config.json'), 'utf8');
    const pair = { ...input, firstAssetId: 'approved', lastAssetId: 'ending' };
    const submit = () => mode === 'keyframes' ? bridge.submitKeyframes(shot.id, input)
      : mode === 'endpoints' ? bridge.submitPair(shot.id, pair)
      : bridge.submitStill(shot.id, { ...input, assetId: 'approved' });
    if (mode === 'keyframes') {
      const dry = await bridge.submitKeyframes(shot.id, { ...input, dryRun: true });
      assert.deepEqual([dry.prompt['8'].inputs.width, dry.prompt['8'].inputs.height], [544, 960]);
      assert.equal(calls.length, 0);
    }
    await submit();
    const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
    assert.deepEqual([submitted['8'].inputs.width, submitted['8'].inputs.height], [544, 960]);
    if (mode === 'keyframes') assert.deepEqual(Object.values(submitted).filter(n => n.class_type === 'MiniMaxH3AddGuide').map(n => n.inputs.frame_idx), [62, 123]);
    assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), before);
  });

  for (const originalAspect of [undefined, '9:16']) test(`H3 ${mode}${originalAspect ? '新竖屏' : '旧横屏'}上传失败任务重启恢复时保留原画幅及冻结输入`, async t => {
    let failUpload = true;
    const { bridge, store, shot, input, root, calls } = await qualityH3Fixture(t, '544p', (req, res) => {
      if (req.url !== '/upload/image' || !failUpload) return false;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'old upload failed' }));
      return true;
    });
    shot.videoMode = mode; shot.aspect = originalAspect;
    const values = mode === 'keyframes' ? input : mode === 'endpoints'
      ? { ...input, firstAssetId: 'approved', lastAssetId: 'ending' } : { ...input, assetId: 'approved' };
    const method = mode === 'keyframes' ? 'submitKeyframes' : mode === 'endpoints' ? 'submitPair' : 'submitStill';
    await assert.rejects(bridge[method](shot.id, values), /503/);
    const failed = bridge.listJobs(shot.id)[0];
    assert.equal(failed.retryable, true);
    const old = JSON.parse(readFileSync(join(root, 'video/jobs.json'), 'utf8'))[0];
    const frozenSize = originalAspect ? [544, 960] : [960, 544];
    assert.deepEqual([old.workflow['8'].inputs.width, old.workflow['8'].inputs.height], frozenSize);
    shot.aspect = '9:16'; failUpload = false;
    const restored = new VideoBridge({ store });
    const result = await restored[method](shot.id, values);
    assert.equal(result.id, failed.id);
    assert.deepEqual(result.inputs, failed.inputs);
    const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
    assert.deepEqual([submitted['8'].inputs.width, submitted['8'].inputs.height], frozenSize);
    assert.equal(calls.filter(call => call.url === '/prompt').length, 1);
  });
}

for (const prompt of ['', ' \n\t ']) test(`H3新任务拒绝${prompt ? '纯空白' : '空'}动作词，上传和建任务前明确报错`, async t => {
  const { bridge, shot, calls } = await qualityH3Fixture(t);
  await assert.rejects(bridge.submit(shot.id, { prompt }), /H3.*动作提示词.*为空/);
  assert.equal(calls.length, 0);
  assert.equal(bridge.listJobs().length, 0);
});

test('动作词映射到其他节点时，仍拒绝实际H3节点中的空提示词', async t => {
  const { bridge, shot, calls, graph } = await qualityH3Fixture(t);
  graph['100'] = { class_type: 'PrimitiveString', inputs: { value: '' } };
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'value' });
  await assert.rejects(bridge.submit(shot.id, { prompt: '女子转身并回望' }), /H3.*动作提示词.*为空/);
  assert.equal(calls.length, 0);
  assert.equal(bridge.listJobs().length, 0);
});

for (const prompt of ['', ' \n\t ']) test(`H3未输入有效新动作时保留工作流原词并补默认克制策略：${prompt ? '纯空白' : '空'}`, async t => {
  const { bridge, shot, calls, graph } = await qualityH3Fixture(t);
  graph['8'].inputs.prompt = '女子缓慢转头，再看向镜头';
  bridge.configure({ workflow: graph });
  await bridge.submit(shot.id, { prompt });
  const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
  assert.equal(submitted['8'].inputs.prompt, '女子缓慢转头，再看向镜头\n' + understatedVideoPerformance);
});

test('H3未绑定提示词输入时，纯空白输入仍可沿用工作流原词', async t => {
  const { bridge, shot, calls, graph } = await qualityH3Fixture(t);
  graph['8'].inputs.prompt = '女子放下手机';
  bridge.configure({ workflow: graph, promptNodeId: '' });
  await bridge.submit(shot.id, { prompt: ' \t ' });
  assert.equal(JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt, '女子放下手机\n' + understatedVideoPerformance);
});

for (const prompt of ['', '女子转身，停顿后回望']) test(`H3允许合法上游字符串连线：${prompt ? '覆盖上游文字' : '保留上游文字'}`, async t => {
  const { bridge, shot, calls, graph } = await qualityH3Fixture(t);
  graph['8'].inputs.prompt = ['100', 0];
  graph['100'] = { class_type: 'PrimitiveString', inputs: { value: '女子放下手机' } };
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'value' });
  await bridge.submit(shot.id, { prompt });
  const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
  assert.deepEqual(submitted['8'].inputs.prompt, ['100', 0]);
  assert.equal(submitted['100'].inputs.value, prompt || '女子放下手机');
});

test('通用非H3工作流仍允许空提示词，不强制添加人物动作', async t => {
  const { bridge, shot, calls } = await fixture(t);
  const graph = workflow(); graph['2'].inputs.text = '';
  bridge.configure({ workflow: graph });
  await bridge.submit(shot.id);
  assert.equal(JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['2'].inputs.text, '');
});

test('H3多帧dry-run同样拒绝空动作词且不上传或建任务', async t => {
  const { bridge, shot, input, calls } = await qualityH3Fixture(t);
  await assert.rejects(bridge.submitKeyframes(shot.id, { ...input, prompt: '', dryRun: true }), /H3.*动作提示词.*为空/);
  assert.equal(calls.length, 0);
  assert.equal(bridge.listJobs().length, 0);
});

for (const mode of ['first', 'endpoints', 'keyframes']) test(`H3 ${mode}旧空提示词重试保留冻结原词，不被新校验或全局新词改变`, async t => {
  let failUpload = true;
  const { bridge, store, shot, input, root, calls, graph } = await qualityH3Fixture(t, '544p', (req, res) => {
    if (req.url !== '/upload/image' || !failUpload) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"old upload failed"}'); return true;
  });
  const values = mode === 'keyframes' ? input : mode === 'endpoints'
    ? { ...input, firstAssetId: 'approved', lastAssetId: 'ending' } : { ...input, assetId: 'approved' };
  const method = mode === 'keyframes' ? 'submitKeyframes' : mode === 'endpoints' ? 'submitPair' : 'submitStill';
  await assert.rejects(bridge[method](shot.id, values), /503/);
  const jobsPath = join(root, 'video/jobs.json'), legacy = JSON.parse(readFileSync(jobsPath, 'utf8'));
  legacy[0].inputs.prompt = ''; legacy[0].workflow['8'].inputs.prompt = '';
  writeFileSync(jobsPath, JSON.stringify(legacy));
  graph['8'].inputs.prompt = '新全局动作，不应覆盖旧任务'; bridge.configure({ workflow: graph });
  failUpload = false;
  const restored = new VideoBridge({ store });
  const result = await restored[method](shot.id, { ...values, prompt: '' });
  assert.equal(result.id, legacy[0].id);
  assert.deepEqual(result.inputs, legacy[0].inputs);
  assert.equal(JSON.parse(calls.find(call => call.url === '/prompt').body).prompt['8'].inputs.prompt, '');
  assert.equal(calls.filter(call => call.url === '/prompt').length, 1);
});

for (const sourceType of ['PrimitiveString', 'PrimitiveStringMultiline']) for (const text of ['', ' \n\t ']) {
  test(`H3拒绝直接${sourceType}中的${text ? '纯空白' : '空'}动作词，上传和建任务前报错`, async t => {
    const { bridge, shot, calls, graph } = await qualityH3Fixture(t);
    graph['8'].inputs.prompt = ['100', 0];
    graph['100'] = { class_type: sourceType, inputs: { value: text } };
    bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'value' });
    await assert.rejects(bridge.submit(shot.id), /H3.*动作提示词.*为空/);
    assert.equal(calls.length, 0);
    assert.equal(bridge.listJobs().length, 0);
  });
}

for (const [mode, change] of [
  ...['first', 'endpoints', 'keyframes'].flatMap(mode => ['text', 'id'].map(change => [mode, change])),
  ['first', 'dependency'],
  ['keyframes', 'dependency'],
]) test(`H3 ${mode}字符串来源${change}变化后重试，保留冻结提示词上游闭包`, async t => {
  let failUpload = true;
  const { bridge, store, shot, input, graph, calls } = await qualityH3Fixture(t, '544p', (req, res) => {
    if (req.url !== '/upload/image' || !failUpload) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"old upload failed"}'); return true;
  });
  graph['8'].inputs.prompt = ['100', 0];
  graph['100'] = { class_type: 'PrimitiveString', inputs: { value: '原动作：女子缓慢转头' } };
  if (change === 'dependency') {
    graph['100'] = { class_type: 'StringConcatenate', inputs: { string_a: ['102', 0], string_b: '随后回望', delimiter: '，' } };
    graph['102'] = { class_type: 'PrimitiveString', inputs: { value: '原动作：女子缓慢转头' } };
  }
  const frozen = structuredClone(graph);
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: change === 'dependency' ? 'string_b' : 'value' });
  const values = { ...input, prompt: '', ...(mode === 'endpoints' ? { firstAssetId: 'approved', lastAssetId: 'ending' }
    : mode === 'first' ? { assetId: 'approved' } : {}) };
  const method = mode === 'keyframes' ? 'submitKeyframes' : mode === 'endpoints' ? 'submitPair' : 'submitStill';
  await assert.rejects(bridge[method](shot.id, values), /503/);
  const old = bridge.listJobs(shot.id)[0];
  if (change === 'id') {
    delete graph['100']; graph['101'] = { class_type: 'PrimitiveString', inputs: { value: '新动作：女子走开' } };
    graph['8'].inputs.prompt = ['101', 0];
  } else if (change === 'dependency') {
    delete graph['102']; graph['100'].inputs.string_a = '新动作：女子走开';
  } else graph['100'].inputs.value = '新动作：女子走开';
  bridge.configure({ workflow: graph, promptNodeId: change === 'id' ? '101' : '100' });
  failUpload = false;
  const restored = new VideoBridge({ store });
  const result = await restored[method](shot.id, values);
  assert.equal(result.id, old.id);
  assert.deepEqual(result.inputs, old.inputs);
  const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
  assert.deepEqual(submitted['8'].inputs.prompt, ['100', 0]);
  assert.deepEqual(submitted['100'], frozen['100']);
  if (change === 'dependency') assert.deepEqual(submitted['102'], frozen['102']);
  if (mode === 'keyframes') {
    const guides = Object.values(submitted).filter(node => node.class_type === 'MiniMaxH3AddGuide');
    assert.equal(guides.length, 2);
    for (const guide of guides) assert.equal(submitted[guide.inputs.image[0]].class_type, 'LoadImage');
  }
  assert.equal(calls.filter(call => call.url === '/prompt').length, 1);
});

test('H3动态提示词旧任务重试不按新映射重放原输入而丢失冻结前缀', async t => {
  let failUpload = true;
  const { bridge, store, shot, input, graph, calls } = await qualityH3Fixture(t, '544p', (req, res) => {
    if (req.url !== '/upload/image' || !failUpload) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"old upload failed"}'); return true;
  });
  graph['8'].inputs.prompt = ['100', 0];
  graph['100'] = { class_type: 'StringConcatenate', inputs: { string_a: '保持原人物身份', string_b: '', delimiter: '，' } };
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'string_b' });
  const values = { ...input, assetId: 'approved', prompt: '女子转头后回望' };
  await assert.rejects(bridge.submitStill(shot.id, values), /503/);
  graph['8'].inputs.prompt = '新工作流动作';
  bridge.configure({ workflow: graph, promptNodeId: '8', promptInput: 'prompt' });
  failUpload = false;
  const restored = new VideoBridge({ store });
  await restored.submitStill(shot.id, values);
  const submitted = JSON.parse(calls.find(call => call.url === '/prompt').body).prompt;
  assert.deepEqual(submitted['8'].inputs.prompt, ['100', 0]);
  assert.deepEqual(submitted['100'].inputs, { string_a: '保持原人物身份', string_b: '女子转头后回望', delimiter: '，' });
});

for (const mode of ['first', 'keyframes']) test(`H3 ${mode}重试遇到冻结提示词编号被图片节点复用时停止，不覆盖当前配置`, async t => {
  let failUpload = true;
  const { bridge, store, shot, input, graph, root, calls } = await qualityH3Fixture(t, '544p', (req, res) => {
    if (req.url !== '/upload/image' || !failUpload) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"old upload failed"}'); return true;
  });
  graph['8'].inputs.prompt = ['100', 0];
  graph['100'] = { class_type: 'PrimitiveString', inputs: { value: '女子转头后回望' } };
  bridge.configure({ workflow: graph, promptNodeId: '100', promptInput: 'value' });
  const values = { ...input, prompt: '', ...(mode === 'first' ? { assetId: 'approved' } : {}) };
  const method = mode === 'first' ? 'submitStill' : 'submitKeyframes';
  await assert.rejects(bridge[method](shot.id, values), /503/);
  const previous = bridge.listJobs(shot.id)[0];
  graph['100'] = { class_type: 'LoadImage', inputs: { image: 'new-first.png' } };
  graph['8'].inputs.first_frame = ['100', 0]; graph['8'].inputs.prompt = '新工作流动作';
  bridge.configure({ workflow: graph, imageNodeId: '100', promptNodeId: '8', promptInput: 'prompt' });
  const saved = readFileSync(join(root, 'video/config.json'), 'utf8');
  failUpload = false; calls.length = 0;
  const restored = new VideoBridge({ store });
  await assert.rejects(restored[method](shot.id, values), /编号 100.*冲突.*重新确认流程/);
  assert.equal(calls.length, 0);
  assert.deepEqual(restored.listJobs(shot.id), [previous]);
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), saved);
});

test('视频接口保存本地配置，拒绝普通界面工作流且不回传密钥', async (t) => {
  const { bridge, store, root } = await fixture(t);
  const config = bridge.getConfig();
  assert.equal(config.hasApiKey, true);
  assert.equal(config.apiKey, undefined);
  assert.equal(config.configured, true);
  assert.throws(() => bridge.configure({ workflow: { nodes: [], links: [] } }), /Export \(API\)/);
  assert.throws(() => bridge.configure({ baseUrl: 'file:///private' }), /HTTP/);
  assert.throws(() => bridge.configure({ baseUrl: 'https://key@host/' }), /凭据/);
  assert.throws(() => bridge.configure({ imageNodeId: 'missing' }), /节点/);
  assert.equal(new VideoBridge({ store }).getConfig().hasApiKey, true);
  assert.equal(JSON.parse(readFileSync(join(root, 'video/config.json'))).apiKey, 'private-video-key');
  const status = await bridge.status();
  assert.equal(status.ready, true);
});

test('只允许当前已确认成图提交，原始图片与提示词提交一次且冻结运镜输入', async (t) => {
  const { bridge, store, shot, snapshot, calls, original } = await fixture(t);
  shot.status = 'actor_candidate';
  await assert.rejects(bridge.submit(shot.id, { firstAssetId: 'approved', lastAssetId: 'ending', sequenceId: 'untrusted' }), /先确认/);
  assert.equal(calls.length, 0);
  shot.status = 'completed'; shot.approvedSceneVersion = 1;
  await assert.rejects(bridge.submit(shot.id), /先确认/);
  shot.approvedSceneVersion = 2;
  const job = await bridge.submit(shot.id, { prompt: '镜头缓缓向左移动' });
  assert.equal(job.status, 'queued');
  assert.equal(job.connection, undefined);
  assert.equal(job.workflow, undefined);
  assert.equal(JSON.stringify(job).includes('private-video-key'), false);
  assert.equal(job.inputs.motionApplied, false);
  assert.deepEqual(job.inputs.motionJson, snapshot);
  snapshot.tracks.camera[1].frame = 500;
  assert.equal(bridge.motion(job.id).tracks.camera[1].frame, 240);
  const upload = calls.find((call) => call.url === '/upload/image');
  assert.equal(upload.body.includes(original), true);
  assert.equal(upload.headers.authorization, 'Bearer private-video-key');
  const prompts = calls.filter((call) => call.url === '/prompt');
  assert.equal(prompts.length, 1);
  const payload = JSON.parse(prompts[0].body);
  assert.equal(payload.prompt['1'].inputs.image, 'uploads/input.png');
  assert.equal(payload.prompt['2'].inputs.text, '镜头缓缓向左移动');
  await assert.rejects(bridge.submit(shot.id), /已有视频任务/);
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
  const restored = new VideoBridge({ store });
  assert.equal(restored.listJobs(shot.id)[0].promptId, 'prompt-1');
  assert.equal((await restored.poll(job.id)).status, 'running');
});

test('提交结果不明时持久化待核对，不自动重发；明确拒绝允许修正后再提交', async (t) => {
  let ambiguous = true;
  const { bridge, store, shot, calls } = await fixture(t, (req, res) => {
    if (req.url !== '/prompt') return false;
    if (ambiguous) { req.socket.destroy(); return true; }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Missing model' } })); return true;
  });
  await assert.rejects(bridge.submit(shot.id));
  let job = bridge.listJobs(shot.id)[0];
  assert.equal(job.status, 'needs_review');
  const restored = new VideoBridge({ store });
  await assert.rejects(restored.submit(shot.id), /已有视频任务/);
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
  assert.throws(() => restored.resolve(job.id, 'retry'), /先核对/);
  restored.resolve(job.id, 'not_submitted');
  ambiguous = false;
  await assert.rejects(restored.submit(shot.id), /Missing model/);
  job = restored.listJobs(shot.id)[0];
  assert.equal(job.status, 'failed');
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 2);
});

test('视频与帧图从历史读取，输出转发Range且冻结原服务地址', async (t) => {
  const { bridge, shot, calls } = await fixture(t, (req, res) => {
    if (req.url === '/history/prompt-1') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ 'prompt-1': { status: { completed: true, status_str: 'success' }, outputs: {
        '3': { gifs: [{ filename: 'shot.mp4', subfolder: 'final', type: 'output' }, { filename: 'shot.mp4', subfolder: 'final', type: 'output' }] },
        '4': { images: [{ filename: 'frame.png', subfolder: '', type: 'output' }, { filename: 'bad.html', type: 'output' }] },
      } } })); return true;
    }
    if (req.url.startsWith('/view?')) {
      res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes 0-3/10', 'Accept-Ranges': 'bytes', 'Content-Length': '4' });
      res.end('mp4!'); return true;
    }
    return false;
  });
  const job = await bridge.submit(shot.id);
  bridge.configure({ baseUrl: 'http://127.0.0.1:1', apiKey: 'different-key' });
  const completed = await bridge.poll(job.id);
  assert.equal(completed.status, 'completed');
  assert.deepEqual(completed.outputs.map((output) => output.mime), ['video/mp4', 'image/png']);
  const output = await bridge.output(job.id, 0, { range: 'bytes=0-3' });
  assert.equal(output.status, 206);
  assert.equal(output.headers.get('Content-Type'), 'video/mp4');
  assert.equal(output.headers.get('Content-Range'), 'bytes 0-3/10');
  assert.equal(await output.text(), 'mp4!');
  const view = calls.find((call) => call.url.startsWith('/view?'));
  assert.equal(view.headers.range, 'bytes=0-3');
  assert.equal(view.headers.authorization, 'Bearer private-video-key');
  await assert.rejects(bridge.output(job.id, -1), /不存在/);
});

test('ComfyUI离线或节点失败均明确显示，不伪称已完成', async (t) => {
  const { bridge, store, shot, root } = await fixture(t, (req, res) => {
    if (req.url !== '/history/prompt-1') return false;
    res.end(JSON.stringify({ 'prompt-1': { status: { status_str: 'error', messages: [['execution_error', { node_id: '3' }]] } } })); return true;
  });
  const job = await bridge.submit(shot.id);
  assert.equal((await bridge.poll(job.id)).status, 'failed');
  const offline = new VideoBridge({ store, fetchImpl: async () => { throw new Error('offline'); } });
  const status = await offline.status();
  assert.equal(status.ready, false);
  assert.match(status.detail, /offline/);
  const jobs = JSON.parse(readFileSync(join(root, 'video/jobs.json')));
  jobs[0].status = 'submitting';
  writeFileSync(join(root, 'video/jobs.json'), JSON.stringify(jobs));
  const recovered = new VideoBridge({ store });
  assert.equal(recovered.listJobs(shot.id)[0].status, 'needs_review');
  await assert.rejects(recovered.submit(shot.id), /已有视频任务/);
});

test('双帧工作流要求两个不同的 LoadImage 节点和有效的尾帧输入字段', async (t) => {
  const { bridge, store } = await pairFixture(t);
  assert.equal(new VideoBridge({ store }).getConfig().lastImageInput, 'image');
  assert.throws(() => bridge.configure({ lastImageNodeId: '1' }), /首尾|不同/);
  assert.throws(() => bridge.configure({ lastImageNodeId: '3', lastImageInput: 'images' }), /LoadImage/);
  assert.throws(() => bridge.configure({ lastImageInput: 'missing' }), /尾帧/);
  assert.throws(() => bridge.configure({ promptNodeId: '4', promptInput: 'image' }), /提示词.*首尾帧/);
});

test('双帧提交拒绝旧版本和网页预览图，不开始上传', async (t) => {
  const { bridge, shot, assets, calls, pair } = await pairFixture(t);
  await assert.rejects(bridge.submitPair(shot.id, { ...pair, sceneVersion: 1 }), /空景版本/);
  await assert.rejects(bridge.submitPair(shot.id, { ...pair, whiteboxRevision: 2 }), /白模版本/);
  await assert.rejects(bridge.submitPair(shot.id, { ...pair, lastAssetId: 'approved' }), /两张|不同/);
  assets.ending.provenance.originalVerified = false;
  await assert.rejects(bridge.submitPair(shot.id, pair), /原图/);
  assert.equal(calls.length, 0);
  assert.equal(bridge.listJobs(shot.id).length, 0);
});

test('双帧提交使用各自原图与提示词，重复调用和重启沿用同一 prompt_id', async (t) => {
  const { bridge, store, shot, snapshot, original, ending, calls, pair } = await pairFixture(t);
  shot.status = 'draft';
  shot.actorAssetId = null;
  const [job, concurrent] = await Promise.all([bridge.submitPair(shot.id, pair), bridge.submitPair(shot.id, pair)]);
  assert.equal(job.status, 'queued');
  assert.equal(concurrent.id, job.id);
  assert.equal(concurrent.promptId, job.promptId);
  assert.equal(job.sequenceId, pair.sequenceId);
  assert.equal(job.inputs.firstAssetId, 'approved');
  assert.equal(job.inputs.lastAssetId, 'ending');
  assert.equal(job.inputs.firstAssetSha256, 'first-hash');
  assert.equal(job.inputs.lastAssetSha256, 'last-hash');
  assert.equal(job.inputs.sceneVersion, 2);
  assert.equal(job.inputs.whiteboxRevision, 3);
  assert.equal(job.inputs.motionApplied, false);
  assert.equal(job.workflow, undefined);
  assert.equal(job.connection, undefined);
  snapshot.tracks.camera[1].frame = 500;
  const recovered = new VideoBridge({ store });
  assert.equal(recovered.motion(job.id).tracks.camera[1].frame, 240);
  assert.deepEqual(await recovered.submitPair(shot.id, pair), job);
  await assert.rejects(recovered.submitPair(shot.id, { ...pair, prompt: 'another prompt' }), /序列|提交/);
  assert.deepEqual(calls.map((call) => call.url), ['/upload/image', '/upload/image', '/prompt']);
  assert.equal(calls[0].body.includes(original), true);
  assert.equal(calls[1].body.includes(ending), true);
  assert.equal(calls[0].body.includes(ending), false);
  assert.equal(calls[1].body.includes(original), false);
  assert.ok(calls.every((call) => call.headers.authorization === 'Bearer private-video-key'));
  const submitted = JSON.parse(calls[2].body);
  assert.equal(submitted.prompt['1'].inputs.image, 'uploads/frame-1.png');
  assert.equal(submitted.prompt['4'].inputs.image, 'uploads/frame-2.png');
  assert.equal(submitted.prompt['2'].inputs.text, '镜头缓缓向右移动');
});

test('原工作流上传中白模版本变化时暂停，不向 ComfyUI 发出生成请求', async (t) => {
  const { bridge, shot, box, pair, calls } = await pairFixture(t);
  const pending = bridge.submitPair(shot.id, pair);
  box.revision += 1;
  await assert.rejects(pending, /白模版本/);
  assert.equal(calls.some((call) => call.url === '/prompt'), false);
});

test('首帧上传时尾帧原图字节已冻结', async (t) => {
  const { bridge, shot, assets, ending, pair, calls } = await pairFixture(t);
  const pending = bridge.submitPair(shot.id, pair);
  const replacement = Buffer.from('locally changed ending');
  writeFileSync(assets.ending.path, replacement);
  await pending;
  const lastUpload = calls.filter((call) => call.url === '/upload/image')[1];
  assert.equal(lastUpload.body.includes(ending), true);
  assert.equal(lastUpload.body.includes(replacement), false);
});

test('尾帧上传失败可在重启后重试同一任务，且只提交一次生成请求', async (t) => {
  const { bridge, store, shot, snapshot, assets, pair, calls } = await pairFixture(t, (req, res, _body, requests) => {
    if (req.url !== '/upload/image' || requests.filter((call) => call.url === '/upload/image').length !== 2) return false;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Image upload temporarily unavailable' }));
    return true;
  });
  await assert.rejects(bridge.submitPair(shot.id, pair), /503/);
  const failed = bridge.listJobs(shot.id)[0];
  assert.equal(failed.status, 'failed');
  assert.equal(failed.retryable, true);
  assert.equal(calls.some((call) => call.url === '/prompt'), false);

  const restored = new VideoBridge({ store });
  assert.equal(restored.listJobs(shot.id)[0].retryable, true);
  snapshot.tracks.camera[1].frame = 500;
  assets.ending.sha256 = 'changed-hash';
  await assert.rejects(restored.submitPair(shot.id, pair), /原图.*变化/);
  assets.ending.sha256 = 'last-hash';
  const [queued, concurrent] = await Promise.all([restored.submitPair(shot.id, pair), restored.submitPair(shot.id, pair)]);
  assert.equal(queued.id, failed.id);
  assert.equal(concurrent.id, failed.id);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.retryable, false);
  assert.deepEqual(queued.inputs, failed.inputs);
  const prompts = calls.filter((call) => call.url === '/prompt');
  assert.equal(prompts.length, 1);
  assert.equal(JSON.parse(prompts[0].body).client_id, failed.id);
  assert.equal(new VideoBridge({ store }).listJobs(shot.id).length, 1);
});

test('双帧提交结果不明时，人工确认原任务未提交后才可重试', async (t) => {
  let dropped = false;
  const { bridge, store, shot, pair, calls } = await pairFixture(t, (req) => {
    if (req.url !== '/prompt' || dropped) return false;
    dropped = true;
    req.socket.destroy();
    return true;
  });
  await assert.rejects(bridge.submitPair(shot.id, pair));
  const pending = bridge.listJobs(shot.id)[0];
  assert.equal(pending.status, 'needs_review');
  assert.equal(pending.retryable, false);
  assert.deepEqual(await bridge.submitPair(shot.id, pair), pending);
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
  const cancelled = bridge.resolve(pending.id, 'not_submitted');
  assert.equal(cancelled.retryable, true);
  const restored = new VideoBridge({ store });
  const queued = await restored.submitPair(shot.id, pair);
  assert.equal(queued.id, pending.id);
  assert.equal(queued.promptId, 'prompt-1');
  assert.equal(queued.retryable, false);
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 2);
});

test('双帧生成已发送但响应丢失时，重启后通过队列认领原 prompt_id', async (t) => {
  let accepted;
  const { bridge, store, shot, pair, calls } = await pairFixture(t, (req, res, body) => {
    if (req.url === '/prompt') {
      const payload = JSON.parse(body);
      accepted = [0, 'prompt-1', payload.prompt, { client_id: payload.client_id }, ['3']];
      req.socket.destroy();
      return true;
    }
    if (req.url !== '/queue') return false;
    res.end(JSON.stringify({ queue_running: [[0, 'other', {}, { client_id: 'someone-else' }, ['3']], accepted], queue_pending: [] }));
    return true;
  });
  await assert.rejects(bridge.submitPair(shot.id, pair));
  const previous = bridge.listJobs(shot.id)[0];
  const recovered = new VideoBridge({ store });
  assert.deepEqual(await recovered.submitPair(shot.id, pair), previous);
  assert.equal(previous.status, 'needs_review');
  const recovering = recovered.poll(previous.id);
  assert.throws(() => recovered.resolve(previous.id, 'not_submitted'), /正在核对/);
  const running = await recovering;
  assert.equal(running.status, 'running');
  assert.equal(running.promptId, 'prompt-1');
  assert.equal(new VideoBridge({ store }).listJobs(shot.id)[0].promptId, 'prompt-1');
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
});

const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32000000086d6f6f760000000c6d64617401020304', 'hex');
const webm = Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810242858102185380678b', 'hex');
function completedHistory(res, files, prompt) {
  res.end(JSON.stringify({ 'prompt-1': { prompt, status: { completed: true, status_str: 'success' }, outputs: {
    '3': { videos: files.map((filename) => ({ filename, subfolder: 'final', type: 'output' })) },
    '4': { images: [{ filename: 'preview.png', subfolder: 'preview', type: 'temp' }] },
  } } }));
  return true;
}

test('双帧提交收到网关错误后从历史找回已生成的视频', async (t) => {
  let accepted;
  const { bridge, store, shot, pair, calls } = await pairFixture(t, (req, res, body) => {
    if (req.url === '/prompt') {
      const payload = JSON.parse(body);
      accepted = [0, 'prompt-1', payload.prompt, { client_id: payload.client_id }, ['3']];
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad Gateway' }));
      return true;
    }
    if (req.url === '/queue') {
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return true;
    }
    if (req.url.startsWith('/history?') || req.url === '/history/prompt-1') return completedHistory(res, ['final.mp4'], accepted);
    if (req.url.startsWith('/view?')) { res.end(mp4); return true; }
    return false;
  });
  await assert.rejects(bridge.submitPair(shot.id, pair), /502/);
  const previous = bridge.listJobs(shot.id)[0];
  assert.equal(previous.status, 'needs_review');
  const restored = new VideoBridge({ store });
  const completed = await restored.poll(previous.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.promptId, 'prompt-1');
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
});

test('双帧 MP4 和 WebM 归档后，在 ComfyUI 离线时仍可按字节范围读取', async (t) => {
  const { bridge, store, shot, pair, calls } = await pairFixture(t, (req, res) => {
    if (req.url === '/history/prompt-1') return completedHistory(res, ['final.mp4', 'final.webm']);
    if (req.url.startsWith('/view?')) {
      const query = new URL(req.url, 'http://localhost').searchParams;
      assert.equal(query.get('subfolder'), 'final');
      assert.equal(query.get('type'), 'output');
      assert.equal(req.headers.range, undefined);
      const video = query.get('filename') === 'final.mp4' ? mp4 : webm;
      res.writeHead(200, { 'Content-Length': video.length }); res.end(video); return true;
    }
    return false;
  });
  const job = await bridge.submitPair(shot.id, pair);
  const [completed, concurrent] = await Promise.all([bridge.poll(job.id), bridge.poll(job.id)]);
  assert.equal(completed.status, 'completed');
  assert.deepEqual(concurrent, completed);
  assert.deepEqual(completed.outputs.map(({ mime, archived }) => [mime, archived]), [['video/mp4', true], ['video/webm', true]]);
  assert.equal(calls.filter((call) => call.url.startsWith('/view?')).length, 2);

  const offline = new VideoBridge({ store, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal((await offline.poll(job.id)).status, 'completed');
  const full = await offline.output(job.id, 0);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('Content-Type'), 'video/mp4');
  assert.equal(full.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(full.headers.get('Content-Length'), String(mp4.length));
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), mp4);
  const range = await offline.output(job.id, 0, { range: 'bytes=4-7' });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Content-Range'), `bytes 4-7/${mp4.length}`);
  assert.equal(await range.text(), 'ftyp');
  const suffix = await offline.output(job.id, 1, { range: 'bytes=-4' });
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), webm.subarray(-4));
  const open = await offline.output(job.id, 1, { range: 'bytes=2-' });
  assert.equal(open.status, 206);
  assert.deepEqual(Buffer.from(await open.arrayBuffer()), webm.subarray(2));
  const invalid = await offline.output(job.id, 1, { range: `bytes=${webm.length}-` });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('Content-Range'), `bytes */${webm.length}`);
});

test('双帧归档遇到无效媒体时保留 prompt_id，重新取回文件时不重发生成任务', async (t) => {
  let validOutput = false;
  const { bridge, store, shot, pair, calls } = await pairFixture(t, (req, res) => {
    if (req.url === '/history/prompt-1') return completedHistory(res, ['final.mp4']);
    if (req.url.startsWith('/view?')) {
      res.end(validOutput ? mp4 : '<html>ComfyUI proxy error</html>');
      return true;
    }
    return false;
  });
  const job = await bridge.submitPair(shot.id, pair);
  const pending = await bridge.poll(job.id);
  assert.equal(pending.status, 'needs_review');
  assert.equal(pending.promptId, 'prompt-1');
  assert.equal(pending.retryable, false);
  assert.throws(() => bridge.resolve(job.id, 'not_submitted'), /已提交/);
  assert.deepEqual(await bridge.submitPair(shot.id, pair), pending);
  assert.deepEqual(pending.outputs, []);
  await assert.rejects(bridge.output(job.id, 0), /输出不存在/);
  validOutput = true;
  const restored = new VideoBridge({ store });
  assert.equal((await restored.poll(job.id)).status, 'completed');
  assert.equal(calls.filter((call) => call.url === '/prompt').length, 1);
});

test('单图提交从双帧配置派生工作流，不改已保存的全局配置', async (t) => {
  const { bridge, shot, root, calls } = await fixture(t);
  const graph = {
    ...workflow(),
    '4': { class_type: 'LoadImage', inputs: { image: 'last.png' } },
    '8': { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: '人物自然站立，相机向右移动', first_frame: ['1', 0], last_frame: ['4', 0] } },
  };
  bridge.configure({ workflow: graph, imageNodeId: '1', lastImageNodeId: '4', promptNodeId: '2' });
  const saved = readFileSync(join(root, 'video/config.json'), 'utf8');
  shot.videoMode = 'endpoints';
  await assert.rejects(bridge.submit(shot.id, { prompt: '向右移动' }), /首尾帧/);
  assert.equal(calls.length, 0);
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), saved);
  shot.videoMode = 'first';
  const job = await bridge.submit(shot.id, { prompt: '向右移动' });
  assert.equal(job.status, 'queued');
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), saved);
  const stored = JSON.parse(readFileSync(join(root, 'video/jobs.json'), 'utf8'))[0];
  assert.equal(stored.workflow['4'], undefined);
  assert.equal(stored.workflow['8'].inputs.last_frame, undefined);
  assert.deepEqual(stored.workflow['8'].inputs.first_frame, ['1', 0]);
  assert.equal(stored.workflow['8'].inputs.prompt, '人物自然站立，相机向右移动\n' + understatedVideoPerformance);
  assert.equal(stored.workflow['2'].inputs.text, '向右移动');
});

test('尾帧节点被临时清空后，首尾帧仍提交记住的双帧工作流', async (t) => {
  const { bridge, shot, root, calls, pair } = await pairFixture(t);
  const full = structuredClone(bridge.getConfig().workflow);
  const stripped = structuredClone(full);
  delete stripped['4'];
  bridge.configure({ workflow: stripped, lastImageNodeId: '' });
  const saved = readFileSync(join(root, 'video/config.json'), 'utf8');
  assert.equal(JSON.parse(saved).lastImageNodeId, '');
  assert.equal(JSON.parse(saved).workflow['4'], undefined);
  assert.equal(bridge.getConfig().endpointsReady, true);
  assert.equal(JSON.parse(readFileSync(join(root, 'video/endpoints.json'), 'utf8')).lastImageNodeId, '4');
  const job = await bridge.submitPair(shot.id, pair);
  assert.equal(job.status, 'queued');
  assert.equal(readFileSync(join(root, 'video/config.json'), 'utf8'), saved);
  const prompt = JSON.parse(calls.filter((call) => call.url === '/prompt').at(-1).body);
  assert.match(prompt.prompt['1'].inputs.image, /frame-1\.png$/);
  assert.match(prompt.prompt['4'].inputs.image, /frame-2\.png$/);
  assert.equal(prompt.prompt['4'].class_type, 'LoadImage');
  assert.equal(prompt.prompt['2'].inputs.text, pair.prompt);
});

test('video.ps1 写回旧版双帧配置后，单图仍派生首帧工作流且不改文件格式', async (t) => {
  const { store, shot, root } = await pairFixture(t);
  const configPath = join(root, 'video/config.json');
  const backup = readFileSync(configPath, 'utf8');
  const dual = JSON.parse(backup);
  assert.equal(dual.lastImageNodeId, '4');
  assert.equal(dual.workflow['4'].class_type, 'LoadImage');
  const stripped = structuredClone(dual);
  delete stripped.workflow['4'];
  stripped.lastImageNodeId = '';
  writeFileSync(configPath, JSON.stringify(stripped));
  writeFileSync(configPath, backup);
  const restored = new VideoBridge({ store });
  assert.equal(restored.getConfig().lastImageNodeId, '4');
  assert.equal(restored.getConfig().endpointsReady, true);
  shot.videoMode = 'first';
  const job = await restored.submit(shot.id, { prompt: '固定机位' });
  assert.equal(job.status, 'queued');
  const stored = JSON.parse(readFileSync(join(root, 'video/jobs.json'), 'utf8')).at(-1);
  assert.equal(stored.workflow['4'], undefined);
  assert.equal(stored.workflow['1'].class_type, 'LoadImage');
  assert.equal(readFileSync(configPath, 'utf8'), backup);
});

test('没有尾帧的当前配置会从旧版备份恢复首尾帧预设，且不改写 config.json', async (t) => {
  const { store, shot, root } = await fixture(t);
  const configPath = join(root, 'video/config.json');
  const before = readFileSync(configPath, 'utf8');
  assert.equal(JSON.parse(before).lastImageNodeId, '');
  const dual = JSON.parse(before);
  dual.workflow = { ...dual.workflow, '4': { class_type: 'LoadImage', inputs: { image: 'last.png' } } };
  dual.lastImageNodeId = '4';
  mkdirSync(join(root, 'douyin_ref_frames'), { recursive: true });
  writeFileSync(join(root, 'douyin_ref_frames', 'video_config_backup.json'), JSON.stringify(dual));
  const restored = new VideoBridge({ store });
  assert.equal(readFileSync(configPath, 'utf8'), before);
  assert.equal(restored.getConfig().lastImageNodeId, '');
  assert.equal(restored.getConfig().endpointsReady, true);
  const preset = JSON.parse(readFileSync(join(root, 'video/endpoints.json'), 'utf8'));
  assert.equal(preset.lastImageNodeId, '4');
  assert.equal(preset.workflow['4'].class_type, 'LoadImage');
  assert.equal(preset.apiKey, undefined);
  const job = await restored.submitPair(shot.id, {
    firstAssetId: 'approved', lastAssetId: 'ending', prompt: '右移 0.50 米', sceneVersion: 2, whiteboxRevision: 3, sequenceId: 'sequence-backup',
  });
  assert.equal(job.status, 'queued');
  const prompt = JSON.parse(readFileSync(join(root, 'video/jobs.json'), 'utf8')).at(-1);
  assert.equal(prompt.workflow['4'].class_type, 'LoadImage');
  assert.equal(readFileSync(configPath, 'utf8'), before);
});
