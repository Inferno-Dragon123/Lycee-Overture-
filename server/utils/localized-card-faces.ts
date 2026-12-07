import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createError } from 'h3';
import type { Card } from '../../shared/domain/catalog';
import { baseCardFaceCode, cardFaceCodePattern, localizedCardFaceUrl, type LocalizedCardFaces } from '../../shared/domain/card-faces';
import { loadIconPack } from '../lib/card-localization/icons.mjs';
import { assetSha256, openLocalAsset, readLocalImage } from '../lib/card-localization/local-assets.mjs';
import { createCardRenderer } from '../lib/card-localization/render.mjs';
import type { CardEffectBounds, CardEffectTemplate } from '../lib/card-localization/types';
import { createLocalizedArtworkLoader, loadCardArtwork } from './card-artwork';
import { localizedRenditionBlocks } from './localized-card-effects';

type ImageFile = { file: string; sha256: string };
type Asset = {
  image: ImageFile;
  cleanUnderlay?: ImageFile;
  type: 'character' | 'event' | 'item' | 'field';
  template: CardEffectTemplate;
  bounds?: CardEffectBounds;
};
type Manifest = { version: 1; font: string; iconMapping?: string; catalogArtwork?: boolean; cards: Record<string, Asset> };
type FaceRequest = { sourceCode: string; version: string; settings: Omit<Asset, 'image'>;
  image: ImageFile | Buffer; geometryImage?: ImageFile | Buffer; blocks: ReturnType<typeof localizedRenditionBlocks> };
type Catalog = ReadonlyMap<string, Card>;

const renderRevision = 9;
const idleCacheMs = 30 * 60 * 1000;
const artworkConcurrency = 8;
const maxCachedPngBytes = 96 * 1024 * 1024;
const digestPattern = /^[a-f0-9]{64}$/u;
const types = new Set(['character', 'event', 'item', 'field']);
const catalogTypes = new Map<string, Asset['type']>([
  ['キャラクター', 'character'], ['イベント', 'event'], ['アイテム', 'item'], ['エリア', 'field'],
]);

export const localizedFaceNotFound = () => createError({ statusCode: 404, message: '该版本的汉化卡图暂不可用。' });

async function readImage(root: string, asset: ImageFile) {
  const { bytes, sha256 } = await readLocalImage(root, asset.file);
  if (sha256 !== asset.sha256) throw new Error('Localization asset hash mismatch');
  return bytes;
}

