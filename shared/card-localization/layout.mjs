import { splitIconTags } from './icon-tags.mjs';

export const MIN_CARD_TEXT_SIZE = 13;
export const MIN_FRAMED_CARD_TEXT_SIZE = 11;
export const MIN_CARD_LINE_HEIGHT = 1.25;
export const CARD_TEXT_PADDING = 7;
export const MIN_CARD_TEXT_PADDING = 2;

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const denseEdgePadding = 1;
const wordOrGrapheme = /[A-Za-z0-9]+(?:[.'’_-][A-Za-z0-9]+)*|[^A-Za-z0-9]+/gu;
const openingPunctuation = /[（《〈「『【〔［“‘(<\[]$/u;
const closingPunctuation = /^[，。！？；：、）》〉」』】〕］”’…%!?%,.;:)>\]]/u;
const isSpace = token => token.text !== undefined && /^\s+$/u.test(token.text);

export async function prepareBlocks(blocks, iconPack) {
  const result = [];
  for (const { text, tone = 'body' } of blocks) {
    if (typeof text !== 'string' || !['base', 'body'].includes(tone)) {
      throw new TypeError('效果正文需要 text 字符串和可选的 base 或 body 样式。');
    }
    for (const paragraph of text.split(/\r\n|[\r\n]/u)) {
      const tokens = [];
      for (const part of splitIconTags(paragraph, iconPack, tone === 'base')) {
        if (part.icons) {
          const icons = await Promise.all(part.icons.map(async label => ({ label, ...await iconPack.getIcon(label) })));
          tokens.push({ icons });
          continue;
        }
        for (const [chunk] of part.text.matchAll(wordOrGrapheme)) {
          if (/^[A-Za-z0-9]/u.test(chunk)) tokens.push({ text: chunk });
          else for (const { segment } of segmenter.segment(chunk)) tokens.push({ text: segment });
        }
      }
      result.push({ tokens, tone });
    }
  }
  return result;
}

function shapeLine(tokens, size, font, runs) {
  const scale = size / font.unitsPerEm;
  const iconHeight = size * 0.92;
  const icons = [];
  const glyphs = [];
  let width = 0;
  let text = '';

  function appendText() {
    if (!text) return;
    if (!runs.has(text)) runs.set(text, font.layout(text));
    const run = runs.get(text);
    for (const [index, glyph] of run.glyphs.entries()) {
      const { xAdvance, xOffset, yOffset } = run.positions[index];
      glyphs.push({ glyph, x: width + xOffset * scale, yOffset: yOffset * scale });
      width += xAdvance * scale;
    }
    text = '';
  }

  for (const token of tokens) {
    if (!token.icons) {
      text += token.text;
      continue;
    }
    appendText();
    for (const icon of token.icons) {
      const iconWidth = iconHeight * icon.width / icon.height;
      icons.push({ icon, x: width + 1, width: iconWidth, height: iconHeight });
      width += iconWidth + 2;
    }
  }
  appendText();
  const minInk = Math.min(0, ...glyphs.map(({ glyph, x }) => x + glyph.bbox.minX * scale));
  const maxInk = Math.max(width, ...glyphs.map(({ glyph, x }) => x + glyph.bbox.maxX * scale));
  return { width: maxInk - minInk, shift: -minInk, glyphs, icons };
}

function wrapLine(tokens, start, size, font, runs, place) {
  let fit;
  for (let end = start + 1; end <= tokens.length; end++) {
    let visibleEnd = end;
    while (visibleEnd > start && isSpace(tokens[visibleEnd - 1])) visibleEnd--;
    let next = end;
    while (next < tokens.length && isSpace(tokens[next])) next++;
    if (next < tokens.length && (openingPunctuation.test(tokens[visibleEnd - 1].text ?? '')
      || closingPunctuation.test(tokens[next].text ?? ''))) continue;
    const line = place(shapeLine(tokens.slice(start, visibleEnd), size, font, runs));
    if (!line) break;
    fit = { line, end };
  }
  return fit;
}

function wrap(tokens, size, font, runs, place, advance) {
  const lines = [];
  let start = 0;
  while (start < tokens.length) {
    if (isSpace(tokens[start])) {
      start++;
      continue;
    }
    const fit = wrapLine(tokens, start, size, font, runs, place);
    if (!fit) return null;
    lines.push(fit.line);
    advance?.(fit.line);
    start = fit.end;
  }
  if (lines.length) return lines;
  const empty = place(shapeLine([], size, font, runs));
  if (empty) advance?.(empty);
  return empty ? [empty] : null;
}

function wrapBlocks(blocks, width, size, font, runs) {
  const lines = [];
  for (const { tokens, tone } of blocks) {
    const wrapped = wrap(tokens, size, font, runs, line => line.width <= width ? line : null);
    if (!wrapped) return null;
    lines.push(...wrapped.map(line => ({ ...line, tone })));
  }
  return lines;
}

function measureDenseLine(line, size, em) {
  const top = Math.min(0, ...line.glyphs.map(({ glyph, yOffset }) => -yOffset - glyph.bbox.maxY * em));
  const bottom = Math.max(0, ...line.glyphs.map(({ glyph, yOffset }) => -yOffset - glyph.bbox.minY * em));
  const height = Math.max(size, bottom - top + 1, ...line.icons.map(icon => icon.height + 1));
  return { height, baseline: (height - bottom + top) / 2 - top };
}

function measureDenseLines(lines, size, em) {
  const metrics = lines.map(line => measureDenseLine(line, size, em));
  return { metrics, height: metrics.reduce((sum, line) => sum + line.height, 0) };
}

function horizontalSpan(edge, y) {
  let start = edge[0][1] >= y ? edge[0][0] : undefined;
  let best;
  for (let index = 1; index < edge.length; index++) {
    const [x1, y1] = edge[index - 1];
    const [x2, y2] = edge[index];
    if (y1 < y && y2 >= y) start = x1 + (x2 - x1) * (y - y1) / (y2 - y1);
    if (start === undefined || (y2 >= y && index < edge.length - 1)) continue;
    const end = y2 >= y ? x2 : x1 + (x2 - x1) * (y - y1) / (y2 - y1);
    if (!best || end - start > best.end - best.start) best = { start, end };
    start = undefined;
  }
  return best;
}

function fitContour({ area, blocks, bottomEdge }, size, font, runs, padding, inset, dense) {
  const em = size / font.unitsPerEm;
  const standardHeight = size * MIN_CARD_LINE_HEIGHT;
  const standardBaseline = (standardHeight + (font.ascent + font.descent) * em) / 2;
  let y = area.top + inset;
  const positioned = [];
  for (const { tokens, tone } of blocks) {
    const wrapped = wrap(tokens, size, font, runs, line => {
      const { height, baseline } = dense ? measureDenseLine(line, size, em)
        : { height: standardHeight, baseline: standardBaseline };
      if (!dense && !fitsInk(line, baseline, height, em)) return null;
      // A line's lowest edge determines the horizontal interval available to all its ink.
      const span = horizontalSpan(bottomEdge, y + height + inset);
      if (!span || line.width > span.end - span.start - padding * 2) return null;
      return { ...line, left: span.start + padding + line.shift, top: y, lineHeight: height, baseline, tone };
    }, line => { y += line.lineHeight; });
    if (!wrapped) return null;
    positioned.push(...wrapped);
  }
  return { inset, lines: positioned };
}

function fitsInk(line, baseline, height, em) {
  return line.glyphs.every(({ glyph, yOffset }) => baseline - yOffset - glyph.bbox.maxY * em >= 0
    && baseline - yOffset - glyph.bbox.minY * em <= height);
}

function fitDenseLines(lines, area, { metrics, height }, padding) {
  const inset = Math.min(padding, Math.floor((area.bottom - area.top - height) / 2));
  if (inset < denseEdgePadding) return null;
  let y = area.top + inset;
  return { inset, lines: lines.map((line, index) => {
    const { height: lineHeight, baseline } = metrics[index];
    const position = { ...line, left: area.left + padding + line.shift, top: y, lineHeight, baseline };
    y += lineHeight;
    return position;
  }) };
}

export function expandEffectLayout(sections, font, { size, padding, topLimit }) {
  const runs = new Map();
  const em = size / font.unitsPerEm;
  const expanded = [];
  const positioned = [];
  const verticalPadding = [];
  let shift = 0;

  // Fit from the bottom up so moving a section's top also moves the divider above it.
  for (const section of [...sections].reverse()) {
    const { area } = section;
    if (section.bottomEdge) {
      let low = topLimit;
      let high = area.top;
      let fit;
      while (low <= high) {
        const top = Math.floor((low + high) / 2);
        const nextArea = { ...area, top };
        const fitted = fitContour({ ...section, area: nextArea }, size, font, runs, padding, denseEdgePadding, true);
        if (!fitted) high = top - 1;
        else {
          fit = { top, nextArea, fitted };
          low = top + 1;
        }
      }
      if (!fit) return null;
      expanded.unshift({ ...section, area: fit.nextArea });
      positioned.unshift(fit.fitted.lines);
      verticalPadding.unshift(fit.fitted.inset);
      shift = area.top - fit.top;
      continue;
    }
    const width = area.right - area.left - padding * 2;
    const lines = wrapBlocks(section.blocks, width, size, font, runs);
    if (!lines) return null;
    const measured = measureDenseLines(lines, size, em);
    const bottom = area.bottom - shift;
    const top = Math.min(area.top, bottom - Math.ceil(measured.height + denseEdgePadding * 2));
    if (top < topLimit) return null;
    const nextArea = { ...area, top, bottom };
    const fitted = fitDenseLines(lines, nextArea, measured, padding);
    if (!fitted) return null;
    expanded.unshift({ ...section, area: nextArea });
    positioned.unshift(fitted.lines);
    verticalPadding.unshift(fitted.inset);
    shift = area.top - top;
  }

  return { sections: expanded, layout: { status: 'ok', size, sections: positioned, verticalPadding } };
}

export function layoutEffects(sections, font, { minSize, maxSize, padding, dense = false }) {
  const missing = new Set();
  for (const { blocks } of sections) {
    for (const { tokens } of blocks) {
      for (const { text } of tokens) {
        if (!text) continue;
        for (const character of text) {
          if (!font.hasGlyphForCodePoint(character.codePointAt(0))) missing.add(character);
        }
      }
    }
  }
  if (missing.size) return { status: 'review', reason: 'missing-glyphs', characters: [...missing] };

  const runs = new Map();
  let compactLayout;
  for (let size = maxSize; size >= minSize; size--) {
    const positioned = [];
    const verticalPadding = [];
    for (const section of sections) {
      const { area, blocks } = section;
      if (section.bottomEdge) {
        let fitted;
        const minimum = dense ? denseEdgePadding : MIN_CARD_TEXT_PADDING;
        for (let inset = padding; inset >= minimum && !fitted; inset--) {
          fitted = fitContour(section, size, font, runs, padding, inset, dense);
        }
        if (!fitted) break;
        positioned.push(fitted.lines);
        verticalPadding.push(fitted.inset);
        continue;
      }
      const width = area.right - area.left - padding * 2;
      const lines = wrapBlocks(blocks, width, size, font, runs);
      if (!lines) break;
      const em = size / font.unitsPerEm;
      if (dense) {
        const fitted = fitDenseLines(lines, area, measureDenseLines(lines, size, em), padding);
        if (!fitted) break;
        positioned.push(fitted.lines);
        verticalPadding.push(fitted.inset);
        continue;
      }
      const areaHeight = area.bottom - area.top;
      const contentHeight = lines.length * size * MIN_CARD_LINE_HEIGHT;
      const inset = Math.min(padding, Math.floor((areaHeight - contentHeight) / 2));
      if (inset < MIN_CARD_TEXT_PADDING) break;
      const height = areaHeight - inset * 2;
      const lineHeight = lines.length ? Math.min(size * 1.35, height / lines.length) : size * 1.35;
      const baseline = (lineHeight - (font.ascent - font.descent) * em) / 2 + font.ascent * em;
      if (lines.some(line => !fitsInk(line, baseline, lineHeight, em))) break;
      positioned.push(lines.map((line, index) => ({
        ...line,
        left: area.left + padding + line.shift,
        top: area.top + inset + index * lineHeight,
        baseline,
        lineHeight,
      })));
      verticalPadding.push(inset);
    }
    if (positioned.length === sections.length) {
      const layout = { status: 'ok', size, sections: positioned, verticalPadding };
      if (verticalPadding.every(inset => inset >= (dense ? MIN_CARD_TEXT_PADDING : padding))) return layout;
      compactLayout ??= layout;
    }
  }
  return compactLayout ?? { status: 'review', reason: 'text-overflow', minSize };
}
