import { create } from 'fontkit';
import { CARD_HEIGHT, CARD_WIDTH } from '#shared/card-localization/bounds.mjs';
import { localizedRenditionBlocks } from '#shared/card-localization/effects';
import { hasPanelCalibration } from '#shared/card-localization/panel-calibrations.mjs';
import { bottomRows, cardRenderOptions, planCardEffects, textColors } from '#shared/card-localization/render-plan.mjs';
import { catalogEffectTypes } from '#shared/card-localization/types';
import { cardTextureSource } from '#shared/domain/card-artwork';
import { baseCardFaceCode } from '#shared/domain/card-faces';
import mapping from '../../server/card-localization-assets/icons/图标映射.json';

const fontUrl = new URL('../../server/card-localization-assets/LXGWWenKai-Regular.ttf', import.meta.url).href;
const iconUrls = import.meta.glob('../../server/card-localization-assets/icons/PNG/**/*.png', {
  eager: true, query: '?url', import: 'default',
});

const defaultIcons = Object.fromEntries(Object.entries(mapping.items).map(([label, { png, png_size: [width, height] }]) => [
  label, { width, height, url: iconUrls[`../../server/card-localization-assets/icons/${png}`] },
]));
const defaultAssets = createAssets({ font: fontUrl, icons: defaultIcons, aliases: mapping.source_spellings,
  catalogArtwork: true, cards: {} });
const previewAssets = new Map();

function createAssets({ font, icons, aliases, catalogArtwork, cards }) {
  let pendingFont;
  const pendingIcons = new Map();
  return {
    catalogArtwork, cards,
    loadFont() {
      pendingFont ??= fetchAsset(font, AbortSignal.timeout(90000))
        .then(response => response.arrayBuffer())
        .then(bytes => create(new Uint8Array(bytes)))
        .catch(error => {
          pendingFont = undefined;
          throw error;
        });
      return pendingFont;
    },
    iconPack: {
      items: icons, aliases,
      getIcon(label) {
        if (!pendingIcons.has(label)) {
          const { url, width, height } = icons[label];
          const pending = fetchAsset(url, AbortSignal.timeout(20000))
            .then(response => response.blob())
            .then(blob => createImageBitmap(blob))
            .then(image => ({ width, height, image }))
            .catch(error => {
              pendingIcons.delete(label);
              throw error;
            });
          pendingIcons.set(label, pending);
        }
        return pendingIcons.get(label);
      },
    },
  };
}

function loadPreviewAssets(url) {
  if (!previewAssets.has(url)) {
    const pending = fetchAsset(url, AbortSignal.timeout(20000))
      .then(response => response.json()).then(createAssets).catch(error => {
        previewAssets.delete(url);
        throw error;
      });
    previewAssets.set(url, pending);
  }
  return previewAssets.get(url);
}

