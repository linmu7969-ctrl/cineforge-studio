import { internalPrompt } from './internal-prompts.mjs';
const roleLabels = {
  identity: '人物身份',
  costume: '服装',
  scene: '场景空间',
  composition: '构图站位',
  lighting: '光线',
};

export const understatedVideoPerformance = "Use an everyday understated performance by default. Begin with the emotional state, lip posture and jaw tension visible in the reference frame. Preserve that emotion unless the described action motivates a change. Let facial responses arise and settle with the described event, with coordinated gaze, cheek, lip and jaw movement at the specified intensity and timing. Explicitly requested stronger emotions and full physical actions take priority at their specified intensity.";

export function buildSequenceVideoPrompt({ videoMode, plan, bundle }, root) {
  const anchors = 'At 0.00 seconds <Picture 1> is fully referenced.' + (videoMode === 'endpoints'
    ? ' End with the composition in <Picture 2>.'
    : videoMode === 'keyframes' ? ' Follow the supplied temporal keyframe anchors at their assigned times.' : '');
  return anchors + '\n\nintegrated_multimodal_description: [Shot 1]\n' + [
    plan.motionPrompt, bundle.motionText,
    internalPrompt('video.identity', root),
    internalPrompt('video.expression', root),
    internalPrompt('video.performance', root),
    internalPrompt('video.occlusion', root),
    internalPrompt('video.props', root),
    internalPrompt('video.environment', root),
  ].filter(Boolean).join('\n')
    + '\n\noverall_soundscape: Follow only the scene/action sound specified above, including explicitly requested silence or dialogue.'
    + '\n\nnon_diegetic_music: N/A unless music is explicitly requested in the description above; then follow that request.';
}

