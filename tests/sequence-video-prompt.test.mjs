import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prompts from '../server/prompts.mjs';
import { sequenceCodex } from '../server/sequence-codex.mjs';

const motionPrompt = '女子快速向左迈两步，转身90度后回头，再把手机从胸前举至耳边。\n衣袖和长发随动作摆动。';
const motionText = '相机沿现有轨道向右移动 1.2 米，焦距 35 mm；第 1–124 帧，24fps。';

test('未指定情绪变化的近景不注入笑容或统一闭唇姿势', () => {
  const performance = 'The woman quietly listens on the phone, retaining the concerned expression in the first frame. The camera slowly pushes closer.';
  for (const videoMode of ['first', 'endpoints', 'keyframes']) {
    const result = prompts.buildSequenceVideoPrompt({ videoMode, plan: { motionPrompt: performance }, bundle: { motionText: '' } });
    assert.ok(result.includes(performance));
    assert.doesNotMatch(result, /When smiling|mouth corners|lips naturally together/i);
    assert.match(result, /reference frame/i);
    assert.match(result, /preserve that emotion unless.*action.*change/i);
  }
});

test('短暂微笑保留指定起止和回落，不追加固定合唇表情', () => {
  const performance = 'At 3 seconds she gives one faint smile in response to the caller, lasting half a second, then lets it settle back into the original attentive expression.';
  const result = prompts.buildSequenceVideoPrompt({ videoMode: 'first', plan: { motionPrompt: performance }, bundle: { motionText: '' } });
  assert.ok(result.includes(performance));
  assert.match(result, /arise and settle.*described event/i);
  assert.doesNotMatch(result, /mouth corners|lips naturally together/i);
});

