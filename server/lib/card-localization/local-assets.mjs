import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

export const assetSha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function openLocalAsset(root, file) {
  if (typeof file !== 'string' || !file || isAbsolute(file)) {
    throw new Error('素材路径必须相对于清单目录。');
  }
  const target = await realpath(resolve(root, file));
  const offset = relative(root, target);
  if (!offset || isAbsolute(offset) || /^\.\.(?:[/\\]|$)/u.test(offset)) {
    throw new Error('素材路径超出清单目录。');
  }
  return target;
}

export async function readLocalImage(root, file) {
  const bytes = await readFile(await openLocalAsset(root, file));
  return { bytes, sha256: assetSha256(bytes) };
}
