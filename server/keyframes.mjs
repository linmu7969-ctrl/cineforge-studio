export function validateKeyframeCount(count = 3) {
  if (!Number.isInteger(count) || count < 3 || count > 9) throw new Error('关键帧数量须为 3–9 的整数');
  return count;
}

export function buildH3KeyframeConfig(config, frames) {
  validateKeyframeCount(frames?.length);
  if (!Array.isArray(frames) || frames.some((f, i) => !Number.isInteger(f.frame) || f.frame < 1 ||
    (i && f.frame <= frames[i - 1].frame) || typeof f.image !== 'string' || !f.image)) {
    throw new Error('关键帧须按 Blender 帧号递增并包含图片');
  }
  const next = structuredClone(config), graph = next.workflow;
  const candidates = Object.entries(graph || {}).filter(([, n]) => n.class_type === 'MiniMaxH3ImageToVideo');
  if (candidates.length !== 1) throw new Error('多关键帧需要唯一的 MiniMaxH3ImageToVideo 节点');
  const [id, node] = candidates[0], length = node.inputs.length;
  if (!Number.isInteger(length) || length < 5 || (length - 5) % 17 || !Array.isArray(node.inputs.vae)) {
    throw new Error('H3 关键帧工作流需要有效的 length（17k+5）和 VAE');
  }
  if (graph[config.imageNodeId]?.class_type !== 'LoadImage' ||
    node.inputs.first_frame?.[0] !== config.imageNodeId || node.inputs.first_frame?.[1] !== 0) {
    throw new Error('H3 首帧须连接配置的 LoadImage 节点');
  }
  const start = frames[0].frame, span = frames.at(-1).frame - start;
  next.keyframes = frames.map(f => ({ ...f, frameIdx: Math.round((f.frame - start) * (length - 1) / span) }));
  if (new Set(next.keyframes.map(f => f.frameIdx)).size !== frames.length) throw new Error('关键帧映射到 H3 后重叠，请减少数量或拉开时间');
  delete node.inputs.last_frame;
  // Remove only an unused tail loader; other branches may still use it.
  if (next.lastImageNodeId && next.lastImageNodeId !== next.imageNodeId &&
    !Object.values(graph).some(n => Object.values(n.inputs).some(v => Array.isArray(v) && v[0] === next.lastImageNodeId))) {
    delete graph[next.lastImageNodeId];
  }
  next.lastImageNodeId = '';
  const consumers = Object.values(graph).flatMap(n => Object.entries(n.inputs)
    .filter(([, v]) => Array.isArray(v) && v[0] === id && v[1] === 0).map(([key]) => [n, key]));
  if (!consumers.length) throw new Error('H3 条件输出没有连接到采样工作流');
  next.keyframeImageNodeIds = [next.imageNodeId];
  graph[next.imageNodeId].inputs[next.imageInput] = frames[0].image;
  let previous = [id, 0], serial = Math.max(0, ...Object.keys(config.workflow).map(Number).filter(Number.isFinite)) + 1;
  const allocate = () => { while (graph[String(serial)]) serial++; return String(serial++); };
  for (const frame of next.keyframes.slice(1)) {
    const imageId = allocate(), guideId = allocate();
    graph[imageId] = { class_type: 'LoadImage', inputs: { image: frame.image } };
    graph[guideId] = { class_type: 'MiniMaxH3AddGuide', inputs: {
      positive: previous, latent: [id, 1], frame_idx: frame.frameIdx, vae: [...node.inputs.vae], image: [imageId, 0],
    } };
    next.keyframeImageNodeIds.push(imageId);
    previous = [guideId, 0];
  }
  for (const [consumer, key] of consumers) consumer.inputs[key] = [...previous];
  return next;
}