const abortable = async (pending, signal) => {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([pending, new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
};

async function fetchAsset(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('读取卡图素材失败。');
  return response;
}

export class LocalizedArtworkUnavailable extends Error {}

async function readArtwork(url, signal, preservePixels = false, normalize = true) {
  if (!url.startsWith('/') || url.startsWith('//')) throw new LocalizedArtworkUnavailable();
  const response = await fetchAsset(url, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    if ((width !== CARD_WIDTH || height !== CARD_HEIGHT) && (!normalize
      || width * height > CARD_WIDTH * CARD_HEIGHT * 4
      || Math.abs(width * CARD_HEIGHT / (height * CARD_WIDTH) - 1) > .01)) {
      throw new LocalizedArtworkUnavailable();
    }
    const canvas = document.createElement('canvas');
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0, CARD_WIDTH, CARD_HEIGHT);
    return { canvas, blob: preservePixels ? blob : undefined };
  } finally {
    bitmap.close();
  }
}

async function readPixels({ canvas, blob }) {
  const info = { width: CARD_WIDTH, height: CARD_HEIGHT, channels: 4 };
  if (blob) {
    // Canvas rounds premultiplied colors. Calibration hashes use straight RGBA.
    const { decode } = await import('fast-png');
    try {
      const { width, height, channels, depth, data } = decode(await blob.arrayBuffer());
      if (width === CARD_WIDTH && height === CARD_HEIGHT && depth === 8 && channels === 4) return { data, info };
    } catch {
      // An alternate source format can still use automatic boundary detection.
    }
  }
  return { data: canvas.getContext('2d').getImageData(0, 0, CARD_WIDTH, CARD_HEIGHT).data, info };
}

async function hashPixels(data) {
  if (!globalThis.crypto?.subtle) return undefined;
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function paintEffects(ctx, plan, font, scale, underlay) {
  const { sections, layout, details } = plan;
  if (details.dividerShift) {
    const [first, last] = sections.map(section => section.area);
    const height = (last.top - first.bottom) * scale;
    if (height > 0) {
      const left = first.left * scale;
      const top = first.bottom * scale;
      const divider = ctx.getImageData(left, top + details.dividerShift * scale, (first.right - first.left) * scale, height);
      ctx.putImageData(divider, left, top);
    }
  }

  ctx.scale(scale, scale);
  const em = layout.size / font.unitsPerEm;
  const glyphPaths = new Map();
  for (const [index, { area, style, bottomEdge }] of sections.entries()) {
    const { left, top, right, bottom } = area;
    ctx.save();
    ctx.beginPath();
    if (bottomEdge) {
      // Paint whole pixels up to the same stepped edge used by the server.
      const limits = bottomRows(bottomEdge, left, (right - left) * scale, scale);
      let start = 0;
      while (start < limits.length) {
        let end = start + 1;
        while (end < limits.length && limits[end] === limits[start]) end++;
        ctx.rect(left + start / scale, top, (end - start) / scale, limits[start] / scale - top);
        start = end;
      }
    } else {
      ctx.rect(left, top, right - left, bottom - top);
    }
    ctx.clip();
    const fillHeight = (bottomEdge ? Math.ceil(Math.max(...bottomEdge.map(([, y]) => y))) : bottom) - top;
    if (underlay) {
      ctx.clearRect(left, top, right - left, fillHeight);
      ctx.drawImage(underlay, 0, 0);
      ctx.globalAlpha = style.opacity;
    }
    ctx.fillStyle = style.color;
    ctx.fillRect(left, top, right - left, fillHeight);
    ctx.globalAlpha = 1;

    for (const line of layout.sections[index]) {
      ctx.fillStyle = textColors[line.tone];
      for (const { glyph, x, yOffset } of line.glyphs) {
        if (!glyph.path.commands.length) continue;
        if (!glyphPaths.has(glyph.id)) glyphPaths.set(glyph.id, new Path2D(glyph.path.toSVG()));
        ctx.save();
        ctx.translate(line.left + x, line.top + line.baseline - yOffset);
        ctx.scale(em, -em);
        ctx.fill(glyphPaths.get(glyph.id));
        ctx.restore();
      }
      for (const { icon, x, height, width } of line.icons) {
        ctx.drawImage(icon.image, line.left + x, line.top + (line.lineHeight - height) / 2, width, height);
      }
    }
    ctx.restore();
  }
}

/**
 * @param {import('#shared/domain/catalog').Card} card
 * @param {ReadonlyMap<string, import('#shared/domain/catalog').Card>} catalog
 * @param {AbortSignal} signal
 */
export async function renderLocalizedArtwork(card, catalog, signal, previewUrl = '') {
  signal.throwIfAborted();
  const assets = previewUrl ? await abortable(loadPreviewAssets(previewUrl), signal) : defaultAssets;
  const base = catalog.get(baseCardFaceCode(card.code) ?? '');
  const baseAsset = base && assets.cards[base.code];
  const selectedAsset = assets.cards[card.code];
  const type = baseAsset?.type ?? (base && catalogEffectTypes.get(base.category));
  if (!base || !type || (!assets.catalogArtwork && (!baseAsset || !selectedAsset))) throw new LocalizedArtworkUnavailable();
  const blocks = localizedRenditionBlocks(card, base);
  if (!blocks.ruleless && !blocks.regular.length && !blocks.hand.length) throw new LocalizedArtworkUnavailable();

  const template = assets.catalogArtwork ? { mode: 'auto-framed', transparent: baseAsset?.template.transparent } : baseAsset.template;
  const normalize = template.mode === 'auto-framed';
  const calibrated = hasPanelCalibration(base.code);
  const original = await readArtwork(selectedAsset?.image ?? cardTextureSource(card.img), signal,
    !blocks.ruleless && base.code === card.code && calibrated, normalize);
  let underlay;
  try {
    const options = cardRenderOptions(type, template);
    const { scale } = options;
    let effectPlan;
    let font;
    if (!blocks.ruleless) {
      font = await abortable(assets.loadFont(), signal);
      const readGeometry = async () => {
        signal.throwIfAborted();
        if (base.code === card.code) return readPixels(original);
        const geometry = await readArtwork(baseAsset?.image ?? cardTextureSource(base.img), signal, calibrated, normalize);
        try {
          return await readPixels(geometry);
        } finally {
          geometry.canvas.width = geometry.canvas.height = 1;
        }
      };
      effectPlan = await planCardEffects({ type, template, bounds: baseAsset?.bounds, ...blocks, font,
        iconPack: assets.iconPack, options, readGeometry, hashPixels });
      if (!effectPlan.sections) throw new LocalizedArtworkUnavailable(effectPlan.reason);
      if (selectedAsset?.cleanUnderlay) underlay = await readArtwork(selectedAsset.cleanUnderlay, signal, false, false);
    }

    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = CARD_WIDTH * scale;
    canvas.height = CARD_HEIGHT * scale;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(original.canvas, 0, 0, canvas.width, canvas.height);
    if (effectPlan) paintEffects(ctx, effectPlan, font, scale, underlay?.canvas);
    return canvas;
  } finally {
    original.canvas.width = original.canvas.height = 1;
    if (underlay) underlay.canvas.width = underlay.canvas.height = 1;
  }
}

/** @type {(...args: Parameters<typeof renderLocalizedArtwork>) => Promise<Blob>} */
export async function renderLocalizedPng(...args) {
  const canvas = await renderLocalizedArtwork(...args);
  try {
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('汉化图编码失败。');
    return png;
  } finally {
    canvas.width = canvas.height = 1;
  }
}