for (const [videoMode, pictures] of [['first', ['<Picture 1>']], ['endpoints', ['<Picture 1>', '<Picture 2>']], ['keyframes', ['<Picture 1>']]]) {
  test(`${videoMode} 视频保留复杂动作和相机原文，只引用真实图片编号`, () => {
    assert.equal(typeof prompts.buildSequenceVideoPrompt, 'function');
    const sequence = { videoMode, plan: { motionPrompt }, bundle: { motionText } };
    const before = structuredClone(sequence);
    const result = prompts.buildSequenceVideoPrompt(sequence);
    assert.match(result, /^At 0\.00 seconds <Picture 1>[^\n]*\n\nintegrated_multimodal_description: \[Shot 1\]\n/);
    assert.ok(result.includes('\n' + motionPrompt + '\n' + motionText + '\n'));
    assert.deepEqual([...result.matchAll(/^(integrated_multimodal_description|overall_soundscape|non_diegetic_music):/gm)].map(match => match[1]),
      ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']);
    assert.deepEqual(sequence, before);
    assert.deepEqual([...new Set(result.match(/<Picture \d+>/g))], pictures);
    assert.equal(result.includes('supplied temporal keyframe anchors'), videoMode === 'keyframes');
    assert.doesNotMatch(result, /动作幅度要小|始终正脸|Subtle breathing|natural blinking|locked camera/i);
  });
}

test('视频连续性约束允许正确的侧转透视和遮挡，并保留人物、手道具及场景', () => {
  assert.equal(typeof prompts.buildSequenceVideoPrompt, 'function');
  const result = prompts.buildSequenceVideoPrompt({ videoMode: 'first', plan: { motionPrompt }, bundle: { motionText } });
  assert.match(result, /facial identity/i);
  assert.match(result, /head turns.*perspective/i);
  assert.match(result, /occlusion.*same person/i);
  assert.match(result, /hands.*props.*continuous/i);
  assert.match(result, /background.*lighting.*time.*continuous/i);
});

test('声景结构保留原无声、对白和配乐要求，不默认添加音乐或对白', () => {
  for (const performance of ['她看向门口。全程无声，无对白无配乐。', '她轻声说“终于来了”。屋外有雨声，沿用原钢琴配乐。']) {
    const result = prompts.buildSequenceVideoPrompt({ videoMode: 'first', plan: { motionPrompt: performance }, bundle: { motionText: '' } });
    assert.ok(result.includes(performance));
    assert.match(result, /overall_soundscape:.*specified.*silence.*dialogue/i);
    assert.match(result, /non_diegetic_music: N\/A unless music is explicitly requested/i);
    assert.doesNotMatch(result, /Quiet natural ambience|add dialogue|add music/i);
  }
});

test('视频允许所述表演的眼眉嘴变化，保留克制与面无表情意图，不追加统一笑容', () => {
  const performance = '固定机位。女子听完消息，短暂看向门口，克制住悲伤；随后仍面无表情，不笑。';
  const result = prompts.buildSequenceVideoPrompt({ videoMode: 'first', plan: { motionPrompt: performance }, bundle: { motionText: '' } });
  assert.ok(result.includes(performance));
  assert.match(result, /gaze.*brows.*(?:mouth|lips)/i);
  assert.match(result, /(?:described|specified).*performance|performance.*(?:described|specified)/i);
  assert.match(result, /intensity.*timing/i);
  assert.doesNotMatch(result, /When smiling|mouth corners|lips naturally together/i);
  assert.doesNotMatch(result, /grin|subtle breathing|natural blinking/i);
});

test('三种视频模式沿用参考情绪，明确微笑、强烈情绪和完整动作仍优先', () => {
  for (const videoMode of ['first', 'endpoints', 'keyframes']) {
    for (const performance of ['她轻轻微笑。', '她放声大哭，快步转身后跑向门口。', '她仰头大笑，拍了两下手。']) {
      const result = prompts.buildSequenceVideoPrompt({ videoMode, plan: { motionPrompt: performance }, bundle: { motionText } });
      assert.ok(result.includes(performance));
      assert.ok(result.includes(motionText));
      assert.match(result, /everyday understated performance by default/i);
      assert.match(result, /preserve that emotion unless.*action.*change/i);
      assert.doesNotMatch(result, /When smiling|mouth corners|lips naturally together/i);
      assert.match(result, /explicitly requested.*emotions.*full physical actions.*specified intensity/i);
      assert.doesNotMatch(result, /(?:no|avoid|without) (?:wide grin|laugh|frown|bulging eyes)/i);
    }
  }
});

test('动作规划请求保留用户动作的幅度、速度和顺序，不强制缩成小动作', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tunseng-plan-prompt-'));
  const cli = join(root, 'fake-codex.js'), capture = join(root, 'request.txt');
  const previous = process.env.TUNSENG_CODEX_EXE;
  t.after(() => {
    if (previous === undefined) delete process.env.TUNSENG_CODEX_EXE;
    else process.env.TUNSENG_CODEX_EXE = previous;
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(cli, `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(capture)}, process.argv.at(-1));
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify({
  scenePrompt: '茶室', actorPrompt: '女子持手机', motionPrompt: '女子转身', cameraMove: [0, 0, 0]
}));`);
  process.env.TUNSENG_CODEX_EXE = cli;
  await sequenceCodex.plan(motionPrompt, { title: '转身接电话', aspect: '16:9', scenePrompt: '', actorPrompt: '' });
  const request = readFileSync(capture, 'utf8');
  assert.equal(JSON.parse(request.split('\n').at(-1)).description, motionPrompt);
  assert.doesNotMatch(request, /动作幅度要小/);
  assert.match(request, /保留用户.*动作.*幅度.*速度.*顺序/);
  assert.match(request, /未指定/);
  assert.match(request, /不.*(?:简化|替换).*眨眼.*呼吸/);
  assert.match(request, /scenePrompt.*actorPrompt.*中文.*motionPrompt.*英文/);
  assert.match(request, /台词.*画面文字.*原文/);
  assert.match(request, /motionPrompt.*正文.*标签.*工作台/);
  assert.match(request, /默认.*日常/);
  assert.match(request, /未指定情绪变化时沿用已有的人物状态，不自行添加微笑/);
  assert.match(request, /明确要求微笑.*出现.*持续.*回落.*自然开合/);
  assert.match(request, /明确指定.*情绪强度.*完整肢体动作.*优先/);

  const performance = '固定机位。她听到消息后从担忧转为释然，只轻轻放松嘴角，感情克制。';
  await sequenceCodex.plan(performance, { title: '听到消息', aspect: '9:16', scenePrompt: '', actorPrompt: '' });
  const performanceRequest = readFileSync(capture, 'utf8');
  assert.equal(JSON.parse(performanceRequest.split('\n').at(-1)).description, performance);
  assert.match(performanceRequest, /(?:已有|指定).*情绪/);
  assert.match(performanceRequest, /(?:开场|开始).*转折.*结束/);
  assert.match(performanceRequest, /眼神.*眉.*(?:嘴|唇)/);
  assert.match(performanceRequest, /强度.*节奏/);
  assert.match(performanceRequest, /克制.*面无表情/);
  assert.match(performanceRequest, /未指定情绪.*原.*意图/);
});
