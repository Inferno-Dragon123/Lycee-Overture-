import { readFile } from 'node:fs/promises';
import { create } from 'fontkit';
import sharp from 'sharp';
import { CARD_HEIGHT, CARD_WIDTH, framedEffectTemplate, locateEffectAreas } from './bounds.mjs';
import { readCardPixels } from './card-image.mjs';
import { CARD_TEXT_PADDING, expandEffectLayout, layoutEffects, MIN_CARD_TEXT_PADDING, MIN_CARD_TEXT_SIZE, MIN_FRAMED_CARD_TEXT_SIZE, prepareBlocks } from './layout.mjs';
import { calibratedPanel } from './panel-calibrations.mjs';

const handStyle = { color: '#681018', opacity: 0.9 };
const effectStyles = {
  character: { color: '#02143F', opacity: 0.75 },
  event: handStyle,
  item: { color: '#065120', opacity: 0.9 },
  field: { color: '#70510B', opacity: 0.9 },
};
const textColors = { base: '#99d09b', body: '#ffffff' };

function createOverlay(sections, layout, font, scale, hasUnderlay, frame) {
  const definitions = [];
  const content = [];
  const glyphIds = new Map();
  const iconIds = new Map();
  const em = layout.size / font.unitsPerEm;

  for (const [index, { area, style, bottomEdge }] of sections.entries()) {
    const geometry = `x="${area.left}" y="${area.top}" width="${area.right - area.left}" height="${area.bottom - area.top}"`;
    const clip = bottomEdge
      ? `<polygon points="${[[area.left, area.top], [area.right, area.top], ...[...bottomEdge].reverse()].map(point => point.join(',')).join(' ')}"/>`
      : `<rect ${geometry}/>`;
    definitions.push(`<clipPath id="section${index}">${clip}</clipPath>`);
    if (hasUnderlay) {
      const bottom = index === sections.length - 1 ? frame.top + frame.height : area.bottom;
      content.push(`<rect x="${area.left}" y="${area.top}" width="${area.right - area.left}" height="${bottom - area.top}" fill="${style.color}" opacity="${style.opacity}"/>`);
    }
    content.push(`<g clip-path="url(#section${index})">`);

    for (const line of layout.sections[index]) {
      content.push(`<g fill="${textColors[line.tone]}">`);
      for (const { glyph, x, yOffset } of line.glyphs) {
        if (!glyph.path.commands.length) continue;
        const id = `glyph${glyph.id}`;
        if (!glyphIds.has(id)) {
          glyphIds.set(id, true);
          definitions.push(`<path id="${id}" d="${glyph.path.toSVG()}"/>`);
        }
        content.push(`<use href="#${id}" transform="translate(${line.left + x} ${line.top + line.baseline - yOffset}) scale(${em} ${-em})"/>`);
      }
      content.push('</g>');
      for (const { icon, x, height, width } of line.icons) {
        if (!iconIds.has(icon.label)) {
          const id = `icon${iconIds.size}`;
          iconIds.set(icon.label, id);
          definitions.push(`<symbol id="${id}" viewBox="0 0 ${icon.width} ${icon.height}"><image width="${icon.width}" height="${icon.height}" href="data:image/png;base64,${icon.image.toString('base64')}"/></symbol>`);
        }
        const y = line.top + (line.lineHeight - height) / 2;
        content.push(`<use href="#${iconIds.get(icon.label)}" x="${line.left + x}" y="${y}" width="${width}" height="${height}"/>`);
      }
    }
    content.push('</g>');
  }

  const { left, top, width, height } = frame;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="${left} ${top} ${width} ${height}"><defs>${definitions.join('')}</defs>${content.join('')}</svg>`);
}

function scalePixels({ data, info }, scale) {
  return scale === 1 ? data : sharp(data, { raw: info }).resize(CARD_WIDTH * scale, CARD_HEIGHT * scale).raw().toBuffer();
}

function bottomRows(edge, left, width, scale) {
  let segment = 0;
  return Array.from({ length: width }, (_, column) => {
    const x = left + (column + 0.5) / scale;
    while (segment < edge.length - 2 && x > edge[segment + 1][0]) segment++;
    const [x1, y1] = edge[segment];
    const [x2, y2] = edge[segment + 1];
    return Math.ceil((y1 + (y2 - y1) * (x - x1) / (x2 - x1)) * scale - 0.5);
  });
}

async function compositeEffects(pixels, underlay, sections, layout, font, scale, dividerShift, bottomEdge) {
  const first = sections[0].area;
  const last = sections.at(-1).area;
  const bottom = bottomEdge ? Math.ceil(Math.max(...bottomEdge.map(([, y]) => y))) : last.bottom;
  const frame = { left: first.left, top: first.top, width: first.right - first.left, height: bottom - first.top };
  const width = frame.width * scale;
  const height = frame.height * scale;
  const stride = width * 4;
  const restored = Buffer.alloc(stride * height);
  const [canvas, clean] = await Promise.all([scalePixels(pixels, scale), underlay && scalePixels(underlay, scale)]);
  const canvasOffset = y => (y * CARD_WIDTH * scale + frame.left * scale) * 4;
  for (const [index, { area, style }] of sections.entries()) {
    const color = Buffer.from(`${style.color.slice(1)}ff`, 'hex');
    const end = index === sections.length - 1 ? bottom : area.bottom;
    for (let y = area.top * scale; y < end * scale; y++) {
      const row = (y - frame.top * scale) * stride;
      const offset = canvasOffset(y);
      if (clean) clean.copy(restored, row, offset, offset + stride);
      else restored.fill(color, row, row + stride);
    }
  }
  const overlay = createOverlay(sections, layout, font, scale, Boolean(underlay), frame);
  const painted = await sharp(restored, { raw: { width, height, channels: 4 } })
    .composite([{ input: overlay }]).raw().toBuffer();
  if (sections.length === 2) {
    for (let y = first.bottom * scale; y < last.top * scale; y++) {
      const row = (y - frame.top * scale) * stride;
      const original = canvasOffset(y + dividerShift * scale);
      canvas.copy(painted, row, original, original + stride);
    }
  }
  for (let y = frame.top * scale; y < last.bottom * scale; y++) {
    const row = (y - frame.top * scale) * stride;
    painted.copy(canvas, canvasOffset(y), row, row + stride);
  }
  if (bottomEdge) {
    const limits = bottomRows(bottomEdge, frame.left, width, scale);
    for (let y = last.bottom * scale; y < bottom * scale; y++) {
      const row = (y - frame.top * scale) * stride;
      for (let x = 0; x < width; x++) {
        if (y >= limits[x]) continue;
        const offset = x * 4;
        painted.copy(canvas, canvasOffset(y) + offset, row + offset, row + offset + 4);
      }
    }
  }
  return sharp(canvas, { raw: { width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale, channels: 4 } }).png().toBuffer();
}

export async function createCardRenderer({ fontFile, iconPack }) {
  const font = create(await readFile(fontFile));
  if (!font.unitsPerEm || typeof font.layout !== 'function') throw new Error('需要独立字体文件。');

  return async function renderCard({ image, geometryImage = /** @type {Buffer | string | undefined} */ (undefined),
    cleanUnderlay, type, template, bounds, regular, ruleless = false,
    hand = /** @type {{text: string, tone?: 'base' | 'body'}[]} */ ([]),
    scale = 2, minSize: requestedMinSize = /** @type {number | undefined} */ (undefined),
    maxSize = 16, padding = CARD_TEXT_PADDING }) {
    if (!Object.hasOwn(effectStyles, type)) throw new RangeError('卡牌类型无效。');
    const dense = template.mode === 'auto-framed' || template.compact === true;
    const minimum = dense ? MIN_FRAMED_CARD_TEXT_SIZE : MIN_CARD_TEXT_SIZE;
    const minSize = requestedMinSize ?? minimum;
    if (![1, 2].includes(scale) || !Number.isInteger(minSize) || !Number.isInteger(maxSize)
      || minSize < minimum || maxSize > 16 || maxSize < minSize || !Number.isInteger(padding) || padding < MIN_CARD_TEXT_PADDING) {
      throw new RangeError('字号、缩放倍率或留边无效。');
    }
    const standardFrame = template.mode === 'auto-framed';
    if (ruleless && !regular.length && !hand.length) {
      const pixels = await readCardPixels(image, standardFrame);
      const data = await scalePixels(pixels, scale);
      const png = await sharp(data, { raw: { width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale, channels: 4 } }).png().toBuffer();
      return { status: 'ok', png, fontSize: 0, areas: { status: 'ok', regular: null, hand: null },
        verticalPadding: [], topExpansion: 0, dividerShift: 0, backgroundMode: 'original-artwork', lineCounts: [], iconLabels: [] };
    }
    const [regularBlocks, handBlocks] = await Promise.all([
      prepareBlocks(regular, iconPack), prepareBlocks(hand, iconPack),
    ]);
    const hasContent = blocks => blocks.some(({ tokens }) => tokens.some(token => token.icons || token.text.trim()));
    const hasRegular = hasContent(regularBlocks);
    const hasHand = hasContent(handBlocks);
    if (!hasRegular && !hasHand) return { status: 'review', reason: 'empty-translation' };

    const pixels = await readCardPixels(image, standardFrame);
    const split = hasRegular && hasHand;
    const geometryPixels = geometryImage ? await readCardPixels(geometryImage, standardFrame) : pixels;
    const frame = standardFrame ? { ...framedEffectTemplate(type), transparent: template.transparent } : template;
    const calibration = standardFrame && !template.transparent && bounds?.top === undefined && bounds?.separator === undefined
      ? calibratedPanel(geometryPixels) : undefined;
    if (calibration && (calibration.type !== type || (calibration.bounds.separator !== undefined) !== split)) {
      return { status: 'review', reason: 'calibration-content-mismatch' };
    }
    const located = calibration
      ? locateEffectAreas(geometryPixels, { ...frame, transparent: true }, split, calibration.bounds)
      : locateEffectAreas(geometryPixels, frame, split, bounds);
    if (located.status !== 'ok') return located;
    const originalAreas = hasRegular ? located : { ...located, regular: null, hand: located.regular };

    let sections = [];
    if (originalAreas.regular) sections.push({ area: originalAreas.regular, style: effectStyles[type], blocks: regularBlocks });
    if (originalAreas.hand) sections.push({ area: originalAreas.hand, style: handStyle, blocks: handBlocks });
    if (frame.bottomEdge) sections.at(-1).bottomEdge = frame.bottomEdge;
    const originalTop = sections[0].area.top;
    let layout = layoutEffects(sections, font, { minSize: Math.max(minSize, MIN_CARD_TEXT_SIZE), maxSize, padding });
    if (dense && layout.reason === 'text-overflow' && minSize <= MIN_CARD_TEXT_SIZE) {
      layout = layoutEffects(sections, font, { minSize, maxSize: Math.min(maxSize, MIN_CARD_TEXT_SIZE), padding, dense: true });
    }
    if (layout.reason === 'text-overflow') {
      const expanded = expandEffectLayout(sections, font, { size: minSize, padding, topLimit: frame.scanFrom });
      if (expanded) ({ sections, layout } = expanded);
    }
    if (layout.status !== 'ok') return layout;

    const areas = { status: originalAreas.status, regular: hasRegular ? sections[0].area : null,
      hand: hasHand ? sections.at(-1).area : null };
    const topExpansion = originalTop - sections[0].area.top;
    const dividerShift = split ? originalAreas.hand.top - areas.hand.top : 0;
    const underlay = cleanUnderlay ? await readCardPixels(cleanUnderlay) : null;
    const png = await compositeEffects(pixels, underlay, sections, layout, font, scale, dividerShift, frame.bottomEdge);

    return {
      status: 'ok', png, fontSize: layout.size, areas, bottomEdge: frame.bottomEdge,
      verticalPadding: layout.verticalPadding, topExpansion, dividerShift,
      backgroundMode: underlay ? 'tinted-underlay' : 'solid-fill',
      ...(calibration ? { calibrated: true } : {}),
      lineCounts: layout.sections.map(lines => lines.length),
      iconLabels: layout.sections.flat().flatMap(line => line.icons.map(({ icon }) => icon.label)),
    };
  };
}
