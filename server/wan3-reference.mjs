import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { resolveBlenderExecutable } from './blender.mjs';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const hashFile = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export function referenceTiming({ startFrame, endFrame, fps }, aspect) {
  const duration = (endFrame - startFrame) / fps;
  if (!Number.isFinite(duration) || fps <= 0 || startFrame < 1 || duration < 1 || duration > 15) throw new Error('Wan3.0 运镜参考须保留原速，时长为 1–15 秒，请调整或拆分镜头');
  const [x, y] = String(aspect).split(':').map(Number);
  if (!(x > 0 && y > 0) || Math.max(x / y, y / x) > 8) throw new Error('镜头画幅无效');
  const scale = Math.max(640 / Math.max(x, y), 240 / Math.min(x, y));
  const frameCount = Math.ceil(duration * 24 - 1e-8);
  return { width: Math.round(x * scale / 2) * 2, height: Math.round(y * scale / 2) * 2, fps: 24, frameCount, durationSeconds: frameCount / 24 };
}

export async function captureWan3Reference({ store, shotId, whiteboxRevision, durationSeconds, output, runFile = run }) {
  const box = store.getWhitebox(shotId);
  if (!box?.blendPath || box.revision !== whiteboxRevision) throw new Error('白膜不存在或版本已变化，请刷新');
  if (dirname(resolve(output)) !== resolve(store.root, 'wan3', 'reference')) throw new Error('Wan3.0 参考输出目录无效');
  mkdirSync(output, { recursive: true });
  const blendHash = hashFile(box.blendPath), aspect = store.getShot(shotId).aspect;
  const payload = { shotId, blendPath: box.blendPath, expectedSignature: box.signature, cameraPath: box.cameraPath,
    aspect, output, durationSeconds, whiteboxScript: resolve(here, '../blender/whitebox.py') };
  const { stdout } = await runFile(resolveBlenderExecutable(), [
    '--background', '--factory-startup', '--disable-autoexec', '--threads', '2', '--python-exit-code', '1',
    '--python', resolve(here, '../blender/wan3_reference.py'), '--', JSON.stringify(payload),
  ], { windowsHide: true, timeout: 900_000, maxBuffer: 16 * 1024 * 1024 }).catch(error => {
    throw new Error(`Wan3.0 白膜导出失败：${String(error.stderr || error.stdout || error.message).slice(-1200)}`);
  });
  const line = stdout.split(/\r?\n/).findLast(value => value.startsWith('TUNSENG_WAN3_JSON='));
  if (!line) throw new Error('Blender 未返回 Wan3.0 参考片信息');
  const captured = JSON.parse(line.slice('TUNSENG_WAN3_JSON='.length)), timing = referenceTiming(captured.motion, aspect);
  const assertSource = () => {
    const current = store.getWhitebox(shotId);
    if (current?.revision !== box.revision || current.signature !== box.signature || hashFile(box.blendPath) !== blendHash) throw new Error('导出期间白膜版本或文件已变化，请重新确认');
  };
  assertSource();
  for (const key of ['width', 'height', 'fps', 'frameCount', 'durationSeconds']) if (captured[key] !== timing[key]) throw new Error('Blender 参考片与原相机时间轴不匹配');
  if (captured.poses?.length !== timing.frameCount) throw new Error('相机清单帧数不匹配');
  const samples = await Promise.all([0, Math.floor(timing.frameCount / 2), timing.frameCount - 1].map(index =>
    sharp(join(output, `rgb-${String(index).padStart(5, '0')}.png`)).stats()));
  if (samples.every(sample => sample.channels.every(channel => channel.max < 8))) throw new Error('白模参考片几乎全黑，已停止，尚未提交百炼；请检查机位与参考渲染照明');
  const path = join(output, 'reference.mp4');
  await runFile('ffmpeg', ['-v', 'error', '-y', '-framerate', '24', '-i', join(output, 'rgb-%05d.png'), '-frames:v', String(timing.frameCount),
    '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path], { windowsHide: true, timeout: 120_000 });
  const { stdout: probe } = await runFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_frames,r_frame_rate', '-of', 'json', path], { windowsHide: true });
  const stream = JSON.parse(probe).streams?.[0];
  if (stream?.width !== timing.width || stream.height !== timing.height || Number(stream.nb_frames) !== timing.frameCount || stream.r_frame_rate !== '24/1') throw new Error('实际参考视频尺寸、帧率或时长不匹配');
  assertSource();
  const manifestPath = join(output, 'camera-poses.json');
  return { path, manifestPath, ...timing, bytes: statSync(path).size, sha256: hashFile(path), manifestSha256: hashFile(manifestPath), whiteboxRevision: box.revision, blendHash };
}
