import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { HttpError } from './errors';
import { persistMedia } from './media';
import { idSchema } from './schema';
import type { Store } from './store';
import type { Asset } from '../shared/types';

const exec = promisify(execFile);
const seconds = z.number().finite().min(0).max(86400);
const clipSchema = z.object({ assetId: idSchema, start: seconds, end: seconds.nullable() });
const exportSchema = z.object({
  clips: z.array(clipSchema).min(1).max(24),
  fileName: z.string().trim().max(160).optional(),
});
const editSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('frame'), assetId: idSchema, at: seconds }),
  z.object({ operation: z.literal('extract-audio'), assetId: idSchema }),
  z.object({ operation: z.literal('mute-video'), assetId: idSchema }),
  z.object({ operation: z.literal('upscale'), assetId: idSchema }),
  z.object({ operation: z.literal('rotate'), assetId: idSchema, angle: z.union([z.literal(90), z.literal(180), z.literal(270)]) }),
  z.object({ operation: z.literal('crop'), assetId: idSchema, x: z.number().int().nonnegative(), y: z.number().int().nonnegative(),
    width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192) }),
  z.object({ operation: z.literal('audio-trim'), assetId: idSchema, start: seconds, end: seconds }),
  z.object({ operation: z.literal('audio-speed'), assetId: idSchema, rate: z.number().min(0.5).max(2) }),
  z.object({ operation: z.literal('video-trim'), assetId: idSchema, start: seconds, end: seconds.nullable() }),
  z.object({ operation: z.literal('video-speed'), assetId: idSchema, rate: z.number().min(0.5).max(2) }),
]);

type Probe = {
  format: { duration?: string };
  streams: { codec_type: string; width?: number; height?: number; duration?: string; side_data_list?: { rotation?: number }[] }[];
};

async function run(binary: 'ffmpeg' | 'ffprobe', args: string[], signal: AbortSignal) {
  try {
    return (await exec(binary, args, { windowsHide: true, timeout: 120000, maxBuffer: 256 * 1024, signal })).stdout;
  } catch (error) {
    const details = error as { code?: string; killed?: boolean };
    if (details.code === 'ENOENT') throw new HttpError(503, `系统找不到 ${binary}`);
    if (signal.aborted || details.killed) throw new HttpError(504, '处理素材超时，请缩短片段后重试');
    throw new HttpError(422, '无法处理素材，请检查文件的编码、时长和编辑范围');
  }
}

