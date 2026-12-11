import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { createApp } from '../server/app';
import { extractWebAgentActions } from '../server/agent';

async function listen(app: ReturnType<typeof createApp>['app']) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

test('extractWebAgentActions extracts cineforge-actions block and strips raw JSON from reply', () => {
  const raw = [
    '已为你拆解出 1 条脚本和 1 个视频分镜：',
    '',
    '```cineforge-actions',
    JSON.stringify([
      { name: 'create_node', args: { kind: 'text', title: '分镜脚本', prompt: '', text: '雨夜赛道漂移。' } },
      { name: 'create_node', args: { kind: 'video', title: '镜头1 · 入弯', prompt: '红色轿跑入弯', shotNumber: 1, aspectRatio: '16:9', duration: 5 } },
      { name: 'connect_nodes', args: { source: '$0', target: '$1' } },
    ]),
    '```',
  ].join('\n');

  const parsed = extractWebAgentActions(raw);
  assert.equal(parsed.displayText, '已为你拆解出 1 条脚本和 1 个视频分镜：');
  assert.equal(parsed.actions.length, 3);
  assert.equal(parsed.actions[2].args.source, '$0');

  const geminiInnerText = [
    '雨夜赛车简短脚本',
    '',
    'Code snippet',
    JSON.stringify([
      { name: 'create_node', args: { kind: 'text', title: '雨夜赛车脚本', prompt: '', text: '两句话脚本。' } },
      { name: 'create_node', args: { kind: 'video', title: '镜头 1', prompt: 'rain night drift', shotNumber: 1, aspectRatio: '16:9', duration: 5 } },
      { name: 'connect_nodes', args: { source: '$0', target: '$1' } },
    ], null, 2),
  ].join('\n');
  const parsedGemini = extractWebAgentActions(geminiInnerText);
  assert.equal(parsedGemini.displayText, '雨夜赛车简短脚本');
  assert.equal(parsedGemini.actions.length, 3);
});

test('POST /api/projects/:id/agent supports aside:gemini-web without text API key and syncs nodes + edges', async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cineforge-web-agent-'));
  const seen: Array<{ provider: string; prompt: string }> = [];
  const studio = createApp({
    dataDir,
    startJobs: false,
    env: { ...process.env, TEXT_BASE_URL: '', TEXT_API_KEY: '', TEXT_MODEL: '' },
    webAgentRunner: async input => {
      seen.push({ provider: input.provider, prompt: input.prompt });
      return [
        '已为你规划好 1 份脚本节点和 1 个 5 秒分镜节点，并建立连线。',
        '```cineforge-actions',
        JSON.stringify([
          { name: 'create_node', args: { kind: 'text', title: '广告脚本', prompt: '', text: '一款极简香水在晨雾中苏醒。' } },
          { name: 'create_node', args: { kind: 'video', title: '镜头1 · 晨雾特写', prompt: '慢镜头微距推近玻璃香水瓶', shotNumber: 1, aspectRatio: '16:9', duration: 5 } },
          { name: 'connect_nodes', args: { source: '$0', target: '$1' } },
        ]),
        '```',
      ].join('\n');
    },
  });
  const { server, baseUrl } = await listen(studio.app);

  try {
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '网页版 Agent 测试' }),
    });
    assert.equal(createRes.status, 201);
    const { project } = (await createRes.json()) as { project: { id: string } };

    // Without specifying a web model, unconfigured text API still returns 503.
    const unconfigured = await fetch(`${baseUrl}/api/projects/${project.id}/agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '测试未配置' }),
    });
    assert.equal(unconfigured.status, 503);

    // With aside:gemini-web, succeeds without any text API key and executes canvas actions.
    const sseRes = await fetch(`${baseUrl}/api/projects/${project.id}/agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '帮我写一个香水广告脚本并建一个分镜', model: 'aside:gemini-web', skillId: 'product-ad' }),
    });
    assert.equal(sseRes.status, 200);
    const sseBody = await sseRes.text();
    assert.match(sseBody, /"type":"text"/);
    assert.match(sseBody, /已创建「广告脚本」/);
    assert.match(sseBody, /已创建「镜头1 · 晨雾特写」/);
    assert.match(sseBody, /已连接参考节点/);
    assert.match(sseBody, /"type":"done"/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].provider, 'gemini-web');
    assert.match(seen[0].prompt, /当前技能：商品广告/);
    assert.match(seen[0].prompt, /15 秒高转化三段式结构/);
    assert.match(seen[0].prompt, /单镜视频 prompt 七段式标准/);

    const skillsRes = await fetch(`${baseUrl}/api/skills`);
    assert.equal(skillsRes.status, 200);
    const { skills: listedSkills } = (await skillsRes.json()) as {
      skills: Array<{ id: string; placeholder?: string; systemPrompt?: string }>;
    };
    assert.equal(listedSkills.length, 6);
    assert.ok(listedSkills.every(s => typeof s.placeholder === 'string' && s.placeholder.length > 10));
    assert.ok(listedSkills.every(s => s.systemPrompt === undefined));

    const detailRes = await fetch(`${baseUrl}/api/projects/${project.id}`);
    const detail = (await detailRes.json()) as {
      canvas: { nodes: Array<{ id: string; data: { kind: string; title: string } }>; edges: Array<{ source: string; target: string }> };
    };
    assert.equal(detail.canvas.nodes.length, 2);
    assert.equal(detail.canvas.edges.length, 1);
    assert.equal(detail.canvas.edges[0].source, detail.canvas.nodes[0].id);
    assert.equal(detail.canvas.edges[0].target, detail.canvas.nodes[1].id);

    const msgRes = await fetch(`${baseUrl}/api/projects/${project.id}/messages`);
    const { messages } = (await msgRes.json()) as { messages: Array<{ role: string; content: string; actions?: unknown[] }> };
    const assistant = messages.find(m => m.role === 'assistant');
    assert.ok(assistant);
    assert.ok(!assistant.content.includes('cineforge-actions'));
    assert.equal(assistant.actions?.length, 3);
  } finally {
    server.close();
    studio.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
