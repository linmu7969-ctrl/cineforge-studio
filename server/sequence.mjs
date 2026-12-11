import { setTimeout as delay } from 'node:timers/promises';
import { sequenceCodex } from './sequence-codex.mjs';
import { validateKeyframeCount } from './keyframes.mjs';
import { buildSequenceVideoPrompt } from './prompts.mjs';

function frameSlots(sequence) {
  if (sequence.videoMode === 'keyframes') return sequence.bundle.frames.map(frame => frame.slot);
  return sequence.videoMode === 'first' ? ['first'] : ['first', 'last'];
}

function nextImage(sequence) {
  const kind = sequence.generateScene !== false && !sequence.sceneApproved ? 'scene' : !sequence.actorApproved ? 'actor' : null;
  if (!kind) return null;
  const slot = frameSlots(sequence).find((value) => !sequence[kind][value] || !sequence.review[kind + ':' + value]);
  return { kind, slot };
}

export class ShotSequence {
  constructor({ store, sceneBridge, executor, videoBridge, codex = sequenceCodex }) {
    Object.assign(this, { store, sceneBridge, executor, videoBridge, codex });
    this.preparing = new Map();
    this.active = new Map();
    this.closed = false;
  }

  view(shotId) {
    const sequence = this.store.getSequence(shotId);
    if (!sequence || sequence.stale) {
      return this.preparing.has(shotId) ? { stage: 'preparing' } : sequence && { ...sequence, videoMode: sequence.videoMode || 'endpoints', stage: 'stale' };
    }
    const job = this.videoBridge.listJobs(shotId).find((item) => item.id === sequence.videoJobId || item.sequenceId === sequence.id);
    const pending = this.store.listRuns(shotId).find((run) =>
      run.inputs.sequence?.id === sequence.id && ['running', 'needs_review'].includes(run.status));
    const image = nextImage(sequence);
    let stage = image ? (image.slot ? image.kind : 'await_' + image.kind)
      : sequence.videoApproved ? 'completed' : job?.status === 'completed' && sequence.videoJobId ? 'await_video' : 'video';
    if (pending) stage = pending.status;
    else if (sequence.referencesApproved !== true) stage = 'await_references';
    return {
      ...sequence, videoMode: sequence.videoMode || 'endpoints',
      stage, job, image, working: this.active.has(shotId),
      run: pending && {
        id: pending.id, kind: pending.kind, slot: pending.inputs.sequence.slot, status: pending.status,
        detail: pending.detail, previewAssetId: pending.previewAssetId, hasConversation: Boolean(pending.chatUrl),
      },
    };
  }

  async begin(shotId, { description, keyframeCount = 3, useWhitebox = false, generateScene = false }) {
    const existing = this.store.getSequence(shotId);
    if (existing && !existing.stale) return this.view(shotId);
    if (typeof description !== 'string' || !description.trim() || description.length > 1600) throw new Error('请填写一句镜头描述');
    if (!this.preparing.has(shotId)) {
      const controller = new AbortController();
      const task = { controller };
      task.promise = this.prepare(shotId, description.trim(), { keyframeCount, useWhitebox, generateScene, signal: controller.signal })
        .finally(() => { if (this.preparing.get(shotId) === task) this.preparing.delete(shotId); });
      this.preparing.set(shotId, task);
    }
    await this.preparing.get(shotId).promise;
    return this.view(shotId);
  }

  async prepare(shotId, description, { keyframeCount = 3, useWhitebox = false, generateScene = false, signal } = {}) {
    const shot = this.store.getShot(shotId);
    if (typeof useWhitebox !== 'boolean' || typeof generateScene !== 'boolean') throw new Error('参考选项无效');
    const count = shot.videoMode === 'keyframes' ? validateKeyframeCount(keyframeCount) : 3;
    const actor = shot.actorPrompt.trim();
    const plan = { scenePrompt: shot.scenePrompt,
      actorPrompt: actor && !description.includes(actor) ? actor + '\n\n' + description : description,
      motionPrompt: description };
    let bundle = { whiteboxRevision: null, motionText: '未使用白膜参考，按镜头描述呈现构图和动作变化。',
      frames: Array.from({ length: count }, (_, i) => ({ slot: i === 0 ? 'first' : i === count - 1 ? 'last' : count === 3 ? 'middle' : 'key' + i, frame: i + 1 })) };
    if (useWhitebox) {
      const box = this.store.getWhitebox(shotId);
      if (!box) throw new Error('请先在白膜机位里完成并保存建模与机位，再预览参考');
      bundle = await this.sceneBridge.captureSequence(shotId, { expectedRevision: box.revision, allowNoMotion: false, keyframeCount: count });
      signal?.throwIfAborted();
      if (!bundle) throw new Error('请先保存白膜机位或相机轨道');
    }
    return this.store.createSequence(shotId, { expectedVersion: shot.sceneVersion, description, plan, bundle, useWhitebox, generateScene });
  }