function uniqueUploadName(name, usages, used) {
  const claim = (value) => {
    used.add(value);
    return value;
  };
  if (!used.has(name)) return claim(name);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const slug = usages.join('-').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  let candidate = `${stem}-${slug || '2'}${ext}`;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${stem}-${slug || 'file'}-${index}${ext}`;
    index += 1;
  }
  return claim(candidate);
}

export function buildImageTask(run, store) {
  if (!['scene', 'actor'].includes(run.kind)) throw new Error('任务类型无效');
  const { shot, references = [], sequence } = run.inputs;
  const whiteBackground = run.inputs.backgroundMode === 'white';
  const directFrame = sequence?.directFrame === true;
  const description =
    run.kind === 'scene' ? (whiteBackground ? '纯白色无缝背景，无人物、无场景布置。' : shot.scenePrompt) : shot.actorPrompt;
  if (typeof description !== 'string' || !description.trim())
    throw new Error(`请先填写${run.kind === 'scene' ? '空景' : '人物'}提示词`);
  if (
    run.kind === 'actor' && !whiteBackground && !directFrame &&
    (!shot.sceneAssetId || shot.approvedSceneVersion !== shot.sceneVersion)
  ) {
    throw new Error('人物任务需要已确认的当前版本空景');
  }

  const selected = new Map();
  const add = (id, usage, expectedHash) => {
    const asset = store.getAsset(id);
    if (expectedHash && expectedHash !== asset.sha256)
      throw new Error('生成时的参考图摘要已变化');
    if (!selected.has(id)) selected.set(id, { asset, usages: [] });
    const usages = selected.get(id).usages;
    if (!usages.includes(usage)) usages.push(usage);
  };
  if (run.kind === 'actor' && !whiteBackground && !directFrame)
    add(shot.sceneAssetId, `空景底图 v${shot.sceneVersion}`);
  for (const reference of references) {
    if (!Object.hasOwn(roleLabels, reference.usageRole))
      throw new Error('参考图用途无效');
    if (whiteBackground && ['scene', 'composition', 'lighting'].includes(reference.usageRole)) continue;
    if (
      run.kind === 'scene' &&
      ['identity', 'costume'].includes(reference.usageRole)
    )
      continue;
    add(reference.id, roleLabels[reference.usageRole], reference.sha256);
  }
  for (const reference of sequence?.frameReferences || []) {
    add(reference.id, reference.usage, reference.sha256);
  }
  const frame = shot.sceneFrame > 0 ? `第${shot.sceneFrame}帧` : '未指定';
  const usedNames = new Set();
  const listed = [...selected.values()].map(({ asset, usages }) => {
    const name = uniqueUploadName(asset.name, usages, usedNames);
    return { asset: name === asset.name ? asset : { ...asset, name }, usages };
  });
  const labels = listed.map(
    ({ asset, usages }, index) =>
      `附件${index + 1}（${usages.join('、')}）：${JSON.stringify(asset.name)}`,
  );
  const stage =
    whiteBackground
      ? internalPrompt(run.kind === 'actor' ? 'image.whiteActor' : 'image.whiteScene', store.root)
      : directFrame
      ? internalPrompt('image.directFrame', store.root)
      : run.kind === 'scene'
      ? internalPrompt('image.scene', store.root)
      : internalPrompt('image.actor', store.root).replaceAll('{{sceneVersion}}', String(shot.sceneVersion));
  const purposes =
    whiteBackground ? '人物身份参考只控制身份与五官，服装参考只控制衣着；不要沿用参考图的背景。'
      : directFrame ? internalPrompt('image.directFrameReferences', store.root)
      : run.kind === 'scene'
      ? internalPrompt('image.sceneReferences', store.root)
      : internalPrompt('image.actorReferences', store.root);
  const style =
    internalPrompt('image.style', store.root);
  const consistency =
    run.kind === 'actor'
      ? internalPrompt('image.identity', store.root)
      : '';
  const performance = run.kind === 'actor' && typeof sequence?.performanceText === 'string' && sequence.performanceText.trim();
  const prompt = [
    stage,
    style,
    `画幅：${shot.aspect}。参考帧：${frame}。`,
    '本轮画面要求：',
    description,
    ...(directFrame && !whiteBackground && shot.scenePrompt?.trim() ? ['场景环境与光线（人物安排以本轮画面要求为准）：', shot.scenePrompt] : []),
    ...(consistency ? [consistency] : []),
    ...(run.kind === 'actor' && run.inputs.performancePolicy === 'understated-v1' ? [internalPrompt('image.performanceV1', store.root)] : []),
    ...(run.kind === 'actor' && run.inputs.performancePolicy === 'understated-v2' ? [internalPrompt('image.performanceV2', store.root)] : []),
    ...(sequence ? [
      `生成${sequence.slot === 'first' ? '首帧' : sequence.slot === 'last' ? '尾帧' : '中间关键帧'}。镜头参数：${sequence.motionText}`,
      ...(performance ? [
        `整段表演轨迹（只绘制本帧瞬间）：${sequence.performanceText}`,
        `本帧采用轨迹中的${sequence.slot === 'first' ? '表演开场状态' : sequence.slot === 'last' ? '表演结束状态' : '表演中间过渡状态'}，眼神、眉眼和嘴唇对应这一时刻的动作与情绪。人物身份沿用参考，表情按当前表演状态呈现，强度和节奏以轨迹为准。`,
      ] : []),
      sequence.useWhitebox === false
        ? `本帧采用镜头描述中的${sequence.slot === 'first' ? '开始' : sequence.slot === 'last' ? '结束' : '中间过渡'}状态，保留同一镜头的人物、服装、场景和道具，按要求呈现动作与构图。`
        : !['first', 'last'].includes(sequence.slot)
        ? (run.kind === 'actor'
          ? '中间关键帧与首帧是同一个人、同一套服装、同一个场景，人物、服装和道具保持一致；机位以当前帧白模为准，人物动作处在首帧和尾帧之间的自然过渡。'
          : '中间关键帧与首帧是同一个场景，空间和道具保持一致；机位以当前帧白模为准，空景任务不要出现人物。')
        : run.kind === 'actor'
        ? (sequence.slot === 'last'
          ? '尾帧与首帧是同一个人、同一套服装、同一个场景，构图和机位改到轨道终点白模，人物动作是首帧之后的自然延续。'
          : '首帧人物进入这个场景，构图和机位对应轨道起点白模。')
        : (sequence.slot === 'last'
          ? '尾帧空景与首帧是同一个空间，机位改到轨道终点，不要出现人物。'
          : '首帧空景对应轨道起点，不要出现人物。'),
      '同一镜头的各帧之间只改变机位和人物动作，时间、天气、光源方向、色调和曝光保持一致，方便后续接成视频。',
      `本轮制作编号 ${run.id}。编号仅用于归档，画面中不要出现。`,
    ] : []),
    ...(!sequence && run.inputs.requestMarker ? [`${run.inputs.requestMarker}。编号仅用于归档，画面中不要出现。`] : []),
    labels.length ? `附件顺序与用途：\n${labels.join('\n')}` : '本轮没有附件。',
    purposes,
    ...(!whiteBackground && sequence?.useWhitebox !== false ? [internalPrompt('image.whitebox', store.root)] : []),
    run.kind === 'scene'
      ? internalPrompt('image.sceneQuality', store.root)
      : internalPrompt('image.actorQuality', store.root),
    internalPrompt('image.output', store.root),
  ].join('\n\n');
  return {
    prompt,
    attachments: listed.map(({ asset }) => asset),
  };
}
