import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import sharp from 'sharp';

const formats = {
  png: { mime: 'image/png', extension: 'png' },
  jpeg: { mime: 'image/jpeg', extension: 'jpg' },
  webp: { mime: 'image/webp', extension: 'webp' },
};
const roles = new Set(['reference', 'identity', 'costume', 'scene', 'composition', 'lighting', 'scene_result', 'actor_result']);

export async function importImage(store, { name, bytes, role = 'reference', provenance = {}, projectId }) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 25 * 1024 * 1024) throw new Error('图片为空或超过 25 MB');
  if (!roles.has(role)) throw new Error('图片用途无效');
  let metadata;
  try {
    const image = sharp(bytes, { failOn: 'error', limitInputPixels: 100_000_000 });
    metadata = await image.metadata();
    if (!formats[metadata.format] || !metadata.width || !metadata.height) throw new Error('unsupported');
    await image.stats();
  } catch {
    throw new Error('无法读取图片，请选择有效的 PNG、JPEG 或 WebP');
  }
  const id = randomUUID(), format = formats[metadata.format];
  const path = join(store.assetDirectory, `${id}.${format.extension}`);
  writeFileSync(path, bytes, { flag: 'wx' });
  try {
    return store.registerAsset({ id, name: basename(name || `image.${format.extension}`), path,
      mime: format.mime, width: metadata.width, height: metadata.height, role, provenance, projectId });
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}