  approve(shotId, { sequenceId, kind, firstAssetId, lastAssetId, frameAssetIds, videoJobId, ...references }) {
    const value = this.view(shotId);
    if (!value || value.id !== sequenceId || value.stage !== 'await_' + kind) throw new Error('确认步骤已变化，请重新预览');
    if (kind === 'references') this.store.approveSequenceReferences(shotId, sequenceId, references);
    else this.store.approveSequence(shotId, sequenceId, { kind, firstAssetId, lastAssetId, frameAssetIds, videoJobId });
    if (kind !== 'actor') void this.advance(shotId);
    return this.view(shotId);
  }

  async resume(shotId, { sequenceId }) {
    const value = this.view(shotId);
    if (!value || value.id !== sequenceId || value.stale) throw new Error('首尾帧制作版本已变化，请重新准备');
    if (value.stage === 'await_references') throw new Error('请先预览并确认本次参考，尚未允许上传生成');
    if (value.stage === 'video') {
      if (value.useWhitebox !== true) throw new Error('成图已就绪；没有采用白膜参考时，请到视频接口或 Wan3.0 选择图片制作视频');
      this.store.updateSequenceProgress(shotId, sequenceId, { videoRequested: true });
    }
    if (value.stage === 'needs_review') {
      if (!value.run.hasConversation) throw new Error('先在原对话核对是否提交，再继续本镜头');
      await this.executor.recoverRun(value.run.id);
    }
    this.store.updateSequenceProgress(shotId, sequenceId, { error: null });
    void this.advance(shotId);
    return this.view(shotId);
  }

  advance(shotId) {
    if (this.active.has(shotId)) return this.active.get(shotId).promise;
    const sequence = this.store.getSequence(shotId);
    if (!sequence || sequence.stale || this.closed) return Promise.resolve();
    const controller = new AbortController();
    const task = { controller };
    task.promise = this.process(shotId, sequence.id, controller.signal).catch((error) => {
      if (this.closed || controller.signal.aborted) return;
      const latest = this.store.getSequence(shotId);
      if (latest?.id === sequence.id && !latest.stale) {
        this.store.updateSequenceProgress(shotId, sequence.id, { error: error.message });
      }
    }).finally(() => { if (this.active.get(shotId) === task) this.active.delete(shotId); });
    this.active.set(shotId, task);
    return task.promise;
  }

  cancel(shotId) {
    const stopped = this.preparing.has(shotId) || this.active.has(shotId);
    for (const tasks of [this.preparing, this.active]) {
      tasks.get(shotId)?.controller.abort(new Error('已取消待完成任务'));
      tasks.delete(shotId);
    }
    return this.store.cancelSequence(shotId) || stopped;
  }

