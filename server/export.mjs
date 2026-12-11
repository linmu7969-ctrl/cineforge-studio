import { readFileSync } from 'node:fs';
import JSZip from 'jszip';

const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

function safeChatUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    return url.href;
  } catch { return null; }
}

function publicProvenance(value = {}) {
  const data = {};
  for (const key of ['source', 'shotId', 'runId', 'whiteboxRevision', 'frame', 'showActors', 'retrieval', 'originalVerified']) {
    if (value[key] !== undefined) data[key] = value[key];
  }
  if (value.chatUrl) data.chatUrl = safeChatUrl(value.chatUrl);
  return data;
}

export async function exportShot(store, shotId) {
  const shot = store.getShot(shotId);
  const references = store.getShotAssets(shotId);
  const scene = shot.sceneAssetId ? store.getAsset(shot.sceneAssetId) : null;
  const actor = shot.actorAssetId ? store.getAsset(shot.actorAssetId) : null;
  const box = store.getWhitebox(shotId);
  const runs = store.listRuns().filter((run) => run.shotId === shotId && run.status === 'completed');
  const zip = new JSZip();
  const included = new Map();
  function addImage(asset) {
    if (!asset) return null;
    if (!included.has(asset.id)) {
      const filename = `images/${asset.id}.${extensions[asset.mime]}`;
      zip.file(filename, readFileSync(asset.path));
      included.set(asset.id, filename);
    }
    return {
      id: asset.id, name: asset.name, file: included.get(asset.id),
      mime: asset.mime, width: asset.width, height: asset.height, sha256: asset.sha256,
      provenance: publicProvenance(asset.provenance),
    };
  }
  function generationFor(asset) {
    const run = runs.find((item) => item.resultAssetId === asset.id);
    if (!run) return null;
    const input = run.inputs.shot;
    return {
      runId: run.id, kind: run.kind, chatUrl: safeChatUrl(run.chatUrl), submittedAt: run.submittedAt,
      aspect: input.aspect, sceneVersion: input.sceneVersion, frame: input.sceneFrame,
      prompts: { scene: input.scenePrompt, actor: input.actorPrompt },
      references: run.inputs.references.map((reference) => {
        const original = store.getAsset(reference.id);
        if (original.sha256 !== reference.sha256) throw new Error('生成时的参考图已变化，无法导出原始输入');
        return { ...addImage(original), usageRole: reference.usageRole };
      }),
      inputScene: run.kind === 'actor' && input.sceneAssetId ? {
        ...addImage(store.getAsset(input.sceneAssetId)), version: input.sceneVersion,
        frame: input.sceneFrame, approved: input.approvedSceneVersion === input.sceneVersion,
      } : null,
    };
  }
  const manifest = {
    format: 'tunseng-workbench-reference-v1',
    shot: { id: shot.id, title: shot.title, aspect: shot.aspect, status: shot.status },
    scene: scene ? { ...addImage(scene), version: shot.sceneVersion,
      approved: shot.approvedSceneVersion === shot.sceneVersion, frame: shot.sceneFrame, generation: generationFor(scene) } : null,
    actor: actor ? { ...addImage(actor), approved: shot.status === 'completed', generation: generationFor(actor) } : null,
    draft: { scenePrompt: shot.scenePrompt, actorPrompt: shot.actorPrompt },
    referencesContext: 'current-draft',
    references: references.map((asset) => ({ ...addImage(asset), usageRole: asset.usageRole })),
  };
  if (box) {
    manifest.whitebox = { revision: box.revision, blend: 'whitebox/scene.blend', preview: 'whitebox/scene.glb', motion: 'whitebox/scene.json' };
    zip.file(manifest.whitebox.blend, readFileSync(box.blendPath));
    zip.file(manifest.whitebox.preview, readFileSync(box.glbPath));
    zip.file(manifest.whitebox.motion, JSON.stringify({ ...box.snapshot, cameraPath: box.cameraPath }, null, 2));
  }
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  let prompts = `# ${shot.title}\n\n## 当前草稿\n\n### 空景\n\n${shot.scenePrompt}\n\n### 人物入景\n\n${shot.actorPrompt}\n`;
  for (const [label, asset] of [['空景结果', manifest.scene], ['人物结果', manifest.actor]]) {
    if (!asset?.generation) continue;
    const generation = asset.generation;
    prompts += `\n## ${label}的生成输入\n\n任务：${generation.runId}\n\n### 当时的空景提示词\n\n${generation.prompts.scene}\n\n### 当时的人物提示词\n\n${generation.prompts.actor}\n`;
  }
  zip.file('prompts.md', prompts);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
