import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { create } from 'fontkit';
import sharp from 'sharp';
import { CARD_HEIGHT, CARD_WIDTH } from '../../../shared/card-localization/bounds.mjs';
import { bottomRows, cardRenderOptions, planCardEffects, textColors } from '../../../shared/card-localization/render-plan.mjs';
import { readCardPixels } from './card-image.mjs';

const hashPixels = data => createHash('sha256').update(data).digest('hex');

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
    hand = /** @type {{text: string, tone?: 'base' | 'body'}[]} */ ([]), scale = 2,
    minSize = /** @type {number | undefined} */ (undefined),
    maxSize = /** @type {number | undefined} */ (undefined), padding = /** @type {number | undefined} */ (undefined) }) {
    const options = cardRenderOptions(type, template, { scale, minSize, maxSize, padding });
    const standardFrame = template.mode === 'auto-framed';
    if (ruleless && !regular.length && !hand.length) {
      const data = await scalePixels(await readCardPixels(image, standardFrame), scale);
      const png = await sharp(data, { raw: { width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale, channels: 4 } }).png().toBuffer();
      return { status: 'ok', png, fontSize: 0, areas: { status: 'ok', regular: null, hand: null },
        verticalPadding: [], topExpansion: 0, dividerShift: 0, backgroundMode: 'original-artwork', lineCounts: [], iconLabels: [] };
    }

    let pixels;
    const readGeometry = async () => {
      pixels = await readCardPixels(image, standardFrame);
      return geometryImage ? readCardPixels(geometryImage, standardFrame) : pixels;
    };
    const plan = await planCardEffects({ type, template, bounds, regular, hand, font, iconPack, options, readGeometry, hashPixels });
    if (!plan.sections) return plan;
    const underlay = cleanUnderlay ? await readCardPixels(cleanUnderlay) : null;
    const { sections, layout, details, bottomEdge } = plan;
    const png = await compositeEffects(pixels, underlay, sections, layout, font, scale, details.dividerShift, bottomEdge);

    return { status: 'ok', png, ...details, backgroundMode: underlay ? 'tinted-underlay' : 'solid-fill' };
  };
}
