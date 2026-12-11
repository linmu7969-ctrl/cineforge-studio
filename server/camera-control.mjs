export function h3ControlTiming({ startFrame, endFrame, fps }) {
  if (![startFrame, endFrame, fps].every(Number.isFinite) || startFrame < 1 || endFrame <= startFrame || fps <= 0)
    throw new Error('Blender 运镜时间参数无效');
  const durationSeconds = (endFrame - startFrame) / fps;
  if (durationSeconds > 15) throw new Error('H3 深度运镜请分成15秒以内的镜头');
  const activeFrames = Math.ceil(durationSeconds * 24 - 1e-7) + 1;
  const frameCount = Math.max(5, Math.ceil((activeFrames - 5) / 17) * 17 + 5);
  return { startFrame, endFrame, sourceFps: fps, fps: 24, activeFrames, frameCount, paddingFrames: frameCount - activeFrames, durationSeconds };
}

export function findDepthControl(graph) {
  const controls = Object.entries(graph || {}).filter(([, n]) => n.class_type === 'MiniMaxH3FunControlNetApply' && n._meta?.tunsengCameraControl === 'depth-v1');
  if (!controls.length) return null;
  if (controls.length !== 1) throw new Error('Blender 深度运镜需要唯一的 H3 控制节点');
  const [id, patch] = controls[0];
  const components = graph[patch.inputs.control_video?.[0]];
  const videoNodeId = components?.inputs.video?.[0];
  const loader = graph[videoNodeId];
  const modelPatch = graph[patch.inputs.model_patch?.[0]];
  const guide = Object.values(graph).find(n => n.class_type === 'BasicGuider');
  const scheduler = Object.values(graph).find(n => n.class_type === 'BasicScheduler');
  if (!(patch.inputs.strength > 0) || components?.class_type !== 'GetVideoComponents' ||
    patch.inputs.control_video?.[1] !== 0 || loader?.class_type !== 'LoadVideo' ||
    modelPatch?.class_type !== 'ModelPatchLoader' || !modelPatch.inputs.name ||
    guide?.inputs.model?.[0] !== id || scheduler?.inputs.model?.[0] !== id)
    throw new Error('Blender 深度控制链未接通：需要 LoadVideo → GetVideoComponents → H3控制节点 → 采样模型');
  const h3 = Object.values(graph).filter(n => n.class_type === 'MiniMaxH3ImageToVideo');
  if (h3.length !== 1) throw new Error('深度运镜需要唯一的 H3 图生视频节点');
  return { videoNodeId, modelPatch: modelPatch.inputs.name, width: h3[0].inputs.width, height: h3[0].inputs.height };
}

export function applyDepthTiming(config, timing) {
  for (const node of Object.values(config.workflow)) {
    if (node.class_type === 'MiniMaxH3ImageToVideo') node.inputs.length = timing.frameCount;
    if (node.class_type === 'CreateVideo') node.inputs.fps = timing.fps;
  }
  if (config.keyframes) {
    config.keyframes = config.keyframes.map(f => ({ ...f, frameIdx: Math.round((f.frame - timing.startFrame) * timing.fps / timing.sourceFps) }));
    if (new Set(config.keyframes.map(f => f.frameIdx)).size !== config.keyframes.length ||
      config.keyframes.some(f => f.frameIdx < 0 || f.frameIdx >= timing.frameCount)) throw new Error('关键帧与原轨道时间不匹配');
    for (const [index, frame] of config.keyframes.entries()) {
      if (!index) continue;
      const imageId = config.keyframeImageNodeIds[index];
      const guide = Object.values(config.workflow).find(n => n.class_type === 'MiniMaxH3AddGuide' && n.inputs.image?.[0] === imageId);
      if (!guide) throw new Error('深度运镜的关键帧控制节点缺失');
      guide.inputs.frame_idx = frame.frameIdx;
    }
  }
}