  async process(shotId, id, signal) {
    while (!this.closed && !signal.aborted) {
      const value = this.view(shotId);
      if (!value || value.id !== id || value.stale || value.error || value.referencesApproved !== true) return;
      const isExecutorRunning = (runId) => Boolean(this.executor.hasActiveRun ? this.executor.hasActiveRun(runId) : this.executor.active?.runId === runId);
      if (value.stage === 'running' || (value.stage === 'needs_review' && isExecutorRunning(value.run.id))) {
        await delay(1000);
        continue;
      }
      if (['scene', 'actor'].includes(value.stage)) {
        const { kind, slot } = value.image;
        const assetId = value[kind][slot];
        if (assetId) {
          const frame = value.bundle.frames.find((item) => item.slot === slot);
          const identity = value.references.find((ref) => ref.usageRole === 'identity');
          const ids = [assetId, frame.cameraAssetId];
          if (kind === 'actor') ids.push(value.scene[slot], slot !== 'first' ? value.actor.first : identity?.id);
          if (kind === 'scene' && slot !== 'first') ids.push(value.scene.first);
          const images = ids.filter(Boolean).map((id) => this.store.getAsset(id).path);
          const result = value.generateScene === false ? { retry: false, reason: '已生成，等待用户审核成图' }
            : await this.codex.review({ kind, prompt: value.plan[kind === 'scene' ? 'scenePrompt' : 'actorPrompt'], images }, this.store.root);
          if (this.closed || signal.aborted) return;
          this.store.reviewSequenceFrame(shotId, id, { kind, slot, assetId, ...result });
          continue;
        }
        const unresolved = this.store.listRuns().filter((run) => ['running', 'needs_review'].includes(run.status));
        const sameShot = unresolved.find((run) => run.shotId === shotId);
        if (sameShot?.status === 'needs_review') throw new Error('本镜头有待核对的 GPT 任务，处理后继续首尾帧');
        if (sameShot) {
          await delay(1000);
          continue;
        }
        const maxConcurrent = this.store.getMaxConcurrentRuns ? this.store.getMaxConcurrentRuns() : 1;
        const full = unresolved.length >= maxConcurrent || (this.executor.isFull ? this.executor.isFull() : Boolean(this.executor.active));
        if (full) {
          if (unresolved.length >= maxConcurrent && unresolved.every((run) => run.status === 'needs_review')) {
            throw new Error('并发名额已被待核对的 GPT 任务占满，处理后继续首尾帧');
          }
          await delay(1000);
          continue;
        }
        const run = await this.executor.startRun(shotId, kind, { sequenceId: id, slot, signal });
        while (!this.closed && !signal.aborted && (this.store.getRun(run.id).status === 'running' || isExecutorRunning(run.id))) await delay(1000);
        if (this.closed || signal.aborted) return;
        const settled = this.store.getRun(run.id);
        if (settled.status === 'needs_review') return;
        if (settled.status !== 'completed') throw new Error(settled.detail || 'GPT 任务未完成，请核对状态后继续');
        continue;
      }
      if (value.stage !== 'video' || value.videoRequested !== true) return;
      let job = value.job;
      if (!job || job.retryable) {
        const status = await this.videoBridge.status();
        if (this.closed || signal.aborted) return;
        if (!status.ready) throw new Error(status.detail || '请先连接 ComfyUI');
        const prompt = job ? job.inputs.prompt : buildSequenceVideoPrompt(value, this.store.root);
        const common = { prompt, sceneVersion: value.sceneVersion, whiteboxRevision: value.whiteboxRevision, sequenceId: id };
        job = value.videoMode === 'keyframes'
          ? await this.videoBridge.submitKeyframes(shotId, { ...common,
            frames: value.bundle.frames.map(({ slot, frame }) => ({ frame, assetId: value.actor[slot] })) })
          : value.videoMode === 'first'
          ? await this.videoBridge.submitStill(shotId, { ...common, assetId: value.actor.first })
          : await this.videoBridge.submitPair(shotId, { ...common, firstAssetId: value.actor.first, lastAssetId: value.actor.last });
      }
      if (this.closed || signal.aborted) return;
      if (!value.videoJobId) this.store.updateSequenceProgress(shotId, id, { videoJobId: job.id });
      if (job.status === 'completed') continue;
      if (job.status === 'failed' || (!job.promptId && job.status !== 'needs_review')) {
        throw new Error(job.detail || '视频任务待核对，请查看 ComfyUI 原队列');
      }
      const polled = await this.videoBridge.poll(job.id);
      if (this.closed || signal.aborted) return;
      if (['failed', 'needs_review'].includes(polled.status)) throw new Error(polled.detail || '视频任务待核对');
      if (polled.status !== 'completed') await delay(4000);
    }
  }

  restore() {
    for (const sequence of this.store.listSequences()) {
      if (!sequence.stale && sequence.referencesApproved === true && !sequence.videoApproved && !sequence.error) void this.advance(sequence.shotId);
    }
  }

  close() { this.closed = true; }
}