async function probe(source: string, signal: AbortSignal): Promise<Probe> {
  return JSON.parse(await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', source], signal));
}

async function saveOutput(store: Store, projectId: string, output: string, name: string, kind: Asset['kind']) {
  if ((await stat(output)).size > 100 * 1024 * 1024) throw new HttpError(413, '输出超过 100 MB，请缩短时长');
  return persistMedia(store, projectId, name, await readFile(output), kind);
}

export async function exportVideo(store: Store, projectId: string, input: unknown) {
  const { clips, fileName } = exportSchema.parse(input);
  const signal = AbortSignal.timeout(275000);
  let total = 0;
  const media = [];
  for (const clip of clips) {
    const asset = store.asset(clip.assetId, projectId);
    if (asset.kind !== 'video') throw new HttpError(400, '时间线片段必须使用视频素材');
    const source = join(store.mediaDir, asset.filename);
    const details = await probe(source, signal);
    const video = details.streams.find(stream => stream.codec_type === 'video');
    const duration = Number(video?.duration ?? details.format.duration);
    const end = clip.end ?? duration;
    const length = end - clip.start;
    if (!video?.width || !video.height || !Number.isFinite(duration) || length < 0.1 || end > duration + 0.12) {
      throw new HttpError(400, `片段范围无效：${asset.name}`);
    }
    total += length;
    if (total > 300) throw new HttpError(400, '一次导出最多 5 分钟');
    const rotated = Math.abs(video.side_data_list?.[0]?.rotation ?? 0) % 180 === 90;
    media.push({ source, length, start: clip.start, hasAudio: details.streams.some(stream => stream.codec_type === 'audio'),
      width: rotated ? video.height : video.width, height: rotated ? video.width : video.height });
  }
  const first = media[0];
  const scale = Math.min(1, 1920 / Math.max(first.width, first.height));
  const width = Math.max(2, Math.floor(first.width * scale / 2) * 2);
  const height = Math.max(2, Math.floor(first.height * scale / 2) * 2);
  const temporary = await mkdtemp(join(store.dataDir, 'export-'));
  try {
    const names: string[] = [];
    for (const [index, clip] of media.entries()) {
      const file = `part-${index}.mp4`;
      await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-threads', '2', '-ss', String(clip.start), '-i', clip.source,
        ...(clip.hasAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000']),
        '-t', String(clip.length), '-map', '0:v:0', '-map', clip.hasAudio ? '0:a:0' : '1:a:0',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`,
        '-af', 'apad', '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '21', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', join(temporary, file),
      ], signal);
      names.push(`file '${file}'`);
    }
    const manifest = join(temporary, 'clips.txt');
    const output = join(temporary, 'timeline.mp4');
    await writeFile(manifest, names.join('\n'));
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-safe', '1', '-i', manifest, '-c', 'copy', '-movflags', '+faststart', output], signal);
    const name = fileName ? `${fileName.replace(/\.mp4$/i, '')}.mp4` : '剪辑成片.mp4';
    return await saveOutput(store, projectId, output, name, 'video');
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

export async function editMedia(store: Store, projectId: string, input: unknown) {
  const edit = editSchema.parse(input);
  if (edit.operation === 'video-trim') {
    return exportVideo(store, projectId, { clips: [{ assetId: edit.assetId, start: edit.start, end: edit.end }], fileName: '截取片段' });
  }
  const asset = store.asset(edit.assetId, projectId);
  const signal = AbortSignal.timeout(25000);
  const source = join(store.mediaDir, asset.filename);
  let prefix: string;
  let kind: Asset['kind'];
  let options: string[];
  switch (edit.operation) {
    case 'frame':
      if (asset.kind !== 'video') throw new HttpError(400, '截图需要视频素材');
      prefix = '截图';
      kind = 'image';
      options = ['-ss', String(edit.at), '-i', source, '-frames:v', '1'];
      break;
    case 'extract-audio':
      if (asset.kind !== 'video') throw new HttpError(400, '分离音频需要视频素材');
      prefix = '音频';
      kind = 'audio';
      options = ['-i', source, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame'];
      break;
    case 'mute-video':
      if (asset.kind !== 'video') throw new HttpError(400, '分离视频需要视频素材');
      prefix = '无声';
      kind = 'video';
      options = ['-i', source, '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
      break;
    case 'rotate':
    case 'crop':
    case 'upscale': {
      if (asset.kind !== 'image' && asset.kind !== 'video') throw new HttpError(400, '该操作需要图片或视频素材');
      const { streams } = await probe(source, signal);
      const stream = streams.find(item => item.codec_type === 'video');
      if (!stream?.width || !stream.height) throw new HttpError(422, '无法读取素材尺寸');
      if (edit.operation === 'crop' && (edit.x + edit.width > stream.width || edit.y + edit.height > stream.height)) {
        throw new HttpError(400, '裁剪范围超过素材尺寸');
      }
      prefix = edit.operation === 'crop' ? '裁剪' : '旋转';
      kind = asset.kind;
      const filter = edit.operation === 'crop' ? `crop=${edit.width}:${edit.height}:${edit.x}:${edit.y}:exact=1`
        : edit.operation === 'upscale' ? 'scale=min(2*iw\\,4096):min(2*ih\\,4096):force_original_aspect_ratio=decrease:flags=lanczos'
        : { 90: 'transpose=clock', 180: 'hflip,vflip', 270: 'transpose=cclock' }[edit.angle];
      if (edit.operation === 'upscale') prefix = '放大';
      options = ['-i', source, '-vf', kind === 'video' ? `${filter},pad=ceil(iw/2)*2:ceil(ih/2)*2` : filter,
        ...(kind === 'video' ? ['-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'] : ['-frames:v', '1'])];
      break;
    }
    case 'video-speed': {
      if (asset.kind !== 'video') throw new HttpError(400, '变速需要视频素材');
      const { streams } = await probe(source, signal);
      prefix = '变速';
      kind = 'video';
      options = ['-i', source, '-vf', `setpts=PTS/${edit.rate}`,
        ...(streams.some(stream => stream.codec_type === 'audio') ? ['-af', `atempo=${edit.rate}`] : []),
        '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'];
      break;
    }
    case 'audio-trim':
    case 'audio-speed':
      if (asset.kind !== 'audio') throw new HttpError(400, '该操作需要音频素材');
      if (edit.operation === 'audio-trim' && edit.end <= edit.start) throw new HttpError(400, '结束时间须晚于起点');
      prefix = edit.operation === 'audio-trim' ? '截取' : '变速';
      kind = 'audio';
      options = ['-i', source, ...(edit.operation === 'audio-trim' ? ['-ss', String(edit.start), '-t', String(edit.end - edit.start)] : ['-af', `atempo=${edit.rate}`]), '-c:a', 'libmp3lame'];
      break;
  }
  const temporary = await mkdtemp(join(store.dataDir, 'edit-'));
  try {
    const extension = { image: '.png', audio: '.mp3', video: '.mp4' }[kind];
    const output = join(temporary, `result${extension}`);
    await run('ffmpeg', ['-nostdin', '-v', 'error', ...options, output], signal);
    return await saveOutput(store, projectId, output, `${prefix}-${asset.name.replace(/\.[^.]+$/, '').slice(0, 150)}${extension}`, kind);
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}