function createCardImageQueue(concurrency: number) {
  const waiting: (() => void)[] = [];
  let active = 0;
  return async function enqueue<T>(job: () => Promise<T>) {
    if (active < concurrency) active++;
    else {
      if (waiting.length >= 64) throw createError({ statusCode: 503, message: '卡图正在生成，请稍后重试。' });
      await new Promise<void>(resume => waiting.push(resume));
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export async function createLocalizedCardFaces(manifestFile: string, loadArtwork = loadCardArtwork) {
  const manifestPath = await realpath(manifestFile);
  const root = dirname(manifestPath);
  const manifest = JSON.parse((await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/u, '')) as Manifest;
  if (manifest.version !== 1 || !manifest.cards || !manifest.font) throw new Error('Invalid localization manifest');
  const assets = new Map(Object.entries(manifest.cards));
  for (const [code, asset] of assets) {
    if (code.length > 24 || !cardFaceCodePattern.test(code) || !types.has(asset.type) || !asset.template
      || !asset.image?.file || !digestPattern.test(asset.image.sha256)
      || (asset.cleanUnderlay && (!asset.cleanUnderlay.file || !digestPattern.test(asset.cleanUnderlay.sha256)))) {
      throw new Error(`Invalid localization entry: ${code}`);
    }
  }

  const fontFile = await openLocalAsset(root, manifest.font);
  const mappingFile = manifest.iconMapping ? await openLocalAsset(root, manifest.iconMapping) : undefined;
  const iconPack = mappingFile ? await loadIconPack(mappingFile) : undefined;
  const revisionHash = createHash('sha256').update(String(renderRevision)).update(await readFile(fontFile));
  if (mappingFile && iconPack) {
    revisionHash.update(await readFile(mappingFile));
    for (const label of Object.keys(iconPack.items).sort()) revisionHash.update((await iconPack.getIcon(label)).image);
  }
  const revision = revisionHash.digest('hex');
  const render = await createCardRenderer({ fontFile, iconPack });
  const enqueueArtwork = createCardImageQueue(artworkConcurrency);
  const enqueueRender = createCardImageQueue(2);
  const pending = new Map<string, Promise<Buffer | null>>();
  const pendingArtwork = new Map<string, Promise<{ body: Buffer; sha256: string } | null>>();
  const cache = new Map<string, { png: Buffer | null; expires: number }>();
  let cachedBytes = 0;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  function loadCatalogArtwork(source: string) {
    const inFlight = pendingArtwork.get(source);
    if (inFlight) return inFlight;
    const task = enqueueArtwork(async () => {
      const original = await loadArtwork(source).catch(() => null);
      return original && { body: original.body, sha256: assetSha256(original.body) };
    }).finally(() => pendingArtwork.delete(source));
    pendingArtwork.set(source, task);
    return task;
  }

  async function originalImage(card: Card) {
    const asset = assets.get(card.code)?.image;
    if (asset) return { image: asset, sha256: asset.sha256 };
    const source = `https://lycee-tcg.com/card/image/${card.code}.png`;
    if (!manifest.catalogArtwork || card.img !== source) return null;
    const original = await loadCatalogArtwork(source);
    return original && { image: original.body, sha256: original.sha256 };
  }

  async function loadRequest(code: string, catalog: Catalog): Promise<FaceRequest | null> {
    const card = catalog.get(code);
    const baseCode = baseCardFaceCode(code);
    const base = baseCode && catalog.get(baseCode);
    if (!card || !base) return null;
    const asset = assets.get(code);
    const baseAsset = assets.get(base.code);
    const type = baseAsset?.type ?? catalogTypes.get(base.category);
    if (!type || (!manifest.catalogArtwork && !baseAsset)) return null;
    const blocks = localizedRenditionBlocks(card, base);
    if (!blocks.ruleless && !blocks.regular.length && !blocks.hand.length) return null;
    const image = await originalImage(card);
    if (!image) return null;
    const geometry = code === base.code ? null : await originalImage(base);
    if (code !== base.code && !geometry) return null;
    const template: CardEffectTemplate = manifest.catalogArtwork || !baseAsset
      ? { mode: 'auto-framed', transparent: baseAsset?.template.transparent } : baseAsset.template;
    const settings = { type, template, bounds: baseAsset?.bounds, cleanUnderlay: asset?.cleanUnderlay };
    const version = assetSha256(JSON.stringify([revision, code, settings, image.sha256, geometry?.sha256, blocks])).slice(0, 32);
    return { sourceCode: code, version, settings, image: image.image, geometryImage: geometry?.image, blocks };
  }

  function evict(key: string) {
    cachedBytes -= cache.get(key)?.png?.length ?? 0;
    cache.delete(key);
  }

  function scheduleExpiry() {
    const oldest = cache.values().next().value;
    if (expiryTimer || !oldest) return;
    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (entry.expires > now) break;
        evict(key);
      }
      scheduleExpiry();
    }, Math.max(1, oldest.expires - Date.now()));
    expiryTimer.unref();
  }

  function readCache(key: string): Buffer | null | undefined {
    const hit = cache.get(key);
    if (!hit) return;
    const now = Date.now();
    if (hit.expires <= now) {
      evict(key);
      return;
    }
    cache.delete(key);
    cache.set(key, { png: hit.png, expires: now + idleCacheMs });
    return hit.png;
  }

  function renderFace(request: FaceRequest) {
    const key = `${request.sourceCode}/${request.version}`;
    const hit = readCache(key);
    if (hit !== undefined) return Promise.resolve(hit);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;

    const { settings, image: source } = request;
    const task = enqueueRender(async () => {
      const catalogArtwork = Buffer.isBuffer(source);
      const geometry = request.geometryImage;
      const [image, cleanUnderlay, geometryImage] = await Promise.all([
        catalogArtwork ? source : readImage(root, source),
        settings.cleanUnderlay && readImage(root, settings.cleanUnderlay),
        geometry && (Buffer.isBuffer(geometry) ? geometry : readImage(root, geometry)),
      ]);
      const result = await render({ image, geometryImage, cleanUnderlay, type: settings.type, template: settings.template, bounds: settings.bounds, ...request.blocks })
        .catch(error => {
          if (!catalogArtwork) throw error;
          return null;
        });
      const png = result && 'png' in result ? result.png ?? null : null;
      cache.set(key, { png, expires: Date.now() + idleCacheMs });
      cachedBytes += png?.length ?? 0;
      while (cache.size > 128 || cachedBytes > maxCachedPngBytes) {
        evict(cache.keys().next().value!);
      }
      scheduleExpiry();
      return png;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }

  return {
    async list(codes: string[], catalog: Catalog, prepare: boolean, known?: Readonly<Record<string, string>>): Promise<LocalizedCardFaces> {
      const requested = [...new Set(codes)];
      const faces: LocalizedCardFaces['faces'] = {};
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(artworkConcurrency, requested.length) }, async () => {
        while (cursor < requested.length) {
          const code = requested[cursor++]!;
          const request = await loadRequest(code, catalog);
          if (!request) continue;
          const key = `${request.sourceCode}/${request.version}`;
          const needsRender = prepare && known?.[code] !== request.version;
          if ((needsRender ? await renderFace(request) : readCache(key)) === null) continue;
          faces[code] = { url: localizedCardFaceUrl(request.sourceCode, request.version), sourceCode: request.sourceCode };
        }
      }));
      return { faces, unavailable: requested.filter(code => !Object.hasOwn(faces, code)) };
    },
    async png(code: string, version: string, catalog: Catalog) {
      const cached = readCache(`${code}/${version}`);
      if (cached === null) throw localizedFaceNotFound();
      if (cached) return cached;
      const request = await loadRequest(code, catalog);
      if (!request || request.sourceCode !== code || request.version !== version) throw localizedFaceNotFound();
      const png = await renderFace(request);
      if (!png) throw localizedFaceNotFound();
      return png;
    },
  };
}

let service: ReturnType<typeof createLocalizedCardFaces> | undefined;
export async function getLocalizedCardFaces(manifest: string, originalOrigin: string) {
  if (!manifest) return null;
  service ??= createLocalizedCardFaces(manifest, createLocalizedArtworkLoader(originalOrigin)).catch((error) => {
    service = undefined;
    throw error;
  });
  return service;
}
