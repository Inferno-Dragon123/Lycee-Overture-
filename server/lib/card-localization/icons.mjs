import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export async function loadIconPack(mappingFile) {
  const mapping = JSON.parse((await readFile(mappingFile, 'utf8')).replace(/^\uFEFF/, ''));
  if (mapping.version !== 1 || !mapping.items) throw new Error('需要第 1 版图标映射。');

  const root = dirname(resolve(mappingFile));
  const cache = new Map();
  return {
    items: mapping.items,
    aliases: mapping.source_spellings ?? {},
    async getIcon(label) {
      const item = mapping.items[label];
      if (!item || !Object.hasOwn(mapping.items, label)) throw new Error(`没有配置图标 ${label}`);
      if (!cache.has(label)) {
        const file = resolve(root, item.png);
        const pathFromRoot = relative(root, file);
        if (isAbsolute(pathFromRoot) || /^\.\.(?:[/\\]|$)/u.test(pathFromRoot)) {
          throw new Error(`图标路径超出素材目录 ${label}`);
        }
        const [width, height] = item.png_size ?? [];
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
          throw new Error(`图标尺寸无效 ${label}`);
        }
        const image = await readFile(file);
        cache.set(label, { width, height, image });
      }
      return cache.get(label);
    },
  };
}

export { splitIconTags } from '../../../shared/card-localization/icon-tags.mjs';
